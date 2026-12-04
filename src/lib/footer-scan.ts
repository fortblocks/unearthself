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

export type FooterScanReport = {
  mode: FooterScanMode;
  wrote: boolean;
  matches: FooterScanMatch[];
  applied: number;
  skippedChanged: number;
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
  return footerIsShaped(body) ? STORED_FOOTER_REASON : null;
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
 */
export async function runFooterScan(input: { mode: FooterScanMode }): Promise<FooterScanReport> {
  const redis = await getRedisClient();
  if (!redis) return emptyReport(input.mode);
  const map = await readOutreachMap(redis);
  const hits: Hit[] = [];
  for (const record of map.values()) hits.push(...hitsIn(record));
  const matches = hits.map(({ before: _before, ...match }) => match);
  if (input.mode !== "write") return { mode: "dry-run", wrote: false, matches, applied: 0, skippedChanged: 0 };
  const written = await writeHits(redis, hits);
  return { mode: "write", wrote: written.applied > 0, matches, ...written };
}
