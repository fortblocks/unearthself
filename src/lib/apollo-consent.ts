/**
 * Apollo's stored basis, read as the Canadian consent lines the gate already requires.
 * This does not add a new gate and does not drop one.
 * A pull date, no unsolicited-email prohibition, and a role the legal check accepts
 * fill blank checkedOn, noUnsolicitedStatement, and roleFit.
 * A missing pull date is not treated as a check. A prohibition stays a "no".
 * A title that fails roleIsRelevant gets no role line, so the gate still blocks it.
 * A value a person or Archer already stored is left as it is.
 *
 * Already-stored cards are unblocked at read time. consentDesk and contactFromCompany
 * project these lines, so the next desk read, compliance check, and Coco draft see them
 * without a migration. The next Hunter consent stamp writes the same blanks onto a
 * hunter-owned record. History stays append-only.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import { roleIsRelevant } from "./compliance-gate.ts";
import { titleFitsBuyerRole, type CaslBasis } from "./hunter-phase.ts";
import type { CanadaConsent, Company, LeadConsent } from "./lead-score.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ApolloLegalLines = {
  checkedOn: string;
  noUnsolicitedStatement: "yes" | "no" | "";
  roleFit: string;
};

type ApolloConsentInput = {
  place?: string | null;
  city?: string | null;
  page?: string | null;
  state?: string | null;
  country?: string | null;
  apolloCountry?: string | null;
  apolloState?: string | null;
  emailSource?: string | null;
  contactSource?: Company["contactSource"] | null;
  buyerTitle?: string | null;
  contactRetrievedOn?: string | null;
  apolloPulledOn?: string | null;
  casl?: CaslBasis | null;
  consent?: LeadConsent | null;
};

function calendarDate(value: string | null | undefined) {
  const date = (value ?? "").trim().slice(0, 10);
  return ISO_DATE.test(date) ? date : "";
}

function storedCanada(consent: LeadConsent | null | undefined): CanadaConsent | undefined {
  return consent?.country === "Canada" ? consent : undefined;
}

function storedEmailSource(consent: CanadaConsent | undefined) {
  return (consent?.emailSource || consent?.publishedEmailUrl || "").trim();
}

/** True when this card's email is the Apollo source, not a page a person already cited. */
export function apolloEmailBasis(company: ApolloConsentInput) {
  const stored = storedEmailSource(storedCanada(company.consent));
  if (stored.startsWith("https://")) return false;
  if (stored === "Apollo") return true;
  if ((company.emailSource ?? "").trim() === "Apollo") return true;
  if (company.contactSource === "Apollo") return true;
  return company.casl?.provider === "Apollo" || company.casl?.publishedOn === "Apollo";
}

function pullDate(company: ApolloConsentInput) {
  const stored = storedCanada(company.consent);
  return (
    calendarDate(company.casl?.pulledOn) ||
    calendarDate(company.contactRetrievedOn) ||
    calendarDate(company.apolloPulledOn) ||
    calendarDate(stored?.pulledOn)
  );
}

/** One legal role line. Empty when the title is blank or roleIsRelevant rejects it. */
export function apolloRoleLine(title: string) {
  const trimmed = title.trim().replace(/[ \t]+/g, " ");
  if (!trimmed || trimmed.length > 160 || /[\r\n]/.test(trimmed)) return "";
  if (!roleIsRelevant(trimmed)) return "";
  const line = `${trimmed} is a people, HR, culture, events, or workplace role.`;
  if (line.length > 200) return "";
  return line;
}

/**
 * The three Canadian lines Apollo can support.
 * "yes" requires the Apollo basis, a real pull date, and noUnsolicitedNotice true.
 * "no" is the prohibition. It is set even when the date is missing, so the gate still refuses.
 * No date and no prohibition leaves the statement blank. Nothing here invents a check.
 */
export function apolloLegalLines(company: ApolloConsentInput): ApolloLegalLines {
  const empty: ApolloLegalLines = { checkedOn: "", noUnsolicitedStatement: "", roleFit: "" };
  if (!apolloEmailBasis(company)) return empty;
  const date = pullDate(company);
  const notice = company.casl?.noUnsolicitedNotice;
  if (notice === false) {
    return { checkedOn: date, noUnsolicitedStatement: "no", roleFit: "" };
  }
  if (notice !== true || !date) return empty;
  return {
    checkedOn: date,
    noUnsolicitedStatement: "yes",
    roleFit: apolloRoleLine(company.buyerTitle ?? ""),
  };
}

function writerAllowsFill(consent: LeadConsent | null | undefined) {
  if (!consent) return true;
  if (consent.country !== "Canada") return false;
  const writer = consent.writer?.trim() ?? "";
  return writer === "" || writer === "hunter";
}

/**
 * Canada consent with Apollo's lines filled into blanks only.
 * A stored checkedOn, a stored statement (including "no"), and a stored role line stay.
 * Archer and any other person own their blanks. Hunter does not invent over them.
 */
export function projectedCanadaConsent(company: ApolloConsentInput): CanadaConsent | undefined {
  if (companyCountry(company) !== "Canada") return storedCanada(company.consent);
  const stored = storedCanada(company.consent);
  if (!writerAllowsFill(company.consent)) return stored;
  if (!apolloEmailBasis(company)) return stored;
  const lines = apolloLegalLines(company);
  if (!stored && !lines.checkedOn && !lines.noUnsolicitedStatement && !lines.roleFit) return undefined;
  const emailSource = storedEmailSource(stored) || ((company.emailSource ?? "").trim() === "Apollo" ? "Apollo" : undefined);
  return {
    country: "Canada",
    ...stored,
    ...(emailSource ? { emailSource } : {}),
    ...(stored?.checkedOn ? { checkedOn: stored.checkedOn } : lines.checkedOn ? { checkedOn: lines.checkedOn } : {}),
    ...(stored?.noUnsolicitedStatement
      ? { noUnsolicitedStatement: stored.noUnsolicitedStatement }
      : lines.noUnsolicitedStatement
        ? { noUnsolicitedStatement: lines.noUnsolicitedStatement }
        : {}),
    ...(stored?.roleFit ? { roleFit: stored.roleFit } : lines.roleFit ? { roleFit: lines.roleFit } : {}),
  };
}

/**
 * The Apollo roleFit boolean, from the title Hunter already uses.
 * A stored true on a title that no longer fits becomes false.
 * A stored false on Head of HR, and the other people titles, becomes true.
 * Non-Apollo bases are returned unchanged.
 */
export function reconciledApolloCasl(company: { casl?: CaslBasis | null; buyerTitle?: string | null }): CaslBasis | null | undefined {
  const casl = company.casl;
  if (!casl) return casl;
  if (casl.provider !== "Apollo" && casl.publishedOn !== "Apollo") return casl;
  const roleFit = titleFitsBuyerRole(company.buyerTitle ?? "");
  if (casl.roleFit === roleFit) return casl;
  return { ...casl, roleFit };
}
