/** Which cards the desk list shows. No KV and no outreach record. */

import { leadsForCounts } from "./usable-email.ts";

export function leadIsArchived(company: { review?: string | null }) {
  return company.review === "expired-unreviewed" || company.review === "skipped";
}

/** Nav and Friday counts. A blank email, a held country, and a staff test card stay out. */
export function companiesForLeadCounts<
  T extends { email?: string | null; isTestCard?: boolean; place?: string | null; city?: string | null },
>(companies: readonly T[]): T[] {
  return leadsForCounts(companies);
}

export function companiesForLeadLists<T extends { review?: string | null }>(companies: readonly T[], showArchived: boolean): T[] {
  const open = companies.filter((company) => company.review !== "held" && company.review !== "research");
  if (showArchived) return open;
  return open.filter((company) => !leadIsArchived(company));
}
