/**
 * Staged campaigns from CO-30 and Compass's locked brief, 16 Dec 2026.
 * One entry filter per campaign. Location and a headcount band are scope, not extra fit keywords.
 * The active lead and base `brief:tech` run on the same day.
 * A Canadian slot is never filled from the United States.
 * Pure planning only. No Apollo call and no Redis write.
 *
 * Overlap follows Compass v2, 17 Dec 2026: energy-ab, ca-bcorp, base tech, then ab-drive.
 * An Alberta energy company is `brief:energy-ab` even when it is also a B Corp.
 * Alberta technology is base tech, not ab-drive. ab-drive is the remaining Alberta headquarters.
 * prof, us-bcorp, and energy-roc stay defined and take no Pass 2 credits. They are not ahead of the primaries.
 */

import { companySearchBody, type CompanySearchInput } from "./apollo.ts";
import { companyCountry } from "../data/hunter-profile.ts";
import { ALBERTA_LOCATIONS, REST_OF_CANADA_LOCATIONS, companyBuyerBlock } from "./hunter-campaign.ts";
import { HUNTER_PEOPLE_EMPLOYEE_RANGES } from "./hunter-config.ts";
import { normalizeDomain } from "./lead-score.ts";

/** Primaries first. prof and us-bcorp stay last so a later warm can still name them. Pass 2 gives them no credits. */
export const LEAD_ORDER = ["energy-ab", "ca-bcorp", "ab-drive", "prof", "us-bcorp"] as const;
export const HELD_CAMPAIGNS = ["prof", "us-bcorp", "energy-roc"] as const;
export const BASE_CAMPAIGN_ID = "tech" as const;
export const OPEN_LANE_ID = "open" as const;

export type LeadCampaignId = (typeof LEAD_ORDER)[number];
export type HeldCampaignId = (typeof HELD_CAMPAIGNS)[number];
export type StagedCampaignId = LeadCampaignId | HeldCampaignId | typeof BASE_CAMPAIGN_ID | typeof OPEN_LANE_ID;
export type StagedGeo = "AB" | "RoC" | "US";

/** 16 Alberta, 22 rest of Canada, 10 United States. Unfilled slots do not carry over. */
export const SLOT_TARGET = { AB: 16, RoC: 22, US: 10 } as const;
export const DAILY_CONTACT_READY = SLOT_TARGET.AB + SLOT_TARGET.RoC + SLOT_TARGET.US;

/**
 * 11 to 500 at entry, as Apollo's buckets. Canadian B Corps do not send this band.
 * A company outside the band is ranked later. It is not dropped.
 */
export const HEADCOUNT_AT_ENTRY = [...HUNTER_PEOPLE_EMPLOYEE_RANGES] as readonly string[];

/**
 * The live `professional` tag searches only "management consulting".
 * Accounting, legal, and engineering use Apollo's published industry names.
 * Confirm those three names against Apollo before the first professional-services pull.
 */
export const PROFESSIONAL_INDUSTRIES = ["management consulting", "accounting", "law practice", "civil engineering"] as const;

export const B_CORP_KEYWORD = "b corp";

const TECH_INDUSTRY = "information technology & services";
const ENERGY_INDUSTRY = "oil & energy";
const CANADA_LOCATION = ["Canada"] as const;
const US_LOCATION = ["United States"] as const;

export type EntryFilter =
  | { kind: "industry"; industries: readonly string[] }
  | { kind: "keyword"; keywords: readonly ["b corp"] }
  | { kind: "location"; locations: readonly string[] };

export type SearchScope = {
  campaignId: Exclude<StagedCampaignId, "open">;
  geos: readonly StagedGeo[];
  locations: readonly string[];
};

export type StagedCandidate = {
  domain: string;
  name: string;
  geo: StagedGeo | null;
  employees?: number | null;
  industry?: string;
  keywords?: readonly string[];
  /** Headquarters state or province, used to order United States fills. */
  region?: string;
  /** Priority D: a named Canadian division or team lead is identifiable. */
  namedTeamLead?: boolean;
  /** A fit found outside the campaigns. Tagged `brief:open` only when nothing earlier matches. */
  rankingFit?: boolean;
};

export type CompanyWorkState = {
  domain: string;
  status: "approached" | "ruled-out";
  campaignId: string;
  reason?: string;
};

export type StagedFiledCard = {
  domain: string;
  name: string;
  /** `brief:<id>` */
  campaignId: string;
  /** The campaign slug, without the `brief:` prefix. */
  segment: string;
  geo: StagedGeo;
  /** `warmed` rows are not slot fills and are not marked approached. */
  status: "approached" | "warmed";
  countsTowardSlots: boolean;
};

export type StagedShortfall = {
  geo: StagedGeo;
  count: number;
  reason: string;
};

export type StagedDayReport = {
  ok: true;
  activeLead: LeadCampaignId;
  base: typeof BASE_CAMPAIGN_ID;
  target: typeof SLOT_TARGET;
  filed: { AB: number; RoC: number; US: number };
  /** Filed counts beside 16/22/10. */
  mix: string;
  shortfall: StagedShortfall[];
  cards: StagedFiledCard[];
  warmed: StagedFiledCard[];
  ruledOut: CompanyWorkState[];
  /** Prior work plus this day's approached and ruled-out rows. A second run with this list files nothing new. */
  work: CompanyWorkState[];
};

export type StagedDayInput = {
  activeLead: LeadCampaignId;
  candidates: readonly StagedCandidate[];
  work?: readonly CompanyWorkState[];
  /** List the next lead's companies without counting them toward today's slots. */
  warmNext?: boolean;
  /** Pages pulled and contact-ready rate, copied onto a shortfall when the day ends short. */
  pullNote?: string;
};

const CAMPAIGN_GEOS: Record<StagedCampaignId, readonly StagedGeo[]> = {
  tech: ["AB", "RoC", "US"],
  "ca-bcorp": ["AB", "RoC"],
  "ab-drive": ["AB"],
  "energy-ab": ["AB"],
  "energy-roc": ["RoC"],
  prof: ["AB", "RoC"],
  "us-bcorp": ["US"],
  open: ["AB", "RoC", "US"],
};

/** Tagging order. Base tech is ahead of ab-drive, so Alberta technology is not swallowed by the drive-to list. */
const OVERLAP_ORDER: readonly StagedCampaignId[] = ["energy-ab", "ca-bcorp", BASE_CAMPAIGN_ID, "ab-drive", "energy-roc", "prof", "us-bcorp", OPEN_LANE_ID];

export function briefTag(campaignId: string) {
  return campaignId.startsWith("brief:") ? campaignId : `brief:${campaignId}`;
}

export function campaignSlug(campaignId: string) {
  const slug = campaignId.startsWith("brief:") ? campaignId.slice("brief:".length) : campaignId;
  return slug === "energy" ? "energy-ab" : slug;
}

export function isLeadCampaign(id: string): id is LeadCampaignId {
  return (LEAD_ORDER as readonly string[]).includes(id);
}

export function entryFilter(campaignId: string): EntryFilter | null {
  switch (campaignSlug(campaignId)) {
    case "tech":
      return { kind: "industry", industries: [TECH_INDUSTRY] };
    case "ca-bcorp":
    case "us-bcorp":
      return { kind: "keyword", keywords: [B_CORP_KEYWORD] };
    case "ab-drive":
      return { kind: "location", locations: [...ALBERTA_LOCATIONS] };
    case "energy":
    case "energy-ab":
    case "energy-roc":
      return { kind: "industry", industries: [ENERGY_INDUSTRY] };
    case "prof":
      return { kind: "industry", industries: [...PROFESSIONAL_INDUSTRIES] };
    default:
      return null;
  }
}

/** Location scopes for one campaign. `open` is not a search. */
export function searchScopes(campaignId: string): SearchScope[] {
  const id = campaignSlug(campaignId);
  switch (id) {
    case "tech":
      return [
        { campaignId: "tech", geos: ["AB"], locations: [...ALBERTA_LOCATIONS] },
        { campaignId: "tech", geos: ["RoC"], locations: ["British Columbia, Canada", "Ontario, Canada"] },
        { campaignId: "tech", geos: ["US"], locations: ["California, United States", "Washington, United States"] },
      ];
    case "ca-bcorp":
      return [{ campaignId: "ca-bcorp", geos: ["AB", "RoC"], locations: [...CANADA_LOCATION] }];
    case "ab-drive":
      return [{ campaignId: "ab-drive", geos: ["AB"], locations: [...ALBERTA_LOCATIONS] }];
    case "energy":
    case "energy-ab":
      return [{ campaignId: "energy-ab", geos: ["AB"], locations: [...ALBERTA_LOCATIONS] }];
    case "energy-roc":
      return [{ campaignId: "energy-roc", geos: ["RoC"], locations: [...REST_OF_CANADA_LOCATIONS] }];
    case "prof":
      return [{ campaignId: "prof", geos: ["AB", "RoC"], locations: [...CANADA_LOCATION] }];
    case "us-bcorp":
      return [{ campaignId: "us-bcorp", geos: ["US"], locations: [...US_LOCATION] }];
    default:
      return [];
  }
}

function headcountAtEntry(campaignId: string) {
  return campaignSlug(campaignId) !== "ca-bcorp";
}

function searchInput(scope: SearchScope, page: number, perPage: number): CompanySearchInput {
  const filter = entryFilter(scope.campaignId);
  const industries = filter?.kind === "industry" ? [...filter.industries] : [];
  const keywords = filter?.kind === "keyword" ? [...filter.keywords] : [];
  const country = scope.geos.length === 1 && scope.geos[0] === "US" ? "United States" : "Canada";
  return {
    country,
    locations: [...scope.locations],
    industries,
    keywords,
    employeeRanges: headcountAtEntry(scope.campaignId) ? [...HEADCOUNT_AT_ENTRY] : null,
    page,
    perPage,
  };
}

/** The company-search input for one scope. Null when that scope does not exist. */
export function stagedSearchInput(campaignId: string, scopeIndex = 0, page = 1, perPage = 100): CompanySearchInput | null {
  const scope = searchScopes(campaignId)[scopeIndex];
  if (!scope) return null;
  return searchInput(scope, page, perPage);
}

/**
 * The Apollo company-search body for one scope.
 * Keywords are always set: an empty list, or only "b corp". Omitting them would send the six default fit tags.
 */
export function apolloEntryQuery(campaignId: string, scopeIndex = 0, page = 1, perPage = 100) {
  const input = stagedSearchInput(campaignId, scopeIndex, page, perPage);
  if (!input) return null;
  return companySearchBody(input);
}

/** Headquarters bucket. Null is outside Canada and the United States. */
export function geoFromPlace(input: { country?: string | null; place?: string | null; city?: string | null; state?: string | null }): StagedGeo | null {
  const place = [input.place, input.state, input.country].filter((part) => part && part.trim()).join(", ");
  const country = companyCountry({ place, city: input.city });
  if (country !== "Canada" && country !== "United States") return null;
  if (country === "United States") return "US";
  const state = (input.state ?? "").trim().toLowerCase();
  const hay = `${input.city ?? ""} ${input.state ?? ""} ${input.place ?? ""}`.toLowerCase();
  if (state === "ab" || state === "alberta" || /\b(alberta|calgary|edmonton|red deer)\b/.test(hay)) return "AB";
  return "RoC";
}

export function servesGeo(campaignId: string, geo: StagedGeo) {
  const geos = CAMPAIGN_GEOS[campaignSlug(campaignId) as StagedCampaignId];
  return geos?.includes(geo) ?? false;
}

function haystack(candidate: StagedCandidate) {
  return `${candidate.industry ?? ""} ${(candidate.keywords ?? []).join(" ")}`.toLowerCase();
}

function isBcorp(candidate: StagedCandidate) {
  return /\bb corp\b|\bb corporation\b|\bcertified b corporation\b|\bcertified b\b/.test(haystack(candidate));
}

function isEnergy(candidate: StagedCandidate) {
  return haystack(candidate).includes(ENERGY_INDUSTRY);
}

function isTech(candidate: StagedCandidate) {
  return haystack(candidate).includes(TECH_INDUSTRY);
}

function isProf(candidate: StagedCandidate) {
  const hay = haystack(candidate);
  return PROFESSIONAL_INDUSTRIES.some((industry) => hay.includes(industry));
}

const MATCHERS: Record<StagedCampaignId, (candidate: StagedCandidate) => boolean> = {
  "energy-ab": (candidate) => candidate.geo === "AB" && isEnergy(candidate),
  "ca-bcorp": (candidate) => candidate.geo !== "US" && isBcorp(candidate),
  "ab-drive": (candidate) => candidate.geo === "AB",
  "energy-roc": (candidate) => candidate.geo === "RoC" && isEnergy(candidate),
  prof: (candidate) => candidate.geo !== "US" && isProf(candidate),
  "us-bcorp": (candidate) => candidate.geo === "US" && isBcorp(candidate),
  tech: (candidate) => isTech(candidate),
  open: (candidate) => candidate.rankingFit === true,
};

/** First matching campaign in overlap order. `open` is only a ranking fit that matched nothing earlier. */
export function firstMatchingCampaign(candidate: StagedCandidate): StagedCampaignId | null {
  if (candidate.geo == null) return null;
  for (const id of OVERLAP_ORDER) {
    if (MATCHERS[id](candidate)) return id;
  }
  return null;
}

export type BcorpOrder =
  | { kind: "keep"; rank: number; band: "A" | "B" | "C" | "D" | "unknown" }
  | { kind: "rule-out"; reason: string };

/** Work order for a Canadian B Corp. The search itself has no headcount filter. */
export function bcorpWorkOrder(employees: number | null | undefined, namedTeamLead = false): BcorpOrder {
  if (employees == null) return { kind: "keep", rank: 4, band: "unknown" };
  if (employees < 6) return { kind: "rule-out", reason: "too small for a group of six" };
  if (employees < 11) return { kind: "keep", rank: 2, band: "C" };
  if (employees <= 500) return { kind: "keep", rank: 0, band: "A" };
  if (employees <= 2000) return { kind: "keep", rank: 1, band: "B" };
  if (namedTeamLead) return { kind: "keep", rank: 3, band: "D" };
  return { kind: "rule-out", reason: "no identifiable team buyer" };
}

/**
 * Warm the next lead when the active one has 3 weekdays or fewer left at its recent pace,
 * or 100 or fewer unworked companies, whichever comes first.
 */
export function shouldWarmNext(input: { unworked: number; recentDailyPace: number }) {
  if (input.unworked <= 100) return true;
  if (input.recentDailyPace <= 0) return false;
  return Math.ceil(input.unworked / input.recentDailyPace) <= 3;
}

export function nextLead(activeLead: string): LeadCampaignId | null {
  const index = LEAD_ORDER.indexOf(campaignSlug(activeLead) as LeadCampaignId);
  if (index < 0) return null;
  return LEAD_ORDER[index + 1] ?? null;
}

export function campaignProgress(domains: readonly string[], work: readonly CompanyWorkState[]) {
  const done = new Map<string, CompanyWorkState>();
  for (const row of work) {
    const domain = normalizeDomain(row.domain);
    if (domain) done.set(domain, row);
  }
  let approached = 0;
  let ruledOut = 0;
  let unworked = 0;
  for (const domain of domains) {
    const key = normalizeDomain(domain);
    const state = key ? done.get(key) : undefined;
    if (!state) unworked += 1;
    else if (state.status === "approached") approached += 1;
    else ruledOut += 1;
  }
  return {
    approached,
    ruledOut,
    unworked,
    finished: domains.length > 0 && unworked === 0,
  };
}

function workedDomains(work: readonly CompanyWorkState[]) {
  const done = new Set<string>();
  for (const row of work) {
    const domain = normalizeDomain(row.domain);
    if (domain && (row.status === "approached" || row.status === "ruled-out")) done.add(domain);
  }
  return done;
}

function usOrder(region: string) {
  const hay = region.toLowerCase();
  if (hay.includes("california")) return 0;
  if (hay.includes("washington")) return 1;
  return 2;
}

function bandOrder(employees: number | null | undefined) {
  if (employees == null) return 1;
  if (employees >= 11 && employees <= 500) return 0;
  return 2;
}

function sortKey(campaignId: StagedCampaignId, candidate: StagedCandidate) {
  if (campaignId === "ca-bcorp") {
    const order = bcorpWorkOrder(candidate.employees, candidate.namedTeamLead);
    return order.kind === "keep" ? order.rank : 99;
  }
  const geoOrder = candidate.geo === "US" ? usOrder(candidate.region ?? "") : 0;
  return geoOrder * 10 + bandOrder(candidate.employees);
}

type Classed = { candidate: StagedCandidate; campaignId: StagedCampaignId; domain: string };

function slotSources(activeLead: LeadCampaignId, geo: StagedGeo): StagedCampaignId[] {
  const sources: StagedCampaignId[] = [];
  if (geo === "US") {
    if (servesGeo(activeLead, "US")) sources.push(activeLead);
    if (!sources.includes(BASE_CAMPAIGN_ID)) sources.push(BASE_CAMPAIGN_ID);
    sources.push(OPEN_LANE_ID);
    return sources;
  }
  if (servesGeo(activeLead, geo)) sources.push(activeLead);
  const following = nextLead(activeLead);
  if (following && following !== "us-bcorp" && servesGeo(following, geo)) sources.push(following);
  if (!sources.includes(BASE_CAMPAIGN_ID)) sources.push(BASE_CAMPAIGN_ID);
  sources.push(OPEN_LANE_ID);
  return sources;
}

function shortfallReason(geo: StagedGeo, pullNote: string) {
  const where =
    geo === "US"
      ? "No further United States companies were left in the active lead or in base tech."
      : "No further Canadian companies were left in the active lead, the next Canadian lead, or base tech.";
  const note = pullNote.trim();
  return note ? `${where} ${note}` : where;
}

function tagCard(row: Classed, status: "approached" | "warmed"): StagedFiledCard {
  return {
    domain: row.domain,
    name: row.candidate.name,
    campaignId: briefTag(row.campaignId),
    segment: row.campaignId,
    geo: row.candidate.geo as StagedGeo,
    status,
    countsTowardSlots: status === "approached",
  };
}

/**
 * One weekday. Fills 16/22/10 from the active lead, the next Canadian lead, then base.
 * United States companies never fill an Alberta or rest-of-Canada slot.
 * Companies already approached or ruled out are not drawn.
 */
export function runStagedDay(input: StagedDayInput): StagedDayReport | { ok: false; reason: "unknown-lead" } {
  if (!isLeadCampaign(input.activeLead)) return { ok: false, reason: "unknown-lead" };
  const prior = input.work ?? [];
  const done = workedDomains(prior);
  const ruledOut: CompanyWorkState[] = [];
  const grouped = new Map<StagedCampaignId, Classed[]>();
  const seen = new Set<string>();

  const ruleOut = (domain: string, campaignId: string, reason: string) => {
    if (done.has(domain) || seen.has(domain)) return;
    seen.add(domain);
    ruledOut.push({ domain, status: "ruled-out", campaignId: briefTag(campaignId), reason });
  };

  for (const candidate of input.candidates) {
    const domain = normalizeDomain(candidate.domain);
    if (!domain || done.has(domain) || seen.has(domain)) continue;
    const block = companyBuyerBlock({
      name: candidate.name,
      industry: candidate.industry,
      keywords: candidate.keywords ? [...candidate.keywords] : [],
      employees: candidate.employees,
    });
    if (block) {
      ruleOut(domain, "open", block);
      continue;
    }
    if (candidate.geo == null) {
      ruleOut(domain, "open", "outside Canada and the United States");
      continue;
    }
    const campaignId = firstMatchingCampaign(candidate);
    if (!campaignId) continue;
    if (campaignId === "ca-bcorp") {
      const order = bcorpWorkOrder(candidate.employees, candidate.namedTeamLead);
      if (order.kind === "rule-out") {
        ruleOut(domain, "ca-bcorp", order.reason);
        continue;
      }
    }
    seen.add(domain);
    const list = grouped.get(campaignId) ?? [];
    list.push({ candidate, campaignId, domain });
    grouped.set(campaignId, list);
  }

  for (const [campaignId, list] of grouped) {
    list.sort((a, b) => {
      const diff = sortKey(campaignId, a.candidate) - sortKey(campaignId, b.candidate);
      if (diff !== 0) return diff;
      return a.candidate.name.localeCompare(b.candidate.name);
    });
  }

  const cards: StagedFiledCard[] = [];
  const filed = { AB: 0, RoC: 0, US: 0 };
  const taken = new Set<string>();

  for (const geo of ["AB", "RoC", "US"] as const) {
    const target = SLOT_TARGET[geo];
    for (const source of slotSources(input.activeLead, geo)) {
      if (filed[geo] >= target) break;
      const pool = grouped.get(source) ?? [];
      for (const row of pool) {
        if (filed[geo] >= target) break;
        if (row.candidate.geo !== geo || taken.has(row.domain)) continue;
        taken.add(row.domain);
        cards.push(tagCard(row, "approached"));
        filed[geo] += 1;
      }
    }
  }

  const warmed: StagedFiledCard[] = [];
  const following = input.warmNext ? nextLead(input.activeLead) : null;
  if (following) {
    for (const row of grouped.get(following) ?? []) {
      if (warmed.length >= DAILY_CONTACT_READY) break;
      if (taken.has(row.domain) || row.candidate.geo == null) continue;
      warmed.push(tagCard(row, "warmed"));
    }
  }

  const shortfall: StagedShortfall[] = [];
  const pullNote = input.pullNote ?? "";
  for (const geo of ["AB", "RoC", "US"] as const) {
    const count = SLOT_TARGET[geo] - filed[geo];
    if (count > 0) shortfall.push({ geo, count, reason: shortfallReason(geo, pullNote) });
  }

  const approached: CompanyWorkState[] = cards.map((card) => ({
    domain: card.domain,
    status: "approached" as const,
    campaignId: card.campaignId,
  }));
  const work = mergeWork(prior, [...ruledOut, ...approached]);

  return {
    ok: true,
    activeLead: input.activeLead,
    base: BASE_CAMPAIGN_ID,
    target: SLOT_TARGET,
    filed,
    mix: `filed ${filed.AB}/${filed.RoC}/${filed.US} against ${SLOT_TARGET.AB}/${SLOT_TARGET.RoC}/${SLOT_TARGET.US}`,
    shortfall,
    cards,
    warmed,
    ruledOut,
    work,
  };
}

function mergeWork(prior: readonly CompanyWorkState[], added: readonly CompanyWorkState[]) {
  const map = new Map<string, CompanyWorkState>();
  for (const row of prior) {
    const domain = normalizeDomain(row.domain);
    if (!domain || map.has(domain)) continue;
    map.set(domain, { ...row, domain });
  }
  for (const row of added) {
    const domain = normalizeDomain(row.domain);
    if (!domain || map.has(domain)) continue;
    map.set(domain, { ...row, domain });
  }
  return [...map.values()];
}
