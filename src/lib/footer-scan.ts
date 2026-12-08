/**
 * One-time scan for a saved draft that already contains a legal footer.
 * Dry run is the default. It reads the outreach hash and writes nothing.
 * Write mode removes only an exact historical footer for that card, under the same
 * per-card lock a save uses, and only when the field still holds the scanned text.
 * A near-match is listed with its span and is never written.
 * It does not change wording, cocoDraft, or the daily cap.
 * Nothing in the Hunter cron, the build, or deploy calls this.
 */

import { historicalFooters } from "./historical-footers.ts";
import { getRedisClient, type LeadsRedis } from "./leads-book.ts";
import {
  HUNTER_OUTREACH_KEY,
  readOutreachMap,
  readOutreachRecord,
  unsubscribeUrl,
  withOutreachLock,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import {
  BADLANDS_BUSINESS_LINE,
  OUTREACH_EMAIL_ADDRESS,
  OUTREACH_SENDER_LINE,
  OUTREACH_SOLICITATION_LINE,
  unsubscribeBlock,
  unsubscribeHtml,
  unsubscribePlain,
} from "./outreach-desk.ts";

export type FooterScanMode = "dry-run" | "write";

export type FooterScanSpan = { start: number; end: number; text: string };

export type FooterScanKind = "exact" | "near";

export type FooterScanMatch = {
  cardId: string;
  touch: "1" | "2" | "3";
  field: "body" | "editedBody";
  kind: FooterScanKind;
  spans: FooterScanSpan[];
  cleaned: string;
};

/** Cards Send would newly refuse for a leftover signatory, and not for an old footer marker. */
export type SignatoryOnlyHits = { count: number; cardIds: string[] };

export type FooterScanReport = {
  mode: FooterScanMode;
  wrote: boolean;
  matches: FooterScanMatch[];
  applied: number;
  skippedChanged: number;
  /** Dry-run GET only. Write mode omits this field. */
  signatoryOnly?: SignatoryOnlyHits;
};

const TOUCHES = ["1", "2", "3"] as const;
const FIELDS = ["body", "editedBody"] as const;

/** Send refuses with this sentence when the stored body still holds a footer marker. */
export const STORED_FOOTER_REASON = "This letter still contains an old footer. Clean it before sending.";

const PROGRAMME_BY_UNEARTHSELF = "Badlands Bootcamp is a programme by Unearthself, a trading name of RA Hamilton Limited";
const PROGRAMME_BY_SPACE = "Badlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited";
const PROGRAMME_SHORT = "Badlands Bootcamp is an Unearth Self programme.";
const CONTACT_LINE =
  "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada \u00b7 www.unearthself.xyz \u00b7 chris@badlandsbootcamp.com";

type MarkerKind = "solicitation" | "link" | "unsubscribe" | "identity";

type MarkerHit = FooterScanSpan & { kind: MarkerKind };

/** Longer lines first so a fragment inside a full line is one span. One identity line is one kind. */
const IDENTITY_LINES = [
  CONTACT_LINE,
  OUTREACH_SENDER_LINE,
  BADLANDS_BUSINESS_LINE,
  PROGRAMME_BY_UNEARTHSELF,
  PROGRAMME_BY_SPACE,
  PROGRAMME_SHORT,
  OUTREACH_EMAIL_ADDRESS,
  "RA Hamilton",
  "T0J 0Y3",
].sort((left, right) => right.length - left.length);

const UNSUBSCRIBE_LINK = /https:\/\/(?:www\.)?unearthself\.xyz\/u\/[^\s<"']+/gi;

/** The letter close. A footer that follows it is the closing block, even when it is a single marker. */
const SIGN_OFF =
  /Kind regards,[ \t\u00a0]*\r?\n[ \t\u00a0]*Chris(?:topher)?(?![ \t\u00a0]*Mair)[ \t\u00a0]*(?:(?:\r?\n[ \t\u00a0]*){1,2}---[ \t\u00a0]*)?/g;

/** GET is always a dry run. POST writes only when the body is { "confirm": true }. */
export function staffFooterScanMode(method: string, body: unknown): FooterScanMode {
  if (method.toUpperCase() !== "POST") return "dry-run";
  if (!body || typeof body !== "object") return "dry-run";
  return (body as { confirm?: unknown }).confirm === true ? "write" : "dry-run";
}

/** The current legal footer plus every footer main stored, longest first. */
export function exactFooterTexts(link: string) {
  const current = [unsubscribeBlock(link), unsubscribeHtml(link), unsubscribePlain(link)];
  const historical = historicalFooters(link).map((item) => item.text);
  return [...new Set([...current, ...historical])].sort((left, right) => right.length - left.length);
}

/**
 * Exact occurrences of a known footer. A shorter footer inside a longer one
 * is one span, the longer text. A sentence that merely contains a footer line
 * is not an exact match.
 */
export function exactFooterSpans(text: string, link: string): FooterScanSpan[] {
  const needles = exactFooterTexts(link).filter((item) => item.length > 0);
  const spans: FooterScanSpan[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let best: FooterScanSpan | null = null;
    for (const needle of needles) {
      const at = text.indexOf(needle, cursor);
      if (at < 0) continue;
      const length = needle.length;
      if (!best || at < best.start || (at === best.start && length > best.end - best.start)) {
        best = { start: at, end: at + length, text: needle };
      }
    }
    if (!best) break;
    spans.push(best);
    cursor = best.end;
  }
  return spans;
}

function covered(spans: FooterScanSpan[], start: number, end: number) {
  return spans.some((span) => start < span.end && end > span.start);
}

function pushLiteral(spans: MarkerHit[], text: string, marker: string, kind: MarkerKind) {
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(marker, from);
    if (at < 0) break;
    const end = at + marker.length;
    if (!covered(spans, at, end)) spans.push({ start: at, end, text: text.slice(at, end), kind });
    from = end;
  }
}

/** Every footer marker, with its kind. One line on its own is not yet a footer. */
export function footerMarkerHits(text: string): MarkerHit[] {
  const spans: MarkerHit[] = [];
  if (text.includes(OUTREACH_SOLICITATION_LINE)) pushLiteral(spans, text, OUTREACH_SOLICITATION_LINE, "solicitation");
  for (const line of IDENTITY_LINES) pushLiteral(spans, text, line, "identity");
  for (const match of text.matchAll(UNSUBSCRIBE_LINK)) {
    const at = match.index ?? 0;
    const end = at + match[0].length;
    if (!covered(spans, at, end)) spans.push({ start: at, end, text: match[0], kind: "link" });
  }
  const lower = text.toLowerCase();
  let from = 0;
  while (from < text.length) {
    const at = lower.indexOf("unsubscribe", from);
    if (at < 0) break;
    const end = at + "unsubscribe".length;
    if (!covered(spans, at, end)) spans.push({ start: at, end, text: text.slice(at, end), kind: "unsubscribe" });
    from = end;
  }
  spans.sort((left, right) => left.start - right.start);
  return spans;
}

/** A solicitation line, an /u/ link, the address or RA Hamilton line, or the word Unsubscribe. */
export function footerMarkerSpans(text: string): FooterScanSpan[] {
  return footerMarkerHits(text).map(({ kind: _kind, ...span }) => span);
}

function signOffEnd(text: string) {
  let end: number | null = null;
  SIGN_OFF.lastIndex = 0;
  for (const match of text.matchAll(SIGN_OFF)) {
    const at = (match.index ?? 0) + match[0].length;
    if (end == null || at > end) end = at;
  }
  return end;
}

function htmlFooterResidue(tail: string) {
  return /<br\b/i.test(tail) || /<a href=/i.test(tail) || tail.includes("Phone: +1 403 823 0506");
}

/**
 * A footer, not a mention. Two different marker kinds count.
 * So does one marker, or raw footer HTML, in the closing part after the sign-off.
 * One of unsubscribe, the address, the postal code, RA Hamilton, or the /u/ link, in the letter, does not.
 */
export function footerIsShaped(text: string) {
  const hits = footerMarkerHits(text);
  const kinds = new Set(hits.map((hit) => hit.kind));
  if (kinds.size >= 2) return true;
  const closeAt = signOffEnd(text);
  const tail = closeAt == null ? text : text.slice(closeAt);
  if (htmlFooterResidue(tail)) return true;
  if (closeAt == null) return false;
  return hits.some((hit) => hit.start >= closeAt);
}

/** The plain refusal, or null when the stored body is not footer-shaped. */
export function storedFooterReason(body: string) {
  if (footerIsShaped(body)) return STORED_FOOTER_REASON;
  if (signatoryTailOnly(body)) return STORED_FOOTER_REASON;
  return null;
}

/**
 * The last "Kind regards," that stands on its own line.
 * The tail after it is the only text the signatory rule reads.
 */
function kindRegardsEnd(text: string) {
  const pattern = /(?:^|\r?\n)[ \t\u00a0]*kind regards,[ \t\u00a0]*(?=\r?\n|$)/gi;
  let end: number | null = null;
  for (const match of text.matchAll(pattern)) {
    const at = (match.index ?? 0) + match[0].length;
    if (end == null || at > end) end = at;
  }
  return end;
}

function plainLines(tail: string) {
  const decoded = tail.replace(/&nbsp;|&#160;|&#x0*a0;/gi, " ");
  const broken = decoded.replace(/<br\b[^>]*>/gi, "\n").replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n");
  const hrefs: string[] = [];
  for (const match of broken.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
    const href = (match[1] ?? "").replace(/[\u00a0\t ]+/g, " ").trim();
    if (href) hrefs.push(href);
  }
  const text = broken.replace(/<[^>]+>/g, " ");
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[\u00a0\t ]+/g, " ").trim())
    .filter((line) => line.length > 0);
  return [...lines, ...hrefs];
}

function isPhoneLine(line: string) {
  const labelled = /^(?:phone|tel)\s*:/i.test(line);
  const withoutLabel = line.replace(/^(?:phone|tel)\s*:\s*/i, "").replace(/^tel:/i, "").trim();
  if (!/^\+?[\d\s().-]*\d$/.test(withoutLabel)) return false;
  const digits = withoutLabel.replace(/\D/g, "");
  if (digits === "4038230506" || digits === "14038230506") return true;
  if (labelled && digits.length >= 7 && digits.length <= 15) return true;
  if (withoutLabel.startsWith("+") && digits.length >= 10 && digits.length <= 15) return true;
  if (/[().]/.test(withoutLabel) && digits.length >= 10 && digits.length <= 15) return true;
  return /\d[\s.-]\d/.test(withoutLabel) && digits.length >= 10 && digits.length <= 15;
}

function isSiteLine(line: string) {
  if (/^(?:https?:\/\/)?(?:www\.)?unearthself\.xyz(?:\/\S+)?$/i.test(line)) return true;
  if (/^https?:\/\/\S+$/i.test(line)) return true;
  if (/^www\.\S+$/i.test(line)) return true;
  return false;
}

function isEmailLine(line: string) {
  const value = line.replace(/^mailto:/i, "").replace(/^e-?mail\s*:\s*/i, "").trim();
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value);
}

/** A name, title, phone, site, or email line from a leftover signature. */
function isSignatoryLine(line: string) {
  const value = line.replace(/[\u00a0\t ]+/g, " ").trim();
  if (!value) return false;
  if (/^christopher mair(?:\s*,\s*founding partner)?$/i.test(value)) return true;
  if (/^chris mair$/i.test(value)) return true;
  if (/^founding partner$/i.test(value)) return true;
  if (isPhoneLine(value)) return true;
  if (isSiteLine(value)) return true;
  if (isEmailLine(value)) return true;
  return false;
}

/** The retired close Send already rewrites. A double space or another case is a leftover title. */
function isExactRetiredClose(tail: string) {
  if (tail.includes("<")) return false;
  return /^(?:[ \t\u00a0]*\r?\n)+Christopher[ \t\u00a0]*\r?\nFounding Partner[ \t\u00a0]*(?:[ \t\u00a0]*\r?\n)*$/.test(tail);
}

/**
 * True when the tail after the sign-off is a leftover signatory.
 * "Kind regards,\nChris" and "Kind regards,\nChristopher\nFounding Partner" are not leftovers.
 * A phone, URL, title, or site mention above the sign-off is not read.
 */
function signatoryTailOnly(body: string) {
  const end = kindRegardsEnd(body);
  if (end == null) return false;
  const tail = body.slice(end);
  if (isExactRetiredClose(tail)) return false;
  const lines = plainLines(tail);
  if (lines.length === 0) return false;
  const first = lines[0] ?? "";
  const signer = /^chris$/i.test(first) || /^christopher$/i.test(first);
  const rest = signer ? lines.slice(1) : lines;
  if (rest.length === 0) return false;
  return rest.some((line) => isSignatoryLine(line));
}

function effectiveDraftText(draft: { body?: string; editedBody?: string }) {
  if (typeof draft.editedBody === "string") return draft.editedBody;
  if (typeof draft.body === "string") return draft.body;
  return "";
}

/** Card ids whose send text the signatory rule refuses and the old footer rule does not. */
function signatoryOnlyCards(records: Iterable<OutreachRecord>): SignatoryOnlyHits {
  const ids = new Set<string>();
  for (const record of records) {
    for (const touch of TOUCHES) {
      const draft = record.drafts?.[touch];
      if (!draft) continue;
      const text = effectiveDraftText(draft);
      if (!text || footerIsShaped(text) || !signatoryTailOnly(text)) continue;
      ids.add(record.cardId);
    }
  }
  const cardIds = [...ids].sort();
  return { count: cardIds.length, cardIds };
}

/** Blank lines that sat against a removed footer. A trailing space on the letter stays. */
function trimFooterGapBefore(value: string) {
  return value.replace(/(?:\r?\n[ \t]*)+$/g, "");
}

function trimFooterGapAfter(value: string) {
  if (/^[ \t\r\n]*$/.test(value)) return "";
  return value.replace(/^(?:[ \t]*\r?\n)+/, "");
}

/** The text with those exact spans removed, and the blank lines beside them trimmed. */
export function cleanExactFooter(text: string, link: string) {
  const spans = exactFooterSpans(text, link);
  let cleaned = text;
  for (const span of [...spans].reverse()) {
    const rawBefore = cleaned.slice(0, span.start);
    const rawAfter = cleaned.slice(span.end);
    const before = trimFooterGapBefore(rawBefore);
    const after = trimFooterGapAfter(rawAfter);
    const hadGap = before !== rawBefore || after !== rawAfter;
    if (before && after) cleaned = hadGap ? `${before}\n\n${after}` : before + after;
    else cleaned = before + after;
  }
  return { spans, cleaned };
}

function emptyReport(mode: FooterScanMode): FooterScanReport {
  return { mode, wrote: false, matches: [], applied: 0, skippedChanged: 0 };
}

type Hit = FooterScanMatch & { before: string };

function hitsIn(record: OutreachRecord): Hit[] {
  const link = unsubscribeUrl(record.cardId);
  if (!link) return [];
  const found: Hit[] = [];
  for (const touch of TOUCHES) {
    const draft = record.drafts?.[touch];
    if (!draft) continue;
    for (const field of FIELDS) {
      const before = draft[field];
      if (typeof before !== "string" || before.length === 0) continue;
      const exact = cleanExactFooter(before, link);
      if (exact.spans.length > 0 && !footerIsShaped(exact.cleaned)) {
        found.push({
          cardId: record.cardId,
          touch,
          field,
          kind: "exact",
          spans: exact.spans,
          cleaned: exact.cleaned,
          before,
        });
        continue;
      }
      if (!footerIsShaped(before)) continue;
      const near = footerMarkerSpans(before);
      found.push({
        cardId: record.cardId,
        touch,
        field,
        kind: "near",
        spans: near.length > 0 ? near : exact.spans,
        cleaned: before,
        before,
      });
    }
  }
  return found;
}

async function writeHits(redis: LeadsRedis, hits: Hit[]) {
  const byCard = new Map<string, Hit[]>();
  for (const hit of hits) {
    if (hit.kind !== "exact") continue;
    const list = byCard.get(hit.cardId) ?? [];
    list.push(hit);
    byCard.set(hit.cardId, list);
  }
  let applied = 0;
  let skippedChanged = 0;
  for (const [cardId, cardHits] of byCard) {
    const locked = await withOutreachLock(redis, cardId, async () => {
      const fresh = await readOutreachRecord(redis, cardId);
      if (!fresh?.drafts) return { applied: 0, skipped: cardHits.length };
      let changed = false;
      let wrote = 0;
      let skipped = 0;
      for (const hit of cardHits) {
        const draft = fresh.drafts[hit.touch];
        if (!draft || draft[hit.field] !== hit.before) {
          skipped += 1;
          continue;
        }
        draft[hit.field] = hit.cleaned;
        changed = true;
        wrote += 1;
      }
      if (changed) {
        if (!redis.hset) throw new Error("Redis hash writes are unavailable");
        await redis.hset(HUNTER_OUTREACH_KEY, { [fresh.cardId]: JSON.stringify(fresh) });
      }
      return { applied: wrote, skipped };
    });
    if (!locked) {
      skippedChanged += cardHits.length;
      continue;
    }
    applied += locked.applied;
    skippedChanged += locked.skipped;
  }
  return { applied, skippedChanged };
}

/**
 * Lists every saved draft field that contains a known footer or a footer marker.
 * Write mode removes exact spans only. A near-match is listed and left as stored.
 * A dry run with listSignatoryOnly adds card ids the signatory rule would newly refuse.
 * Write mode does not add that field and does not remove a signatory tail.
 */
export async function runFooterScan(input: {
  mode: FooterScanMode;
  /** GET only. Write mode never adds signatoryOnly, even when this is set. */
  listSignatoryOnly?: boolean;
}): Promise<FooterScanReport> {
  const redis = await getRedisClient();
  if (!redis) {
    const empty = emptyReport(input.mode);
    if (input.mode !== "write" && input.listSignatoryOnly) return { ...empty, signatoryOnly: { count: 0, cardIds: [] } };
    return empty;
  }
  const map = await readOutreachMap(redis);
  const hits: Hit[] = [];
  for (const record of map.values()) hits.push(...hitsIn(record));
  const matches = hits.map(({ before: _before, ...match }) => match);
  if (input.mode !== "write") {
    const dry = { mode: "dry-run" as const, wrote: false, matches, applied: 0, skippedChanged: 0 };
    if (!input.listSignatoryOnly) return dry;
    return { ...dry, signatoryOnly: signatoryOnlyCards(map.values()) };
  }
  const written = await writeHits(redis, hits);
  return { mode: "write", wrote: written.applied > 0, matches, ...written };
}
