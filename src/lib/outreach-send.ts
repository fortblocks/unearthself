/**
 * The only path that sends an outreach letter.
 * Bots still record events through POST /api/hunter/outreach. They do not send.
 * HUMAN_SEND_MODE ships as off. OUTREACH_SEND_ENABLED stays off and is not this switch.
 * Chris's Google sign-in (the GmailSender) is added in a later change. This file never calls a mail host.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { letterVoiceReference } from "./coco-letter.ts";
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
  readOutreachRecord,
  recordHumanOutreachSend,
  unsubscribeUrl,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { dncBlocks, reserveCounter } from "./hunter-phase.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { getRedisClient, loadBook, type LeadsRedis } from "./leads-book.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import { buildOutreachRfc822, HUMAN_SEND_FROM, outreachMessageId, renderOutreachParts } from "./outreach-rfc822.ts";

export const HUMAN_SEND_MODES = ["off", "test-only", "live"] as const;
export type HumanSendMode = (typeof HUMAN_SEND_MODES)[number];

/** Shipped off. test-only delivers only to chris@unearthself.xyz. live sends to the card. */
export const HUMAN_SEND_MODE: HumanSendMode = "off";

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
};

export type OutreachSendResult = {
  ok: boolean;
  result: "sent" | "refused" | "failed" | "unknown";
  reason: string;
  id: string;
  threadId: string;
};

type GateSnapshot = {
  mode: boolean | null;
  halt: boolean | null;
  cocoDraft: boolean | null;
  humanizer: boolean | null;
  qualifying: boolean | null;
  dnc: boolean | null;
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

type StoredCopy = { subject: string; body: string; draft: { noHook?: boolean } | undefined };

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
  });
  if (!rendered || !rendered.text.includes(link) || !rendered.html.includes(link)) {
    throw new OutreachPreviewError("unsubscribe");
  }
  return { rendered, copy, link, record };
}

/** What would be sent. The footer is appended here even while OUTREACH_SEND_ENABLED is false. */
export async function previewOutreach(cardId: string, touch: number): Promise<OutreachPreview> {
  const { rendered } = await loadSendable(cardId, touch);
  return {
    to: rendered.to,
    from: rendered.from,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    contentHash: outreachContentHash(rendered),
  };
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

  const mode = humanSendMode();
  if (mode === "off") {
    gates.mode = false;
    return finish("refused", "mode");
  }

  if (!redis || typeof redis.rpush !== "function") return finish("refused", "unavailable");

  const loaded = await loadBook();
  const company = loaded.storage === "redis" ? loaded.book.companies.find((item) => item.id === input.cardId) : undefined;
  if (!company) return finish("refused", "unknown-card");
  entry.recipient = mailbox(company.email);

  if (mode === "test-only" && entry.recipient !== HUMAN_SEND_ACCOUNT) {
    gates.mode = false;
    return finish("refused", "test-only");
  }
  gates.mode = true;

  if (haltIsOn(await redis.get(HUMAN_SEND_HALT_KEY))) {
    gates.halt = false;
    return finish("refused", "halt");
  }
  gates.halt = true;

  if (company.cocoDraft !== "checked") {
    gates.cocoDraft = false;
    return finish("refused", "coco-draft");
  }
  gates.cocoDraft = true;

  const record = await readOutreachRecord(redis, company.id);
  const copy = storedCopy(record, input.touch);
  if (!copy) {
    gates.humanizer = false;
    return finish("refused", input.touch === 1 || input.touch === 2 || input.touch === 3 ? "draft" : "touch");
  }
  entry.subject = copy.subject;
  if (copy.body.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER)) {
    gates.humanizer = false;
    return finish("refused", "sender-identification");
  }
  const link = unsubscribeUrl(company.id);
  const letter = letterBodyForSend(copy.body, link);
  const voice = humanizerCheck(copy.subject, letter, letterVoiceReference(company, copy.draft));
  if (!voice.pass) {
    gates.humanizer = false;
    return finish("refused", "humanizer", voice.notes);
  }
  gates.humanizer = true;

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
    gates.qualifying = false;
    const rules = earlier.length > 0 ? earlier : earlierBlocks;
    return finish("refused", "qualifying", leadOk ? rules : rules.length > 0 ? rules : ["emailable"]);
  }
  gates.qualifying = true;

  if (dncBlocks(dnc, company.domain, company.email, today)) {
    gates.dnc = false;
    return finish("refused", "do-not-contact");
  }
  gates.dnc = true;

  if (!link) {
    gates.unsubscribe = false;
    return finish("refused", "unsubscribe");
  }
  const rendered = renderOutreachParts({
    to: formatTo(company),
    subject: copy.subject,
    letter: copy.body,
    unsubscribeUrl: link,
  });
  if (!rendered || !rendered.text.includes(link) || !rendered.html.includes(link)) {
    gates.unsubscribe = false;
    return finish("refused", "unsubscribe");
  }
  gates.unsubscribe = true;

  const touchReason = touchRefusal(record, input.touch);
  if (touchReason) {
    gates.touch = false;
    return finish("refused", touchReason);
  }
  gates.touch = true;

  let preview: OutreachPreview;
  try {
    preview = await previewOutreach(input.cardId, input.touch);
  } catch (error) {
    gates.contentHash = false;
    const reason = error instanceof OutreachPreviewError ? error.reason : "draft";
    return finish("refused", reason);
  }
  if (!sameHash(preview.contentHash, input.contentHash) || preview.html !== rendered.html || preview.text !== rendered.text) {
    gates.contentHash = false;
    return finish("refused", "content-hash");
  }
  gates.contentHash = true;
  entry.contentHash = preview.contentHash;

  if (input.sender.accountEmail.trim().toLowerCase() !== HUMAN_SEND_ACCOUNT) {
    gates.account = false;
    return finish("refused", "sender-account");
  }
  gates.account = true;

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

  const recorded = await recordHumanOutreachSend({
    redis,
    company,
    touch: input.touch,
    subject: preview.subject,
    body: preview.text,
    messageId: entry.gmailId,
    threadId: input.touch > 1 && record?.threadId ? record.threadId : entry.threadId,
  });
  if (!recorded.ok) return finish("sent", `record:${recorded.error}`);
  return finish("sent", "");
}
