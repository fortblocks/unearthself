/**
 * Read-only counts for cards Apollo left unverified.
 * A later https address, or a Public page field source, is counted separately.
 * This does not read production data by itself. Callers pass the book they already loaded.
 */

import { APOLLO_EMAIL_NOT_VERIFIED } from "./apollo.ts";
import { sourcedEmail, type Company } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";

export type ApolloUnverifiedCounts = {
  flagged: number;
  withOtherAddress: number;
};

function otherSourcedAddress(company: Company) {
  const email = company.email.trim();
  if (!email) return false;
  if (sourcedEmail(email, company.emailSource ?? "").email) return true;
  return company.fieldSources?.email?.via === "Public page" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function countApolloUnverified(companies: readonly Company[]): ApolloUnverifiedCounts {
  let flagged = 0;
  let withOtherAddress = 0;
  for (const company of companies) {
    if (isTestCard(company)) continue;
    if (!company.cardFlags?.includes(APOLLO_EMAIL_NOT_VERIFIED)) continue;
    flagged += 1;
    if (otherSourcedAddress(company)) withOtherAddress += 1;
  }
  return { flagged, withOtherAddress };
}
