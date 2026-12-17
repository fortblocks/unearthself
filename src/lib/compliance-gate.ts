/**
 * CO-30 legal checks L-a to L-e.
 *
 * Pure checks. This module does not read Redis, does not write the lead book,
 * and does not send email. The caller passes the lists it has already read.
 * Consent records, the send log, opt-outs, and the do-not-contact list are
 * append-only here: nothing in this file deletes them.
 *
 * "yes" on noUnsolicitedStatement matches the live consent field: the page
 * has no "no unsolicited email" statement. "no" means a statement was found.
 */

export const PRESERVED_SENT_CARD_IDS = [
  "C-1191",
  "C-1196",
  "C-1204",
  "C-1214",
  "C-1217",
  "C-1223",
  "C-1238",
  "C-1242",
  "C-1245",
  "C-1250",
  "C-1266",
] as const;

/** Keys whose contents this change must not delete. Reads stay with the caller. */
export const COMPLIANCE_ARCHIVE_KEYS = [
  "unearth:hunter:outreach:v1",
  "unearth:hunter:dnc:v1",
  "unearth:hunter:send-log:v1",
] as const;

export const SUITE_RENTAL_SUPPRESSION: readonly ListedContact[] = [
  { domain: "grindstonepaving.com", email: "" },
  { domain: "wilcosouthwest.ca", email: "" },
  { domain: "pidherneys.com", email: "" },
  { domain: "wsp.com", email: "" },
  { domain: "shunda.ca", email: "admin@shunda.ca" },
  { domain: "poweringresults.ca", email: "" },
];

export const STATE_PER_APOLLO_BASIS = "Company state per Apollo";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ListedContact = { domain: string; email?: string; cardId?: string };

export type CheckPoint = "reserved" | "drafted" | "pre_send";

export type SuppressionStamps = {
  suppression_check_reserved: string;
  suppression_check_drafted: string;
  suppression_check_pre_send: string;
};

export type ContactRow = {
  domain: string;
  email: string;
  country: "Canada" | "United States" | "other" | "";
  campaignId: string;
  /** "suite" is the suite-rental lane. Any other id is a retreat campaign. */
  lane?: "campaign" | "suite";
  title?: string;
  emailSource?: string;
  emailSourceDate?: string;
  publicationUrl?: string;
  /** Live ConsentYesNo. "yes" means no refusal statement was found. */
  noUnsolicitedStatement?: "yes" | "no" | "";
  roleRelevanceNote?: string;
  /** Set when the email source is Apollo and there is no first-party page. */
  apolloOnly?: boolean;
  statePerApollo?: string;
};

export type ComplianceLists = {
  sentCards: readonly ListedContact[];
  sendLog: readonly ListedContact[];
  dnc: readonly ListedContact[];
  optOuts: readonly ListedContact[];
  /** Defaults to the committed suite-rental domains. */
  suite?: readonly ListedContact[];
};

export type ComplianceDecision = {
  draft: boolean;
  reason: string;
  dedupe: "clear" | "sent" | "send-log" | "dnc" | "opt-out" | "suite" | "duplicate-company" | "incomplete-sent-set" | "held";
  stamps: SuppressionStamps;
  fields: {
    email_source: string;
    email_source_date: string;
    publication_url: string;
    no_refusal_check: string;
    title: string;
    role_relevance_note: string;
    state_per_apollo: string;
  };
};

const EMPTY_STAMPS: SuppressionStamps = {
  suppression_check_reserved: "",
  suppression_check_drafted: "",
  suppression_check_pre_send: "",
};

export function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] ?? "";
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** A listed domain blocks the company. A listed email blocks that address. */
export function listedMatch(row: { domain: string; email?: string }, entry: ListedContact): boolean {
  const domain = normalizeDomain(row.domain);
  const email = normalizeEmail(row.email ?? "");
  const listedDomain = normalizeDomain(entry.domain);
  const listedEmail = normalizeEmail(entry.email ?? "");
  if (listedEmail && email && listedEmail === email) return true;
  if (listedDomain && domain && listedDomain === domain) return true;
  return false;
}

export function sentCardSetComplete(cards: readonly ListedContact[]): boolean {
  const ids = new Set(cards.map((card) => card.cardId ?? "").filter(Boolean));
  return PRESERVED_SENT_CARD_IDS.every((id) => ids.has(id));
}

/**
 * People, HR, culture, L&D, events, workplace, founder, or a senior-team title.
 * Director, VP, or head counts only together with one of those functions,
 * except a founder, president, partner, managing director, or chief-team title.
 */
export function roleIsRelevant(title: string): boolean {
  const text = title.toLowerCase();
  if (/\b(founder|co-founder|cofounder)\b/.test(text)) return true;
  if (/\b(president|managing director|partner)\b/.test(text)) return true;
  if (/\b(chief executive|chief people|chief human|chief culture|ceo|cpo|chro)\b/.test(text)) return true;
  return /\b(people|human resources|hr|talent|culture|learning|training|l&d|events|offsite|workplace|office)\b/.test(text);
}

export function deletionAllowed(key: string): boolean {
  const name = key.toLowerCase();
  if ((COMPLIANCE_ARCHIVE_KEYS as readonly string[]).includes(key)) return false;
  if (name.includes("consent") || name.includes("opt-out") || name.includes("optout")) return false;
  if (name.includes("dnc") || name.includes("send-log") || name.includes("sendlog")) return false;
  return false;
}

/** Append-only. The same id is kept once. The previous history is not shortened. */
export function appendConsentRecord<T extends { id: string }>(history: readonly T[], record: T): T[] {
  if (history.some((entry) => entry.id === record.id)) return [...history];
  return [...history, record];
}

export function parseSuiteSuppression(csv: string): ListedContact[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== "");
  const header = lines[0] ?? "";
  if (header !== "domain,email") throw new Error("suite suppression file must be domain,email only");
  return lines.slice(1).map((line) => {
    const [domain = "", email = "", ...extra] = line.split(",");
    if (extra.length > 0) throw new Error("suite suppression file has an extra column");
    const host = normalizeDomain(domain);
    if (!host) throw new Error("suite suppression file has a blank domain");
    return { domain: host, email: normalizeEmail(email) };
  });
}

function stampColumn(point: CheckPoint): keyof SuppressionStamps {
  if (point === "reserved") return "suppression_check_reserved";
  if (point === "drafted") return "suppression_check_drafted";
  return "suppression_check_pre_send";
}

function withStamp(prior: SuppressionStamps | undefined, point: CheckPoint, on: string, result: string): SuppressionStamps {
  const stamps = { ...EMPTY_STAMPS, ...prior };
  const column = stampColumn(point);
  const next = `${on} ${result}`;
  stamps[column] = stamps[column] === next ? stamps[column] : next;
  return stamps;
}

function emptyFields(): ComplianceDecision["fields"] {
  return {
    email_source: "",
    email_source_date: "",
    publication_url: "",
    no_refusal_check: "",
    title: "",
    role_relevance_note: "",
    state_per_apollo: "",
  };
}

function blocked(
  reason: string,
  dedupe: ComplianceDecision["dedupe"],
  stamps: SuppressionStamps,
  fields: ComplianceDecision["fields"],
): ComplianceDecision {
  return { draft: false, reason, dedupe, stamps, fields };
}

function canadaFields(row: ContactRow): { fields: ComplianceDecision["fields"]; missing: string[]; refusal: boolean } {
  const fields = emptyFields();
  const source = (row.emailSource ?? "").trim();
  const page = (row.publicationUrl ?? "").trim() || (/^https?:\/\//i.test(source) ? source : "");
  fields.email_source = source || (row.apolloOnly ? "Apollo" : "");
  fields.email_source_date = (row.emailSourceDate ?? "").trim();
  fields.publication_url = page;
  fields.title = (row.title ?? "").trim();
  fields.role_relevance_note = (row.roleRelevanceNote ?? "").trim();
  const flag = row.noUnsolicitedStatement ?? "";
  fields.no_refusal_check = flag === "yes" ? "no statement found" : flag === "no" ? "statement found" : "";
  const missing: string[] = [];
  if (!fields.email_source) missing.push("email_source");
  if (!DATE.test(fields.email_source_date)) missing.push("email_source_date");
  if (!row.apolloOnly && !fields.publication_url) missing.push("publication_url");
  if (row.apolloOnly && page) fields.publication_url = page;
  if (!fields.no_refusal_check) missing.push("no_refusal_check");
  if (!fields.title) missing.push("title");
  if (!fields.role_relevance_note) missing.push("role_relevance_note");
  return { fields, missing, refusal: flag === "no" };
}

function unitedStatesFields(row: ContactRow): ComplianceDecision["fields"] {
  const fields = emptyFields();
  fields.title = (row.title ?? "").trim();
  fields.state_per_apollo = (row.statePerApollo ?? "").trim();
  return fields;
}

/**
 * One row, one check point. A do-not-contact, opt-out, already-sent, or
 * suite-listed row is never draftable. The same inputs and date produce
 * the same stamp.
 */
export function assessCompliance(
  row: ContactRow,
  lists: ComplianceLists,
  point: CheckPoint,
  on: string,
  prior?: SuppressionStamps,
  queuedDomains?: ReadonlySet<string>,
): ComplianceDecision {
  const fields = row.country === "United States" ? unitedStatesFields(row) : canadaFields(row).fields;
  if (!DATE.test(on)) {
    return blocked("check date is not a calendar date", "held", withStamp(prior, point, "undated", "held"), fields);
  }
  if (!sentCardSetComplete(lists.sentCards)) {
    return blocked("sent card set is incomplete", "incomplete-sent-set", withStamp(prior, point, on, "held"), fields);
  }

  const suite = lists.suite ?? SUITE_RENTAL_SUPPRESSION;
  if (lists.dnc.some((entry) => listedMatch(row, entry))) {
    return blocked("do not contact", "dnc", withStamp(prior, point, on, "dnc"), fields);
  }
  if (lists.optOuts.some((entry) => listedMatch(row, entry))) {
    return blocked("opt-out", "opt-out", withStamp(prior, point, on, "opt-out"), fields);
  }
  if (lists.sentCards.some((entry) => listedMatch(row, entry)) || lists.sendLog.some((entry) => listedMatch(row, entry))) {
    const viaLog = lists.sendLog.some((entry) => listedMatch(row, entry));
    return blocked("already sent", viaLog ? "send-log" : "sent", withStamp(prior, point, on, "already-sent"), fields);
  }
  if (row.lane === "suite" || suite.some((entry) => listedMatch(row, entry))) {
    const reason = row.lane === "suite"
      ? "suite rental prospects stay on their own list"
      : "suite rental list";
    return blocked(reason, "suite", withStamp(prior, point, on, "suite"), fields);
  }

  const stamps = withStamp(prior, point, on, "clear");
  if (row.country !== "Canada" && row.country !== "United States") {
    return blocked("outside Canada and the United States", "clear", stamps, fields);
  }

  if (row.country === "United States") {
    if (!fields.state_per_apollo) return blocked("state per Apollo missing", "clear", stamps, fields);
    if (fields.state_per_apollo === STATE_PER_APOLLO_BASIS) return blocked("state per Apollo missing", "clear", stamps, fields);
    const domain = normalizeDomain(row.domain);
    if (queuedDomains?.has(domain)) return blocked("one person per company", "duplicate-company", stamps, fields);
    return { draft: true, reason: "", dedupe: "clear", stamps, fields };
  }

  const canada = canadaFields(row);
  if (canada.refusal) return blocked("no unsolicited email", "clear", stamps, canada.fields);
  if (canada.fields.title && !roleIsRelevant(canada.fields.title)) {
    return blocked("role not relevant", "clear", stamps, canada.fields);
  }
  if (canada.missing.length > 0) {
    return blocked(`consent record missing ${canada.missing.join(", ")}`, "clear", stamps, canada.fields);
  }
  const domain = normalizeDomain(row.domain);
  if (queuedDomains?.has(domain)) return blocked("one person per company", "duplicate-company", stamps, canada.fields);
  return { draft: true, reason: "", dedupe: "clear", stamps, fields: canada.fields };
}

/**
 * Queue at most one person per company. Later rows at a domain already
 * queued, sent, or listed are not draftable. Suppressed rows are not queued.
 */
export function queueContacts(
  rows: readonly ContactRow[],
  lists: ComplianceLists,
  point: CheckPoint,
  on: string,
): ComplianceDecision[] {
  const queued = new Set<string>();
  return rows.map((row) => {
    const decision = assessCompliance(row, lists, point, on, undefined, queued);
    if (decision.draft) queued.add(normalizeDomain(row.domain));
    return decision;
  });
}
