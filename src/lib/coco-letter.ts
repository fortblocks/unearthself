import { draftHasPrice, letterForWordCount, wordCount } from "./lead-copy.ts";
import type { Company } from "./lead-score.ts";

/** Chris's approved opener. A letter uses this, never "Tess and I". */
export const COCO_INTRO =
  "I'm Christopher, one of the founders of Unearth Self, and we run team retreats in the Canadian Badlands near Drumheller, Alberta.";

export const COCO_INTROS = [COCO_INTRO] as const;

/** Subject for one company. The public name is the only slot. */
export function cocoLetterSubject(org: string) {
  return `A different room for the ${org} team`;
}

/** The desk shows this when a card has no verified hook and no signal note. */
export const NEEDS_RESEARCH_REASON = "Needs research";

/** Rejects the phrase in any casing, including a line break between the words. */
export function draftMentionsTessAndI(text: string) {
  return /tess\s+and\s+i\b/i.test(text);
}

/** Initials, one or two letters, or a name written in all capitals. An email is never a name. */
export function unusableGivenName(name: string) {
  const trimmed = name.trim().replace(/\.$/, "");
  if (!trimmed || trimmed.includes("@")) return true;
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3) return true;
  return letters === letters.toUpperCase();
}

/**
 * The sourced given name, from a two-part contact such as "Ada North".
 * "NN Srinivas", "Jo", "ADA North", and anything with an @ sign are not names.
 */
export function usableFirstName(contact: string) {
  const raw = (contact ?? "").split("·")[0]?.trim() ?? "";
  if (!raw || raw.includes("@")) return "";
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return "";
  const first = parts[0] ?? "";
  if (unusableGivenName(first)) return "";
  return first;
}

/** A greeting that uses an unusable name, such as "Hello NN," or "Hi ADA,". "Hello," is allowed. */
export function greetingNameCheck(body: string) {
  const match = body.match(/^\s*(?:hi|hello)\s+([A-Za-z][A-Za-z.'-]*)\s*,/i);
  if (!match) return false;
  return unusableGivenName(match[1] ?? "");
}

/** One line the letter can quote. Em dashes become commas so the house rule still passes. */
export function cleanLetterReason(text: string) {
  return text.replace(/\u2014/g, ",").replace(/\s+/g, " ").trim().replace(/[.!?]+$/g, "");
}

const SOURCE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Scraped page code is not a fact. HTML, JS, CSS, and code-like scraps never go in a letter.
 * Ordinary prose, including a sentence with one pair of parentheses, is not code.
 */
const CODE_LIKE: RegExp[] = [
  /<\/?[a-z!][^>\n]{0,200}>/i,
  /<\/?[a-z!][\w:-]*/i,
  /&(?:[a-z]{2,12}|#\d{1,7});/i,
  /=>/,
  /\bfunction\s*(?:[A-Za-z_$][\w$]*\s*)?\(/i,
  /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/,
  /\b(?:document|window)\s*\.\s*[A-Za-z_$]/,
  /\b(?:querySelector|addEventListener|getElementById)\b/,
  /<\?/,
  /\{[{%]|%\}/,
  /\b(?:class|style)\s*=/i,
  /[.#][\w-]*\s*\{/,
  /(?:^|[;{}\s])[\w-]+\s*:\s*(?:#[0-9a-f]{3,8}|\d+(?:px|em|rem|%|vh|vw)?)\s*;/i,
];

export function isCodeLikeFact(text: string) {
  const raw = text.trim();
  if (!raw) return false;
  if (CODE_LIKE.some((pattern) => pattern.test(raw))) return true;
  if ((raw.match(/[{}]/g)?.length ?? 0) >= 2) return true;
  return /[{};]\s*[{};]/.test(raw);
}

/**
 * The only company-specific lines a letter may use.
 * A verified hook has text, an http source URL, and a YYYY-MM-DD source date.
 * Otherwise the latest dated signal, which also needs an http source URL.
 * Markup and code never count. With neither, the letter may quote a description, a website line, the industry, or the place.
 * The card's why field is never a reason.
 */
export function letterSpecifics(company: Company): { hookText: string; signalNote: string; sourcedFact: string } {
  const hookText = usableQuote(verifiedHookText(company), company);
  const signalNote = usableQuote(datedSignalNote(company), company);
  const sourcedFact = hookText || signalNote || descriptionQuote(company) || composedFact(company);
  return { hookText, signalNote, sourcedFact };
}

function verifiedHookText(company: Company) {
  const hook = company.hook;
  const text = hook?.text?.trim() ?? "";
  const url = hook?.sourceUrl?.trim() ?? "";
  const date = hook?.sourceDate?.trim() ?? "";
  if (!text || !SOURCE_DATE.test(date) || !/^https?:\/\//i.test(url)) return "";
  return text;
}

/** The latest signal that has a note, a real date, and a page URL. An undated note is not a source. */
function datedSignalNote(company: Company) {
  const signals = company.signals ?? [];
  for (let index = signals.length - 1; index >= 0; index -= 1) {
    const item = signals[index];
    const note = item?.note?.trim() ?? "";
    const date = item?.date?.trim() ?? "";
    const url = item?.sourceUrl?.trim() ?? "";
    if (!note || !SOURCE_DATE.test(date) || !/^https?:\/\//i.test(url)) continue;
    return note;
  }
  return "";
}

/**
 * Internal labels and unfilled slots. Whole words, so "nullable" and "coconut" are not hits.
 * A company name is removed first, including the name after "I read this about".
 * URLs are removed first so a signed unsubscribe token cannot look like the word "null".
 */
const INTERNAL_LEAK: RegExp[] = [
  /\bresearch card\b/i,
  /\bhunter\b/i,
  /\bcoco\b/i,
  /\bpublic pages show\b/i,
  /\bnightly ingest\b/i,
  /\$\{/,
  /\{\{/,
  /\[\s*\]/,
  /\bTODO\b/i,
  /\bundefined\b/i,
  /\bnull\b/i,
  /\bplaceholder\b/i,
];

function withoutUrls(text: string) {
  return text.replace(/https?:\/\/[^\s<>"']+/gi, " ");
}

function shieldNames(text: string, names: readonly string[]) {
  let next = text;
  const unique = [...names].filter((name) => name.trim().length >= 3).sort((a, b) => b.length - a.length);
  for (const name of unique) {
    const trimmed = name.trim();
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = next.replace(new RegExp(escaped, "gi"), " ");
  }
  return next;
}

function namesToShield(text: string, org?: string) {
  const names: string[] = [];
  const add = (name: string) => {
    const trimmed = name.trim().replace(/[.,;:]+$/g, "").trim();
    if (trimmed.length < 3) return;
    if (names.some((have) => have.toLowerCase() === trimmed.toLowerCase())) return;
    names.push(trimmed);
  };
  if (org) add(org);
  for (const match of text.matchAll(/\bI (?:read this about|was looking at)\s+([^:\n]+)/gi)) {
    add(match[1] ?? "");
  }
  return names;
}

export function draftLeaksInternal(text: string, org?: string) {
  const prose = withoutUrls(text);
  const shielded = shieldNames(prose, namesToShield(prose, org));
  return INTERNAL_LEAK.some((pattern) => pattern.test(shielded));
}

/** The sourced line as its own paragraph. A missing closing stop is added back. Markup is not a line. */
export function letterParagraph(text: string) {
  if (isCodeLikeFact(text)) return "";
  const cleaned = cleanLetterReason(text);
  if (!cleaned || isCodeLikeFact(cleaned)) return "";
  return /[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`;
}

/**
 * Chris's GAM Tech letter. The greeting, the company, and paragraph 2 are the only slots.
 * Paragraph 2 is the sourced fact, word for word, then a short bridge when the fact does not already close the letter.
 */
export function renderCocoLetter(input: { org: string; greeting: string; hookParagraph: string }) {
  const subject = cocoLetterSubject(input.org);
  const hookParagraph = isCodeLikeFact(input.hookParagraph) ? "" : input.hookParagraph;
  const body = `${input.greeting}

${COCO_INTRO}

${hookParagraph}

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. It makes for good team building, and for knowing yourself a little better. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

Christopher
Founding Partner`;
  return { subject, body };
}

function usableQuote(text: string, company: Pick<Company, "org" | "why">) {
  if (isCodeLikeFact(text)) return "";
  const cleaned = cleanLetterReason(text);
  if (cleaned.length < 8 || isCodeLikeFact(cleaned)) return "";
  if (draftLeaksInternal(cleaned, company.org) || draftMentionsTessAndI(cleaned) || draftHasPrice(cleaned)) return "";
  if (isWhyText(cleaned, company.why ?? "")) return "";
  return cleaned;
}

function isWhyText(text: string, why: string) {
  const fact = cleanLetterReason(text).toLowerCase();
  const internal = cleanLetterReason(why).toLowerCase();
  if (!fact || !internal) return false;
  return internal.includes(fact) || fact.includes(internal);
}

function descriptionQuote(company: Company) {
  const snippets = [
    ...(company.profileHits ?? []).map((hit) => hit.snippet ?? ""),
    ...(company.facts ?? []).map((fact) => fact.snippet),
  ];
  for (const snippet of snippets) {
    const quote = usableQuote(snippet, company);
    if (quote) return quote;
  }
  return "";
}

function industryFact(company: Pick<Company, "org" | "why" | "industry" | "apolloIndustry">) {
  const printed = cleanLetterReason(company.apolloIndustry ?? "");
  if (
    printed.length >= 3 &&
    !isCodeLikeFact(printed) &&
    !draftLeaksInternal(printed, company.org) &&
    !draftMentionsTessAndI(printed) &&
    !draftHasPrice(printed) &&
    !isWhyText(printed, company.why ?? "")
  ) {
    return printed;
  }
  if (!company.industry || company.industry === "other" || isCodeLikeFact(company.industry)) return "";
  return company.industry;
}

function locationFact(company: Pick<Company, "place" | "city">) {
  const place = company.place?.trim() ?? "";
  if (place && !isCodeLikeFact(place)) return place;
  if (!company.city || company.city === "Elsewhere" || isCodeLikeFact(company.city)) return "";
  return company.city;
}

/** A sentence made only from the org, the industry, and the place already stored on the card. */
export function composedFact(company: Company) {
  const industry = industryFact(company);
  const location = locationFact(company);
  const org = company.org.trim();
  if (!org || (!industry && !location)) return "";
  const article = industry && /^[aeiou]/i.test(industry) ? "an" : "a";
  const sentence =
    industry && location
      ? `${org} is ${article} ${industry} company in ${location}`
      : industry
        ? `${org} is ${article} ${industry} company`
        : `${org} is based in ${location}`;
  return isCodeLikeFact(sentence) || isCodeLikeFact(org) ? "" : sentence;
}

function alreadyBridged(text: string) {
  return /why I(?:'m| am) writing/i.test(text) || /it matters to us too/i.test(text);
}

/**
 * A short close that names a value only when the quoted fact supports it.
 * B Corp and living wage use the GAM Tech reading, staff welfare.
 * Any other value word has to appear in the quote. Industry and place are copied from the card.
 */
export function companyBridge(company: Company, quoted: string) {
  if (alreadyBridged(quoted)) return "";
  if (/\b(living wage|b corporation|b corp)\b/i.test(quoted)) {
    return "That tells me staff welfare matters to you. It matters to us too, and it's why I'm writing.";
  }
  const named = quoted.match(/\b(offsite|sustainability|hiring|leadership)\b/i);
  if (named?.[1]) {
    return `That tells me ${named[1].toLowerCase()} matters to you. It matters to us too, and it's why I'm writing.`;
  }
  const industry = industryFact(company);
  const location = locationFact(company);
  if (industry && location) {
    return `The ${industry} work in ${location} matters to you. It matters to us too, and it's why I'm writing.`;
  }
  if (location) return `The work in ${location} matters to you. It matters to us too, and it's why I'm writing.`;
  if (industry) return `The ${industry} work matters to you. It matters to us too, and it's why I'm writing.`;
  return "It matters to us too, and it's why I'm writing.";
}

function paragraphWithBridge(quoted: string, bridge: string) {
  if (isCodeLikeFact(quoted)) return "";
  const fact = letterParagraph(quoted);
  if (!fact || isCodeLikeFact(fact)) return "";
  const extra = bridge.trim();
  if (!extra || isCodeLikeFact(extra) || alreadyBridged(fact)) return fact;
  const paragraph = `${fact} ${extra}`;
  return isCodeLikeFact(paragraph) ? "" : paragraph;
}

function letterPasses(company: Company, letter: { subject: string; body: string }) {
  const text = `${letter.subject}\n${letter.body}`;
  if (draftLeaksInternal(text, company.org) || draftMentionsTessAndI(letter.body) || greetingNameCheck(letter.body)) return false;
  if (draftHasPrice(letter.body)) return false;
  const words = wordCount(letterForWordCount(letter.body));
  return words >= 120 && words <= 180;
}

/**
 * The desk letter Coco can file before anyone presses approve.
 * Paragraph 2 keeps one sourced fact word for word, then a bridge built from that fact.
 * Returns null when the card has no usable fact, or when no wording passes the approve gate.
 * The unsubscribe link is added later, by the draft store.
 */
export function cocoLetter(company: Company): { subject: string; body: string } | null {
  const { sourcedFact } = letterSpecifics(company);
  if (!sourcedFact || isCodeLikeFact(sourcedFact)) return null;
  const name = usableFirstName(company.buyerName);
  const greeting = name ? `Hi ${name},` : "Hello,";
  const bridges = [companyBridge(company, sourcedFact), "It matters to us too, and it's why I'm writing.", ""];
  for (const bridge of bridges) {
    const hookParagraph = paragraphWithBridge(sourcedFact, bridge);
    if (!hookParagraph || isCodeLikeFact(hookParagraph)) continue;
    const letter = renderCocoLetter({ org: company.org, greeting, hookParagraph });
    if (letterPasses(company, letter) && !isCodeLikeFact(letter.body)) return letter;
  }
  return null;
}
