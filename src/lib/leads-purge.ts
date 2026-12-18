/**
 * Admin backup, then purge, for the leads dashboard book.
 *
 * saveBook still refuses to drop a card whose consent conflict, confirmation,
 * or pending-review log is non-empty or unreadable. This path does not change
 * that guard. It copies those logs, and any consent stamp on a purged card,
 * onto unearth:leads:consent-archive:v1 before the book write. The book write
 * happens only after that archive is stored and a backup of the current raw
 * book is stored. A later saveBook or replace still refuses the same drop.
 *
 * The 11 sent cards stay as stored objects. Outreach, do-not-contact, the
 * send log, and the QA log are not read or written here.
 * GET stores a backup and downloads it. POST is a dry run unless confirm is true.
 * The token is checked by the route. Nothing here reads or logs a secret.
 */

import { createHash, randomUUID } from "node:crypto";
import { consentLogBlocksRemoval } from "./consent-conflict.ts";
import { buildDefaultCampaign, HUNTER_CAMPAIGN_KEY, loadCampaignState } from "./hunter-campaign.ts";
import { HUNTER_DNC_KEY, HUMAN_SEND_LOG_KEY, QA_LOG_KEY } from "./hunter-config.ts";
import { edmontonToday, normalizeDomain, type Company } from "./lead-score.ts";
import {
  acquireBookLock,
  getRedisClient,
  LEADS_KEY,
  LEADS_REMOVED_KEY,
  parseBook,
  parseRemovedCards,
  releaseBookLock,
  type LeadsBook,
  type LeadsRedis,
} from "./leads-book.ts";

/** Cards Chris sent on 2 Dec 2026. A purge leaves these objects as they are stored. */
export const KEPT_SENT_CARD_IDS = [
  "C-1191",
  "C-1196",
  "C-1204",
  "C-1214",
  "C-1217",
  "C-1223",
  "C-1238",
  "C-1242",
  "C-1245",
  "C-1250",
  "C-1266",
] as const;

export const LEADS_BACKUP_PREFIX = "unearth:leads:backup:v1:";
export const LEADS_CONSENT_ARCHIVE_KEY = "unearth:leads:consent-archive:v1";
export const LEADS_PURGE_LOG_KEY = "unearth:leads:purge-log:v1";

/** The outreach hash. Imported as a string so this file does not load the outreach writer. */
export const PURGE_OUTREACH_KEY = "unearth:hunter:outreach:v1";

/** Keys this operation must not write. Tests compare these strings with the live key constants. */
export const PURGE_UNTOUCHED_KEYS = [PURGE_OUTREACH_KEY, HUNTER_DNC_KEY, HUMAN_SEND_LOG_KEY, QA_LOG_KEY] as const;

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 2048;
const LOG_LIMIT = 50;
const BACKUP_ID = /^backup-[A-Za-z0-9-]+$/;

export class LeadsPurgeRefused extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "LeadsPurgeRefused";
    this.status = status;
  }
}

export type ConsentArchiveRecord = {
  consent: unknown;
  consentConflicts: unknown;
  consentConfirmations: unknown;
  consentPendingReview: unknown;
  consentMigratedAt: unknown;
};

export type ConsentArchiveEntry = {
  cardId: string;
  domain: string;
  org: string;
  backupId: string;
  archivedAt: string;
  record: ConsentArchiveRecord;
};

export type ConsentArchive = {
  version: 1;
  entries: ConsentArchiveEntry[];
};

export type LeadsBackup = {
  id: string;
  createdAt: string;
  key: typeof LEADS_KEY;
  cards: number;
  fingerprint: string;
  /** The Redis value as stored, including every card and consent log. */
  raw: unknown;
  book: LeadsBook;
};

export type PurgePlan = {
  keep: Company[];
  remove: Company[];
  missingKeptIds: string[];
  keepIds: Set<string>;
};

export type PurgeReport = {
  ok: true;
  dryRun: boolean;
  backupId: string | null;
  backupCards: number | null;
  backupKept: boolean;
  download: string | null;
  before: number;
  keep: number;
  remove: number;
  keptIds: string[];
  removedIds: string[];
  missingKeptIds: string[];
  /** Cards whose consent record would be, or was, copied to the archive. */
  consentToArchive: number;
  /** Cards copied on this run. A dry run copies none. */
  consentArchived: number;
  campaignReset: boolean;
  seenIdsBefore: number;
  seenIdsAfter: number | null;
  untouched: readonly string[];
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Stable hash. Key order does not matter. Array order does. */
export function canonical(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

export function bookFingerprint(raw: unknown): string {
  return createHash("sha256").update(canonical(raw)).digest("hex");
}

export function rawCompanies(raw: unknown): unknown[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { companies?: unknown }).companies)) return [];
  return (raw as { companies: unknown[] }).companies;
}

export function consentRecordOf(company: Company): ConsentArchiveRecord {
  return {
    consent: company.consent ?? null,
    consentConflicts: Object.hasOwn(company, "consentConflicts") ? (company.consentConflicts ?? null) : null,
    consentConfirmations: Object.hasOwn(company, "consentConfirmations") ? (company.consentConfirmations ?? null) : null,
    consentPendingReview: Object.hasOwn(company, "consentPendingReview") ? (company.consentPendingReview ?? null) : null,
    consentMigratedAt: company.consentMigratedAt ?? null,
  };
}

/** A purged card with a consent stamp or a blocking log must be in the archive before the drop. */
export function needsConsentArchive(company: Company): boolean {
  if (consentLogBlocksRemoval(company)) return true;
  if (company.consent != null) return true;
  if (company.consentMigratedAt) return true;
  return false;
}

export function emptyConsentArchive(): ConsentArchive {
  return { version: 1, entries: [] };
}

export function parseConsentArchive(raw: unknown): ConsentArchive {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { entries?: unknown }).entries)) return emptyConsentArchive();
  const entries: ConsentArchiveEntry[] = [];
  for (const item of (raw as { entries: unknown[] }).entries) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<ConsentArchiveEntry>;
    if (typeof row.cardId !== "string" || typeof row.backupId !== "string" || !row.record || typeof row.record !== "object") continue;
    entries.push({
      cardId: row.cardId,
      domain: typeof row.domain === "string" ? row.domain : "",
      org: typeof row.org === "string" ? row.org : "",
      backupId: row.backupId,
      archivedAt: typeof row.archivedAt === "string" ? row.archivedAt : "",
      record: {
        consent: row.record.consent ?? null,
        consentConflicts: row.record.consentConflicts ?? null,
        consentConfirmations: row.record.consentConfirmations ?? null,
        consentPendingReview: row.record.consentPendingReview ?? null,
        consentMigratedAt: row.record.consentMigratedAt ?? null,
      },
    });
  }
  return { version: 1, entries };
}

export function archiveCovers(archive: ConsentArchive, company: Company, backupId: string): boolean {
  const record = canonical(consentRecordOf(company));
  return archive.entries.some(
    (entry) => entry.cardId === company.id && entry.backupId === backupId && canonical(entry.record) === record,
  );
}

/** Append-only. An entry already stored for this backup and this exact record stays as it was. */
export function appendConsentArchive(
  archive: ConsentArchive,
  additions: readonly ConsentArchiveEntry[],
): ConsentArchive {
  const entries = [...archive.entries];
  for (const addition of additions) {
    const record = canonical(addition.record);
    const duplicate = entries.some(
      (entry) => entry.cardId === addition.cardId && entry.backupId === addition.backupId && canonical(entry.record) === record,
    );
    if (!duplicate) entries.push(addition);
  }
  return { version: 1, entries };
}

export function planLeadsPurge(companies: readonly Company[]): PurgePlan {
  const byId = new Map(companies.map((company) => [company.id, company]));
  const missingKeptIds: string[] = [];
  for (const id of KEPT_SENT_CARD_IDS) {
    if (!byId.has(id)) missingKeptIds.push(id);
  }
  const keepIds = new Set<string>(KEPT_SENT_CARD_IDS.filter((id) => byId.has(id)));
  const keep = companies.filter((company) => keepIds.has(company.id));
  const remove = companies.filter((company) => !keepIds.has(company.id));
  return { keep, remove, missingKeptIds, keepIds };
}

/**
 * Domains a Hunter or Apollo pull must not file.
 * Every domain already on the book stays, which keeps the 11 sent cards out.
 * Every do-not-contact domain stays out even after its card is gone.
 */
export function hunterPullKnownDomains(
  companies: readonly { id?: string; domain: string }[],
  dnc: readonly { domain: string }[],
): Set<string> {
  const known = new Set<string>();
  for (const company of companies) known.add(normalizeDomain(company.domain));
  for (const company of companies) {
    if (!company.id || !(KEPT_SENT_CARD_IDS as readonly string[]).includes(company.id)) continue;
    const domain = normalizeDomain(company.domain);
    if (domain) known.add(domain);
  }
  for (const entry of dnc) {
    const domain = normalizeDomain(entry.domain);
    if (domain) known.add(domain);
  }
  return known;
}

function backupKey(id: string) {
  return `${LEADS_BACKUP_PREFIX}${id}`;
}

function assertBackupId(id: string) {
  if (!BACKUP_ID.test(id) || id.length > 120) throw new LeadsPurgeRefused("Backup id is not valid", 400);
}

async function redisOrThrow(): Promise<LeadsRedis> {
  const redis = await getRedisClient();
  if (!redis) throw new LeadsPurgeRefused("Redis is not configured", 503);
  return redis;
}

export async function readLeadsBackup(redis: LeadsRedis, id: string): Promise<LeadsBackup | null> {
  assertBackupId(id);
  const raw = await redis.get<unknown>(backupKey(id));
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Partial<LeadsBackup>;
  if (row.id !== id || row.key !== LEADS_KEY || typeof row.fingerprint !== "string" || !row.book) return null;
  return {
    id,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
    key: LEADS_KEY,
    cards: typeof row.cards === "number" ? row.cards : rawCompanies(row.raw).length,
    fingerprint: row.fingerprint,
    raw: row.raw,
    book: parseBook(row.book),
  };
}

export async function writeLeadsBackup(redis: LeadsRedis, now = new Date()): Promise<LeadsBackup> {
  const raw = await redis.get<unknown>(LEADS_KEY);
  const storedRaw = clone(raw);
  const book = parseBook(storedRaw);
  const id = `backup-${now.toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  const backup: LeadsBackup = {
    id,
    createdAt: now.toISOString(),
    key: LEADS_KEY,
    cards: rawCompanies(storedRaw).length,
    fingerprint: bookFingerprint(storedRaw),
    raw: storedRaw,
    book,
  };
  await redis.set(backupKey(id), clone(backup));
  const stored = await readLeadsBackup(redis, id);
  if (!stored || stored.fingerprint !== backup.fingerprint || stored.cards !== backup.cards) {
    throw new LeadsPurgeRefused("Backup was not stored", 409);
  }
  if (bookFingerprint(stored.raw) !== backup.fingerprint) {
    throw new LeadsPurgeRefused("Backup was not stored", 409);
  }
  return stored;
}

function csvCell(value: string) {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/** One row per raw card. The card column is the whole card, so a consent log is in the file. */
export function leadsBackupCsv(backup: LeadsBackup): string {
  const rows = rawCompanies(backup.raw);
  const lines = ["id,org,domain,card"];
  for (const item of rows) {
    const row = item && typeof item === "object" ? (item as { id?: unknown; org?: unknown; domain?: unknown }) : {};
    const id = typeof row.id === "string" ? row.id : "";
    const org = typeof row.org === "string" ? row.org : "";
    const domain = typeof row.domain === "string" ? row.domain : "";
    lines.push([csvCell(id), csvCell(org), csvCell(domain), csvCell(JSON.stringify(item))].join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function leadsBackupJson(backup: LeadsBackup): string {
  return `${JSON.stringify(backup)}\n`;
}

function downloadPath(id: string, format: "json" | "csv") {
  return `/api/hunter/staff/leads-purge?format=${format}&backupId=${encodeURIComponent(id)}`;
}

async function campaignSeen(redis: LeadsRedis, now: Date) {
  const state = loadCampaignState(await redis.get<unknown>(HUNTER_CAMPAIGN_KEY), edmontonToday(now));
  return state.seenIds.length;
}

async function appendLog(redis: LeadsRedis, entry: Record<string, unknown>) {
  const prior = await redis.get<unknown>(LEADS_PURGE_LOG_KEY);
  const list = Array.isArray(prior) ? prior : [];
  list.push(entry);
  await redis.set(LEADS_PURGE_LOG_KEY, list.slice(-LOG_LIMIT));
  console.info(JSON.stringify({ leads: "purge", ...entry }));
}

function reportFrom(input: {
  dryRun: boolean;
  backup: LeadsBackup | null;
  before: number;
  plan: PurgePlan;
  consentToArchive: number;
  consentArchived: number;
  campaignReset: boolean;
  seenIdsBefore: number;
  seenIdsAfter: number | null;
}): PurgeReport {
  return {
    ok: true,
    dryRun: input.dryRun,
    backupId: input.backup?.id ?? null,
    backupCards: input.backup?.cards ?? null,
    backupKept: Boolean(input.backup),
    download: input.backup ? downloadPath(input.backup.id, "json") : null,
    before: input.before,
    keep: input.plan.keep.length,
    remove: input.plan.remove.length,
    keptIds: input.plan.keep.map((company) => company.id),
    removedIds: input.plan.remove.map((company) => company.id),
    missingKeptIds: input.plan.missingKeptIds,
    consentToArchive: input.consentToArchive,
    consentArchived: input.consentArchived,
    campaignReset: input.campaignReset,
    seenIdsBefore: input.seenIdsBefore,
    seenIdsAfter: input.seenIdsAfter,
    untouched: PURGE_UNTOUCHED_KEYS,
  };
}

/**
 * Drops every live card except the 11 sent cards.
 * Refuses unless backupId is already stored and its raw fingerprint is the locked book.
 * Writes the consent archive before the book. Kept cards are the stored objects.
 */
export async function commitLeadsPurge(redis: LeadsRedis, backupId: string, now = new Date()): Promise<{
  removed: Company[];
  consentArchived: number;
  before: number;
  plan: PurgePlan;
}> {
  assertBackupId(backupId);
  const token = randomUUID();
  if (!(await acquireBookLock(redis, token))) throw new LeadsPurgeRefused("Lead book is busy", 503);
  try {
    const storedBackup = await readLeadsBackup(redis, backupId);
    if (!storedBackup) throw new LeadsPurgeRefused("Backup is required", 409);
    const raw = await redis.get<unknown>(LEADS_KEY);
    if (bookFingerprint(raw) !== storedBackup.fingerprint) {
      throw new LeadsPurgeRefused("Backup does not match the current book", 409);
    }
    const current = parseBook(raw);
    const plan = planLeadsPurge(current.companies);
    const archivedAt = now.toISOString();
    const additions: ConsentArchiveEntry[] = plan.remove.filter(needsConsentArchive).map((company) => ({
      cardId: company.id,
      domain: company.domain,
      org: company.org,
      backupId,
      archivedAt,
      record: consentRecordOf(company),
    }));
    const archive = appendConsentArchive(parseConsentArchive(await redis.get<unknown>(LEADS_CONSENT_ARCHIVE_KEY)), additions);
    if (additions.length > 0) await redis.set(LEADS_CONSENT_ARCHIVE_KEY, archive);
    const covered = parseConsentArchive(await redis.get<unknown>(LEADS_CONSENT_ARCHIVE_KEY));
    const uncovered = plan.remove.filter((company) => needsConsentArchive(company) && !archiveCovers(covered, company, backupId));
    if (uncovered.length > 0) {
      throw new LeadsPurgeRefused("Consent archive does not cover every purged card", 409);
    }
    const prior = parseRemovedCards(await redis.get<unknown>(LEADS_REMOVED_KEY));
    const tombstones = new Map(prior.map((card) => [card.id, card]));
    for (const company of plan.remove) tombstones.set(company.id, { id: company.id, domain: company.domain });
    const keepIds = plan.keepIds;
    const next: LeadsBook = {
      companies: current.companies.filter((company) => keepIds.has(company.id)),
      morningCount: current.morningCount,
      morning: current.morning ? { ...current.morning, ids: current.morning.ids.filter((id) => keepIds.has(id)) } : null,
      draftRevision: current.draftRevision,
    };
    if (plan.remove.length > 0) await redis.set(LEADS_REMOVED_KEY, [...tombstones.values()]);
    await redis.set(LEADS_KEY, next);
    return {
      removed: plan.remove,
      consentArchived: additions.length,
      before: rawCompanies(raw).length,
      plan,
    };
  } finally {
    await releaseBookLock(redis, token);
  }
}

export async function runLeadsPurge(input: { confirm: boolean; backupId?: string | null; now?: Date }): Promise<PurgeReport> {
  const now = input.now ?? new Date();
  const redis = await redisOrThrow();
  const raw = await redis.get<unknown>(LEADS_KEY);
  const before = rawCompanies(raw).length;
  const plan = planLeadsPurge(parseBook(raw).companies);
  const seenIdsBefore = await campaignSeen(redis, now);
  const consentWouldArchive = plan.remove.filter(needsConsentArchive).length;

  if (!input.confirm) {
    let supplied: LeadsBackup | null = null;
    if (input.backupId) {
      supplied = await readLeadsBackup(redis, input.backupId);
      if (!supplied) throw new LeadsPurgeRefused("Backup was not found", 404);
      if (supplied.fingerprint !== bookFingerprint(raw)) {
        throw new LeadsPurgeRefused("Backup does not match the current book", 409);
      }
    }
    const report = reportFrom({
      dryRun: true,
      backup: supplied,
      before,
      plan,
      consentToArchive: consentWouldArchive,
      consentArchived: 0,
      campaignReset: false,
      seenIdsBefore,
      seenIdsAfter: null,
    });
    await appendLog(redis, {
      at: now.toISOString(),
      dryRun: true,
      backupId: supplied?.id ?? null,
      before,
      keep: plan.keep.length,
      remove: plan.remove.length,
      missingKept: plan.missingKeptIds,
      consentToArchive: consentWouldArchive,
      consentArchived: 0,
      campaignReset: false,
    });
    return report;
  }

  const backup = input.backupId ? await readLeadsBackup(redis, input.backupId) : await writeLeadsBackup(redis, now);
  if (!backup) throw new LeadsPurgeRefused(input.backupId ? "Backup was not found" : "Backup is required", input.backupId ? 404 : 409);
  if (!input.backupId && backup.fingerprint !== bookFingerprint(await redis.get<unknown>(LEADS_KEY))) {
    throw new LeadsPurgeRefused("Backup does not match the current book", 409);
  }
  const committed = await commitLeadsPurge(redis, backup.id, now);
  await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(buildDefaultCampaign(edmontonToday(now))));
  const seenIdsAfter = await campaignSeen(redis, now);
  const report = reportFrom({
    dryRun: false,
    backup,
    before: committed.before,
    plan: committed.plan,
    consentToArchive: committed.plan.remove.filter(needsConsentArchive).length,
    consentArchived: committed.consentArchived,
    campaignReset: true,
    seenIdsBefore,
    seenIdsAfter,
  });
  await appendLog(redis, {
    at: now.toISOString(),
    dryRun: false,
    backupId: backup.id,
    before: committed.before,
    keep: committed.plan.keep.length,
    remove: committed.plan.remove.length,
    missingKept: committed.plan.missingKeptIds,
    consentToArchive: committed.plan.remove.filter(needsConsentArchive).length,
    consentArchived: committed.consentArchived,
    campaignReset: true,
  });
  return report;
}

export async function exportLeadsBook(input: { format: "json" | "csv"; backupId?: string | null; now?: Date }): Promise<{
  body: string;
  headers: Record<string, string>;
}> {
  const redis = await redisOrThrow();
  const backup = input.backupId ? await readLeadsBackup(redis, input.backupId) : await writeLeadsBackup(redis, input.now ?? new Date());
  if (!backup) throw new LeadsPurgeRefused("Backup was not found", 404);
  const filename = `unearth-leads-${backup.id}.${input.format}`;
  const body = input.format === "csv" ? leadsBackupCsv(backup) : leadsBackupJson(backup);
  return {
    body,
    headers: {
      ...NO_STORE,
      "content-type": input.format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "x-backup-id": backup.id,
    },
  };
}

function readFormat(value: string | null): "json" | "csv" | null {
  if (value == null || value === "" || value === "json") return "json";
  if (value === "csv") return "csv";
  return null;
}

async function readConfirmBody(request: Request): Promise<{ confirm: boolean; backupId: string | null }> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) throw new LeadsPurgeRefused("Payload too large", 413);
  if (bytes.byteLength === 0) return { confirm: false, backupId: null };
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new LeadsPurgeRefused("Invalid JSON", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new LeadsPurgeRefused("Invalid JSON", 400);
  const row = body as { confirm?: unknown; backupId?: unknown };
  const confirm = row.confirm === true;
  if (row.backupId == null || row.backupId === "") return { confirm, backupId: null };
  if (typeof row.backupId !== "string") throw new LeadsPurgeRefused("Backup id is not valid", 400);
  assertBackupId(row.backupId);
  return { confirm, backupId: row.backupId };
}

/** Caller has already checked the bearer token. */
export async function handleLeadsPurge(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: NO_STORE });
  }
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return Response.json({ error: "invalid", field: "url" }, { status: 400, headers: NO_STORE });
  }
  if (method === "GET") {
    const format = readFormat(url.searchParams.get("format"));
    if (!format) return Response.json({ error: "invalid", field: "format" }, { status: 400, headers: NO_STORE });
    const backupId = url.searchParams.get("backupId");
    const file = await exportLeadsBook({ format, backupId: backupId || null });
    return new Response(file.body, { status: 200, headers: file.headers });
  }
  const body = await readConfirmBody(request);
  const report = await runLeadsPurge({ confirm: body.confirm, backupId: body.backupId });
  return Response.json(report, { headers: NO_STORE });
}
