/**
 * Archer writes a fact pack onto one card.
 * Method: POST
 * Route: /api/hunter/archer
 * Header name: Authorization. Scheme: Bearer. The token value stays in ARCHER_WRITE_TOKEN.
 * Content-Type: application/json
 * A sourced fact is a verified hook or a dated signal with a page URL, the same rule as isSourcedFact.
 * Snippets stored on facts are the pack's notes. They do not make a hooked letter eligible.
 * When the pack passes isSourcedFact and the existing letter gate, the card is handed to Coco.
 * Copy Humanizer and cocoDraft === "checked" are unchanged. This file does not set the token.
 *
 * {
 *   "cardId": "C-1204",
 *   "hook": {
 *     "text": "The about page names a leadership offsite.",
 *     "sourceUrl": "https://northwind.example/about",
 *     "sourceDate": "2026-11-01",
 *     "kind": "offsite"
 *   },
 *   "signals": [
 *     {
 *       "note": "The about page names a leadership offsite.",
 *       "sourceUrl": "https://northwind.example/about",
 *       "date": "2026-11-01",
 *       "kind": "win"
 *     }
 *   ]
 * }
 */

import { approvableLetter, handoffEligibleCard } from "./coco-predraft.ts";
import { isSourcedFact } from "./coco-letter.ts";
import { clearNeedsResearch, type WakeFetch } from "./hunter-outreach.ts";
import { bearerConfigured } from "./hunter-read.ts";
import { getRedisClient, loadBook, saveBook } from "./leads-book.ts";
import type { CardHook, Company, DatedSignal, SignalKind } from "./lead-score.ts";

export const ARCHER_WRITE_TOKEN_ENV = "ARCHER_WRITE_TOKEN";

export const ARCHER_FACT_RETURN = {
  method: "POST",
  route: "/api/hunter/archer",
  contentType: "application/json",
  authHeader: "Authorization",
  authScheme: "Bearer",
  tokenEnv: ARCHER_WRITE_TOKEN_ENV,
} as const;

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 16_384;
const SOURCE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SIGNAL_KINDS = new Set<SignalKind>(["hiring", "office", "expansion", "win", "year-end"]);

type CardFact = { sourceUrl: string; fetchedOn: string; snippet: string };

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

function text(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return "";
  return trimmed;
}

function pageUrl(value: unknown) {
  const url = text(value, 500);
  if (!/^https?:\/\//i.test(url)) return "";
  return url;
}

function readHook(value: unknown): CardHook | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const hookText = text(row.text, 500);
  const sourceUrl = pageUrl(row.sourceUrl);
  const sourceDate = text(row.sourceDate, 10);
  if (!hookText || !sourceUrl || !SOURCE_DATE.test(sourceDate)) return null;
  const kind = text(row.kind, 40) || "research";
  return { text: hookText, sourceUrl, sourceDate, kind };
}

function readSignal(value: unknown, index: number): DatedSignal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const note = text(row.note, 500);
  const sourceUrl = pageUrl(row.sourceUrl);
  const date = text(row.date, 10);
  if (!note || !sourceUrl || !SOURCE_DATE.test(date)) return null;
  const kindRaw = text(row.kind, 20);
  const kind: SignalKind = SIGNAL_KINDS.has(kindRaw as SignalKind) ? (kindRaw as SignalKind) : "win";
  const id = text(row.id, 40);
  return { id: id && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : `archer-${index + 1}`, kind, date, sourceUrl, note };
}

function readFact(value: unknown): CardFact | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const sourceUrl = pageUrl(row.sourceUrl);
  const fetchedOn = text(row.fetchedOn, 10);
  const snippet = text(row.snippet, 500);
  if (!sourceUrl || !SOURCE_DATE.test(fetchedOn) || !snippet) return null;
  return { sourceUrl, fetchedOn, snippet };
}

function sameFact(left: CardFact, right: CardFact) {
  return left.sourceUrl === right.sourceUrl && left.snippet === right.snippet;
}

function appendFacts(existing: readonly CardFact[], added: readonly CardFact[]) {
  const next = [...existing];
  for (const fact of added) {
    if (next.some((item) => sameFact(item, fact))) continue;
    next.push(fact);
  }
  return next;
}

/** Lands a pack on the card. Eligibility stays with isSourcedFact, which reads the hook and dated signals. */
export function applyArcherFactPack(
  company: Company,
  pack: { hook: CardHook | null; signals: DatedSignal[]; facts: CardFact[] },
): Company {
  const fromHook: CardFact[] = pack.hook
    ? [{ sourceUrl: pack.hook.sourceUrl, fetchedOn: pack.hook.sourceDate, snippet: pack.hook.text }]
    : [];
  const fromSignals: CardFact[] = pack.signals.map((signal) => ({
    sourceUrl: signal.sourceUrl,
    fetchedOn: signal.date,
    snippet: signal.note,
  }));
  const signals = [...(company.signals ?? [])];
  for (const signal of pack.signals) {
    const duplicate = signals.some(
      (item) => item.sourceUrl === signal.sourceUrl && item.date === signal.date && item.note === signal.note,
    );
    if (!duplicate) signals.push(signal);
  }
  return {
    ...company,
    ...(pack.hook ? { hook: pack.hook } : {}),
    ...(signals.length ? { signals } : {}),
    facts: appendFacts(company.facts ?? [], [...fromHook, ...fromSignals, ...pack.facts]),
  };
}

export async function handleArcherFacts(request: Request, fetchImpl?: WakeFetch) {
  const started = Date.now();
  let cardId = "";
  const finish = (status: number, body: unknown) => {
    console.info(JSON.stringify({ archer: "facts", cardId, status, ms: Date.now() - started }));
    return json(body, status);
  };
  try {
    if (request.method !== "POST") return finish(405, { error: "Method not allowed" });
    if (!bearerConfigured(request.headers.get("authorization"), process.env[ARCHER_WRITE_TOKEN_ENV])) {
      return finish(401, { error: "Unauthorized" });
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return finish(415, { error: "Unsupported media type" });
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_BODY_BYTES) return finish(413, { error: "Payload too large" });
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return finish(400, { error: "invalid", field: "body" });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return finish(400, { error: "invalid", field: "body" });
    const row = payload as Record<string, unknown>;
    cardId = text(row.cardId, 80);
    if (!CARD_ID.test(cardId)) return finish(400, { error: "invalid", field: "cardId" });
    const hook = readHook(row.hook);
    const signals = Array.isArray(row.signals) ? row.signals.slice(0, 8).flatMap((item, index) => {
      const signal = readSignal(item, index);
      return signal ? [signal] : [];
    }) : [];
    const facts = Array.isArray(row.facts) ? row.facts.slice(0, 8).flatMap((item) => {
      const fact = readFact(item);
      return fact ? [fact] : [];
    }) : [];
    const redis = await getRedisClient();
    if (!redis) return finish(503, { error: "Unavailable", retryable: true });
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return finish(503, { error: "Unavailable", retryable: true });
    const company = loaded.book.companies.find((item) => item.id === cardId);
    if (!company) return finish(404, { error: "unknown-card" });
    if (!hook && signals.length === 0 && facts.length === 0) {
      return finish(200, { ok: true, cardId, sourced: isSourcedFact(company), coco: "ineligible" });
    }
    const next = applyArcherFactPack(company, { hook, signals, facts });
    await saveBook({ ...loaded.book, companies: loaded.book.companies.map((item) => (item.id === cardId ? next : item)) });
    const sourced = isSourcedFact(next);
    if (!sourced || !approvableLetter(next)) {
      return finish(200, { ok: true, cardId, sourced, coco: "ineligible" });
    }
    await clearNeedsResearch(cardId);
    const handed = await handoffEligibleCard(cardId, { fetchImpl });
    if (handed === "unavailable") return finish(503, { error: "Unavailable", retryable: true });
    const coco = handed === "coco" ? "woken" : handed === "capped" ? "waiting" : "ineligible";
    return finish(200, { ok: true, cardId, sourced: true, coco });
  } catch {
    return finish(503, { error: "Unavailable", retryable: true });
  }
}
