import { NO_HOOK_SUBJECT, noHookSlotFilled, noHookTemplate } from "./coco-no-hook.ts";
import { draftHasPrice, letterForWordCount, wordCount } from "./lead-copy.ts";
import type { Company } from "./lead-score.ts";

/** Chris's approved opener. A letter uses this, never "Tess and I". */
export const COCO_INTRO =
  "I'm Christopher, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.";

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
 * {company}, raw, with no normalisation before the test.
 * Letters, marks, digits, a single ASCII space, and & ' - , ( ). At most 80 characters.
 */
const NO_HOOK_COMPANY_SLOT =
  /^(?=.{1,80}$)[\p{L}\p{M}\p{Nd}&',()-]+(?: [\p{L}\p{M}\p{Nd}&',()-]+)*$/u;

/**
 * {first_name}, raw, with no normalisation before the test.
 * Letters, marks, apostrophe, and hyphen. At most 80 characters.
 */
const NO_HOOK_FIRST_NAME_SLOT = /^(?=.{1,80}$)[\p{L}\p{M}'-]+$/u;

/** True when the raw company string is the only text the no-hook letter may insert. */
export function noHookCompanyText(value: string) {
  return NO_HOOK_COMPANY_SLOT.test(value);
}

/** True when the raw given name is the only text the no-hook greeting may insert. */
export function noHookFirstNameText(value: string) {
  return NO_HOOK_FIRST_NAME_SLOT.test(value);
}

function contactGivenToken(contact: string) {
  const raw = (contact ?? "").split("·")[0]?.trim() ?? "";
  if (!raw || raw.includes("@")) return "";
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return "";
  return parts[0] ?? "";
}

/**
 * The sourced given name, from a two-part contact such as "Ada North".
 * "NN Srinivas", "Jo", "ADA North", and anything with an @ sign are not names.
 * A first name that fails the no-hook slot rule is not used.
 */
export function usableFirstName(contact: string) {
  const first = contactGivenToken(contact);
  if (!first || unusableGivenName(first) || !noHookFirstNameText(first)) return "";
  return first;
}

/**
 * The given name the no-hook letter may insert.
 * null means the contact's first name fails the slot rule, so the letter is not pre-cleared.
 * An empty string is the Hello fallback.
 */
export function noHookGreetingName(contact: string): string | null {
  const token = contactGivenToken(contact);
  if (token && !noHookFirstNameText(token)) return null;
  return usableFirstName(contact);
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
 * A description or a website line is colour on a card that already has one of those.
 * An org, industry, and place sentence is not a source. Markup is not a source.
 * The card's why field is never a reason.
 */
export function letterSpecifics(company: Company): { hookText: string; signalNote: string; sourcedFact: string } {
  const hookText = acceptedQuote(verifiedHookText(company), company);
  const signalNote = acceptedQuote(datedSignalNote(company), company);
  const sourcedFact = hookText || signalNote || composedFact(company);
  return { hookText, signalNote, sourcedFact };
}

/**
 * The one sourced-fact rule for predraft, cleanup, and the Coco wake.
 * A verified hook, or a dated signal with a page URL.
 * A description, a website line, an org/industry/place sentence, and markup do not count.
 */
export function isSourcedFact(company: Company) {
  const { hookText, signalNote } = letterSpecifics(company);
  return Boolean(hookText || signalNote);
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
 * Paragraph 2 names the page the fact came from, then says why Christopher is writing.
 */
export function renderCocoLetter(input: { org: string; greeting: string; hookParagraph: string }) {
  const subject = cocoLetterSubject(input.org);
  const hookParagraph = isCodeLikeFact(input.hookParagraph) ? "" : input.hookParagraph;
  const body = `${input.greeting}

${COCO_INTRO}

${hookParagraph}

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. PACE makes for good team building, and for knowing yourself a little better. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

Kind regards,
Christopher

---`;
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

/**
 * A hook or signal Coco can accept.
 * Markup, a website line, and a sentence built only from the org, industry, and place do not count.
 * A scraped description is not passed here. It is colour, and only on a card that already has a source.
 */
function acceptedQuote(text: string, company: Company) {
  const quote = usableQuote(text, company);
  if (!quote || isCodeLikeFact(quote) || isWebsiteLine(quote, company.org)) return "";
  const composed = composedFact(company);
  if (composed && quote.toLowerCase() === composed.toLowerCase()) return "";
  return quote;
}

/**
 * A line that only points at the website. A sentence that mentions a website and says something else is not one.
 */
function isWebsiteLine(text: string, org = "") {
  const cleaned = cleanLetterReason(text);
  if (!cleaned) return false;
  if (/^https?:\/\//i.test(cleaned)) return true;
  if (!/\b(?:website|homepage)\b|https?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}/i.test(cleaned)) return false;
  let residue = cleaned;
  const name = org.trim();
  if (name.length >= 3) residue = residue.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ");
  residue = residue
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b(?:www\.)?[a-z0-9-]+\.[a-z]{2,}\b/gi, " ")
    .replace(/\b(?:website|homepage|url|visit|our|at|the|company|web|site)\b/gi, " ")
    .replace(/[^A-Za-z]+/g, "");
  return residue.length < 12;
}

function isWhyText(text: string, why: string) {
  const fact = cleanLetterReason(text).toLowerCase();
  const internal = cleanLetterReason(why).toLowerCase();
  if (!fact || !internal) return false;
  return internal.includes(fact) || fact.includes(internal);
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

/** Page names the letter can say after "I saw on {company}'s". The URL wins. Kind is the fallback. */
const HOOK_PAGE_LABELS: Array<[RegExp, string]> = [
  [/^(?:about(?:-us)?|our-story|who-we-are)$/i, "about page"],
  [/^(?:news|press|media)$/i, "news page"],
  [/^(?:blog|posts|insights|stories|updates|articles)$/i, "blog"],
  [/^(?:careers?|jobs|join-us|work-with-us)$/i, "careers page"],
  [/^(?:team|people|leadership)$/i, "team page"],
  [/^(?:culture|values)$/i, "culture page"],
];

const HOOK_KIND_LABELS: Record<string, string> = {
  about: "about page",
  news: "news page",
  press: "news page",
  blog: "blog",
  career: "careers page",
  careers: "careers page",
  jobs: "careers page",
  hiring: "careers page",
  team: "team page",
  culture: "culture page",
};

function hookPageFromUrl(url: string) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    for (const part of parts) {
      for (const [pattern, label] of HOOK_PAGE_LABELS) {
        if (pattern.test(part)) return label;
      }
    }
  } catch {
    return "";
  }
  return "";
}

/** The page a hooked paragraph names. An unknown source stays "website". */
export function hookSourceLabel(url: string, kind = "") {
  return hookPageFromUrl(url) || HOOK_KIND_LABELS[kind.trim().toLowerCase()] || "website";
}

function possessiveName(org: string) {
  const name = org.trim();
  if (!name) return name;
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

function clauseKeepsCase(org: string, text: string) {
  const name = org.trim();
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\b`, "i").test(text);
}

function startClause(org: string, text: string) {
  const clause = text.trim();
  if (!clause || clauseKeepsCase(org, clause)) return clause;
  return clause.charAt(0).toLowerCase() + clause.slice(1);
}

/** The quoted fact as the "that ..." clause. The source-naming lead is not repeated. */
export function hookObservation(org: string, quote: string) {
  let text = cleanLetterReason(quote);
  text = text.replace(/^I saw (?:on\b.+?\s+)?that\s+/i, "");
  text = text.replace(/,?\s+which tells me\b[\s\S]*$/i, "");
  text = text.replace(/\.\s+It matters to us too\b[\s\S]*$/i, "");
  text = cleanLetterReason(text);
  const framed = text.match(
    /^(?:the\s+)?(?:about page|news post|news page|careers page|blog post|press page|team page)\s+(names|says|describes|notes|mentions)\s+(.+)$/i,
  );
  if (framed) {
    const verb = framed[1].toLowerCase();
    const rest = framed[2].trim();
    if (verb === "says" || verb === "notes" || verb === "mentions") return startClause(org, rest);
    if (/\boffsite\b/i.test(rest)) return `you run ${rest}`;
    return `you have ${rest}`;
  }
  if (/^(?:opened|hired|booked|launched|added|expanded|announced|named|won)\b/i.test(text)) {
    return `you ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  }
  return startClause(org, text);
}

function signalBacking(company: Company) {
  const signals = company.signals ?? [];
  for (let index = signals.length - 1; index >= 0; index -= 1) {
    const item = signals[index];
    const note = item?.note?.trim() ?? "";
    const date = item?.date?.trim() ?? "";
    const url = item?.sourceUrl?.trim() ?? "";
    if (!note || !SOURCE_DATE.test(date) || !/^https?:\/\//i.test(url)) continue;
    return { url, kind: item?.kind ?? "" };
  }
  return { url: "", kind: "" };
}

/**
 * Paragraph 2 of a hooked letter.
 * One plain observation, the page it came from, and why Christopher is writing.
 */
export function sourcedHookParagraph(company: Company) {
  const { hookText, signalNote, sourcedFact } = letterSpecifics(company);
  const quote = hookText || signalNote || sourcedFact;
  if (!quote || isCodeLikeFact(quote)) return "";
  const backing = hookText
    ? { url: company.hook?.sourceUrl ?? "", kind: company.hook?.kind ?? "" }
    : signalNote
      ? signalBacking(company)
      : { url: "", kind: "" };
  const clause = hookObservation(company.org, quote);
  if (!clause || isCodeLikeFact(clause)) return "";
  const paragraph = `I saw on ${possessiveName(company.org)} ${hookSourceLabel(backing.url, backing.kind)} that ${clause}. It's why I'm writing.`;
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
 * Paragraph 2 is a plain observation that names its source.
 * Returns null when the card has no usable fact, or when no wording passes the approve gate.
 * The unsubscribe link is added later, by the draft store.
 */
export function cocoLetter(company: Company, _options?: { colour?: boolean }): { subject: string; body: string } | null {
  const { sourcedFact } = letterSpecifics(company);
  if (!sourcedFact || isCodeLikeFact(sourcedFact)) return null;
  const name = usableFirstName(company.buyerName);
  const greeting = name ? `Hi ${name},` : "Hello,";
  const hookParagraph = sourcedHookParagraph(company);
  if (!hookParagraph || isCodeLikeFact(hookParagraph)) return null;
  const letter = renderCocoLetter({ org: company.org, greeting, hookParagraph });
  if (letterPasses(company, letter) && !isCodeLikeFact(letter.body)) return letter;
  return null;
}

const NO_HOOK_GREETING = "Hi {first_name},";
const NO_HOOK_COMPANY = "{company}";
const NO_HOOK_REASON = "{company_reason}";

/** Tags and entities come off. A code-like scrap and the label "other" are not phrases. */
function plainCompanyReason(raw: string) {
  const stripped = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:[a-z]{2,12}|#\d{1,7});/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || isCodeLikeFact(stripped)) return "";
  const cleaned = cleanLetterReason(stripped);
  if (!cleaned || /^other$/i.test(cleaned)) return "";
  if (isCodeLikeFact(cleaned) || draftLeaksInternal(cleaned) || draftMentionsTessAndI(cleaned) || draftHasPrice(cleaned)) return "";
  return cleaned;
}

function sameCleanedPhrase(left: string, right: string) {
  const a = cleanLetterReason(left).toLowerCase();
  const b = cleanLetterReason(right).toLowerCase();
  return Boolean(a && b && a === b);
}

/** The why sentence, the job title, and the hook text are not a company-level phrase. */
function rejectedReasonSource(phrase: string, company: Company) {
  if (sameCleanedPhrase(phrase, company.why ?? "")) return true;
  if (sameCleanedPhrase(phrase, company.buyerTitle ?? "")) return true;
  if (sameCleanedPhrase(phrase, company.hook?.text ?? "")) return true;
  return false;
}

/** "software" becomes "a software company". A phrase that already says company keeps that noun. */
function reasonWithArticle(phrase: string) {
  let noun = phrase.trim();
  const leading = noun.match(/^(?:an|a)\s+/i);
  if (leading) noun = noun.slice(leading[0].length).trim();
  noun = noun.replace(/\s+company$/i, "").trim();
  if (!noun || /^company$/i.test(noun)) return "";
  const article = /^[aeiou]/i.test(noun) ? "an" : "a";
  return `${article} ${noun} company`;
}

function companyReasonPhrase(company: Company, raw: string) {
  const plain = plainCompanyReason(raw);
  if (!plain || rejectedReasonSource(plain, company)) return "";
  return reasonWithArticle(plain);
}

/**
 * Company-level phrase for {company_reason}, including its article.
 * apolloIndustry wins. Otherwise the industry label.
 * Never "other", and never the why, the title, the role, or the hook.
 */
export function noHookCompanyReason(company: Company) {
  const fromApollo = companyReasonPhrase(company, company.apolloIndustry ?? "");
  if (fromApollo) return fromApollo;
  return companyReasonPhrase(company, company.industry ?? "");
}

function usableCompanyName(company: Company) {
  const org = company.org;
  if (!noHookCompanyText(org) || isCodeLikeFact(org)) return "";
  return org;
}

/**
 * The company sentence the no-hook letter actually states.
 * The humanizer still requires that sentence word for word. A place line is not added.
 */
export function noHookLetterReference(company: Company): { sourcedFact: string } {
  const companyName = usableCompanyName(company);
  if (!companyName) return { sourcedFact: "" };
  return {
    sourcedFact: `I came across ${companyName} while looking for teams who might like a few days away from the office.`,
  };
}

/**
 * The reference passed to humanizerCheck.
 * A stored no-hook draft uses the company sentence. So does an unsourced card while the slot is filled.
 * A hooked card is checked against its own hook or signal. An empty slot leaves that check as it is.
 */
export function letterVoiceReference(company: Company, draft?: { noHook?: boolean } | null) {
  if (draft?.noHook === true || (!isSourcedFact(company) && noHookSlotFilled())) return noHookLetterReference(company);
  const specifics = letterSpecifics(company);
  if (!isSourcedFact(company)) return specifics;
  const paragraph = sourcedHookParagraph(company);
  if (!paragraph) return specifics;
  return { hookText: paragraph, signalNote: "", sourcedFact: specifics.sourcedFact };
}

function applyNoHookSlots(body: string, company: Company, reason: string) {
  const companyName = usableCompanyName(company);
  if (!companyName) return "";
  const name = usableFirstName(company.buyerName);
  const greeting = name ? `Hi ${name},` : "Hello,";
  let next = body;
  if (next.startsWith(NO_HOOK_GREETING)) next = greeting + next.slice(NO_HOOK_GREETING.length);
  else if (next.includes("{first_name}")) {
    if (!name) return "";
    next = next.split("{first_name}").join(name);
  }
  if (next.includes(NO_HOOK_REASON)) {
    if (!reason) return "";
    next = next.split(NO_HOOK_REASON).join(reason);
  }
  if (next.includes(NO_HOOK_COMPANY)) next = next.split(NO_HOOK_COMPANY).join(companyName);
  if (next.includes(NO_HOOK_REASON) || next.includes(NO_HOOK_COMPANY) || next.includes("{first_name}")) return "";
  if (isCodeLikeFact(next)) return "";
  return next;
}

/**
 * The no-hook letter, from the approved slot.
 * Returns null while the slot is empty, when the company name is unusable, or when the filled letter fails the same checks as a hooked letter.
 * {company} is the card org. A company reason does not change the letter.
 * The subject is NO_HOOK_SUBJECT. Hooked letters still use cocoLetterSubject.
 */
export function noHookLetter(company: Company): { subject: string; body: string } | null {
  const template = noHookTemplate();
  if (!template || isSourcedFact(company)) return null;
  const companyName = usableCompanyName(company);
  if (!companyName) return null;
  const reason = noHookCompanyReason(company);
  const body = applyNoHookSlots(template, company, reason);
  if (!body) return null;
  const letter = { subject: NO_HOOK_SUBJECT, body };
  if (!letterPasses(company, letter) || isCodeLikeFact(letter.body)) return null;
  return letter;
}
