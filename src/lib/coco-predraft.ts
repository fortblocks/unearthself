/**
 * After leads are filed and scored, draft a few of them.
 * Today's cards come first. Older contact-ready cards in the lookback window follow.
 * Queued, rate-limited, and skipped once the monthly cap is spent.
 * Nothing here sends mail. Approve still belongs to Christopher.
 */

import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { cocoLetter, isSourcedFact, letterSpecifics, NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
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
import { daysBetween, edmontonToday, type Company } from "./lead-score.ts";

/** How many cards one pass may draft. Later passes, including after the day's last Hunter run, take the rest. */
export const COCO_PREDRAFT_BURST = 4;

/** Passes one predraft call may take. 12 bursts cover the daily contact-ready ceiling. */
export const COCO_PREDRAFT_MAX_PASSES = 12;

/**
 * Edmonton days, including today, that predraft will still take an undrafted contact-ready card.
 * Change this number to widen or narrow the window.
 */
export const PREDRAFT_LOOKBACK_DAYS = 7;

/**
 * The step a stored predraft wakes.
 * The default is Coco. A later research step can replace this without rewriting the pass.
 */
export type PredraftWakeTarget = {
  name: string;
  wake: (cardId: string, fetchImpl?: WakeFetch) => Promise<{ called: boolean; status: number }>;
};

export const cocoPredraftWake: PredraftWakeTarget = {
  name: "coco",
  wake: wakeCocoDraft,
};

/** Wake predraft calls. Archer is not wired. */
export function predraftWakeTarget(): PredraftWakeTarget {
  return cocoPredraftWake;
}

export function predraftCounterKey(today: string) {
  return `unearth:coco:predraft:v1:${today}`;
}

function filedInPredraftWindow(filedOn: string | undefined, today: string) {
  if (!filedOn) return false;
  const age = daysBetween(today, filedOn);
  if (age == null || age < 0) return false;
  return age < PREDRAFT_LOOKBACK_DAYS;
}

/** Coco already posted a draft or a skip. Pending from the wake is not an answer. */
function cocoAlreadyAnswered(company: Company, record: OutreachRecord | null) {
  if (company.cocoDraft === "drafted") return true;
  if (!record) return false;
  return record.events.some((event) => event.type === "drafted" || event.type === "draft_skipped");
}

/**
 * Shared eligibility for a site predraft and for Needs research.
 * Drafting and the wake also require isSourcedFact. Needs research keeps every other candidate.
 */
function predraftCandidate(
  company: Company,
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
) {
  if (!filedInPredraftWindow(company.filedOn, today)) return false;
  if (company.cocoDraft === "checked") return false;
  if (typeof company.hunterScore !== "number") return false;
  if (company.review === "skipped" || company.review === "expired-unreviewed") return false;
  if (!isContactReady(company) || !leadOnDesk(company)) return false;
  const record = records.get(company.id) ?? null;
  if (record?.draftSkipped?.reason === NEEDS_RESEARCH_REASON) return false;
  if (cocoAlreadyAnswered(company, record)) return false;
  if (cocoBlockReasons(company, record, dnc, today).length > 0) return false;
  if (record?.draftRejected?.check) return false;
  if (record?.firstSentAt || record?.sendApproved || (record?.touches ?? 0) > 0) return false;
  const draft = record?.drafts?.["1"];
  if (draft?.subject || draft?.body || draft?.editedBody) return false;
  return true;
}

/** Today's cards first. Then higher scores. The oldest filing date is last. */
function comparePredraft(today: string) {
  return (a: Company, b: Company) => {
    const aToday = a.filedOn === today ? 0 : 1;
    const bToday = b.filedOn === today ? 0 : 1;
    if (aToday !== bToday) return aToday - bToday;
    const score = (b.hunterScore ?? 0) - (a.hunterScore ?? 0);
    if (score !== 0) return score;
    const filed = (b.filedOn ?? "").localeCompare(a.filedOn ?? "");
    if (filed !== 0) return filed;
    return a.id.localeCompare(b.id);
  };
}

function uniqueById(companies: readonly Company[]) {
  const seen = new Set<string>();
  const unique: Company[] = [];
  for (const company of companies) {
    if (seen.has(company.id)) continue;
    seen.add(company.id);
    unique.push(company);
  }
  return unique;
}

function voiceCheckedLetter(company: Company, letter: { subject: string; body: string } | null) {
  if (!letter) return null;
  if (!humanizerCheck(letter.subject, letter.body, letterSpecifics(company)).pass) return null;
  return letter;
}

/**
 * A letter the site may file. It uses the same sourced-fact rule as cleanup and the wake.
 * A description, a website line, markup, or an org/industry/place sentence is not enough.
 * Colour from a description is kept only when the voice check still passes.
 */
export function approvableLetter(company: Company) {
  if (!isSourcedFact(company)) return null;
  const coloured = voiceCheckedLetter(company, cocoLetter(company));
  if (coloured) return coloured;
  return voiceCheckedLetter(company, cocoLetter(company, { colour: false }));
}

export function selectPredraftCompanies(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
) {
  return uniqueById(
    companies
      .filter((company) => predraftCandidate(company, records, dnc, today) && isSourcedFact(company) && approvableLetter(company))
      .sort(comparePredraft(today)),
  );
}

/** Contact-ready cards with nothing specific to quote. They are marked, not drafted. */
export function selectNeedsResearchCompanies(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
) {
  return uniqueById(
    companies
      .filter((company) => predraftCandidate(company, records, dnc, today) && !approvableLetter(company))
      .sort(comparePredraft(today)),
  );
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
 * Drafts scored leads in the lookback window, one burst at a time, until the queue is empty or a cap is spent.
 * A later call picks up whatever this call left, including a call after Hunter has stopped for the day.
 * Each card is taken at most once in the call. The wake is the configured target. The default is Coco.
 */
export async function predraftFiledLeads(options?: {
  today?: string;
  fetchImpl?: WakeFetch;
  maxPasses?: number;
  wake?: PredraftWakeTarget;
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
  const needsResearch: string[] = [];
  for (const company of selectNeedsResearchCompanies(book.companies, freshRecords, dnc, today)) {
    const marked = await markNeedsResearch(company.id);
    if (marked) needsResearch.push(company.id);
  }
  const drafted: string[] = [];
  const flagged: string[] = [];
  const handled = new Set<string>();
  const wake = options?.wake ?? predraftWakeTarget();
  const passes = Math.max(1, options?.maxPasses ?? COCO_PREDRAFT_MAX_PASSES);
  let stopped: PredraftResult["stopped"] = "";
  let halt = false;
  for (let pass = 0; pass < passes && !halt; pass += 1) {
    const afterMarks = await readOutreachMap(redis);
    const waiting = selectPredraftCompanies(book.companies, afterMarks, dnc, today)
      .filter((company) => !handled.has(company.id))
      .slice(0, COCO_PREDRAFT_BURST);
    if (waiting.length === 0) break;
    for (const company of waiting) {
      if (handled.has(company.id)) continue;
      const reserved = await reserveCounter(redis, predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET);
      if (!reserved.allowed) {
        stopped = "cap";
        halt = true;
        break;
      }
      handled.add(company.id);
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
      if (!isSourcedFact(company)) continue;
      await wake.wake(company.id, options?.fetchImpl);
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
