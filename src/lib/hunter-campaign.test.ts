import assert from "node:assert/strict";
import test from "node:test";
import type { ApolloOrganization } from "./apollo.ts";
import {
  acceptPage,
  applyBuyerTitleBoost,
  applyHunterSegment,
  apolloProfileSignals,
  CAMPAIGN_PAGES_PER_REGION,
  ALBERTA_LOCATIONS,
  CAMPAIGN_MIX,
  CAMPAIGN_MIX_REASON,
  CAMPAIGN_SPLIT,
  CANADA_TILT_REASON,
  REST_OF_CANADA_LOCATIONS,
  campaignMixCycle,
  collectRegion,
  holdFilingRows,
  rejectedDomainsForFiling,
  settleFiledRows,
  takeQueued,
  queueForOrganization,
  campaignEmployeeRanges,
  companyBuyerBlock,
  CAMPAIGN_STATE_VERSION,
  companySource,
  freshCampaign,
  keywordSignalsOnPage,
  loadCampaignState,
  needsAnotherPage,
  nextWeights,
  pageDropNote,
  campaignPageLog,
  phaseOneCountry,
  rankOrganizations,
  regionForDraw,
  searchDraw,
  signOffSuggestion,
  signedSegment,
  stampSearchIndustry,
  STARTING_WEIGHTS,
  suggestSegment,
  withMondaySuggestion,
} from "./hunter-campaign.ts";
import { companySearchParams, peopleSearchBody, readApolloOrganization, searchApolloPeople } from "./apollo.ts";
import { normalizeDomain } from "./lead-score.ts";
import { HUNTER_DAILY_CARD_TARGET, HUNTER_REGION_WEIGHTS, regionWeightForPlace } from "../data/hunter-profile.ts";
import { fileHunterCards, verifyHunterDrafts, type HunterDraft } from "./leads-hunter.ts";

function org(over: Partial<ApolloOrganization> = {}): ApolloOrganization {
  return {
    id: "org-1",
    name: "Northwind",
    domain: "northwind.example",
    website: "https://northwind.example",
    place: "Calgary, Alberta, Canada",
    country: "Canada",
    state: "",
    orgCountry: "",
    industry: "information technology & services",
    employees: 18,
    revenue: 2_000_000,
    latestFundingOn: "2026-06-01",
    latestFundingAmount: 1_000_000,
    headcountGrowth: 0.2,
    jobCount: 1,
    jobTitles: ["Head of People"],
    keywords: ["outdoor"],
    technologies: ["Slack"],
    ...over,
  };
}

test("the first segment is technology, signed, with the default split", () => {
  const state = freshCampaign("2026-11-20");
  assert.equal(state.signed, true);
  assert.equal(state.segmentId, "tech");
  assert.equal(signedSegment(state).industries[0], "information technology & services");
  assert.deepEqual(state.split, { canada: 38, us: 10 });
  assert.deepEqual(CAMPAIGN_SPLIT, { canada: 38, us: 10 });
  assert.deepEqual(CAMPAIGN_MIX, { alberta: 16, restOfCanada: 22, us: 10 });
  assert.equal(state.splitReason, CAMPAIGN_MIX_REASON);
  assert.equal(state.nextPage.cities, 1);
  assert.equal(state.exhausted.cities, false);
  assert.match(state.planNote, /20th November 2026/);
  assert.equal(companySource(undefined), "campaign");
  assert.equal(companySource("xai"), "xai");
  assert.equal(companySource("campaign"), "campaign");
});

test("a monday suggestion does not replace the signed segment", () => {
  const state = freshCampaign("2026-11-16");
  const suggested = withMondaySuggestion(state, "2026-11-23", { tech: 0, energy: 0 }, {});
  assert.equal(suggested.segmentId, "tech");
  assert.equal(signedSegment(suggested).id, "tech");
  assert.notEqual(suggested.suggestionId, "");
  const signed = signOffSuggestion({ ...suggested, suggestionId: "energy" }, "2026-11-23");
  assert.equal(signed.segmentId, "energy");
  assert.equal(signed.signed, true);
  assert.match(signed.planNote, /signed off/);
});

test("a thin sample keeps the current segment instead of an alphabetical pick", () => {
  const pick = suggestSegment({
    weekStart: "2026-11-09",
    currentSegmentId: "healthcare",
    reviewedBySegment: { tech: 0, energy: 0, professional: 0, healthcare: 0 },
    scoreBySegment: {},
  });
  assert.equal(pick.id, "healthcare");
  assert.match(pick.reason, /current segment/);
  assert.notEqual(pick.id, "energy");
  const exploreTie = suggestSegment({
    weekStart: "2026-11-16",
    currentSegmentId: "professional",
    reviewedBySegment: { tech: 1, energy: 1, professional: 1, healthcare: 1 },
    scoreBySegment: {},
  });
  assert.equal(exploreTie.id, "professional");
  const tied = suggestSegment({
    weekStart: "2026-11-09",
    currentSegmentId: "healthcare",
    reviewedBySegment: { tech: 30, energy: 30, professional: 30, healthcare: 30 },
    scoreBySegment: { tech: 4, energy: 4, professional: 4, healthcare: 4 },
  });
  assert.equal(tied.id, "healthcare");
  const winner = suggestSegment({
    weekStart: "2026-11-09",
    currentSegmentId: "tech",
    reviewedBySegment: { tech: 30, energy: 30 },
    scoreBySegment: { tech: 1, energy: 9 },
  });
  assert.equal(winner.id, "energy");
  assert.match(winner.reason, /conversion/i);
  const monday = withMondaySuggestion(freshCampaign("2026-11-16"), "2026-11-23", {}, {});
  assert.equal(monday.segmentId, "tech");
  assert.equal(monday.suggestionId, "tech");
  assert.equal(signedSegment({ ...freshCampaign("2026-11-20"), signed: false, segmentId: "healthcare" }).id, "healthcare");
});

test("Hunter can switch the active segment and the switch is logged", () => {
  const state = freshCampaign("2026-11-24");
  const rejected = applyHunterSegment(state, { segmentId: "sales", reason: "Sales booked more often last week.", today: "2026-11-24", at: "2026-11-24T17:47:00.000Z" });
  assert.equal("error" in rejected, true);
  const short = applyHunterSegment(state, { segmentId: "energy", reason: "short", today: "2026-11-24", at: "2026-11-24T17:47:00.000Z" });
  assert.equal("error" in short, true);
  const next = applyHunterSegment(state, {
    segmentId: "energy",
    reason: "Energy replies converted more often than technology.",
    today: "2026-11-24",
    at: "2026-11-24T17:47:00.000Z",
  });
  assert.equal("error" in next, false);
  if ("error" in next) return;
  assert.equal(next.segmentId, "energy");
  assert.equal(next.segmentSource, "hunter");
  assert.equal(signedSegment(next).id, "energy");
  assert.equal(next.switches.length, 1);
  assert.equal(next.switches[0]?.from, "tech");
  assert.equal(next.switches[0]?.to, "energy");
  assert.match(next.planNote, /2026-11-24T17:47:00.000Z/);
  assert.match(next.planNote, /from tech to energy/);
  assert.match(next.planNote, /Energy replies converted/);
  assert.deepEqual(next.weights, state.weights);
  const same = applyHunterSegment(next, {
    segmentId: "energy",
    reason: "Energy replies converted more often than technology.",
    today: "2026-11-24",
    at: "2026-11-24T18:00:00.000Z",
  });
  assert.equal("error" in same, false);
  if ("error" in same) return;
  assert.equal(same.switches.length, 1);
});

test("every fourth week suggests the least-tested segment", () => {
  let weekStart = "";
  for (let n = 0; n < 40; n += 1) {
    const date = new Date(Date.UTC(2026, 0, 5 + n * 7));
    const iso = date.toISOString().slice(0, 10);
    const weekIndex = Math.floor(Date.parse(`${iso}T00:00:00Z`) / (7 * 24 * 60 * 60 * 1000));
    if (weekIndex % 4 === 3) {
      weekStart = iso;
      break;
    }
  }
  const pick = suggestSegment({
    weekStart,
    reviewedBySegment: { tech: 40, energy: 2, professional: 10, healthcare: 8 },
    scoreBySegment: { tech: 9 },
  });
  assert.equal(pick.id, "energy");
  assert.match(pick.reason, /least-tested/);
});

test("ranking keeps a large company and places the sweet spot higher", () => {
  const ranked = rankOrganizations(
    [
      org({ id: "large", domain: "large.example", employees: 400, name: "Large Co" }),
      org({ id: "sweet", domain: "sweet.example", employees: 12, name: "Sweet Co" }),
    ],
    "canada",
    STARTING_WEIGHTS,
    1,
  );
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0]?.id, "sweet");
  assert.equal(ranked[1]?.id, "large");
  assert.match(ranked[1]?.inputs.join(" ") ?? "", /still ranked/);
});

test("the region draw follows 70/30 and a page of known companies advances", () => {
  const draws = Array.from({ length: 10 }, (_, index) => regionForDraw(index, { canada: 70, us: 30 }));
  assert.equal(draws.filter((item) => item === "canada").length, 7);
  assert.equal(draws.filter((item) => item === "us").length, 3);
  const first = acceptPage(freshCampaign("2026-11-20"), "canada", [org()], "2026-11-20");
  assert.equal(first.added, 1);
  const again = acceptPage(first.state, "canada", [org()], "2026-11-20");
  assert.equal(again.added, 0);
  assert.equal(again.seen, 1);
  assert.equal(again.exhausted, false);
  assert.equal(again.state.exhausted.canada, false);
  assert.equal(again.state.nextPage.canada, first.state.nextPage.canada + 1);
  assert.match(pageDropNote(again), /Already seen 1/);
});

test("apollo funding, hiring, and growth are profile signals, and a keyword counts only on the company site", () => {
  const hits = apolloProfileSignals(org(), "2026-11-20");
  assert.equal(hits.every((hit) => hit.via === "Apollo"), true);
  assert.equal(hits.some((hit) => /funding/i.test(hit.snippet)), true);
  assert.equal(hits.some((hit) => /growth|hiring/i.test(hit.snippet)), true);
  const page = "Northwind is an outdoor company.";
  const confirmed = keywordSignalsOnPage(["outdoor"], page, "https://northwind.example");
  assert.equal(confirmed.some((hit) => hit.id === "outdoor"), true);
  assert.equal(keywordSignalsOnPage(["outdoor"], "Northwind builds software.", "https://northwind.example").length, 0);
});

test("buyer titles raise only the companies that have one, and weights wait for 30 reviews", () => {
  const ranked = rankOrganizations([org(), org({ id: "org-2", domain: "plain.example", name: "Plain", jobTitles: [] })], "canada", STARTING_WEIGHTS, 1);
  const boosted = applyBuyerTitleBoost(ranked, { "northwind.example": ["Head of People"] });
  assert.equal(boosted[0]?.domain, "northwind.example");
  assert.match(boosted[0]?.inputs.join(" ") ?? "", /Buyer title/);
  const held = nextWeights(STARTING_WEIGHTS, []);
  assert.equal(held.weights.funding, STARTING_WEIGHTS.funding);
  assert.match(held.note, /No weight change/);
  const rows = Array.from({ length: 30 }, (_, index) => ({
    segmentId: "tech",
    reviewed: true,
    approved: true,
    replied: false,
    booked: index < 15,
    hadFunding: index < 15,
  }));
  const raised = nextWeights(STARTING_WEIGHTS, rows);
  assert.equal(raised.weights.funding, STARTING_WEIGHTS.funding + 5);
  assert.match(raised.note, /without a separate sign-off/);
});

test("an apollo-backed company keeps its place and its apollo signal when the page does not repeat them", () => {
  const draft: HunterDraft = {
    domain: "northwind.example",
    org: "Northwind",
    place: "Calgary, Alberta, Canada",
    industry: "information technology & services",
    sizeBand: "18",
    sourceUrl: "https://northwind.example",
    signals: [],
    profileSignals: [
      ...apolloProfileSignals(org(), "2026-11-20"),
      { id: "distributed", sourceUrl: "https://northwind.example" },
    ],
    apolloBacked: true,
    method: "apollo-campaign",
    buyer: { name: "", title: "", email: "", emailSource: "" },
    keywordTags: ["outdoor"],
  };
  const page = "Northwind builds software at northwind.example and runs a distributed team.";
  const cards = verifyHunterDrafts([draft], { "https://northwind.example": page }, { regionId: "canada", today: "2026-11-20" });
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.place, "Calgary, Alberta, Canada");
  assert.equal(cards[0]?.profileHits.some((hit) => hit.sourceUrl === "Apollo"), true);
  assert.equal(cards[0]?.profileHits.some((hit) => hit.id === "distributed"), true);
  assert.equal(cards[0]?.apolloFields?.includes("place"), true);
  const filed = fileHunterCards([], cards, { today: "2026-11-20", floor: 0 });
  const company = filed.companies.find((item) => item.domain === "northwind.example");
  assert.equal(company?.lineage?.method, "apollo-campaign");
  assert.equal(company?.fieldSources?.place?.via, "Apollo");
  assert.equal(company?.fieldSources?.place?.url, "");
  assert.equal(filed.filed, 1);
});

test("a blank location from a Canada or United States search stays blank and is held", () => {
  const blank = readApolloOrganization({ id: "blank-1", name: "No City Co", primary_domain: "nocity.example" }, "United States");
  assert.equal(blank?.country, "");
  assert.equal(blank?.place, "");
  assert.equal(phaseOneCountry("", "", "canada"), false);
  assert.equal(phaseOneCountry("", "", "us"), false);
  assert.equal(phaseOneCountry("unknown", "", "us"), false);
  assert.equal(phaseOneCountry("Germany", "Berlin", "canada"), false);
  const accepted = acceptPage(
    freshCampaign("2026-11-20"),
    "canada",
    [
      org({ id: "blank-2", domain: "blank.example", name: "Blank Co", country: "", place: "" }),
      org({ id: "de", domain: "de.example", name: "Berlin Co", country: "Germany", place: "Berlin, Germany" }),
    ],
    "2026-11-20",
  );
  assert.equal(accepted.added, 1);
  assert.equal(accepted.outOfRegion, 1);
  assert.equal(accepted.seen, 0);
  assert.match(pageDropNote(accepted), /Returned 2/);
  assert.match(pageDropNote(accepted), /Outside Canada and the United States 1/);
  const draft: HunterDraft = {
    domain: "blank.example",
    org: "Blank Co",
    place: "",
    industry: "other",
    sizeBand: "unknown",
    sourceUrl: "https://blank.example",
    signals: [],
    profileSignals: [{ id: "distributed", sourceUrl: "https://blank.example" }],
    buyer: { name: "", title: "", email: "", emailSource: "" },
  };
  const cards = verifyHunterDrafts([draft], { "https://blank.example": "Blank Co at blank.example runs a distributed team." }, { regionId: "canada", today: "2026-11-20" });
  assert.equal(cards[0]?.place, "");
  const filed = fileHunterCards([], cards, { today: "2026-11-20", floor: 0 });
  assert.equal(filed.filed, 1);
  assert.equal(filed.companies[0]?.holdReason, "country-unconfirmed");
  assert.equal(filed.drops.outOfRegion, undefined);
});

test("Canadian draws alternate the city queue first, and fifteen percent are the United States", () => {
  const draws = Array.from({ length: 20 }, (_, index) => searchDraw(index, { canada: 85, us: 15 }));
  assert.equal(draws.filter((item) => item.queue === "cities").length, 9);
  assert.equal(draws.filter((item) => item.queue === "canada").length, 8);
  assert.equal(draws.filter((item) => item.queue === "us").length, 3);
  assert.equal(draws[0]?.queue, "cities");
  assert.equal(draws[1]?.queue, "canada");
  assert.deepEqual(draws[0]?.locations, [...ALBERTA_LOCATIONS]);
  assert.deepEqual(draws[1]?.locations, [...REST_OF_CANADA_LOCATIONS]);
  assert.equal(draws[1]?.locations.some((place) => /alberta/i.test(place)), false);
  assert.deepEqual(draws[17]?.locations, ["United States"]);
  const params = companySearchParams({ locations: draws[0]?.locations, industries: ["information technology & services"], page: 1, perPage: 100 });
  assert.equal(params.has("organization_not_locations[]"), false);
  assert.equal(regionWeightForPlace("Edmonton, Alberta", "canada"), 10);
  assert.equal(regionWeightForPlace("Calgary, Alberta", "canada"), HUNTER_REGION_WEIGHTS.threeCities);
  assert.equal(regionWeightForPlace("Red Deer, Alberta", "canada"), 10);
  assert.equal(regionWeightForPlace("Lethbridge, Alberta", "canada"), 9);
  assert.equal(regionWeightForPlace("Halifax, NS", "canada"), 7);
  assert.equal(regionWeightForPlace("Seattle, WA", "us"), 6);
});

test("the default campaign draw is 16 Alberta, 22 rest of Canada, and 10 United States searches", () => {
  assert.deepEqual(CAMPAIGN_SPLIT, { canada: 38, us: 10 });
  assert.deepEqual(campaignMixCycle(), campaignMixCycle());
  const draws = Array.from({ length: 48 }, (_, index) => searchDraw(index));
  assert.equal(draws.filter((item) => item.queue === "cities").length, 16);
  assert.equal(draws.filter((item) => item.queue === "canada").length, 22);
  assert.equal(draws.filter((item) => item.queue === "us").length, 10);
  assert.equal(draws.filter((item) => item.region === "canada").length, 38);
  assert.equal(draws.filter((item) => item.region === "us").length, 10);
  assert.equal(draws.some((item) => item.region !== "canada" && item.region !== "us"), false);
  assert.equal(draws.some((item) => item.locations.some((place) => /europe|mexico|germany/i.test(place))), false);
  assert.equal(draws[0]?.queue, "cities");
  assert.deepEqual(draws[0]?.locations, ["Alberta, Canada"]);
  const rest = draws.find((item) => item.queue === "canada");
  assert.ok(rest);
  assert.equal(rest.locations.includes("Canada"), false);
  assert.equal(rest.locations.some((place) => /alberta/i.test(place)), false);
  assert.equal(rest.locations[0], "British Columbia, Canada");
  assert.equal(rest.locations.length, 12);
  assert.deepEqual(searchDraw(0), searchDraw(48));
  assert.deepEqual(searchDraw(7), searchDraw(55));
  const albertaBody = peopleSearchBody({ locations: draws[0]!.locations, page: 6, perPage: 100 });
  assert.deepEqual(albertaBody.person_locations, ["Alberta, Canada"]);
  assert.deepEqual(albertaBody.organization_locations, ["Alberta, Canada"]);
  const restBody = peopleSearchBody({ locations: rest.locations, page: 15, perPage: 100 });
  assert.deepEqual(restBody.person_locations, [...REST_OF_CANADA_LOCATIONS]);
  assert.deepEqual(restBody.organization_locations, [...REST_OF_CANADA_LOCATIONS]);
  assert.equal((restBody.person_locations as string[]).some((place) => /alberta/i.test(place)), false);
  const us = draws.find((item) => item.queue === "us");
  assert.ok(us);
  const usBody = peopleSearchBody({ locations: us.locations, page: 8, perPage: 100 });
  assert.deepEqual(usBody.person_locations, ["United States"]);
  assert.deepEqual(usBody.organization_locations, ["United States"]);
  for (const body of [albertaBody, restBody, usBody]) {
    assert.deepEqual(body.organization_num_employees_ranges, ["11,20", "21,50", "51,100", "101,200", "201,500"]);
    assert.equal("q_organization_keyword_tags" in body, false);
    assert.equal(body.include_similar_titles, true);
  }
  const outside = acceptPage(
    freshCampaign("2026-11-20"),
    "canada",
    [org({ id: "de", domain: "de.example", name: "Berlin Co", country: "Germany", place: "Berlin, Germany" })],
    "2026-11-20",
  );
  assert.equal(outside.added, 0);
  assert.equal(outside.outOfRegion, 1);
  assert.equal(phaseOneCountry("Germany", "Berlin", "canada"), false);
  assert.equal(phaseOneCountry("Canada", "Halifax", "canada"), true);
});

test("a filed company sits on the queue that matches its own country", () => {
  assert.deepEqual(CAMPAIGN_SPLIT, { canada: 38, us: 10 });
  const canadaSearch = acceptPage(
    freshCampaign("2026-11-20"),
    "canada",
    [
      org({ id: "ca", domain: "north.example", name: "North Co" }),
      org({ id: "us", domain: "south.example", name: "South Co", place: "Seattle, WA", country: "United States" }),
      org({ id: "blank", domain: "blank.example", name: "Blank Co", place: "", country: "" }),
      org({ id: "de", domain: "de.example", name: "Berlin Co", place: "Berlin, Germany", country: "Germany" }),
    ],
    "2026-11-20",
  );
  assert.equal(canadaSearch.added, 3);
  assert.equal(canadaSearch.rerouted, 1);
  assert.equal(canadaSearch.outOfRegion, 1);
  assert.equal(canadaSearch.state.queued.find((row) => row.domain === "north.example")?.queue, "canada");
  assert.equal(canadaSearch.state.queued.find((row) => row.domain === "south.example")?.queue, "us");
  assert.equal(canadaSearch.state.queued.find((row) => row.domain === "south.example")?.region, "us");
  assert.equal(canadaSearch.state.queued.find((row) => row.domain === "blank.example")?.queue, "canada");
  assert.equal(canadaSearch.state.queued.some((row) => row.domain === "de.example"), false);
  assert.match(pageDropNote(canadaSearch), /Moved to the matching country queue 1/);

  const cities = acceptPage(
    freshCampaign("2026-11-20"),
    "cities",
    [org({ id: "sea", domain: "sea.example", name: "Sea Co", place: "Seattle, WA", country: "United States" })],
    "2026-11-20",
  );
  assert.equal(cities.rerouted, 1);
  assert.equal(cities.state.queued[0]?.queue, "us");

  const usSearch = acceptPage(
    freshCampaign("2026-11-20"),
    "us",
    [org({ id: "cal", domain: "cal.example", name: "Cal Co", place: "Calgary, Alberta, Canada", country: "Canada" })],
    "2026-11-20",
  );
  assert.equal(usSearch.rerouted, 1);
  assert.equal(usSearch.state.queued[0]?.queue, "canada");
  assert.equal(usSearch.state.queued[0]?.region, "canada");

  const mislabeled = {
    ...canadaSearch.state,
    queued: canadaSearch.state.queued.map((row) =>
      row.domain === "south.example" ? { ...row, queue: "canada" as const, region: "canada" as const } : row,
    ),
  };
  const canadaDraw = collectRegion(mislabeled, "canada", new Set(), 4);
  assert.deepEqual(canadaDraw.taken.map((row) => row.domain).sort(), ["blank.example", "north.example"]);
  assert.equal(canadaDraw.state.queued.find((row) => row.domain === "south.example")?.queue, "us");
  const usDraw = collectRegion(canadaDraw.state, "us", new Set(), 4);
  assert.deepEqual(usDraw.taken.map((row) => row.domain), ["south.example"]);

  assert.equal(queueForOrganization("cities", { place: "Halifax, NS", country: "" }), "cities");
  assert.equal(queueForOrganization("us", { place: "", country: "" }), "us");
  assert.equal(queueForOrganization("canada", { place: "Denver, CO", country: "" }), "us");
});

test("an empty Apollo page exhausts the region, and the weekly cap resets on Monday", () => {
  const empty = acceptPage(freshCampaign("2026-11-20"), "us", [], "2026-11-20");
  assert.equal(empty.exhausted, true);
  assert.equal(empty.state.exhausted.us, true);
  let state = freshCampaign("2026-11-20");
  for (let n = 0; n < CAMPAIGN_PAGES_PER_REGION; n += 1) {
    const page = acceptPage(state, "canada", [org({ id: `id-${n}`, domain: `co${n}.example`, name: `Co ${n}` })], "2026-11-20", 50);
    state = page.state;
  }
  assert.equal(state.exhausted.canada, true);
  assert.equal(state.pagesPulled.canada, CAMPAIGN_PAGES_PER_REGION);
  const monday = loadCampaignState(state, "2026-11-23");
  assert.equal(monday.weekStart, "2026-11-23");
  assert.equal(monday.exhausted.canada, false);
  assert.equal(monday.exhausted.cities, false);
  assert.equal(monday.pagesPulled.canada, 0);
  assert.equal(monday.pagesPulled.cities, 0);
  assert.equal(monday.nextPage.canada, 1);
  assert.equal(monday.nextPage.us, 1);
  assert.equal(monday.nextPage.cities, 1);
  assert.equal(monday.searchMode, state.searchMode);
  assert.equal(monday.version, CAMPAIGN_STATE_VERSION);
});

test("a company page is not finished when totalPages is the next page, and is finished when it is this page", () => {
  const row = org({ id: "page-co", domain: "page.example", name: "Page Co" });
  const continued = acceptPage(freshCampaign("2026-11-20"), "canada", [row], "2026-11-20", 2);
  assert.equal(continued.exhausted, false);
  assert.equal(continued.state.nextPage.canada, 2);
  const finished = acceptPage(freshCampaign("2026-11-20"), "canada", [row], "2026-11-20", 1);
  assert.equal(finished.exhausted, true);
});

test("a stuck exhausted campaign pulls again without a manual edit", () => {
  const stuck = {
    ...freshCampaign("2026-11-20"),
    version: 1,
    exhausted: { cities: true, canada: true, us: true },
    pagesPulled: { cities: CAMPAIGN_PAGES_PER_REGION, canada: CAMPAIGN_PAGES_PER_REGION, us: CAMPAIGN_PAGES_PER_REGION },
    nextPage: { cities: 4, canada: 6, us: 2 },
    seenIds: ["old-id"],
    queued: [],
  };
  const recovered = loadCampaignState(stuck, "2026-11-20");
  assert.equal(recovered.version, CAMPAIGN_STATE_VERSION);
  assert.deepEqual(recovered.seenIds, []);
  assert.deepEqual(recovered.queued, []);
  assert.equal(recovered.nextPage.canada, 1);
  assert.equal(recovered.nextPage.cities, 1);
  assert.equal(recovered.exhausted.canada, false);
  assert.equal(recovered.exhausted.us, false);
  assert.equal(recovered.pagesPulled.canada, 0);
  assert.equal(recovered.pagesPulled.us, 0);
  assert.equal(needsAnotherPage(recovered, "canada"), true);
  assert.equal(needsAnotherPage(recovered, "us"), true);
  assert.equal(recovered.segmentId, "tech");
  const stillCapped = loadCampaignState({ ...stuck, version: CAMPAIGN_STATE_VERSION, exhausted: { cities: false, canada: true, us: false }, pagesPulled: { cities: 0, canada: CAMPAIGN_PAGES_PER_REGION, us: 0 } }, "2026-11-20");
  assert.equal(stillCapped.exhausted.canada, true);
  assert.equal(stillCapped.exhausted.cities, false);
});

test("a stored 80/20 campaign takes the 16/22/10 mix, and a second load stays there", () => {
  const stored = {
    ...freshCampaign("2026-12-15"),
    split: { canada: 80, us: 20 },
    splitReason: CANADA_TILT_REASON,
    drawCursor: 17,
    nextPage: { cities: 6, canada: 15, us: 8 },
    pagesPulled: { cities: 1, canada: 1, us: 1 },
    exhausted: { cities: true, canada: true, us: true },
    seenIds: ["keep-me"],
    weekStart: "2026-12-14",
  };
  const loaded = loadCampaignState(stored as unknown, "2026-12-15");
  assert.deepEqual(loaded.split, { canada: 38, us: 10 });
  assert.equal(loaded.splitReason, CAMPAIGN_MIX_REASON);
  assert.equal(loaded.drawCursor, 17);
  assert.deepEqual(loaded.nextPage, { cities: 6, canada: 15, us: 8 });
  assert.deepEqual(loaded.pagesPulled, { cities: 1, canada: 1, us: 1 });
  assert.deepEqual(loaded.exhausted, { cities: true, canada: true, us: true });
  assert.deepEqual(loaded.seenIds, ["keep-me"]);
  const again = loadCampaignState(loaded, "2026-12-15");
  assert.deepEqual(again.split, loaded.split);
  assert.equal(again.splitReason, loaded.splitReason);
  assert.equal(again.drawCursor, loaded.drawCursor);
  assert.deepEqual(again.nextPage, loaded.nextPage);
  assert.deepEqual(searchDraw(again.drawCursor, again.split), searchDraw(17));
  const fromSeventy = loadCampaignState(
    { ...stored, split: { canada: 70, us: 30 }, splitReason: "No clear lean. The default is 70 percent Canada and 30 percent the United States." } as unknown,
    "2026-12-15",
  );
  assert.deepEqual(fromSeventy.split, { canada: 38, us: 10 });
  assert.equal(fromSeventy.drawCursor, 17);
  const previousTilt = loadCampaignState(
    { ...stored, split: { canada: 85, us: 15 }, splitReason: CANADA_TILT_REASON } as unknown,
    "2026-12-15",
  );
  assert.deepEqual(previousTilt.split, { canada: 38, us: 10 });
  assert.equal(previousTilt.splitReason, CAMPAIGN_MIX_REASON);
  const custom = loadCampaignState(
    { ...stored, split: { canada: 60, us: 40 }, splitReason: "Hunter set this split." } as unknown,
    "2026-12-15",
  );
  assert.deepEqual(custom.split, { canada: 60, us: 40 });
  assert.equal(custom.splitReason, "Hunter set this split.");
  const national = acceptPage(freshCampaign("2026-11-24"), "canada", [org({ id: "nat", domain: "national.example", name: "National" })], "2026-11-24");
  assert.equal(needsAnotherPage(national.state, "canada"), false);
  assert.equal(needsAnotherPage(national.state, "cities"), true);
  assert.equal(collectRegion(national.state, "cities", new Set(), 4).taken.length, 0);
  assert.equal(collectRegion(national.state, "canada", new Set(), 4).taken.length, 1);
  const cityPage = acceptPage(national.state, "cities", [org({ id: "city", domain: "edmonton.example", name: "Edmonton Co" })], "2026-11-24");
  assert.equal(cityPage.added, 1);
  assert.equal(cityPage.state.nextPage.cities, 2);
  assert.equal(cityPage.state.nextPage.canada, national.state.nextPage.canada);
  assert.equal(cityPage.state.queued.filter((row) => row.queue === "cities").length, 1);
  assert.equal(cityPage.state.queued.find((row) => row.queue === "cities")?.region, "canada");
});

test("staffing, recruiting, job boards, and outsourcing stay out, and large technology companies stay in", () => {
  assert.equal(freshCampaign("2026-11-25").employeeRange, null);
  assert.equal(campaignEmployeeRanges(null), null);
  assert.deepEqual(campaignEmployeeRanges({ min: 21, max: 100 }), ["21,100"]);
  assert.equal(companyBuyerBlock({ name: "Aditi Consulting", industry: "information technology & services" }), null);
  assert.equal(companyBuyerBlock({ name: "Thinking Ape", industry: "information technology & services", employees: 80 }), null);
  assert.equal(companyBuyerBlock({ name: "Applicantz", industry: "staffing" })?.includes("Staffing"), true);
  assert.equal(companyBuyerBlock({ name: "Trillium Information Security Systems", industry: "information security" }), null);
  assert.equal(companyBuyerBlock({ name: "BayOne Solutions", industry: "information technology & services" }), null);
  assert.equal(companyBuyerBlock({ name: "Epic", industry: "software", employees: 12000 }), null);
  assert.equal(companyBuyerBlock({ name: "Google", industry: "information technology & services", employees: 180000 }), null);
  assert.equal(companyBuyerBlock({ name: "Northwind", industry: "oil and energy", employees: 80, keywords: ["outdoor"] }), null);
  assert.equal(companyBuyerBlock({ name: "Desk BPO", industry: "outsourcing", keywords: ["business process outsourcing"] })?.includes("outsourcing"), true);
  const blank = stampSearchIndustry(org({ id: "blank", domain: "blank.example", name: "Blank", industry: "" }), ["information technology & services"]);
  assert.equal(blank.industry, "information technology & services");
  assert.equal(stampSearchIndustry(org({ industry: "software" }), ["information technology & services"]).industry, "software");
  const page = acceptPage(
    freshCampaign("2026-11-25"),
    "cities",
    [
      org({ id: "aditi", domain: "aditi.example", name: "Aditi Consulting", industry: "information technology & services" }),
      org({ id: "keep", domain: "keep.example", name: "Keep Energy", industry: "oil and energy", employees: 80 }),
      org({ id: "google", domain: "google.example", name: "Google", industry: "information technology & services", employees: 180000 }),
    ],
    "2026-11-25",
  );
  assert.equal(page.added, 3);
  assert.equal(page.state.queued.some((row) => row.name === "Aditi Consulting"), true);
  assert.equal(page.state.queued.some((row) => row.name === "Google"), true);
  const stale = collectRegion(page.state, "cities", new Set(), 4);
  const blocked = collectRegion(
    {
      ...freshCampaign("2026-11-25"),
      queued: rankOrganizations(
        [org({ id: "app", domain: "applicantz.example", name: "Applicantz", industry: "staffing & recruiting" })],
        "canada",
        STARTING_WEIGHTS,
        1,
      ),
    },
    "canada",
    new Set(),
    4,
  );
  assert.equal(blocked.taken.length, 0);
  assert.equal(blocked.state.queued[0]?.status, "dropped");
  assert.equal(blocked.state.seenIds.includes("app"), true);
  assert.equal(stale.taken.length, 3);
});

test("a taken company is worked and seen only after its card is in the book", () => {
  const accepted = acceptPage(freshCampaign("2026-12-02"), "canada", [org(), org({ id: "other-org", domain: "other.example", name: "Other" })], "2026-12-02");
  const collected = collectRegion(accepted.state, "canada", new Set(), 1);
  assert.equal(collected.taken.length, 1);
  const taken = collected.taken[0]!;
  assert.equal(collected.state.queued.find((row) => row.id === taken.id)?.status, "worked");
  assert.equal(collected.state.seenIds.includes(taken.id), true);
  assert.equal(collected.state.seenIds.includes("other-org"), true);
  const held = holdFilingRows(collected.state, [taken.id]);
  assert.equal(held.queued.find((row) => row.id === taken.id)?.status, "queued");
  assert.equal(held.seenIds.includes(taken.id), false);
  assert.equal(held.seenIds.includes("other-org"), true);
  const pending = [{ orgId: taken.id, domain: taken.domain }];
  const domain = normalizeDomain(taken.domain);
  const missing = settleFiledRows(held, pending, new Set(), new Set());
  assert.equal(missing.queued.find((row) => row.id === taken.id)?.status, "queued");
  assert.equal(missing.seenIds.includes(taken.id), false);
  assert.equal(missing.seenIds.includes("other-org"), true);
  const present = settleFiledRows(held, pending, new Set([domain]), new Set());
  assert.equal(present.queued.find((row) => row.id === taken.id)?.status, "worked");
  assert.equal(present.seenIds.includes(taken.id), true);
  const rejected = settleFiledRows(held, pending, new Set(), new Set([domain]));
  assert.equal(rejected.queued.find((row) => row.id === taken.id)?.status, "dropped");
  assert.equal(rejected.seenIds.includes(taken.id), true);
  assert.equal(rejected.seenIds.includes("other-org"), true);
});

test("a domain dropped for id-collision is not requeued and the next draw is a different domain", () => {
  const loop = Array.from({ length: 8 }, (_, index) => `loop-${index}.example`);
  const freshDomain = "next-page.example";
  const accepted = acceptPage(
    freshCampaign("2026-12-05"),
    "cities",
    [
      ...loop.map((domain, index) => org({ id: `loop-${index}`, domain, name: `Loop ${index}` })),
      org({ id: "fresh-org", domain: freshDomain, name: "Next Page" }),
    ],
    "2026-12-05",
  );
  assert.equal(accepted.added, 9);
  const collected = collectRegion(accepted.state, "cities", new Set(), 8);
  assert.equal(collected.taken.length, 8);
  assert.deepEqual(
    collected.taken.map((row) => normalizeDomain(row.domain)).sort(),
    [...loop].sort(),
  );
  const pending = collected.taken.map((row) => ({ orgId: row.id, domain: normalizeDomain(row.domain) }));
  const held = holdFilingRows(collected.state, pending.map((row) => row.orgId));
  const collision = new Set(pending.map((row) => row.domain));
  const inMemory = new Set(collision);
  const rejected = rejectedDomainsForFiling(
    [...pending, { domain: "missing.example" }, { domain: "kept.example" }],
    new Set([...inMemory, "kept.example"]),
    collision,
  );
  for (const domain of collision) assert.equal(rejected.has(domain), true);
  assert.equal(rejected.has("missing.example"), true);
  assert.equal(rejected.has("kept.example"), false);
  const tally = { count: 0 };
  const settled = settleFiledRows(held, pending, new Set(), rejected, tally);
  assert.equal(tally.count, 0);
  for (const row of pending) {
    assert.equal(settled.queued.find((item) => item.id === row.orgId)?.status, "dropped");
    assert.equal(settled.seenIds.includes(row.orgId), true);
  }
  assert.equal(settled.queued.find((row) => normalizeDomain(row.domain) === freshDomain)?.status, "queued");
  const next = takeQueued(settled, new Set(), 8);
  assert.deepEqual(
    next.taken.map((row) => normalizeDomain(row.domain)),
    [freshDomain],
  );
  const again = takeQueued(next.state, new Set(), 8);
  assert.equal(again.taken.length, 0);
});

const PEOPLE_KEY = "test-key-should-not-leak";
const PEOPLE_WEEK = "2026-12-15";

function personRow(id: string, name?: string) {
  const row: Record<string, unknown> = {
    id,
    title: "Head of People",
    email: "ada@secret.example",
    organization: {
      id: `org-${id}`,
      name: `Northwind ${id}`,
      primary_domain: `${id}.example`,
      city: "Calgary",
      state: "Alberta",
      country: "Canada",
    },
  };
  if (name) row.name = name;
  return row;
}

async function searchPeople(input: {
  page: number;
  perPage: number;
  people: unknown[];
  pagination?: Record<string, unknown>;
  totalEntries?: number;
}) {
  const body: Record<string, unknown> = { people: input.people };
  if (input.pagination) body.pagination = input.pagination;
  if (input.totalEntries != null) body.total_entries = input.totalEntries;
  const result = await searchApolloPeople({
    locations: ["Alberta, Canada"],
    page: input.page,
    perPage: input.perPage,
    apiKey: PEOPLE_KEY,
    sleep: async () => {},
    fetchImpl: async () => new Response(JSON.stringify(body), { status: 200 }),
  });
  if ("failure" in result) throw new Error(result.failure);
  return result;
}

function acceptPeople(
  state: ReturnType<typeof freshCampaign>,
  searched: Awaited<ReturnType<typeof searchPeople>>,
  page = state.nextPage.cities,
) {
  return acceptPage(
    { ...state, nextPage: { ...state.nextPage, cities: page } },
    "cities",
    searched.people.map((hit) => hit.organization),
    PEOPLE_WEEK,
    searched.totalPages,
    searched.rawRows,
  );
}

test("a people search with no total_pages and total_entries spanning several pages pulls more than one page in the week", async () => {
  let state = freshCampaign(PEOPLE_WEEK);
  const fetched: number[] = [];
  const logs: string[] = [];
  const perPage = 2;
  for (let guard = 0; guard < 6; guard += 1) {
    state = {
      ...state,
      queued: state.queued.map((row) => (row.status === "queued" ? { ...row, status: "worked" as const } : row)),
    };
    if (!needsAnotherPage(state, "cities")) break;
    const page = state.nextPage.cities;
    const searched = await searchApolloPeople({
      locations: ["Alberta, Canada"],
      page,
      perPage,
      apiKey: PEOPLE_KEY,
      sleep: async () => {},
      fetchImpl: async (_url, init) => {
        const sent = JSON.parse(String(init?.body ?? "{}")) as { page?: number; per_page?: number };
        fetched.push(sent.page ?? 0);
        const people = Array.from({ length: perPage }, (_, index) => personRow(`p${sent.page}-${index}`, "Ada North"));
        return new Response(
          JSON.stringify({
            people,
            pagination: { total_entries: 5, per_page: sent.per_page ?? perPage, page: sent.page },
          }),
          { status: 200 },
        );
      },
    });
    assert.equal("failure" in searched, false);
    if ("failure" in searched) return;
    const accepted = acceptPeople(state, searched);
    if (page === 1) {
      assert.equal(searched.totalPages, 3);
      assert.equal(searched.rawRows, perPage);
      assert.equal(searched.keptRows, perPage);
      assert.equal(accepted.exhausted, false);
    }
    state = accepted.state;
    logs.push(
      JSON.stringify(
        campaignPageLog({
          region: "canada",
          queue: "cities",
          tier: "three-city",
          returned: accepted.returned,
          seen: accepted.seen,
          outOfRegion: accepted.outOfRegion,
          rerouted: accepted.rerouted,
          added: accepted.added,
          pagesPulled: state.pagesPulled,
          rawRows: searched.rawRows,
          keptRows: searched.keptRows,
        }),
      ),
    );
  }
  assert.deepEqual(fetched, [1, 2, 3]);
  assert.equal(state.exhausted.cities, true);
  assert.equal(state.pagesPulled.cities, 3);
  assert.equal(state.pagesPulled.canada, 0);
  assert.equal(state.pagesPulled.us, 0);
  assert.equal(state.weekStart, freshCampaign(PEOPLE_WEEK).weekStart);
  const spoken = logs.join("\n");
  assert.equal(spoken.includes("ada@secret.example"), false);
  assert.equal(spoken.includes(PEOPLE_KEY), false);
  assert.equal(spoken.includes("Northwind"), false);
  const pageLogs = logs.map((line) => JSON.parse(line) as { hunter: string; rawRows: number; keptRows: number; pagesPulled: { cities: number; canada: number; us: number } });
  assert.equal(pageLogs.length, 3);
  assert.equal(pageLogs[0]?.rawRows, 2);
  assert.equal(pageLogs[0]?.keptRows, 2);
  assert.deepEqual(pageLogs[2]?.pagesPulled, { cities: 3, canada: 0, us: 0 });
});

test("with neither total field, a full raw page is not last, and a short or empty raw page exhausts the queue", async () => {
  const full = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("kept", "Ada North"), personRow("nameless")],
  });
  assert.equal(full.rawRows, 2);
  assert.equal(full.keptRows, 1);
  assert.equal(full.totalPages > 1, true);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), full).exhausted, false);

  const filtered = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("nameless-a"), personRow("nameless-b")],
  });
  assert.equal(filtered.rawRows, 2);
  assert.equal(filtered.keptRows, 0);
  assert.equal(filtered.people.length, 0);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), filtered).exhausted, false);

  const short = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("only", "Ada North")],
  });
  assert.equal(short.rawRows, 1);
  assert.equal(short.keptRows, 1);
  assert.equal(short.totalPages, 1);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), short).exhausted, true);

  const empty = await searchPeople({ page: 1, perPage: 2, people: [] });
  assert.equal(empty.rawRows, 0);
  assert.equal(empty.keptRows, 0);
  assert.equal(empty.totalPages, 1);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), empty).exhausted, true);

  const nulled = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("null-a", "Ada North"), personRow("null-b", "Bea North")],
    pagination: { total_pages: null, total_entries: null, per_page: null },
  });
  assert.equal(nulled.rawRows, 2);
  assert.equal(nulled.totalPages > 1, true);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), nulled).exhausted, false);
});

test("the real last people-search page still exhausts the queue", async () => {
  const early = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("a", "Ada North"), personRow("b", "Bea North")],
    pagination: { total_pages: 2, total_entries: 2, per_page: 2 },
  });
  assert.equal(early.totalPages, 2);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), early).exhausted, false);

  const shortButMore = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("short", "Ada North")],
    pagination: { total_pages: 3 },
  });
  assert.equal(shortButMore.rawRows, 1);
  assert.equal(shortButMore.totalPages, 3);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), shortButMore).exhausted, false);

  const reported = await searchPeople({
    page: 2,
    perPage: 2,
    people: [personRow("c", "Ada North"), personRow("d", "Bea North")],
    pagination: { total_pages: 2 },
  });
  assert.equal(reported.rawRows, 2);
  assert.equal(reported.totalPages, 2);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), reported, 2).state.exhausted.cities, true);

  const derived = await searchPeople({
    page: 2,
    perPage: 2,
    people: [personRow("e", "Ada North"), personRow("f", "Bea North")],
    pagination: { total_entries: 4, per_page: 2 },
  });
  assert.equal(derived.totalPages, 2);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), derived, 2).exhausted, true);

  const topLevel = await searchPeople({
    page: 1,
    perPage: 2,
    people: [personRow("g", "Ada North"), personRow("h", "Bea North")],
    totalEntries: 6,
  });
  assert.equal(topLevel.totalPages, 3);
  assert.equal(acceptPeople(freshCampaign(PEOPLE_WEEK), topLevel).exhausted, false);
});

const NO_PEOPLE_DROPS = {
  notObject: 0,
  missingPersonId: 0,
  missingName: 0,
  missingOrganization: 0,
  missingOrgName: 0,
  missingOrgDomain: 0,
  missingOrgId: 0,
};

/** Apollo's documented api_search person: id, first_name, title, and an organization with name plus has_* flags only. */
function documentedApiSearchPerson(index: number) {
  const tag = `qv7f3c9a-${index}`;
  return {
    id: `person-${tag}`,
    first_name: `First-${tag}`,
    last_name_obfuscated: `Last-${tag}`,
    title: `Title-${tag}`,
    last_refreshed_at: `refreshed-${tag}`,
    has_email: true,
    has_city: true,
    has_state: true,
    has_country: true,
    has_direct_phone: `phoneflag-${tag}`,
    organization: {
      name: `Org-${tag}`,
      has_industry: true,
      has_phone: true,
      has_city: true,
      has_state: true,
      has_country: true,
      has_zip_code: true,
      has_revenue: false,
      has_employee_count: true,
    },
  };
}

function fixtureValues(value: unknown): string[] {
  const found: string[] = [];
  const walk = (item: unknown) => {
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
      found.push(String(item));
      return;
    }
    if (Array.isArray(item)) {
      for (const entry of item) walk(entry);
      return;
    }
    if (item && typeof item === "object") {
      for (const entry of Object.values(item)) walk(entry);
    }
  };
  walk(value);
  return found;
}

function peoplePageLine(searched: Awaited<ReturnType<typeof searchPeople>>) {
  return JSON.stringify(
    campaignPageLog({
      region: "canada",
      queue: "cities",
      tier: "three-city",
      returned: searched.keptRows,
      seen: 0,
      outOfRegion: 0,
      rerouted: 0,
      added: searched.keptRows,
      pagesPulled: { cities: 1, canada: 0, us: 0 },
      rawRows: searched.rawRows,
      keptRows: searched.keptRows,
      dropReasons: searched.dropReasons,
      firstRowKeys: searched.firstRowKeys,
      firstOrgKeys: searched.firstOrgKeys,
    }),
  );
}

test("a documented api_search organization with only a name and has_* flags drops every row", async () => {
  const people = [documentedApiSearchPerson(0), documentedApiSearchPerson(1)];
  const searched = await searchPeople({ page: 1, perPage: 100, people, pagination: { total_entries: 2 } });
  assert.equal(searched.rawRows, 2);
  assert.equal(searched.keptRows, 0);
  assert.equal(searched.people.length, 0);
  assert.equal(searched.credits, 0);
  assert.equal(searched.dropReasons.missingOrgDomain, searched.rawRows);
  assert.equal(searched.dropReasons.missingOrgId, searched.rawRows);
  assert.deepEqual(searched.dropReasons, {
    ...NO_PEOPLE_DROPS,
    missingOrgDomain: searched.rawRows,
    missingOrgId: searched.rawRows,
  });
  assert.deepEqual(searched.firstRowKeys, Object.keys(people[0]!).sort());
  assert.deepEqual(searched.firstOrgKeys, Object.keys(people[0]!.organization).sort());
});

test("a full organization with id, name, and primary_domain is kept as before", async () => {
  const people = [personRow("kept-a", "Ada North"), personRow("kept-b", "Bea North")];
  const searched = await searchPeople({ page: 1, perPage: 100, people });
  assert.equal(searched.rawRows, 2);
  assert.equal(searched.keptRows, 2);
  assert.equal(searched.people.length, 2);
  assert.deepEqual(searched.dropReasons, NO_PEOPLE_DROPS);
  assert.deepEqual(
    searched.people.map((hit) => ({
      id: hit.id,
      name: hit.name,
      title: hit.title,
      orgId: hit.organization.id,
      orgName: hit.organization.name,
      domain: hit.organization.domain,
    })),
    [
      {
        id: "kept-a",
        name: "Ada North",
        title: "Head of People",
        orgId: "org-kept-a",
        orgName: "Northwind kept-a",
        domain: "kept-a.example",
      },
      {
        id: "kept-b",
        name: "Bea North",
        title: "Head of People",
        orgId: "org-kept-b",
        orgName: "Northwind kept-b",
        domain: "kept-b.example",
      },
    ],
  );
  assert.equal("email" in searched.people[0]!, false);
  const logged = peoplePageLine(searched);
  for (const value of ["ada@secret.example", "Ada North", "Bea North", "Northwind kept-a", "kept-a.example", "kept-b.example"]) {
    assert.equal(logged.includes(value), false, value);
  }
});

test("people-search page log lists field names and none of the fixture values", async () => {
  const people = [documentedApiSearchPerson(0), documentedApiSearchPerson(1)];
  const searched = await searchPeople({ page: 1, perPage: 100, people });
  const logged = peoplePageLine(searched);
  const parsed = JSON.parse(logged) as {
    hunter: string;
    rawRows: number;
    keptRows: number;
    dropReasons: { missingOrgDomain: number; missingOrgId: number };
    firstRowKeys: string[];
    firstOrgKeys: string[];
  };
  assert.equal(parsed.hunter, "campaign-page");
  assert.equal(parsed.rawRows, 2);
  assert.equal(parsed.keptRows, 0);
  assert.equal(parsed.dropReasons.missingOrgDomain, 2);
  assert.equal(parsed.dropReasons.missingOrgId, 2);
  assert.deepEqual(parsed.firstRowKeys, Object.keys(people[0]!).sort());
  assert.deepEqual(parsed.firstOrgKeys, Object.keys(people[0]!.organization).sort());
  const values = fixtureValues(people);
  assert.ok(values.length > 0);
  for (const value of values) {
    assert.equal(logged.includes(value), false, value);
    assert.equal(parsed.firstRowKeys.includes(value), false, value);
    assert.equal(parsed.firstOrgKeys.includes(value), false, value);
  }
});

test("a stored version-3 campaign with every queue exhausted pulls again on the next load", () => {
  const today = PEOPLE_WEEK;
  const base = freshCampaign(today);
  const stored = {
    ...base,
    version: 3,
    exhausted: { cities: true, canada: true, us: true },
    pagesPulled: { cities: 1, canada: 1, us: 1 },
    nextPage: { cities: 2, canada: 2, us: 2 },
    seenIds: ["seen-1"],
    queued: [
      {
        id: "queued-1",
        domain: "queued.example",
        name: "Queued Co",
        region: "canada" as const,
        queue: "cities" as const,
        score: 10,
        inputs: ["Headcount 6 to 24"],
        page: 1,
        status: "queued" as const,
        organization: org({ id: "queued-1", domain: "queued.example", name: "Queued Co" }),
      },
    ],
    drawCursor: 17,
    split: { canada: 38, us: 10 },
    splitReason: CAMPAIGN_MIX_REASON,
    weights: { ...STARTING_WEIGHTS },
    employeeRange: { min: 11, max: 500 },
    segmentId: "energy",
    segmentSource: "hunter" as const,
    switches: [
      {
        at: "2026-12-01T15:00:00.000Z",
        on: "2026-12-01",
        from: "tech",
        to: "energy",
        reason: "Hunter switched for the week.",
        source: "hunter" as const,
      },
    ],
  };
  const loaded = loadCampaignState(stored, today);
  assert.equal(CAMPAIGN_STATE_VERSION, 5);
  assert.equal(loaded.version, 5);
  assert.ok(loaded.searchMode === "company" || loaded.searchMode === "people");
  assert.deepEqual(loaded.exhausted, { cities: false, canada: false, us: false });
  assert.deepEqual(loaded.pagesPulled, { cities: 0, canada: 0, us: 0 });
  assert.deepEqual(loaded.nextPage, { cities: 1, canada: 1, us: 1 });
  assert.deepEqual(loaded.seenIds, []);
  assert.deepEqual(loaded.queued, []);
  assert.equal(needsAnotherPage(loaded, "cities"), true);
  assert.equal(needsAnotherPage(loaded, "canada"), true);
  assert.equal(needsAnotherPage(loaded, "us"), true);
  assert.deepEqual(loaded.split, { canada: 38, us: 10 });
  assert.equal(loaded.splitReason, CAMPAIGN_MIX_REASON);
  assert.deepEqual(CAMPAIGN_MIX, { alberta: 16, restOfCanada: 22, us: 10 });
  assert.deepEqual(loaded.weights, STARTING_WEIGHTS);
  assert.equal(loaded.drawCursor, 17);
  assert.deepEqual(loaded.employeeRange, { min: 11, max: 500 });
  assert.equal(loaded.segmentId, "energy");
  assert.equal(loaded.segmentSource, "hunter");
  assert.equal(loaded.switches.length, 1);
  assert.equal(loaded.switches[0]?.to, "energy");
  assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
  assert.match(loaded.planNote, /Retired the queue on 2026-12-15/);
  const again = loadCampaignState(loaded, today);
  assert.equal(again.planNote, loaded.planNote);
  assert.deepEqual(again.exhausted, loaded.exhausted);
  assert.deepEqual(again.queued, []);
  assert.equal(again.drawCursor, 17);
  assert.equal(again.searchMode, loaded.searchMode);
  assert.equal(again.version, loaded.version);
});

const RESET_DAY = "2026-12-16";

function canadianCapState(input: {
  version: number;
  nextPage: { cities: number; canada: number; us: number };
  searchMode?: "company" | "people";
}) {
  const state = {
    ...freshCampaign(RESET_DAY),
    version: input.version,
    segmentId: "energy",
    segmentSource: "hunter" as const,
    split: { canada: 38, us: 10 },
    splitReason: CAMPAIGN_MIX_REASON,
    weights: { ...STARTING_WEIGHTS, funding: 20 },
    weightNote: "Funding weight raised by 5.",
    drawCursor: 17,
    weekStart: "2026-12-14",
    canadaSize: 120,
    usSize: 400,
    exhausted: { cities: true, canada: true, us: false },
    pagesPulled: { cities: CAMPAIGN_PAGES_PER_REGION, canada: CAMPAIGN_PAGES_PER_REGION, us: 3 },
    nextPage: input.nextPage,
    seenIds: ["seen-ca"],
    queued: [
      {
        id: "queued-1",
        domain: "queued.example",
        name: "Queued Co",
        region: "us" as const,
        queue: "us" as const,
        score: 12,
        inputs: ["Headcount 6 to 24"],
        page: 3,
        status: "queued" as const,
        organization: org({
          id: "queued-1",
          domain: "queued.example",
          name: "Queued Co",
          place: "Denver, Colorado, United States",
          country: "United States",
        }),
      },
    ],
    employeeRange: { min: 11, max: 500 },
    switches: [
      {
        at: "2026-12-15T18:00:00.000Z",
        on: "2026-12-15",
        from: "tech",
        to: "energy",
        reason: "Energy replies converted more often than technology.",
        source: "hunter" as const,
      },
    ],
    planNote: "Active segment: Energy companies. Split 38/10.",
    searchMode: input.searchMode,
  };
  if (!input.searchMode) delete state.searchMode;
  return state;
}

function assertKeptCampaign(loaded: ReturnType<typeof loadCampaignState>) {
  assert.equal(loaded.segmentId, "energy");
  assert.equal(loaded.segmentSource, "hunter");
  assert.deepEqual(loaded.split, { canada: 38, us: 10 });
  assert.equal(loaded.splitReason, CAMPAIGN_MIX_REASON);
  assert.equal(loaded.weights.funding, 20);
  assert.equal(loaded.weights.headcount, STARTING_WEIGHTS.headcount);
  assert.equal(loaded.drawCursor, 17);
  assert.equal(loaded.switches.length, 1);
  assert.equal(loaded.switches[0]?.from, "tech");
  assert.equal(loaded.switches[0]?.to, "energy");
  assert.deepEqual(loaded.employeeRange, { min: 11, max: 500 });
  assert.equal(loaded.weekStart, "2026-12-14");
  assert.equal(loaded.canadaSize, 120);
  assert.equal(loaded.usSize, 400);
}

function assertRetiredOnce(loaded: ReturnType<typeof loadCampaignState>, mode: "company" | "people", raw: "company" | "people") {
  assert.equal(CAMPAIGN_STATE_VERSION, 5);
  assert.equal(loaded.version, 5);
  assert.equal(loaded.searchMode, mode);
  assert.deepEqual(loaded.nextPage, { cities: 1, canada: 1, us: 1 });
  assert.deepEqual(loaded.pagesPulled, { cities: 0, canada: 0, us: 0 });
  assert.deepEqual(loaded.exhausted, { cities: false, canada: false, us: false });
  assert.deepEqual(loaded.seenIds, []);
  assert.deepEqual(loaded.queued, []);
  assert.equal(loaded.planNote.split("Retired the queue on").length - 1, 1);
  assert.match(loaded.planNote, /Retired the queue on 2026-12-16/);
  assert.equal(needsAnotherPage(loaded, "cities"), true);
  assert.equal(needsAnotherPage(loaded, "canada"), true);
  assert.equal(needsAnotherPage(loaded, "us"), true);
  assertKeptCampaign(loaded);
  const again = loadCampaignState(loaded, RESET_DAY, raw);
  assert.equal(again.planNote, loaded.planNote);
  assert.deepEqual(again.nextPage, loaded.nextPage);
  assert.deepEqual(again.pagesPulled, loaded.pagesPulled);
  assert.deepEqual(again.exhausted, loaded.exhausted);
  assert.equal(again.searchMode, loaded.searchMode);
  assert.equal(again.drawCursor, loaded.drawCursor);
  assert.deepEqual(again.switches, loaded.switches);
  assert.deepEqual(again.weights, loaded.weights);
  assert.deepEqual(again.split, loaded.split);
  assert.equal(again.segmentId, loaded.segmentId);
  const saved = loadCampaignState(JSON.stringify(loaded), RESET_DAY, raw);
  assert.equal(saved.planNote, loaded.planNote);
  assert.deepEqual(saved.nextPage, loaded.nextPage);
  assert.deepEqual(saved.pagesPulled, loaded.pagesPulled);
  assert.deepEqual(saved.exhausted, loaded.exhausted);
  assert.equal(saved.searchMode, loaded.searchMode);
  assert.equal(saved.drawCursor, 17);
}

test("a version-4 campaign with Canadian queues at the weekly cap loads every queue at page 1", () => {
  const pages = [
    { cities: 11, canada: 11, us: 4 },
    { cities: 10, canada: 10, us: 4 },
    { cities: 11, canada: 10, us: 4 },
  ];
  for (const nextPage of pages) {
    const missing = canadianCapState({ version: 4, nextPage });
    assert.equal("searchMode" in missing, false);
    assert.equal(missing.pagesPulled.cities, 10);
    assert.equal(missing.pagesPulled.canada, 10);
    assertRetiredOnce(loadCampaignState(missing, RESET_DAY, "company"), "company", "company");
    const sameMode = canadianCapState({ version: 4, nextPage, searchMode: "company" });
    assertRetiredOnce(loadCampaignState(sameMode, RESET_DAY, "company"), "company", "company");
  }
});

test("a version-5 campaign with the same search mode keeps its page counters", () => {
  const nextPage = { cities: 11, canada: 10, us: 4 };
  for (const mode of ["company", "people"] as const) {
    const stored = canadianCapState({ version: 5, nextPage, searchMode: mode });
    const loaded = loadCampaignState(stored, RESET_DAY, mode);
    assert.equal(loaded.version, 5);
    assert.equal(loaded.searchMode, mode);
    assert.deepEqual(loaded.nextPage, nextPage);
    assert.deepEqual(loaded.pagesPulled, stored.pagesPulled);
    assert.deepEqual(loaded.exhausted, { cities: true, canada: true, us: false });
    assert.deepEqual(loaded.seenIds, ["seen-ca"]);
    assert.equal(loaded.queued.length, 1);
    assert.equal(loaded.queued[0]?.domain, "queued.example");
    assert.equal(loaded.queued[0]?.queue, "us");
    assert.equal(loaded.planNote, stored.planNote);
    assert.equal(loaded.planNote.includes("Retired the queue"), false);
    assertKeptCampaign(loaded);
    const again = loadCampaignState(JSON.stringify(loaded), RESET_DAY, mode);
    assert.equal(again.planNote, loaded.planNote);
    assert.deepEqual(again.nextPage, loaded.nextPage);
    assert.deepEqual(again.pagesPulled, loaded.pagesPulled);
    assert.deepEqual(again.exhausted, loaded.exhausted);
    assert.deepEqual(again.seenIds, loaded.seenIds);
    assert.equal(again.queued.length, 1);
    assert.equal(again.searchMode, mode);
    assert.equal(again.drawCursor, 17);
    assert.deepEqual(again.switches, loaded.switches);
    assert.deepEqual(again.weights, loaded.weights);
    assert.deepEqual(again.split, loaded.split);
  }
});

test("a version-5 campaign retires when the stored search mode differs", () => {
  const nextPage = { cities: 11, canada: 10, us: 4 };
  const pairs = [
    ["people", "company"],
    ["company", "people"],
  ] as const;
  for (const [storedMode, live] of pairs) {
    const stored = canadianCapState({ version: 5, nextPage, searchMode: storedMode });
    assertRetiredOnce(loadCampaignState(stored, RESET_DAY, live), live, live);
  }
});

test("a version-5 campaign with no stored search mode retires once", () => {
  const stored = canadianCapState({ version: 5, nextPage: { cities: 11, canada: 10, us: 4 } });
  assert.equal("searchMode" in stored, false);
  const loaded = loadCampaignState(JSON.stringify(stored), RESET_DAY, "company");
  assertRetiredOnce(loaded, "company", "company");
  const following = loadCampaignState(JSON.stringify(loaded), RESET_DAY, "company");
  assert.equal(following.planNote, loaded.planNote);
  assert.deepEqual(following.nextPage, loaded.nextPage);
  assert.deepEqual(following.pagesPulled, loaded.pagesPulled);
  assert.deepEqual(following.exhausted, loaded.exhausted);
  assert.equal(following.searchMode, "company");
  assert.equal(following.drawCursor, 17);
  assert.deepEqual(following.switches, loaded.switches);
  assert.equal(following.segmentId, "energy");
  assert.deepEqual(following.split, { canada: 38, us: 10 });
  assert.equal(following.weights.funding, 20);
});
