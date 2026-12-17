/**
 * The only path that sends an outreach letter and records that send.
 * Bots draft only through POST /api/hunter/outreach. They do not record a send.
 * Chris sends from /admin.
 * HUMAN_SEND_MODE is live. A checked letter can go to the address on the card.
 * Switch back by setting HUMAN_SEND_MODE to "test-only" (only chris@unearthself.xyz) or "off" (no send).
 * The send-halt key unearth:hunter:send-halt:v1 also stops sends. An operator sets that Redis key. There is no button.
 * OUTREACH_SEND_ENABLED is true. A human send still passes every gate in assessOutreachSend.
 * This file never calls a mail host.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { letterVoiceReference } from "./coco-letter.ts";
import { isApprovedVariantId, isNoHookVariantId } from "./coco-variants.ts";
import { storedFooterReason, STORED_FOOTER_REASON } from "./footer-scan.ts";
import { NO_HOOK_TEMPLATE_DRIFT, noHookSlotsAllowPreClear, noHookTemplateMatches } from "./no-hook-match.ts";
import type { GmailSender } from "./gmail-sender.ts";
import { humanizerCheck } from "./humanizer.ts";
import {
  HUMAN_SEND_CAP_PREFIX,
  HUMAN_SEND_CLAIM_PREFIX,
  HUMAN_SEND_DAILY_CAP,
  HUMAN_SEND_HALT_KEY,
  HUMAN_SEND_LOG_KEY,
} from "./hunter-config.ts";
import {
  applyOutreachMarks,
  cocoBlockCopy,
  cocoBlockReasons,
  emailableLead,
  letterBodyForSend,
  OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER,
  qualifyingFailures,
  readOutreachMap,
  readOutreachRecord,
  recordHumanOutreachSend,
  unsubscribeUrl,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { dncBlocks, reserveCounter } from "./hunter-phase.ts";
import { COUNTRY_HOLD_REASON, companyCountry, countryHoldReason } from "../data/hunter-profile.ts";
import {
  CONSENT_CONFLICT_OPEN,
  CONSENT_LEGACY_UNSTAMPED,
  consentConflictsForSend,
  consentRecordHash,
  legacyUnstamped,
  openConflicts,
} from "./consent-conflict.ts";
import { consentSendRefusal } from "./lead-consent.ts";
import { logCompliance, routeCompliance, storeComplianceStamps } from "./compliance-route.ts";
import { edmontonToday, normalizeDomain, type Company } from "./lead-score.ts";
import { getRedisClient, loadBook, type LeadsRedis } from "./leads-book.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import { buildOutreachRfc822, HUMAN_SEND_FROM, outreachMessageId, renderOutreachParts } from "./outreach-rfc822.ts";

export const HUMAN_SEND_MODES = ["off", "test-only", "live"] as const;
export type HumanSendMode = (typeof HUMAN_SEND_MODES)[number];

/** live sends to the card. test-only delivers only to chris@unearthself.xyz. off sends nothing. */
export const HUMAN_SEND_MODE: HumanSendMode = "live";

/** Workspace user that may send. The From alias is chris@badlandsbootcamp.com. */
export const HUMAN_SEND_ACCOUNT = "chris@unearthself.xyz";

let humanSendModeForTests: HumanSendMode | null = null;

/** Tests only. Null uses HUMAN_SEND_MODE. */
export function setHumanSendModeForTests(mode: HumanSendMode | null) {
  humanSendModeForTests = mode;
}

export function humanSendMode(): HumanSendMode {
  const mode = humanSendModeForTests ?? HUMAN_SEND_MODE;
  if (mode === "test-only" || mode === "live") return mode;
  return "off";
}

export function humanSendClaimKey(cardId: string, touch: number) {
  return `${HUMAN_SEND_CLAIM_PREFIX}${cardId}:${touch}`;
}

export function humanSendCapKey(day: string) {
  return `${HUMAN_SEND_CAP_PREFIX}${day}`;
}

export class OutreachPreviewError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "OutreachPreviewError";
    this.reason = reason;
  }
}

/** A send the provider rejected. The letter was not accepted. A timeout is not this. */
export class DefiniteSendFailure extends Error {
  readonly definite = true;
  constructor(message: string) {
    super(message);
    this.name = "DefiniteSendFailure";
  }
}

export type OutreachPreview = {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  contentHash: string;
  warning?: string;
};

export type OutreachSendResult = {
  ok: boolean;
  result: "sent" | "refused" | "failed" | "unknown";
  reason: string;
  id: string;
  threadId: string;
};

export type GateSnapshot = {
  mode: boolean | null;
  halt: boolean | null;
  cocoDraft: boolean | null;
  humanizer: boolean | null;
  qualifying: boolean | null;
  dnc: boolean | null;
  consent: boolean | null;
  unsubscribe: boolean | null;
  touch: boolean | null;
  contentHash: boolean | null;
  account: boolean | null;
  idempotency: boolean | null;
  cap: boolean | null;
};

function blankGates(): GateSnapshot {
  return {
    mode: null,
    halt: null,
    cocoDraft: null,
    humanizer: null,
    qualifying: null,
    dnc: null,
    consent: null,
    unsubscribe: null,
    touch: null,
    contentHash: null,
    account: null,
    idempotency: null,
    cap: null,
  };
}

function deployCommit() {
  const value = process.env.VERCEL_GIT_COMMIT_SHA;
  return typeof value === "string" ? value : "";
}

export function outreachContentHash(parts: { to: string; from: string; subject: string; html: string; text: string }) {
  return createHash("sha256").update(JSON.stringify([parts.to, parts.from, parts.subject, parts.html, parts.text])).digest("hex");
}

function sameHash(left: string, right: string) {
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function mailbox(email: string) {
  return email.trim().toLowerCase();
}

function formatTo(company: Company) {
  const email = company.email.trim();
  const name = company.buyerName.replace(/[\r\n<>"]/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return email;
  return `${name} <${email}>`;
}

function haltIsOn(value: unknown) {
  if (value == null || value === false || value === 0) return false;
  const text = String(value).trim().toLowerCase();
  return text !== "" && text !== "0" && text !== "false" && text !== "off";
}

function isDefiniteSendFailure(error: unknown) {
  if (error instanceof DefiniteSendFailure) return true;
  return Boolean(error && typeof error === "object" && "definite" in error && (error as { definite?: unknown }).definite === true);
}

function failureKind(error: unknown): { result: "failed" | "unknown"; reason: string } {
  if (isDefiniteSendFailure(error)) return { result: "failed", reason: "failed" };
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (name === "TimeoutError" || name === "AbortError" || /timeout|timed out|ETIMEDOUT/i.test(message)) {
    return { result: "unknown", reason: "timeout" };
  }
  return { result: "unknown", reason: "unknown" };
}

type StoredCopy = { subject: string; body: string; draft: { noHook?: boolean; variantId?: string } | undefined };

function storedCopy(record: OutreachRecord | null, touch: number): StoredCopy | null {
  if (touch !== 1 && touch !== 2 && touch !== 3) return null;
  const key = String(touch) as "1" | "2" | "3";
  const draft = record?.drafts?.[key];
  const subject = (draft?.editedSubject ?? draft?.subject ?? "").replace(/[\r\n]+/g, " ").trim();
  const body = draft?.editedBody ?? draft?.body ?? "";
  if (!subject || subject.length > 200 || !body.trim()) return null;
  return { subject, body, draft };
}

function touchRefusal(record: OutreachRecord | null, touch: number) {
  if (touch !== 1 && touch !== 2 && touch !== 3) return "touch";
  const sent = record?.touches ?? 0;
  if (sent >= touch) return "already-sent";
  if (touch > 1 && (sent !== touch - 1 || !record?.firstSentAt || !record.threadId)) return "needs-first-touch";
  return "";
}

async function releaseClaim(redis: LeadsRedis, key: string) {
  await redis.del?.(key);
}

async function releaseCap(redis: LeadsRedis, key: string) {
  await redis.decr(key);
}

let beforeSendRaw: (() => Promise<void>) | null = null;

/** Tests change the book after the first consent check and before the send. Production leaves this unset. */
export function useBeforeOutreachSendRawForTests(hook: (() => Promise<void>) | null) {
  beforeSendRaw = hook;
}

type LogEntry = {
  time: string;
  card: string;
  touch: number;
  actor: string;
  googleEmail: string;
  googleSub: string;
  recipient: string;
  from: string;
  subject: string;
  contentHash: string;
  gates: GateSnapshot;
  cap: number | null;
  gmailId: string;
  threadId: string;
  result: "sent" | "refused" | "failed" | "unknown";
  reason: string;
  rules: string[];
  VERCEL_GIT_COMMIT_SHA: string;
};

/** A Send All conflict skip never reaches sendOutreachNow, so the refusal is logged here. */
export async function logConflictSkip(input: {
  cardId: string;
  actor: string;
  googleEmail: string;
  googleSub: string;
}) {
  const redis = await getRedisClient();
  const gates = blankGates();
  gates.consent = false;
  await writeSendLog(redis, {
    time: new Date().toISOString(),
    card: input.cardId,
    touch: 0,
    actor: input.actor,
    googleEmail: input.googleEmail,
    googleSub: input.googleSub,
    recipient: "",
    from: HUMAN_SEND_FROM,
    subject: "",
    contentHash: "",
    gates,
    cap: null,
    gmailId: "",
    threadId: "",
    result: "refused",
    reason: CONSENT_CONFLICT_OPEN,
    rules: [],
    VERCEL_GIT_COMMIT_SHA: deployCommit(),
  });
}

async function writeSendLog(redis: LeadsRedis | null, entry: LogEntry) {
  const line = JSON.stringify(entry);
  console.log(line);
  if (!redis || typeof redis.rpush !== "function") return;
  try {
    await redis.rpush(HUMAN_SEND_LOG_KEY, line);
  } catch {
    console.log(JSON.stringify({ ...entry, reason: "log-write" }));
  }
}

async function loadSendable(cardId: string, touch: number) {
  const redis = await getRedisClient();
  if (!redis) throw new OutreachPreviewError("unavailable");
  const loaded = await loadBook();
  if (loaded.storage !== "redis") throw new OutreachPreviewError("unavailable");
  const company = loaded.book.companies.find((item) => item.id === cardId);
  if (!company) throw new OutreachPreviewError("unknown-card");
  const record = await readOutreachRecord(redis, cardId);
  const copy = storedCopy(record, touch);
  if (!copy) throw new OutreachPreviewError(touch === 1 || touch === 2 || touch === 3 ? "draft" : "touch");
  const link = unsubscribeUrl(company.id);
  if (!link) throw new OutreachPreviewError("unsubscribe");
  const rendered = renderOutreachParts({
    to: formatTo(company),
    subject: copy.subject,
    letter: copy.body,
    unsubscribeUrl: link,
    variantId: copy.draft?.variantId,
  });
  if (!rendered || !rendered.text.includes(link) || !rendered.html.includes(link)) {
    throw new OutreachPreviewError("unsubscribe");
  }
  return { rendered, copy, link, record };
}

type AssessedSend =
  | { ok: false; reason: string; rules: string[]; recipient: string; subject: string }
  | {
      ok: true;
      reason: "";
      rules: [];
      recipient: string;
      subject: string;
      company: Company;
      record: OutreachRecord | null;
      copy: StoredCopy;
      link: string;
      preview: OutreachPreview;
      today: string;
    };

/** The gates before the idempotency claim and the daily cap. It does not send and does not write the log. */
export async function assessOutreachSend(input: {
  redis: LeadsRedis | null;
  cardId: string;
  touch: number;
  contentHash: string;
  accountEmail: string;
  gates: GateSnapshot;
}): Promise<AssessedSend> {
  const mode = humanSendMode();
  if (mode === "off") {
    input.gates.mode = false;
    return { ok: false, reason: "mode", rules: [], recipient: "", subject: "" };
  }
  const redis = input.redis;
  if (!redis || typeof redis.rpush !== "function") {
    return { ok: false, reason: "unavailable", rules: [], recipient: "", subject: "" };
  }
  const loaded = await loadBook();
  const bookCompanies = loaded.storage === "redis" ? loaded.book.companies : [];
  const company = loaded.storage === "redis" ? bookCompanies.find((item) => item.id === input.cardId) : undefined;
  if (!company) return { ok: false, reason: "unknown-card", rules: [], recipient: "", subject: "" };
  const recipient = mailbox(company.email);
  if (countryHoldReason(company)) {
    return { ok: false, reason: COUNTRY_HOLD_REASON, rules: [], recipient, subject: "" };
  }
  if (mode === "test-only" && recipient !== HUMAN_SEND_ACCOUNT) {
    input.gates.mode = false;
    return { ok: false, reason: "test-only", rules: [], recipient, subject: "" };
  }
  input.gates.mode = true;
  if (haltIsOn(await redis.get(HUMAN_SEND_HALT_KEY))) {
    input.gates.halt = false;
    return { ok: false, reason: "halt", rules: [], recipient, subject: "" };
  }
  input.gates.halt = true;
  const record = await readOutreachRecord(redis, company.id);
  const linkForDrift = unsubscribeUrl(company.id);
  const driftKey = String(input.touch) as "1" | "2" | "3";
  const driftDraft = input.touch === 1 || input.touch === 2 || input.touch === 3 ? record?.drafts?.[driftKey] : undefined;
  const storedBody = driftDraft?.editedBody ?? driftDraft?.body ?? "";
  if (storedFooterReason(storedBody)) {
    return {
      ok: false,
      reason: STORED_FOOTER_REASON,
      rules: [],
      recipient,
      subject: (driftDraft?.editedSubject ?? driftDraft?.subject ?? "").replace(/[\r\n]+/g, " ").trim(),
    };
  }
  if (driftDraft?.noHook === true && noHookSlotsAllowPreClear(company)) {
    const driftSubject = driftDraft.editedSubject ?? driftDraft.subject ?? "";
    const driftBody = driftDraft.editedBody ?? driftDraft.body ?? "";
    if (!noHookTemplateMatches(company, driftSubject, driftBody, linkForDrift)) {
      input.gates.humanizer = false;
      return { ok: false, reason: NO_HOOK_TEMPLATE_DRIFT, rules: [], recipient, subject: driftSubject };
    }
  }
  if (company.cocoDraft !== "checked") {
    input.gates.cocoDraft = false;
    return { ok: false, reason: "coco-draft", rules: [], recipient, subject: "" };
  }
  input.gates.cocoDraft = true;
  const copy = storedCopy(record, input.touch);
  if (!copy) {
    input.gates.humanizer = false;
    return {
      ok: false,
      reason: input.touch === 1 || input.touch === 2 || input.touch === 3 ? "draft" : "touch",
      rules: [],
      recipient,
      subject: "",
    };
  }
  if (copy.body.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER)) {
    input.gates.humanizer = false;
    return { ok: false, reason: "sender-identification", rules: [], recipient, subject: copy.subject };
  }
  const link = unsubscribeUrl(company.id);
  const letter = letterBodyForSend(copy.body, link);
  const variantId = copy.draft?.variantId ?? "";
  const reference = !isApprovedVariantId(variantId)
    ? letterVoiceReference(company, copy.draft)
    : isNoHookVariantId(variantId)
      ? { sourcedFact: company.org.trim() }
      : { hookText: (company.hook?.text ?? "").replace(/\u2014/g, ",").trim() };
  const voice = humanizerCheck(copy.subject, letter, reference, company, variantId);
  if (!voice.pass) {
    input.gates.humanizer = false;
    return { ok: false, reason: "humanizer", rules: voice.notes, recipient, subject: copy.subject };
  }
  input.gates.humanizer = true;
  const dnc = await loadDoNotContact(redis);
  const today = edmontonToday();
  const failures = qualifyingFailures(company, record, dnc, today);
  const blocks = cocoBlockReasons(company, record, dnc, today);
  const [effective] = applyOutreachMarks([company], record ? new Map([[company.id, record]]) : new Map());
  const ignored = new Set(["do-not-contact", "no-unsubscribe-link", "already-sent"]);
  if ((effective?.pipeline ?? "") === "sent") ignored.add("pipeline");
  const earlier = failures.filter((rule) => !ignored.has(rule));
  const earlierBlocks = blocks.filter((rule) => !ignored.has(rule));
  const leadOk = emailableLead(company, earlierBlocks.map((rule) => cocoBlockCopy(rule)));
  if (!leadOk || earlier.length > 0 || earlierBlocks.length > 0) {
    input.gates.qualifying = false;
    const rules = earlier.length > 0 ? earlier : earlierBlocks;
    return {
      ok: false,
      reason: "qualifying",
      rules: leadOk ? rules : rules.length > 0 ? rules : ["emailable"],
      recipient,
      subject: copy.subject,
    };
  }
  input.gates.qualifying = true;
  if (dncBlocks(dnc, company.domain, company.email, today)) {
    input.gates.dnc = false;
    return { ok: false, reason: "do-not-contact", rules: [], recipient, subject: copy.subject };
  }
  input.gates.dnc = true;
  // Halt, then DNC, then conflicts, then the field check. The daily cap runs after this returns.
  // cocoDraft === "checked" is unchanged, above this step.
  try {
    if (openConflicts(consentConflictsForSend(company)).length > 0) {
      input.gates.consent = false;
      return { ok: false, reason: CONSENT_CONFLICT_OPEN, rules: [], recipient, subject: copy.subject };
    }
  } catch {
    input.gates.consent = false;
    return { ok: false, reason: CONSENT_CONFLICT_OPEN, rules: [], recipient, subject: copy.subject };
  }
  // A United States card still needs a stamped state. A Canadian record does not block Send.
  // An unknown country is not refused here. The country hold above is unchanged.
  // Missing evidence is not a refusal. Evidence is required on a new consent write, not on send.
  if (companyCountry({ place: company.place, city: company.city }) === "United States" && legacyUnstamped(company.consent)) {
    input.gates.consent = false;
    return { ok: false, reason: CONSENT_LEGACY_UNSTAMPED, rules: [], recipient, subject: copy.subject };
  }
  const consentReason = consentSendRefusal(company);
  if (consentReason) {
    input.gates.consent = false;
    return { ok: false, reason: consentReason, rules: [], recipient, subject: copy.subject };
  }
  input.gates.consent = true;
  if (!link) {
    input.gates.unsubscribe = false;
    return { ok: false, reason: "unsubscribe", rules: [], recipient, subject: copy.subject };
  }
  const rendered = renderOutreachParts({
    to: formatTo(company),
    subject: copy.subject,
    letter: copy.body,
    unsubscribeUrl: link,
    variantId: copy.draft?.variantId,
  });
  if (!rendered || !rendered.text.includes(link) || !rendered.html.includes(link)) {
    input.gates.unsubscribe = false;
    return { ok: false, reason: "unsubscribe", rules: [], recipient, subject: copy.subject };
  }
  input.gates.unsubscribe = true;
  const touchReason = touchRefusal(record, input.touch);
  if (touchReason) {
    input.gates.touch = false;
    return { ok: false, reason: touchReason, rules: [], recipient, subject: copy.subject };
  }
  input.gates.touch = true;
  let preview: OutreachPreview;
  try {
    preview = await previewOutreach(input.cardId, input.touch);
  } catch (error) {
    input.gates.contentHash = false;
    const reason = error instanceof OutreachPreviewError ? error.reason : "draft";
    return { ok: false, reason, rules: [], recipient, subject: copy.subject };
  }
  if (!sameHash(preview.contentHash, input.contentHash) || preview.html !== rendered.html || preview.text !== rendered.text) {
    input.gates.contentHash = false;
    return { ok: false, reason: "content-hash", rules: [], recipient, subject: copy.subject };
  }
  input.gates.contentHash = true;
  if (input.accountEmail.trim().toLowerCase() !== HUMAN_SEND_ACCOUNT) {
    input.gates.account = false;
    return { ok: false, reason: "sender-account", rules: [], recipient, subject: copy.subject };
  }
  input.gates.account = true;
  if (!redis.hgetall) {
    logCompliance("pre-send", { draft: false, reason: "compliance check failed", dedupe: "held" });
    input.gates.consent = false;
    return { ok: false, reason: "compliance", rules: ["compliance check failed"], recipient, subject: copy.subject };
  }
  let records: Map<string, OutreachRecord>;
  try {
    records = await readOutreachMap(redis);
  } catch {
    logCompliance("pre-send", { draft: false, reason: "compliance check failed", dedupe: "held" });
    input.gates.consent = false;
    return { ok: false, reason: "compliance", rules: ["compliance check failed"], recipient, subject: copy.subject };
  }
  const compliance = routeCompliance({
    company,
    companies: bookCompanies,
    dnc,
    records,
    optOuts: record?.optedOutAt
      ? [{ domain: company.domain, email: record.optOutScope === "company" ? "" : company.email }]
      : [],
    point: "pre_send",
    on: today,
    prior: company.complianceStamps,
  });
  logCompliance("pre-send", compliance);
  const stamped = await storeComplianceStamps(company.id, compliance.stamps);
  if (!compliance.draft) {
    input.gates.consent = false;
    return { ok: false, reason: "compliance", rules: [compliance.reason], recipient, subject: copy.subject };
  }
  if (stamped !== "stored") {
    input.gates.consent = false;
    return { ok: false, reason: "compliance", rules: ["compliance check failed"], recipient, subject: copy.subject };
  }
  return {
    ok: true,
    reason: "",
    rules: [],
    recipient,
    subject: copy.subject,
    company,
    record,
    copy,
    link,
    preview,
    today,
  };
}

/**
 * Why Send now would refuse, without claiming a send or calling the mailbox.
 * An empty reason means the letter would reach the idempotency claim.
 * Cap and an existing claim are included. The Google grant is not.
 */
export async function outreachSendRefusal(input: {
  cardId: string;
  touch: number;
  contentHash: string;
}): Promise<{ reason: string; rules: string[] }> {
  const gates = blankGates();
  const redis = await getRedisClient();
  const assessed = await assessOutreachSend({
    redis,
    cardId: input.cardId,
    touch: input.touch,
    contentHash: input.contentHash,
    accountEmail: HUMAN_SEND_ACCOUNT,
    gates,
  });
  if (!assessed.ok) return { reason: assessed.reason, rules: assessed.rules };
  if (!redis) return { reason: "unavailable", rules: [] };
  const claimed = await redis.get(humanSendClaimKey(input.cardId, input.touch));
  if (claimed != null) return { reason: "idempotency", rules: [] };
  const used = Number((await redis.get(humanSendCapKey(assessed.today))) ?? 0);
  if (Number.isFinite(used) && used >= HUMAN_SEND_DAILY_CAP) return { reason: "cap", rules: [] };
  return { reason: "", rules: [] };
}

/** What would be sent. The footer is appended here even while OUTREACH_SEND_ENABLED is false. */
export async function previewOutreach(cardId: string, touch: number): Promise<OutreachPreview> {
  const { rendered, copy } = await loadSendable(cardId, touch);
  const warning = storedFooterReason(copy.body);
  return {
    to: rendered.to,
    from: rendered.from,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    contentHash: outreachContentHash(rendered),
    ...(warning ? { warning } : {}),
  };
}

/**
 * Bulk send uses this so each item is previewed at send time.
 * The fresh preview hash is handed to sendOutreachNow, which runs the gates and records that hash.
 */
export async function sendOutreachCurrent(input: {
  cardId: string;
  touch: number;
  sender: GmailSender;
  actor: string;
}): Promise<OutreachSendResult> {
  let contentHash = "";
  try {
    contentHash = (await previewOutreach(input.cardId, input.touch)).contentHash;
  } catch {
    contentHash = "";
  }
  return sendOutreachNow({
    cardId: input.cardId,
    touch: input.touch,
    contentHash,
    sender: input.sender,
    actor: input.actor,
  });
}

/**
 * Sends one touch. Every refusal, the attempt, and the result are appended to the send log.
 * sendRaw is called at most once. A timeout or any other non-definite error is unknown and is not retried.
 */
export async function sendOutreachNow(input: {
  cardId: string;
  touch: number;
  contentHash: string;
  sender: GmailSender;
  actor: string;
}): Promise<OutreachSendResult> {
  const gates = blankGates();
  const entry: LogEntry = {
    time: new Date().toISOString(),
    card: input.cardId,
    touch: input.touch,
    actor: input.actor,
    googleEmail: input.sender.accountEmail,
    googleSub: input.sender.googleSub,
    recipient: "",
    from: HUMAN_SEND_FROM,
    subject: "",
    contentHash: input.contentHash,
    gates,
    cap: null,
    gmailId: "",
    threadId: "",
    result: "refused",
    reason: "",
    rules: [],
    VERCEL_GIT_COMMIT_SHA: deployCommit(),
  };
  const redis = await getRedisClient();

  const finish = async (result: LogEntry["result"], reason: string, rules: string[] = []): Promise<OutreachSendResult> => {
    entry.result = result;
    entry.reason = reason;
    entry.rules = rules;
    await writeSendLog(redis, entry);
    return { ok: result === "sent", result, reason, id: entry.gmailId, threadId: entry.threadId };
  };

  const assessed = await assessOutreachSend({
    redis,
    cardId: input.cardId,
    touch: input.touch,
    contentHash: input.contentHash,
    accountEmail: input.sender.accountEmail,
    gates,
  });
  entry.recipient = assessed.recipient;
  entry.subject = assessed.subject;
  if (!assessed.ok) return finish("refused", assessed.reason, assessed.rules);
  if (!redis || typeof redis.rpush !== "function") return finish("refused", "unavailable");
  entry.contentHash = assessed.preview.contentHash;
  const { company, record, copy, link, preview, today } = assessed;

  const claimKey = humanSendClaimKey(input.cardId, input.touch);
  const claimed = await redis.set(claimKey, JSON.stringify({ at: new Date().toISOString(), actor: input.actor }), { nx: true });
  if (claimed !== "OK") {
    gates.idempotency = false;
    return finish("refused", "idempotency");
  }
  gates.idempotency = true;

  const capKey = humanSendCapKey(today);
  const reserved = await reserveCounter(redis, capKey, HUMAN_SEND_DAILY_CAP);
  entry.cap = reserved.used;
  if (!reserved.allowed) {
    gates.cap = false;
    await releaseClaim(redis, claimKey);
    return finish("refused", "cap");
  }
  gates.cap = true;

  const references =
    input.touch > 1
      ? Array.from({ length: input.touch - 1 }, (_item, index) => outreachMessageId(input.cardId, index + 1)).join(" ")
      : undefined;
  const built = buildOutreachRfc822({
    cardId: input.cardId,
    touch: input.touch,
    to: preview.to,
    subject: preview.subject,
    letter: copy.body,
    unsubscribeUrl: link,
    inReplyTo: input.touch > 1 ? outreachMessageId(input.cardId, input.touch - 1) : undefined,
    references,
    threadId: input.touch > 1 ? record?.threadId : undefined,
  });
  if (!built || built.html !== preview.html || built.text !== preview.text) {
    await releaseCap(redis, capKey);
    await releaseClaim(redis, claimKey);
    const after = await redis.get(capKey);
    entry.cap = typeof after === "number" ? after : Number(after ?? 0);
    return finish("refused", "mime");
  }

  if (beforeSendRaw) await beforeSendRaw();
  const domainLock = normalizeDomain(company.domain);
  const lockKey = `unearth:compliance:domain-lock:v1:${domainLock}`;
  if (!domainLock || !redis.hgetall) {
    gates.consent = false;
    await releaseCap(redis, capKey);
    await releaseClaim(redis, claimKey);
    return finish("refused", "compliance", ["compliance check failed"]);
  }
  const locked = await redis.set(lockKey, input.cardId, { nx: true, ex: 120 });
  if (locked !== "OK") {
    gates.consent = false;
    await releaseCap(redis, capKey);
    await releaseClaim(redis, claimKey);
    return finish("refused", "compliance", ["one person per company"]);
  }
  let sendingCompany = company;
  try {
    try {
      const freshBook = await loadBook();
      const fresh =
        freshBook.storage === "redis" ? freshBook.book.companies.find((item) => item.id === input.cardId) : undefined;
      if (!fresh || openConflicts(consentConflictsForSend(fresh)).length > 0) {
        gates.consent = false;
        await releaseCap(redis, capKey);
        await releaseClaim(redis, claimKey);
        return await finish("refused", CONSENT_CONFLICT_OPEN);
      }
      const freshDnc = await loadDoNotContact(redis);
      const freshRecords = await readOutreachMap(redis);
      const freshRecord = freshRecords.get(input.cardId) ?? null;
      const again = routeCompliance({
        company: fresh,
        companies: freshBook.book.companies,
        dnc: freshDnc,
        records: freshRecords,
        optOuts: freshRecord?.optedOutAt
          ? [{ domain: fresh.domain, email: freshRecord.optOutScope === "company" ? "" : fresh.email }]
          : [],
        point: "pre_send",
        on: today,
        prior: fresh.complianceStamps,
      });
      logCompliance("pre-send", again);
      const stamped = await storeComplianceStamps(fresh.id, again.stamps);
      if (!again.draft) {
        gates.consent = false;
        await releaseCap(redis, capKey);
        await releaseClaim(redis, claimKey);
        return await finish("refused", "compliance", [again.reason]);
      }
      if (stamped !== "stored") {
        gates.consent = false;
        await releaseCap(redis, capKey);
        await releaseClaim(redis, claimKey);
        return await finish("refused", "compliance", ["compliance check failed"]);
      }
      sendingCompany = fresh;
    } catch {
      gates.consent = false;
      await releaseCap(redis, capKey);
      await releaseClaim(redis, claimKey);
      return await finish("refused", CONSENT_CONFLICT_OPEN);
    }

  let sent: { id: string; threadId: string };
  try {
    sent = await input.sender.sendRaw(built.rawRfc822Base64Url);
  } catch (error) {
    const kind = failureKind(error);
    if (kind.result === "failed") {
      await releaseCap(redis, capKey);
      await releaseClaim(redis, claimKey);
      const after = await redis.get(capKey);
      entry.cap = typeof after === "number" ? after : Number(after ?? 0);
    }
    return finish(kind.result, kind.reason);
  }
  if (!sent || typeof sent.id !== "string" || !sent.id.trim() || typeof sent.threadId !== "string" || !sent.threadId.trim()) {
    return finish("unknown", "unknown");
  }
  entry.gmailId = sent.id.trim();
  entry.threadId = sent.threadId.trim();

  // The message already went. A conflict written during sendRaw is recorded as open. This does not unsend.
  // A card that is gone is marked removed. It is not stored as conflictOpen false.
  let conflictOpen: boolean | undefined;
  let consentCard: "removed" | undefined;
  try {
    const afterSend = await loadBook();
    const after =
      afterSend.storage === "redis" ? afterSend.book.companies.find((item) => item.id === input.cardId) : undefined;
    if (!after) consentCard = "removed";
    else conflictOpen = openConflicts(consentConflictsForSend(after)).length > 0;
  } catch {
    conflictOpen = true;
  }

  const recorded = await recordHumanOutreachSend({
    redis,
    company: sendingCompany,
    touch: input.touch,
    subject: preview.subject,
    body: preview.text,
    messageId: entry.gmailId,
    threadId: input.touch > 1 && record?.threadId ? record.threadId : entry.threadId,
    consentRecordedAt: sendingCompany.consent?.recordedAt ?? "",
    consentHash: consentRecordHash(sendingCompany.consent),
    conflictOpen,
    consentCard,
  });
  if (!recorded.ok) return await finish("sent", `record:${recorded.error}`);
  return await finish("sent", "");
  } finally {
    await redis.del?.(lockKey);
  }
}
