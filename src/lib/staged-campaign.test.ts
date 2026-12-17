import assert from "node:assert/strict";
import test from "node:test";
import { FIT_SEARCH_KEYWORDS, REST_OF_CANADA_LOCATIONS } from "./hunter-campaign.ts";
import { HUNTER_PEOPLE_EMPLOYEE_RANGES } from "./hunter-config.ts";
import {
  BASE_CAMPAIGN_ID,
  B_CORP_KEYWORD,
  DAILY_CONTACT_READY,
  HEADCOUNT_AT_ENTRY,
  LEAD_ORDER,
  PROFESSIONAL_INDUSTRIES,
  SLOT_TARGET,
  apolloEntryQuery,
  bcorpWorkOrder,
  campaignProgress,
  entryFilter,
  firstMatchingCampaign,
  geoFromPlace,
  nextLead,
  runStagedDay,
  searchScopes,
  shouldWarmNext,
  type StagedCandidate,
} from "./staged-campaign.ts";

const STACKED = [...FIT_SEARCH_KEYWORDS];

function keywordsOf(body: Record<string, string | number | string[]>) {
  return body.q_organization_keyword_tags as string[];
}

function company(partial: Partial<StagedCandidate> & Pick<StagedCandidate, "domain" | "name" | "geo">): StagedCandidate {
  return { employees: 80, ...partial };
}

test("lead order is energy-ab, ca-bcorp, ab-drive, then the held secondaries, with tech as base", () => {
  assert.deepEqual(LEAD_ORDER, ["energy-ab", "ca-bcorp", "ab-drive", "prof", "us-bcorp"]);
  assert.equal(BASE_CAMPAIGN_ID, "tech");
  assert.deepEqual(SLOT_TARGET, { AB: 16, RoC: 22, US: 10 });
  assert.equal(DAILY_CONTACT_READY, 48);
  assert.equal(nextLead("energy-ab"), "ca-bcorp");
  assert.equal(nextLead("ca-bcorp"), "ab-drive");
  assert.equal(nextLead("us-bcorp"), null);
});

test("each campaign sends one entry filter, and open is not a search", () => {
  assert.equal(apolloEntryQuery("open"), null);
  assert.deepEqual(searchScopes("open"), []);
  assert.equal(entryFilter("open"), null);

  const tech = apolloEntryQuery("tech", 0);
  const techRoc = apolloEntryQuery("tech", 1);
  const techUs = apolloEntryQuery("tech", 2);
  assert.ok(tech && techRoc && techUs);
  assert.deepEqual(tech.organization_industries, ["information technology & services"]);
  assert.deepEqual(keywordsOf(tech), []);
  assert.deepEqual(tech.organization_locations, ["Alberta, Canada"]);
  assert.deepEqual(techRoc.organization_locations, ["British Columbia, Canada", "Ontario, Canada"]);
  assert.deepEqual(techUs.organization_locations, ["California, United States", "Washington, United States"]);
  assert.deepEqual(tech.organization_num_employees_ranges, [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);
  assert.equal(apolloEntryQuery("tech", 3), null);

  const bcorp = apolloEntryQuery("ca-bcorp");
  assert.ok(bcorp);
  assert.deepEqual(bcorp.organization_industries, []);
  assert.deepEqual(keywordsOf(bcorp), [B_CORP_KEYWORD]);
  assert.deepEqual(bcorp.organization_locations, ["Canada"]);
  assert.equal(bcorp.organization_num_employees_ranges, undefined);
  assert.equal(apolloEntryQuery("ca-bcorp", 1), null);

  const drive = apolloEntryQuery("ab-drive");
  assert.ok(drive);
  assert.deepEqual(drive.organization_industries, []);
  assert.deepEqual(keywordsOf(drive), []);
  assert.deepEqual(drive.organization_locations, ["Alberta, Canada"]);
  assert.deepEqual(drive.organization_num_employees_ranges, [...HEADCOUNT_AT_ENTRY]);

  const energyAb = apolloEntryQuery("energy-ab", 0);
  const energyAlias = apolloEntryQuery("energy", 0);
  const energyRoc = apolloEntryQuery("energy-roc", 0);
  assert.ok(energyAb && energyAlias && energyRoc);
  assert.deepEqual(energyAb.organization_industries, ["oil & energy"]);
  assert.deepEqual(keywordsOf(energyAb), []);
  assert.deepEqual(energyAb.organization_locations, ["Alberta, Canada"]);
  assert.deepEqual(energyAlias.organization_locations, ["Alberta, Canada"]);
  assert.deepEqual(energyRoc.organization_locations, [...REST_OF_CANADA_LOCATIONS]);
  assert.equal(searchScopes("energy-ab").some((scope) => scope.geos.includes("US")), false);
  assert.equal(apolloEntryQuery("energy-ab", 1), null);

  const prof = apolloEntryQuery("prof");
  assert.ok(prof);
  assert.deepEqual(prof.organization_industries, [...PROFESSIONAL_INDUSTRIES]);
  assert.deepEqual(keywordsOf(prof), []);
  assert.deepEqual(prof.organization_locations, ["Canada"]);
  assert.equal(prof.organization_industries.includes("management consulting"), true);

  const usBcorp = apolloEntryQuery("us-bcorp");
  assert.ok(usBcorp);
  assert.deepEqual(keywordsOf(usBcorp), [B_CORP_KEYWORD]);
  assert.deepEqual(usBcorp.organization_industries, []);
  assert.deepEqual(usBcorp.organization_locations, ["United States"]);
  assert.deepEqual(usBcorp.organization_num_employees_ranges, [...HEADCOUNT_AT_ENTRY]);

  for (const body of [tech, techRoc, techUs, bcorp, drive, energyAb, energyRoc, prof, usBcorp]) {
    const keywords = keywordsOf(body);
    const extra = STACKED.filter((tag) => keywords.includes(tag) && tag !== B_CORP_KEYWORD);
    assert.deepEqual(extra, []);
    assert.equal(keywords.length <= 1, true);
  }
});

test("overlap tags energy-ab, then ca-bcorp, then tech, then ab-drive", () => {
  assert.equal(
    firstMatchingCampaign(company({ domain: "energy-bcorp.example", name: "Energy B Corp", geo: "AB", industry: "oil & energy", keywords: ["b corp"] })),
    "energy-ab",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "ab-tech.example", name: "Alberta Tech", geo: "AB", industry: "information technology & services" })),
    "tech",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "ab-build.example", name: "Alberta Build", geo: "AB", industry: "construction" })),
    "ab-drive",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "roc-energy.example", name: "Coast Energy", geo: "RoC", industry: "oil & energy" })),
    "energy-roc",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "roc-tech.example", name: "Coast Tech", geo: "RoC", industry: "information technology & services" })),
    "tech",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "us-tech-bcorp.example", name: "US Tech B Corp", geo: "US", industry: "information technology & services", keywords: ["Certified B Corporation"] })),
    "tech",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "us-bcorp.example", name: "US B Corp", geo: "US", industry: "retail", keywords: ["Certified B Corporation"] })),
    "us-bcorp",
  );
  assert.equal(
    firstMatchingCampaign(company({ domain: "retail-bcorp.example", name: "Retail B Corp", geo: "RoC", industry: "retail", keywords: ["b corp"] })),
    "ca-bcorp",
  );
  assert.equal(firstMatchingCampaign(company({ domain: "fit.example", name: "Outside Fit", geo: "RoC", industry: "retail", rankingFit: true })), "open");
  assert.equal(firstMatchingCampaign(company({ domain: "nowhere.example", name: "Nowhere", geo: null, rankingFit: true })), null);
});

test("Canadian B Corp headcount sets work order and rules out the two named cases", () => {
  const band = (employees: number | null, namedTeamLead = false) => {
    const order = bcorpWorkOrder(employees, namedTeamLead);
    return order.kind === "keep" ? order.band : order.reason;
  };
  assert.equal(band(40), "A");
  assert.equal(band(800), "B");
  assert.equal(band(8), "C");
  assert.equal(band(4), "too small for a group of six");
  assert.equal(band(4000, false), "no identifiable team buyer");
  assert.equal(band(4000, true), "D");
  assert.equal(band(null), "unknown");
});

test("a day files the lead and the base, tagged with campaign and segment", () => {
  const candidates: StagedCandidate[] = [
    company({ domain: "bcorp.example", name: "B Corp Co", geo: "AB", keywords: ["b corp"], industry: "retail" }),
    company({ domain: "tech-roc.example", name: "Harbour Tech", geo: "RoC", industry: "information technology & services" }),
    company({ domain: "tech-us.example", name: "Bay Tech", geo: "US", region: "California", industry: "information technology & services" }),
  ];
  const day = runStagedDay({ activeLead: "ca-bcorp", candidates });
  assert.equal(day.ok, true);
  if (!day.ok) return;
  const byDomain = new Map(day.cards.map((card) => [card.domain, card]));
  assert.equal(byDomain.get("bcorp.example")?.campaignId, "brief:ca-bcorp");
  assert.equal(byDomain.get("bcorp.example")?.segment, "ca-bcorp");
  assert.equal(byDomain.get("tech-roc.example")?.campaignId, "brief:tech");
  assert.equal(byDomain.get("tech-roc.example")?.segment, "tech");
  assert.equal(byDomain.get("tech-us.example")?.campaignId, "brief:tech");
  assert.equal(day.filed.AB, 1);
  assert.equal(day.filed.RoC, 1);
  assert.equal(day.filed.US, 1);
  assert.match(day.mix, /filed 1\/1\/1 against 16\/22\/10/);
});

test("an approached or ruled-out company is not drawn again", () => {
  const candidates = [
    company({ domain: "kept.example", name: "Kept", geo: "AB", keywords: ["b corp"], industry: "retail" }),
    company({ domain: "fresh.example", name: "Fresh", geo: "AB", keywords: ["b corp"], industry: "retail" }),
  ];
  const first = runStagedDay({ activeLead: "ca-bcorp", candidates });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const second = runStagedDay({ activeLead: "ca-bcorp", candidates, work: first.work });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.deepEqual(second.cards, []);
  assert.equal(second.work.length, first.work.length);

  const held = runStagedDay({
    activeLead: "ca-bcorp",
    candidates,
    work: [{ domain: "kept.example", status: "ruled-out", campaignId: "brief:ca-bcorp", reason: "role not relevant" }],
  });
  assert.equal(held.ok, true);
  if (!held.ok) return;
  assert.deepEqual(
    held.cards.map((card) => card.domain),
    ["fresh.example"],
  );
});

test("a Canadian shortfall stays short or is filled from the next Canadian campaign, never from the US", () => {
  const albertaBcorps = Array.from({ length: 2 }, (_, index) =>
    company({ domain: `bcorp-${index}.example`, name: `B Corp ${index}`, geo: "AB", keywords: ["b corp"], industry: "retail" }),
  );
  const albertaDrive = Array.from({ length: 20 }, (_, index) =>
    company({ domain: `drive-${index}.example`, name: `Drive ${index}`, geo: "AB", industry: "construction" }),
  );
  const usTech = Array.from({ length: 15 }, (_, index) =>
    company({
      domain: `us-${index}.example`,
      name: `US Tech ${index}`,
      geo: "US",
      region: index % 2 === 0 ? "California" : "Texas",
      industry: "information technology & services",
    }),
  );
  const day = runStagedDay({
    activeLead: "ca-bcorp",
    candidates: [...albertaBcorps, ...albertaDrive, ...usTech],
    pullNote: "pages pulled 2, contact-ready rate 4%",
  });
  assert.equal(day.ok, true);
  if (!day.ok) return;
  assert.equal(day.filed.AB, 16);
  assert.equal(day.filed.RoC, 0);
  assert.equal(day.filed.US, 10);
  const alberta = day.cards.filter((card) => card.geo === "AB");
  assert.equal(alberta.length, 16);
  assert.equal(alberta.filter((card) => card.campaignId === "brief:ca-bcorp").length, 2);
  assert.equal(alberta.filter((card) => card.campaignId === "brief:ab-drive").length, 14);
  assert.equal(day.cards.filter((card) => card.geo === "AB" || card.geo === "RoC").length, 16);
  assert.equal(day.cards.filter((card) => card.geo === "US").length, 10);
  assert.equal(day.cards.filter((card) => card.geo === "US").every((card) => card.campaignId === "brief:tech"), true);
  const roc = day.shortfall.find((row) => row.geo === "RoC");
  assert.equal(roc?.count, 22);
  assert.match(roc?.reason ?? "", /pages pulled 2, contact-ready rate 4%/);
  assert.equal(day.cards.some((card) => card.domain.startsWith("us-") && card.geo !== "US"), false);
});

test("United States companies do not fill Canadian slots when every Canadian pool is empty", () => {
  const usOnly = Array.from({ length: 30 }, (_, index) =>
    company({ domain: `only-us-${index}.example`, name: `Only US ${index}`, geo: "US", industry: "information technology & services" }),
  );
  const day = runStagedDay({ activeLead: "ca-bcorp", candidates: usOnly });
  assert.equal(day.ok, true);
  if (!day.ok) return;
  assert.deepEqual(day.filed, { AB: 0, RoC: 0, US: 10 });
  assert.equal(day.cards.every((card) => card.geo === "US" && card.campaignId === "brief:tech"), true);
  assert.equal(day.shortfall.find((row) => row.geo === "AB")?.count, 16);
  assert.equal(day.shortfall.find((row) => row.geo === "RoC")?.count, 22);
  assert.equal(day.shortfall.some((row) => row.geo === "US"), false);
});

test("B Corp priority A is filed before later bands, and the named rule-outs are not filed", () => {
  const bandA = Array.from({ length: 16 }, (_, index) =>
    company({ domain: `a-${index}.example`, name: `A ${index}`, geo: "AB", employees: 100, keywords: ["b corp"] }),
  );
  const day = runStagedDay({
    activeLead: "ca-bcorp",
    candidates: [
      ...bandA,
      company({ domain: "small.example", name: "Tiny", geo: "AB", employees: 4, keywords: ["b corp"] }),
      company({ domain: "giant.example", name: "Giant", geo: "RoC", employees: 4000, keywords: ["b corp"] }),
      company({ domain: "division.example", name: "Division", geo: "RoC", employees: 4000, keywords: ["b corp"], namedTeamLead: true }),
      company({ domain: "unknown.example", name: "Unknown Size", geo: "RoC", employees: null, keywords: ["b corp"] }),
    ],
  });
  assert.equal(day.ok, true);
  if (!day.ok) return;
  assert.equal(day.cards.some((card) => card.domain === "small.example" || card.domain === "giant.example"), false);
  assert.equal(day.ruledOut.find((row) => row.domain === "small.example")?.reason, "too small for a group of six");
  assert.equal(day.ruledOut.find((row) => row.domain === "giant.example")?.reason, "no identifiable team buyer");
  assert.equal(day.cards.filter((card) => card.geo === "AB").every((card) => card.domain.startsWith("a-")), true);
  assert.equal(day.cards.some((card) => card.domain === "division.example"), true);
  const roc = day.cards.filter((card) => card.geo === "RoC").map((card) => card.domain);
  assert.deepEqual(roc[0], "division.example");
});

test("staffing is ruled out, a company outside Canada and the US is ruled out, and the same domain is filed once", () => {
  const day = runStagedDay({
    activeLead: "ca-bcorp",
    candidates: [
      company({ domain: "staff.example", name: "Staffing Co", geo: "AB", industry: "staffing" }),
      company({ domain: "mexico.example", name: "Mexico Co", geo: null, industry: "information technology & services" }),
      company({ domain: "once.example", name: "Once", geo: "RoC", industry: "information technology & services" }),
      company({ domain: "once.example", name: "Once Again", geo: "US", industry: "information technology & services" }),
    ],
  });
  assert.equal(day.ok, true);
  if (!day.ok) return;
  assert.match(day.ruledOut.find((row) => row.domain === "staff.example")?.reason ?? "", /Staffing/);
  assert.equal(day.ruledOut.find((row) => row.domain === "mexico.example")?.reason, "outside Canada and the United States");
  assert.equal(day.cards.filter((card) => card.domain === "once.example").length, 1);
  assert.equal(day.cards.find((card) => card.domain === "once.example")?.geo, "RoC");
});

test("warming lists the next lead without marking those companies approached", () => {
  assert.equal(shouldWarmNext({ unworked: 100, recentDailyPace: 40 }), true);
  assert.equal(shouldWarmNext({ unworked: 90, recentDailyPace: 10 }), true);
  assert.equal(shouldWarmNext({ unworked: 101, recentDailyPace: 40 }), true);
  assert.equal(shouldWarmNext({ unworked: 200, recentDailyPace: 40 }), false);
  assert.equal(shouldWarmNext({ unworked: 200, recentDailyPace: 0 }), false);

  const day = runStagedDay({
    activeLead: "ca-bcorp",
    warmNext: true,
    candidates: [
      company({ domain: "lead.example", name: "Lead", geo: "AB", keywords: ["b corp"] }),
      company({ domain: "next.example", name: "Next", geo: "AB", industry: "construction", employees: 900 }),
    ],
  });
  assert.equal(day.ok, true);
  if (!day.ok) return;
  assert.equal(day.cards.some((card) => card.domain === "lead.example"), true);
  assert.equal(day.cards.some((card) => card.domain === "next.example"), true);
  const onlyNext = runStagedDay({
    activeLead: "ca-bcorp",
    warmNext: true,
    candidates: Array.from({ length: 20 }, (_, index) =>
      company({ domain: `warm-${index}.example`, name: `Warm ${index}`, geo: "RoC", industry: "oil & energy" }),
    ),
  });
  assert.equal(onlyNext.ok, true);
  if (!onlyNext.ok) return;
  assert.equal(onlyNext.cards.length, 0);
  assert.equal(onlyNext.warmed.length, 0);
  assert.equal(onlyNext.work.length, 0);

  const heldBack = runStagedDay({
    activeLead: "prof",
    warmNext: true,
    candidates: [company({ domain: "later.example", name: "Later B Corp", geo: "US", keywords: ["b corp"], industry: "retail" })],
  });
  assert.equal(heldBack.ok, true);
  if (!heldBack.ok) return;
  assert.equal(heldBack.cards.length, 0);
  assert.equal(heldBack.warmed[0]?.domain, "later.example");
  assert.equal(heldBack.warmed[0]?.status, "warmed");
  assert.equal(heldBack.warmed[0]?.countsTowardSlots, false);
  assert.equal(heldBack.warmed[0]?.campaignId, "brief:us-bcorp");
  assert.equal(heldBack.work.some((row) => row.domain === "later.example"), false);

  const overflow = Array.from({ length: 17 }, (_, index) =>
    company({ domain: `extra-${index}.example`, name: `Extra ${index}`, geo: "AB", industry: "construction" }),
  );
  const pastTheCap = runStagedDay({ activeLead: "ca-bcorp", warmNext: true, candidates: overflow });
  assert.equal(pastTheCap.ok, true);
  if (!pastTheCap.ok) return;
  assert.equal(pastTheCap.filed.AB, 16);
  assert.equal(pastTheCap.warmed.length, 1);
  assert.equal(pastTheCap.warmed[0]?.countsTowardSlots, false);
  assert.equal(pastTheCap.work.some((row) => row.domain === pastTheCap.warmed[0]?.domain), false);
});

test("a campaign is finished only when every company is approached or ruled out", () => {
  const open = campaignProgress(["a.example", "b.example"], [{ domain: "a.example", status: "approached", campaignId: "brief:tech" }]);
  assert.equal(open.finished, false);
  assert.equal(open.unworked, 1);
  const done = campaignProgress(
    ["a.example", "b.example"],
    [
      { domain: "a.example", status: "approached", campaignId: "brief:tech" },
      { domain: "b.example", status: "ruled-out", campaignId: "brief:tech", reason: "role not relevant" },
    ],
  );
  assert.equal(done.finished, true);
  assert.equal(campaignProgress([], []).finished, false);
});

test("geo buckets follow headquarters, with Alberta apart from the rest of Canada", () => {
  assert.equal(geoFromPlace({ place: "Calgary, Alberta, Canada" }), "AB");
  assert.equal(geoFromPlace({ city: "Edmonton", state: "AB", country: "Canada" }), "AB");
  assert.equal(geoFromPlace({ place: "Vancouver, British Columbia, Canada" }), "RoC");
  assert.equal(geoFromPlace({ place: "Seattle, WA", country: "United States" }), "US");
  assert.equal(geoFromPlace({ place: "Mexico City, Mexico" }), null);
  assert.equal(geoFromPlace({ place: "" }), null);
});

test("an unknown lead is refused", () => {
  const day = runStagedDay({ activeLead: "tech" as "ca-bcorp", candidates: [] });
  assert.deepEqual(day, { ok: false, reason: "unknown-lead" });
});
