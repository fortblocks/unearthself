/**
 * Performance tags for a card and its draft.
 * Read-only rollup. Nothing here sends, writes Redis, or pauses a live campaign.
 * Strong means a hook with a source URL and a check date. Basic means a hook without both.
 * None, including a noFact card, stays on the no-hook variant and out of the style rotation.
 */

import { companyCountry } from "../data/hunter-profile.ts";
import { isStyleVariantId, styleVariantAt, type ApprovedVariantId } from "./coco-variants.ts";

export const HEADCOUNT_BANDS = ["<11", "11-50", "51-200", "201-500", "501-2000", ">2000", "unknown"] as const;
export type HeadcountBand = (typeof HEADCOUNT_BANDS)[number];
export type GeoBucket = "AB" | "RoC" | "US" | "unknown";
export type HookQuality = "strong" | "basic" | "none";

export const CAMPAIGN_COMPARE_SENDS = 50;
export const VARIANT_COMPARE_SENDS = 20;
export const VARIANT_LEAD_POINTS = 5;
export const GUARDRAIL_MIN_SENDS = 30;
export const CONTACT_READY_FLAG_AFTER = 50;
export const STRONG_HOOK_FLAG_AFTER = 30;
export const STRONG_HOOK_BASELINE = 0.29;

export type PerformanceTags = {
  campaignId: string;
  segment: string;
  geoBucket: GeoBucket;
  headcountBand: HeadcountBand;
  hookQuality: HookQuality;
  copyVariantId: string;
};

export type TrackingCard = {
  place?: string | null;
  city?: string | null;
  apolloState?: string | null;
  apolloCountry?: string | null;
  apolloHeadcount?: string | null;
  lineage?: { query?: string | null } | null;
  hook?: { text?: string | null; sourceUrl?: string | null; sourceDate?: string | null } | null;
  /** Explicit noFact mark. A card with no hook text is also `none`. */
  noFact?: boolean;
  campaignId?: string | null;
};

export function headcountBand(employees: number | null | undefined): HeadcountBand {
  if (employees == null || !Number.isFinite(employees) || employees < 0) return "unknown";
  if (employees < 11) return "<11";
  if (employees <= 50) return "11-50";
  if (employees <= 200) return "51-200";
  if (employees <= 500) return "201-500";
  if (employees <= 2000) return "501-2000";
  return ">2000";
}

export function employeesFromHeadcount(value: string | null | undefined): number | null {
  const text = (value ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isInteger(parsed) ? parsed : null;
}

/** Alberta, the rest of Canada, the United States, or unknown. */
export function geoBucket(input: { place?: string | null; city?: string | null; state?: string | null; country?: string | null }): GeoBucket {
  const place = [input.place, input.state, input.country].filter((part) => part && part.trim()).join(", ");
  const country = companyCountry({ place, city: input.city });
  if (country !== "Canada" && country !== "United States") return "unknown";
  if (country === "United States") return "US";
  const state = (input.state ?? "").trim().toLowerCase();
  const hay = `${input.city ?? ""} ${input.state ?? ""} ${input.place ?? ""}`.toLowerCase();
  if (state === "ab" || state === "alberta" || /\b(alberta|calgary|edmonton|red deer)\b/.test(hay)) return "AB";
  return "RoC";
}

export function campaignFromQuery(query: string | null | undefined): { campaignId: string; segment: string } {
  const id = /(?:^|\|)brief:([a-z0-9]+(?:-[a-z0-9]+)*)(?:\||$)/.exec(query ?? "")?.[1] ?? "";
  if (!id) return { campaignId: "", segment: "" };
  return { campaignId: `brief:${id}`, segment: id };
}

export function hookQuality(card: Pick<TrackingCard, "hook" | "noFact">): HookQuality {
  if (card.noFact) return "none";
  const text = card.hook?.text?.trim() ?? "";
  if (!text) return "none";
  if (card.hook?.sourceUrl?.trim() && card.hook?.sourceDate?.trim()) return "strong";
  return "basic";
}

export function tagsForCard(card: TrackingCard, variantId: string): PerformanceTags {
  const fromQuery = campaignFromQuery(card.lineage?.query);
  const campaignId = card.campaignId?.trim() || fromQuery.campaignId;
  const segment = campaignId.startsWith("brief:") ? campaignId.slice("brief:".length) : fromQuery.segment;
  return {
    campaignId,
    segment,
    geoBucket: geoBucket({
      place: card.place,
      city: card.city,
      state: card.apolloState,
      country: card.apolloCountry,
    }),
    headcountBand: headcountBand(employeesFromHeadcount(card.apolloHeadcount)),
    hookQuality: hookQuality(card),
    copyVariantId: variantId,
  };
}

export type VariantAssignment = {
  campaignId: string;
  geoBucket: string;
  hookQuality: HookQuality;
};

/** Even rotation inside each campaign, geography, and hook-quality band. No hook rotates the -nh ids. */
export function assignCopyVariants<T extends VariantAssignment>(rows: readonly T[]): (T & { copyVariantId: ApprovedVariantId })[] {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const hooked = row.hookQuality !== "none";
    const key = `${row.campaignId}|${row.geoBucket}|${hooked ? row.hookQuality : "none"}`;
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    return { ...row, copyVariantId: styleVariantAt(index, hooked) };
  });
}

/** Fields stored on a draft next to the existing variant id. */
export function draftTrackingFields(tags: PerformanceTags) {
  return {
    campaignId: tags.campaignId,
    segment: tags.segment,
    geoBucket: tags.geoBucket,
    headcountBand: tags.headcountBand,
    hookQuality: tags.hookQuality,
    variantId: tags.copyVariantId,
  };
}

export type TrackedCompany = PerformanceTags & {
  contactReady: boolean;
  sent: boolean;
  replied: boolean;
  positiveReply: boolean;
  booked: boolean;
  bounced: boolean;
  optOut: boolean;
  negativeReply: boolean;
};

export type PerformanceSlice = {
  key: string;
  companies: number;
  contactReady: number;
  strongHook: number;
  sent: number;
  replied: number;
  positiveReply: number;
  booked: number;
  bounced: number;
  optOut: number;
  negativeReply: number;
};

export type PerformanceReadout = {
  byCampaign: PerformanceSlice[];
  byVariant: PerformanceSlice[];
  notes: string[];
};

function emptySlice(key: string): PerformanceSlice {
  return {
    key,
    companies: 0,
    contactReady: 0,
    strongHook: 0,
    sent: 0,
    replied: 0,
    positiveReply: 0,
    booked: 0,
    bounced: 0,
    optOut: 0,
    negativeReply: 0,
  };
}

function add(slice: PerformanceSlice, row: TrackedCompany) {
  slice.companies += 1;
  if (row.contactReady) slice.contactReady += 1;
  if (row.hookQuality === "strong") slice.strongHook += 1;
  if (row.sent) slice.sent += 1;
  if (row.replied) slice.replied += 1;
  if (row.positiveReply) slice.positiveReply += 1;
  if (row.booked) slice.booked += 1;
  if (row.bounced) slice.bounced += 1;
  if (row.optOut) slice.optOut += 1;
  if (row.negativeReply) slice.negativeReply += 1;
}

function rate(part: number, whole: number) {
  if (whole <= 0) return 0;
  return part / whole;
}

/**
 * Read-only counts by campaign and by variant.
 * Reply comparisons wait for 50 sends. A variant winner waits for 20 sends each and a 5 point lead.
 * Guardrail notes are suggestions. This function does not pause anything.
 */
export function performanceReadout(rows: readonly TrackedCompany[]): PerformanceReadout {
  const campaigns = new Map<string, PerformanceSlice>();
  const variants = new Map<string, PerformanceSlice>();
  for (const row of rows) {
    const campaignKey = row.campaignId || "unassigned";
    const variantKey = `${campaignKey}|${row.copyVariantId || "unset"}`;
    const campaign = campaigns.get(campaignKey) ?? emptySlice(campaignKey);
    const variant = variants.get(variantKey) ?? emptySlice(variantKey);
    add(campaign, row);
    add(variant, row);
    campaigns.set(campaignKey, campaign);
    variants.set(variantKey, variant);
  }
  const byCampaign = [...campaigns.values()].sort((a, b) => a.key.localeCompare(b.key));
  const byVariant = [...variants.values()].sort((a, b) => a.key.localeCompare(b.key));
  const notes: string[] = [];
  if (byCampaign.every((slice) => slice.sent === 0)) {
    notes.push("Before sends start, compare campaigns on contact-ready rate and strong-hook rate only.");
  }
  for (const slice of byCampaign) {
    if (slice.companies >= CONTACT_READY_FLAG_AFTER && rate(slice.contactReady, slice.companies) < 0.1) {
      notes.push(`${slice.key} contact-ready rate is under 10% after ${slice.companies} companies.`);
    }
    if (slice.companies >= STRONG_HOOK_FLAG_AFTER && rate(slice.strongHook, slice.companies) < STRONG_HOOK_BASELINE) {
      notes.push(`${slice.key} strong-hook rate is below the 29% baseline after ${slice.companies} companies.`);
    }
    if (slice.sent >= GUARDRAIL_MIN_SENDS && rate(slice.bounced, slice.sent) > 0.05) {
      notes.push(`${slice.key} bounce rate is over 5% on ${slice.sent} sends. Flag the same day.`);
    }
    if (slice.sent >= GUARDRAIL_MIN_SENDS && rate(slice.optOut + slice.negativeReply, slice.sent) > 0.03) {
      notes.push(`${slice.key} opt-outs plus negative replies are over 3% on ${slice.sent} sends. Flag the same day.`);
    }
    if (slice.sent > 0 && slice.sent < CAMPAIGN_COMPARE_SENDS) {
      notes.push(`${slice.key} has ${slice.sent} sends. Reply rates wait until ${CAMPAIGN_COMPARE_SENDS}.`);
    }
    notes.push(...variantNotes(slice.key, byVariant));
  }
  return { byCampaign, byVariant, notes };
}

function variantNotes(campaignId: string, variants: readonly PerformanceSlice[]) {
  const mine = variants.filter((slice) => {
    if (!slice.key.startsWith(`${campaignId}|`)) return false;
    const variantId = slice.key.slice(campaignId.length + 1);
    return isStyleVariantId(variantId);
  });
  if (mine.length === 0) return [];
  if (mine.some((slice) => slice.sent < VARIANT_COMPARE_SENDS)) {
    return [`${campaignId} variants are not compared until each has ${VARIANT_COMPARE_SENDS} sends.`];
  }
  const ranked = [...mine].sort((a, b) => rate(b.positiveReply, b.sent) - rate(a.positiveReply, a.sent));
  const best = ranked[0];
  const next = ranked[1];
  if (!best) return [];
  if (!next) return [`${campaignId} has one variant with enough sends. No comparison.`];
  const lead = (rate(best.positiveReply, best.sent) - rate(next.positiveReply, next.sent)) * 100;
  if (lead + 1e-9 < VARIANT_LEAD_POINTS) return [`${campaignId} variants have no clear winner.`];
  const variantId = best.key.slice(campaignId.length + 1);
  return [`${campaignId} variant ${variantId} leads by ${lead.toFixed(1)} points on positive reply rate.`];
}
