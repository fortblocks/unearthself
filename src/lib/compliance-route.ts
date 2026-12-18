/**
 * Live reserve, draft, and send checks. The gate stays pure. This file maps a
 * card the route has already loaded, stores the stamp, and logs the result.
 * The log is the result, the reason, and the dedupe label. It has no name, email, domain, or letter.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import { projectedCanadaConsent } from "./apollo-consent.ts";
import {
  PRESERVED_SENT_CARD_IDS,
  assessCompliance,
  normalizeDomain,
  normalizeEmail,
  type CheckPoint,
  type ComplianceDecision,
  type ComplianceLists,
  type ContactRow,
  type ListedContact,
  type SuppressionStamps,
} from "./compliance-gate.ts";
import { complianceUsesTestBook, loadBook, updateBookUnderLock } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";

type BookRow = {
  id: string;
  domain?: string;
  email?: string;
  pipeline?: string;
  cocoDraft?: string;
  filedOn?: string;
  firstSentAt?: string;
  touches?: number;
};

export type OutreachContact = { firstSentAt?: string; touches?: number };

const CONTACTED = new Set(["sent", "replied", "booked", "won"]);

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

/**
 * Stand-in rows for tests whose books do not contain the eleven sent cards.
 * These are not customer addresses. Production never adds them: a missing card blocks.
 */
export function preservedSentPlaceholders(): BookRow[] {
  return PRESERVED_SENT_CARD_IDS.map((id) => ({
    id,
    domain: `preserved-sent-${id.toLowerCase()}.example`,
    email: `kept@preserved-sent-${id.toLowerCase()}.example`,
  }));
}

function stampColumn(point: CheckPoint): keyof SuppressionStamps {
  if (point === "reserved") return "suppression_check_reserved";
  if (point === "drafted") return "suppression_check_drafted";
  return "suppression_check_pre_send";
}

function heldDecision(
  point: CheckPoint,
  on: string,
  reason: string,
  dedupe: ComplianceDecision["dedupe"],
  prior?: SuppressionStamps,
): ComplianceDecision {
  const stamps: SuppressionStamps = {
    suppression_check_reserved: prior?.suppression_check_reserved ?? "",
    suppression_check_drafted: prior?.suppression_check_drafted ?? "",
    suppression_check_pre_send: prior?.suppression_check_pre_send ?? "",
  };
  stamps[stampColumn(point)] = `${/^\d{4}-\d{2}-\d{2}$/.test(on) ? on : "undated"} held`;
  return { ...HELD, reason, dedupe, stamps };
}

/** The eleven preserved cards. A card with no domain and no email cannot be matched. */
export function sentCardsFromBook(companies: readonly BookRow[]): ListedContact[] {
  const byId = new Map(companies.map((company) => [company.id, company]));
  return PRESERVED_SENT_CARD_IDS.map((cardId) => {
    const row = byId.get(cardId);
    return { cardId, domain: (row?.domain ?? "").trim(), email: (row?.email ?? "").trim() };
  });
}

export function sentSetMatchable(cards: readonly ListedContact[]): boolean {
  return PRESERVED_SENT_CARD_IDS.every((id) => {
    const card = cards.find((item) => item.cardId === id);
    if (!card) return false;
    return Boolean(normalizeDomain(card.domain) || normalizeEmail(card.email ?? ""));
  });
}

function sentSource(companies: readonly BookRow[]): BookRow[] {
  if (!complianceUsesTestBook()) return [...companies];
  const ids = new Set(companies.map((company) => company.id));
  return [...companies, ...preservedSentPlaceholders().filter((row) => !ids.has(row.id))];
}

export function contactFromCompany(company: Company): ContactRow {
  const named = companyCountry(company);
  const country = named === "Canada" || named === "United States" ? named : named === "other" ? "other" : "";
  const consent = company.consent;
  const canada = named === "Canada" ? projectedCanadaConsent(company) : consent?.country === "Canada" ? consent : undefined;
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

function withRecords(companies: readonly BookRow[], records?: ReadonlyMap<string, OutreachContact>): BookRow[] {
  return companies.map((company) => {
    const record = records?.get(company.id);
    const touches = Math.max(company.touches ?? 0, record?.touches ?? 0);
    const firstSentAt = company.firstSentAt || record?.firstSentAt || "";
    return { ...company, touches, firstSentAt };
  });
}

function contacted(row: BookRow) {
  if (CONTACTED.has(row.pipeline ?? "")) return true;
  if (row.firstSentAt) return true;
  return (row.touches ?? 0) > 0;
}

function draftedOpen(row: BookRow) {
  if (row.pipeline === "lost") return false;
  return row.cocoDraft === "drafted" || row.cocoDraft === "checked";
}

function draftRank(row: BookRow) {
  return `${row.filedOn || "9999-99-99"}\n${row.id}`;
}

function takenDomains(companies: readonly BookRow[], cardId: string, point: CheckPoint) {
  const self = companies.find((company) => company.id === cardId);
  const queued = new Set<string>();
  for (const company of companies) {
    if (company.id === cardId) continue;
    const domain = normalizeDomain(company.domain ?? "");
    if (!domain) continue;
    if (contacted(company)) {
      queued.add(domain);
      continue;
    }
    if (!draftedOpen(company)) continue;
    if (point !== "pre_send") {
      queued.add(domain);
      continue;
    }
    const same = self != null && normalizeDomain(self.domain ?? "") === domain;
    if (!same || !self || !draftedOpen(self) || draftRank(self) > draftRank(company)) queued.add(domain);
  }
  return queued;
}

function laterSends(companies: readonly BookRow[], cardId: string): ListedContact[] {
  return companies
    .filter((company) => company.id !== cardId && (Boolean(company.firstSentAt) || (company.touches ?? 0) > 0))
    .map((company) => ({ cardId: company.id, domain: company.domain ?? "", email: company.email ?? "" }));
}

export function listsForRoute(input: {
  companies: readonly BookRow[];
  dnc: readonly { domain: string; email?: string }[];
  optOuts?: readonly ListedContact[];
  alsoSent?: readonly ListedContact[];
}): ComplianceLists {
  return {
    sentCards: sentCardsFromBook(input.companies),
    sendLog: input.alsoSent ?? [],
    dnc: input.dnc.map((entry) => ({ domain: entry.domain, email: entry.email ?? "" })),
    optOuts: input.optOuts ?? [],
  };
}

/** Fail closed. A thrown check, a missing sent card, or an unreadable list is a block, not a pass. */
export function routeCompliance(input: {
  company: Company;
  companies: readonly BookRow[];
  dnc: readonly { domain: string; email?: string }[];
  optOuts?: readonly ListedContact[];
  records?: ReadonlyMap<string, OutreachContact>;
  point: CheckPoint;
  on: string;
  prior?: SuppressionStamps;
}): ComplianceDecision {
  try {
    const rows = withRecords(input.companies, input.records);
    const cards = sentCardsFromBook(sentSource(rows));
    if (!sentSetMatchable(cards)) {
      return heldDecision(input.point, input.on, "sent card set cannot be matched", "incomplete-sent-set", input.prior);
    }
    return assessCompliance(
      contactFromCompany(input.company),
      listsForRoute({ ...input, companies: sentSource(rows), alsoSent: laterSends(rows, input.company.id) }),
      input.point,
      input.on,
      input.prior ?? input.company.complianceStamps,
      takenDomains(rows, input.company.id, input.point),
    );
  } catch {
    return heldDecision(input.point, input.on, "compliance check failed", "held", input.prior ?? input.company.complianceStamps);
  }
}

export function logCompliance(
  point: "reserved" | "draft" | "pre-send",
  decision: Pick<ComplianceDecision, "draft" | "reason" | "dedupe">,
) {
  try {
    console.info(
      JSON.stringify({
        compliance: point,
        result: decision.draft ? "clear" : "blocked",
        reason: decision.reason,
        dedupe: decision.dedupe,
      }),
    );
  } catch {
    // A broken log must not stop filing. The stamp on the card is the record.
  }
}

/**
 * Writes the stamp onto the card already in the book.
 * The unlocked read is only to see that Redis holds the book. The write takes the
 * same lock as saveBook, re-reads, and changes that card's stamp fields alone.
 * A consent write, filing, or removal that landed after the unlocked read stays.
 * This does not read or write the outreach, do-not-contact, or send-log keys.
 * Returns stored, missing when the card is not in the book, or failed when the write did not land.
 */
export async function storeComplianceStamps(
  companyId: string,
  stamps: SuppressionStamps,
): Promise<"stored" | "missing" | "failed"> {
  try {
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return "failed";
    let found = false;
    const result = await updateBookUnderLock((book) => {
      if (!book.companies.some((company) => company.id === companyId)) return null;
      found = true;
      return {
        ...book,
        companies: book.companies.map((company) =>
          company.id === companyId ? { ...company, complianceStamps: stamps } : company,
        ),
      };
    });
    if (!found) return result ? "missing" : "failed";
    return result?.wrote ? "stored" : "failed";
  } catch {
    return "failed";
  }
}
