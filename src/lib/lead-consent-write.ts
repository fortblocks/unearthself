/**
 * The only write that may change a card's consent.
 * It holds the book lock, re-reads that card, and patches consent on that card alone.
 * History is append-only and unbounded. This file does not cap or trim it.
 * The lock token is checked again in the same Redis call that writes the book.
 * The lock TTL is 15 seconds. A holder that pauses longer than that loses the lock, and the write does not land.
 * There is no second fence beyond that token.
 */

import {
  appendConfirmation,
  appendConflict,
  conflictFromFinding,
  conflictStatus,
  CONSENT_REASON_MAX,
  CONSENT_RESOLUTIONS,
  type ConsentResolution,
} from "./consent-conflict.ts";
import { consentHasHumanField, creditArcherWrote, evidenceForArcherStamp, readArcherEvidence, staffFieldEvidence } from "./lead-consent.ts";
import { consentNowIso, nextRecordedAt, useConsentClockForTests } from "./lead-consent-clock.ts";
import {
  LEADS_KEY,
  LEADS_LOCK_KEY,
  acquireBookLock,
  getRedisClient,
  parseBook,
  releaseBookLock,
  type LeadsBook,
  type LeadsRedis,
} from "./leads-book.ts";
import type { Company, ConsentFieldName, ConsentHistoryEntry, ConsentPendingReview, LeadConsent } from "./lead-score.ts";

export { useConsentClockForTests };

export const CONSENT_CHANGED = "changed, reload" as const;
export const CONSENT_STAFF_RECORD = "staff record present" as const;
export const CONSENT_UNKNOWN_CARD = "Unknown card.";
export const CONSENT_NOT_SAVED = "The consent record was not saved.";

/**
 * Sets the book only when KEYS[1] is still this lock token.
 * The marker consent-fence is how the test Redis tells this script from the lock release.
 */
export const CONSENT_FENCE_SCRIPT = `
-- consent-fence
if redis.call("get", KEYS[1]) == ARGV[1] then
  redis.call("set", KEYS[2], ARGV[2])
  return 1
end
return 0
`;

export type PendingReviewDraft = {
  sourceUrl: string;
  quote: string;
  checkedOn: string;
  narrows: boolean;
};

export type StampedConsentResult =
  | { ok: true; book: LeadsBook; consent: LeadConsent }
  | { ok: false; field: string; message?: string }
  | { ok: false; reason: typeof CONSENT_CHANGED }
  | { ok: false; reason: typeof CONSENT_STAFF_RECORD }
  | { ok: false; error: string };

let beforeConsentCommit: (() => Promise<void>) | null = null;
let consentRelease: ((redis: LeadsRedis, token: string) => Promise<void>) | null = null;

/**
 * Tests hold the book lock after the stored card is read and before the write.
 * Production never sets this.
 */
export function useBeforeConsentCommitForTests(hook: (() => Promise<void>) | null) {
  beforeConsentCommit = hook;
}

/** Tests make lock release throw after a write that already landed. Production never sets this. */
export function useConsentReleaseForTests(hook: ((redis: LeadsRedis, token: string) => Promise<void>) | null) {
  consentRelease = hook;
}

export async function writeStampedCardConsent(input: {
  cardId: string;
  writer: string;
  /**
   * recordedAt the caller last read.
   * "" means they saw no stamped record.
   * null skips compare-and-set. Archer uses null.
   * Archer does not replace a record whose writer is not "archer".
   */
  expectedRecordedAt: string | null;
  consentFor: (company: Company) => { ok: true; consent: LeadConsent } | { ok: false; field: string };
  /** Archer supplies this when the stored record belongs to a person. It is not written into consent. */
  pendingReview?: PendingReviewDraft;
  /**
   * Compared with the human record under the lock.
   * A difference appends a conflict. A match appends a confirmation. Neither replaces the gate record.
   */
  conflict?: { findingOptedOut: boolean; humanOptedOut: boolean; narrows: boolean };
  /**
   * Archer's page and date for the fields this stamp changes. Both must be present, and the date must
   * equal checkedOn. An https email source must equal the page. An Apollo email source already on the
   * card keeps the person id and pull date, and the page is stored on the other fields. Hunter does not use this argument.
   * Staff evidence is taken from an https email source on the save.
   */
  evidence?: unknown;
}): Promise<StampedConsentResult> {
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "Redis is not configured" };
  const cardId = input.cardId.trim();
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) return { ok: false, error: "Lead book is busy" };
  let result: StampedConsentResult = { ok: false, error: CONSENT_NOT_SAVED };
  try {
    // Re-read under the lock. History is built from this card, not from a snapshot taken before the lock.
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    const company = current.companies.find((item) => item.id === cardId);
    if (!company) {
      result = { ok: false, error: CONSENT_UNKNOWN_CARD };
      return result;
    }

    const written = input.consentFor(company);
    if (!written.ok) {
      result = { ok: false, field: written.field };
      return result;
    }
    let consentBody = written.consent;
    if (input.writer === "archer") {
      consentBody = creditArcherWrote(consentBody, company.consent);
      const evidence = readArcherEvidence(input.evidence, consentBody, company);
      if (!evidence.ok) {
        result = { ok: false, field: evidence.field, message: evidence.message };
        return result;
      }
      if (evidence.pageUrl) consentBody = evidenceForArcherStamp(consentBody, { pageUrl: evidence.pageUrl, checkedOn: evidence.checkedOn });
    } else if (input.writer !== "hunter") {
      const staff = staffFieldEvidence(consentBody);
      if (staff) consentBody = { ...consentBody, evidence: staff };
    }

    if (input.writer === "archer" && staffConsentPresent(company.consent)) {
      result = await keepStaffRecord(redis, token, current, company, consentBody, input.pendingReview, input.conflict);
      return result;
    }

    // Compare-and-set. A desk tab holding an older consent cannot overwrite a newer one.
    const storedVersion = company.consent?.recordedAt ?? "";
    if (input.expectedRecordedAt !== null && input.expectedRecordedAt !== storedVersion) {
      result = { ok: false, reason: CONSENT_CHANGED };
      return result;
    }

    if (beforeConsentCommit) await beforeConsentCommit();

    const recordedAt = nextRecordedAt(company.consent?.recordedAt, consentNowIso());
    const consent = stampConsentRecord(consentBody, company.consent, recordedAt, input.writer);
    // Patch this card's consent on the book just read. Do not write a snapshot from before the lock.
    const companies = current.companies.map((item) => (item.id === cardId ? { ...item, consent } : item));
    const next: LeadsBook = { ...current, companies };
    if (!(await commitBook(redis, token, next))) {
      result = { ok: false, error: "Lead book is busy" };
      return result;
    }

    // The card must still be there, and the stored recordedAt must be the one just written.
    const stored = parseBook(await redis.get<unknown>(LEADS_KEY));
    const saved = stored.companies.find((item) => item.id === cardId);
    if (!saved?.consent || saved.consent.recordedAt !== recordedAt) {
      result = { ok: false, error: CONSENT_NOT_SAVED };
      return result;
    }
    result = { ok: true, book: stored, consent: saved.consent };
    return result;
  } finally {
    try {
      if (consentRelease) await consentRelease(redis, token);
      else await releaseBookLock(redis, token);
    } catch (error) {
      // The write already finished. A failed release must not turn a saved record into a failure.
      console.warn(
        JSON.stringify({
          consent: "lock-release-failed",
          cardId,
          error: error instanceof Error ? error.message : "release failed",
        }),
      );
    }
  }
}

/** The newest server stamp on the gate record or a pending entry. Pending stamps stay after it. */
function latestRecordedAt(company: Company): string | undefined {
  const stamps = [company.consent?.recordedAt, ...(company.consentPendingReview ?? []).map((entry) => entry.recordedAt)].filter(
    (stamp): stamp is string => typeof stamp === "string" && stamp.length > 0,
  );
  return stamps.reduce<string | undefined>((latest, stamp) => (latest == null || stamp > latest ? stamp : latest), undefined);
}

function staffConsentPresent(consent: LeadConsent | undefined) {
  return consentHasHumanField(consent);
}

/**
 * Leaves the gate record and its history untouched.
 * Appends one pending-review entry. That list is append-only and unbounded, and it is not consent history.
 */
async function keepStaffRecord(
  redis: LeadsRedis,
  token: string,
  current: LeadsBook,
  company: Company,
  finding: LeadConsent,
  draft: PendingReviewDraft | undefined,
  conflictDraft: { findingOptedOut: boolean; humanOptedOut: boolean; narrows: boolean } | undefined,
): Promise<StampedConsentResult> {
  const gate = company.consent;
  const recordedAt = nextRecordedAt(latestRecordedAt(company), consentNowIso());
  const entry: ConsentPendingReview = {
    id: crypto.randomUUID(),
    sourceUrl: draft?.sourceUrl ?? "",
    quote: draft?.quote ?? "",
    checkedOn: draft?.checkedOn || (finding.country === "Canada" ? finding.checkedOn : "") || "",
    recordedAt,
    writer: "archer",
    narrows: draft?.narrows === true,
    country: finding.country,
    ...(finding.country === "Canada"
      ? {
          emailSource: finding.emailSource,
          noUnsolicitedStatement: finding.noUnsolicitedStatement,
          roleFit: finding.roleFit,
        }
      : { state: finding.state }),
  };
  // Copy the stored list and append. Never drop or rewrite an earlier pending entry.
  const pending = [...(company.consentPendingReview ?? []), entry];
  const compared = conflictDraft
    ? conflictFromFinding(
        { ...company, consentPendingReview: pending },
        {
          findingId: entry.id,
          finding,
          findingOptedOut: conflictDraft.findingOptedOut,
          humanOptedOut: conflictDraft.humanOptedOut,
          narrows: conflictDraft.narrows,
          sourceUrl: entry.sourceUrl,
          quote: entry.quote,
        },
        recordedAt,
      )
    : {};
  if (compared.duplicateOpen) {
    console.warn(
      JSON.stringify({
        consent: CONSENT_STAFF_RECORD,
        cardId: company.id,
        writer: gate?.writer ?? "",
      }),
    );
    return { ok: false, reason: CONSENT_STAFF_RECORD };
  }
  const conflicts = compared.conflict ? appendConflict(company, compared.conflict) : company.consentConflicts;
  const confirmations = compared.confirmation
    ? appendConfirmation(company, compared.confirmation)
    : company.consentConfirmations;
  const companies = current.companies.map((item) =>
    item.id === company.id
      ? {
          ...item,
          consent: gate,
          consentPendingReview: pending,
          ...(conflicts ? { consentConflicts: conflicts } : {}),
          ...(confirmations ? { consentConfirmations: confirmations } : {}),
        }
      : item,
  );
  console.warn(
    JSON.stringify({
      consent: CONSENT_STAFF_RECORD,
      cardId: company.id,
      writer: gate?.writer ?? "",
    }),
  );
  if (!(await commitBook(redis, token, { ...current, companies }))) {
    return { ok: false, error: "Lead book is busy" };
  }
  const stored = parseBook(await redis.get<unknown>(LEADS_KEY));
  const saved = stored.companies.find((item) => item.id === company.id);
  const last = saved?.consentPendingReview?.at(-1);
  const conflictLanded = !compared.conflict || saved?.consentConflicts?.at(-1)?.id === compared.conflict.id;
  const confirmationLanded =
    !compared.confirmation || saved?.consentConfirmations?.at(-1)?.id === compared.confirmation.id;
  if (
    !saved ||
    !sameConsent(saved.consent, gate) ||
    last?.recordedAt !== recordedAt ||
    last.writer !== "archer" ||
    !conflictLanded ||
    !confirmationLanded
  ) {
    return { ok: false, error: CONSENT_NOT_SAVED };
  }
  return { ok: false, reason: CONSENT_STAFF_RECORD };
}

function sameConsent(stored: LeadConsent | undefined, gate: LeadConsent | undefined) {
  return JSON.stringify(stored ?? null) === JSON.stringify(gate ?? null);
}

async function commitBook(redis: LeadsRedis, token: string, book: LeadsBook) {
  if (typeof redis.eval !== "function") return false;
  const wrote = await redis.eval(CONSENT_FENCE_SCRIPT, [LEADS_LOCK_KEY, LEADS_KEY], [token, JSON.stringify(book)]);
  return Number(wrote) === 1;
}

function priorEntries(consent: LeadConsent | undefined): ConsentHistoryEntry[] {
  const history = consent?.history;
  if (!Array.isArray(history)) return [];
  // Copy every stored entry. History is unbounded: do not drop, cap, or trim.
  return [...history];
}

function copyStampMeta(entry: ConsentHistoryEntry, consent: LeadConsent) {
  if (consent.recordedAt) entry.recordedAt = consent.recordedAt;
  if (consent.writer) entry.writer = consent.writer;
  if (consent.source) entry.source = consent.source;
  if (consent.apolloId) entry.apolloId = consent.apolloId;
  if (consent.pulledOn) entry.pulledOn = consent.pulledOn;
  if (Array.isArray(consent.wrote)) entry.wrote = [...consent.wrote];
  if (consent.reason) entry.reason = consent.reason;
  if (consent.evidence) {
    const evidence: NonNullable<ConsentHistoryEntry["evidence"]> = {};
    for (const field of Object.keys(consent.evidence) as ConsentFieldName[]) {
      const proof = consent.evidence[field];
      if (proof) evidence[field] = { ...proof };
    }
    entry.evidence = evidence;
  }
}

function historySnapshot(consent: LeadConsent): ConsentHistoryEntry {
  if (consent.country === "Canada") {
    const entry: ConsentHistoryEntry = { country: "Canada" };
    if (consent.emailSource) entry.emailSource = consent.emailSource;
    if (consent.publishedEmailUrl) entry.publishedEmailUrl = consent.publishedEmailUrl;
    if (consent.checkedOn) entry.checkedOn = consent.checkedOn;
    if (consent.noUnsolicitedStatement) entry.noUnsolicitedStatement = consent.noUnsolicitedStatement;
    if (consent.roleFit) entry.roleFit = consent.roleFit;
    copyStampMeta(entry, consent);
    return entry;
  }
  const entry: ConsentHistoryEntry = { country: "United States", state: consent.state };
  copyStampMeta(entry, consent);
  return entry;
}

export type ResolveConflictResult =
  | { ok: true; book: LeadsBook }
  | { ok: false; error: string };

/**
 * Staff only. Appends one resolve event. Does not change the conflict's original fields,
 * the human consent record, or the Archer finding. Archer cannot call this.
 */
/** Drops zero-width characters, then Unicode whitespace. A reason of only those is blank. */
export function consentReasonText(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF\u2060]/g, "").trim();
}

export async function resolveConsentConflictRecord(input: {
  cardId: string;
  conflictId: string;
  resolution: string;
  reason: string;
  writer: string;
}): Promise<ResolveConflictResult> {
  const reason = consentReasonText(input.reason);
  const writer = input.writer.trim();
  if (!reason) return { ok: false, error: "A reason is required." };
  if (reason.length > CONSENT_REASON_MAX) return { ok: false, error: "Reason is too long." };
  if (!writer || writer === "archer") return { ok: false, error: "Only staff can resolve a consent conflict." };
  if (!CONSENT_RESOLUTIONS.includes(input.resolution as ConsentResolution)) {
    return { ok: false, error: "Unknown resolution." };
  }
  const resolution = input.resolution as ConsentResolution;
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "Redis is not configured" };
  const cardId = input.cardId.trim();
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) return { ok: false, error: "Lead book is busy" };
  try {
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    const company = current.companies.find((item) => item.id === cardId);
    const conflicts = company?.consentConflicts ?? [];
    const index = conflicts.findIndex((item) => item.id === input.conflictId);
    const conflict = index >= 0 ? conflicts[index] : undefined;
    if (!company || !conflict) return { ok: false, error: "Unknown conflict." };
    if (!Array.isArray(conflict.events)) return { ok: false, error: "The conflict record could not be read." };
    if (conflictStatus(conflict) === "resolved") return { ok: false, error: "Already resolved." };
    if (resolution === "new staff check" && !((company.consent?.recordedAt ?? "") > conflict.humanRecordedAt)) {
      return { ok: false, error: "Record a new staff check before this resolution." };
    }
    const nextConflicts = conflicts.map((item, itemIndex) =>
      itemIndex === index
        ? {
            ...item,
            events: [
              ...item.events,
              { resolvedBy: writer, resolvedAt: consentNowIso(), resolution, reason },
            ],
          }
        : item,
    );
    if (nextConflicts.length < conflicts.length) return { ok: false, error: "The conflict log was not saved." };
    const companies = current.companies.map((item) =>
      item.id === cardId ? { ...item, consent: company.consent, consentConflicts: nextConflicts } : item,
    );
    if (!(await commitBook(redis, token, { ...current, companies }))) return { ok: false, error: "Lead book is busy" };
    const stored = parseBook(await redis.get<unknown>(LEADS_KEY));
    const saved = stored.companies.find((item) => item.id === cardId);
    const savedConflict = saved?.consentConflicts?.find((item) => item.id === conflict.id);
    if (
      !savedConflict ||
      savedConflict.events.length !== conflict.events.length + 1 ||
      savedConflict.fields.join() !== conflict.fields.join() ||
      !sameConsent(saved?.consent, company.consent)
    ) {
      return { ok: false, error: "The conflict log was not saved." };
    }
    return { ok: true, book: stored };
  } finally {
    try {
      await releaseBookLock(redis, token);
    } catch (error) {
      console.warn(
        JSON.stringify({
          consent: "lock-release-failed",
          cardId,
          error: error instanceof Error ? error.message : "release failed",
        }),
      );
    }
  }
}

/**
 * Appends the stored record and stamps recordedAt and writer from the server.
 * History is append-only and unbounded. Nothing here caps or trims it.
 */
export function stampConsentRecord(next: LeadConsent, previous: LeadConsent | undefined, recordedAt: string, writer: string): LeadConsent {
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
