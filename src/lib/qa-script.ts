/**
 * Deterministic QA script for a stored Unearth Self draft. Rules Q1–Q9.
 * It reads the values it is given. It does not send mail, edit the letter, or message anyone.
 * The route calls it only after a drafted event with checked true is stored.
 *
 * The result is stored on the card's draft and appended to the Redis list QA_LOG_KEY.
 * Outreach is not in Postgres, so this check has no SQL migration.
 * A missing list command leaves the card result in place.
 */

import { LETTER_SIGN_OFF as TEMPLATE_SIGN_OFF } from "./coco-no-hook.ts";
import { fillApprovedVariant, matchHookedVariantLetter, matchNoHookVariantLetter } from "./coco-variants.ts";
import { dncBlocks, type DncEntry } from "./hunter-phase.ts";
import { consentSendSnapshot } from "./lead-consent-evidence.ts";
import { wordCount } from "./lead-copy.ts";
import { QA_LOG_KEY } from "./hunter-config.ts";
import { daysBetween, type LeadConsent } from "./lead-score.ts";
import { UNSUBSCRIBE_NOTICE, unsubscribePlain } from "./outreach-desk.ts";
import {
  APPROVED_VARIANT_IDS,
  canonicalApprovedSegment,
  BANNED_PHRASES,
  BOT_SEND_EVENT_TYPES,
  CENTRIC_DOMAIN,
  CENTRIC_NAME,
  CONFIRMED_OUTBOUND_RULES,
  HOOKED_VARIANT_IDS,
  HOOK_MAX_AGE_DAYS,
  LETTER_MAX_WORDS,
  LETTER_MIN_WORDS,
  LETTER_SIGN_OFF,
  NO_HOOK_VARIANT_IDS,
  PRICE_PATTERNS,
  PROJECT_SENDER,
  type ConfirmedOutboundRule,
} from "./outbound-rules.ts";

export { QA_LOG_KEY };

export const QA_RULES = ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8", "Q9"] as const;

export type QaRuleId = (typeof QA_RULES)[number];

export type QaReason = { rule: QaRuleId; reason: string };

export type QaResult = {
  status: "PASS" | "HOLD";
  failedRules: QaRuleId[];
  reasons: QaReason[];
  checkedAt: string;
};

export type QaLogEntry = {
  cardId: string;
  eventId: string;
  touch: number;
  status: QaResult["status"];
  failedRules: QaRuleId[];
  reasons: QaReason[];
  checkedAt: string;
};

export type QaContact = { cardId: string; domain: string; email: string };

export type QaCheckInput = {
  checkedAt?: string;
  /** Edmonton calendar date, YYYY-MM-DD. Hook age is measured against this. */
  today: string;
  eventType: string;
  sender: string | null;
  subject: string;
  body: string;
  variantId: string;
  experimentId: string;
  segment: string;
  /** `brief:` id, or the card's own segment slug. Null on a pre-#171 card with no brief tag. */
  briefSegment?: string | null;
  /** Lineage query. `campaign:` and `brief:` are read when the segment tag is missing or legacy. */
  lineageQuery?: string | null;
  /** Tracking segment stored on the draft, separate from the card's segment tag. */
  draftSegment?: string | null;
  /** Short score industry, or a legacy industry phrase. Used when no segment tag is stored. */
  industry?: string | null;
  /** Apollo industry text. Used when no segment tag is stored. */
  apolloIndustry?: string | null;
  companyName: string;
  domain: string;
  email: string;
  cardId: string;
  firstName?: string;
  hook?: { text?: string; sourceUrl?: string; sourceDate?: string } | null;
  /** True only when the card is explicitly marked no usable fact. */
  noFact: boolean;
  unsubscribeLink: string | null;
  consent?: LeadConsent | null;
  touches: number;
  pipeline: string;
  /** Event types already stored on this card. */
  cardEventTypes: string[];
  /** True when this draft, or a send log row for this card, shows a send. */
  draftWasSent: boolean;
  dnc: DncEntry[];
  optOuts: QaContact[];
  hardBounces: QaContact[];
  sent: QaContact[];
  listsUnreadable?: boolean;
  sentHistoryUnreadable?: boolean;
  /** Defaults to CONFIRMED_OUTBOUND_RULES. Tests pass a list. */
  confirmedRules?: readonly ConfirmedOutboundRule[];
};

const CONTACTED_PIPELINE = new Set(["sent", "replied", "booked", "won"]);
const RECORDED_SEND = new Set(["sent", "followup_sent"]);
const BOT_SEND = new Set<string>(BOT_SEND_EVENT_TYPES);

/** House voice bounds. 120 and 180 pass. 119 and 181 hold. */
export function qaWordCountReason(count: number): string | null {
  if (count < LETTER_MIN_WORDS || count > LETTER_MAX_WORDS) {
    return `House voice is ${LETTER_MIN_WORDS} to ${LETTER_MAX_WORDS} words. This is ${count}.`;
  }
  return null;
}

export function qaLogLine(entry: QaLogEntry): string {
  return JSON.stringify({
    cardId: entry.cardId,
    eventId: entry.eventId,
    touch: entry.touch,
    status: entry.status,
    failedRules: entry.failedRules,
    reasons: entry.reasons,
    checkedAt: entry.checkedAt,
  });
}

export function readStoredQa(value: unknown): QaResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Partial<QaResult>;
  if (row.status !== "PASS" && row.status !== "HOLD") return undefined;
  if (!Array.isArray(row.failedRules) || !Array.isArray(row.reasons)) return undefined;
  if (typeof row.checkedAt !== "string" || !row.checkedAt) return undefined;
  const failedRules = row.failedRules.filter((rule): rule is QaRuleId => typeof rule === "string" && isQaRule(rule));
  const reasons = row.reasons.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const reason = item as Partial<QaReason>;
    if (typeof reason.rule !== "string" || !isQaRule(reason.rule)) return [];
    if (typeof reason.reason !== "string" || !reason.reason.trim()) return [];
    return [{ rule: reason.rule, reason: reason.reason.trim() }];
  });
  if (row.status === "PASS" && (failedRules.length > 0 || reasons.length > 0)) return undefined;
  if (row.status === "HOLD" && failedRules.length === 0) return undefined;
  return { status: row.status, failedRules, reasons, checkedAt: row.checkedAt };
}

function isQaRule(value: string): value is QaRuleId {
  return (QA_RULES as readonly string[]).includes(value);
}

function host(value: string) {
  return value.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
}

function address(value: string) {
  return value.trim().toLowerCase();
}

function sameEmail(left: string, right: string) {
  const a = address(left);
  const b = address(right);
  return Boolean(a && b && a === b);
}

function sameDomain(left: string, right: string) {
  const a = host(left);
  const b = host(right);
  return Boolean(a && b && a === b);
}

function covers(entry: { domain: string; email: string }, domain: string, email: string) {
  if (sameEmail(entry.email, email)) return true;
  return !address(entry.email) && sameDomain(entry.domain, domain);
}

function isCentric(name: string, domain: string) {
  const site = host(domain);
  if (site === CENTRIC_DOMAIN || site.endsWith(`.${CENTRIC_DOMAIN}`)) return true;
  const org = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return org === CENTRIC_NAME || org.includes(CENTRIC_NAME);
}

function compile(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

function figures(text: string): string[] {
  return text.match(/\b\d[\d,]*(?:\.\d+)?%?/g) ?? [];
}

function extraFigures(letter: string, approved: string) {
  const allowed = [...figures(approved)];
  const extra: string[] = [];
  for (const token of figures(letter)) {
    const at = allowed.indexOf(token);
    if (at >= 0) allowed.splice(at, 1);
    else extra.push(token);
  }
  return extra;
}

function publicationUrl(consent: LeadConsent | null | undefined) {
  if (!consent || consent.country !== "Canada") return "";
  const source = (consent.emailSource || "").trim();
  if (/^https?:\/\//i.test(source)) return source;
  const published = (consent.publishedEmailUrl || "").trim();
  if (/^https?:\/\//i.test(published)) return published;
  const pages = Object.values(consent.evidence ?? {});
  for (const evidence of pages) {
    const page = evidence?.pageUrl?.trim() ?? "";
    if (/^https?:\/\//i.test(page)) return page;
  }
  return "";
}

/**
 * The site appends the approved plain-text footer when the stored letter does not already end with it.
 * A stored footer that is not that exact block, or a missing card link, holds Q7.
 * The returned letter excludes an exact approved footer so the word count and the template do not include it.
 */
function splitLetter(body: string, link: string | null): { letter: string; problems: string[] } {
  const normalized = body.replace(/\r\n/g, "\n").trim();
  const problems: string[] = [];
  if (!link) {
    problems.push("The card has no unsubscribe link.");
    if (normalized.includes(UNSUBSCRIBE_NOTICE) || /\/u\//.test(normalized)) {
      problems.push("The stored letter has a footer and the card has no unsubscribe link.");
    }
    return { letter: normalized, problems };
  }
  const footer = unsubscribePlain(link).replace(/\r\n/g, "\n").trim();
  if (!footer.endsWith(link) || !footer.includes(UNSUBSCRIBE_NOTICE)) {
    problems.push("The site footer is not the approved footer.");
  }
  if (normalized.endsWith(footer)) {
    return { letter: normalized.slice(0, normalized.length - footer.length).trim(), problems };
  }
  const urls = normalized.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const foreignLink = urls.some((url) => url.includes("/u/") && url !== link && !url.startsWith(link));
  if (foreignLink || normalized.includes(UNSUBSCRIBE_NOTICE)) {
    problems.push("The stored letter footer is not the approved footer for this card's unsubscribe link.");
  }
  return { letter: normalized, problems };
}

function ruleReady(rules: readonly ConfirmedOutboundRule[] | undefined): { ok: true; rules: readonly ConfirmedOutboundRule[] } | { ok: false } {
  const list = rules ?? CONFIRMED_OUTBOUND_RULES;
  if (!Array.isArray(list)) return { ok: false };
  for (const rule of list) {
    if (!rule || typeof rule !== "object") return { ok: false };
    if (typeof rule.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(rule.id)) return { ok: false };
    if (typeof rule.reason !== "string" || !rule.reason.trim() || rule.reason.length > 240) return { ok: false };
    if (rule.target !== "subject" && rule.target !== "body" && rule.target !== "both") return { ok: false };
    if (typeof rule.pattern !== "string" || !rule.pattern || !compile(rule.pattern)) return { ok: false };
  }
  return { ok: true, rules: list };
}

function segmentToken(value: string | null | undefined) {
  const text = (value ?? "").trim();
  if (!text || text.toLowerCase() === "unassigned") return "";
  return text;
}

function queryToken(query: string | null | undefined, key: "campaign" | "brief") {
  const raw = new RegExp(`(?:^|\\|)(?:${key}):([^|\\s]+)`, "i").exec(query ?? "")?.[1]?.trim() ?? "";
  return raw;
}

/**
 * Approved when any campaign identity resolves: brief, staged id, legacy label, or segment-map id.
 * An explicit segment that does not resolve holds, even when industry would.
 * Industry and Apollo industry are the fallback for a card with no segment tag.
 */
export function qaSegmentStatus(input: Pick<QaCheckInput, "segment" | "briefSegment" | "lineageQuery" | "draftSegment" | "industry" | "apolloIndustry">): "ok" | "missing" | "unapproved" {
  const primary = [
    input.briefSegment,
    queryToken(input.lineageQuery, "brief"),
    queryToken(input.lineageQuery, "campaign"),
    input.draftSegment,
    input.segment,
  ]
    .map(segmentToken)
    .filter(Boolean);
  if (primary.some((value) => canonicalApprovedSegment(value))) return "ok";
  if (primary.length > 0) return "unapproved";
  const industry = [input.industry, input.apolloIndustry].map(segmentToken).filter(Boolean);
  if (industry.some((value) => canonicalApprovedSegment(value))) return "ok";
  if (industry.length > 0 || (input.segment ?? "").trim()) return "unapproved";
  return "missing";
}

function finish(reasons: QaReason[], checkedAt: string): QaResult {
  const unique: QaReason[] = [];
  for (const item of reasons) {
    if (!unique.some((have) => have.rule === item.rule && have.reason === item.reason)) unique.push(item);
  }
  const failedRules: QaRuleId[] = [];
  for (const rule of QA_RULES) {
    if (unique.some((item) => item.rule === rule)) failedRules.push(rule);
  }
  return {
    status: failedRules.length === 0 ? "PASS" : "HOLD",
    failedRules,
    reasons: unique,
    checkedAt,
  };
}

/** Every rule runs. A hold lists each failing rule. The letter is not changed. */
export function runQaScript(input: QaCheckInput): QaResult {
  const reasons: QaReason[] = [];
  const add = (rule: QaRuleId, reason: string) => {
    reasons.push({ rule, reason });
  };
  const checkedAt = input.checkedAt?.trim() || new Date().toISOString();
  const subject = input.subject.replace(/\r\n/g, "\n").trim();
  const { letter, problems: footerProblems } = splitLetter(input.body, input.unsubscribeLink);
  const variantId = input.variantId.trim();
  const hooked = (HOOKED_VARIANT_IDS as readonly string[]).includes(variantId);
  const noHook = (NO_HOOK_VARIANT_IDS as readonly string[]).includes(variantId);
  const approvedVariant = (APPROVED_VARIANT_IDS as readonly string[]).includes(variantId);
  const filled = approvedVariant
    ? fillApprovedVariant(variantId, {
        company: input.companyName,
        firstName: input.firstName,
        hook: input.hook?.text,
      })
    : null;

  const recordedSend =
    input.touches > 0 ||
    input.draftWasSent ||
    CONTACTED_PIPELINE.has(input.pipeline) ||
    input.cardEventTypes.some((type) => RECORDED_SEND.has(type));
  const botAttempt = BOT_SEND.has(input.eventType) || input.cardEventTypes.some((type) => BOT_SEND.has(type));
  if (recordedSend) add("Q1", "The card shows this draft was sent.");
  else if (botAttempt) add("Q1", "The card shows a bot send was attempted.");

  const sender = (input.sender ?? "").trim().toLowerCase();
  if (!sender) add("Q2", "The sender is missing.");
  else if (sender.endsWith("@gmail.com") || sender.endsWith("@googlemail.com")) add("Q2", "The sender is a personal Gmail address.");
  else if (sender !== PROJECT_SENDER) add("Q2", `The sender must be ${PROJECT_SENDER}.`);

  if (input.listsUnreadable) add("Q3", "Suppression lists could not be read.");
  if (input.sentHistoryUnreadable) add("Q3", "Sent history could not be read.");
  if (isCentric(input.companyName, input.domain)) add("Q3", "Centric Software is never contacted.");
  const blocked = input.listsUnreadable ? [] : input.dnc.filter((entry) => dncBlocks([entry], input.domain, input.email, input.today));
  if (blocked.some((entry) => entry.reason === "unsubscribe")) add("Q3", "The recipient is on the opt-out list.");
  if (blocked.some((entry) => entry.reason !== "unsubscribe")) add("Q3", "The recipient is on the do-not-contact list.");
  if (!input.listsUnreadable && input.optOuts.some((entry) => covers(entry, input.domain, input.email))) {
    add("Q3", "The recipient is on the opt-out list.");
  }
  if (input.hardBounces.some((entry) => covers(entry, input.domain, input.email))) {
    add("Q3", "The recipient is on the hard-bounce list.");
  }
  const already =
    recordedSend || input.sent.some((entry) => sameEmail(entry.email, input.email) || (entry.cardId && entry.cardId === input.cardId));
  if (already) add("Q3", "This recipient was already contacted.");
  const domain = host(input.domain);
  if (input.sent.some((entry) => entry.cardId !== input.cardId && sameDomain(entry.domain, domain))) {
    add("Q3", "Another contact at this company was already contacted.");
  }

  if (hooked) {
    const text = input.hook?.text?.trim() ?? "";
    const sourceUrl = input.hook?.sourceUrl?.trim() ?? "";
    const sourceDate = input.hook?.sourceDate?.trim() ?? "";
    if (!text) add("Q4", "The hook is empty.");
    if (!/^https?:\/\//i.test(sourceUrl)) add("Q4", "The hook has no source URL.");
    const age = sourceDate ? daysBetween(input.today, sourceDate) : null;
    if (!sourceDate || age == null) add("Q4", "The hook has no check date.");
    else if (age < 0) add("Q4", "The hook check date is in the future.");
    else if (age > HOOK_MAX_AGE_DAYS) add("Q4", "The hook is older than one year.");
  } else if (noHook && !input.noFact) {
    add("Q4", "A no-hook variant is allowed only when the card is marked no usable fact.");
  }

  const experimentId = input.experimentId.trim();
  const segmentStatus = qaSegmentStatus(input);
  if (segmentStatus === "missing") add("Q5", "Segment is missing.");
  else if (segmentStatus === "unapproved") add("Q5", "Segment is not an approved Unearth Self segment.");
  if (!experimentId) add("Q5", "experimentId is missing.");
  if (!variantId) add("Q5", "variantId is missing.");
  else if (!approvedVariant) add("Q5", "variantId is not an approved Unearth Self variant.");

  const claims = `${subject}\n${letter}`;
  for (const phrase of BANNED_PHRASES) {
    const pattern = compile(phrase.pattern);
    if (pattern?.test(claims)) add("Q6", phrase.reason);
  }
  for (const source of PRICE_PATTERNS) {
    const pattern = compile(source);
    if (pattern?.test(claims)) {
      add("Q6", "The letter has a price.");
      break;
    }
  }
  const approvedText = filled ? `${filled.subject}\n${filled.body}` : "";
  if (extraFigures(claims, approvedText).length > 0) add("Q6", "The letter has a figure that is not in the approved copy.");

  for (const problem of footerProblems) add("Q7", problem);
  const consent = input.consent;
  if (!consent) add("Q7", "Consent record is missing.");
  else {
    const page = publicationUrl(consent);
    const checkedOn = consent.country === "Canada" ? (consent.checkedOn ?? "").trim() : "";
    const statement = consent.country === "Canada" ? consent.noUnsolicitedStatement : undefined;
    const roleFit = consent.country === "Canada" ? (consent.roleFit ?? "").trim() : "";
    if (!page) add("Q7", "Consent is missing publicationUrl.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkedOn)) add("Q7", "Consent is missing checkedOn.");
    if (statement !== "yes" && statement !== "no") add("Q7", "Consent is missing noUnsolicitedStatement.");
    if (!roleFit) add("Q7", "Consent is missing roleFit.");
    const snapshot = consentSendSnapshot(consent);
    if (!consent.recordedAt?.trim() || !snapshot || snapshot === "{}") add("Q7", "Consent snapshot is incomplete.");
  }

  if (subject.includes("\u2014") || letter.includes("\u2014")) add("Q8", "The letter has an em dash.");
  if (!letter.endsWith(LETTER_SIGN_OFF) || LETTER_SIGN_OFF !== TEMPLATE_SIGN_OFF) {
    add("Q8", "The letter must end with Kind regards, then Chris.");
  }
  const words = wordCount(letter);
  const wordReason = qaWordCountReason(words);
  if (wordReason) add("Q8", wordReason);
  if (hooked) {
    const slot = matchHookedVariantLetter({
      variantId,
      subject,
      body: letter,
      company: input.companyName,
      firstName: input.firstName,
    });
    if (!slot.ok) add("Q8", slot.reason);
  } else if (noHook) {
    const slot = matchNoHookVariantLetter({
      variantId,
      subject,
      body: letter,
      company: input.companyName,
      firstName: input.firstName,
    });
    if (!slot.ok) add("Q8", "The letter does not match the approved template.");
  } else if (!filled || subject !== filled.subject || letter !== filled.body) {
    add("Q8", "The letter does not match the approved template.");
  }

  const confirmed = ruleReady(input.confirmedRules);
  if (!confirmed.ok) add("Q9", "Confirmed rules config cannot be read.");
  else {
    for (const rule of confirmed.rules) {
      const pattern = compile(rule.pattern);
      if (!pattern) {
        add("Q9", "Confirmed rules config cannot be read.");
        break;
      }
      const haystack = rule.target === "subject" ? subject : rule.target === "body" ? letter : `${subject}\n${letter}`;
      if (pattern.test(haystack)) add("Q9", rule.reason.trim());
    }
  }

  return finish(reasons, checkedAt);
}
