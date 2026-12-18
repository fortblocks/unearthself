/**
 * Approved first-touch variants, 16 Dec 2026.
 * Chris, 9:14 PM MT: "the copy for all three is fine, please make sure Unearth Self in the first sentence is hyperlink to our website".
 * The stored letters are plain text. The website link is added at render time from VARIANT_SITE_URL.
 */

import { conversationalCompanyNames } from "./company-name.ts";
import { draftLeaksInternal, draftMentionsTessAndI, emDashOutsideQuotes, usableFirstName } from "./coco-letter.ts";
import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";
import { draftHasPrice, letterForWordCount, wordCount } from "./lead-copy.ts";

export const VARIANT_SITE_URL = "https://www.unearthself.xyz";
const VARIANT_BRAND = "Unearth Self";

export const STYLE_VARIANT_IDS = ["us-v1-values", "us-v2-direct", "us-v3-question"] as const;
export type StyleVariantId = (typeof STYLE_VARIANT_IDS)[number];

export const NO_HOOK_VARIANT_IDS = ["us-v1-values-nh", "us-v2-direct-nh", "us-v3-question-nh"] as const;
export type NoHookVariantId = (typeof NO_HOOK_VARIANT_IDS)[number];

export type ApprovedVariantId = StyleVariantId | NoHookVariantId;

/** Legacy tag for the fixed no-hook letter. New cards with no hook rotate the -nh variants instead. */
export const NO_HOOK_VARIANT_ID = "no-hook";

/** The only variant id allowed to say "That tells me". */
export const VALUES_VARIANT_ID: StyleVariantId = "us-v1-values";

const INTRO =
  "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.";

type VariantTemplate = { subject: string; body: string; hooked: boolean };

const TEMPLATES: Record<ApprovedVariantId, VariantTemplate> = {
  "us-v1-values": {
    hooked: true,
    subject: "A retreat for a team that values its people",
    body: `{greeting}

${INTRO}

{hook} That tells me looking after your people matters at {company}, and I think a retreat built around the same idea might interest you.

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

${LETTER_SIGN_OFF}`,
  },
  "us-v2-direct": {
    hooked: true,
    subject: "A 2027 team retreat for {company}?",
    body: `{greeting}

${INTRO} I'll keep this short.

{hook} It made me wonder whether a team retreat is on your list for next year.

Instead of a meeting room, your team would be out in the coulees, among the hoodoos, where a proper conversation comes much more easily. We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience, and each evening ends at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If it's worth a look, reply and I'll tell you more.

${LETTER_SIGN_OFF}`,
  },
  "us-v3-question": {
    hooked: true,
    subject: "Where does the {company} team go to talk properly?",
    body: `{greeting}

${INTRO}

{hook} It made me think about how teams like yours look after their people, which brings me to a question. When did your team last have time to talk properly, with no agenda in front of you?

The coulees and hoodoos make that easier than a meeting room does. We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience, skills that matter at work and in life, and ones we all forget now and then. Each evening ends at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. Would a retreat like this suit the {company} team? If you'd like to hear more, just reply.

${LETTER_SIGN_OFF}`,
  },
  "us-v1-values-nh": {
    hooked: false,
    subject: "A retreat for a team that values its people",
    body: `{greeting}

${INTRO}

I'm writing because I think the {company} team might like a retreat built around looking after people, somewhere quite different from the office.

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. It makes for good team building, and for knowing yourself a little better. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

${LETTER_SIGN_OFF}`,
  },
  "us-v2-direct-nh": {
    hooked: false,
    subject: "A 2027 team retreat for {company}?",
    body: `{greeting}

${INTRO} I'll keep this short.

I'm writing to ask whether a team retreat is on your list for next year at {company}.

Instead of a meeting room, your team would be out in the coulees, among the hoodoos, where a proper conversation comes much more easily. We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. Each evening ends at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If it's worth a look, reply and I'll tell you more.

${LETTER_SIGN_OFF}`,
  },
  "us-v3-question-nh": {
    hooked: false,
    subject: "Where does the {company} team go to talk properly?",
    body: `{greeting}

${INTRO}

I have a question for you. When did your team last have time to talk properly, with no agenda in front of you?

The coulees and hoodoos make that easier than a meeting room does. We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience, skills that matter at work and in life, and ones we all forget now and then. It makes for good team building, and for knowing yourself a little better. Each evening ends at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. Would a retreat like this suit the {company} team? If you'd like to hear more, just reply.

${LETTER_SIGN_OFF}`,
  },
};

export type VariantSlots = {
  company: string;
  /** Sourced given name. Empty becomes "Hello,". */
  firstName?: string;
  /** Required for a hooked variant. An em dash in the source becomes a comma. */
  hook?: string;
};

export type FilledVariant = { variantId: ApprovedVariantId; subject: string; body: string };

export function isStyleVariantId(value: string): value is StyleVariantId {
  return (STYLE_VARIANT_IDS as readonly string[]).includes(value);
}

export function isNoHookVariantId(value: string): value is NoHookVariantId {
  return (NO_HOOK_VARIANT_IDS as readonly string[]).includes(value);
}

export function isApprovedVariantId(value: string): value is ApprovedVariantId {
  return isStyleVariantId(value) || isNoHookVariantId(value);
}

/** Hooked ids when a hook exists. The -nh ids when it does not. */
export function styleVariantAt(index: number, hooked = true): ApprovedVariantId {
  const set = hooked ? STYLE_VARIANT_IDS : NO_HOOK_VARIANT_IDS;
  const safe = Number.isInteger(index) && index > 0 ? index : 0;
  return set[safe % set.length] ?? set[0];
}

function greetingFor(firstName: string | undefined) {
  const name = (firstName ?? "").trim();
  if (!name || !usableFirstName(`${name} Person`)) return "Hello,";
  return `Hi ${name},`;
}

function hookText(hook: string | undefined) {
  return (hook ?? "").replace(/\u2014/g, ",").trim();
}

function fill(template: string, slots: { greeting: string; company: string; hook: string }) {
  return template.replaceAll("{greeting}", slots.greeting).replaceAll("{company}", slots.company).replaceAll("{hook}", slots.hook);
}

/** The approved letter with slots filled. The stored text has no HTML and no site URL. */
export function fillApprovedVariant(variantId: string, slots: VariantSlots): FilledVariant | null {
  if (!isApprovedVariantId(variantId)) return null;
  const company = slots.company.trim();
  if (!company) return null;
  const template = TEMPLATES[variantId];
  const hook = hookText(slots.hook);
  if (template.hooked && !hook) return null;
  const greeting = greetingFor(slots.firstName);
  const subject = fill(template.subject, { greeting, company, hook });
  const body = fill(template.body, { greeting, company, hook });
  if (subject.includes("{") || body.includes("{") || body.includes("<")) return null;
  return { variantId, subject, body };
}

export type VariantTemplateResult = { ok: true; variantId: ApprovedVariantId } | { ok: false; reasons: string[] };

export type HookedVariantMatch = { ok: true; hook: string } | { ok: false; reason: string };

function hookedShell(variantId: StyleVariantId, slots: { company: string; firstName?: string }) {
  const company = slots.company.trim();
  if (!company) return null;
  const template = TEMPLATES[variantId];
  const parts = template.body.split("{hook}");
  if (parts.length !== 2) return null;
  const greeting = greetingFor(slots.firstName);
  const fillSlots = { greeting, company, hook: "" };
  const subject = fill(template.subject, fillSlots);
  const prefix = fill(parts[0] ?? "", fillSlots);
  const suffix = fill(parts[1] ?? "", fillSlots);
  if ([subject, prefix, suffix].some((part) => part.includes("{") || part.includes("<"))) return null;
  return { subject, prefix, suffix };
}

function matchHookedCompany(
  variantId: StyleVariantId,
  subject: string,
  body: string,
  company: string,
  firstName: string | undefined,
  leakOrg: string,
): HookedVariantMatch {
  const shell = hookedShell(variantId, { company, firstName });
  if (!shell) return { ok: false, reason: "The variant slots are incomplete." };
  const shownSubject = subject.replace(/\r\n/g, "\n").trim();
  const letter = body.replace(/\r\n/g, "\n").trim();
  const suffixAt = letter.length - shell.suffix.length;
  if (shownSubject !== shell.subject || !letter.startsWith(shell.prefix) || suffixAt < shell.prefix.length || !letter.endsWith(shell.suffix)) {
    return { ok: false, reason: "The letter does not match the approved template." };
  }
  const hook = letter.slice(shell.prefix.length, suffixAt);
  if (!hook.trim()) return { ok: false, reason: "The hook slot is empty." };
  if (hook.includes("{") || hook.includes("}")) return { ok: false, reason: "The hook slot is still {hook}." };
  if (hook.includes("<")) return { ok: false, reason: "The letter does not match the approved template." };
  if (draftLeaksInternal(hook, leakOrg)) return { ok: false, reason: "The hook slot has internal notes." };
  return { ok: true, hook };
}

/**
 * Hooked variants only. The subject and the text around `{hook}` have to be the approved template.
 * `{company}` may be the card org or one shorter conversational form, and the same form in every slot.
 * The hook slot may be a natural sentence. It has to be non-empty, not `{hook}`, and not an internal note.
 */
export function matchHookedVariantLetter(input: {
  variantId: string;
  subject: string;
  body: string;
  company: string;
  firstName?: string;
}): HookedVariantMatch {
  if (!isStyleVariantId(input.variantId)) return { ok: false, reason: "Variant id is not one of the approved variants." };
  const names = conversationalCompanyNames(input.company);
  if (names.length === 0) return { ok: false, reason: "The variant slots are incomplete." };
  const failures: Array<{ ok: false; reason: string }> = [];
  for (const company of names) {
    const result = matchHookedCompany(input.variantId, input.subject, input.body, company, input.firstName, input.company);
    if (result.ok) return result;
    failures.push(result);
  }
  const specific = failures.find(
    (item) => item.reason !== "The letter does not match the approved template." && item.reason !== "The variant slots are incomplete.",
  );
  return specific ?? failures[0] ?? { ok: false, reason: "The letter does not match the approved template." };
}

/**
 * No-hook variants only. Subject and body have to be the approved letter for one conversational company name.
 * A subject that uses one form and a body that uses another does not match.
 */
export function matchNoHookVariantLetter(input: {
  variantId: string;
  subject: string;
  body: string;
  company: string;
  firstName?: string;
}): { ok: true } | { ok: false; reason: string } {
  if (!isNoHookVariantId(input.variantId)) return { ok: false, reason: "Variant id is not one of the approved variants." };
  const names = conversationalCompanyNames(input.company);
  const subject = input.subject.replace(/\r\n/g, "\n").trim();
  const body = input.body.replace(/\r\n/g, "\n").trim();
  let sawFill = false;
  let sawSubject = false;
  for (const company of names) {
    const filled = fillApprovedVariant(input.variantId, { company, firstName: input.firstName });
    if (!filled) continue;
    sawFill = true;
    const subjectOk = subject === filled.subject;
    const bodyOk = body === filled.body;
    if (subjectOk && bodyOk) return { ok: true };
    if (subjectOk) sawSubject = true;
  }
  if (!sawFill) return { ok: false, reason: "The variant slots are incomplete." };
  if (sawSubject) return { ok: false, reason: "Body is not the approved variant text." };
  return { ok: false, reason: "Subject is not the approved variant subject." };
}

/**
 * No-hook variants have to match the approved text with the name and one conversational company name filled in.
 * Hooked variants keep that text around `{hook}`. The slot may be a natural sentence.
 * Subject and body have to use the same company form.
 */
export function approvedVariantCheck(input: {
  variantId: string;
  subject: string;
  body: string;
  company: string;
  firstName?: string;
  hook?: string;
}): VariantTemplateResult {
  const reasons: string[] = [];
  if (!isApprovedVariantId(input.variantId)) reasons.push("Variant id is not one of the approved variants.");
  else if (isStyleVariantId(input.variantId)) {
    const slot = matchHookedVariantLetter(input);
    if (!slot.ok) reasons.push(slot.reason);
  } else {
    const slot = matchNoHookVariantLetter(input);
    if (!slot.ok) reasons.push(slot.reason);
  }
  const text = `${input.subject}\n${input.body}`;
  if (draftHasPrice(text)) reasons.push("The letter has a price.");
  if (draftMentionsTessAndI(text)) reasons.push("The letter mentions Tess and I.");
  if (emDashOutsideQuotes(text)) reasons.push("The letter uses an em dash.");
  const words = wordCount(letterForWordCount(input.body));
  if (words < 120 || words > 180) reasons.push(`House voice is 120 to 180 words. This is ${words}.`);
  if (reasons.length > 0 || !isApprovedVariantId(input.variantId)) return { ok: false, reasons };
  return { ok: true, variantId: input.variantId };
}

/**
 * First "Unearth Self" only. HTML is an anchor. Plain text shows the URL in parentheses.
 * Later occurrences, including the legal footer, are left as written.
 */
export function linkVariantBrand(text: string, form: "html" | "plain"): string {
  const at = text.indexOf(VARIANT_BRAND);
  if (at < 0) return text;
  const linked =
    form === "html" ? `<a href="${VARIANT_SITE_URL}">${VARIANT_BRAND}</a>` : `${VARIANT_BRAND} (${VARIANT_SITE_URL})`;
  return text.slice(0, at) + linked + text.slice(at + VARIANT_BRAND.length);
}
