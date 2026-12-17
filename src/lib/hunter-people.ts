/**
 * People-first Apollo search, the daily reveal cap, and the 19th billing cycle.
 * People search is not billed. A reveal is billed, and only after the buyer judge passes.
 * Phone numbers are never requested. This file does not enable email waterfall.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import {
  HUNTER_CYCLE_ALLOWANCE_DEFAULT,
  HUNTER_CYCLE_PUSH_END_DEFAULT,
  HUNTER_CYCLE_RESET_DAY_DEFAULT,
  HUNTER_DAILY_REVEAL_CAP_DEFAULT,
  HUNTER_REVEAL_CAP_CEILING_DEFAULT,
  HUNTER_WEEKDAY_CAP_CEILING_DEFAULT,
  HUNTER_SEGMENT_BOOST_POINTS,
  HUNTER_SEGMENT_BOOSTERS,
  HUNTER_SEGMENT_ORDER,
  HUNTER_SIZE_WEIGHTS,
  type HunterSizeWeightBand,
} from "./hunter-config.ts";

/** Credits Apollo charges for a call this code can make. People search is zero. */
export const APOLLO_CALL_CREDITS = {
  peopleSearch: 0,
  companySearchPage: 1,
  organizationEnrichment: 1,
  reveal: 1,
} as const;

export function apolloCycleCreditKey(cycleId: string) {
  return `unearth:hunter:apollo-credits:v1:cycle:${cycleId}`;
}

/**
 * Credits already used in a cycle before the cycle counter existed.
 * Added when used and remaining are computed. Not written to KV.
 * 2026-11-19 is 590. That 590 is Chris's estimate pending his exact figure.
 * The per-day credit keys cannot supply this. Their writer landed on 20 Nov, and the
 * November month key still includes 1–18 Nov from the previous cycle.
 */
export const HUNTER_CYCLE_OPENING_USAGE: Readonly<Record<string, number>> = {
  "2026-11-19": 590,
};

export function cycleOpeningUsage(cycleStart: string) {
  const opening = HUNTER_CYCLE_OPENING_USAGE[cycleStart];
  if (typeof opening !== "number" || !Number.isFinite(opening) || opening <= 0) return 0;
  return Math.floor(opening);
}

/** Counter value plus the known opening for that cycle. A later cycle with no entry stays at the counter. */
export function cycleCreditsUsed(stored: number, cycleStart: string) {
  const counted = Number.isFinite(stored) && stored > 0 ? Math.floor(stored) : 0;
  return counted + cycleOpeningUsage(cycleStart);
}

/**
 * Steady daily reveal cap. The default is 80. An env value can only lower it.
 * hunterCap is HUNTER_DAILY_REVEAL_CAP when set. apolloCap is APOLLO_DAILY_CREDIT_CAP when set.
 */
export function steadyRevealCap(hunterCap: number, apolloCap: number | null) {
  const hunter = Number.isFinite(hunterCap) ? Math.max(0, Math.floor(hunterCap)) : HUNTER_DAILY_REVEAL_CAP_DEFAULT;
  const base = Math.min(hunter, HUNTER_DAILY_REVEAL_CAP_DEFAULT);
  if (apolloCap == null || !Number.isFinite(apolloCap)) return base;
  return Math.min(base, Math.max(0, Math.floor(apolloCap)));
}

export function apolloCreditsForRun(input: {
  peopleSearchCalls: number;
  companySearchPages: number;
  organizationEnrichments: number;
  reveals: number;
}) {
  return (
    nonNegative(input.peopleSearchCalls) * APOLLO_CALL_CREDITS.peopleSearch +
    nonNegative(input.companySearchPages) * APOLLO_CALL_CREDITS.companySearchPage +
    nonNegative(input.organizationEnrichments) * APOLLO_CALL_CREDITS.organizationEnrichment +
    nonNegative(input.reveals) * APOLLO_CALL_CREDITS.reveal
  );
}

function nonNegative(value: number) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function utcDate(year: number, monthIndex: number, day: number) {
  return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
}

/** The cycle that contains today. It starts on the reset day and the next reset is resetOn. daysLeft counts today and stops the day before resetOn. */
export function cycleBounds(today: string, resetDay = HUNTER_CYCLE_RESET_DAY_DEFAULT) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    return { id: today, start: today, resetOn: today, daysLeft: 1 };
  }
  const year = Number(today.slice(0, 4));
  const monthIndex = Number(today.slice(5, 7)) - 1;
  const day = Number(today.slice(8, 10));
  const start = day >= resetDay ? utcDate(year, monthIndex, resetDay) : utcDate(year, monthIndex - 1, resetDay);
  const resetOn = day >= resetDay ? utcDate(year, monthIndex + 1, resetDay) : utcDate(year, monthIndex, resetDay);
  const daysLeft = Math.round((Date.parse(`${resetOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return { id: start, start, resetOn, daysLeft: Math.max(0, daysLeft) };
}

export function pushWindowOpen(today: string, pushEnd = HUNTER_CYCLE_PUSH_END_DEFAULT) {
  return /^\d{4}-\d{2}-\d{2}$/.test(today) && today < pushEnd;
}

function utcDay(year: number, monthIndex: number, day: number) {
  return new Date(Date.UTC(year, monthIndex, day));
}

function addUtcDays(date: string, days: number) {
  const year = Number(date.slice(0, 4));
  const monthIndex = Number(date.slice(5, 7)) - 1;
  const day = Number(date.slice(8, 10));
  const next = utcDay(year, monthIndex, day);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/** Monday to Friday of the calendar date. The date is already an America/Edmonton day. */
export function isEdmontonWeekday(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const weekday = utcDay(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))).getUTCDay();
  return weekday >= 1 && weekday <= 5;
}

/**
 * Weekdays from today through the day before the next reset.
 * Today counts only when today is a weekday.
 */
export function weekdaysLeftInCycle(today: string, resetDay = HUNTER_CYCLE_RESET_DAY_DEFAULT) {
  const resetOn = cycleBounds(today, resetDay).resetOn;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || today >= resetOn) return 0;
  let count = 0;
  let cursor = today;
  while (cursor < resetOn) {
    if (isEdmontonWeekday(cursor)) count += 1;
    cursor = addUtcDays(cursor, 1);
  }
  return count;
}

/** True on the day after the push end, and every day after that. */
export function postPushStarted(today: string, pushEnd = HUNTER_CYCLE_PUSH_END_DEFAULT) {
  return /^\d{4}-\d{2}-\d{2}$/.test(today) && today > pushEnd;
}

/**
 * Weekday reveal cap after the push.
 * Working hours do not skip Saturday or Sunday, so the cap itself is 0 on a weekend.
 * A weekday is min(ceiling, floor(credits left / weekdays left, today included), credits left).
 * lowerCaps can only reduce that. They cannot raise it.
 */
export function weekdayRevealCap(input: {
  today: string;
  remaining: number;
  resetDay?: number;
  ceiling?: number;
  lowerCaps?: number[];
}) {
  const remaining = Math.max(0, Math.floor(input.remaining));
  if (!isEdmontonWeekday(input.today)) return 0;
  const weekdays = weekdaysLeftInCycle(input.today, input.resetDay ?? HUNTER_CYCLE_RESET_DAY_DEFAULT);
  if (weekdays < 1 || remaining < 1) return 0;
  const ceiling = input.ceiling ?? HUNTER_WEEKDAY_CAP_CEILING_DEFAULT;
  let cap = Math.min(ceiling, Math.floor(remaining / weekdays), remaining);
  for (const lower of input.lowerCaps ?? []) {
    if (!Number.isFinite(lower)) continue;
    cap = Math.min(cap, Math.max(0, Math.floor(lower)));
  }
  return Math.max(0, cap);
}

/**
 * Reveals allowed today.
 * Before the push end, people-first search uses floor(remaining / days left), ceiling 190, never above the balance.
 * On the push-end date, and on the company search during the push, the steady cap.
 * After the push end, the weekday cap. The steady default of 80 is not applied there.
 */
export function dailyRevealCap(input: {
  today: string;
  peopleFirst: boolean;
  remaining: number;
  steady?: number;
  ceiling?: number;
  weekdayCeiling?: number;
  pushEnd?: string;
  resetDay?: number;
  lowerCaps?: number[];
}) {
  const steady = input.steady ?? HUNTER_DAILY_REVEAL_CAP_DEFAULT;
  const ceiling = input.ceiling ?? HUNTER_REVEAL_CAP_CEILING_DEFAULT;
  const remaining = Math.max(0, Math.floor(input.remaining));
  const pushEnd = input.pushEnd ?? HUNTER_CYCLE_PUSH_END_DEFAULT;
  const resetDay = input.resetDay ?? HUNTER_CYCLE_RESET_DAY_DEFAULT;
  if (postPushStarted(input.today, pushEnd)) {
    return weekdayRevealCap({
      today: input.today,
      remaining,
      resetDay,
      ceiling: input.weekdayCeiling ?? HUNTER_WEEKDAY_CAP_CEILING_DEFAULT,
      lowerCaps: input.lowerCaps,
    });
  }
  if (!input.peopleFirst || !pushWindowOpen(input.today, pushEnd)) {
    return Math.min(steady, remaining);
  }
  const daysLeft = cycleBounds(input.today, resetDay).daysLeft;
  if (daysLeft < 1) return Math.min(steady, remaining);
  const paced = Math.floor(remaining / daysLeft);
  return Math.max(0, Math.min(ceiling, paced, remaining));
}

/** Today's cap, including the hard stop, and the weekdays left in the cycle. */
export function revealCapSnapshot(input: {
  today: string;
  peopleFirst: boolean;
  used: number;
  allowance?: number;
  steady?: number;
  ceiling?: number;
  weekdayCeiling?: number;
  pushEnd?: string;
  resetDay?: number;
  lowerCaps?: number[];
}) {
  const allowance = input.allowance ?? HUNTER_CYCLE_ALLOWANCE_DEFAULT;
  const resetDay = input.resetDay ?? HUNTER_CYCLE_RESET_DAY_DEFAULT;
  const used = Number.isFinite(input.used) ? Math.floor(input.used) : 0;
  const remaining = Math.max(0, allowance - used);
  const paced = dailyRevealCap({
    today: input.today,
    peopleFirst: input.peopleFirst,
    remaining,
    steady: input.steady,
    ceiling: input.ceiling,
    weekdayCeiling: input.weekdayCeiling,
    pushEnd: input.pushEnd,
    resetDay,
    lowerCaps: input.lowerCaps,
  });
  return {
    cap: cycleHardStop(used, allowance) ? 0 : paced,
    weekdaysLeft: weekdaysLeftInCycle(input.today, resetDay),
  };
}

export function projectionOverAllowance(used: number, dailyCap: number, daysLeft: number, allowance: number) {
  return used + dailyCap * daysLeft > allowance;
}

export function floorReached(used: number, dailyCap: number, allowance: number) {
  return allowance - used <= 5 * dailyCap;
}

/** Block reveals once every credit this code can see has used the allowance. */
export function cycleHardStop(used: number, allowance = HUNTER_CYCLE_ALLOWANCE_DEFAULT) {
  return used >= allowance;
}

export function cycleCreditAlarms(input: { used: number; dailyCap: number; daysLeft: number; allowance: number }) {
  const alarms: string[] = [];
  if (projectionOverAllowance(input.used, input.dailyCap, input.daysLeft, input.allowance)) {
    alarms.push(
      `Apollo cycle projection exceeds the allowance of ${input.allowance}. Used ${input.used}, daily cap ${input.dailyCap}, ${input.daysLeft} days left in the cycle.`,
    );
  }
  if (floorReached(input.used, input.dailyCap, input.allowance)) {
    const left = input.allowance - input.used;
    alarms.push(`Apollo credits left are ${left}, at or under 5 times the daily cap of ${input.dailyCap}.`);
  }
  return alarms;
}

export function cycleCreditAlarmText(input: { used: number; dailyCap: number; daysLeft: number; allowance: number }) {
  return cycleCreditAlarms(input).join(" ");
}

export function parseHeadcount(value: string | number | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  const text = String(value ?? "").trim().replace(/,/g, "");
  if (!text || text === "unknown") return null;
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n > 0 ? n : null;
}

export function sizeWeightBand(employees: number | null): HunterSizeWeightBand {
  if (employees == null || !Number.isFinite(employees) || employees < 1) return "unknown";
  if (employees <= 10) return "1-10";
  if (employees <= 50) return "11-50";
  if (employees <= 200) return "51-200";
  if (employees <= 500) return "201-500";
  return "501+";
}

export function sizeWeight(employees: number | null, weights: Record<HunterSizeWeightBand, number> = HUNTER_SIZE_WEIGHTS) {
  return weights[sizeWeightBand(employees)];
}

export type TitleClass = "people" | "learning" | "events" | "operations-chief" | "founder" | "ceo" | "owner" | "coo" | "other";

function normTitle(title: string) {
  return title
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function titleClass(title: string): TitleClass {
  const hay = normTitle(title);
  if (!hay) return "other";
  if (/\b(assistant|ea)\b/.test(hay) && (/\bceo\b/.test(hay) || hay.includes("chief executive"))) return "other";
  if (hay.includes("chief of staff")) return "operations-chief";
  if (
    /chief people|chief human|\bchro\b|people officer|head of people|vp of people|vp people|vice president of people|people lead|director of people|head of hr|hr director|human resources director|people and culture/.test(
      hay,
    )
  ) {
    return "people";
  }
  if (/learning and development|l and d|head of learning|learning lead/.test(hay)) return "learning";
  if (/head of events|events manager|events lead|director of events/.test(hay)) return "events";
  if (/\bcoo\b|chief operating/.test(hay)) return "coo";
  if (/\bceo\b|chief executive/.test(hay)) return "ceo";
  if (/founder|co founder/.test(hay)) return "founder";
  if (/\bowner\b|proprietor/.test(hay)) return "owner";
  if (/\bpeople\b|\bhr\b|human resources|\btalent\b/.test(hay)) return "people";
  if (/\bevents\b/.test(hay)) return "events";
  if (/learning/.test(hay) && /head|director|lead|manager|chief/.test(hay)) return "learning";
  return "other";
}

const EXECUTIVE: ReadonlySet<TitleClass> = new Set(["founder", "ceo", "owner", "coo"]);
const TEAM_LEAD: ReadonlySet<TitleClass> = new Set(["people", "learning", "events"]);

/**
 * Up to 200 staff, a founder, CEO, owner, or COO can be a buyer.
 * 201 to 500: only a people chief or an operations chief (chief of staff).
 * Above 500: a people, learning, or events lead. A founder or CEO does not count.
 * Unknown headcount does not get the small-company executive exception.
 * Any other title is left to the model at 200 or fewer, and does not count above that.
 */
export function headcountCountsAsBuyer(title: string, employees: number | null) {
  const kind = titleClass(title);
  if (employees == null) {
    if (EXECUTIVE.has(kind) || kind === "operations-chief") return false;
    return true;
  }
  if (employees <= 200) return true;
  if (employees <= 500) return kind === "people" || kind === "operations-chief";
  return TEAM_LEAD.has(kind);
}

export type BcorpTitleTier = "tier1" | "tier2" | "excluded" | "other";

const BCORP_TIER1 = [
  "chief people officer",
  "chief human resources officer",
  "vp people and culture",
  "vp of people and culture",
  "vice president of people and culture",
  "vice president people and culture",
  "vp people",
  "vp of people",
  "vice president of people",
  "vice president people",
  "vp human resources",
  "vp of human resources",
  "vice president of human resources",
  "vp hr",
  "vp of hr",
  "vice president of hr",
  "vp talent",
  "vp of talent",
  "vice president of talent",
  "vp workplace",
  "vp of workplace",
  "vice president of workplace",
  "head of people and culture",
  "head of people",
  "head of hr",
  "head of culture",
  "head of talent",
  "head of workplace",
  "head of learning and development",
  "head of l and d",
  "head of organizational development",
  "director of people and culture",
  "director of people",
  "director of human resources",
  "director of culture",
  "director of talent",
  "director of learning and development",
  "director of workplace",
  "director of events",
  "director of employee experience",
  "people and culture director",
  "hr director",
  "human resources director",
  "people and culture manager",
  "people manager",
  "hr manager",
  "human resources manager",
  "culture manager",
  "workplace manager",
  "employee experience manager",
  "people operations manager",
  "events manager",
  "learning and development manager",
];

const BCORP_TIER2 = [
  "co founder",
  "founder",
  "chief executive officer",
  "chief operating officer",
  "chief of staff",
  "managing partner",
  "managing director",
  "executive director",
  "vp of operations",
  "vp operations",
  "vice president of operations",
  "head of operations",
  "director of operations",
  "general manager",
  "president",
  "principal",
  "owner",
];

function titleHas(hay: string, phrase: string) {
  if (phrase === "chro" || phrase === "ceo" || phrase === "coo") return new RegExp(`\\b${phrase}\\b`).test(hay);
  return hay === phrase || hay.includes(phrase);
}

/**
 * Pass 2 Canadian B Corp titles only. Hunter's daily titleClass and headcountCountsAsBuyer stay as they are.
 * Tier 1 is people, HR, culture, learning, workplace, and events. Tier 2 is the senior team.
 */
export function bcorpPass2TitleTier(title: string): BcorpTitleTier {
  const hay = normTitle(title);
  if (!hay) return "other";
  if (/\b(assistant|ea)\b/.test(hay) && (/\bceo\b/.test(hay) || hay.includes("chief executive"))) return "excluded";
  if (/\b(sales|marketing|engineering|engineer|finance|financial|legal|counsel|support)\b/.test(hay)) return "excluded";
  if (/\bproduct owner\b/.test(hay)) return "other";
  if (hay === "chro" || /\bchro\b/.test(hay) || BCORP_TIER1.some((phrase) => titleHas(hay, phrase))) return "tier1";
  if (/\bceo\b/.test(hay) || /\bcoo\b/.test(hay) || BCORP_TIER2.some((phrase) => titleHas(hay, phrase))) return "tier2";
  return "other";
}

function bcorpRegionalCanadaLead(title: string) {
  return /\b(canada|canadian|alberta|british columbia|ontario|quebec|calgary|vancouver|toronto)\b/.test(normTitle(title));
}

/** Lower is a better buyer. Tier 1 stays ahead of Tier 2, in the approved list order. */
function bcorpTitleRank(title: string) {
  const hay = normTitle(title);
  const tier = bcorpPass2TitleTier(title);
  if (tier === "tier1") {
    if (/\bchro\b/.test(hay)) return 0;
    const index = BCORP_TIER1.findIndex((phrase) => titleHas(hay, phrase));
    return index < 0 ? BCORP_TIER1.length : index;
  }
  if (tier === "tier2") {
    if (/\bceo\b/.test(hay)) return 1_000;
    if (/\bcoo\b/.test(hay)) return 1_001;
    const index = BCORP_TIER2.findIndex((phrase) => titleHas(hay, phrase));
    return 1_100 + (index < 0 ? BCORP_TIER2.length : index);
  }
  return 3_000;
}

/**
 * Tier 1 counts at every headcount, including a blank one.
 * Tier 2 counts at 500 or fewer, and above 500 only for a Canadian division lead.
 * A blank headcount does not unlock Tier 2.
 */
export function bcorpPass2CountsAsBuyer(title: string, employees: number | null) {
  const tier = bcorpPass2TitleTier(title);
  if (tier === "tier1") return true;
  if (tier !== "tier2") return false;
  if (employees == null) return false;
  if (employees <= 500) return true;
  return bcorpRegionalCanadaLead(title);
}

export function chooseBcorpPass2Buyer<T extends { id: string; title: string }>(people: readonly T[], employees: number | null): T | null {
  const accepted = people.filter((person) => person.id.trim() && bcorpPass2CountsAsBuyer(person.title, employees));
  accepted.sort((a, b) => bcorpTitleRank(a.title) - bcorpTitleRank(b.title) || a.title.localeCompare(b.title));
  return accepted[0] ?? null;
}

/** People lead first when a company has more than one named person. */
export function preferPeopleLead<T extends { title: string }>(people: readonly T[]): T | null {
  if (people.length === 0) return null;
  const rank = (title: string) => {
    const kind = titleClass(title);
    if (kind === "people") return 0;
    if (kind === "learning") return 1;
    if (kind === "events") return 2;
    if (kind === "operations-chief") return 3;
    if (EXECUTIVE.has(kind)) return 4;
    return 5;
  };
  return [...people].sort((a, b) => rank(a.title) - rank(b.title) || a.title.localeCompare(b.title))[0] ?? null;
}

export type SegmentMap = { order: string[]; boosters: string[] };

export function defaultSegmentMap(): SegmentMap {
  return { order: [...HUNTER_SEGMENT_ORDER], boosters: [...HUNTER_SEGMENT_BOOSTERS] };
}

function slug(value: unknown) {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (id.length < 1 || id.length > 40) return null;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ? id : null;
}

function slugList(value: unknown) {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    const id = slug(item);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The brief-derivation value. A missing order keeps the code default. This does not write. */
export function segmentMapFromRaw(raw: unknown): SegmentMap {
  const base = defaultSegmentMap();
  try {
    let value = raw;
    if (typeof value === "string") {
      const text = value.trim();
      if (!text) return base;
      value = JSON.parse(text);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return base;
    const row = value as Record<string, unknown>;
    const order = slugList(Array.isArray(row.order) ? row.order : row.segments);
    if (order.length === 0) return base;
    const boosters = Array.isArray(row.boosters) ? slugList(row.boosters) : base.boosters;
    return { order, boosters };
  } catch {
    return base;
  }
}

export type SegmentTags = {
  segment: string;
  titleClass: string;
  sizeBand: string;
  country: string;
  fitBand: string;
};

function signalSet(ids: readonly string[] | undefined) {
  return new Set((ids ?? []).map((id) => id.trim()).filter(Boolean));
}

function segmentMatches(
  id: string,
  input: { place?: string; city?: string; industry?: string; keywords?: readonly string[]; signalIds?: readonly string[] },
) {
  const signals = signalSet(input.signalIds);
  const text = `${input.place ?? ""} ${input.city ?? ""} ${input.industry ?? ""} ${(input.keywords ?? []).join(" ")}`.toLowerCase();
  if (id === "ab-drive") return /alberta|edmonton|calgary|red deer/.test(text);
  if (id === "tech") return signals.has("big-tech") || /tech|software|information technology/.test(text);
  if (id === "growth") return signals.has("growth") || signals.has("funding") || /funding|series [abc]/.test(text);
  if (id === "distributed") return signals.has("distributed") || /distributed|remote team/.test(text);
  if (id === "energy") return /energy|oil|gas/.test(`${input.industry ?? ""} ${(input.keywords ?? []).join(" ")}`.toLowerCase());
  if (id === "purpose") return signals.has("purpose") || /b corp|sustainab|purpose/.test(text);
  if (id === "outdoor") return signals.has("outdoor") || /outdoor|adventure/.test(text);
  return signals.has(id);
}

export function segmentTagsFor(
  input: {
    place?: string;
    city?: string;
    industry?: string;
    keywords?: readonly string[];
    signalIds?: readonly string[];
    title?: string;
    employees?: number | null;
    headcount?: string | number | null;
    fitBand?: string;
  },
  map: SegmentMap = defaultSegmentMap(),
): { tags: SegmentTags; boosterPoints: number } {
  let segment = "unassigned";
  for (const id of map.order) {
    if (segmentMatches(id, input)) {
      segment = id;
      break;
    }
  }
  const employees = input.employees === undefined ? parseHeadcount(input.headcount) : input.employees;
  const named = companyCountry({ place: [input.place, input.city].filter(Boolean).join(", ") });
  const country = named === "Canada" || named === "United States" ? named : named === "unknown" ? "" : "other";
  const fit = input.fitBand === "strong" || input.fitBand === "maybe" || input.fitBand === "weak" ? input.fitBand : "";
  let boosterPoints = 0;
  for (const id of map.boosters) {
    if (segmentMatches(id, input)) boosterPoints += HUNTER_SEGMENT_BOOST_POINTS;
  }
  return {
    tags: {
      segment,
      titleClass: titleClass(input.title ?? ""),
      sizeBand: sizeWeightBand(employees),
      country,
      fitBand: fit,
    },
    boosterPoints,
  };
}

export function isHeldReview(review: string | null | undefined) {
  return review === "held";
}
