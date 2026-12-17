/**
 * Archer writes a fact pack onto one card.
 * Method: POST
 * Route: /api/hunter/archer
 * Header name: Authorization. Scheme: Bearer. The token value stays in ARCHER_WRITE_TOKEN.
 * Content-Type: application/json
 * A sourced fact is a verified hook or a dated signal with a page URL, the same rule as isSourcedFact.
 * This route accepts only https page URLs. http and a date that is not a real YYYY-MM-DD return 400.
 * isSourcedFact is unchanged, so a card that already has an http source keeps its status.
 * Snippets stored on facts are the pack's notes. They do not make a hooked letter eligible.
 * Optional pack fields are stored on the hook or signal and never gate a card.
 * { cardId, noFact: true, reason, checkedOn } marks the card researched-no-fact and files noHookLetter.
 * A blank country is filled from the Apollo organisation country already stored on the card.
 * If that is still blank and the card came from the US search queue, the country is filled as the United States.
 * That queue fill is source search-queue-us and does not write apolloCountry.
 * That filled card is saved and used for consent, the letter, and the Coco handoff. The domain is not a country. This route does not call Apollo.
 * When the pack passes isSourcedFact and the existing letter gate, the card is handed to Coco
 * through predraftWakeTarget. Copy Humanizer and cocoDraft === "checked" are unchanged.
 * A consent write uses this same route and the same Bearer token. It does not wake Coco.
 * Canada: { cardId, consent: { country, emailSource, checkedOn, noUnsolicitedStatement, roleFit } }.
 * emailSource is the literal "Apollo" or an https page URL. A stored publishedEmailUrl is still read as the email source.
 * United States: { cardId, consent: { country, state } }.
 * Evidence is { pageUrl, checkedOn }. On a Canadian write that changes a field, both are required.
 * pageUrl must equal the https email source. checkedOn must equal the consent date. A missing or
 * different value is 400 and stores nothing. An unchanged field is not credited. An unchanged Apollo
 * email source keeps Hunter's id and evidence. A card whose email source is already Apollo can take
 * checkedOn, noUnsolicitedStatement, and roleFit. The page is evidence for those fields and is not
 * stored on the Apollo email source. The person id and pull date already on the card stay that
 * source's evidence. A card that is not Apollo-sourced still cannot take a page for a new Apollo
 * email source. An unchanged US state keeps the writer and evidence already on the record and does
 * not need a page. A changed US state needs the https page and the date.
 * A no-change write on a staff-held card keeps the source URL already on the record in the pending review.
 * checkedOn must be a real YYYY-MM-DD. The country must match the card.
 * This file does not set the token.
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
import { fillCountryFromApollo, releaseResearchedCard } from "./hunter-feed.ts";
import { isSourcedFact } from "./coco-letter.ts";
import {
  clearNeedsResearch,
  clearResearchedNoFact,
  markNeedsResearch,
  noteResearchedNoFact,
  storeBackgroundDraft,
  type WakeFetch,
} from "./hunter-outreach.ts";
import { bearerConfigured } from "./hunter-read.ts";
import { checkedOnInEdmonton, consentClockDate } from "./lead-consent-clock.ts";
import { canadaEmailSource, consentFindingNarrows, creditArcherWrote, readArcherEvidence, readConsentWrite } from "./lead-consent.ts";
import { CONSENT_STAFF_RECORD, CONSENT_UNKNOWN_CARD, writeStampedCardConsent } from "./lead-consent-write.ts";
import { isTestCard } from "./test-card.ts";
import { getRedisClient, loadBook, saveBook, type LeadsBook } from "./leads-book.ts";
import { edmontonToday, type CardHook, type Company, type DatedSignal, type LeadConsent, type PackMeta, type SignalKind } from "./lead-score.ts";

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
const PLAIN_TEXT = /^[A-Za-z0-9][A-Za-z0-9 .,'’:/_+#()?!-]*$/;
const META_MAX = 80;
const REASON_MAX = 160;
const SIGNAL_KINDS = new Set<SignalKind>(["hiring", "office", "expansion", "win", "year-end"]);
const META_FIELDS = [
  ["client_claim", "clientClaim"],
  ["intake_line", "intakeLine"],
  ["angle", "angle"],
  ["segment", "segment"],
  ["lead_flag", "leadFlag"],
  ["found_by", "foundBy"],
  ["g2_stamp", "g2Stamp"],
] as const;

type CardFact = { sourceUrl: string; fetchedOn: string; snippet: string };
type Read<T> = { value: T | null; error?: string };

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

function text(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return "";
  return trimmed;
}

/** Archer route only. http is rejected here. isSourcedFact still accepts an http source already on a card. */
function httpsPageUrl(value: unknown): { state: "absent" } | { state: "bad" } | { state: "ok"; url: string } {
  if (value === undefined) return { state: "absent" };
  if (typeof value !== "string") return { state: "bad" };
  const url = value.trim();
  if (!url || url.length > 500 || /\s/.test(url)) return { state: "bad" };
  if (!/^https:\/\//i.test(url)) return { state: "bad" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { state: "bad" };
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) return { state: "bad" };
  return { state: "ok", url };
}

function calendarDate(value: unknown): { state: "absent" } | { state: "bad" } | { state: "ok"; date: string } {
  if (value === undefined) return { state: "absent" };
  if (typeof value !== "string") return { state: "bad" };
  const date = value.trim();
  if (!SOURCE_DATE.test(date)) return { state: "bad" };
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return { state: "bad" };
  return { state: "ok", date };
}

function plainMeta(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > META_MAX || !PLAIN_TEXT.test(trimmed)) return "";
  return trimmed;
}

function readPack(row: Record<string, unknown>): PackMeta | undefined {
  const pack: PackMeta = {};
  for (const [jsonKey, field] of META_FIELDS) {
    const value = plainMeta(row[jsonKey]);
    if (value) pack[field] = value;
  }
  return Object.keys(pack).length > 0 ? pack : undefined;
}

function readHook(value: unknown): Read<CardHook> {
  if (value == null) return { value: null };
  if (typeof value !== "object" || Array.isArray(value)) return { value: null, error: "hook" };
  const row = value as Record<string, unknown>;
  const sourceUrl = httpsPageUrl(row.sourceUrl);
  if (sourceUrl.state === "bad") return { value: null, error: "sourceUrl" };
  const sourceDate = calendarDate(row.sourceDate);
  if (sourceDate.state === "bad") return { value: null, error: "sourceDate" };
  const hookText = text(row.text, 500);
  if (!hookText || sourceUrl.state !== "ok" || sourceDate.state !== "ok") return { value: null };
  const kind = text(row.kind, 40) || "research";
  const pack = readPack(row);
  const hook: CardHook = { text: hookText, sourceUrl: sourceUrl.url, sourceDate: sourceDate.date, kind };
  return { value: pack ? { ...hook, pack } : hook };
}

function readSignal(value: unknown, index: number): Read<DatedSignal> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { value: null, error: "signals" };
  const row = value as Record<string, unknown>;
  const sourceUrl = httpsPageUrl(row.sourceUrl);
  if (sourceUrl.state === "bad") return { value: null, error: "sourceUrl" };
  const date = calendarDate(row.date);
  if (date.state === "bad") return { value: null, error: "date" };
  const note = text(row.note, 500);
  if (!note || sourceUrl.state !== "ok" || date.state !== "ok") return { value: null };
  const kindRaw = text(row.kind, 20);
  const kind: SignalKind = SIGNAL_KINDS.has(kindRaw as SignalKind) ? (kindRaw as SignalKind) : "win";
  const id = text(row.id, 40);
  const pack = readPack(row);
  const signal: DatedSignal = {
    id: id && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : `archer-${index + 1}`,
    kind,
    date: date.date,
    sourceUrl: sourceUrl.url,
    note,
  };
  return { value: pack ? { ...signal, pack } : signal };
}

function readFact(value: unknown): Read<CardFact> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { value: null, error: "facts" };
  const row = value as Record<string, unknown>;
  const sourceUrl = httpsPageUrl(row.sourceUrl);
  if (sourceUrl.state === "bad") return { value: null, error: "sourceUrl" };
  const fetchedOn = calendarDate(row.fetchedOn);
  if (fetchedOn.state === "bad") return { value: null, error: "fetchedOn" };
  const snippet = text(row.snippet, 500);
  if (!snippet || sourceUrl.state !== "ok" || fetchedOn.state !== "ok") return { value: null };
  return { value: { sourceUrl: sourceUrl.url, fetchedOn: fetchedOn.date, snippet } };
}

function noFactReason(value: unknown) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length < 3 || trimmed.length > REASON_MAX || !PLAIN_TEXT.test(trimmed)) return "";
  return trimmed;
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

/**
 * Blank country only. First the Apollo organisation country already on the card.
 * If that is still blank, a US search-queue card is filled as the United States.
 * That queue fill does not write apolloCountry. The domain is not a country.
 * No extra rows, so nothing calls Apollo. Review is not changed here.
 * A card that already names Canada or the United States is returned as it is.
 */
async function persistStoredApolloCountry(book: LeadsBook, company: Company): Promise<Company> {
  const result = fillCountryFromApollo(company, edmontonToday(), [], { usSearchQueue: true });
  if (!result.fill) return company;
  await saveBook({
    ...book,
    companies: book.companies.map((item) => (item.id === company.id ? result.company : item)),
  });
  console.info(JSON.stringify({ hunter: "country-fill", ...result.fill }));
  return result.company;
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
    if ("noFact" in row && typeof row.noFact !== "boolean") return finish(400, { error: "invalid", field: "noFact" });
    const redis = await getRedisClient();
    if (!redis) return finish(503, { error: "Unavailable", retryable: true });
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return finish(503, { error: "Unavailable", retryable: true });
    let company = loaded.book.companies.find((item) => item.id === cardId);
    if (!company) return finish(404, { error: "unknown-card" });
    if (isTestCard(company)) return finish(200, { ok: true, skipped: "test-card" });
    company = await persistStoredApolloCountry(loaded.book, company);
    if ("consent" in row) {
      if (row.noFact != null || row.hook != null || row.signals != null || row.facts != null) {
        return finish(400, { error: "invalid", field: "consent" });
      }
      const split = splitArcherEvidence(row.consent);
      const adjusted = adjustArcherCheckedOn(split.consent);
      const preview = readConsentWrite(company, adjusted);
      if (!preview.ok) return finish(400, { error: "invalid", field: preview.field });
      const credited = creditArcherWrote(preview.consent, company.consent);
      const supplied = row.evidence !== undefined ? row.evidence : split.evidence;
      const evidence = readArcherEvidence(supplied, credited, company);
      if (!evidence.ok) return finish(400, { error: "invalid", field: evidence.field, message: evidence.message });
      const optedOut = await optedOutOf(redis, company);
      const priorSource =
        company.consent?.country === "Canada" ? canadaEmailSource(company.consent) : (company.emailSource ?? "");
      const written = await writeStampedCardConsent({
        cardId,
        writer: "archer",
        expectedRecordedAt: null,
        consentFor: (stored) => {
          const written = readConsentWrite(stored, adjustArcherCheckedOn(splitArcherEvidence(row.consent).consent));
          if (!written.ok) return written;
          return { ok: true, consent: creditArcherWrote(written.consent, stored.consent) };
        },
        ...(evidence.pageUrl ? { evidence: { pageUrl: evidence.pageUrl, checkedOn: evidence.checkedOn } } : {}),
        pendingReview: preview.ok
          ? {
              sourceUrl: keptSourceUrl(company, preview.consent, evidence.pageUrl),
              quote: text(row.quote, 500),
              checkedOn: evidence.checkedOn,
              narrows: consentFindingNarrows({
                cardFlags: company.cardFlags,
                noUnsolicitedNotice: company.casl?.noUnsolicitedNotice,
                priorEmailSource: priorSource,
                finding: preview.consent,
                optedOut,
              }),
            }
          : undefined,
        conflict: preview.ok
          ? {
              findingOptedOut: false,
              humanOptedOut: optedOut,
              narrows: consentFindingNarrows({
                cardFlags: company.cardFlags,
                noUnsolicitedNotice: company.casl?.noUnsolicitedNotice,
                priorEmailSource: priorSource,
                finding: preview.consent,
                optedOut,
              }),
            }
          : undefined,
      });
      if (!written.ok) {
        if ("field" in written) {
          return finish(400, {
            error: "invalid",
            field: written.field,
            ...("message" in written && written.message ? { message: written.message } : {}),
          });
        }
        if ("reason" in written && written.reason === CONSENT_STAFF_RECORD) {
          return finish(409, { ok: false, reason: written.reason });
        }
        if ("error" in written && written.error === CONSENT_UNKNOWN_CARD) return finish(404, { error: "unknown-card" });
        return finish(503, { error: "Unavailable", retryable: true });
      }
      return finish(200, { ok: true, cardId, consent: written.consent });
    }
    if (row.noFact === true) {
      const reason = noFactReason(row.reason);
      if (!reason) return finish(400, { error: "invalid", field: "reason" });
      const checkedOn = calendarDate(row.checkedOn);
      if (checkedOn.state !== "ok") return finish(400, { error: "invalid", field: "checkedOn" });
      if (row.hook != null || row.signals != null || row.facts != null) return finish(400, { error: "invalid", field: "noFact" });
      const stamped = await noteResearchedNoFact(cardId, { reason, checkedOn: checkedOn.date });
      if (!stamped) return finish(503, { error: "Unavailable", retryable: true });
      const letter = approvableLetter(company);
      if (!letter) {
        await markNeedsResearch(cardId);
        return finish(200, { ok: true, cardId, noFact: true, letter: "needs-research" });
      }
      await clearNeedsResearch(cardId);
      const outcome = await storeBackgroundDraft({
        company,
        subject: letter.subject,
        body: letter.body,
        noHook: true,
      });
      if (outcome === "unavailable") return finish(503, { error: "Unavailable", retryable: true });
      if (outcome === "skipped") return finish(200, { ok: true, cardId, noFact: true, letter: "held" });
      if (outcome !== "ready") {
        await markNeedsResearch(cardId);
        return finish(200, { ok: true, cardId, noFact: true, letter: "needs-research" });
      }
      return finish(200, { ok: true, cardId, noFact: true, letter: "letter" });
    }
    const hookRead = readHook(row.hook);
    if (hookRead.error) return finish(400, { error: "invalid", field: hookRead.error });
    if (row.signals != null && !Array.isArray(row.signals)) return finish(400, { error: "invalid", field: "signals" });
    const signals: DatedSignal[] = [];
    for (const [index, item] of (Array.isArray(row.signals) ? row.signals.slice(0, 8) : []).entries()) {
      const signal = readSignal(item, index);
      if (signal.error) return finish(400, { error: "invalid", field: signal.error });
      if (signal.value) signals.push(signal.value);
    }
    if (row.facts != null && !Array.isArray(row.facts)) return finish(400, { error: "invalid", field: "facts" });
    const facts: CardFact[] = [];
    for (const item of Array.isArray(row.facts) ? row.facts.slice(0, 8) : []) {
      const fact = readFact(item);
      if (fact.error) return finish(400, { error: "invalid", field: fact.error });
      if (fact.value) facts.push(fact.value);
    }
    const hook = hookRead.value;
    if (!hook && signals.length === 0 && facts.length === 0) {
      return finish(200, { ok: true, cardId, sourced: isSourcedFact(company), coco: "ineligible" });
    }
    const next = releaseResearchedCard(applyArcherFactPack(company, { hook, signals, facts }), edmontonToday());
    await saveBook({ ...loaded.book, companies: loaded.book.companies.map((item) => (item.id === cardId ? next : item)) });
    const sourced = isSourcedFact(next);
    if (!sourced || !approvableLetter(next)) {
      return finish(200, { ok: true, cardId, sourced, coco: "ineligible" });
    }
    await clearResearchedNoFact(cardId);
    await clearNeedsResearch(cardId);
    const handed = await handoffEligibleCard(cardId, { fetchImpl });
    if (handed === "unavailable") return finish(503, { error: "Unavailable", retryable: true });
    const coco = handed === "coco" ? "woken" : handed === "capped" ? "waiting" : "ineligible";
    return finish(200, { ok: true, cardId, sourced: true, coco });
  } catch {
    return finish(503, { error: "Unavailable", retryable: true });
  }
}

/**
 * A blank evidence page keeps the https email source already on the finding.
 * The last fallback is the card's source URL. That URL only points the pending review at the card. It is not consent evidence.
 */
function keptSourceUrl(company: Company, finding: LeadConsent, pageUrl: string): string {
  if (pageUrl) return pageUrl;
  if (finding.country === "Canada") {
    const source = canadaEmailSource(finding);
    if (source.startsWith("https://")) return source;
  }
  // Card source URL: a pointer for the pending review, not consent evidence.
  return company.sourceUrl ?? "";
}

/** Drops evidence from the consent object so it is not an unexpected legal field. */
function splitArcherEvidence(value: unknown): { consent: unknown; evidence: unknown } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { consent: value, evidence: undefined };
  const row = { ...(value as Record<string, unknown>) };
  const evidence = row.evidence;
  delete row.evidence;
  return { consent: row, evidence };
}

/** Archer checkedOn is converted to the Edmonton calendar date before readConsentWrite. The future-date rule is unchanged. */
function adjustArcherCheckedOn(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const row = { ...(value as Record<string, unknown>) };
  if ("checkedOn" in row) row.checkedOn = checkedOnInEdmonton(row.checkedOn);
  return row;
}

async function optedOutOf(redis: NonNullable<Awaited<ReturnType<typeof getRedisClient>>>, company: Company) {
  try {
    const { loadDoNotContact } = await import("./leads-hunter.ts");
    const { dncBlocks } = await import("./hunter-phase.ts");
    const entries = await loadDoNotContact(redis as never);
    return dncBlocks(entries, company.domain, company.email, edmontonToday(consentClockDate()));
  } catch (error) {
    console.warn(
      JSON.stringify({
        consent: "pending-opt-out-unread",
        cardId: company.id,
        error: error instanceof Error ? error.message : "unread",
      }),
    );
    return false;
  }
}
