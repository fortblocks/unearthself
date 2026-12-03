/**
 * Reply Watcher writes one inbox event onto one person.
 * Method: POST
 * Route: /api/hunter/reply-watcher
 * Header name: Authorization. Scheme: Bearer. The token value stays in REPLY_WATCHER_WRITE_TOKEN.
 * Content-Type: application/json
 * One event per request: a reply, an opt-out, or a bounce.
 * The person is the card whose email matches. When cardId is sent, that card must match too.
 * {
 *   "type": "reply",
 *   "email": "ada@northwind.example",
 *   "cardId": "C-1204",
 *   "at": "2026-12-03T18:04:00.000Z",
 *   "messageId": "18c5f3a1b2c3d4e5"
 * }
 * An opt-out stops that person. removeCompany true on an opt-out is the only company-wide stop.
 * The event is stored on that card through saveBook. The same Gmail message id posted again changes nothing.
 * Stop flags the send path already reads (repliedAt, bouncedAt, optedOutAt, the do-not-contact list) are set for that person.
 * This route does not send, reply, or draft. This file does not set the token.
 */

import { bearerConfigured } from "./hunter-read.ts";
import {
  HUNTER_OUTREACH_KEY,
  readOutreachRecord,
  withOutreachLock,
  type OutreachEvent,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { appendDoNotContact } from "./leads-hunter.ts";
import { getRedisClient, loadBook, saveBook } from "./leads-book.ts";

export const REPLY_WATCHER_WRITE_TOKEN_ENV = "REPLY_WATCHER_WRITE_TOKEN";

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
const CARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const KINDS = new Set(["reply", "opt-out", "bounce"]);
const ALLOWED = new Set(["type", "email", "cardId", "at", "messageId", "removeCompany"]);

type Kind = "reply" | "opt-out" | "bounce";

type WatchEvent = {
  type: Kind;
  at: string;
  messageId: string;
  removeCompany?: boolean;
};

type WatchRequest = WatchEvent & {
  email: string;
  cardId: string;
};

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function emailAddress(value: unknown) {
  const email = text(value).toLowerCase();
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@") || at === email.length - 1) return "";
  if (email.length > 200 || /\s/.test(email)) return "";
  return email;
}

function eventTime(value: unknown, now: number) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return "";
  const time = new Date(raw).getTime();
  if (!Number.isFinite(time)) return "";
  if (time < now - 30 * DAY_MS || time > now + 10 * 60 * 1000) return "";
  return new Date(time).toISOString();
}

function readWatch(row: Record<string, unknown>, now: number): { value: WatchRequest | null; field?: string } {
  for (const key of Object.keys(row)) {
    if (!ALLOWED.has(key)) return { value: null, field: /^[A-Za-z0-9_-]{1,40}$/.test(key) ? key : "body" };
  }
  if (typeof row.type !== "string" || !KINDS.has(row.type)) return { value: null, field: "type" };
  const type = row.type as Kind;
  const email = emailAddress(row.email);
  if (!email) return { value: null, field: "email" };
  let cardId = "";
  if ("cardId" in row) {
    cardId = text(row.cardId);
    if (!CARD_ID.test(cardId)) return { value: null, field: "cardId" };
  }
  const at = eventTime(row.at, now);
  if (!at) return { value: null, field: "at" };
  const messageId = text(row.messageId);
  if (!MESSAGE_ID.test(messageId)) return { value: null, field: "messageId" };
  if ("removeCompany" in row) {
    if (typeof row.removeCompany !== "boolean") return { value: null, field: "removeCompany" };
    if (row.removeCompany && type !== "opt-out") return { value: null, field: "removeCompany" };
  }
  const event: WatchRequest = { type, email, cardId, at, messageId };
  if (row.removeCompany === true) event.removeCompany = true;
  return { value: event };
}

function personEmail(company: Company) {
  return company.email.trim().toLowerCase();
}

function matchPerson(companies: readonly Company[], email: string, cardId: string) {
  if (cardId) {
    const card = companies.find((company) => company.id === cardId);
    if (!card || personEmail(card) !== email) return { company: null, error: "unknown-recipient" as const };
    return { company: card, error: "" as const };
  }
  const matches = companies.filter((company) => personEmail(company) === email);
  if (matches.length === 0) return { company: null, error: "unknown-recipient" as const };
  if (matches.length > 1) return { company: null, error: "ambiguous-recipient" as const };
  return { company: matches[0], error: "" as const };
}

function bookHasMessage(company: Company, messageId: string) {
  return (company.replyWatch?.events ?? []).some((event) => event.messageId === messageId);
}

function outreachHasMessage(record: OutreachRecord | null, messageId: string) {
  return (record?.events ?? []).some((event) => event.messageId === messageId);
}

function storedKind(type: Kind): OutreachEvent["type"] {
  if (type === "reply") return "replied";
  if (type === "opt-out") return "opted_out";
  return "bounced";
}

/** The card log plus the stop fields send checks already read. Drafts on the record are left as they were. */
export function applyReplyWatch(
  company: Company,
  existing: OutreachRecord | null,
  event: WatchEvent,
): { company: Company; record: OutreachRecord } {
  const record: OutreachRecord = existing
    ? { ...existing, events: [...existing.events] }
    : { cardId: company.id, touches: 0, events: [] };
  const stored: OutreachEvent = {
    eventId: `rw-${event.messageId}`.slice(0, 160),
    type: storedKind(event.type),
    at: event.at,
    messageId: event.messageId,
  };
  if (event.type === "reply") {
    if (!record.repliedAt) record.repliedAt = event.at;
  } else if (event.type === "bounce") {
    if (!record.bouncedAt) {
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
  const logged: WatchEvent = { type: event.type, at: event.at, messageId: event.messageId };
  if (event.removeCompany) logged.removeCompany = true;
  return {
    company: {
      ...company,
      replyWatch: { events: [...(company.replyWatch?.events ?? []), logged] },
    },
    record,
  };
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
    const parsed = readWatch(payload as Record<string, unknown>, Date.now());
    if (!parsed.value) return finish(400, { error: "invalid", field: parsed.field ?? "body" });
    const event = parsed.value;
    const redis = await getRedisClient();
    if (!redis) return finish(503, { error: "Unavailable", retryable: true });
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return finish(503, { error: "Unavailable", retryable: true });
    const matched = matchPerson(loaded.book.companies, event.email, event.cardId);
    if (!matched.company) {
      const status = matched.error === "ambiguous-recipient" ? 409 : 404;
      return finish(status, { error: matched.error });
    }
    cardId = matched.company.id;
    if ((matched.company.replyWatch?.events.length ?? 0) >= MAX_EVENTS && !bookHasMessage(matched.company, event.messageId)) {
      return finish(409, { error: "event-cap" });
    }
    const outcome = await withOutreachLock(redis, cardId, async () => {
      const fresh = await loadBook();
      if (fresh.storage !== "redis") return { status: 503 as const, body: { error: "Unavailable", retryable: true } };
      const company = fresh.book.companies.find((item) => item.id === cardId);
      if (!company || personEmail(company) !== event.email) {
        return { status: 404 as const, body: { error: "unknown-recipient" } };
      }
      const existing = await readOutreachRecord(redis, cardId);
      const onBook = bookHasMessage(company, event.messageId);
      const onOutreach = outreachHasMessage(existing, event.messageId);
      if (onBook && onOutreach) {
        return { status: 200 as const, body: { ok: true, cardId, type: event.type, duplicate: true } };
      }
      if ((company.replyWatch?.events.length ?? 0) >= MAX_EVENTS && !onBook) {
        return { status: 409 as const, body: { error: "event-cap" } };
      }
      const applied = applyReplyWatch(company, existing, event);
      if (!onOutreach && event.type === "opt-out") {
        try {
          await appendDoNotContact({
            domain: company.domain,
            email: event.removeCompany ? "" : company.email,
            reason: "unsubscribe",
            today: edmontonToday(),
            // Person scope copies this card only. Company scope omits consent so the
            // domain list the desk stop already uses is copied.
            ...(event.removeCompany ? {} : { consent: company.consent ?? null }),
          });
        } catch {
          return { status: 503 as const, body: { error: "Unavailable", retryable: true } };
        }
      }
      if (!onBook) {
        const companies = fresh.book.companies.map((item) => (item.id === cardId ? applied.company : item));
        await saveBook({ ...fresh.book, companies });
      }
      if (!onOutreach) {
        if (!redis.hset) return { status: 503 as const, body: { error: "Unavailable", retryable: true } };
        await redis.hset(HUNTER_OUTREACH_KEY, { [cardId]: JSON.stringify(applied.record) });
      }
      return { status: 200 as const, body: { ok: true, cardId, type: event.type, duplicate: false } };
    });
    if (!outcome) return finish(503, { error: "Unavailable", retryable: true });
    return finish(outcome.status, outcome.body);
  } catch {
    return finish(503, { error: "Unavailable", retryable: true });
  }
}
