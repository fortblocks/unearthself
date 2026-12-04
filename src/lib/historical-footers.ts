/**
 * Exact footer texts main stored on a draft, before this branch stopped appending at save.
 * Each one is the block ensureUnsubscribeLink wrote (HTML, plain, and HTML plus a newline plus plain),
 * plus the "---" close when that separator was stored immediately above the block.
 * The current four-line footer is not rebuilt here. footer-scan adds it from the live constants.
 * Wording constants in outreach-desk.ts are not changed.
 */

import {
  BADLANDS_BUSINESS_LINE,
  OUTREACH_EMAIL_ADDRESS,
  OUTREACH_SENDER_LINE,
  OUTREACH_SOLICITATION_LINE,
  UNSUBSCRIBE_NOTICE,
  escapeHtml,
} from "./outreach-desk.ts";

const PHONE_BARE = "+1 403 823 0506";
const PHONE_LABEL = "Phone: +1 403 823 0506";
const SIGNATORY_LINE = "Christopher Mair, Founding Partner";
const SIGNATORY_NAME = "Christopher Mair";
const SIGNATORY_TITLE = "Founding Partner";
const SITE_LABEL = "unearthself.xyz";
const SITE_APEX = "https://unearthself.xyz";
const SITE_WWW = "https://www.unearthself.xyz";
const PROGRAMME = "Badlands Bootcamp is an Unearth Self programme.";
const BY_UNEARTHSELF = "Badlands Bootcamp is a programme by Unearthself, a trading name of RA Hamilton Limited";
const BY_SPACE = "Badlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited";
const CONTACT_LINE =
  "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada \u00b7 www.unearthself.xyz \u00b7 chris@badlandsbootcamp.com";

/** The shapes a stored draft can still hold. Choice B is the same block without the business line. */
export const HISTORICAL_FOOTER_FORMATS = [
  {
    id: "main-www-blank",
    detail:
      "Main and #111. One line 'Christopher Mair, Founding Partner', phone '+1 403 823 0506' (tel link in HTML), site text unearthself.xyz with href https://www.unearthself.xyz, a blank line, then 'programme of'.",
  },
  {
    id: "apex-of",
    detail:
      "After 'programme of', before the blank line and the www href. One-line signatory, bare phone, apex site link, no blank line.",
  },
  {
    id: "apex-by-space",
    detail:
      "Same lines as apex-of, with 'Badlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited'.",
  },
  {
    id: "phone-label",
    detail:
      "Four lines: Christopher Mair, Founding Partner, 'Phone: +1 403 823 0506', and plain https://unearthself.xyz. Business line 'programme by Unearthself'. The phone is not a tel link.",
  },
  {
    id: "phone-by-space-sender",
    detail:
      "650af14. The sender line, then Christopher Mair, Founding Partner, 'Phone: +1 403 823 0506', plain https://unearthself.xyz, and 'programme by Unearth Self'. HTML joins with <br>. The site and the notice are anchors.",
  },
  {
    id: "phone-by-space",
    detail:
      "b8fd13a, c77ab33, e478491, a63ac9b, and a6f0702. The same Phone: footer without the sender line. HTML joins with <br>. The site and the notice are anchors.",
  },
  {
    id: "sender-contact",
    detail:
      "Sender line, 'Badlands Bootcamp is an Unearth Self programme.', then the address, www, and mailbox on one middot line. Only the notice is a link.",
  },
  {
    id: "notice-here",
    detail:
      "The notice anchor plus the plain line 'Don't want these emails? Unsubscribe here: <url> and we won't contact you again.' Raw <a href> in the stored text.",
  },
  {
    id: "bare-anchor",
    detail: "The first stored unsubscribe: HTML <a href>unsubscribe</a> and plain 'unsubscribe: <url>'.",
  },
] as const;

export type HistoricalFooter = { id: string; text: string };

function noticeHtml(link: string) {
  return `Don't want these emails? <a href="${escapeHtml(link)}">Unsubscribe here</a> and we won't contact you again.`;
}

function phoneHtml(phone: string) {
  return `<a href="tel:+14038230506">${escapeHtml(phone)}</a>`;
}

function siteHtml(url: string, label = SITE_LABEL) {
  return `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
}

function pushPair(
  out: HistoricalFooter[],
  id: string,
  plainLines: string[],
  htmlLines: string[],
  link: string,
) {
  const plain = `${plainLines.join("\n")}\n${link}`;
  const html = htmlLines.join("<br>");
  const block = `${html}\n${plain}`;
  out.push({ id: `${id}-block`, text: block });
  out.push({ id: `${id}-html`, text: html });
  out.push({ id: `${id}-plain`, text: plain });
  out.push({ id: `${id}-block-after-rule`, text: `---\n\n${block}` });
}

function compliance(business: string | null, blank: boolean) {
  const lines: string[] = [];
  if (blank) lines.push("");
  if (business) lines.push(business);
  lines.push(OUTREACH_EMAIL_ADDRESS, OUTREACH_SOLICITATION_LINE, UNSUBSCRIBE_NOTICE);
  return lines;
}

function lineFooter(
  out: HistoricalFooter[],
  id: string,
  head: string[],
  htmlHead: string[],
  sitePlain: string,
  siteAnchor: string,
  business: string | null,
  blank: boolean,
  link: string,
) {
  const tail = compliance(business, blank);
  const plainLines = [...head, sitePlain, ...tail];
  const htmlLines = [...htmlHead, siteAnchor, ...tail.map((line) => (line === UNSUBSCRIBE_NOTICE ? noticeHtml(link) : line))];
  pushPair(out, id, plainLines, htmlLines, link);
}

/**
 * Every footer string main's ensureUnsubscribeLink could store for this card's link.
 * Longest-first matching lives in the scan. Choice A is what production stored. Choice B is included
 * because the same builders could emit it.
 */
export function historicalFooters(link: string): HistoricalFooter[] {
  const out: HistoricalFooter[] = [];
  const bareHead = [SIGNATORY_LINE, PHONE_BARE];
  const bareHtmlHead = [SIGNATORY_LINE, phoneHtml(PHONE_BARE)];
  const labelHead = [SIGNATORY_NAME, SIGNATORY_TITLE, PHONE_LABEL];

  for (const business of [BADLANDS_BUSINESS_LINE, null]) {
    const suffix = business ? "a" : "b";
    lineFooter(out, `main-www-blank-${suffix}`, bareHead, bareHtmlHead, SITE_LABEL, siteHtml(SITE_WWW), business, true, link);
    lineFooter(out, `apex-of-${suffix}`, bareHead, bareHead, SITE_LABEL, siteHtml(SITE_APEX), business, false, link);
    lineFooter(
      out,
      `apex-by-space-${suffix}`,
      bareHead,
      bareHead,
      SITE_LABEL,
      siteHtml(SITE_APEX),
      business ? BY_SPACE : null,
      false,
      link,
    );
    lineFooter(
      out,
      `phone-label-${suffix}`,
      labelHead,
      labelHead,
      SITE_APEX,
      siteHtml(SITE_APEX),
      business ? BY_UNEARTHSELF : null,
      false,
      link,
    );
  }

  for (const sender of [true, false]) {
    for (const business of [BY_SPACE, null]) {
      const id = `phone-by-space${sender ? "-sender" : ""}-${business ? "a" : "b"}`;
      const head = [...(sender ? [OUTREACH_SENDER_LINE] : []), SIGNATORY_NAME, SIGNATORY_TITLE, PHONE_LABEL];
      lineFooter(out, id, head, head, SITE_APEX, siteHtml(SITE_APEX), business, false, link);
    }
  }

  for (const business of [PROGRAMME, null]) {
    const suffix = business ? "a" : "b";
    const plain = [OUTREACH_SENDER_LINE, ...(business ? [business] : []), CONTACT_LINE, OUTREACH_SOLICITATION_LINE, UNSUBSCRIBE_NOTICE];
    const html = plain.map((line) => (line === UNSUBSCRIBE_NOTICE ? noticeHtml(link) : line));
    pushPair(out, `sender-contact-${suffix}`, plain, html, link);
  }

  const hereHtml = noticeHtml(link);
  const herePlain = `Don't want these emails? Unsubscribe here: ${link} and we won't contact you again.`;
  out.push({ id: "notice-here-block", text: `${hereHtml}\n${herePlain}` });
  out.push({ id: "notice-here-html", text: hereHtml });
  out.push({ id: "notice-here-plain", text: herePlain });
  out.push({ id: "notice-here-block-after-rule", text: `---\n\n${hereHtml}\n${herePlain}` });

  const bareHtml = `<a href="${escapeHtml(link)}">unsubscribe</a>`;
  const barePlain = `unsubscribe: ${link}`;
  out.push({ id: "bare-anchor-block", text: `${bareHtml}\n${barePlain}` });
  out.push({ id: "bare-anchor-html", text: bareHtml });
  out.push({ id: "bare-anchor-plain", text: barePlain });
  out.push({ id: "bare-anchor-block-after-rule", text: `---\n\n${bareHtml}\n${barePlain}` });
  return out;
}

/**
 * The block ensureUnsubscribeLink stored at each commit QA named.
 * 650af14 opens with the sender line. The other five share the Phone: footer without it.
 */
export const COMMIT_STORED_FOOTERS = [
  { sha: "650af14", id: "phone-by-space-sender-a-block" },
  { sha: "b8fd13a", id: "phone-by-space-a-block" },
  { sha: "c77ab33", id: "phone-by-space-a-block" },
  { sha: "e478491", id: "phone-by-space-a-block" },
  { sha: "a63ac9b", id: "phone-by-space-a-block" },
  { sha: "a6f0702", id: "phone-by-space-a-block" },
] as const;

export function commitStoredFooter(sha: string, link: string) {
  const row = COMMIT_STORED_FOOTERS.find((item) => item.sha === sha);
  if (!row) throw new Error(`No stored footer for ${sha}`);
  const found = historicalFooters(link).find((item) => item.id === row.id);
  if (!found) throw new Error(`Missing footer ${row.id}`);
  return found.text;
}

/** The block main appends today: HTML, a newline, then the plain footer. Choice A, with the blank line and the www link. */
export function mainStoredFooterBlock(link: string) {
  const found = historicalFooters(link).find((item) => item.id === "main-www-blank-a-block");
  if (!found) throw new Error("main footer block is missing");
  return found.text;
}
