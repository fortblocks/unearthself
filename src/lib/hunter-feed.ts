/**
 * Nightly feed to Archer.
 * Unresearched contact-ready cards go first. Review stays unreviewed and fedOn marks the night.
 * The held backlog follows, Canada then the United States, newest capture date first.
 * A blank or unknown country stays off the feed. A .ca domain is not a country.
 * Card rule 7 (clearEmailWhenUnsolicited) is not used here and is not changed.
 */

import { apolloEmailIsVerified, apolloEmployerMatches, APOLLO_STALE } from "./apollo.ts";
import { applyCountryHold, companyCountry } from "../data/hunter-profile.ts";
import { assignEnrichment, isContactReady } from "./hunter-cap.ts";
import { HUNTER_REVEAL_STALE_DAYS_DEFAULT } from "./hunter-config.ts";
import { isSourcedFact } from "./coco-letter.ts";
import { daysBetween, type Company } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";

export type ApolloOrgRow = {
  id?: string;
  domain?: string;
  country?: string;
};

/** Provenance for a country filled from the US search queue. Not an Apollo country. */
export const SEARCH_QUEUE_US_SOURCE = "search-queue-us" as const;

export type CountryFill = {
  cardId: string;
  domain: string;
  old: string;
  new: string;
  source: "apollo-row" | typeof SEARCH_QUEUE_US_SOURCE;
  date: string;
};

export type FeedBucket = {
  total: number;
  canada: number;
  unitedStates: number;
  blank: number;
};

export type FeedShortfall = {
  total: number;
  canada: number;
  unitedStates: number;
};

export type FeedCard = {
  id: string;
  domain: string;
  country: "Canada" | "United States";
  segment: string;
  capturedOn: string;
  source: string;
};

export type FeedView = {
  held: FeedBucket;
  fedTonight: FeedBucket;
  shortfall: FeedShortfall;
  eligible: Company[];
};

const NAMED_COUNTRY = {
  canada: "Canada",
  "united states": "United States",
  "united states of america": "United States",
} as const;

function emptyBucket(): FeedBucket {
  return { total: 0, canada: 0, unitedStates: 0, blank: 0 };
}

function domainKey(value: string | undefined) {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
}

/** Organisation country text only. A domain, including .ca, is never a country. */
export function sourcedOrgCountry(value: string | undefined): "Canada" | "United States" | "" {
  const named = NAMED_COUNTRY[(value ?? "").trim().toLowerCase() as keyof typeof NAMED_COUNTRY];
  return named ?? "";
}

export function feedCountry(company: Company): "Canada" | "United States" | "" {
  const tagged = company.segmentTags?.country?.trim() ?? "";
  if (tagged === "Canada" || tagged === "United States") return tagged;
  const fromPlace = companyCountry(company);
  if (fromPlace === "Canada" || fromPlace === "United States") return fromPlace;
  return "";
}

function rowMatches(company: Company, row: ApolloOrgRow) {
  const id = (row.id ?? "").trim();
  const domain = domainKey(row.domain);
  const cardDomain = domainKey(company.domain);
  const orgId = (company.apolloOrgId ?? "").trim();
  const idMatch = Boolean(id) && (id === company.id || (orgId !== "" && id === orgId));
  const domainMatch = Boolean(domain) && Boolean(cardDomain) && domain === cardDomain;
  return idMatch || domainMatch;
}

/**
 * The US people-search queue. Blank cards keep the queue that found them.
 * The queue is the `queue:us` token in lineage.query. Canada is `queue:canada`.
 * Alberta's three cities are `queue:cities`. hunterRegion is the draw region, not the queue.
 */
function fromUsSearchQueue(company: Company): boolean {
  if (company.lineage?.method !== "apollo-campaign") return false;
  return /(?:^|\|)queue:us(?:\||$)/.test(company.lineage.query ?? "");
}

function applyNamedCountry(
  company: Company,
  next: "Canada" | "United States",
  source: CountryFill["source"],
  today: string,
  writeApolloCountry: boolean,
): { company: Company; fill: CountryFill } {
  const place = (company.place ?? "").trim();
  const placeNext = place ? `${place}, ${next}` : next;
  const tags = company.segmentTags
    ? { ...company.segmentTags, country: next }
    : { segment: "unassigned", titleClass: "", sizeBand: "", country: next, fitBand: "" };
  const filled = applyCountryHold({
    ...company,
    place: placeNext,
    segmentTags: tags,
    ...(writeApolloCountry
      ? { apolloCountry: company.apolloCountry?.trim() ? company.apolloCountry : next }
      : {}),
  });
  return {
    company: filled,
    fill: {
      cardId: company.id,
      domain: company.domain,
      old: "",
      new: next,
      source,
      date: today,
    },
  };
}

/**
 * Fills a blank country from a stored Apollo organisation row.
 * The card's own apolloCountry is that row. Extra rows match on id or domain,
 * because some Apollo ids lost precision. Nothing is inferred from the domain.
 * When usSearchQueue is set and no row names a country, a card from the US search
 * queue is filled as the United States with source search-queue-us. apolloCountry
 * stays as stored, including blank. Canada and Alberta queues are left blank.
 * An existing Canada or United States country is not overwritten.
 * The nightly held feed does not set usSearchQueue.
 */
export function fillCountryFromApollo(
  company: Company,
  today: string,
  extraRows: readonly ApolloOrgRow[] = [],
  options?: { usSearchQueue?: boolean },
): { company: Company; fill: CountryFill | null } {
  // A printed place already decides. Apollo's country still fills a blank place, even though
  // companyCountry can read that country before the place string is rewritten.
  const tagged = company.segmentTags?.country?.trim() ?? "";
  if (tagged === "Canada" || tagged === "United States") return { company, fill: null };
  const printed = companyCountry({ place: company.place, city: company.city });
  if (printed === "Canada" || printed === "United States" || printed === "other") return { company, fill: null };
  const rows: ApolloOrgRow[] = [
    { id: company.apolloOrgId || company.id, domain: company.domain, country: company.apolloCountry },
    ...extraRows,
  ];
  let next: "Canada" | "United States" | "" = "";
  for (const row of rows) {
    if (!rowMatches(company, row)) continue;
    const country = sourcedOrgCountry(row.country);
    if (country) {
      next = country;
      break;
    }
  }
  if (!next) {
    if (!options?.usSearchQueue || !fromUsSearchQueue(company)) return { company, fill: null };
    return applyNamedCountry(company, "United States", SEARCH_QUEUE_US_SOURCE, today, false);
  }
  return applyNamedCountry(company, next, "apollo-row", today, true);
}

function revealAge(company: Company, today: string) {
  const revealed = (company.revealOn ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(revealed)) return null;
  return daysBetween(today, revealed);
}

/**
 * A reveal older than the stale window must still have a verified email
 * and an employer that matches the stored Apollo organisation.
 * The employer check uses the organisation stored on the card. A Stale flag is a failed match.
 */
export function staleRevealStillValid(company: Company, today: string, staleDays = HUNTER_REVEAL_STALE_DAYS_DEFAULT) {
  const age = revealAge(company, today);
  if (age == null || age <= staleDays) return true;
  const emailOk = Boolean(company.email?.includes("@")) && apolloEmailIsVerified(company.apolloEmailStatus ?? "");
  const employerOk =
    !company.cardFlags?.includes(APOLLO_STALE) &&
    apolloEmployerMatches(
      { org: company.org, domain: company.domain },
      { organizationName: company.org, organizationDomain: company.domain },
    );
  return emailOk && employerOk;
}

function addBucket(bucket: FeedBucket, country: "Canada" | "United States" | "") {
  bucket.total += 1;
  if (country === "Canada") bucket.canada += 1;
  else if (country === "United States") bucket.unitedStates += 1;
  else bucket.blank += 1;
}

function byNewest(a: Company, b: Company) {
  const ad = a.capturedOn || a.filedOn || "";
  const bd = b.capturedOn || b.filedOn || "";
  if (ad !== bd) return ad < bd ? 1 : -1;
  return a.id < b.id ? 1 : -1;
}

function canFeed(company: Company, today: string, staleDays: number) {
  if (isTestCard(company) || company.review !== "held") return false;
  const country = feedCountry(company);
  if (country !== "Canada" && country !== "United States") return false;
  return staleRevealStillValid(company, today, staleDays);
}

/**
 * A contact-ready card that still has no sourced fact for Coco.
 * Held cards stay on the held backlog. Research, skipped, and expired cards are not picked again.
 * fedOn keeps the same card off the rest of tonight's runs. Review stays unreviewed so predraft can still draft it.
 */
function awaitingResearch(company: Company, today: string, staleDays: number) {
  if (isTestCard(company)) return false;
  if (company.review === "held" || company.review === "research" || company.review === "skipped" || company.review === "expired-unreviewed") {
    return false;
  }
  if (company.fedOn === today) return false;
  if (!isContactReady(company) || isSourcedFact(company)) return false;
  const country = feedCountry(company);
  if (country !== "Canada" && country !== "United States") return false;
  return staleRevealStillValid(company, today, staleDays);
}

/**
 * Held backlog, cards already fed tonight, and the gap against the nightly total.
 * Canada has no separate quota: every Canadian card is taken first.
 * The gap is what the United States fill could not supply, so it is reported on unitedStates.
 */
export function describeFeed(companies: readonly Company[], today: string, nightly: number, staleDays = HUNTER_REVEAL_STALE_DAYS_DEFAULT): FeedView {
  const held = emptyBucket();
  const fedTonight = emptyBucket();
  const eligible: Company[] = [];
  for (const company of companies) {
    if (isTestCard(company)) continue;
    if (company.fedOn === today) addBucket(fedTonight, feedCountry(company));
    if (company.review === "held") addBucket(held, feedCountry(company));
    if (canFeed(company, today, staleDays)) eligible.push(company);
  }
  const canada = eligible.filter((company) => feedCountry(company) === "Canada").sort(byNewest);
  const unitedStates = eligible.filter((company) => feedCountry(company) === "United States").sort(byNewest);
  const ordered = [...canada, ...unitedStates];
  const supply = fedTonight.canada + fedTonight.unitedStates + ordered.length;
  const gap = Math.max(0, nightly - Math.min(nightly, supply));
  return {
    held,
    fedTonight,
    shortfall: { total: gap, canada: 0, unitedStates: gap },
    eligible: ordered,
  };
}

function markFed(company: Company, today: string): Company {
  return {
    ...company,
    review: "research",
    fedOn: today,
    capturedOn: company.capturedOn || company.filedOn || today,
  };
}

function markResearchFed(company: Company, today: string): Company {
  return { ...company, fedOn: today };
}

export function planArcherFeed(input: {
  companies: Company[];
  today: string;
  nightly: number;
  perRun: number;
  staleDays?: number;
  rowsById?: ReadonlyMap<string, readonly ApolloOrgRow[]>;
}) {
  const staleDays = input.staleDays ?? HUNTER_REVEAL_STALE_DAYS_DEFAULT;
  const fills: CountryFill[] = [];
  const filled = input.companies.map((company) => {
    if (isTestCard(company) || company.review !== "held") return company;
    const result = fillCountryFromApollo(company, input.today, input.rowsById?.get(company.id) ?? []);
    if (result.fill) fills.push(result.fill);
    return result.company;
  });
  const before = describeFeed(filled, input.today, input.nightly, staleDays);
  const room = Math.max(0, input.nightly - before.fedTonight.total);
  const take = Math.max(0, Math.min(input.perRun, room));
  const research = filled.filter((company) => awaitingResearch(company, input.today, staleDays)).sort(byNewest);
  const researchTake = research.slice(0, take);
  const heldTake = before.eligible.slice(0, Math.max(0, take - researchTake.length));
  const taken = [...researchTake, ...heldTake];
  const researchIds = new Set(researchTake.map((company) => company.id));
  const heldIds = new Set(heldTake.map((company) => company.id));
  const companies = filled.map((company) => {
    if (researchIds.has(company.id)) return markResearchFed(company, input.today);
    if (heldIds.has(company.id)) return markFed(company, input.today);
    return company;
  });
  const after = describeFeed(companies, input.today, input.nightly, staleDays);
  const cards: FeedCard[] = taken.map((company) => ({
    id: company.id,
    domain: company.domain,
    country: feedCountry(company) as "Canada" | "United States",
    segment: company.segmentTags?.segment || "unassigned",
    capturedOn: company.capturedOn || company.filedOn || "",
    source: company.source || "hunter",
  }));
  return {
    companies,
    fills,
    cards,
    fedThisRun: cards.length,
    held: after.held,
    fedTonight: after.fedTonight,
    shortfall: after.shortfall,
    changed: fills.length > 0 || cards.length > 0,
  };
}

/**
 * A fed card leaves research only after Archer's sourced fact and a contact-ready card.
 * Held cards are not released here. filedOn stays the capture date.
 */
export function releaseResearchedCard<T extends Company>(company: T, today: string): T {
  if (company.review !== "research" || !isSourcedFact(company)) return company;
  const assigned = assignEnrichment(company, today);
  if (!isContactReady(assigned)) return company;
  return { ...assigned, review: "unreviewed" };
}
