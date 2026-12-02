/** Which cards the desk list shows. No KV and no outreach record. */

import { countryHoldReason } from "../data/hunter-profile.ts";
import { isTestCard } from "./test-card.ts";

export function leadIsArchived(company: { review?: string | null }) {
  return company.review === "expired-unreviewed" || company.review === "skipped";
}

/** Nav and Friday counts. A held country and a staff test card stay out. */
export function companiesForLeadCounts<T extends { place?: string | null; city?: string | null; isTestCard?: boolean }>(companies: readonly T[]): T[] {
  return companies.filter((company) => !isTestCard(company) && !countryHoldReason(company));
}

export function companiesForLeadLists<T extends { review?: string | null }>(companies: readonly T[], showArchived: boolean): T[] {
  if (showArchived) return [...companies];
  return companies.filter((company) => !leadIsArchived(company));
}
