import assert from "node:assert/strict";
import test from "node:test";
import { leadOnDefaultView } from "./coco-draft.ts";
import { predraftBlock } from "./coco-predraft.ts";
import { contactReadyFiledToday } from "./hunter-cap.ts";
import { HUNTER_FEED_NIGHTLY_DEFAULT, HUNTER_FEED_PER_RUN_DEFAULT, hunterFeedNightly, hunterFeedPerRun } from "./hunter-config.ts";
import { describeFeed, fillCountryFromApollo, planArcherFeed, releaseResearchedCard, sourcedOrgCountry } from "./hunter-feed.ts";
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
