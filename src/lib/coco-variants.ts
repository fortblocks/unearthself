/**
 * Coco's three proposed style ids. Chris has not approved the wording.
 * This check lets those ids through the template gate when the letter keeps the canon anchors.
 * It does not store the proposed paragraphs, and it does not replace the approved no-hook letter.
 * The humanizer still rejects a banned phrase such as "That tells me" until Chris approves that wording.
 */

import { COCO_INTRO, draftMentionsTessAndI, emDashOutsideQuotes } from "./coco-letter.ts";
import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";
import { draftHasPrice, letterForWordCount, wordCount } from "./lead-copy.ts";

export const STYLE_VARIANT_IDS = ["us-v1-values", "us-v2-direct", "us-v3-question"] as const;
export type StyleVariantId = (typeof STYLE_VARIANT_IDS)[number];

/** No-hook cards stay on the approved no-hook letter and out of the style rotation. */
export const NO_HOOK_VARIANT_ID = "no-hook";

const PACE_WORDS = ["Play", "Adaptability", "Connection", "Experience"] as const;

export function isStyleVariantId(value: string): value is StyleVariantId {
  return (STYLE_VARIANT_IDS as readonly string[]).includes(value);
}

/** Rotate the three styles inside one campaign, geography, and hook-quality band. */
export function styleVariantAt(index: number): StyleVariantId {
  const safe = Number.isInteger(index) && index > 0 ? index : 0;
  return STYLE_VARIANT_IDS[safe % STYLE_VARIANT_IDS.length] ?? "us-v1-values";
}

export type VariantTemplateResult = { ok: true; variantId: StyleVariantId } | { ok: false; reasons: string[] };

function comparable(text: string) {
  return text.replace(/\u2014/g, ",").replace(/\s+/g, " ").trim();
}

function outsideQuotes(text: string) {
  return text.replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ");
}

/**
 * Template gate for a hooked style variant.
 * The fixed intro, the four PACE words, Basecamp as one word, and the sign-off are required.
 * The bridge sentences are not. A no-hook draft is refused here so it stays on the approved no-hook letter.
 */
export function styleVariantTemplateCheck(input: {
  variantId: string;
  subject: string;
  body: string;
  hook?: string;
  noHook?: boolean;
}): VariantTemplateResult {
  const reasons: string[] = [];
  if (input.noHook === true) reasons.push("A no-hook letter stays on the approved no-hook template.");
  if (!isStyleVariantId(input.variantId)) reasons.push("Variant id is not one of the three style variants.");
  const subject = input.subject ?? "";
  const body = input.body ?? "";
  if (!subject.trim()) reasons.push("Subject is empty.");
  if (subject.includes("\n") || emDashOutsideQuotes(subject) || outsideQuotes(subject).includes("\u2013")) {
    reasons.push("Subject has a line break or a dash.");
  }
  if (!body.includes(COCO_INTRO)) reasons.push("Fixed intro is missing.");
  if (PACE_WORDS.some((word) => !body.includes(word))) reasons.push("PACE must name Play, Adaptability, Connection, and Experience.");
  if (!/\bBasecamp\b/.test(body) || /base camp/i.test(body)) reasons.push("Basecamp must be one word.");
  if (!body.endsWith(LETTER_SIGN_OFF) && !/Kind regards,\nChris\s*$/.test(body)) reasons.push("Sign-off must be Kind regards, Chris.");
  if (/^\s*[-*•]\s+/m.test(body)) reasons.push("The letter is a list.");
  if (emDashOutsideQuotes(`${subject}\n${body}`) || outsideQuotes(`${subject}\n${body}`).includes("\u2013")) {
    reasons.push("The letter uses an em dash or an en dash.");
  }
  if (draftHasPrice(`${subject}\n${body}`)) reasons.push("The letter has a price.");
  if (draftMentionsTessAndI(`${subject}\n${body}`)) reasons.push("The letter mentions Tess and I.");
  const hook = input.hook?.trim() ?? "";
  if (!hook) reasons.push("A style variant needs the card's hook.");
  else if (!comparable(body).includes(comparable(hook))) reasons.push("The letter must use the card's hook.");
  const words = wordCount(letterForWordCount(body));
  if (words < 120 || words > 180) reasons.push(`House voice is 120 to 180 words. This is ${words}.`);
  if (reasons.length > 0 || !isStyleVariantId(input.variantId)) return { ok: false, reasons };
  return { ok: true, variantId: input.variantId };
}
