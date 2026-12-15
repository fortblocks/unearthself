/**
 * Read-only view for the Hunter bot in Grok Bot.
 * GET /api/hunter/read with Authorization: Bearer $HUNTER_READ_TOKEN.
 * The token is not logged. The response has no secrets and writes nothing.
 * With no limit, cursor, offset, or date, the snapshot stays the first 40 cards, and each card includes its book id.
 * Each card includes emailSource and emailProvenance: Apollo reveal, a site page, or another source, plus the source and date fields stored on the card.
 * The email address, name, and title stay off this view.
 * limit, cursor, offset, and date page the same list, up to 200 cards a page, and can keep one filedOn day.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { HUNTER_SIGNALS } from "../data/hunter-profile.ts";
import { consentDesk } from "./lead-consent.ts";
import { getRedisClient, loadBook } from "./leads-book.ts";
import { edmontonToday, type Company, type PackMeta } from "./lead-score.ts";
import { isStoredJudgment } from "./buyer-judgment.ts";
import { countsForToday, isContactReady } from "./hunter-cap.ts";
import { HUNTER_DAY_RUN_WINDOW, newCardsFiledOnDay, readHunterRuns, type HunterRunEntry } from "./hunter-runs.ts";
import { addDays, capSpend, methodStats, monthSpendFromCounts, spendCounterKey, spendEstimateKey, spendTicksKey } from "./hunter-phase.ts";
import { HUNTER_CAMPAIGN_KEY, loadCampaignState, segmentById, weekStartMonday } from "./hunter-campaign.ts";
import { briefSegmentFromQuery, briefSegmentLabel, hunterUsesPeopleSearch, loadHunterState } from "./leads-hunter.ts";
import { countExpiredBook } from "./expired-book.ts";
import { describeFeed } from "./hunter-feed.ts";
import { explicitDailyRevealLowers, hunterCycleAllowance, hunterCyclePushEnd, hunterCycleResetDay, hunterFeedNightly, hunterRevealCapCeiling, hunterWeekdayCapCeiling } from "./hunter-config.ts";
import { apolloCreditCap } from "./apollo.ts";
import { apolloCycleCreditKey, cycleBounds, cycleCreditsUsed, isHeldReview, revealCapSnapshot } from "./hunter-people.ts";
import { parseOutcomeMonth, readLeadOutcomes } from "./lead-outcomes.ts";
import { isTestCard } from "./test-card.ts";

export { briefSegmentFromQuery };

const NO_STORE = { "cache-control": "no-store" };

/** New routes refuse a token that is missing or shorter than this. The read snapshot does not. */
export const TOKEN_MIN_LENGTH = 32;

/** First page of the snapshot when the caller passes no page params. */
const DEFAULT_SNAPSHOT_CARDS = 40;

/** Largest `limit` the snapshot will return in one response. */
const MAX_SNAPSHOT_CARDS = 200;

class HunterReadParamError extends Error {
  readonly field: string;
  constructor(field: string) {
    super(`invalid ${field}`);
    this.name = "HunterReadParamError";
    this.field = field;
  }
}

type SnapshotCardsQuery = {
  paged: boolean;
  limit: number;
  offset: number;
  cursor: string | null;
  date: string | null;
};

const UNPAGED_SNAPSHOT: SnapshotCardsQuery = {
  paged: false,
  limit: DEFAULT_SNAPSHOT_CARDS,
  offset: 0,
  cursor: null,
  date: null,
};

function readSnapshotInteger(raw: string, field: string, min: number, max: number) {
  if (!/^\d{1,16}$/.test(raw)) throw new HunterReadParamError(field);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new HunterReadParamError(field);
  return value;
}

function readSnapshotDate(raw: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new HunterReadParamError("date");
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5, 7));
  const day = Number(raw.slice(8, 10));
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    throw new HunterReadParamError("date");
  }
  return raw;
}

/** Snapshot list params. Absent params keep the original 40-card body. */
function snapshotCardsQuery(params: URLSearchParams): SnapshotCardsQuery {
  const hasLimit = params.has("limit");
  const hasOffset = params.has("offset");
  const hasCursor = params.has("cursor");
  const hasDate = params.has("date");
  if (!hasLimit && !hasOffset && !hasCursor && !hasDate) return UNPAGED_SNAPSHOT;
  if (hasCursor && hasOffset) throw new HunterReadParamError("offset");
  const limit = hasLimit ? readSnapshotInteger(params.get("limit") ?? "", "limit", 1, MAX_SNAPSHOT_CARDS) : DEFAULT_SNAPSHOT_CARDS;
  const offset = hasOffset ? readSnapshotInteger(params.get("offset") ?? "", "offset", 0, Number.MAX_SAFE_INTEGER) : 0;
  let cursor: string | null = null;
  if (hasCursor) {
    cursor = params.get("cursor") ?? "";
    if (!cursor || cursor.length > 700) throw new HunterReadParamError("cursor");
  }
  const date = hasDate ? readSnapshotDate(params.get("date") ?? "") : null;
  return { paged: true, limit, offset, cursor, date };
}

const CARD_VIEWS = new Set(["qualifying", "in-sequence", "outreach", "card", "queued"]);

/** Constant-time compare for a token that is long enough to be configured. Shorter tokens never match. */
export function bearerConfigured(header: string | null, raw: string | undefined) {
  const token = (raw ?? "").trim();
  if (token.length < TOKEN_MIN_LENGTH) return false;
  return hunterReadAuthorized(header, token);
}

/** Constant-time compare. A missing token never matches. */
export function hunterReadAuthorized(header: string | null, token: string) {
  const expected = token.trim();
  if (!expected) return false;
  const presented = (header ?? "").trim();
  const value = /^bearer\s+/i.test(presented) ? presented.replace(/^bearer\s+/i, "").trim() : "";
  const left = createHash("sha256").update(value).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export async function handleHunterRead(request: Request) {
  if (request.method !== "GET") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: NO_STORE });
  }
  let url: URL | null = null;
  try {
    url = new URL(request.url);
  } catch {
    url = null;
  }
  const view = url?.searchParams.get("view")?.trim() ?? "";
  if (!view || view === "snapshot" || view === "weekly" || view === "outcomes") {
    const token = process.env.HUNTER_READ_TOKEN ?? "";
    if (!hunterReadAuthorized(request.headers.get("authorization"), token)) {
      return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    try {
      if (view === "outcomes") {
        const parsed = parseOutcomeMonth(url?.searchParams.get("month") ?? null);
        if ("error" in parsed) throw new HunterReadParamError("month");
        return Response.json(
          { month: parsed.month, outcomes: await readLeadOutcomes(parsed.month) },
          { status: 200, headers: NO_STORE },
        );
      }
      if (view === "weekly") {
        return Response.json(await readHunterWeekly(), { status: 200, headers: NO_STORE });
      }
      const query = snapshotCardsQuery(url?.searchParams ?? new URLSearchParams());
      return Response.json(await readHunterSnapshot(new Date(), query), { status: 200, headers: NO_STORE });
    } catch (error) {
      if (error instanceof HunterReadParamError) {
        return Response.json({ error: "invalid", field: error.field }, { status: 400, headers: NO_STORE });
      }
      return Response.json({ error: "Unavailable", retryable: true }, { status: 503, headers: NO_STORE });
    }
  }
  if (!CARD_VIEWS.has(view)) {
    return Response.json({ error: "invalid", field: "view" }, { status: 400, headers: NO_STORE });
  }
  if (!bearerConfigured(request.headers.get("authorization"), process.env.HUNTER_CARDS_TOKEN)) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }
  try {
    const { handleCardRead } = await import("./hunter-outreach.ts");
    return await handleCardRead(new URL(request.url));
  } catch {
    return Response.json({ error: "Unavailable", retryable: true }, { status: 503, headers: NO_STORE });
  }
}

export async function readHunterSnapshot(now = new Date(), query: SnapshotCardsQuery = UNPAGED_SNAPSHOT) {
  const today = edmontonToday(now);
  const state = await loadHunterState();
  const counts = countsForToday(state, today);
  const redis = await getRedisClient();
  const month = today.slice(0, 7);
  const cents = Number(redis ? await redis.get<string>(spendCounterKey(month)) : 0);
  const ticks = Number(redis ? await redis.get<string>(spendTicksKey(month)) : 0);
  const estimate = Number(redis ? await redis.get<string>(spendEstimateKey(month)) : 0);
  const spend = monthSpendFromCounts(
    Number.isFinite(cents) ? cents : 0,
    Number.isFinite(ticks) ? ticks : 0,
    Number.isFinite(estimate) ? estimate : 0,
  );
  const logged = await readHunterRuns(HUNTER_DAY_RUN_WINDOW);
  const day = tallyRunWindow(logged, today, today);
  let dayEstimate = 0;
  for (const run of logged) {
    const stamp = Date.parse(run.at);
    if (!Number.isFinite(stamp) || edmontonToday(new Date(stamp)) !== today) continue;
    if (Number.isFinite(run.estimatedDollars)) dayEstimate += run.estimatedDollars;
  }
  const contactReadyToday = counts.filedToday;
  const newCardsFiled = newCardsFiledOnDay(logged, today);
  const runs = logged.slice(0, 20).map((entry) => ({
    at: entry.at,
    run: entry.run,
    outcome: entry.outcome,
    calls: entry.modelCalls,
    candidates: entry.candidates,
    cardsFiled: entry.cardsFiled,
    contactReady: entry.contactReady,
    alarms: entry.alarms,
    outcomeNote: entry.error.replace(/https?:\/\/\S+/gi, "").slice(0, 180),
    dollars: entry.dollars,
    estimatedDollars: entry.estimatedDollars,
    funnel: entry.funnel,
  }));
  const book = redis ? await loadBook() : null;
  const companies = book?.book.companies ?? [];
  const resetDay = hunterCycleResetDay();
  const cycle = cycleBounds(today, resetDay);
  const cycleStored = Number(redis ? await redis.get<string | number>(apolloCycleCreditKey(cycle.start)) : 0) || 0;
  const reveal = revealCapSnapshot({
    today,
    peopleFirst: hunterUsesPeopleSearch(),
    used: cycleCreditsUsed(cycleStored, cycle.start),
    allowance: hunterCycleAllowance(),
    steady: apolloCreditCap(),
    ceiling: hunterRevealCapCeiling(),
    weekdayCeiling: hunterWeekdayCapCeiling(),
    pushEnd: hunterCyclePushEnd(),
    resetDay,
    lowerCaps: explicitDailyRevealLowers(),
  });
  const feed = describeFeed(companies, today, hunterFeedNightly());
  const ranked = rankSnapshotCards(companies, query.paged ? query.date : null);
  const page = sliceSnapshotCards(ranked, query);
  const body = {
    paused: state.paused,
    today: {
      date: today,
      calls: counts.callsToday,
      contactReadyToday,
      newCardsFiled,
      // Deprecated for one release. Alias of contactReadyToday (contact-ready gains), not new rows.
      // Archer is not in this repo. The Grok Bot read view may still read cardsFiled, so the alias stays.
      cardsFiled: contactReadyToday,
      cardsFiledToday: bookCardsOnDay(companies, today),
      spendActual: day.xaiSpend,
      spendEstimated: Math.round(dayEstimate * 10000) / 10000,
      spendTowardCap: Math.round((day.xaiSpend + dayEstimate) * 10000) / 10000,
      held: heldCardCounts(companies, today).today,
    },
    month: {
      spendActual: spend.actual,
      spendEstimated: spend.estimated,
      spendTowardCap: capSpend(spend),
      held: heldCardCounts(companies, today).month,
    },
    runs,
    cards: page.cards,
    expiredBook: countExpiredBook(companies, today),
    feed: {
      nightly: hunterFeedNightly(),
      held: feed.held,
      fedTonight: feed.fedTonight,
      shortfall: feed.shortfall,
    },
    reveal,
  };
  if (!query.paged) return body;
  return {
    ...body,
    total: page.total,
    limit: page.limit,
    offset: page.offset,
    nextCursor: page.nextCursor,
    date: query.date,
  };
}

function shownFiledOn(company: { filedOn?: string; scoutBatch?: string }) {
  return company.filedOn ?? company.scoutBatch ?? "";
}

type EmailProvenance = {
  kind: "" | "apollo-reveal" | "site" | "other";
  contactSource?: "Apollo" | "Public page";
  via?: "Public page" | "Apollo";
  url?: string;
  seenOn?: string;
  sourceDate?: string;
  contactRetrievedOn?: string;
  apolloUpdatedOn?: string;
  apolloCheckedOn?: string;
  apolloPersonId?: string;
};

/** Where the stored email came from. The address itself is not included. */
function emailProvenance(company: Company): EmailProvenance {
  const source = (company.emailSource ?? "").trim();
  const field = company.fieldSources?.email;
  const page = /^https?:\/\//i.test(source);
  const apolloMarked = source === "Apollo" || (!page && (company.contactSource === "Apollo" || field?.via === "Apollo"));
  const siteMarked = page || company.contactSource === "Public page" || field?.via === "Public page";
  const kind: EmailProvenance["kind"] = apolloMarked ? "apollo-reveal" : siteMarked ? "site" : source ? "other" : "";
  const provenance: EmailProvenance = { kind };
  if (company.contactSource) provenance.contactSource = company.contactSource;
  if (field?.via) provenance.via = field.via;
  if (field?.url) provenance.url = field.url;
  if (field?.seenOn) provenance.seenOn = field.seenOn;
  if (field?.sourceDate) provenance.sourceDate = field.sourceDate;
  if (company.contactRetrievedOn) provenance.contactRetrievedOn = company.contactRetrievedOn;
  if (company.apolloUpdatedOn) provenance.apolloUpdatedOn = company.apolloUpdatedOn;
  if (company.apolloCheckedOn) provenance.apolloCheckedOn = company.apolloCheckedOn;
  if (company.apolloPersonId) provenance.apolloPersonId = company.apolloPersonId;
  return provenance;
}

/** Public card. `id` is the book id POST /api/hunter/archer accepts as `cardId`. */
function snapshotCard(company: Company) {
  return {
    id: company.id,
    org: company.org,
    domain: company.domain,
    status: company.review ?? "unreviewed",
    score: company.hunterScore ?? null,
    filedOn: shownFiledOn(company),
    pipeline: company.pipeline ?? "",
    place: company.place ?? "",
    consentGaps: consentDesk(company).lines.filter((line) => line.missing).map((line) => line.label),
    emailSource: company.emailSource ?? "",
    emailProvenance: emailProvenance(company),
    ...readCardFields(company),
  };
}

function snapshotCursorKey(row: { index: number; company: Company }) {
  return JSON.stringify([row.index, row.company.id, row.company.domain]);
}

function encodeSnapshotCursor(key: string) {
  return Buffer.from(key, "utf8").toString("base64url");
}

function decodeSnapshotCursor(cursor: string) {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(cursor)) return null;
  try {
    const text = Buffer.from(cursor, "base64url").toString("utf8");
    if (!text || text.length > 500) return null;
    return text;
  } catch {
    return null;
  }
}

/** Contact-ready cards first, then book order. A date keeps cards whose returned filedOn matches. */
function rankSnapshotCards(companies: Company[], date: string | null) {
  const ranked = companies
    .map((company, index) => ({ company, index }))
    .filter(({ company }) => !isTestCard(company))
    .filter(({ company }) => company.source === "hunter" || company.source === "scout" || company.hunterScore != null);
  const filtered = date == null ? ranked : ranked.filter(({ company }) => shownFiledOn(company) === date);
  filtered.sort((a, b) => {
    const ready = Number(contactStatus(b.company) === "contact-ready") - Number(contactStatus(a.company) === "contact-ready");
    if (ready !== 0) return ready;
    return a.index - b.index;
  });
  return filtered;
}

function sliceSnapshotCards(rows: { company: Company; index: number }[], query: SnapshotCardsQuery) {
  let start = 0;
  const limit = query.paged ? query.limit : DEFAULT_SNAPSHOT_CARDS;
  if (query.paged && query.cursor) {
    const key = decodeSnapshotCursor(query.cursor);
    if (!key) throw new HunterReadParamError("cursor");
    const found = rows.findIndex((row) => snapshotCursorKey(row) === key);
    if (found < 0) throw new HunterReadParamError("cursor");
    start = found + 1;
  } else if (query.paged) {
    start = query.offset;
  }
  const slice = rows.slice(start, start + limit);
  const last = slice.at(-1);
  const more = start + slice.length < rows.length;
  return {
    cards: slice.map(({ company }) => snapshotCard(company)),
    total: rows.length,
    limit,
    offset: start,
    nextCursor: more && last ? encodeSnapshotCursor(snapshotCursorKey(last)) : null,
  };
}

export type ReviewedCounts = {
  approved: number;
  skipped: number;
  expired: number;
  unreviewed: number;
};

export type OutcomeCounts = {
  cardsFiled: number;
  contactReady: number;
  reviewed: ReviewedCounts;
  sent: number;
  replied: number;
  booked: number;
  won: number;
  lost: number;
};

export type WeekWindow = { start: string; end: string };

/** Monday-Sunday weeks in America/Edmonton, using the same Monday the campaign uses. */
export function edmontonWeekRanges(today: string): { weekStart: string; weekToDate: WeekWindow; lastWeek: WeekWindow } {
  const weekStart = weekStartMonday(today);
  return {
    weekStart,
    weekToDate: { start: weekStart, end: today },
    lastWeek: { start: addDays(weekStart, -7), end: addDays(weekStart, -1) },
  };
}

export function dateInRange(iso: string, start: string, end: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && iso >= start && iso <= end;
}

export function hasNamedContact(card: { buyerName?: string; buyerTitle?: string; email?: string }) {
  return Boolean(card.buyerName?.trim() && card.buyerTitle?.trim() && card.email?.trim());
}

export function segmentIdFromQuery(query: string) {
  const match = /(?:^|\|)campaign:(tech|energy|professional|healthcare)(?:\||$)/.exec(query);
  return match?.[1] ?? "";
}

export function queueFromQuery(query: string) {
  const match = /(?:^|\|)queue:(cities|canada|us)(?:\||$)/.exec(query);
  return match?.[1] ?? "";
}

/** Profile signal ids stored on the card. Ids outside the Hunter profile are left out. */
export function profileHitIds(company: { profileHits?: { id: string }[] }) {
  const known = new Set(HUNTER_SIGNALS.map((signal) => signal.id));
  const ids: string[] = [];
  for (const hit of company.profileHits ?? []) {
    if (!known.has(hit.id) || ids.includes(hit.id)) continue;
    ids.push(hit.id);
  }
  return ids;
}

export function contactStatus(company: {
  buyerName?: string;
  buyerTitle?: string;
  email?: string;
  emailSource?: string;
  contactSource?: "Apollo" | "Public page";
  apolloPersonId?: string;
  apolloEmailStatus?: string;
  cardFlags?: string[];
  enrichment?: string;
  facts?: { sourceUrl: string }[];
  profileHits?: { sourceUrl: string }[];
  signals?: { sourceUrl: string }[];
}): "contact-ready" | "named" | "no-contact" {
  if (
    isContactReady({
      buyerName: company.buyerName ?? "",
      buyerTitle: company.buyerTitle ?? "",
      email: company.email ?? "",
      emailSource: company.emailSource ?? "",
      contactSource: company.contactSource,
      apolloPersonId: company.apolloPersonId,
      apolloEmailStatus: company.apolloEmailStatus,
      cardFlags: company.cardFlags,
      enrichment: company.enrichment === "enriched" || company.enrichment === "not-enriched" || company.enrichment === "no-signal" ? company.enrichment : undefined,
      profileHits: company.profileHits,
      signals: company.signals,
    })
  ) {
    return "contact-ready";
  }
  if (company.buyerName?.trim() && company.buyerTitle?.trim()) return "named";
  return "no-contact";
}

const PACK_KEYS = ["clientClaim", "intakeLine", "angle", "segment", "leadFlag", "foundBy", "g2Stamp"] as const;

function storedPack(company: Company): PackMeta | undefined {
  const pack: PackMeta = {};
  const sources = [company.hook?.pack, ...(company.signals ?? []).map((signal) => signal.pack)];
  for (const source of sources) {
    if (!source) continue;
    for (const key of PACK_KEYS) {
      if (!pack[key] && source[key]) pack[key] = source[key];
    }
  }
  return Object.keys(pack).length > 0 ? pack : undefined;
}

function readCardFields(company: Company) {
  const query = company.lineage?.query ?? "";
  const reason = isStoredJudgment(company.buyerJudgment) ? company.buyerJudgment.reason : (company.why ?? "");
  const pack = storedPack(company);
  return {
    reason: reason.slice(0, 240),
    fitBand: company.fitRating?.band ?? "",
    segment: segmentIdFromQuery(query),
    queue: queueFromQuery(query),
    briefSegment: briefSegmentFromQuery(query),
    profileHits: profileHitIds(company),
    contactStatus: contactStatus(company),
    scoreParts: company.hunterBreak ?? null,
    ...(pack ? { pack } : {}),
  };
}

/** Held cards filed today, and held cards filed in the calendar month. Test cards stay out. */
export function heldCardCounts(companies: readonly { review?: string | null; filedOn?: string; scoutBatch?: string; isTestCard?: boolean }[], today: string) {
  const month = today.slice(0, 7);
  let todayHeld = 0;
  let monthHeld = 0;
  for (const company of companies) {
    if (isTestCard(company) || !isHeldReview(company.review)) continue;
    const on = company.filedOn || company.scoutBatch || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) continue;
    if (on === today) todayHeld += 1;
    if (on.slice(0, 7) === month) monthHeld += 1;
  }
  return { today: todayHeld, month: monthHeld };
}

/** Company rows dated today. Not the contact-ready counter. */
function bookCardsOnDay(companies: Company[], today: string) {
  return companies.filter((company) => !isTestCard(company) && (company.filedOn === today || company.scoutBatch === today)).length;
}

function emptyCounts(): OutcomeCounts {
  return {
    cardsFiled: 0,
    contactReady: 0,
    reviewed: { approved: 0, skipped: 0, expired: 0, unreviewed: 0 },
    sent: 0,
    replied: 0,
    booked: 0,
    won: 0,
    lost: 0,
  };
}

function addOutcome(counts: OutcomeCounts, card: Company) {
  counts.cardsFiled += 1;
  if (hasNamedContact(card)) counts.contactReady += 1;
  const review = card.review ?? "unreviewed";
  if (review === "approved") counts.reviewed.approved += 1;
  else if (review === "skipped") counts.reviewed.skipped += 1;
  else if (review === "expired-unreviewed") counts.reviewed.expired += 1;
  else counts.reviewed.unreviewed += 1;
  const pipeline = card.pipeline ?? "";
  if (pipeline === "sent" || pipeline === "replied" || pipeline === "booked" || pipeline === "won") counts.sent += 1;
  if (pipeline === "replied" || pipeline === "booked" || pipeline === "won") counts.replied += 1;
  if (pipeline === "booked" || pipeline === "won") counts.booked += 1;
  if (pipeline === "won") counts.won += 1;
  if (pipeline === "lost") counts.lost += 1;
}

function breakdown(rows: Map<string, OutcomeCounts>, labelFor: (id: string) => string) {
  return [...rows.entries()].map(([id, counts]) => ({ id, label: labelFor(id), ...counts }));
}

/** Card outcomes inside one Edmonton date window. Lookups and spend are not split here. */
export function tallyOutcomeCards(cards: Company[], start: string, end: string) {
  const counts = emptyCounts();
  const bySegment = new Map<string, OutcomeCounts>();
  const byBriefSegment = new Map<string, OutcomeCounts>();
  const bySector = new Map<string, OutcomeCounts>();
  const listed: {
    id: string;
    org: string;
    domain: string;
    segment: string;
    queue: string;
    briefSegment: string | null;
    profileHits: string[];
    industry: string;
    contactReady: boolean;
    filedOn: string;
    review: string;
    pipeline: string;
  }[] = [];
  for (const card of cards) {
    if (isTestCard(card)) continue;
    const filed = card.filedOn ?? "";
    const batch = card.scoutBatch ?? "";
    const on = /^\d{4}-\d{2}-\d{2}$/.test(filed) ? filed : /^\d{4}-\d{2}-\d{2}$/.test(batch) ? batch : "";
    if (!dateInRange(on, start, end)) continue;
    addOutcome(counts, card);
    const segment = segmentIdFromQuery(card.lineage?.query ?? "") || "unassigned";
    const brief = briefSegmentFromQuery(card.lineage?.query ?? "") || "unassigned";
    const industry = card.industry?.trim() || "unknown";
    const segmentRow = bySegment.get(segment) ?? emptyCounts();
    addOutcome(segmentRow, card);
    bySegment.set(segment, segmentRow);
    const briefRow = byBriefSegment.get(brief) ?? emptyCounts();
    addOutcome(briefRow, card);
    byBriefSegment.set(brief, briefRow);
    const sectorRow = bySector.get(industry) ?? emptyCounts();
    addOutcome(sectorRow, card);
    bySector.set(industry, sectorRow);
    listed.push({
      id: card.id,
      org: card.org,
      domain: card.domain,
      industry,
      contactReady: hasNamedContact(card),
      filedOn: on,
      review: card.review ?? "unreviewed",
      pipeline: card.pipeline ?? "",
      ...readCardFields(card),
      segment,
    });
  }
  return {
    counts,
    bySegment: breakdown(bySegment, (id) => (id === "unassigned" ? "Unassigned" : segmentById(id).label)),
    byBriefSegment: breakdown(byBriefSegment, briefSegmentLabel),
    bySector: breakdown(bySector, (id) => id),
    cards: listed,
  };
}

export function tallyRunWindow(runs: Pick<HunterRunEntry, "at" | "apolloReveals" | "dollars">[], start: string, end: string) {
  let apolloEmailLookups = 0;
  let xaiSpend = 0;
  for (const run of runs) {
    const stamp = Date.parse(run.at);
    if (!Number.isFinite(stamp)) continue;
    const day = edmontonToday(new Date(stamp));
    if (!dateInRange(day, start, end)) continue;
    if (Number.isFinite(run.apolloReveals) && run.apolloReveals > 0) apolloEmailLookups += run.apolloReveals;
    if (typeof run.dollars === "number" && Number.isFinite(run.dollars)) xaiSpend += run.dollars;
  }
  return { apolloEmailLookups, xaiSpend: Math.round(xaiSpend * 10000) / 10000 };
}

function withSpend(counts: OutcomeCounts, runs: Pick<HunterRunEntry, "at" | "apolloReveals" | "dollars">[], window: WeekWindow) {
  return { ...counts, window, ...tallyRunWindow(runs, window.start, window.end) };
}

/** Enough recent runs to cover the previous Edmonton week and the week so far. */
const WEEKLY_RUN_READ = 800;

/** Read-only Monday plan. The snapshot route stays the short view. */
export async function readHunterWeekly(now = new Date()) {
  const today = edmontonToday(now);
  const ranges = edmontonWeekRanges(today);
  const redis = await getRedisClient();
  const book = redis ? await loadBook() : null;
  const companies = book?.book.companies ?? [];
  const runs = await readHunterRuns(WEEKLY_RUN_READ);
  const last = tallyOutcomeCards(companies, ranges.lastWeek.start, ranges.lastWeek.end);
  const current = tallyOutcomeCards(companies, ranges.weekToDate.start, ranges.weekToDate.end);
  const campaign = loadCampaignState(redis ? await redis.get(HUNTER_CAMPAIGN_KEY) : null, today);
  const segment = segmentById(campaign.segmentId);
  const suggestion = segmentById(campaign.suggestionId || campaign.segmentId);
  const state = await loadHunterState();
  const month = today.slice(0, 7);
  const cents = Number(redis ? await redis.get<string>(spendCounterKey(month)) : 0);
  const ticks = Number(redis ? await redis.get<string>(spendTicksKey(month)) : 0);
  const estimate = Number(redis ? await redis.get<string>(spendEstimateKey(month)) : 0);
  const spend = monthSpendFromCounts(
    Number.isFinite(cents) ? cents : 0,
    Number.isFinite(ticks) ? ticks : 0,
    Number.isFinite(estimate) ? estimate : 0,
  );
  return {
    today: {
      date: today,
      cardsFiledToday: bookCardsOnDay(companies, today),
      contactReadyToday: countsForToday(state, today).filedToday,
      held: heldCardCounts(companies, today).today,
    },
    weekStart: ranges.weekStart,
    previousWeek: ranges.lastWeek,
    campaign: {
      segmentId: segment.id,
      segment: segment.label,
      source: campaign.segmentSource === "hunter" ? "Hunter's choice" : "Build",
      suggestionId: suggestion.id,
      suggestion: suggestion.label,
      suggestionReason: campaign.suggestionReason,
      planNote: campaign.planNote,
      split: { canada: campaign.split.canada, us: campaign.split.us },
      splitReason: campaign.splitReason,
      weights: campaign.weights,
      weightNote: campaign.weightNote,
      canadaSize: campaign.canadaSize,
      usSize: campaign.usSize,
      nextPage: campaign.nextPage,
      pagesPulled: campaign.pagesPulled,
      exhausted: campaign.exhausted,
      seenCount: campaign.seenIds.length,
      switches: campaign.switches,
    },
    lastWeek: withSpend(last.counts, runs, ranges.lastWeek),
    weekToDate: withSpend(current.counts, runs, ranges.weekToDate),
    bySegment: { lastWeek: last.bySegment, weekToDate: current.bySegment },
    byBriefSegment: { lastWeek: last.byBriefSegment, weekToDate: current.byBriefSegment },
    bySector: { lastWeek: last.bySector, weekToDate: current.bySector },
    methods: methodStats(companies, spend.actual),
    paused: state.paused,
    cards: [...last.cards, ...current.cards],
  };
}
