/**
 * After the day's leads are filed and scored, draft a few of them.
 * Queued, rate-limited, and skipped once the monthly cap is spent.
 * Nothing here sends mail. Approve still belongs to Christopher.
 */

import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { cardHasNothingSourced } from "./coco-draft.ts";
import { cocoLetter, letterSpecifics, NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
import { humanizerCheck } from "./humanizer.ts";
import { isContactReady } from "./hunter-cap.ts";
import {
  COCO_PREDRAFT_BY,
  clearLeakedDrafts,
  clearUnsourcedSitePredrafts,
  cocoBlockReasons,
  markNeedsResearch,
  readOutreachMap,
  storeBackgroundDraft,
  wakeCocoDraft,
  type OutreachRecord,
  type WakeFetch,
} from "./hunter-outreach.ts";
import {
  capSpend,
  monthlyCapState,
  monthSpendFromCounts,
  reserveCounter,
  spendCounterKey,
  spendEstimateKey,
  spendTicksKey,
  type DncEntry,
} from "./hunter-phase.ts";
import { leadOnDesk } from "./lead-card-view.ts";
import { getRedisClient, loadBook, type LeadsRedis } from "./leads-book.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import { edmontonToday, type Company } from "./lead-score.ts";

/** How many cards one pass may draft. Later passes, including after the day's last Hunter run, take the rest. */
export const COCO_PREDRAFT_BURST = 4;

/** Passes one predraft call may take. 12 bursts cover the daily contact-ready ceiling. */
export const COCO_PREDRAFT_MAX_PASSES = 12;

export function predraftCounterKey(today: string) {
  return `unearth:coco:predraft:v1:${today}`;
}

/** First failing predraftCandidate condition. Empty when the card is still a candidate. */
export type PredraftGate =
  | "notToday"
  | "noScore"
  | "skipped"
  | "expired"
  | "notContactReady"
  | "notOnDesk"
  | "needsResearch"
  | "cocoBlockReasons"
  | "rejected"
  | "sent"
  | "hasDraft";

/** First failing letter condition. Empty when the letter can be filed. */
export type LetterGate = "unsourced" | "letterFailed" | "voiceFailed";

export type PredraftGateCounts = Record<PredraftGate | LetterGate | "predraftConsidered", number>;

/**
 * The same checks as predraftCandidate, in the same order, named for the condition that fails.
 * notContactReady is tested before notOnDesk, matching the short-circuit of that or.
 * skipped and expired are the two review values of the same check.
 */
export function predraftBlock(
  company: Company,
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
): PredraftGate | "" {
  if (company.filedOn !== today) return "notToday";
  if (typeof company.hunterScore !== "number") return "noScore";
  if (company.review === "skipped") return "skipped";
  if (company.review === "expired-unreviewed") return "expired";
  if (!isContactReady(company)) return "notContactReady";
  if (!leadOnDesk(company)) return "notOnDesk";
  const record = records.get(company.id) ?? null;
  if (record?.draftSkipped?.reason === NEEDS_RESEARCH_REASON) return "needsResearch";
  if (cocoBlockReasons(company, record, dnc, today).length > 0) return "cocoBlockReasons";
  if (record?.draftRejected?.check) return "rejected";
  if (record?.firstSentAt || record?.sendApproved || (record?.touches ?? 0) > 0) return "sent";
  const draft = record?.drafts?.["1"];
  if (draft?.subject || draft?.body || draft?.editedBody) return "hasDraft";
  return "";
}

function predraftCandidate(
  company: Company,
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
) {
  return predraftBlock(company, records, dnc, today) === "";
}

/**
 * A letter the site may file. It needs a real sourced fact and the same voice check Approve wording uses.
 * No hook, no dated signal, and nothing else sourced means skip. A composed sentence is not a source.
 */
function reviewedLetter(company: Company): { letter: { subject: string; body: string } | null; block: LetterGate | "" } {
  if (cardHasNothingSourced(company)) return { letter: null, block: "unsourced" };
  const letter = cocoLetter(company);
  if (!letter) return { letter: null, block: "letterFailed" };
  if (!humanizerCheck(letter.subject, letter.body, letterSpecifics(company)).pass) return { letter: null, block: "voiceFailed" };
  return { letter, block: "" };
}

export function approvableLetter(company: Company) {
  return reviewedLetter(company).letter;
}

export function letterBlock(company: Company): LetterGate | "" {
  return reviewedLetter(company).block;
}

/** Every card is counted once, at the first gate that stops it. */
export function countPredraftBook(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
): PredraftGateCounts {
  const counts: PredraftGateCounts = {
    predraftConsidered: companies.length,
    notToday: 0,
    noScore: 0,
    skipped: 0,
    expired: 0,
    notContactReady: 0,
    notOnDesk: 0,
    needsResearch: 0,
    cocoBlockReasons: 0,
    rejected: 0,
    sent: 0,
    hasDraft: 0,
    unsourced: 0,
    letterFailed: 0,
    voiceFailed: 0,
  };
  for (const company of companies) {
    const gate = predraftBlock(company, records, dnc, today);
    if (gate) {
      counts[gate] += 1;
      continue;
    }
    const letter = letterBlock(company);
    if (letter) counts[letter] += 1;
  }
  return counts;
}

/** Counts written by one predraft pass. capped, drafted, and cocoWoken are what this pass did. */
export type PredraftFunnelCounts = PredraftGateCounts & {
  day: string;
  capped: number;
  drafted: number;
  cocoWoken: number;
};

export function selectPredraftCompanies(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
) {
  return companies
    .filter((company) => predraftCandidate(company, records, dnc, today) && approvableLetter(company))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Contact-ready cards with nothing specific to quote. They are marked, not drafted. */
export function selectNeedsResearchCompanies(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
) {
  return companies
    .filter((company) => predraftCandidate(company, records, dnc, today) && !approvableLetter(company))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function spentDollars(redis: LeadsRedis, month: string) {
  const cents = Number(await redis.get<string>(spendCounterKey(month)));
  const ticks = Number(await redis.get<string>(spendTicksKey(month)));
  const estimate = Number(await redis.get<string>(spendEstimateKey(month)));
  return capSpend(
    monthSpendFromCounts(
      Number.isFinite(cents) ? cents : 0,
      Number.isFinite(ticks) ? ticks : 0,
      Number.isFinite(estimate) ? estimate : 0,
    ),
  );
}

export type PredraftResult = {
  drafted: string[];
  flagged: string[];
  needsResearch: string[];
  stopped: "" | "spend" | "cap";
};

/** Hunter skipped the hunt. Drafting still runs, including after the last run of the Edmonton day. */
export function predraftFollowsHunter(result: { ok: boolean; skipped?: string }) {
  if (result.skipped === "killed" || result.skipped === "busy") return false;
  return true;
}

/**
 * Drafts today's scored leads, one burst at a time, until the queue is empty or the daily cap is spent.
 * A later call picks up whatever this call left, including a call after Hunter has stopped for the day.
 * Wakes Coco only for a letter that passed the check, and only through the existing webhook.
 */
export async function predraftFiledLeads(options?: {
  today?: string;
  fetchImpl?: WakeFetch;
  maxPasses?: number;
  /** Filled with counts. Omitting it leaves the pass as it was. */
  funnel?: PredraftFunnelCounts;
}): Promise<PredraftResult> {
  const empty: PredraftResult = { drafted: [], flagged: [], needsResearch: [], stopped: "" };
  const redis = await getRedisClient();
  if (!redis) return empty;
  const today = options?.today ?? edmontonToday();
  await clearLeakedDrafts();
  await clearUnsourcedSitePredrafts();
  let spent: number | null = null;
  try {
    spent = await spentDollars(redis, today.slice(0, 7));
  } catch {
    spent = null;
  }
  const cap = monthlyCapState(spent);
  if (cap === "stop" || cap === "unknown") return { ...empty, stopped: "spend" };
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return empty;
  const dnc = await loadDoNotContact(redis);
  const refreshed = await loadBook();
  const book = refreshed.storage === "redis" ? refreshed.book : loaded.book;
  const freshRecords = await readOutreachMap(redis);
  if (options?.funnel) {
    options.funnel.day = today;
    Object.assign(options.funnel, countPredraftBook(book.companies, freshRecords, dnc, today));
  }
  const needsResearch: string[] = [];
  for (const company of selectNeedsResearchCompanies(book.companies, freshRecords, dnc, today)) {
    const marked = await markNeedsResearch(company.id);
    if (marked) needsResearch.push(company.id);
  }
  const drafted: string[] = [];
  const flagged: string[] = [];
  let cocoWoken = 0;
  const passes = Math.max(1, options?.maxPasses ?? COCO_PREDRAFT_MAX_PASSES);
  let stopped: PredraftResult["stopped"] = "";
  let halt = false;
  for (let pass = 0; pass < passes && !halt; pass += 1) {
    const afterMarks = await readOutreachMap(redis);
    const waiting = selectPredraftCompanies(book.companies, afterMarks, dnc, today).slice(0, COCO_PREDRAFT_BURST);
    if (waiting.length === 0) break;
    for (const company of waiting) {
      const reserved = await reserveCounter(redis, predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET);
      if (!reserved.allowed) {
        stopped = "cap";
        halt = true;
        break;
      }
      const letter = approvableLetter(company);
      if (!letter) {
        await redis.decr(predraftCounterKey(today));
        const marked = await markNeedsResearch(company.id);
        if (marked) needsResearch.push(company.id);
        continue;
      }
      const outcome = await storeBackgroundDraft({ company, subject: letter.subject, body: letter.body });
      if (outcome === "skipped" || outcome === "unavailable") {
        await redis.decr(predraftCounterKey(today));
        if (outcome === "unavailable") {
          halt = true;
          break;
        }
        continue;
      }
      if (outcome === "flagged") {
        flagged.push(company.id);
        continue;
      }
      drafted.push(company.id);
      const wake = await wakeCocoDraft(company.id, options?.fetchImpl);
      if (wake.called && wake.status >= 200 && wake.status < 300) cocoWoken += 1;
    }
  }
  if (options?.funnel) {
    options.funnel.drafted = drafted.length;
    options.funnel.cocoWoken = cocoWoken;
    options.funnel.capped = 0;
    if (stopped === "cap") {
      const latest = await readOutreachMap(redis);
      options.funnel.capped = selectPredraftCompanies(book.companies, latest, dnc, today).length;
    }
  }
  console.info(
    JSON.stringify({
      coco: "predraft",
      by: COCO_PREDRAFT_BY,
      drafted: drafted.length,
      flagged: flagged.length,
      needsResearch: needsResearch.length,
      stopped,
    }),
  );
  return { drafted, flagged, needsResearch, stopped };
}
