/**
 * Consent conflicts. Append-only. A conflict is never edited or deleted.
 * Resolving appends an event. Open means no valid staff resolve event.
 * These records do not replace the human consent record.
 */

import { canadaEmailSource } from "./lead-consent.ts";
import type { Company, ConsentPendingReview, LeadConsent } from "./lead-score.ts";

export const CONSENT_CONFLICT_OPEN = "consent conflict open";
export { CONSENT_LEGACY_UNSTAMPED } from "./lead-consent.ts";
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
  /** Staff facts at the time the conflict opened. The staff consent record itself is not replaced. */
  human?: ConflictFacts;
  /** Archer's facts at the time the conflict opened, including values that differ from the staff record. */
  finding?: ConflictFacts;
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
  /** Set when this confirmation repeats a finding that an already-resolved conflict already recorded. */
  conflictId?: string;
};

export type ConflictFacts = {
  basis: string;
  country: string;
  state: string;
  emailSource: string;
  addressPublished: boolean;
  noUnsolicitedStatement: string;
  optOut: boolean;
  /** Apollo person or organization id. Compared only when both records are already Apollo. */
  apolloId: string;
  /** ISO calendar date the Apollo row was pulled. */
  pulledOn: string;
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

/** A resolve counts only when staff wrote it, with a resolution and a reason. Archer and blank events do not. */
function validResolveEvent(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const row = event as Record<string, unknown>;
  const writer = typeof row.resolvedBy === "string" ? row.resolvedBy.trim() : "";
  const reason = typeof row.reason === "string" ? row.reason.trim() : "";
  const at = typeof row.resolvedAt === "string" ? row.resolvedAt.trim() : "";
  return (
    writer.length > 0 &&
    writer !== "archer" &&
    reason.length > 0 &&
    at.length > 0 &&
    (row.resolution === "keep human record" || row.resolution === "new staff check")
  );
}

/**
 * Resolved only when a full staff event is present.
 * A missing or non-array event list is unreadable and blocks Send.
 * "x", [null], and {length:1} stay open or unreadable. A list length is not a resolution.
 */
export function conflictStatus(conflict: { events?: unknown }): "open" | "resolved" | "unreadable" {
  if (!Array.isArray(conflict.events)) return "unreadable";
  return conflict.events.some((event) => validResolveEvent(event)) ? "resolved" : "open";
}

export function openConflicts(conflicts: readonly ConsentConflict[] | undefined): ConsentConflict[] {
  return (conflicts ?? []).filter((conflict) => conflictStatus(conflict) !== "resolved");
}

/** True when Send must stop. An unreadable conflict list fails closed. */
export function sendBlockedByConflict(company: { consentConflicts?: unknown }): boolean {
  try {
    return openConflicts(consentConflictsForSend(company)).length > 0;
  } catch {
    return true;
  }
}

/** Staff see this when a delete or a replace would drop a card whose consent logs are not an empty list. */
export const CONSENT_LOG_REMOVAL_REFUSED =
  "This card was not removed. Its consent conflict, confirmation, or pending-review log is still on file or could not be read.";

/** Replace refusals add this after the reason and before the organization names. The book was not written. */
export class ConsentLogRemovalError extends Error {
  readonly names: string[];

  constructor(names: readonly string[]) {
    super(`${CONSENT_LOG_REMOVAL_REFUSED} Nothing was saved. ${names.join(", ")}.`);
    this.name = "ConsentLogRemovalError";
    this.names = [...names];
  }
}

const REMOVAL_LOG_KEYS = ["consentConflicts", "consentConfirmations", "consentPendingReview"] as const;

/**
 * True when a card must stay. A missing log is empty. An empty array is readable.
 * A non-empty list, or a value that is not an array, fails closed.
 */
export function consentLogBlocksRemoval(company: {
  consentConflicts?: unknown;
  consentConfirmations?: unknown;
  consentPendingReview?: unknown;
}): boolean {
  for (const key of REMOVAL_LOG_KEYS) {
    if (!Object.hasOwn(company, key)) continue;
    const value = company[key];
    if (value == null) continue;
    if (!Array.isArray(value) || value.length > 0) return true;
  }
  return false;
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
      apolloId: "",
      pulledOn: "",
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
      apolloId: "",
      pulledOn: "",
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
    noUnsolicitedStatement: consent.noUnsolicitedStatement ?? "",
    optOut: optedOut,
    apolloId: consent.apolloId || consent.source || "",
    pulledOn: consent.pulledOn || "",
  };
}

/** Field names that differ. An empty list is a confirmation, not a conflict. */
export function differingConsentFields(human: ConflictFacts, finding: ConflictFacts): string[] {
  const fields = FACT_KEYS.filter((key) => human[key] !== finding[key]);
  // A new Apollo person or pull date disagrees with a record that is already Apollo.
  // An https record does not pick these up: its email source already differs.
  if (human.basis === "Apollo" && finding.basis === "Apollo") {
    if (human.apolloId !== finding.apolloId) fields.push("apolloId");
    if (human.pulledOn !== finding.pulledOn) fields.push("pulledOn");
  }
  return fields;
}

export const CONSENT_FACT_LABELS: Record<keyof ConflictFacts, string> = {
  basis: "Basis",
  country: "Country",
  state: "State",
  emailSource: "Published email URL",
  addressPublished: "Address published",
  noUnsolicitedStatement: "No unsolicited statement",
  optOut: "Opt-out",
  apolloId: "Apollo id",
  pulledOn: "Pull date",
};

/** The desk reason field. The server refuses anything longer. */
export const CONSENT_REASON_MAX = 500;

/** Canonical JSON of the full record, including roleFit, checkedOn, and history. */
export function consentHashPayload(consent: LeadConsent | undefined): string {
  const history = (consent?.history ?? []).map((entry) => ({
    country: entry.country,
    emailSource: entry.emailSource ?? "",
    publishedEmailUrl: entry.publishedEmailUrl ?? "",
    checkedOn: entry.checkedOn ?? "",
    noUnsolicitedStatement: entry.noUnsolicitedStatement ?? "",
    roleFit: entry.roleFit ?? "",
    state: entry.state ?? "",
    recordedAt: entry.recordedAt ?? "",
    writer: entry.writer ?? "",
  }));
  if (consent?.country === "United States") {
    return JSON.stringify({
      country: "United States",
      state: consent.state,
      emailSource: "",
      publishedEmailUrl: "",
      checkedOn: "",
      noUnsolicitedStatement: "",
      roleFit: "",
      recordedAt: consent.recordedAt ?? "",
      writer: consent.writer ?? "",
      history,
    });
  }
  return JSON.stringify({
    country: consent?.country ?? "",
    state: "",
    emailSource: consent && "emailSource" in consent ? (consent.emailSource ?? "") : "",
    publishedEmailUrl: consent && "publishedEmailUrl" in consent ? (consent.publishedEmailUrl ?? "") : "",
    checkedOn: consent && "checkedOn" in consent ? consent.checkedOn : "",
    noUnsolicitedStatement: consent && "noUnsolicitedStatement" in consent ? consent.noUnsolicitedStatement : "",
    roleFit: consent && "roleFit" in consent ? consent.roleFit : "",
    recordedAt: consent?.recordedAt ?? "",
    writer: consent?.writer ?? "",
    history,
  });
}

/** SHA-256 of the full canonical record. Pure JS so the desk bundle does not import node:crypto. */
export function consentRecordHash(consent: LeadConsent | undefined): string {
  return sha256Hex(consentHashPayload(consent));
}

function rotr(value: number, bits: number) {
  return (value >>> bits) | (value << (32 - bits));
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(message: string): string {
  const data = new TextEncoder().encode(message);
  const bitLength = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) w[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotr(w[index - 15] ?? 0, 7) ^ rotr(w[index - 15] ?? 0, 18) ^ ((w[index - 15] ?? 0) >>> 3);
      const s1 = rotr(w[index - 2] ?? 0, 17) ^ rotr(w[index - 2] ?? 0, 19) ^ ((w[index - 2] ?? 0) >>> 10);
      w[index] = ((w[index - 16] ?? 0) + s0 + (w[index - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[index] ?? 0) + (w[index] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, "0")).join("");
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
  historyWithoutWriter: number;
  wouldMarkMigrated: string[];
  wouldOpen: Array<{ cardId: string; reason: string }>;
  write: false;
} {
  let stamped = 0;
  let legacy = 0;
  let archerAfterStaff = 0;
  let historyWithoutWriter = 0;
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
    for (const entry of history) {
      if (!entry.writer?.trim()) historyWithoutWriter += 1;
    }
    const humanBefore = history.some((entry) => entry.writer && entry.writer !== "archer");
    if (humanBefore && consent.writer === "archer") {
      archerAfterStaff += 1;
      wouldOpen.push({ cardId: company.id, reason: "history shows an Archer write after a human record" });
    }
  }
  return { stamped, legacy, archerAfterStaff, historyWithoutWriter, wouldMarkMigrated, wouldOpen, write: false };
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
  sourceUrl: string;
  quote: string;
};

function sameOptional(left: string | undefined, right: string | undefined) {
  if (left == null || right == null) return true;
  return left === right;
}

function sameFacts(left: ConflictFacts, right: ConflictFacts) {
  if (!FACT_KEYS.every((key) => left[key] === right[key])) return false;
  return sameOptional(left.apolloId, right.apolloId) && sameOptional(left.pulledOn, right.pulledOn);
}

function sameFields(left: readonly string[], right: readonly string[]) {
  return [...left].sort().join("\0") === [...right].sort().join("\0");
}

/**
 * A repeat of the same differing finding, source, and quote, against an unchanged governing record.
 * A resolved match confirms that resolution. An open match is the same conflict again and must not be reopened.
 */
function findingMatch(
  company: Company,
  draft: ConflictDraft,
  fields: string[],
  humanFacts: ConflictFacts,
  findingFacts: ConflictFacts,
  humanRecordedAt: string,
  humanHash: string,
  status: "open" | "resolved",
): ConsentConflict | undefined {
  let match: ConsentConflict | undefined;
  for (const conflict of company.consentConflicts ?? []) {
    if (conflictStatus(conflict) !== status) continue;
    if (conflict.humanRecordedAt !== humanRecordedAt || conflict.humanHash !== humanHash) continue;
    if (!conflict.finding || !conflict.human) continue;
    if (!sameFields(conflict.fields, fields)) continue;
    if (!sameFacts(conflict.finding, findingFacts) || !sameFacts(conflict.human, humanFacts)) continue;
    const prior = findingForConflict(company.consentPendingReview, conflict);
    if (!prior || prior.sourceUrl !== draft.sourceUrl || prior.quote !== draft.quote) continue;
    match = conflict;
  }
  return match;
}

export function conflictFromFinding(
  company: Company,
  draft: ConflictDraft,
  nowIso: string,
): { conflict?: ConsentConflict; confirmation?: ConsentConfirmation; duplicateOpen?: true } {
  const human = company.consent;
  const humanFacts = consentFacts(human, draft.humanOptedOut);
  const findingFacts = consentFacts(draft.finding, draft.findingOptedOut);
  const fields = differingConsentFields(humanFacts, findingFacts);
  const humanRecordedAt = human?.recordedAt ?? "";
  const humanHash = consentRecordHash(human);
  const open = fields.length
    ? findingMatch(company, draft, fields, humanFacts, findingFacts, humanRecordedAt, humanHash, "open")
    : undefined;
  if (open) return { duplicateOpen: true };
  const linked = fields.length
    ? findingMatch(company, draft, fields, humanFacts, findingFacts, humanRecordedAt, humanHash, "resolved")
    : undefined;
  if (fields.length === 0 || linked) {
    return {
      confirmation: {
        id: crypto.randomUUID(),
        cardId: company.id,
        at: nowIso,
        findingId: draft.findingId,
        humanRecordedAt,
        humanHash,
        ...(linked ? { conflictId: linked.id } : {}),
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
      human: humanFacts,
      finding: findingFacts,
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
