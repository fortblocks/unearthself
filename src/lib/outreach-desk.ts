/**
 * Desk copy for a lead card. No Node, no KV, no send.
 * The send path imports these helpers. It does not live here.
 */

import { draftLeaksInternal, draftMentionsTessAndI, greetingNameCheck } from "./coco-letter.ts";
import { OLD_OPENER_CHECK, OLD_OPENER_REASON } from "./coco-no-hook.ts";
import { draftHasPrice } from "./lead-copy.ts";
import { hasAccess, type Company } from "./lead-score.ts";
import { stripFooter } from "./strip-footer.ts";

export { isFooterLine, letterForStore, normalizeIntro, normalizeSignOff, shownLetter, stripFooter } from "./strip-footer.ts";

/** The opt-out sentence. The link sits on "Unsubscribe here". The card shows this same line as text. */
export const UNSUBSCRIBE_NOTICE = "Don't want these emails? Unsubscribe here and we won't contact you again.";

/** Previous footer opener. A stored draft can still end with this sentence. */
export const OUTREACH_SENDER_LINE = "Sent by Christopher Mair on behalf of Unearth Self, a trading name of RA Hamilton Limited.";

/** Same sentence. letterWithoutUnsubscribe cuts a stored draft here. */
export const RETIRED_SENDER_LINE = OUTREACH_SENDER_LINE;

export const OUTREACH_SIGNATORY_NAME = "Christopher Mair";
export const OUTREACH_SIGNATORY_TITLE = "Founding Partner";
/** The four-line block prints this. The previous footer said "Phone: +1 403 823 0506", the same number. */
export const OUTREACH_PHONE_LINE = "+1 (403) 823 0506";
/** HTML only. The visible line stays OUTREACH_PHONE_LINE. */
export const OUTREACH_PHONE_TEL = "tel:+14038230506";

/** Hostname shown as the link text. Plain text uses the same hostname, not the https URL. */
export const OUTREACH_FOOTER_SITE_LABEL = "unearthself.xyz";
export const OUTREACH_FOOTER_SITE_URL = "https://unearthself.xyz";

/** The postal address already printed in the email, without the site or mailbox that used to share the line. */
export const OUTREACH_EMAIL_ADDRESS = "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada";

/** Sits after the address and directly above the unsubscribe line. It is not part of the signature block. */
export const OUTREACH_SOLICITATION_LINE = "This is a business solicitation from Unearth Self.";

/**
 * Choice A. One line replaces the programme line and the RA Hamilton trading-name line.
 * Choice B does not include it.
 */
export const BADLANDS_BUSINESS_LINE = "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited";

export type BadlandsFooterChoice = "A" | "B";

/**
 * Choice A. The business line is in the footer, and the from address stays chris@badlandsbootcamp.com.
 * Choice B is not selected.
 */
export const BADLANDS_FOOTER_CHOICE: BadlandsFooterChoice = "A";

/** Named result when sending is off. A send stops and stores nothing. */
export const SEND_DISABLED = "send-disabled" as const;

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&#39;";
  });
}

/**
 * The lines of the footer, without the unsubscribe URL.
 * `site` is the HTML anchor or the plain hostname. Choice A inserts the business line under the site.
 */
function outreachFooterLines(site: string, choice: BadlandsFooterChoice): string[] {
  const lines = [OUTREACH_SIGNATORY_NAME, OUTREACH_SIGNATORY_TITLE, OUTREACH_PHONE_LINE, site];
  if (choice === "A") lines.push(BADLANDS_BUSINESS_LINE);
  lines.push(OUTREACH_EMAIL_ADDRESS, OUTREACH_SOLICITATION_LINE, UNSUBSCRIBE_NOTICE);
  return lines;
}

/** Plain-text lines. The site line is the hostname. The unsubscribe URL is appended by unsubscribePlain. */
export function outreachFooterPlainLines(choice: BadlandsFooterChoice = BADLANDS_FOOTER_CHOICE): string[] {
  return outreachFooterLines(OUTREACH_FOOTER_SITE_LABEL, choice);
}

export function footerSiteHtml() {
  return `<a href="${escapeHtml(OUTREACH_FOOTER_SITE_URL)}">${escapeHtml(OUTREACH_FOOTER_SITE_LABEL)}</a>`;
}

export function footerPhoneHtml() {
  return `<a href="${OUTREACH_PHONE_TEL}">${escapeHtml(OUTREACH_PHONE_LINE)}</a>`;
}

function unsubscribeNoticeHtml(link: string) {
  return `Don't want these emails? <a href="${escapeHtml(link)}">Unsubscribe here</a> and we won't contact you again.`;
}

/** HTML footer. The phone, the site, and "Unsubscribe here" are links. Choice A puts the business line under the site. */
export function unsubscribeHtml(link: string, choice: BadlandsFooterChoice = BADLANDS_FOOTER_CHOICE) {
  return outreachFooterLines(footerSiteHtml(), choice)
    .map((line) => {
      if (line === OUTREACH_PHONE_LINE) return footerPhoneHtml();
      if (line === UNSUBSCRIBE_NOTICE) return unsubscribeNoticeHtml(link);
      return line;
    })
    .join("<br>");
}

/** Plain-text footer. The site line is the hostname. The unsubscribe URL is the last line. */
export function unsubscribePlain(link: string, choice: BadlandsFooterChoice = BADLANDS_FOOTER_CHOICE) {
  return `${outreachFooterPlainLines(choice).join("\n")}\n${link}`;
}

/** Desk line for SEND_DISABLED. The letter is not stored, so the line does not say the wording was approved. */
export function sendingOffDeskLine(error: string): string | null {
  if (error !== SEND_DISABLED) return null;
  return "Sending is off. Nothing was sent.";
}

/**
 * The read-only card preview. The words are the plain-text footer Send appends.
 * A card link is included when the desk has one.
 */
export function outreachFooterPreview(link?: string | null): string {
  const footer = link ? unsubscribePlain(link) : outreachFooterPlainLines(BADLANDS_FOOTER_CHOICE).join("\n");
  return `Email footer (added automatically):\n${footer}`;
}

export function unsubscribeBlock(link: string) {
  return `${unsubscribeHtml(link)}\n${unsubscribePlain(link)}`;
}

/**
 * Does not append a footer. The letter is stored as the body, and Send adds the footer.
 * The return shape stays so older callers keep compiling.
 */
export function ensureUnsubscribeLink(body: string, _link: string): { body: string; appended: boolean } {
  return { body: stripFooter(body), appended: false };
}

/** The letter without an appended footer. The close is normalized with the same rules as Send. */
export function letterWithoutUnsubscribe(body: string, _link: string | null) {
  return stripFooter(body);
}

export function draftEditWarnings(subject: string, body: string) {
  const warnings: string[] = [];
  if (draftMentionsTessAndI(subject) || draftMentionsTessAndI(body)) warnings.push('This copy says "Tess and I".');
  if (subject.includes("\u2014") || body.includes("\u2014")) warnings.push("This copy has an em dash.");
  if (draftHasPrice(subject) || draftHasPrice(body)) warnings.push("This copy has a price.");
  return warnings;
}

/** Hard reject for a draft write. The check code is what the card stores. */
export function draftRejectionCheck(subject: string, body: string, org?: string): string | null {
  if (draftLeaksInternal(subject, org) || draftLeaksInternal(body, org)) return "internal-text";
  if (draftMentionsTessAndI(subject) || draftMentionsTessAndI(body)) return "tess-and-i";
  if (greetingNameCheck(subject) || greetingNameCheck(body)) return "greeting-name";
  if (subject.includes("\u2014") || body.includes("\u2014")) return "em-dash";
  if (draftHasPrice(subject) || draftHasPrice(body)) return "price";
  return null;
}

/** Plain reason for a failed, errored, or rejected draft. The raw check code is not the sentence. */
export function draftRejectionReason(check: string) {
  const known: Record<string, string> = {
    "internal-text": "The draft has internal notes or an unfilled slot.",
    "tess-and-i": 'The draft says "Tess and I".',
    "greeting-name": "The greeting name is initials, one or two letters, or all capitals.",
    "em-dash": "The draft has an em dash.",
    price: "The draft has a price.",
    "body-too-long": "The draft is too long.",
    "subject-too-long": "The subject is too long.",
    "subject-multiline": "The subject runs over more than one line.",
    "no-unsubscribe": "The unsubscribe link is not available.",
    "draft-error": "The draft failed before it could be saved.",
    "no-hook-template-drift": "no-hook template drift",
    [OLD_OPENER_CHECK]: OLD_OPENER_REASON,
    humanizer: "The Copy Humanizer did not pass.",
    rejected: "The draft was rejected.",
  };
  if (known[check]) return known[check];
  if (/^[A-Za-z0-9_-]{1,40}$/.test(check)) return `The draft was rejected (${check}).`;
  return "The draft was rejected.";
}

const BLOCK_COPY: Record<string, string> = {
  "contact-ready": "This card is not contact-ready.",
  "already-sent": "The first email has already gone out.",
  pipeline: "This card is already in a pipeline.",
  "do-not-contact": "This contact is on the do-not-contact list.",
  "no-unsolicited": "The card is flagged no unsolicited email.",
  stale: "The contact is flagged stale.",
  "apollo-unverified": "The Apollo email is not verified.",
  "email-mx": "The email domain has no mail server.",
  "email-blank": "There is no email address.",
  "bounced-email": "Mail to this address bounced.",
  "no-unsubscribe-link": "The unsubscribe link is not available.",
  "country-unconfirmed": "The country is blank, unknown, or not Canada or the United States.",
};

export function cocoBlockCopy(rule: string) {
  return BLOCK_COPY[rule] ?? rule;
}

/** Block copy that means the card cannot be emailed. Do-not-contact and a bounce are only known after the outreach join. */
export const SEND_IMPOSSIBLE_COPY = [
  "do-not-contact",
  "no-unsolicited",
  "stale",
  "apollo-unverified",
  "email-mx",
  "email-blank",
  "bounced-email",
].map((rule) => BLOCK_COPY[rule] ?? rule);

const CARD_SEND_BLOCKS = ["No unsolicited email", "Stale", "Apollo email not verified"];

/** Named person, verified or published email, source URL, not stopped, and no send block. Score band is not a gate. */
export function emailableLead(company: Company, blocked: readonly string[] = []) {
  if (company.status === "stopped") return false;
  if (!hasAccess(company)) return false;
  if (company.emailMx === false) return false;
  if (company.cardFlags?.some((flag) => CARD_SEND_BLOCKS.includes(flag))) return false;
  return !blocked.some((line) => SEND_IMPOSSIBLE_COPY.includes(line));
}
