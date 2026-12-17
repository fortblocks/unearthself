/**
 * Search staging for the live leads cron.
 * The signed segment picks the campaign. The draw queue picks the geography.
 * The Apollo body is the staged planner's entry filter. A geography that campaign
 * does not cover uses base technology. A campaign the planner does not know is not searched.
 */

import type { CompanySearchInput } from "./apollo.ts";
import type { CampaignQueue } from "./hunter-campaign.ts";
import { BASE_CAMPAIGN_ID, searchScopes, stagedSearchInput, type StagedGeo } from "./staged-campaign.ts";

const QUEUE_GEO: Record<CampaignQueue, StagedGeo> = {
  cities: "AB",
  canada: "RoC",
  us: "US",
};

/** Signed catalogue ids, plus the planner's own campaign ids. */
export function stagedCampaignForSegment(segmentId: string): string | null {
  if (segmentId === "professional") return "prof";
  if (segmentId === "energy" || segmentId === "energy-ab") return "energy-ab";
  if (segmentId === "energy-roc") return "energy-roc";
  if (segmentId === "tech" || segmentId === "ca-bcorp" || segmentId === "ab-drive" || segmentId === "prof" || segmentId === "us-bcorp") {
    return segmentId;
  }
  return null;
}

function scopeIndex(campaignId: string, geo: StagedGeo): number | null {
  const scopes = searchScopes(campaignId);
  const exact = scopes.findIndex((scope) => scope.geos.length === 1 && scope.geos[0] === geo);
  if (exact >= 0) return exact;
  const covered = scopes.findIndex((scope) => scope.geos.includes(geo));
  return covered >= 0 ? covered : null;
}

/**
 * One company-search input for this pass.
 * Null means do not call Apollo. The caller must not substitute the older stacked-keyword search.
 */
export function stageCronSearch(input: {
  segmentId: string;
  queue: CampaignQueue;
  page: number;
  perPage: number;
}): CompanySearchInput | null {
  const campaign = stagedCampaignForSegment(input.segmentId);
  if (!campaign) return null;
  const geo = QUEUE_GEO[input.queue];
  let id = campaign;
  let index = scopeIndex(campaign, geo);
  if (index == null && campaign !== BASE_CAMPAIGN_ID) {
    id = BASE_CAMPAIGN_ID;
    index = scopeIndex(BASE_CAMPAIGN_ID, geo);
  }
  if (index == null) return null;
  return stagedSearchInput(id, index, input.page, input.perPage);
}

const BUILD_DEFAULT_REASON = "First segment, signed with the build.";

/**
 * The tranche the cron should search.
 * A purge reset used to store tech, then ca-bcorp, with no Hunter switch.
 * Those stored resets run the lead tranche, energy-ab.
 * Base tech still covers a geography the lead does not.
 * A segment Hunter chose, including tech, stays that segment.
 */
export function stagedLeadSegmentId(state: {
  segmentId: string;
  segmentSource?: string;
  switches?: readonly unknown[];
  suggestionReason?: string;
}): string {
  if (state.segmentId === "energy-ab") return "energy-ab";
  const resetDefault =
    (state.segmentId === "tech" || state.segmentId === "ca-bcorp") &&
    state.segmentSource !== "hunter" &&
    (state.switches?.length ?? 0) === 0 &&
    (state.suggestionReason ?? BUILD_DEFAULT_REASON) === BUILD_DEFAULT_REASON;
  return resetDefault ? "energy-ab" : state.segmentId;
}
