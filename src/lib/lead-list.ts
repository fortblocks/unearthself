/** Which cards the desk list shows. No KV and no outreach record. */

export function leadIsArchived(company: { review?: string | null }) {
  return company.review === "expired-unreviewed" || company.review === "skipped";
}

export function companiesForLeadLists<T extends { review?: string | null }>(companies: readonly T[], showArchived: boolean): T[] {
  if (showArchived) return [...companies];
  return companies.filter((company) => !leadIsArchived(company));
}
