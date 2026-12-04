/**
 * Consent conflicts. Append-only. A conflict is never edited or deleted.
 * Resolving appends an event. Open means that event list is empty.
 * These records do not replace the human consent record.
 */

import { canadaEmailSource } from "./lead-consent.ts";
import type { Company, ConsentPendingReview, LeadConsent } from "./lead-score.ts";

export const CONSENT_CONFLICT_OPEN = "consent conflict open";
export const CONSENT_LEGACY_UNSTAMPED = "consent needs a staff re-check";
export const CONSENT_RESOLUTIONS = ["keep human record", "new staff check"] as const;

export type ConsentResolution = (typeof CONSENT_RESOLUTIONS)[number];

export type ConsentConflictEvent = {
  resolvedBy: string;
  resolvedAt: string;
  resolution: ConsentResolution;
  reason: string;
};

/**
 * One conflict. The fields below the events list are written once.
 * events only grows. Nothing here is removed.
 */
export type ConsentConflict = {
  id: string;
  cardId: string;
  openedAt: string;
  findingId: string;
  humanRecordedAt: string;
  humanHash: string;
  fields: string[];
  narrows: boolean;
  events: ConsentConflictEvent[];
};

/** An Archer finding that matched the human record. No flag. Append-only. */
export type ConsentConfirmation = {
  id: string;
  cardId: string;
  at: string;
  findingId: string;
  humanRecordedAt: string;
  humanHash: string;
};

export type ConflictFacts = {
  basis: string;
  country: string;
  state: string;
  emailSource: string;
  addressPublished: boolean;
  noUnsolicitedStatement: string;
  optOut: boolean;
};

const FACT_KEYS: (keyof ConflictFacts)[] = [
  "basis",
  "country",
  "state",
  "emailSource",
  "addressPublished",
  "noUnsolicitedStatement",
  "optOut",
];

export function conflictStatus(conflict: ConsentConflict): "open" | "resolved" {
  return conflict.events.length > 0 ? "resolved" : "open";
}

export function openConflicts(conflicts: readonly ConsentConflict[] | undefined): ConsentConflict[] {
  return (conflicts ?? []).filter((conflict) => conflictStatus(conflict) === "open");
}

/** True when Send must stop. An unreadable conflict list fails closed. */
export function sendBlockedByConflict(company: { consentConflicts?: unknown }): boolean {
  try {
    return openConflicts(consentConflictsForSend(company)).length > 0;
  } catch {
    return true;
  }
}

/**
 * Reads the conflict list. A missing list is none.
 * A value that is not an array cannot be trusted, so the caller fails closed.
 */
export function readConsentConflicts(company: { consentConflicts?: unknown }): ConsentConflict[] {
  const raw = company.consentConflicts;
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error("consent conflicts unreadable");
  return raw as ConsentConflict[];
}

let conflictReadForTests: ((company: { consentConflicts?: unknown }) => ConsentConflict[]) | null = null;

/** Tests simulate a conflict-store read error. Production leaves this unset. */
export function useConsentConflictReadForTests(
  hook: ((company: { consentConflicts?: unknown }) => ConsentConflict[]) | null,
) {
  conflictReadForTests = hook;
}

export function consentConflictsForSend(company: { consentConflicts?: unknown }): ConsentConflict[] {
  if (conflictReadForTests) return conflictReadForTests(company);
  return readConsentConflicts(company);
}

export function consentFacts(consent: LeadConsent | undefined, optedOut: boolean): ConflictFacts {
  if (!consent) {
    return {
      basis: "",
      country: "",
      state: "",
      emailSource: "",
      addressPublished: false,
      noUnsolicitedStatement: "",
      optOut: optedOut,
    };
  }
  if (consent.country === "United States") {
    return {
      basis: "",
      country: "United States",
      state: consent.state,
      emailSource: "",
      addressPublished: false,
      noUnsolicitedStatement: "",
      optOut: optedOut,
    };
  }
  const source = canadaEmailSource(consent);
  const basis = source === "Apollo" ? "Apollo" : source.startsWith("https://") ? "https" : "";
  return {
    basis,
    country: "Canada",
    state: "",
    emailSource: source,
    addressPublished: source.startsWith("https://"),
    noUnsolicitedStatement: consent.noUnsolicitedStatement,
    optOut: optedOut,
  };
}

/** Field names that differ. An empty list is a confirmation, not a conflict. */
export function differingConsentFields(human: ConflictFacts, finding: ConflictFacts): string[] {
  return FACT_KEYS.filter((key) => human[key] !== finding[key]);
}

/** Stable hash of the legal record plus its stamp. Not a client-supplied value. */
export function consentRecordHash(consent: LeadConsent | undefined): string {
  const facts = consentFacts(consent, false);
  const payload = JSON.stringify({
    ...facts,
    recordedAt: consent?.recordedAt ?? "",
    writer: consent?.writer ?? "",
  });
  let hash = 2166136261;
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= payload.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function legacyUnstamped(consent: LeadConsent | undefined): boolean {
  if (!consent) return false;
  return !consent.recordedAt || !consent.writer;
}

export function humanConsentWriter(consent: LeadConsent | undefined): boolean {
  return Boolean(consent) && consent?.writer !== "archer";
}

/**
 * Dry-run only. Counts stamped records, legacy records, and history rows where an Archer write sits after a human one.
 * It does not change recordedAt, writer, or history.
 * Write mode is refused until Chris says yes. This function never writes.
 */
export function scanConsentMigration(companies: readonly Company[]): {
  stamped: number;
  legacy: number;
  archerAfterStaff: number;
  wouldMarkMigrated: string[];
  wouldOpen: Array<{ cardId: string; reason: string }>;
  write: false;
} {
  let stamped = 0;
  let legacy = 0;
  let archerAfterStaff = 0;
  const wouldMarkMigrated: string[] = [];
  const wouldOpen: Array<{ cardId: string; reason: string }> = [];
  for (const company of companies) {
    const consent = company.consent;
    if (!consent) continue;
    if (legacyUnstamped(consent)) {
      legacy += 1;
      wouldMarkMigrated.push(company.id);
    } else {
      stamped += 1;
    }
    const history = consent.history ?? [];
    const humanBefore = history.some((entry) => entry.writer && entry.writer !== "archer");
    if (humanBefore && consent.writer === "archer") {
      archerAfterStaff += 1;
      wouldOpen.push({ cardId: company.id, reason: "history shows an Archer write after a human record" });
    }
  }
  return { stamped, legacy, archerAfterStaff, wouldMarkMigrated, wouldOpen, write: false };
}

export function consentMigrationWriteRefused(): { ok: false; error: string } {
  return { ok: false, error: "Migration write waits for Chris. This run does not write." };
}

export type ConflictDraft = {
  findingId: string;
  finding: LeadConsent;
  findingOptedOut: boolean;
  humanOptedOut: boolean;
  narrows: boolean;
};

export function conflictFromFinding(
  company: Company,
  draft: ConflictDraft,
  nowIso: string,
): { conflict?: ConsentConflict; confirmation?: ConsentConfirmation } {
  const human = company.consent;
  const fields = differingConsentFields(
    consentFacts(human, draft.humanOptedOut),
    consentFacts(draft.finding, draft.findingOptedOut),
  );
  const humanRecordedAt = human?.recordedAt ?? "";
  const humanHash = consentRecordHash(human);
  if (fields.length === 0) {
    return {
      confirmation: {
        id: crypto.randomUUID(),
        cardId: company.id,
        at: nowIso,
        findingId: draft.findingId,
        humanRecordedAt,
        humanHash,
      },
    };
  }
  return {
    conflict: {
      id: crypto.randomUUID(),
      cardId: company.id,
      openedAt: nowIso,
      findingId: draft.findingId,
      humanRecordedAt,
      humanHash,
      fields,
      narrows: draft.narrows,
      events: [],
    },
  };
}

export function appendConflict(company: Company, conflict: ConsentConflict): ConsentConflict[] {
  return [...(company.consentConflicts ?? []), conflict];
}

export function appendConfirmation(company: Company, confirmation: ConsentConfirmation): ConsentConfirmation[] {
  return [...(company.consentConfirmations ?? []), confirmation];
}

export function findingForConflict(
  pending: readonly ConsentPendingReview[] | undefined,
  conflict: ConsentConflict,
): ConsentPendingReview | undefined {
  return pending?.find((entry) => entry.id === conflict.findingId);
}
