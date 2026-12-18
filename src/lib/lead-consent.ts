/**
 * Per-lead consent record. The shape follows the card's country, from companyCountry on place and city.
 * Canada holds an email source, the ISO date that source was checked,
 * whether it has no "no unsolicited email" statement, and one line on why the role fits.
 * The email source is the literal "Apollo", or an https page URL.
 * A record that still has publishedEmailUrl is read as that email source.
 * The United States holds the state.
 *
 * Send, Send All, and desk selection do not refuse a Canadian card for this record.
 * A missing field, a no on the unsolicited statement, and a record with no staff stamp stay on the card.
 * Chris accepted the CASL risk on Apollo-sourced emails on 8 December 2026.
 * An unknown country is not refused here. There is no consent shape to require.
 * Any other country is still refused by this check.
 * A United States card is still refused when the state is missing or the record has no staff stamp.
 *
 * A do-not-contact hit is still refused as do-not-contact. This check runs beside that one.
 * checkedOn is an ISO 8601 calendar date, YYYY-MM-DD. A timestamp is not a date.
 * On a Canadian write, checkedOn after today in Edmonton is refused. That does not block Send.
 */

import { companyCountry, type PhaseOneCountry } from "../data/hunter-profile.ts";
import { projectedCanadaConsent } from "./apollo-consent.ts";
import type { CaslBasis } from "./hunter-phase.ts";
import {
  edmontonToday,
  type CanadaConsent,
  type ConsentEvidence,
  type ConsentEvidenceMap,
  type ConsentFieldName,
  type LeadConsent,
  type UnitedStatesConsent,
} from "./lead-score.ts";

export const CONSENT_UNKNOWN_COUNTRY = "The card's country is unknown.";
export const CONSENT_OUTSIDE_COUNTRY = "This card is outside Canada and the United States.";
export const CONSENT_UNSOLICITED = "The published page has a statement against unsolicited email.";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_FIT = /^[A-Za-z0-9][A-Za-z0-9 .,'’:;\/_+#()?!&-]{2,199}$/;
const CANADA_KEYS = new Set(["country", "emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit"]);
const UNITED_STATES_KEYS = new Set(["country", "state"]);

/** The only non-URL email source. Stored and matched exactly, after trim. */
export const APOLLO_EMAIL_SOURCE = "Apollo";
/** Desk line for an Apollo email source. The wording is fixed. */
export const APOLLO_DESK_LINE = "Email source: Apollo (risk accepted by Chris, 1 Dec)";
/** Flag when Apollo's organization object has no usable US state. The words are the signal. */
export const APOLLO_STATE_UNKNOWN = "State unknown (source: Apollo)";
/** Muted line under a Hunter-written US state. Not a chip. */
export const HUNTER_BOT_LINE = "Hunter (bot), not a human check";
/** Hunter's writer on a stamped consent record. */
export const HUNTER_CONSENT_WRITER = "hunter";

const PULLED_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Desk date for a stored ISO calendar date. `2026-12-04` is `4 Dec 2026`. */
export function formatConsentPulledDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return "";
  const month = PULLED_MONTHS[Number(match[2]) - 1];
  const day = Number(match[3]);
  if (!month || day < 1 || day > 31) return "";
  return `${day} ${month} ${match[1]}`;
}

/** Visible US line. The state is the full name. Blank org id or date is left off the line. */
export function hunterApolloStateLine(state: string, orgId: string, pulledOn: string): string {
  const detail = [orgId.trim(), formatConsentPulledDate(pulledOn)].filter(Boolean).join(", ");
  return detail ? `Company state per Apollo: ${state} (${detail})` : `Company state per Apollo: ${state}`;
}

const US_STATE_NAMES = [
  "Alabama",
  "Alaska",
  "Arizona",
  "Arkansas",
  "California",
  "Colorado",
  "Connecticut",
  "Delaware",
  "District of Columbia",
  "Florida",
  "Georgia",
  "Hawaii",
  "Idaho",
  "Illinois",
  "Indiana",
  "Iowa",
  "Kansas",
  "Kentucky",
  "Louisiana",
  "Maine",
  "Maryland",
  "Massachusetts",
  "Michigan",
  "Minnesota",
  "Mississippi",
  "Missouri",
  "Montana",
  "Nebraska",
  "Nevada",
  "New Hampshire",
  "New Jersey",
  "New Mexico",
  "New York",
  "North Carolina",
  "North Dakota",
  "Ohio",
  "Oklahoma",
  "Oregon",
  "Pennsylvania",
  "Rhode Island",
  "South Carolina",
  "South Dakota",
  "Tennessee",
  "Texas",
  "Utah",
  "Vermont",
  "Virginia",
  "Washington",
  "West Virginia",
  "Wisconsin",
  "Wyoming",
] as const;

const US_STATE_CODES = [
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "DC",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
] as const;

const US_BY_CODE: Record<string, string> = {};
const US_BY_NAME: Record<string, string> = {};
for (let index = 0; index < US_STATE_NAMES.length; index += 1) {
  const name = US_STATE_NAMES[index] ?? "";
  const code = US_STATE_CODES[index] ?? "";
  US_BY_CODE[code] = name;
  US_BY_NAME[name.toLowerCase()] = name;
}

export type ConsentCard = {
  place?: string | null;
  city?: string | null;
  page?: string | null;
  state?: string | null;
  country?: string | null;
  apolloCountry?: string | null;
  apolloState?: string | null;
  consent?: LeadConsent | null;
  cardFlags?: readonly string[] | null;
  /** Company email source. An Apollo-sourced card can adopt this when consent has no source yet. */
  emailSource?: string | null;
  contactSource?: "Apollo" | "Public page" | null;
  buyerTitle?: string | null;
  casl?: CaslBasis | null;
  apolloPersonId?: string | null;
  contactRetrievedOn?: string | null;
  apolloPulledOn?: string | null;
};

export type ConsentDeskLine = {
  label: string;
  text: string;
  missing: boolean;
  href?: string;
  /** Warn chip instead of the red missing line. The refusal still uses `text`. */
  chip?: "warn";
  chipText?: string;
  /** Muted detail under the line. Not a chip. */
  detail?: string;
  /** Set when `detail` is Hunter's Apollo id and pull date. */
  evidenceKind?: "apollo";
  /** Visible only. Set when this line's send snapshot evidence is `none`. It does not refuse a send. */
  evidenceNote?: string;
  /**
   * Archer evidence. The label is the page name, never the bare URL.
   * `before` and `after` sit around the link, for example "Checked " and " on 4 Dec 2026".
   */
  detailLink?: { href: string; label: string; before: string; after: string };
};

export type ConsentDesk = {
  country: PhaseOneCountry;
  lines: ConsentDeskLine[];
  /** A consent object is stored on the card. Missing fields are not the same as no record. */
  recorded: boolean;
  /** The legal fields are filled. Send does not require this for Canada or an unknown country. */
  complete: boolean;
};

export type ConsentWrite =
  | { ok: true; consent: LeadConsent }
  | { ok: false; field: string };

function httpsPageUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (!url || url.length > 500 || /\s/.test(url)) return "";
  if (!/^https:\/\//i.test(url)) return "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) return "";
  return url;
}

/** ISO 8601 calendar date. A real YYYY-MM-DD. A time of day is rejected. */
function isoDate(value: unknown): string {
  if (typeof value !== "string") return "";
  const date = value.trim();
  if (!ISO_DATE.test(date)) return "";
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return "";
  return date;
}

function roleFitLine(value: unknown): string {
  if (typeof value !== "string" || /[\r\n]/.test(value)) return "";
  const trimmed = value.trim().replace(/[ \t]+/g, " ");
  if (!ROLE_FIT.test(trimmed)) return "";
  return trimmed;
}

function yesNo(value: unknown): "yes" | "no" | "" {
  if (typeof value !== "string") return "";
  const text = value.trim().toLowerCase();
  if (text === "yes" || text === "no") return text;
  return "";
}

/** Full state name, from a name or a postal abbreviation. Empty when it is not a US state. */
export function canonicalUsState(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > 40) return "";
  const named = US_BY_NAME[trimmed.toLowerCase()];
  if (named) return named;
  const code = trimmed.replace(/\./g, "").toUpperCase();
  return US_BY_CODE[code] ?? "";
}

function missingLine(label: string, name: string): ConsentDeskLine {
  return { label, text: `Missing: ${name}`, missing: true };
}

/**
 * Apollo, or an https page.
 * A legacy record's publishedEmailUrl counts when emailSource is absent or not a valid source.
 */
export function canadaEmailSource(record: { emailSource?: unknown; publishedEmailUrl?: unknown } | null | undefined): string {
  if (!record) return "";
  if (typeof record.emailSource === "string" && record.emailSource.trim() === APOLLO_EMAIL_SOURCE) return APOLLO_EMAIL_SOURCE;
  const fromSource = httpsPageUrl(record.emailSource);
  if (fromSource) return fromSource;
  return httpsPageUrl(record.publishedEmailUrl);
}

function writtenEmailSource(value: unknown): string {
  if (typeof value !== "string") return "";
  if (value.trim() === APOLLO_EMAIL_SOURCE) return APOLLO_EMAIL_SOURCE;
  return httpsPageUrl(value);
}

function sourceLine(source: string): ConsentDeskLine {
  if (!source) return missingLine("emailSource", "email source");
  if (source === APOLLO_EMAIL_SOURCE) return { label: "emailSource", text: APOLLO_DESK_LINE, missing: false };
  return { label: "emailSource", text: `Published email URL: ${source}`, missing: false, href: source };
}

function canadaLines(consent: LeadConsent | null | undefined): ConsentDeskLine[] {
  const record = consent?.country === "Canada" ? consent : null;
  const source = record ? canadaEmailSource(record) : "";
  const date = record ? isoDate(record.checkedOn) : "";
  const statement = record ? yesNo(record.noUnsolicitedStatement) : "";
  const role = record ? roleFitLine(record.roleFit) : "";
  return [
    withFieldEvidence(sourceLine(source), record, "emailSource"),
    withFieldEvidence(
      date ? { label: "checkedOn", text: `Date checked: ${date}`, missing: false } : missingLine("checkedOn", "date checked"),
      record,
      "checkedOn",
    ),
    withFieldEvidence(
      statement
        ? { label: "noUnsolicitedStatement", text: `No unsolicited statement: ${statement}`, missing: false }
        : missingLine("noUnsolicitedStatement", "no unsolicited statement"),
      record,
      "noUnsolicitedStatement",
    ),
    withFieldEvidence(
      role ? { label: "roleFit", text: `Role fit: ${role}`, missing: false } : missingLine("roleFit", "role fit"),
      record,
      "roleFit",
    ),
  ];
}

function unitedStatesLine(consent: LeadConsent | null | undefined, flags: readonly string[]): ConsentDeskLine {
  const state = consent?.country === "United States" ? canonicalUsState(consent.state) : "";
  if (!state) {
    const missing = flags.includes(APOLLO_STATE_UNKNOWN)
      ? { label: "state", text: "Missing: state", missing: true, chip: "warn" as const, chipText: APOLLO_STATE_UNKNOWN }
      : missingLine("state", "state");
    return missing;
  }
  if (consent?.country === "United States" && consent.writer === HUNTER_CONSENT_WRITER) {
    return markUnrecorded(
      {
        label: "state",
        text: hunterApolloStateLine(state, consent.apolloId || consent.source || "", consent.pulledOn ?? ""),
        missing: false,
        detail: HUNTER_BOT_LINE,
      },
      consent,
      "state",
    );
  }
  return withFieldEvidence({ label: "state", text: `State: ${state}`, missing: false }, consent, "state");
}

/** What the lead card shows above Send. */
export function consentDesk(company: ConsentCard): ConsentDesk {
  const view = consentView(company);
  return { ...view, recorded: company.consent != null, complete: consentRefusal(view, company) === "" };
}

function consentView(company: ConsentCard): Pick<ConsentDesk, "country" | "lines"> {
  const country = companyCountry(company);
  if (country === "Canada") return { country, lines: canadaLines(projectedCanadaConsent(company) ?? company.consent) };
  if (country === "United States") return { country, lines: [unitedStatesLine(company.consent, company.cardFlags ?? [])] };
  const text = country === "unknown" ? CONSENT_UNKNOWN_COUNTRY : CONSENT_OUTSIDE_COUNTRY;
  return { country, lines: [{ label: "country", text, missing: true }] };
}

/**
 * Why the stored record is incomplete, or an empty string when the legal fields are filled.
 * The desk uses this for `complete`. Send uses `consentSendRefusal`.
 */
function consentRefusal(view: Pick<ConsentDesk, "country" | "lines">, company: ConsentCard): string {
  if (view.country === "unknown") return CONSENT_UNKNOWN_COUNTRY;
  if (view.country !== "Canada" && view.country !== "United States") return CONSENT_OUTSIDE_COUNTRY;
  const missing = view.lines.filter((line) => line.missing);
  if (missing.length) return `Missing: ${missing.map((line) => line.text.slice("Missing: ".length)).join(", ")}`;
  if (view.country === "Canada") {
    const stored = company.consent?.country === "Canada" ? company.consent.noUnsolicitedStatement : "";
    const projected = projectedCanadaConsent(company)?.noUnsolicitedStatement ?? "";
    const statement = stored || projected;
    if (statement !== "yes") return CONSENT_UNSOLICITED;
  }
  if (company.consent && (!company.consent.recordedAt || !company.consent.writer)) return CONSENT_LEGACY_UNSTAMPED;
  return "";
}

/** A stored record with legal fields but no server stamp. Send and Send All still block a United States card. A Canadian card is not blocked. */
export const CONSENT_LEGACY_UNSTAMPED = "consent needs a staff re-check";

/**
 * Why Send, Send All, or desk selection must refuse, or an empty string when it may proceed.
 * A Canadian record is optional. Missing fields, a no on the unsolicited statement,
 * and a record with no staff stamp do not refuse.
 * An unknown country does not refuse. The blank-country hold is a separate check.
 * A United States card still refuses a missing state or a record with no staff stamp.
 * Any other country still refuses.
 */
export function consentSendRefusal(company: ConsentCard): string {
  const view = consentView(company);
  if (view.country === "Canada" || view.country === "unknown") return "";
  return consentRefusal(view, company);
}

/** Desk label when a line's send snapshot evidence is `none`. Visible only. It does not refuse a send. */
export const EVIDENCE_NOT_RECORDED = "Evidence not recorded";

/**
 * Whether an Archer finding narrows what staff already recorded.
 * A no-unsolicited statement, an address that is no longer the published https source, or an opt-out.
 * This flag is stored on the pending entry. It does not govern Send.
 */
export function consentFindingNarrows(input: {
  cardFlags?: readonly string[];
  noUnsolicitedNotice?: boolean;
  priorEmailSource?: string;
  finding: LeadConsent;
  optedOut?: boolean;
}): boolean {
  const statement =
    (input.finding.country === "Canada" && input.finding.noUnsolicitedStatement === "no") ||
    input.noUnsolicitedNotice === false ||
    (input.cardFlags ?? []).includes("No unsolicited email");
  const prior = input.priorEmailSource ?? "";
  const next = input.finding.country === "Canada" ? canadaEmailSource(input.finding) : "";
  const unpublished = prior.startsWith("https://") && next !== prior;
  return statement || unpublished || input.optedOut === true;
}

type ConsentStamp = {
  country?: "Canada" | "United States";
  state?: string;
  emailSource?: string;
  publishedEmailUrl?: string;
  checkedOn?: string;
  noUnsolicitedStatement?: string;
  roleFit?: string;
  writer?: string;
  wrote?: string[];
};

function stampWrote(entry: ConsentStamp, field: string): boolean {
  if (Array.isArray(entry.wrote)) return entry.wrote.includes(field);
  if (field === "state") return entry.country === "United States" && Boolean(entry.state);
  if (field === "emailSource") return Boolean(canadaEmailSource(entry));
  if (field === "checkedOn") return Boolean(entry.checkedOn);
  if (field === "noUnsolicitedStatement") return Boolean(entry.noUnsolicitedStatement);
  if (field === "roleFit") return Boolean(entry.roleFit);
  return false;
}

/**
 * Who wrote one legal field. History is oldest first, then the current stamp.
 * A stamp with `wrote` owns only those fields. An older stamp owns each field that has a value.
 */
export function consentFieldOwner(consent: LeadConsent | undefined, field: string): string {
  if (!consent) return "";
  const entries: ConsentStamp[] = [...(consent.history ?? []), consent];
  let owner = "";
  for (const entry of entries) {
    if (stampWrote(entry, field)) owner = entry.writer ?? "";
  }
  return owner;
}

const CONSENT_FIELDS: ConsentFieldName[] = ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit", "state"];

function isConsentField(value: string): value is ConsentFieldName {
  return (CONSENT_FIELDS as readonly string[]).includes(value);
}

type FieldStamp = {
  writer: string;
  recordedAt: string;
  evidence?: ConsentEvidence;
};

/**
 * Writer, time, and evidence for one legal field.
 * History is oldest first, then the current stamp. A stamp with `wrote` owns only those fields.
 */
export function consentFieldStamp(consent: LeadConsent | undefined, field: string): FieldStamp | null {
  if (!consent) return null;
  const entries = [...(consent.history ?? []), consent];
  let found: FieldStamp | null = null;
  for (const entry of entries) {
    if (!stampWrote(entry, field)) continue;
    const evidence = isConsentField(field) ? entry.evidence?.[field] : undefined;
    found = {
      writer: entry.writer ?? "",
      recordedAt: entry.recordedAt ?? "",
      ...(evidence ? { evidence } : {}),
    };
  }
  return found;
}

/**
 * Visible name for a Legal page. This repo has no Legal page list, so the name is the
 * hostname and path. The scheme and query are left off. The href stays the full https URL.
 */
export function consentPageLabel(pageUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(pageUrl);
  } catch {
    return pageUrl;
  }
  const host = parsed.hostname.replace(/^www\./i, "");
  let path = parsed.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (!path || path === "/") return host;
  return `${host}${path}`;
}

function evidenceWasRecorded(evidence: ConsentEvidence | undefined) {
  return Boolean(evidence?.pageUrl || evidence?.checkedOn || evidence?.apolloId || evidence?.pulledOn);
}

/** A line with no recorded evidence is labelled. The label is not a send refusal. */
function markUnrecorded(line: ConsentDeskLine, consent: LeadConsent | null | undefined, field: ConsentFieldName): ConsentDeskLine {
  const evidence = consent ? consentFieldStamp(consent, field)?.evidence : undefined;
  if (evidenceWasRecorded(evidence)) return line;
  return { ...line, evidenceNote: EVIDENCE_NOT_RECORDED };
}

function withFieldEvidence(line: ConsentDeskLine, consent: LeadConsent | null | undefined, field: ConsentFieldName): ConsentDeskLine {
  if (line.missing || !consent) return line;
  const evidence = consentFieldStamp(consent, field)?.evidence;
  if (!evidenceWasRecorded(evidence) || !evidence) return markUnrecorded(line, consent, field);
  if (evidence.pageUrl && evidence.checkedOn) {
    const date = formatConsentPulledDate(evidence.checkedOn);
    if (!date) return line;
    return {
      ...line,
      detailLink: {
        href: evidence.pageUrl,
        label: consentPageLabel(evidence.pageUrl),
        before: "Checked ",
        after: ` on ${date}`,
      },
    };
  }
  if (evidence.apolloId) {
    const date = evidence.pulledOn ? formatConsentPulledDate(evidence.pulledOn) : "";
    return {
      ...line,
      detail: date ? `${evidence.apolloId}, ${date}` : evidence.apolloId,
      evidenceKind: "apollo",
    };
  }
  return markUnrecorded(line, consent, field);
}

const ARCHER_EVIDENCE_KEYS = new Set(["pageUrl", "checkedOn"]);

type ArcherEvidenceResult =
  | { ok: true; pageUrl: string; checkedOn: string }
  | { ok: false; field: "evidence"; message: string };

/**
 * Archer evidence for the fields this stamp actually changes.
 * A Canadian write that changes a field must supply pageUrl and checkedOn.
 * pageUrl must equal the write's https email source. checkedOn must equal consent.checkedOn.
 * An unchanged Apollo email source is not credited, so a page is not stored on it.
 * A card whose email source is already Apollo can take checkedOn, the statement, and roleFit.
 * The page is evidence for those fields. It is not stored on the Apollo email source.
 * A new Apollo email source on a card that is not Apollo-sourced cannot take a page.
 * A US write that changes the state needs an https page and a date. It has no email source to match.
 * An unchanged state is not credited, so it does not need a page and it keeps the writer already on the record.
 */
export function readArcherEvidence(supplied: unknown, consent: LeadConsent, card?: ConsentCard): ArcherEvidenceResult {
  if (consent.country === "Canada") return readCanadianArcherEvidence(supplied, consent, card);
  if (!(consent.wrote ?? []).includes("state")) return { ok: true, pageUrl: "", checkedOn: "" };
  return readPageEvidence(supplied, true);
}

/**
 * Fields whose value changed. A key Archer re-sends with the same value is not credited.
 * An empty list is stored as `wrote: []` so this stamp does not claim every filled field.
 * An unchanged Apollo email source keeps the id and pull date already on the record.
 * An unchanged US state keeps the writer, the Apollo id, and the evidence already on the record.
 */
export function creditArcherWrote(consent: LeadConsent, existing: LeadConsent | undefined): LeadConsent {
  if (consent.country === "United States") return creditUnchangedUsState(consent, existing);
  const prior = existing?.country === "Canada" ? existing : null;
  const claimed = consent.wrote ?? [];
  const wrote: string[] = [];
  if (claimed.includes("emailSource") && canadaEmailSource(consent) !== (prior ? canadaEmailSource(prior) : "")) {
    wrote.push("emailSource");
  }
  if (claimed.includes("checkedOn") && (consent.checkedOn ?? "") !== (prior?.checkedOn ?? "")) wrote.push("checkedOn");
  if (claimed.includes("noUnsolicitedStatement") && (consent.noUnsolicitedStatement ?? "") !== (prior?.noUnsolicitedStatement ?? "")) {
    wrote.push("noUnsolicitedStatement");
  }
  if (claimed.includes("roleFit") && (consent.roleFit ?? "") !== (prior?.roleFit ?? "")) wrote.push("roleFit");
  const next: CanadaConsent = { ...consent, wrote };
  if (
    !wrote.includes("emailSource") &&
    prior &&
    canadaEmailSource(consent) === APOLLO_EMAIL_SOURCE &&
    canadaEmailSource(prior) === APOLLO_EMAIL_SOURCE
  ) {
    if (prior.apolloId) next.apolloId = prior.apolloId;
    if (prior.pulledOn) next.pulledOn = prior.pulledOn;
    if (prior.source) next.source = prior.source;
  }
  return next;
}

/** Same rule as Canada: a state Archer did not change is not credited, and the stored Apollo proof stays. */
function creditUnchangedUsState(consent: UnitedStatesConsent, existing: LeadConsent | undefined): UnitedStatesConsent {
  const prior = existing?.country === "United States" ? existing : null;
  const claimed = consent.wrote ?? [];
  const wrote: string[] = [];
  if (claimed.includes("state") && consent.state !== (prior?.state ?? "")) wrote.push("state");
  const next: UnitedStatesConsent = { ...consent, wrote };
  if (!wrote.includes("state") && prior) {
    if (prior.apolloId) next.apolloId = prior.apolloId;
    if (prior.pulledOn) next.pulledOn = prior.pulledOn;
    if (prior.source) next.source = prior.source;
  }
  return next;
}

function cardEmailIsApollo(card: ConsentCard | undefined) {
  return (card?.emailSource ?? "").trim() === APOLLO_EMAIL_SOURCE;
}

function storedHttpsEmailSource(card: ConsentCard | undefined) {
  const consent = card?.consent;
  if (!consent || consent.country !== "Canada") return false;
  return canadaEmailSource(consent).startsWith("https://");
}

function readCanadianArcherEvidence(supplied: unknown, consent: CanadaConsent, card?: ConsentCard): ArcherEvidenceResult {
  const wrote = consent.wrote ?? [];
  const source = canadaEmailSource(consent);
  const otherFields = wrote.filter((field) => field !== "emailSource");
  if (wrote.includes("emailSource") && source === APOLLO_EMAIL_SOURCE) {
    const apolloCard = cardEmailIsApollo(card) && !storedHttpsEmailSource(card) && otherFields.length > 0;
    if (!apolloCard) {
      return { ok: false, field: "evidence", message: "An Apollo email source cannot take a page as evidence." };
    }
  }
  if (wrote.length === 0) return { ok: true, pageUrl: "", checkedOn: "" };
  if (source !== APOLLO_EMAIL_SOURCE && !source.startsWith("https://")) {
    return { ok: false, field: "evidence", message: "Evidence page must be the https email source." };
  }
  const page = readPageEvidence(supplied, true);
  if (!page.ok) return page;
  if (isoDate(consent.checkedOn) !== page.checkedOn) {
    return { ok: false, field: "evidence", message: "Evidence date must be the date checked." };
  }
  if (source.startsWith("https://") && page.pageUrl !== source) {
    return { ok: false, field: "evidence", message: "Evidence page must be the https email source." };
  }
  return page;
}

/** https page and date. Canadian writes require both keys. A US write accepts the same pair and does not infer one. */
function readPageEvidence(supplied: unknown, requireBoth: boolean): ArcherEvidenceResult {
  if (supplied === undefined || supplied === null) {
    return { ok: false, field: "evidence", message: "Evidence needs the page and the date checked." };
  }
  if (typeof supplied !== "object" || Array.isArray(supplied)) {
    return { ok: false, field: "evidence", message: "Evidence needs the page and the date checked." };
  }
  const row = supplied as Record<string, unknown>;
  if (unexpectedKey(row, ARCHER_EVIDENCE_KEYS)) {
    return { ok: false, field: "evidence", message: "Evidence needs the page and the date checked." };
  }
  const hasPage = "pageUrl" in row;
  const hasDate = "checkedOn" in row;
  if (requireBoth && (!hasPage || !hasDate)) {
    return { ok: false, field: "evidence", message: "Evidence needs both the page and the date checked." };
  }
  let pageUrl = "";
  let checkedOn = "";
  if (hasPage) {
    pageUrl = httpsPageUrl(row.pageUrl);
    if (!pageUrl) return { ok: false, field: "evidence", message: "Evidence page must be an https page." };
  }
  if (hasDate) {
    checkedOn = isoDate(row.checkedOn);
    if (!checkedOn || checkedOn > edmontonToday()) {
      return { ok: false, field: "evidence", message: "Evidence date must be a real date on or before today." };
    }
  }
  if (!pageUrl || !checkedOn) {
    return { ok: false, field: "evidence", message: "Evidence needs the page and the date checked." };
  }
  return { ok: true, pageUrl, checkedOn };
}

function usableApolloId(value: unknown): string {
  if (typeof value !== "string") return "";
  const id = value.trim();
  if (!id || id.length > 80 || /\s/.test(id) || id.includes("@") || id.includes("/")) return "";
  return id;
}

/**
 * Page proof for the fields this stamp wrote.
 * An Apollo email source keeps the person id and pull date. The page is not stored on it.
 */
export function evidenceForArcherStamp(consent: LeadConsent, page: { pageUrl: string; checkedOn: string }): LeadConsent {
  const map: ConsentEvidenceMap = {};
  const apolloSource = consent.country === "Canada" && canadaEmailSource(consent) === APOLLO_EMAIL_SOURCE;
  for (const field of consent.wrote ?? []) {
    if (!isConsentField(field)) continue;
    if (field === "emailSource" && apolloSource) {
      const apolloId = usableApolloId(consent.apolloId) || usableApolloId(consent.source);
      const pulledOn = isoDate(consent.pulledOn);
      const proof: ConsentEvidence = {};
      if (apolloId) proof.apolloId = apolloId;
      if (pulledOn) proof.pulledOn = pulledOn;
      if (proof.apolloId || proof.pulledOn) map.emailSource = proof;
      continue;
    }
    map[field] = { pageUrl: page.pageUrl, checkedOn: page.checkedOn };
  }
  if (Object.keys(map).length === 0) return consent;
  return { ...consent, evidence: map };
}

/** Puts one proof object on every field this stamp wrote. */
export function applyFieldEvidence(consent: LeadConsent, evidence: ConsentEvidence): LeadConsent {
  const map: ConsentEvidenceMap = {};
  for (const field of consent.wrote ?? []) {
    if (!isConsentField(field)) continue;
    map[field] = { ...evidence };
  }
  if (Object.keys(map).length === 0) return consent;
  return { ...consent, evidence: map };
}

/**
 * Staff evidence only when this stamp wrote an https email source the desk already sent.
 * Apollo, a US state, and a role line do not invent a source.
 */
export function staffFieldEvidence(consent: LeadConsent): ConsentEvidenceMap | undefined {
  if (consent.country !== "Canada") return undefined;
  if (!consent.wrote?.includes("emailSource")) return undefined;
  const source = canadaEmailSource(consent);
  if (!source.startsWith("https://")) return undefined;
  const evidence: ConsentEvidence = { pageUrl: source };
  if (consent.checkedOn) evidence.checkedOn = consent.checkedOn;
  return { emailSource: evidence };
}

/** True when a person other than Hunter or Archer owns any filled legal field. */
export function consentHasHumanField(consent: LeadConsent | undefined): boolean {
  if (!consent) return false;
  const fields = consent.country === "United States" ? ["state"] : ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit"];
  return fields.some((field) => {
    const owner = consentFieldOwner(consent, field);
    return owner !== "" && owner !== "archer" && owner !== HUNTER_CONSENT_WRITER;
  });
}

function unexpectedKey(row: Record<string, unknown>, allowed: Set<string>): string {
  for (const key of Object.keys(row)) {
    if (!allowed.has(key)) return key;
  }
  return "";
}

type OptionalField<T> = { ok: true; value: T } | { ok: false; field: string };

function readOptionalDate(row: Record<string, unknown>, key: string, existing: string | undefined): OptionalField<string> {
  if (!(key in row)) {
    const kept = isoDate(existing);
    return kept && kept <= edmontonToday() ? { ok: true, value: kept } : { ok: true, value: "" };
  }
  const date = isoDate(row[key]);
  if (!date || date > edmontonToday()) return { ok: false, field: key };
  return { ok: true, value: date };
}

function readOptionalYesNo(
  row: Record<string, unknown>,
  key: string,
  existing: string | undefined,
): OptionalField<"yes" | "no" | ""> {
  if (!(key in row)) {
    const kept = yesNo(existing);
    return { ok: true, value: kept };
  }
  const value = yesNo(row[key]);
  if (!value) return { ok: false, field: key };
  return { ok: true, value };
}

function readOptionalRole(row: Record<string, unknown>, existing: string | undefined): OptionalField<string> {
  if (!("roleFit" in row)) {
    const kept = roleFitLine(existing);
    return { ok: true, value: kept };
  }
  const value = roleFitLine(row.roleFit);
  if (!value) return { ok: false, field: "roleFit" };
  return { ok: true, value };
}

/**
 * A partial Canadian record is valid.
 * Hunter may send only emailSource. Archer may send the other three and omit emailSource when the card already has one.
 * When the company email source is already Apollo and consent has none, that Apollo source is used.
 * A key that is present and invalid is refused. A key that is absent is copied from the stored record.
 * This does not invent noUnsolicitedStatement or roleFit.
 * Send does not require the four Canadian fields. This function does not either.
 */
function readCanadaConsent(row: Record<string, unknown>, existing: CanadaConsent | null, card: ConsentCard): ConsentWrite {
  const extra = unexpectedKey(row, CANADA_KEYS);
  if (extra) return { ok: false, field: extra };
  let emailSource = "";
  let adoptedCardSource = false;
  if ("emailSource" in row || "publishedEmailUrl" in row) {
    emailSource = writtenEmailSource(row.emailSource);
    if (!emailSource) return { ok: false, field: "emailSource" };
  } else {
    emailSource = existing ? canadaEmailSource(existing) : "";
    if (!emailSource && cardEmailIsApollo(card)) {
      emailSource = APOLLO_EMAIL_SOURCE;
      adoptedCardSource = true;
    }
    if (!emailSource) return { ok: false, field: "emailSource" };
  }
  const checked = readOptionalDate(row, "checkedOn", existing?.checkedOn);
  if (!checked.ok) return checked;
  const statement = readOptionalYesNo(row, "noUnsolicitedStatement", existing?.noUnsolicitedStatement);
  if (!statement.ok) return statement;
  const role = readOptionalRole(row, existing?.roleFit);
  if (!role.ok) return role;
  const consent: CanadaConsent = { country: "Canada", emailSource };
  if (checked.value) consent.checkedOn = checked.value;
  if (statement.value) consent.noUnsolicitedStatement = statement.value;
  if (role.value) consent.roleFit = role.value;
  if (
    emailSource === APOLLO_EMAIL_SOURCE &&
    existing &&
    canadaEmailSource(existing) === APOLLO_EMAIL_SOURCE &&
    !("emailSource" in row)
  ) {
    if (existing.apolloId) consent.apolloId = existing.apolloId;
    if (existing.pulledOn) consent.pulledOn = existing.pulledOn;
    if (existing.source) consent.source = existing.source;
  }
  rememberApolloProof(consent, existing, card);
  const wrote: string[] = [];
  if ("emailSource" in row || "publishedEmailUrl" in row || adoptedCardSource) wrote.push("emailSource");
  if ("checkedOn" in row) wrote.push("checkedOn");
  if ("noUnsolicitedStatement" in row) wrote.push("noUnsolicitedStatement");
  if ("roleFit" in row) wrote.push("roleFit");
  if (wrote.length) consent.wrote = wrote;
  return { ok: true, consent };
}

/** Keeps an Apollo id and pull date already on the consent or the Apollo-sourced card. Does not invent a check. */
function rememberApolloProof(consent: CanadaConsent, existing: CanadaConsent | null, card: ConsentCard) {
  if (canadaEmailSource(consent) !== APOLLO_EMAIL_SOURCE || !cardEmailIsApollo(card)) return;
  if (!consent.apolloId) {
    const id = usableApolloId(existing?.apolloId) || usableApolloId(existing?.source) || usableApolloId(card.apolloPersonId);
    if (id) {
      consent.apolloId = id;
      if (!consent.source) consent.source = existing?.source || id;
    }
  }
  if (!consent.pulledOn) {
    const pulled = isoDate(existing?.pulledOn) || isoDate(card.contactRetrievedOn) || isoDate(card.apolloPulledOn);
    if (pulled) consent.pulledOn = pulled;
  }
}

function readUnitedStatesConsent(row: Record<string, unknown>): ConsentWrite {
  const extra = unexpectedKey(row, UNITED_STATES_KEYS);
  if (extra) return { ok: false, field: extra };
  const state = canonicalUsState(row.state);
  if (!state) return { ok: false, field: "state" };
  const consent: UnitedStatesConsent = { country: "United States", state, wrote: ["state"] };
  return { ok: true, consent };
}

/**
 * Archer consent body. The country must be the card's country.
 * A Canadian emailSource is the literal "Apollo" or an https page.
 * checkedOn must be a real YYYY-MM-DD, and not after today in Edmonton.
 * An unknown country, or any other country, is rejected.
 */
export function readConsentWrite(company: ConsentCard, value: unknown): ConsentWrite {
  const country = companyCountry({ place: company.place, city: company.city });
  if (country !== "Canada" && country !== "United States") return { ok: false, field: "country" };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, field: "consent" };
  const row = value as Record<string, unknown>;
  if (row.country !== country) return { ok: false, field: "country" };
  const existing = company.consent?.country === country ? company.consent : null;
  if (country === "Canada") return readCanadaConsent(row, existing?.country === "Canada" ? existing : null, company);
  return readUnitedStatesConsent(row);
}
