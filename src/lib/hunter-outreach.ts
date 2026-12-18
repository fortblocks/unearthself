/**
 * Coco's write route and the card views behind it.
 * Outreach lives in its own hash so a desk save cannot wipe it.
 * Unsubscribe links are signed with a key derived from HUNTER_WRITE_TOKEN.
 * HUNTER_UNSUBSCRIBE_KEY_RING verifies links signed by a previous token for 60 days after that token was retired.
 * HUNTER_WRITE_TOKEN_PREVIOUS is not a verification key.
 * A bearer token can draft. It cannot record a send. Chris records a send from /admin.
 */

import { createHash, createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { getRedisClient, loadBook, saveBook, type LeadsRedis } from "./leads-book.ts";
import { bearerConfigured } from "./hunter-read.ts";
import { consentHistoryPointer, consentSendSnapshot, consentSendSnapshotHash } from "./lead-consent-evidence.ts";
import { reconciledApolloCasl } from "./apollo-consent.ts";
import { isContactReady } from "./hunter-cap.ts";
import {
  appendDoNotContact,
  cardBriefSegment,
  loadDoNotContact,
} from "./leads-hunter.ts";
import { dncBlocks, type DncEntry, type DncReason, type PipelineMark } from "./hunter-phase.ts";
import { noHookBodyHasRetiredOpener, noHookSlotFilled, OLD_OPENER_REASON } from "./coco-no-hook.ts";
import {
  draftLeaksInternal,
  draftMentionsTessAndI,
  emDashOutsideQuotes,
  greetingNameCheck,
  isSourcedFact,
  letterSpecifics,
  letterVoiceReference,
  NEEDS_RESEARCH_REASON,
  usableFirstName,
} from "./coco-letter.ts";
import { setCocoDraftStatus } from "./coco-draft-server.ts";
import { normalizeIntro, normalizeSignOff } from "./letter-wording.ts";
import { noteCocoWakeFailure } from "./coco-wake.ts";
import { humanizerCheck, type LetterReference } from "./humanizer.ts";
import { approvedVariantCheck, isApprovedVariantId, isNoHookVariantId } from "./coco-variants.ts";
import { draftTrackingFields, type PerformanceTags } from "./campaign-tracking.ts";
import { logCompliance, routeCompliance, storeComplianceStamps } from "./compliance-route.ts";
import { NO_HOOK_DRIFT_CHECK, noHookDriftCheck, noHookSlotsAllowPreClear, noHookTemplateMatches } from "./no-hook-match.ts";
import { draftHasPrice, draftProblems } from "./lead-copy.ts";
import {
  edmontonToday,
  hasAccess,
  normalizeDomain,
  scoreCompany,
  type Company,
} from "./lead-score.ts";
import { COUNTRY_HOLD_REASON, countryHoldReason } from "../data/hunter-profile.ts";
import { isTestCard } from "./test-card.ts";
import { countHeldNoEmail, hasUsableEmail } from "./usable-email.ts";
import {
  BADLANDS_FOOTER_CHOICE,
  OUTREACH_PHONE_LINE,
  SEND_DISABLED,
  SEND_IMPOSSIBLE_COPY,
  cocoBlockCopy,
  draftEditWarnings,
  draftRejectionCheck,
  draftRejectionReason,
  emailableLead,
  escapeHtml,
  unsubscribeHtml,
  unsubscribePlain,
  type BadlandsFooterChoice,
} from "./outreach-desk.ts";
import { HUMAN_SEND_LOG_KEY, QA_LOG_KEY } from "./hunter-config.ts";
import { qaLogLine, readStoredQa, runQaScript, type QaCheckInput, type QaContact, type QaResult } from "./qa-script.ts";

export {
  BADLANDS_BUSINESS_LINE,
  BADLANDS_FOOTER_CHOICE,
  OUTREACH_EMAIL_ADDRESS,
  OUTREACH_FOOTER_SITE_LABEL,
  OUTREACH_FOOTER_SITE_URL,
  OUTREACH_PHONE_LINE,
  OUTREACH_SENDER_LINE,
  OUTREACH_SIGNATORY_NAME,
  OUTREACH_SIGNATORY_TITLE,
  OUTREACH_SOLICITATION_LINE,
  RETIRED_SENDER_LINE,
  SEND_DISABLED,
  SEND_IMPOSSIBLE_COPY,
  UNSUBSCRIBE_NOTICE,
  cocoBlockCopy,
  draftEditWarnings,
  draftRejectionCheck,
  draftRejectionReason,
  emailableLead,
  ensureUnsubscribeLink,
  escapeHtml,
  footerSiteHtml,
  letterWithoutUnsubscribe,
  outreachFooterPlainLines,
  outreachFooterPreview,
  sendingOffDeskLine,
  unsubscribeBlock,
  unsubscribeHtml,
  unsubscribePlain,
  type BadlandsFooterChoice,
} from "./outreach-desk.ts";

export const HUNTER_OUTREACH_KEY = "unearth:hunter:outreach:v1";
export const FROM_ADDRESS = "chris@badlandsbootcamp.com";
export const UNSUBSCRIBE_INFO = "unearth-unsubscribe-v1";
export const UNSUBSCRIBE_ORIGIN = "https://www.unearthself.xyz";

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 8192;
const MAX_EVENTS = 50;
const LOCK_TTL_SECONDS = 10;
const LOCK_RETRIES = 3;
const LOCK_WAIT_MS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASE_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

const EVENT_TYPES = [
  "sent",
  "followup_sent",
  "replied",
  "opted_out",
  "bounced",
  "booked",
  "drafting",
  "drafted",
  "send_approved",
  "draft_skipped",
  "send_withdrawn",
] as const;
type EventType = (typeof EVENT_TYPES)[number];

/** Statuses a bearer token must not record. Chris's dashboard send records these. */
export const BOT_CANNOT_RECORD_SEND = ["sent", "followup_sent", "send_approved", "send_withdrawn"] as const;

/** Body of the 403 a bot gets when it posts one of those statuses. */
export const BOT_SEND_RECORD_ERROR = "Sends are recorded only by Chris's dashboard send.";

const REPLY_TYPES = ["positive", "neutral", "negative", "auto_reply", "referral"] as const;
type ReplyType = (typeof REPLY_TYPES)[number];

const REPLY_RANK: Record<Exclude<ReplyType, "auto_reply">, number> = {
  negative: 1,
  neutral: 2,
  positive: 3,
  referral: 4,
};

const KNOWN_FIELDS = new Set([
  "eventId",
  "cardId",
  "type",
  "at",
  "touch",
  "experimentId",
  "variantId",
  "threadId",
  "messageId",
  "fromAddress",
  "edited",
  "replyType",
  "optOutScope",
  "consentBasis",
  "emailSource",
  "subject",
  "body",
  "sources",
  "note",
  "reason",
  "checked",
]);

const FIELDS_FOR: Record<EventType, string[]> = {
  sent: ["touch", "experimentId", "variantId", "threadId", "messageId", "fromAddress", "edited", "consentBasis", "emailSource", "subject", "body", "note"],
  followup_sent: ["touch", "experimentId", "variantId", "threadId", "messageId", "fromAddress", "edited", "subject", "body", "note"],
  replied: ["replyType", "messageId", "note"],
  opted_out: ["optOutScope", "messageId", "note"],
  bounced: ["messageId", "note"],
  booked: ["messageId", "note"],
  drafting: ["touch"],
  drafted: ["touch", "subject", "body", "variantId", "experimentId", "sources", "checked"],
  send_approved: ["touch", "subject", "body"],
  draft_skipped: ["touch", "reason"],
  send_withdrawn: ["touch"],
};

const CLAIM_MS = 15 * 60 * 1000;
const WEBHOOK_TIMEOUT_MS = 2500;

const SKIP_RULES = [
  "contact-ready",
  "review",
  "already-sent",
  "pipeline",
  "do-not-contact",
  "no-unsolicited",
  "stale",
  "apollo-unverified",
  "email-mx",
  "email-blank",
  "bounced-email",
  "no-unsubscribe-link",
  COUNTRY_HOLD_REASON,
] as const;

type SkipRule = (typeof SKIP_RULES)[number];

export type OutreachEvent = {
  eventId: string;
  type: EventType;
  at: string;
  touch?: number;
  experimentId?: string;
  variantId?: string;
  threadId?: string;
  messageId?: string;
  fromAddress?: string;
  edited?: boolean;
  replyType?: ReplyType;
  optOutScope?: "person" | "company";
  optOutSource?: "reply" | "link";
  consentBasis?: "public-page" | "apollo-decision-5";
  emailSource?: string;
  /** Consent record version this send relied on. Server stamp, not a client value. */
  consentRecordedAt?: string;
  consentHash?: string;
  /** Canonical JSON of the consent record at send time, including writer, time, and evidence. */
  consentCopy?: string;
  /** SHA-256 of consentCopy. */
  consentCopyHash?: string;
  /** history.length at send time. The current stamp is stored at this index on the next edit. -1 when there was no record. */
  consentHistoryIndex?: number;
  /** recordedAt of the stamp this send used. */
  consentHistoryRecordedAt?: string;
  /** False when the card was still there and had no open conflict. Omitted when the card was gone. */
  conflictOpen?: boolean;
  /** "removed" when the card was gone after send. Never stored together with conflictOpen false. */
  consentCard?: "removed";
  note?: string;
  reason?: string;
};

type SentCopy = { subject: string; body: string; at: string };
type DraftClaim = { eventId: string; at: string };

/** A page Coco cited for this draft. It is not part of the email. */
export type DraftSource = { url: string; note?: string };

const MAX_DRAFT_SOURCES = 10;
const MAX_SOURCE_URL = 500;
const MAX_SOURCE_NOTE = 200;

type OutreachDraft = {
  subject?: string;
  body?: string;
  editedSubject?: string;
  editedBody?: string;
  variantId?: string;
  experimentId?: string;
  /** Staged-campaign tags. Set by the server when a draft is stored with tracking. Not a webhook field. */
  campaignId?: string;
  segment?: string;
  geoBucket?: string;
  headcountBand?: string;
  hookQuality?: string;
  draftedAt?: string;
  problems?: string[];
  claim?: DraftClaim;
  sent?: SentCopy;
  /** True when this desk added the plain-text unsubscribe URL to the draft. */
  unsubscribeAppended?: boolean;
  /** Replaced wholesale by the next drafted event. A desk edit does not change it. */
  sources?: DraftSource[];
  /** Section 4 gate. True only when the reject list is clear. */
  humanizerPass?: boolean;
  humanizerNotes?: string[];
  /** Site predraft used the no-hook slot. Cleared when a sourced fact replaces the letter. */
  noHook?: boolean;
  /** Latest deterministic QA script result. Absent until a checked draft is stored. */
  qa?: QaResult;
};

/** A no-hook letter that was not v2. The active draft is left in place. This copy is the history. */
export type RetiredDraft = {
  at: string;
  touch: 1 | 2 | 3;
  subject: string;
  body: string;
  reason: typeof NO_HOOK_DRIFT_CHECK;
};

type OutreachQueue = { queuedAt: string; queuedBy: string };

export type SendApproved = {
  eventId: string;
  touch: number;
  subject: string;
  body: string;
  at: string;
};

type DraftSkipped = { reason: string; touch: number; at: string };

/** The last rejected write-back. The check is a short code. The draft text is not stored. */
type DraftRejected = { at: string; check: string };

export type OutreachRecord = {
  cardId: string;
  domain?: string;
  email?: string;
  experimentId?: string;
  variantId?: string;
  threadId?: string;
  consentBasis?: "public-page" | "apollo-decision-5";
  emailSource?: string;
  edited?: boolean;
  firstSentAt?: string;
  lastSentAt?: string;
  touches: number;
  repliedAt?: string;
  replyType?: ReplyType;
  optedOutAt?: string;
  optOutScope?: "person" | "company";
  optOutSource?: "reply" | "link";
  bouncedAt?: string;
  bouncedEmail?: string;
  bookedAt?: string;
  queue?: OutreachQueue;
  sendApproved?: SendApproved;
  draftSkipped?: DraftSkipped;
  /** Set when Archer's research wake was accepted. Absent until that call succeeds. */
  archerWokenAt?: string;
  /** Set when Archer reports no usable fact. The research wake does not run again. */
  researchedNoFact?: ResearchedNoFact;
  draftRejected?: DraftRejected;
  drafts?: Partial<Record<"1" | "2" | "3", OutreachDraft>>;
  /** Old no-hook letters kept when a stored draft is not the v2 template. Nothing here is deleted. */
  retiredDrafts?: RetiredDraft[];
  events: OutreachEvent[];
};

export type ResearchedNoFact = {
  reason: string;
  checkedOn: string;
  at: string;
};

type ParsedEvent = {
  eventId: string;
  cardId: string;
  type: EventType;
  at: string;
  touch?: number;
  experimentId?: string;
  variantId?: string;
  threadId?: string;
  messageId?: string;
  fromAddress?: string;
  edited?: boolean;
  replyType?: ReplyType;
  optOutScope?: "person" | "company";
  consentBasis?: "public-page" | "apollo-decision-5";
  emailSource?: string;
  consentRecordedAt?: string;
  consentHash?: string;
  consentCopy?: string;
  consentCopyHash?: string;
  consentHistoryIndex?: number;
  consentHistoryRecordedAt?: string;
  conflictOpen?: boolean;
  consentCard?: "removed";
  subject?: string;
  body?: string;
  sources?: DraftSource[];
  note?: string;
  reason?: string;
  /** True when Coco's Copy Humanizer pass is done. Only read on a drafted event. */
  checked?: boolean;
};

class InvalidParam extends Error {
  field: string;
  constructor(field: string) {
    super(field);
    this.field = field;
  }
}

function json(body: unknown, status: number, extra?: Record<string, string>) {
  return Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
}

function rejectionCopy(payload: unknown): { subject?: string; body?: string } | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const row = payload as Record<string, unknown>;
  const subject = typeof row.subject === "string" ? row.subject : undefined;
  const body = typeof row.body === "string" ? row.body : undefined;
  if (!subject && !body) return undefined;
  return { subject, body };
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function outreachLockKey(cardId: string) {
  return `unearth:hunter:outreach:lock:v1:${cardId}`;
}

function currentWriteToken() {
  const token = (process.env.HUNTER_WRITE_TOKEN ?? "").trim();
  return token.length >= 32 ? token : "";
}

/** HKDF so the write token itself is never the HMAC key. Empty salt, info is fixed. */
export function deriveUnsubscribeKey(writeToken: string): Buffer | null {
  const ikm = writeToken.trim();
  if (ikm.length < 32) return null;
  return Buffer.from(hkdfSync("sha256", Buffer.from(ikm), Buffer.alloc(0), Buffer.from(UNSUBSCRIBE_INFO), 32));
}

/** New links always use the current write token. The previous token is not a signing key. */
export function unsubscribeToken(cardId: string, writeToken: string): string | null {
  const key = deriveUnsubscribeKey(writeToken);
  if (!key || !cardId || cardId.length > 200) return null;
  const payload = Buffer.from(JSON.stringify({ id: cardId }), "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function unsubscribeUrl(cardId: string, writeToken = currentWriteToken()): string | null {
  const token = unsubscribeToken(cardId, writeToken);
  if (!token) return null;
  return `${UNSUBSCRIBE_ORIGIN}/u/${token}`;
}

/** Postal address on the unsubscribe page. The email footer uses OUTREACH_EMAIL_ADDRESS, which has no comma after Alberta. */
export const OUTREACH_POSTAL_ADDRESS = "356 4th Street West, Drumheller, Alberta, T0J 0Y3, Canada";

/** Second contact method on the unsubscribe page. The email footer links OUTREACH_FOOTER_SITE_URL. */
export const OUTREACH_SITE = "www.unearthself.xyz";

const OUTREACH_SITE_URL = "https://www.unearthself.xyz/";

/** Rejected stand-in. It is not the footer, and a body that contains it is not sent. */
export const OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER = "[SENDER IDENTIFICATION PENDING LEGAL]";

/**
 * Separate from the wording. Sending is on.
 * Each send still needs a staff press of Approve to send and passes every gate in assessOutreachSend.
 */
export const OUTREACH_SEND_ENABLED = true;

/** Used only for choice B. Empty, and unused while the choice is A. */
export const UNEARTH_FROM_ADDRESS = "";

const CHOICE_UNSET = Symbol("badlands-choice-unset");
let badlandsChoiceOverride: BadlandsFooterChoice | typeof CHOICE_UNSET = CHOICE_UNSET;
let unearthFromOverride: string | null = null;
let sendEnabledOverride: boolean | typeof CHOICE_UNSET = CHOICE_UNSET;

/** Tests only. Null uses BADLANDS_FOOTER_CHOICE. */
export function setBadlandsFooterChoiceForTests(value: BadlandsFooterChoice | null) {
  badlandsChoiceOverride = value === null ? CHOICE_UNSET : value;
}

/** Tests only. Null uses OUTREACH_SEND_ENABLED. */
export function setOutreachSendEnabledForTests(value: boolean | null) {
  sendEnabledOverride = value === null ? CHOICE_UNSET : value;
}

export function outreachSendEnabled(): boolean {
  return sendEnabledOverride === CHOICE_UNSET ? OUTREACH_SEND_ENABLED : sendEnabledOverride;
}

/** Tests only. Production reads UNEARTH_FROM_ADDRESS. */
export function setUnearthFromAddressForTests(value: string | null) {
  unearthFromOverride = value;
}

function effectiveBadlandsChoice(): BadlandsFooterChoice {
  return badlandsChoiceOverride === CHOICE_UNSET ? BADLANDS_FOOTER_CHOICE : badlandsChoiceOverride;
}

/** From address for a send. Choice B needs an @unearthself.xyz mailbox. Unset returns null. */
export function outreachSendFromAddress(choice = effectiveBadlandsChoice()): string | null {
  if (choice === "A") return FROM_ADDRESS;
  if (choice === "B") {
    const address = (unearthFromOverride ?? UNEARTH_FROM_ADDRESS).trim();
    if (!/^[^@\s]+@unearthself\.xyz$/i.test(address)) return null;
    return address;
  }
  return null;
}

export type OutreachFooterError = "send-disabled" | "sender-identification";

/**
 * The phone number has to be its own plain-text line.
 * "Phone: +1 403 823 0506" does not count. A missing number does not count.
 */
export function plainFooterHasPhoneLine(text: string) {
  return text.split("\n").includes(OUTREACH_PHONE_LINE);
}

/** Why a send must stop. The wording can be complete while OUTREACH_SEND_ENABLED is still false. */
export function outreachFooterError(body: string): OutreachFooterError | null {
  if (body.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER)) return "sender-identification";
  if (!outreachSendEnabled()) return SEND_DISABLED;
  return null;
}

/** A sample for Legal. Not used by a route, the card, or a send. Sending stays off. */
export function renderLegalReviewSample(link = "https://www.unearthself.xyz/u/example-not-a-live-link") {
  const letter = "Hello Alex,\n\nNorthwind Example is a made-up company, and Alex Rivera is not a real person. This note has not been sent.";
  const htmlFooter = unsubscribeHtml(link, "A");
  const textFooter = unsubscribePlain(link, "A");
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Sample outreach email</title></head>
<body>
<p><strong>Sample for Legal review.</strong> Choice A is in the footer. Sending is still off until Legal re-checks this sample and Chris gives a separate go. This was not sent.</p>
<p>From: ${FROM_ADDRESS}<br>To: Alex Rivera &lt;alex.rivera@northwind.example&gt;<br>Subject: A note for the Northwind team</p>
<p>${letter.replace(/\n\n/g, "</p><p>")}</p>
<p>${htmlFooter}</p>
</body>
</html>`;
  const text = `Sample for Legal review. Choice A is in the footer. Sending is still off until Legal re-checks this sample and Chris gives a separate go. This was not sent.

From: ${FROM_ADDRESS}
To: Alex Rivera <alex.rivera@northwind.example>
Subject: A note for the Northwind team

${letter}

${textFooter}
`;
  return { html, text };
}


/** Sign-off stored on letters drafted before Kind regards. Founding Partner now lives only in the footer. */
export const RETIRED_SIGN_OFF = "Christopher\nFounding Partner";

/** The close both letters use now. The footer is not part of it. */
export const CURRENT_SIGN_OFF = "Kind regards,\nChris";

/**
 * The letter Send uses. A stored opener or close is brought to the current wording.
 * The stored draft is not rewritten, and a footer is not removed. Send appends one.
 */
export function letterBodyForSend(body: string, link: string | null) {
  void link;
  return normalizeIntro(normalizeSignOff(body));
}

/** Name of the env var Chris sets. JSON array of { id, secret, retiredAt }. Unset or invalid is ignored. */
export const HUNTER_UNSUBSCRIBE_KEY_RING_ENV = "HUNTER_UNSUBSCRIBE_KEY_RING";

/** A retired signing key verifies for this long, including a key retired exactly this long ago. */
export const UNSUBSCRIBE_KEY_RING_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;

const KEY_RING_LIMIT = 8;

/**
 * Previous unsubscribe signing keys. Each entry is
 * { "id": string, "secret": "<the retired HUNTER_WRITE_TOKEN>", "retiredAt": "<ISO-8601>" }.
 * secret is at least 32 characters and is derived with the same HKDF as the current token.
 * A key verifies only when now - retiredAt is from 0 through 60 days. A missing field, a future
 * retiredAt, an unparseable date, a short secret, invalid JSON, or an unset value is skipped.
 * The secret is never logged.
 */
export function unsubscribeKeysFromRing(raw: string | undefined, now: number): Buffer[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const keys: Buffer[] = [];
  for (const item of parsed.slice(0, KEY_RING_LIMIT)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id.trim()) continue;
    if (typeof row.secret !== "string" || typeof row.retiredAt !== "string") continue;
    const retired = Date.parse(row.retiredAt);
    if (!Number.isFinite(retired)) continue;
    const age = now - retired;
    if (age < 0 || age > UNSUBSCRIBE_KEY_RING_WINDOW_MS) continue;
    const key = deriveUnsubscribeKey(row.secret);
    if (key) keys.push(key);
  }
  return keys;
}

function verificationKeys(now = Date.now()): Buffer[] {
  const current = deriveUnsubscribeKey(process.env.HUNTER_WRITE_TOKEN ?? "");
  if (!current) return [];
  return [current, ...unsubscribeKeysFromRing(process.env[HUNTER_UNSUBSCRIBE_KEY_RING_ENV], now)];
}

/** Accepts the current key and previous keys still inside the 60-day window. Returns the card id or null. */
export function readUnsubscribeCardId(token: string, keys = verificationKeys()): string | null {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1] || keys.length === 0) return null;
  const [payload, sig] = parts;
  let matches = false;
  for (const key of keys) {
    const expected = createHmac("sha256", key).update(payload).digest("base64url");
    const left = createHash("sha256").update(sig).digest();
    const right = createHash("sha256").update(expected).digest();
    matches = timingSafeEqual(left, right) || matches;
  }
  if (!matches) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (Object.keys(row).some((key) => key !== "id")) return null;
    if (typeof row.id !== "string" || !row.id || row.id.length > 200) return null;
    return row.id;
  } catch {
    return null;
  }
}

export function maskEmail(email: string) {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf("@");
  if (at < 1) return "";
  const local = trimmed.slice(0, at);
  const host = trimmed.slice(at + 1);
  if (!host || /[\s<>"]/.test(host) || /[\s<>"]/.test(local)) return "";
  return `${local.slice(0, 1)}•••@${host}`;
}

function rank(mark: string) {
  if (mark === "sent") return 1;
  if (mark === "replied") return 2;
  if (mark === "booked") return 3;
  if (mark === "won") return 4;
  return 0;
}

export function derivedMark(record: OutreachRecord | null): PipelineMark {
  if (!record) return "";
  if (record.bookedAt) return "booked";
  if (record.repliedAt) return "replied";
  if (record.firstSentAt) return "sent";
  return "";
}

export function applyOutreachMarks(companies: Company[], records: Map<string, OutreachRecord>): Company[] {
  return companies.map((company) => {
    const current = company.pipeline ?? "";
    if (current === "lost" || current === "won") return company;
    const record = records.get(company.id) ?? null;
    const next = derivedMark(record);
    if (rank(next) <= rank(current)) return company;
    const at = next === "booked" ? record?.bookedAt : next === "replied" ? record?.repliedAt : record?.firstSentAt;
    const pipelineOn = at ? edmontonToday(new Date(at)) : company.pipelineOn ?? "";
    return { ...company, pipeline: next, pipelineOn };
  });
}

function asRecord(raw: unknown, cardId: string): OutreachRecord | null {
  const value = typeof raw === "string" ? parseJson(raw) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Partial<OutreachRecord>;
  if (!Array.isArray(row.events)) return null;
  return {
    cardId: typeof row.cardId === "string" && row.cardId ? row.cardId : cardId,
    domain: stringOrUndefined(row.domain),
    email: stringOrUndefined(row.email),
    experimentId: stringOrUndefined(row.experimentId),
    variantId: stringOrUndefined(row.variantId),
    threadId: stringOrUndefined(row.threadId),
    consentBasis: row.consentBasis === "public-page" || row.consentBasis === "apollo-decision-5" ? row.consentBasis : undefined,
    emailSource: stringOrUndefined(row.emailSource),
    edited: typeof row.edited === "boolean" ? row.edited : undefined,
    firstSentAt: stringOrUndefined(row.firstSentAt),
    lastSentAt: stringOrUndefined(row.lastSentAt),
    touches: typeof row.touches === "number" && row.touches >= 0 ? row.touches : 0,
    repliedAt: stringOrUndefined(row.repliedAt),
    replyType: isReplyType(row.replyType) ? row.replyType : undefined,
    optedOutAt: stringOrUndefined(row.optedOutAt),
    optOutScope: row.optOutScope === "person" || row.optOutScope === "company" ? row.optOutScope : undefined,
    optOutSource: row.optOutSource === "reply" || row.optOutSource === "link" ? row.optOutSource : undefined,
    bouncedAt: stringOrUndefined(row.bouncedAt),
    bouncedEmail: stringOrUndefined(row.bouncedEmail),
    bookedAt: stringOrUndefined(row.bookedAt),
    queue: readQueue(row.queue),
    sendApproved: readSendApproved(row.sendApproved),
    draftSkipped: readDraftSkipped(row.draftSkipped),
    archerWokenAt: stringOrUndefined(row.archerWokenAt),
    researchedNoFact: readResearchedNoFact(row.researchedNoFact),
    draftRejected: readDraftRejected(row.draftRejected),
    drafts: normalizeStoredDrafts(row.drafts),
    retiredDrafts: readRetiredDrafts(row.retiredDrafts),
    events: row.events.filter((event) => event && typeof event === "object" && typeof event.eventId === "string"),
  };
}

/** Stored letter bytes stay as they were saved. Display and send strip their own copy, so a send does not rewrite the draft. */
function normalizeStoredDrafts(value: OutreachRecord["drafts"]): OutreachRecord["drafts"] {
  if (!value || typeof value !== "object") return undefined;
  return value;
}

function readRetiredDrafts(value: unknown): RetiredDraft[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept: RetiredDraft[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<RetiredDraft>;
    if (row.reason !== NO_HOOK_DRIFT_CHECK) continue;
    if (typeof row.at !== "string" || !row.at) continue;
    if (row.touch !== 1 && row.touch !== 2 && row.touch !== 3) continue;
    if (typeof row.subject !== "string" || typeof row.body !== "string") continue;
    kept.push({ at: row.at, touch: row.touch, subject: row.subject, body: row.body, reason: row.reason });
  }
  return kept.length > 0 ? kept : undefined;
}

function readQueue(value: unknown): OutreachQueue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { queuedAt?: unknown; queuedBy?: unknown };
  if (typeof row.queuedAt !== "string" || !row.queuedAt || typeof row.queuedBy !== "string") return undefined;
  return { queuedAt: row.queuedAt, queuedBy: row.queuedBy };
}

function readSendApproved(value: unknown): SendApproved | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { eventId?: unknown; touch?: unknown; subject?: unknown; body?: unknown; at?: unknown };
  if (typeof row.eventId !== "string" || typeof row.subject !== "string" || typeof row.body !== "string" || typeof row.at !== "string") {
    return undefined;
  }
  if (row.touch !== 1 && row.touch !== 2 && row.touch !== 3) return undefined;
  return { eventId: row.eventId, touch: row.touch, subject: row.subject, body: row.body, at: row.at };
}

function readDraftSkipped(value: unknown): DraftSkipped | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { reason?: unknown; touch?: unknown; at?: unknown };
  if (typeof row.reason !== "string" || !row.reason || typeof row.at !== "string") return undefined;
  if (row.touch !== 1 && row.touch !== 2 && row.touch !== 3) return undefined;
  return { reason: row.reason, touch: row.touch, at: row.at };
}

function readResearchedNoFact(value: unknown): ResearchedNoFact | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Partial<ResearchedNoFact>;
  const reason = stringOrUndefined(row.reason);
  const checkedOn = stringOrUndefined(row.checkedOn);
  const at = stringOrUndefined(row.at);
  if (!reason || !checkedOn || !at) return undefined;
  return { reason, checkedOn, at };
}

function readDraftRejected(value: unknown): DraftRejected | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { at?: unknown; check?: unknown };
  if (typeof row.at !== "string" || !row.at || typeof row.check !== "string") return undefined;
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(row.check)) return undefined;
  return { at: row.at, check: row.check };
}

function stringOrUndefined(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}

function isReplyType(value: unknown): value is ReplyType {
  return typeof value === "string" && (REPLY_TYPES as readonly string[]).includes(value);
}

function parseJson(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export async function readOutreachMap(redis: LeadsRedis): Promise<Map<string, OutreachRecord>> {
  const map = new Map<string, OutreachRecord>();
  if (!redis.hgetall) return map;
  const hash = await redis.hgetall(HUNTER_OUTREACH_KEY);
  if (!hash || typeof hash !== "object") return map;
  for (const [cardId, value] of Object.entries(hash)) {
    const record = asRecord(value, cardId);
    if (record) map.set(cardId, record);
  }
  return map;
}

export async function readOutreachRecord(redis: LeadsRedis, cardId: string): Promise<OutreachRecord | null> {
  if (!redis.hget) {
    const map = await readOutreachMap(redis);
    return map.get(cardId) ?? null;
  }
  const raw = await redis.hget(HUNTER_OUTREACH_KEY, cardId);
  if (raw == null) return null;
  return asRecord(raw, cardId);
}

async function writeOutreachRecord(redis: LeadsRedis, record: OutreachRecord) {
  if (!redis.hset) throw new Error("Redis hash writes are unavailable");
  // @upstash/redis hset is (key, fields). A third argument is ignored, so the card id has to be the field name.
  await redis.hset(HUNTER_OUTREACH_KEY, { [record.cardId]: JSON.stringify(record) });
}

/** Remember a rejected write-back. A letter Chris can fix stays on the card. A structural rejection only stamps the check. */
async function rememberDraftRejection(cardId: string, check: string, copy?: { subject?: string; body?: string }) {
  if (!logSafe(cardId) || !/^[A-Za-z0-9_-]{1,40}$/.test(check)) return;
  try {
    const redis = await getRedisClient();
    if (!redis) return;
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return;
    if (!loaded.book.companies.some((company) => company.id === cardId)) return;
    const fixable =
      check === "tess-and-i" || check === "greeting-name" || check === "em-dash" || check === "price" || check === "internal-text";
    await withOutreachLock(redis, cardId, async () => {
      const existing = await readOutreachRecord(redis, cardId);
      if (!existing) return;
      const at = new Date().toISOString();
      existing.draftRejected = { at, check };
      const subject = copy?.subject?.slice(0, 200) ?? "";
      const body = copy?.body?.slice(0, 4096) ?? "";
      if (fixable && (subject || body)) {
        const touch = nextTouchNumber(existing) ?? 1;
        const key = touchKey(touch);
        const drafts = { ...(existing.drafts ?? {}) };
        const prior = drafts[key] ?? {};
        drafts[key] = { ...prior, subject: subject || prior.subject || "", body: body || prior.body || "", draftedAt: at };
        existing.drafts = drafts;
      }
      await writeOutreachRecord(redis, existing);
    });
  } catch {
    // The 400 still goes back. A missed stamp leaves the previous one.
  }
}

export async function withOutreachLock<T>(redis: LeadsRedis, cardId: string, fn: () => Promise<T>): Promise<T | null> {
  const token = randomBytes(16).toString("hex");
  const key = outreachLockKey(cardId);
  for (let attempt = 0; attempt <= LOCK_RETRIES; attempt += 1) {
    const taken = await redis.set(key, token, { nx: true, ex: LOCK_TTL_SECONDS });
    if (taken === "OK") {
      try {
        return await fn();
      } finally {
        try {
          await redis.eval(RELEASE_SCRIPT, [key], [token]);
        } catch {
          // The lock expires on its own. A failed release must not hide the write.
        }
      }
    }
    if (attempt < LOCK_RETRIES) await delay(LOCK_WAIT_MS);
  }
  return null;
}

function markOn(record: OutreachRecord, mark: PipelineMark) {
  const at = mark === "booked" ? record.bookedAt : mark === "replied" ? record.repliedAt : record.firstSentAt;
  return at ? edmontonToday(new Date(at)) : "";
}

async function persistLift(cardId: string, record: OutreachRecord) {
  const fresh = await loadBook();
  if (fresh.storage !== "redis") return;
  const mark = derivedMark(record);
  const companies = fresh.book.companies.map((company) => {
    if (company.id !== cardId) return company;
    const current = company.pipeline ?? "";
    if (current === "lost" || current === "won") return company;
    if (rank(mark) <= rank(current)) return company;
    return { ...company, pipeline: mark, pipelineOn: markOn(record, mark) };
  });
  await saveBook({ ...fresh.book, companies });
}

function pipelineFor(company: Company, record: OutreachRecord) {
  const [healed] = applyOutreachMarks([company], new Map([[company.id, record]]));
  return healed?.pipeline ?? company.pipeline ?? "";
}

function logSafe(value: unknown) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80 || /[\s@]/.test(trimmed)) return "";
  return trimmed;
}

/** A short check name. The subject, body, and header values never become the name. */
function formatCheck(field: string, value: unknown) {
  const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (field === "eventId") return "eventId-not-uuidv4";
  if (field === "touch") return "missing-touch";
  if (field === "experimentId") return "experimentId";
  if (field === "variantId") return "variantId";
  if (field === "subject" && typeof row?.subject === "string") {
    if (draftLeaksInternal(row.subject) || (typeof row.body === "string" && draftLeaksInternal(row.body))) return "internal-text";
    if (draftMentionsTessAndI(row.subject)) return "tess-and-i";
    if (greetingNameCheck(row.subject)) return "greeting-name";
    if (/[\r\n]/.test(row.subject)) return "subject-multiline";
    if (row.subject.length > 200) return "subject-too-long";
  }
  if (field === "body" && typeof row?.body === "string") {
    if (draftLeaksInternal(row.body) || (typeof row.subject === "string" && draftLeaksInternal(row.subject))) return "internal-text";
    if (draftMentionsTessAndI(row.body) || (typeof row.subject === "string" && draftMentionsTessAndI(row.subject))) return "tess-and-i";
    if (greetingNameCheck(row.body) || (typeof row.subject === "string" && greetingNameCheck(row.subject))) return "greeting-name";
    if (Buffer.byteLength(row.body, "utf8") > 4096) return "body-too-long";
    if (emDashOutsideQuotes(row.body)) return "em-dash";
    if (draftHasPrice(row.body)) return "price";
  }
  return /^[A-Za-z0-9_-]{1,40}$/.test(field) ? field : "unknown-field";
}

function uuidV4(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function slug(value: string, max: number) {
  return new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`).test(value);
}

function parseAt(value: string, now: number) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const parsed = new Date(value);
  const time = parsed.getTime();
  if (Number.isNaN(time)) return null;
  if (time < now - 30 * DAY_MS || time > now + 10 * 60 * 1000) return null;
  return parsed.toISOString();
}

function oneLine(value: string, max: number) {
  if (value.length > max || /[\r\n]/.test(value)) return null;
  return value;
}

function httpsSourceUrl(value: string) {
  if (!value || value.length > MAX_SOURCE_URL || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** https pages only, ten at most. A bad entry fails the whole list. */
function parseDraftSources(value: unknown): { ok: true; sources: DraftSource[] } | { ok: false } {
  if (!Array.isArray(value) || value.length > MAX_DRAFT_SOURCES) return { ok: false };
  const sources: DraftSource[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false };
    const row = item as Record<string, unknown>;
    for (const key of Object.keys(row)) {
      if (key !== "url" && key !== "note") return { ok: false };
    }
    if (typeof row.url !== "string") return { ok: false };
    const url = row.url.trim();
    if (!httpsSourceUrl(url)) return { ok: false };
    const source: DraftSource = { url };
    if ("note" in row) {
      if (typeof row.note !== "string" || /[\r\n]/.test(row.note)) return { ok: false };
      const note = row.note.trim();
      if (note.length > MAX_SOURCE_NOTE) return { ok: false };
      if (note) source.note = note;
    }
    sources.push(source);
  }
  return { ok: true, sources };
}

function parseEvent(value: unknown, now: number): { ok: true; event: ParsedEvent } | { ok: false; field: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, field: "body" };
  const row = value as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!KNOWN_FIELDS.has(key)) return { ok: false, field: key };
  }
  if (typeof row.eventId !== "string" || !uuidV4(row.eventId)) return { ok: false, field: "eventId" };
  if (typeof row.cardId !== "string" || !row.cardId.trim() || row.cardId.length > 200) return { ok: false, field: "cardId" };
  if (typeof row.type !== "string" || !(EVENT_TYPES as readonly string[]).includes(row.type)) return { ok: false, field: "type" };
  if (typeof row.at !== "string") return { ok: false, field: "at" };
  const at = parseAt(row.at, now);
  if (!at) return { ok: false, field: "at" };
  const type = row.type as EventType;
  for (const key of Object.keys(row)) {
    if (key === "eventId" || key === "cardId" || key === "type" || key === "at") continue;
    if (!FIELDS_FOR[type].includes(key)) return { ok: false, field: key };
  }
  const event: ParsedEvent = { eventId: row.eventId, cardId: row.cardId, type, at };
  if ("note" in row) {
    if (typeof row.note !== "string") return { ok: false, field: "note" };
    const note = row.note.replace(/[\r\n]+/g, " ").trim();
    if (note.length > 280) return { ok: false, field: "note" };
    if (note) event.note = note;
  }
  if ("messageId" in row) {
    if (typeof row.messageId !== "string" || !slug(row.messageId, 128)) return { ok: false, field: "messageId" };
    event.messageId = row.messageId;
  }
  if (type === "sent" || type === "followup_sent") {
    if (typeof row.touch !== "number" || !Number.isInteger(row.touch) || row.touch < 1 || row.touch > 3) {
      return { ok: false, field: "touch" };
    }
    event.touch = row.touch;
    if ("experimentId" in row) {
      if (typeof row.experimentId !== "string" || !slug(row.experimentId, 64)) return { ok: false, field: "experimentId" };
      event.experimentId = row.experimentId;
    }
    if ("variantId" in row) {
      if (typeof row.variantId !== "string" || !slug(row.variantId, 64)) return { ok: false, field: "variantId" };
      event.variantId = row.variantId;
    }
    if ("threadId" in row) {
      if (typeof row.threadId !== "string" || !slug(row.threadId, 128)) return { ok: false, field: "threadId" };
      event.threadId = row.threadId;
    }
    if ("fromAddress" in row) {
      if (typeof row.fromAddress !== "string") return { ok: false, field: "fromAddress" };
      event.fromAddress = row.fromAddress;
    }
    if ("edited" in row) {
      if (typeof row.edited !== "boolean") return { ok: false, field: "edited" };
      event.edited = row.edited;
    }
    const hasSubject = "subject" in row;
    const hasBody = "body" in row;
    if (hasSubject !== hasBody) return { ok: false, field: hasSubject ? "body" : "subject" };
    if (hasSubject) {
      if (typeof row.subject !== "string") return { ok: false, field: "subject" };
      const subject = oneLine(row.subject, 200);
      if (subject == null) return { ok: false, field: "subject" };
      event.subject = subject;
    }
    if (hasBody) {
      if (typeof row.body !== "string") return { ok: false, field: "body" };
      if (Buffer.byteLength(row.body, "utf8") > 4096) return { ok: false, field: "body" };
      event.body = row.body;
    }
  }
  if (type === "sent") {
    if (event.touch !== 1) return { ok: false, field: "touch" };
    if (!event.experimentId) return { ok: false, field: "experimentId" };
    if (!event.variantId) return { ok: false, field: "variantId" };
    if (!event.threadId) return { ok: false, field: "threadId" };
    if (!event.fromAddress) return { ok: false, field: "fromAddress" };
    if (event.fromAddress !== FROM_ADDRESS) return { ok: false, field: "fromAddress" };
    if (row.consentBasis !== "public-page" && row.consentBasis !== "apollo-decision-5") return { ok: false, field: "consentBasis" };
    event.consentBasis = row.consentBasis;
    if (typeof row.emailSource !== "string" || row.emailSource.length > 300 || row.emailSource.length === 0) {
      return { ok: false, field: "emailSource" };
    }
    if (row.emailSource !== "Apollo" && !/^https?:\/\//i.test(row.emailSource)) return { ok: false, field: "emailSource" };
    event.emailSource = row.emailSource;
  }
  if (type === "followup_sent") {
    if (event.touch !== 2 && event.touch !== 3) return { ok: false, field: "touch" };
    if (!event.threadId) return { ok: false, field: "threadId" };
    if (!event.fromAddress) return { ok: false, field: "fromAddress" };
    if (event.fromAddress !== FROM_ADDRESS) return { ok: false, field: "fromAddress" };
  }
  if (type === "replied") {
    if (!isReplyType(row.replyType)) return { ok: false, field: "replyType" };
    event.replyType = row.replyType;
  }
  if (type === "opted_out") {
    if (row.optOutScope !== "person" && row.optOutScope !== "company") return { ok: false, field: "optOutScope" };
    event.optOutScope = row.optOutScope;
  }
  if (
    type === "drafting" ||
    type === "drafted" ||
    type === "send_approved" ||
    type === "draft_skipped" ||
    type === "send_withdrawn"
  ) {
    if (typeof row.touch !== "number" || !Number.isInteger(row.touch) || row.touch < 1 || row.touch > 3) {
      return { ok: false, field: "touch" };
    }
    event.touch = row.touch;
  }
  if (type === "drafted" || type === "send_approved") {
    if (typeof row.subject !== "string") return { ok: false, field: "subject" };
    const subject = oneLine(row.subject, 200);
    if (subject == null || subject.length === 0) return { ok: false, field: "subject" };
    event.subject = subject;
    if (typeof row.body !== "string") return { ok: false, field: "body" };
    if (Buffer.byteLength(row.body, "utf8") > 4096) return { ok: false, field: "body" };
    event.body = row.body;
  }
  if (type === "drafted" || type === "send_approved") {
    if (draftLeaksInternal(event.subject ?? "") || draftLeaksInternal(event.body ?? "")) {
      return { ok: false, field: draftLeaksInternal(event.body ?? "") ? "body" : "subject" };
    }
  }
  if (type === "drafted") {
    if (draftMentionsTessAndI(event.subject ?? "") || greetingNameCheck(event.subject ?? "")) return { ok: false, field: "subject" };
    if (
      draftMentionsTessAndI(event.body ?? "") ||
      greetingNameCheck(event.body ?? "") ||
      emDashOutsideQuotes(event.body ?? "") ||
      draftHasPrice(event.body ?? "")
    ) {
      return { ok: false, field: "body" };
    }
    if (typeof row.experimentId !== "string" || !slug(row.experimentId, 64)) return { ok: false, field: "experimentId" };
    event.experimentId = row.experimentId;
    if (typeof row.variantId !== "string" || !slug(row.variantId, 64)) return { ok: false, field: "variantId" };
    event.variantId = row.variantId;
    if ("sources" in row) {
      const sources = parseDraftSources(row.sources);
      if (!sources.ok) return { ok: false, field: "sources" };
      event.sources = sources.sources;
    }
    if ("checked" in row) {
      if (typeof row.checked !== "boolean") return { ok: false, field: "checked" };
      event.checked = row.checked;
    }
  }
  if (type === "draft_skipped") {
    if (typeof row.reason !== "string") return { ok: false, field: "reason" };
    const reason = oneLine(row.reason.trim(), 200);
    if (!reason) return { ok: false, field: "reason" };
    event.reason = reason;
  }
  return { ok: true, event };
}

function toStoredEvent(event: ParsedEvent, extra?: { edited?: boolean; optOutSource?: "reply" | "link" }): OutreachEvent {
  const stored: OutreachEvent = { eventId: event.eventId, type: event.type, at: event.at };
  if (event.touch != null) stored.touch = event.touch;
  if (event.experimentId) stored.experimentId = event.experimentId;
  if (event.variantId) stored.variantId = event.variantId;
  if (event.threadId) stored.threadId = event.threadId;
  if (event.messageId) stored.messageId = event.messageId;
  if (event.fromAddress) stored.fromAddress = event.fromAddress;
  if (extra?.edited != null) stored.edited = extra.edited;
  else if (event.edited != null) stored.edited = event.edited;
  if (event.replyType) stored.replyType = event.replyType;
  if (event.optOutScope) stored.optOutScope = event.optOutScope;
  if (extra?.optOutSource) stored.optOutSource = extra.optOutSource;
  if (event.consentBasis) stored.consentBasis = event.consentBasis;
  if (event.emailSource) stored.emailSource = event.emailSource;
  if (event.consentRecordedAt) stored.consentRecordedAt = event.consentRecordedAt;
  if (event.consentHash) stored.consentHash = event.consentHash;
  if (event.consentCopy) stored.consentCopy = event.consentCopy;
  if (event.consentCopyHash) stored.consentCopyHash = event.consentCopyHash;
  if (event.consentHistoryIndex != null) stored.consentHistoryIndex = event.consentHistoryIndex;
  if (event.consentHistoryRecordedAt != null) stored.consentHistoryRecordedAt = event.consentHistoryRecordedAt;
  if (event.conflictOpen != null) stored.conflictOpen = event.conflictOpen;
  if (event.consentCard) stored.consentCard = event.consentCard;
  if (event.note) stored.note = event.note;
  if (event.reason) stored.reason = event.reason;
  return stored;
}

function sameInstant(left: string, right: string) {
  const a = new Date(left).getTime();
  const b = new Date(right).getTime();
  return Number.isFinite(a) && a === b;
}

type ApplyResult =
  | { ok: true; duplicate: boolean; record: OutreachRecord; lift: boolean }
  | { ok: false; status: number; error: string; reasons?: string[] };

function refusal(record: OutreachRecord, company: Company, dnc: DncEntry[], today: string, followup: boolean): ApplyResult | null {
  if (!followup && record.touches > 0) return { ok: false, status: 409, error: "touch" };
  if (dncBlocks(dnc, company.domain, company.email, today)) return { ok: false, status: 409, error: "do-not-contact" };
  if (company.cardFlags?.includes("No unsolicited email")) return { ok: false, status: 409, error: "no-unsolicited" };
  if (record.optedOutAt || record.bouncedAt) return { ok: false, status: 409, error: "stopped" };
  if (!company.email.trim()) return { ok: false, status: 409, error: "blank-email" };
  if (!currentWriteToken()) return { ok: false, status: 409, error: "no-unsubscribe" };
  return null;
}

function storeSentCopy(record: OutreachRecord, touch: number, event: ParsedEvent) {
  if (event.subject == null || event.body == null) return;
  const key = String(touch) as "1" | "2" | "3";
  const drafts = { ...(record.drafts ?? {}) };
  const prior = drafts[key] ?? {};
  drafts[key] = { ...prior, sent: { subject: event.subject, body: event.body, at: event.at } };
  record.drafts = drafts;
}

function editedFlag(record: OutreachRecord, touch: number, event: ParsedEvent) {
  if (event.subject == null || event.body == null) return event.edited === true;
  if (record.sendApproved && record.sendApproved.touch === touch) {
    return event.subject !== record.sendApproved.subject || event.body !== record.sendApproved.body;
  }
  const key = String(touch) as "1" | "2" | "3";
  const draft = record.drafts?.[key];
  if (draft && (draft.subject || draft.body || draft.editedSubject != null || draft.editedBody != null)) {
    const subject = draft.editedSubject ?? draft.subject ?? "";
    const body = draft.editedBody ?? draft.body ?? "";
    return event.subject !== subject || event.body !== body;
  }
  return event.edited === true;
}

/**
 * Person scope writes the card's own email. Company scope writes the domain.
 * The payload never supplies the address. A failed DNC write stores no event.
 */
export async function recordOptOut(input: {
  redis: LeadsRedis;
  company: Company;
  record: OutreachRecord;
  scope: "person" | "company";
  at: string;
  source: "reply" | "link";
  event?: OutreachEvent;
}): Promise<ApplyResult> {
  if (input.scope === "person" && !input.company.email.trim()) {
    return { ok: false, status: 409, error: "blank-email" };
  }
  try {
    await appendDoNotContact({
      domain: input.company.domain,
      email: input.scope === "person" ? input.company.email : "",
      reason: "unsubscribe",
      today: edmontonToday(),
      // Person scope copies this card only. Company scope omits consent so the
      // same domain list the desk Stop button uses is copied.
      ...(input.scope === "person" ? { consent: input.company.consent ?? null } : {}),
    });
  } catch {
    return { ok: false, status: 503, error: "Unavailable" };
  }
  const record = input.record;
  if (!record.optedOutAt) {
    record.optedOutAt = input.at;
    record.optOutScope = input.scope;
    record.optOutSource = input.source;
    if (input.event) record.events.push(input.event);
  }
  await writeOutreachRecord(input.redis, record);
  return { ok: true, duplicate: false, record, lift: false };
}

function touchKey(touch: number): "1" | "2" | "3" {
  if (touch === 2) return "2";
  if (touch === 3) return "3";
  return "1";
}

function claimLive(claim: DraftClaim | undefined, now: number) {
  if (!claim?.at || !claim.eventId) return false;
  const at = Date.parse(claim.at);
  if (!Number.isFinite(at)) return false;
  return now - at < CLAIM_MS;
}

function sequenceOpen(record: OutreachRecord) {
  return !record.repliedAt && !record.optedOutAt && !record.bouncedAt && !record.bookedAt;
}

async function applyEvent(
  redis: LeadsRedis,
  company: Company,
  existing: OutreachRecord | null,
  event: ParsedEvent,
  dnc: DncEntry[],
  now = Date.now(),
): Promise<ApplyResult> {
  const record: OutreachRecord = existing ?? { cardId: company.id, touches: 0, events: [] };
  const prior = record.events.find((item) => item.eventId === event.eventId);
  if (prior) {
    if (prior.type === event.type && sameInstant(prior.at, event.at)) {
      return { ok: true, duplicate: true, record, lift: false };
    }
    return { ok: false, status: 409, error: "event-id" };
  }
  if (record.events.length >= MAX_EVENTS) return { ok: false, status: 409, error: "event-cap" };
  const today = edmontonToday();
  if (event.type === "sent" || event.type === "followup_sent") {
    const blocked = refusal(record, company, dnc, today, event.type === "followup_sent");
    if (blocked) return blocked;
  }
  if (event.type === "sent" || event.type === "followup_sent") {
    if (event.body?.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER)) {
      return { ok: false, status: 409, error: "sender-identification" };
    }
  }
  if (event.type === "sent") {
    if (event.emailSource !== company.emailSource) return { ok: false, status: 409, error: "email-source" };
    const edited = editedFlag(record, 1, event);
    storeSentCopy(record, 1, event);
    record.domain = normalizeDomain(company.domain);
    record.email = company.email.trim().toLowerCase();
    record.experimentId = event.experimentId;
    record.variantId = event.variantId;
    record.threadId = event.threadId;
    record.consentBasis = event.consentBasis;
    record.emailSource = event.emailSource;
    record.edited = edited;
    record.firstSentAt = event.at;
    record.lastSentAt = event.at;
    record.touches = 1;
    record.events.push(toStoredEvent(event, { edited }));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: true };
  }
  if (event.type === "followup_sent") {
    if (record.repliedAt || record.bookedAt) return { ok: false, status: 409, error: "stopped" };
    if (event.touch !== record.touches + 1) return { ok: false, status: 409, error: "touch" };
    if (event.threadId !== record.threadId) return { ok: false, status: 409, error: "thread" };
    const edited = editedFlag(record, event.touch ?? 0, event);
    storeSentCopy(record, event.touch ?? 0, event);
    record.lastSentAt = event.at;
    record.touches = event.touch ?? record.touches;
    record.events.push(toStoredEvent(event, { edited }));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: true };
  }
  if (event.type === "replied") {
    const stored = toStoredEvent(event);
    if (event.replyType === "auto_reply") {
      record.events.push(stored);
      await writeOutreachRecord(redis, record);
      return { ok: true, duplicate: false, record, lift: false };
    }
    const rankNow = REPLY_RANK[event.replyType as Exclude<ReplyType, "auto_reply">];
    if (!record.repliedAt) {
      record.repliedAt = event.at;
      record.replyType = event.replyType;
    } else if (record.replyType && record.replyType !== "auto_reply" && rankNow > REPLY_RANK[record.replyType]) {
      record.replyType = event.replyType;
    }
    record.events.push(stored);
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: true };
  }
  if (event.type === "opted_out") {
    return recordOptOut({
      redis,
      company,
      record,
      scope: event.optOutScope ?? "person",
      at: event.at,
      source: "reply",
      event: toStoredEvent(event, { optOutSource: "reply" }),
    });
  }
  if (event.type === "bounced") {
    record.bouncedAt = event.at;
    record.bouncedEmail = company.email.trim().toLowerCase();
    record.events.push(toStoredEvent(event));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: false };
  }
  if (event.type === "drafting" || event.type === "drafted" || event.type === "send_approved" || event.type === "draft_skipped" || event.type === "send_withdrawn") {
    return applyCocoEvent(redis, company, record, event, dnc, today, now);
  }
  record.bookedAt = event.at;
  record.events.push(toStoredEvent(event));
  await writeOutreachRecord(redis, record);
  return { ok: true, duplicate: false, record, lift: true };
}

const SEND_SLUG = /^[A-Za-z0-9_-]+$/;

/**
 * Records a human send that already left Chris's mailbox.
 * sent for touch 1, followup_sent after that. The Gmail id and thread id are stored on the event.
 */
export async function recordHumanOutreachSend(input: {
  redis: LeadsRedis;
  company: Company;
  touch: number;
  subject: string;
  body: string;
  messageId: string;
  threadId: string;
  consentRecordedAt?: string;
  consentHash?: string;
  conflictOpen?: boolean;
  consentCard?: "removed";
}): Promise<{ ok: true; record: OutreachRecord } | { ok: false; error: string }> {
  const dnc = await loadDoNotContact(input.redis);
  const outcome = await withOutreachLock(input.redis, input.company.id, async () => {
    const existing = await readOutreachRecord(input.redis, input.company.id);
    const record = existing ?? { cardId: input.company.id, touches: 0, events: [] };
    const key = touchKey(input.touch);
    const draft = record.drafts?.[key];
    const experimentId =
      draft?.experimentId && SEND_SLUG.test(draft.experimentId) && draft.experimentId.length <= 64
        ? draft.experimentId
        : "human-send";
    const variantId =
      draft?.variantId && SEND_SLUG.test(draft.variantId) && draft.variantId.length <= 64 ? draft.variantId : "desk";
    const consentCopy = consentSendSnapshot(input.company.consent);
    const pointer = consentHistoryPointer(input.company.consent);
    const event: ParsedEvent = {
      eventId: randomUUID(),
      cardId: input.company.id,
      type: input.touch === 1 ? "sent" : "followup_sent",
      at: new Date().toISOString(),
      touch: input.touch,
      threadId: input.threadId,
      messageId: input.messageId,
      fromAddress: FROM_ADDRESS,
      subject: input.subject,
      body: input.body,
      consentRecordedAt: input.consentRecordedAt,
      consentHash: input.consentHash,
      consentCopy,
      consentCopyHash: consentSendSnapshotHash(consentCopy),
      consentHistoryIndex: pointer.index,
      consentHistoryRecordedAt: pointer.recordedAt,
      conflictOpen: input.consentCard === "removed" ? undefined : input.conflictOpen,
      consentCard: input.consentCard,
    };
    if (input.touch === 1) {
      event.experimentId = experimentId;
      event.variantId = variantId;
      event.consentBasis = input.company.contactSource === "Apollo" ? "apollo-decision-5" : "public-page";
      event.emailSource = input.company.emailSource;
    }
    return applyEvent(input.redis, input.company, existing, event, dnc);
  });
  if (!outcome) return { ok: false, error: "lock" };
  if (!outcome.ok) return { ok: false, error: outcome.error };
  if (outcome.lift) {
    try {
      await persistLift(input.company.id, outcome.record);
    } catch {
      console.error("[outreach] pipeline lift was not saved");
    }
  }
  return { ok: true, record: outcome.record };
}

async function applyCocoEvent(
  redis: LeadsRedis,
  company: Company,
  record: OutreachRecord,
  event: ParsedEvent,
  dnc: DncEntry[],
  today: string,
  now: number,
): Promise<ApplyResult> {
  const touch = event.touch ?? 0;
  const key = touchKey(touch);
  const reject = (error: string, status = 409, reasons?: string[]): ApplyResult => {
    console.info(JSON.stringify({ coco: "rejected", cardId: company.id, error, status }));
    return reasons ? { ok: false, status, error, reasons } : { ok: false, status, error };
  };
  if (event.type === "drafting") {
    const reasons = cocoBlockReasons(company, record, dnc, today).filter((rule) => touch === 1 || rule !== "already-sent");
    if (reasons.length > 0) return reject("blocked", 409, reasons);
    if (touch === 1) {
      if (!record.queue?.queuedAt) return reject("queue");
    } else if (record.touches !== touch - 1 || !sequenceOpen(record)) {
      return reject(record.touches !== touch - 1 ? "touch" : "stopped");
    }
    const drafts = { ...(record.drafts ?? {}) };
    const prior = drafts[key] ?? {};
    if (prior.claim && prior.claim.eventId !== event.eventId && claimLive(prior.claim, now)) {
      return reject("claimed");
    }
    drafts[key] = { ...prior, claim: { eventId: event.eventId, at: event.at } };
    record.drafts = drafts;
    record.events.push(toStoredEvent(event));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: false };
  }
  if (event.type === "drafted") {
    if (touch === 1 && !record.queue?.queuedAt) return reject("queue");
    if (touch > 1 && (record.touches !== touch - 1 || !sequenceOpen(record))) {
      return reject(record.touches === touch - 1 ? "stopped" : "touch");
    }
    const drafts = { ...(record.drafts ?? {}) };
    const prior = drafts[key] ?? {};
    if (prior.claim && claimLive(prior.claim, now) && prior.claim.eventId !== event.eventId && !record.events.some((item) => item.eventId === prior.claim?.eventId && item.type === "drafting")) {
      return reject("claimed");
    }
    const loadedBook = await loadBook();
    if (loadedBook.storage !== "redis") {
      logCompliance("draft", { draft: false, reason: "compliance check failed", dedupe: "held" });
      return { ok: false, status: 409, error: "compliance", reasons: ["compliance check failed"] };
    }
    let records: Map<string, OutreachRecord>;
    try {
      if (!redis.hgetall) throw new Error("outreach unread");
      records = await readOutreachMap(redis);
    } catch {
      logCompliance("draft", { draft: false, reason: "compliance check failed", dedupe: "held" });
      return { ok: false, status: 409, error: "compliance", reasons: ["compliance check failed"] };
    }
    const decision = routeCompliance({
      company,
      companies: loadedBook.book.companies,
      dnc,
      records,
      optOuts: record.optedOutAt
        ? [{ domain: company.domain, email: record.optOutScope === "company" ? "" : company.email }]
        : [],
      point: "drafted",
      on: today,
      prior: company.complianceStamps,
    });
    logCompliance("draft", decision);
    const stamped = await storeComplianceStamps(company.id, decision.stamps);
    if (!decision.draft) return { ok: false, status: 409, error: "compliance", reasons: [decision.reason] };
    if (stamped !== "stored") {
      logCompliance("draft", { draft: false, reason: "compliance check failed", dedupe: "held" });
      return { ok: false, status: 409, error: "compliance", reasons: ["compliance check failed"] };
    }
    const link = unsubscribeUrl(company.id);
    if (!link) return reject("no-unsubscribe");
    const body = event.body ?? "";
    drafts[key] = {
      subject: event.subject,
      body,
      variantId: event.variantId,
      experimentId: event.experimentId,
      draftedAt: event.at,
      problems: draftProblems(body),
      sent: prior.sent,
      ...(event.sources ? { sources: event.sources } : {}),
    };
    record.drafts = drafts;
    if (record.draftSkipped?.touch === touch) record.draftSkipped = undefined;
    delete record.draftRejected;
    record.events.push(toStoredEvent(event));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: false };
  }
  if (event.type === "send_approved") {
    const link = unsubscribeUrl(company.id);
    if (!link) return reject("unsubscribe");
    const footerError = outreachFooterError(event.body ?? "");
    if (footerError) return reject(footerError);
    const letter = event.body ?? "";
    if (!letter.trim() || letter.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER)) return reject("sender-identification");
    if (record.touches >= touch) return reject("touch");
    if (record.sendApproved && record.sendApproved.touch === touch && record.touches < touch) {
      return reject("send-approved");
    }
    record.sendApproved = {
      eventId: event.eventId,
      touch,
      subject: event.subject ?? "",
      body: letter,
      at: event.at,
    };
    record.events.push(toStoredEvent(event));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: false };
  }
  if (event.type === "draft_skipped") {
    record.draftSkipped = { reason: event.reason ?? "", touch, at: event.at };
    record.events.push(toStoredEvent(event));
    await writeOutreachRecord(redis, record);
    return { ok: true, duplicate: false, record, lift: false };
  }
  if (!record.sendApproved || record.sendApproved.touch !== touch) return reject("none");
  if (record.touches >= touch) return reject("touch");
  record.sendApproved = undefined;
  record.events.push(toStoredEvent(event));
  await writeOutreachRecord(redis, record);
  return { ok: true, duplicate: false, record, lift: false };
}

function qaContact(cardId: string, domain: string, email: string): QaContact {
  return { cardId, domain: normalizeDomain(domain), email: email.trim().toLowerCase() };
}

function hardBounceContacts(companies: readonly Company[], records: Map<string, OutreachRecord>): QaContact[] {
  const found: QaContact[] = [];
  for (const company of companies) {
    const events = company.replyWatch?.events ?? [];
    if (events.some((event) => event.type === "bounce" && event.bounceKind === "hard")) {
      found.push(qaContact(company.id, company.domain, company.email));
    }
  }
  for (const [id, record] of records) {
    if (!record.bouncedAt) continue;
    const company = companies.find((item) => item.id === id);
    found.push(
      qaContact(id, record.domain || company?.domain || "", record.bouncedEmail || record.email || company?.email || ""),
    );
  }
  return found;
}

function optOutContacts(records: Map<string, OutreachRecord>, companies: readonly Company[]): QaContact[] {
  const rows: QaContact[] = [];
  for (const [id, record] of records) {
    if (!record.optedOutAt) continue;
    const company = companies.find((item) => item.id === id);
    const domain = record.domain || company?.domain || "";
    const email = record.optOutScope === "company" ? "" : record.email || company?.email || "";
    rows.push(qaContact(id, domain, email));
  }
  return rows;
}

function sentContacts(records: Map<string, OutreachRecord>, companies: readonly Company[], log: readonly QaContact[]): QaContact[] {
  const rows: QaContact[] = [];
  for (const [id, record] of records) {
    const sentEvent = record.events.some((event) => event.type === "sent" || event.type === "followup_sent");
    if ((record.touches ?? 0) <= 0 && !record.firstSentAt && !sentEvent) continue;
    const company = companies.find((item) => item.id === id);
    rows.push(qaContact(id, record.domain || company?.domain || "", record.email || company?.email || ""));
  }
  return [...rows, ...log];
}

async function readSentLog(redis: LeadsRedis, companies: readonly Company[]): Promise<{ rows: QaContact[]; unreadable: boolean }> {
  if (typeof redis.lrange !== "function") return { rows: [], unreadable: true };
  let raw: unknown[];
  try {
    raw = await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1);
  } catch {
    return { rows: [], unreadable: true };
  }
  const rows: QaContact[] = [];
  for (const item of raw) {
    let parsed: unknown = item;
    if (typeof item === "string") {
      try {
        parsed = JSON.parse(item);
      } catch {
        continue;
      }
    }
    if (!parsed || typeof parsed !== "object") continue;
    const row = parsed as { result?: unknown; recipient?: unknown; card?: unknown };
    if (row.result !== "sent") continue;
    const cardId = typeof row.card === "string" ? row.card : "";
    const email = typeof row.recipient === "string" ? row.recipient : "";
    const company = companies.find((entry) => entry.id === cardId);
    rows.push(qaContact(cardId, company?.domain || email.split("@")[1] || "", email || company?.email || ""));
  }
  return { rows, unreadable: false };
}

/** Stored draft, card, suppression lists, and sent history. Not Coco's notes. */
async function qaInputFor(redis: LeadsRedis, company: Company, touch: number): Promise<QaCheckInput | null> {
  let listsUnreadable = false;
  let sentHistoryUnreadable = false;
  let dnc: DncEntry[] = [];
  try {
    dnc = await loadDoNotContact(redis);
  } catch {
    listsUnreadable = true;
  }
  let records = new Map<string, OutreachRecord>();
  try {
    records = await readOutreachMap(redis);
  } catch {
    sentHistoryUnreadable = true;
  }
  const loaded = await loadBook();
  const companies = loaded.storage === "redis" ? loaded.book.companies : [company];
  const record = records.get(company.id) ?? (await readOutreachRecord(redis, company.id));
  const draft = record?.drafts?.[touchKey(touch)];
  if (!draft) return null;
  let log: QaContact[] = [];
  const sentLog = await readSentLog(redis, companies);
  log = sentLog.rows;
  if (sentLog.unreadable) sentHistoryUnreadable = true;
  const selfSent = log.some((item) => item.cardId === company.id);
  return {
    today: edmontonToday(),
    eventType: "drafted",
    sender: outreachSendFromAddress(),
    subject: draft.editedSubject ?? draft.subject ?? "",
    body: draft.editedBody ?? draft.body ?? "",
    variantId: draft.variantId ?? "",
    experimentId: draft.experimentId ?? "",
    segment: company.segmentTags?.segment?.trim() || draft.segment?.trim() || "",
    briefSegment: cardBriefSegment(company),
    lineageQuery: company.lineage?.query ?? "",
    draftSegment: draft.segment?.trim() || "",
    industry: company.industry ?? "",
    apolloIndustry: company.apolloIndustry ?? "",
    companyName: company.org,
    domain: company.domain,
    email: company.email,
    cardId: company.id,
    firstName: usableFirstName(company.buyerName),
    hook: company.hook ? { text: company.hook.text, sourceUrl: company.hook.sourceUrl, sourceDate: company.hook.sourceDate } : null,
    noFact: Boolean(record?.researchedNoFact),
    unsubscribeLink: unsubscribeUrl(company.id),
    consent: company.consent,
    touches: record?.touches ?? 0,
    pipeline: company.pipeline ?? "",
    cardEventTypes: (record?.events ?? []).map((event) => event.type),
    draftWasSent: Boolean(draft.sent) || selfSent,
    dnc,
    optOuts: optOutContacts(records, companies),
    hardBounces: hardBounceContacts(companies, records),
    sent: sentContacts(records, companies, log),
    listsUnreadable,
    sentHistoryUnreadable,
  };
}

async function storeDraftQa(cardId: string, touch: number, eventId: string, qa: QaResult): Promise<OutreachRecord | null> {
  const redis = await getRedisClient();
  if (!redis) return null;
  const stored = await withOutreachLock(redis, cardId, async () => {
    const record = await readOutreachRecord(redis, cardId);
    if (!record?.drafts) return null;
    const key = touchKey(touch);
    const draft = record.drafts[key];
    if (!draft) return null;
    record.drafts = { ...record.drafts, [key]: { ...draft, qa } };
    await writeOutreachRecord(redis, record);
    return record;
  });
  if (typeof redis.rpush === "function") {
    try {
      await redis.rpush(
        QA_LOG_KEY,
        qaLogLine({
          cardId,
          eventId,
          touch,
          status: qa.status,
          failedRules: qa.failedRules,
          reasons: qa.reasons,
          checkedAt: qa.checkedAt,
        }),
      );
    } catch {
      console.error("[qa] log append failed");
    }
  }
  return stored;
}

/** API shape. `passed` mirrors status. The stored draft keeps the original QA result. */
function publishedQa(qa: QaResult) {
  return {
    status: qa.status,
    passed: qa.status === "PASS",
    failedRules: qa.failedRules,
    reasons: qa.reasons,
    checkedAt: qa.checkedAt,
  };
}

function qaHold(reason: string): QaResult {
  return {
    status: "HOLD",
    failedRules: ["Q3"],
    reasons: [{ rule: "Q3", reason }],
    checkedAt: new Date().toISOString(),
  };
}

/** Runs Q1–Q9 on the stored draft and writes the result. Does not send or edit the letter. */
async function runCheckedDraftQa(company: Company, touch: number, eventId: string): Promise<{ qa: QaResult; record: OutreachRecord | null }> {
  const redis = await getRedisClient();
  if (!redis) return { qa: qaHold("Suppression lists could not be read."), record: null };
  const input = await qaInputFor(redis, company, touch);
  const qa = input
    ? runQaScript(input)
    : runQaScript({
        today: edmontonToday(),
        eventType: "drafted",
        sender: outreachSendFromAddress(),
        subject: "",
        body: "",
        variantId: "",
        experimentId: "",
        segment: "",
        companyName: company.org,
        domain: company.domain,
        email: company.email,
        cardId: company.id,
        noFact: false,
        unsubscribeLink: unsubscribeUrl(company.id),
        consent: company.consent,
        touches: 0,
        pipeline: company.pipeline ?? "",
        cardEventTypes: [],
        draftWasSent: false,
        dnc: [],
        optOuts: [],
        hardBounces: [],
        sent: [],
        listsUnreadable: true,
        sentHistoryUnreadable: true,
      });
  const record = await storeDraftQa(company.id, touch, eventId, qa);
  return { qa, record };
}

export async function handleOutreach(request: Request) {
  const started = Date.now();
  let eventId = "";
  let cardId = "";
  let type = "";
  const finish = (status: number, body: unknown, check = "") => {
    const ms = Date.now() - started;
    const line =
      status === 400 && check
        ? { eventId, cardId, type, status, check, ms }
        : { eventId, cardId, type, status, ms };
    console.info(JSON.stringify(line));
    return json(body, status);
  };
  try {
    if (request.method !== "POST") return finish(405, { error: "Method not allowed" });
    // The previous write token is intentionally not read here.
    if (!bearerConfigured(request.headers.get("authorization"), process.env.HUNTER_WRITE_TOKEN)) {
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
      return finish(400, { error: "invalid", field: "body" }, "body");
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const row = payload as Record<string, unknown>;
      eventId = logSafe(row.eventId);
      cardId = logSafe(row.cardId);
      type = logSafe(row.type);
      if (typeof row.type === "string" && (BOT_CANNOT_RECORD_SEND as readonly string[]).includes(row.type)) {
        return finish(403, { error: BOT_SEND_RECORD_ERROR });
      }
    }
    const parsed = parseEvent(payload, Date.now());
    if (!parsed.ok) {
      const check = formatCheck(parsed.field, payload);
      if (cardId) await rememberDraftRejection(cardId, check, rejectionCopy(payload));
      return finish(400, { error: "invalid", field: parsed.field }, check);
    }
    eventId = parsed.event.eventId;
    cardId = parsed.event.cardId;
    type = parsed.event.type;
    const redis = await getRedisClient();
    if (!redis) return finish(503, { error: "Unavailable", retryable: true });
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return finish(503, { error: "Unavailable", retryable: true });
    if (!loaded.book.companies.some((company) => company.id === parsed.event.cardId)) {
      return finish(404, { error: "unknown-card" });
    }
    const outcome = await withOutreachLock(redis, parsed.event.cardId, async () => {
      const fresh = await loadBook();
      const company = fresh.book.companies.find((item) => item.id === parsed.event.cardId);
      if (!company || fresh.storage !== "redis") return { missing: true as const };
      const dnc = await loadDoNotContact(redis);
      const existing = await readOutreachRecord(redis, company.id);
      const applied = await applyEvent(redis, company, existing, parsed.event, dnc);
      return { missing: false as const, company, applied };
    });
    if (outcome == null) return finish(503, { error: "Unavailable", retryable: true });
    if (outcome.missing) return finish(404, { error: "unknown-card" });
    if (!outcome.applied.ok) {
      if (outcome.applied.status === 503) return finish(503, { error: "Unavailable", retryable: true });
      const body: { error: string; reasons?: string[] } = { error: outcome.applied.error };
      if (outcome.applied.reasons && outcome.applied.reasons.length > 0) body.reasons = outcome.applied.reasons;
      return finish(outcome.applied.status, body);
    }
    if (outcome.applied.lift || outcome.applied.duplicate) {
      try {
        await persistLift(outcome.company.id, outcome.applied.record);
      } catch {
        console.error("[outreach] pipeline lift was not saved");
      }
    }
    let outreachRecord = outcome.applied.record;
    let qa: QaResult | undefined;
    if (parsed.event.type === "drafted") {
      try {
        await applyDraftVoiceCheck(outcome.company, parsed.event.touch ?? 1);
      } catch {
        console.error("[leads] coco draft status was not saved");
      }
      if (parsed.event.checked === true) {
        try {
          const checked = await runCheckedDraftQa(outcome.company, parsed.event.touch ?? 1, parsed.event.eventId);
          qa = checked.qa;
          if (checked.record) outreachRecord = checked.record;
        } catch {
          console.error("[qa] check was not saved");
          qa = qaHold("The QA check could not be completed.");
        }
      }
    }
    const liftedBook = await loadBook();
    const lifted = liftedBook.book.companies.find((item) => item.id === outcome.company.id) ?? outcome.company;
    const cocoDraft = lifted.cocoDraft ?? null;
    return finish(200, {
      ok: true,
      duplicate: outcome.applied.duplicate,
      outreach: outreachRecord,
      pipeline: pipelineFor(lifted, outreachRecord),
      checked: cocoDraft === "checked",
      cocoDraft,
      ...(qa ? { qa: publishedQa(qa) } : {}),
    });
  } catch {
    return finish(503, { error: "Unavailable", retryable: true });
  }
}

function placeParts(place: string) {
  const regions: { region: string; pattern: RegExp }[] = [
    { region: "Newfoundland and Labrador", pattern: /\bNewfoundland and Labrador\b/i },
    { region: "Prince Edward Island", pattern: /\bPrince Edward Island\b/i },
    { region: "British Columbia", pattern: /\bBritish Columbia\b/i },
    { region: "Northwest Territories", pattern: /\bNorthwest Territories\b/i },
    { region: "New Brunswick", pattern: /\bNew Brunswick\b/i },
    { region: "Nova Scotia", pattern: /\bNova Scotia\b/i },
    { region: "Saskatchewan", pattern: /\bSaskatchewan\b/i },
    { region: "Alberta", pattern: /\bAlberta\b/i },
    { region: "Manitoba", pattern: /\bManitoba\b/i },
    { region: "Ontario", pattern: /\bOntario\b/i },
    { region: "Quebec", pattern: /\bQu[eé]bec\b/i },
    { region: "Yukon", pattern: /\bYukon\b/i },
    { region: "Nunavut", pattern: /\bNunavut\b/i },
    { region: "Alberta", pattern: /\bAB\b/ },
    { region: "British Columbia", pattern: /\bBC\b/ },
    { region: "Saskatchewan", pattern: /\bSK\b/ },
    { region: "Manitoba", pattern: /\bMB\b/ },
    { region: "Ontario", pattern: /\bON\b/ },
    { region: "Quebec", pattern: /\bQC\b/ },
    { region: "New Brunswick", pattern: /\bNB\b/ },
    { region: "Nova Scotia", pattern: /\bNS\b/ },
    { region: "Prince Edward Island", pattern: /\bPE\b/ },
    { region: "Newfoundland and Labrador", pattern: /\bNL\b/ },
    { region: "Yukon", pattern: /\bYT\b/ },
    { region: "Northwest Territories", pattern: /\bNT\b/ },
    { region: "Nunavut", pattern: /\bNU\b/ },
  ];
  let region = "";
  for (const item of regions) {
    if (item.pattern.test(place)) {
      region = item.region;
      break;
    }
  }
  let country = "";
  if (/\bCanada\b/i.test(place)) country = "Canada";
  else if (/\bUnited States\b/i.test(place) || /\bUSA\b/.test(place)) country = "United States";
  return { country, region };
}

function caslCheck(company: Company): "apollo-stamp" | "page" | "none" {
  if (company.casl?.provider === "Apollo") return "apollo-stamp";
  const published = company.casl?.publishedOn?.trim() ?? "";
  if (/^https?:\/\//i.test(published)) return "page";
  return "none";
}

function dncView(entries: DncEntry[], domain: string, email: string, today: string) {
  const blocking = entries.filter((entry) => dncBlocks([entry], domain, email, today));
  if (blocking.length === 0) return { blocked: false, reason: "" as DncReason | "", scope: "" as const };
  const person = blocking.find((entry) => entry.email);
  const chosen = person ?? blocking[0];
  return {
    blocked: true,
    reason: chosen?.reason ?? "",
    scope: chosen?.email ? ("person" as const) : ("company" as const),
  };
}

function summaryEvent(event: OutreachEvent) {
  const rest: OutreachEvent = { ...event };
  delete rest.consentCopy;
  return rest;
}

function summaryOf(record: OutreachRecord, includeEmail: boolean) {
  return {
    cardId: record.cardId,
    domain: record.domain ?? "",
    ...(includeEmail ? { email: record.email ?? "" } : {}),
    experimentId: record.experimentId ?? "",
    variantId: record.variantId ?? "",
    threadId: record.threadId ?? "",
    consentBasis: record.consentBasis ?? "",
    emailSource: record.emailSource ?? "",
    edited: record.edited === true,
    firstSentAt: record.firstSentAt ?? "",
    lastSentAt: record.lastSentAt ?? "",
    touches: record.touches,
    repliedAt: record.repliedAt ?? "",
    replyType: record.replyType ?? "",
    optedOutAt: record.optedOutAt ?? "",
    optOutScope: record.optOutScope ?? "",
    optOutSource: record.optOutSource ?? "",
    bouncedAt: record.bouncedAt ?? "",
    ...(includeEmail ? { bouncedEmail: record.bouncedEmail ?? "" } : {}),
    bookedAt: record.bookedAt ?? "",
    events: record.events.map(summaryEvent),
  };
}

function sentBlocksQualifying(record: OutreachRecord | null, email: string) {
  if (!record?.firstSentAt) return false;
  const current = email.trim().toLowerCase();
  if (record.bouncedAt && record.bouncedEmail && current && current !== record.bouncedEmail.trim().toLowerCase()) return false;
  return true;
}

function cocoCard(company: Company, record: OutreachRecord | null, dnc: DncEntry[], today: string) {
  const scored = scoreCompany(company);
  const [effective] = applyOutreachMarks([company], record ? new Map([[company.id, record]]) : new Map());
  const placed = placeParts(company.place ?? "");
  const link = unsubscribeUrl(company.id);
  return {
    id: company.id,
    org: company.org,
    domain: company.domain,
    sourceUrl: company.sourceUrl,
    industry: company.industry,
    sizeBand: company.sizeBand,
    place: company.place ?? "",
    city: company.city,
    hunterRegion: company.hunterRegion ?? "",
    country: placed.country,
    region: placed.region,
    buyerName: company.buyerName,
    buyerTitle: company.buyerTitle,
    email: company.email,
    emailSource: company.emailSource,
    contactSource: company.contactSource ?? "",
    apolloEmailStatus: company.apolloEmailStatus ?? "",
    contactRetrievedOn: company.contactRetrievedOn ?? "",
    apolloUpdatedOn: company.apolloUpdatedOn ?? "",
    contactLastSeenOn: company.contactLastSeenOn ?? "",
    emailMx: company.emailMx ?? null,
    cardFlags: company.cardFlags ?? [],
    enrichment: company.enrichment ?? "",
    enrichmentOn: company.enrichmentOn ?? "",
    why: company.why,
    whySources: company.whySources ?? [],
    signals: company.signals ?? [],
    profileHits: company.profileHits ?? [],
    facts: company.facts ?? [],
    hunterScore: company.hunterScore ?? null,
    fitRating: company.fitRating ?? null,
    hook: company.hook ?? null,
    fieldSources: company.fieldSources ?? null,
    hunterBreak: company.hunterBreak ?? null,
    score100: scored.total,
    band: scored.band,
    contactReady: isContactReady(company),
    casl: reconciledApolloCasl(company) ?? null,
    caslCheck: caslCheck(company),
    caslStatus: company.caslStatus ?? "",
    review: company.review ?? "unreviewed",
    reviewedOn: company.reviewedOn ?? "",
    filedOn: company.filedOn ?? "",
    pipeline: effective?.pipeline ?? "",
    pipelineOn: effective?.pipelineOn ?? "",
    dnc: dncView(dnc, company.domain, company.email, today),
    outreach: record ? summaryOf(record, true) : null,
    unsubscribeUrl: link,
    stage: cocoStage(company, record, Date.now(), dnc, today),
    sendApproved: record?.sendApproved
      ? {
          eventId: record.sendApproved.eventId,
          subject: record.sendApproved.subject,
          body: record.sendApproved.body,
          touch: record.sendApproved.touch,
        }
      : null,
    draftSkipped: record?.draftSkipped ?? null,
  };
}

type CocoCard = ReturnType<typeof cocoCard>;

export function cocoBlockReasons(company: Company, record: OutreachRecord | null, dnc: DncEntry[], today: string): SkipRule[] {
  return qualifyingFailures(company, record, dnc, today).filter((rule) => rule !== "review");
}

/** Stages Coco's desk shows. Old approval stages are mapped on read and are not stored again. */
export const LEAD_STAGES = ["queued", "drafting", "draft-ready", "sent", "replied", "booked", "won", "lost"] as const;

export type CocoStage = (typeof LEAD_STAGES)[number];

function nextTouchNumber(record: OutreachRecord | null) {
  const touches = record?.touches ?? 0;
  if (touches >= 3) return null;
  return touches + 1;
}

function draftAt(record: OutreachRecord | null, touch: number) {
  return record?.drafts?.[touchKey(touch)];
}

/** A rejection with no later accepted draft. An older rejection does not hide a draft that landed after it. */
function draftFlagged(record: OutreachRecord | null) {
  const rejected = record?.draftRejected;
  if (!rejected?.at || !rejected.check) return false;
  const touch = nextTouchNumber(record);
  if (touch == null) return false;
  const draft = draftAt(record, touch);
  const hasCopy = Boolean(draft?.subject || draft?.body || draft?.editedBody);
  if (!hasCopy || !draft?.draftedAt) return true;
  const drafted = Date.parse(draft.draftedAt);
  const at = Date.parse(rejected.at);
  if (!Number.isFinite(drafted) || !Number.isFinite(at)) return true;
  return at >= drafted;
}

function touchHasDraft(record: OutreachRecord | null, touch: number | null) {
  if (touch == null) return false;
  const draft = draftAt(record, touch);
  return Boolean(draft?.subject || draft?.body || draft?.editedSubject || draft?.editedBody);
}

/**
 * Read-time stage. Stored review and sendApproved are not rewritten.
 * A stored approval with no draft reads as queued. A stored approval, or a
 * wording approval, that already has a draft reads as draft ready.
 * Opt-out reads as lost. A bounce reads as sent. A skip with no letter reads as queued.
 */
export function cocoStage(company: Company, record: OutreachRecord | null, now = Date.now(), _dnc: DncEntry[] = [], _today = edmontonToday()): CocoStage {
  const pipeline = company.pipeline ?? "";
  if (pipeline === "lost") return "lost";
  if (pipeline === "won") return "won";
  if (pipeline === "booked" || record?.bookedAt) return "booked";
  if (record?.repliedAt) return "replied";
  if (record?.optedOutAt) return "lost";
  const touch = nextTouchNumber(record);
  const hasDraft = touchHasDraft(record, touch);
  if (record?.bouncedAt && !hasDraft) return "sent";
  if (hasDraft) return "draft-ready";
  const claim = touch != null ? draftAt(record, touch)?.claim : undefined;
  if (claim && claimLive(claim, now)) return "drafting";
  if ((record?.touches ?? 0) > 0 || record?.bouncedAt) return "sent";
  return "queued";
}

export function stageLabel(stage: CocoStage, record: OutreachRecord | null) {
  if (stage === "sent") return `Sent, ${record?.touches ?? 0} of 3`;
  if (stage === "queued") return "Queued";
  if (stage === "drafting") return "Drafting";
  if (stage === "draft-ready") return "Draft ready";
  if (stage === "booked") return "Booked";
  if (stage === "won") return "Won";
  if (stage === "lost") return "Lost";
  if (stage === "replied") return "Replied";
  return "Queued";
}


export type CocoJoin = {
  stage: CocoStage;
  stageLabel: string;
  status: string;
  touch: number | null;
  subject: string;
  body: string;
  problems: string[];
  blocked: string[];
  skipNote: string;
  draftRejected: { at: string; check: string } | null;
  /** Plain sentence when the draft failed, errored, or was rejected. Empty when the draft can be shown. */
  draftFlag: string;
  unsubscribeAppended: boolean;
  sources: DraftSource[];
  canApproveDraft: boolean;
  canApproveWording: boolean;
  canWithdraw: boolean;
  wordingNote: string;
  unsubscribeUrl: string | null;
  /** Last human send, Edmonton clock is applied by the desk. Empty until a letter has gone. */
  lastSentAt: string;
  /** Gmail message id from the latest sent or follow-up event. */
  gmailMessageId: string;
  /** Section 4. False while the letter fails the humanizer. There is no override. */
  humanizerPass: boolean;
  humanizerNotes: string[];
  /** Set when the letter has to greet with Hello, because the sourced name is unusable. */
  greetingNote: string;
  /** Clean hook text. The letter has to contain this when it is set. */
  letterHook?: string;
  /** The card's hook text. The desk humanizer uses it when letterHook is empty. */
  cardHook?: string;
  /** Clean signal note. The letter has to contain this, or the hook, when it is set. */
  letterSignal?: string;
  /** Set for a no-hook letter. The desk checks this sentence instead of a hook. */
  voiceReference?: LetterReference;
  /** Approved variant id on the stored draft. The desk humanizer uses it for the values exception. */
  variantId?: string;
  /** Card org. The live humanizer needs it to accept a shortened company name. */
  org?: string;
  /** Card contact. The live humanizer needs the given name for the greeting slot. */
  buyerName?: string;
  /** Deterministic QA script result for the stored draft. Absent until a checked draft is stored. */
  qa?: QaResult;
};

function shownDraftSources(draft: OutreachDraft | undefined): DraftSource[] {
  if (!draft?.sources) return [];
  const parsed = parseDraftSources(draft.sources);
  return parsed.ok ? parsed.sources : [];
}

function latestGmailSend(record: OutreachRecord | null) {
  const sent = [...(record?.events ?? [])].reverse().find((event) => event.type === "sent" || event.type === "followup_sent");
  return {
    sentAt: record?.lastSentAt ?? sent?.at ?? "",
    gmailMessageId: sent?.messageId ?? "",
  };
}

function statusFor(stage: CocoStage, record: OutreachRecord | null) {
  if (stage === "queued") return "Queued for Coco.";
  if (stage === "drafting") return "Coco is writing the draft.";
  if (stage === "draft-ready") return "Preview the letter, then use Send now.";
  if (stage === "sent") return `Sent, ${record?.touches ?? 0} of 3.`;
  return "";
}

export function cocoJoin(company: Company, record: OutreachRecord | null, dnc: DncEntry[], today: string, now = Date.now()): CocoJoin {
  const stage = cocoStage(company, record, now, dnc, today);
  const touch = nextTouchNumber(record);
  const draft = touch != null ? draftAt(record, touch) : undefined;
  const subject = draft?.editedSubject ?? draft?.subject ?? "";
  const storedBody = draft?.editedBody ?? draft?.body ?? "";
  const link = unsubscribeUrl(company.id);
  const blocked = cocoBlockReasons(company, record, dnc, today).map((rule) => cocoBlockCopy(rule));
  const flagged = draftFlagged(record);
  const retiredOpener = draft?.noHook === true && noHookBodyHasRetiredOpener(storedBody);
  const draftFlag = retiredOpener
    ? OLD_OPENER_REASON
    : flagged
      ? draftRejectionReason(record?.draftRejected?.check ?? "rejected")
      : "";
  const body = storedBody;
  const shownSubject = subject;
  const hasDraft = Boolean(draft?.subject || draft?.body || draft?.editedBody);
  const specifics = letterSpecifics(company);
  const reference = letterVoiceReference(company, draft);
  const voice = humanizerCheck(shownSubject, body, reference, company, draft?.variantId);
  const voiceReference = "hookText" in reference ? undefined : reference;
  const letterCheck = hasDraft ? draftRejectionCheck(shownSubject, body, company.org) : null;
  const greetingNote = body.startsWith("Hello,") ? "No usable first name. The greeting is Hello." : "";
  const wordingNote = !hasDraft ? "" : !link ? "The unsubscribe link is not available." : "";
  const sent = latestGmailSend(record);
  return {
    stage,
    stageLabel: stageLabel(stage, record),
    status: draftFlag ? draftFlag : statusFor(stage, record),
    touch,
    subject: shownSubject,
    body,
    problems: hasDraft ? draftProblems(body) : [],
    blocked,
    skipNote: record?.draftSkipped?.reason ?? "",
    draftRejected: record?.draftRejected ?? null,
    draftFlag,
    unsubscribeAppended: draft?.unsubscribeAppended === true,
    sources: shownDraftSources(draft),
    canApproveDraft: false,
    canApproveWording: false,
    canWithdraw: Boolean(record?.sendApproved && touch != null && record.sendApproved.touch === touch && (record.touches ?? 0) < record.sendApproved.touch),
    wordingNote,
    unsubscribeUrl: link,
    lastSentAt: sent.sentAt,
    gmailMessageId: sent.gmailMessageId,
    humanizerPass: voice.pass,
    humanizerNotes: voice.notes,
    greetingNote,
    letterHook: specifics.hookText,
    cardHook: company.hook?.text?.trim() ?? "",
    letterSignal: specifics.signalNote,
    voiceReference,
    variantId: draft?.variantId,
    org: company.org,
    buyerName: company.buyerName,
    qa: readStoredQa(draft?.qa),
  };
}

export function qualifyingFailures(company: Company, record: OutreachRecord | null, dnc: DncEntry[], today: string): SkipRule[] {
  const failed: SkipRule[] = [];
  if (countryHoldReason(company)) failed.push(COUNTRY_HOLD_REASON);
  if (!isContactReady(company)) failed.push("contact-ready");
  const recovered =
    !!record?.firstSentAt && !!record.bouncedAt && !sentBlocksQualifying(record, company.email);
  if (sentBlocksQualifying(record, company.email)) failed.push("already-sent");
  const [effective] = applyOutreachMarks([company], record ? new Map([[company.id, record]]) : new Map());
  const pipeline = effective?.pipeline ?? "";
  if (pipeline === "lost" || pipeline === "won" || (pipeline !== "" && !recovered)) failed.push("pipeline");
  if (dncBlocks(dnc, company.domain, company.email, today)) failed.push("do-not-contact");
  if (company.cardFlags?.includes("No unsolicited email")) failed.push("no-unsolicited");
  if (company.cardFlags?.includes("Stale")) failed.push("stale");
  if (company.cardFlags?.includes("Apollo email not verified")) failed.push("apollo-unverified");
  if (company.emailMx === false) failed.push("email-mx");
  if (!company.email.trim()) failed.push("email-blank");
  if (record?.bouncedEmail && company.email.trim().toLowerCase() === record.bouncedEmail.trim().toLowerCase()) {
    failed.push("bounced-email");
  }
  if (!unsubscribeUrl(company.id)) failed.push("no-unsubscribe-link");
  return failed;
}

function inSequence(company: Company, record: OutreachRecord | null) {
  if (!record?.firstSentAt) return false;
  if (record.repliedAt || record.optedOutAt || record.bouncedAt || record.bookedAt) return false;
  if (record.touches >= 3) return false;
  const [effective] = applyOutreachMarks([company], new Map([[company.id, record]]));
  const pipeline = effective?.pipeline ?? "";
  return pipeline !== "lost" && pipeline !== "won";
}

function encodeCursor(key: string) {
  return Buffer.from(key, "utf8").toString("base64url");
}

function decodeCursor(cursor: string) {
  try {
    const text = Buffer.from(cursor, "base64url").toString("utf8");
    if (!text || text.length > 500) return null;
    return text;
  } catch {
    return null;
  }
}

function pageByKey<T>(rows: T[], limit: number, cursor: string | null, keyOf: (row: T) => string) {
  let start = 0;
  if (cursor) {
    const key = decodeCursor(cursor);
    if (!key) throw new InvalidParam("cursor");
    const index = rows.findIndex((row) => keyOf(row) === key);
    if (index < 0) throw new InvalidParam("cursor");
    start = index + 1;
  }
  const slice = rows.slice(start, start + limit);
  const last = slice.at(-1);
  const more = start + slice.length < rows.length;
  return { slice, total: rows.length, nextCursor: more && last ? encodeCursor(keyOf(last)) : null };
}

function readLimit(url: URL) {
  const raw = url.searchParams.get("limit");
  if (raw == null || raw === "") return 25;
  if (!/^\d+$/.test(raw)) throw new InvalidParam("limit");
  const limit = Number(raw);
  if (limit < 1 || limit > 50) throw new InvalidParam("limit");
  return limit;
}

function readSince(url: URL) {
  const raw = url.searchParams.get("since");
  if (raw == null || raw === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(raw)) {
    throw new InvalidParam("since");
  }
  const parsed = new Date(raw.length === 10 ? `${raw}T00:00:00.000Z` : raw);
  if (Number.isNaN(parsed.getTime())) throw new InvalidParam("since");
  return parsed.toISOString();
}

function qualifyingKey(card: CocoCard) {
  const score = typeof card.hunterScore === "number" ? card.hunterScore : -1;
  return JSON.stringify([score, card.filedOn, card.id]);
}

export async function handleCardRead(url: URL) {
  try {
    const view = url.searchParams.get("view")?.trim() ?? "";
    const limit = readLimit(url);
    const cursor = url.searchParams.get("cursor");
    const redis = await getRedisClient();
    if (!redis) return json({ error: "Unavailable", retryable: true }, 503);
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return json({ error: "Unavailable", retryable: true }, 503);
    const records = await readOutreachMap(redis);
    const dnc = await loadDoNotContact(redis);
    const today = edmontonToday();
    if (view === "card") {
      const id = url.searchParams.get("id")?.trim() ?? "";
      if (!id) throw new InvalidParam("id");
      const company = loaded.book.companies.find((item) => item.id === id);
      if (!company) return json({ error: "unknown-card" }, 404);
      await settleStaleNoHookDraft(company);
      const freshBook = await loadBook();
      const freshCompany = freshBook.book.companies.find((item) => item.id === id) ?? company;
      const freshRecord = (await readOutreachRecord(redis, id)) ?? records.get(id) ?? null;
      const touch = nextTouchNumber(freshRecord);
      const storedQa = touch == null ? undefined : readStoredQa(draftAt(freshRecord, touch)?.qa);
      return json(
        {
          view,
          card: {
            ...cocoCard(freshCompany, freshRecord, dnc, today),
            cocoDraft: freshCompany.cocoDraft ?? null,
            checked: freshCompany.cocoDraft === "checked",
            qa: storedQa ? publishedQa(storedQa) : null,
          },
        },
        200,
      );
    }
    if (view === "qualifying") {
      const heldNoEmail = countHeldNoEmail(loaded.book.companies);
      const skipped = Object.fromEntries(SKIP_RULES.map((rule) => [rule, 0])) as Record<SkipRule, number>;
      const passed: CocoCard[] = [];
      for (const company of loaded.book.companies) {
        if (!hasUsableEmail(company)) continue;
        if (company.review === "skipped" || company.review === "expired-unreviewed" || company.review === "held" || company.review === "research") {
          skipped.review += 1;
          continue;
        }
        const failed = qualifyingFailures(company, records.get(company.id) ?? null, dnc, today);
        if (failed.length > 0) {
          for (const rule of failed) skipped[rule] += 1;
          continue;
        }
        passed.push(cocoCard(company, records.get(company.id) ?? null, dnc, today));
      }
      passed.sort((a, b) => {
        const score = (b.hunterScore ?? -1) - (a.hunterScore ?? -1);
        if (score !== 0) return score;
        const filed = a.filedOn.localeCompare(b.filedOn);
        if (filed !== 0) return filed;
        return a.id.localeCompare(b.id);
      });
      const page = pageByKey(passed, limit, cursor, qualifyingKey);
      return json({ view, total: page.total, nextCursor: page.nextCursor, skipped, heldNoEmail, cards: page.slice }, 200);
    }
    if (view === "in-sequence") {
      const cards = loaded.book.companies
        .filter((company) => inSequence(company, records.get(company.id) ?? null))
        .map((company) => cocoCard(company, records.get(company.id) ?? null, dnc, today))
        .sort((a, b) => {
          const left = a.outreach?.lastSentAt ?? "";
          const right = b.outreach?.lastSentAt ?? "";
          const byTime = left.localeCompare(right);
          return byTime === 0 ? a.id.localeCompare(b.id) : byTime;
        });
      const page = pageByKey(cards, limit, cursor, (card) => JSON.stringify([card.outreach?.lastSentAt ?? "", card.id]));
      return json({ view, total: page.total, nextCursor: page.nextCursor, cards: page.slice }, 200);
    }
    if (view === "queued") {
      const now = Date.now();
      const skipped = Object.fromEntries(SKIP_RULES.filter((rule) => rule !== "review").map((rule) => [rule, 0])) as Record<string, number>;
      const waiting: { card: CocoCard; sort: string }[] = [];
      for (const company of loaded.book.companies) {
        const record = records.get(company.id) ?? null;
        const waitingDraft = Boolean(record?.queue?.queuedAt) && !record?.firstSentAt;
        const waitingSend = Boolean(record?.sendApproved) && (record?.touches ?? 0) < (record?.sendApproved?.touch ?? 0);
        if (!waitingDraft && !waitingSend) continue;
        const reasons = cocoBlockReasons(company, record, dnc, today);
        if (reasons.length > 0) {
          for (const rule of reasons) skipped[rule] = (skipped[rule] ?? 0) + 1;
          continue;
        }
        const stage = cocoStage(company, record, now, dnc, today);
        if (waitingDraft && !waitingSend && stage === "drafting") continue;
        const sort = record?.queue?.queuedAt || record?.sendApproved?.at || "";
        waiting.push({ card: cocoCard(company, record, dnc, today), sort });
      }
      waiting.sort((a, b) => a.sort.localeCompare(b.sort) || a.card.id.localeCompare(b.card.id));
      const page = pageByKey(waiting.map((item) => item.card), limit, cursor, (card) => card.id);
      return json({ view, total: page.total, nextCursor: page.nextCursor, skipped, cards: page.slice }, 200);
    }
    const since = readSince(url);
    const cards = loaded.book.companies
      .flatMap((company) => {
        const record = records.get(company.id);
        if (!record) return [];
        if (since && !record.events.some((event) => event.at >= since)) return [];
        const scored = scoreCompany(company);
        const [effective] = applyOutreachMarks([company], new Map([[company.id, record]]));
        return [
          {
            id: company.id,
            org: company.org,
            domain: company.domain,
            hunterScore: company.hunterScore ?? null,
            score100: scored.total,
            band: scored.band,
            pipeline: effective?.pipeline ?? "",
            pipelineOn: effective?.pipelineOn ?? "",
            outreach: summaryOf(record, false),
            unsubscribeUrl: unsubscribeUrl(company.id),
          },
        ];
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    const page = pageByKey(cards, limit, cursor, (card) => card.id);
    return json({ view: "outreach", total: page.total, nextCursor: page.nextCursor, cards: page.slice }, 200);
  } catch (error) {
    if (error instanceof InvalidParam) return json({ error: "invalid", field: error.field }, 400);
    return json({ error: "Unavailable", retryable: true }, 503);
  }
}

export type WakeFetch = (input: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number }>;

function webhookReady() {
  const url = (process.env.COCO_DRAFT_WEBHOOK_URL ?? "").trim();
  const key = (process.env.COCO_DRAFT_WEBHOOK_KEY ?? "").trim();
  const header = (process.env.COCO_DRAFT_WEBHOOK_HEADER ?? "").trim();
  if (!url || !key || !header || !/^[A-Za-z0-9-]+$/.test(header)) return null;
  return { url, key, header };
}

async function logWakeFailure(cardId: string, status: number, reason: "not-configured" | "http" | "thrown") {
  console.error(JSON.stringify({ webhook: "coco-draft", cardId, status, reason }));
  await noteCocoWakeFailure();
}

async function staffTestCardBlocksWake(cardId: string) {
  try {
    const loaded = await loadBook();
    const company = loaded.book.companies.find((item) => item.id === cardId);
    return Boolean(company && isTestCard(company));
  } catch {
    return false;
  }
}

/** Wakes Coco with the card id only. The header name comes from COCO_DRAFT_WEBHOOK_HEADER. A missing setting makes no call. The card waits at pending. A staff test card is not woken. */
export async function wakeCocoDraft(cardId: string, fetchImpl?: WakeFetch) {
  if (await staffTestCardBlocksWake(cardId)) return { called: false, status: 0 };
  try {
    await setCocoDraftStatus(cardId, "pending");
  } catch {
    // A missed status must not stop the wake.
  }
  const ready = webhookReady();
  if (!ready) {
    await logWakeFailure(cardId, 0, "not-configured");
    return { called: false, status: 0 };
  }
  const call = fetchImpl ?? fetch;
  try {
    const response = await call(ready.url, {
      method: "POST",
      headers: { "content-type": "application/json", [ready.header]: ready.key },
      body: JSON.stringify({ cardId }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (response.status < 200 || response.status >= 300) {
      await logWakeFailure(cardId, response.status, "http");
      return { called: true, status: response.status };
    }
    console.info(JSON.stringify({ webhook: "coco-draft", cardId, status: response.status }));
    return { called: true, status: response.status };
  } catch {
    await logWakeFailure(cardId, 0, "thrown");
    return { called: true, status: 0 };
  }
}

export const COCO_PREDRAFT_BY = "coco-predraft";

/** Queue mark for a stored no-hook letter that is not the v2 template. */
export const STALE_NO_HOOK_BY = "coco-stale-redraft";

let draftHumanizer: typeof humanizerCheck = humanizerCheck;

/** Tests only. Null restores humanizerCheck. The send path does not use this. */
export function setDraftHumanizerForTests(fn: typeof humanizerCheck | null) {
  draftHumanizer = fn ?? humanizerCheck;
}

function activeDraftCopy(draft: OutreachDraft | undefined) {
  return {
    subject: draft?.editedSubject ?? draft?.subject ?? "",
    body: draft?.editedBody ?? draft?.body ?? "",
  };
}

/**
 * Sets cocoDraft from the letter that was just stored.
 * An exact no-hook template is checked and does not call the humanizer.
 * A no-hook letter whose company or first name fails the slot allowlist is not pre-cleared. It goes through the humanizer, and stays unchecked when that fails.
 * Any other no-hook letter is flagged as template drift and is not checked.
 * A hooked letter is checked only when the humanizer passes.
 * The {hook} slot may be a natural sentence. The approved text around that slot still has to match.
 * event.checked is ignored. sendApproved is not written.
 */
export async function applyDraftVoiceCheck(company: Company, touch: number) {
  const redis = await getRedisClient();
  if (!redis) return;
  if (touch !== 1 && touch !== 2 && touch !== 3) return;
  const link = unsubscribeUrl(company.id);
  let checked = false;
  await withOutreachLock(redis, company.id, async () => {
    const record = await readOutreachRecord(redis, company.id);
    if (!record?.drafts) return;
    const key = touchKey(touch);
    const draft = record.drafts[key];
    if (!draft) return;
    const copy = activeDraftCopy(draft);
    if (draft.variantId && isApprovedVariantId(draft.variantId)) {
      const variant = approvedVariantCheck({
        variantId: draft.variantId,
        subject: copy.subject,
        body: copy.body,
        company: company.org,
        firstName: usableFirstName(company.buyerName),
        hook: company.hook?.text,
      });
      if (!variant.ok) {
        draft.humanizerPass = false;
        draft.humanizerNotes = variant.reasons;
        record.draftRejected = { at: new Date().toISOString(), check: "variant-template" };
        record.drafts = { ...record.drafts, [key]: draft };
        await writeOutreachRecord(redis, record);
        checked = false;
        return;
      }
      const reference = isNoHookVariantId(draft.variantId)
        ? { sourcedFact: company.org.trim() }
        : { hookText: (company.hook?.text ?? "").replace(/\u2014/g, ",").trim() };
      const voice = draftHumanizer(copy.subject, copy.body, reference, company, draft.variantId);
      draft.humanizerPass = voice.pass;
      draft.humanizerNotes = voice.notes;
      if (voice.pass) delete record.draftRejected;
      else record.draftRejected = { at: new Date().toISOString(), check: "humanizer" };
      record.drafts = { ...record.drafts, [key]: draft };
      await writeOutreachRecord(redis, record);
      checked = voice.pass;
      return;
    }
    if (draft.noHook === true && noHookSlotsAllowPreClear(company)) {
      const match = noHookTemplateMatches(company, copy.subject, copy.body, link);
      if (match) delete record.draftRejected;
      else record.draftRejected = { at: new Date().toISOString(), check: noHookDriftCheck(copy.body) };
      draft.humanizerPass = false;
      record.drafts = { ...record.drafts, [key]: draft };
      await writeOutreachRecord(redis, record);
      checked = match;
      return;
    }
    const voice = draftHumanizer(copy.subject, copy.body, letterVoiceReference(company, draft), company);
    draft.humanizerPass = voice.pass;
    draft.humanizerNotes = voice.notes;
    if (voice.pass) delete record.draftRejected;
    else record.draftRejected = { at: new Date().toISOString(), check: "humanizer" };
    record.drafts = { ...record.drafts, [key]: draft };
    await writeOutreachRecord(redis, record);
    checked = voice.pass;
  });
  await setCocoDraftStatus(company.id, checked ? "checked" : "drafted");
}

export type StaleNoHookResult =
  | { kind: "none" | "fresh" | "unavailable" }
  | { kind: "stale"; wake: boolean };

/**
 * A stored no-hook draft that is not the v2 template is stale.
 * The old text is copied into retiredDrafts and the active draft is left as it is.
 * cocoDraft is not checked. requeue sets the queue so the overnight run can wake Coco.
 * A v2 match is not written.
 */
export async function settleStaleNoHookDraft(company: Company, options?: { requeue?: boolean }): Promise<StaleNoHookResult> {
  const redis = await getRedisClient();
  if (!redis) return { kind: "unavailable" };
  const link = unsubscribeUrl(company.id);
  const result = await withOutreachLock(redis, company.id, async (): Promise<StaleNoHookResult> => {
    const record = await readOutreachRecord(redis, company.id);
    const draft = record?.drafts?.["1"];
    if (!record || draft?.noHook !== true) return { kind: "none" };
    const copy = activeDraftCopy(draft);
    if (noHookTemplateMatches(company, copy.subject, copy.body, link)) return { kind: "fresh" };
    const history = record.retiredDrafts ?? [];
    const already = history.some((item) => item.subject === copy.subject && item.body === copy.body);
    if (!already) {
      record.retiredDrafts = [
        ...history,
        { at: new Date().toISOString(), touch: 1, subject: copy.subject, body: copy.body, reason: NO_HOOK_DRIFT_CHECK },
      ];
    }
    record.draftRejected = { at: new Date().toISOString(), check: noHookDriftCheck(copy.body) };
    const requeue = options?.requeue === true;
    const alreadyQueued = already && record.queue?.queuedBy === STALE_NO_HOOK_BY;
    if (requeue && !alreadyQueued) {
      record.queue = { queuedAt: new Date().toISOString(), queuedBy: STALE_NO_HOOK_BY };
    }
    await writeOutreachRecord(redis, record);
    return { kind: "stale", wake: requeue && !alreadyQueued };
  });
  if (!result || result.kind !== "stale") return result ?? { kind: "unavailable" };
  await setCocoDraftStatus(company.id, "drafted");
  return result;
}

/**
 * Files one background draft. Does not approve the lead and does not send.
 * A letter that fails the draft check is stored and flagged. The words stay so they can be edited.
 * A card that already has a draft or a flag is left alone.
 */
export async function storeBackgroundDraft(input: {
  company: Company;
  subject: string;
  body: string;
  /** Marks a no-hook predraft. Ignored while the slot is empty. */
  noHook?: boolean;
  /** Campaign, geography, headcount, hook quality, and variant id. Omitted leaves the draft unchanged. */
  tracking?: PerformanceTags;
}): Promise<"ready" | "flagged" | "skipped" | "unavailable"> {
  const redis = await getRedisClient();
  if (!redis) return "unavailable";
  const loadedBook = await loadBook();
  if (loadedBook.storage !== "redis" || !redis.hgetall) {
    logCompliance("draft", { draft: false, reason: "compliance check failed", dedupe: "held" });
    return "skipped";
  }
  let records: Map<string, OutreachRecord>;
  try {
    records = await readOutreachMap(redis);
  } catch {
    logCompliance("draft", { draft: false, reason: "compliance check failed", dedupe: "held" });
    return "skipped";
  }
  const dnc = await loadDoNotContact(redis);
  const listed = loadedBook.book.companies.find((item) => item.id === input.company.id) ?? input.company;
  const freshRecord = records.get(input.company.id);
  const decision = routeCompliance({
    company: listed,
    companies: loadedBook.book.companies,
    dnc,
    records,
    optOuts: freshRecord?.optedOutAt
      ? [{ domain: listed.domain, email: freshRecord.optOutScope === "company" ? "" : listed.email }]
      : [],
    point: "drafted",
    on: edmontonToday(),
    prior: listed.complianceStamps,
  });
  logCompliance("draft", decision);
  const stamped = await storeComplianceStamps(listed.id, decision.stamps);
  if (!decision.draft || stamped === "failed") return "skipped";
  const link = unsubscribeUrl(input.company.id);
  const body = input.body;
  const check = draftRejectionCheck(input.subject, body, input.company.org);
  const now = new Date().toISOString();
  const stored = await withOutreachLock(redis, input.company.id, async () => {
    const fresh = (await readOutreachRecord(redis, input.company.id)) ?? { cardId: input.company.id, touches: 0, events: [] };
    if (fresh.firstSentAt || fresh.sendApproved || fresh.draftSkipped || (fresh.touches ?? 0) > 0) return "skipped" as const;
    if (fresh.draftRejected?.check) return "flagged" as const;
    const prior = fresh.drafts?.["1"];
    if (prior?.subject || prior?.body || prior?.editedBody) return "skipped" as const;
    if (!link || check) {
      fresh.draftRejected = { at: now, check: check ?? "no-unsubscribe" };
      fresh.queue = fresh.queue ?? { queuedAt: now, queuedBy: COCO_PREDRAFT_BY };
      const drafts = { ...(fresh.drafts ?? {}) };
      drafts["1"] = {
        subject: input.subject,
        body,
        draftedAt: now,
        ...(input.tracking ? draftTrackingFields(input.tracking) : {}),
      };
      fresh.drafts = drafts;
      await writeOutreachRecord(redis, fresh);
      return "flagged" as const;
    }
    fresh.queue = fresh.queue ?? { queuedAt: now, queuedBy: COCO_PREDRAFT_BY };
    const drafts = { ...(fresh.drafts ?? {}) };
    const noHook = input.noHook === true && noHookSlotFilled();
    const tracking = input.tracking ? draftTrackingFields(input.tracking) : {};
    drafts["1"] = {
      subject: input.subject,
      body,
      draftedAt: now,
      problems: draftProblems(body),
      humanizerPass: false,
      humanizerNotes: [],
      ...(noHook ? { noHook: true } : {}),
      ...tracking,
    };
    fresh.drafts = drafts;
    delete fresh.draftRejected;
    await writeOutreachRecord(redis, fresh);
    return "ready" as const;
  });
  if (stored === "ready") await applyDraftVoiceCheck(input.company, 1);
  return stored ?? "unavailable";
}

/**
 * Replaces an unsent no-hook draft with the hooked letter.
 * A sent letter, an edited draft, and a card without the no-hook mark are left alone.
 * A hooked letter is checked only when the humanizer passes on store.
 */
export async function replaceUnsentNoHookDraft(input: {
  company: Company;
  subject: string;
  body: string;
}): Promise<boolean> {
  const redis = await getRedisClient();
  if (!redis) return false;
  const link = unsubscribeUrl(input.company.id);
  const body = input.body;
  const check = draftRejectionCheck(input.subject, body, input.company.org);
  if (check || !link) return false;
  const now = new Date().toISOString();
  const stored = await withOutreachLock(redis, input.company.id, async () => {
    const fresh = await readOutreachRecord(redis, input.company.id);
    if (!fresh || recordAlreadySent(fresh) || fresh.sendApproved) return false;
    const draft = fresh.drafts?.["1"];
    if (draft?.noHook !== true || draft.sent || draft.editedSubject || draft.editedBody) return false;
    const next: OutreachDraft = {
      ...draft,
      subject: input.subject,
      body,
      draftedAt: now,
      problems: draftProblems(body),
      humanizerPass: false,
      humanizerNotes: [],
    };
    delete next.noHook;
    fresh.drafts = { ...(fresh.drafts ?? {}), "1": next };
    if (fresh.draftSkipped?.reason === NEEDS_RESEARCH_REASON) delete fresh.draftSkipped;
    await writeOutreachRecord(redis, fresh);
    return true;
  });
  if (stored === true) await applyDraftVoiceCheck(input.company, 1);
  return stored === true;
}

function draftCopy(draft: OutreachDraft | undefined) {
  if (!draft) return [];
  return [draft.subject, draft.body, draft.editedSubject, draft.editedBody].filter(
    (text): text is string => typeof text === "string" && text.trim().length > 0,
  );
}

function recordAlreadySent(record: OutreachRecord) {
  if (record.firstSentAt || (record.touches ?? 0) > 0) return true;
  return Object.values(record.drafts ?? {}).some((draft) => Boolean(draft?.sent));
}

function recordLeaks(record: OutreachRecord, org: string) {
  for (const draft of Object.values(record.drafts ?? {})) {
    if (draft?.sent) continue;
    if (draftCopy(draft).some((text) => draftLeaksInternal(text, org))) return true;
  }
  if (!record.sendApproved) return false;
  return draftLeaksInternal(record.sendApproved.subject, org) || draftLeaksInternal(record.sendApproved.body, org);
}

/** Marks a card that has nothing specific to quote. Does not write a draft and does not send. */
export async function markNeedsResearch(cardId: string) {
  const redis = await getRedisClient();
  if (!redis) return false;
  const stored = await withOutreachLock(redis, cardId, async () => {
    const fresh = (await readOutreachRecord(redis, cardId)) ?? { cardId, touches: 0, events: [] };
    if (recordAlreadySent(fresh) || fresh.sendApproved) return false;
    const draft = fresh.drafts?.["1"];
    if (draft?.subject || draft?.body || draft?.editedSubject || draft?.editedBody || draft?.sent) return false;
    if (fresh.draftSkipped?.reason === NEEDS_RESEARCH_REASON) return false;
    fresh.draftSkipped = { reason: NEEDS_RESEARCH_REASON, touch: 1, at: new Date().toISOString() };
    await writeOutreachRecord(redis, fresh);
    return true;
  });
  return stored === true;
}

/** Clears a Needs research skip after a sourced fact lands. Any other skip is left as it is. */
export async function clearNeedsResearch(cardId: string) {
  const redis = await getRedisClient();
  if (!redis) return false;
  const stored = await withOutreachLock(redis, cardId, async () => {
    const fresh = await readOutreachRecord(redis, cardId);
    if (!fresh || fresh.draftSkipped?.reason !== NEEDS_RESEARCH_REASON) return false;
    delete fresh.draftSkipped;
    await writeOutreachRecord(redis, fresh);
    return true;
  });
  return stored === true;
}

/** Records that Archer found no usable fact. A later pass does not wake the card again. */
export async function noteResearchedNoFact(cardId: string, fact: { reason: string; checkedOn: string }) {
  const redis = await getRedisClient();
  if (!redis) return false;
  const stored = await withOutreachLock(redis, cardId, async () => {
    const fresh = (await readOutreachRecord(redis, cardId)) ?? { cardId, touches: 0, events: [] };
    fresh.researchedNoFact = { reason: fact.reason, checkedOn: fact.checkedOn, at: new Date().toISOString() };
    await writeOutreachRecord(redis, fresh);
    return true;
  });
  return stored === true;
}

/** Drops the no-fact stamp after a sourced fact lands. */
export async function clearResearchedNoFact(cardId: string) {
  const redis = await getRedisClient();
  if (!redis) return false;
  const stored = await withOutreachLock(redis, cardId, async () => {
    const fresh = await readOutreachRecord(redis, cardId);
    if (!fresh?.researchedNoFact) return false;
    delete fresh.researchedNoFact;
    await writeOutreachRecord(redis, fresh);
    return true;
  });
  return stored === true;
}

/** Records that Archer accepted the research wake. A second pass does not wake the card again. */
export async function noteArcherWoken(cardId: string) {
  const redis = await getRedisClient();
  if (!redis) return false;
  const stored = await withOutreachLock(redis, cardId, async () => {
    const fresh = (await readOutreachRecord(redis, cardId)) ?? { cardId, touches: 0, events: [] };
    if (fresh.archerWokenAt) return true;
    fresh.archerWokenAt = new Date().toISOString();
    await writeOutreachRecord(redis, fresh);
    return true;
  });
  return stored === true;
}

export type ClearedLeaks = { count: number; companies: string[] };

/**
 * Clears stored draft text that contains an internal label. The card, its why, and its research stay.
 * A sent letter is left as it was. Nothing here sends mail.
 */
export async function clearLeakedDrafts(): Promise<ClearedLeaks> {
  const empty: ClearedLeaks = { count: 0, companies: [] };
  const redis = await getRedisClient();
  if (!redis) return empty;
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return empty;
  const records = await readOutreachMap(redis);
  const cleared: string[] = [];
  const clearedIds = new Set<string>();
  for (const company of loaded.book.companies) {
    const record = records.get(company.id);
    if (!record || recordAlreadySent(record) || !recordLeaks(record, company.org)) continue;
    const did = await withOutreachLock(redis, company.id, async () => {
      const fresh = await readOutreachRecord(redis, company.id);
      if (!fresh || recordAlreadySent(fresh) || !recordLeaks(fresh, company.org)) return false;
      const drafts = { ...(fresh.drafts ?? {}) };
      for (const key of ["1", "2", "3"] as const) {
        const draft = drafts[key];
        if (!draft || draft.sent) continue;
        if (!draftCopy(draft).some((text) => draftLeaksInternal(text, company.org))) continue;
        const next: OutreachDraft = { ...draft };
        delete next.subject;
        delete next.body;
        delete next.editedSubject;
        delete next.editedBody;
        delete next.problems;
        delete next.humanizerPass;
        delete next.humanizerNotes;
        drafts[key] = next;
      }
      fresh.drafts = drafts;
      if (
        fresh.sendApproved &&
        (draftLeaksInternal(fresh.sendApproved.subject, company.org) || draftLeaksInternal(fresh.sendApproved.body, company.org))
      ) {
        fresh.sendApproved = undefined;
      }
      delete fresh.draftRejected;
      const specifics = letterSpecifics(company);
      if (!specifics.hookText && !specifics.signalNote) {
        fresh.draftSkipped = { reason: NEEDS_RESEARCH_REASON, touch: 1, at: new Date().toISOString() };
      }
      await writeOutreachRecord(redis, fresh);
      return true;
    });
    if (did) {
      cleared.push(company.org);
      clearedIds.add(company.id);
    }
  }
  const latest = await loadBook();
  if (latest.storage === "redis") {
    let bookChanged = false;
    const companies = latest.book.companies.map((company) => {
      const record = records.get(company.id);
      if (record && recordAlreadySent(record)) return company;
      const subjectLeaks = Boolean(company.draftSubject.trim()) && draftLeaksInternal(company.draftSubject, company.org);
      const bodyLeaks = Boolean(company.draftBody.trim()) && draftLeaksInternal(company.draftBody, company.org);
      if (!subjectLeaks && !bodyLeaks) return company;
      bookChanged = true;
      if (!clearedIds.has(company.id)) {
        cleared.push(company.org);
        clearedIds.add(company.id);
      }
      return {
        ...company,
        draftSubject: subjectLeaks ? "" : company.draftSubject,
        draftBody: bodyLeaks ? "" : company.draftBody,
      };
    });
    if (bookChanged) await saveBook({ ...latest.book, companies });
  }
  console.info(JSON.stringify({ coco: "cleared-leaked-drafts", count: cleared.length, companies: cleared }));
  return { count: cleared.length, companies: cleared };
}

function isSitePredraft(record: OutreachRecord) {
  if (record.events.some((event) => event.type === "drafted")) return false;
  if (record.queue?.queuedBy === COCO_PREDRAFT_BY) return true;
  return Object.values(record.drafts ?? {}).some((draft) => typeof draft?.humanizerPass === "boolean");
}

function unsourcedPredraftCopy(record: OutreachRecord) {
  return Object.values(record.drafts ?? {}).some((draft) => draft && !draft.sent && draftCopy(draft).length > 0);
}

/** A filed no-hook letter stays only while the slot is set. An empty slot clears it with every other unsourced predraft. */
function keptNoHookCopy(record: OutreachRecord) {
  if (!noHookSlotFilled()) return false;
  return Object.values(record.drafts ?? {}).some((draft) => draft?.noHook === true && !draft.sent && draftCopy(draft).length > 0);
}

/**
 * Removes stored site predrafts when isSourcedFact is false.
 * A no-hook draft is kept only while the slot is set. An empty slot clears it too.
 * A verified hook or a dated signal with a page URL counts. A description, a website line,
 * an org/industry/place sentence, and markup do not. Sent mail and a letter Coco posted stay.
 * The card's cocoDraft status is left as it is.
 * Idempotent: a second run finds no draft text and writes nothing.
 * The hunter cron runs this before the hunt, and every predraft pass runs it again.
 */
export async function clearUnsourcedSitePredrafts(): Promise<ClearedLeaks> {
  const empty: ClearedLeaks = { count: 0, companies: [] };
  const redis = await getRedisClient();
  if (!redis) return empty;
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return empty;
  const records = await readOutreachMap(redis);
  const cleared: string[] = [];
  for (const company of loaded.book.companies) {
    if (isSourcedFact(company)) continue;
    const record = records.get(company.id);
    if (!record || recordAlreadySent(record) || record.sendApproved) continue;
    if (!isSitePredraft(record) || !unsourcedPredraftCopy(record)) continue;
    if (keptNoHookCopy(record)) continue;
    const did = await withOutreachLock(redis, company.id, async () => {
      const fresh = await readOutreachRecord(redis, company.id);
      if (!fresh || recordAlreadySent(fresh) || fresh.sendApproved) return false;
      if (!isSitePredraft(fresh) || !unsourcedPredraftCopy(fresh)) return false;
      if (isSourcedFact(company)) return false;
      if (keptNoHookCopy(fresh)) return false;
      const drafts = { ...(fresh.drafts ?? {}) };
      for (const key of ["1", "2", "3"] as const) {
        const draft = drafts[key];
        if (!draft || draft.sent) continue;
        if (draftCopy(draft).length === 0) continue;
        const next: OutreachDraft = { ...draft };
        delete next.subject;
        delete next.body;
        delete next.editedSubject;
        delete next.editedBody;
        delete next.problems;
        delete next.humanizerPass;
        delete next.humanizerNotes;
        delete next.noHook;
        drafts[key] = next;
      }
      fresh.drafts = drafts;
      delete fresh.draftRejected;
      if (fresh.draftSkipped?.reason !== NEEDS_RESEARCH_REASON) {
        fresh.draftSkipped = { reason: NEEDS_RESEARCH_REASON, touch: 1, at: new Date().toISOString() };
      }
      await writeOutreachRecord(redis, fresh);
      return true;
    });
    if (did) cleared.push(company.org);
  }
  console.info(JSON.stringify({ coco: "cleared-unsourced-predrafts", count: cleared.length, companies: cleared }));
  return { count: cleared.length, companies: cleared };
}

export type DeskCocoResult =
  | { ok: true; stage: CocoStage; warnings?: string[] }
  | { ok: false; error: string; reasons?: string[] };

/** Writes the queue only. Does not set review, does not wake Coco, and does not send. */
export async function enqueueOutreach(input: { cardId: string; queuedBy: string }): Promise<DeskCocoResult> {
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "unavailable" };
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return { ok: false, error: "unavailable" };
  const company = loaded.book.companies.find((item) => item.id === input.cardId);
  if (!company) return { ok: false, error: "unknown-card" };
  const dnc = await loadDoNotContact(redis);
  const today = edmontonToday();
  const existing = await readOutreachRecord(redis, company.id);
  const reasons = cocoBlockReasons(company, existing, dnc, today);
  if (reasons.length > 0) return { ok: false, error: "blocked", reasons };
  if (!emailableLead(company)) {
    return {
      ok: false,
      error: "blocked",
      reasons: [company.status === "stopped" ? "This card is stopped." : "This card cannot be emailed."],
    };
  }
  const readyTouch = nextTouchNumber(existing);
  const readyDraft = readyTouch != null ? existing?.drafts?.[touchKey(readyTouch)] : undefined;
  if (readyDraft && (readyDraft.subject || readyDraft.body || readyDraft.editedBody)) {
    return { ok: true, stage: cocoStage(company, existing, Date.now(), dnc, today) };
  }
  let stored: OutreachRecord | null = null;
  try {
    stored = await withOutreachLock(redis, company.id, async () => {
      const fresh = (await readOutreachRecord(redis, company.id)) ?? { cardId: company.id, touches: 0, events: [] };
      if (fresh.queue?.queuedAt) return fresh;
      fresh.queue = { queuedAt: new Date().toISOString(), queuedBy: input.queuedBy };
      await writeOutreachRecord(redis, fresh);
      return fresh;
    });
  } catch {
    return { ok: false, error: "queue" };
  }
  if (!stored) return { ok: false, error: "queue" };
  return { ok: true, stage: cocoStage(company, stored, Date.now(), dnc, today) };
}

/** A no-hook letter that still prints the retired opener. The card shows this before a settle write. */
function noHookCopyHasRetiredOpener(record: OutreachRecord | null) {
  const touch = nextTouchNumber(record);
  if (touch == null) return false;
  const draft = draftAt(record, touch);
  if (draft?.noHook !== true) return false;
  return noHookBodyHasRetiredOpener(draft.editedBody ?? draft.body ?? "");
}

/** Clears a flagged letter, queues it, and wakes Coco. Does not set review and does not send. */
export async function redraftFlaggedDraft(input: { cardId: string; queuedBy: string }): Promise<DeskCocoResult> {
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "unavailable" };
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return { ok: false, error: "unavailable" };
  const company = loaded.book.companies.find((item) => item.id === input.cardId);
  if (!company) return { ok: false, error: "unknown-card" };
  const dnc = await loadDoNotContact(redis);
  const today = edmontonToday();
  const existing = await readOutreachRecord(redis, company.id);
  if (!draftFlagged(existing) && !noHookCopyHasRetiredOpener(existing)) return { ok: false, error: "draft" };
  const reasons = cocoBlockReasons(company, existing, dnc, today);
  if (reasons.length > 0) return { ok: false, error: "blocked", reasons };
  let stored: OutreachRecord | null = null;
  try {
    stored = await withOutreachLock(redis, company.id, async () => {
      const fresh = (await readOutreachRecord(redis, company.id)) ?? { cardId: company.id, touches: 0, events: [] };
      delete fresh.draftRejected;
      if (fresh.drafts) {
        const touch = nextTouchNumber(fresh) ?? 1;
        const key = touchKey(touch);
        const prior = fresh.drafts[key];
        if (prior) {
          const kept = { ...prior };
          delete kept.subject;
          delete kept.body;
          delete kept.editedSubject;
          delete kept.editedBody;
          delete kept.draftedAt;
          fresh.drafts = { ...fresh.drafts, [key]: kept };
        }
      }
      fresh.queue = { queuedAt: new Date().toISOString(), queuedBy: input.queuedBy };
      await writeOutreachRecord(redis, fresh);
      return fresh;
    });
  } catch {
    return { ok: false, error: "queue" };
  }
  if (!stored) return { ok: false, error: "queue" };
  await setCocoDraftStatus(company.id, "drafted");
  await wakeCocoDraft(company.id);
  return { ok: true, stage: cocoStage(company, stored, Date.now(), dnc, today) };
}

export async function saveCocoDraftEdit(input: {
  cardId: string;
  touch: number;
  subject: string;
  body: string;
}): Promise<DeskCocoResult> {
  if (input.touch !== 1 && input.touch !== 2 && input.touch !== 3) return { ok: false, error: "touch" };
  if (draftLeaksInternal(input.subject) || draftLeaksInternal(input.body)) return { ok: false, error: "internal-text" };
  if (draftMentionsTessAndI(input.subject) || draftMentionsTessAndI(input.body)) return { ok: false, error: "tess-and-i" };
  if (greetingNameCheck(input.subject) || greetingNameCheck(input.body)) return { ok: false, error: "greeting-name" };
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "unavailable" };
  const body = input.body;
  const warnings = draftEditWarnings(input.subject, body);
  const link = unsubscribeUrl(input.cardId);
  if (!link) {
    console.info(JSON.stringify({ coco: "rejected", cardId: input.cardId, error: "no-unsubscribe", status: 409 }));
    return { ok: false, error: "no-unsubscribe" };
  }
  let failed: DeskCocoResult | null = null;
  const stored = await withOutreachLock(redis, input.cardId, async () => {
    const record = await readOutreachRecord(redis, input.cardId);
    if (!record) {
      failed = { ok: false, error: "draft" };
      return record;
    }
    const key = touchKey(input.touch);
    const draft = record.drafts?.[key];
    if (!draft || (!draft.subject && !draft.body)) {
      failed = { ok: false, error: "draft" };
      return record;
    }
    const drafts = { ...(record.drafts ?? {}) };
    drafts[key] = {
      ...draft,
      editedSubject: input.subject,
      editedBody: body,
      humanizerPass: false,
      humanizerNotes: [],
    };
    record.drafts = drafts;
    await writeOutreachRecord(redis, record);
    return record;
  });
  if (failed) return failed;
  if (!stored) return { ok: false, error: "unavailable" };
  const loaded = await loadBook();
  const company = loaded.storage === "redis" ? loaded.book.companies.find((item) => item.id === input.cardId) : undefined;
  if (company) await applyDraftVoiceCheck(company, input.touch);
  return { ok: true, stage: "draft-ready", warnings };
}

export async function withdrawWording(input: { cardId: string }): Promise<DeskCocoResult> {
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "unavailable" };
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return { ok: false, error: "unavailable" };
  const company = loaded.book.companies.find((item) => item.id === input.cardId);
  if (!company) return { ok: false, error: "unknown-card" };
  const dnc = await loadDoNotContact(redis);
  const outcome = await withOutreachLock(redis, company.id, async () => {
    const record = (await readOutreachRecord(redis, company.id)) ?? { cardId: company.id, touches: 0, events: [] };
    const touch = record.sendApproved?.touch;
    if (!touch) return { ok: false, status: 409, error: "none" } satisfies ApplyResult;
    const event: ParsedEvent = {
      eventId: randomUUID(),
      cardId: company.id,
      type: "send_withdrawn",
      at: new Date().toISOString(),
      touch,
    };
    return applyEvent(redis, company, record, event, dnc);
  });
  if (!outcome) return { ok: false, error: "unavailable" };
  if (!outcome.ok) return { ok: false, error: outcome.error };
  return { ok: true, stage: cocoStage(company, outcome.record, Date.now(), dnc, edmontonToday()) };
}

export async function readCocoDesk(companies: Company[]) {
  const empty: Record<string, CocoJoin> = {};
  const redis = await getRedisClient();
  if (!redis) return empty;
  const records = await readOutreachMap(redis);
  const dnc = await loadDoNotContact(redis);
  const today = edmontonToday();
  const now = Date.now();
  for (const company of companies) {
    const record = records.get(company.id) ?? null;
    empty[company.id] = cocoJoin(company, record, dnc, today, now);
  }
  return empty;
}

export async function readCocoCard(cardId: string): Promise<CocoJoin | null> {
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return null;
  const company = loaded.book.companies.find((item) => item.id === cardId);
  if (!company) return null;
  const redis = await getRedisClient();
  if (!redis) return null;
  await settleStaleNoHookDraft(company);
  const freshBook = await loadBook();
  const freshCompany = freshBook.storage === "redis" ? freshBook.book.companies.find((item) => item.id === cardId) ?? company : company;
  const record = await readOutreachRecord(redis, cardId);
  const dnc = await loadDoNotContact(redis);
  return cocoJoin(freshCompany, record, dnc, edmontonToday(), Date.now());
}


function unsubscribePage(input: { message: string; token?: string; mask?: string }) {
  const detail = input.mask
    ? `<p>This stops email from Unearth Self to ${escapeHtml(input.mask)}.</p>`
    : `<p>${escapeHtml(input.message)}</p>`;
  const form = input.token
    ? `<form method="post" action="/u/${escapeHtml(input.token)}"><button type="submit">Unsubscribe</button></form>`
    : "";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Unsubscribe</title>
<style>
  body { margin: 0; background: #f4f1ea; color: #161718; font: 18px/1.5 Georgia, serif; }
  main { max-width: 34rem; margin: 0 auto; padding: 3.5rem 1.25rem 4rem; }
  h1 { font-size: 2rem; font-weight: 500; margin: 0 0 1rem; }
  button { font: inherit; background: #161718; color: #f4f1ea; border: 0; padding: 0.65rem 1rem; cursor: pointer; }
  footer { margin-top: 2.5rem; }
  a { color: inherit; }
</style>
</head>
<body>
<main>
  <h1>Unsubscribe</h1>
  ${input.token ? detail : `<p>${escapeHtml(input.message)}</p>`}
  ${form}
  <footer>
    <p>Unearth Self<br>${OUTREACH_POSTAL_ADDRESS}</p>
    <p><a href="${OUTREACH_SITE_URL}" rel="noreferrer">${OUTREACH_SITE}</a></p>
  </footer>
</main>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex, nofollow",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
    },
  });
}

function tokenFromPath(request: Request) {
  try {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    return decodeURIComponent(parts[1] ?? "");
  } catch {
    return "";
  }
}

export async function handleUnsubscribe(request: Request) {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer", "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (!currentWriteToken()) {
    return unsubscribePage({ message: "Unsubscribe is unavailable just now." });
  }
  const cardId = readUnsubscribeCardId(tokenFromPath(request));
  if (!cardId) return unsubscribePage({ message: "This link isn't valid." });
  if (request.method === "GET") {
    let mask = "";
    try {
      const loaded = await loadBook();
      const company = loaded.book.companies.find((item) => item.id === cardId);
      if (company) mask = maskEmail(company.email);
    } catch {
      mask = "";
    }
    return unsubscribePage({
      message: "This stops email from Unearth Self.",
      token: tokenFromPath(request),
      mask,
    });
  }
  try {
    const redis = await getRedisClient();
    if (!redis) return json({ error: "Unavailable", retryable: true }, 503);
    const outcome = await withOutreachLock(redis, cardId, async () => {
      const loaded = await loadBook();
      const company = loaded.storage === "redis" ? loaded.book.companies.find((item) => item.id === cardId) : undefined;
      if (!company || !company.email.trim()) return "missing" as const;
      const existing = (await readOutreachRecord(redis, company.id)) ?? { cardId: company.id, touches: 0, events: [] };
      const at = new Date().toISOString();
      if (existing.optedOutAt) {
        await appendDoNotContact({
          domain: company.domain,
          email: company.email,
          reason: "unsubscribe",
          today: edmontonToday(),
          consent: company.consent ?? null,
        });
        return "done" as const;
      }
      const applied = await recordOptOut({
        redis,
        company,
        record: existing,
        scope: "person",
        at,
        source: "link",
        event: {
          eventId: `link-${cardId}`.slice(0, 80),
          type: "opted_out",
          at,
          optOutScope: "person",
          optOutSource: "link",
        },
      });
      if (!applied.ok) return "unavailable" as const;
      return "done" as const;
    });
    if (outcome == null || outcome === "unavailable") return json({ error: "Unavailable", retryable: true }, 503);
    if (outcome === "missing") return unsubscribePage({ message: "This link isn't valid." });
    return unsubscribePage({ message: "You're unsubscribed. We won't email that address from Unearth Self." });
  } catch {
    return json({ error: "Unavailable", retryable: true }, 503);
  }
}
