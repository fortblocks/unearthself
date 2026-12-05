/**
 * CO-21 staff re-queue of licensed Apollo contact checks.
 * GET classifies the fixed card list and writes nothing.
 * POST with confirm true clears apolloCheckedOn on a subset of that list,
 * under the outreach lock, and leaves every other field as stored.
 * This module does not call Apollo, build an address, or send mail.
 */

import { COUNTRY_HOLD_REASON, countryHoldReason } from "../data/hunter-profile.ts";
import { needsApolloContact } from "./apollo.ts";
import { dncBlocks, type DncEntry } from "./hunter-phase.ts";
import { readOutreachMap, withOutreachLock, type OutreachRecord } from "./hunter-outreach.ts";
import { leadIsArchived } from "./lead-list.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import {
  LEADS_KEY,
  acquireBookLock,
  getRedisClient,
  releaseBookLock,
  type LeadsRedis,
} from "./leads-book.ts";

export const APOLLO_CONTACT_REQUEUE_PATH = "/api/hunter/staff/apollo-contact-requeue";

/** Cards with no saved email, no mail server, and an Apollo check already stored. */
export const CO21_CARD_IDS = [
  "C-806",
  "C-807",
  "C-802",
  "C-804",
  "C-780",
  "C-779",
  "C-712",
  "C-714",
  "C-709",
  "C-706",
  "C-685",
  "C-686",
  "C-665",
  "C-650",
  "C-651",
  "C-652",
  "C-631",
  "C-633",
  "C-533",
  "C-524",
  "C-518",
  "C-508",
  "C-509",
  "C-510",
  "C-504",
  "C-506",
  "C-507",
  "C-500",
  "C-501",
  "C-491",
  "C-480",
  "C-481",
  "C-465",
  "C-461",
  "C-457",
  "C-380",
  "C-357",
  "C-351",
  "C-342",
  "C-326",
  "C-320",
] as const;

const ALLOWED_IDS = new Set<string>(CO21_CARD_IDS);

export type RequeueSkipReason =
  | "not found"
  | "archived"
  | "lost"
  | "on a country hold"
  | "unsubscribed or opted out"
  | "has an email now"
  | "apolloCheckedOn already empty"
  | "changed since the list";

export type RequeueCard = {
  id: string;
  found: boolean;
  apolloCheckedOn: string | null;
  needsApolloContact: boolean;
  hasEmail: boolean;
  wouldClear: boolean;
  result: "would-clear" | "cleared" | "skipped";
  reason?: RequeueSkipReason;
};

export type RequeueReport = {
  changeOrder: "CO-21";
  route: typeof APOLLO_CONTACT_REQUEUE_PATH;
  wrote: boolean;
  confirmed: boolean;
  message?: string;
  totals: {
    listed: number;
    wouldClear: number;
    cleared: number;
    skipped: number;
  };
  cards: RequeueCard[];
};

export type RequeueFailure = {
  ok: false;
  status: 400 | 409 | 503;
  body: { error: string; wrote: false; rejected?: string[] };
};

export function requeuePathAllowed(url: string) {
  try {
    return new URL(url).pathname === APOLLO_CONTACT_REQUEUE_PATH;
  } catch {
    return false;
  }
}

/** Ids the fixed list does not contain. Non-strings are invalid and are not returned. */
export function unknownRequeueIds(ids: readonly unknown[]): { rejected: string[] } | { invalid: true } {
  const rejected: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") return { invalid: true };
    if (!ALLOWED_IDS.has(id)) rejected.push(id);
  }
  return { rejected };
}

export function nothingWritten(message = "Nothing was written."): RequeueReport {
  return {
    changeOrder: "CO-21",
    route: APOLLO_CONTACT_REQUEUE_PATH,
    wrote: false,
    confirmed: false,
    message,
    totals: { listed: 0, wouldClear: 0, cleared: 0, skipped: 0 },
    cards: [],
  };
}

function checkedMark(company: Company) {
  const value = company.apolloCheckedOn;
  return typeof value === "string" && value.length > 0 ? value : "";
}

function savedEmail(company: Company) {
  return typeof company.email === "string" && company.email.trim().length > 0;
}

/** Archive review from the desk list, or the archive stamp on the card. */
function archived(company: Company) {
  return leadIsArchived(company) || (company.archivedOn ?? "").trim().length > 0;
}

type OptOutHold = {
  records: ReadonlyMap<string, OutreachRecord>;
  dnc: DncEntry[];
  today: string;
};

const NO_OPT_OUT: OptOutHold = { records: new Map(), dnc: [], today: "" };

/**
 * Reply-watch opt-out, the outreach record written by the /u/ link,
 * or a do-not-contact entry. A domain-wide entry matches the card's domain.
 * An address entry matches that address on any domain.
 */
function optedOut(company: Company, hold: OptOutHold) {
  if ((company.replyWatch?.events ?? []).some((event) => event.type === "opt-out")) return true;
  const record = hold.records.get(company.id);
  if ((record?.optedOutAt ?? "").trim() || record?.events.some((event) => event.type === "opted_out")) return true;
  return dncBlocks(hold.dnc, company.domain, company.email ?? "", hold.today);
}

/**
 * Book states that must not be re-queued.
 * A missing consent record is not one of them.
 */
function bookSkip(company: Company, hold: OptOutHold): RequeueSkipReason | null {
  if (archived(company)) return "archived";
  if (company.pipeline === "lost") return "lost";
  if (company.holdReason === COUNTRY_HOLD_REASON || countryHoldReason(company)) return "on a country hold";
  if (optedOut(company, hold)) return "unsubscribed or opted out";
  return null;
}

/** A date is safe to show. Any other stored mark is cleared the same way and is not returned. */
function publicCheckedOn(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export function classifyRequeueCard(id: string, company: Company | null, hold: OptOutHold = NO_OPT_OUT): RequeueCard {
  if (!company) {
    return {
      id,
      found: false,
      apolloCheckedOn: null,
      needsApolloContact: false,
      hasEmail: false,
      wouldClear: false,
      result: "skipped",
      reason: "not found",
    };
  }
  const hasEmail = savedEmail(company);
  const mark = checkedMark(company);
  const needed = needsApolloContact({
    ...company,
    buyerName: company.buyerName ?? "",
    buyerTitle: company.buyerTitle ?? "",
    email: company.email ?? "",
    emailSource: company.emailSource ?? "",
  });
  let reason: RequeueSkipReason | null = bookSkip(company, hold);
  if (!reason && hasEmail) reason = "has an email now";
  else if (!reason && !mark) reason = "apolloCheckedOn already empty";
  // emailMx stays the stale mail-server check. A status other than the filed watch, after that, is the same stale reason.
  else if (!reason && (company.emailMx !== false || company.status !== "watch")) reason = "changed since the list";
  const card: RequeueCard = {
    id,
    found: true,
    apolloCheckedOn: mark ? publicCheckedOn(mark) : null,
    needsApolloContact: needed,
    hasEmail,
    wouldClear: reason == null,
    result: reason == null ? "would-clear" : "skipped",
  };
  if (reason) card.reason = reason;
  return card;
}

function reportFrom(cards: RequeueCard[], confirmed: boolean, wrote: boolean, message?: string): RequeueReport {
  const report: RequeueReport = {
    changeOrder: "CO-21",
    route: APOLLO_CONTACT_REQUEUE_PATH,
    wrote,
    confirmed,
    totals: {
      listed: cards.length,
      wouldClear: cards.filter((card) => card.wouldClear).length,
      cleared: cards.filter((card) => card.result === "cleared").length,
      skipped: cards.filter((card) => card.result === "skipped").length,
    },
    cards,
  };
  if (message) report.message = message;
  return report;
}

function companyId(row: unknown) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return "";
  const id = (row as { id?: unknown }).id;
  return typeof id === "string" ? id : "";
}

function readCompanies(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const companies = (raw as { companies?: unknown }).companies;
  return Array.isArray(companies) ? companies : [];
}

function indexById(companies: readonly unknown[]) {
  const indexes = new Map<string, number>();
  companies.forEach((row, index) => {
    const id = companyId(row);
    if (id && !indexes.has(id)) indexes.set(id, index);
  });
  return indexes;
}

function companyAt(companies: readonly unknown[], indexes: ReadonlyMap<string, number>, id: string): Company | null {
  const index = indexes.get(id);
  if (index == null) return null;
  const row = companies[index];
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  return row as Company;
}

function inListOrder(ids: readonly string[]) {
  const want = new Set(ids);
  return CO21_CARD_IDS.filter((id) => want.has(id));
}

async function readBook(redis: LeadsRedis) {
  return redis.get<unknown>(LEADS_KEY);
}

/** Outreach unsubscribe or stop, and the do-not-contact list. Reads only. */
async function readOptOutHold(redis: LeadsRedis): Promise<OptOutHold> {
  const [records, dnc] = await Promise.all([
    readOutreachMap(redis),
    loadDoNotContact(redis),
  ]);
  return { records, dnc, today: edmontonToday() };
}

/** Dry run. Reads the book, the outreach hash, and the do-not-contact list. Writes nothing. */
export async function inspectApolloContactRequeue(ids: readonly string[] = CO21_CARD_IDS): Promise<RequeueReport | RequeueFailure> {
  const unknown = unknownRequeueIds(ids);
  if ("invalid" in unknown) return { ok: false, status: 400, body: { error: "Invalid card id", wrote: false } };
  if (unknown.rejected.length > 0) {
    return { ok: false, status: 400, body: refusedBody(unknown.rejected) };
  }
  const redis = await getRedisClient();
  if (!redis) return { ok: false, status: 503, body: { error: "Unavailable", wrote: false } };
  const [companies, hold] = await Promise.all([
    readBook(redis).then(readCompanies),
    readOptOutHold(redis),
  ]);
  const indexes = indexById(companies);
  const cards = inListOrder(ids).map((id) => classifyRequeueCard(id, companyAt(companies, indexes, id), hold));
  return reportFrom(cards, false, false);
}

function refusedBody(rejected: string[]): { error: string; wrote: false; rejected?: string[] } {
  const safe = rejected.filter((id) => /^C-\d+$/.test(id));
  return safe.length > 0
    ? { error: "Card id is not on the CO-21 list", wrote: false, rejected: safe }
    : { error: "Card id is not on the CO-21 list", wrote: false };
}

function withoutCheckedMark(row: unknown) {
  const next = { ...(row as Record<string, unknown>) };
  delete next.apolloCheckedOn;
  return next;
}

function logClear(cardId: string) {
  try {
    console.info(JSON.stringify({
      hunter: "apollo-contact-requeue",
      source: "staff-route",
      changeOrder: "CO-21",
      cardId,
    }));
  } catch {
    // The mark is already cleared. A log failure must not undo it.
  }
}

async function withCardLocks<T>(redis: LeadsRedis, ids: readonly string[], fn: () => Promise<T>): Promise<T | "held"> {
  const walk = async (index: number): Promise<T | "held"> => {
    if (index >= ids.length) return fn();
    const id = ids[index] ?? "";
    const outcome = await withOutreachLock(redis, id, () => walk(index + 1));
    if (outcome == null) return "held";
    return outcome;
  };
  return walk(0);
}

/**
 * Clears apolloCheckedOn on the given ids.
 * The ids must already be a subset of the fixed list.
 * A held outreach lock or a busy book writes nothing.
 */
export async function commitApolloContactRequeue(ids: readonly string[]): Promise<RequeueReport | RequeueFailure> {
  const unknown = unknownRequeueIds(ids);
  if ("invalid" in unknown) return { ok: false, status: 400, body: { error: "Invalid card id", wrote: false } };
  if (unknown.rejected.length > 0) {
    return { ok: false, status: 400, body: refusedBody(unknown.rejected) };
  }
  const ordered = inListOrder(ids);
  if (ordered.length === 0) return nothingWritten();
  const redis = await getRedisClient();
  if (!redis) return { ok: false, status: 503, body: { error: "Unavailable", wrote: false } };

  const outcome = await withCardLocks(redis, ordered, async () => {
    const token = crypto.randomUUID();
    if (!(await acquireBookLock(redis, token))) return { busy: true as const };
    try {
      const raw = await readBook(redis);
      const book = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
      const companies = readCompanies(book);
      const indexes = indexById(companies);
      const hold = await readOptOutHold(redis);
      const nextCompanies = companies.slice();
      const cleared: string[] = [];
      const cards = ordered.map((id) => {
        const current = companyAt(companies, indexes, id);
        const classified = classifyRequeueCard(id, current, hold);
        if (!classified.wouldClear) return classified;
        const index = indexes.get(id);
        if (index == null) return classifyRequeueCard(id, null);
        nextCompanies[index] = withoutCheckedMark(companies[index]);
        cleared.push(id);
        return { ...classified, result: "cleared" as const, wouldClear: false };
      });
      if (cleared.length > 0) {
        book.companies = nextCompanies;
        await redis.set(LEADS_KEY, book);
        for (const cardId of cleared) logClear(cardId);
      }
      return { busy: false as const, report: reportFrom(cards, true, cleared.length > 0) };
    } finally {
      await releaseBookLock(redis, token);
    }
  });

  if (outcome === "held") return { ok: false, status: 409, body: { error: "Outreach lock is held", wrote: false } };
  if (outcome.busy) return { ok: false, status: 503, body: { error: "Lead book is busy", wrote: false } };
  return outcome.report;
}
