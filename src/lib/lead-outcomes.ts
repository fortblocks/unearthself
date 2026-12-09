/**
 * One line per card outcome, appended the moment it happens.
 * Keyed by Edmonton month: unearth:hunter:outcomes:v1:YYYY-MM.
 * This replaces Archer's outcomes/YYYY-MM.jsonl file, which nothing writes.
 * A failed write is logged and swallowed. It does not change the action that called it.
 * The line has no email address, no person or company name, and no message body.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import { getRedisClient, loadBook } from "./leads-book.ts";
import { edmontonToday, normalizeDomain, type Company } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";

export const LEAD_OUTCOMES_KEY_PREFIX = "unearth:hunter:outcomes:v1:";

export const LEAD_OUTCOMES = [
  "approved",
  "sent",
  "replied",
  "booked",
  "opted-out",
  "bounced",
  "expired-unreviewed",
] as const;

export type LeadOutcomeName = (typeof LEAD_OUTCOMES)[number];

export type LeadOutcomeRecord = {
  cardId: string;
  domain: string;
  outcome: LeadOutcomeName;
  at: string;
  segment?: string;
  briefSegment?: string;
  country?: string;
  source?: "scout" | "hunter" | "hand";
  filedOn?: string;
  revealedOn?: string;
};

const OUTCOME_SET = new Set<string>(LEAD_OUTCOMES);
const CARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BRIEF_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function leadOutcomeKey(month: string) {
  return `${LEAD_OUTCOMES_KEY_PREFIX}${month}`;
}

/** Absent or blank uses the current Edmonton month. Anything else that is not YYYY-MM is invalid. */
export function parseOutcomeMonth(raw: string | null, now = new Date()): { month: string } | { error: "month" } {
  if (raw == null || raw.trim() === "") return { month: edmontonToday(now).slice(0, 7) };
  const month = raw.trim();
  if (!/^\d{4}-\d{2}$/.test(month)) return { error: "month" };
  const year = Number(month.slice(0, 4));
  const part = Number(month.slice(5, 7));
  if (year < 2000 || part < 1 || part > 12) return { error: "month" };
  return { month };
}

function monthOf(at: string) {
  const time = Date.parse(at);
  const day = Number.isFinite(time) ? edmontonToday(new Date(time)) : edmontonToday();
  return day.slice(0, 7);
}

function campaignSegment(query: string) {
  const match = /(?:^|\|)campaign:(tech|energy|professional|healthcare)(?:\||$)/.exec(query);
  return match?.[1] ?? "";
}

function briefSegment(query: string) {
  const raw = /(?:^|\|)brief:([^|]*)/.exec(query)?.[1]?.trim() ?? "";
  if (!raw || raw.length > 40 || !BRIEF_SLUG.test(raw)) return "";
  return raw;
}

function day(value: string | undefined) {
  const text = value?.trim() ?? "";
  return DAY.test(text) ? text : "";
}

function outcomeCountry(company: Pick<Company, "place" | "city" | "apolloCountry" | "consent">) {
  const named = companyCountry({ place: company.place, city: company.city });
  if (named === "Canada" || named === "United States") return named;
  const apollo = company.apolloCountry?.trim() ?? "";
  if (apollo && apollo.length <= 80 && !apollo.includes("@") && apollo.toLowerCase() !== "unknown") return apollo;
  const consent = company.consent?.country;
  if (consent === "Canada" || consent === "United States") return consent;
  return "";
}

/** Fields a conversion yardstick can use. Names, addresses, and letter text are left out. */
export function leadOutcomeRecord(company: Company, outcome: LeadOutcomeName, at: string): LeadOutcomeRecord | null {
  if (isTestCard(company)) return null;
  const cardId = company.id?.trim() ?? "";
  if (!CARD_ID.test(cardId)) return null;
  const domain = normalizeDomain(company.domain ?? "");
  if (!domain || domain.includes("@") || domain.length > 200) return null;
  const record: LeadOutcomeRecord = { cardId, domain, outcome, at };
  const query = company.lineage?.query ?? "";
  const segment = campaignSegment(query);
  const brief = briefSegment(query);
  if (segment) record.segment = segment;
  if (brief) record.briefSegment = brief;
  const country = outcomeCountry(company);
  if (country) record.country = country;
  if (company.source === "scout" || company.source === "hunter" || company.source === "hand") record.source = company.source;
  const filed = day(company.filedOn) || day(company.scoutBatch);
  if (filed) record.filedOn = filed;
  const revealed = day(company.contactRetrievedOn);
  if (revealed) record.revealedOn = revealed;
  return record;
}

function logOutcomeFailure(error: unknown) {
  console.error("[leads] outcome was not recorded", error instanceof Error ? error.name : "error");
}

async function appendLine(line: string, at: string) {
  const redis = await getRedisClient();
  if (!redis) return;
  const key = leadOutcomeKey(monthOf(at));
  if (typeof redis.rpush === "function") {
    await redis.rpush(key, line);
    return;
  }
  if (typeof redis.lpush === "function") await redis.lpush(key, line);
}

/** Appends one outcome. A missing store or a failed write does not throw. */
export async function recordLeadOutcome(company: Company, outcome: LeadOutcomeName, at = new Date().toISOString()): Promise<void> {
  try {
    const record = leadOutcomeRecord(company, outcome, at);
    if (!record) return;
    await appendLine(JSON.stringify(record), record.at);
  } catch (error) {
    logOutcomeFailure(error);
  }
}

/** Desk save. Logs only a review or pipeline change on a card that was already stored. */
export async function recordDeskOutcomeChanges(prior: Company, next: Company, at = new Date().toISOString()): Promise<void> {
  try {
    const priorReview = prior.review ?? "unreviewed";
    const nextReview = next.review ?? "unreviewed";
    if (priorReview !== "approved" && nextReview === "approved") await recordLeadOutcome(next, "approved", at);
    const priorPipe = prior.pipeline ?? "";
    const nextPipe = next.pipeline ?? "";
    if (priorPipe === nextPipe) return;
    if (nextPipe === "replied") await recordLeadOutcome(next, "replied", at);
    if (nextPipe === "booked") await recordLeadOutcome(next, "booked", at);
  } catch (error) {
    logOutcomeFailure(error);
  }
}

/** Cards whose review just became expired-unreviewed. Already-expired cards are left as they were. */
export async function recordReviewExpiry(before: readonly Company[], after: readonly Company[], at: string): Promise<void> {
  try {
    const prior = new Map(before.map((company) => [company.id, company]));
    for (const company of after) {
      const previous = prior.get(company.id);
      if (!previous) continue;
      if ((previous.review ?? "unreviewed") === "expired-unreviewed") continue;
      if (company.review !== "expired-unreviewed") continue;
      await recordLeadOutcome(company, "expired-unreviewed", at);
    }
  } catch (error) {
    logOutcomeFailure(error);
  }
}

/** Opt-out or do-not-contact for one card. The address is not stored. */
export async function recordCardOptOut(cardId: string, domain: string, at = new Date().toISOString()): Promise<void> {
  try {
    const loaded = await loadBook();
    const stored = loaded.storage === "redis" ? loaded.book.companies.find((company) => company.id === cardId) : undefined;
    if (stored) {
      await recordLeadOutcome(stored, "opted-out", at);
      return;
    }
    const id = cardId.trim();
    if (!CARD_ID.test(id)) return;
    const host = normalizeDomain(domain);
    if (!host || host.includes("@")) return;
    await appendLine(JSON.stringify({ cardId: id, domain: host, outcome: "opted-out", at }), at);
  } catch (error) {
    logOutcomeFailure(error);
  }
}

function asRecord(raw: unknown): LeadOutcomeRecord | null {
  const row = typeof raw === "string" ? safeJson(raw) : raw;
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const record = row as Partial<LeadOutcomeRecord>;
  if (typeof record.outcome !== "string" || !OUTCOME_SET.has(record.outcome)) return null;
  if (typeof record.cardId !== "string" || !CARD_ID.test(record.cardId)) return null;
  if (typeof record.domain !== "string" || !record.domain || record.domain.includes("@") || record.domain.length > 200) return null;
  if (typeof record.at !== "string" || record.at.includes("@") || !Number.isFinite(Date.parse(record.at))) return null;
  const next: LeadOutcomeRecord = {
    cardId: record.cardId,
    domain: record.domain,
    outcome: record.outcome as LeadOutcomeName,
    at: record.at,
  };
  if (record.segment === "tech" || record.segment === "energy" || record.segment === "professional" || record.segment === "healthcare") {
    next.segment = record.segment;
  }
  if (typeof record.briefSegment === "string" && BRIEF_SLUG.test(record.briefSegment) && record.briefSegment.length <= 40) {
    next.briefSegment = record.briefSegment;
  }
  if (typeof record.country === "string" && record.country && record.country.length <= 80 && !record.country.includes("@")) {
    next.country = record.country;
  }
  if (record.source === "scout" || record.source === "hunter" || record.source === "hand") next.source = record.source;
  if (typeof record.filedOn === "string" && DAY.test(record.filedOn)) next.filedOn = record.filedOn;
  if (typeof record.revealedOn === "string" && DAY.test(record.revealedOn)) next.revealedOn = record.revealedOn;
  return next;
}

function safeJson(raw: string) {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Lines for one Edmonton month, oldest first. Lines that are not outcome records are skipped. */
export async function readLeadOutcomes(month: string): Promise<LeadOutcomeRecord[]> {
  const redis = await getRedisClient();
  if (!redis) return [];
  const rows = await redis.lrange(leadOutcomeKey(month), 0, -1);
  const outcomes: LeadOutcomeRecord[] = [];
  for (const row of rows) {
    const parsed = asRecord(row);
    if (parsed) outcomes.push(parsed);
  }
  return outcomes;
}
