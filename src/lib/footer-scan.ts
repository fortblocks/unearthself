/**
 * One-time scan for a saved draft that already contains the legal footer.
 * Dry run is the default. It reads the outreach hash and writes nothing.
 * Write mode removes only an exact match of the legal footer for that card.
 * It does not change wording, cocoDraft, or the daily cap.
 * Nothing in the Hunter cron, the build, or deploy calls this.
 */

import { getRedisClient, type LeadsRedis } from "./leads-book.ts";
import {
  HUNTER_OUTREACH_KEY,
  readOutreachMap,
  readOutreachRecord,
  unsubscribeUrl,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { unsubscribeBlock, unsubscribeHtml, unsubscribePlain } from "./outreach-desk.ts";

export type FooterScanMode = "dry-run" | "write";

export type FooterScanSpan = { start: number; end: number; text: string };

export type FooterScanMatch = {
  cardId: string;
  touch: "1" | "2" | "3";
  field: "body" | "editedBody";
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

/** GET is always a dry run. POST writes only when the body is { "confirm": true }. */
export function staffFooterScanMode(method: string, body: unknown): FooterScanMode {
  if (method.toUpperCase() !== "POST") return "dry-run";
  if (!body || typeof body !== "object") return "dry-run";
  return (body as { confirm?: unknown }).confirm === true ? "write" : "dry-run";
}

/** The legal footer texts for this card, longest first. */
export function legalFooterTexts(link: string) {
  const plain = unsubscribePlain(link);
  const html = unsubscribeHtml(link);
  const block = unsubscribeBlock(link);
  return [...new Set([block, html, plain])].sort((left, right) => right.length - left.length);
}

/**
 * Exact occurrences of the legal footer. A shorter footer inside a longer one
 * is one span, the longer text. A sentence that merely contains a footer line
 * is not a match.
 */
export function exactFooterSpans(text: string, link: string): FooterScanSpan[] {
  const needles = legalFooterTexts(link).filter((item) => item.length > 0);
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

/** The text with those exact spans removed and nothing else rewritten. */
export function cleanExactFooter(text: string, link: string) {
  const spans = exactFooterSpans(text, link);
  let cleaned = text;
  for (const span of [...spans].reverse()) {
    cleaned = cleaned.slice(0, span.start) + cleaned.slice(span.end);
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
      const { spans, cleaned } = cleanExactFooter(before, link);
      if (spans.length === 0) continue;
      found.push({ cardId: record.cardId, touch, field, spans, cleaned, before });
    }
  }
  return found;
}

async function writeHits(redis: LeadsRedis, hits: Hit[]) {
  const byCard = new Map<string, Hit[]>();
  for (const hit of hits) {
    const list = byCard.get(hit.cardId) ?? [];
    list.push(hit);
    byCard.set(hit.cardId, list);
  }
  let applied = 0;
  let skippedChanged = 0;
  for (const [cardId, cardHits] of byCard) {
    const fresh = await readOutreachRecord(redis, cardId);
    if (!fresh?.drafts) {
      skippedChanged += cardHits.length;
      continue;
    }
    let changed = false;
    for (const hit of cardHits) {
      const draft = fresh.drafts[hit.touch];
      if (!draft || draft[hit.field] !== hit.before) {
        skippedChanged += 1;
        continue;
      }
      draft[hit.field] = hit.cleaned;
      changed = true;
      applied += 1;
    }
    if (!changed) continue;
    if (!redis.hset) throw new Error("Redis hash writes are unavailable");
    await redis.hset(HUNTER_OUTREACH_KEY, { [fresh.cardId]: JSON.stringify(fresh) });
  }
  return { applied, skippedChanged };
}

/**
 * Lists every saved draft field that contains the legal footer as an exact match.
 * Write mode runs only when mode is "write". Dry run does not call hset.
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
