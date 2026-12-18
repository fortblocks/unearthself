/**
 * Lead Hunter. Finds ideal customers for Unearth Self and files research cards.
 * It never sends mail.
 * A public name, title, or email is kept only when that exact text is on the fetched page.
 * Apollo may add one licensed contact when APOLLO_API_KEY is set. The key is never logged.
 */

import { applyCountryHold, companyCountry, countryHoldReason, HUNTER_DAILY_CARD_TARGET, HUNTER_REGIONS, HUNTER_SIGNALS, regionWeightForPlace, searchRegionCycle, statedCountry } from "../data/hunter-profile.ts";
import { cocoWebhookEnv, readCocoWakeFailures } from "./coco-wake.ts";
import { apolloApiKey, apolloCreditCap, apolloFailureCode, buyerTitlesAtCompany, enrichHunterContacts, searchApolloCompanies, searchApolloPeople, type ApolloOrganization, type ApolloPersonHit, type CompanySearchInput } from "./apollo.ts";
import { applyHunterApolloEmail, applyHunterOrgState, clearHunterEmailConsent, commitHunterConsent } from "./hunter-consent.ts";
import {
  acceptPage,
  CAMPAIGN_PAGES_PER_REGION,
  apolloCreditKey,
  apolloProfileSignals,
  applyBuyerTitleBoost,
  CAMPAIGN_COMPANIES_PER_PASS,
  collectRegion,
  campaignQueueTarget,
  companySource,
  holdFilingRows,
  rejectedDomainsForFiling,
  settleFiledRows,
  buildDefaultCampaign,
  HUNTER_CAMPAIGN_KEY,
  keywordSignalsOnPage,
  loadCampaignState,
  needsAnotherPage,
  nextWeights,
  pageDropNote,
  campaignPageLog,
  profileSignalsOnPage,
  campaignCompanySearchInput,
  searchDraw,
  signOffSuggestion,
  segmentById,
  signedSegment,
  stampSearchIndustry,
  withMondaySuggestion,
  type CampaignQueue,
  type CampaignState,
  type OutcomeRow,
  type RankedCompany,
} from "./hunter-campaign.ts";
import { buyerCheckInput, isClearBuyer, isStoredJudgment, type BuyerJudgment, type BuyerJudgmentInput, type FitRating } from "./buyer-judgment.ts";
import { judgeBuyerFit } from "./buyer-judgment-server.ts";
import {
  applyHunterWork,
  assignEnrichment,
  contactReadyFiledToday,
  countContactReadyGain,
  countsForToday,
  hunterStop,
} from "./hunter-cap.ts";
import { apolloLogNote, appendHunterRun, clearRunStarted, HUNTER_DAY_RUN_WINDOW, hunterRunEntry, logHunterRunLine, markRunStarted, newCardsFiledOnDay, readHunterRuns, readUnfinishedRun, type HunterPassStage, type HunterRunOutcome, type HunterRunStages } from "./hunter-runs.ts";
import { cardSource } from "./card-source.ts";
import { stagedLeadSegmentId } from "./staged-search.ts";
import { logCompliance, routeCompliance } from "./compliance-route.ts";
import { commitEmailMxPatches, getRedisClient, loadBook, loadRemovedCards, saveBook, type EmailMxPatch } from "./leads-book.ts";
import { hunterPullKnownDomains } from "./leads-purge.ts";
import {
  asLeadCompany,
  coerceIndustry,
  coerceSize,
  edmontonToday,
  isDuplicateEmail,
  normalizeDomain,
  publicFieldSources,
  normalizeSignals,
  scoreCompany,
  timingFromSignals,
  type CardHook,
  type Company,
  type DatedSignal,
  type LeadConsent,
  type Industry,
  type LeadCity,
  type SizeBand,
  type FieldSources,
  type WhySource,
} from "./lead-score.ts";
import { contactIfPresent } from "./leads-scout.ts";
import {
  HUNTER_CARD_CEILING,
  HUNTER_ALARM_KEY,
  HUNTER_LINKEDIN_METHOD_ID,
  HUNTER_MODEL_ID,
  hunterCallsPerRun,
  hunterKilled,
  hunterMaxRetries,
  hunterMonthlyDollarCap,
  HUNTER_PASS_BUDGET_MS,
  hunterCycleAllowance,
  hunterCyclePushEnd,
  hunterCycleResetDay,
  hunterPeoplePerPass,
  hunterPeopleSearchEnabled,
  hunterRevealCapCeiling,
  hunterWeekdayCapCeiling,
  explicitDailyRevealLowers,
  HUNTER_RUN_DEADLINE_MS,
  HUNTER_PROMPT_DOMAIN_CHARS,
  hunterDailyFiledCap,
  hunterQualityFloor,
  hunterReviewDays,
  hunterTrialShare,
} from "./hunter-config.ts";
import {
  apolloCreditsForRun,
  apolloCycleCreditKey,
  cycleBounds,
  cycleCreditAlarms,
  cycleCreditsUsed,
  cycleHardStop,
  dailyRevealCap,
  headcountCountsAsBuyer,
  parseHeadcount,
  preferPeopleLead,
  pushWindowOpen,
  segmentMapFromRaw,
  segmentTagsFor,
  sizeWeight,
  type SegmentMap,
} from "./hunter-people.ts";
import { acquireHunterLock, releaseHunterLock } from "./hunter-lock.ts";
import {
  addDays,
  addDrop,
  alarmWebhookBody,
  alarmWebhookTargets,
  alarmsWithin,
  apolloCaslBasis,
  assignMailUnit,
  checkEmailMx,
  mailboxAlreadySettled,
  mxLookupFetch,
  resolveMxOverDoh,
  storedEmailMx,
  chooseSlotIndex,
  dailyFileRoom,
  deliverAlarmWebhooks,
  dncField,
  explorationTurn,
  filedThroughHour,
  apolloCounterKey,
  applyReviewExpiry,
  belowMedianAlarm,
  bookedThisMonth,
  BOOKING_LINK_HOOK,
  callCounterKey,
  countCall,
  cardDedupeKey,
  caslBasis,
  clearEmailWhenUnsolicited,
  dncBlocks,
  dncUpsertPlan,
  doNotContactKey,
  mergeHunterCompanies,
  isSeparateStudio,
  pageShowsMovedOn,
  successorOnPage,
  parseDncValue,
  emptyFunnel,
  findingMethods,
  heartbeatLate,
  isDuplicateCard,
  verifiedHook,
  consentCopyForDnc,
  consentsBesideDoNotContact,
  makeDncEntry,
  makeRunClock,
  makeLineage,
  methodStats,
  monthSpendFromCounts,
  monthlyCapLabel,
  monthlyCapState,
  noteModelSpend,
  capSpend,
  ticksToDollars,
  passesQualityFloor,
  quoteSnippet,
  readableWebSnippet,
  reserveCounter,
  slotUsage,
  slotWeights,
  spendCounterKey,
  spendEstimateKey,
  spendTicksKey,
  zeroCandidateAlarm,
  type DncEntry,
  type DncReason,
  type DropReason,
  type HunterFunnel,
} from "./hunter-phase.ts";
import { edmontonClock, edmontonWhen, nightlySkip, withinWorkingHours } from "./hunter-time.ts";
import { callXaiJson, searchWithRetries } from "./xai-search.ts";

export const HUNTER_KEY = "unearth:hunter:v1";

const ROLE_NAMES = new Set([
  "hr",
  "people",
  "team",
  "people team",
  "human resources",
  "talent team",
  "people and culture",
]);

export type HunterState = {
  paused: boolean;
  lastRunAt: string;
  lastRunResult: string;
  /** Edmonton date the contact-ready counter belongs to. */
  filedOn: string;
  /** Contact-ready gains for filedOn. Not new card rows. The stored name stays filedToday. */
  filedToday: number;
  callsOn: string;
  callsToday: number;
  cursor: number;
  lockedUntil: number;
  /** Edmonton date the Apollo reveal counter belongs to. */
  apolloOn: string;
  /** People-match calls sent today. Search does not count. */
  apolloReveals: number;
  /** Edmonton date the nightly sweep last ran. */
  nightlyOn: string;
  /** Cards filed before this Edmonton date are not auto-expired. Set on the first run of this code. */
  reviewEpoch: string;
};

export type ProfileHit = { id: string; label: string; sourceUrl: string; snippet?: string; fetchedOn?: string };

export type HunterBreak = { profile: number; access: number; timing: number; travel: number; total: number };

export type HunterSource = "web" | "public-linkedin";

export type HunterDraft = {
  domain: string;
  org: string;
  place: string;
  industry: string;
  sizeBand: string;
  sourceUrl: string;
  signals: unknown;
  profileSignals: { id: string; sourceUrl: string; via?: "Apollo"; snippet?: string }[];
  /** Apollo place, industry, and size stay when the company site does not repeat them. */
  apolloBacked?: boolean;
  method?: "apollo-campaign";
  buyer: { name: string; title: string; email: string; emailSource: string };
  sourceKind?: HunterSource;
  hook?: { text: string; sourceUrl: string; sourceDate: string; kind: string };
  keywordTags?: string[];
  /** Industry text from Apollo, or from the industry filter when Apollo left it blank. */
  apolloIndustry?: string;
  /** Employee count from Apollo. Blank when the search did not send one. */
  apolloHeadcount?: string;
  /** State on Apollo's organization object. Not the person row. */
  apolloState?: string;
  /** Apollo organization id for that state. */
  apolloOrgId?: string;
  /** Country on that same organization object. */
  apolloCountry?: string;
  /** Person chosen by people search. The email stays blank until the reveal. */
  apolloSearchPersonId?: string;
  /** Filed as held while the cycle-end push is open. */
  holdForPush?: boolean;
};

export type HunterCard = {
  domain: string;
  org: string;
  city: LeadCity;
  place: string;
  industry: Industry;
  sizeBand: SizeBand;
  sourceUrl: string;
  why: string;
  whySources: WhySource[];
  signals: DatedSignal[];
  buyerName: string;
  buyerTitle: string;
  email: string;
  emailSource: string;
  profileHits: ProfileHit[];
  hunterRegion: string;
  sourceKind?: HunterSource;
  method?: "apollo-campaign";
  /** Fields the company site did not print. Their source is Apollo, not the homepage. */
  apolloFields?: ("place" | "industry" | "sizeBand")[];
  /** The company row came from Apollo, so a failed homepage does not erase it. */
  apolloBacked?: boolean;
  apolloIndustry?: string;
  apolloHeadcount?: string;
  apolloKeywords?: string[];
  /** State on Apollo's organization object. Not the person row. */
  apolloState?: string;
  /** Apollo organization id for that state. */
  apolloOrgId?: string;
  /** Country on that same organization object. */
  apolloCountry?: string;
  /** Person chosen by people search. The email stays blank until the reveal. */
  apolloSearchPersonId?: string;
  /** Filed as held while the cycle-end push is open. */
  holdForPush?: boolean;
  hunterBreak: HunterBreak;
  hunterScore: number;
  query?: string;
  exploration?: boolean;
  /** Set before filing. "unavailable" means the judgement call failed and the card must not be filed. */
  buyerJudgment?: BuyerJudgment | "unavailable";
  fitRating?: FitRating;
  hook?: CardHook;
};

export function freshHunterState(): HunterState {
  return {
    paused: false,
    lastRunAt: "",
    lastRunResult: "",
    filedOn: "",
    filedToday: 0,
    callsOn: "",
    callsToday: 0,
    cursor: 0,
    lockedUntil: 0,
    apolloOn: "",
    apolloReveals: 0,
    nightlyOn: "",
    reviewEpoch: "",
  };
}

export function parseHunterState(raw: unknown): HunterState {
  const base = freshHunterState();
  if (!raw || typeof raw !== "object") return base;
  const row = raw as Partial<HunterState>;
  return {
    paused: row.paused === true,
    lastRunAt: typeof row.lastRunAt === "string" ? row.lastRunAt : "",
    lastRunResult: typeof row.lastRunResult === "string" ? row.lastRunResult : "",
    filedOn: typeof row.filedOn === "string" ? row.filedOn : "",
    filedToday: numberOrZero(row.filedToday),
    callsOn: typeof row.callsOn === "string" ? row.callsOn : "",
    callsToday: numberOrZero(row.callsToday),
    cursor: numberOrZero(row.cursor),
    lockedUntil: numberOrZero(row.lockedUntil),
    apolloOn: typeof row.apolloOn === "string" ? row.apolloOn : "",
    apolloReveals: numberOrZero(row.apolloReveals),
    nightlyOn: typeof row.nightlyOn === "string" ? row.nightlyOn : "",
    reviewEpoch: typeof row.reviewEpoch === "string" ? row.reviewEpoch : "",
  };
}

function numberOrZero(value: unknown) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function hunterMayCall(state: HunterState, today: string, cardTarget = HUNTER_DAILY_CARD_TARGET) {
  if (state.paused) return false;
  return hunterStop(state, today, cardTarget) === null;
}

export type HunterSlot = {
  signalId: string;
  regionId: string;
  signalLabel: string;
  regionLabel: string;
  source: HunterSource;
};

function slotFor(signalId: string, signalLabel: string, regionId: string, source: HunterSource): HunterSlot | null {
  const region = HUNTER_REGIONS.find((item) => item.id === regionId);
  if (!region) return null;
  return {
    signalId,
    regionId: region.id,
    signalLabel,
    regionLabel: region.label,
    source,
  };
}

/** Canada first, then the United States, in the phase-one split. Other regions are not searched. */
export function hunterSlots(): HunterSlot[] {
  const cycle = searchRegionCycle();
  const slots: HunterSlot[] = [];
  for (const signal of HUNTER_SIGNALS) {
    for (const regionId of cycle) {
      const slot = slotFor(signal.id, signal.label, regionId, "web");
      if (slot) slots.push(slot);
    }
  }
  for (const regionId of cycle) {
    const slot = slotFor("public-linkedin", "Public LinkedIn post", regionId, "public-linkedin");
    if (slot) slots.push(slot);
  }
  return slots;
}

/** A public post URL. Profiles, login pages, and any other host are refused. */
export function isPublicLinkedInPost(url: string) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return false;
    const path = parsed.pathname.toLowerCase();
    if (path.startsWith("/in/") || path.startsWith("/login") || path.startsWith("/signup") || path.startsWith("/authwall")) return false;
    return path.includes("/posts/") || path.includes("/pulse/") || path.includes("/feed/update/");
  } catch {
    return false;
  }
}

export function slotAt(cursor: number): { index: number; slot: HunterSlot } {
  const slots = hunterSlots();
  const index = ((cursor % slots.length) + slots.length) % slots.length;
  const slot = slots[index];
  if (!slot) throw new Error("Hunter profile has no slots");
  return { index, slot };
}

export function advanceCursor(cursor: number) {
  const count = hunterSlots().length || 1;
  return (cursor + 1) % count;
}

export { cardSource };

export function travelPoints(regionId: string) {
  const region = HUNTER_REGIONS.find((item) => item.id === regionId);
  const points = region?.travel ?? 2;
  return Math.max(1, Math.min(10, Math.round(points)));
}

export function profilePoints(hitIds: string[]) {
  const seen = new Set<string>();
  let total = 0;
  for (const id of hitIds) {
    if (seen.has(id)) continue;
    const signal = HUNTER_SIGNALS.find((item) => item.id === id);
    if (!signal) continue;
    seen.add(id);
    total += signal.points;
  }
  return Math.max(0, Math.min(50, total));
}

export function hunterAccessPoints(input: {
  buyerName: string;
  email: string;
  emailSource: string;
  sourceUrl: string;
}) {
  const buyerName = ROLE_NAMES.has(input.buyerName.trim().toLowerCase()) ? "" : input.buyerName;
  return scoreCompany({
    city: "Alberta",
    industry: "other",
    sizeBand: "unknown",
    sourceUrl: input.sourceUrl,
    buyerName,
    email: input.email,
    emailSource: input.emailSource,
    signals: [],
    today: "2026-01-01",
  }).access;
}

/**
 * Profile up to 50, access up to 25 (named person 12, sourced email 10, source URL 3),
 * timing up to 15, travel up to 10. Access stays near zero until a named person
 * and a sourced email are on the card. One profile signal plus that contact,
 * in Alberta, clears the quality floor.
 */
export function scoreHunter(input: {
  hitIds: string[];
  buyerName: string;
  email: string;
  emailSource: string;
  sourceUrl: string;
  signals: DatedSignal[];
  lastTouch?: string;
  today: string;
  regionId: string;
  place?: string;
}): HunterBreak {
  const profile = profilePoints(input.hitIds);
  const access = hunterAccessPoints(input);
  const timing = timingFromSignals({
    signals: input.signals,
    lastTouch: input.lastTouch,
    today: input.today,
  }).timing;
  const travel = regionWeightForPlace(input.place ?? "", input.regionId);
  return { profile, access, timing, travel, total: profile + access + timing + travel };
}

/** Recompute the Hunter score after a contact is added, so access points show on the card. */
export function refreshHunterScore(company: Company, today: string): Company {
  if (company.hunterScore == null && !company.hunterBreak) return company;
  const hunterBreak = scoreHunter({
    hitIds: (company.profileHits ?? []).map((hit) => hit.id),
    buyerName: company.buyerName,
    email: company.email,
    emailSource: company.emailSource,
    sourceUrl: company.sourceUrl,
    signals: company.signals ?? [],
    lastTouch: company.lastTouch,
    today,
    regionId: company.hunterRegion || "canada",
    place: company.place,
  });
  return { ...company, hunterBreak, hunterScore: hunterBreak.total };
}

function asRecord(row: unknown): Record<string, unknown> | null {
  if (!row || typeof row !== "object") return null;
  return row as Record<string, unknown>;
}

function citationsFrom(record: Record<string, unknown> | null) {
  if (!record || !Array.isArray(record.citations)) return [];
  return record.citations.filter((item): item is string => typeof item === "string");
}

function sourceUrlForRow(row: Record<string, unknown>, citations: string[]) {
  for (const key of ["sourceUrl", "url", "website"]) {
    const value = String(row[key] ?? "").trim();
    if (/^https?:\/\//i.test(value)) return value;
  }
  const domain = normalizeDomain(String(row.domain ?? ""));
  if (!domain) return "";
  return (
    citations.find((url) => {
      try {
        return normalizeDomain(new URL(url).hostname) === domain;
      } catch {
        return false;
      }
    }) ?? ""
  );
}

/** Keep every sourced company the model returned. Headcount is not a filter. Country is checked at filing. */
export function selectHunterRows(raw: unknown): HunterDraft[] {
  const record = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(record?.companies) ? record.companies : [];
  const rows: HunterDraft[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    const domain = normalizeDomain(String(row.domain ?? ""));
    const org = String(row.org ?? "").trim();
    if (!domain || seen.has(domain) || isSeparateStudio(domain, org)) continue;
    const sourceUrl = sourceUrlForRow(row, citationsFrom(record));
    if (!sourceUrl) continue;
    const buyer = asRecord(row.buyer);
    const profileSignals = Array.isArray(row.profileSignals)
      ? row.profileSignals.flatMap((entry) => {
          const hit = asRecord(entry);
          if (!hit) return [];
          const id = String(hit.id ?? "").trim();
          const url = String(hit.sourceUrl ?? "").trim();
          if (!id || !/^https?:\/\//i.test(url)) return [];
          return [{ id, sourceUrl: url }];
        })
      : [];
    seen.add(domain);
    rows.push({
      domain,
      org,
      place: String(row.place ?? row.city ?? "").trim(),
      industry: String(row.industry ?? "").trim(),
      sizeBand: String(row.sizeBand ?? "").trim(),
      sourceUrl,
      signals: row.signals,
      profileSignals,
      buyer: {
        name: String(buyer?.name ?? "").trim(),
        title: String(buyer?.title ?? "").trim(),
        email: String(buyer?.email ?? "").trim(),
        emailSource: String(buyer?.emailSource ?? "").trim(),
      },
      hook: readHook(asRecord(row.hook)),
    });
  }
  return rows.slice(0, 8);
}

function readHook(hook: Record<string, unknown> | null): HunterDraft["hook"] {
  if (!hook) return undefined;
  const text = String(hook.text ?? "").trim();
  const sourceUrl = String(hook.sourceUrl ?? "").trim();
  const sourceDate = String(hook.sourceDate ?? "").trim();
  const kind = String(hook.kind ?? "").trim();
  if (!text || !sourceUrl || !sourceDate || !kind) return undefined;
  return { text, sourceUrl, sourceDate, kind };
}

function pageHas(page: string, needle: string) {
  const text = needle.trim().toLowerCase();
  if (text.length < 2) return false;
  return page.toLowerCase().includes(text);
}

function cityFromPlace(place: string): LeadCity {
  const v = place.toLowerCase();
  if (v.includes("calgary")) return "Calgary";
  if (v.includes("edmonton")) return "Edmonton";
  if (v.includes("red deer")) return "Red Deer";
  if (/\balberta\b/.test(v)) return "Alberta";
  return "Elsewhere";
}

function domainOnSource(domain: string, sourceUrl: string, page: string) {
  try {
    const host = new URL(sourceUrl).hostname.replace(/^www\./, "").toLowerCase();
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  } catch {
    return false;
  }
  return page.toLowerCase().includes(domain.toLowerCase());
}

function usableName(name: string) {
  const cleaned = name.trim();
  if (!cleaned || ROLE_NAMES.has(cleaned.toLowerCase())) return "";
  return cleaned;
}

function titleOnPage(page: string, title: string, nameKept: boolean) {
  const cleaned = title.trim();
  if (!nameKept || cleaned.length < 2) return "";
  return pageHas(page, cleaned) ? cleaned : "";
}

function verifiedSignals(raw: unknown, pages: Record<string, string>, idPrefix: string): DatedSignal[] {
  return normalizeSignals(raw, idPrefix).filter((signal) => {
    const page = pages[signal.sourceUrl] ?? "";
    if (!page) return false;
    const year = signal.date.slice(0, 4);
    const note = signal.note.trim();
    const noteOnPage = note.length >= 12 && pageHas(page, note);
    return page.includes(signal.date) || page.includes(year) || noteOnPage;
  });
}

/** Labels only. The desk badge is separate, so this string never names Hunter or a research card. */
export function hunterCardWhy(labels: readonly string[]) {
  return labels.length ? `${labels.join("; ")}.` : "No profile signal was verified on a fetched page.";
}

function verifiedHits(draft: HunterDraft, pages: Record<string, string>, today: string): ProfileHit[] {
  const hits: ProfileHit[] = [];
  const seen = new Set<string>();
  for (const claimed of draft.profileSignals) {
    if (seen.has(claimed.id)) continue;
    const signal = HUNTER_SIGNALS.find((item) => item.id === claimed.id);
    if (!signal) continue;
    if (claimed.via === "Apollo") {
      seen.add(signal.id);
      hits.push({
        id: signal.id,
        label: signal.label,
        sourceUrl: "Apollo",
        snippet: claimed.snippet?.slice(0, 240) || "Apollo",
        fetchedOn: today,
      });
      continue;
    }
    const page = pages[claimed.sourceUrl] ?? "";
    if (!page) continue;
    const term = signal.terms.find((item) => pageHas(page, item));
    if (!term) continue;
    const snippet = quoteSnippet(page, term);
    if (!snippet) continue;
    seen.add(signal.id);
    hits.push({
      id: signal.id,
      label: signal.label,
      sourceUrl: claimed.sourceUrl,
      snippet,
      fetchedOn: today,
    });
  }
  return hits;
}

function sizeFromPage(raw: string, page: string): SizeBand {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits || !page.includes(digits)) return "unknown";
  return coerceSize(raw, "unknown");
}

/** Apollo's count, a comma number, or the high end of an employee range. */
function sizeFromApolloHeadcount(raw: string | undefined): SizeBand {
  const text = (raw ?? "").trim();
  if (!text) return "unknown";
  if (/^\d{1,3}(,\d{3})+$/.test(text)) return coerceSize(text.replace(/,/g, ""), "unknown");
  const range = text.match(/^(\d+)\s*[,–-]\s*(\d+)$/);
  if (range?.[2]) return coerceSize(range[2], "unknown");
  return coerceSize(text, "unknown");
}

function industryFromPage(raw: string, page: string): Industry {
  const word = raw.trim().toLowerCase();
  if (word.length < 3 || !pageHas(page, word)) return "other";
  return coerceIndustry(word, "other");
}

/**
 * Drop anything the fetched page does not show.
 * Place is recorded and scored. It never drops a company.
 */
export function verifyHunterDrafts(
  drafts: HunterDraft[],
  pages: Record<string, string>,
  opts: { regionId: string; today: string },
): HunterCard[] {
  const cards: HunterCard[] = [];
  for (const draft of drafts) {
    if (draft.sourceKind === "public-linkedin" && !isPublicLinkedInPost(draft.sourceUrl)) continue;
    const page = pages[draft.sourceUrl] ?? "";
    const apolloEnough = apolloFactsEnough(draft);
    if (!page && !apolloEnough) continue;
    if (page && !pageHas(page, draft.org) && !apolloEnough) continue;
    if (page && !domainOnSource(draft.domain, draft.sourceUrl, page) && !apolloEnough) continue;
    const placeOnPage = Boolean(draft.place && pageHas(page, draft.place));
    const place = placeOnPage ? draft.place : draft.apolloBacked && draft.place ? draft.place : "";
    const city = place ? cityFromPlace(place) : "Elsewhere";
    const contactPageUrl = /^https?:\/\//i.test(draft.buyer.emailSource) ? draft.buyer.emailSource : "";
    const contactPage = contactPageUrl ? (pages[contactPageUrl] ?? "") : "";
    const movedOnContact = pageShowsMovedOn(contactPage, draft.buyer.name, draft.org);
    const movedOnCompany = pageShowsMovedOn(page, draft.buyer.name, draft.org);
    const movedOn = movedOnContact || movedOnCompany;
    let contact = contactPage && !movedOn
      ? contactIfPresent(contactPage, draft.buyer.name, draft.buyer.email, contactPageUrl)
      : { name: "", title: "", email: "", emailSource: "" };
    if (movedOn) {
      const rolePage = movedOnContact ? contactPage : page;
      const roleUrl = movedOnContact ? contactPageUrl : draft.sourceUrl;
      const successor = successorOnPage(rolePage, draft.buyer.name, draft.buyer.title, draft.org, draft.buyer.email);
      contact = successor
        ? contactIfPresent(rolePage, successor.name, successor.email, roleUrl)
        : { name: "", title: "", email: "", emailSource: "" };
    }
    if (draft.sourceKind === "public-linkedin" && contact.emailSource && !isPublicLinkedInPost(contact.emailSource)) {
      contact = { name: "", title: "", email: "", emailSource: "" };
    }
    const buyerName = usableName(contact.name);
    const titlePage = contact.emailSource ? (pages[contact.emailSource] ?? "") : contactPage;
    const buyerTitle = titleOnPage(titlePage || contactPage, draft.buyer.title, Boolean(buyerName));
    const pageIndustry = industryFromPage(draft.industry, page);
    const pageSize = sizeFromPage(draft.sizeBand, page);
    const industry = pageIndustry !== "other" ? pageIndustry : draft.apolloBacked ? coerceIndustry(draft.industry, "other") : "other";
    const sizeBand = pageSize !== "unknown"
      ? pageSize
      : draft.apolloBacked
        ? sizeFromApolloHeadcount(draft.apolloHeadcount || draft.sizeBand)
        : "unknown";
    const apolloFields: ("place" | "industry" | "sizeBand")[] = [];
    if (draft.apolloBacked && !placeOnPage && place) apolloFields.push("place");
    if (draft.apolloBacked && pageIndustry === "other" && industry !== "other") apolloFields.push("industry");
    if (draft.apolloBacked && pageSize === "unknown" && sizeBand !== "unknown") apolloFields.push("sizeBand");
    const hits = verifiedHits(draft, pages, opts.today);
    const signals = verifiedSignals(draft.signals, pages, `H-${cards.length + 1}`);
    const hunterBreak = scoreHunter({
      hitIds: hits.map((hit) => hit.id),
      buyerName: (draft.apolloSearchPersonId ? usableName(draft.buyer.name) : "") || buyerName,
      email: contact.email,
      emailSource: contact.emailSource,
      sourceUrl: draft.sourceUrl,
      signals,
      today: opts.today,
      regionId: opts.regionId,
      place,
    });
    const why = hunterCardWhy(hits.map((hit) => hit.label));
    const apolloName = draft.apolloSearchPersonId ? usableName(draft.buyer.name) : "";
    const keptName = apolloName || buyerName;
    const keptTitle = apolloName ? draft.buyer.title.trim() || buyerTitle : buyerTitle;
    cards.push({
      domain: draft.domain,
      org: draft.org,
      city,
      place,
      industry,
      sizeBand,
      sourceUrl: draft.sourceUrl,
      why,
      whySources: hits.map((hit) => ({ url: hit.sourceUrl, label: hit.label })),
      signals,
      buyerName: keptName,
      buyerTitle: keptTitle,
      email: contact.email,
    emailSource: contact.emailSource,
    hook: verifiedHook(draft.hook, pages[draft.hook?.sourceUrl ?? ""] ?? "", opts.today),
      profileHits: hits,
      hunterRegion: opts.regionId,
      sourceKind: draft.sourceKind,
      method: draft.method,
      apolloBacked: draft.apolloBacked,
      apolloFields,
      apolloIndustry: draft.apolloIndustry || (industry !== "other" ? draft.industry : ""),
      apolloHeadcount: draft.apolloHeadcount || (sizeBand !== "unknown" ? draft.sizeBand : ""),
      apolloKeywords: draft.keywordTags ?? [],
      apolloState: draft.apolloState,
      apolloOrgId: draft.apolloOrgId,
      apolloCountry: draft.apolloCountry,
      apolloSearchPersonId: draft.apolloSearchPersonId,
      holdForPush: draft.holdForPush,
      hunterBreak,
      hunterScore: hunterBreak.total,
    });
  }
  return cards;
}

/**
 * Next C- id. Digits are read with BigInt.
 * Number() collapses values above the safe integer range, so max+1 kept
 * rewriting the same id and every new card collided with the one already filed.
 * The next id is one above the highest numeric id on a kept card or on the
 * removed list, so a tombstone is never reused. An id already taken is skipped.
 * Existing ids are not renamed. `removed` is the list mergeSavedCompanies refuses.
 */
export function nextCompanyId(rows: readonly { id: string }[], removed: readonly { id: string }[] = []) {
  const pool = removed.length === 0 ? rows : [...rows, ...removed];
  const used = new Set<string>();
  let max = 0n;
  for (const row of pool) {
    used.add(row.id);
    const digits = String(row.id).replace(/\D/g, "");
    if (!digits) continue;
    const value = BigInt(digits);
    if (value > max) max = value;
  }
  const format = (value: bigint) => `C-${value.toString().padStart(3, "0")}`;
  let next = max + 1n;
  let id = format(next);
  while (used.has(id)) {
    next += 1n;
    id = format(next);
  }
  return id;
}

function mergeSignals(current: DatedSignal[] | undefined, incoming: DatedSignal[]) {
  const merged = [...(current ?? [])];
  for (const signal of incoming) {
    const dup = merged.some(
      (have) => have.kind === signal.kind && have.date === signal.date && have.sourceUrl === signal.sourceUrl,
    );
    if (!dup) merged.push({ ...signal, id: signal.id || `H-${merged.length + 1}` });
  }
  return merged;
}

function mergeHits(current: ProfileHit[] | undefined, incoming: ProfileHit[]) {
  const merged = [...(current ?? [])];
  for (const hit of incoming) {
    if (merged.some((have) => have.id === hit.id && have.sourceUrl === hit.sourceUrl)) continue;
    merged.push(hit);
  }
  return merged;
}

function apolloFieldOverlay(sources: FieldSources | undefined, fields: HunterCard["apolloFields"], today: string) {
  if (!fields?.length) return sources;
  const next: FieldSources = { ...(sources ?? {}) };
  const entry = { url: "", via: "Apollo" as const, seenOn: today };
  for (const field of fields) next[field] = entry;
  return next;
}

function blankCompany(card: HunterCard, id: string, today: string, segmentMap?: SegmentMap): Company {
  const tagged = segmentTagsFor(
    {
      place: card.place,
      city: card.city,
      industry: card.industry,
      keywords: card.apolloKeywords,
      signalIds: card.profileHits.map((hit) => hit.id),
      title: card.buyerTitle,
      headcount: card.apolloHeadcount,
      fitBand: card.fitRating?.band,
    },
    segmentMap,
  );
  return asLeadCompany({
    id,
    org: card.org,
    domain: card.domain,
    city: card.city,
    place: card.place,
    industry: card.industry,
    sizeBand: card.sizeBand,
    apolloIndustry: card.apolloIndustry,
    apolloHeadcount: card.apolloHeadcount,
    apolloKeywords: card.apolloKeywords,
    ...(card.apolloOrgId
      ? {
          apolloState: card.apolloState ?? "",
          apolloOrgId: card.apolloOrgId,
          apolloCountry: card.apolloCountry ?? "",
          apolloPulledOn: today,
        }
      : {}),
    sourceUrl: card.sourceUrl,
    why: card.why,
    whySources: card.whySources,
    signals: card.signals,
    buyerName: card.buyerName,
    buyerTitle: card.buyerTitle,
    email: card.email,
    emailSource: card.emailSource,
    timingNote: card.signals.length ? "Timing from dated signals." : "No dated signals yet.",
    timingScore: timingFromSignals({ signals: card.signals, today }).timing,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    hunterRegion: card.hunterRegion,
    profileHits: card.profileHits,
    hunterScore: Math.min(100, card.hunterScore + tagged.boosterPoints),
    hunterBreak: card.hunterBreak,
    review: card.holdForPush ? "held" : "unreviewed",
    ...(card.holdForPush ? { capturedOn: today } : {}),
    pipeline: "",
    filedOn: today,
    ...(card.holdForPush ? {} : { cocoDraft: "pending" as const }),
    apolloSearchPersonId: card.apolloSearchPersonId,
    segmentTags: tagged.tags,
    dedupeKey: cardDedupeKey(card.domain, card.email),
    contactLastSeenOn: card.email ? today : "",
    buyerJudgment: isStoredJudgment(card.buyerJudgment) ? card.buyerJudgment : undefined,
    fitRating: card.fitRating,
    hook: card.hook,
    fieldSources: apolloFieldOverlay(
      publicFieldSources({
        buyerName: card.buyerName,
        buyerTitle: card.buyerTitle,
        email: card.email,
        emailSource: card.emailSource,
        place: card.place,
        industry: card.industry,
        sizeBand: card.sizeBand,
        sourceUrl: card.sourceUrl,
        seenOn: today,
      }),
      card.apolloFields,
      today,
    ),
    lineage: makeLineage({
      query: withOwnBrief(card.query || card.hunterRegion, tagged.tags.segment),
      signals: card.profileHits.map((hit) => hit.id),
      sourceUrl: card.sourceUrl,
      cardId: id,
      exploration: card.exploration,
      method: card.method ?? (card.sourceKind === "public-linkedin" ? HUNTER_LINKEDIN_METHOD_ID : undefined),
    }),
    facts: cardFacts(card, today),
  });
}

function cardFacts(card: HunterCard, today: string) {
  const facts = [
    ...card.profileHits
      .filter((hit) => hit.snippet)
      .map((hit) => ({ sourceUrl: hit.sourceUrl, fetchedOn: hit.fetchedOn || today, snippet: hit.snippet ?? "" })),
    ...card.signals
      .filter((signal) => signal.note.trim() || signal.date)
      .map((signal) => ({
        sourceUrl: signal.sourceUrl,
        fetchedOn: today,
        snippet: signal.note.trim() || `${signal.kind} ${signal.date}`,
      })),
  ];
  return facts.length ? facts : [{ sourceUrl: card.sourceUrl, fetchedOn: today, snippet: card.why.slice(0, 180) }];
}

/** Id, domain, and a reason code. No email address and no personal name. */
function logFiling(entry: { id: string; domain: string; reason: string; matchedId?: string; changed?: boolean }) {
  const domain = entry.domain.includes("@") ? "" : entry.domain;
  const line: Record<string, string | boolean> = {
    hunter: "filing",
    id: entry.id,
    domain,
    reason: entry.reason,
  };
  if (entry.matchedId) line.matchedId = entry.matchedId;
  if (typeof entry.changed === "boolean") line.changed = entry.changed;
  try {
    console.info(JSON.stringify(line));
  } catch {
    return;
  }
}

/**
 * Same book as the nightly run. A known domain is updated. A new domain is a research card.
 * Existing nightly fields (why, buyer, batch, source) stay as they were.
 * A card that is not newly filed records a named drop.
 */
function reserveStamp(
  company: Company,
  companies: Company[],
  opts: { today: string; dnc?: { domain: string; email?: string }[] },
): Company {
  const decision = routeCompliance({
    company,
    companies,
    dnc: opts.dnc ?? [],
    point: "reserved",
    on: opts.today,
    prior: company.complianceStamps,
  });
  logCompliance("reserved", decision);
  return { ...company, complianceStamps: decision.stamps };
}

export function fileHunterCards(
  companies: Company[],
  cards: HunterCard[],
  opts: {
    today: string;
    dnc?: DncEntry[];
    floor?: number;
    pages?: Record<string, string>;
    segmentMap?: SegmentMap;
    /** Tombstones from loadRemovedCards. Ids at or below this list are not reused. */
    removed?: readonly { id: string }[];
  },
): { companies: Company[]; filed: number; updated: number; contactReady: number; drops: HunterFunnel["drops"]; collisionDomains: string[] } {
  const next = [...companies];
  let filed = 0;
  let updated = 0;
  const collisionDomains: string[] = [];
  const drops: HunterFunnel["drops"] = {};
  const floor = opts.floor ?? hunterQualityFloor();
  const noteDrop = (reason: keyof HunterFunnel["drops"] & string) => {
    drops[reason] = (drops[reason] ?? 0) + 1;
  };
  for (const card of cards) {
    const domain = normalizeDomain(card.domain);
    if (!domain) {
      noteDrop("empty-domain");
      logFiling({ id: "", domain: "", reason: "empty-domain" });
      continue;
    }
    if (dncBlocks(opts.dnc ?? [], domain, card.email, opts.today)) {
      noteDrop("do-not-contact");
      logFiling({ id: "", domain, reason: "do-not-contact" });
      continue;
    }
    const index = next.findIndex((company) => company.domain === domain);
    if (index === -1 && (isDuplicateCard(next, domain, card.email) || isDuplicateEmail(next, card.email))) {
      noteDrop("duplicate");
      logFiling({ id: "", domain, reason: "duplicate" });
      continue;
    }
    const apolloResearch = apolloFactsEnough(card);
    if (index === -1 && !apolloResearch && (card.profileHits.length === 0 || !passesQualityFloor(card.hunterScore, floor))) {
      noteDrop("below-quality-floor");
      logFiling({ id: "", domain, reason: "below-quality-floor" });
      continue;
    }
    const existingContact = index === -1 ? undefined : next[index];
    const writingContact = Boolean(card.buyerName.trim() || card.buyerTitle.trim()) && !existingContact?.buyerName.trim();
    if (writingContact) {
      const judgment = card.buyerJudgment;
      if (!isStoredJudgment(judgment)) {
        noteDrop("judgmentUnavailable");
        logFiling({ id: "", domain, reason: "judgmentUnavailable" });
        try {
          console.info(JSON.stringify({ hunter: "buyer-judgment", outcome: "judgmentUnavailable" }));
        } catch {
          // A broken log must not stop filing.
        }
        continue;
      }
      if (!isClearBuyer(judgment)) {
        noteDrop("notBuyerJudged");
        logFiling({ id: "", domain, reason: "notBuyerJudged" });
        try {
          console.info(JSON.stringify({ hunter: "buyer-judgment", outcome: "notBuyerJudged", reason: judgment.reason }));
        } catch {
          // A broken log must not stop filing.
        }
        continue;
      }
      try {
        console.info(JSON.stringify({ hunter: "buyer-judgment", outcome: "buyer", confidence: judgment.confidence, reason: judgment.reason }));
      } catch {
        // A broken log must not stop filing.
      }
    }
    if (index === -1) {
      const id = nextCompanyId(next, opts.removed ?? []);
      const collision = next.some((company) => company.id === id);
      const filedCard = applyHunterOrgState(
        applyCountryHold(assignEnrichment(blankCompany({ ...card, domain }, id, opts.today, opts.segmentMap), opts.today)),
      );
      next.unshift(filedCard);
      next[0] = reserveStamp(next[0] ?? filedCard, next, opts);
      if (collision) {
        noteDrop("id-collision");
        collisionDomains.push(domain);
        logFiling({ id, domain, reason: "id-collision" });
        continue;
      }
      logFiling({ id, domain, reason: "filed" });
      filed += 1;
      continue;
    }
    const existing = next[index];
    if (!existing) continue;
    const signals = mergeSignals(existing.signals, card.signals);
    const profileHits = mergeHits(existing.profileHits, card.profileHits);
    const mergedCard = applyCountryHold(assignEnrichment(
      asLeadCompany({
        ...existing,
        signals,
        profileHits,
        hunterRegion: existing.hunterRegion || card.hunterRegion,
        place: existing.place || card.place,
        buyerName: existing.buyerName.trim() ? existing.buyerName : card.buyerName,
        buyerTitle: existing.buyerTitle.trim() ? existing.buyerTitle : card.buyerTitle,
        buyerJudgment: existing.buyerName.trim()
          ? existing.buyerJudgment
          : isStoredJudgment(card.buyerJudgment)
            ? card.buyerJudgment
            : existing.buyerJudgment,
        fitRating: existing.buyerName.trim() ? existing.fitRating : card.fitRating ?? existing.fitRating,
        email: existing.email.trim() ? existing.email : card.email,
        emailSource: existing.emailSource.trim() ? existing.emailSource : card.emailSource,
        contactLastSeenOn:
          (existing.email.trim() ? existing.email : card.email) &&
          existing.email.trim().toLowerCase() === card.email.trim().toLowerCase()
            ? opts.today
            : existing.contactLastSeenOn,
        lineage: existing.lineage ?? makeLineage({
          query: card.query || card.hunterRegion,
          signals: profileHits.map((hit) => hit.id),
          sourceUrl: existing.sourceUrl || card.sourceUrl,
          cardId: existing.id,
          exploration: card.exploration,
        }),
      }),
      opts.today,
    ));
    next[index] = card.apolloOrgId
      ? applyHunterOrgState({
          ...mergedCard,
          apolloState: card.apolloState ?? "",
          apolloOrgId: card.apolloOrgId,
          apolloCountry: card.apolloCountry ?? "",
          apolloPulledOn: opts.today,
        })
      : mergedCard;
    const changed = JSON.stringify(existing) !== JSON.stringify(next[index]);
    if (next[index]) next[index] = reserveStamp(next[index], next, opts);
    noteDrop("merged-existing");
    logFiling({ id: existing.id, domain, reason: "merged-existing", matchedId: existing.id, changed });
    updated += 1;
  }
  return { companies: next, filed, updated, contactReady: countContactReadyGain(companies, next), drops, collisionDomains };
}

export function domainsForPrompt(knownDomains: string[], maxChars = HUNTER_PROMPT_DOMAIN_CHARS) {
  const unique = [...new Set(knownDomains.map((domain) => normalizeDomain(domain)).filter(Boolean))];
  const listed: string[] = [];
  let size = 0;
  for (const domain of unique) {
    const next = size + domain.length + 2;
    if (listed.length > 0 && next > maxChars) break;
    listed.push(domain);
    size = next;
  }
  return listed.join(", ");
}

export function hunterPrompt(slot: HunterSlot, knownDomains: string[]) {
  const signal = HUNTER_SIGNALS.find((item) => item.id === slot.signalId);
  const skip = domainsForPrompt(knownDomains);
  const signalList = HUNTER_SIGNALS.map((item) => `${item.id}: ${item.search}`).join("\n");
  const sourceRule = slot.source === "public-linkedin"
    ? "Source: a public LinkedIn post only. sourceUrl must be an https://www.linkedin.com URL whose path contains /posts/, /pulse/, or /feed/update/. Do not use a profile URL, a login page, or a page that asks you to sign in. Do not log in. Keep a field only when its exact text is on that public post."
    : "Source: a public web page. Do not use a login page.";
  return `Find companies for Badlands Bootcamp at Unearth Self. One team of 6 to 24 people inside a company of any size. Any industry is allowed. A forward-thinking technology company is a strong lead. A small company is allowed. Return JSON only.

This batch: ${signal?.label ?? slot.signalLabel}.
${slot.regionId === "canada"
    ? "This batch is Canada. Return only a company headquartered in Canada."
    : "This batch is the United States. Return only a company headquartered in the United States."}
Phase one is Canada and the United States only. Do not return a company in Europe, Mexico, or any other country. Do not filter by headcount or industry.

${sourceRule}

Skip these domains: ${skip || "none"}.

Profile signals a page can show:
${signalList}

For each company include org, domain, place (city and country as printed on the page), industry, sizeBand only when a number is printed else "", sourceUrl, signals, profileSignals, and buyer.

signals are public dated events only: hiring, office, expansion, win, year-end. Each needs kind, date as YYYY-MM-DD, sourceUrl, and a short note copied from the page. Omit a signal when you do not have both a date and a page URL.

profileSignals is a list of { id, sourceUrl }. Use only the ids above. Include one only when that page shows the signal.

buyer.name, buyer.title, buyer.email, and buyer.emailSource: include a name, title, or email only when that exact text is published on buyer.emailSource. If you cannot point at the page, leave the buyer fields as empty strings. A blank buyer is still a company to return. Never guess an email. Never use a pattern such as first.last@. Never use a department name as a person.

hook is optional. Include it only when the page prints both the exact sentence and a date as YYYY-MM-DD. hook has text, sourceUrl, sourceDate (the date printed on that page, not the day you fetched it), and kind. Omit hook when you do not have both the exact text and the printed date.

Choose the contact by judging whether that person would buy a hotel spa team retreat in Drumheller, Alberta for their company. Reason from the company's size, industry, location, and how the team is set up, and from the person's role. There is no fixed list of job titles.

Do not invent a price, a date, a partner, a building, or a programme. Do not mention any company other than the one on the page.

Return at most 8 companies. Return a company when you have its name, domain, and a page URL, even if the buyer, the headcount, or a signal is blank. Use an empty companies array only when the search found no organisation.
{ "companies": [] }`;
}

export async function researchHunterSlot(
  slot: HunterSlot,
  knownDomains: string[],
): Promise<{ companies: unknown; citations?: string[]; excerpt?: string; searched?: boolean } | { error: string }> {
  const { callXaiWebSearch } = await import("./xai-search.ts");
  return callXaiWebSearch(
    "You research public web pages and return JSON. You never invent names, emails, dates, or companies. Every claim needs a source URL. This search is only for Unearth Self.",
    hunterPrompt(slot, knownDomains),
    90000,
  );
}

async function readPublishedPage(url: string, timeoutMs = 6000): Promise<import("./hunter-phase.ts").PageRead> {
  if (!/^https?:\/\//i.test(url)) return { text: "", reason: "fetch-failed" };
  const timeout = Math.max(500, Math.min(6000, timeoutMs));
  let last: import("./hunter-phase.ts").PageRead = { text: "", reason: "fetch-failed" };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": "UnearthSelfLeadHunter/1.0" },
        signal: AbortSignal.timeout(timeout),
        redirect: "follow",
      });
      const body = response.ok || response.status === 200 ? await response.text() : "";
      const { classifyPageResponse } = await import("./hunter-phase.ts");
      last = classifyPageResponse(response.status, body, false);
      if (last.reason === "ok" || last.reason === "blocked" || last.reason === "page-empty") return last;
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || /timeout/i.test(error.message));
      last = { text: "", reason: timedOut ? "timed-out" : "fetch-failed" };
    }
  }
  return last;
}

export function urlsForDrafts(drafts: HunterDraft[]) {
  const urls = new Set<string>();
  for (const draft of drafts) {
    if (/^https?:\/\//i.test(draft.sourceUrl)) urls.add(draft.sourceUrl);
    if (/^https?:\/\//i.test(draft.buyer.emailSource)) urls.add(draft.buyer.emailSource);
    if (draft.hook && /^https?:\/\//i.test(draft.hook.sourceUrl)) urls.add(draft.hook.sourceUrl);
    for (const hit of draft.profileSignals) {
      if (/^https?:\/\//i.test(hit.sourceUrl)) urls.add(hit.sourceUrl);
    }
    for (const signal of normalizeSignals(draft.signals)) urls.add(signal.sourceUrl);
  }
  return [...urls].slice(0, 40);
}

export async function readPages(urls: string[], timeLeft?: () => number) {
  const pages: Record<string, import("./hunter-phase.ts").PageRead> = {};
  if (timeLeft && timeLeft() < 1_000) return pages;
  let cursor = 0;
  async function worker() {
    while (cursor < urls.length) {
      if (timeLeft && timeLeft() < 1_000) return;
      const url = urls[cursor];
      cursor += 1;
      if (!url) continue;
      const timeout = timeLeft ? timeLeft() : 6000;
      if (timeout < 500) return;
      pages[url] = await readPublishedPage(url, timeout);
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, urls.length) }, () => worker()));
  return pages;
}

/** Apollo already supplied a domain plus a place, an industry, or a headcount. */
export function apolloFactsEnough(draft: {
  apolloBacked?: boolean;
  domain: string;
  place?: string;
  industry?: string;
  sizeBand?: string;
}) {
  if (!draft.apolloBacked || !draft.domain.trim()) return false;
  const industry = Boolean(draft.industry && draft.industry !== "other");
  const size = Boolean(draft.sizeBand && draft.sizeBand !== "unknown");
  return Boolean(draft.place?.trim() || industry || size);
}

export function draftDropReason(
  draft: HunterDraft,
  page: string,
  _regionId: string,
  fetchReason?: import("./hunter-phase.ts").PageRead["reason"],
  source?: HunterSource,
): import("./hunter-phase.ts").DropReason | null {
  if ((source ?? draft.sourceKind) === "public-linkedin" && !isPublicLinkedInPost(draft.sourceUrl)) return "unverified";
  if (!page && apolloFactsEnough(draft)) return null;
  if (!page) {
    if (fetchReason === "blocked" || fetchReason === "timed-out" || fetchReason === "fetch-failed") return fetchReason;
    return "page-empty";
  }
  if (!pageHas(page, draft.org) && !apolloFactsEnough(draft)) return "name-missing";
  if (!domainOnSource(draft.domain, draft.sourceUrl, page) && !apolloFactsEnough(draft)) return "domain-mismatch";
  return null;
}

export async function loadHunterState(): Promise<HunterState> {
  const redis = await getRedisClient();
  if (!redis) return freshHunterState();
  return parseHunterState(await redis.get<unknown>(HUNTER_KEY));
}

async function saveHunterState(state: HunterState) {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  await redis.set(HUNTER_KEY, state);
}

let mxLookupOverride: ((host: string) => Promise<{ exchange?: string }[]>) | null = null;

export function useMxLookupForTests(lookup: ((host: string) => Promise<{ exchange?: string }[]>) | null) {
  mxLookupOverride = lookup;
}

async function lookupMx(host: string) {
  if (mxLookupOverride) return mxLookupOverride(host);
  return resolveMxOverDoh(host, mxLookupFetch());
}

/** One pass of the 30-minute cron. Above the 49 cards held with a false mailbox and a real email. */
export const FALSE_EMAIL_MX_RECHECK_CAP = 64;

function withoutEmailMx(company: Company): Company {
  if (!Object.hasOwn(company, "emailMx")) return company;
  const { emailMx: _removed, ...rest } = company;
  return rest;
}

/** A confirmed missing mailbox. The email is cleared and the card stays held. */
function clearMissingMailbox(company: Company): Company {
  return clearHunterEmailConsent({
    ...company,
    email: "",
    emailSource: "",
    emailMx: false,
    caslStatus: undefined,
    casl: undefined,
  });
}

async function settleApolloCompany(company: Company, dnc: DncEntry[], today: string, prior?: Company): Promise<Company> {
  if (company.contactSource !== "Apollo" || !company.email) return company;
  if (dncBlocks(dnc, company.domain, company.email, today)) {
    return assignMailUnit(
      { ...company, cardFlags: [...(company.cardFlags ?? []), "Do not contact"] },
      { email: "", emailSource: "" },
    );
  }
  // A recorded true stays with this email and domain. A changed address is looked up again.
  if (mailboxAlreadySettled(company, prior)) return { ...company, emailMx: true };
  const mx = await checkEmailMx(company.email, lookupMx);
  const flag = storedEmailMx(mx);
  // Unknown is not a missing mailbox, and it never stores emailMx false.
  if (flag === false) return clearMissingMailbox(company);
  const pulledOn = company.contactRetrievedOn || today;
  const recorded = applyHunterApolloEmail({
    ...company,
    emailSource: "Apollo",
    caslStatus: "recorded",
    casl: apolloCaslBasis(pulledOn, company.buyerTitle),
  });
  if (flag === true) return { ...recorded, emailMx: true };
  return withoutEmailMx(recorded);
}

/**
 * Cards stored with emailMx false and a non-blank email were an unknown lookup written as false.
 * Check each once. Yes stores true. Unknown drops the flag. A confirmed no clears the email.
 * Stops at the cap and when the run clock is out. A later cron continues the rest.
 * Lookups finish before the lock. The write re-reads the book and patches a card only when
 * its email still matches the one that was looked up and emailMx is still false.
 */
export async function recheckStoredEmailMx(input: { cap?: number; stopped?: () => boolean } = {}) {
  const cap = input.cap ?? FALSE_EMAIL_MX_RECHECK_CAP;
  const stopped = input.stopped ?? (() => false);
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return { checked: 0 };
  const patches: EmailMxPatch[] = [];
  for (const company of loaded.book.companies) {
    const held = company.emailMx === false && company.email.trim() !== "";
    if (!held || patches.length >= cap || stopped()) continue;
    const email = company.email;
    const flag = storedEmailMx(await checkEmailMx(email, lookupMx));
    const apply =
      flag === false
        ? (current: Company) => clearMissingMailbox(current)
        : flag === true
          ? (current: Company) => ({ ...current, emailMx: true })
          : (current: Company) => withoutEmailMx(current);
    patches.push({ id: company.id, email, apply });
  }
  if (patches.length > 0) await commitEmailMxPatches(patches);
  return { checked: patches.length };
}

function revealsOn(state: HunterState, today: string) {
  return state.apolloOn === today ? state.apolloReveals : 0;
}

function runNote(extra = "") {
  const off = apolloApiKey() ? "" : "Apollo off: no key";
  return [extra.trim(), off].filter(Boolean).join(" ");
}

async function rememberRun(input: Parameters<typeof hunterRunEntry>[0]) {
  await appendHunterRun(hunterRunEntry(input));
}

type HunterRedis = {
  get: <T>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, opts?: { nx?: true; ex?: number }) => Promise<string | null>;
  del?: (key: string) => Promise<unknown>;
  incr: (key: string) => Promise<number>;
  decr: (key: string) => Promise<number>;
  incrby: (key: string, amount: number) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<unknown>;
  eval: (script: string, keys: string[], args: string[]) => Promise<unknown>;
  hset?: (key: string, field: string | Record<string, string>, value?: string) => Promise<unknown>;
  hgetall?: (key: string) => Promise<Record<string, unknown> | null>;
  lpush?: (key: string, value: string) => Promise<unknown>;
  ltrim?: (key: string, start: number, stop: number) => Promise<unknown>;
  lrange?: (key: string, start: number, stop: number) => Promise<unknown[]>;
};

function isWrongType(error: unknown) {
  return error instanceof Error && /WRONGTYPE/i.test(error.message);
}

async function dncHash(redis: HunterRedis): Promise<Record<string, unknown> | null> {
  if (!redis.hgetall) return null;
  try {
    const hash = await redis.hgetall(doNotContactKey());
    if (hash && typeof hash === "object" && !Array.isArray(hash) && Object.keys(hash).length > 0) return hash;
    return null;
  } catch (error) {
    if (isWrongType(error)) return null;
    throw error;
  }
}

export async function loadDoNotContact(redis: HunterRedis): Promise<DncEntry[]> {
  const hash = await dncHash(redis);
  if (hash) {
    return Object.values(hash).flatMap((value) => {
      const entry = parseDncValue(value);
      return entry ? [entry] : [];
    });
  }
  let raw: unknown = null;
  try {
    raw = await redis.get<unknown>(doNotContactKey());
  } catch (error) {
    if (isWrongType(error)) return [];
    throw error;
  }
  const list = Array.isArray(raw) ? raw : [];
  return list.flatMap((row) => {
    const entry = parseDncValue(row);
    return entry?.until ? [entry] : [];
  });
}

async function seedCounter(redis: HunterRedis, key: string, atLeast: number) {
  await redis.set(key, String(Math.max(0, atLeast)), { nx: true, ex: 864000 });
  const current = Number(await redis.get<string>(key));
  return Number.isFinite(current) ? current : atLeast;
}

type ConsentLookup = (domain: string, email: string) => Promise<unknown>;

/** Tests force a failed consent copy. Production leaves this unset. */
let consentLookupForTests: ConsentLookup | null = null;

export function useConsentLookupForTests(lookup: ConsentLookup | null) {
  consentLookupForTests = lookup;
}

/** Cards on this domain whose consent should travel with the do-not-contact entry. */
async function readConsentBesideDoNotContact(domain: string, email: string): Promise<LeadConsent | LeadConsent[] | undefined> {
  const loaded = await loadBook();
  if (loaded.storage !== "redis") return undefined;
  return consentsBesideDoNotContact(loaded.book.companies, domain, email);
}

/**
 * The consent to store beside this entry.
 * Null means the caller already knows this card has none.
 * Omit to copy from the book: an empty email is every consented card on the domain.
 * A failed copy returns nothing. It does not throw, so the entry is still written.
 */
async function consentToStore(input: {
  domain: string;
  email?: string;
  consent?: LeadConsent | LeadConsent[] | null;
}): Promise<LeadConsent | LeadConsent[] | undefined> {
  try {
    if (input.consent === null) return undefined;
    const raw =
      input.consent !== undefined
        ? input.consent
        : consentLookupForTests
          ? await consentLookupForTests(input.domain, input.email ?? "")
          : await readConsentBesideDoNotContact(input.domain, input.email ?? "");
    return consentCopyForDnc(raw);
  } catch {
    return undefined;
  }
}

export async function appendDoNotContact(input: {
  domain: string;
  email?: string;
  reason: DncReason;
  today: string;
  /** The card's consent. Null means this card has none. Omit to copy from the book. */
  consent?: LeadConsent | LeadConsent[] | null;
}) {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const client = redis as HunterRedis;
  const consent = await consentToStore(input);
  let next: ReturnType<typeof makeDncEntry>;
  try {
    next = makeDncEntry({ ...input, consent });
  } catch {
    next = makeDncEntry({ ...input, consent: undefined });
  }
  const entries = await loadDoNotContact(client);
  const writes = dncUpsertPlan(entries, next, input.today);
  if (writes.length === 0) return entries;
  if (client.hset) {
    const existingHash = await dncHash(client);
    if (!existingHash) {
      let legacy: unknown = null;
      try {
        legacy = await client.get<unknown>(doNotContactKey());
      } catch (error) {
        if (!isWrongType(error)) throw error;
      }
      if (Array.isArray(legacy)) {
        await client.del?.(doNotContactKey());
        for (const row of entries) await client.hset(doNotContactKey(), { [dncField(row)]: JSON.stringify(row) });
      }
    }
    for (const row of writes) await client.hset(doNotContactKey(), { [dncField(row)]: JSON.stringify(row) });
    return loadDoNotContact(client);
  }
  const byField = new Map(entries.map((row) => [dncField(row), row]));
  for (const row of writes) byField.set(dncField(row), row);
  const saved = [...byField.values()];
  await client.set(doNotContactKey(), saved);
  return saved;
}

export async function enrichUnderApolloCap(input: {
  companies: Company[];
  domains: string[];
  today: string;
  limit: number;
  timeLeft?: () => number;
  /** People-first runs use the cycle-end pace until the push end. Company search keeps the steady cap. */
  peopleFirst?: boolean;
}) {
  const state = await loadHunterState();
  const redis = await getRedisClient();
  const client = redis as HunterRedis | null;
  const allowance = hunterCycleAllowance();
  const resetDay = hunterCycleResetDay();
  const bounds = cycleBounds(input.today, resetDay);
  const cycleStored = client ? Number(await client.get<string | number>(apolloCycleCreditKey(bounds.start))) || 0 : 0;
  const cycleUsed = cycleCreditsUsed(cycleStored, bounds.start);
  const remaining = Math.max(0, allowance - cycleUsed);
  const paced = dailyRevealCap(revealCapArgs(input.today, input.peopleFirst === true, remaining));
  const cap = cycleHardStop(cycleUsed, allowance) ? 0 : paced;
  const dnc = client ? await loadDoNotContact(client) : [];
  const seeded = client ? await seedCounter(client, apolloCounterKey(input.today), revealsOn(state, input.today)) : revealsOn(state, input.today);
  let buyerCalls = 0;
  let buyerDollars = 0;
  const result = await enrichHunterContacts({
    companies: input.companies,
    domains: input.domains,
    today: input.today,
    revealsUsed: seeded,
    cap,
    apiKey: apolloApiKey(),
    limit: input.limit,
    reserveReveal: client
      ? async () => (await reserveCounter(client, apolloCounterKey(input.today), cap)).allowed
      : undefined,
    skip: (company) => dncBlocks(dnc, company.domain, company.email, input.today),
    timeLeft: input.timeLeft,
    judgeContact: async (contact) => {
      const left = input.timeLeft ? input.timeLeft() : 20_000;
      if (left < 1_000) return { ok: false };
      if (client) await countCall(client, callCounterKey(input.today));
      buyerCalls += 1;
      const judged = await judgeBuyerFit(contact, { timeoutMs: Math.min(20_000, left) });
      if (judged.usage.dollars != null) buyerDollars += judged.usage.dollars;
      return judged.ok ? { ok: true, judgment: judged.judgment, fit: judged.fit ?? null } : { ok: false };
    },
  });
  const priorById = new Map(input.companies.map((company) => [company.id, company]));
  result.companies = await Promise.all(
    result.companies.map((company) => {
      if (input.timeLeft && input.timeLeft() < 1_000) return company;
      return settleApolloCompany(company, dnc, input.today, priorById.get(company.id));
    }),
  );
  if (result.reveals > 0) {
    const fresh = await loadHunterState();
    await saveHunterState({
      ...fresh,
      apolloOn: input.today,
      apolloReveals: revealsOn(fresh, input.today) + result.reveals,
    });
  }
  return { ...result, buyerCalls, buyerDollars };
}

function huntQuery(slot: HunterSlot, explore: boolean) {
  const signal = HUNTER_SIGNALS.find((item) => item.id === slot.signalId);
  return `${slot.signalId}|${slot.regionId}|${signal?.search ?? slot.signalLabel}${explore ? "|explore" : ""}`;
}

function consentTouch(company: Company | undefined) {
  return JSON.stringify({
    consent: company?.consent ?? null,
    conflicts: company?.consentConflicts ?? null,
    pending: company?.consentPendingReview ?? null,
    confirmations: company?.consentConfirmations ?? null,
  });
}

function withoutNewHunterConsent(company: Company): Company {
  if (company.consent?.writer !== "hunter" && !company.consentConflicts?.some((item) => item.findingId.startsWith("hunter:"))) {
    return company;
  }
  const next = { ...company };
  if (next.consent?.writer === "hunter") delete next.consent;
  if (next.consentConflicts?.some((item) => item.findingId.startsWith("hunter:"))) {
    const kept = next.consentConflicts.filter((item) => !item.findingId.startsWith("hunter:"));
    if (kept.length) next.consentConflicts = kept;
    else delete next.consentConflicts;
  }
  return next;
}

/** Cards this run moved from unreviewed to expired-unreviewed. applyReviewExpiry leaves a Coco draft unreviewed, so those cards stay off the list. */
function reviewExpiryIds(before: readonly { id: string; review?: string }[], after: readonly { id: string; review?: string }[]) {
  const ids: string[] = [];
  for (let index = 0; index < after.length; index += 1) {
    const company = after[index];
    const prior = before[index];
    if (!company || !prior || prior.id !== company.id) continue;
    if (company.review !== "expired-unreviewed") continue;
    if ((prior.review ?? "unreviewed") !== "unreviewed") continue;
    ids.push(company.id);
  }
  return ids;
}

export async function persistCompanies(start: Company[], hunter: Company[], expiredIds: readonly string[] = []) {
  const fresh = await loadBook();
  const prior = new Map(start.map((company) => [company.id, company]));
  const touched = hunter.filter((company) => consentTouch(company) !== consentTouch(prior.get(company.id))).map((company) => company.id);
  const known = new Set(prior.keys());
  const prepared = hunter.map((company) => (known.has(company.id) ? company : withoutNewHunterConsent(company)));
  const merged = mergeHunterCompanies(start, prepared, fresh.book.companies, expiredIds);
  if (fresh.storage !== "redis") return Object.assign([...merged], { consentStampsSkipped: 0 });
  const before = new Set(fresh.book.companies.map((company) => company.id));
  const filed = merged
    .filter((company) => !before.has(company.id))
    .map((company) => ({ id: company.id, domain: company.domain }));
  const saved = await saveBook({ ...fresh.book, companies: merged }, { filed });
  if (touched.length === 0) return Object.assign([...saved.book.companies], { consentStampsSkipped: 0 });
  const committed = await commitHunterConsent(touched);
  const rows = committed.companies ?? saved.book.companies;
  return Object.assign([...rows], { consentStampsSkipped: committed.skippedStamps });
}

async function keepRunFlags(state: HunterState) {
  const fresh = await loadHunterState();
  return {
    ...state,
    paused: fresh.paused,
    nightlyOn: fresh.nightlyOn || state.nightlyOn,
    reviewEpoch: state.reviewEpoch || fresh.reviewEpoch,
  };
}

async function publishAlarms(redis: HunterRedis, alarms: string[], at: string, run: string, timeoutFor?: () => number) {
  if (!alarms.length || !redis.lpush) return { failed: false };
  for (const text of alarms) await redis.lpush(HUNTER_ALARM_KEY, JSON.stringify({ at, text, run }));
  await redis.ltrim?.(HUNTER_ALARM_KEY, 0, 400);
  const targets = alarmWebhookTargets();
  if (!targets.length) return { failed: false };
  const state = await loadHunterState();
  const counts = countsForToday(state, edmontonClock(new Date(at)).date);
  const lastResult = /https?:\/\//i.test(state.lastRunResult) ? "" : state.lastRunResult;
  const posts = await deliverAlarmWebhooks({
    targets,
    authorization: process.env.HUNTER_ALARM_WEBHOOK_KEY,
    timeoutFor,
    body: alarmWebhookBody({
      what: alarms,
      when: edmontonWhen(new Date(at)),
      run,
      state: {
        paused: state.paused,
        killed: hunterKilled(),
        callsToday: counts.callsToday,
        contactReadyToday: counts.filedToday,
        lastResult,
      },
    }),
  });
  return { failed: posts.some((post) => !post.ok) };
}

async function readMonthSpend(redis: HunterRedis, month: string) {
  const cents = Number(await redis.get<string>(spendCounterKey(month)));
  const ticks = Number(await redis.get<string>(spendTicksKey(month)));
  const estimate = Number(await redis.get<string>(spendEstimateKey(month)));
  return monthSpendFromCounts(Number.isFinite(cents) ? cents : 0, Number.isFinite(ticks) ? ticks : 0, Number.isFinite(estimate) ? estimate : 0);
}

export async function publishHunterAlarms(alarms: string[], at: string, run: string) {
  const redis = (await getRedisClient()) as HunterRedis | null;
  if (!redis) return;
  await publishAlarms(redis, alarms, at, run);
}

function dayStopCopy() {
  return `Daily ceiling of ${HUNTER_CARD_CEILING} contact-ready cards filed.`;
}

function parseCampaign(raw: unknown, today: string): CampaignState {
  return loadCampaignState(raw, today);
}

async function readCampaign(redis: { get<T>(key: string): Promise<T | null> }, today: string) {
  return parseCampaign(await redis.get<unknown>(HUNTER_CAMPAIGN_KEY), today);
}

async function saveCampaign(redis: { set(key: string, value: unknown): Promise<unknown> }, state: CampaignState) {
  await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(state));
}

/** Brief tag on a campaign card. Not a campaign segment, and not a new search. */
const BRIEF_SEGMENT_MAX_LENGTH = 40;
const BRIEF_SEGMENT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A brief id is only a lowercase slug. Anything else is dropped.
 * This never throws.
 */
export function briefSegmentId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (id.length < 1 || id.length > BRIEF_SEGMENT_MAX_LENGTH) return null;
  return BRIEF_SEGMENT_SLUG.test(id) ? id : null;
}

/** Queues, place text, profile signals, and campaign segments that imply a brief when the search was not started from one. */
export type BriefDerivationMap = {
  queues: Readonly<Record<string, string>>;
  places: Readonly<Record<string, string>>;
  signals: Readonly<Record<string, string>>;
  campaigns: Readonly<Record<string, string>>;
};

/** Shipped empty. The month's map is read from HUNTER_BRIEF_DERIVATION_KEY. Nothing here is a brief id. */
export const DEFAULT_BRIEF_DERIVATION: BriefDerivationMap = {
  queues: {},
  places: {},
  signals: {},
  campaigns: {},
};

/** Redis value for the month's brief. Read only. Hunter never writes this key. */
export const HUNTER_BRIEF_DERIVATION_KEY = "unearth:hunter:brief-derivation";

export function briefSegmentLabel(id: string) {
  if (id === "unassigned") return "Unassigned";
  return id;
}

/**
 * The brief on the card. A valid `brief:` tag wins.
 * Otherwise the company's own segment tag is the brief, when it is a real slug and not unassigned.
 * A campaign id is not a brief. An old card with no brief tag and no segment tag stays null.
 */
export function cardBriefSegment(company: {
  lineage?: { query?: string } | null;
  segmentTags?: { segment?: string } | null;
}): string | null {
  const fromQuery = briefSegmentFromQuery(company.lineage?.query);
  if (fromQuery) return fromQuery;
  const tag = company.segmentTags?.segment ?? "";
  if (!tag || tag === "unassigned") return null;
  return briefSegmentId(tag);
}

function withOwnBrief(query: string, segment: string) {
  if (/(?:^|\|)brief:/.test(query)) return query;
  if (!/(?:^|\|)campaign:/.test(query)) return query;
  const id = briefSegmentId(segment);
  if (!id || id === "unassigned") return query;
  return `${query}|brief:${id}`;
}

/** Reads `brief:<id>` from a lineage query. An invalid id, or an old card with no brief part, returns null. */
export function briefSegmentFromQuery(query: unknown): string | null {
  if (typeof query !== "string" || !query) return null;
  try {
    const raw = /(?:^|\|)brief:([^|]*)/.exec(query)?.[1];
    return briefSegmentId(raw);
  } catch {
    return null;
  }
}

export function campaignLineageQuery(segmentId: string, queue: string, brief: string | null) {
  const id = briefSegmentId(brief);
  const base = `campaign:${segmentId}|queue:${queue}`;
  return id ? `${base}|brief:${id}` : base;
}

function derivationTable(map: BriefDerivationMap | undefined, key: keyof BriefDerivationMap) {
  const table = map?.[key];
  return table && typeof table === "object" ? table : {};
}

function briefFromTable(table: Readonly<Record<string, string>>, key: string) {
  return briefSegmentId(table[key]);
}

function briefFromText(value: string | null | undefined, places: Readonly<Record<string, string>>) {
  const hay = (value ?? "").toLowerCase();
  if (!hay) return null;
  for (const [needle, brief] of Object.entries(places)) {
    const key = needle.trim().toLowerCase();
    if (!key || !hay.includes(key)) continue;
    const id = briefSegmentId(brief);
    if (id) return id;
  }
  return null;
}

function emptyBriefDerivation(): BriefDerivationMap {
  return { queues: {}, places: {}, signals: {}, campaigns: {} };
}

function briefTable(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const table: Record<string, string> = {};
  for (const [key, brief] of Object.entries(value)) {
    const name = key.trim();
    const id = briefSegmentId(brief);
    if (!name || !id) continue;
    table[name] = id;
  }
  return table;
}

/**
 * A missing value, a bad JSON string, or a value that is not a map becomes the empty map.
 * Entries whose values are not slugs are dropped. This never throws.
 */
export function parseBriefDerivation(raw: unknown): BriefDerivationMap {
  try {
    let value = raw;
    if (typeof value === "string") {
      const text = value.trim();
      if (!text) return emptyBriefDerivation();
      value = JSON.parse(text);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return emptyBriefDerivation();
    const row = value as Record<string, unknown>;
    return {
      queues: briefTable(row.queues),
      places: briefTable(row.places),
      signals: briefTable(row.signals),
      campaigns: briefTable(row.campaigns),
    };
  } catch {
    return emptyBriefDerivation();
  }
}

/** Reads the month's brief map. A missing client, a missing key, or a failed read is the empty map. This never writes. */
export async function loadBriefDerivation(
  redis: { get<T>(key: string): Promise<T | null> } | null | undefined,
): Promise<BriefDerivationMap> {
  if (!redis) return emptyBriefDerivation();
  try {
    return parseBriefDerivation(await redis.get<unknown>(HUNTER_BRIEF_DERIVATION_KEY));
  } catch {
    return emptyBriefDerivation();
  }
}

/**
 * The brief the search was started from wins when it is a valid slug.
 * Otherwise the map supplies one. The shipped default is empty, so a card with no
 * started-from brief and no config has no brief part. An invalid id is omitted.
 * This never throws.
 */
export function deriveBriefSegment(
  input: {
    startedFrom?: string | null;
    queue?: string | null;
    place?: string | null;
    city?: string | null;
    signalIds?: readonly string[] | null;
    campaignSegmentId?: string | null;
  },
  derivation: BriefDerivationMap = DEFAULT_BRIEF_DERIVATION,
): string | null {
  const started = briefSegmentId(input?.startedFrom);
  if (started) return started;
  const fromQueue = briefFromTable(derivationTable(derivation, "queues"), input?.queue ?? "");
  if (fromQueue) return fromQueue;
  const places = derivationTable(derivation, "places");
  const fromPlace = briefFromText(input?.place, places) ?? briefFromText(input?.city, places);
  if (fromPlace) return fromPlace;
  const signals = derivationTable(derivation, "signals");
  for (const signal of input?.signalIds ?? []) {
    if (typeof signal !== "string") continue;
    const brief = briefFromTable(signals, signal);
    if (brief) return brief;
  }
  return briefFromTable(derivationTable(derivation, "campaigns"), input?.campaignSegmentId ?? "");
}

export function lineageQueryForCampaign(
  input: {
    segmentId: string;
    queue: string;
    startedFrom?: string | null;
    place?: string | null;
    city?: string | null;
    signalIds?: readonly string[] | null;
  },
  derivation: BriefDerivationMap = DEFAULT_BRIEF_DERIVATION,
) {
  return campaignLineageQuery(
    input.segmentId,
    input.queue,
    deriveBriefSegment(
      {
        startedFrom: input.startedFrom,
        queue: input.queue,
        place: input.place,
        city: input.city,
        signalIds: input.signalIds,
        campaignSegmentId: input.segmentId,
      },
      derivation,
    ),
  );
}

/** Keeps a non-campaign query as it is, including an old card with no brief part. */
export function lineageQueryForCard(
  query: string,
  card: { place?: string; city?: string; profileHits?: { id: string }[] },
  startedFrom?: string | null,
  derivation: BriefDerivationMap = DEFAULT_BRIEF_DERIVATION,
) {
  const segmentId = /(?:^|\|)campaign:([^|]+)(?:\||$)/.exec(query)?.[1] ?? "";
  const queue = /(?:^|\|)queue:(cities|canada|us)(?:\||$)/.exec(query)?.[1] ?? "";
  if (!segmentId || (queue !== "cities" && queue !== "canada" && queue !== "us")) return query;
  return lineageQueryForCampaign(
    {
      segmentId,
      queue,
      startedFrom,
      place: card.place,
      city: card.city,
      signalIds: (card.profileHits ?? []).map((hit) => hit.id),
    },
    derivation,
  );
}

function campaignOutcomes(companies: Company[], segmentId: string): OutcomeRow[] {
  return companies.flatMap((company) => {
    if (company.lineage?.method !== "apollo-campaign") return [];
    if (!(company.lineage.query ?? "").includes(segmentId)) return [];
    const reviewed = company.review === "approved" || company.review === "skipped";
    return [{
      segmentId,
      reviewed,
      approved: company.review === "approved",
      replied: company.pipeline === "replied" || company.pipeline === "booked" || company.pipeline === "won",
      booked: company.pipeline === "booked" || company.pipeline === "won",
      hadFunding: (company.profileHits ?? []).some((hit) => /funding/i.test(hit.snippet ?? "")),
    }];
  });
}

function draftsFromRanked(
  rows: import("./hunter-campaign.ts").RankedCompany[],
  today: string,
  people: ReadonlyMap<string, { id: string; name: string; title: string }> = new Map(),
  holdForPush = false,
): HunterDraft[] {
  return rows.map((row) => {
    const org = row.organization;
    const person = people.get(normalizeDomain(org.domain));
    return {
      domain: org.domain,
      org: org.name,
      place: org.place,
      industry: org.industry || "other",
      apolloIndustry: org.industry,
      apolloHeadcount: org.employees == null ? "" : String(org.employees),
      sizeBand: org.employees == null ? "unknown" : String(org.employees),
      sourceUrl: /^https?:\/\//i.test(org.website) ? org.website : `https://${org.domain}`,
      signals: [],
      profileSignals: apolloProfileSignals(org, today),
      apolloBacked: true,
      method: "apollo-campaign" as const,
      buyer: person ? { name: person.name, title: person.title, email: "", emailSource: "" } : { name: "", title: "", email: "", emailSource: "" },
      keywordTags: org.keywords,
      apolloState: org.state,
      apolloOrgId: org.id,
      apolloCountry: org.orgCountry,
      apolloSearchPersonId: person?.id,
      holdForPush: Boolean(person) && holdForPush,
    };
  });
}

export function hunterUsesPeopleSearch() {
  return hunterPeopleSearchEnabled() && apolloCampaignForTests == null;
}

function revealCapArgs(today: string, peopleFirst: boolean, remaining: number) {
  return {
    today,
    peopleFirst,
    remaining,
    steady: apolloCreditCap(),
    ceiling: hunterRevealCapCeiling(),
    weekdayCeiling: hunterWeekdayCapCeiling(),
    pushEnd: hunterCyclePushEnd(),
    resetDay: hunterCycleResetDay(),
    lowerCaps: explicitDailyRevealLowers(),
  };
}

function organizationsFromPeople(
  people: readonly ApolloPersonHit[],
  chosen: Map<string, { id: string; name: string; title: string }>,
): ApolloOrganization[] {
  const byDomain = new Map<string, ApolloPersonHit[]>();
  for (const hit of people) {
    const domain = normalizeDomain(hit.organization.domain);
    if (!domain) continue;
    const list = byDomain.get(domain) ?? [];
    list.push(hit);
    byDomain.set(domain, list);
  }
  const organizations: ApolloOrganization[] = [];
  for (const [domain, hits] of byDomain) {
    const person = preferPeopleLead(hits);
    if (!person) continue;
    chosen.set(domain, { id: person.id, name: person.name, title: person.title });
    organizations.push(person.organization);
  }
  return organizations;
}

type ApolloSpendTally = {
  peopleSearchCalls: number;
  companySearchPages: number;
  organizationEnrichments: number;
  searchCredits: number;
};

let apolloSpendTally: ApolloSpendTally = {
  peopleSearchCalls: 0,
  companySearchPages: 0,
  organizationEnrichments: 0,
  searchCredits: 0,
};

function resetApolloSpendTally() {
  apolloSpendTally = { peopleSearchCalls: 0, companySearchPages: 0, organizationEnrichments: 0, searchCredits: 0 };
}

function applyHeadcountGate(cards: HunterCard[]): HunterCard[] {
  return cards.map((card) => {
    if (!isStoredJudgment(card.buyerJudgment)) return card;
    if (headcountCountsAsBuyer(card.buyerTitle, parseHeadcount(card.apolloHeadcount))) return card;
    return {
      ...card,
      buyerJudgment: {
        ...card.buyerJudgment,
        buyer: false,
        reason: "Headcount rule: this title is not the buyer at this company size.",
      },
    };
  });
}

function weightQueuedBySize(state: CampaignState, queue: CampaignQueue, page: number): CampaignState {
  const queued = state.queued.map((row) => ({ ...row, inputs: [...row.inputs] }));
  const matching = queued
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      const rowQueue = row.queue ?? (row.region === "us" ? "us" : "canada");
      return rowQueue === queue && row.page === page && row.status === "queued";
    });
  for (const item of matching) {
    if (item.row.inputs.includes("Size weight")) continue;
    const weight = sizeWeight(item.row.organization.employees);
    item.row.score = Math.round(item.row.score * weight * 100) / 100;
    item.row.inputs.push("Size weight");
  }
  const ordered = [...matching].sort((a, b) => b.row.score - a.row.score || a.row.domain.localeCompare(b.row.domain));
  matching.forEach((item, index) => {
    queued[item.index] = ordered[index]?.row ?? item.row;
  });
  return { ...state, queued };
}

let pageNoteForTests: ((page: string) => { text: string; sourceDate: string; kind: string } | null) | null = null;

let apolloCampaignForTests: { key: string | null; search: typeof searchApolloCompanies } | null = null;

/** Tests supply a stand-in company search. Production keeps apolloApiKey and searchApolloCompanies. */
export function useApolloCampaignForTests(override: typeof apolloCampaignForTests) {
  apolloCampaignForTests = override;
}

/** Tests inject the page note. Production uses a short xAI JSON call with no web search. */
export function usePageNoteForTests(reader: typeof pageNoteForTests) {
  pageNoteForTests = reader;
}

async function noteOnPage(page: string, timeoutMs: number, onSpend: (usage: { inputTokens: number; outputTokens: number; dollars: number | null }) => Promise<void>) {
  if (pageNoteForTests) return pageNoteForTests(page);
  if (timeoutMs < 1_000 || page.length < 80) return null;
  const result = await callXaiJson(
    "You read one company page and return JSON. You never invent a sentence or a date.",
    `Return {"hook":{"text":"","sourceDate":"YYYY-MM-DD","kind":""}} only when that exact sentence and that printed date are both in the page. Otherwise return {"hook":null}.\n\n${page.slice(0, 6000)}`,
    timeoutMs,
  );
  if ("error" in result) return null;
  await onSpend(result.usage);
  const hook = (result.json as { hook?: { text?: string; sourceDate?: string; kind?: string } | null } | null)?.hook;
  if (!hook?.text || !hook.sourceDate) return null;
  return { text: hook.text, sourceDate: hook.sourceDate, kind: hook.kind || "note" };
}

/** Each run starts a new plan note. The stored note is not copied forward, so a thin-list line cannot stack. */
export function nextCampaignPlanNote(
  previous: string,
  input: { segmentLabel: string; split: { canada: number; us: number }; weightChange?: string; choice?: string; lines: string[] },
) {
  void previous;
  const header = `Active segment: ${input.segmentLabel}. Split ${input.split.canada}/${input.split.us}.`;
  return [header, input.choice ?? "", input.weightChange ?? "", ...input.lines]
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

async function confirmCampaignAfterPersist(
  redis: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<unknown> },
  today: string,
  pending: { orgId: string; domain: string }[],
  presentDomains: ReadonlySet<string>,
  rejectedDomains: ReadonlySet<string>,
  requeueTally?: { count: number },
) {
  if (pending.length === 0) return;
  const state = await readCampaign(redis, today);
  await saveCampaign(redis, settleFiledRows(state, pending, presentDomains, rejectedDomains, requeueTally));
}

/** Alberta and the rest of Canada only. A United States queue has no partner. */
function otherCanadaQueue(queue: CampaignQueue): "cities" | "canada" | null {
  if (queue === "cities") return "canada";
  if (queue === "canada") return "cities";
  return null;
}

type StageSearch = (input: { segmentId: string; queue: CampaignQueue; page: number; perPage: number }) => CompanySearchInput | null;

async function prepareCampaignDrafts(
  redis: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<unknown>; incrby?: (key: string, amount: number) => Promise<number> },
  input: {
    today: string;
    known: Set<string>;
    /** Book domains plus sent cards and do-not-contact. Applied when a new Apollo page is accepted. */
    excludedDomains: ReadonlySet<string>;
    companies: Company[];
    timeLeft: () => number;
    /** When set, the company-page search uses this input. Null means that page is not searched. */
    stageSearch?: StageSearch;
  },
): Promise<{
  drafts: HunterDraft[];
  query: string;
  regionId: string;
  note: string;
  alarm: string;
  pendingFile: { orgId: string; domain: string }[];
  source: "campaign-queue" | "new-page" | "none";
  emptyWhy: string;
  apolloFailures: Record<string, number>;
  apolloFailureNote: string;
  queue: CampaignQueue;
  fallThrough: boolean;
}> {
  let state = await readCampaign(redis, input.today);
  const reviewedBySegment: Record<string, number> = {};
  const scoreBySegment: Record<string, number> = {};
  for (const row of campaignOutcomes(input.companies, state.segmentId)) {
    reviewedBySegment[row.segmentId] = (reviewedBySegment[row.segmentId] ?? 0) + (row.reviewed ? 1 : 0);
    if (row.booked) scoreBySegment[row.segmentId] = (scoreBySegment[row.segmentId] ?? 0) + 3;
    else if (row.replied) scoreBySegment[row.segmentId] = (scoreBySegment[row.segmentId] ?? 0) + 2;
    else if (row.approved) scoreBySegment[row.segmentId] = (scoreBySegment[row.segmentId] ?? 0) + 1;
  }
  state = withMondaySuggestion(state, input.today, reviewedBySegment, scoreBySegment);
  const weights = nextWeights(state.weights, campaignOutcomes(input.companies, state.segmentId));
  const weightChanged = weights.note !== state.weightNote;
  if (weightChanged) {
    state = { ...state, weights: weights.weights, weightNote: weights.note };
  }
  const segment = input.stageSearch ? segmentById(stagedLeadSegmentId(state)) : signedSegment(state);
  const lines: string[] = [];
  const latestSwitch = state.switches[state.switches.length - 1];
  const choice = latestSwitch ? `Last switch ${latestSwitch.at} from ${latestSwitch.from} to ${latestSwitch.to}. ${latestSwitch.reason}` : "";
  const runNoteFor = (extra: string[] = []) =>
    nextCampaignPlanNote(state.planNote, {
      segmentLabel: segment.label,
      split: state.split,
      weightChange: weightChanged ? weights.note : "",
      choice,
      lines: [...lines, ...extra],
    });
  const key = apolloCampaignForTests ? apolloCampaignForTests.key : apolloApiKey();
  const searchCompanies = apolloCampaignForTests?.search ?? searchApolloCompanies;
  const apolloFailures: Record<string, number> = {};
  const failureNotes: string[] = [];
  const noteApolloFailure = (reason: string, failureNote: string) => {
    const code = apolloFailureCode(reason);
    apolloFailures[code] = (apolloFailures[code] ?? 0) + 1;
    if (!failureNotes.includes(failureNote)) failureNotes.push(failureNote);
  };
  const peopleFirst = hunterUsesPeopleSearch();
  const perPass = peopleFirst ? hunterPeoplePerPass() : CAMPAIGN_COMPANIES_PER_PASS;
  const peopleByDomain = new Map<string, { id: string; name: string; title: string }>();
  const noteBillableSearch = async (credits: number, kind: "company" | "people") => {
    if (kind === "people") apolloSpendTally.peopleSearchCalls += 1;
    else apolloSpendTally.companySearchPages += 1;
    apolloSpendTally.searchCredits += Math.max(0, credits);
    if (credits > 0 && redis.incrby) {
      const cycleId = cycleBounds(input.today, hunterCycleResetDay()).start;
      await redis.incrby(apolloCreditKey(input.today.slice(0, 7)), credits);
      await redis.incrby(apolloCreditKey(input.today), credits);
      await redis.incrby(apolloCycleCreditKey(cycleId), credits);
    }
  };
  if (key && input.timeLeft() > 8_000 && !peopleFirst) {
    for (const regionName of ["canada", "us"] as const) {
      const sizeKey = regionName === "canada" ? "canadaSize" : "usSize";
      if (state[sizeKey] != null) continue;
      const stagedSize = input.stageSearch?.({
        segmentId: segment.id,
        queue: regionName,
        page: 1,
        perPage: 1,
      });
      if (input.stageSearch && !stagedSize) {
        console.info(JSON.stringify({ hunter: "staged-search", result: "blocked", reason: "no-entry-filter" }));
        continue;
      }
      const sized = await searchCompanies({
        ...(stagedSize ??
          campaignCompanySearchInput({
            queue: regionName,
            industries: segment.industries,
            employeeRange: state.employeeRange,
            page: 1,
            perPage: 1,
            countryOnly: true,
          })),
        apiKey: key,
        sleep: async () => {},
        timeoutMs: Math.min(12_000, input.timeLeft()),
      });
      if ("failure" in sized) {
        noteApolloFailure(sized.failure, "Apollo region size lookup failed");
        continue;
      }
      state = { ...state, [sizeKey]: sized.totalEntries };
      await noteBillableSearch(sized.credits, "company");
    }
    lines.push(`Canada list size ${state.canadaSize ?? "not sized"}. United States list size ${state.usSize ?? "not sized"}.`);
  }
  if (peopleFirst) lines.push("People search. Region list size is not looked up.");
  const draw = searchDraw(state.drawCursor, state.split);
  const region = draw.region;
  const briefDerivation = await loadBriefDerivation(redis);
  let drawnQueue = draw.queue;
  let fallThrough = false;
  let taken: RankedCompany[] = [];
  let pulledForTaken = false;
  const fillQueue = async (queue: CampaignQueue, ownQueue: boolean): Promise<string | null> => {
    const target = campaignQueueTarget(queue);
    let collected = collectRegion(state, queue, input.known, perPass);
    state = collected.state;
    taken = collected.taken;
    let pulledThis = false;
    if (taken.length === 0 && needsAnotherPage(state, queue) && key && input.timeLeft() > 5_000) {
      const staged = input.stageSearch?.({
        segmentId: segment.id,
        queue,
        page: state.nextPage[queue],
        perPage: 100,
      });
      if (input.stageSearch && !peopleFirst && !staged) {
        console.info(JSON.stringify({ hunter: "staged-search", result: "blocked", reason: "no-entry-filter" }));
        return null;
      }
      if (staged) console.info(JSON.stringify({ hunter: "staged-search", result: "clear", segment: segment.id, queue }));
      const searched = peopleFirst
        ? await searchApolloPeople({
            locations: target.locations,
            page: state.nextPage[queue],
            perPage: 100,
            apiKey: key,
            sleep: async () => {},
            timeoutMs: Math.min(20_000, input.timeLeft()),
          })
        : await searchCompanies({
            ...(staged ??
              campaignCompanySearchInput({
                queue,
                industries: segment.industries,
                employeeRange: state.employeeRange,
                page: state.nextPage[queue],
                perPage: 100,
              })),
            apiKey: key,
            sleep: async () => {},
            timeoutMs: Math.min(20_000, input.timeLeft()),
          });
      if ("failure" in searched) {
        noteApolloFailure(searched.failure, peopleFirst ? "Apollo people search failed" : "Apollo company search failed");
        return searched.failure;
      }
      await noteBillableSearch(searched.credits, peopleFirst ? "people" : "company");
      const peoplePage = "people" in searched ? searched : null;
      const companyPage = peoplePage || !("organizations" in searched) ? null : searched;
      const organizations = peoplePage
        ? organizationsFromPeople(peoplePage.people, peopleByDomain)
        : companyPage
          ? companyPage.organizations
          : [];
      const accepted = acceptPage(
        state,
        queue,
        organizations.map((org) => stampSearchIndustry(org, segment.industries)),
        input.today,
        searched.totalPages,
        peoplePage ? peoplePage.rawRows : undefined,
        input.excludedDomains,
      );
      state = accepted.state;
      pulledThis = true;
      const dropNote = pageDropNote(accepted);
      console.info(
        JSON.stringify(
          campaignPageLog({
            region,
            queue,
            tier: target.tier,
            returned: accepted.returned,
            seen: accepted.seen,
            outOfRegion: accepted.outOfRegion,
            rerouted: accepted.rerouted,
            added: accepted.added,
            pagesPulled: accepted.state.pagesPulled,
            rawRows: peoplePage?.rawRows ?? companyPage?.rawRows,
            keptRows: peoplePage?.keptRows ?? companyPage?.keptRows,
            dropReasons: peoplePage?.dropReasons ?? companyPage?.dropReasons,
            firstRowKeys: peoplePage?.firstRowKeys ?? companyPage?.firstRowKeys,
            firstOrgKeys: peoplePage?.firstOrgKeys ?? companyPage?.firstOrgKeys,
          }),
        ),
      );
      lines.push(dropNote);
      if (peopleFirst) {
        state = weightQueuedBySize(state, queue, state.nextPage[queue] - 1);
      } else if (accepted.added > 0 && input.timeLeft() > 8_000) {
        const top = [...state.queued].filter((row) => (row.queue ?? row.region) === queue && row.page === state.nextPage[queue] - 1).sort((a, b) => b.score - a.score).slice(0, 5);
        const titles: Record<string, string[]> = {};
        for (const row of top) {
          if (input.timeLeft() < 2_000) break;
          const found = await buyerTitlesAtCompany({ domain: row.domain, org: row.name, apiKey: key, sleep: async () => {}, timeoutMs: Math.min(8_000, input.timeLeft()) });
          if (found.failure) {
            noteApolloFailure(found.failure, "Apollo buyer title lookup failed");
            titles[row.domain] = [];
          } else {
            titles[row.domain] = found.titles;
          }
        }
        state = { ...state, queued: applyBuyerTitleBoost(state.queued, titles, state.weights) };
      }
      if (accepted.exhausted && accepted.returned === 0) {
        // The scheduled queue keeps this sentence. A fall-through page must not: the run stops when the note contains "Apollo".
        if (ownQueue) lines.push(`${target.name} is out of Apollo results.`);
      } else if (accepted.exhausted && accepted.state.pagesPulled[queue] >= CAMPAIGN_PAGES_PER_REGION) lines.push(`${target.name} reached the weekly page cap of ${CAMPAIGN_PAGES_PER_REGION}.`);
      collected = collectRegion(state, queue, input.known, perPass);
      state = collected.state;
      taken = collected.taken;
    } else if (taken.length === 0 && !key) {
      const missingKey = peopleFirst
        ? "Apollo key is not set, so no people page was pulled."
        : "Apollo key is not set, so no company page was pulled.";
      if (!lines.includes(missingKey)) lines.push(missingKey);
    } else if (taken.length === 0 && state.exhausted[queue]) {
      lines.push(`The signed list has no queued companies left in ${target.name}. Hunter keeps the signed segment and does not pick a new one.`);
    } else if (taken.length === 0 && !needsAnotherPage(state, queue)) {
      lines.push(`The signed list is thin in ${target.name}. Hunter keeps the signed segment and pulls no further pages this week.`);
    }
    if (taken.length > 0) pulledForTaken = pulledThis;
    return null;
  };
  const abandon = async (failure: string, queue: CampaignQueue, fell: boolean) => {
    const note = runNoteFor([failure]);
    await saveCampaign(redis, { ...state, planNote: note });
    return {
      drafts: [],
      query: lineageQueryForCampaign({ segmentId: segment.id, queue }, briefDerivation),
      regionId: region,
      note,
      alarm: "",
      pendingFile: [],
      source: "none" as const,
      emptyWhy: `Apollo request failed: ${apolloFailureCode(failure)}`,
      apolloFailures,
      apolloFailureNote: failureNotes.join(" "),
      queue,
      fallThrough: fell,
    };
  };
  const primaryFailure = await fillQueue(draw.queue, true);
  if (primaryFailure) return abandon(primaryFailure, draw.queue, false);
  const partner = otherCanadaQueue(draw.queue);
  let partnerFailure: string | null = null;
  if (taken.length === 0 && partner) {
    fallThrough = true;
    drawnQueue = partner;
    partnerFailure = await fillQueue(partner, false);
  }
  // A failed partner search drew nothing. Finish the pass and advance the cursor, as an empty pass does.
  // Abandoning here would leave the cycle on this slot. The failure stays on the note, the pass reason, and the Apollo counts.
  const note = runNoteFor(partnerFailure ? [partnerFailure] : []);
  const pendingFile = taken.map((row) => ({ orgId: row.id, domain: normalizeDomain(row.domain) }));
  const source = taken.length === 0 ? "none" as const : pulledForTaken ? "new-page" as const : "campaign-queue" as const;
  let emptyWhy = "";
  if (taken.length === 0) {
    if (partnerFailure) emptyWhy = `Apollo request failed: ${apolloFailureCode(partnerFailure)}`;
    else if (!key) emptyWhy = "queue is empty: no Apollo key";
    else if (state.exhausted[drawnQueue]) emptyWhy = "queue is empty";
    else if (!needsAnotherPage(state, drawnQueue)) emptyWhy = "queue is empty: weekly page cap";
    else if (input.timeLeft() <= 5_000) emptyWhy = "queue is empty: not enough time to pull a page";
    else emptyWhy = "queue is empty";
  }
  state = { ...state, drawCursor: state.drawCursor + 1, planNote: note };
  await saveCampaign(redis, holdFilingRows(state, pendingFile.map((row) => row.orgId)));
  return {
    drafts: draftsFromRanked(taken, input.today, peopleByDomain, peopleFirst && pushWindowOpen(input.today, hunterCyclePushEnd())),
    query: lineageQueryForCampaign({ segmentId: segment.id, queue: drawnQueue }, briefDerivation),
    regionId: region,
    note,
    alarm: "",
    pendingFile,
    source,
    emptyWhy,
    apolloFailures,
    apolloFailureNote: failureNotes.join(" "),
    queue: drawnQueue,
    fallThrough,
  };
}

function dropDelta(before: HunterFunnel["drops"], after: HunterFunnel["drops"]): HunterFunnel["drops"] {
  const delta: HunterFunnel["drops"] = {};
  const reasons = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const reason of reasons) {
    const key = reason as DropReason;
    const added = (after[key] ?? 0) - (before[key] ?? 0);
    if (added > 0) delta[key] = added;
  }
  return delta;
}

function mergeFailureCounts(base: Record<string, number>, extra: Record<string, number>) {
  const next = { ...base };
  for (const [key, count] of Object.entries(extra)) next[key] = (next[key] ?? 0) + count;
  return next;
}

/** A class name only. The model message can carry a URL or a key, so it stays out of the stage line. */
function modelErrorClass(error: string) {
  if (/timeout|timed out|aborted/i.test(error)) return "timeout";
  const http = /HTTP\s+(\d+)/i.exec(error);
  if (http?.[1]) return `http-${http[1]}`;
  if (/deprecated/i.test(error)) return "deprecated";
  return "request-failed";
}

export async function runHunterBatch(
  now = new Date(),
  hooks?: {
    clock?: () => number;
    /** Counts for this run. Nothing here is returned to the caller or the cron response. */
    hunterGates?: {
      filed: number;
      apolloSearched: number;
      apolloNoPerson: number;
      notBuyer: number;
      revealed: number;
      verifiedEmail: number;
      contactReady: number;
    };
    /** Live cron passes the staged planner. Other callers keep the signed-segment search. */
    stageSearch?: StageSearch;
  },
): Promise<
  | { ok: true; skipped: "paused" | "cards" | "busy" | "killed" | "hours"; callsToday: number; filedToday: number }
  | {
      ok: true;
      filed: number;
      contactReady: number;
      updated: number;
      callsToday: number;
      filedToday: number;
      slot: string;
      consentStampsSkipped: number;
    }
  | { ok: false; error: string }
> {
  const redis = (await getRedisClient()) as HunterRedis | null;
  if (!redis) return { ok: false, error: "Redis is not configured" };
  const clock = hooks?.clock ?? Date.now;
  const runClock = makeRunClock(clock);
  // Before the hour, pause, and daily-target skips, so a skipped cron still clears a false mailbox.
  try {
    await recheckStoredEmailMx({ stopped: () => runClock.out() });
  } catch {
    console.info(JSON.stringify({ hunter: "email-mx-recheck", error: "failed" }));
  }
  const today = edmontonToday(now);
  let state = await loadHunterState();
  const counts = countsForToday(state, today);
  const blank = {
    run: "always-on" as const,
    modelCalls: 0,
    candidates: 0,
    cardsFiled: 0,
    contactReady: 0,
    apolloSearches: 0,
    apolloReveals: 0,
    error: "",
    model: HUNTER_MODEL_ID,
  };
  const startedAtSkip = now.toISOString();
  const skipId = crypto.randomUUID();
  const logSkip = (outcome: string, calls = counts.callsToday) => {
    const why =
      outcome === "skipped-killed" ? "cap or stop: kill switch"
      : outcome === "skipped-hours" ? "cap or stop: outside working hours"
      : outcome === "skipped-paused" ? "cap or stop: paused"
      : outcome === "skipped-target-met" ? "cap or stop: daily contact-ready cap"
      : outcome === "skipped-busy" ? "cap or stop: another run holds the lock"
      : outcome;
    logHunterRunLine({
      runId: skipId,
      run: "always-on",
      startedAt: startedAtSkip,
      endedAt: new Date().toISOString(),
      passes: 0,
      calls,
      funnel: null,
      // New rows this run. A skip files none. The day counter is contact-ready gains.
      cardsFiled: 0,
      contactReadyToday: counts.filedToday,
      spendActual: 0,
      spendEstimated: 0,
      alarms: [],
      outcome,
      stages: { passes: [], reachedVerification: false, why },
    });
  };
  if (hunterKilled()) {
    await rememberRun({ ...blank, outcome: "skipped-killed", error: runNote("Kill switch is on.") });
    logSkip("skipped-killed");
    return { ok: true, skipped: "killed", callsToday: counts.callsToday, filedToday: counts.filedToday };
  }
  if (!withinWorkingHours(now)) {
    await rememberRun({ ...blank, outcome: "skipped-hours", error: runNote() });
    logSkip("skipped-hours");
    return { ok: true, skipped: "hours", callsToday: counts.callsToday, filedToday: counts.filedToday };
  }
  if (state.paused) {
    state = { ...state, lastRunAt: now.toISOString(), lastRunResult: "Paused. No search." };
    await saveHunterState(state);
    await rememberRun({ ...blank, outcome: "skipped-paused", error: runNote() });
    logSkip("skipped-paused");
    return { ok: true, skipped: "paused", callsToday: counts.callsToday, filedToday: counts.filedToday };
  }
  const callsUsed = await seedCounter(redis, callCounterKey(today), counts.callsToday);
  state = { ...state, callsOn: today, callsToday: callsUsed, filedOn: today, filedToday: counts.filedToday };
  const stop = hunterStop(state, today);
  if (stop) {
    state = {
      ...state,
      lastRunAt: now.toISOString(),
      lastRunResult: dayStopCopy(),
    };
    await saveHunterState(state);
    await rememberRun({
      ...blank,
      outcome: "skipped-target-met",
      error: runNote(),
    });
    logSkip("skipped-target-met", callsUsed);
    return { ok: true, skipped: stop, callsToday: callsUsed, filedToday: counts.filedToday };
  }

  const token = crypto.randomUUID();
  resetApolloSpendTally();
  const passStages: HunterPassStage[] = [];
  let reachedVerification = false;
  const requeueTally = { count: 0 };
  const gotLock = await acquireHunterLock(redis, token);
  if (!gotLock) {
    await rememberRun({ ...blank, outcome: "skipped-busy", error: runNote() });
    logSkip("skipped-busy", callsUsed);
    return { ok: true, skipped: "busy", callsToday: callsUsed, filedToday: counts.filedToday };
  }

  try {
    const loaded = await loadBook();
    if (loaded.storage !== "redis") {
      await saveHunterState({
        ...state,
        lockedUntil: 0,
        lastRunAt: now.toISOString(),
        lastRunResult: "Redis is not configured.",
      });
      await rememberRun({ ...blank, outcome: "error", error: runNote("Redis is not configured.") });
      return { ok: false, error: "Redis is not configured" };
    }

    if (!state.reviewEpoch) state = { ...state, reviewEpoch: today };
    const loadedCompanies = loaded.book.companies;
    const expired = applyReviewExpiry(loadedCompanies, today, hunterReviewDays(), state.reviewEpoch);
    const expiredIds = reviewExpiryIds(loadedCompanies, expired.companies);
    let companies = expired.companies;
    let consentStampsSkipped = 0;
    const startedAt = now.toISOString();
    const funnel = emptyFunnel();
    const held: string[] = [];
    let cursor = state.cursor;
    let slotLabel = "";
    let lastError = "";
    let abandoned = false;
    let xaiFailed = false;
    let timedOut = false;
    let stopReason: "" | "spend" = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let actualDollars = 0;
    let estimatedDollars = 0;
    let passesRun = 0;
    const filedThisRun = new Set<string>();
    const campaignAlarms: string[] = [];
    const campaignFailures: Record<string, number> = {};
    const campaignFailureNotes: string[] = [];
    const dnc = await loadDoNotContact(redis);
    const known = new Set(companies.map((company) => normalizeDomain(company.domain)));
    const excludedDomains = hunterPullKnownDomains(companies, dnc);
    const passes = hunterCallsPerRun();
    const retries = hunterMaxRetries();
    const month = today.slice(0, 7);
    const unfinished = await readUnfinishedRun();
    const priorAlarms: string[] = [];
    if (unfinished && unfinished.id !== token) {
      priorAlarms.push("A previous run started and never finished.");
      await clearRunStarted(unfinished.id);
    }
    await markRunStarted("always-on", token, startedAt);

    for (let pass = 0; pass < passes; pass += 1) {
      const callsAtPass = state.callsToday;
      const dropsAtPass = { ...funnel.drops };
      const stage: HunterPassStage = {
        pass: pass + 1,
        source: "none",
        queue: "",
        fallThrough: false,
        drawn: 0,
        verifyInput: 0,
        modelCalls: 0,
        verified: 0,
        fileInput: 0,
        filed: 0,
        drops: {},
        why: "",
      };
      let closed = false;
      const endPass = (why?: string) => {
        if (closed) return;
        closed = true;
        if (why) stage.why = stage.why || why;
        stage.modelCalls = Math.max(0, state.callsToday - callsAtPass);
        if (stage.verifyInput > 0 && stage.modelCalls === 0 && stage.filed === 0) {
          stage.why = stage.why || "no model call: no buyer name or title";
        }
        stage.drops = dropDelta(dropsAtPass, funnel.drops);
        passStages.push(stage);
      };
      const elapsed = runClock.elapsed();
      if (elapsed >= HUNTER_RUN_DEADLINE_MS) {
        timedOut = true;
        endPass("cap or stop: run deadline");
        break;
      }
      if (pass > 0 && elapsed >= HUNTER_PASS_BUDGET_MS) {
        endPass("cap or stop: pass budget");
        break;
      }
      const live = await loadHunterState();
      if (live.paused) {
        state = { ...state, paused: true };
        endPass("cap or stop: paused");
        break;
      }
      if (hunterStop(state, today)) {
        endPass("cap or stop: daily contact-ready cap");
        break;
      }
      const readyToday = contactReadyFiledToday(companies, today);
      if (readyToday >= hunterDailyFiledCap()) {
        endPass("cap or stop: daily contact-ready cap");
        break;
      }
      const spent = await readMonthSpend(redis, month);
      if (monthlyCapState(capSpend(spent)) === "stop") {
        stopReason = "spend";
        lastError = "Monthly dollar cap reached.";
        endPass("cap or stop: monthly dollar cap");
        break;
      }
      const explore = companySource() === "xai" && explorationTurn(cursor, hunterTrialShare());
      let query = "";
      let regionId = "canada";
      let sourceKind: HunterSource | undefined;
      let drafts: HunterDraft[] = [];
      let pendingFile: { orgId: string; domain: string }[] = [];
      if (companySource() === "campaign") {
        const batch = await prepareCampaignDrafts(redis, {
          today,
          known,
          excludedDomains,
          companies,
          timeLeft: () => runClock.clip(20_000),
          stageSearch: hooks?.stageSearch,
        });
        const drawn = batch.drafts.length;
        drafts = batch.drafts.filter((draft) => {
          if (!known.has(normalizeDomain(draft.domain))) return true;
          addDrop(funnel, "duplicate");
          return false;
        });
        stage.source = batch.source;
        stage.queue = batch.queue;
        stage.fallThrough = batch.fallThrough;
        stage.drawn = drawn;
        if (drawn === 0) stage.why = batch.emptyWhy || "queue is empty";
        else if (drafts.length === 0) stage.why = "verification was skipped: every candidate was already on the book";
        query = batch.query;
        regionId = batch.regionId;
        slotLabel = batch.note;
        pendingFile = batch.pendingFile;
        for (const [code, count] of Object.entries(batch.apolloFailures)) {
          campaignFailures[code] = (campaignFailures[code] ?? 0) + count;
        }
        if (batch.apolloFailureNote && !campaignFailureNotes.includes(batch.apolloFailureNote)) {
          campaignFailureNotes.push(batch.apolloFailureNote);
        }
        if (batch.alarm) campaignAlarms.push(batch.alarm);
        if (batch.note.startsWith("Apollo")) lastError = batch.note;
        if (drafts.length === 0 && batch.note.includes("Apollo")) {
          xaiFailed = false;
          endPass(stage.why || "queue is empty: no Apollo key");
          break;
        }
        passesRun += 1;
      } else {
        const slotIndex = chooseSlotIndex({
          cursor,
          slots: hunterSlots(),
          usage: slotUsage(companies),
          weights: slotWeights(companies),
          explore,
        });
        const picked = slotAt(slotIndex);
        query = huntQuery(picked.slot, explore);
        regionId = picked.slot.regionId;
        sourceKind = picked.slot.source;
        slotLabel = `${picked.slot.signalLabel} / ${picked.slot.regionLabel}${explore ? " / explore" : ""}`;
        const research = await searchWithRetries({
          system:
            "You research public web pages and return JSON. You never invent names, emails, dates, or companies. Every claim needs a source URL. This search is only for Unearth Self.",
          prompt: hunterPrompt(picked.slot, [...excludedDomains]),
          timeoutMs: 90_000,
          maxRetries: retries,
          beforeAttempt: async () => {
            if (runClock.out()) return { allowed: false, reason: "time" as const };
            const used = await countCall(redis, callCounterKey(today));
            state = { ...state, callsOn: today, callsToday: used };
            return { allowed: true };
          },
          timeoutForAttempt: () => runClock.clip(90_000),
        });
        if ("error" in research) {
          stage.source = "xai";
          const errorClass = modelErrorClass(research.error);
          if (research.timedOut) {
            timedOut = true;
            lastError = "Stopped for time.";
            endPass("verification was skipped: stopped for time");
            break;
          }
          lastError = research.error;
          xaiFailed = true;
          abandoned = Boolean(research.abandoned);
          endPass(`model call failed: ${errorClass}`);
          if (abandoned) break;
          continue;
        }
        passesRun += 1;
        cursor = advanceCursor(cursor);
        inputTokens += research.usage.inputTokens;
        outputTokens += research.usage.outputTokens;
        const noted = await noteModelSpend(redis, month, research.usage.dollars);
        if (research.usage.dollars == null) estimatedDollars += ticksToDollars(noted.estimatedTicks);
        else actualDollars += research.usage.dollars;
        const rows = selectHunterRows(research).map((draft) => ({ ...draft, sourceKind: picked.slot.source }));
        stage.source = "xai";
        stage.drawn = rows.length;
        drafts = rows.filter((draft) => {
          if (!known.has(normalizeDomain(draft.domain))) return true;
          addDrop(funnel, "duplicate");
          return false;
        });
        if (stage.drawn === 0) stage.why = "queue is empty";
        else if (drafts.length === 0) stage.why = "verification was skipped: every candidate was already on the book";
      }
      funnel.searched += 1;
      funnel.candidates += drafts.length;
      if (runClock.out()) {
        timedOut = true;
        endPass("verification was skipped: stopped for time");
        break;
      }
      const fetched = await readPages(urlsForDrafts(drafts), () => runClock.clip(6_000));
      const pages: Record<string, string> = {};
      for (const [url, page] of Object.entries(fetched)) pages[url] = page.text;
      const kept = drafts.filter((draft) => {
        const page = fetched[draft.sourceUrl] ?? { text: "", reason: "fetch-failed" as const };
        const reason = draftDropReason(draft, page.text, regionId, page.reason, sourceKind);
        if (!reason) return true;
        addDrop(funnel, reason);
        if (reason === "fetch-failed" || reason === "blocked" || reason === "timed-out") held.push(`${draft.org} (${reason})`);
        return false;
      });
      if (companySource() === "campaign") {
        for (const draft of kept) {
          const page = pages[draft.sourceUrl] ?? "";
          const seen = new Set(draft.profileSignals.map((hit) => hit.id));
          for (const hit of [...profileSignalsOnPage(page, draft.sourceUrl), ...keywordSignalsOnPage(draft.keywordTags ?? [], page, draft.sourceUrl)]) {
            if (seen.has(hit.id)) continue;
            seen.add(hit.id);
            draft.profileSignals.push(hit);
          }
          const hook = await noteOnPage(page, runClock.clip(8_000), async (usage) => {
            inputTokens += usage.inputTokens;
            outputTokens += usage.outputTokens;
            const noted = await noteModelSpend(redis, month, usage.dollars);
            if (usage.dollars == null) estimatedDollars += ticksToDollars(noted.estimatedTicks);
            else actualDollars += usage.dollars;
          });
          if (hook && page.includes(hook.text) && page.includes(hook.sourceDate)) {
            draft.hook = { text: hook.text, sourceUrl: draft.sourceUrl, sourceDate: hook.sourceDate, kind: hook.kind };
          }
        }
      }
      stage.verifyInput = kept.length;
      if (kept.length > 0) reachedVerification = true;
      else if (!stage.why) stage.why = "verification was skipped: every candidate was dropped before verification";
      const verified = verifyHunterDrafts(kept, pages, { regionId, today });
      stage.verified = verified.length;
      const ready: HunterCard[] = [];
      const mxYes = new Set<string>();
      const briefDerivation = await loadBriefDerivation(redis);
      for (const card of verified) {
        const stamped = { ...card, query: lineageQueryForCard(query, card, null, briefDerivation), exploration: explore };
        if (stamped.email) {
          if (runClock.out()) {
            timedOut = true;
            ready.push(stamped);
            break;
          }
          const mx = storedEmailMx(await checkEmailMx(stamped.email, lookupMx));
          if (mx === true) mxYes.add(normalizeDomain(stamped.domain));
          if (mx === false) {
            addDrop(funnel, "no-mx");
            ready.push({ ...stamped, email: "", emailSource: "" });
            continue;
          }
        }
        ready.push(stamped);
      }
      const limited = ready.slice(0, dailyFileRoom(readyToday));
      stage.fileInput = limited.length;
      if (verified.length > limited.length) stage.why = stage.why || "cap or stop: daily contact-ready cap";
      funnel.verified += limited.length;
      const judged = await attachBuyerJudgments(limited, () => runClock.clip(20_000), async () => {
        const used = await countCall(redis, callCounterKey(today));
        state = { ...state, callsOn: today, callsToday: used };
      }, async (usage) => {
        inputTokens += usage.inputTokens;
        outputTokens += usage.outputTokens;
        if (usage.dollars == null) return;
        actualDollars += usage.dollars;
      });
      const idsBeforeFile = new Set(companies.map((company) => company.id));
      const segmentMap = segmentMapFromRaw(await loadBriefDerivation(redis));
      const removed = await loadRemovedCards(redis);
      const filed = fileHunterCards(companies, applyHeadcountGate(judged), { today, dnc, pages, segmentMap, removed });
      companies = filed.companies.map((company) => {
        const stamped = stampCard(company, limited, pages, today);
        return mxYes.has(company.domain) ? { ...stamped, emailMx: true } : stamped;
      });
      for (const company of companies) {
        if (!idsBeforeFile.has(company.id)) filedThisRun.add(company.id);
      }
      for (const [reason, count] of Object.entries(filed.drops)) {
        for (let n = 0; n < count; n += 1) addDrop(funnel, reason as DropReason);
      }
      funnel.filed += filed.filed;
      stage.filed = filed.filed;
      for (const card of limited) known.add(normalizeDomain(card.domain));
      const gain = countContactReadyGain(loaded.book.companies, companies);
      state = { ...state, cursor, filedOn: today, filedToday: counts.filedToday + gain, lockedUntil: 0 };
      const inMemoryDomains = new Set(companies.map((company) => normalizeDomain(company.domain)));
      const rejectedDomains = rejectedDomainsForFiling(pendingFile, inMemoryDomains, new Set(filed.collisionDomains));
      const filedPersisted = await persistCompanies(loaded.book.companies, companies, expiredIds);
      consentStampsSkipped += filedPersisted.consentStampsSkipped ?? 0;
      companies = filedPersisted;
      const storedDomains = new Set(companies.map((company) => normalizeDomain(company.domain)));
      for (const row of pendingFile) {
        if (row.domain && !storedDomains.has(row.domain)) known.delete(row.domain);
      }
      await confirmCampaignAfterPersist(redis, today, pendingFile, storedDomains, rejectedDomains, requeueTally);
      state = await keepRunFlags(state);
      await saveHunterState(state);
      endPass();
    }

    let apollo = timedOut
      ? { companies, searches: 0, reveals: 0, verifiedEmails: 0, apolloNoPerson: 0, notBuyer: 0, failures: { timeout: 1 }, note: "Stopped for time.", failed: false, timedOut: true, buyerCalls: 0, buyerDollars: 0 }
      : await enrichUnderApolloCap({
          companies,
          domains: companies.filter((company) => company.filedOn === today && !countryHoldReason(company)).map((company) => company.domain),
          today,
          limit: hunterUsesPeopleSearch() ? hunterRevealCapCeiling() : 18,
          timeLeft: () => runClock.clip(20_000),
          peopleFirst: hunterUsesPeopleSearch(),
        });
    if (campaignFailureNotes.length > 0 || Object.keys(campaignFailures).length > 0) {
      apollo = {
        ...apollo,
        failed: true,
        failures: mergeFailureCounts(apollo.failures, campaignFailures),
        note: [apollo.note, ...campaignFailureNotes].filter(Boolean).join(" "),
      };
    }
    if (apollo.timedOut) timedOut = true;
    companies = apollo.companies.map((company) => refreshHunterScore(company, today));
    const hadEmail = new Set(loaded.book.companies.filter((company) => company.email.trim()).map((company) => company.domain));
    funnel.contactFound = companies.filter(
      (company) => company.filedOn === today && company.email.trim() && !hadEmail.has(company.domain),
    ).length;
    if (apollo.reveals > 0) {
      await redis.incrby(apolloCreditKey(month), apollo.reveals);
      await redis.incrby(apolloCreditKey(today), apollo.reveals);
      await redis.incrby(apolloCycleCreditKey(cycleBounds(today, hunterCycleResetDay()).start), apollo.reveals);
    }
    actualDollars += apollo.buyerDollars;
    const contactReady = countContactReadyGain(loaded.book.companies, companies);
    const settledPersisted = await persistCompanies(loaded.book.companies, companies, expiredIds);
    consentStampsSkipped += settledPersisted.consentStampsSkipped ?? 0;
    companies = settledPersisted;
    const cards = companies
      .filter((company) => filedThisRun.has(company.id))
      .map((company) => ({ id: company.id, domain: company.domain }));
    funnel.filed = cards.length;
    const settled = applyHunterWork(
      { ...state, callsOn: today, callsToday: callsUsed, filedOn: today, filedToday: counts.filedToday },
      today,
      { calls: Math.max(0, state.callsToday - callsUsed) + apollo.buyerCalls, contactReady },
    );
    const history = await readHunterRuns(400);
    const hour = edmontonClock(now).hour;
    const previous: number[] = [];
    for (let offset = 1; offset <= 7; offset += 1) {
      const day = addDays(today, -offset);
      const value = filedThroughHour(history, day, hour, (at) => edmontonClock(new Date(at)));
      if (value != null) previous.push(value);
    }
    const todaySoFar = (filedThroughHour(history, today, hour, (at) => edmontonClock(new Date(at))) ?? 0) + funnel.filed;
    const cycleNow = cycleBounds(today, hunterCycleResetDay());
    const cycleUsed = cycleCreditsUsed(Number(await redis.get<string | number>(apolloCycleCreditKey(cycleNow.start))) || 0, cycleNow.start);
    const cycleAllowance = hunterCycleAllowance();
    const revealCapNow = dailyRevealCap(
      revealCapArgs(today, hunterUsesPeopleSearch(), Math.max(0, cycleAllowance - cycleUsed)),
    );
    const peopleSearchCalls = apolloSpendTally.peopleSearchCalls + apollo.searches;
    const creditsThisRun = apolloCreditsForRun({
      peopleSearchCalls,
      companySearchPages: apolloSpendTally.companySearchPages,
      organizationEnrichments: apolloSpendTally.organizationEnrichments,
      reveals: apollo.reveals,
    });
    try {
      console.info(
        JSON.stringify({
          hunter: "apollo-credit-check",
          credits: creditsThisRun,
          reveals: apollo.reveals,
          peopleSearchCalls,
          companySearchPages: apolloSpendTally.companySearchPages,
          organizationEnrichments: apolloSpendTally.organizationEnrichments,
        }),
      );
    } catch {
      // A broken log must not stop the run.
    }
    const alarms: string[] = [...priorAlarms, ...campaignAlarms];
    alarms.push(
      ...cycleCreditAlarms({
        used: cycleUsed,
        dailyCap: cycleHardStop(cycleUsed, cycleAllowance) ? 0 : revealCapNow,
        daysLeft: cycleNow.daysLeft,
        allowance: cycleAllowance,
      }),
    );
    if (cycleHardStop(cycleUsed, cycleAllowance)) {
      alarms.push(`Apollo cycle allowance of ${cycleAllowance} is reached. Reveals are stopped.`);
    }
    const quietStop = stopReason !== "" && funnel.searched === 0;
    if (xaiFailed) alarms.push("xAI search failed.");
    if (apollo.failed) alarms.push("Apollo request failed.");
    if (timedOut) alarms.push("Stopped early for time.");
    if (funnel.verified > 0 && funnel.filed === 0) alarms.push("Verified cards were not filed.");
    if (zeroCandidateAlarm(funnel.candidates, abandoned || quietStop || xaiFailed || timedOut)) alarms.push("Zero candidates this run.");
    if (belowMedianAlarm(todaySoFar, previous)) {
      alarms.push("Filed cards are under half the 7-day median at this time of day.");
    }
    const audibleExpired = expired.companies.filter(
      (company, index) =>
        company.review === "expired-unreviewed" &&
        !company.archivedOn &&
        loaded.book.companies[index]?.review !== "expired-unreviewed",
    ).length;
    if (audibleExpired > 0) alarms.push(`${audibleExpired} cards expired unreviewed.`);
    if (stopReason === "spend") alarms.push("Monthly dollar cap reached. Calling resumes next month.");
    const note = [
      slotLabel,
      `Contact-ready cards today ${settled.filedToday} of ${HUNTER_CARD_CEILING}.`,
      held.length ? `Held unverified: ${held.slice(0, 8).join(", ")}.` : "",
      apolloLogNote(apollo.failures, apollo.note),
      consentStampsSkipped > 0 ? `Hunter consent stamps skipped: ${consentStampsSkipped}.` : "",
      lastError,
    ]
      .filter(Boolean)
      .join(" ");
    await saveHunterState(await keepRunFlags({
      ...settled,
      cursor,
      lockedUntil: 0,
      lastRunAt: now.toISOString(),
      lastRunResult: note,
      apolloOn: today,
      apolloReveals: revealsOn(state, today) + apollo.reveals,
      reviewEpoch: state.reviewEpoch,
    }));
    const delivery = await publishAlarms(redis, alarms, now.toISOString(), "always-on", () => runClock.clipWall(8_000));
    if (delivery.failed) alarms.push("Alarm post failed.");
    const modelCalls = Math.max(0, state.callsToday - callsUsed) + apollo.buyerCalls;
    const outcome = timedOut
      ? "stopped-time"
      : abandoned || xaiFailed
        ? "error"
        : stopReason === "spend"
          ? "capped-spend"
          : "fired";
    try {
      console.info(JSON.stringify({ hunter: "requeued", count: requeueTally.count }));
    } catch {
      // A broken log must not stop the run.
    }
    await rememberRun({
      run: "always-on",
      outcome,
      modelCalls,
      candidates: funnel.candidates,
      cardsFiled: funnel.filed,
      contactReady,
      apolloSearches: apollo.searches,
      apolloReveals: apollo.reveals,
      error: runNote([lastError, alarms.join(" ")].filter(Boolean).join(" ")),
      model: HUNTER_MODEL_ID,
      alarms,
      inputTokens,
      outputTokens,
      dollars: actualDollars > 0 ? actualDollars : null,
      estimatedDollars,
      funnel,
    });
    logHunterRunLine({
      runId: token,
      run: "always-on",
      startedAt,
      endedAt: new Date().toISOString(),
      passes: passesRun,
      calls: modelCalls,
      funnel,
      cardsFiled: funnel.filed,
      contactReadyToday: settled.filedToday,
      spendActual: actualDollars,
      spendEstimated: estimatedDollars,
      alarms,
      outcome,
      cards,
      apollo: {
        searches: apollo.searches,
        reveals: apollo.reveals,
        verifiedEmails: apollo.verifiedEmails,
        contactReady,
        failures: apollo.failures,
        note: apollo.note,
        failed: apollo.failed,
      },
      stages: {
        passes: passStages,
        reachedVerification,
        why: reachedVerification ? "" : passStages.map((item) => item.why).find(Boolean) || "verification was skipped",
      } satisfies HunterRunStages,
    });
    if (hooks?.hunterGates) {
      hooks.hunterGates.filed = funnel.filed;
      hooks.hunterGates.apolloSearched = apollo.searches;
      hooks.hunterGates.apolloNoPerson = apollo.apolloNoPerson;
      hooks.hunterGates.notBuyer = apollo.notBuyer;
      hooks.hunterGates.revealed = apollo.reveals;
      hooks.hunterGates.verifiedEmail = apollo.verifiedEmails;
      hooks.hunterGates.contactReady = contactReady;
    }
    if (abandoned && lastError) return { ok: false, error: lastError };
    return {
      ok: true,
      filed: funnel.filed,
      contactReady,
      updated: 0,
      callsToday: settled.callsToday,
      filedToday: settled.filedToday,
      slot: slotLabel,
      consentStampsSkipped,
    };
  } catch (error) {
    const message = publicFailure(error);
    const settled = applyHunterWork(
      { ...state, callsOn: today, callsToday: callsUsed, filedToday: counts.filedToday, filedOn: today },
      today,
      { calls: Math.max(0, state.callsToday - callsUsed), contactReady: 0 },
    );
    await saveHunterState(await keepRunFlags({
      ...settled,
      lockedUntil: 0,
      lastRunAt: now.toISOString(),
      lastRunResult: message,
      reviewEpoch: state.reviewEpoch,
    }));
    const crashAlarms = ["Hunter run crashed."];
    await publishAlarms(redis, crashAlarms, now.toISOString(), "always-on");
    await rememberRun({ ...blank, outcome: "error", modelCalls: Math.max(0, state.callsToday - callsUsed), error: runNote(message), alarms: crashAlarms });
    try {
      console.info(JSON.stringify({ hunter: "requeued", count: requeueTally.count }));
    } catch {
      // A broken log must not stop the run.
    }
    logHunterRunLine({
      runId: token,
      run: "always-on",
      startedAt: now.toISOString(),
      endedAt: new Date().toISOString(),
      passes: 0,
      calls: Math.max(0, state.callsToday - callsUsed),
      funnel: null,
      cardsFiled: 0,
      contactReadyToday: settled.filedToday,
      spendActual: 0,
      spendEstimated: 0,
      alarms: crashAlarms,
      outcome: "error",
      stages: {
        passes: passStages,
        reachedVerification,
        why: reachedVerification ? "" : passStages.map((item) => item.why).find(Boolean) || "verification was skipped",
      },
    });
    return { ok: false, error: message };
  } finally {
    await clearRunStarted(token);
    await releaseHunterLock(redis, token);
  }
}

function judgmentCountry(card: HunterCard) {
  return statedCountry({
    place: card.place,
    city: card.city,
    state: card.apolloState,
    country: card.apolloCountry,
    apolloCountry: card.apolloCountry,
    apolloState: card.apolloState,
  });
}

export function judgmentInput(card: HunterCard): BuyerJudgmentInput {
  const pageText = card.profileHits
    .map((hit) => (hit.snippet === "Apollo" ? "" : readableWebSnippet(hit.snippet ?? "")))
    .filter(Boolean)
    .join(" ")
    .slice(0, 500);
  return buyerCheckInput({
    org: card.org,
    domain: card.domain,
    place: card.place,
    city: card.city,
    country: judgmentCountry(card),
    industry: card.industry,
    apolloIndustry: card.apolloIndustry,
    apolloHeadcount: card.apolloHeadcount,
    sizeBand: card.sizeBand,
    keywords: card.apolloKeywords,
    signals: [...card.profileHits.map((hit) => hit.label), ...card.signals.map((signal) => signal.kind)].filter(Boolean).join(", "),
    role: card.buyerTitle,
    pageText,
  });
}

/** Judge a named contact before filing. A card with no name and no title stays a research card. */
async function attachBuyerJudgments(
  cards: HunterCard[],
  timeoutFor: () => number,
  onCall: () => Promise<void>,
  noteUsage: (usage: { inputTokens: number; outputTokens: number; dollars: number | null }) => Promise<void>,
): Promise<HunterCard[]> {
  const next: HunterCard[] = [];
  for (const card of cards) {
    if (!card.buyerName.trim() && !card.buyerTitle.trim()) {
      next.push(card);
      continue;
    }
    const timeoutMs = timeoutFor();
    if (timeoutMs < 1_000) {
      next.push({ ...card, buyerJudgment: "unavailable" });
      continue;
    }
    await onCall();
    const result = await judgeBuyerFit(judgmentInput(card), { timeoutMs });
    await noteUsage(result.usage);
    next.push(
      result.ok
        ? { ...card, buyerJudgment: result.judgment, ...(result.fit ? { fitRating: result.fit } : {}) }
        : { ...card, buyerJudgment: "unavailable" },
    );
  }
  return next;
}

function publicFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "Hunter batch failed";
  const cleaned = message.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 180) || "Hunter batch failed";
}

export function stampCard(company: Company, ready: HunterCard[], pages: Record<string, string>, today: string): Company {
  const card = ready.find((row) => normalizeDomain(row.domain) === company.domain && company.filedOn === today);
  if (!card || company.casl || company.contactSource === "Apollo" || company.emailSource === "Apollo") return company;
  const page = pages[card.emailSource] || pages[card.sourceUrl] || "";
  const basis = caslBasis(page, card.email, card.buyerTitle, card.emailSource || card.sourceUrl);
  const held = clearEmailWhenUnsolicited(company, page);
  const snippet = quoteSnippet(page, card.org) || readableWebSnippet(company.facts?.[0]?.snippet ?? "");
  return {
    ...held,
    emailMx: company.emailMx,
    caslStatus: basis ? "recorded" : company.caslStatus,
    casl: basis
      ? {
          publishedOn: basis.publishedOn,
          roleFit: company.buyerJudgment ? isClearBuyer(company.buyerJudgment) : basis.roleFit,
          noUnsolicitedNotice: basis.noUnsolicitedNotice,
        }
      : company.casl,
    facts: company.facts?.length
      ? company.facts
      : snippet
        ? [{ sourceUrl: card.emailSource || card.sourceUrl, fetchedOn: today, snippet }]
        : company.facts,
  };
}

function filedOnDay(runs: { at: string; cardsFiled: number }[], today: string) {
  let total = 0;
  let seen = false;
  for (const run of runs) {
    const day = edmontonToday(new Date(run.at));
    if (day !== today) continue;
    seen = true;
    total += run.cardsFiled;
  }
  return seen ? total : null;
}

function filedOnPreviousDays(runs: { at: string; cardsFiled: number }[], today: string) {
  const totals = new Map<string, number>();
  for (const run of runs) {
    const day = edmontonToday(new Date(run.at));
    totals.set(day, (totals.get(day) ?? 0) + run.cardsFiled);
  }
  const previous: number[] = [];
  for (let offset = 1; offset <= 7; offset += 1) {
    const day = addDays(today, -offset);
    if (totals.has(day)) previous.push(totals.get(day) ?? 0);
  }
  return previous;
}

/** Shared by both runs. A stop here means no model call. */
export async function holdHunterForDay(): Promise<
  | { ok: true; proceed: true }
  | { ok: true; proceed: false; skipped: "paused" | "cards" | "killed" }
  | { ok: false; error: string }
> {
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "Redis is not configured" };
  if (hunterKilled()) return { ok: true, proceed: false, skipped: "killed" };
  const today = edmontonToday();
  let state = await loadHunterState();
  if (state.paused) {
    state = { ...state, lastRunAt: new Date().toISOString(), lastRunResult: "Paused. No search." };
    await saveHunterState(state);
    return { ok: true, proceed: false, skipped: "paused" };
  }
  const stop = hunterStop(state, today);
  if (!stop) return { ok: true, proceed: true };
  state = {
    ...state,
    lastRunAt: new Date().toISOString(),
    lastRunResult: dayStopCopy(),
  };
  await saveHunterState(state);
  return { ok: true, proceed: false, skipped: stop };
}

/** Nightly only. Working hours do not apply. The kill switch does. */
export async function gateNightly(now = new Date()): Promise<
  | { ok: true; proceed: true }
  | { ok: true; proceed: false; skipped: "paused" | "cards" | "killed" | "not-4am" | "already-swept" }
  | { ok: false; error: string }
> {
  if (hunterKilled()) return { ok: true, proceed: false, skipped: "killed" };
  const state = await loadHunterState();
  const skip = nightlySkip(now, state.nightlyOn);
  if (skip) return { ok: true, proceed: false, skipped: skip };
  return holdHunterForDay();
}

export async function markNightlySwept(date: string) {
  const state = await loadHunterState();
  await saveHunterState({ ...state, nightlyOn: date });
}

/** Count contact-ready cards. Model calls are counted by the atomic counter, not here. */
export async function recordHunterEffort(input: { calls: number; contactReady: number; note: string }) {
  const redis = (await getRedisClient()) as HunterRedis | null;
  if (!redis) return;
  const today = edmontonToday();
  const state = await loadHunterState();
  const usedRaw = await redis.get<string>(callCounterKey(today));
  const base = countsForToday(state, today);
  const used = usedRaw == null || usedRaw === "" ? base.callsToday + Math.max(0, input.calls) : Number(usedRaw);
  const settled = applyHunterWork(
    { ...state, callsOn: today, callsToday: Number.isFinite(used) ? used : base.callsToday },
    today,
    { calls: 0, contactReady: input.contactReady },
  );
  await saveHunterState({
    ...settled,
    callsOn: today,
    callsToday: Number.isFinite(used) ? used : settled.callsToday,
    lastRunAt: new Date().toISOString(),
    lastRunResult: input.note,
  });
}

/** Expired-unreviewed cards a person archived do not keep the alarm ringing. A card still waiting on Coco is not expired backlog. */
export function expiredUnreviewedAlarmCount(
  companies: readonly { review?: string; archivedOn?: string; cocoDraft?: string }[],
) {
  return companies.filter((company) => {
    if (company.review !== "expired-unreviewed" || company.archivedOn) return false;
    if (company.cocoDraft === "pending" || company.cocoDraft === "drafted") return false;
    return true;
  }).length;
}

async function cycleAlarmText(
  redis: { get<T>(key: string): Promise<T | null> } | null,
  today: string,
) {
  const allowance = hunterCycleAllowance();
  const resetDay = hunterCycleResetDay();
  const bounds = cycleBounds(today, resetDay);
  const used = cycleCreditsUsed(redis ? Number(await redis.get<string | number>(apolloCycleCreditKey(bounds.start))) || 0 : 0, bounds.start);
  const cap = cycleHardStop(used, allowance)
    ? 0
    : dailyRevealCap(revealCapArgs(today, hunterUsesPeopleSearch(), Math.max(0, allowance - used)));
  const lines = cycleCreditAlarms({ used, dailyCap: cap, daysLeft: bounds.daysLeft, allowance });
  if (cycleHardStop(used, allowance)) lines.push(`Apollo cycle allowance of ${allowance} is reached. Reveals are stopped.`);
  return lines.join(" ");
}

export async function readHunterDesk(today = edmontonToday(), now = new Date()) {
  const redis = (await getRedisClient()) as HunterRedis | null;
  const state = redis ? parseHunterState(await redis.get<unknown>(HUNTER_KEY)) : freshHunterState();
  const counts = countsForToday(state, today);
  const loggedRuns = redis ? await readHunterRuns(HUNTER_DAY_RUN_WINDOW) : [];
  const recentRuns = loggedRuns.slice(0, 20);
  const book = redis ? await loadBook() : null;
  const companies = book?.book.companies ?? [];
  const month = today.slice(0, 7);
  const spend = redis ? await readMonthSpend(redis, month) : { actual: 0, estimated: 0 };
  const spent = capSpend(spend);
  const cap = monthlyCapState(spent);
  const lastLine = recentRuns[0]?.at || state.lastRunAt;
  const beat = heartbeatLate(lastLine, now, withinWorkingHours(now));
  const stored = redis?.lrange ? await redis.lrange(HUNTER_ALARM_KEY, 0, 400) : [];
  const recentAlarms = alarmsWithin(
    stored.flatMap((row) => {
      try {
        const item = (typeof row === "string" ? JSON.parse(row) : row) as { at?: string; text?: string; run?: string };
        if (!item?.text || !item.at) return [];
        return [{ at: item.at, text: item.text, run: item.run ?? "" }];
      } catch {
        return [];
      }
    }),
    now,
  );
  const alarms = recentAlarms.map((item) => item.text);
  if (beat.late) alarms.push("Heartbeat is late.");
  const expired = expiredUnreviewedAlarmCount(companies);
  if (expired > 0) alarms.push(`${expired} cards expired unreviewed.`);
  const cocoWakeFailures = await readCocoWakeFailures();
  const cocoWebhook = cocoWebhookEnv();
  const bookCardsToday = companies.filter((company) => company.filedOn === today || company.scoutBatch === today).length;
  const contactReadyToday = counts.filedToday;
  const newCardsFiled = newCardsFiledOnDay(loggedRuns, today);
  const campaign = redis ? await readCampaign(redis, today) : buildDefaultCampaign(today);
  const creditRaw = redis ? await redis.get<string | number>(apolloCreditKey(month)) : 0;
  const apolloCreditsMonth = Number(creditRaw) || 0;
  const dailyKey = apolloCreditKey(today);
  const dailyRaw = redis ? await redis.get<string | number>(dailyKey) : 0;
  return {
    storage: redis ? ("redis" as const) : ("browser" as const),
    paused: state.paused,
    killed: hunterKilled(),
    lastRunAt: state.lastRunAt,
    lastRunResult: state.lastRunResult,
    filedToday: contactReadyToday,
    contactReadyToday,
    newCardsFiled,
    cardsFiledToday: bookCardsToday,
    fileCap: hunterDailyFiledCap(),
    cardTarget: HUNTER_CARD_CEILING,
    callsToday: counts.callsToday,
    apolloRevealsToday: revealsOn(state, today),
    apolloCreditCap: apolloCreditCap(),
    recentRuns,
    today,
    heartbeatLate: beat.late,
    heartbeatAt: lastLine,
    monthlyCap: monthlyCapLabel(cap),
    bookedThisMonth: bookedThisMonth(companies, month),
    methods: methodStats(companies, spend.actual > 0 ? spend.actual : null),
    spendEstimated: spend.estimated,
    methodRegistry: findingMethods(),
    bookingLink: BOOKING_LINK_HOOK,
    alarms,
    funnel: recentRuns[0]?.funnel ?? null,
    model: HUNTER_MODEL_ID,
    companySource: companySource(),
    campaign: {
      segment: signedSegment(campaign).label,
      segmentId: campaign.segmentId,
      segmentSource: campaign.segmentSource === "hunter" ? "Hunter's choice" : "Build",
      suggestionId: campaign.suggestionId,
      suggestion: segmentById(campaign.suggestionId).label,
      suggestionReason: campaign.suggestionReason,
      needsSignOff: false,
      planNote: campaign.planNote,
      split: `${campaign.split.canada}/${campaign.split.us}`,
      splitReason: campaign.splitReason,
      weightNote: campaign.weightNote,
      canadaSize: campaign.canadaSize,
      usSize: campaign.usSize,
    },
    apolloCreditsMonth,
    apolloCreditsToday: Number(dailyRaw) || 0,
    apolloCreditAlarm: await cycleAlarmText(redis, today),
    cocoWakeFailures,
    cocoWebhookReady: cocoWebhook.ready,
  };
}

export async function signHunterCampaign(today = edmontonToday()) {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const state = await readCampaign(redis, today);
  await saveCampaign(redis, signOffSuggestion(state, today));
  return readHunterDesk(today);
}

export async function writeHunterPaused(paused: boolean) {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const state = parseHunterState(await redis.get<unknown>(HUNTER_KEY));
  const next = { ...state, paused };
  await redis.set(HUNTER_KEY, next);
  return readHunterDesk();
}
