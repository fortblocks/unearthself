/**
 * One-time Apollo credit harvest. Its budget is its own.
 * It does not read or write the daily reveal cap, the cycle ceiling, or the Hunter credit counters.
 * Apollo calls go through the existing client. The key stays in APOLLO_API_KEY.
 * A chunk stops before the function limit and can be called again. A domain is revealed at most once.
 */

import { randomUUID } from "node:crypto";
import {
  ALBERTA_LOCATIONS,
  CAMPAIGN_SEGMENTS,
  REST_OF_CANADA_LOCATIONS,
} from "./hunter-campaign.ts";
import { HUNTER_PEOPLE_EMPLOYEE_RANGES } from "./hunter-config.ts";
import { SUITE_RENTAL_SUPPRESSION } from "./compliance-gate.ts";
import { titleFitsBuyerRole, type DncEntry } from "./hunter-phase.ts";
import { chooseBcorpPass2Buyer, headcountCountsAsBuyer, parseHeadcount, titleClass, type TitleClass } from "./hunter-people.ts";
import { bearerConfigured } from "./hunter-read.ts";
import { edmontonToday, normalizeDomain } from "./lead-score.ts";
import {
  apolloApiKey,
  apolloFailureCode,
  companySearchBody,
  normalizeEmailStatus,
  revealApolloPerson,
  searchApolloCompanies,
  searchPeopleAtDomain,
  type ApolloFetch,
  type CompanySearchInput,
  type DomainPerson,
} from "./apollo.ts";

export const APOLLO_HARVEST_HARD_CAP = 1800;
export const APOLLO_HARVEST_PER_PAGE = 100;
/** Work stops here so the state write still fits in the 300 second function. */
export const APOLLO_HARVEST_CHUNK_DEADLINE_MS = 240_000;
/** Org search and people search, counted together, stay under Apollo's 200/minute cap. */
export const APOLLO_HARVEST_SEARCH_GAP_MS = 340;
/** Retries after the first HTTP 429. Three minute-long waits still fit in the chunk deadline. */
export const APOLLO_HARVEST_RATE_LIMIT_RETRIES = 3;
/** Used when a 429 has no Retry-After. Apollo's search limit is per minute. */
export const APOLLO_HARVEST_RATE_WINDOW_MS = 60_000;

export const HARVEST_STATE_KEY = "unearth:apollo:harvest:v1:state";
export const HARVEST_PASS2_STATE_KEY = "unearth:apollo:harvest:v1:pass2:state";
export const APOLLO_HARVEST_PASS2_BUDGET = 1224;
export const HARVEST_ROWS_KEY = "unearth:apollo:harvest:v1:rows";
export const HARVEST_ORDER_KEY = "unearth:apollo:harvest:v1:order";
export const HARVEST_LOCK_KEY = "unearth:apollo:harvest:v1:lock";

/** The live Apollo keyword. The brief and KEYWORD_TERMS use this spelling. The campaign key is ca-bcorp. */
export const HARVEST_BCORP_KEYWORD = "b corp";

/** Cards already sent on 2 Dec. Their domains are skipped. The ids are the record; the domains come from the book. */
export const HARVEST_SENT_CARD_IDS = [
  "C-1191",
  "C-1196",
  "C-1204",
  "C-1214",
  "C-1217",
  "C-1223",
  "C-1238",
  "C-1242",
  "C-1245",
  "C-1250",
  "C-1266",
] as const;

export const HARVEST_CSV_COLUMNS = [
  "company",
  "domain",
  "campaign",
  "region",
  "headcount",
  "industry",
  "person",
  "title",
  "email",
  "email status",
  "reveal date",
  "Apollo id",
  "credits spent",
] as const;

export type HarvestRegion = "Alberta" | "rest of Canada" | "United States";
export type HarvestShare = "canada" | "us";

export type HarvestStep = {
  locations: string[];
  region: HarvestRegion;
};

export type HarvestSegmentState = {
  id: string;
  /** Value written in the CSV campaign column. */
  key: string;
  label: string;
  budget: number;
  spent: number;
  rolledIn: number;
  rolledOut: number;
  acceptsRollover: boolean;
  share: HarvestShare;
  industries: string[];
  keywords: string[];
  employeeRanges: string[] | null;
  estimatedCompanies: number | null;
  steps: HarvestStep[];
  catalogueId: string | null;
  gap: string;
  /** Stop this step at this page even when Apollo reports more. */
  maxPages?: number;
  /** Pass 2 ca-bcorp uses the widened buyer titles. Other segments do not. */
  widenedTitles?: boolean;
};

export type HarvestRollover = {
  from: string;
  to: string;
  credits: number;
  applied: boolean;
  reason: "next-segment" | "us-share" | "unspent";
};

export type HarvestCall = {
  kind: "org-search" | "people-search" | "reveal" | "reveal-failed";
  credits: number;
  segmentId: string;
  domain: string;
};

export type HarvestRow = {
  company: string;
  domain: string;
  campaign: string;
  region: HarvestRegion;
  headcount: string;
  industry: string;
  person: string;
  /** Set on Pass 2 rows so a reconcile does not bill Pass 1 rows again. */
  pass?: number;
  title: string;
  email: string;
  emailStatus: string;
  revealDate: string;
  apolloId: string;
  creditsSpent: number;
};

type PendingOrg = {
  id: string;
  name: string;
  domain: string;
  country: string;
  state: string;
  place: string;
  employees: number | null;
  industry: string;
};

type PendingPage = {
  segmentIndex: number;
  stepIndex: number;
  page: number;
  lastPage: boolean;
  cursor: number;
  orgs: PendingOrg[];
};

type HarvestSkips = {
  sent: number;
  dnc: number;
  duplicate: number;
  notBuyer: number;
  noPerson: number;
  outside: number;
  claimed: number;
  suite?: number;
};

type HarvestState = {
  version: 1;
  budget: number;
  hardCap: number;
  spent: number;
  orgCredits: number;
  revealCredits: number;
  peopleSearches: number;
  segmentIndex: number;
  stepIndex: number;
  page: number;
  perPage: number;
  pending: PendingPage | null;
  segments: HarvestSegmentState[];
  rollovers: HarvestRollover[];
  skips: HarvestSkips;
  calls: HarvestCall[];
  /** Pass 1 people-search calls, kept so Pass 2 can reopen a ca-bcorp not-buyer claim. */
  priorCalls?: HarvestCall[];
  pass?: 1 | 2;
  /** Pass 1 spend. Pass 2 adds to this and never writes a lower number back. */
  priorSpent?: number;
  /** Unfinished energy-ab page, continued after the other Pass 2 tranches. */
  resumeHeld?: PendingPage | null;
  /** Next energy-ab page after the first-visit page ceiling. */
  resumePage?: number;
  resumeStep?: number;
  revisited?: boolean;
  done: boolean;
  stopReason: "" | "budget" | "exhausted" | "time" | "error";
  error: string;
  startedOn: string;
  updatedAt: string;
};

export type HarvestRedis = {
  get: <T>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, opts?: { nx?: true; ex?: number }) => Promise<string | null>;
  del?: (key: string) => Promise<unknown>;
  /** @upstash/redis hset is (key, fields). A third argument is ignored, so the domain has to be the field name. */
  hset?: (key: string, field: string | Record<string, string>, value?: string) => Promise<unknown>;
  hget?: (key: string, field: string) => Promise<unknown>;
  hgetall?: (key: string) => Promise<Record<string, unknown> | null>;
  rpush?: (key: string, value: string) => Promise<unknown>;
  lrange?: (key: string, start: number, stop: number) => Promise<unknown[]>;
};

const NO_STORE = { "cache-control": "no-store" };
const TITLE_RANK: Record<TitleClass, number> = {
  people: 0,
  learning: 1,
  events: 2,
  "operations-chief": 3,
  founder: 4,
  ceo: 5,
  owner: 6,
  coo: 7,
  other: 8,
};

const STAFF_BAND = [...HUNTER_PEOPLE_EMPLOYEE_RANGES];

function catalogueIndustries(id: string) {
  return [...(CAMPAIGN_SEGMENTS.find((item) => item.id === id)?.industries ?? [])];
}

function step(locations: readonly string[], region: HarvestRegion): HarvestStep {
  return { locations: [...locations], region };
}

/**
 * Locked pull order from the 16 Dec brief, section 4.3.
 * Each budget pays for that segment's org-search pages and its reveals.
 * The US tranche does not accept leftover credits from a Canadian tranche.
 */
export function defaultHarvestSegments(): HarvestSegmentState[] {
  const tech = catalogueIndustries("tech");
  const energy = catalogueIndustries("energy");
  const professional = catalogueIndustries("professional");
  return [
    {
      id: "ca-bcorp",
      key: "ca-bcorp",
      label: "Canadian B Corps",
      budget: 300,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: [],
      keywords: [HARVEST_BCORP_KEYWORD],
      employeeRanges: null,
      estimatedCompanies: 287,
      steps: [step(["Canada"], "rest of Canada")],
      catalogueId: null,
      gap: "No CAMPAIGN_SEGMENTS entry. The Apollo keyword is the live tag \"b corp\". No industry filter and no 11-500 parameter.",
    },
    {
      id: "ab-drive",
      key: "ab-drive",
      label: "Alberta drive-to",
      budget: 400,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: [],
      keywords: [],
      employeeRanges: [...STAFF_BAND],
      estimatedCompanies: null,
      steps: [step(ALBERTA_LOCATIONS, "Alberta")],
      catalogueId: null,
      gap: "ab-drive is a ranking segment, not a CAMPAIGN_SEGMENTS industry. Location is ALBERTA_LOCATIONS. No industry filter. Headcount is the live 11-500 band from the locked brief.",
    },
    {
      id: "energy",
      key: "energy",
      label: "Energy, Alberta first",
      budget: 250,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: energy,
      keywords: [],
      employeeRanges: [...STAFF_BAND],
      estimatedCompanies: null,
      steps: [step(ALBERTA_LOCATIONS, "Alberta"), step(REST_OF_CANADA_LOCATIONS, "rest of Canada")],
      catalogueId: "energy",
      gap: "Industries come from the energy campaign. Geography is Alberta, then the rest-of-Canada queue. The catalogue line also names the United States; this pull does not.",
    },
    {
      id: "brief:tech:rest-of-canada",
      key: "brief:tech",
      label: "Technology, rest of Canada",
      budget: 250,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: tech,
      keywords: [],
      employeeRanges: [...STAFF_BAND],
      estimatedCompanies: null,
      steps: [step(REST_OF_CANADA_LOCATIONS, "rest of Canada")],
      catalogueId: "tech",
      gap: "Industries come from the tech campaign. The campaign column is brief:tech. Provinces are the live rest-of-Canada list, British Columbia then Ontario.",
    },
    {
      id: "brief:tech:alberta",
      key: "brief:tech",
      label: "Technology, Alberta",
      budget: 100,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: tech,
      keywords: [],
      employeeRanges: [...STAFF_BAND],
      estimatedCompanies: null,
      steps: [step(ALBERTA_LOCATIONS, "Alberta")],
      catalogueId: "tech",
      gap: "Same tech industry as the catalogue. Separate tranche so Alberta has its own budget. The campaign column stays brief:tech.",
    },
    {
      id: "brief:tech:us",
      key: "brief:tech",
      label: "Technology, United States",
      budget: 300,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: false,
      share: "us",
      industries: tech,
      keywords: [],
      employeeRanges: [...STAFF_BAND],
      estimatedCompanies: null,
      steps: [
        step(["California, United States"], "United States"),
        step(["Washington, United States"], "United States"),
        step(["United States"], "United States"),
      ],
      catalogueId: "tech",
      gap: "US order is California, then Washington, then the rest of the United States. The wide search can repeat a California or Washington domain; the domain is not revealed twice. This tranche does not take leftover Canadian credits.",
    },
    {
      id: "prof",
      key: "prof",
      label: "Professional services, Canada",
      budget: 200,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: professional,
      keywords: [],
      employeeRanges: [...STAFF_BAND],
      estimatedCompanies: null,
      steps: [step(["Canada"], "rest of Canada")],
      catalogueId: "professional",
      gap: "The catalogue id is professional, not prof, and its only industry is management consulting. Accounting, engineering, and legal are not in CAMPAIGN_SEGMENTS.",
    },
  ];
}

/**
 * Pass 2, Compass v2. Budgets sum to 1,224. Leftovers return to energy-ab and never to the US tranche.
 * Keywords are set on every tranche, including an empty list, so the six default tags are not sent.
 */
export function pass2HarvestSegments(): HarvestSegmentState[] {
  const tech = catalogueIndustries("tech");
  const band = [...STAFF_BAND];
  return [
    {
      id: "energy-ab",
      key: "brief:energy-ab",
      label: "Alberta energy",
      budget: 550,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: true,
      share: "canada",
      industries: ["oil & energy"],
      keywords: [],
      employeeRanges: band,
      estimatedCompanies: null,
      steps: [step(["Alberta, Canada"], "Alberta")],
      catalogueId: "energy",
      gap: "",
      maxPages: 25,
    },
    {
      id: "tech-roc",
      key: "brief:tech",
      label: "Technology, British Columbia and Ontario",
      budget: 300,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: false,
      share: "canada",
      industries: tech,
      keywords: [],
      employeeRanges: [...band],
      estimatedCompanies: null,
      steps: [step(["British Columbia, Canada"], "rest of Canada"), step(["Ontario, Canada"], "rest of Canada")],
      catalogueId: "tech",
      gap: "",
      maxPages: 12,
    },
    {
      id: "ab-drive",
      key: "brief:ab-drive",
      label: "Alberta drive-to",
      budget: 150,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: false,
      share: "canada",
      industries: [],
      keywords: [],
      employeeRanges: [...band],
      estimatedCompanies: null,
      steps: [step(["Alberta, Canada"], "Alberta")],
      catalogueId: null,
      gap: "",
      maxPages: 8,
    },
    {
      id: "ca-bcorp",
      key: "brief:ca-bcorp",
      label: "Canadian B Corps",
      budget: 50,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: false,
      share: "canada",
      industries: [],
      keywords: [HARVEST_BCORP_KEYWORD],
      employeeRanges: null,
      estimatedCompanies: null,
      steps: [step(["Canada"], "rest of Canada")],
      catalogueId: null,
      gap: "",
      maxPages: 3,
      widenedTitles: true,
    },
    {
      id: "tech-us",
      key: "brief:tech",
      label: "Technology, California and Washington",
      budget: 174,
      spent: 0,
      rolledIn: 0,
      rolledOut: 0,
      acceptsRollover: false,
      share: "us",
      industries: tech,
      keywords: [],
      employeeRanges: [...band],
      estimatedCompanies: null,
      steps: [step(["California, United States"], "United States"), step(["Washington, United States"], "United States")],
      catalogueId: "tech",
      gap: "This tranche does not take leftover Canadian credits. Its own remainder returns to energy-ab.",
      maxPages: 8,
    },
  ];
}

export function pass2Plan(priorSpent: number) {
  const spent = Number.isFinite(priorSpent) && priorSpent > 0 ? Math.floor(priorSpent) : 0;
  const room = Math.max(0, APOLLO_HARVEST_HARD_CAP - spent);
  return { budget: Math.min(APOLLO_HARVEST_PASS2_BUDGET, room), priorSpent: spent, segments: pass2HarvestSegments() };
}

export function segmentCreditsLeft(segment: Pick<HarvestSegmentState, "budget" | "rolledIn" | "spent" | "rolledOut">) {
  return segment.budget + segment.rolledIn - segment.spent - segment.rolledOut;
}

/** Ledger display. A later charge against a tranche that already rolled its remainder does not show a negative left. */
export function segmentLedgerLeft(segment: Pick<HarvestSegmentState, "budget" | "rolledIn" | "spent" | "rolledOut">) {
  return Math.max(0, segmentCreditsLeft(segment));
}

/**
 * Move unspent credits to the next segment that accepts them.
 * A Canadian remainder skips the US tranche and is logged.
 * The hard cap is unchanged: rollover only moves allowance, it does not add credits.
 */
export function rollSegmentRemainder(segments: HarvestSegmentState[], index: number): HarvestRollover[] {
  const from = segments[index];
  if (!from) return [];
  const left = segmentCreditsLeft(from);
  if (left <= 0) return [];
  const events: HarvestRollover[] = [];
  for (let nextIndex = index + 1; nextIndex < segments.length; nextIndex += 1) {
    const next = segments[nextIndex];
    if (!next) continue;
    if (!next.acceptsRollover) {
      events.push({ from: from.id, to: next.id, credits: left, applied: false, reason: "us-share" });
      continue;
    }
    next.rolledIn += left;
    from.rolledOut += left;
    events.push({ from: from.id, to: next.id, credits: left, applied: true, reason: "next-segment" });
    return events;
  }
  from.rolledOut += left;
  events.push({ from: from.id, to: "", credits: left, applied: false, reason: "unspent" });
  return events;
}

/**
 * Pass 2 remainder goes back to energy-ab. A Canadian remainder is not applied to the US tranche.
 * energy-ab's own unused credits stay unspent. Rollover does not add credits above the hard cap.
 */
export function rollPass2Remainder(segments: HarvestSegmentState[], index: number): HarvestRollover[] {
  const from = segments[index];
  if (!from) return [];
  const left = segmentCreditsLeft(from);
  if (left <= 0) return [];
  const sink = segments.find((item) => item.id === "energy-ab" && item.acceptsRollover);
  const events: HarvestRollover[] = [];
  const us = segments.find((item) => item.share === "us" && item.id !== from.id);
  if (us && from.share !== "us") events.push({ from: from.id, to: us.id, credits: left, applied: false, reason: "us-share" });
  if (!sink || sink.id === from.id) {
    from.rolledOut += left;
    events.push({ from: from.id, to: "", credits: left, applied: false, reason: "unspent" });
    return events;
  }
  sink.rolledIn += left;
  from.rolledOut += left;
  events.push({ from: from.id, to: sink.id, credits: left, applied: true, reason: "next-segment" });
  return events;
}

export function harvestPageIsLast(input: {
  page: number;
  perPage: number;
  /** Apollo's organization array length before drops and domain merges. orgCount is the same number. */
  rawRows?: number;
  orgCount?: number;
  totalPages: number;
  totalEntries?: number | null;
  maxPages?: number | null;
}) {
  const rawRows = input.rawRows ?? input.orgCount ?? 0;
  const perPage = input.perPage > 0 ? input.perPage : 1;
  if (input.maxPages != null && input.maxPages > 0 && input.page >= input.maxPages) return true;
  if (rawRows < perPage) return true;
  if (input.totalPages > 1 && input.page >= input.totalPages) return true;
  if (rawRows >= perPage && input.totalEntries != null && input.totalEntries > input.page * perPage) return false;
  return false;
}

export function harvestCompanyQuery(segment: HarvestSegmentState, stepIndex: number, page: number, perPage: number): CompanySearchInput {
  const current = segment.steps[stepIndex] ?? segment.steps[0];
  return {
    country: segment.share === "us" ? "United States" : "Canada",
    locations: current?.locations ?? [],
    industries: segment.industries,
    keywords: segment.keywords,
    employeeRanges: segment.employeeRanges,
    page,
    perPage,
  };
}

export function harvestOutsideIcp(country: string) {
  const hay = country.trim().toLowerCase();
  if (!hay) return false;
  if (hay === "canada" || hay === "united states" || hay === "usa" || hay === "us" || hay === "u.s." || hay === "u.s.a.") return false;
  return true;
}

export function harvestRegion(input: { state?: string; country?: string; place?: string }, fallback: HarvestRegion): HarvestRegion {
  const place = `${input.state ?? ""} ${input.place ?? ""}`.toLowerCase();
  if (/alberta|calgary|edmonton|red deer/.test(place)) return "Alberta";
  const country = (input.country ?? "").trim().toLowerCase();
  if (country === "united states" || country === "usa" || country === "us" || country === "u.s." || country === "u.s.a.") return "United States";
  if (country === "canada" || /\bcanada\b/.test(place)) {
    if (fallback === "Alberta") return "Alberta";
    if (fallback === "United States") return "rest of Canada";
    return "rest of Canada";
  }
  return fallback;
}

export function chooseHarvestBuyer(people: readonly DomainPerson[], orgEmployees?: number | null): DomainPerson | null {
  const titled = people.filter((person) => person.id.trim() && titleFitsBuyerRole(person.title));
  const ordered = [...titled].sort((a, b) => TITLE_RANK[titleClass(a.title)] - TITLE_RANK[titleClass(b.title)] || a.title.localeCompare(b.title));
  for (const person of ordered) {
    const employees = parseHeadcount(person.headcount) ?? orgEmployees ?? null;
    if (headcountCountsAsBuyer(person.title, employees)) return person;
  }
  return null;
}

export function sentCardDomains(companies: readonly { id?: string; domain?: string }[]) {
  const wanted = new Set<string>(HARVEST_SENT_CARD_IDS);
  const found = new Set<string>();
  const domains: string[] = [];
  for (const company of companies) {
    const id = company.id?.trim() ?? "";
    if (!wanted.has(id)) continue;
    found.add(id);
    const domain = normalizeDomain(company.domain ?? "");
    if (domain && !domains.includes(domain)) domains.push(domain);
  }
  return { domains, missingIds: HARVEST_SENT_CARD_IDS.filter((id) => !found.has(id)) };
}

/** Every domain stored on the do-not-contact hash, including a cooldown that has not expired. */
export function dncDomains(entries: readonly Pick<DncEntry, "domain">[]) {
  const domains: string[] = [];
  for (const entry of entries) {
    const domain = normalizeDomain(entry.domain ?? "");
    if (domain && !domains.includes(domain)) domains.push(domain);
  }
  return domains;
}

export type HarvestEstimateSegment = {
  id: string;
  key: string;
  label: string;
  budget: number;
  share: HarvestShare;
  estimatedCompanies: number | null;
  estimatedPages: number | null;
  estimatedReveals: number | null;
  estimatedCredits: number | null;
  estimatedLeftover: number | null;
  gap: string;
};

/**
 * Page and credit estimate from the segment budgets and the known B Corp pool.
 * It does not call Apollo. A segment with no pool size reports null pages.
 * Assumption when the pool is known: one reveal per company, and one page credit per 100 companies.
 */
export function estimateHarvest(segments: readonly HarvestSegmentState[], budget: number) {
  const perPage = APOLLO_HARVEST_PER_PAGE;
  const rows: HarvestEstimateSegment[] = segments.map((segment) => {
    if (segment.estimatedCompanies == null) {
      return {
        id: segment.id,
        key: segment.key,
        label: segment.label,
        budget: segment.budget,
        share: segment.share,
        estimatedCompanies: null,
        estimatedPages: null,
        estimatedReveals: null,
        estimatedCredits: null,
        estimatedLeftover: null,
        gap: segment.gap,
      };
    }
    const estimatedPages = Math.max(1, Math.ceil(segment.estimatedCompanies / perPage));
    const pageCredits = Math.min(segment.budget, estimatedPages);
    const estimatedReveals = Math.min(segment.estimatedCompanies, Math.max(0, segment.budget - pageCredits));
    const estimatedCredits = pageCredits + estimatedReveals;
    return {
      id: segment.id,
      key: segment.key,
      label: segment.label,
      budget: segment.budget,
      share: segment.share,
      estimatedCompanies: segment.estimatedCompanies,
      estimatedPages: pageCredits,
      estimatedReveals,
      estimatedCredits,
      estimatedLeftover: Math.max(0, segment.budget - estimatedCredits),
      gap: segment.gap,
    };
  });
  const knownPages = rows.reduce((sum, row) => sum + (row.estimatedPages ?? 0), 0);
  const knownReveals = rows.reduce((sum, row) => sum + (row.estimatedReveals ?? 0), 0);
  const canada = segments.filter((segment) => segment.share === "canada").reduce((sum, segment) => sum + segment.budget, 0);
  const us = segments.filter((segment) => segment.share === "us").reduce((sum, segment) => sum + segment.budget, 0);
  return {
    dryRun: true,
    paidEndpointsCalled: false,
    hardCap: APOLLO_HARVEST_HARD_CAP,
    budget,
    perPage,
    orgSearchCredit: 1,
    peopleSearchCredit: 0,
    revealCredit: 1,
    segments: rows,
    knownPages,
    knownReveals,
    knownCredits: knownPages + knownReveals,
    canadaBudget: canada,
    usBudget: us,
    note: "Known pages are counted only where a pool size is configured. Other segments spend their budget on pages and reveals at run time. People search is free. One org-search page and one reveal each cost 1.",
  };
}

export function renderHarvestCsv(rows: readonly HarvestRow[]) {
  const lines = [HARVEST_CSV_COLUMNS.join(",")];
  for (const row of rows) {
    const cells = [
      row.company,
      row.domain,
      row.campaign,
      row.region,
      row.headcount,
      row.industry ?? "",
      row.person,
      row.title,
      row.email,
      row.emailStatus,
      row.revealDate,
      row.apolloId,
      row.creditsSpent,
    ];
    lines.push(cells.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function csvCell(value: string | number) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function blankSkips(): HarvestSkips {
  return { sent: 0, dnc: 0, duplicate: 0, notBuyer: 0, noPerson: 0, outside: 0, claimed: 0, suite: 0 };
}

function cloneSegment(segment: HarvestSegmentState, budget = segment.budget): HarvestSegmentState {
  return {
    ...segment,
    budget,
    spent: 0,
    rolledIn: 0,
    rolledOut: 0,
    industries: [...segment.industries],
    keywords: [...segment.keywords],
    employeeRanges: segment.employeeRanges ? [...segment.employeeRanges] : null,
    steps: segment.steps.map((item) => ({ region: item.region, locations: [...item.locations] })),
  };
}

export function parseHarvestBudget(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) return Number.NaN;
  return Math.min(value, APOLLO_HARVEST_HARD_CAP);
}

export function resolveHarvestPlan(input?: { budget?: unknown; segments?: unknown; envBudget?: string | null }): { error: string } | { budget: number; segments: HarvestSegmentState[] } {
  const env = parseHarvestBudget(input?.envBudget === undefined ? process.env.APOLLO_HARVEST_CREDIT_BUDGET : input.envBudget);
  if (Number.isNaN(env)) return { error: "budget" };
  const requested = parseHarvestBudget(input?.budget);
  if (Number.isNaN(requested)) return { error: "budget" };
  const fallback = env == null ? APOLLO_HARVEST_HARD_CAP : env;
  const budget = requested == null ? fallback : Math.min(requested, fallback);
  const catalogue = defaultHarvestSegments();
  if (input?.segments == null) return { budget, segments: catalogue.map((segment) => cloneSegment(segment)) };
  if (!Array.isArray(input.segments) || input.segments.length === 0) return { error: "segments" };
  const used = new Set<string>();
  const segments: HarvestSegmentState[] = [];
  for (const item of input.segments) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { error: "segments" };
    const row = item as { id?: unknown; budget?: unknown };
    if (typeof row.id !== "string") return { error: "segments" };
    const source = catalogue.find((segment) => segment.id === row.id);
    if (!source || used.has(source.id)) return { error: "segments" };
    const segmentBudget = row.budget == null ? source.budget : parseHarvestBudget(row.budget);
    if (segmentBudget == null || Number.isNaN(segmentBudget)) return { error: "segments" };
    used.add(source.id);
    segments.push(cloneSegment(source, segmentBudget));
  }
  const allocated = segments.reduce((sum, segment) => sum + segment.budget, 0);
  if (allocated > APOLLO_HARVEST_HARD_CAP) return { error: "segments" };
  return { budget, segments };
}

function emptyState(plan: { budget: number; segments: HarvestSegmentState[] }, today: string): HarvestState {
  return {
    version: 1,
    budget: plan.budget,
    hardCap: APOLLO_HARVEST_HARD_CAP,
    spent: 0,
    orgCredits: 0,
    revealCredits: 0,
    peopleSearches: 0,
    segmentIndex: 0,
    stepIndex: 0,
    page: 1,
    perPage: APOLLO_HARVEST_PER_PAGE,
    pending: null,
    segments: plan.segments,
    rollovers: [],
    skips: blankSkips(),
    calls: [],
    done: false,
    stopReason: "",
    error: "",
    startedOn: today,
    updatedAt: "",
  };
}

function safeParse(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function readState(raw: unknown): HarvestState | null {
  const value = typeof raw === "string" ? safeParse(raw) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const state = value as HarvestState;
  if (state.version !== 1 || !Array.isArray(state.segments) || !state.skips) return null;
  state.calls = Array.isArray(state.calls) ? state.calls : [];
  state.rollovers = Array.isArray(state.rollovers) ? state.rollovers : [];
  return state;
}

function storedRecord(raw: unknown): { kind: "claim"; reason?: string } | { kind: "row"; row: HarvestRow } | null {
  const value = typeof raw === "string" ? safeParse(raw) : raw;
  if (!value || typeof value !== "object") return null;
  const record = value as { kind?: unknown; reason?: unknown; row?: HarvestRow };
  if (record.kind === "claim") return { kind: "claim", reason: typeof record.reason === "string" ? record.reason : undefined };
  if (record.kind === "row" && record.row && typeof record.row.domain === "string") return { kind: "row", row: record.row };
  return null;
}

/** Retry-After is delay-seconds or an HTTP date. Null means the header was missing or not a delay. */
function harvestRetryAfterMs(header: string | null, nowMs: number): number | null {
  if (header == null) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.round(seconds * 1000);
  }
  const when = Date.parse(trimmed);
  if (!Number.isFinite(when)) return null;
  return Math.max(0, when - nowMs);
}

function harvestWriteError(error: unknown) {
  const message = error instanceof Error ? error.message.trim() : "";
  return message || "harvest row write failed";
}

/** @upstash/redis 1.41 hset is (key, fields). A third argument is ignored. */
async function writeHarvestRecord(redis: HarvestRedis, domain: string, value: string) {
  if (!redis.hset) throw new Error("harvest row write failed");
  await redis.hset(HARVEST_ROWS_KEY, { [domain]: value });
}

function parseHarvestReplay(raw: unknown): string[] | { error: "replay" } | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) return { error: "replay" };
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return { error: "replay" };
    const id = item.trim();
    if (!/^[a-z0-9:-]{1,40}$/.test(id) || ids.includes(id)) return { error: "replay" };
    ids.push(id);
  }
  return ids;
}

async function loadRows(redis: HarvestRedis): Promise<HarvestRow[]> {
  const hash = (await redis.hgetall?.(HARVEST_ROWS_KEY)) ?? {};
  const order = redis.lrange ? await redis.lrange(HARVEST_ORDER_KEY, 0, -1) : [];
  const domains: string[] = [];
  for (const item of order) {
    const domain = typeof item === "string" ? item : "";
    if (domain && !domains.includes(domain) && storedRecord(hash[domain])?.kind === "row") domains.push(domain);
  }
  for (const domain of Object.keys(hash)) {
    if (!domains.includes(domain) && storedRecord(hash[domain])?.kind === "row") domains.push(domain);
  }
  return domains.flatMap((domain) => {
    const stored = storedRecord(hash[domain]);
    return stored?.kind === "row" ? [stored.row] : [];
  });
}

async function saveState(redis: HarvestRedis, state: HarvestState, now: number, key = HARVEST_STATE_KEY) {
  state.updatedAt = new Date(now).toISOString();
  await redis.set(key, JSON.stringify(state));
}

function reconcile(state: HarvestState, rows: readonly HarvestRow[]) {
  const owned = rows.filter((row) => (state.pass === 2 ? row.pass === 2 : row.pass == null || row.pass === 1));
  const rowCredits = owned.reduce((sum, row) => sum + (Number.isFinite(row.creditsSpent) ? row.creditsSpent : 0), 0);
  const gap = rowCredits - state.revealCredits;
  if (gap <= 0) return;
  state.revealCredits += gap;
  state.spent += gap;
  const owner = state.pending ? state.segments[state.pending.segmentIndex] : state.segments[state.segmentIndex];
  if (owner) owner.spent += gap;
}

function publicState(state: HarvestState, rows: number, missingSentIds: readonly string[]) {
  const spent = state.pass === 2 ? (state.priorSpent ?? 0) + state.spent : state.spent;
  const remaining = state.pass === 2 ? Math.max(0, state.hardCap - spent) : Math.max(0, state.budget - state.spent);
  return {
    ok: state.stopReason !== "error",
    done: state.done,
    stopReason: state.stopReason,
    error: state.error,
    pass: state.pass ?? 1,
    hardCap: state.hardCap,
    budget: state.budget,
    spent,
    passSpent: state.spent,
    priorSpent: state.priorSpent ?? 0,
    remaining,
    orgCredits: state.orgCredits,
    revealCredits: state.revealCredits,
    peopleSearches: state.peopleSearches,
    segmentIndex: state.segmentIndex,
    stepIndex: state.stepIndex,
    page: state.page,
    rows,
    skips: state.skips,
    rollovers: state.rollovers,
    calls: state.calls,
    segments: state.segments.map((segment) => ({
      id: segment.id,
      key: segment.key,
      label: segment.label,
      budget: segment.budget,
      spent: segment.spent,
      rolledIn: segment.rolledIn,
      rolledOut: segment.rolledOut,
      left: segmentLedgerLeft(segment),
      share: segment.share,
      acceptsRollover: segment.acceptsRollover,
    })),
    missingSentIds,
  };
}

function finishSegment(state: HarvestState) {
  const events = state.pass === 2 ? rollPass2Remainder(state.segments, state.segmentIndex) : rollSegmentRemainder(state.segments, state.segmentIndex);
  if (events.length) {
    state.rollovers.push(...events);
    for (const event of events) {
      console.info(JSON.stringify({ harvest: "rollover", from: event.from, to: event.to, credits: event.credits, applied: event.applied, reason: event.reason }));
    }
  }
  if (state.pass === 2 && !state.revisited && state.segmentIndex + 1 >= state.segments.length && (state.resumeHeld || state.resumePage)) {
    const sink = state.segments.findIndex((item) => item.id === "energy-ab");
    if (sink >= 0 && segmentCreditsLeft(state.segments[sink]!) >= 1) {
      state.revisited = true;
      state.segmentIndex = sink;
      if (state.resumeHeld) {
        state.stepIndex = state.resumeHeld.stepIndex;
        state.page = state.resumeHeld.page;
        state.pending = state.resumeHeld;
        state.resumeHeld = null;
      } else {
        state.stepIndex = state.resumeStep ?? 0;
        state.page = state.resumePage ?? 1;
        state.pending = null;
        state.resumePage = undefined;
      }
      return;
    }
  }
  state.segmentIndex += 1;
  state.stepIndex = 0;
  state.page = 1;
  state.pending = null;
  if (state.segmentIndex >= state.segments.length) {
    state.done = true;
    state.stopReason = state.spent >= state.budget ? "budget" : "exhausted";
  }
}

export async function runHarvestChunk(input: {
  redis: HarvestRedis;
  fetchImpl: ApolloFetch;
  apiKey: string;
  plan?: { budget: number; segments: HarvestSegmentState[] };
  blocked?: { sent?: readonly string[]; dnc?: readonly string[] };
  today: string;
  now?: () => number;
  deadlineMs?: number;
  maxPaidCalls?: number;
  sleep?: (ms: number) => Promise<void>;
  missingSentIds?: readonly string[];
  /** Re-reveal domains already listed on these tranches. Does not move the walk or the rollover ledger. */
  replay?: readonly string[];
  /** Pass 2 keeps Pass 1 rows and its spend, and writes a separate ledger. */
  pass?: 2;
}): Promise<ReturnType<typeof publicState> & { replayLeft?: number }> {
  const now = input.now ?? Date.now;
  const started = now();
  const deadline = started + (input.deadlineMs ?? APOLLO_HARVEST_CHUNK_DEADLINE_MS);
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const sent = new Set((input.blocked?.sent ?? []).map((domain) => normalizeDomain(domain)).filter(Boolean));
  const dnc = new Set((input.blocked?.dnc ?? []).map((domain) => normalizeDomain(domain)).filter(Boolean));
  const suite = new Set<string>();
  const stateKey = input.pass === 2 ? HARVEST_PASS2_STATE_KEY : HARVEST_STATE_KEY;
  let stored = readState(await input.redis.get(stateKey));
  if (input.pass === 2 && !stored) {
    const pass1 = readState(await input.redis.get(HARVEST_STATE_KEY));
    if (!pass1 || !input.plan) throw new Error("harvest pass 1 missing");
    stored = emptyState(input.plan, input.today);
    stored.pass = 2;
    stored.priorSpent = pass1.spent;
    stored.priorCalls = pass1.calls;
    stored.budget = input.plan.budget;
    stored.hardCap = APOLLO_HARVEST_HARD_CAP;
  }
  if (input.pass === 2) {
    for (const entry of SUITE_RENTAL_SUPPRESSION) {
      const domain = normalizeDomain(entry.domain);
      if (domain) suite.add(domain);
    }
  }
  const state = stored ?? (input.plan ? emptyState(input.plan, input.today) : null);
  if (!state) throw new Error("harvest plan missing");
  const rows = await loadRows(input.redis);
  reconcile(state, rows);
  if (state.done && !input.replay) return publicState(state, rows.length, input.missingSentIds ?? []);
  state.stopReason = "";
  state.error = "";
  if (input.replay && state.spent < state.budget) state.done = false;
  if (input.replay?.some((id) => !state.segments.some((item) => item.id === id))) {
    return { ...publicState({ ...state, stopReason: "error", error: "replay" }, rows.length, input.missingSentIds ?? []), replayLeft: 0 };
  }

  let paid = 0;
  const paused = () => now() >= deadline || (input.maxPaidCalls != null && paid >= input.maxPaidCalls);
  const runLeft = () => {
    const room = state.pass === 2 ? state.hardCap - (state.priorSpent ?? 0) - state.spent : state.budget - state.spent;
    return Math.min(state.budget - state.spent, room);
  };
  const persist = () => saveState(input.redis, state, now(), stateKey);
  const clawBack = (segment: HarvestSegmentState) => {
    const over = -segmentCreditsLeft(segment);
    if (over <= 0 || segment.rolledOut <= 0) return;
    const take = Math.min(segment.rolledOut, over);
    segment.rolledOut -= take;
    let left = take;
    for (let index = state.rollovers.length - 1; index >= 0 && left > 0; index -= 1) {
      const event = state.rollovers[index];
      if (!event || event.from !== segment.id || !event.applied || event.credits <= 0) continue;
      const used = Math.min(event.credits, left);
      event.credits -= used;
      const recipient = state.segments.find((item) => item.id === event.to);
      if (recipient) recipient.rolledIn = Math.max(0, recipient.rolledIn - used);
      left -= used;
    }
  };

  const noteCall = (call: HarvestCall) => {
    state.calls.push(call);
    if (call.credits > 0) {
      state.spent += call.credits;
      const segment = state.segments.find((item) => item.id === call.segmentId) ?? state.segments[state.segmentIndex];
      if (segment) {
        segment.spent += call.credits;
        clawBack(segment);
      }
      if (call.kind === "org-search") state.orgCredits += call.credits;
      if (call.kind === "reveal") state.revealCredits += call.credits;
    }
    if (call.kind === "people-search") state.peopleSearches += 1;
  };

  const stopBudget = () => {
    state.done = true;
    state.stopReason = "budget";
  };

  const stopLimited = (kind: "time" | "http-429") => {
    if (kind === "time") {
      state.stopReason = "time";
      return;
    }
    state.stopReason = "error";
    state.error = "http-429";
    console.info(JSON.stringify({ harvest: "search-rate-limited", code: "http-429" }));
  };

  let lastSearchAt: number | null = null;
  const paceSearch = async (): Promise<"ok" | "time"> => {
    if (lastSearchAt != null) {
      const wait = APOLLO_HARVEST_SEARCH_GAP_MS - (now() - lastSearchAt);
      if (wait > 0) {
        if (now() + wait >= deadline) return "time";
        await sleep(wait);
      }
    }
    lastSearchAt = now();
    return "ok";
  };

  const runSearch = async <T extends { failure: string } | Record<string, unknown>>(
    call: (fetchImpl: ApolloFetch) => Promise<T>,
  ): Promise<T | { limited: "time" | "http-429" }> => {
    for (let attempt = 0; attempt <= APOLLO_HARVEST_RATE_LIMIT_RETRIES; attempt += 1) {
      const paced = await paceSearch();
      if (paced === "time") return { limited: "time" };
      let retryAfter: string | null = null;
      const fetchImpl: ApolloFetch = async (url, init) => {
        const response = await input.fetchImpl(url, init);
        if (response.status === 429) retryAfter = response.headers.get("retry-after");
        return response;
      };
      const result = await call(fetchImpl);
      const failure = "failure" in result && typeof result.failure === "string" ? result.failure : "";
      if (!failure || apolloFailureCode(failure) !== "http-429") return result;
      if (attempt >= APOLLO_HARVEST_RATE_LIMIT_RETRIES) return { limited: "http-429" };
      const wait = harvestRetryAfterMs(retryAfter, now()) ?? APOLLO_HARVEST_RATE_WINDOW_MS;
      if (now() + wait >= deadline) return { limited: "time" };
      await sleep(wait);
    }
    return { limited: "http-429" };
  };

  const isSearchLimited = (value: object): value is { limited: "time" | "http-429" } =>
    "limited" in value && (value.limited === "time" || value.limited === "http-429");

  const saveRecord = async (domain: string, value: string) => {
    try {
      await writeHarvestRecord(input.redis, domain, value);
      return true;
    } catch (error) {
      state.stopReason = "error";
      state.error = harvestWriteError(error);
      console.info(JSON.stringify({ harvest: "row-write-failed" }));
      return false;
    }
  };

  const orgFacts = (domain: string) => {
    const pendingOrg = state.pending?.orgs.find((item) => item.domain === domain);
    return {
      name: pendingOrg?.name || domain,
      country: pendingOrg?.country ?? "",
      stateName: pendingOrg?.state ?? "",
      place: pendingOrg?.place ?? "",
      employees: pendingOrg?.employees ?? null,
      industry: pendingOrg?.industry ?? "",
    };
  };
  const pickBuyer = (segment: HarvestSegmentState, people: DomainPerson[], employees: number | null) =>
    state.pass === 2 && segment.widenedTitles ? chooseBcorpPass2Buyer(people, employees) : chooseHarvestBuyer(people, employees);
  const claimReason = (peopleCount: number) => (peopleCount ? "notBuyer" : "noPerson");
  const reopenClaim = (segment: HarvestSegmentState, domain: string, reason?: string) => {
    if (state.pass !== 2 || !segment.widenedTitles) return false;
    if (reason === "noPerson" || reason === "reveal") return false;
    if (reason === "notBuyer") return true;
    if (reason) return false;
    const calls = [...(state.priorCalls ?? []), ...state.calls];
    const searched = calls.some((call) => call.kind === "people-search" && call.domain === domain && call.segmentId === "ca-bcorp");
    const revealed = calls.some((call) => (call.kind === "reveal" || call.kind === "reveal-failed") && call.domain === domain);
    return searched && !revealed;
  };
  const rowFor = (
    segment: HarvestSegmentState,
    domain: string,
    company: string,
    facts: { stateName?: string; state?: string; country: string; place: string; employees: number | null; industry: string },
    person: { name?: string; title?: string; email?: string; emailStatus?: string; id?: string; organizationCountry?: string } | null,
    buyer: { name: string; title: string; id: string },
    credits: number,
    fallback: HarvestRegion,
  ): HarvestRow => ({
    company,
    domain,
    campaign: segment.key,
    region: harvestRegion({ state: facts.stateName ?? facts.state, country: facts.country || person?.organizationCountry, place: facts.place }, fallback),
    headcount: facts.employees == null ? "" : String(facts.employees),
    industry: facts.industry,
    person: person?.name || buyer.name,
    title: person?.title || buyer.title,
    email: person?.email ?? "",
    emailStatus: person ? normalizeEmailStatus(person.emailStatus ?? "") : "empty",
    revealDate: input.today,
    apolloId: person?.id || buyer.id,
    creditsSpent: credits,
    pass: state.pass === 2 ? 2 : undefined,
  });

  const revealLoggedDomain = async (segment: HarvestSegmentState, domain: string): Promise<"ok" | "stop"> => {
    if (paused()) {
      state.stopReason = "time";
      return "stop";
    }
    if (runLeft() < 1) {
      stopBudget();
      return "stop";
    }
    const held = await input.redis.hget?.(HARVEST_ROWS_KEY, domain);
    const existing = storedRecord(held ?? null);
    if (existing?.kind === "row") {
      state.skips.duplicate += 1;
      return "ok";
    }
    if (existing?.kind === "claim" && !reopenClaim(segment, domain, existing.reason)) {
      state.skips.claimed += 1;
      return "ok";
    }
    const facts = orgFacts(domain);
    const people = await runSearch((fetchImpl) =>
      searchPeopleAtDomain({
        domain,
        org: facts.name,
        apiKey: input.apiKey,
        fetchImpl,
        sleep,
        maxRetries: 0,
        timeoutMs: 8_000,
      }),
    );
    if (isSearchLimited(people)) {
      stopLimited(people.limited);
      return "stop";
    }
    if ("failure" in people) {
      state.stopReason = "error";
      state.error = apolloFailureCode(people.failure);
      console.info(JSON.stringify({ harvest: "people-search-failed", code: state.error, segmentId: segment.id }));
      return "stop";
    }
    noteCall({ kind: "people-search", credits: people.credits, segmentId: segment.id, domain });
    const buyer = pickBuyer(segment, people.people, facts.employees);
    if (!buyer) {
      const reason = claimReason(people.people.length);
      state.skips[reason === "notBuyer" ? "notBuyer" : "noPerson"] += 1;
      if (!(await saveRecord(domain, JSON.stringify({ kind: "claim", reason })))) return "stop";
      return "ok";
    }
    if (paused()) {
      state.stopReason = "time";
      return "stop";
    }
    if (!(await saveRecord(domain, JSON.stringify({ kind: "claim", reason: "reveal" })))) return "stop";
    const revealed = await revealApolloPerson({
      personId: buyer.id,
      apiKey: input.apiKey,
      fetchImpl: input.fetchImpl,
      sleep,
      maxRetries: 1,
      timeoutMs: 12_000,
    });
    paid += 1;
    if ("failure" in revealed) {
      if (apolloFailureCode(revealed.failure) === "http-429") {
        stopLimited("http-429");
        return "stop";
      }
      noteCall({ kind: "reveal-failed", credits: 0, segmentId: segment.id, domain });
      console.info(JSON.stringify({ harvest: "reveal-failed", code: apolloFailureCode(revealed.failure), segmentId: segment.id }));
      return "ok";
    }
    const person = revealed.person;
    const fallback = segment.steps[0]?.region ?? "rest of Canada";
    const row = rowFor(segment, domain, facts.name, facts, person, buyer, revealed.credits, fallback);
    noteCall({ kind: "reveal", credits: revealed.credits, segmentId: segment.id, domain });
    if (!(await saveRecord(domain, JSON.stringify({ kind: "row", row })))) return "stop";
    if (input.redis.rpush) await input.redis.rpush(HARVEST_ORDER_KEY, domain);
    return "ok";
  };

  const captureLoggedReveals = async (segmentIds: readonly string[]) => {
    const wanted = new Set(segmentIds);
    const seen = new Set<string>();
    for (const call of [...state.calls]) {
      if (state.stopReason === "error" || state.stopReason === "time" || state.done) return;
      if (call.kind !== "reveal" || !wanted.has(call.segmentId)) continue;
      const domain = normalizeDomain(call.domain);
      if (!domain || seen.has(domain)) continue;
      seen.add(domain);
      const segment = state.segments.find((item) => item.id === call.segmentId);
      if (!segment) continue;
      if ((await revealLoggedDomain(segment, domain)) === "stop") return;
    }
  };

  const unsavedRevealCount = async (segmentIds: readonly string[]) => {
    const wanted = new Set(segmentIds);
    const hash = (await input.redis.hgetall?.(HARVEST_ROWS_KEY)) ?? {};
    const seen = new Set<string>();
    let left = 0;
    for (const call of state.calls) {
      if (call.kind !== "reveal" || !wanted.has(call.segmentId)) continue;
      const domain = normalizeDomain(call.domain);
      if (!domain || seen.has(domain)) continue;
      seen.add(domain);
      const stored = storedRecord(hash[domain]);
      if (stored?.kind === "row" || stored?.kind === "claim") continue;
      left += 1;
    }
    return left;
  };

  if (input.replay) await captureLoggedReveals(input.replay);
  else {
    const current = state.segments[state.segmentIndex];
    if (current) await captureLoggedReveals([current.id]);
  }

  while (!state.done) {
    // The callbacks above assign stopReason. The earlier empty assignment must not hide that.
    const reason = state.stopReason as HarvestState["stopReason"];
    if (input.replay || reason === "error" || reason === "time") break;
    if (paused()) {
      state.stopReason = "time";
      break;
    }
    if (runLeft() <= 0) {
      stopBudget();
      break;
    }
    const segment = state.segments[state.segmentIndex];
    if (!segment) {
      state.done = true;
      state.stopReason = "exhausted";
      break;
    }
    if (segmentCreditsLeft(segment) <= 0) {
      finishSegment(state);
      continue;
    }
    if (!state.pending) {
      if (paused() || runLeft() < 1 || segmentCreditsLeft(segment) < 1) {
        if (runLeft() < 1) stopBudget();
        else if (segmentCreditsLeft(segment) < 1) finishSegment(state);
        else state.stopReason = "time";
        break;
      }
      const query = harvestCompanyQuery(segment, state.stepIndex, state.page, state.perPage);
      const searched = await runSearch((fetchImpl) =>
        searchApolloCompanies({
          ...query,
          apiKey: input.apiKey,
          fetchImpl,
          sleep,
          maxRetries: 0,
          timeoutMs: 20_000,
        }),
      );
      if (isSearchLimited(searched)) {
        stopLimited(searched.limited);
        break;
      }
      if ("failure" in searched) {
        state.stopReason = "error";
        state.error = apolloFailureCode(searched.failure);
        console.info(JSON.stringify({ harvest: "org-search-failed", code: state.error, segmentId: segment.id }));
        break;
      }
      paid += 1;
      noteCall({ kind: "org-search", credits: searched.credits, segmentId: segment.id, domain: "" });
      const rawRows = searched.rawRows ?? searched.organizations.length;
      console.info(JSON.stringify({
        harvest: "org-search-page",
        segment: segment.id,
        step: state.stepIndex,
        page: state.page,
        rawRows,
        keptRows: searched.organizations.length,
        total_entries: searched.totalEntries,
        total_pages: searched.totalPages,
        dropReasons: searched.dropReasons ?? null,
      }));
      const orgs: PendingOrg[] = [];
      for (const org of searched.organizations) {
        const domain = normalizeDomain(org.domain);
        if (!domain || orgs.some((item) => item.domain === domain)) continue;
        orgs.push({
          id: org.id,
          name: org.name,
          domain,
          country: org.country,
          state: org.state,
          place: org.place,
          employees: org.employees,
          industry: org.industry,
        });
      }
      state.pending = {
        segmentIndex: state.segmentIndex,
        stepIndex: state.stepIndex,
        page: state.page,
        lastPage: harvestPageIsLast({
          page: state.page,
          perPage: state.perPage,
          rawRows,
          totalPages: searched.totalPages,
          totalEntries: searched.totalEntries,
          maxPages: state.revisited ? null : segment.maxPages,
        }),
        cursor: 0,
        orgs,
      };
      await persist();
      if (paused()) {
        state.stopReason = "time";
        break;
      }
    }

    if (!state.pending) break;
    const pending = state.pending;
    const pageSegment = state.segments[pending.segmentIndex] ?? segment;
    const fallback = pageSegment.steps[pending.stepIndex]?.region ?? "rest of Canada";
    while (pending.cursor < pending.orgs.length) {
      if (paused()) {
        state.stopReason = "time";
        break;
      }
      if (runLeft() < 1) {
        stopBudget();
        break;
      }
      if (segmentCreditsLeft(pageSegment) < 1) {
        if (state.pass === 2 && pageSegment.id === "energy-ab" && !state.revisited) {
          state.resumeHeld = pending;
          state.pending = null;
          state.segmentIndex += 1;
          state.stepIndex = 0;
          state.page = 1;
          break;
        }
        pending.cursor = pending.orgs.length;
        pending.lastPage = true;
        pending.stepIndex = pageSegment.steps.length;
        break;
      }
      const org = pending.orgs[pending.cursor];
      if (!org) break;
      const held = await input.redis.hget?.(HARVEST_ROWS_KEY, org.domain);
      const existing = storedRecord(held ?? null);
      if (sent.has(org.domain)) state.skips.sent += 1;
      else if (dnc.has(org.domain)) state.skips.dnc += 1;
      else if (suite.has(org.domain)) state.skips.suite = (state.skips.suite ?? 0) + 1;
      else if (existing?.kind === "row") state.skips.duplicate += 1;
      else if (existing?.kind === "claim" && !reopenClaim(pageSegment, org.domain, existing.reason)) state.skips.claimed += 1;
      else if (harvestOutsideIcp(org.country)) state.skips.outside += 1;
      else {
        const people = await runSearch((fetchImpl) =>
          searchPeopleAtDomain({
            domain: org.domain,
            org: org.name,
            apiKey: input.apiKey,
            fetchImpl,
            sleep,
            maxRetries: 0,
            timeoutMs: 8_000,
          }),
        );
        if (isSearchLimited(people)) {
          stopLimited(people.limited);
          break;
        }
        if ("failure" in people) {
          state.stopReason = "error";
          state.error = apolloFailureCode(people.failure);
          console.info(JSON.stringify({ harvest: "people-search-failed", code: state.error, segmentId: pageSegment.id }));
          break;
        }
        noteCall({ kind: "people-search", credits: people.credits, segmentId: pageSegment.id, domain: org.domain });
        const buyer = pickBuyer(pageSegment, people.people, org.employees);
        if (!buyer) {
          const reason = claimReason(people.people.length);
          state.skips[reason === "notBuyer" ? "notBuyer" : "noPerson"] += 1;
          if (!(await saveRecord(org.domain, JSON.stringify({ kind: "claim", reason })))) break;
        } else if (paused()) {
          state.stopReason = "time";
          break;
        } else {
          if (!(await saveRecord(org.domain, JSON.stringify({ kind: "claim", reason: "reveal" })))) break;
          const revealed = await revealApolloPerson({
            personId: buyer.id,
            apiKey: input.apiKey,
            fetchImpl: input.fetchImpl,
            sleep,
            maxRetries: 1,
            timeoutMs: 12_000,
          });
          paid += 1;
          if ("failure" in revealed) {
            if (apolloFailureCode(revealed.failure) === "http-429") {
              stopLimited("http-429");
              break;
            }
            noteCall({ kind: "reveal-failed", credits: 0, segmentId: pageSegment.id, domain: org.domain });
            console.info(JSON.stringify({ harvest: "reveal-failed", code: apolloFailureCode(revealed.failure), segmentId: pageSegment.id }));
          } else {
            const person = revealed.person;
            const row = rowFor(
              pageSegment,
              org.domain,
              org.name,
              { state: org.state, country: org.country, place: org.place, employees: org.employees, industry: org.industry },
              person,
              buyer,
              revealed.credits,
              fallback,
            );
            noteCall({ kind: "reveal", credits: revealed.credits, segmentId: pageSegment.id, domain: org.domain });
            if (!(await saveRecord(org.domain, JSON.stringify({ kind: "row", row })))) break;
            if (input.redis.rpush) await input.redis.rpush(HARVEST_ORDER_KEY, org.domain);
          }
        }
      }
      if (!state.pending) break;
      pending.cursor += 1;
      await persist();
      if (state.done) break;
    }
    if (!state.pending) {
      await persist();
      continue;
    }
    if (state.stopReason === "error" || state.stopReason === "time" || state.done) break;
    if (pending.cursor < pending.orgs.length) break;
    if (pending.lastPage) {
      const pausedForCeiling =
        state.pass === 2 &&
        pageSegment.id === "energy-ab" &&
        !state.revisited &&
        pageSegment.maxPages != null &&
        pending.page >= pageSegment.maxPages &&
        segmentCreditsLeft(pageSegment) >= 1;
      if (pausedForCeiling) {
        state.resumePage = pending.page + 1;
        state.resumeStep = pending.stepIndex;
        state.pending = null;
        state.segmentIndex += 1;
        state.stepIndex = 0;
        state.page = 1;
        await persist();
        continue;
      }
      const stepCount = pageSegment.steps.length;
      state.pending = null;
      if (pending.stepIndex + 1 < stepCount) {
        state.stepIndex = pending.stepIndex + 1;
        state.page = 1;
      } else finishSegment(state);
    } else {
      state.page = pending.page + 1;
      state.stepIndex = pending.stepIndex;
      state.pending = null;
    }
    await persist();
  }

  if (input.replay && state.segmentIndex >= state.segments.length && state.stopReason !== "error" && state.stopReason !== "time" && state.spent < state.budget) {
    state.done = true;
    state.stopReason = state.spent >= state.budget ? "budget" : "exhausted";
  }
  if (state.spent >= state.budget && !state.done && state.stopReason !== "error") stopBudget();
  if (state.pass === 2 && (state.priorSpent ?? 0) + state.spent >= state.hardCap && !state.done && state.stopReason !== "error") stopBudget();
  await persist();
  const written = await loadRows(input.redis);
  console.info(JSON.stringify({ harvest: "chunk", done: state.done, stopReason: state.stopReason, spent: state.spent, budget: state.budget, rows: written.length }));
  const published = publicState(state, written.length, input.missingSentIds ?? []);
  if (!input.replay) return published;
  return { ...published, replayLeft: await unsavedRevealCount(input.replay) };
}

type HarvestDeps = {
  fetchImpl?: ApolloFetch;
  redis?: HarvestRedis | null;
  apiKey?: string | null;
  /** When set, replaces APOLLO_HARVEST_CREDIT_BUDGET for this call. */
  envBudget?: string | null;
  now?: Date;
  sleep?: (ms: number) => Promise<void>;
  loadBlocked?: (redis: HarvestRedis) => Promise<{ sent: string[]; dnc: string[]; missingSentIds: string[] }>;
};

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

async function defaultBlocked(redis: HarvestRedis) {
  const { LEADS_KEY, parseBook } = await import("./leads-desk.ts");
  const { loadDoNotContact } = await import("./leads-hunter.ts");
  const raw = await redis.get(LEADS_KEY);
  const companies = raw ? parseBook(raw).companies : [];
  const sent = sentCardDomains(companies);
  const entries = await loadDoNotContact(redis as never);
  return { sent: sent.domains, dnc: dncDomains(entries), missingSentIds: [...sent.missingIds] };
}

export async function handleApolloHarvest(request: Request, deps: HarvestDeps = {}) {
  if (!bearerConfigured(request.headers.get("authorization"), process.env.HUNTER_WRITE_TOKEN)) {
    return json({ error: "Unauthorized" }, 401);
  }
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return json({ error: "invalid", field: "url" }, 400);
  }
  let body: Record<string, unknown> = {};
  if (request.method === "POST") {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > 20_000) return json({ error: "Payload too large" }, 413);
    if (bytes.byteLength > 0) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "invalid", field: "body" }, 400);
        body = parsed as Record<string, unknown>;
      } catch {
        return json({ error: "invalid", field: "body" }, 400);
      }
    }
  }
  const replay = parseHarvestReplay(body.replay);
  if (replay && "error" in replay) return json({ error: "invalid", field: "replay" }, 400);
  if (body.pass != null && body.pass !== 1 && body.pass !== 2) return json({ error: "invalid", field: "pass" }, 400);
  if (body.pass === 2 && replay) return json({ error: "invalid", field: "replay" }, 400);
  const dryRun = url.searchParams.get("dryRun") === "1" || url.searchParams.get("dryRun") === "true" || body.dryRun === true;
  if (body.pass === 2 && dryRun) return json(estimateHarvest(pass2HarvestSegments(), APOLLO_HARVEST_PASS2_BUDGET), 200);
  const budgetRaw = body.budget ?? (url.searchParams.has("budget") ? url.searchParams.get("budget") : undefined);
  const planInput: { budget?: unknown; segments?: unknown; envBudget?: string | null } = { budget: budgetRaw, segments: body.segments };
  if (deps.envBudget !== undefined) planInput.envBudget = deps.envBudget;
  const needsPlan = dryRun || request.method === "POST";
  const plan = needsPlan ? resolveHarvestPlan(planInput) : null;
  if (plan && "error" in plan) return json({ error: "invalid", field: plan.error }, 400);
  if (dryRun && plan && !("error" in plan)) return json(estimateHarvest(plan.segments, plan.budget), 200);

  const redis = deps.redis === undefined ? await (await import("./leads-book.ts")).getRedisClient() : deps.redis;
  if (!redis?.hset || !redis.hget || !redis.hgetall) return json({ error: "Unavailable", retryable: true }, 503);
  const today = edmontonToday(deps.now ?? new Date());
  if (request.method === "GET" && url.searchParams.get("format") === "csv") {
    const rows = await loadRows(redis);
    return new Response(renderHarvestCsv(rows), {
      status: 200,
      headers: { ...NO_STORE, "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="apollo-harvest.csv"' },
    });
  }
  if (request.method === "GET") {
    const state = readState(await redis.get(HARVEST_STATE_KEY));
    const rows = await loadRows(redis);
    if (!state) {
      const idle = resolveHarvestPlan(planInput);
      const budget = "error" in idle ? APOLLO_HARVEST_HARD_CAP : idle.budget;
      return json({ ok: true, done: false, spent: 0, budget, hardCap: APOLLO_HARVEST_HARD_CAP, rows: rows.length, rollovers: [], calls: [] }, 200);
    }
    return json(publicState(state, rows.length, []), 200);
  }
  if (!plan || "error" in plan) return json({ error: "invalid", field: "budget" }, 400);

  const key = deps.apiKey !== undefined ? deps.apiKey : apolloApiKey();
  if (!key) return json({ error: "no Apollo key" }, 503);
  const token = randomUUID();
  const locked = await redis.set(HARVEST_LOCK_KEY, token, { nx: true, ex: 360 });
  if (!locked) return json({ error: "busy", retryable: true }, 409);
  try {
    const blocked = await (deps.loadBlocked ?? defaultBlocked)(redis);
    let chunkPlan = plan;
    let chunkPass: 2 | undefined;
    if (body.pass === 2) {
      const pass1 = readState(await redis.get(HARVEST_STATE_KEY));
      if (!pass1) return json({ error: "pass1-missing" }, 409);
      const next = pass2Plan(pass1.spent);
      chunkPlan = { budget: next.budget, segments: next.segments };
      chunkPass = 2;
    }
    const result = await runHarvestChunk({
      redis,
      fetchImpl: deps.fetchImpl ?? fetch,
      apiKey: key,
      plan: chunkPlan ?? undefined,
      blocked,
      today,
      now: deps.now ? () => deps.now!.getTime() : undefined,
      sleep: deps.sleep,
      missingSentIds: blocked.missingSentIds,
      replay,
      pass: chunkPass,
    });
    if (result.error === "replay") return json({ error: "invalid", field: "replay" }, 400);
    if (result.stopReason === "error" && result.error === "http-429") return json({ ...result, retryable: true }, 429);
    return json(result, result.stopReason === "error" ? 502 : 200);
  } catch {
    console.info(JSON.stringify({ harvest: "chunk", error: "failed" }));
    return json({ error: "Unavailable", retryable: true }, 503);
  } finally {
    const current = await redis.get<string>(HARVEST_LOCK_KEY);
    if (current === token && redis.del) await redis.del(HARVEST_LOCK_KEY);
  }
}

/** Search body for tests and for a dry inspection of the filters. No key is included. */
export function harvestSearchBody(segment: HarvestSegmentState, stepIndex = 0, page = 1) {
  return companySearchBody(harvestCompanyQuery(segment, stepIndex, page, APOLLO_HARVEST_PER_PAGE));
}
