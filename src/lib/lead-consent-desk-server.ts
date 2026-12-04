/**
 * Saves one card's consent record from the leads desk.
 * Loaded only inside the desk server function. The drawer is a separate change.
 *
 * Validation is readConsentWrite. Country is the card's country, from place and city.
 * recordedAt and writer are set here. A previous record is appended on history.
 * That is the whole record, not a per-field writer or time. Field split stays CO-1.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import type { SaveLeadConsentResult } from "./leads-api.ts";
import { readConsentWrite } from "./lead-consent.ts";
import { loadBook, saveBook, upsertCompany } from "./leads-book.ts";
import {
  edmontonToday,
  type Company,
  type ConsentHistoryEntry,
  type LeadConsent,
} from "./lead-score.ts";
import { requireStaffSession } from "./staff-session.ts";

export type { SaveLeadConsentResult };

const UNAUTHORIZED = "Unauthorized";
const NO_REDIS = "Redis is not configured. The consent record was not saved.";
const UNKNOWN_CARD = "Unknown card.";
const SAVE_FAILED = "Could not save the consent record.";

/** The client cannot set these. A round-trip of a stored record must not fail on them. */
const SERVER_FIELDS = new Set(["recordedAt", "writer", "history"]);

export async function saveLeadConsentRecord(input: {
  cardId: string;
  consent: unknown;
}): Promise<SaveLeadConsentResult> {
  let writer = "staff";
  try {
    const session = await requireStaffSession();
    const email = session.email.trim();
    if (email) writer = email;
  } catch (error) {
    if (error instanceof Error && error.message === UNAUTHORIZED) return { ok: false, error: UNAUTHORIZED };
    return { ok: false, error: SAVE_FAILED };
  }

  try {
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return { ok: false, error: NO_REDIS };
    const cardId = input.cardId.trim();
    const company = loaded.book.companies.find((item) => item.id === cardId);
    if (!company) return { ok: false, error: UNKNOWN_CARD };

    const written = readConsentWrite(company, consentBody(company, input.consent));
    if (!written.ok) return { ok: false, field: written.field };
    // readConsentWrite accepts any real YYYY-MM-DD. A desk save also refuses a date after today in Edmonton.
    if (written.consent.country === "Canada" && written.consent.checkedOn > edmontonToday()) {
      return { ok: false, field: "checkedOn" };
    }

    const consent = stampConsent(written.consent, company.consent, new Date().toISOString(), writer);
    const saved = await saveBook(upsertCompany(loaded.book, { ...company, consent }));
    return { ok: true, book: saved.book };
  } catch {
    return { ok: false, error: SAVE_FAILED };
  }
}

function consentBody(company: Pick<Company, "place" | "city">, value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const row: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SERVER_FIELDS.has(key)) continue;
    row[key] = item;
  }
  row.country = companyCountry({ place: company.place, city: company.city });
  return row;
}

function priorEntries(consent: LeadConsent | undefined): ConsentHistoryEntry[] {
  const history = consent?.history;
  if (!Array.isArray(history)) return [];
  return history.filter((entry): entry is ConsentHistoryEntry => {
    if (!entry || typeof entry !== "object") return false;
    return entry.country === "Canada" || entry.country === "United States";
  });
}

function historySnapshot(consent: LeadConsent): ConsentHistoryEntry {
  if (consent.country === "Canada") {
    const entry: ConsentHistoryEntry = {
      country: "Canada",
      checkedOn: consent.checkedOn,
      noUnsolicitedStatement: consent.noUnsolicitedStatement,
      roleFit: consent.roleFit,
    };
    if (consent.emailSource) entry.emailSource = consent.emailSource;
    if (consent.publishedEmailUrl) entry.publishedEmailUrl = consent.publishedEmailUrl;
    if (consent.recordedAt) entry.recordedAt = consent.recordedAt;
    if (consent.writer) entry.writer = consent.writer;
    return entry;
  }
  const entry: ConsentHistoryEntry = { country: "United States", state: consent.state };
  if (consent.recordedAt) entry.recordedAt = consent.recordedAt;
  if (consent.writer) entry.writer = consent.writer;
  return entry;
}

function stampConsent(next: LeadConsent, previous: LeadConsent | undefined, recordedAt: string, writer: string): LeadConsent {
  const history = priorEntries(previous);
  if (previous) history.push(historySnapshot(previous));
  if (next.country === "Canada") {
    const canada: LeadConsent = { ...next, recordedAt, writer };
    if (history.length > 0) canada.history = history;
    return canada;
  }
  const united: LeadConsent = { ...next, recordedAt, writer };
  if (history.length > 0) united.history = history;
  return united;
}
