/**
 * Read-only counts of expired-unreviewed cards in the whole lead book.
 * Numbers only. No card text, names, emails, or ids.
 * The 14-day and 30-day windows are America/Edmonton calendar dates, including today.
 * A card filed that many dates earlier is outside the window.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import { hasBuyerContact } from "./hunter-cap.ts";
import { daysBetween } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";

/** Edmonton calendar dates in the window, including today. */
export const EXPIRED_WINDOW_14 = 14;
export const EXPIRED_WINDOW_30 = 30;

export type ExpiredRegionCounts = {
  ca: number;
  us: number;
  other: number;
};

export type ExpiredBookCounts = {
  expired: number;
  verifiedEmail: number;
  archived: number;
  verifiedEmailArchived: number;
  last14Days: number;
  last30Days: number;
  verifiedEmailLast14Days: number;
  verifiedEmailLast30Days: number;
  region: ExpiredRegionCounts;
  verifiedEmailRegion: ExpiredRegionCounts;
};

export type ExpiredBookCard = {
  review?: string;
  archivedOn?: string;
  filedOn?: string;
  scoutBatch?: string;
  place?: string | null;
  city?: string | null;
  buyerName?: string;
  buyerTitle?: string;
  email?: string;
  emailSource?: string;
  contactSource?: "Apollo" | "Public page";
  apolloPersonId?: string;
  apolloEmailStatus?: string;
  isTestCard?: boolean;
};

function emptyRegion(): ExpiredRegionCounts {
  return { ca: 0, us: 0, other: 0 };
}

export function emptyExpiredBookCounts(): ExpiredBookCounts {
  return {
    expired: 0,
    verifiedEmail: 0,
    archived: 0,
    verifiedEmailArchived: 0,
    last14Days: 0,
    last30Days: 0,
    verifiedEmailLast14Days: 0,
    verifiedEmailLast30Days: 0,
    region: emptyRegion(),
    verifiedEmailRegion: emptyRegion(),
  };
}

/** filedOn when it is a calendar date, otherwise the nightly batch date. Same rule as cardFiledOn. */
function filingDate(card: ExpiredBookCard) {
  if (card.filedOn && /^\d{4}-\d{2}-\d{2}$/.test(card.filedOn))
    return card.filedOn;
  if (card.scoutBatch && /^\d{4}-\d{2}-\d{2}$/.test(card.scoutBatch))
    return card.scoutBatch;
  return "";
}

/**
 * True when the filing date is today or one of the previous `days - 1` Edmonton dates.
 * `daysBetween` counts calendar dates, so a daylight-saving midnight does not move the window.
 */
export function filedInEdmontonDays(
  filedOn: string,
  today: string,
  days: number,
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || !Number.isInteger(days) || days < 1)
    return false;
  const age = daysBetween(today, filedOn);
  return age != null && age >= 0 && age < days;
}

function archivedOnSet(card: ExpiredBookCard) {
  return (
    typeof card.archivedOn === "string" && card.archivedOn.trim().length > 0
  );
}

function verifiedContact(card: ExpiredBookCard) {
  return hasBuyerContact({
    buyerName: card.buyerName ?? "",
    buyerTitle: card.buyerTitle ?? "",
    email: card.email ?? "",
    emailSource: card.emailSource ?? "",
    contactSource: card.contactSource,
    apolloPersonId: card.apolloPersonId,
    apolloEmailStatus: card.apolloEmailStatus,
  });
}

/** Canada, the United States, or other. Unknown places count as other. */
function regionOf(card: ExpiredBookCard): keyof ExpiredRegionCounts {
  const country = companyCountry({ place: card.place, city: card.city });
  if (country === "Canada") return "ca";
  if (country === "United States") return "us";
  return "other";
}

/** Counts for every expired-unreviewed card. Other reviews are left out. A staff test card is left out. The list is not filtered to a lookback. */
export function countExpiredBook(
  cards: readonly ExpiredBookCard[],
  today: string,
): ExpiredBookCounts {
  const counts = emptyExpiredBookCounts();
  for (const card of cards) {
    if (isTestCard(card)) continue;
    if (card.review !== "expired-unreviewed") continue;
    counts.expired += 1;
    const contact = verifiedContact(card);
    const archived = archivedOnSet(card);
    const filed = filingDate(card);
    const in14 = filedInEdmontonDays(filed, today, EXPIRED_WINDOW_14);
    const in30 = filedInEdmontonDays(filed, today, EXPIRED_WINDOW_30);
    const region = regionOf(card);
    counts.region[region] += 1;
    if (archived) counts.archived += 1;
    if (in14) counts.last14Days += 1;
    if (in30) counts.last30Days += 1;
    if (!contact) continue;
    counts.verifiedEmail += 1;
    counts.verifiedEmailRegion[region] += 1;
    if (archived) counts.verifiedEmailArchived += 1;
    if (in14) counts.verifiedEmailLast14Days += 1;
    if (in30) counts.verifiedEmailLast30Days += 1;
  }
  return counts;
}
