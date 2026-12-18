/**
 * Gate from docs/operating-system/26_LEADS_PRODUCT_EVOLUTION.md section 4.
 * A letter can be edited and checked again. It cannot be approved while this fails.
 * No model call. The check is the reject list and the house voice rules.
 */

import { cameAcrossOutsideNoHookTemplate } from "./coco-no-hook.ts";
import { companyNameAppears, conversationalCompanyNames } from "./company-name.ts";
import { draftLeaksInternal, emDashOutsideQuotes, usableFirstName } from "./coco-letter.ts";
import {
  fillApprovedVariant,
  isNoHookVariantId,
  isStyleVariantId,
  matchHookedVariantLetter,
  matchNoHookVariantLetter,
  VALUES_VARIANT_ID,
} from "./coco-variants.ts";
import { draftHasPrice, draftSellsCanyon, letterForWordCount, wordCount } from "./lead-copy.ts";

export type HumanizerResult = {
  pass: boolean;
  notes: string[];
};

const BANNED: Array<[string, RegExp]> = [
  ["synergy", /\bsynergy\b/i],
  ["leverage", /\bleverage\b/i],
  ["circle back", /\bcircle back\b/i],
  ["touch base", /\btouch base\b/i],
  ["bandwidth", /\bbandwidth\b/i],
  ["unpack", /\bunpack\b/i],
  ["deep dive", /\bdeep dive\b/i],
  ["move the needle", /\bmove the needle\b/i],
  ["value-add", /\bvalue-add\b/i],
  ["best-in-class", /\bbest-in-class\b/i],
  ["world-class", /\bworld-class\b/i],
  ["cutting-edge", /\bcutting-edge\b/i],
  ["seamless", /\bseamless\b/i],
  ["curated", /\bcurated\b/i],
  ["journey", /\bjourney\b/i],
  ["unlock", /\bunlock\b/i],
  ["elevate", /\belevate\b/i],
  ["transformative", /\btransformative\b/i],
  ["holistic", /\bholistic\b/i],
  ["detox", /\bdetox\b/i],
  ["weight-loss", /\bweight-loss\b/i],
  ["healing", /\bhealing\b/i],
  ["therapy", /\btherapy\b/i],
  ["triggered", /\btriggered\b/i],
  ["dysregulated", /\bdysregulated\b/i],
  ["reactive", /\breactive\b/i],
  ["activated", /\bactivated\b/i],
  ["trauma", /\btrauma\b/i],
  ["diagnosis", /\bdiagnosis\b/i],
  ["GeoLab", /\bgeolab(?: studio)?\b/i],
  ["Apollo", /\bapollo\b/i],
  ["Clay", /\bclay\b/i],
  // Chris banned this bridge. A company-specific bridge may follow the hook. This sentence may not.
  [
    "That's what made me think your team might enjoy what we do",
    /That['\u2019]s\s+what\s+made\s+me\s+think\s+your\s+team\s+might\s+enjoy\s+what\s+we\s+do/i,
  ],
  ["That tells me", /\bThat\s+tells\s+me\b/i],
];

/** A 2027 bookings line may stay. A season, a held window, boardroom, and resort may not. */
const PENDING_FACT: Array<[string, RegExp]> = [
  ["Spring 2027", /\bSpring 2027\b/],
  ["first window", /\bfirst window\b/i],
  ["holding the first window", /\bholding the first window\b/i],
  ["that window", /\bthat window\b/i],
  ["boardroom", /\bboardroom\b/i],
  ["resort", /\bresort\b/i],
];

export type LetterReference = {
  hookText?: string;
  signalNote?: string;
  /** Used when the card has no hook and no signal note. The letter has to contain this word for word. */
  sourcedFact?: string;
};

/** An em dash and doubled spaces still count as the same words. */
function comparable(text: string) {
  return text.replace(/\u2014/g, ",").replace(/\s+/g, " ");
}

/**
 * The hook or the signal note has to appear word for word. Extra bridge text around it is allowed.
 * With neither of those, the sourced fact may be the company name, including a shorter conversational form.
 */
function hasSpecificReference(body: string, reference?: LetterReference) {
  const hay = comparable(body);
  const hook = reference?.hookText?.trim() ?? "";
  const signal = reference?.signalNote?.trim() ?? "";
  if (hook || signal) return [hook, signal].filter((part) => part.length > 0).some((part) => hay.includes(comparable(part)));
  const sourced = reference?.sourcedFact?.trim() ?? "";
  if (!sourced) return false;
  if (hay.includes(comparable(sourced))) return true;
  return conversationalCompanyNames(sourced).some((name) => name !== sourced && companyNameAppears(hay, name));
}

/**
 * A card, when the reference has no hook text. The hook string is read.
 * CardHook also has sourceUrl, sourceDate, kind, and an optional pack.
 * None of those says the sentence is a post written by company staff.
 */
export type HookCard = {
  hook?: { text?: string; staffPost?: boolean } | null;
  /** Used only to recognise an exact approved variant. Absent on a freeform letter. */
  org?: string;
  buyerName?: string;
};

const FIRST_PERSON = /\b(?:we|our|us|my|me)\b/i;
const FIRST_PERSON_I = /\bI\b/;

function hookSource(reference?: LetterReference, card?: HookCard) {
  const fromReference = reference?.hookText?.trim() ?? "";
  if (fromReference) return fromReference;
  return card?.hook?.text?.trim() ?? "";
}

function normalizeSentence(sentence: string) {
  return sentence.replace(/\u2014/g, ",").replace(/\s+/g, " ").trim().replace(/[.!?…]+$/g, "").replace(/\.{3}$/g, "");
}

function sentencesOf(text: string) {
  const normalized = text.replace(/\u2014/g, ",").replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  return normalized
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Straight or curly quotes. Apostrophes in I'm and it's are not quote marks. */
function outsideQuoteMarks(text: string) {
  return text.replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ");
}

function isFirstPersonSentence(sentence: string) {
  return FIRST_PERSON.test(sentence) || FIRST_PERSON_I.test(sentence);
}

/**
 * True only when the hook record itself says this is a post by staff.
 * No stored field does. kind is a topic label. pack is intake metadata.
 */
function hookIsStaffPost(card?: HookCard) {
  return card?.hook?.staffPost === true;
}

/**
 * The approved hooked templates may insert the source sentence unquoted, then Chris comments on it.
 * That exact letter is the variant. A first-person source quote anywhere else, including a freeform letter, is still the letter's own voice.
 * A natural rewrite in the {hook} slot is not that quote, so it is not this exception.
 */
function exactApprovedHookedLetter(
  subject: string,
  body: string,
  reference: LetterReference | undefined,
  card: HookCard | undefined,
  variantId: string | undefined,
) {
  if (!variantId || !isStyleVariantId(variantId)) return false;
  const names = conversationalCompanyNames(card?.org ?? "");
  const hook = hookSource(reference, card);
  if (!hook || names.length === 0) return false;
  const firstName = usableFirstName(card?.buyerName ?? "");
  const shownSubject = subject.replace(/\r\n/g, "\n").trim();
  const shownBody = body.replace(/\r\n/g, "\n").trim();
  return names.some((company) => {
    const filled = fillApprovedVariant(variantId, { company, firstName, hook });
    return Boolean(filled && shownSubject === filled.subject && shownBody === filled.body);
  });
}

/** A valid natural sentence in the {hook} slot counts as this company's reference. */
function hookedSlotIsReference(subject: string, body: string, card: HookCard | undefined, variantId: string | undefined) {
  if (!variantId || !isStyleVariantId(variantId)) return false;
  const company = card?.org?.trim() ?? "";
  if (!company) return false;
  return matchHookedVariantLetter({
    variantId,
    subject,
    body,
    company,
    firstName: usableFirstName(card?.buyerName ?? ""),
  }).ok;
}

/** An approved no-hook letter names the company, including a shorter conversational form. */
function noHookSlotIsReference(subject: string, body: string, card: HookCard | undefined, variantId: string | undefined) {
  if (!variantId || !isNoHookVariantId(variantId)) return false;
  const company = card?.org?.trim() ?? "";
  if (!company) return false;
  return matchNoHookVariantLetter({
    variantId,
    subject,
    body,
    company,
    firstName: usableFirstName(card?.buyerName ?? ""),
  }).ok;
}

/**
 * A hook sentence in the first person, written as the letter's own voice.
 * The same sentence inside quote marks is the source speaking, and it stays.
 */
function hookSpokenAsOwnVoice(body: string, reference?: LetterReference, card?: HookCard) {
  const hook = hookSource(reference, card);
  if (!hook) return false;
  const outside = sentencesOf(outsideQuoteMarks(body)).map(normalizeSentence);
  return sentencesOf(hook).some((sentence) => {
    if (!isFirstPersonSentence(sentence)) return false;
    const needle = normalizeSentence(sentence);
    if (needle.length < 8) return false;
    return outside.includes(needle);
  });
}

export function humanizerCheck(
  subject: string,
  body: string,
  reference?: LetterReference,
  card?: HookCard,
  variantId?: string,
): HumanizerResult {
  const notes: string[] = [];
  const text = `${subject}\n${body}`;
  if (emDashOutsideQuotes(text)) notes.push("The draft uses an em dash.");
  for (const [label, pattern] of BANNED) {
    if (label === "That tells me" && variantId === VALUES_VARIANT_ID) continue;
    if (pattern.test(text)) notes.push(`The draft uses ${label}.`);
  }
  // Not on the banned list. Only the no-hook template line may say this.
  if (cameAcrossOutsideNoHookTemplate(subject, body)) notes.push("The draft uses I came across.");
  for (const [label, pattern] of PENDING_FACT) {
    if (pattern.test(text)) notes.push(`${label} is not confirmed, so this letter cannot be approved.`);
  }
  if (/\bnot\b[^.\n]{0,80}\bbut\b/i.test(text) || /\bnot\b[^.\n]{0,40}\.\s*Not\b/.test(text)) {
    notes.push("The letter uses a not-this-but-that contrast.");
  }
  if (/\bteams of \d+ to \d+\b/i.test(text) || /\bheadcount\b/i.test(text)) {
    notes.push("The letter speaks a headcount band as a sentence.");
  }
  if (draftHasPrice(text)) notes.push("The draft has a price.");
  if (draftSellsCanyon(text)) notes.push("The draft sells a canyon product.");
  if (/\bPeople team\b/.test(text) || /\bHi HR\b/i.test(text)) notes.push("The letter greets a department.");
  if (/^\s*[-*•]\s+/m.test(body)) notes.push("The letter is a list. Write prose.");
  if (!/\bI\b/.test(body) || !/\bChris(?:topher)?\b/.test(body)) {
    notes.push("The letter should be from Chris, in the first person.");
  }
  if (draftLeaksInternal(text) || /\{hook\}/.test(text)) notes.push("The draft has internal notes or an unfilled slot.");
  if (
    !exactApprovedHookedLetter(subject, body, reference, card, variantId) &&
    hookSpokenAsOwnVoice(body, reference, card)
  ) {
    notes.push("The letter uses a hook sentence in the first person, outside quote marks.");
  }
  if (/\bI saw a post from someone at\b/i.test(text) && !hookIsStaffPost(card)) {
    notes.push("The hook attribution doesn't match its source.");
  }
  if (
    !hasSpecificReference(body, reference) &&
    !hookedSlotIsReference(subject, body, card, variantId) &&
    !noHookSlotIsReference(subject, body, card, variantId)
  ) {
    notes.push("The letter needs one specific reference to this company or role.");
  }
  const words = wordCount(letterForWordCount(body));
  if (words < 120 || words > 180) notes.push(`House voice is 120 to 180 words. This is ${words}.`);
  return { pass: notes.length === 0, notes };
}
