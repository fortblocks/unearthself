/**
 * Mirrored Unearth Self outbound rules for the deterministic QA script (Q9).
 * Standing rules Q1–Q8 are implemented in qa-script.ts.
 * Confirmed rules from Chris's /admin reviews are added here on Fridays, then checked automatically.
 * This file does not send mail and does not call a bot.
 */

import { coerceIndustry } from "./lead-score.ts";

/** The only From address for Unearth Self outreach. */
export const PROJECT_SENDER = "chris@badlandsbootcamp.com";

/** Hooked first-touch variants. A hook with a source URL and a check date is required. */
export const HOOKED_VARIANT_IDS = ["us-v1-values", "us-v2-direct", "us-v3-question"] as const;

/** No-hook variants. Allowed only when the card is marked no usable fact. */
export const NO_HOOK_VARIANT_IDS = ["us-v1-values-nh", "us-v2-direct-nh", "us-v3-question-nh"] as const;

export const APPROVED_VARIANT_IDS = [...HOOKED_VARIANT_IDS, ...NO_HOOK_VARIANT_IDS] as const;

export type ApprovedVariantId = (typeof APPROVED_VARIANT_IDS)[number];

/**
 * Segments a checked Unearth Self draft may name.
 * Campaign catalogue: tech, energy, professional, healthcare.
 * Staged campaign ids: energy-ab, ca-bcorp, ab-drive, prof, us-bcorp, energy-roc, open.
 * Segment map: ab-drive, tech, growth, distributed, energy, plus purpose and outdoor.
 */
export const APPROVED_SEGMENTS = [
  "tech",
  "energy",
  "professional",
  "healthcare",
  "energy-ab",
  "ca-bcorp",
  "ab-drive",
  "prof",
  "us-bcorp",
  "energy-roc",
  "open",
  "growth",
  "distributed",
  "purpose",
  "outdoor",
] as const;

export type ApprovedSegment = (typeof APPROVED_SEGMENTS)[number];

/**
 * Labels stored on cards filed before the slug was the only form.
 * Keys are folded (lowercase, single spaces). Values are approved ids.
 * Full catalogue labels are the strings in hunter-campaign.ts.
 */
const LEGACY_SEGMENT_LABELS: Record<string, ApprovedSegment> = {
  technology: "tech",
  "technology companies": "tech",
  "technology companies, canada and the united states, 11 to 500 staff": "tech",
  "energy companies": "energy",
  "energy companies, canada and the united states, 11 to 500 staff": "energy",
  "professional services": "professional",
  "professional services, canada and the united states, 11 to 500 staff": "professional",
  "healthcare companies": "healthcare",
  "healthcare companies, canada and the united states, 11 to 500 staff": "healthcare",
  "alberta energy": "energy-ab",
  "canadian b corps": "ca-bcorp",
  "canadian b corp": "ca-bcorp",
};

function foldSegment(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function asApproved(value: string): ApprovedSegment | null {
  return (APPROVED_SEGMENTS as readonly string[]).includes(value) ? (value as ApprovedSegment) : null;
}

/**
 * An approved id, a legacy label, a brief:/campaign: prefix, or an industry phrase
 * that coerces to a catalogue sector. Anything else, including unassigned, is null.
 */
export function canonicalApprovedSegment(value: string | null | undefined): ApprovedSegment | null {
  let text = foldSegment(value ?? "");
  if (!text || text === "unassigned" || text === "unknown") return null;
  const prefixed = /^(?:brief|campaign):([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(text);
  if (prefixed?.[1]) text = prefixed[1];
  const direct = asApproved(text);
  if (direct) return direct;
  const label = LEGACY_SEGMENT_LABELS[text];
  if (label) return label;
  if (/[\s&]/.test(text)) {
    const industry = coerceIndustry(text, "other");
    if (industry !== "other") return asApproved(industry);
  }
  return null;
}

/** A hook older than this many days does not pass Q4. The check date itself still passes. */
export const HOOK_MAX_AGE_DAYS = 365;

export const LETTER_MIN_WORDS = 120;
export const LETTER_MAX_WORDS = 180;

/** The close the approved templates use. The site footer is not part of it. */
export const LETTER_SIGN_OFF = "Kind regards,\nChris";

/** Never contact this company, by domain or by the company name. */
export const CENTRIC_DOMAIN = "centricsoftware.com";
export const CENTRIC_NAME = "centric software";

/** Event types a bot must not use to record or attempt a send. */
export const BOT_SEND_EVENT_TYPES = ["sent", "followup_sent", "send_approved", "send_withdrawn"] as const;

export type BannedPhrase = { id: string; pattern: string; reason: string };

/**
 * Standing banned phrases. Patterns are case-insensitive.
 * Partner first names (Lisa, Tess, Norah, Christopher) stay allowed. Last names do not.
 */
export const BANNED_PHRASES: readonly BannedPhrase[] = [
  { id: "tess-and-i", pattern: "\\btess\\s+and\\s+i\\b", reason: 'Banned phrase "Tess and I".' },
  { id: "pace-existence", pattern: "\\bexistence\\b", reason: "PACE is Experience, not Existence." },
  { id: "base-camp", pattern: "\\bbase\\s+camp\\b", reason: "Basecamp is one word, not Base Camp." },
  {
    id: "partner-hamilton",
    pattern: "\\bhamilton\\b",
    reason: "Partners are first names only (Lisa, Tess, Norah, Christopher).",
  },
  {
    id: "partner-mair",
    pattern: "\\bmair\\b",
    reason: "Partners are first names only (Lisa, Tess, Norah, Christopher).",
  },
];

/** A dollar sign, or a CAD/USD figure. */
export const PRICE_PATTERNS = ["\\$", "\\b\\d[\\d,]*(?:\\.\\d+)?\\s*(?:cad|usd)\\b", "\\b(?:cad|usd)\\s*\\$?\\s*\\d"] as const;

/**
 * One confirmed rule from Chris's /admin review.
 * `pattern` is a regular expression source, applied without case.
 * `target` chooses the stored subject, the letter body with the site footer removed, or both.
 */
export type ConfirmedOutboundRule = {
  id: string;
  reason: string;
  target: "subject" | "body" | "both";
  pattern: string;
};

/**
 * Confirmed Friday rules. There are none yet.
 * Add a row here when Chris confirms a hold. Do not invent a rule in this list.
 */
export const CONFIRMED_OUTBOUND_RULES: ConfirmedOutboundRule[] = [];
