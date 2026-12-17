import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildDefaultCampaign, freshCampaign, segmentById } from "./hunter-campaign.ts";
import { stageCronSearch, stagedLeadSegmentId } from "./staged-search.ts";

test("a reset campaign searches energy-ab first, and a chosen tech segment stays tech", () => {
  const reset = freshCampaign("2026-12-17");
  assert.equal(reset.segmentId, "tech");
  assert.equal(reset.segmentSource, "build");
  assert.equal(stagedLeadSegmentId(reset), "energy-ab");
  assert.equal(stagedLeadSegmentId({ ...reset, segmentId: "ca-bcorp" }), "energy-ab");

  const alberta = stageCronSearch({ segmentId: stagedLeadSegmentId(reset), queue: "cities", page: 1, perPage: 100 });
  assert.deepEqual(alberta?.keywords, []);
  assert.deepEqual(alberta?.industries, ["oil & energy"]);
  assert.deepEqual(alberta?.locations, ["Alberta, Canada"]);
  assert.deepEqual(alberta?.employeeRanges, ["11,20", "21,50", "51,100", "101,200", "201,500"]);

  const canada = stageCronSearch({ segmentId: stagedLeadSegmentId(reset), queue: "canada", page: 1, perPage: 100 });
  assert.deepEqual(canada?.industries, ["information technology & services"]);
  assert.deepEqual(canada?.keywords, []);
  assert.deepEqual(canada?.locations, ["British Columbia, Canada", "Ontario, Canada"]);

  const us = stageCronSearch({ segmentId: stagedLeadSegmentId(reset), queue: "us", page: 1, perPage: 100 });
  assert.deepEqual(us?.industries, ["information technology & services"]);
  assert.deepEqual(us?.keywords, []);
  assert.deepEqual(us?.locations, ["California, United States", "Washington, United States"]);

  const chosen = stagedLeadSegmentId({
    ...reset,
    segmentId: "tech",
    segmentSource: "hunter",
    suggestionReason: "Best conversion score so far.",
  });
  assert.equal(chosen, "tech");
  const tech = stageCronSearch({ segmentId: chosen, queue: "cities", page: 1, perPage: 100 });
  assert.deepEqual(tech?.industries, ["information technology & services"]);
  assert.deepEqual(tech?.keywords, []);
  assert.deepEqual(tech?.locations, ["Alberta, Canada"]);

  const purged = buildDefaultCampaign("2026-12-17");
  assert.equal(purged.segmentId, "energy-ab");
  assert.equal(segmentById(purged.segmentId).id, "energy-ab");
  assert.equal(stagedLeadSegmentId(purged), "energy-ab");
  assert.equal(segmentById("ca-bcorp").id, "ca-bcorp");
  assert.deepEqual(segmentById("missing").industries, segmentById("tech").industries);

  const hunter = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
  assert.equal(hunter.includes("segmentById(stagedLeadSegmentId(state))"), true);
  assert.equal(cron.includes("stageCronSearch"), true);
});
