/**
 * Per-lead consent Legal requires before Send.
 * The record follows the card's country, from companyCountry on place and city.
 * Canada holds an email source, the ISO date that source was checked,
 * whether it has no "no unsolicited email" statement, and one line on why the role fits.
 * The email source is the literal "Apollo", or an https page URL.
 * A record that still has publishedEmailUrl is read as that email source.
 * The United States holds the state.
 *
 * Unknown country is refused. The card does not say Canada or the United States, so there is
 * no consent shape that could make the send lawful. This fails closed.
 * Any other country is refused. Send stays inside Canada and the United States.
 *
 * A do-not-contact hit is still refused as do-not-contact. This check runs beside that one.
 * checkedOn is an ISO 8601 calendar date, YYYY-MM-DD. A timestamp is not a date.
 * On a Canadian card, checkedOn after today in Edmonton is refused.
 */

import { companyCountry, type PhaseOneCountry } from "../data/hunter-profile.ts";
import { edmontonToday, type LeadConsent } from "./lead-score.ts";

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
  consent?: LeadConsent | null;
};

export type ConsentDeskLine = {
  label: string;
  text: string;
  missing: boolean;
  href?: string;
};

export type ConsentDesk = {
  country: PhaseOneCountry;
  lines: ConsentDeskLine[];
  /** A consent object is stored on the card. Missing fields are not the same as no record. */
  recorded: boolean;
  /** The legal fields are complete, so the hold line may say consent was saved. */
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
    sourceLine(source),
    date
      ? { label: "checkedOn", text: `Date checked: ${date}`, missing: false }
      : missingLine("checkedOn", "date checked"),
    statement
      ? { label: "noUnsolicitedStatement", text: `No unsolicited statement: ${statement}`, missing: false }
      : missingLine("noUnsolicitedStatement", "no unsolicited statement"),
    role ? { label: "roleFit", text: `Role fit: ${role}`, missing: false } : missingLine("roleFit", "role fit"),
  ];
}

function unitedStatesLine(consent: LeadConsent | null | undefined): ConsentDeskLine {
  const state = consent?.country === "United States" ? canonicalUsState(consent.state) : "";
  if (!state) return missingLine("state", "state");
  return { label: "state", text: `State: ${state}`, missing: false };
}

/** What the lead card shows above Send. */
export function consentDesk(company: ConsentCard): ConsentDesk {
  const view = consentView(company);
  return { ...view, recorded: company.consent != null, complete: consentRefusal(view, company) === "" };
}

function consentView(company: ConsentCard): Pick<ConsentDesk, "country" | "lines"> {
  const country = companyCountry({ place: company.place, city: company.city });
  if (country === "Canada") return { country, lines: canadaLines(company.consent) };
  if (country === "United States") return { country, lines: [unitedStatesLine(company.consent)] };
  const text = country === "unknown" ? CONSENT_UNKNOWN_COUNTRY : CONSENT_OUTSIDE_COUNTRY;
  return { country, lines: [{ label: "country", text, missing: true }] };
}

/**
 * Why Send must refuse, or an empty string when the consent record allows it.
 * Unknown and any country outside Canada and the United States are refused.
 */
function consentRefusal(view: Pick<ConsentDesk, "country" | "lines">, company: ConsentCard): string {
  if (view.country === "unknown") return CONSENT_UNKNOWN_COUNTRY;
  if (view.country !== "Canada" && view.country !== "United States") return CONSENT_OUTSIDE_COUNTRY;
  const missing = view.lines.filter((line) => line.missing);
  if (missing.length) return `Missing: ${missing.map((line) => line.text.slice("Missing: ".length)).join(", ")}`;
  if (view.country === "Canada") {
    const statement = company.consent?.country === "Canada" ? company.consent.noUnsolicitedStatement : "";
    if (statement !== "yes") return CONSENT_UNSOLICITED;
  }
  if (company.consent && (!company.consent.recordedAt || !company.consent.writer)) return CONSENT_LEGACY_UNSTAMPED;
  return "";
}

/** A stored record with legal fields but no server stamp. Send All and Send count it as blocked. */
export const CONSENT_LEGACY_UNSTAMPED = "consent needs a staff re-check";

export function consentSendRefusal(company: ConsentCard): string {
  return consentRefusal(consentView(company), company);
}

/** Sending stays off until the conflict gate in CO-15 replaces this hold. This is a code constant. It does not read the environment. */
export const CONSENT_SENDING_HELD = true;
/** Server refusal and logs only. The desk never shows this string. */
export const CONSENT_SENDING_HELD_REASON = "consent sending held pending CO-15";
/** Shown only when the consent record is complete. */
export const CONSENT_HOLD_COMPLETE = "Consent saved. Sending is on hold until the consent rules are signed off.";
/** Shown when the record is missing or incomplete. It does not claim consent was saved. */
export const CONSENT_HOLD_INCOMPLETE = "Sending is on hold until the consent rules are signed off.";
export const CONSENT_HOLD_NONE = "No consent record yet.";
export const CONSENT_FROM_LINE = "From chris@badlandsbootcamp.com";
export const CONSENT_NOT_SENT = "Not sent";
export const SEND_ALL_HELD_LABEL = "Sending held";
export const SEND_ALL_HELD_HELPER = CONSENT_HOLD_INCOMPLETE;

export function consentHoldSentence(complete: boolean) {
  return complete ? CONSENT_HOLD_COMPLETE : CONSENT_HOLD_INCOMPLETE;
}

let consentSendingHeldForTests: boolean | null = null;

/** Tests that still exercise a real send set this to false. Production leaves it unset, so the hold stays on. */
export function useConsentSendingHeldForTests(held: boolean | null) {
  consentSendingHeldForTests = held;
}

export function consentSendingHeld() {
  return consentSendingHeldForTests ?? CONSENT_SENDING_HELD;
}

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

function unexpectedKey(row: Record<string, unknown>, allowed: Set<string>): string {
  for (const key of Object.keys(row)) {
    if (!allowed.has(key)) return key;
  }
  return "";
}

function readCanadaConsent(row: Record<string, unknown>): ConsentWrite {
  const extra = unexpectedKey(row, CANADA_KEYS);
  if (extra) return { ok: false, field: extra };
  const emailSource = writtenEmailSource(row.emailSource);
  if (!emailSource) return { ok: false, field: "emailSource" };
  const checkedOn = isoDate(row.checkedOn);
  if (!checkedOn) return { ok: false, field: "checkedOn" };
  if (checkedOn > edmontonToday()) return { ok: false, field: "checkedOn" };
  const noUnsolicitedStatement = yesNo(row.noUnsolicitedStatement);
  if (!noUnsolicitedStatement) return { ok: false, field: "noUnsolicitedStatement" };
  const roleFit = roleFitLine(row.roleFit);
  if (!roleFit) return { ok: false, field: "roleFit" };
  return {
    ok: true,
    consent: { country: "Canada", emailSource, checkedOn, noUnsolicitedStatement, roleFit },
  };
}

function readUnitedStatesConsent(row: Record<string, unknown>): ConsentWrite {
  const extra = unexpectedKey(row, UNITED_STATES_KEYS);
  if (extra) return { ok: false, field: extra };
  const state = canonicalUsState(row.state);
  if (!state) return { ok: false, field: "state" };
  return { ok: true, consent: { country: "United States", state } };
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
  if (country === "Canada") return readCanadaConsent(row);
  return readUnitedStatesConsent(row);
}
