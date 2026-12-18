/**
 * After leads are filed and scored, draft a few of them.
 * Today's cards come first. Older contact-ready cards in the lookback window follow.
 * Queued, rate-limited, and skipped once the monthly cap is spent.
 * Nothing here sends mail. Send All is the only send.
 */

import { HUNTER_DAILY_CARD_TARGET, countryHoldReason } from "../data/hunter-profile.ts";
import { countApolloUnverified } from "./apollo-unverified.ts";
import { archerWebhookConfigured, wakeArcherResearch } from "./archer-wake.ts";
import { cocoLetter, isSourcedFact, letterSpecifics, NEEDS_RESEARCH_REASON, noHookLetter, noHookLetterReference } from "./coco-letter.ts";
import { noHookSlotFilled } from "./coco-no-hook.ts";
import { humanizerCheck } from "./humanizer.ts";
import { isContactReady } from "./hunter-cap.ts";
import { hasUsableEmail } from "./usable-email.ts";
import {
  COCO_PREDRAFT_BY,
  clearLeakedDrafts,
  clearUnsourcedSitePredrafts,
  cocoBlockReasons,
  clearNeedsResearch,
  markNeedsResearch,
  noteArcherWoken,
  noteResearchedNoFact,
  readOutreachMap,
  replaceUnsentNoHookDraft,
  settleStaleNoHookDraft,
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
import { isTestCard } from "./test-card.ts";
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
 * Sourced cards use Coco. Needs-research cards with a verified contact use Archer.
 */
export type PredraftWakeTarget = {
  name: string;
  wake: (cardId: string, fetchImpl?: WakeFetch) => Promise<{ called: boolean; status: number }>;
};

export const cocoPredraftWake: PredraftWakeTarget = {
  name: "coco",
  wake: wakeCocoDraft,
};

/** Archer, for a contact-ready card that still has nothing isSourcedFact can quote. */
export const archerPredraftWake: PredraftWakeTarget = {
  name: "archer",
  wake: wakeArcherResearch,
};

/** Wake for a sourced card. Needs-research cards use archerPredraftWake. */
export function predraftWakeTarget(): PredraftWakeTarget {
  return cocoPredraftWake;
}

/**
 * A verified contact is contact-ready. A card that already has a sourced fact stays on the Coco path.
 * Segments are not read here.
 */
export function needsArcherResearch(company: Company) {
  return isContactReady(company) && !isSourcedFact(company);
}

/** Archer and predraft share the letter in coco-letter.ts. The slot lives in coco-no-hook.ts. */
export { noHookLetter };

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

/** First failing predraftCandidate condition. Empty when the card is still a candidate. */
export type PredraftGate =
  | "outsideLookback"
  | "checked"
  | "noScore"
  | "skipped"
  | "expired"
  | "notContactReady"
  | "notOnDesk"
  | "needsResearch"
  | "cocoAlreadyAnswered"
  | "cocoBlockReasons"
  | "rejected"
  | "sent"
  | "hasDraft";

/** First failing letter condition. Empty when the letter can be filed. */
export type LetterGate = "unsourced" | "letterFailed" | "voiceFailed";

export type PredraftGateCounts = Record<PredraftGate | LetterGate | "predraftConsidered", number>;

/**
 * The same checks as predraftCandidate, in the same order.
 * outsideLookback is a filing date outside the lookback window.
 * checked is cocoDraft === "checked". notContactReady is tested before notOnDesk.
 */
export function predraftBlock(
  company: Company,
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
): PredraftGate | "" {
  if (!filedInPredraftWindow(company.filedOn, today)) return "outsideLookback";
  if (company.cocoDraft === "checked") return "checked";
  if (typeof company.hunterScore !== "number") return "noScore";
  if (company.review === "skipped" || company.review === "held" || company.review === "research") return "skipped";
  if (company.review === "expired-unreviewed") return "expired";
  if (!isContactReady(company)) return "notContactReady";
  if (!leadOnDesk(company)) return "notOnDesk";
  const record = records.get(company.id) ?? null;
  if (record?.draftSkipped?.reason === NEEDS_RESEARCH_REASON) return "needsResearch";
  if (cocoAlreadyAnswered(company, record)) return "cocoAlreadyAnswered";
  if (cocoBlockReasons(company, record, dnc, today).length > 0) return "cocoBlockReasons";
  if (record?.draftRejected?.check) return "rejected";
  if (record?.firstSentAt || record?.sendApproved || (record?.touches ?? 0) > 0) return "sent";
  const draft = record?.drafts?.["1"];
  if (draft?.subject || draft?.body || draft?.editedBody) return "hasDraft";
  return "";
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
  return predraftBlock(company, records, dnc, today) === "";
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
  if (!humanizerCheck(letter.subject, letter.body, letterSpecifics(company), company).pass) return null;
  return letter;
}

/**
 * Hooked letter. A coloured one is tried before the plain one.
 * unsourced is not decided here.
 */
function reviewedSourcedLetter(company: Company): { letter: { subject: string; body: string } | null; block: LetterGate | "" } {
  const coloured = cocoLetter(company);
  const colouredChecked = voiceCheckedLetter(company, coloured);
  if (colouredChecked) return { letter: colouredChecked, block: "" };
  const plain = cocoLetter(company, { colour: false });
  const plainChecked = voiceCheckedLetter(company, plain);
  if (plainChecked) return { letter: plainChecked, block: "" };
  if (!coloured && !plain) return { letter: null, block: "letterFailed" };
  return { letter: null, block: "voiceFailed" };
}

/**
 * Single fallback when the card has no sourced fact.
 * While the slot is empty this is the same stop as before: no letter, block unsourced.
 * A card already held for research never reaches this, because predraftCandidate rejects that hold first.
 */
function reviewedNoHookLetter(company: Company): { letter: { subject: string; body: string } | null; block: LetterGate | "" } {
  if (!noHookSlotFilled()) return { letter: null, block: "unsourced" };
  const letter = noHookLetter(company);
  if (!letter) return { letter: null, block: "unsourced" };
  if (!humanizerCheck(letter.subject, letter.body, noHookLetterReference(company)).pass) {
    return { letter: null, block: "voiceFailed" };
  }
  return { letter, block: "" };
}

/**
 * A letter the site may file, and the first reason it cannot.
 * A sourced fact keeps the hooked letter. The no-hook slot is the only other branch.
 */
function reviewedLetter(company: Company): { letter: { subject: string; body: string } | null; block: LetterGate | "" } {
  if (isSourcedFact(company)) return reviewedSourcedLetter(company);
  return reviewedNoHookLetter(company);
}

/**
 * A letter the site may file. It uses the same sourced-fact rule as cleanup and the wake.
 * While the no-hook slot is empty, a description, a website line, markup, or an org/industry/place sentence is not enough.
 * Colour from a description is kept only when the voice check still passes.
 */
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
  const rows = companies.filter((company) => !isTestCard(company));
  const counts: PredraftGateCounts = {
    predraftConsidered: rows.length,
    outsideLookback: 0,
    checked: 0,
    noScore: 0,
    skipped: 0,
    expired: 0,
    notContactReady: 0,
    notOnDesk: 0,
    needsResearch: 0,
    cocoAlreadyAnswered: 0,
    cocoBlockReasons: 0,
    rejected: 0,
    sent: 0,
    hasDraft: 0,
    unsourced: 0,
    letterFailed: 0,
    voiceFailed: 0,
  };
  for (const company of rows) {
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
  return uniqueById(
    companies
      .filter((company) => {
        if (isTestCard(company)) return false;
        if (!hasUsableEmail(company) || countryHoldReason(company)) return false;
        if (!predraftCandidate(company, records, dnc, today) || !approvableLetter(company)) return false;
        if (isSourcedFact(company)) return true;
        return noHookSlotFilled();
      })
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
      .filter((company) => {
        if (isTestCard(company)) return false;
        if (!hasUsableEmail(company) || countryHoldReason(company)) return false;
        if (!predraftCandidate(company, records, dnc, today)) return false;
        if (isSourcedFact(company)) return !approvableLetter(company);
        if (noHookSlotFilled() && approvableLetter(company)) return false;
        return !approvableLetter(company);
      })
      .sort(comparePredraft(today)),
  );
}

function archerCandidate(
  company: Company,
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
  retryMarked: boolean,
) {
  if (isTestCard(company)) return false;
  if (!needsArcherResearch(company)) return false;
  const record = records.get(company.id) ?? null;
  if (record?.archerWokenAt || record?.researchedNoFact) return false;
  if (record?.firstSentAt || record?.sendApproved || (record?.touches ?? 0) > 0) return false;
  const draft = record?.drafts?.["1"];
  if (draft?.subject || draft?.body || draft?.editedSubject || draft?.editedBody) return false;
  const block = predraftBlock(company, records, dnc, today);
  if (block === "") return true;
  return retryMarked && block === "needsResearch";
}

/**
 * Contact-ready unsourced cards in the lookback, today's first.
 * Cards already marked Needs research are included only when Archer's wake is configured,
 * so a pass with no webhook does not lock them again. Already woken cards are left out.
 */
function selectArcherCompanies(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
  retryMarked: boolean,
) {
  return uniqueById(
    companies
      .filter((company) => archerCandidate(company, records, dnc, today, retryMarked))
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

/**
 * One card, after Archer's fact pack. The same gates as a sourced predraft, then Coco.
 * The daily cap is the same 48. A full cap leaves the card eligible for the next pass.
 */
export async function handoffEligibleCard(
  cardId: string,
  options?: { today?: string; fetchImpl?: WakeFetch },
): Promise<"coco" | "ineligible" | "capped" | "unavailable"> {
  const redis = await getRedisClient();
  if (!redis) return "unavailable";
  const today = options?.today ?? edmontonToday();
  let spent: number | null = null;
  try {
    spent = await spentDollars(redis, today.slice(0, 7));
  } catch {
    spent = null;
  }
  const cap = monthlyCapState(spent);
  if (cap === "stop" || cap === "unknown") return "unavailable";
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return "unavailable";
  const company = loaded.book.companies.find((item) => item.id === cardId);
  if (!company || isTestCard(company) || !isSourcedFact(company)) return "ineligible";
  const dnc = await loadDoNotContact(redis);
  const records = await readOutreachMap(redis);
  const prior = records.get(company.id)?.drafts?.["1"];
  if (prior?.noHook === true && !prior.sent && !prior.editedSubject && !prior.editedBody) {
    const letter = approvableLetter(company);
    if (!letter) return "ineligible";
    const replaced = await replaceUnsentNoHookDraft({ company, subject: letter.subject, body: letter.body });
    if (!replaced) return "ineligible";
    await predraftWakeTarget().wake(company.id, options?.fetchImpl);
    return "coco";
  }
  if (predraftBlock(company, records, dnc, today) !== "") return "ineligible";
  const letter = approvableLetter(company);
  if (!letter) return "ineligible";
  const reserved = await reserveCounter(redis, predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET);
  if (!reserved.allowed) return "capped";
  const outcome = await storeBackgroundDraft({ company, subject: letter.subject, body: letter.body });
  if (outcome === "skipped" || outcome === "unavailable") {
    await redis.decr(predraftCounterKey(today));
    return outcome === "unavailable" ? "unavailable" : "ineligible";
  }
  if (outcome !== "ready") return "ineligible";
  await predraftWakeTarget().wake(company.id, options?.fetchImpl);
  return "coco";
}

/** Hunter skipped the hunt. Drafting still runs, including after the last run of the Edmonton day. */
export function predraftFollowsHunter(result: { ok: boolean; skipped?: string }) {
  if (result.skipped === "killed" || result.skipped === "busy") return false;
  return true;
}

/** An unsent no-hook draft becomes the hooked letter once the card has a sourced fact. */
async function promoteNoHookDrafts(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  wake: PredraftWakeTarget,
  fetchImpl?: WakeFetch,
) {
  let woken = 0;
  for (const company of companies) {
    if (isTestCard(company)) continue;
    if (!isSourcedFact(company)) continue;
    const draft = records.get(company.id)?.drafts?.["1"];
    if (draft?.noHook !== true || draft.sent) continue;
    const letter = approvableLetter(company);
    if (!letter) continue;
    const replaced = await replaceUnsentNoHookDraft({ company, subject: letter.subject, body: letter.body });
    if (!replaced) continue;
    const result = await wake.wake(company.id, fetchImpl);
    if (result.called && result.status >= 200 && result.status < 300) woken += 1;
  }
  return woken;
}

/**
 * Drafts scored leads in the lookback window, one burst at a time, until the queue is empty or a cap is spent.
 * A later call picks up whatever this call left, including a call after Hunter has stopped for the day.
 * Each card is taken at most once in the call. A sourced card wakes Coco.
 * A needs-research card with a verified contact wakes Archer, today's cards first, inside the same daily cap.
 */
export async function predraftFiledLeads(options?: {
  today?: string;
  fetchImpl?: WakeFetch;
  maxPasses?: number;
  wake?: PredraftWakeTarget;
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
  const apolloUnverified = countApolloUnverified(book.companies);
  console.info(JSON.stringify({ predraft: "apollo-unverified", ...apolloUnverified }));
  const freshRecords = await readOutreachMap(redis);
  const wake = options?.wake ?? predraftWakeTarget();
  // An Apollo card marked needs-research before the legal lines projected can now take the -nh letter.
  // A page-sourced card keeps the mark and still wakes Archer.
  for (const company of book.companies) {
    if (isTestCard(company)) continue;
    const apolloCard =
      company.contactSource === "Apollo" || company.emailSource === "Apollo" || company.casl?.provider === "Apollo";
    if (!apolloCard) continue;
    const record = freshRecords.get(company.id);
    if (record?.draftSkipped?.reason !== NEEDS_RESEARCH_REASON) continue;
    if (!approvableLetter(company)) continue;
    await clearNeedsResearch(company.id);
  }
  for (const company of book.companies) {
    if (isTestCard(company)) continue;
    const settled = await settleStaleNoHookDraft(company, { requeue: true });
    if (settled.kind !== "stale" || !settled.wake) continue;
    const reserved = await reserveCounter(redis, predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET);
    if (!reserved.allowed) continue;
    const result = await wake.wake(company.id, options?.fetchImpl);
    if (!result.called || result.status < 200 || result.status >= 300) await redis.decr(predraftCounterKey(today));
  }
  const promotedWakes = await promoteNoHookDrafts(book.companies, freshRecords, wake, options?.fetchImpl);
  const records = await readOutreachMap(redis);
  if (options?.funnel) {
    options.funnel.day = today;
    Object.assign(options.funnel, countPredraftBook(book.companies, records, dnc, today));
  }
  const needsResearch: string[] = [];
  for (const company of selectNeedsResearchCompanies(book.companies, records, dnc, today)) {
    if (needsArcherResearch(company)) continue;
    const marked = await markNeedsResearch(company.id);
    if (marked) needsResearch.push(company.id);
  }
  const drafted: string[] = [];
  const flagged: string[] = [];
  let cocoWoken = promotedWakes;
  const handled = new Set<string>();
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
      // Staff test cards stay out of the Coco wake. Archer has its own pass below.
      if (isTestCard(company)) continue;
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
      if (!isSourcedFact(company)) {
        const packed = (await readOutreachMap(redis)).get(company.id);
        if (!packed?.researchedNoFact) {
          await noteResearchedNoFact(company.id, {
            reason: "No sourced fact on the card.",
            checkedOn: today,
          });
        }
        const stamped = (await readOutreachMap(redis)).get(company.id);
        if (!stamped?.researchedNoFact) {
          await redis.decr(predraftCounterKey(today));
          continue;
        }
      }
      const outcome = await storeBackgroundDraft({
        company,
        subject: letter.subject,
        body: letter.body,
        noHook: !isSourcedFact(company) && noHookSlotFilled(),
      });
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
      if (!isSourcedFact(company) && !noHookSlotFilled()) continue;
      const ready = isSourcedFact(company) || Boolean((await readOutreachMap(redis)).get(company.id)?.researchedNoFact);
      if (!ready) continue;
      const woken = await wake.wake(company.id, options?.fetchImpl);
      if (woken.called && woken.status >= 200 && woken.status < 300) cocoWoken += 1;
    }
  }
  let archerWoken = 0;
  if (!halt) {
    const afterDrafts = await readOutreachMap(redis);
    const retryMarked = archerWebhookConfigured();
    for (const company of selectArcherCompanies(book.companies, afterDrafts, dnc, today, retryMarked)) {
      if (isTestCard(company)) continue;
      if (!retryMarked) {
        const marked = await markNeedsResearch(company.id);
        if (marked) needsResearch.push(company.id);
        continue;
      }
      const reserved = await reserveCounter(redis, predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET);
      if (!reserved.allowed) {
        stopped = "cap";
        break;
      }
      const marked = await markNeedsResearch(company.id);
      if (marked) needsResearch.push(company.id);
      const woken = await archerPredraftWake.wake(company.id, options?.fetchImpl);
      if (woken.called) await noteArcherWoken(company.id);
      if (!woken.called || woken.status < 200 || woken.status >= 300) {
        await redis.decr(predraftCounterKey(today));
        if (woken.called) {
          await noteResearchedNoFact(company.id, {
            reason: "Research wake did not return a pack.",
            checkedOn: today,
          });
          await clearNeedsResearch(company.id);
        }
        continue;
      }
      archerWoken += 1;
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
      archer: archerWoken,
      stopped,
    }),
  );
  return { drafted, flagged, needsResearch, stopped };
}
