/**
 * Turns a stored letter back into the letter body.
 * Appended footers (HTML, plain text, either, or both, and repeats) come off.
 * Matching trims space, tab, and NBSP from each line, then folds entities.
 * A cut starts at a marker this code emits and walks back over the signature lines above it.
 * A URL, hostname, phone line, or address line is part of the footer only after that marker,
 * or as the full phone, host, address run when a blank line sits above it and the line above that does not end in ":".
 * A marker inside a sentence stays, unless it is glued on with no space, or the notice carries "Unsubscribe here".
 * A stored close is swapped by normalizeSignOff, after trailing whitespace on that close is ignored.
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
const TITLE = "Founding Partner";
const CARD_LINK = /https:\/\/www\.unearthself\.xyz\/u\/\S+/;
const PREFIX_MIN = 12;
const PHONES = ["Phone: +1 403 823 0506", "+1 (403) 823 0506", "+1 403 823 0506"];
const SITES = ["unearthself.xyz", "www.unearthself.xyz", "https://unearthself.xyz", "https://www.unearthself.xyz"];
const BUSINESS_LINES = [BUSINESS_LINE_OF, BUSINESS_LINE_BY, BUSINESS_LINE_BY_ONE_WORD];

const FOUNDER_CLOSE = /(?:Kind regards,[ \t\u00a0]*\n)?Christopher[ \t\u00a0]*\nFounding Partner[ \t\u00a0]*(?:[ \t\u00a0]*\n)*$/;
/** #111 letters end with this name. A trailing "---" separator from that template is part of the same close. */
const CHRISTOPHER_CLOSE = /Kind regards,[ \t\u00a0]*\nChristopher[ \t\u00a0]*(?:[ \t\u00a0]*\n[ \t\u00a0]*\n[ \t\u00a0]*---[ \t\u00a0]*)?(?:[ \t\u00a0]*\n)*$/;

const STORED_INTRO =
  /I(?:\u2019m|'m| am)[ \u00a0]+Christopher,[ \u00a0]+one[ \u00a0]+of[ \u00a0]+the[ \u00a0]+founders[ \u00a0]+of[ \u00a0]+Unearth[ \u00a0]+Self/g;
const CURRENT_INTRO = "I'm Chris, one of the founders of Unearth Self";

function foldForFooter(body: string) {
  const chars: string[] = [];
  const map: number[] = [];
  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    const entity = /^(?:&#8217;|&#39;|&#x27;|&#x2019;|&apos;|&rsquo;|&nbsp;|&#160;|&#xa0;|&amp;|&#38;|&#x26;)/i.exec(rest);
    if (entity) {
      const token = entity[0].toLowerCase();
      const folded = token === "&nbsp;" || token === "&#160;" || token === "&#xa0;" ? " " : token === "&amp;" || token === "&#38;" || token === "&#x26;" ? "&" : "'";
      chars.push(folded);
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

function trimEdges(line: string) {
  let from = 0;
  let to = line.length;
  while (from < to && /[ \t\u00a0]/.test(line[from] ?? "")) from += 1;
  while (to > from && /[ \t\u00a0]/.test(line[to - 1] ?? "")) to -= 1;
  return { from, to, text: line.slice(from, to) };
}

function isPhoneLine(text: string) {
  return PHONES.includes(text);
}

function isSiteLine(text: string) {
  return SITES.includes(text);
}

function isNameOrTitle(text: string) {
  return text === SIGNATORY || text === TITLE || text === `${SIGNATORY}, ${TITLE}`;
}

function isSignatureLine(text: string) {
  return isNameOrTitle(text) || isPhoneLine(text) || isSiteLine(text) || text === ADDRESS_LINE;
}

function isPrefixLine(text: string, full: string) {
  return text.length >= PREFIX_MIN && text.length < full.length && full.startsWith(text);
}

function isHtmlFooterTail(tail: string) {
  if (!/<br\s*\/?>/i.test(tail)) return false;
  if (!tail.includes(SIGNATORY)) return false;
  return /Unsubscribe here|unsubscribe|823 0506|356 4th Street West|unearthself\.xyz|tel:/i.test(tail);
}

function consumeToken(text: string) {
  let index = 0;
  while (index < text.length && /[ \t]/.test(text[index] ?? "")) index += 1;
  if (text[index] === ",") {
    index += 1;
    while (index < text.length && /[ \t]/.test(text[index] ?? "")) index += 1;
  }
  const rest = text.slice(index);
  if (!rest) return index;
  const br = /^<br\s*\/?>/i.exec(rest);
  if (br) return index + br[0].length;
  const anchor = /^<a href="[^"]*">([\s\S]*?)<\/a>/i.exec(rest);
  if (anchor) {
    const inner = (anchor[1] ?? "").trim();
    if (isPhoneLine(inner) || isSiteLine(inner) || inner.toLowerCase() === "unsubscribe" || inner === "Unsubscribe here") {
      return index + anchor[0].length;
    }
  }
  for (const phrase of [RETIRED_LINE, ...BUSINESS_LINES, SOLICITATION_LINE, `${SIGNATORY}, ${TITLE}`]) {
    if (rest.startsWith(phrase)) return index + phrase.length;
  }
  if (rest.startsWith(NOTICE_START) || isPrefixLine(rest, NOTICE_START) || isPrefixLine(rest, SOLICITATION_LINE)) return text.length;
  if (rest.startsWith(SIGNATORY)) {
    const after = rest.slice(SIGNATORY.length);
    if (after === "" || /^, Founding Partner\b/.test(after) || /^ Founding Partner\b/.test(after) || /^<br\b/i.test(after)) {
      return index + SIGNATORY.length;
    }
    return 0;
  }
  if (rest.startsWith(TITLE)) return index + TITLE.length;
  for (const phone of PHONES) if (rest.startsWith(phone)) return index + phone.length;
  for (const site of SITES) if (rest.startsWith(site)) return index + site.length;
  if (rest.startsWith(ADDRESS_LINE)) return index + ADDRESS_LINE.length;
  const unsub = /^unsubscribe:\s+https?:\/\/\S+/i.exec(rest);
  if (unsub) return index + unsub[0].length;
  const unsubAnchor = /^<a href="[^"]+">unsubscribe<\/a>/i.exec(rest);
  if (unsubAnchor) return index + unsubAnchor[0].length;
  const card = /^https:\/\/www\.unearthself\.xyz\/u\/\S+/.exec(rest);
  if (card) return index + card[0].length;
  if (/^and we won't contact you again\.?/.test(rest)) {
    const tail = /^and we won't contact you again\.?/.exec(rest);
    if (tail) return index + tail[0].length;
  }
  if (rest.startsWith("Unsubscribe here")) return index + "Unsubscribe here".length;
  return 0;
}

function isFooterBlob(text: string) {
  let rest = text.trim();
  if (!rest) return false;
  for (let guard = 0; guard < 48 && rest.trim(); guard += 1) {
    const eaten = consumeToken(rest);
    if (eaten <= 0) return false;
    rest = rest.slice(eaten);
  }
  return rest.trim() === "";
}

function hasStrongMarker(text: string) {
  if (text.startsWith(NOTICE_START) || isPrefixLine(text, NOTICE_START)) return true;
  if (text === SOLICITATION_LINE || isPrefixLine(text, SOLICITATION_LINE)) return true;
  if (BUSINESS_LINES.some((line) => text.includes(line)) || text.includes(RETIRED_LINE)) return true;
  if (text.includes(`${SIGNATORY}, ${TITLE}`) || text.includes(`${SIGNATORY} ${TITLE}`) || /Christopher Mair<br/i.test(text)) return true;
  if (/^unsubscribe:\s+https?:\/\//i.test(text) || /^<a href="[^"]+">unsubscribe<\/a>$/i.test(text)) return true;
  const card = text.match(CARD_LINK);
  if (card && text === card[0]) return true;
  return false;
}

/** A line our footer emits, including a notice or solicitation cut off to at least 12 characters. */
function wholeLineMarker(text: string, next: string) {
  if (!text) return false;
  if (text === SIGNATORY && next === TITLE) return true;
  if (text === `${SIGNATORY}, ${TITLE}`) return true;
  if (text === RETIRED_LINE || BUSINESS_LINES.includes(text) || text === SOLICITATION_LINE) return true;
  if (text.startsWith(NOTICE_START) || isPrefixLine(text, NOTICE_START) || isPrefixLine(text, SOLICITATION_LINE)) return true;
  if (/^unsubscribe:\s+https?:\/\//i.test(text)) return true;
  if (/^<a href="[^"]+">unsubscribe<\/a>$/i.test(text)) return true;
  const card = text.match(CARD_LINK);
  if (card && text === card[0]) return true;
  if (isHtmlFooterTail(text) && (text.startsWith(SIGNATORY) || text.startsWith(NOTICE_START))) return true;
  return hasStrongMarker(text) && isFooterBlob(text);
}

function glued(text: string, at: number) {
  return at > 0 && !/[ \t]/.test(text[at - 1] ?? "");
}

/**
 * Where a footer marker starts on this line.
 * 0 means the whole line. A later index is a mid-line cut: glued, or a notice that carries "Unsubscribe here".
 */
function markerAt(line: string, nextLine: string) {
  const trimmed = trimEdges(line);
  const next = trimEdges(nextLine).text;
  if (!trimmed.text) return -1;
  if (wholeLineMarker(trimmed.text, next)) return 0;
  const text = trimmed.text;
  const spots: number[] = [];
  const noticeAt = text.indexOf(NOTICE_START);
  if (noticeAt > 0 && (glued(text, noticeAt) || text.slice(noticeAt).includes("Unsubscribe here"))) spots.push(trimmed.from + noticeAt);
  if (noticeAt < 0) {
    for (let length = Math.min(text.length, NOTICE_START.length - 1); length >= PREFIX_MIN; length -= 1) {
      const prefix = NOTICE_START.slice(0, length);
      const at = text.indexOf(prefix);
      if (at > 0 && text.slice(at) === prefix && glued(text, at)) {
        spots.push(trimmed.from + at);
        break;
      }
    }
  }
  const solicitAt = text.indexOf(SOLICITATION_LINE);
  if (solicitAt > 0 && glued(text, solicitAt) && text.slice(solicitAt) === SOLICITATION_LINE) spots.push(trimmed.from + solicitAt);
  const nameAt = text.indexOf(SIGNATORY);
  if (nameAt > 0 && glued(text, nameAt)) {
    const after = text.slice(nameAt + SIGNATORY.length);
    const titled = after === "" ? next === TITLE : /^, Founding Partner\b/.test(after) || /^ Founding Partner\b/.test(after) || /^<br\b/i.test(after);
    if (titled) spots.push(trimmed.from + nameAt);
  }
  if (spots.length === 0) return -1;
  return Math.min(...spots);
}

function lineIsFooter(text: string, next: string) {
  if (!text) return true;
  if (wholeLineMarker(text, next) || isSignatureLine(text) || isFooterBlob(text)) return true;
  return /^https:\/\/\S+$/.test(text);
}

function suffixIsFooter(lines: string[], lineIndex: number, at: number) {
  const tail = (lines[lineIndex] ?? "").slice(at);
  const tailText = trimEdges(tail).text;
  const next = trimEdges(lines[lineIndex + 1] ?? "").text;
  if (tailText && !lineIsFooter(tailText, next)) return false;
  for (let index = lineIndex + 1; index < lines.length; index += 1) {
    const text = trimEdges(lines[index] ?? "").text;
    const following = trimEdges(lines[index + 1] ?? "").text;
    if (!lineIsFooter(text, following)) return false;
  }
  return true;
}

function runAbove(lines: string[], before: number) {
  let index = before;
  while (index >= 0 && trimEdges(lines[index] ?? "").text === "") index -= 1;
  let count = 0;
  let hasName = false;
  let start = index + 1;
  while (index >= 0) {
    const text = trimEdges(lines[index] ?? "").text;
    if (!text || !isSignatureLine(text)) break;
    count += 1;
    if (isNameOrTitle(text)) hasName = true;
    start = index;
    index -= 1;
  }
  if (count === 0) return null;
  return { start, count, hasName };
}

function isContactLine(text: string) {
  return isPhoneLine(text) || isSiteLine(text) || text === ADDRESS_LINE;
}

/** A phone, host, or address line that follows a ":" lead-in, or that sits on the letter with no blank line, stays. */
function contactLinesBelongToLetter(lines: string[], index: number) {
  let top = index;
  while (top > 0 && isContactLine(trimEdges(lines[top - 1] ?? "").text)) top -= 1;
  let look = top - 1;
  let sawBlank = false;
  while (look >= 0 && trimEdges(lines[look] ?? "").text === "") {
    sawBlank = true;
    look -= 1;
  }
  if (look < 0) return false;
  const above = trimEdges(lines[look] ?? "").text;
  if (isNameOrTitle(above)) return false;
  if (above.endsWith(":")) return true;
  return !sawBlank;
}

function extendBack(lines: string[], lineIndex: number, col: number) {
  if (col > 0) {
    const before = (lines[lineIndex] ?? "").slice(0, col).trim();
    if (before === "" || (isSignatureLine(before) || (isFooterBlob(before) && isSignatureBlob(before)))) {
      return { line: lineIndex, col: before ? (lines[lineIndex] ?? "").indexOf(before) : 0 };
    }
    return { line: lineIndex, col };
  }
  const markerText = trimEdges(lines[lineIndex] ?? "").text;
  if (markerText === SIGNATORY || markerText.startsWith(`${SIGNATORY},`) || markerText.startsWith(`${SIGNATORY} `) || markerText.startsWith(`${SIGNATORY}<`)) {
    return { line: lineIndex, col: 0 };
  }
  let index = lineIndex;
  while (index > 0) {
    const previous = trimEdges(lines[index - 1] ?? "").text;
    if (previous === "") {
      const run = runAbove(lines, index - 2);
      if (run && (run.count >= 2 || run.hasName) && (run.hasName || !contactLinesBelongToLetter(lines, run.start))) {
        index = run.start;
        continue;
      }
      break;
    }
    if (!isSignatureLine(previous)) break;
    if (isContactLine(previous) && contactLinesBelongToLetter(lines, index - 1)) break;
    index -= 1;
  }
  return { line: index, col: 0 };
}

function isSignatureBlob(text: string) {
  if (!isFooterBlob(text)) return false;
  const legal = [SOLICITATION_LINE, NOTICE_START, RETIRED_LINE, ...BUSINESS_LINES];
  return !legal.some((line) => text.includes(line));
}

function lineStarts(text: string) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text[index] === "\n") starts.push(index + 1);
  return starts;
}

/**
 * A markerless remnant, and only the full phone / host / address run.
 * A blank line must sit directly above it, and the nearest line above that must not end in ":".
 */
function remnantCut(lines: string[], starts: number[]) {
  let index = lines.length - 1;
  while (index >= 0 && trimEdges(lines[index] ?? "").text === "") index -= 1;
  const phoneAt = index - 2;
  if (phoneAt < 0) return -1;
  const phone = trimEdges(lines[phoneAt] ?? "").text;
  const host = trimEdges(lines[phoneAt + 1] ?? "").text;
  const address = trimEdges(lines[phoneAt + 2] ?? "").text;
  if (!isPhoneLine(phone) || !isSiteLine(host) || address !== ADDRESS_LINE) return -1;
  if (trimEdges(lines[phoneAt - 1] ?? "").text !== "") return -1;
  let look = phoneAt - 2;
  while (look >= 0 && trimEdges(lines[look] ?? "").text === "") look -= 1;
  if (look < 0) return -1;
  if (trimEdges(lines[look] ?? "").text.endsWith(":")) return -1;
  return starts[phoneAt] ?? -1;
}

function footerCutFolded(text: string, link: string | null) {
  const lines = text.split("\n");
  const starts = lineStarts(text);
  for (let index = 0; index < lines.length; index += 1) {
    const at = markerAt(lines[index] ?? "", lines[index + 1] ?? "");
    if (at < 0 || !suffixIsFooter(lines, index, at)) continue;
    const cut = extendBack(lines, index, at);
    return (starts[cut.line] ?? 0) + cut.col;
  }
  const remnant = remnantCut(lines, starts);
  if (remnant >= 0) return remnant;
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
 * Trailing spaces, tabs, NBSP, and blank lines on that close are ignored.
 * A letter that already ends with the current close is returned unchanged, including its trailing newlines.
 */
export function normalizeSignOff(body: string) {
  if (FOUNDER_CLOSE.test(body)) return body.replace(FOUNDER_CLOSE, LETTER_SIGN_OFF);
  if (CHRISTOPHER_CLOSE.test(body)) return body.replace(CHRISTOPHER_CLOSE, LETTER_SIGN_OFF);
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
  const text = trimEdges(foldForFooter(line).text).text;
  const prior = trimEdges(foldForFooter(previous).text).text;
  if (wholeLineMarker(text, "")) return true;
  if (text === TITLE && prior === SIGNATORY) return true;
  if (!isSignatureLine(text) && !/^https:\/\/\S+$/.test(text)) return false;
  if (text === SIGNATORY || text === TITLE || text === `${SIGNATORY}, ${TITLE}`) return prior === SIGNATORY || prior === TITLE;
  return wholeLineMarker(prior, text) || isSignatureLine(prior);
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
