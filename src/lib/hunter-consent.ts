/**
 * Hunter's consent write at filing.
 * A US organization state is stamped only from Apollo's organization object.
 * A Canadian Apollo email stamps the email source and, when the Apollo basis supports them,
 * the pull date, the no-prohibition line, and one legal role line. Blanks only.
 * A field a person or Archer already wrote is left as it is. A different Apollo value is a conflict.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import { apolloLegalLines } from "./apollo-consent.ts";
import {
  appendConfirmation,
  appendConflict,
  conflictFromFinding,
  conflictStatus,
} from "./consent-conflict.ts";
import {
  APOLLO_EMAIL_SOURCE,
  APOLLO_STATE_UNKNOWN,
  HUNTER_CONSENT_WRITER,
  canadaEmailSource,
  canonicalUsState,
  consentFieldOwner,
} from "./lead-consent.ts";
import { consentNowIso, nextRecordedAt } from "./lead-consent-clock.ts";
import { CONSENT_FENCE_SCRIPT, stampConsentRecord } from "./lead-consent-write.ts";
import {
  LEADS_KEY,
  LEADS_LOCK_KEY,
  acquireBookLock,
  getRedisClient,
  parseBook,
  releaseBookLock,
} from "./leads-book.ts";
import type { CanadaConsent, Company, ConsentEvidence, ConsentEvidenceMap, ConsentPendingReview, LeadConsent, UnitedStatesConsent } from "./lead-score.ts";

export const APOLLO_ONLY_FLAG = "Apollo only";
/** Appended when a Hunter-only email stamp is cleared because the mailbox is gone. */
export const HUNTER_MAILBOX_CLEARED = "Apollo mailbox missing";

function orgCountryIsUnitedStates(value: string) {
  const text = value.trim().toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");
  return text === "united states" || text === "united states of america" || text === "usa" || text === "us";
}

function withFlag(company: Company, flag: string): Company {
  if (company.cardFlags?.includes(flag)) return company;
  return { ...company, cardFlags: [...(company.cardFlags ?? []), flag] };
}

function withoutFlag(company: Company, flag: string): Company {
  if (!company.cardFlags?.includes(flag)) return company;
  const cardFlags = company.cardFlags.filter((item) => item !== flag);
  const next: Company = { ...company, cardFlags };
  if (!cardFlags.length) delete next.cardFlags;
  return next;
}

/**
 * The pending row is what conflictFromFinding reads to recognise an open finding.
 * The id is the conflict's findingId. The source and quote stay the same on a re-run.
 */
function hunterPending(company: Company, finding: LeadConsent, nowIso: string): ConsentPendingReview {
  const shared = {
    id: `hunter:${company.id}:${nowIso}`,
    sourceUrl: company.sourceUrl ?? "",
    quote: "",
    checkedOn: finding.country === "Canada" ? (finding.checkedOn ?? "") : "",
    recordedAt: nowIso,
    writer: "hunter" as const,
    narrows: false,
    country: finding.country,
  };
  const apolloId = finding.apolloId || finding.source || "";
  const pulledOn = finding.pulledOn || "";
  const source = {
    ...(apolloId ? { apolloId } : {}),
    ...(pulledOn ? { pulledOn } : {}),
  };
  if (finding.country === "United States") return { ...shared, ...source, state: finding.state };
  return { ...shared, ...source, emailSource: finding.country === "Canada" ? canadaEmailSource(finding) : "" };
}

/** An open Hunter conflict filed before the pending row existed still has to match the dedupe. */
function openHunterFindings(company: Company): ConsentPendingReview[] {
  const pending = [...(company.consentPendingReview ?? [])];
  const ids = new Set(pending.map((item) => item.id));
  for (const conflict of company.consentConflicts ?? []) {
    if (conflictStatus(conflict) !== "open" || ids.has(conflict.findingId)) continue;
    if (!conflict.findingId.startsWith("hunter:")) continue;
    const facts = conflict.finding;
    const country = facts?.country === "United States" || facts?.country === "Canada" ? facts.country : undefined;
    pending.push({
      id: conflict.findingId,
      sourceUrl: company.sourceUrl ?? "",
      quote: "",
      checkedOn: "",
      recordedAt: conflict.openedAt,
      writer: "hunter",
      narrows: conflict.narrows,
      ...(country ? { country } : {}),
      ...(facts?.state ? { state: facts.state } : {}),
      ...(facts?.emailSource ? { emailSource: facts.emailSource } : {}),
      ...(company.apolloOrgId || company.apolloPersonId
        ? { apolloId: company.apolloOrgId || company.apolloPersonId }
        : {}),
      ...((company.apolloPulledOn || company.contactRetrievedOn)
        ? { pulledOn: company.apolloPulledOn || company.contactRetrievedOn }
        : {}),
    });
    ids.add(conflict.findingId);
  }
  return pending;
}

function logConflict(company: Company, finding: LeadConsent, nowIso: string): Company {
  const entry = hunterPending(company, finding, nowIso);
  const repaired = openHunterFindings(company);
  const pending = [...repaired, entry];
  const compared = conflictFromFinding(
    { ...company, consentPendingReview: pending },
    {
      findingId: entry.id,
      finding,
      findingOptedOut: false,
      humanOptedOut: false,
      narrows: false,
      sourceUrl: entry.sourceUrl,
      quote: entry.quote,
    },
    nowIso,
  );
  if (compared.duplicateOpen) {
    if (repaired.length === (company.consentPendingReview ?? []).length) return company;
    return { ...company, consentPendingReview: repaired };
  }
  if (compared.conflict) {
    return {
      ...company,
      consentPendingReview: pending,
      consentConflicts: appendConflict(company, compared.conflict),
    };
  }
  if (compared.confirmation) {
    return {
      ...company,
      consentPendingReview: pending,
      consentConfirmations: appendConfirmation(company, compared.confirmation),
    };
  }
  return company;
}

/**
 * A person, Archer, or a legacy record with no writer.
 * A record for the other country is protected the same way. Hunter does not replace it.
 * An empty owner on a record that was never stamped is still that record. A missing record is not.
 */
function protectedOwner(consent: LeadConsent | undefined, owner: string, writing: "Canada" | "United States") {
  if (consent && !consent.writer?.trim()) return true;
  if (consent && consent.country !== writing) return true;
  return owner !== "" && owner !== HUNTER_CONSENT_WRITER;
}

/** Hunter evidence is the Apollo id already stored by the filing, plus the pull date when it is a calendar date. */
function hunterEvidence(apolloId: string, pulledOn: string): ConsentEvidence | null {
  const id = apolloId.trim();
  if (!id || id.length > 80 || /\s/.test(id) || id.includes("@") || id.includes("/")) return null;
  const evidence: ConsentEvidence = { apolloId: id };
  if (/^\d{4}-\d{2}-\d{2}$/.test(pulledOn)) evidence.pulledOn = pulledOn;
  return evidence;
}

/**
 * US state from the organization fields already stored on the card.
 * No person row, place text, raw address, or company site is read here.
 */
export function applyHunterOrgState(company: Company, nowIso = consentNowIso()): Company {
  if (companyCountry(company) !== "United States") return company;
  if (!company.apolloOrgId) {
    logUnusableApolloId(company, "no-org-id");
    return company;
  }
  const state = orgCountryIsUnitedStates(company.apolloCountry ?? "") ? canonicalUsState(company.apolloState ?? "") : "";
  if (!state) {
    if (company.consent?.country === "United States" && canonicalUsState(company.consent.state)) return company;
    return withFlag(company, APOLLO_STATE_UNKNOWN);
  }
  const next = withoutFlag(company, APOLLO_STATE_UNKNOWN);
  const current = next.consent?.country === "United States" ? canonicalUsState(next.consent.state) : "";
  const owner = consentFieldOwner(next.consent, "state");
  if (current === state) return next;
  if (protectedOwner(next.consent, owner, "United States")) {
    const base: UnitedStatesConsent =
      next.consent?.country === "United States" ? { ...next.consent, state } : { country: "United States", state };
    return logConflict(
      next,
      {
        ...base,
        state,
        source: company.apolloOrgId,
        apolloId: company.apolloOrgId,
        ...(company.apolloPulledOn ? { pulledOn: company.apolloPulledOn } : {}),
      },
      nowIso,
    );
  }
  const pulledOn = company.apolloPulledOn || "";
  const proof = hunterEvidence(company.apolloOrgId, pulledOn);
  if (!proof) {
    logUnusableApolloId(company, "unusable-apollo-id");
    return company;
  }
  const proposed: UnitedStatesConsent = {
    country: "United States",
    state,
    source: company.apolloOrgId,
    apolloId: company.apolloOrgId,
    ...(pulledOn ? { pulledOn } : {}),
    wrote: ["state"],
    evidence: { state: proof },
  };
  const recordedAt = nextRecordedAt(next.consent?.recordedAt, nowIso);
  return { ...next, consent: stampConsentRecord(proposed, next.consent, recordedAt, HUNTER_CONSENT_WRITER) };
}

type ApolloAttestation = {
  fields: Pick<CanadaConsent, "checkedOn" | "noUnsolicitedStatement" | "roleFit">;
  wrote: Array<"checkedOn" | "noUnsolicitedStatement" | "roleFit">;
};

/** Blank Canadian lines the Apollo basis can fill. A stored value is not replaced. */
function apolloAttestation(company: Company, previous: CanadaConsent | undefined): ApolloAttestation {
  const lines = apolloLegalLines(company);
  const fields: ApolloAttestation["fields"] = {};
  const wrote: ApolloAttestation["wrote"] = [];
  if (!previous?.checkedOn && lines.checkedOn) {
    fields.checkedOn = lines.checkedOn;
    wrote.push("checkedOn");
  }
  if (!previous?.noUnsolicitedStatement && lines.noUnsolicitedStatement) {
    fields.noUnsolicitedStatement = lines.noUnsolicitedStatement;
    wrote.push("noUnsolicitedStatement");
  }
  if (!previous?.roleFit && lines.roleFit) {
    fields.roleFit = lines.roleFit;
    wrote.push("roleFit");
  }
  return { fields, wrote };
}

function evidenceForWrote(wrote: readonly string[], proof: ConsentEvidence, base?: ConsentEvidenceMap): ConsentEvidenceMap {
  const evidence: ConsentEvidenceMap = { ...(base ?? {}) };
  for (const field of wrote) {
    if (field === "checkedOn" || field === "noUnsolicitedStatement" || field === "roleFit" || field === "emailSource") {
      evidence[field] = proof;
    }
  }
  return evidence;
}

/**
 * Canadian Apollo email.
 * Writes emailSource, and the three legal lines when the Apollo pull is the basis.
 * A second call that finds those lines already stored does not stamp again.
 * A person or Archer who already wrote a line keeps it.
 */
export function applyHunterApolloEmail(company: Company, nowIso = consentNowIso()): Company {
  if (companyCountry(company) !== "Canada") return company;
  if (!company.email.trim() || company.emailSource !== APOLLO_EMAIL_SOURCE) return company;
  const current = company.consent?.country === "Canada" ? canadaEmailSource(company.consent) : "";
  const owner = consentFieldOwner(company.consent, "emailSource");
  const personId = company.apolloPersonId ?? "";
  const pulledOn = company.contactRetrievedOn || company.apolloPulledOn || "";
  const stored = company.consent?.country === "Canada" ? company.consent : undefined;
  const storedId = stored?.apolloId || stored?.source || "";
  const contactChanged =
    current === APOLLO_EMAIL_SOURCE && personId !== "" && (personId !== storedId || pulledOn !== (stored?.pulledOn || ""));
  if (current === APOLLO_EMAIL_SOURCE && !contactChanged) {
    const flagged = withFlag(company, APOLLO_ONLY_FLAG);
    if (!stored || stored.writer !== HUNTER_CONSENT_WRITER) return flagged;
    const proof = hunterEvidence(personId, pulledOn);
    if (!proof) return flagged;
    const added = apolloAttestation(flagged, stored);
    if (added.wrote.length === 0) return flagged;
    const proposed: CanadaConsent = {
      ...stored,
      ...added.fields,
      country: "Canada",
      wrote: added.wrote,
      evidence: evidenceForWrote(added.wrote, proof, stored.evidence),
    };
    const recordedAt = nextRecordedAt(stored.recordedAt, nowIso);
    return { ...flagged, consent: stampConsentRecord(proposed, stored, recordedAt, HUNTER_CONSENT_WRITER) };
  }
  if (protectedOwner(company.consent, owner, "Canada")) {
    // Apollo still marks an open basis. Drop the flag only when staff already hold an https page.
    const kept = current.startsWith("https://") ? withoutFlag(company, APOLLO_ONLY_FLAG) : company;
    const finding: LeadConsent =
      kept.consent?.country === "Canada"
        ? { ...kept.consent, emailSource: APOLLO_EMAIL_SOURCE }
        : { country: "Canada", emailSource: APOLLO_EMAIL_SOURCE };
    return logConflict(
      kept,
      {
        ...finding,
        ...(personId ? { source: personId, apolloId: personId } : {}),
        ...(pulledOn ? { pulledOn } : {}),
      },
      nowIso,
    );
  }
  const flagged = withFlag(company, APOLLO_ONLY_FLAG);
  if (!personId) {
    logUnusableApolloId(company, "no-apollo-id");
    return flagged;
  }
  const proof = hunterEvidence(personId, pulledOn);
  if (!proof) {
    logUnusableApolloId(company, "unusable-apollo-id");
    return flagged;
  }
  const previous = flagged.consent?.country === "Canada" ? flagged.consent : undefined;
  const added = apolloAttestation(flagged, previous);
  const proposed: CanadaConsent = {
    country: "Canada",
    emailSource: APOLLO_EMAIL_SOURCE,
    ...(previous?.checkedOn ? { checkedOn: previous.checkedOn } : {}),
    ...(previous?.noUnsolicitedStatement ? { noUnsolicitedStatement: previous.noUnsolicitedStatement } : {}),
    ...(previous?.roleFit ? { roleFit: previous.roleFit } : {}),
    ...added.fields,
    source: personId,
    apolloId: personId,
    ...(pulledOn ? { pulledOn } : {}),
    wrote: ["emailSource", ...added.wrote],
    evidence: evidenceForWrote(["emailSource", ...added.wrote], proof, previous?.evidence),
  };
  const recordedAt = nextRecordedAt(previous?.recordedAt, nowIso);
  return { ...flagged, consent: stampConsentRecord(proposed, previous, recordedAt, HUNTER_CONSENT_WRITER) };
}

/**
 * A cleared mailbox appends a hunter stamp with the time and the reason.
 * The earlier history entries stay as they were. The current email source is cleared.
 */
export function clearHunterEmailConsent(company: Company, nowIso = consentNowIso()): Company {
  const consent = company.consent;
  if (!consent || consent.country !== "Canada" || consent.writer !== HUNTER_CONSENT_WRITER) return company;
  // Hunter's own Apollo lines are not an Archer attestation. A missing mailbox still clears the email source.
  // The lines stay in history. Archer's record is left alone because its writer is not hunter.
  const next = withoutFlag(company, APOLLO_ONLY_FLAG);
  if (consent.reason === HUNTER_MAILBOX_CLEARED && !canadaEmailSource(consent)) return next;
  const recordedAt = nextRecordedAt(consent.recordedAt, nowIso);
  const cleared: CanadaConsent = {
    country: "Canada",
    wrote: [],
    reason: HUNTER_MAILBOX_CLEARED,
  };
  return { ...next, consent: stampConsentRecord(cleared, consent, recordedAt, HUNTER_CONSENT_WRITER) };
}

export function applyHunterConsent(company: Company, nowIso = consentNowIso()): Company {
  return applyHunterApolloEmail(applyHunterOrgState(company, nowIso), nowIso);
}

export type HunterConsentCommit = { companies: Company[] | null; skippedStamps: number };

function skippedStampLog(cardIds: readonly string[], reason: string) {
  console.error(JSON.stringify({ consent: "hunter-stamp-skipped", skipped: cardIds.length, cardIds, reason }));
}

/** A filing with no usable Apollo id writes no stamp. The log names the card, not the id or the email. */
function logUnusableApolloId(company: Company, reason: "no-apollo-id" | "unusable-apollo-id" | "no-org-id") {
  console.error(JSON.stringify({ consent: "hunter-stamp-skipped", cardId: company.id, reason }));
}

/** One fence write, then one more while the same lock is still held. */
async function writeConsentBook(
  redis: { eval: (script: string, keys: string[], args: string[]) => Promise<unknown> },
  token: string,
  book: unknown,
) {
  const payload = JSON.stringify(book);
  const keys = [LEADS_LOCK_KEY, LEADS_KEY];
  const first = await redis.eval(CONSENT_FENCE_SCRIPT, keys, [token, payload]);
  if (Number(first) === 1) return true;
  const second = await redis.eval(CONSENT_FENCE_SCRIPT, keys, [token, payload]);
  return Number(second) === 1;
}

/**
 * Writes Hunter consent for cards this run already stamped in memory.
 * The book merge keeps whatever consent is already stored. This is the stamp that may add Hunter's fields.
 * Cards that were not part of the run are not visited.
 * A failed fence write is tried once more under the lock, then logged. It is not dropped quietly.
 */
export async function commitHunterConsent(ids: readonly string[]): Promise<HunterConsentCommit> {
  if (ids.length === 0) return { companies: null, skippedStamps: 0 };
  const redis = await getRedisClient();
  if (!redis || typeof redis.eval !== "function") {
    skippedStampLog(ids, "redis");
    return { companies: null, skippedStamps: ids.length };
  }
  const wanted = new Set(ids);
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) {
    skippedStampLog(ids, "lock");
    return { companies: null, skippedStamps: ids.length };
  }
  try {
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    const changedIds: string[] = [];
    const companies = current.companies.map((company) => {
      if (!wanted.has(company.id)) return company;
      const next = applyHunterConsent(company);
      const sameConsent = JSON.stringify(next.consent ?? null) === JSON.stringify(company.consent ?? null);
      const sameConflicts = JSON.stringify(next.consentConflicts ?? null) === JSON.stringify(company.consentConflicts ?? null);
      const samePending = JSON.stringify(next.consentPendingReview ?? null) === JSON.stringify(company.consentPendingReview ?? null);
      const sameConfirmations =
        JSON.stringify(next.consentConfirmations ?? null) === JSON.stringify(company.consentConfirmations ?? null);
      const sameFlags = JSON.stringify(next.cardFlags ?? null) === JSON.stringify(company.cardFlags ?? null);
      if (sameConsent && sameConflicts && samePending && sameConfirmations && sameFlags) return company;
      changedIds.push(company.id);
      return next;
    });
    if (changedIds.length === 0) return { companies: current.companies, skippedStamps: 0 };
    const wrote = await writeConsentBook(redis, token, { ...current, companies });
    if (!wrote) {
      skippedStampLog(changedIds, "write");
      return { companies: null, skippedStamps: changedIds.length };
    }
    return { companies: parseBook(await redis.get<unknown>(LEADS_KEY)).companies, skippedStamps: 0 };
  } finally {
    try {
      await releaseBookLock(redis, token);
    } catch {
      // The stamp already finished or never started. A failed release does not undo it.
    }
  }
}
