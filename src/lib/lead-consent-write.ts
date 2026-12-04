/**
 * The only write that may change a card's consent.
 * It holds the book lock, re-reads that card, and patches consent on that card alone.
 * History is append-only and unbounded. This file does not cap or trim it.
 */

import {
  LEADS_KEY,
  acquireBookLock,
  getRedisClient,
  parseBook,
  releaseBookLock,
  type LeadsBook,
} from "./leads-book.ts";
import type { Company, ConsentHistoryEntry, LeadConsent } from "./lead-score.ts";

export const CONSENT_CHANGED = "changed, reload" as const;
export const CONSENT_UNKNOWN_CARD = "Unknown card.";
export const CONSENT_NOT_SAVED = "The consent record was not saved.";

export type StampedConsentResult =
  | { ok: true; book: LeadsBook; consent: LeadConsent }
  | { ok: false; field: string }
  | { ok: false; reason: typeof CONSENT_CHANGED }
  | { ok: false; error: string };

let consentNow: () => string = () => new Date().toISOString();
let beforeConsentCommit: (() => Promise<void>) | null = null;

/** Tests inject the clock used for recordedAt. Production uses the real clock. */
export function useConsentClockForTests(clock: (() => string) | null) {
  consentNow = clock ?? (() => new Date().toISOString());
}

/**
 * Tests hold the book lock after the stored card is read and before the write.
 * Production never sets this.
 */
export function useBeforeConsentCommitForTests(hook: (() => Promise<void>) | null) {
  beforeConsentCommit = hook;
}

export async function writeStampedCardConsent(input: {
  cardId: string;
  writer: string;
  /**
   * recordedAt the caller last read.
   * "" means they saw no stamped record.
   * null skips compare-and-set. Archer uses null and appends to the stored record.
   */
  expectedRecordedAt: string | null;
  consentFor: (company: Company) => { ok: true; consent: LeadConsent } | { ok: false; field: string };
}): Promise<StampedConsentResult> {
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "Redis is not configured" };
  const cardId = input.cardId.trim();
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) return { ok: false, error: "Lead book is busy" };
  try {
    // Re-read under the lock. History is built from this card, not from a snapshot taken before the lock.
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    const company = current.companies.find((item) => item.id === cardId);
    if (!company) return { ok: false, error: CONSENT_UNKNOWN_CARD };

    const written = input.consentFor(company);
    if (!written.ok) return { ok: false, field: written.field };

    // Compare-and-set. A desk tab holding an older consent cannot overwrite a newer one.
    const storedVersion = company.consent?.recordedAt ?? "";
    if (input.expectedRecordedAt !== null && input.expectedRecordedAt !== storedVersion) {
      return { ok: false, reason: CONSENT_CHANGED };
    }

    if (beforeConsentCommit) await beforeConsentCommit();

    const recordedAt = consentNow();
    const consent = stampConsent(written.consent, company.consent, recordedAt, input.writer);
    // Patch this card's consent on the book just read. Do not write a snapshot from before the lock.
    const companies = current.companies.map((item) => (item.id === cardId ? { ...item, consent } : item));
    const next: LeadsBook = { ...current, companies };
    await redis.set(LEADS_KEY, next);

    // The card must still be there, and the stored recordedAt must be the one just written.
    const stored = parseBook(await redis.get<unknown>(LEADS_KEY));
    const saved = stored.companies.find((item) => item.id === cardId);
    if (!saved?.consent || saved.consent.recordedAt !== recordedAt) {
      return { ok: false, error: CONSENT_NOT_SAVED };
    }
    return { ok: true, book: stored, consent: saved.consent };
  } finally {
    await releaseBookLock(redis, token);
  }
}

function priorEntries(consent: LeadConsent | undefined): ConsentHistoryEntry[] {
  const history = consent?.history;
  if (!Array.isArray(history)) return [];
  // Copy every stored entry. History is unbounded: do not drop, cap, or trim.
  return [...history];
}

function historySnapshot(consent: LeadConsent): ConsentHistoryEntry {
  if (consent.country === "Canada") {
    const entry: ConsentHistoryEntry = {
      country: "Canada",
      checkedOn: consent.checkedOn,
      noUnsolicitedStatement: consent.noUnsolicitedStatement,
      roleFit: consent.roleFit,
    };
    if (consent.emailSource) entry.emailSource = consent.emailSource;
    if (consent.publishedEmailUrl) entry.publishedEmailUrl = consent.publishedEmailUrl;
    if (consent.recordedAt) entry.recordedAt = consent.recordedAt;
    if (consent.writer) entry.writer = consent.writer;
    return entry;
  }
  const entry: ConsentHistoryEntry = { country: "United States", state: consent.state };
  if (consent.recordedAt) entry.recordedAt = consent.recordedAt;
  if (consent.writer) entry.writer = consent.writer;
  return entry;
}

/**
 * Appends the stored record and stamps recordedAt and writer from the server.
 * History is append-only and unbounded. Nothing here caps or trims it.
 */
function stampConsent(next: LeadConsent, previous: LeadConsent | undefined, recordedAt: string, writer: string): LeadConsent {
  const history = priorEntries(previous);
  if (previous) history.push(historySnapshot(previous));
  if (next.country === "Canada") {
    const canada: LeadConsent = { ...next, recordedAt, writer };
    if (history.length > 0) canada.history = history;
    return canada;
  }
  const united: LeadConsent = { ...next, recordedAt, writer };
  if (history.length > 0) united.history = history;
  return united;
}
