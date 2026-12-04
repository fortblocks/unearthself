/**
 * Turns a stored letter back into the letter body.
 * Appended footers (HTML, plain text, either, or both, and repeats) come off.
 * A stored close is swapped by normalizeSignOff.
 * "Christopher\nFounding Partner" (with or without a leading "Kind regards,")
 * and "Kind regards,\nChristopher", including a trailing "---" separator, become "Kind regards,\nChris".
 * The opening phrase "I'm Christopher, one of the founders of Unearth Self"
 * becomes "I'm Chris, one of the founders of Unearth Self".
 * "Christopher" anywhere else, including "Christopher Mair", is left as written.
 * Show and send apply both swaps and do not write the stored draft. Running them twice is the same.
 */

import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";

const BUSINESS_LINE_OF = "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited";
const BUSINESS_LINE_BY = "Badlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited";
const ADDRESS_LINE = "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada";
const SOLICITATION_LINE = "This is a business solicitation from Unearth Self.";
const NOTICE_LINE = "Don't want these emails? Unsubscribe here and we won't contact you again.";
const RETIRED_LINE = "Sent by Christopher Mair on behalf of Unearth Self, a trading name of RA Hamilton Limited.";

const FOUNDER_CLOSE = /(?:Kind regards,\n)?Christopher\nFounding Partner$/;
/** #111 letters end with this name. A trailing "---" separator from that template is part of the same close. */
const CHRISTOPHER_CLOSE = /Kind regards,\nChristopher(?:\n\n---)?$/;

function isHtmlFooterLine(line: string) {
  if (!/<br\s*\/?>/i.test(line)) return false;
  if (!/Christopher Mair/.test(line)) return false;
  return /Unsubscribe here|unsubscribe|823 0506|356 4th Street West|unearthself\.xyz|tel:/i.test(line);
}

export function isFooterLine(line: string, previous: string) {
  const text = line.trim();
  if (!text) return true;
  if (/^https:\/\/\S+$/.test(text)) return true;
  if (text === "Founding Partner") return previous.trim() === "Christopher Mair";
  if (text === "Christopher Mair" || text === "Christopher Mair, Founding Partner") return true;
  if (text === "Phone: +1 403 823 0506" || text === "+1 (403) 823 0506" || text === "+1 403 823 0506") return true;
  if (text === "unearthself.xyz" || text === "https://unearthself.xyz" || text === "www.unearthself.xyz") return true;
  if (text === BUSINESS_LINE_OF || text === BUSINESS_LINE_BY || text === ADDRESS_LINE || text === SOLICITATION_LINE || text === NOTICE_LINE) return true;
  if (text === RETIRED_LINE) return true;
  if (/^Don't want these emails\?/.test(text) && /unsubscribe/i.test(text)) return true;
  if (/^unsubscribe:\s+https?:\/\//i.test(text)) return true;
  if (/^<a href="[^"]+">unsubscribe<\/a>$/i.test(text)) return true;
  return isHtmlFooterLine(text);
}

function isFooterSuffix(suffix: string, previous: string) {
  if (!suffix.trim()) return false;
  const lines = suffix.split("\n");
  let prior = previous;
  for (const line of lines) {
    if (!isFooterLine(line, prior)) return false;
    prior = line;
  }
  return /Unsubscribe here|356 4th Street West|823 0506|unearthself\.xyz|RA Hamilton|tel:|unsubscribe/i.test(suffix);
}

function footerCut(body: string) {
  const starts = [0];
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] === "\n") starts.push(index + 1);
  }
  for (const at of starts) {
    const before = body.slice(0, at);
    const previous = before.slice(before.lastIndexOf("\n") + 1);
    if (isFooterSuffix(body.slice(at), previous)) return at;
  }
  return -1;
}

/**
 * The stored close, and only the close.
 * A letter that already ends with the current close is returned unchanged, including its trailing newlines.
 */
export function normalizeSignOff(body: string) {
  const trimmed = body.replace(/\n+$/g, "");
  if (FOUNDER_CLOSE.test(trimmed)) return trimmed.replace(FOUNDER_CLOSE, LETTER_SIGN_OFF);
  if (CHRISTOPHER_CLOSE.test(trimmed)) return trimmed.replace(CHRISTOPHER_CLOSE, LETTER_SIGN_OFF);
  return body;
}

const STORED_INTRO = "I'm Christopher, one of the founders of Unearth Self";
const CURRENT_INTRO = "I'm Chris, one of the founders of Unearth Self";

/** That opening phrase only. "Christopher Mair" does not contain it, so the footer name stays. */
export function normalizeIntro(body: string) {
  if (!body.includes(STORED_INTRO)) return body;
  return body.split(STORED_INTRO).join(CURRENT_INTRO);
}

/** The letter body, with any appended footer removed. The stored close is left for normalizeSignOff. */
export function stripFooter(body: string) {
  let next = body.replace(/\r\n/g, "\n");
  for (let pass = 0; pass < 8; pass += 1) {
    const cut = footerCut(next);
    if (cut < 0) break;
    next = next.slice(0, cut).replace(/\n+$/g, "");
  }
  return next;
}

/**
 * What a save stores: the footer is gone and the close, including a trailing "---", is current.
 * The opening phrase is left as stored. Show and send swap that phrase without writing.
 */
export function letterForStore(body: string) {
  return normalizeSignOff(stripFooter(body));
}

/** What show and send render. Does not write the stored draft. */
export function shownLetter(body: string) {
  return normalizeIntro(normalizeSignOff(stripFooter(body)));
}
