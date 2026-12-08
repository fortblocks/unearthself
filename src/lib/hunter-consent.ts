/**
 * Hunter's consent write at filing.
 * A US organization state is stamped only from Apollo's organization object.
 * A Canadian Apollo email stamps emailSource and nothing Archer attests.
 * A field a person already wrote is left as it is. A different Apollo value is a conflict.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import {
  appendConflict,
  conflictFromFinding,
  conflictStatus,
  type ConsentConflict,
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
import type { CanadaConsent, Company, LeadConsent, UnitedStatesConsent } from "./lead-score.ts";

export const APOLLO_ONLY_FLAG = "Apollo only";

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

function sameConflict(open: ConsentConflict, fields: string[], finding: LeadConsent) {
  if (conflictStatus(open) === "resolved") return false;
  if ([...open.fields].sort().join() !== [...fields].sort().join()) return false;
  if (finding.country === "United States") return open.finding?.state === finding.state;
  return open.finding?.emailSource === (finding.country === "Canada" ? canadaEmailSource(finding) : "");
}

function logConflict(company: Company, finding: LeadConsent, nowIso: string): Company {
  const compared = conflictFromFinding(
    company,
    {
      findingId: `hunter:${company.id}:${nowIso}`,
      finding,
      findingOptedOut: false,
      humanOptedOut: false,
      narrows: false,
      sourceUrl: company.sourceUrl ?? "",
      quote: "",
    },
    nowIso,
  );
  if (!compared.conflict) return company;
  const already = (company.consentConflicts ?? []).some((item) => sameConflict(item, compared.conflict?.fields ?? [], finding));
  if (already) return company;
  return { ...company, consentConflicts: appendConflict(company, compared.conflict) };
}

function protectedOwner(owner: string) {
  return owner !== "" && owner !== HUNTER_CONSENT_WRITER;
}

/**
 * US state from the organization fields already stored on the card.
 * No person row, place text, raw address, or company site is read here.
 */
export function applyHunterOrgState(company: Company, nowIso = consentNowIso()): Company {
  if (companyCountry(company) !== "United States") return company;
  if (!company.apolloOrgId) return company;
  const state = orgCountryIsUnitedStates(company.apolloCountry ?? "") ? canonicalUsState(company.apolloState ?? "") : "";
  if (!state) {
    if (company.consent?.country === "United States" && canonicalUsState(company.consent.state)) return company;
    return withFlag(company, APOLLO_STATE_UNKNOWN);
  }
  const next = withoutFlag(company, APOLLO_STATE_UNKNOWN);
  const current = next.consent?.country === "United States" ? canonicalUsState(next.consent.state) : "";
  const owner = consentFieldOwner(next.consent, "state");
  if (current === state) return next;
  if (protectedOwner(owner)) {
    const base: UnitedStatesConsent =
      next.consent?.country === "United States" ? { ...next.consent, state } : { country: "United States", state };
    return logConflict(next, { ...base, state, source: company.apolloOrgId, apolloId: company.apolloOrgId }, nowIso);
  }
  const pulledOn = company.apolloPulledOn || "";
  const proposed: UnitedStatesConsent = {
    country: "United States",
    state,
    source: company.apolloOrgId,
    apolloId: company.apolloOrgId,
    ...(pulledOn ? { pulledOn } : {}),
    wrote: ["state"],
  };
  const recordedAt = nextRecordedAt(next.consent?.recordedAt, nowIso);
  return { ...next, consent: stampConsentRecord(proposed, next.consent, recordedAt, HUNTER_CONSENT_WRITER) };
}

/**
 * Canadian Apollo email. Writes emailSource only.
 * checkedOn, noUnsolicitedStatement, and roleFit stay absent until Archer or a person writes them.
 */
export function applyHunterApolloEmail(company: Company, nowIso = consentNowIso()): Company {
  if (companyCountry(company) !== "Canada") return company;
  if (!company.email.trim() || company.emailSource !== APOLLO_EMAIL_SOURCE) return company;
  const flagged = withFlag(company, APOLLO_ONLY_FLAG);
  const current = flagged.consent?.country === "Canada" ? canadaEmailSource(flagged.consent) : "";
  const owner = consentFieldOwner(flagged.consent, "emailSource");
  if (current === APOLLO_EMAIL_SOURCE) return flagged;
  if (protectedOwner(owner)) {
    const finding: LeadConsent =
      flagged.consent?.country === "Canada"
        ? { ...flagged.consent, emailSource: APOLLO_EMAIL_SOURCE }
        : { country: "Canada", emailSource: APOLLO_EMAIL_SOURCE };
    return logConflict(flagged, finding, nowIso);
  }
  const personId = company.apolloPersonId ?? "";
  const pulledOn = company.contactRetrievedOn || company.apolloPulledOn || "";
  const previous = flagged.consent?.country === "Canada" ? flagged.consent : undefined;
  const proposed: CanadaConsent = {
    country: "Canada",
    emailSource: APOLLO_EMAIL_SOURCE,
    ...(previous?.checkedOn ? { checkedOn: previous.checkedOn } : {}),
    ...(previous?.noUnsolicitedStatement ? { noUnsolicitedStatement: previous.noUnsolicitedStatement } : {}),
    ...(previous?.roleFit ? { roleFit: previous.roleFit } : {}),
    ...(personId ? { source: personId, apolloId: personId } : {}),
    ...(pulledOn ? { pulledOn } : {}),
    wrote: ["emailSource"],
  };
  const recordedAt = nextRecordedAt(previous?.recordedAt, nowIso);
  return { ...flagged, consent: stampConsentRecord(proposed, previous, recordedAt, HUNTER_CONSENT_WRITER) };
}

/** Drops a Hunter-only email stamp when the Apollo address itself is cleared. */
export function clearHunterEmailConsent(company: Company): Company {
  const consent = company.consent;
  if (!consent || consent.country !== "Canada" || consent.writer !== HUNTER_CONSENT_WRITER) return company;
  if (consent.checkedOn || consent.noUnsolicitedStatement || consent.roleFit) return company;
  const cardFlags = (company.cardFlags ?? []).filter((flag) => flag !== APOLLO_ONLY_FLAG);
  const next: Company = { ...company, ...(cardFlags.length ? { cardFlags } : {}) };
  if (!cardFlags.length) delete next.cardFlags;
  delete next.consent;
  return next;
}

export function applyHunterConsent(company: Company, nowIso = consentNowIso()): Company {
  return applyHunterApolloEmail(applyHunterOrgState(company, nowIso), nowIso);
}

/**
 * Writes Hunter consent for cards this run already stamped in memory.
 * The book merge keeps whatever consent is already stored. This is the stamp that may add Hunter's fields.
 * Cards that were not part of the run are not visited.
 */
export async function commitHunterConsent(ids: readonly string[]): Promise<Company[] | null> {
  if (ids.length === 0) return null;
  const redis = await getRedisClient();
  if (!redis || typeof redis.eval !== "function") return null;
  const wanted = new Set(ids);
  const token = crypto.randomUUID();
  if (!(await acquireBookLock(redis, token))) return null;
  try {
    const current = parseBook(await redis.get<unknown>(LEADS_KEY));
    let changed = false;
    const companies = current.companies.map((company) => {
      if (!wanted.has(company.id)) return company;
      const next = applyHunterConsent(company);
      const sameConsent = JSON.stringify(next.consent ?? null) === JSON.stringify(company.consent ?? null);
      const sameConflicts = JSON.stringify(next.consentConflicts ?? null) === JSON.stringify(company.consentConflicts ?? null);
      const sameFlags = JSON.stringify(next.cardFlags ?? null) === JSON.stringify(company.cardFlags ?? null);
      if (sameConsent && sameConflicts && sameFlags) return company;
      changed = true;
      return next;
    });
    if (!changed) return current.companies;
    const wrote = await redis.eval(CONSENT_FENCE_SCRIPT, [LEADS_LOCK_KEY, LEADS_KEY], [token, JSON.stringify({ ...current, companies })]);
    if (Number(wrote) !== 1) return null;
    return parseBook(await redis.get<unknown>(LEADS_KEY)).companies;
  } finally {
    try {
      await releaseBookLock(redis, token);
    } catch {
      // The stamp already finished or never started. A failed release does not undo it.
    }
  }
}
