import { LETTER_SIGN_OFF, NO_HOOK_SUBJECT, noHookSlotFilled, noHookTemplate } from "./coco-no-hook.ts";
import { draftHasPrice, letterForWordCount, wordCount } from "./lead-copy.ts";
import { normalizeDomain, type Company } from "./lead-score.ts";

/** Chris's approved opener. A letter uses this, never "Tess and I". */
export const COCO_INTRO =
  "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.";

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

/**
 * One line a signal or a composed fact can use.
 * A quoted hook does not pass through here. Its words stay as sourced.
 * Em dashes become commas so a signal still passes the house rule.
 */
export function cleanLetterReason(text: string) {
  return text.replace(/\u2014/g, ",").replace(/\s+/g, " ").trim().replace(/[.!?]+$/g, "");
}

/** An em dash in Chris's own sentences. One inside quote marks is the source's punctuation. */
export function emDashOutsideQuotes(text: string) {
  const prose = text.replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ");
  return prose.includes("\u2014");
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
 * A hook in paragraph 2 is attributed to its source. A signal note stays a sourced fact.
 * A short bridge follows when the fact does not already close the letter.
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

${LETTER_SIGN_OFF}`;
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

function descriptionQuote(company: Company) {
  const snippets = [
    ...(company.profileHits ?? []).map((hit) => hit.snippet ?? ""),
    ...(company.facts ?? []).map((fact) => fact.snippet),
  ];
  for (const snippet of snippets) {
    const quote = usableQuote(snippet, company);
    if (quote && !isWebsiteLine(quote, company.org)) return quote;
  }
  return "";
}

/** Colour for a letter that already has a sourced fact. Never a source on its own. */
function letterColour(company: Company, sourced: string) {
  if (!sourced) return "";
  const quote = descriptionQuote(company);
  if (!quote || isCodeLikeFact(quote) || isWebsiteLine(quote, company.org)) return "";
  const fact = sourced.toLowerCase();
  const tint = quote.toLowerCase();
  if (fact.includes(tint) || tint.includes(fact)) return "";
  const composed = composedFact(company).toLowerCase();
  if (composed && tint === composed) return "";
  return quote;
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
 * The close says "It sounds like". It never says "That tells me".
 */
export function companyBridge(company: Company, quoted: string) {
  if (alreadyBridged(quoted)) return "";
  if (/\b(living wage|b corporation|b corp)\b/i.test(quoted)) {
    return "It sounds like staff welfare matters to you. It matters to us too, and it's why I'm writing.";
  }
  const named = quoted.match(/\b(offsite|sustainability|hiring|leadership)\b/i);
  if (named?.[1]) {
    return `It sounds like ${named[1].toLowerCase()} matters to you. It matters to us too, and it's why I'm writing.`;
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

/**
 * Hostname of a source page, without a leading www.
 * Same host comparison as domainOnSource: the company domain, or a subdomain of it.
 */
function bareHostname(sourceUrl: string) {
  try {
    const host = new URL(sourceUrl).hostname.replace(/\.$/, "").toLowerCase();
    if (!host) return "";
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function sourceHostIsCompany(sourceUrl: string, domain: string) {
  const host = bareHostname(sourceUrl);
  const company = normalizeDomain(domain);
  if (!host || !company) return false;
  return host === company || host.endsWith(`.${company}`);
}

/**
 * Lead-in for a verified hook. The card has no field that says a staff member wrote a post,
 * so the line names the page. No usable host means no attribution.
 */
function hookLeadIn(company: Company) {
  const sourceUrl = company.hook?.sourceUrl?.trim() ?? "";
  const host = bareHostname(sourceUrl);
  if (!host) return "";
  if (sourceHostIsCompany(sourceUrl, company.domain)) return "I read this on your website:";
  return `I read this on ${host}:`;
}

/** Straight quotes. The words inside are the hook as sourced. A missing sentence stop follows the close quote. */
function attributedHook(leadIn: string, exact: string) {
  const line = `${leadIn} "${exact}"`;
  if (/[.!?]"$/.test(line)) return line;
  return `${line}.`;
}

function withColourAndBridge(spoken: string, tintAgainst: string, bridge: string, colour: string) {
  if (!spoken || isCodeLikeFact(spoken)) return "";
  const tint = colour.trim() ? letterParagraph(colour) : "";
  const lead = tint && !tintAgainst.toLowerCase().includes(tint.toLowerCase()) ? `${spoken} ${tint}` : spoken;
  if (isCodeLikeFact(lead)) return "";
  const extra = bridge.trim();
  if (!extra || isCodeLikeFact(extra) || alreadyBridged(lead)) return lead;
  const paragraph = `${lead} ${extra}`;
  return isCodeLikeFact(paragraph) ? "" : paragraph;
}

function paragraphWithBridge(quoted: string, bridge: string, colour = "", leadIn = "") {
  if (leadIn) {
    const exact = quoted.trim();
    if (!exact || isCodeLikeFact(exact)) return "";
    return withColourAndBridge(attributedHook(leadIn, exact), exact, bridge, colour);
  }
  if (isCodeLikeFact(quoted)) return "";
  const fact = letterParagraph(quoted);
  if (!fact || isCodeLikeFact(fact)) return "";
  return withColourAndBridge(fact, fact, bridge, colour);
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
 * A hook with a page host is quoted: I read this on your website, or I read this on {host}.
 * A hook with no usable source URL is skipped. A signal note, then a composed fact, fills that spot.
 * A signal note stays a sourced fact, then a bridge built from that fact.
 * A scraped description may follow that fact as colour. It is not a source.
 * Returns null when the card has no usable fact, or when no wording passes the approve gate.
 * The unsubscribe link is added later, by the draft store.
 */
export function cocoLetter(company: Company, options?: { colour?: boolean }): { subject: string; body: string } | null {
  const { hookText, signalNote } = letterSpecifics(company);
  const leadIn = hookText ? hookLeadIn(company) : "";
  const exactHook = leadIn ? (company.hook?.text?.trim() ?? "") : "";
  const fact = exactHook || signalNote || composedFact(company);
  if (!fact || isCodeLikeFact(fact)) return null;
  const name = usableFirstName(company.buyerName);
  const greeting = name ? `Hi ${name},` : "Hello,";
  const colourSource = exactHook ? hookText : signalNote;
  const colour = options?.colour === false || !colourSource ? "" : letterColour(company, colourSource);
  const bridges = [companyBridge(company, fact), "It matters to us too, and it's why I'm writing.", ""];
  const tints = colour ? [colour, ""] : [""];
  for (const tint of tints) {
    for (const bridge of bridges) {
      const hookParagraph = paragraphWithBridge(fact, bridge, tint, exactHook ? leadIn : "");
      if (!hookParagraph || isCodeLikeFact(hookParagraph)) continue;
      const letter = renderCocoLetter({ org: company.org, greeting, hookParagraph });
      if (letterPasses(company, letter) && !isCodeLikeFact(letter.body)) return letter;
    }
  }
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
  return letterSpecifics(company);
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
