/**
 * Apollo is Hunter's licensed contact source.
 * The key stays in the x-api-key header. It is never put in a URL and never logged.
 * Search is free. One people match reveals one contact and counts against the daily ceiling.
 * Phone numbers are never requested. Waterfall enrichment stays off.
 */

import { applyCountryHold, HUNTER_PHASE_ONE_COUNTRIES } from "../data/hunter-profile.ts";
import { buyerCheckInput, isClearBuyer, isStoredJudgment, type BuyerJudgment, type BuyerJudgmentInput, type FitRating } from "./buyer-judgment.ts";
import { assignEnrichment, hasBuyerContact } from "./hunter-cap.ts";
import { HUNTER_DAILY_REVEAL_CAP_DEFAULT, HUNTER_PEOPLE_EMPLOYEE_RANGES, hunterDailyRevealCap } from "./hunter-config.ts";
import { BUYER_ROLE_TITLES, apolloCaslBasis, assignMailUnit, retryDelayMs } from "./hunter-phase.ts";
import { headcountCountsAsBuyer, parseHeadcount, steadyRevealCap } from "./hunter-people.ts";
import { apolloFieldSources, coerceSize, normalizeDomain, scoreCompany, type Company } from "./lead-score.ts";

export const APOLLO_DAILY_CREDIT_CAP_DEFAULT = HUNTER_DAILY_REVEAL_CAP_DEFAULT;
export const APOLLO_OFF = "Apollo off: no key";
export const APOLLO_NO_KEY = "no Apollo key";
export const APOLLO_QUEUE_EMPTY = "Apollo people queue is empty";
export const APOLLO_CEILING = "Apollo reveal ceiling reached";
export const APOLLO_EMAIL_NOT_VERIFIED = "Apollo email not verified";
export const APOLLO_STALE = "Stale";
export const APOLLO_SOURCE = "Apollo";

const APOLLO_ORIGIN = "https://api.apollo.io/api/v1";

/**
 * Titles sent to Apollo's people search. Apollo's API searches by title.
 * This list does not decide filing or role fit. Hunter judges the person after the reveal.
 */
export const APOLLO_TARGET_TITLES = BUYER_ROLE_TITLES;

export type ApolloFetch = (url: string, init: RequestInit) => Promise<Response>;

export type ApolloReveal = {
  id: string;
  name: string;
  title: string;
  email: string;
  emailStatus: string;
  updatedOn: string;
  organizationName: string;
  organizationDomain: string;
  /** Country, state, and city on the organization in the reveal. Blank when Apollo did not send them. */
  organizationCountry?: string;
  organizationState?: string;
  organizationCity?: string;
  /** The person's own country, state, and city. Not read from the email domain. */
  personCountry?: string;
  personState?: string;
  personCity?: string;
};

export function apolloApiKey(raw?: string | null) {
  const key = (raw ?? process.env.APOLLO_API_KEY ?? "").trim();
  return key || null;
}

export function apolloCreditCap(raw?: string | null) {
  const text = (raw ?? process.env.APOLLO_DAILY_CREDIT_CAP ?? "").trim();
  const hunter = hunterDailyRevealCap();
  if (!text) return steadyRevealCap(hunter, null);
  const n = Number(text);
  if (!Number.isInteger(n) || n < 0) return steadyRevealCap(hunter, null);
  return steadyRevealCap(hunter, n);
}

export function apolloSearchParams(input: { domain: string; org: string }) {
  const params = new URLSearchParams();
  for (const title of APOLLO_TARGET_TITLES) params.append("person_titles[]", title);
  params.set("include_similar_titles", "true");
  params.set("page", "1");
  params.set("per_page", "10");
  const domain = normalizeDomain(input.domain);
  if (domain) params.append("q_organization_domains_list[]", domain);
  else if (input.org.trim()) params.set("q_keywords", input.org.trim());
  for (const country of HUNTER_PHASE_ONE_COUNTRIES) {
    params.append("person_locations[]", country);
    params.append("organization_locations[]", country);
  }
  return params;
}

export function apolloRevealParams(personId: string) {
  const params = new URLSearchParams();
  params.set("id", personId);
  params.set("reveal_personal_emails", "false");
  params.set("reveal_phone_number", "false");
  params.set("run_waterfall_email", "false");
  params.set("run_waterfall_phone", "false");
  return params;
}

export function apolloRequestUrl(path: "mixed_people/api_search" | "people/match", params: URLSearchParams) {
  return `${APOLLO_ORIGIN}/${path}?${params.toString()}`;
}

export function redactSecrets(text: string, secrets: string[]) {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out.replace(/x-api-key["'\s:=]+[^\s"',}]+/gi, "x-api-key [redacted]");
}

export function normalizeEmailStatus(status: string) {
  return status.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

/** Only Apollo's verified status may become the card email. */
export function apolloEmailIsVerified(status: string) {
  return normalizeEmailStatus(status) === "verified";
}

function compactOrg(value: string) {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(inc|ltd|llc|corp|co|company|limited|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function apolloEmployerMatches(
  company: { org: string; domain: string },
  person: { organizationName: string; organizationDomain: string },
) {
  const companyDomain = normalizeDomain(company.domain);
  const personDomain = normalizeDomain(person.organizationDomain);
  if (companyDomain && personDomain) return companyDomain === personDomain;
  const left = compactOrg(company.org);
  const right = compactOrg(person.organizationName);
  if (left && right) return left === right;
  return true;
}

/** True when the Apollo date is more than 12 months before the Edmonton day. */
export function apolloDateIsStale(updatedOn: string, today: string) {
  const stamp = Date.parse(updatedOn);
  const todayStamp = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(stamp) || !Number.isFinite(todayStamp)) return false;
  const cutoff = new Date(todayStamp);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 12);
  return stamp < cutoff.getTime();
}

export function needsApolloContact(company: Company) {
  if (hasBuyerContact(company)) return false;
  if (company.apolloPersonId?.trim()) return false;
  if (company.apolloCheckedOn) return false;
  return true;
}

export function markPublicContact<T extends Company>(company: T, today: string): T {
  if (company.contactSource === "Apollo" || company.contactSource === "Public page") return company;
  if (!hasBuyerContact(company)) return company;
  return { ...company, contactSource: "Public page", contactRetrievedOn: company.contactRetrievedOn || today };
}

export function apolloQueue(companies: Company[], priorityDomains: string[], limit: number) {
  if (limit < 1) return [];
  const priority = new Set(priorityDomains.map((domain) => normalizeDomain(domain)).filter(Boolean));
  const need = companies.filter(needsApolloContact);
  const first = need.filter((company) => priority.has(company.domain));
  const rest = need
    .filter((company) => !priority.has(company.domain))
    .sort((a, b) => scoreCompany(b).total - scoreCompany(a).total || a.org.localeCompare(b.org, "en-CA"));
  const seen = new Set<string>();
  const queued: Company[] = [];
  for (const company of [...first, ...rest]) {
    if (!company.domain || seen.has(company.domain)) continue;
    seen.add(company.domain);
    queued.push(company);
    if (queued.length >= limit) break;
  }
  return queued;
}

function dateOnly(value: string) {
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return "";
  return new Date(stamp).toISOString().slice(0, 10);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** A 410, a deprecation header, or a body that is not the documented object is a failure, not an empty search. */
export function classifyApolloSearch(
  status: number,
  body: unknown,
  headers?: { get(name: string): string | null },
): { failure: string } | { empty: boolean } {
  const warning = `${headers?.get("deprecation") ?? ""} ${headers?.get("warning") ?? ""}`;
  if (status === 410 || /deprecat/i.test(warning)) return { failure: `Apollo HTTP ${status}: deprecated` };
  if (!Number.isInteger(status) || status < 200 || status >= 300) return { failure: `Apollo HTTP ${status}` };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { failure: "Apollo returned an unexpected shape" };
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.people)) return { failure: "Apollo returned an unexpected shape" };
  return { empty: record.people.length === 0 };
}

export function classifyApolloReveal(
  status: number,
  body: unknown,
  headers?: { get(name: string): string | null },
): { failure: string } | { empty: boolean } {
  const warning = `${headers?.get("deprecation") ?? ""} ${headers?.get("warning") ?? ""}`;
  if (status === 410 || /deprecat/i.test(warning)) return { failure: `Apollo HTTP ${status}: deprecated` };
  if (!Number.isInteger(status) || status < 200 || status >= 300) return { failure: `Apollo HTTP ${status}` };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { failure: "Apollo returned an unexpected shape" };
  const record = body as Record<string, unknown>;
  if (!("person" in record)) return { failure: "Apollo returned an unexpected shape" };
  return { empty: record.person == null };
}

function normalizeTitle(title: string) {
  return title
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Title relevance first, then whether Apollo already has an email.
 * A people leader without an email outranks a sales title that has one.
 * This returns an id and the title from the free search. It never builds an email.
 */
export function pickSearchPerson(body: unknown): { id: string; title: string } | null {
  const record = asRecord(body);
  const people = Array.isArray(record?.people) ? record.people : [];
  const ranked = people
    .flatMap((item) => {
      const row = asRecord(item);
      const id = text(row?.id);
      if (!row || !id) return [];
      const title = text(row.title);
      const titleRank = APOLLO_TARGET_TITLES.findIndex((target) => normalizeTitle(title).includes(normalizeTitle(target)));
      return [{ id, title, hasEmail: row.has_email === true, titleRank: titleRank === -1 ? 100 : titleRank }];
    })
    .sort((a, b) => a.titleRank - b.titleRank || Number(b.hasEmail) - Number(a.hasEmail));
  return ranked[0] ? { id: ranked[0].id, title: ranked[0].title } : null;
}

function namedValues(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (typeof item === "string") return item.trim() ? [item.trim()] : [];
      const row = asRecord(item);
      const name = text(row?.name) || text(row?.label);
      return name ? [name] : [];
    });
  }
  const row = asRecord(value);
  if (!row) return [];
  return Object.keys(row).map((key) => key.trim()).filter(Boolean);
}

function firstText(...values: unknown[]) {
  for (const value of values) {
    const printed = text(value);
    if (printed) return printed;
  }
  return "";
}

/** A comma number, a plain count, or the high end of an Apollo employee range. */
function employeeCountFromText(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{1,3}(,\d{3})+$/.test(trimmed)) {
    const n = Number(trimmed.replace(/,/g, ""));
    return n > 0 ? Math.floor(n) : null;
  }
  const range = trimmed.match(/^(\d+)\s*[,–-]\s*(\d+)$/);
  if (range) {
    const high = Number(range[2]);
    return high > 0 ? Math.floor(high) : null;
  }
  const n = Number(trimmed.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function employeeCount(...values: unknown[]): number | null {
  for (const value of values) {
    if (Array.isArray(value)) {
      const fromList = employeeCount(...value);
      if (fromList != null) return fromList;
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
    if (typeof value === "string") {
      const parsed = employeeCountFromText(value);
      if (parsed != null) return parsed;
    }
  }
  return null;
}

/** Industry, headcount, place, and keywords already on an Apollo object. No extra call. */
export function organizationDetail(row: Record<string, unknown> | null) {
  const nested = asRecord(row?.organization);
  const location = asRecord(row?.primary_location) ?? asRecord(nested?.primary_location);
  const city = firstText(row?.city, row?.organization_city, location?.city, nested?.city, nested?.organization_city);
  const state = firstText(row?.state, row?.organization_state, location?.state, nested?.state, nested?.organization_state);
  const country = firstText(row?.country, row?.organization_country, location?.country, nested?.country, nested?.organization_country);
  const rawAddress = firstText(row?.raw_address, row?.organization_raw_address, location?.raw_address, nested?.raw_address);
  const industry = firstText(row?.industry, nested?.industry)
    || namedValues(row?.industries)[0]
    || namedValues(nested?.industries)[0]
    || namedValues(row?.industry_tag_hash)[0]
    || namedValues(nested?.industry_tag_hash)[0]
    || "";
  const employees = employeeCount(
    row?.estimated_num_employees,
    row?.num_employees,
    row?.employee_count,
    row?.organization_estimated_num_employees,
    nested?.estimated_num_employees,
    nested?.num_employees,
    nested?.employee_count,
    nested?.organization_estimated_num_employees,
    row?.organization_num_employees_ranges,
    nested?.organization_num_employees_ranges,
  );
  const keywords = [...new Set([
    ...namedValues(row?.keywords),
    ...namedValues(row?.keyword_tags),
    ...namedValues(row?.organization_keyword_tags),
    ...namedValues(nested?.keywords),
  ])];
  return { city, state, country, rawAddress, industry, employees, keywords };
}

/**
 * State and country on Apollo's organization object, for consent only.
 * A nested organization is the only source when it is present.
 * A flat organization record prefers organization_country, then country on that same record.
 * A flat person row (it has an email or a personal name) keeps the person's own country out of the company.
 * The person's state is not the company state. A raw address, a location object, and the company site are not used.
 */
export function apolloOrganizationConsentLocation(row: Record<string, unknown> | null): { state: string; country: string } {
  if (!row) return { state: "", country: "" };
  const nested = asRecord(row.organization);
  if (nested) {
    return {
      state: firstText(nested.state, nested.organization_state),
      country: firstText(nested.organization_country, nested.country),
    };
  }
  return {
    state: firstText(row.organization_state),
    country: firstText(row.organization_country, flatOrganizationCountry(row)),
  };
}

/** country on an organization record. A person row's own country is not a company country. */
function flatOrganizationCountry(row: Record<string, unknown>) {
  if (text(row.email) || text(row.email_status) || text(row.first_name) || text(row.last_name)) return "";
  return text(row.country);
}

function factsFromOrganization(org: Record<string, unknown> | null): { industry: string; headcount: string; employeeRange: string } {
  const detail = organizationDetail(org);
  const headcount = detail.employees == null ? "" : String(detail.employees);
  const range = headcount ? coerceSize(headcount, "unknown") : "unknown";
  return { industry: detail.industry, headcount, employeeRange: range === "unknown" ? "" : range };
}

/** Industry and headcount already on an organization object. No extra Apollo call. */
export function apolloOrganizationFacts(body: unknown): { industry: string; headcount: string; employeeRange: string } {
  const record = asRecord(body);
  const person = asRecord(record?.person);
  return factsFromOrganization(asRecord(person?.organization));
}

/** Facts on the free people-search row, when Apollo included them. Missing fields stay blank. */
export function searchPersonFacts(body: unknown, personId: string): { industry: string; headcount: string; employeeRange: string } {
  const record = asRecord(body);
  const people = Array.isArray(record?.people) ? record.people : [];
  const row = people.map(asRecord).find((item) => item && text(item.id) === personId) ?? null;
  return factsFromOrganization(asRecord(row?.organization));
}

/** City, state, and country already on an Apollo record. The domain and the email are not read. */
function apolloRecordLocation(record: Record<string, unknown> | null, kind: "organization" | "person") {
  if (!record) return { city: "", state: "", country: "" };
  const location = asRecord(record.primary_location);
  if (kind === "organization") {
    return {
      city: firstText(record.city, record.organization_city, location?.city),
      state: firstText(record.state, record.organization_state, location?.state),
      country: firstText(record.organization_country, record.country, location?.country),
    };
  }
  return {
    city: firstText(record.city, location?.city),
    state: firstText(record.state, location?.state),
    country: firstText(record.country, location?.country),
  };
}

function revealPlace(city: string, state: string, country: string) {
  return [city, state, country].map((part) => part.trim()).filter(Boolean).join(", ");
}

export function readApolloReveal(body: unknown): ApolloReveal | null {
  const record = asRecord(body);
  const person = asRecord(record?.person);
  if (!person) return null;
  const id = text(person.id);
  if (!id) return null;
  const organization = asRecord(person.organization);
  const contact = asRecord(person.contact);
  const history = Array.isArray(person.employment_history) ? person.employment_history : [];
  const current = history.map(asRecord).find((job) => job?.current === true) ?? null;
  const updatedOn = dateOnly(
    text(person.updated_at) ||
      text(person.last_refreshed_at) ||
      text(contact?.updated_at) ||
      text(current?.updated_at),
  );
  const name = text(person.name) || [text(person.first_name), text(person.last_name)].filter(Boolean).join(" ");
  const orgLocation = apolloRecordLocation(organization, "organization");
  const personLocation = apolloRecordLocation(person, "person");
  return {
    id,
    name,
    title: text(person.title),
    email: text(person.email),
    emailStatus: text(person.email_status),
    updatedOn,
    organizationName: text(organization?.name) || text(current?.organization_name) || text(contact?.organization_name),
    organizationDomain: text(organization?.primary_domain),
    organizationCountry: orgLocation.country,
    organizationState: orgLocation.state,
    organizationCity: orgLocation.city,
    personCountry: personLocation.country,
    personState: personLocation.state,
    personCity: personLocation.city,
  };
}

export function applyApolloContact(company: Company, person: ApolloReveal | null, today: string): Company {
  if (!person) {
    return { ...company, apolloCheckedOn: today };
  }
  if (!apolloEmployerMatches(company, person)) {
    const flags = new Set(company.cardFlags ?? []);
    flags.add(APOLLO_STALE);
    return { ...company, apolloCheckedOn: today, cardFlags: [...flags] };
  }
  const flags = new Set<string>();
  if (person.updatedOn && apolloDateIsStale(person.updatedOn, today)) flags.add(APOLLO_STALE);
  const verified = apolloEmailIsVerified(person.emailStatus);
  const email = verified ? person.email.trim().toLowerCase() : "";
  if (!verified || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) flags.add(APOLLO_EMAIL_NOT_VERIFIED);
  // A missing or unverified email stays blank. The name and title are kept. No pattern address is built.
  const usableEmail = flags.has(APOLLO_EMAIL_NOT_VERIFIED) ? "" : email;
  const organizationCountry = (person.organizationCountry ?? "").trim();
  const personCountry = (person.personCountry ?? "").trim();
  const hadCountry = Boolean((company.apolloCountry ?? "").trim());
  const hadPlace = Boolean((company.place ?? "").trim());
  const countryFill: { apolloCountry: string; apolloCountryVia: "organization" | "person" } | null = hadCountry
    ? null
    : organizationCountry
      ? { apolloCountry: organizationCountry, apolloCountryVia: "organization" }
      : personCountry
        ? { apolloCountry: personCountry, apolloCountryVia: "person" }
        : null;
  const location = organizationCountry
    ? { city: person.organizationCity ?? "", state: person.organizationState ?? "", country: organizationCountry }
    : personCountry
      ? { city: person.personCity ?? "", state: person.personState ?? "", country: personCountry }
      : { city: "", state: "", country: "" };
  const filledPlace = revealPlace(location.city, location.state, location.country);
  const wrotePlace = !hadPlace && Boolean(filledPlace);
  const placeSource =
    wrotePlace && /^\d{4}-\d{2}-\d{2}$/.test(today)
      ? {
          url: "",
          via: "Apollo" as const,
          seenOn: today,
          ...(person.updatedOn && /^\d{4}-\d{2}-\d{2}$/.test(person.updatedOn) ? { sourceDate: person.updatedOn } : {}),
        }
      : null;
  const next: Company = {
    ...company,
    buyerName: person.name,
    buyerTitle: person.title,
    email: usableEmail,
    emailSource: usableEmail ? APOLLO_SOURCE : "",
    contactSource: "Apollo",
    apolloPersonId: person.id,
    apolloEmailStatus: normalizeEmailStatus(person.emailStatus),
    contactRetrievedOn: today,
    apolloUpdatedOn: person.updatedOn,
    apolloCheckedOn: today,
    revealOn: company.review === "held" && usableEmail ? company.revealOn || today : company.revealOn,
    ...(countryFill ?? {}),
    ...(wrotePlace ? { place: filledPlace } : {}),
    cardFlags: [...flags],
    caslStatus: usableEmail ? "recorded" : company.caslStatus,
    casl: usableEmail ? apolloCaslBasis(today, person.title) : company.casl,
    fieldSources: {
      ...company.fieldSources,
      ...apolloFieldSources({
        buyerName: person.name,
        buyerTitle: person.title,
        email: usableEmail,
        seenOn: today,
        sourceDate: person.updatedOn,
      }),
      ...(placeSource ? { place: placeSource } : {}),
    },
  };
  // A new address does not keep the previous address's mailbox mark.
  const sameAddress = company.email.trim().toLowerCase() === usableEmail;
  const addressed = sameAddress ? next : assignMailUnit(next, { email: next.email, emailSource: next.emailSource });
  const enriched = assignEnrichment(addressed, today);
  // Country, province, and Apollo's organization country all clear or keep the hold.
  return applyCountryHold(enriched);
}

async function readJson(response: Response, key: string) {
  const raw = await response.text();
  const snippet = redactSecrets(raw, [key]).slice(0, 240);
  let body: unknown = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  return { body, snippet };
}

export async function enrichHunterContacts(input: {
  companies: Company[];
  domains: string[];
  today: string;
  revealsUsed: number;
  cap: number;
  apiKey: string | null;
  limit: number;
  fetchImpl?: ApolloFetch;
  reserveReveal?: () => Promise<boolean>;
  maxRetries?: number;
  skip?: (company: Company) => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds left for the next Apollo call. 0 means stop. */
  timeLeft?: () => number;
  /**
   * Runs on the free people-search result, before the paid email lookup.
   * Only a clear buyer spends that lookup. A no, or a failed call, spends nothing and leaves the contact off the card.
   */
  judgeContact?: (input: BuyerJudgmentInput) => Promise<{ ok: true; judgment: BuyerJudgment; fit?: FitRating | null } | { ok: false }>;
}): Promise<{
  companies: Company[];
  searches: number;
  reveals: number;
  verifiedEmails: number;
  /** Searches that returned nobody. */
  apolloNoPerson: number;
  /** A decided judgment that is not a clear buyer. The reveal is not spent. */
  notBuyer: number;
  failures: Record<string, number>;
  note: string;
  failed: boolean;
  timedOut?: boolean;
}> {
  const companies = input.companies.map((company) => markPublicContact(company, input.today));
  const empty = { verifiedEmails: 0, apolloNoPerson: 0, notBuyer: 0, failures: {} as Record<string, number> };
  if (!input.apiKey) {
    return { companies, searches: 0, reveals: 0, note: APOLLO_NO_KEY, failed: true, ...empty, failures: { "no-key": 1 } };
  }
  const queue = apolloQueue(companies, input.domains, input.limit);
  if (queue.length === 0) return { companies, searches: 0, reveals: 0, note: APOLLO_QUEUE_EMPTY, failed: false, ...empty };
  if (input.revealsUsed >= input.cap) {
    return { companies, searches: 0, reveals: 0, note: APOLLO_CEILING, failed: false, ...empty, failures: { ceiling: 1 } };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const key = input.apiKey;
  const byDomain = new Map(companies.map((company) => [company.domain, company]));
  let revealsUsed = input.revealsUsed;
  let searches = 0;
  let reveals = 0;
  let verifiedEmails = 0;
  let apolloNoPerson = 0;
  let notBuyer = 0;
  const failures: Record<string, number> = {};
  const countFailure = (reason: string) => {
    const code = apolloFailureCode(reason);
    failures[code] = (failures[code] ?? 0) + 1;
  };
  let note = "";
  let hitCeiling = false;
  let failed = false;
  const retries = input.maxRetries ?? 2;
  let serviceFailures = 0;
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  let timedOut = false;
  for (const company of queue) {
    if (input.skip?.(company)) continue;
    if (serviceFailures > retries) break;
    if (revealsUsed >= input.cap) {
      hitCeiling = true;
      break;
    }
    const budget = input.timeLeft?.() ?? 20_000;
    if (input.timeLeft && budget < 1_000) {
      note = "Stopped for time.";
      timedOut = true;
      break;
    }
    const current = byDomain.get(company.domain) ?? company;
    const knownId = current.apolloSearchPersonId?.trim() ?? "";
    let chosen: { id: string; title: string } | null = null;
    let searchedBody: unknown = null;
    if (knownId) {
      chosen = { id: knownId, title: current.buyerTitle };
    } else {
      const searchUrl = apolloRequestUrl("mixed_people/api_search", apolloSearchParams(company));
      const searchedAttempt = await apolloCall(fetchImpl, searchUrl, key, retries, sleep, budget);
      if ("failure" in searchedAttempt) {
        note = searchedAttempt.failure;
        countFailure(searchedAttempt.failure);
        failed = true;
        serviceFailures += 1;
        break;
      }
      searches += 1;
      const searched = await readJson(searchedAttempt.response, key);
      const searchClass = classifyApolloSearch(searchedAttempt.response.status, searched.body, searchedAttempt.response.headers);
      if ("failure" in searchClass) {
        note = `${searchClass.failure}: ${searched.snippet}`;
        countFailure(searchClass.failure);
        failed = true;
        serviceFailures += 1;
        break;
      }
      chosen = searchClass.empty ? null : pickSearchPerson(searched.body);
      searchedBody = searched.body;
    }
    if (!chosen) {
      apolloNoPerson += 1;
      byDomain.set(company.domain, { ...current, apolloCheckedOn: input.today });
      continue;
    }
    let priorJudgment: BuyerJudgment | undefined;
    let priorFit: FitRating | null | undefined;
    const storedClear = isStoredJudgment(current.buyerJudgment) && isClearBuyer(current.buyerJudgment);
    if (storedClear) {
      priorJudgment = current.buyerJudgment;
      priorFit = current.fitRating ?? null;
    } else if (input.judgeContact) {
      const judgeBudget = input.timeLeft?.() ?? 20_000;
      if (input.timeLeft && judgeBudget < 1_000) {
        note = "Stopped for time.";
        timedOut = true;
        break;
      }
      const facts = searchPersonFacts(searchedBody, chosen.id);
      const pageText = (current.facts ?? [])
        .map((fact) => fact.snippet)
        .filter(Boolean)
        .join(" ")
        .slice(0, 500);
      const check = buyerCheckInput({
        org: current.org,
        domain: current.domain,
        place: current.place ?? "",
        city: current.city,
        country: current.apolloCountry,
        apolloCountry: current.apolloCountry,
        state: current.apolloState,
        apolloState: current.apolloState,
        industry: current.industry,
        apolloIndustry: current.apolloIndustry,
        apolloHeadcount: current.apolloHeadcount,
        sizeBand: current.sizeBand,
        keywords: current.apolloKeywords,
        signals: (current.signals ?? []).map((signal) => signal.kind).filter(Boolean).join(", "),
        role: chosen.title,
        pageText,
        people: facts,
      });
      const industry = check.industry;
      const headcount = check.headcount ?? "";
      const decision = await input.judgeContact(check);
      const clear = decision.ok && isClearBuyer(decision.judgment);
      console.info(
        JSON.stringify(
          decision.ok
            ? {
                hunter: "buyer-judgment",
                outcome: clear ? "buyer" : "notBuyerJudged",
                confidence: decision.judgment.confidence,
                reason: decision.judgment.reason,
                hasIndustry: Boolean(industry),
                hasHeadcount: Boolean(headcount),
                hasPageText: Boolean(pageText),
              }
            : { hunter: "buyer-judgment", outcome: "judgmentUnavailable" },
        ),
      );
      if (!clear) {
        if (decision.ok) notBuyer += 1;
        byDomain.set(company.domain, { ...current, apolloCheckedOn: input.today });
        continue;
      }
      priorJudgment = decision.judgment;
      priorFit = decision.fit;
    }
    const employees = parseHeadcount(current.apolloHeadcount) ?? parseHeadcount(searchPersonFacts(searchedBody, chosen.id).headcount);
    if (!headcountCountsAsBuyer(chosen.title || current.buyerTitle, employees)) {
      notBuyer += 1;
      byDomain.set(company.domain, { ...current, apolloCheckedOn: input.today, buyerJudgment: priorJudgment ?? current.buyerJudgment });
      continue;
    }
    if (input.reserveReveal) {
      const allowed = await input.reserveReveal();
      if (!allowed) {
        hitCeiling = true;
        break;
      }
    } else if (revealsUsed >= input.cap) {
      hitCeiling = true;
      break;
    }
    const revealBudget = input.timeLeft?.() ?? 20_000;
    if (input.timeLeft && revealBudget < 1_000) {
      note = "Stopped for time.";
      timedOut = true;
      break;
    }
    revealsUsed += 1;
    reveals += 1;
    const revealUrl = apolloRequestUrl("people/match", apolloRevealParams(chosen.id));
    const revealAttempt = await apolloCall(fetchImpl, revealUrl, key, retries, sleep, revealBudget);
    if ("failure" in revealAttempt) {
      note = revealAttempt.failure;
      countFailure(revealAttempt.failure);
      failed = true;
      serviceFailures += 1;
      break;
    }
    const revealed = await readJson(revealAttempt.response, key);
    const revealClass = classifyApolloReveal(revealAttempt.response.status, revealed.body, revealAttempt.response.headers);
    if ("failure" in revealClass) {
      note = `${revealClass.failure}: ${revealed.snippet}`;
      countFailure(revealClass.failure);
      failed = true;
      serviceFailures += 1;
      break;
    }
    const person = revealClass.empty ? null : readApolloReveal(revealed.body);
    const accepted = applyApolloContact(current, person, input.today);
    const next: Company = priorJudgment
      ? {
          ...accepted,
          buyerJudgment: priorJudgment,
          fitRating: current.fitRating ?? priorFit ?? undefined,
          casl: accepted.casl ? { ...accepted.casl, roleFit: true } : accepted.casl,
        }
      : accepted;
    if (next.email.trim() && apolloEmailIsVerified(next.apolloEmailStatus ?? "")) verifiedEmails += 1;
    if (next.cardFlags?.includes(APOLLO_STALE)) countFailure("stale");
    if (next.cardFlags?.includes(APOLLO_EMAIL_NOT_VERIFIED)) countFailure("unverified");
    byDomain.set(company.domain, next);
  }

  if (hitCeiling) {
    note = note ? `${note} ${APOLLO_CEILING}` : APOLLO_CEILING;
    failures.ceiling = (failures.ceiling ?? 0) + 1;
  }
  return {
    companies: companies.map((company) => byDomain.get(company.domain) ?? company),
    searches,
    reveals,
    verifiedEmails,
    apolloNoPerson,
    notBuyer,
    failures,
    note,
    failed,
    timedOut,
  };
}

/** A short reason code. The Apollo body is not included. */
export function apolloFailureCode(reason: string) {
  if (/deprecated/i.test(reason)) return "deprecated";
  if (/unexpected shape/i.test(reason)) return "unexpected-shape";
  if (/timeout|timed out|aborted/i.test(reason)) return "timeout";
  const http = /HTTP (\d+)/.exec(reason);
  if (http) return `http-${http[1]}`;
  return "request-failed";
}

function apolloRetryable(status: number) {
  return status === 429 || status >= 500;
}

async function apolloCall(
  fetchImpl: ApolloFetch,
  url: string,
  key: string,
  maxRetries: number,
  sleep: (ms: number) => Promise<void>,
  timeoutMs = 20_000,
  body = "{}",
): Promise<{ response: Response } | { failure: string }> {
  let last = "Apollo request failed";
  const timeout = Math.max(1_000, Math.min(20_000, timeoutMs));
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache",
          "x-api-key": key,
        },
        body,
        signal: AbortSignal.timeout(timeout),
      });
      if (apolloRetryable(response.status) && attempt < maxRetries) {
        await sleep(retryDelayMs(attempt + 1));
        continue;
      }
      return { response };
    } catch (error) {
      last = error instanceof Error ? redactSecrets(error.message, [key]) : "Apollo request failed";
      if (attempt >= maxRetries) return { failure: last };
      await sleep(retryDelayMs(attempt + 1));
    }
  }
  return { failure: last };
}

/** One company-search page. People search stays on its own URL and still costs nothing. */
export function companySearchUrl(params: URLSearchParams) {
  return `${APOLLO_ORIGIN}/mixed_companies/search?${params.toString()}`;
}

export type CompanySearchInput = {
  country?: "Canada" | "United States";
  locations?: string[];
  industries: string[];
  /** Fit-signal tags. Omitted means the retreat-buyer keywords. Pass [] to send none. */
  keywords?: string[];
  /**
   * Apollo headcount bands, such as "21,100".
   * Null or omitted means this campaign has no headcount setting, so the parameter is not sent.
   */
  employeeRanges?: string[] | null;
  page: number;
  perPage: number;
};

const DEFAULT_SEARCH_KEYWORDS = ["offsite", "culture", "learning and development", "b corp", "outdoor", "purpose"];

/**
 * The JSON body Apollo is sent. It has no API key.
 * Industry names go in organization_industries. Apollo matches those names exactly.
 * Keyword tags are a separate filter. Headcount is absent unless the caller passes ranges.
 */
export function companySearchBody(input: CompanySearchInput): Record<string, string | number | string[]> {
  const locations = input.locations?.length ? input.locations : input.country ? [input.country] : [];
  const keywords = input.keywords ?? DEFAULT_SEARCH_KEYWORDS;
  const body: Record<string, string | number | string[]> = {
    organization_locations: locations,
    organization_industries: input.industries,
    q_organization_keyword_tags: keywords,
    page: input.page,
    per_page: input.perPage,
  };
  const ranges = (input.employeeRanges ?? []).map((item) => item.trim()).filter(Boolean);
  if (ranges.length) body.organization_num_employees_ranges = ranges;
  return body;
}

export function companySearchParams(input: CompanySearchInput) {
  const body = companySearchBody(input);
  const params = new URLSearchParams();
  for (const location of body.organization_locations as string[]) params.append("organization_locations[]", location);
  for (const industry of body.organization_industries as string[]) params.append("organization_industries[]", industry);
  for (const keyword of body.q_organization_keyword_tags as string[]) params.append("q_organization_keyword_tags[]", keyword);
  for (const range of (body.organization_num_employees_ranges as string[] | undefined) ?? []) {
    params.append("organization_num_employees_ranges[]", range);
  }
  params.set("page", String(body.page));
  params.set("per_page", String(body.per_page));
  return params;
}

export type ApolloOrganization = {
  id: string;
  name: string;
  domain: string;
  website: string;
  place: string;
  country: string;
  /** State on the organization object. Blank when Apollo did not send one. */
  state: string;
  /** Country on that same organization object. Not the person row and not the search country. */
  orgCountry: string;
  industry: string;
  employees: number | null;
  revenue: number | null;
  latestFundingOn: string;
  latestFundingAmount: number | null;
  headcountGrowth: number | null;
  jobCount: number | null;
  jobTitles: string[];
  keywords: string[];
  technologies: string[];
};

function numberOrNull(value: unknown) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A missing or null pagination field stays missing. Zero is a real count. */
function finiteCount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stringList(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

/** Name, domain, and id, using the same fields readApolloOrganization keeps a row on. */
function organizationIdentity(raw: unknown): { row: Record<string, unknown> | null; name: string; domain: string; id: string } {
  const row = asRecord(raw);
  if (!row) return { row: null, name: "", domain: "", id: "" };
  const nested = asRecord(row.organization);
  return {
    row,
    name: text(row.name) || text(nested?.name),
    domain: normalizeDomain(text(row.primary_domain) || text(row.domain) || text(nested?.primary_domain) || text(nested?.domain)),
    id: text(row.id) || text(row.organization_id) || text(nested?.id),
  };
}

export function readApolloOrganization(raw: unknown, searchedCountry?: "Canada" | "United States"): ApolloOrganization | null {
  const identity = organizationIdentity(raw);
  if (!identity.row) return null;
  const row = identity.row;
  const { name, domain, id } = identity;
  if (!name || !domain || !id) return null;
  const detail = organizationDetail(row);
  // Consent state and country come only from the organization fields. The person's own state and country are not used.
  const consentLocation = apolloOrganizationConsentLocation(row);
  // The search country is not this organization's country. A blank stays blank.
  void searchedCountry;
  const country = detail.country || "";
  const place = [detail.city, detail.state, country].filter(Boolean).join(", ") || detail.rawAddress;
  const latest = Array.isArray(row.funding_events) ? asRecord(row.funding_events[0]) : null;
  return {
    id,
    name,
    domain,
    website: text(row.website_url) || text(row.website) || (domain ? `https://${domain}` : ""),
    place,
    country,
    state: consentLocation.state,
    orgCountry: consentLocation.country,
    industry: detail.industry,
    employees: detail.employees,
    revenue: numberOrNull(row.organization_revenue) ?? numberOrNull(row.annual_revenue),
    latestFundingOn: dateOnly(text(row.latest_funding_round_date) || text(latest?.date)),
    latestFundingAmount: numberOrNull(row.latest_funding_amount) ?? numberOrNull(latest?.amount),
    headcountGrowth: numberOrNull(row.organization_headcount_six_month_growth) ?? numberOrNull(row.headcount_growth),
    jobCount: numberOrNull(row.organization_num_current_job_postings) ?? numberOrNull(row.num_job_postings),
    jobTitles: stringList(row.job_posting_titles),
    keywords: detail.keywords,
    technologies: stringList(row.technology_names),
  };
}

export function parseOrganizationSearch(body: unknown, searchedCountry?: "Canada" | "United States"): { failure: string } | { organizations: ApolloOrganization[]; totalEntries: number; totalPages: number } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { failure: "Apollo returned an unexpected shape" };
  const record = body as Record<string, unknown>;
  const organizations = Array.isArray(record.organizations) ? record.organizations : null;
  const accounts = Array.isArray(record.accounts) ? record.accounts : null;
  if (!organizations && !accounts) return { failure: "Apollo returned an unexpected shape" };
  const list = [...(organizations ?? []), ...(accounts ?? [])];
  const pagination = asRecord(record.pagination);
  const totalEntries = numberOrNull(pagination?.total_entries) ?? list.length;
  const totalPages = numberOrNull(pagination?.total_pages) ?? (list.length > 0 ? 1 : 0);
  return {
    organizations: mergeOrganizations(list.flatMap((item) => {
      const org = readApolloOrganization(item, searchedCountry);
      return org ? [org] : [];
    })),
    totalEntries,
    totalPages,
  };
}

/** Apollo's total_pages when it sent a positive number. Missing, zero, and blank stay missing. */
export function reportedOrganizationPages(body: unknown): number | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const pagination = asRecord((body as Record<string, unknown>).pagination);
  const reported = finiteCount(pagination?.total_pages);
  if (reported == null || reported <= 0) return null;
  return Math.floor(reported);
}

/**
 * Company-search page count for Hunter's acceptPage check.
 * A short or empty page is the last page, even when Apollo reports more pages.
 * A full page with a missing total_pages, or a reported total of 1, is not the last page.
 * A reported total above 1 is kept, including a one-row size lookup.
 */
export function companySearchTotalPages(input: {
  page: number;
  perPage: number;
  rawRows: number;
  reportedPages: number | null;
}): number {
  const page = input.page > 0 ? Math.floor(input.page) : 1;
  const perPage = input.perPage > 0 ? Math.floor(input.perPage) : 0;
  if (perPage > 0 && input.rawRows < perPage) return page;
  if (input.reportedPages != null && input.reportedPages > 1) return Math.floor(input.reportedPages);
  return page + 1;
}

/** Keep the fuller row when the same company is in both organizations and accounts. */
function mergeOrganizations(rows: ApolloOrganization[]): ApolloOrganization[] {
  const byDomain = new Map<string, ApolloOrganization>();
  for (const org of rows) {
    const have = byDomain.get(org.domain);
    if (!have) {
      byDomain.set(org.domain, org);
      continue;
    }
    byDomain.set(org.domain, {
      ...have,
      industry: have.industry || org.industry,
      employees: have.employees ?? org.employees,
      place: have.place.length >= org.place.length ? have.place : org.place,
      country: have.country || org.country,
      state: have.state || org.state,
      orgCountry: have.orgCountry || org.orgCountry,
      keywords: [...new Set([...have.keywords, ...org.keywords])],
      technologies: have.technologies.length ? have.technologies : org.technologies,
      website: have.website || org.website,
      revenue: have.revenue ?? org.revenue,
      latestFundingOn: have.latestFundingOn || org.latestFundingOn,
      latestFundingAmount: have.latestFundingAmount ?? org.latestFundingAmount,
      headcountGrowth: have.headcountGrowth ?? org.headcountGrowth,
      jobCount: have.jobCount ?? org.jobCount,
      jobTitles: have.jobTitles.length ? have.jobTitles : org.jobTitles,
    });
  }
  return [...byDomain.values()];
}

export function titlesFromPeopleSearch(body: unknown) {
  const record = asRecord(body);
  if (!record || !Array.isArray(record.people)) return [];
  return record.people.flatMap((person) => {
    const row = asRecord(person);
    const title = row ? text(row.title) : "";
    return title ? [title] : [];
  });
}

/** Free people search. Titles only. It does not reveal an email. */
export async function buyerTitlesAtCompany(input: {
  domain: string;
  org: string;
  apiKey: string;
  fetchImpl?: ApolloFetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}): Promise<{ titles: string[]; failure: string }> {
  const called = await apolloCall(
    input.fetchImpl ?? fetch,
    apolloRequestUrl("mixed_people/api_search", apolloSearchParams({ domain: input.domain, org: input.org })),
    input.apiKey,
    input.maxRetries ?? 1,
    input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    input.timeoutMs ?? 8_000,
  );
  if ("failure" in called) return { titles: [], failure: called.failure };
  if (!called.response.ok) return { titles: [], failure: `Apollo HTTP ${called.response.status}` };
  const { body } = await readJson(called.response, input.apiKey);
  return { titles: titlesFromPeopleSearch(body), failure: "" };
}

export function searchedCountryFor(input: { country?: "Canada" | "United States"; locations?: string[] }): "Canada" | "United States" {
  if (input.country) return input.country;
  const locations = input.locations ?? [];
  const unitedStates = locations.length > 0 && locations.every((item) => /united states|\busa\b|u\.s\./i.test(item));
  return unitedStates ? "United States" : "Canada";
}

/** Why a company-search row was not kept. Counts only. No row values. */
export type OrganizationSearchDropReasons = {
  notObject: number;
  missingName: number;
  missingOrgDomain: number;
  missingOrgId: number;
};

/**
 * Field names and drop counts for one organization-search page.
 * The counts do not change which rows are kept.
 * A raw row is counted under every reason that applies.
 * notObject is the exception: that row has no fields, so no other reason is counted.
 * When the row is an object, missingName, missingOrgDomain, and missingOrgId are counted
 * from the name, domain, and id organizationIdentity reads. One row can increment more than one.
 * firstRowKeys are the first raw row's field names. firstOrgKeys are that row's nested
 * organization when it has one, otherwise the same names, because the row is the organization.
 */
export function readOrganizationSearch(body: unknown): {
  dropReasons: OrganizationSearchDropReasons;
  firstRowKeys: string[];
  firstOrgKeys: string[];
  rawRows: number;
} {
  const record = asRecord(body);
  const organizations = Array.isArray(record?.organizations) ? record.organizations : [];
  const accounts = Array.isArray(record?.accounts) ? record.accounts : [];
  const list = [...organizations, ...accounts];
  const dropReasons: OrganizationSearchDropReasons = {
    notObject: 0,
    missingName: 0,
    missingOrgDomain: 0,
    missingOrgId: 0,
  };
  const firstRow = asRecord(list[0]);
  const nested = firstRow ? asRecord(firstRow.organization) : null;
  const firstRowKeys = sortedFieldNames(list[0]);
  const firstOrgKeys = nested ? sortedFieldNames(firstRow?.organization) : firstRowKeys;
  for (const item of list) {
    const identity = organizationIdentity(item);
    if (!identity.row) {
      dropReasons.notObject += 1;
      continue;
    }
    if (!identity.name) dropReasons.missingName += 1;
    if (!identity.domain) dropReasons.missingOrgDomain += 1;
    if (!identity.id) dropReasons.missingOrgId += 1;
  }
  return { dropReasons, firstRowKeys, firstOrgKeys, rawRows: list.length };
}

export async function searchApolloCompanies(input: CompanySearchInput & {
  apiKey: string;
  fetchImpl?: ApolloFetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}): Promise<
  | { failure: string }
  | {
      organizations: ApolloOrganization[];
      totalEntries: number;
      totalPages: number;
      credits: 1;
      rawRows?: number;
      keptRows?: number;
      dropReasons?: OrganizationSearchDropReasons;
      firstRowKeys?: string[];
      firstOrgKeys?: string[];
    }
> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const requestBody = companySearchBody(input);
  console.info(JSON.stringify({ hunter: "apollo-company-search", body: requestBody }));
  const called = await apolloCall(
    fetchImpl,
    companySearchUrl(companySearchParams(input)),
    input.apiKey,
    input.maxRetries ?? 2,
    input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    input.timeoutMs ?? 20_000,
    JSON.stringify(requestBody),
  );
  if ("failure" in called) return { failure: called.failure };
  const { body } = await readJson(called.response, input.apiKey);
  const warning = `${called.response.headers.get("deprecation") ?? ""} ${called.response.headers.get("warning") ?? ""}`;
  if (called.response.status === 410 || /deprecat/i.test(warning)) return { failure: `Apollo HTTP ${called.response.status}: deprecated` };
  if (!called.response.ok) return { failure: `Apollo HTTP ${called.response.status}` };
  const parsed = parseOrganizationSearch(body, searchedCountryFor(input));
  if ("failure" in parsed) return parsed;
  const read = readOrganizationSearch(body);
  const totalPages = companySearchTotalPages({
    page: input.page,
    perPage: input.perPage,
    rawRows: read.rawRows,
    reportedPages: reportedOrganizationPages(body),
  });
  return {
    ...parsed,
    totalPages,
    credits: 1,
    rawRows: read.rawRows,
    keptRows: parsed.organizations.length,
    dropReasons: read.dropReasons,
    firstRowKeys: read.firstRowKeys,
    firstOrgKeys: read.firstOrgKeys,
  };
}

export type ApolloPersonHit = {
  id: string;
  name: string;
  title: string;
  organization: ApolloOrganization;
};

/** People search body. No email, no phone, no waterfall. Employee ranges are the 11-500 search band. */
export function peopleSearchBody(input: {
  locations: string[];
  titles?: string[];
  employeeRanges?: readonly string[] | null;
  page: number;
  perPage: number;
}): Record<string, string | number | boolean | string[]> {
  const ranges = (input.employeeRanges ?? HUNTER_PEOPLE_EMPLOYEE_RANGES).map((item) => item.trim()).filter(Boolean);
  return {
    person_titles: input.titles?.length ? input.titles : [...APOLLO_TARGET_TITLES],
    include_similar_titles: true,
    person_locations: input.locations,
    organization_locations: input.locations,
    organization_num_employees_ranges: ranges,
    page: input.page,
    per_page: input.perPage,
  };
}

/** Why a people-search row was not kept. Counts only. No row values. */
export type PeopleSearchDropReasons = {
  notObject: number;
  missingPersonId: number;
  missingName: number;
  missingOrganization: number;
  missingOrgName: number;
  missingOrgDomain: number;
  missingOrgId: number;
};

function blankPeopleSearchDrops(): PeopleSearchDropReasons {
  return {
    notObject: 0,
    missingPersonId: 0,
    missingName: 0,
    missingOrganization: 0,
    missingOrgName: 0,
    missingOrgDomain: 0,
    missingOrgId: 0,
  };
}

/** Sorted field names of a plain object. Arrays and other values contribute none. */
function sortedFieldNames(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).sort();
}

/**
 * Names and titles only. An email on the payload is not copied.
 * The drop counts do not change which rows are kept.
 *
 * Counting rule: a raw row is counted under every reason that applies.
 * notObject is the exception. asRecord rejects that row, so it has no fields
 * and no other reason is counted for it.
 * missingOrganization is counted when organization is missing or not an object,
 * the same asRecord check organizationIdentity uses. missingOrgName,
 * missingOrgDomain, and missingOrgId are not counted for that row.
 * When an organization object is present, those three reasons are counted
 * separately, from the name, domain, and id organizationIdentity reads.
 * One organization can increment more than one of them.
 * firstRowKeys and firstOrgKeys are sorted field names of the first raw row
 * and of that row's organization object when it has one. Values are not copied.
 */
export function readPeopleSearch(body: unknown): {
  people: ApolloPersonHit[];
  dropReasons: PeopleSearchDropReasons;
  firstRowKeys: string[];
  firstOrgKeys: string[];
} {
  const record = asRecord(body);
  const people = Array.isArray(record?.people) ? record.people : [];
  const hits: ApolloPersonHit[] = [];
  const dropReasons = blankPeopleSearchDrops();
  const firstRow = asRecord(people[0]);
  const firstRowKeys = sortedFieldNames(people[0]);
  const firstOrgKeys = firstRow ? sortedFieldNames(firstRow.organization) : [];
  for (const item of people) {
    const row = asRecord(item);
    if (!row) {
      dropReasons.notObject += 1;
      continue;
    }
    const id = text(row.id);
    const name = text(row.name) || [text(row.first_name), text(row.last_name)].filter(Boolean).join(" ");
    const title = text(row.title);
    const organization = readApolloOrganization(row.organization);
    if (!id) dropReasons.missingPersonId += 1;
    if (!name) dropReasons.missingName += 1;
    const identity = organizationIdentity(row.organization);
    if (!identity.row) {
      dropReasons.missingOrganization += 1;
    } else {
      if (!identity.name) dropReasons.missingOrgName += 1;
      if (!identity.domain) dropReasons.missingOrgDomain += 1;
      if (!identity.id) dropReasons.missingOrgId += 1;
    }
    if (!id || !name || !organization) continue;
    hits.push({ id, name, title, organization });
  }
  return { people: hits, dropReasons, firstRowKeys, firstOrgKeys };
}

/**
 * How far a people-search page goes.
 * A reported total_pages is used as Apollo sent it.
 * When that field is missing, the last page is total_entries divided by per_page.
 * When neither field is present, a full raw page is not the last page.
 * A short page, or a page with no raw rows, is the last page.
 * rawRows is the people array length before local filtering or dedupe.
 */
export function peopleSearchPages(input: {
  page: number;
  perPage: number;
  rawRows: number;
  body: Record<string, unknown>;
}): { totalPages: number; lastPage: boolean } {
  const pagination = asRecord(input.body.pagination);
  const reported = finiteCount(pagination?.total_pages);
  if (reported != null && reported > 0) {
    return { totalPages: reported, lastPage: input.page >= reported };
  }
  const entries = finiteCount(pagination?.total_entries) ?? finiteCount(input.body.total_entries);
  const echoedPerPage = finiteCount(pagination?.per_page);
  const pageSize = echoedPerPage != null && echoedPerPage > 0 ? echoedPerPage : input.perPage;
  if (entries != null && entries >= 0 && pageSize > 0) {
    const totalPages = entries === 0 ? Math.max(1, input.page) : Math.max(1, Math.ceil(entries / pageSize));
    return { totalPages, lastPage: input.page >= totalPages };
  }
  const shortOrEmpty = input.rawRows === 0 || (input.perPage > 0 && input.rawRows < input.perPage);
  if (shortOrEmpty) {
    const totalPages = Math.max(1, input.page);
    return { totalPages, lastPage: true };
  }
  return { totalPages: input.page + 1, lastPage: false };
}

/**
 * Apollo people search. Documented at zero credits. The response is not an email reveal.
 * Company search stays on mixed_companies/search and is still one credit a page.
 */
export async function searchApolloPeople(input: {
  locations: string[];
  titles?: string[];
  employeeRanges?: readonly string[] | null;
  page: number;
  perPage: number;
  apiKey: string;
  fetchImpl?: ApolloFetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}): Promise<
  | { failure: string }
  | {
      people: ApolloPersonHit[];
      totalPages: number;
      rawRows: number;
      keptRows: number;
      credits: 0;
      dropReasons: PeopleSearchDropReasons;
      firstRowKeys: string[];
      firstOrgKeys: string[];
    }
> {
  const requestBody = peopleSearchBody(input);
  console.info(JSON.stringify({ hunter: "apollo-people-search", credits: 0, page: input.page }));
  const called = await apolloCall(
    input.fetchImpl ?? fetch,
    `${APOLLO_ORIGIN}/mixed_people/api_search`,
    input.apiKey,
    input.maxRetries ?? 2,
    input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    input.timeoutMs ?? 20_000,
    JSON.stringify(requestBody),
  );
  if ("failure" in called) return { failure: called.failure };
  const { body } = await readJson(called.response, input.apiKey);
  const warning = `${called.response.headers.get("deprecation") ?? ""} ${called.response.headers.get("warning") ?? ""}`;
  if (called.response.status === 410 || /deprecat/i.test(warning)) return { failure: `Apollo HTTP ${called.response.status}: deprecated` };
  if (!called.response.ok) return { failure: `Apollo HTTP ${called.response.status}` };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { failure: "Apollo returned an unexpected shape" };
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.people)) return { failure: "Apollo returned an unexpected shape" };
  const rawRows = record.people.length;
  const read = readPeopleSearch(body);
  const pages = peopleSearchPages({ page: input.page, perPage: input.perPage, rawRows, body: record });
  return {
    people: read.people,
    totalPages: pages.totalPages,
    rawRows,
    keptRows: read.people.length,
    credits: 0,
    dropReasons: read.dropReasons,
    firstRowKeys: read.firstRowKeys,
    firstOrgKeys: read.firstOrgKeys,
  };
}

/** One person from the free domain search. No email is copied. */
export type DomainPerson = {
  id: string;
  name: string;
  title: string;
  headcount: string;
};

/**
 * Free people search for one company. Same request as the Hunter reveal path.
 * Credits stay 0. The email is not read off this response.
 */
export async function searchPeopleAtDomain(input: {
  domain: string;
  org: string;
  apiKey: string;
  fetchImpl?: ApolloFetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}): Promise<{ failure: string } | { people: DomainPerson[]; credits: 0 }> {
  const called = await apolloCall(
    input.fetchImpl ?? fetch,
    apolloRequestUrl("mixed_people/api_search", apolloSearchParams({ domain: input.domain, org: input.org })),
    input.apiKey,
    input.maxRetries ?? 1,
    input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    input.timeoutMs ?? 8_000,
  );
  if ("failure" in called) return { failure: called.failure };
  const { body } = await readJson(called.response, input.apiKey);
  const searchClass = classifyApolloSearch(called.response.status, body, called.response.headers);
  if ("failure" in searchClass) return { failure: searchClass.failure };
  if (searchClass.empty) return { people: [], credits: 0 };
  const record = asRecord(body);
  const people = Array.isArray(record?.people) ? record.people : [];
  const parsed: DomainPerson[] = [];
  for (const item of people) {
    const row = asRecord(item);
    const id = text(row?.id);
    if (!row || !id) continue;
    const name = text(row.name) || [text(row.first_name), text(row.last_name)].filter(Boolean).join(" ");
    const facts = searchPersonFacts(body, id);
    parsed.push({ id, name, title: text(row.title), headcount: facts.headcount });
  }
  return { people: parsed, credits: 0 };
}

/**
 * One paid people/match. Phone, personal email, and waterfall stay off.
 * A completed 2xx costs 1 credit, including an empty person.
 * A transport failure or a non-2xx costs 0 here. The caller decides whether to retry.
 */
export async function revealApolloPerson(input: {
  personId: string;
  apiKey: string;
  fetchImpl?: ApolloFetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}): Promise<{ failure: string; credits: 0 } | { person: ApolloReveal | null; credits: 1; empty: boolean }> {
  const called = await apolloCall(
    input.fetchImpl ?? fetch,
    apolloRequestUrl("people/match", apolloRevealParams(input.personId)),
    input.apiKey,
    input.maxRetries ?? 1,
    input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    input.timeoutMs ?? 12_000,
  );
  if ("failure" in called) return { failure: called.failure, credits: 0 };
  const { body } = await readJson(called.response, input.apiKey);
  const revealClass = classifyApolloReveal(called.response.status, body, called.response.headers);
  if ("failure" in revealClass) return { failure: revealClass.failure, credits: 0 };
  return { person: revealClass.empty ? null : readApolloReveal(body), credits: 1, empty: revealClass.empty };
}
