/**
 * Server clock for consent stamps.
 * recordedAt is never copied from the client and is never backdated.
 */

import { edmontonToday } from "./lead-score.ts";

let consentNow: () => string = () => new Date().toISOString();

/** Tests inject the clock used for recordedAt. Production uses the real clock. */
export function useConsentClockForTests(clock: (() => string) | null) {
  consentNow = clock ?? (() => new Date().toISOString());
}

export function consentNowIso() {
  return consentNow();
}

/** The Date behind the injected clock, so Archer's date conversion and the stamp share one instant. */
export function consentClockDate() {
  const parsed = new Date(consentNow());
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/**
 * A new stamp is the server clock, or one millisecond after the stored stamp when the clock is not later.
 * The first save, with no stored stamp, equals the clock. A client recordedAt is never used.
 * A stored time later than the clock is ignored, so a future stamp cannot move recordedAt forward.
 */
export function nextRecordedAt(stored: string | undefined, nowIso = consentNow()): string {
  const now = Date.parse(nowIso);
  const clock = Number.isNaN(now) ? Date.now() : now;
  const previous = stored ? Date.parse(stored) : Number.NaN;
  const usable = Number.isNaN(previous) || previous > clock ? Number.NaN : previous;
  const stamp = Number.isNaN(usable) ? clock : Math.max(clock, usable + 1);
  return new Date(stamp).toISOString();
}

function utcToday(now: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Archer's checkedOn becomes the America/Edmonton calendar date before readConsentWrite.
 * An ISO timestamp uses its Edmonton date. A YYYY-MM-DD that is today's UTC date, while Edmonton is still the previous day, uses the Edmonton date.
 * A later date, including 2099, is left as-is so readConsentWrite still refuses it.
 */
export function checkedOnInEdmonton(value: unknown, now = consentClockDate()): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return value;
    return edmontonToday(parsed);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const edmonton = edmontonToday(now);
    if (trimmed === utcToday(now) && trimmed > edmonton) return edmonton;
    return trimmed;
  }
  return value;
}
