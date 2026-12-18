/**
 * Apollo's roleFit boolean, from the title Hunter already uses.
 * This does not write checkedOn, noUnsolicitedStatement, or roleFit.
 * A stored true on a title that no longer fits becomes false.
 * A stored false on Head of HR, and the other people titles, becomes true.
 * Non-Apollo bases are returned unchanged.
 */

import { titleFitsBuyerRole, type CaslBasis } from "./hunter-phase.ts";

export function reconciledApolloCasl(company: { casl?: CaslBasis | null; buyerTitle?: string | null }): CaslBasis | null | undefined {
  const casl = company.casl;
  if (!casl) return casl;
  if (casl.provider !== "Apollo" && casl.publishedOn !== "Apollo") return casl;
  const roleFit = titleFitsBuyerRole(company.buyerTitle ?? "");
  if (casl.roleFit === roleFit) return casl;
  return { ...casl, roleFit };
}
