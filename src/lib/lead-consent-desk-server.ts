/**
 * Saves one card's consent record from the leads desk.
 * Loaded only inside the desk server function. The drawer is a separate change.
 *
 * Validation is readConsentWrite. Country is the card's country, from place and city.
 * The client's recordedAt is the version they last saw, not the stored stamp.
 * recordedAt and writer are set inside the book lock from the server clock and the staff session.
 * History is built from the card re-read under that lock. It is append-only and unbounded.
 * That is the whole record, not a per-field writer or time. Field split stays CO-1.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import type { SaveLeadConsentResult } from "./leads-api.ts";
import { readConsentWrite } from "./lead-consent.ts";
import {
  CONSENT_NOT_SAVED,
  CONSENT_UNKNOWN_CARD,
  resolveConsentConflictRecord,
  writeStampedCardConsent,
} from "./lead-consent-write.ts";
import { getRedisClient } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { requireStaffSession } from "./staff-session.ts";

export type { SaveLeadConsentResult };

const UNAUTHORIZED = "Unauthorized";
const NO_REDIS = "Redis is not configured. The consent record was not saved.";
const SAVE_FAILED = "Could not save the consent record.";

/** The client cannot set these. A round-trip of a stored record must not fail on them. */
const SERVER_FIELDS = new Set(["recordedAt", "writer", "history", "evidence"]);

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
    const redis = await getRedisClient();
    if (!redis) return { ok: false, error: NO_REDIS };
    const cardId = input.cardId.trim();
    const expectedRecordedAt = seenRecordedAt(input.consent);
    const saved = await writeStampedCardConsent({
      cardId,
      writer,
      expectedRecordedAt,
      consentFor: (company) => readConsentWrite(company, consentBody(company, input.consent)),
    });
    if (!saved.ok) {
      if ("field" in saved) return { ok: false, field: saved.field };
      if ("reason" in saved && saved.reason === "changed, reload") return { ok: false, reason: saved.reason };
      if ("reason" in saved) return { ok: false, error: saved.reason };
      if (
        saved.error === CONSENT_UNKNOWN_CARD ||
        saved.error === CONSENT_NOT_SAVED ||
        saved.error === "Lead book is busy"
      ) {
        return { ok: false, error: saved.error };
      }
      return { ok: false, error: SAVE_FAILED };
    }
    return { ok: true, book: saved.book };
  } catch {
    return { ok: false, error: SAVE_FAILED };
  }
}

/** The recordedAt the desk last saw. Empty means the card had no stamped record. */
function seenRecordedAt(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const recordedAt = (value as { recordedAt?: unknown }).recordedAt;
  return typeof recordedAt === "string" ? recordedAt : "";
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

/** Staff only. Archer is refused inside resolveConsentConflictRecord. A blank reason is refused. */
export async function resolveLeadConsentConflict(input: {
  cardId: string;
  conflictId: string;
  resolution: string;
  reason: string;
}) {
  let writer = "";
  try {
    const session = await requireStaffSession();
    writer = session.email?.trim() || "staff";
  } catch {
    return { ok: false as const, error: "Unauthorized" };
  }
  if (writer === "archer") return { ok: false as const, error: "Only staff can resolve a consent conflict." };
  return resolveConsentConflictRecord({ ...input, writer });
}
