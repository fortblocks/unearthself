/**
 * Lead book in Upstash Redis.
 * Env names match the unearth-actions store already used by this project:
 * UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN, or KV_REST_API_URL + KV_REST_API_TOKEN.
 * Secrets stay in the environment. Nothing here is a credential.
 */

import { ConsentLogRemovalError, consentLogBlocksRemoval } from "./consent-conflict.ts";
import { nextRecordedAt } from "./lead-consent-clock.ts";
import { readConsentWrite, staffFieldEvidence } from "./lead-consent.ts";
import { edmontonToday, type Company, type LeadConsent } from "./lead-score.ts";
import {
  DRAFT_REVISION,
  LEADS_KEY,
  clampMorningCount,
  emptyBook,
  liveCompanies,
  parseBook,
  seedBook,
  upsertCompany,
  withTimingCache,
  type LeadsBook,
} from "./leads-desk.ts";

export {
  DESK_STORAGE_KEY,
  DRAFT_REVISION,
  LEADS_KEY,
  MORNING_DEFAULT,
  MORNING_MAX,
  MORNING_MIN,
  clampMorningCount,
  emptyBook,
  liveCompanies,
  morningCompanies,
  parseBook,
  readLocalCompanies,
  seedBook,
  upsertCompany,
  withTimingCache,
  type LeadsBook,
  type MorningBatch,
} from "./leads-desk.ts";


export type LeadsRedis = {
  get: <T>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, opts?: { nx?: true; ex?: number }) => Promise<string | null>;
  del?: (key: string) => Promise<unknown>;
  incr: (key: string) => Promise<number>;
  decr: (key: string) => Promise<number>;
  incrby: (key: string, amount: number) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<unknown>;
  eval: (script: string, keys: string[], args: string[]) => Promise<unknown>;
  hset?: (key: string, field: string | Record<string, string>, value?: string) => Promise<unknown>;
  hget?: (key: string, field: string) => Promise<unknown>;
  hgetall?: (key: string) => Promise<Record<string, unknown> | null>;
  lpush: (key: string, value: unknown) => Promise<unknown>;
  ltrim: (key: string, start: number, stop: number) => Promise<unknown>;
  lrange: (key: string, start: number, stop: number) => Promise<unknown[]>;
  /** Append-only send log. Callers pass one string. */
  rpush?: (key: string, value: string) => Promise<unknown>;
};

let testRedis: LeadsRedis | null = null;
let noRedisForTests = false;

/** Tests pass a fake client. Production never sets this. */
export function useRedisClientForTests(client: LeadsRedis | null) {
  testRedis = client;
}

/** Tests force the browser storage path. Production never sets this. */
export function useNoRedisForTests(disabled: boolean) {
  noRedisForTests = disabled;
}

export async function getRedisClient(): Promise<LeadsRedis | null> {
  if (testRedis) return testRedis;
  if (noRedisForTests) return null;
  const hasKv = process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN;
  const hasUpstash = process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!hasKv && !hasUpstash) return null;
  try {
    const { Redis } = await import("@upstash/redis");
    return Redis.fromEnv() as unknown as LeadsRedis;
  } catch (error) {
    console.error("[leads] Redis client failed:", error);
    return null;
  }
}

export async function loadBook(): Promise<{ book: LeadsBook; storage: "redis" | "browser" }> {
  const redis = await getRedisClient();
  if (!redis) return { book: seedBook(), storage: "browser" };
  const raw = await redis.get<unknown>(LEADS_KEY);
  if (!raw) return { book: emptyBook(), storage: "redis" };
  return { book: parseBook(raw), storage: "redis" };
}

let outreachHealLogged = false;

/** Lift marks from the outreach hash. A failed read must not stop the save. */
async function withOutreachMarks(redis: LeadsRedis, companies: Company[]): Promise<Company[]> {
  try {
    if (!redis.hgetall) return companies;
    const { applyOutreachMarks, readOutreachMap } = await import("./hunter-outreach.ts");
    const records = await readOutreachMap(redis);
    return applyOutreachMarks(companies, records);
  } catch {
    if (!outreachHealLogged) {
      outreachHealLogged = true;
      console.error("[leads] outreach marks were not applied on this save");
    }
    return companies;
  }
}

/** Card ids removed on purpose. A later stale save must not put them back. */
export const LEADS_REMOVED_KEY = "unearth:leads:removed:v1";
/**
 * Short lock around the re-read and the write. Not held during MX, search, or Apollo.
 * TTL is 15 seconds. The consent write checks this token again in the same Redis call that stores the book.
 * A holder that pauses longer than the TTL loses the lock, and that write does not land.
 */
export const LEADS_LOCK_KEY = "unearth:leads:v1:lock";
const LOCK_TTL_SECONDS = 15;
const LOCK_ATTEMPTS = 80;
const LOCK_WAIT_MS = 25;
let lockAttemptsForTests: number | null = null;

/** Tests shorten the wait so a held lock returns busy without an 80-attempt pause. Production leaves this unset. */
export function useBookLockAttemptsForTests(attempts: number | null) {
  lockAttemptsForTests = attempts;
}

/**
 * Same compare-and-delete the Hunter lock uses. eval is part of LeadsRedis,
 * and the Upstash client implements it, so the release is one atomic command.
 */
const RELEASE_LOCK_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export type RemovedCard = { id: string; domain: string };
export type FiledCardRef = { id: string; domain: string };

export type SaveBookOptions = {
  /** Staff deletes. Recorded before the book write so a stale snapshot cannot restore them. */
  removeIds?: readonly string[];
  /**
   * Cards whose archive stamp this write may clear.
   * A stale snapshot that still has the pre-archive card does not clear archivedOn.
   */
  releaseArchiveIds?: readonly string[];
  /** New cards this write claims. Logged when the read-back does not contain them. */
  filed?: readonly FiledCardRef[];
  /**
   * Writer stamped onto a new card's validated consent. Staff session email, or "staff".
   * Empty-book import uses this same stamp. Client recordedAt, writer, and history are ignored.
   */
  consentWriter?: string;
};

export type SaveBookResult = {
  book: LeadsBook;
  missingFiled: FiledCardRef[];
};

export function parseRemovedCards(raw: unknown): RemovedCard[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const cards: RemovedCard[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as { id?: unknown; domain?: unknown };
    if (typeof row.id !== "string" || !row.id.trim() || seen.has(row.id)) continue;
    seen.add(row.id);
    cards.push({ id: row.id, domain: typeof row.domain === "string" ? row.domain : "" });
  }
  return cards;
}

function archiveStamp(company: Company) {
  return company.archivedOn?.trim() ?? "";
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Union by card id. Cards only in `current` stay (a concurrent writer added them).
 * Cards in `removeIds` or already tombstoned stay out, even if `desired` still has them.
 * An archive stamp on `current` stays unless this write is allowed to release it.
 * Consent on an existing card stays, including when the incoming consent is missing,
 * older, or a shorter history. This merge never replaces consent wholesale and never
 * shortens history. Only writeStampedCardConsent may change a stored consent.
 * A pending-review list on an existing card stays whole. Incoming lists are not applied.
 * A new card is validated. A save or replace stamps server recordedAt and writer.
 * An empty-book import stamps server time and the staff writer. Client stamps are ignored.
 */
export function mergeSavedCompanies(
  current: readonly Company[],
  desired: readonly Company[],
  removed: readonly RemovedCard[],
  options: Pick<SaveBookOptions, "removeIds" | "releaseArchiveIds" | "consentWriter"> = {},
): { companies: Company[]; removed: RemovedCard[] } {
  const release = new Set(options.releaseArchiveIds ?? []);
  const remove = new Set((options.removeIds ?? []).filter((id) => id.trim()));
  const tombstones = new Map(removed.map((card) => [card.id, card]));
  const currentById = new Map(current.map((company) => [company.id, company]));
  const desiredById = new Map(desired.map((company) => [company.id, company]));
  for (const id of remove) {
    const company = currentById.get(id) ?? desiredById.get(id);
    tombstones.set(id, { id, domain: company?.domain ?? tombstones.get(id)?.domain ?? "" });
  }
  const companies: Company[] = [];
  const seen = new Set<string>();
  const push = (company: Company) => {
    if (!company.id || seen.has(company.id) || tombstones.has(company.id)) return;
    seen.add(company.id);
    companies.push(company);
  };
  for (const company of desired) {
    if (currentById.has(company.id)) continue;
    push(settleNewCardConsent(company, options));
  }
  for (const company of current) {
    const incoming = desiredById.get(company.id);
    if (!incoming) {
      push(company);
      continue;
    }
    const storedStamp = archiveStamp(company);
    const incomingStamp = archiveStamp(incoming);
    const next = withStoredConsentLogs(consentFromStored(incoming, company), company);
    if (storedStamp && !incomingStamp && !release.has(company.id)) {
      push({ ...next, review: company.review, archivedOn: company.archivedOn });
      continue;
    }
    push(next);
  }
  return { companies, removed: [...tombstones.values()] };
}

/** One SET NX EX. A null result means another writer holds an unexpired lock. */
export async function acquireBookLock(redis: LeadsRedis, token: string) {
  const attempts = lockAttemptsForTests ?? LOCK_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const taken = await redis.set(LEADS_LOCK_KEY, token, { nx: true, ex: LOCK_TTL_SECONDS });
    if (taken === "OK") return true;
    if (attempt < attempts - 1) await wait(LOCK_WAIT_MS);
  }
  return false;
}

/** Deletes the lock only when the stored token is the caller's. */
export async function releaseBookLock(redis: LeadsRedis, token: string) {
  await redis.eval(RELEASE_LOCK_SCRIPT, [LEADS_LOCK_KEY], [token]);
}

/**
 * Re-reads the book under the lead-book lock and writes only the book patch returns.
 * Callers finish MX lookups before this. The lock is not held during those lookups.
 * A null patch writes nothing. Redis not configured returns null.
 */
export async function updateBookUnderLock(
  patch: (book: LeadsBook) => LeadsBook | null,
): Promise<{ book: LeadsBook; wrote: boolean } | null> {
  const redis = await getRedisClient();
  if (!redis) return null;
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) throw new Error("Lead book is busy");
  try {
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    const next = patch(current);
    if (!next) return { book: current, wrote: false };
    await redis.set(LEADS_KEY, next);
    return { book: parseBook(await redis.get<unknown>(LEADS_KEY)), wrote: true };
  } finally {
    await releaseBookLock(redis, token);
  }
}

export type EmailMxPatch = {
  id: string;
  /** The email the lookup described. The stored card must still have this exact string. */
  email: string;
  apply: (company: Company) => Company;
};

export type EmailMxPatchCounts = { applied: number; skippedChanged: number };

function sameMailboxMark(current: Company, next: Company) {
  return current.email === next.email
    && current.emailSource === next.emailSource
    && current.emailMx === next.emailMx
    && Object.hasOwn(current, "emailMx") === Object.hasOwn(next, "emailMx");
}

/**
 * Patches the current book, not the snapshot from before the lookups.
 * A card is changed only when its email still matches and emailMx is still false.
 * Desk edits, a new email, and a manual true are left alone.
 * A patch that does not change the mailbox is not a write.
 */
export function applyEmailMxPatches(
  book: LeadsBook,
  patches: readonly EmailMxPatch[],
): { book: LeadsBook | null; applied: number; skippedChanged: number } {
  if (patches.length === 0) return { book: null, applied: 0, skippedChanged: 0 };
  const byId = new Map(patches.map((patch) => [patch.id, patch]));
  let applied = 0;
  let skippedChanged = 0;
  const companies = book.companies.map((company) => {
    const patch = byId.get(company.id);
    if (!patch) return company;
    if (company.emailMx !== false || company.email !== patch.email) {
      skippedChanged += 1;
      return company;
    }
    const next = patch.apply(company);
    if (sameMailboxMark(company, next)) return company;
    applied += 1;
    return next;
  });
  return { book: applied > 0 ? { ...book, companies } : null, applied, skippedChanged };
}

/** Lock, re-read, and apply mailbox patches. An empty list does not take the lock. */
export async function commitEmailMxPatches(patches: readonly EmailMxPatch[]): Promise<EmailMxPatchCounts & { wrote: boolean }> {
  if (patches.length === 0) return { wrote: false, applied: 0, skippedChanged: 0 };
  const counts: EmailMxPatchCounts = { applied: 0, skippedChanged: 0 };
  const result = await updateBookUnderLock((book) => {
    const applied = applyEmailMxPatches(book, patches);
    counts.applied = applied.applied;
    counts.skippedChanged = applied.skippedChanged;
    return applied.book;
  });
  return { wrote: result?.wrote === true, applied: counts.applied, skippedChanged: counts.skippedChanged };
}

/**
 * Re-reads under a short lock and unions by card id, so a stale snapshot cannot
 * drop a card another writer stored. Uncontended this adds a lock, a re-read,
 * and a read-back around the write: a few Redis round trips on the save path.
 * The lock is not held across Hunter search, MX, or Apollo.
 */
export async function saveBook(book: LeadsBook, options: SaveBookOptions = {}): Promise<SaveBookResult> {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const today = edmontonToday();
  const desired = await withOutreachMarks(redis, liveCompanies(book.companies));
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) throw new Error("Lead book is busy");
  try {
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    const removeIds = options.removeIds ?? [];
    if (removeIds.length > 0) {
      const currentById = new Map(current.companies.map((company) => [company.id, company]));
      const blocked = removeIds.flatMap((id) => {
        const company = currentById.get(id);
        return company && consentLogBlocksRemoval(company) ? [company] : [];
      });
      if (blocked.length > 0) {
        throw new ConsentLogRemovalError(blocked.map((company) => company.org || company.id));
      }
    }
    const removed = parseRemovedCards(await redis.get<unknown>(LEADS_REMOVED_KEY));
    const merged = mergeSavedCompanies(current.companies, desired, removed, options);
    const companies = liveCompanies(merged.companies).map((company) => withTimingCache(company, today));
    const kept = new Set(companies.map((company) => company.id));
    const morning = book.morning ?? current.morning;
    const next: LeadsBook = {
      companies,
      morningCount: clampMorningCount(book.morningCount),
      morning: morning ? { ...morning, ids: morning.ids.filter((id) => kept.has(id)) } : null,
      draftRevision: book.draftRevision === DRAFT_REVISION || current.draftRevision === DRAFT_REVISION ? DRAFT_REVISION : 0,
    };
    if (options.removeIds?.length) await redis.set(LEADS_REMOVED_KEY, merged.removed);
    await redis.set(LEADS_KEY, next);
    const stored = parseBook(await redis.get<unknown>(LEADS_KEY));
    const storedIds = new Set(stored.companies.map((company) => company.id));
    const missingFiled = (options.filed ?? []).filter((card) => card.id && !storedIds.has(card.id));
    if (missingFiled.length > 0) {
      console.error(JSON.stringify({
        leads: "save-book-missing",
        missing: missingFiled.map((card) => ({ id: card.id, domain: card.domain })),
      }));
    }
    return { book: stored, missingFiled };
  } finally {
    await releaseBookLock(redis, token);
  }
}

/** Drops history, recordedAt, and writer. A client cannot forge a stamp or a history. */
export function consentWithoutClientStamp(company: Company): Company {
  if (!company.consent) return company;
  const next: LeadConsent = { ...company.consent };
  delete next.history;
  delete next.recordedAt;
  delete next.writer;
  delete next.evidence;
  return { ...company, consent: next };
}

/**
 * A new card does not keep an unvalidated or unstamped consent.
 * Save, replace, and empty-book import validate the legal fields, then stamp server recordedAt and the staff writer.
 * Client history, recordedAt, and writer are not kept. A stored future time is not a stamp.
 * An invalid consent is dropped and logged. The card is still saved.
 */
function settleNewCardConsent(
  company: Company,
  options: Pick<SaveBookOptions, "consentWriter">,
): Company {
  const stripped = withoutClientPending(consentWithoutClientStamp(company));
  if (!company.consent) return stripped;
  const written = readConsentWrite(stripped, stripped.consent);
  if (!written.ok) {
    console.warn(JSON.stringify({ consent: "dropped-unvalidated", cardId: company.id, field: written.field }));
    const dropped = { ...stripped };
    delete dropped.consent;
    return dropped;
  }
  const writer = options.consentWriter?.trim() || "staff";
  // The client's recordedAt is not passed in, so a 1999 or 2099 stamp cannot land.
  const stamped = { ...written.consent, recordedAt: nextRecordedAt(undefined), writer };
  const evidence = writer === "archer" || writer === "hunter" ? undefined : staffFieldEvidence(stamped);
  return { ...stripped, consent: evidence ? { ...stamped, evidence } : stamped };
}

function withoutClientPending(company: Company): Company {
  if (!company.consentPendingReview && !company.consentConflicts && !company.consentConfirmations) return company;
  const next = { ...company };
  delete next.consentPendingReview;
  delete next.consentConflicts;
  delete next.consentConfirmations;
  return next;
}

/** An existing card keeps the consent already stored. Incoming consent is not applied. */
function consentFromStored(incoming: Company, stored: Company): Company {
  if (stored.consent == null) {
    if (incoming.consent == null) return incoming;
    const cleared = { ...incoming };
    delete cleared.consent;
    return cleared;
  }
  return { ...incoming, consent: stored.consent };
}

type ServerLogKey = "consentPendingReview" | "consentConflicts" | "consentConfirmations";

/**
 * The server owns pending review, conflicts, and confirmations.
 * An empty stored list stays empty. A non-array stays as stored. Client entries are ignored.
 * Server writers append. This merge does not.
 */
function keepServerLog(incoming: Company, stored: Company, key: ServerLogKey): Company {
  if (Object.hasOwn(stored, key)) {
    const value = stored[key] as unknown;
    return { ...incoming, [key]: Array.isArray(value) ? [...value] : value } as Company;
  }
  if (!Object.hasOwn(incoming, key)) return incoming;
  const next = { ...incoming };
  delete next[key];
  return next;
}

function withStoredConsentLogs(incoming: Company, stored: Company): Company {
  return (["consentPendingReview", "consentConflicts", "consentConfirmations"] as const).reduce(
    (company, key) => keepServerLog(company, stored, key),
    incoming,
  );
}

/** replaceLeadsCompanies writes the submitted list through this. Staff auth stays on the server function. */
export async function replaceLeadsCompaniesBook(
  companies: Company[],
  draftRevision?: number,
  writer = "staff",
): Promise<LeadsBook> {
  const loaded = await loadBook();
  if (loaded.storage !== "redis") throw new Error("Redis is not configured");
  const next: LeadsBook = {
    ...loaded.book,
    companies,
    draftRevision: draftRevision === DRAFT_REVISION ? DRAFT_REVISION : loaded.book.draftRevision,
  };
  const submitted = new Set(companies.map((company) => company.id));
  const dropping = loaded.book.companies.filter((company) => !submitted.has(company.id));
  const blocked = dropping.filter((company) => consentLogBlocksRemoval(company));
  if (blocked.length > 0) {
    throw new ConsentLogRemovalError(blocked.map((company) => company.org || company.id));
  }
  const removeIds = dropping.map((company) => company.id);
  return (await saveBook(next, { removeIds, consentWriter: writer.trim() || "staff" })).book;
}

/** saveLeadsCompany, which persistCard calls, writes one desk card through this. Staff auth stays on the server function. */
export async function saveLeadsCompanyBook(company: Company, draftRevision?: number, writer = "staff"): Promise<LeadsBook> {
  const loaded = await loadBook();
  if (loaded.storage !== "redis") throw new Error("Redis is not configured");
  const prior = loaded.book.companies.find((item) => item.id === company.id);
  const next = upsertCompany(loaded.book, company);
  if (draftRevision === DRAFT_REVISION) next.draftRevision = DRAFT_REVISION;
  const saved = (await saveBook(next, { consentWriter: writer.trim() || "staff" })).book;
  if (prior) {
    const stored = saved.companies.find((item) => item.id === company.id) ?? company;
    try {
      const { recordDeskOutcomeChanges } = await import("./lead-outcomes.ts");
      await recordDeskOutcomeChanges(prior, stored);
    } catch (error) {
      console.error("[leads] outcome was not recorded", error instanceof Error ? error.name : "error");
    }
  }
  return saved;
}

/**
 * importLeadsCompanies writes only when the book is empty.
 * Legal fields still pass readConsentWrite. The stamp is server time and the staff writer.
 * Client history, recordedAt, and writer are ignored, including a future time.
 * A non-empty book is left as stored. This is staff-only.
 */
export async function importLeadsCompaniesBook(companies: Company[], writer = "staff"): Promise<LeadsBook> {
  const loaded = await loadBook();
  if (loaded.storage !== "redis") throw new Error("Redis is not configured");
  if (loaded.book.companies.length > 0) return loaded.book;
  const next: LeadsBook = { ...loaded.book, companies };
  return (await saveBook(next, { consentWriter: writer.trim() || "staff" })).book;
}
