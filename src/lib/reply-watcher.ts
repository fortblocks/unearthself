/**
 * Reply Watcher writes one inbox event.
 * Method: POST
 * Route: /api/hunter/reply-watcher
 * Header name: Authorization. Scheme: Bearer. The token value stays in REPLY_WATCHER_WRITE_TOKEN.
 * Content-Type: application/json
 * One event per request: a reply, an opt-out, or a bounce.
 * Auth is the halt. An opt-out or a hard bounce then writes the do-not-contact list
 * before any card match, optional-field check, or event cap, through appendDoNotContact
 * (the same write recordOptOut and /u/ use). The card is saved after that. Consent on the card is not written.
 * An address-level entry is keyed on the mail host. The send gate blocks that address on any company domain.
 * A company-wide stop is still only removeCompany on an opt-out. It is keyed on each matched card's company domain, never on a free-mail host.
 * An opt-out or a hard bounce is applied to every card on that address.
 * The same type and Gmail message id posted again changes nothing. A different type, or an opt-out that widens to the company, is stored.
 * A bounce whose bounceKind is missing or invalid is hard when bounceCode is a permanent SMTP code:
 * an enhanced 5.x.x or a three-digit 5xx. An explicit bounceKind of soft stays soft, whatever the code says.
 * The stored bounceCode is kept as sent. A soft bounce is stored and marked soft. It does not write a permanent suppression.
 * An event with no matching card is appended to the unmatched log. A reply or a soft bounce is logged only.
 * An opt-out or a hard bounce with no matching card is kept on the do-not-contact list and appended to the unmatched log.
 * An explicit cardId that does not exist, or that does not match the email, is refused.
 * This route does not send, reply, or draft. This file does not set the token.
 *
 * {
 *   "type": "opt-out",
 *   "email": "ada@northwind.example",
 *   "at": "2026-12-03T18:04:00.000Z",
 *   "messageId": "18c5f3a1b2c3d4e5",
 *   "mailbox": "chris@badlandsbootcamp.com",
 *   "threadId": "thread-1",
 *   "evidence": "human read",
 *   "writer": "reply-watcher"
 * }
 */

import { bearerConfigured } from "./hunter-read.ts";
import { recordLeadOutcome } from "./lead-outcomes.ts";
import {
  HUNTER_OUTREACH_KEY,
  readOutreachRecord,
  withOutreachLock,
  type OutreachEvent,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { edmontonToday, normalizeDomain, type Company, type ReplyWatchEvent } from "./lead-score.ts";
import { appendDoNotContact } from "./leads-hunter.ts";
import { getRedisClient, loadBook, saveBook, type LeadsRedis } from "./leads-book.ts";

export const REPLY_WATCHER_WRITE_TOKEN_ENV = "REPLY_WATCHER_WRITE_TOKEN";

/** Append-only log of inbox events that matched no card. Not a secret. */
export const REPLY_WATCHER_UNMATCHED_KEY = "unearth:hunter:reply-watcher:unmatched:v1";

export const REPLY_WATCHER_RETURN = {
  method: "POST",
  route: "/api/hunter/reply-watcher",
  contentType: "application/json",
  authHeader: "Authorization",
  authScheme: "Bearer",
  tokenEnv: REPLY_WATCHER_WRITE_TOKEN_ENV,
} as const;

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 4_096;
const MAX_EVENTS = 50;
const MAX_TEXT = 500;
const CARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
const PERMANENT_ENHANCED = /^5\.\d{1,3}\.\d{1,3}$/;
const PERMANENT_BASIC = /^5\d{2}$/;
const KINDS = new Set(["reply", "opt-out", "bounce"]);
const ALLOWED = new Set([
  "type",
  "email",
  "cardId",
  "at",
  "messageId",
  "removeCompany",
  "mailbox",
  "threadId",
  "evidence",
  "bounceKind",
  "bounceCode",
  "writer",
]);

type Kind = ReplyWatchEvent["type"];
type BounceKind = NonNullable<ReplyWatchEvent["bounceKind"]>;

type WatchEvent = ReplyWatchEvent & {
  type: Kind;
  at: string;
  messageId: string;
  recordedAt: string;
  email: string;
  cardId: string;
};

type PriorEvent = {
  type?: string;
  messageId?: string;
  removeCompany?: boolean;
  optOutScope?: "person" | "company";
};

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function clip(value: unknown) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/[\r\n]+/g, " ").replace(/\s+/g, " ");
  if (!trimmed) return "";
  return trimmed.slice(0, MAX_TEXT);
}

function emailAddress(value: unknown) {
  const email = text(value).toLowerCase();
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@") || at === email.length - 1) return "";
  if (email.length > 200 || /\s/.test(email)) return "";
  return email;
}

/** Any ISO instant Date.parse accepts. A missing or unparseable value uses the server clock and keeps the raw string. */
function eventTime(value: unknown, now: number): { at: string; rawAt?: string } {
  const server = new Date(now).toISOString();
  if (typeof value !== "string") return value === undefined ? { at: server } : { at: server, rawAt: String(value).slice(0, MAX_TEXT) };
  const raw = value.trim();
  if (!raw) return { at: server, rawAt: value.slice(0, MAX_TEXT) };
  const isoLike = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(raw);
  const time = Date.parse(raw);
  if (!isoLike || !Number.isFinite(time)) return { at: server, rawAt: raw.slice(0, MAX_TEXT) };
  const at = new Date(time).toISOString();
  return at === raw ? { at } : { at, rawAt: raw.slice(0, MAX_TEXT) };
}

function permanentSmtpCode(value: unknown) {
  const code = clip(value);
  return PERMANENT_ENHANCED.test(code) || PERMANENT_BASIC.test(code);
}

/** Explicit hard or soft wins. A missing or invalid kind is hard when the SMTP code is permanent. */
function bounceKindOf(kind: unknown, type: string, bounceCode: unknown): BounceKind | undefined {
  if (kind === "hard" || kind === "soft") return kind;
  if (type === "bounce" && permanentSmtpCode(bounceCode)) return "hard";
  return undefined;
}

function suppresses(type: Kind, bounceKind: BounceKind | undefined) {
  return type === "opt-out" || (type === "bounce" && bounceKind === "hard");
}

function personEmail(company: Company) {
  return company.email.trim().toLowerCase();
}

function watchType(type: string | undefined): Kind | "" {
  if (type === "reply" || type === "replied") return "reply";
  if (type === "opt-out" || type === "opted_out") return "opt-out";
  if (type === "bounce" || type === "bounced") return "bounce";
  return "";
}

function widened(item: PriorEvent) {
  return item.removeCompany === true || item.optOutScope === "company";
}

/** Same type and message id is a duplicate. An opt-out that widens person to company is not. */
export function replyWatchDuplicate(existing: readonly PriorEvent[], event: { type: Kind; messageId: string; removeCompany?: boolean }) {
  const same = existing.filter((item) => watchType(item.type) === event.type && item.messageId === event.messageId);
  if (same.length === 0) return false;
  if (event.removeCompany === true && same.every((item) => !widened(item))) return false;
  return true;
}

function capBlocks(company: Company, event: { type: Kind; bounceKind?: BounceKind }) {
  if (suppresses(event.type, event.bounceKind)) return false;
  return (company.replyWatch?.events.length ?? 0) >= MAX_EVENTS;
}

function selectCards(companies: readonly Company[], event: { type: Kind; email: string; cardId: string; bounceKind?: BounceKind }) {
  const matches = companies.filter((company) => personEmail(company) === event.email);
  if (suppresses(event.type, event.bounceKind)) return matches;
  if (event.cardId) {
    const card = companies.find((company) => company.id === event.cardId);
    if (!card || personEmail(card) !== event.email) return [];
    return [card];
  }
  if (matches.length === 1) return matches;
  return matches.length > 1 ? null : [];
}

function storedKind(type: Kind): OutreachEvent["type"] {
  if (type === "reply") return "replied";
  if (type === "opt-out") return "opted_out";
  return "bounced";
}

function eventIdentity(type: Kind, messageId: string, upgrade: boolean) {
  const safe = messageId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "id";
  return `rw-${type}-${upgrade ? "company" : "event"}-${safe}`.slice(0, 160);
}

function loggedEvent(event: WatchEvent, upgrade: boolean): ReplyWatchEvent {
  const logged: ReplyWatchEvent = {
    type: event.type,
    at: event.at,
    messageId: event.messageId,
    recordedAt: event.recordedAt,
  };
  if (event.rawAt) logged.rawAt = event.rawAt;
  if (event.removeCompany) logged.removeCompany = true;
  if (event.mailbox) logged.mailbox = event.mailbox;
  if (event.threadId) logged.threadId = event.threadId;
  if (event.evidence) logged.evidence = event.evidence;
  if (event.bounceKind) logged.bounceKind = event.bounceKind;
  if (event.bounceCode) logged.bounceCode = event.bounceCode;
  if (event.writer) logged.writer = event.writer;
  if (upgrade) logged.removeCompany = true;
  return logged;
}

/**
 * Appends one event. Earlier events are copied and not edited.
 * A stop already on the record stays. An opt-out scope only widens to company.
 * A soft bounce does not set the permanent bounce stop.
 */
export function applyReplyWatch(
  company: Company,
  existing: OutreachRecord | null,
  event: WatchEvent,
): { company: Company; record: OutreachRecord } {
  const priors = company.replyWatch?.events ?? [];
  const upgrade = event.type === "opt-out" && event.removeCompany === true && replyWatchDuplicate(priors, { ...event, removeCompany: false }) && !replyWatchDuplicate(priors, event);
  const record: OutreachRecord = existing
    ? { ...existing, events: [...existing.events] }
    : { cardId: company.id, touches: 0, events: [] };
  const stored = {
    eventId: eventIdentity(event.type, event.messageId, upgrade),
    type: storedKind(event.type),
    at: event.at,
    messageId: event.messageId,
    recordedAt: event.recordedAt,
  } as OutreachEvent & {
    recordedAt: string;
    rawAt?: string;
    mailbox?: string;
    evidence?: string;
    bounceKind?: BounceKind;
    bounceCode?: string;
    writer?: string;
  };
  if (event.rawAt) stored.rawAt = event.rawAt;
  if (event.mailbox) stored.mailbox = event.mailbox;
  if (event.threadId) stored.threadId = event.threadId;
  if (event.evidence) stored.evidence = event.evidence;
  if (event.bounceKind) stored.bounceKind = event.bounceKind;
  if (event.bounceCode) stored.bounceCode = event.bounceCode;
  if (event.writer) stored.writer = event.writer;
  if (event.type === "reply") {
    if (!record.repliedAt) record.repliedAt = event.at;
  } else if (event.type === "bounce") {
    if (event.bounceKind !== "soft" && !record.bouncedAt) {
      record.bouncedAt = event.at;
      record.bouncedEmail = personEmail(company);
    }
  } else {
    const scope = event.removeCompany ? "company" : "person";
    stored.optOutScope = scope;
    stored.optOutSource = "reply";
    if (!record.optedOutAt) {
      record.optedOutAt = event.at;
      record.optOutScope = scope;
      record.optOutSource = "reply";
    } else if (scope === "company" && record.optOutScope !== "company") {
      record.optOutScope = "company";
    }
  }
  record.events.push(stored);
  return {
    company: {
      ...company,
      replyWatch: { events: [...priors, loggedEvent(event, upgrade)] },
    },
    record,
  };
}

/** Hosts that are not a company. A company-wide stop is never keyed on one of these. */
const FREE_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "mail.com",
]);

function isFreeMailDomain(domain: string) {
  const host = normalizeDomain(domain);
  if (!host) return false;
  if (FREE_MAIL_DOMAINS.has(host)) return true;
  const [brand, ...rest] = host.split(".");
  if (!brand || rest.length === 0 || rest.length > 2) return false;
  return brand === "yahoo" || brand === "hotmail" || brand === "outlook" || brand === "live";
}

/**
 * Address-level writes the mail host plus the address. The send gate matches that address on any company domain.
 * Company-wide writes an empty email on the mail host only when that host is a company domain,
 * then the same empty-email entry on each matched card's company domain. A free-mail host is never company-wide.
 */
async function writeSuppression(
  email: string,
  companyWide: boolean,
  reason: "unsubscribe" | "dont-contact",
  cards: readonly Company[] = [],
) {
  const host = normalizeDomain(email);
  if (!host) throw new Error("domain");
  const today = edmontonToday();
  const hostWide = companyWide && !isFreeMailDomain(host);
  await appendDoNotContact({
    domain: host,
    email: hostWide ? "" : email,
    reason,
    today,
    // Opt-out omits consent. appendDoNotContact copies it onto the list, as recordOptOut does, and does not write the card.
    // A hard bounce is the same list with no consent copy.
    ...(reason === "unsubscribe" ? {} : { consent: null }),
  });
  if (!companyWide) return;
  const seen = new Set<string>(hostWide ? [host] : []);
  for (const card of cards) {
    const domain = normalizeDomain(card.domain);
    if (!domain || isFreeMailDomain(domain) || seen.has(domain)) continue;
    seen.add(domain);
    await appendDoNotContact({
      domain,
      email: "",
      reason: "unsubscribe",
      today,
    });
  }
}

async function logUnmatched(redis: LeadsRedis, event: WatchEvent, reason: string) {
  const line = JSON.stringify({
    reason,
    type: event.type,
    email: event.email,
    messageId: event.messageId,
    at: event.at,
    recordedAt: event.recordedAt,
    ...(event.rawAt ? { rawAt: event.rawAt } : {}),
    ...(event.removeCompany ? { removeCompany: true } : {}),
    ...(event.bounceKind ? { bounceKind: event.bounceKind } : {}),
    ...(event.mailbox ? { mailbox: event.mailbox } : {}),
    ...(event.threadId ? { threadId: event.threadId } : {}),
    ...(event.evidence ? { evidence: event.evidence } : {}),
    ...(event.bounceCode ? { bounceCode: event.bounceCode } : {}),
    ...(event.writer ? { writer: event.writer } : {}),
  });
  if (typeof redis.rpush === "function") {
    await redis.rpush(REPLY_WATCHER_UNMATCHED_KEY, line);
    return;
  }
  await redis.lpush(REPLY_WATCHER_UNMATCHED_KEY, line);
}

function readWatch(row: Record<string, unknown>, now: number, lenient: boolean): { event: WatchEvent | null; field?: string; unknown?: boolean } {
  const unknown = Object.keys(row).find((key) => !ALLOWED.has(key));
  if (typeof row.type !== "string" || !KINDS.has(row.type)) return { event: null, field: "type" };
  const type = row.type as Kind;
  const email = emailAddress(row.email);
  if (!email) return { event: null, field: "email" };
  let cardId = "";
  if ("cardId" in row && row.cardId != null && row.cardId !== "") {
    cardId = text(row.cardId);
    if (!CARD_ID.test(cardId)) {
      if (!lenient) return { event: null, field: "cardId", unknown: Boolean(unknown) };
      cardId = "";
    }
  }
  const messageId = text(row.messageId);
  if (!messageId || messageId.length > 2000) return { event: null, field: "messageId", unknown: Boolean(unknown) };
  const timed = eventTime(row.at, now);
  const bounceKind = bounceKindOf(row.bounceKind, type, row.bounceCode);
  let removeCompany = false;
  if ("removeCompany" in row && row.removeCompany != null) {
    if (typeof row.removeCompany !== "boolean" || (row.removeCompany && type !== "opt-out")) {
      if (!lenient) return { event: null, field: "removeCompany", unknown: Boolean(unknown) };
    } else {
      removeCompany = row.removeCompany === true;
    }
  }
  if (row.bounceKind != null && row.bounceKind !== "" && !bounceKind && !lenient) {
    return { event: null, field: "bounceKind", unknown: Boolean(unknown) };
  }
  const event: WatchEvent = {
    type,
    email,
    cardId,
    at: timed.at,
    messageId,
    recordedAt: new Date(now).toISOString(),
  };
  if (timed.rawAt) event.rawAt = timed.rawAt;
  if (removeCompany) event.removeCompany = true;
  const mailbox = clip(row.mailbox);
  const threadId = clip(row.threadId);
  const evidence = clip(row.evidence);
  const bounceCode = clip(row.bounceCode);
  const writer = clip(row.writer);
  if (mailbox) event.mailbox = mailbox;
  if (threadId) event.threadId = threadId;
  if (evidence) event.evidence = evidence;
  if (bounceKind) event.bounceKind = bounceKind;
  if (bounceCode) event.bounceCode = bounceCode;
  if (writer) event.writer = writer;
  if (unknown) return { event, field: /^[A-Za-z0-9_-]{1,40}$/.test(unknown) ? unknown : "body", unknown: true };
  return { event };
}

export async function handleReplyWatcher(request: Request) {
  const started = Date.now();
  let cardId = "";
  const finish = (status: number, body: unknown) => {
    console.info(JSON.stringify({ replyWatcher: "write", cardId, status, ms: Date.now() - started }));
    return json(body, status);
  };
  try {
    if (request.method !== "POST") return finish(405, { error: "Method not allowed" });
    if (!bearerConfigured(request.headers.get("authorization"), process.env[REPLY_WATCHER_WRITE_TOKEN_ENV])) {
      return finish(401, { error: "Unauthorized" });
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return finish(415, { error: "Unsupported media type" });
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_BODY_BYTES) return finish(413, { error: "Payload too large" });
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return finish(400, { error: "invalid", field: "body" });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return finish(400, { error: "invalid", field: "body" });
    const row = payload as Record<string, unknown>;
    const now = Date.now();
    const type = typeof row.type === "string" && KINDS.has(row.type) ? (row.type as Kind) : "";
    const email = emailAddress(row.email);
    const earlyKind = bounceKindOf(row.bounceKind, type, row.bounceCode);
    const redis = await getRedisClient();
    if (!redis) return finish(503, { error: "Unavailable", retryable: true });
    if (type && email && suppresses(type, earlyKind)) {
      try {
        await writeSuppression(email, type === "opt-out" && row.removeCompany === true, type === "opt-out" ? "unsubscribe" : "dont-contact");
      } catch {
        return finish(503, { error: "Unavailable", retryable: true });
      }
    }
    const lenient = Boolean(type && email && suppresses(type, earlyKind));
    const parsed = readWatch(row, now, lenient);
    if (!parsed.event) {
      if (lenient && type && email) {
        const timed = eventTime(row.at, now);
        const kept: WatchEvent = {
          type,
          email,
          cardId: "",
          at: timed.at,
          messageId: text(row.messageId).slice(0, 2000),
          recordedAt: new Date(now).toISOString(),
        };
        if (timed.rawAt) kept.rawAt = timed.rawAt;
        if (earlyKind) kept.bounceKind = earlyKind;
        const bounceCode = clip(row.bounceCode);
        if (bounceCode) kept.bounceCode = bounceCode;
        await logUnmatched(redis, kept, parsed.field ?? "invalid");
        return finish(200, { ok: true, type, unmatched: true });
      }
      return finish(400, { error: "invalid", field: parsed.field ?? "body" });
    }
    const event = parsed.event;
    if (parsed.unknown && !suppresses(event.type, event.bounceKind)) {
      return finish(400, { error: "invalid", field: parsed.field ?? "body" });
    }
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return finish(503, { error: "Unavailable", retryable: true });
    const selected = selectCards(loaded.book.companies, event);
    if (selected === null) return finish(409, { error: "ambiguous-recipient" });
    if (event.type === "opt-out" && event.removeCompany && selected.length > 0) {
      try {
        await writeSuppression(event.email, true, "unsubscribe", selected);
      } catch {
        return finish(503, { error: "Unavailable", retryable: true });
      }
    }
    if (selected.length === 0) {
      if (event.cardId && !suppresses(event.type, event.bounceKind)) {
        return finish(404, { error: "unknown-recipient" });
      }
      await logUnmatched(redis, event, "unmatched");
      return finish(200, { ok: true, type: event.type, unmatched: true });
    }
    const capped = selected.filter((company) => capBlocks(company, event) && !replyWatchDuplicate(company.replyWatch?.events ?? [], event));
    if (capped.length === selected.length) return finish(409, { error: "event-cap" });
    const pending = new Map<string, Company>();
    const records = new Map<string, OutreachRecord>();
    const noted: Company[] = [];
    let wrote = 0;
    for (const card of [...selected].sort((left, right) => left.id.localeCompare(right.id))) {
      const outcome = await withOutreachLock(redis, card.id, async () => {
        const fresh = await loadBook();
        if (fresh.storage !== "redis") return null;
        const company = fresh.book.companies.find((item) => item.id === card.id);
        if (!company || personEmail(company) !== event.email) return { skip: true as const };
        const existing = await readOutreachRecord(redis, card.id);
        const bookDup = replyWatchDuplicate(company.replyWatch?.events ?? [], event);
        const outDup = replyWatchDuplicate(existing?.events ?? [], event);
        if ((bookDup && outDup) || (capBlocks(company, event) && !bookDup)) return { skip: true as const };
        const applied = applyReplyWatch(company, existing, event);
        return {
          skip: false as const,
          writeBook: !bookDup,
          note: !outDup,
          company: bookDup ? company : applied.company,
          record: outDup ? existing : applied.record,
        };
      });
      if (!outcome) return finish(503, { error: "Unavailable", retryable: true });
      if (outcome.skip || !outcome.record) continue;
      if (outcome.writeBook && outcome.company) pending.set(card.id, outcome.company);
      if (outcome.note && outcome.company) noted.push(outcome.company);
      records.set(card.id, outcome.record);
      wrote += 1;
    }
    if (wrote === 0) {
      cardId = selected[0]?.id ?? "";
      return finish(200, { ok: true, cardId, cardIds: selected.map((item) => item.id), type: event.type, duplicate: true });
    }
    if (pending.size > 0) {
      const fresh = await loadBook();
      if (fresh.storage !== "redis") return finish(503, { error: "Unavailable", retryable: true });
      const companies = fresh.book.companies.map((item) => pending.get(item.id) ?? item);
      await saveBook({ ...fresh.book, companies });
    }
    if (!redis.hset) return finish(503, { error: "Unavailable", retryable: true });
    for (const [id, record] of records) {
      if (!record) continue;
      await redis.hset(HUNTER_OUTREACH_KEY, { [id]: JSON.stringify(record) });
    }
    const cardIds = [...pending.keys()].sort();
    cardId = cardIds[0] ?? selected[0]?.id ?? "";
    const outcomeName = event.type === "reply" ? "replied" : event.type === "opt-out" ? "opted-out" : "bounced";
    try {
      for (const company of noted) await recordLeadOutcome(company, outcomeName, event.at);
    } catch (error) {
      console.error("[leads] outcome was not recorded", error instanceof Error ? error.name : "error");
    }
    return finish(200, { ok: true, cardId, cardIds, type: event.type, duplicate: false });
  } catch {
    return finish(503, { error: "Unavailable", retryable: true });
  }
}
