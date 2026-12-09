/**
 * One predicate for a lead Christopher or Coco can be shown.
 * Blank and whitespace are not an email. Any other address stays.
 * Apollo's verified / unverified rule is not decided here.
 * A card that fails stays in the book. countHeldNoEmail is the only tally.
 */

import { countryHoldReason } from "../data/hunter-profile.ts";
import { isTestCard } from "./test-card.ts";

export const HELD_NO_EMAIL_LABEL = "Held: no email";

export function hasUsableEmail(card: { email?: string | null }) {
  return typeof card.email === "string" && card.email.trim().length > 0;
}

/** Non-test cards with no email. The book is not changed. */
export function countHeldNoEmail<T extends { email?: string | null; isTestCard?: boolean }>(cards: readonly T[]) {
  let held = 0;
  for (const card of cards) {
    if (isTestCard(card)) continue;
    if (!hasUsableEmail(card)) held += 1;
  }
  return held;
}

/**
 * Cards that belong in desk counts.
 * A staff test card, a blank email, and a country hold stay out.
 */
export function leadsForCounts<
  T extends { email?: string | null; isTestCard?: boolean; place?: string | null; city?: string | null; review?: string | null },
>(cards: readonly T[]): T[] {
  return cards.filter((card) => !isTestCard(card) && hasUsableEmail(card) && !countryHoldReason(card) && card.review !== "held" && card.review !== "research");
}
