/**
 * Live draft and send checks. The gate stays pure. This file only maps a card
 * the route has already loaded and logs the result.
 * The log is the result, the reason, and the dedupe label. It has no name, email, domain, or letter.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import {
  PRESERVED_SENT_CARD_IDS,
  assessCompliance,
  type CheckPoint,
  type ComplianceDecision,
  type ComplianceLists,
  type ContactRow,
  type ListedContact,
} from "./compliance-gate.ts";
import { normalizeDomain, type Company } from "./lead-score.ts";

type BookRow = { id: string; domain?: string; email?: string };

const HELD: ComplianceDecision = {
  draft: false,
  reason: "compliance check failed",
  dedupe: "held",
  stamps: {
    suppression_check_reserved: "",
    suppression_check_drafted: "",
    suppression_check_pre_send: "",
  },
  fields: {
    email_source: "",
    email_source_date: "",
    publication_url: "",
    no_refusal_check: "",
    title: "",
    role_relevance_note: "",
    state_per_apollo: "",
  },
};

/** The eleven preserved cards. Domain and email come from the book already loaded. A missing card stays in the set and matches nothing. */
export function sentCardsFromBook(companies: readonly BookRow[]): ListedContact[] {
  const byId = new Map(companies.map((company) => [company.id, company]));
  return PRESERVED_SENT_CARD_IDS.map((cardId) => {
    const row = byId.get(cardId);
    return { cardId, domain: (row?.domain ?? "").trim(), email: (row?.email ?? "").trim() };
  });
}

export function contactFromCompany(company: Company): ContactRow {
  const named = companyCountry({ place: company.place, city: company.city });
  const country = named === "Canada" || named === "United States" ? named : named ? "other" : "";
  const consent = company.consent;
  const canada = consent?.country === "Canada" ? consent : undefined;
  const united = consent?.country === "United States" ? consent : undefined;
  const emailSource = (canada?.emailSource || canada?.publishedEmailUrl || "").trim();
  const page = (canada?.publishedEmailUrl || "").trim() || (/^https?:\/\//i.test(emailSource) ? emailSource : "");
  return {
    domain: company.domain,
    email: company.email,
    country,
    campaignId: "",
    title: (company.buyerTitle ?? "").trim(),
    emailSource,
    emailSourceDate: (canada?.checkedOn ?? "").trim().slice(0, 10),
    publicationUrl: page,
    noUnsolicitedStatement: canada?.noUnsolicitedStatement ?? "",
    roleRelevanceNote: (canada?.roleFit ?? "").trim(),
    apolloOnly: emailSource.toLowerCase() === "apollo",
    statePerApollo: (united?.state ?? "").trim(),
  };
}

export function listsForRoute(input: {
  companies: readonly BookRow[];
  dnc: readonly { domain: string; email?: string }[];
  optOuts?: readonly ListedContact[];
}): ComplianceLists {
  return {
    sentCards: sentCardsFromBook(input.companies),
    sendLog: [],
    dnc: input.dnc.map((entry) => ({ domain: entry.domain, email: entry.email ?? "" })),
    optOuts: input.optOuts ?? [],
  };
}

function takenDomains(companies: readonly BookRow[], cardId: string, point: CheckPoint) {
  const queued = new Set<string>();
  for (const company of companies) {
    if (company.id === cardId) continue;
    const row = company as BookRow & { pipeline?: string; cocoDraft?: string };
    const sent = row.pipeline === "sent";
    const drafted = row.cocoDraft === "drafted" || row.cocoDraft === "checked";
    if (point === "pre_send" ? !sent : !sent && !drafted) continue;
    const domain = normalizeDomain(company.domain ?? "");
    if (domain) queued.add(domain);
  }
  return queued;
}

/** Fail closed. A thrown check is a block, not a pass. */
export function routeCompliance(input: {
  company: Company;
  companies: readonly BookRow[];
  dnc: readonly { domain: string; email?: string }[];
  optOuts?: readonly ListedContact[];
  point: CheckPoint;
  on: string;
}): ComplianceDecision {
  try {
    return assessCompliance(
      contactFromCompany(input.company),
      listsForRoute(input),
      input.point,
      input.on,
      undefined,
      takenDomains(input.companies, input.company.id, input.point),
    );
  } catch {
    return HELD;
  }
}

export function logCompliance(point: "draft" | "pre-send", decision: Pick<ComplianceDecision, "draft" | "reason" | "dedupe">) {
  console.info(
    JSON.stringify({
      compliance: point,
      result: decision.draft ? "clear" : "blocked",
      reason: decision.reason,
      dedupe: decision.dedupe,
    }),
  );
}
