import assert from "node:assert/strict";
import test from "node:test";
import { leadOnDefaultView } from "./coco-draft.ts";
import { predraftBlock } from "./coco-predraft.ts";
import { contactReadyFiledToday } from "./hunter-cap.ts";
import { HUNTER_FEED_NIGHTLY_DEFAULT, HUNTER_FEED_PER_RUN_DEFAULT, hunterFeedNightly, hunterFeedPerRun } from "./hunter-config.ts";
import { describeFeed, fillCountryFromApollo, planArcherFeed, releaseResearchedCard, sourcedOrgCountry } from "./hunter-feed.ts";
import { makeLineage } from "./hunter-phase.ts";
import { handleArcherFeed } from "./hunter-feed-run.ts";
import { applyReviewExpiry } from "./hunter-phase.ts";
import { archiveEligible } from "./lead-archive.ts";
import { leadOnDesk } from "./lead-card-view.ts";
import { companiesForLeadLists } from "./lead-list.ts";
import type { Company } from "./lead-score.ts";
import { leadsForCounts } from "./usable-email.ts";

const TODAY = "2026-12-09";

function card(over: Partial<Company> = {}): Company {
  return {
    id: "C-1",
    org: "Northwind Example",
    domain: "northwind.example",
    city: "Elsewhere",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
    emailSource: "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    filedOn: "2026-12-01",
    capturedOn: "2026-12-01",
    place: "Calgary, Canada",
    review: "held",
    segmentTags: { segment: "ab-drive", titleClass: "people", sizeBand: "51-200", country: "Canada", fitBand: "strong" },
    ...over,
  };
}

test("the feed config is 48 a night and 24 a run", () => {
  assert.equal(HUNTER_FEED_NIGHTLY_DEFAULT, 48);
  assert.equal(HUNTER_FEED_PER_RUN_DEFAULT, 24);
  assert.equal(hunterFeedNightly(), 48);
  assert.equal(hunterFeedPerRun(), 24);
});

test("Archer's pick is the held backlog, Canada first, newest first, 24 then 24, and never past 48", () => {
  const companies: Company[] = [];
  for (let index = 0; index < 50; index += 1) {
    const day = new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10);
    companies.push(card({ id: `US-${index}`, domain: `us-${index}.example`, place: "Austin, United States", filedOn: day, capturedOn: day, segmentTags: { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "United States", fitBand: "strong" } }));
  }
  for (let index = 0; index < 10; index += 1) {
    companies.push(card({ id: `CA-${index}`, domain: `ca-${index}.example`, filedOn: "2026-11-20", capturedOn: "2026-11-20" }));
  }
  companies.push(card({ id: "blank", domain: "blank.example", place: "", segmentTags: undefined, review: "held" }));
  companies.push(card({ id: "dot-ca", domain: "retreat.ca", place: "", apolloCountry: "", segmentTags: undefined }));
  companies.push(card({ id: "test", domain: "test.example", isTestCard: true }));
  companies.push(card({ id: "open", domain: "open.example", review: "unreviewed" }));

  const first = planArcherFeed({ companies, today: TODAY, nightly: 48, perRun: 24 });
  assert.equal(first.fedThisRun, 24);
  assert.equal(first.cards.filter((row) => row.country === "Canada").length, 10);
  assert.equal(first.cards.slice(0, 10).every((row) => row.country === "Canada"), true);
  assert.equal(first.cards.slice(10).every((row) => row.country === "United States"), true);
  assert.equal(first.cards.some((row) => row.id === "blank" || row.id === "dot-ca" || row.id === "test" || row.id === "open"), false);
  assert.equal(first.cards[10]?.id, "US-49");
  assert.equal(first.shortfall.total, 0);
  assert.equal(first.fedTonight.canada, 10);
  assert.equal(first.fedTonight.unitedStates, 14);
  assert.equal(first.companies.find((row) => row.id === "CA-0")?.review, "research");
  assert.equal(first.companies.find((row) => row.id === "CA-0")?.fedOn, TODAY);
  assert.equal(first.companies.find((row) => row.id === "CA-0")?.filedOn, "2026-11-20");

  const second = planArcherFeed({ companies: first.companies, today: TODAY, nightly: 48, perRun: 24 });
  assert.equal(second.fedThisRun, 24);
  assert.equal(second.cards.every((row) => row.country === "United States"), true);
  assert.equal(second.fedTonight.total, 48);
  assert.equal(second.shortfall.total, 0);

  const third = planArcherFeed({ companies: second.companies, today: TODAY, nightly: 48, perRun: 24 });
  assert.equal(third.fedThisRun, 0);
  assert.equal(third.cards.length, 0);
  assert.equal(third.fedTonight.total, 48);
  assert.equal(third.held.blank >= 2, true);
});

test("a short book is fed as it is and the shortfall is reported, with no padding", () => {
  const companies = [card({ id: "CA-1" }), card({ id: "US-1", domain: "us.example", place: "Austin, United States", segmentTags: { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "United States", fitBand: "strong" } })];
  const plan = planArcherFeed({ companies, today: TODAY, nightly: 48, perRun: 24 });
  assert.equal(plan.fedThisRun, 2);
  assert.equal(plan.cards.length, 2);
  assert.equal(plan.shortfall.total, 46);
  assert.equal(plan.shortfall.canada, 0);
  assert.equal(plan.shortfall.unitedStates, 46);
  const view = describeFeed(plan.companies, TODAY, 48);
  assert.equal(view.shortfall.total, 46);
  assert.equal(view.fedTonight.canada, 1);
  assert.equal(view.fedTonight.unitedStates, 1);
  assert.equal(view.held.total, 0);
});

test("a reveal older than 90 days is fed only when the stored email is verified and the employer still matches", () => {
  const staleEmail = card({ id: "stale-email", revealOn: "2026-09-09", apolloEmailStatus: "extrapolated" });
  const staleEmployer = card({ id: "stale-employer", revealOn: "2026-09-09", apolloEmailStatus: "verified", cardFlags: ["Stale"] });
  const stillGood = card({ id: "fresh-enough", revealOn: "2026-09-10", apolloEmailStatus: "extrapolated" });
  const rechecked = card({ id: "rechecked", revealOn: "2026-09-09", apolloEmailStatus: "verified" });
  const plan = planArcherFeed({
    companies: [staleEmail, staleEmployer, stillGood, rechecked],
    today: TODAY,
    nightly: 48,
    perRun: 24,
    staleDays: 90,
  });
  const ids = plan.cards.map((row) => row.id);
  assert.deepEqual(ids.sort(), ["fresh-enough", "rechecked"]);
  assert.equal(plan.companies.find((row) => row.id === "stale-email")?.review, "held");
  assert.equal(plan.companies.find((row) => row.id === "stale-employer")?.review, "held");
});

test("a blank country is filled only from a stored Apollo organisation row", () => {
  assert.equal(sourcedOrgCountry("Canada"), "Canada");
  assert.equal(sourcedOrgCountry("United States of America"), "United States");
  assert.equal(sourcedOrgCountry("CA"), "");
  const own = card({
    id: "9007199254740993",
    domain: "harbour.example",
    place: "",
    segmentTags: undefined,
    apolloCountry: "",
    apolloOrgId: "org-1",
  });
  const missed = fillCountryFromApollo(own, TODAY, [{ id: "9007199254740992", domain: "other.example", country: "Canada" }]);
  assert.equal(missed.fill, null);
  const matched = fillCountryFromApollo(own, TODAY, [{ id: "9007199254740992", domain: "harbour.example", country: "Canada" }]);
  assert.deepEqual(matched.fill, {
    cardId: "9007199254740993",
    domain: "harbour.example",
    old: "",
    new: "Canada",
    source: "apollo-row",
    date: TODAY,
  });
  assert.equal(matched.company.segmentTags?.country, "Canada");
  assert.equal(matched.company.place?.includes("Canada"), true);
  const dotted = card({ id: "dot", domain: "retreat.ca", place: "", segmentTags: undefined, apolloCountry: "" });
  assert.equal(fillCountryFromApollo(dotted, TODAY).fill, null);
  const named = card({ id: "named", domain: "named.example", place: "", segmentTags: undefined, apolloCountry: "United States", apolloOrgId: "org-9" });
  const fromCard = fillCountryFromApollo(named, TODAY);
  assert.equal(fromCard.fill?.new, "United States");
  assert.equal(fromCard.fill?.source, "apollo-row");

  const plan = planArcherFeed({
    companies: [own, dotted],
    today: TODAY,
    nightly: 48,
    perRun: 24,
    rowsById: new Map([[own.id, [{ id: "lost-precision", domain: "harbour.example", country: "Canada" }]]]),
  });
  assert.equal(plan.fills.length, 1);
  assert.equal(plan.fills[0]?.source, "apollo-row");
  assert.equal(plan.cards.map((row) => row.id).includes("9007199254740993"), true);
  assert.equal(plan.cards.map((row) => row.id).includes("dot"), false);
  assert.equal(plan.held.blank, 1);
});

function queueLineage(queue: "us" | "canada" | "cities", method: "apollo-campaign" | "xai-web-search" = "apollo-campaign") {
  return makeLineage({
    method: method === "apollo-campaign" ? "apollo-campaign" : undefined,
    query: `campaign:tech|queue:${queue}`,
    signals: [],
    sourceUrl: "https://northwind.example/about",
  });
}

test("a blank US-queue card is filled as the United States without writing apolloCountry", () => {
  const tags = { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "", fitBand: "strong" };
  const blank = card({
    id: "queue-us",
    domain: "extenet.example",
    place: "",
    city: "Elsewhere",
    apolloCountry: "",
    segmentTags: tags,
    holdReason: "country-unconfirmed",
    lineage: queueLineage("us"),
  });
  assert.equal(fillCountryFromApollo(blank, TODAY).fill, null);
  const filled = fillCountryFromApollo(blank, TODAY, [], { usSearchQueue: true });
  assert.deepEqual(filled.fill, {
    cardId: "queue-us",
    domain: "extenet.example",
    old: "",
    new: "United States",
    source: "search-queue-us",
    date: TODAY,
  });
  assert.equal(filled.company.place, "United States");
  assert.equal(filled.company.segmentTags?.country, "United States");
  assert.equal(filled.company.segmentTags?.segment, "tech");
  assert.equal(filled.company.apolloCountry, "");
  assert.equal(filled.company.holdReason, undefined);
  assert.equal(filled.company.review, "held");
  const again = fillCountryFromApollo(filled.company, TODAY, [], { usSearchQueue: true });
  assert.equal(again.fill, null);
  assert.equal(again.company, filled.company);

  const dotted = card({
    id: "dot-us",
    domain: "retreat.ca",
    place: "",
    apolloCountry: "",
    segmentTags: undefined,
    lineage: queueLineage("us"),
  });
  const fromQueue = fillCountryFromApollo(dotted, TODAY, [], { usSearchQueue: true });
  assert.equal(fromQueue.fill?.source, "search-queue-us");
  assert.equal(fromQueue.company.place, "United States");
  assert.equal(fromQueue.company.apolloCountry, "");
});

test("a blank card from a Canada or Alberta queue stays blank, and an existing country is left as stored", () => {
  const canada = card({
    id: "queue-ca",
    domain: "harbour.example",
    place: "",
    apolloCountry: "",
    segmentTags: undefined,
    lineage: queueLineage("canada"),
  });
  const cities = card({
    id: "queue-cities",
    domain: "calgary.example",
    place: "",
    apolloCountry: "",
    segmentTags: undefined,
    lineage: queueLineage("cities"),
  });
  const otherMethod = card({
    id: "not-campaign",
    domain: "other.example",
    place: "",
    apolloCountry: "",
    segmentTags: undefined,
    lineage: queueLineage("us", "xai-web-search"),
  });
  for (const row of [canada, cities, otherMethod]) {
    const result = fillCountryFromApollo(row, TODAY, [], { usSearchQueue: true });
    assert.equal(result.fill, null);
    assert.equal(result.company.place, "");
    assert.equal(result.company.apolloCountry, "");
  }

  const alreadyCanada = card({
    id: "kept-ca",
    domain: "kept-ca.example",
    place: "Calgary, Alberta, Canada",
    apolloCountry: "",
    lineage: queueLineage("us"),
  });
  const keptCanada = fillCountryFromApollo(alreadyCanada, TODAY, [], { usSearchQueue: true });
  assert.equal(keptCanada.fill, null);
  assert.equal(keptCanada.company.place, "Calgary, Alberta, Canada");
  assert.equal(keptCanada.company.apolloCountry, "");
  assert.equal(keptCanada.company.segmentTags?.country, "Canada");

  const alreadyUs = card({
    id: "kept-us",
    domain: "kept-us.example",
    place: "Austin, United States",
    apolloCountry: "",
    segmentTags: { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "United States", fitBand: "strong" },
    lineage: queueLineage("us"),
  });
  const keptUs = fillCountryFromApollo(alreadyUs, TODAY, [], { usSearchQueue: true });
  assert.equal(keptUs.fill, null);
  assert.equal(keptUs.company.place, "Austin, United States");
  assert.equal(keptUs.company.apolloCountry, "");
});

test("a stored Apollo country wins over the US queue and the nightly held feed does not apply the queue rule", () => {
  const named = card({
    id: "apollo-wins",
    domain: "harbour.example",
    place: "",
    apolloCountry: "Canada",
    apolloOrgId: "org-harbour",
    segmentTags: undefined,
    lineage: queueLineage("us"),
  });
  const fromCard = fillCountryFromApollo(named, TODAY, [], { usSearchQueue: true });
  assert.equal(fromCard.fill?.new, "Canada");
  assert.equal(fromCard.fill?.source, "apollo-row");
  assert.equal(fromCard.company.place, "Canada");
  assert.equal(fromCard.company.apolloCountry, "Canada");

  const held = card({
    id: "held-us",
    domain: "held-us.example",
    place: "",
    apolloCountry: "",
    segmentTags: undefined,
    review: "held",
    lineage: queueLineage("us"),
  });
  const plan = planArcherFeed({ companies: [held], today: TODAY, nightly: 48, perRun: 24 });
  assert.equal(plan.fills.length, 0);
  assert.equal(plan.cards.length, 0);
  assert.equal(plan.companies[0]?.place, "");
  assert.equal(plan.companies[0]?.apolloCountry, "");
  assert.equal(plan.companies[0]?.review, "held");
});

test("held cards stay out of cleanup, and fed cards stay off the send lists until Archer has enriched a contact-ready card", () => {
  const held = card({ id: "held" });
  const research = card({
    id: "research",
    review: "research",
    fedOn: TODAY,
    cocoDraft: "checked",
    enrichment: "enriched",
    profileHits: [{ id: "purpose", label: "Purpose", sourceUrl: "https://northwind.example/about" }],
  });
  const open = card({ id: "open", review: "unreviewed", filedOn: "2026-11-01", cocoDraft: undefined });
  const expired = applyReviewExpiry([open, held, research], TODAY, 5);
  assert.equal(expired.companies.find((row) => row.id === "open")?.review, "expired-unreviewed");
  assert.equal(expired.companies.find((row) => row.id === "held")?.review, "held");
  assert.equal(expired.companies.find((row) => row.id === "research")?.review, "research");
  assert.equal(archiveEligible(held, null, TODAY), false);
  assert.equal(archiveEligible(research, null, TODAY), false);
  assert.equal(archiveEligible(open, null, TODAY), true);
  assert.equal(leadOnDesk(research), false);
  assert.equal(leadOnDefaultView(research), false);
  assert.equal(leadsForCounts([research]).length, 0);
  assert.equal(companiesForLeadLists([research], true).length, 0);
  assert.equal(
    predraftBlock({ ...research, cocoDraft: undefined, filedOn: TODAY, hunterScore: 40 }, new Map(), [], TODAY),
    "skipped",
  );
  assert.equal(contactReadyFiledToday([research], research.filedOn ?? TODAY), 0);

  const waiting = releaseResearchedCard(research, TODAY);
  assert.equal(waiting.review, "research");
  const ready = releaseResearchedCard(
    {
      ...research,
      hook: {
        text: "The leadership team booked a March offsite.",
        sourceUrl: "https://northwind.example/news",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
      profileHits: [{ id: "purpose", label: "Purpose", sourceUrl: "https://northwind.example/about" }],
    },
    TODAY,
  );
  assert.equal(ready.review, "unreviewed");
  assert.equal(ready.enrichment, "enriched");
  assert.equal(releaseResearchedCard(held, TODAY).review, "held");
});

test("GET /api/hunter/archer rejects a missing token and does not read the book", async () => {
  const response = await handleArcherFeed(new Request("https://example.test/api/hunter/archer"));
  assert.equal(response.status, 401);
  const body = (await response.json()) as { error: string };
  assert.equal(body.error, "Unauthorized");
});
