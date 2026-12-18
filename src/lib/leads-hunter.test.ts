import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HUNTER_AFFORDABILITY_SIGNAL_IDS,
  HUNTER_DAILY_CARD_TARGET,
  HUNTER_REGION_SPLIT,
  HUNTER_REGION_WEIGHTS,
  HUNTER_SIGNALS,
  HUNTER_STRATEGY_REVIEW,
  companyCountry,
  regionWeightForPlace,
  searchRegionCycle,
} from "../data/hunter-profile.ts";
import { buyerJudgmentPrompt } from "./buyer-judgment.ts";
import { dailyFileRoom, isDuplicateCard, makeDncEntry, mergeHunterCompanies, slotFromQuery } from "./hunter-phase.ts";
import { mergeSavedCompanies } from "./leads-book.ts";
import { edmontonWeekRanges, queueFromQuery, segmentIdFromQuery, tallyOutcomeCards } from "./hunter-read.ts";
import { selectPredraftCompanies } from "./coco-predraft.ts";
import { leadOnDesk } from "./lead-card-view.ts";
import { HUNTER_SEARCH_MODEL } from "./xai-search.ts";
import type { HunterCard } from "./leads-hunter.ts";
import { scoreCompany, type Company } from "./lead-score.ts";
import { APOLLO_BASIC_MONTHLY_CREDITS, CAMPAIGN_SEGMENTS, CAMPAIGN_SPLIT } from "./hunter-campaign.ts";
import { HUNTER_CALLS_PER_RUN_DEFAULT, HUNTER_FUNCTION_MAX_SECONDS, HUNTER_LOCK_TTL_SECONDS } from "./hunter-config.ts";
import {
  applyHunterWork,
  assignEnrichment,
  contactReadyFiledToday,
  hasBuyerContact,
  hunterBotsTodayLine,
  hunterStop,
  isContactReady,
} from "./hunter-cap.ts";
import {
  advanceCursor,
  cardSource,
  apolloFactsEnough,
  draftDropReason,
  fileHunterCards,
  freshHunterState,
  nextCompanyId,
  briefSegmentFromQuery,
  DEFAULT_BRIEF_DERIVATION,
  deriveBriefSegment,
  HUNTER_BRIEF_DERIVATION_KEY,
  loadBriefDerivation,
  parseBriefDerivation,
  hunterAccessPoints,
  lineageQueryForCampaign,
  lineageQueryForCard,
  hunterMayCall,
  hunterPrompt,
  hunterSlots,
  isPublicLinkedInPost,
  scoreHunter,
  selectHunterRows,
  slotAt,
  travelPoints,
  nextCampaignPlanNote,
  judgmentInput,
  verifyHunterDrafts,
  type HunterDraft,
} from "./leads-hunter.ts";

const page = `
Acme Alpine builds outdoor apparel in Berlin, Germany.
We run a distributed team and publish a leadership development programme.
Our people lead is Laura Starchuk, Head of People.
Write to laura@acmealpine.example.
Employees: 4000. Noted on 2026-11-01: hiring a guide.
`;

const url = "https://acmealpine.example/about";

function acceptBuyer(card: HunterCard): HunterCard {
  return {
    ...card,
    buyerJudgment: {
      buyer: true,
      confidence: "high",
      reason: "The company context and the role fit a team retreat.",
      model: HUNTER_SEARCH_MODEL,
    },
  };
}

function draft(over: Partial<HunterDraft> = {}): HunterDraft {
  return {
    domain: "acmealpine.example",
    org: "Acme Alpine",
    place: "Berlin, Germany",
    industry: "apparel",
    sizeBand: "4000",
    sourceUrl: url,
    signals: [
      {
        kind: "hiring",
        date: "2026-11-01",
        sourceUrl: url,
        note: "hiring a guide",
      },
    ],
    profileSignals: [
      { id: "distributed", sourceUrl: url },
      { id: "leadership", sourceUrl: url },
      { id: "boundaries", sourceUrl: url },
    ],
    buyer: {
      name: "Laura Starchuk",
      title: "Head of People",
      email: "laura@acmealpine.example",
      emailSource: url,
    },
    ...over,
  };
}

function company(over: Partial<Company> = {}): Company {
  return {
    id: "C-01",
    org: "Acme Alpine",
    domain: "acmealpine.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://acmealpine.example",
    why: "Scout card. Leave this sentence.",
    buyerName: "Keep Me",
    buyerTitle: "People lead",
    email: "",
    emailSource: "",
    timingNote: "",
    timingScore: 4,
    status: "watch",
    filedLeadId: "",
    draftSubject: "Keep subject",
    draftBody: "Keep body",
    lastTouch: "2026-11-01",
    scoutBatch: "2026-11-01",
    ...over,
  };
}

test("selectHunterRows keeps a small European company and a United States company", () => {
  const rows = selectHunterRows({
    companies: [
      draft(),
      draft({
        domain: "https://www.range.example",
        org: "Range Co",
        place: "Denver, United States",
        sizeBand: "12",
        sourceUrl: "https://range.example",
      }),
      draft({ domain: "nosource.example", sourceUrl: "" }),
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.domain, "acmealpine.example");
  assert.equal(rows[1]?.domain, "range.example");
  assert.equal(rows[1]?.sizeBand, "12");
});

test("a cited page supplies the source URL when the company row has none", () => {
  const rows = selectHunterRows({
    citations: ["https://cited.example/about"],
    companies: [draft({ domain: "cited.example", org: "Cited Co", sourceUrl: "" })],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.sourceUrl, "https://cited.example/about");
});

test("verifyHunterDrafts keeps only text that is on the page", () => {
  const [card] = verifyHunterDrafts([draft({ buyer: { ...draft().buyer, email: "guessed@acmealpine.example", title: "Invented Title" } })], { [url]: page }, {
    regionId: "europe",
    today: "2026-11-18",
  });
  assert.ok(card);
  assert.equal(card.city, "Elsewhere");
  assert.equal(card.place, "Berlin, Germany");
  assert.equal(card.buyerName, "Laura Starchuk");
  assert.equal(card.buyerTitle, "");
  assert.equal(card.email, "");
  assert.deepEqual(
    card.profileHits.map((hit) => hit.id),
    ["distributed", "leadership"],
  );
  assert.equal("partnerFlag" in card, false);
  const other = "https://otherco.example/about";
  const [own] = verifyHunterDrafts(
    [draft()],
    {
      [url]: page.replace("outdoor apparel", "wool coats"),
      [other]: "Other Co builds outdoor apparel and runs adventure trips.",
    },
    { regionId: "europe", today: "2026-11-18" },
  );
  assert.ok(own);
  assert.equal("partnerFlag" in (own ?? {}), false);
  assert.equal(card.signals.length, 1);
  assert.equal(card.hunterBreak.travel, 3);
  assert.equal(card.hunterBreak.profile, 14);
  assert.equal(card.hunterBreak.access, 15);
  assert.ok(card.hunterScore > 0);
});

test("geography scores a company and never drops it", () => {
  const calgaryPage = "Northwind Energy is in Calgary, Alberta. northwind.example.";
  const seattlePage = "Harbor Software is in Seattle, WA. harbor.example.";
  const halifaxPage = "Atlantic Mills is in Halifax, NS. atlantic.example.";
  const blankPage = "Prairie Tools builds equipment. prairie.example.";
  const buyer = { name: "", title: "", email: "", emailSource: "" };
  const row = (org: string, domain: string, place: string, source: string) =>
    draft({
      org,
      domain,
      place,
      sourceUrl: source,
      signals: [],
      profileSignals: [],
      buyer,
    });
  const opts = { regionId: "canada", today: "2026-11-18" };
  const [alberta] = verifyHunterDrafts([row("Northwind Energy", "northwind.example", "Calgary, Alberta", "https://northwind.example/about")], { "https://northwind.example/about": calgaryPage }, opts);
  const [seattle] = verifyHunterDrafts([row("Harbor Software", "harbor.example", "Seattle, WA", "https://harbor.example/about")], { "https://harbor.example/about": seattlePage }, opts);
  const [halifax] = verifyHunterDrafts([row("Atlantic Mills", "atlantic.example", "Halifax, NS", "https://atlantic.example/about")], { "https://atlantic.example/about": halifaxPage }, opts);
  const [unprinted] = verifyHunterDrafts([row("Prairie Tools", "prairie.example", "Calgary, Alberta", "https://prairie.example/about")], { "https://prairie.example/about": blankPage }, opts);
  assert.ok(alberta && seattle && halifax && unprinted);
  assert.equal(alberta.place, "Calgary, Alberta");
  assert.equal(alberta.city, "Calgary");
  assert.equal(alberta.hunterBreak.travel, HUNTER_REGION_WEIGHTS.threeCities);
  assert.equal(seattle.place, "Seattle, WA");
  assert.equal(seattle.hunterBreak.travel, HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(halifax.place, "Halifax, NS");
  assert.equal(halifax.hunterBreak.travel, HUNTER_REGION_WEIGHTS.canada);
  assert.equal(unprinted.place, "");
  assert.equal(unprinted.city, "Elsewhere");
  assert.equal(unprinted.hunterBreak.travel, HUNTER_REGION_WEIGHTS.elsewhere);
  assert.ok(alberta.hunterBreak.travel > halifax.hunterBreak.travel);
  assert.ok(halifax.hunterBreak.travel > seattle.hunterBreak.travel);
  assert.ok(seattle.hunterBreak.travel > 0);
  assert.equal(draftDropReason(row("Harbor Software", "harbor.example", "Seattle, WA", "https://harbor.example/about"), seattlePage, "canada", "ok"), null);
  assert.equal(draftDropReason(row("Harbor Software", "harbor.example", "Seattle, WA", "https://harbor.example/about"), "", "canada", "blocked"), "blocked");
  const apollo = draft({ apolloBacked: true, place: "Calgary, Alberta", industry: "information technology & services", sizeBand: "120" });
  assert.equal(apolloFactsEnough(apollo), true);
  assert.equal(draftDropReason(apollo, "", "canada", "fetch-failed"), null);
  const [kept] = verifyHunterDrafts([apollo], {}, { regionId: "canada", today: "2026-11-25" });
  assert.ok(kept);
  assert.equal(kept?.org, "Acme Alpine");
  assert.equal(kept?.buyerName, "");
  const scored = scoreHunter({
    hitIds: ["offsite"],
    buyerName: "Ada North",
    email: "ada@keep.example",
    emailSource: "Apollo",
    sourceUrl: "https://keep.example",
    signals: [],
    today: "2026-11-25",
    regionId: "canada",
    place: "Calgary, Alberta",
  });
  assert.ok(scored.access >= 22);
  assert.ok(scored.total > 20);
  assert.equal(scored.profile > 0, true);
  assert.equal(regionWeightForPlace("Seattle, WA", "canada"), HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(regionWeightForPlace("Halifax, NS", "us"), HUNTER_REGION_WEIGHTS.canada);
  assert.equal(regionWeightForPlace("", "canada"), HUNTER_REGION_WEIGHTS.elsewhere);
});

test("a United States company is scored, not dropped", () => {
  const denver = "Range Co is in Denver, United States. We are a distributed team.";
  const source = "https://range.example/about";
  const cards = verifyHunterDrafts(
    [
      draft({
        domain: "range.example",
        org: "Range Co",
        place: "Denver, United States",
        sizeBand: "12",
        sourceUrl: source,
        signals: [],
        profileSignals: [{ id: "distributed", sourceUrl: source }],
        buyer: { name: "", title: "", email: "", emailSource: "" },
      }),
    ],
    { [source]: denver },
    { regionId: "us", today: "2026-11-18" },
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.hunterBreak.travel, HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(cards[0]?.sizeBand, "unknown");
});

test("hunter access uses the scout access rules", () => {
  const input = {
    buyerName: "Laura Starchuk",
    email: "laura@acmealpine.example",
    emailSource: url,
    sourceUrl: url,
  };
  const scout = scoreCompany({
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    ...input,
    signals: [],
    today: "2026-11-18",
  }).access;
  assert.equal(hunterAccessPoints(input), scout);
  assert.equal(hunterAccessPoints({ ...input, buyerName: "People team" }) < scout, true);
});

test("travel points stay above zero", () => {
  assert.equal(travelPoints("canada"), 10);
  assert.equal(travelPoints("us"), 8);
  assert.equal(travelPoints("europe"), 3);
  assert.equal(travelPoints("anywhere"), 2);
  assert.ok(travelPoints("missing") >= 1);
  const score = scoreHunter({
    hitIds: [],
    buyerName: "",
    email: "",
    emailSource: "",
    sourceUrl: "",
    signals: [],
    today: "2026-11-18",
    regionId: "anywhere",
  });
  assert.equal(score.travel, 2);
  assert.equal(score.total, score.profile + score.access + score.timing + score.travel);
});

test("a known domain is updated and a new domain is filed once", () => {
  const calgaryPage = page.replace("Berlin, Germany", "Calgary, Canada");
  const [card] = verifyHunterDrafts([draft({ place: "Calgary, Canada" })], { [url]: calgaryPage }, { regionId: "canada", today: "2026-11-18" });
  assert.ok(card);
  const first = fileHunterCards([company()], [card], { today: "2026-11-18" });
  assert.equal(first.companies.length, 1);
  assert.equal(first.updated, 1);
  assert.equal(first.filed, 0);
  assert.equal(first.companies[0]?.why, "Scout card. Leave this sentence.");
  assert.equal(first.companies[0]?.buyerName, "Keep Me");
  assert.equal(first.companies[0]?.draftBody, "Keep body");
  assert.equal(first.companies[0]?.source, undefined);
  assert.equal(first.companies[0]?.scoutBatch, "2026-11-01");
  assert.ok((first.companies[0]?.signals?.length ?? 0) >= 1);
  assert.equal("partnerFlag" in (first.companies[0] ?? {}), false);

  const second = fileHunterCards([], [acceptBuyer(card)], { today: "2026-11-18" });
  assert.equal(second.filed, 1);
  assert.equal(second.companies.length, 1);
  assert.equal(second.companies[0]?.source, "hunter");
  assert.ok((second.companies[0]?.hunterScore ?? 0) > 0);
  assert.equal(second.companies[0]?.lineage?.method, "xai-web-search");
  assert.equal(second.companies[0]?.review, "unreviewed");
  assert.equal("partnerFlag" in (second.companies[0] ?? {}), false);
  assert.equal(second.companies[0]?.status, "watch");
  assert.equal(second.companies[0]?.draftBody, "");
  assert.equal(second.companies[0]?.draftSubject, "");
  const again = fileHunterCards(second.companies, [card], { today: "2026-11-18" });
  assert.equal(again.companies.length, 1);
  assert.equal(again.filed, 0);
  assert.equal(again.updated, 1);
  assert.equal(second.contactReady, 1);
  assert.equal(second.companies[0]?.enrichment, "enriched");
  assert.equal(second.companies[0]?.cocoDraft, "pending");
  assert.equal(again.contactReady, 0);
  assert.equal(again.companies[0]?.cocoDraft, "pending");
});

test("Hunter dedupe is the live book, so a removed company can be filed again", () => {
  const calgaryPage = page.replace("Berlin, Germany", "Calgary, Canada");
  const [card] = verifyHunterDrafts([draft({ place: "Calgary, Canada" })], { [url]: calgaryPage }, { regionId: "canada", today: "2026-11-18" });
  assert.ok(card);
  const filed = fileHunterCards([], [acceptBuyer(card)], { today: "2026-11-18" });
  assert.equal(filed.filed, 1);
  assert.equal(isDuplicateCard(filed.companies, card.domain, card.email), true);
  const checked = filed.companies.map((company) => ({ ...company, cocoDraft: "checked" as const }));
  const updated = fileHunterCards(checked, [acceptBuyer(card)], { today: "2026-11-18" });
  assert.equal(updated.filed, 0);
  assert.equal(updated.companies[0]?.cocoDraft, "checked");
  const again = fileHunterCards([], [acceptBuyer(card)], { today: "2026-11-18" });
  assert.equal(again.filed, 1);
  assert.equal(again.companies[0]?.cocoDraft, "pending");
  const held = fileHunterCards([], [acceptBuyer(card)], {
    today: "2026-11-18",
    dnc: [makeDncEntry({ domain: card.domain, reason: "dont-contact", today: "2026-11-18" })],
  });
  assert.equal(held.filed, 0);
  assert.equal(held.drops["do-not-contact"], 1);
});

test("a blank name and title on a known card are filled from the verified page", () => {
  const [card] = verifyHunterDrafts([draft()], { [url]: page }, { regionId: "europe", today: "2026-11-18" });
  assert.ok(card);
  const blank = company({ buyerName: "", buyerTitle: "", email: "" });
  const filed = fileHunterCards([blank], [acceptBuyer(card)], { today: "2026-11-18" });
  assert.equal(filed.updated, 1);
  assert.equal(filed.companies[0]?.buyerName, "Laura Starchuk");
  assert.equal(filed.companies[0]?.buyerTitle, "Head of People");
  assert.equal(filed.companies[0]?.email, "laura@acmealpine.example");
  assert.equal(filed.companies[0]?.why, "Scout card. Leave this sentence.");
});

test("the batch cursor walks Canada first, then the United States, at 80/20", () => {
  assert.deepEqual(HUNTER_REGION_SPLIT, { canada: 80, us: 20 });
  const cycle = searchRegionCycle();
  assert.deepEqual(cycle, ["canada", "canada", "canada", "canada", "us"]);
  assert.equal(cycle.filter((id) => id === "canada").length, 4);
  assert.equal(cycle.filter((id) => id === "us").length, 1);
  assert.equal(cycle.some((id) => id !== "canada" && id !== "us"), false);
  const slots = hunterSlots();
  assert.equal(slots.length, (HUNTER_SIGNALS.length + 1) * cycle.length);
  assert.equal(slots.some((slot) => slot.regionId === "europe" || slot.regionId === "latin-america" || slot.regionId === "anywhere"), false);
  assert.equal(slots.filter((slot) => slot.source === "public-linkedin" && slot.regionId === "canada").length, 4);
  assert.equal(slotAt(0).slot.signalId, HUNTER_SIGNALS[0]?.id);
  assert.equal(slotAt(0).slot.regionId, "canada");
  assert.equal(advanceCursor(slots.length - 1), 0);
  const canada = slots.filter((slot) => slot.regionId === "canada").length;
  const us = slots.filter((slot) => slot.regionId === "us").length;
  assert.equal(canada + us, slots.length);
  assert.equal(canada / slots.length, 0.8);
});

test("a campaign lineage query carries a brief tag, and an old card without one still parses", () => {
  assert.deepEqual(DEFAULT_BRIEF_DERIVATION, { queues: {}, places: {}, signals: {}, campaigns: {} });
  const cities = lineageQueryForCampaign({ segmentId: "energy", queue: "cities", place: "Calgary, Alberta, Canada", signalIds: ["purpose"] });
  assert.equal(cities, "campaign:energy|queue:cities");
  const fromSearch = lineageQueryForCampaign({
    segmentId: "energy",
    queue: "us",
    startedFrom: "q1-fintech",
    signalIds: ["purpose"],
    place: "Calgary, Alberta, Canada",
  });
  assert.equal(fromSearch, "campaign:energy|queue:us|brief:q1-fintech");
  assert.equal(briefSegmentFromQuery(fromSearch), "q1-fintech");
  assert.equal(
    lineageQueryForCard("campaign:energy|queue:us", { place: "Calgary, Alberta, Canada", profileHits: [{ id: "purpose" }] }, "q1-fintech"),
    fromSearch,
  );
  assert.equal(
    deriveBriefSegment(
      { queue: "canada", signalIds: ["custom-signal"], campaignSegmentId: "energy" },
      { queues: {}, places: {}, signals: { "custom-signal": "q1-fintech" }, campaigns: {} },
    ),
    "q1-fintech",
  );
  assert.equal(deriveBriefSegment({ startedFrom: "not_a_brief", queue: "cities", place: "Calgary", signalIds: ["purpose"], campaignSegmentId: "tech" }), null);
  assert.equal(deriveBriefSegment({ startedFrom: "q1-fintech", queue: "cities", signalIds: ["purpose"], campaignSegmentId: "tech" }), "q1-fintech");
  assert.equal(
    lineageQueryForCampaign({ segmentId: "energy", queue: "us", startedFrom: "Q1 Fintech", place: "Seattle, WA", signalIds: ["leadership"] }),
    "campaign:energy|queue:us",
  );
  assert.doesNotThrow(() => {
    briefSegmentFromQuery("campaign:tech|brief:@@@");
    deriveBriefSegment({ startedFrom: "@@@", queue: "nope" });
    lineageQueryForCard("campaign:energy|queue:us|brief:@@@", { place: "Seattle, WA" });
  });
  assert.equal(deriveBriefSegment({ queue: "canada", place: "Edmonton, Alberta, Canada", signalIds: ["purpose"], campaignSegmentId: "tech" }), null);
  assert.equal(deriveBriefSegment({ queue: "us", city: "Red Deer", signalIds: ["distributed"] }), null);
  assert.equal(
    deriveBriefSegment({ queue: "canada", place: "Toronto, Ontario, Canada", signalIds: ["leadership", "funding", "outdoor"], campaignSegmentId: "tech" }),
    null,
  );
  assert.equal(deriveBriefSegment({ queue: "canada", place: "Toronto, Ontario, Canada", signalIds: ["outdoor", "funding"] }), null);
  assert.equal(deriveBriefSegment({ queue: "canada", place: "Seattle, WA", signalIds: ["big-tech", "purpose"], campaignSegmentId: "energy" }), null);
  assert.equal(deriveBriefSegment({ queue: "us", place: "Seattle, WA", signalIds: ["distributed"], campaignSegmentId: "healthcare" }), null);
  assert.equal(deriveBriefSegment({ queue: "canada", place: "Halifax, NS", signalIds: ["big-tech", "offsite"], campaignSegmentId: "tech" }), null);
  assert.equal(deriveBriefSegment({ queue: "us", place: "Seattle, WA", signalIds: ["leadership"], campaignSegmentId: "energy" }), null);
  assert.equal(lineageQueryForCampaign({ segmentId: "energy", queue: "us", place: "Seattle, WA" }), "campaign:energy|queue:us");

  const oldEnergy = "campaign:energy|queue:canada";
  const oldBare = "campaign:healthcare";
  const tagged = "campaign:tech|queue:us|brief:distributed";
  const briefInMiddle = "campaign:professional|brief:purpose|queue:canada";
  assert.equal(segmentIdFromQuery(oldEnergy), "energy");
  assert.equal(queueFromQuery(oldEnergy), "canada");
  assert.equal(briefSegmentFromQuery(oldEnergy), null);
  assert.equal(segmentIdFromQuery(oldBare), "healthcare");
  assert.equal(queueFromQuery(oldBare), "");
  assert.equal(briefSegmentFromQuery(oldBare), null);
  assert.equal(segmentIdFromQuery("campaign:energy|city:calgary"), "energy");
  assert.equal(briefSegmentFromQuery("campaign:energy|city:calgary"), null);
  assert.equal(segmentIdFromQuery(tagged), "tech");
  assert.equal(queueFromQuery(tagged), "us");
  assert.equal(briefSegmentFromQuery(tagged), "distributed");
  assert.equal(segmentIdFromQuery(briefInMiddle), "professional");
  assert.equal(queueFromQuery(briefInMiddle), "canada");
  assert.equal(briefSegmentFromQuery(briefInMiddle), "purpose");
  assert.equal(briefSegmentFromQuery("campaign:tech|queue:canada|brief:funding"), "funding");
  assert.equal(briefSegmentFromQuery("campaign:tech|queue:canada|brief:Not_Valid"), null);
  assert.equal(briefSegmentFromQuery("campaign:tech|queue:canada|brief:bad_id"), null);
  assert.equal(briefSegmentFromQuery("campaign:tech|queue:canada|brief:-fintech"), null);
  assert.equal(briefSegmentFromQuery("campaign:tech|queue:canada|brief:fintech-"), null);
  assert.equal(briefSegmentFromQuery(`campaign:tech|queue:us|brief:${"a".repeat(41)}`), null);
  assert.equal(briefSegmentFromQuery(`campaign:tech|queue:us|brief:${"b".repeat(40)}`), "b".repeat(40));
  assert.equal(slotFromQuery(oldEnergy), slotFromQuery(`${oldEnergy}|brief:tech`));
  const slotSearch = "purpose|canada|a public B Corp, sustainability, or purpose statement";
  assert.equal(lineageQueryForCard(slotSearch, { place: "Calgary", profileHits: [{ id: "purpose" }] }), slotSearch);

  const calgary = lineageQueryForCard("campaign:tech|queue:canada|brief:tech", {
    place: "Calgary, Alberta, Canada",
    city: "Calgary",
    profileHits: [{ id: "purpose" }, { id: "outdoor" }],
  });
  assert.equal(calgary, "campaign:tech|queue:canada");
  const purpose = lineageQueryForCard("campaign:tech|queue:canada", {
    place: "Toronto, Ontario, Canada",
    city: "Elsewhere",
    profileHits: [{ id: "offsite" }, { id: "purpose" }],
  });
  assert.equal(purpose, "campaign:tech|queue:canada");
  const tech = lineageQueryForCard("campaign:tech|queue:us", { place: "Seattle, WA", city: "Elsewhere", profileHits: [{ id: "big-tech" }] });
  assert.equal(tech, "campaign:tech|queue:us");
});

test("a card with no segment and a card with an unknown segment are filed, counted, and predrafted", () => {
  const today = "2026-11-24";
  const specs = [
    { domain: "none.example", email: "ada@none.example", org: "None Co", query: "scout|canada" },
    {
      domain: "fintech.example",
      email: "ada@fintech.example",
      org: "Fintech Co",
      query: lineageQueryForCampaign({
        segmentId: "energy",
        queue: "us",
        startedFrom: "q1-fintech",
        place: "Calgary, Alberta, Canada",
        signalIds: ["purpose"],
      }),
    },
    { domain: "bad.example", email: "ada@bad.example", org: "Bad Co", query: "campaign:energy|queue:canada|brief:Not_Valid" },
  ];
  const cards = specs.map((spec) => {
    const source = `https://${spec.domain}/about`;
    const text = `
${spec.org} builds outdoor apparel in Calgary, Canada.
We run a distributed team and publish a leadership development programme.
Our people lead is Laura Starchuk, Head of People.
Write to ${spec.email}.
Employees: 80. Noted on 2026-11-01: hiring a guide.
`;
    const [card] = verifyHunterDrafts(
      [
        draft({
          domain: spec.domain,
          org: spec.org,
          place: "Calgary, Canada",
          industry: "apparel",
          sizeBand: "80",
          sourceUrl: source,
          signals: [{ kind: "hiring", date: "2026-11-01", sourceUrl: source, note: "hiring a guide" }],
          profileSignals: [
            { id: "distributed", sourceUrl: source },
            { id: "leadership", sourceUrl: source },
          ],
          buyer: { name: "Laura Starchuk", title: "Head of People", email: spec.email, emailSource: source },
        }),
      ],
      { [source]: text },
      { regionId: "canada", today },
    );
    assert.ok(card);
    return acceptBuyer({ ...card, query: spec.query });
  });
  const filed = fileHunterCards([], cards, { today, floor: 0 });
  assert.equal(filed.filed, 3);
  assert.equal(filed.drops["outOfRegion"], undefined);
  assert.equal(Object.keys(filed.drops).length, 0);
  for (const company of filed.companies) {
    assert.equal(company.cocoDraft, "pending");
    assert.equal(leadOnDesk(company), true);
  }
  const none = filed.companies.find((company) => company.org === "None Co");
  const fintech = filed.companies.find((company) => company.org === "Fintech Co");
  const invalid = filed.companies.find((company) => company.org === "Bad Co");
  assert.equal(none?.lineage?.query, "scout|canada");
  assert.equal(fintech?.lineage?.query, "campaign:energy|queue:us|brief:q1-fintech");
  assert.equal(invalid?.lineage?.query, "campaign:energy|queue:canada|brief:Not_Valid");
  const ranges = edmontonWeekRanges(today);
  const week = tallyOutcomeCards(filed.companies, ranges.weekToDate.start, ranges.weekToDate.end);
  assert.equal(week.counts.cardsFiled, 3);
  assert.equal(week.cards.find((card) => card.org === "None Co")?.briefSegment, "ab-drive");
  assert.equal(week.cards.find((card) => card.org === "None Co")?.segment, "unassigned");
  assert.equal(week.cards.find((card) => card.org === "Fintech Co")?.briefSegment, "q1-fintech");
  assert.equal(week.cards.find((card) => card.org === "Bad Co")?.briefSegment, "ab-drive");
  assert.equal(week.byBriefSegment.find((row) => row.id === "q1-fintech")?.cardsFiled, 1);
  assert.equal(week.byBriefSegment.find((row) => row.id === "ab-drive")?.cardsFiled, 2);
  assert.deepEqual(week.byBriefSegment.map((row) => row.id).sort(), ["ab-drive", "q1-fintech"]);
  const previousWrite = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
  try {
    const predraft = selectPredraftCompanies(filed.companies, new Map(), [], today);
    assert.deepEqual(predraft.map((company) => company.org).sort(), ["Bad Co", "Fintech Co", "None Co"]);
  } finally {
    if (previousWrite == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previousWrite;
  }
});

test("brief config is read from redis, and a missing or bad map still files and predrafts", async () => {
  const today = "2026-11-24";
  const source = "https://brief-config.example/about";
  const text = `
Brief Config builds outdoor apparel in Calgary, Canada.
We run a distributed team and publish a leadership development programme.
Our people lead is Laura Starchuk, Head of People.
Write to ada@brief-config.example.
Employees: 80. Noted on 2026-11-01: hiring a guide.
`;
  const [verified] = verifyHunterDrafts(
    [
      draft({
        domain: "brief-config.example",
        org: "Brief Config",
        place: "Calgary, Canada",
        industry: "apparel",
        sizeBand: "80",
        sourceUrl: source,
        signals: [{ kind: "hiring", date: "2026-11-01", sourceUrl: source, note: "hiring a guide" }],
        profileSignals: [
          { id: "distributed", sourceUrl: source },
          { id: "leadership", sourceUrl: source },
        ],
        buyer: { name: "Laura Starchuk", title: "Head of People", email: "ada@brief-config.example", emailSource: source },
      }),
    ],
    { [source]: text },
    { regionId: "canada", today },
  );
  assert.ok(verified);
  const asked: string[] = [];
  const reader = (value: unknown, fail = false) => ({
    async get<T>(key: string): Promise<T | null> {
      asked.push(key);
      if (fail) throw new Error("redis down");
      return value as T | null;
    },
  });
  assert.deepEqual(await loadBriefDerivation(null), DEFAULT_BRIEF_DERIVATION);
  assert.deepEqual(await loadBriefDerivation(reader(null, true)), DEFAULT_BRIEF_DERIVATION);
  assert.doesNotThrow(() => {
    parseBriefDerivation("{{{");
    parseBriefDerivation(4);
    parseBriefDerivation([]);
    parseBriefDerivation({ queues: "nope", places: null, signals: [], campaigns: 1 });
  });
  assert.deepEqual(parseBriefDerivation("{{{"), DEFAULT_BRIEF_DERIVATION);
  assert.deepEqual(parseBriefDerivation({ queues: "nope" }), DEFAULT_BRIEF_DERIVATION);
  const stored = {
    queues: { cities: "q1-fintech", canada: "NOT VALID" },
    places: { calgary: "q1-fintech" },
    signals: { purpose: "q1-fintech" },
    campaigns: { energy: "q1-fintech" },
  };
  const present = await loadBriefDerivation(reader(JSON.stringify(stored)));
  assert.equal(present.queues.cities, "q1-fintech");
  assert.equal(present.queues.canada, undefined);
  assert.equal(present.places.calgary, "q1-fintech");
  assert.equal(present.signals.purpose, "q1-fintech");
  assert.equal(present.campaigns.energy, "q1-fintech");
  assert.equal(asked.every((key) => key === HUNTER_BRIEF_DERIVATION_KEY), true);

  const cases = [
    { name: "missing", value: null as unknown, brief: null as string | null },
    { name: "malformed", value: "{{{", brief: null },
    { name: "present", value: stored, brief: "q1-fintech" },
  ];
  const previousWrite = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
  try {
    for (const spec of cases) {
      const map = await loadBriefDerivation(reader(spec.value));
      const query = lineageQueryForCampaign(
        { segmentId: "energy", queue: "cities", place: "Calgary, Alberta, Canada", signalIds: ["purpose"] },
        map,
      );
      assert.equal(query, spec.brief ? `campaign:energy|queue:cities|brief:${spec.brief}` : "campaign:energy|queue:cities");
      const domain = `brief-${spec.name}.example`;
      const filed = fileHunterCards(
        [],
        [acceptBuyer({ ...verified, domain, org: spec.name, email: `ada@${domain}`, emailSource: source, query })],
        { today, floor: 0 },
      );
      assert.equal(filed.filed, 1, spec.name);
      assert.equal(filed.companies[0]?.cocoDraft, "pending");
      assert.equal(leadOnDesk(filed.companies[0]!), true);
      const week = tallyOutcomeCards(filed.companies, edmontonWeekRanges(today).weekToDate.start, edmontonWeekRanges(today).weekToDate.end);
      const expectedBrief = spec.brief ?? "ab-drive";
      assert.equal(week.cards[0]?.briefSegment, expectedBrief);
      assert.equal(week.byBriefSegment.find((row) => row.id === expectedBrief)?.cardsFiled, 1);
      assert.equal(week.byBriefSegment.some((row) => row.id !== expectedBrief), false);
      const predraft = selectPredraftCompanies(filed.companies, new Map(), [], today);
      assert.deepEqual(predraft.map((company) => company.org), [spec.name]);
    }
  } finally {
    if (previousWrite == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previousWrite;
  }
});

test("the bots line names new cards and the contact-ready ceiling separately", () => {
  assert.equal(hunterBotsTodayLine(3, 12, 48), "New cards today: 3. Contact-ready: 12 of 48.");
  assert.equal(hunterBotsTodayLine(0, 48, 48), "New cards today: 0. Contact-ready: 48 of 48.");
});

test("the daily stop is the contact-ready ceiling, and calls do not stop the day", () => {
  const state = freshHunterState();
  const today = "2026-11-18";
  assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
  assert.equal(state.paused, false);
  assert.equal(hunterMayCall(state, today), true);
  assert.equal(hunterMayCall({ ...state, paused: true }, today), false);
  assert.equal(
    hunterMayCall({ ...state, filedOn: today, filedToday: HUNTER_DAILY_CARD_TARGET, callsToday: 3, callsOn: today }, today),
    false,
  );
  assert.equal(hunterStop({ ...state, filedOn: today, filedToday: 48 }, today), "cards");
  assert.equal(hunterMayCall({ ...state, callsOn: today, callsToday: 200, filedOn: today, filedToday: 10 }, today), true);
  assert.equal(hunterStop({ ...state, callsOn: today, callsToday: 200, filedOn: today, filedToday: 10 }, today), null);
  assert.equal(hunterMayCall({ ...state, callsOn: "2026-11-17", callsToday: 200, filedOn: "2026-11-17", filedToday: 48 }, today), true);
});

test("calls are counted, and a high call count does not file a capacity problem", () => {
  const today = "2026-11-18";
  const state = freshHunterState();
  const short = applyHunterWork(
    { ...state, filedOn: today, filedToday: 10, callsOn: today, callsToday: 70 },
    today,
    { calls: 3, contactReady: 0 },
  );
  assert.equal(short.callsToday, 73);
  assert.equal(short.filedToday, 10);
  assert.equal("capacity" in short, false);
  assert.equal(hunterMayCall(short, today), true);

  const filled = applyHunterWork(
    { ...state, filedOn: today, filedToday: 47, callsOn: today, callsToday: 70 },
    today,
    { calls: 1, contactReady: 1 },
  );
  assert.equal(filled.filedToday, 48);
  assert.equal(hunterStop(filled, today), "cards");
  assert.equal(hunterMayCall(filled, today), false);
});

test("only an Enriched card with a sourced fact, a name, a title, and an email is contact-ready", () => {
  const contact = {
    buyerName: "Laura Starchuk",
    buyerTitle: "Head of People",
    email: "laura@acmealpine.example",
    emailSource: url,
  };
  assert.equal(hasBuyerContact(contact), true);
  assert.equal(hasBuyerContact({ ...contact, buyerName: "People team" }), false);
  assert.equal(hasBuyerContact({ ...contact, buyerName: "Laura" }), false);
  assert.equal(hasBuyerContact({ ...contact, buyerTitle: "" }), false);
  assert.equal(hasBuyerContact({ ...contact, email: "" }), false);

  const base = company({ ...contact, profileHits: [{ id: "distributed", label: "Distributed", sourceUrl: url }] });
  const enriched = assignEnrichment(base, "2026-11-18");
  assert.equal(enriched.enrichment, "enriched");
  assert.equal(isContactReady(enriched), true);

  const quiet = assignEnrichment(company({ ...contact, profileHits: [], signals: [], whySources: [] }), "2026-11-18");
  assert.equal(quiet.enrichment, "no-signal");
  assert.equal(quiet.enrichmentOn, "2026-11-18");
  assert.equal(isContactReady(quiet), false);

  const research = assignEnrichment(company({ ...contact, email: "" }), "2026-11-18");
  assert.equal(research.enrichment, "not-enriched");
  assert.equal(isContactReady(research), false);
  assert.equal(isContactReady({ ...enriched, enrichment: "not-enriched" }), false);
  assert.equal(isContactReady({ ...enriched, profileHits: [], signals: [], whySources: [] }), false);
});

test("the daily 48 counts contact-ready cards and leaves out a row with no named person", () => {
  const today = "2026-11-18";
  const shells = Array.from({ length: 48 }, (_, index) =>
    company({
      id: `C-shell-${index}`,
      org: `Shell ${index}`,
      domain: `shell-${index}.example`,
      filedOn: today,
      buyerName: "",
      buyerTitle: "",
      email: "",
      emailSource: "",
    }),
  );
  assert.equal(contactReadyFiledToday(shells, today), 0);
  assert.equal(dailyFileRoom(contactReadyFiledToday(shells, today)), 48);
  const named = assignEnrichment(
    company({
      buyerName: "Laura Starchuk",
      buyerTitle: "Head of People",
      email: "laura@acmealpine.example",
      emailSource: url,
      filedOn: today,
      profileHits: [{ id: "distributed", label: "Distributed", sourceUrl: url }],
    }),
    today,
  );
  assert.equal(isContactReady(named), true);
  assert.equal(contactReadyFiledToday([...shells, named], today), 1);
  assert.equal(contactReadyFiledToday([{ ...named, filedOn: "2026-11-17" }], today), 0);
  const unnamed = assignEnrichment(company({ ...named, buyerName: "", email: "", filedOn: today }), today);
  assert.equal(contactReadyFiledToday([unnamed], today), 0);
});

test("card source distinguishes hunter, scout, and hand", () => {
  assert.equal(cardSource({ source: "hunter", scoutBatch: "2026-11-18" }), "hunter");
  assert.equal(cardSource({ scoutBatch: "2026-11-18" }), "scout");
  assert.equal(cardSource({ scoutBatch: "seed-2026-09" }), "hand");
  assert.equal(cardSource({}), "hand");
});

test("the hunter prompt is driven by the profile and does not name a data vendor", () => {
  const prompt = hunterPrompt(slotAt(0).slot, ["kept.example"]);
  assert.match(prompt, new RegExp(HUNTER_SIGNALS[0]?.search ?? "missing"));
  assert.match(prompt, /kept\.example/);
  assert.match(prompt, /headquartered in Canada/);
  assert.match(prompt, /Canada and the United States only/);
  assert.equal(/Europe and Mexico stay/i.test(prompt), false);
  assert.equal(/apollo|clay|geolab/i.test(prompt), false);
  const usPrompt = hunterPrompt({ ...slotAt(0).slot, regionId: "us", regionLabel: "United States" }, []);
  assert.match(usPrompt, /headquartered in the United States/);
});

test("the hunter module has no send path", () => {
  const source = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  assert.equal(/sendMail|mailto:|resend|clay/i.test(source), false);
  assert.equal(/api_key=|APOLLO_API_KEY\s*[:=]\s*["'][^"']+["']/i.test(source), false);
});

test("region weights are a soft monthly priority, and Europe matches Mexico", () => {
  assert.equal(HUNTER_STRATEGY_REVIEW.fixed, false);
  assert.equal(HUNTER_STRATEGY_REVIEW.cadence, "monthly");
  assert.equal(HUNTER_REGION_WEIGHTS.europe, HUNTER_REGION_WEIGHTS.mexico);
  assert.equal(regionWeightForPlace("Calgary, Alberta", "canada"), HUNTER_REGION_WEIGHTS.threeCities);
  assert.equal(regionWeightForPlace("Edmonton, Alberta", "canada"), 10);
  assert.equal(regionWeightForPlace("Red Deer, Alberta", "canada"), 10);
  assert.equal(regionWeightForPlace("Lethbridge, Alberta", "canada"), HUNTER_REGION_WEIGHTS.alberta);
  assert.equal(regionWeightForPlace("Toronto, Canada", "canada"), HUNTER_REGION_WEIGHTS.canada);
  assert.equal(regionWeightForPlace("Vancouver, Canada", "canada"), HUNTER_REGION_WEIGHTS.canada);
  assert.equal(regionWeightForPlace("San Francisco, California, United States", "us"), HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(regionWeightForPlace("Seattle, Washington, United States", "us"), HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(regionWeightForPlace("Washington, DC, United States", "us"), HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(regionWeightForPlace("Albuquerque, New Mexico, United States", "us"), HUNTER_REGION_WEIGHTS.unitedStates);
  assert.equal(regionWeightForPlace("Berlin, Germany", "europe"), HUNTER_REGION_WEIGHTS.europe);
  assert.equal(regionWeightForPlace("Mexico City, Mexico", "latin-america"), HUNTER_REGION_WEIGHTS.mexico);
  assert.equal(HUNTER_REGION_WEIGHTS.threeCities, 10);
  assert.equal(HUNTER_REGION_WEIGHTS.alberta, 9);
  assert.equal(HUNTER_REGION_WEIGHTS.canada, 7);
  assert.equal(HUNTER_REGION_WEIGHTS.unitedStates, 6);
  assert.ok(HUNTER_REGION_WEIGHTS.threeCities > HUNTER_REGION_WEIGHTS.alberta);
  assert.ok(HUNTER_REGION_WEIGHTS.alberta > HUNTER_REGION_WEIGHTS.canada);
  assert.ok(HUNTER_REGION_WEIGHTS.canada > HUNTER_REGION_WEIGHTS.unitedStates);
  assert.ok(HUNTER_REGION_WEIGHTS.unitedStates > HUNTER_REGION_WEIGHTS.europe);
});

test("a company outside Canada and the United States is scored, stored, and held", () => {
  const mexico = "Casa Norte is in Mexico City, Mexico. casa.example. We are a software company.";
  const source = "https://casa.example/about";
  const cards = verifyHunterDrafts(
    [
      draft({
        domain: "casa.example",
        org: "Casa Norte",
        place: "Mexico City, Mexico",
        sourceUrl: source,
        signals: [],
        profileSignals: [{ id: "big-tech", sourceUrl: source }],
        buyer: { name: "", title: "", email: "", emailSource: "" },
      }),
    ],
    { [source]: mexico },
    { regionId: "latin-america", today: "2026-11-18" },
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.hunterBreak.travel, HUNTER_REGION_WEIGHTS.mexico);
  assert.deepEqual(cards[0]?.profileHits.map((hit) => hit.id), ["big-tech"]);
  const held = fileHunterCards([], cards, { today: "2026-11-18", floor: 0 });
  assert.equal(held.filed, 1);
  assert.equal(held.companies.length, 1);
  assert.equal(held.companies[0]?.holdReason, "country-unconfirmed");
  assert.equal(held.drops.outOfRegion, undefined);
  const keep = company({ id: "keep", org: "Keep Co", domain: "keep.example", place: "Calgary, Canada", city: "Calgary" });
  const untouched = fileHunterCards([keep], cards, { today: "2026-11-18", floor: 0 });
  assert.equal(untouched.companies.length, 2);
  assert.equal(untouched.companies.find((item) => item.id === "keep"), keep);
  assert.equal(keep.org, "Keep Co");
  assert.equal(untouched.companies.find((item) => item.domain === "casa.example")?.holdReason, "country-unconfirmed");
  assert.equal(untouched.drops.outOfRegion, undefined);
});

test("an affordability signal counts only when the phrase is on the page", () => {
  const source = "https://soft.example/about";
  const base = {
    domain: "soft.example",
    org: "Soft Co",
    place: "Calgary, Canada",
    sourceUrl: source,
    signals: [],
    profileSignals: [{ id: "big-tech", sourceUrl: source }],
    buyer: { name: "", title: "", email: "", emailSource: "" },
  };
  const [missed] = verifyHunterDrafts([draft(base)], { [source]: "Soft Co in Calgary, Canada. soft.example." }, { regionId: "canada", today: "2026-11-18" });
  assert.equal(missed?.profileHits.length, 0);
  const [hit] = verifyHunterDrafts(
    [draft(base)],
    { [source]: "Soft Co in Calgary, Canada. soft.example. We are a software company." },
    { regionId: "canada", today: "2026-11-18" },
  );
  assert.deepEqual(hit?.profileHits.map((item) => item.id), ["big-tech"]);
  assert.deepEqual(
    HUNTER_AFFORDABILITY_SIGNAL_IDS.map((id) => HUNTER_SIGNALS.find((signal) => signal.id === id)?.id),
    ["big-tech", "funding", "events-hiring", "travel-tieup"],
  );
});

test("a departed contact is replaced only by a successor on the same page", () => {
  const moved = `
Acme Alpine builds outdoor apparel in Berlin, Germany.
We run a distributed team.
Laura Starchuk is now at Other Co.
Alex Reid, Head of People. Write to alex@acmealpine.example.
`;
  const [kept] = verifyHunterDrafts(
    [draft({ buyer: { name: "Laura Starchuk", title: "Head of People", email: "laura@acmealpine.example", emailSource: url } })],
    { [url]: moved },
    { regionId: "europe", today: "2026-11-18" },
  );
  assert.ok(kept);
  assert.equal(kept?.buyerName, "Alex Reid");
  assert.equal(kept?.buyerTitle, "Head of People");
  assert.equal(kept?.email, "alex@acmealpine.example");
  assert.equal(kept?.email.includes("laura@"), false);

  const gone = moved.replace("Alex Reid, Head of People. Write to alex@acmealpine.example.", "The role is open.");
  const [open] = verifyHunterDrafts(
    [draft({ buyer: { name: "Laura Starchuk", title: "Head of People", email: "laura@acmealpine.example", emailSource: url } })],
    { [url]: gone },
    { regionId: "europe", today: "2026-11-18" },
  );
  assert.ok(open);
  assert.equal(open?.org, "Acme Alpine");
  assert.equal(open?.buyerName, "");
  assert.equal(open?.email, "");
});

test("public LinkedIn posts are a source, and profiles are not", () => {
  const post = "https://www.linkedin.com/posts/acme_team-offsite";
  const text = "Acme Alpine in Calgary, Canada. acmealpine.example. Our team offsite is next month. Alex Reid, Head of People. alex@acmealpine.example.";
  const cards = verifyHunterDrafts(
    [
      draft({
        place: "Calgary, Canada",
        sourceUrl: post,
        sourceKind: "public-linkedin",
        signals: [],
        profileSignals: [{ id: "offsite", sourceUrl: post }],
        buyer: { name: "Alex Reid", title: "Head of People", email: "alex@acmealpine.example", emailSource: post },
      }),
    ],
    { [post]: text },
    { regionId: "canada", today: "2026-11-18" },
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.buyerName, "Alex Reid");
  assert.equal(cards[0]?.email, "alex@acmealpine.example");
  assert.deepEqual(cards[0]?.profileHits.map((hit) => hit.id), ["offsite"]);
  const filed = fileHunterCards([], cards.map(acceptBuyer), { today: "2026-11-18", floor: 0 });
  assert.equal(filed.companies[0]?.lineage?.method, "public-linkedin-post");

  const profile = "https://www.linkedin.com/in/alex-reid";
  assert.equal(isPublicLinkedInPost(post), true);
  assert.equal(isPublicLinkedInPost(profile), false);
  assert.equal(isPublicLinkedInPost("https://www.linkedin.com/login"), false);
  const rejected = verifyHunterDrafts(
    [draft({ sourceUrl: profile, sourceKind: "public-linkedin", place: "Calgary, Canada", buyer: { name: "", title: "", email: "", emailSource: "" } })],
    { [profile]: text },
    { regionId: "canada", today: "2026-11-18" },
  );
  assert.equal(rejected.length, 0);
  assert.equal(draftDropReason(draft({ sourceUrl: profile, sourceKind: "public-linkedin" }), text, "canada"), "unverified");

  const linkedin = hunterSlots().find((slot) => slot.source === "public-linkedin");
  assert.ok(linkedin);
  const prompt = hunterPrompt(linkedin ?? slotAt(0).slot, []);
  assert.match(prompt, /\/posts\//);
  assert.match(prompt, /Do not log in/);
  assert.equal(/apollo|clay|geolab/i.test(prompt), false);
});

test("filing keeps Canada and the United States and counts a missing country", () => {
  assert.equal(companyCountry({ place: "Halifax, NS" }), "Canada");
  assert.equal(companyCountry({ place: "Seattle, WA" }), "United States");
  assert.equal(companyCountry({ place: "Vancouver, Washington" }), "United States");
  assert.equal(companyCountry({ place: "Vancouver, British Columbia" }), "Canada");
  assert.equal(companyCountry({ place: "Albuquerque, New Mexico" }), "United States");
  assert.equal(companyCountry({ place: "Berlin, Germany" }), "other");
  assert.equal(companyCountry({ place: "Mexico City, Mexico" }), "other");
  assert.equal(companyCountry({ place: "" }), "unknown");
  assert.equal(companyCountry({ city: "Calgary" }), "Canada");
  assert.equal(companyCountry({ city: "Elsewhere", place: "" }), "unknown");
  assert.equal(companyCountry({ place: "", page: "Headquartered in Austin, Texas. We build software." }), "United States");

  const buyer = { name: "", title: "", email: "", emailSource: "" };
  const source = "https://range.example/about";
  const [us] = verifyHunterDrafts(
    [draft({ domain: "range.example", org: "Range Co", place: "Denver, United States", sourceUrl: source, signals: [], profileSignals: [{ id: "big-tech", sourceUrl: source }], buyer })],
    { [source]: "Range Co is in Denver, United States. We are a software company." },
    { regionId: "us", today: "2026-11-18" },
  );
  assert.ok(us);
  const filedUs = fileHunterCards([], [us], { today: "2026-11-18", floor: 0 });
  assert.equal(filedUs.filed, 1);
  assert.equal(filedUs.drops.outOfRegion, undefined);

  const blankSource = "https://quiet.example/about";
  const [unknown] = verifyHunterDrafts(
    [draft({ domain: "quiet.example", org: "Quiet Co", place: "", sourceUrl: blankSource, signals: [], profileSignals: [{ id: "big-tech", sourceUrl: blankSource }], buyer })],
    { [blankSource]: "Quiet Co is a software company." },
    { regionId: "canada", today: "2026-11-18" },
  );
  assert.ok(unknown);
  const filedUnknown = fileHunterCards([], [unknown], { today: "2026-11-18", floor: 0 });
  assert.equal(filedUnknown.filed, 1);
  assert.equal(filedUnknown.companies[0]?.holdReason, "country-unconfirmed");
  assert.equal(filedUnknown.drops.outOfRegion, undefined);
  const [outside] = verifyHunterDrafts(
    [draft({ domain: "quiet.example", org: "Quiet Co", place: "", sourceUrl: blankSource, signals: [], profileSignals: [{ id: "big-tech", sourceUrl: blankSource }], buyer })],
    { [blankSource]: "Quiet Co is a software company." },
    { regionId: "europe", today: "2026-11-18" },
  );
  assert.ok(outside);
  const filedOutside = fileHunterCards([], [outside], { today: "2026-11-18", floor: 0 });
  assert.equal(filedOutside.filed, 1);
  assert.equal(filedOutside.companies.length, 1);
  assert.equal(filedOutside.companies[0]?.holdReason, "country-unconfirmed");
  assert.equal(filedOutside.drops.outOfRegion, undefined);

  const hqSource = "https://austin.example/about";
  const hqPage = "Austin Co is a software company. Headquartered in Austin, Texas.";
  const [fromHq] = verifyHunterDrafts(
    [draft({ domain: "austin.example", org: "Austin Co", place: "", sourceUrl: hqSource, signals: [], profileSignals: [{ id: "big-tech", sourceUrl: hqSource }], buyer })],
    { [hqSource]: hqPage },
    { regionId: "us", today: "2026-11-18" },
  );
  assert.ok(fromHq);
  assert.equal(fromHq.place, "");
  const filedHq = fileHunterCards([], [fromHq], { today: "2026-11-18", floor: 0, pages: { [hqSource]: hqPage } });
  assert.equal(filedHq.filed, 1);
  assert.equal(filedHq.companies[0]?.org, "Austin Co");
  assert.equal(filedHq.companies[0]?.place, "");
  assert.equal(filedHq.companies[0]?.holdReason, "country-unconfirmed");
});

test("a campaign run drops the previous plan note instead of stacking it", () => {
  const previous = [
    "Signed segment: Technology.",
    "The signed list has no queued companies left in canada. Hunter keeps the signed segment and does not pick a new one.",
    "The signed list has no queued companies left in canada. Hunter keeps the signed segment and does not pick a new one.",
  ].join(" ");
  const note = nextCampaignPlanNote(previous, {
    segmentLabel: "Technology",
    split: { canada: 70, us: 30 },
    lines: ["Returned 4. Already seen 0. Outside Canada and the United States 0. New 4."],
  });
  assert.equal(note.split("no queued companies left").length - 1, 0);
  assert.match(note, /^Active segment: Technology\. Split 70\/30\./);
  assert.match(note, /Returned 4\./);
  const stillThin = nextCampaignPlanNote(previous, {
    segmentLabel: "Technology",
    split: { canada: 70, us: 30 },
    lines: ["The signed list has no queued companies left in canada. Hunter keeps the signed segment and does not pick a new one."],
  });
  assert.equal(stillThin.split("no queued companies left").length - 1, 1);
});

test("another studio is skipped without being named in the prompt", () => {
  const rows = selectHunterRows({
    companies: [draft({ domain: "studio.example", org: "Geolab Studio", sourceUrl: "https://studio.example" }), draft()],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.org, "Acme Alpine");
  assert.equal(/geolab/i.test(hunterPrompt(slotAt(0).slot, [])), false);
});

const STUCK_ID = "C-91944463836934750";
const STUCK_VALUE = 91944463836934750n;
const ID_TODAY = "2026-12-05";

function filedApolloCard(domain: string, org = "Northwind") {
  const [card] = verifyHunterDrafts(
    [
      draft({
        domain,
        org,
        place: "Calgary, Alberta, Canada",
        industry: "information technology & services",
        sizeBand: "18",
        sourceUrl: `https://${domain}`,
        signals: [],
        profileSignals: [],
        buyer: { name: "", title: "", email: "", emailSource: "" },
        apolloBacked: true,
        method: "apollo-campaign",
      }),
    ],
    {},
    { regionId: "canada", today: ID_TODAY },
  );
  assert.ok(card);
  return card;
}

function idValue(id: string) {
  return BigInt(id.slice(2));
}

test("rows that include C-91944463836934750 allocate a greater id with no precision loss", () => {
  const rows = [{ id: "C-005" }, { id: STUCK_ID }, { id: "C-806" }];
  const next = nextCompanyId(rows);
  assert.equal(next, "C-91944463836934751");
  const value = idValue(next);
  assert.equal(value, STUCK_VALUE + 1n);
  for (const row of rows) assert.ok(value > BigInt(row.id.replace(/\D/g, "")));
  assert.equal(rows.some((row) => row.id === next), false);
  const rounded = Number(STUCK_VALUE.toString());
  assert.equal(String(rounded), String(rounded + 1));
  assert.notEqual(next, `C-${String(rounded)}`);
  const filed = fileHunterCards(
    [company({ id: STUCK_ID, domain: "kept.example", org: "Kept" })],
    [filedApolloCard("successor.example", "Successor")],
    { today: ID_TODAY },
  );
  assert.equal(filed.filed, 1);
  assert.equal(filed.companies.find((row) => row.domain === "kept.example")?.id, STUCK_ID);
  assert.equal(filed.companies.find((row) => row.domain === "successor.example")?.id, next);
});

test("one filing run allocates N distinct ids and none match an existing row", () => {
  const existing = [company({ id: STUCK_ID, domain: "kept.example", org: "Kept" })];
  const existingIds = new Set(existing.map((row) => row.id));
  const count = 8;
  const cards = Array.from({ length: count }, (_, index) => filedApolloCard(`new-${index}.example`, `New ${index}`));
  const filed = fileHunterCards(existing, cards, { today: ID_TODAY });
  assert.equal(filed.filed, count);
  assert.equal(filed.collisionDomains.length, 0);
  const created = filed.companies.filter((row) => !existingIds.has(row.id));
  assert.equal(created.length, count);
  const ids = created.map((row) => row.id);
  assert.equal(new Set(ids).size, count);
  for (const id of ids) assert.equal(existingIds.has(id), false);
  const values = ids.map((id) => idValue(id)).sort((a, b) => (a < b ? -1 : 1));
  values.forEach((value, index) => assert.equal(value, STUCK_VALUE + BigInt(index + 1)));
});

function tombstonesFrom(start: number, end: number) {
  const cards: { id: string; domain: string }[] = [];
  for (let value = start; value <= end; value += 1) {
    cards.push({ id: `C-${value}`, domain: `gone-${value}.example` });
  }
  return cards;
}

test("a book topped at C-1266 with tombstones C-1267 through C-1326 allocates C-1327", () => {
  const removed = tombstonesFrom(1267, 1326);
  const kept = [{ id: "C-001" }, { id: "C-1266" }, { id: "C-040" }];
  assert.equal(nextCompanyId(kept, removed), "C-1327");
  assert.equal(nextCompanyId([], removed), "C-1327");
  assert.equal(removed.some((row) => row.id === "C-1327"), false);
});

test("one filing run allocates consecutive ids above the tombstone list", () => {
  const removed = tombstonesFrom(1267, 1326);
  const existing = [company({ id: "C-1266", domain: "kept.example", org: "Kept" })];
  const count = 4;
  const cards = Array.from({ length: count }, (_, index) => filedApolloCard(`batch-${index}.example`, `Batch ${index}`));
  const filed = fileHunterCards(existing, cards, { today: ID_TODAY, removed });
  assert.equal(filed.filed, count);
  assert.equal(filed.collisionDomains.length, 0);
  const created = filed.companies.filter((row) => row.domain.startsWith("batch-"));
  const ids = created.map((row) => row.id);
  assert.equal(new Set(ids).size, count);
  const values = ids.map((id) => idValue(id)).sort((a, b) => (a < b ? -1 : 1));
  values.forEach((value, index) => assert.equal(value, 1326n + BigInt(index + 1)));
  for (const id of ids) assert.equal(removed.some((row) => row.id === id), false);
  assert.equal(filed.companies.find((row) => row.domain === "kept.example")?.id, "C-1266");
});

test("a card allocated above the tombstones survives mergeSavedCompanies", () => {
  const removed = tombstonesFrom(1267, 1326);
  const existing = [company({ id: "C-1266", domain: "kept.example", org: "Kept" })];
  const filed = fileHunterCards(existing, [filedApolloCard("fresh.example", "Fresh Co")], { today: ID_TODAY, removed });
  const created = filed.companies.find((row) => row.domain === "fresh.example");
  assert.equal(created?.id, "C-1327");
  const merged = mergeSavedCompanies(existing, filed.companies, removed);
  assert.equal(merged.companies.some((row) => row.id === "C-1327" && row.domain === "fresh.example"), true);
  assert.equal(merged.companies.some((row) => row.id === "C-1266"), true);
  assert.equal(merged.companies.some((row) => removed.some((tomb) => tomb.id === row.id)), false);
  const reused = mergeSavedCompanies(
    existing,
    [...existing, company({ id: "C-1267", domain: "fresh.example", org: "Fresh Co" })],
    removed,
  );
  assert.equal(reused.companies.some((row) => row.id === "C-1267"), false);
});

test("short legacy ids C-005 and C-806 still allocate the next id", () => {
  assert.equal(nextCompanyId([{ id: "C-005" }, { id: "C-806" }]), "C-807");
  assert.equal(nextCompanyId([{ id: "C-806" }, { id: "C-005" }]), "C-807");
  assert.equal(nextCompanyId([{ id: "C-005" }]), "C-006");
  assert.equal(nextCompanyId([{ id: "C-806" }]), "C-807");
  assert.equal(nextCompanyId([]), "C-001");
  const filed = fileHunterCards(
    [company({ id: "C-005", domain: "five.example" }), company({ id: "C-806", domain: "eight.example", org: "Eight" })],
    [filedApolloCard("legacy-next.example", "Legacy Next")],
    { today: ID_TODAY },
  );
  assert.equal(filed.filed, 1);
  assert.equal(filed.companies.find((row) => row.domain === "legacy-next.example")?.id, "C-807");
  assert.equal(filed.companies.find((row) => row.domain === "five.example")?.id, "C-005");
  assert.equal(filed.companies.find((row) => row.domain === "eight.example")?.id, "C-806");
});

test("mergeHunterCompanies keeps a new company filed beside the stuck id", () => {
  const stuck = company({ id: STUCK_ID, domain: "kept.example", org: "Kept", status: "sequence", review: "approved" });
  const start = [stuck];
  const filed = fileHunterCards(start, [filedApolloCard("newco.example", "New Co")], { today: ID_TODAY });
  assert.equal(filed.drops["id-collision"], undefined);
  assert.equal(filed.collisionDomains.length, 0);
  const merged = mergeHunterCompanies(start, filed.companies, start);
  const created = merged.filter((row) => row.domain === "newco.example");
  assert.equal(created.length, 1);
  assert.notEqual(created[0]?.id, STUCK_ID);
  assert.equal(created[0]?.id, "C-91944463836934751");
  assert.equal(merged.filter((row) => row.id === STUCK_ID && row.domain === "kept.example").length, 1);
  assert.equal(new Set(merged.map((row) => row.id)).size, merged.length);
});

test("filing a new card leaves the existing card id, status, and fields unchanged", () => {
  const existing = company({
    id: STUCK_ID,
    org: "Kept Co",
    domain: "kept.example",
    status: "sequence",
    review: "approved",
    buyerName: "Ada Kept",
    buyerTitle: "People lead",
    email: "ada@kept.example",
    emailSource: "https://kept.example/team",
    draftSubject: "Kept subject",
    draftBody: "Kept body",
    pipeline: "replied",
    filedOn: "2026-12-01",
    why: "Leave this card alone.",
    source: "hunter",
    emailMx: true,
  });
  const before = structuredClone(existing);
  const filed = fileHunterCards([existing], [filedApolloCard("newco.example", "New Co")], { today: ID_TODAY });
  assert.deepEqual(filed.companies.find((row) => row.id === STUCK_ID), before);
  const merged = mergeHunterCompanies([before], filed.companies, [structuredClone(before)]);
  const kept = merged.find((row) => row.id === STUCK_ID);
  assert.deepEqual(kept, before);
  assert.equal(kept?.status, "sequence");
  assert.equal(merged.some((row) => row.domain === "newco.example" && row.id !== STUCK_ID), true);
});

function sourceBetween(text: string, start: string, end: string) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from);
  return text.slice(from, to);
}

function withoutComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

test("id allocation and settle do not touch outreach send or email code", () => {
  const hunter = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  const campaign = readFileSync(new URL("./hunter-campaign.ts", import.meta.url), "utf8");
  const allocator = withoutComments(sourceBetween(hunter, "export function nextCompanyId", "function mergeSignals"));
  const filing = withoutComments(sourceBetween(hunter, "export function fileHunterCards", "export function domainsForPrompt"));
  const settle = withoutComments(sourceBetween(campaign, "export function rejectedDomainsForFiling", "export function takeQueued"));
  const caller = sourceBetween(hunter, "const inMemoryDomains", "filedPersisted = await persistCompanies");
  const touched = [allocator, filing, settle, caller].join("\n");
  assert.match(allocator, /BigInt/);
  assert.equal(allocator.includes("Number("), false);
  for (const token of ["sendOutreach", "outreach-send", "sendMail", "nodemailer", "resend", "gmail", "google-gmail-sender"]) {
    assert.equal(touched.includes(token), false, token);
  }
  assert.match(filing, /collisionDomains\.push\(domain\)/);
  assert.match(caller, /rejectedDomainsForFiling\(pendingFile, inMemoryDomains, new Set\(filed\.collisionDomains\)\)/);
});

test("id allocation and settle do not read env or change Apollo plan, segment, or schedule", () => {
  const hunter = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  const campaign = readFileSync(new URL("./hunter-campaign.ts", import.meta.url), "utf8");
  const vite = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
  const allocator = withoutComments(sourceBetween(hunter, "export function nextCompanyId", "function mergeSignals"));
  const settle = withoutComments(sourceBetween(campaign, "export function rejectedDomainsForFiling", "export function takeQueued"));
  const caller = sourceBetween(hunter, "const inMemoryDomains", "filedPersisted = await persistCompanies");
  const touched = [allocator, settle, caller].join("\n");
  for (const token of ["process.env", "searchApollo", "apolloApiKey", "buyerTitlesAtCompany", "CAMPAIGN_SEGMENTS", "cron"]) {
    assert.equal(touched.includes(token), false, token);
  }
  assert.deepEqual(CAMPAIGN_SPLIT, { canada: 38, us: 10 });
  assert.deepEqual(
    CAMPAIGN_SEGMENTS.map((segment) => segment.id),
    ["tech", "energy", "professional", "healthcare"],
  );
  assert.equal(APOLLO_BASIC_MONTHLY_CREDITS, 2500);
  assert.equal(HUNTER_LOCK_TTL_SECONDS, 360);
  assert.equal(HUNTER_FUNCTION_MAX_SECONDS, 300);
  assert.equal(HUNTER_CALLS_PER_RUN_DEFAULT, 3);
  assert.equal(vite.includes('{ path: "/api/cron/leads-hunter", schedule: "*/30 * * * *" }'), true);
});

test("Apollo headcount fills sizeBand, markup stays out of snippets, and the fit prompt uses the card country", () => {
  const source = "https://harbor.example/about";
  const markup = `<style>.hero{color:#fff;}</style><div class="hero">Harbor Software in Seattle, WA runs a distributed team and a leadership development programme.</div>`;
  const [card] = verifyHunterDrafts(
    [draft({
      domain: "harbor.example",
      org: "Harbor Software",
      place: "Seattle, WA",
      industry: "tech",
      sizeBand: "unknown",
      sourceUrl: source,
      apolloBacked: true,
      apolloHeadcount: "18",
      apolloCountry: "United States",
      buyer: { name: "Ada North", title: "Head of People", email: "ada@harbor.example", emailSource: source },
      profileSignals: [
        { id: "distributed", sourceUrl: source },
        { id: "leadership", sourceUrl: source },
      ],
      signals: [],
    })],
    { [source]: markup },
    { regionId: "us", today: "2026-12-16" },
  );
  assert.ok(card);
  assert.equal(card.sizeBand, "1-49");
  assert.equal(card.apolloHeadcount, "18");
  assert.equal(card.profileHits.some((hit) => /<|>|color:|class=/.test(hit.snippet ?? "")), false);
  assert.equal(card.profileHits.length > 0, true);
  const prompt = buyerJudgmentPrompt(judgmentInput(card));
  assert.match(prompt, /Country: United States/);
  assert.equal(prompt.toLowerCase().includes("color:"), false);
});
