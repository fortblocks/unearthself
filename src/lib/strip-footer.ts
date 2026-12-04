/**
 * Turns a stored letter back into the letter body.
 * Appended footers (HTML, plain text, either, or both, and repeats) come off.
 * A cut starts at a marker this code emits: the sign-off block or the legal block.
 * A URL, hostname, phone line, or address line is part of the footer only after that marker.
 * A stored close is swapped by normalizeSignOff.
 * "Christopher\nFounding Partner" (with or without a leading "Kind regards,")
 * and "Kind regards,\nChristopher", including a trailing "---" separator, become "Kind regards,\nChris".
 * The opening phrase "I'm Christopher, one of the founders of Unearth Self"
 * becomes "I'm Chris, one of the founders of Unearth Self".
 * "Christopher" anywhere else, including "Christopher Mair" in a sentence, is left as written.
 * Show and send apply both swaps and do not write the stored draft. Running them twice is the same.
 */

import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";

const BUSINESS_LINE_OF = "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited";
const BUSINESS_LINE_BY = "Badlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited";
const BUSINESS_LINE_BY_ONE_WORD = "Badlands Bootcamp is a programme by Unearthself, a trading name of RA Hamilton Limited";
const ADDRESS_LINE = "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada";
const SOLICITATION_LINE = "This is a business solicitation from Unearth Self.";
const RETIRED_LINE = "Sent by Christopher Mair on behalf of Unearth Self, a trading name of RA Hamilton Limited.";
const NOTICE_START = "Don't want these emails?";
const SIGNATORY = "Christopher Mair";
const CARD_LINK = /https:\/\/www\.unearthself\.xyz\/u\/\S+/;

const FOUNDER_CLOSE = /(?:Kind regards,\n)?Christopher\nFounding Partner$/;
/** #111 letters end with this name. A trailing "---" separator from that template is part of the same close. */
const CHRISTOPHER_CLOSE = /Kind regards,\nChristopher(?:\n\n---)?$/;

const STORED_INTRO =
  /I(?:\u2019m|'m| am)[ \u00a0]+Christopher,[ \u00a0]+one[ \u00a0]+of[ \u00a0]+the[ \u00a0]+founders[ \u00a0]+of[ \u00a0]+Unearth[ \u00a0]+Self/g;
const CURRENT_INTRO = "I'm Chris, one of the founders of Unearth Self";

function foldForFooter(body: string) {
  const chars: string[] = [];
  const map: number[] = [];
  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    const entity = /^(?:&#39;|&#x27;|&apos;|&nbsp;)/i.exec(rest);
    if (entity) {
      const token = entity[0].toLowerCase();
      chars.push(token === "&nbsp;" ? " " : "'");
      map.push(index);
      index += entity[0].length;
      continue;
    }
    const char = body[index] ?? "";
    if (char === "\u00a0") {
      chars.push(" ");
      map.push(index);
      index += 1;
      continue;
    }
    if (char === "\u2019" || char === "\u2018") {
      chars.push("'");
      map.push(index);
      index += 1;
      continue;
    }
    chars.push(char);
    map.push(index);
    index += 1;
  }
  return { text: chars.join(""), map };
}

function isPhoneLine(text: string) {
  return text === "Phone: +1 403 823 0506" || text === "+1 (403) 823 0506" || text === "+1 403 823 0506";
}

function isSiteLine(text: string) {
  return (
    text === "unearthself.xyz" ||
    text === "www.unearthself.xyz" ||
    text === "https://unearthself.xyz" ||
    text === "https://www.unearthself.xyz"
  );
}

function isHtmlFooterTail(tail: string) {
  if (!/<br\s*\/?>/i.test(tail)) return false;
  if (!tail.includes(SIGNATORY)) return false;
  return /Unsubscribe here|unsubscribe|823 0506|356 4th Street West|unearthself\.xyz|tel:/i.test(tail);
}

/** A line our footer emits, including a notice that was stored with a folded apostrophe or cut off. */
function isMarkerLine(text: string) {
  if (text === SIGNATORY || text === `${SIGNATORY}, Founding Partner`) return true;
  if (text === RETIRED_LINE || text === BUSINESS_LINE_OF || text === BUSINESS_LINE_BY || text === BUSINESS_LINE_BY_ONE_WORD) return true;
  if (text === SOLICITATION_LINE) return true;
  if (text.startsWith(NOTICE_START)) return true;
  if (/^unsubscribe:\s+https?:\/\//i.test(text)) return true;
  if (/^<a href="[^"]+">unsubscribe<\/a>$/i.test(text)) return true;
  if (CARD_LINK.test(text) && text === text.match(CARD_LINK)?.[0]) return true;
  return isHtmlFooterTail(text);
}

/** URL, hostname, phone, and address lines. They count only once a marker has started the block. */
function isConditionalLine(text: string) {
  if (!text) return true;
  if (text === "Founding Partner") return true;
  if (isPhoneLine(text) || isSiteLine(text) || text === ADDRESS_LINE) return true;
  return /^https:\/\/\S+$/.test(text);
}

function signOffOffset(line: string) {
  const at = line.indexOf(SIGNATORY);
  if (at < 0) return -1;
  const after = line.slice(at + SIGNATORY.length);
  if (after === "") return at;
  if (/^, Founding Partner\b/.test(after) || /^<br\b/i.test(after)) return at;
  return -1;
}

function markerOffset(line: string, nextLine: string) {
  const spots: number[] = [];
  for (const phrase of [NOTICE_START, RETIRED_LINE, BUSINESS_LINE_OF, BUSINESS_LINE_BY, BUSINESS_LINE_BY_ONE_WORD, SOLICITATION_LINE]) {
    const at = line.indexOf(phrase);
    if (at >= 0) spots.push(at);
  }
  const unsub = line.search(/unsubscribe:\s+https?:\/\//i);
  if (unsub >= 0) spots.push(unsub);
  const anchor = line.search(/<a href="[^"]+">unsubscribe<\/a>/i);
  if (anchor >= 0) spots.push(anchor);
  const card = line.search(CARD_LINK);
  if (card >= 0) spots.push(card);
  const nameAt = signOffOffset(line);
  if (nameAt >= 0) {
    const after = line.slice(nameAt + SIGNATORY.length);
    const followedByTitle = nextLine.trim() === "Founding Partner";
    if (after !== "" || followedByTitle || isHtmlFooterTail(line.slice(nameAt))) spots.push(nameAt);
  }
  if (spots.length === 0) return -1;
  return Math.min(...spots);
}

function restIsFooter(lines: string[], lineIndex: number, markerAt: number) {
  const tail = (lines[lineIndex] ?? "").slice(markerAt).trim();
  if (!isMarkerLine(tail)) return false;
  let previous = tail;
  for (let index = lineIndex + 1; index < lines.length; index += 1) {
    const text = (lines[index] ?? "").trim();
    if (isMarkerLine(text)) {
      previous = text;
      continue;
    }
    if (text === "Founding Partner" && previous === SIGNATORY) {
      previous = text;
      continue;
    }
    if (isConditionalLine(text) && (isMarkerLine(previous) || isConditionalLine(previous) || previous === "Founding Partner")) {
      previous = text;
      continue;
    }
    return false;
  }
  return true;
}

function footerCutFolded(text: string, link: string | null) {
  const lines = text.split("\n");
  const starts: number[] = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") starts.push(index + 1);
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const at = markerOffset(line, lines[index + 1] ?? "");
    if (at < 0 || !restIsFooter(lines, index, at)) continue;
    return (starts[index] ?? 0) + at;
  }
  if (link) {
    const trailing = `\n\n${link}`;
    if (text.endsWith(trailing)) return text.length - trailing.length;
    if (text.trim() === link) {
      const at = text.indexOf(link);
      if (at >= 0) return at;
    }
  }
  return -1;
}

function footerCut(body: string, link: string | null) {
  const folded = foldForFooter(body);
  const foldedLink = link ? foldForFooter(link).text : null;
  const at = footerCutFolded(folded.text, foldedLink);
  if (at < 0) return -1;
  return folded.map[at] ?? -1;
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

/** That opening phrase only, including a curly apostrophe, "I am", or a repeated space. "Christopher Mair" does not match. */
export function normalizeIntro(body: string) {
  STORED_INTRO.lastIndex = 0;
  if (!STORED_INTRO.test(body)) return body;
  STORED_INTRO.lastIndex = 0;
  return body.replace(STORED_INTRO, CURRENT_INTRO);
}

/** The letter body, with any appended footer removed. The stored close is left for normalizeSignOff. */
export function stripFooter(body: string, link?: string | null) {
  let next = body.replace(/\r\n/g, "\n");
  for (let pass = 0; pass < 8; pass += 1) {
    const cut = footerCut(next, link ?? null);
    if (cut < 0) break;
    next = next.slice(0, cut).replace(/\n+$/g, "");
  }
  return next;
}

/**
 * A footer line. A URL, hostname, phone, or address counts only when the previous line is already in the footer.
 * Kept so callers can see the same rule the cut uses.
 */
export function isFooterLine(line: string, previous: string) {
  const text = line.trim();
  const prior = previous.trim();
  if (isMarkerLine(text)) return true;
  if (text === "Founding Partner" && prior === SIGNATORY) return true;
  if (!isConditionalLine(text) || text === "Founding Partner") return false;
  return isMarkerLine(prior) || prior === "Founding Partner" || (prior !== "" && isConditionalLine(prior) && prior !== text);
}

/**
 * What a save stores: the footer is gone and the close, including a trailing "---", is current.
 * The opening phrase is left as stored. Show and send swap that phrase without writing.
 */
export function letterForStore(body: string, link?: string | null) {
  return normalizeSignOff(stripFooter(body, link));
}

/** What the desk shows and what send renders. Does not write the stored draft. */
export function shownLetter(body: string, link?: string | null) {
  return normalizeIntro(normalizeSignOff(stripFooter(body, link)));
}
