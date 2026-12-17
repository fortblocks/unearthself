/**
 * Weekly Apollo campaigns. Apollo finds the companies. xAI only reads pages we already fetched.
 * Phase two, an xAI web search on strong-rated companies only, is not built.
 * Headcount ranks a company. It is not a drop rule, and there is no size cap.
 * A campaign may set its own employee range. When it does not, the hunter company search sends the 11-500 buckets.
 */

import { companyCountry, HUNTER_SIGNALS, regionWeightForPlace, searchRegionCycle } from "../data/hunter-profile.ts";
import type { ApolloOrganization, CompanySearchInput, OrganizationSearchDropReasons, PeopleSearchDropReasons } from "./apollo.ts";
import { HUNTER_PEOPLE_EMPLOYEE_RANGES, HUNTER_SAMPLE_FLOOR, hunterPeopleSearchEnabled } from "./hunter-config.ts";
import { addDays } from "./hunter-phase.ts";
import { normalizeDomain } from "./lead-score.ts";

export const HUNTER_CAMPAIGN_KEY = "unearth:hunter:campaign:v1";
export function apolloCreditKey(month: string) {
  return `unearth:hunter:apollo-credits:v1:${month}`;
}
export const HUNTER_COMPANY_SOURCE_DEFAULT = "campaign";
/** Published Basic cycle allowance. The live cap is HUNTER_CYCLE_ALLOWANCE_DEFAULT. An alarm is not the hard stop. */
export const APOLLO_BASIC_MONTHLY_CREDITS = 2500;
export const CAMPAIGN_PAGES_PER_REGION = 10;
/**
 * Bump when a stored queue must be retired so the next runs pull fresh pages.
 * Version 4 retires queues that stopped after one page when Apollo omitted total_pages.
 * Version 5 retires them again after the people-search page walk, and when searchMode is missing or is not the live mode.
 * Retirement sets nextPage to 1, pagesPulled to 0, and exhausted to false on all three queues.
 */
export const CAMPAIGN_STATE_VERSION = 5;
/**
 * Alberta queue. The stored queue id stays "cities" so nextPage, exhausted, pagesPulled, and filed queue tags keep their shape.
 * The Apollo string uses the same "Region, Canada" form as the older city lines.
 */
export const ALBERTA_LOCATIONS = ["Alberta, Canada"] as const;
/**
 * Rest of Canada, with Alberta left out. British Columbia first, then Ontario, then the other provinces and territories.
 * Quebec is unaccented, matching the other Apollo location strings already in this file.
 */
export const REST_OF_CANADA_LOCATIONS = [
  "British Columbia, Canada",
  "Ontario, Canada",
  "Quebec, Canada",
  "Manitoba, Canada",
  "Saskatchewan, Canada",
  "Nova Scotia, Canada",
  "New Brunswick, Canada",
  "Newfoundland and Labrador, Canada",
  "Prince Edward Island, Canada",
  "Northwest Territories, Canada",
  "Nunavut, Canada",
  "Yukon, Canada",
] as const;
export const CAMPAIGN_COMPANIES_PER_PASS = 4;
/**
 * Search draws, not filed cards. 16 Alberta, 22 rest of Canada, 10 United States.
 * canada is the two Canadian queues added together, so a stored split stays { canada, us }.
 * The older slot walker keeps HUNTER_REGION_SPLIT.
 */
export const CAMPAIGN_MIX = { alberta: 16, restOfCanada: 22, us: 10 } as const;
export const CAMPAIGN_SPLIT = {
  canada: CAMPAIGN_MIX.alberta + CAMPAIGN_MIX.restOfCanada,
  us: CAMPAIGN_MIX.us,
} as const;
export const CAMPAIGN_MIX_REASON = "16 Alberta, 22 rest of Canada, and 10 United States, approved by Christopher 15 Dec 2026";
/** Previous campaign default. A stored campaign with this reason is migrated to CAMPAIGN_MIX. */
export const CANADA_TILT_REASON = "Canada tilt approved by Christopher 24 Nov";

export type CampaignQueue = "cities" | "canada" | "us";
/** The Apollo search that owns the stored page counters. */
export type CampaignSearchMode = "company" | "people";
export type QueueCounts = { cities: number; canada: number; us: number };
export type QueueFlags = { cities: boolean; canada: boolean; us: boolean };

export type CompanySource = "campaign" | "xai";

export function companySource(raw = process.env.HUNTER_COMPANY_SOURCE): CompanySource {
  return raw?.trim().toLowerCase() === "xai" ? "xai" : HUNTER_COMPANY_SOURCE_DEFAULT;
}

export type CampaignSegment = {
  id: string;
  label: string;
  industries: string[];
};

/** The catalogue Hunter may choose. The active segment is the one that is searched. */
export const CAMPAIGN_SEGMENTS: CampaignSegment[] = [
  { id: "tech", label: "Technology companies, Canada and the United States, 11 to 500 staff", industries: ["information technology & services"] },
  { id: "energy", label: "Energy companies, Canada and the United States, 11 to 500 staff", industries: ["oil & energy"] },
  { id: "professional", label: "Professional services, Canada and the United States, 11 to 500 staff", industries: ["management consulting"] },
  { id: "healthcare", label: "Healthcare companies, Canada and the United States, 11 to 500 staff", industries: ["hospital & health care"] },
];

export const FIRST_SEGMENT = CAMPAIGN_SEGMENTS[0]!;

/** Lead tranche from the 17 Dec brief. The catalogue still starts at tech; a reset campaign does not. */
export const STAGED_LEAD_SEGMENT: CampaignSegment = {
  id: "energy-ab",
  label: "Alberta energy",
  industries: ["oil & energy"],
};

const STAGED_KNOWN_SEGMENTS: readonly CampaignSegment[] = [
  STAGED_LEAD_SEGMENT,
  { id: "ca-bcorp", label: "Canadian B Corps", industries: [] },
];

export type RankWeights = {
  headcount: number;
  distance: number;
  revenue: number;
  funding: number;
  growth: number;
  hiring: number;
  keywords: number;
  technologies: number;
  buyerTitle: number;
};

export const STARTING_WEIGHTS: RankWeights = {
  headcount: 30,
  distance: 30,
  revenue: 15,
  funding: 15,
  growth: 15,
  hiring: 15,
  keywords: 10,
  technologies: 5,
  buyerTitle: 15,
};

export type RankedCompany = {
  id: string;
  domain: string;
  name: string;
  region: "canada" | "us";
  /** Which list this company was pulled from. City rows stay region canada. */
  queue: CampaignQueue;
  score: number;
  inputs: string[];
  page: number;
  status: "queued" | "worked" | "dropped";
  organization: ApolloOrganization;
};

export type CampaignState = {
  id: string;
  weekStart: string;
  segmentId: string;
  signed: boolean;
  suggestionId: string;
  suggestionReason: string;
  split: { canada: number; us: number };
  splitReason: string;
  weights: RankWeights;
  weightNote: string;
  planNote: string;
  canadaSize: number | null;
  usSize: number | null;
  nextPage: QueueCounts;
  pagesPulled: QueueCounts;
  exhausted: QueueFlags;
  seenIds: string[];
  queued: RankedCompany[];
  drawCursor: number;
  creditsMonth: string;
  version: number;
  /**
   * Search that last owned these page counters.
   * Missing, or different from the live mode, retires the queues on load.
   */
  searchMode?: CampaignSearchMode;
  /** Optional Apollo headcount band for this campaign only. Null means the search does not filter by size. */
  employeeRange: { min: number; max: number } | null;
  /** Who set the active segment. The build set the first one. Later changes are Hunter's. */
  segmentSource: "hunter" | "build";
  /** Each switch Hunter makes. The plan note is reset every run, so this list is the history. */
  switches: SegmentSwitch[];
};

export type SegmentSwitch = {
  at: string;
  on: string;
  from: string;
  to: string;
  reason: string;
  source: "hunter";
};

const BUYER_TITLE_TERMS = ["head of people", "office manager", "executive assistant", "chief of staff", "people", "culture", "events", "learning"];
const KEYWORD_TERMS = ["outdoor", "b corp", "remote", "leadership"];
const REMOTE_TOOLS = ["slack", "zoom", "notion", "asana", "figma"];

export function segmentById(id: string) {
  return STAGED_KNOWN_SEGMENTS.find((item) => item.id === id) ?? CAMPAIGN_SEGMENTS.find((item) => item.id === id) ?? FIRST_SEGMENT;
}

/** Campaign written by a purge reset, and used when no campaign is stored. The lead tranche is ca-bcorp. */
export function buildDefaultCampaign(today: string) {
  return freshCampaign(today, STAGED_LEAD_SEGMENT);
}

export function weekStartMonday(iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  if (!year || !month || !day) return iso;
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay();
  const back = weekday === 0 ? 6 : weekday - 1;
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
}

export function isMonday(iso: string) {
  return weekStartMonday(iso) === iso;
}

/** The 16/22/10 mix for a new or switched campaign. Stored as the Canada/US pair 38/10. */
export function splitForSegment(_segmentId: string): { split: { canada: number; us: number }; reason: string } {
  return {
    split: { canada: CAMPAIGN_SPLIT.canada, us: CAMPAIGN_SPLIT.us },
    reason: CAMPAIGN_MIX_REASON,
  };
}

/**
 * Migrates a stored 80/20, 70/30, or 85/15 split to the 16/22/10 mix.
 * The cursor, page counters, seen ids, and queue flags stay as they are.
 * Loading a campaign that is already 38/10 changes nothing, so a second load is safe.
 * A Hunter-set pair other than those three defaults is left alone.
 */
export function applyCanadaTilt(state: CampaignState): CampaignState {
  const legacyDefault =
    (state.split.canada === 80 && state.split.us === 20) ||
    (state.split.canada === 70 && state.split.us === 30) ||
    (state.split.canada === 85 && state.split.us === 15);
  if (legacyDefault) {
    return {
      ...state,
      split: { canada: CAMPAIGN_SPLIT.canada, us: CAMPAIGN_SPLIT.us },
      splitReason: CAMPAIGN_MIX_REASON,
    };
  }
  return state;
}

export function freshCampaign(today: string, segment = FIRST_SEGMENT): CampaignState {
  const split = splitForSegment(segment.id);
  const note = [
    `Signed segment: ${segment.label}.`,
    `Signed off by Christopher on 20th November 2026.`,
    `Split ${split.split.canada}/${split.split.us}. ${split.reason}`,
    "Weekly weight changes apply on their own once 30 cards have been reviewed. None yet.",
  ].join(" ");
  return {
    id: `campaign-${weekStartMonday(today)}-${segment.id}`,
    weekStart: weekStartMonday(today),
    segmentId: segment.id,
    signed: true,
    suggestionId: segment.id,
    suggestionReason: "First segment, signed with the build.",
    split: split.split,
    splitReason: split.reason,
    weights: { ...STARTING_WEIGHTS },
    weightNote: "Starting weights. No change until 30 cards are reviewed.",
    planNote: note,
    canadaSize: null,
    usSize: null,
    nextPage: { cities: 1, canada: 1, us: 1 },
    pagesPulled: { cities: 0, canada: 0, us: 0 },
    exhausted: { cities: false, canada: false, us: false },
    seenIds: [],
    queued: [],
    drawCursor: 0,
    creditsMonth: today.slice(0, 7),
    version: CAMPAIGN_STATE_VERSION,
    searchMode: campaignSearchMode(),
    employeeRange: null,
    segmentSource: "build",
    switches: [],
  };
}

function campaignFromRaw(raw: unknown): CampaignState | null {
  const value = typeof raw === "string" ? safeCampaignJson(raw) : raw;
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CampaignState>;
  if (!row.segmentId || !Array.isArray(row.queued) || !row.split) return null;
  const today = "2026-11-20";
  const base = freshCampaign(today);
  return {
    ...base,
    ...row,
    version: typeof row.version === "number" ? row.version : 1,
    nextPage: numberQueue(row.nextPage, base.nextPage),
    pagesPulled: numberQueue(row.pagesPulled, base.pagesPulled),
    exhausted: flagQueue(row.exhausted, base.exhausted),
    seenIds: row.seenIds ?? [],
    queued: sanitizeQueued(row.queued),
    split: row.split,
    weights: row.weights ?? base.weights,
    segmentSource: row.segmentSource === "hunter" ? "hunter" : "build",
    switches: sanitizeSwitches(row.switches),
    employeeRange: sanitizeEmployeeRange(row.employeeRange),
    searchMode: storedSearchMode(row.searchMode),
  };
}

/** company or people. Anything else, including a missing field, is not a stored mode. */
function storedSearchMode(value: unknown): CampaignSearchMode | undefined {
  return value === "company" || value === "people" ? value : undefined;
}

/** Unset, company, off, false, and 0 are company search. Any other value is people search. */
export function campaignSearchMode(raw?: string | null): CampaignSearchMode {
  return hunterPeopleSearchEnabled(raw) ? "people" : "company";
}

function sanitizeEmployeeRange(value: unknown): { min: number; max: number } | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { min?: unknown; max?: unknown };
  const min = row.min;
  const max = row.max;
  if (!Number.isInteger(min) || !Number.isInteger(max)) return null;
  if ((min as number) < 1 || (max as number) < (min as number) || (max as number) > 1_000_000) return null;
  return { min: min as number, max: max as number };
}

/** One Apollo band, "min,max". Absent when the campaign has no headcount setting. */
export function campaignEmployeeRanges(range: { min: number; max: number } | null | undefined): string[] | null {
  const clean = sanitizeEmployeeRange(range);
  if (!clean) return null;
  return [`${clean.min},${clean.max}`];
}

/** Bands the company search sends. A campaign range replaces the 11-500 buckets. */
export function hunterCompanyEmployeeRanges(range: { min: number; max: number } | null | undefined): string[] {
  return campaignEmployeeRanges(range) ?? [...HUNTER_PEOPLE_EMPLOYEE_RANGES];
}

/** Organization-search input for one queue. Locations stay the queue list. Industries are the active segment's. */
export function campaignCompanySearchInput(input: {
  queue: CampaignQueue;
  industries: readonly string[];
  employeeRange: { min: number; max: number } | null | undefined;
  page: number;
  perPage: number;
  /** Size lookup. Sends the country and no narrower location list. */
  countryOnly?: boolean;
}): CompanySearchInput {
  const target = campaignQueueTarget(input.queue);
  return {
    country: input.queue === "us" ? "United States" : "Canada",
    locations: input.countryOnly ? undefined : target.locations,
    industries: [...input.industries],
    employeeRanges: hunterCompanyEmployeeRanges(input.employeeRange),
    page: input.page,
    perPage: input.perPage,
  };
}

/** The industry filter is known even when Apollo leaves the company industry blank. Headcount is not invented. */
export function stampSearchIndustry(org: ApolloOrganization, industries: string[]): ApolloOrganization {
  if (org.industry.trim()) return org;
  const industry = industries.map((item) => item.trim()).find(Boolean) ?? "";
  if (!industry) return org;
  return { ...org, industry };
}

function numberQueue(value: unknown, fallback: QueueCounts): QueueCounts {
  const row = value && typeof value === "object" ? (value as Partial<QueueCounts>) : {};
  const pick = (key: keyof QueueCounts) => (typeof row[key] === "number" && Number.isFinite(row[key]) ? row[key]! : fallback[key]);
  return { cities: pick("cities"), canada: pick("canada"), us: pick("us") };
}

function flagQueue(value: unknown, fallback: QueueFlags): QueueFlags {
  const row = value && typeof value === "object" ? (value as Partial<QueueFlags>) : {};
  const pick = (key: keyof QueueFlags) => (typeof row[key] === "boolean" ? row[key]! : fallback[key]);
  return { cities: pick("cities"), canada: pick("canada"), us: pick("us") };
}

function sanitizeQueued(value: RankedCompany[]): RankedCompany[] {
  return value.map((row) => {
    const queue: CampaignQueue = row.queue === "cities" || row.queue === "canada" || row.queue === "us" ? row.queue : row.region === "us" ? "us" : "canada";
    return { ...row, queue, region: queue === "us" ? "us" : "canada" };
  });
}

function sanitizeSwitches(value: unknown): SegmentSwitch[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Partial<SegmentSwitch>;
      if (row.source !== "hunter") return [];
      if (typeof row.at !== "string" || typeof row.on !== "string" || typeof row.from !== "string" || typeof row.to !== "string" || typeof row.reason !== "string") return [];
      return [{ at: row.at, on: row.on, from: row.from, to: row.to, reason: row.reason, source: "hunter" as const }];
    })
    .slice(-40);
}

function safeCampaignJson(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * Drops a queue saved before the current search rules.
 * Already filed companies stay on file. The next run pulls a fresh page.
 */
export function retireStaleQueue(state: CampaignState, today: string, mode: CampaignSearchMode = campaignSearchMode()): CampaignState {
  return {
    ...state,
    version: CAMPAIGN_STATE_VERSION,
    searchMode: mode,
    queued: [],
    seenIds: [],
    nextPage: { cities: 1, canada: 1, us: 1 },
    pagesPulled: { cities: 0, canada: 0, us: 0 },
    exhausted: { cities: false, canada: false, us: false },
    planNote: `${state.planNote} Retired the queue on ${today}. The next runs pull fresh pages. Companies already on file stay there.`,
  };
}

/** Clears a stuck exhausted list from an older stored campaign so the next run pulls again. */
export function recoverStuckCampaign(state: CampaignState, today: string): CampaignState {
  return retireStaleQueue(state, today);
}

/** The page cap is per Edmonton week. A new Monday clears exhausted flags, the week's page counts, and rewinds every queue to page 1. */
export function resetCampaignWeek(state: CampaignState, today: string): CampaignState {
  const start = weekStartMonday(today);
  if (state.weekStart === start) return state;
  return {
    ...state,
    weekStart: start,
    nextPage: { cities: 1, canada: 1, us: 1 },
    pagesPulled: { cities: 0, canada: 0, us: 0 },
    exhausted: { cities: false, canada: false, us: false },
    suggestionReason: "",
    planNote: `${state.planNote} New week ${start}. The weekly page cap, exhausted flags, and page numbers are reset.`,
  };
}

export function loadCampaignState(raw: unknown, today: string, peopleSearchRaw?: string | null): CampaignState {
  const mode = campaignSearchMode(peopleSearchRaw);
  const parsed = campaignFromRaw(raw);
  if (!parsed) return { ...buildDefaultCampaign(today), searchMode: mode };
  const sameRules = parsed.version === CAMPAIGN_STATE_VERSION && parsed.searchMode === mode;
  const current = sameRules ? parsed : retireStaleQueue(parsed, today, mode);
  return applyCanadaTilt(resetCampaignWeek(current, today));
}

export function suggestSegment(input: {
  weekStart: string;
  /** The segment already being worked. A tie or a thin sample stays here. */
  currentSegmentId?: string;
  reviewedBySegment: Record<string, number>;
  scoreBySegment: Record<string, number>;
  sampleFloor?: number;
}): { id: string; reason: string } {
  const current = CAMPAIGN_SEGMENTS.some((item) => item.id === input.currentSegmentId) ? input.currentSegmentId! : FIRST_SEGMENT.id;
  const floor = input.sampleFloor ?? HUNTER_SAMPLE_FLOOR;
  const weekIndex = Math.floor(Date.parse(`${input.weekStart}T00:00:00Z`) / (7 * 24 * 60 * 60 * 1000));
  const explore = Number.isFinite(weekIndex) && weekIndex % 4 === 3;
  if (explore) {
    const leastCount = Math.min(...CAMPAIGN_SEGMENTS.map((item) => input.reviewedBySegment[item.id] ?? 0));
    const least = CAMPAIGN_SEGMENTS.filter((item) => (input.reviewedBySegment[item.id] ?? 0) === leastCount);
    if (least.length === 1 && least[0]) return { id: least[0].id, reason: "Every fourth week suggests the least-tested segment." };
    return { id: current, reason: "No single least-tested segment. Hunter keeps the current segment." };
  }
  const ready = CAMPAIGN_SEGMENTS.filter((item) => (input.reviewedBySegment[item.id] ?? 0) >= floor);
  if (!ready.length) {
    return { id: current, reason: "Not enough reviewed cards for a conversion score. Hunter keeps the current segment." };
  }
  const bestScore = Math.max(...ready.map((item) => input.scoreBySegment[item.id] ?? 0));
  const best = ready.filter((item) => (input.scoreBySegment[item.id] ?? 0) === bestScore);
  if (best.length !== 1 || !best[0]) {
    return { id: current, reason: "Conversion scores are tied. Hunter keeps the current segment." };
  }
  return { id: best[0].id, reason: "Best conversion score so far." };
}

/** The segment Hunter is working. A missing sign-off does not substitute another segment. */
export function signedSegment(state: CampaignState) {
  return segmentById(state.segmentId);
}

export function withMondaySuggestion(state: CampaignState, today: string, reviewedBySegment: Record<string, number>, scoreBySegment: Record<string, number>): CampaignState {
  const start = weekStartMonday(today);
  if (!isMonday(today) || state.weekStart === start && state.suggestionReason) return { ...state, weekStart: state.weekStart || start };
  const suggestion = suggestSegment({ weekStart: start, currentSegmentId: state.segmentId, reviewedBySegment, scoreBySegment });
  const same = suggestion.id === state.segmentId;
  return {
    ...state,
    weekStart: start,
    suggestionId: suggestion.id,
    suggestionReason: suggestion.reason,
    planNote: same
      ? state.planNote
      : `${state.planNote} Monday suggestion: ${segmentById(suggestion.id).label}. ${suggestion.reason} The current segment stays until Hunter chooses a change.`,
  };
}

/** Hunter sets the active segment. The previous queue is left behind. Weights stay. */
export function applyHunterSegment(
  state: CampaignState,
  input: { segmentId: string; reason: string; today: string; at: string },
): CampaignState | { error: "invalid"; field: "segmentId" | "reason" } {
  const segment = CAMPAIGN_SEGMENTS.find((item) => item.id === input.segmentId);
  if (!segment) return { error: "invalid", field: "segmentId" };
  const reason = input.reason.replace(/\s+/g, " ").trim();
  if (reason.length < 8 || reason.length > 240) return { error: "invalid", field: "reason" };
  if (segment.id === state.segmentId) return state;
  const split = splitForSegment(segment.id);
  const from = state.segmentId;
  const record: SegmentSwitch = { at: input.at, on: input.today, from, to: segment.id, reason, source: "hunter" };
  const switches = [...state.switches, record].slice(-40);
  const note = `Active segment: ${segment.label}. Hunter's choice. Switched ${input.at} from ${from} to ${segment.id}. ${reason} Split ${split.split.canada}/${split.split.us}. ${split.reason}`;
  return {
    ...freshCampaign(input.today, segment),
    weights: state.weights,
    weightNote: state.weightNote,
    segmentSource: "hunter",
    suggestionId: segment.id,
    suggestionReason: reason,
    split: split.split,
    splitReason: split.reason,
    switches,
    planNote: note,
    employeeRange: state.employeeRange,
  };
}

export function signOffSuggestion(state: CampaignState, today: string): CampaignState {
  if (state.suggestionId === state.segmentId) return { ...state, signed: true };
  const segment = segmentById(state.suggestionId);
  const split = splitForSegment(segment.id);
  return {
    ...freshCampaign(today, segment),
    signed: true,
    suggestionId: segment.id,
    suggestionReason: "Christopher signed off this segment.",
    split: split.split,
    splitReason: split.reason,
    planNote: `Signed segment: ${segment.label}. Christopher signed off on ${today}. Split ${split.split.canada}/${split.split.us}. ${split.reason}`,
    weights: state.weights,
    weightNote: state.weightNote,
    switches: state.switches,
    employeeRange: state.employeeRange,
  };
}

function headcountPoints(employees: number | null, weight: number) {
  if (employees == null) return { points: Math.round(weight * 0.25), note: "Headcount unknown, still ranked" };
  if (employees >= 6 && employees <= 24) return { points: weight, note: "Headcount 6 to 24" };
  if (employees < 6) return { points: Math.round(weight * 0.4), note: "Headcount under 6, still ranked" };
  if (employees <= 200) return { points: Math.round(weight * 0.6), note: "Larger company, still ranked" };
  return { points: Math.round(weight * 0.3), note: "Large company, still ranked" };
}

export function rankOrganizations(orgs: ApolloOrganization[], queue: CampaignQueue, weights: RankWeights, page: number): RankedCompany[] {
  const region: "canada" | "us" = queue === "us" ? "us" : "canada";
  const ranked = orgs
    .filter((org) => ownCountryDecision(org) !== "outside")
    .map((org) => {
      const inputs: string[] = [];
      let score = 0;
      const head = headcountPoints(org.employees, weights.headcount);
      score += head.points;
      inputs.push(head.note);
      const distance = regionWeightForPlace(org.place, region) * (weights.distance / 10);
      score += distance;
      inputs.push(`Distance ${Math.round(distance)}`);
      if (org.revenue != null && org.revenue >= 1_000_000) {
        score += weights.revenue;
        inputs.push("Revenue band");
      }
      if (org.latestFundingOn && fundingWithin18Months(org.latestFundingOn)) {
        score += weights.funding;
        inputs.push("Funding in the last 18 months");
      }
      if (org.headcountGrowth != null && org.headcountGrowth > 0) {
        score += weights.growth;
        inputs.push("Headcount growth");
      }
      if ((org.jobCount ?? 0) > 0 || org.jobTitles.some((title) => hiringTitle(title))) {
        score += weights.hiring;
        inputs.push("Hiring");
      }
      if (org.keywords.some((tag) => KEYWORD_TERMS.some((term) => tag.toLowerCase().includes(term)))) {
        score += weights.keywords;
        inputs.push("Keyword tag");
      }
      if (org.technologies.some((tool) => REMOTE_TOOLS.some((term) => tool.toLowerCase().includes(term)))) {
        score += weights.technologies;
        inputs.push("Remote-work tool");
      }
      return { id: org.id, domain: org.domain, name: org.name, region, queue, score, inputs, page, status: "queued" as const, organization: org };
    });
  ranked.sort((a, b) => b.score - a.score || regionWeightForPlace(b.organization.place, region) - regionWeightForPlace(a.organization.place, region) || a.domain.localeCompare(b.domain));
  return ranked;
}

export function applyBuyerTitleBoost(ranked: RankedCompany[], titlesByDomain: Record<string, string[]>, weights = STARTING_WEIGHTS) {
  return ranked
    .map((row) => {
      const titles = titlesByDomain[row.domain] ?? [];
      if (!titles.some((title) => BUYER_TITLE_TERMS.some((term) => title.toLowerCase().includes(term)))) return row;
      return { ...row, score: row.score + weights.buyerTitle, inputs: [...row.inputs, "Buyer title at the company"] };
    })
    .sort((a, b) => b.score - a.score || a.domain.localeCompare(b.domain));
}

/**
 * A printed Canada or United States country passes.
 * Blank, unknown, and elsewhere do not, even when the search was Canada or the United States.
 * The searched argument is ignored. It stays so older callers still compile.
 */
export function phaseOneCountry(country: string, place: string, searched?: "canada" | "us") {
  void searched;
  const hay = `${country} ${place}`.toLowerCase().trim();
  if (hay === "" || hay === "unknown" || hay === "elsewhere") return false;
  if (hay.includes("canada")) return true;
  if (hay.includes("united states") || hay.includes("usa") || hay.includes("u.s.")) return true;
  return false;
}

function organizationCountryText(org: { country?: string | null; place?: string | null } | null | undefined) {
  return `${org?.place ?? ""} ${org?.country ?? ""}`.replace(/\s+/g, " ").trim();
}

/**
 * The organization's own country text. The search region is not an input.
 * keep: Canada or the United States, including a city or abbreviation that already resolves there.
 * hold: blank or unknown. The row can be stored, and the card is held.
 * outside: a printed other country. It is not queued.
 */
export function ownCountryDecision(org: { country?: string | null; place?: string | null }): "keep" | "hold" | "outside" {
  const named = companyCountry({ place: organizationCountryText(org) });
  if (named === "Canada" || named === "United States") return "keep";
  if (named === "unknown") return "hold";
  return "outside";
}

/**
 * Queue for the organization's own country. The desk shows that country, so a Canada
 * draw must not file a United States headquarters, and a United States draw must not file a Canadian one.
 * Blank and unknown stay on the queue that found them. The country hold is unchanged.
 * A Canadian company found on the city queue stays on that queue.
 */
export function queueForOrganization(
  queue: CampaignQueue,
  org: { country?: string | null; place?: string | null } | null | undefined,
): CampaignQueue {
  const named = companyCountry({ place: organizationCountryText(org) });
  if (named === "United States") return "us";
  if (named === "Canada") return queue === "us" ? "canada" : queue;
  return queue;
}

export type SearchDraw = {
  region: "canada" | "us";
  queue: CampaignQueue;
  tier: "three-city" | "canada" | "us";
  locations: string[];
};

const CAMPAIGN_MIX_PARTS: { queue: CampaignQueue; weight: number }[] = [
  { queue: "cities", weight: CAMPAIGN_MIX.alberta },
  { queue: "canada", weight: CAMPAIGN_MIX.restOfCanada },
  { queue: "us", weight: CAMPAIGN_MIX.us },
];

/**
 * One cycle of 48 search draws: 16 Alberta, 22 rest of Canada, 10 United States.
 * Bresenham spreads the weights. The cycle is then rotated so draw 0 is Alberta.
 * Building it again returns the same queues in the same order.
 */
export function campaignMixCycle(): CampaignQueue[] {
  const total = CAMPAIGN_MIX_PARTS.reduce((sum, part) => sum + part.weight, 0);
  const errors = CAMPAIGN_MIX_PARTS.map(() => 0);
  const cycle: CampaignQueue[] = [];
  while (cycle.length < total) {
    for (let index = 0; index < CAMPAIGN_MIX_PARTS.length; index += 1) {
      errors[index] = (errors[index] ?? 0) + (CAMPAIGN_MIX_PARTS[index]?.weight ?? 0);
    }
    let pick = 0;
    for (let index = 1; index < errors.length; index += 1) {
      if ((errors[index] ?? 0) > (errors[pick] ?? 0)) pick = index;
    }
    errors[pick] = (errors[pick] ?? 0) - total;
    cycle.push(CAMPAIGN_MIX_PARTS[pick]?.queue ?? "cities");
  }
  const start = cycle.indexOf("cities");
  if (start > 0) return [...cycle.slice(start), ...cycle.slice(0, start)];
  return cycle;
}

const MIX_CYCLE = campaignMixCycle();

/** Locations sent for a queue. The tier id "three-city" is the Alberta-wide queue. */
export function campaignQueueTarget(queue: CampaignQueue): { tier: SearchDraw["tier"]; locations: string[]; name: string } {
  if (queue === "cities") return { tier: "three-city", locations: [...ALBERTA_LOCATIONS], name: "Alberta" };
  if (queue === "us") return { tier: "us", locations: ["United States"], name: "the United States" };
  return { tier: "canada", locations: [...REST_OF_CANADA_LOCATIONS], name: "the rest of Canada" };
}

function usesCampaignMix(split: { canada: number; us: number }) {
  return split.canada === CAMPAIGN_SPLIT.canada && split.us === CAMPAIGN_SPLIT.us;
}

function positiveIndex(cursor: number, length: number) {
  if (length <= 0) return 0;
  return ((cursor % length) + length) % length;
}

/**
 * Weights apply to searches, not to filed cards.
 * Each pass reads this once and then adds one to drawCursor.
 * A pass can file many cards, and an empty Canadian queue can fall through to the other Canadian queue in the same pass.
 * Counting filed cards would need a new counter beside the daily cap of 48. The stored cursor stays the rotation.
 * A stored split of 38/10 selects this cycle. Any other { canada, us } pair still alternates Alberta and the rest of Canada inside its Canada share.
 * The same cursor on the same split always returns the same queue.
 */
export function searchDraw(cursor: number, split: { canada: number; us: number } = CAMPAIGN_SPLIT): SearchDraw {
  const queue = queueForCursor(cursor, split);
  const target = campaignQueueTarget(queue);
  return {
    region: queue === "us" ? "us" : "canada",
    queue,
    tier: target.tier,
    locations: target.locations,
  };
}

function queueForCursor(cursor: number, split: { canada: number; us: number }): CampaignQueue {
  if (usesCampaignMix(split)) return MIX_CYCLE[positiveIndex(cursor, MIX_CYCLE.length)] ?? "cities";
  const cycle = searchRegionCycle({ canada: split.canada, us: split.us });
  const index = cycle.length ? positiveIndex(cursor, cycle.length) : 0;
  const slot = cycle[index] ?? "canada";
  if (slot === "us") return "us";
  const canadaIndex = cycle.slice(0, index + 1).filter((item) => item === "canada").length - 1;
  return canadaIndex % 2 === 0 ? "cities" : "canada";
}

function fundingWithin18Months(iso: string, today = "2026-11-20") {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return false;
  const date = iso.slice(0, 10);
  return date >= addDays(today, -548) && date <= today;
}

function hiringTitle(title: string) {
  const hay = title.toLowerCase();
  return ["people", "culture", "events", "learning", "office manager"].some((term) => hay.includes(term));
}

export function regionForDraw(cursor: number, split: { canada: number; us: number } = CAMPAIGN_SPLIT): "canada" | "us" {
  return searchDraw(cursor, split).region;
}

/**
 * Staffing, recruiting, job boards, and outsourcing or BPO are not retreat buyers.
 * Information technology companies stay in the pool, including large ones. There is no size cap.
 */
export function companyBuyerBlock(input: {
  name: string;
  industry?: string;
  keywords?: string[];
  employees?: number | null;
}): string | null {
  const name = input.name.trim().toLowerCase();
  const industry = (input.industry ?? "").trim().toLowerCase();
  const hay = `${name} ${industry} ${(input.keywords ?? []).join(" ")}`.toLowerCase();
  if (/staffing|recruit|applicant|headhunt|job board|staff augmentation|talent acquisition|outsourcing|\bbpo\b|business process outsourc/.test(hay)) {
    return "Staffing, recruiting, a job board, or outsourcing";
  }
  return null;
}

/** Fit signals from the leads strategy. Seeded on the company search as keyword tags, separate from the industry filter. */
export const FIT_SEARCH_KEYWORDS = [
  "offsite",
  "culture",
  "learning and development",
  "b corp",
  "outdoor",
  "purpose",
];

export function collectRegion(state: CampaignState, queue: CampaignQueue, known: Set<string>, limit: number): { state: CampaignState; taken: RankedCompany[] } {
  const taken: RankedCompany[] = [];
  const queued = state.queued.map((row) => ({ ...row }));
  const seenIds = new Set(state.seenIds);
  for (const row of queued) {
    const rowQueue = row.queue ?? (row.region === "us" ? "us" : "canada");
    const target = queueForOrganization(rowQueue, row.organization);
    if (target === rowQueue) continue;
    row.queue = target;
    row.region = target === "us" ? "us" : "canada";
  }
  for (const row of queued) {
    if (taken.length >= limit) break;
    const rowQueue = row.queue ?? (row.region === "us" ? "us" : "canada");
    if (row.status !== "queued" || rowQueue !== queue) continue;
    const block = companyBuyerBlock({
      name: row.name,
      industry: row.organization.industry,
      keywords: row.organization.keywords,
      employees: row.organization.employees,
    });
    if (block) {
      row.status = "dropped";
      row.inputs = [...row.inputs, block];
      seenIds.add(row.id);
      continue;
    }
    if (known.has(row.domain) || known.has(normalizeDomain(row.domain))) {
      row.status = "dropped";
      row.inputs = [...row.inputs, "Already on file"];
      seenIds.add(row.id);
      continue;
    }
    row.status = "worked";
    taken.push(row);
  }
  return { state: { ...state, queued, seenIds: [...seenIds] }, taken };
}

/**
 * The in-memory take marks a row worked so this pass does not take it twice.
 * The saved campaign puts those rows back to queued and takes their ids out of
 * seenIds until the book read-back contains the cards.
 */
export function holdFilingRows(state: CampaignState, orgIds: readonly string[]): CampaignState {
  const hold = new Set(orgIds.filter((id) => id.trim()));
  if (hold.size === 0) return state;
  return {
    ...state,
    seenIds: state.seenIds.filter((id) => !hold.has(id)),
    queued: state.queued.map((row) => (hold.has(row.id) && row.status === "worked" ? { ...row, status: "queued" as const } : row)),
  };
}

export type FilingRow = { orgId: string; domain: string };

/**
 * Domains this pass must not draw again.
 * A domain missing from the in-memory book was refused.
 * A domain dropped for an id collision was still inserted under an id the book
 * already had, so the read-back loses it. That domain is refused too, even
 * while the unshifted card is still in memory. Otherwise the queue puts it back.
 */
export function rejectedDomainsForFiling(
  pending: readonly { domain: string }[],
  inMemoryDomains: ReadonlySet<string>,
  collisionDomains: ReadonlySet<string>,
): Set<string> {
  const collided = new Set<string>();
  for (const domain of collisionDomains) {
    const normalized = normalizeDomain(domain);
    if (normalized) collided.add(normalized);
  }
  const rejected = new Set<string>();
  for (const row of pending) {
    const domain = normalizeDomain(row.domain);
    if (!domain) continue;
    if (collided.has(domain) || !inMemoryDomains.has(domain)) rejected.add(domain);
  }
  return rejected;
}

/**
 * Worked and seen only when that domain is in the book after the write.
 * A row this run refused to file is dropped and seen, so the queue moves on.
 * A row whose card is missing on the read-back stays queued and leaves seenIds.
 * Pass id-collision domains in the rejected set. They are not put back on the queue.
 */
export function settleFiledRows(
  state: CampaignState,
  pending: readonly FilingRow[],
  presentDomains: ReadonlySet<string>,
  rejectedDomains: ReadonlySet<string>,
  requeueTally?: { count: number },
): CampaignState {
  const pendingIds = new Set(pending.map((row) => row.orgId));
  const domainById = new Map(pending.map((row) => [row.orgId, normalizeDomain(row.domain)]));
  if (pendingIds.size === 0) return state;
  const seen = new Set(state.seenIds);
  let requeued = 0;
  const queued = state.queued.map((row) => {
    if (!pendingIds.has(row.id)) return row;
    const domain = domainById.get(row.id) || normalizeDomain(row.domain);
    if (domain && presentDomains.has(domain)) {
      seen.add(row.id);
      return row.status === "worked" ? row : { ...row, status: "worked" as const };
    }
    if (domain && rejectedDomains.has(domain)) {
      seen.add(row.id);
      const inputs = row.inputs.includes("Not filed") ? row.inputs : [...row.inputs, "Not filed"];
      return { ...row, status: "dropped" as const, inputs };
    }
    seen.delete(row.id);
    requeued += 1;
    return row.status === "queued" ? row : { ...row, status: "queued" as const };
  });
  if (requeueTally) requeueTally.count += requeued;
  return { ...state, seenIds: [...seen], queued };
}

export function takeQueued(state: CampaignState, known: Set<string>, limit: number): { state: CampaignState; taken: RankedCompany[]; region: "canada" | "us"; queue: CampaignQueue } {
  const draw = searchDraw(state.drawCursor, state.split);
  const collected = collectRegion(state, draw.queue, known, limit);
  return { state: { ...collected.state, drawCursor: state.drawCursor + 1 }, taken: collected.taken, region: draw.region, queue: draw.queue };
}

export type PageAccept = {
  state: CampaignState;
  added: number;
  returned: number;
  seen: number;
  outOfRegion: number;
  /** Phase-one companies whose own country is the other draw. They are queued there, not on this search. */
  rerouted: number;
  exhausted: boolean;
  /** True only when Apollo returned no raw rows, the last page, or the weekly cap. A page of already-seen companies is not exhausted. */
  stopPulls: boolean;
};

export function acceptPage(
  state: CampaignState,
  queue: CampaignQueue,
  organizations: ApolloOrganization[],
  today: string,
  totalPages?: number,
  /** People-array length from Apollo, before local filtering or dedupe. Omitted keeps the organization-list check. */
  rawRows?: number,
  /**
   * Domains already on the book, already sent, or on the do-not-contact list.
   * They count as seen and are not queued. A page of only these domains is not an empty page.
   */
  excludedDomains?: ReadonlySet<string>,
): PageAccept {
  const seenIds = new Set(state.seenIds);
  let seen = 0;
  let outOfRegion = 0;
  let rerouted = 0;
  const byQueue: Record<CampaignQueue, ApolloOrganization[]> = { cities: [], canada: [], us: [] };
  for (const org of organizations) {
    const domain = normalizeDomain(org.domain ?? "");
    if (seenIds.has(org.id) || (domain && excludedDomains?.has(domain))) {
      seen += 1;
      if (org.id) seenIds.add(org.id);
      continue;
    }
    seenIds.add(org.id);
    if (ownCountryDecision(org) === "outside") {
      outOfRegion += 1;
      continue;
    }
    if (
      companyBuyerBlock({
        name: org.name,
        industry: org.industry,
        keywords: org.keywords,
        employees: org.employees,
      })
    ) {
      continue;
    }
    const target = queueForOrganization(queue, org);
    if (target !== queue) rerouted += 1;
    byQueue[target].push(org);
  }
  const ranked = (["cities", "canada", "us"] as const).flatMap((target) =>
    byQueue[target].length ? rankOrganizations(byQueue[target], target, state.weights, state.nextPage[queue]) : [],
  );
  const pagesPulled = state.pagesPulled[queue] + 1;
  const atEnd = typeof totalPages === "number" && totalPages > 0 && state.nextPage[queue] >= totalPages;
  const empty = rawRows != null ? rawRows === 0 : organizations.length === 0;
  const cap = pagesPulled >= CAMPAIGN_PAGES_PER_REGION;
  const exhausted = empty || atEnd || cap;
  return {
    state: {
      ...state,
      seenIds: [...seenIds],
      queued: [...state.queued, ...ranked],
      nextPage: { ...state.nextPage, [queue]: state.nextPage[queue] + 1 },
      pagesPulled: { ...state.pagesPulled, [queue]: pagesPulled },
      exhausted: { ...state.exhausted, [queue]: exhausted },
      creditsMonth: today.slice(0, 7),
    },
    added: ranked.length,
    returned: organizations.length,
    seen,
    outOfRegion,
    rerouted,
    exhausted,
    stopPulls: exhausted,
  };
}

export function pageDropNote(result: Pick<PageAccept, "returned" | "seen" | "outOfRegion" | "added" | "rerouted">) {
  const moved = result.rerouted ? ` Moved to the matching country queue ${result.rerouted}.` : "";
  return `Returned ${result.returned}. Already seen ${result.seen}. Outside Canada and the United States ${result.outOfRegion}. New ${result.added}.${moved}`;
}

/**
 * Counts for one pulled page.
 * Names, domains, ids, emails, and other row values stay out of the line.
 * dropReasons, firstRowKeys, and firstOrgKeys are counts and field names from a people-search or company-search page.
 */
export function campaignPageLog(input: {
  region: "canada" | "us";
  queue: CampaignQueue;
  tier: string;
  returned: number;
  seen: number;
  outOfRegion: number;
  rerouted: number;
  added: number;
  pagesPulled: QueueCounts;
  rawRows?: number;
  keptRows?: number;
  dropReasons?: PeopleSearchDropReasons | OrganizationSearchDropReasons;
  firstRowKeys?: readonly string[];
  firstOrgKeys?: readonly string[];
}) {
  const line: {
    hunter: "campaign-page";
    region: "canada" | "us";
    queue: CampaignQueue;
    tier: string;
    returned: number;
    seen: number;
    outOfRegion: number;
    rerouted: number;
    added: number;
    pagesPulled: QueueCounts;
    rawRows?: number;
    keptRows?: number;
    dropReasons?: PeopleSearchDropReasons | OrganizationSearchDropReasons;
    firstRowKeys?: string[];
    firstOrgKeys?: string[];
  } = {
    hunter: "campaign-page",
    region: input.region,
    queue: input.queue,
    tier: input.tier,
    returned: input.returned,
    seen: input.seen,
    outOfRegion: input.outOfRegion,
    rerouted: input.rerouted,
    added: input.added,
    pagesPulled: input.pagesPulled,
  };
  if (typeof input.rawRows === "number" && typeof input.keptRows === "number") {
    line.rawRows = input.rawRows;
    line.keptRows = input.keptRows;
  }
  if (input.dropReasons) line.dropReasons = { ...input.dropReasons };
  if (input.firstRowKeys !== undefined) line.firstRowKeys = [...input.firstRowKeys];
  if (input.firstOrgKeys !== undefined) line.firstOrgKeys = [...input.firstOrgKeys];
  return line;
}

export function needsAnotherPage(state: CampaignState, queue: CampaignQueue) {
  if (state.exhausted[queue]) return false;
  if (state.pagesPulled[queue] >= CAMPAIGN_PAGES_PER_REGION) return false;
  return !state.queued.some((row) => (row.queue ?? (row.region === "us" ? "us" : "canada")) === queue && row.status === "queued");
}


export type OutcomeRow = { segmentId: string; reviewed: boolean; approved: boolean; replied: boolean; booked: boolean; hadFunding: boolean };

export function nextWeights(weights: RankWeights, rows: OutcomeRow[], sampleFloor = HUNTER_SAMPLE_FLOOR): { weights: RankWeights; note: string } {
  const reviewed = rows.filter((row) => row.reviewed);
  if (reviewed.length < sampleFloor) {
    return { weights, note: `No weight change. ${reviewed.length} reviewed cards, and the floor is ${sampleFloor}.` };
  }
  const funded = reviewed.filter((row) => row.hadFunding);
  const rest = reviewed.filter((row) => !row.hadFunding);
  if (funded.length < 10 || rest.length < 10) {
    return { weights, note: "No weight change. A split needs at least 10 reviewed cards on each side." };
  }
  const rate = (list: OutcomeRow[]) => list.filter((row) => row.booked).length / list.length;
  if (rate(funded) > rate(rest)) {
    const funding = Math.min(30, weights.funding + 5);
    return { weights: { ...weights, funding }, note: "Funding weight raised by 5. Funded cards booked more often. Applied without a separate sign-off." };
  }
  return { weights, note: "No weight change. Funding did not book more often than the rest." };
}

export function apolloProfileSignals(org: ApolloOrganization, today: string): { id: string; sourceUrl: string; via: "Apollo"; snippet: string }[] {
  const hits: { id: string; sourceUrl: string; via: "Apollo"; snippet: string }[] = [];
  if (org.latestFundingOn && fundingWithin18Months(org.latestFundingOn, today)) {
    hits.push({ id: "growth", sourceUrl: "Apollo", via: "Apollo", snippet: `Apollo funding date ${org.latestFundingOn}. Pulled ${today}.` });
  }
  if (org.headcountGrowth != null && org.headcountGrowth > 0) {
    hits.push({ id: "growth", sourceUrl: "Apollo", via: "Apollo", snippet: `Apollo headcount growth. Pulled ${today}.` });
  }
  if (org.jobTitles.some((title) => hiringTitle(title)) || ((org.jobCount ?? 0) > 0 && org.jobTitles.length === 0)) {
    hits.push({ id: "leadership", sourceUrl: "Apollo", via: "Apollo", snippet: `Apollo hiring signal. Pulled ${today}.` });
  }
  return hits.filter((hit, index, list) => list.findIndex((item) => item.id === hit.id) === index);
}

export function keywordSignalsOnPage(keywords: string[], page: string, sourceUrl: string) {
  const hits: { id: string; sourceUrl: string }[] = [];
  const hay = page.toLowerCase();
  for (const signal of HUNTER_SIGNALS) {
    if (!keywords.some((tag) => signal.terms.some((term) => tag.toLowerCase().includes(term) && hay.includes(term)))) continue;
    hits.push({ id: signal.id, sourceUrl });
  }
  return hits;
}

export function profileSignalsOnPage(page: string, sourceUrl: string) {
  const hay = page.toLowerCase();
  return HUNTER_SIGNALS.filter((signal) => signal.terms.some((term) => hay.includes(term))).map((signal) => ({
    id: signal.id,
    sourceUrl,
  }));
}
