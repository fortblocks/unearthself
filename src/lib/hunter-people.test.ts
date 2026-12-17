import assert from "node:assert/strict";
import test from "node:test";
import { applyApolloContact, apolloRevealParams, enrichHunterContacts, peopleSearchBody, searchApolloPeople } from "./apollo.ts";
import { leadOnDefaultView } from "./coco-draft.ts";
import { predraftBlock } from "./coco-predraft.ts";
import { contactReadyFiledToday } from "./hunter-cap.ts";
import { CAMPAIGN_COMPANIES_PER_PASS, CAMPAIGN_SPLIT } from "./hunter-campaign.ts";
import {
  HUNTER_CYCLE_ALLOWANCE_DEFAULT,
  HUNTER_CYCLE_PUSH_END_DEFAULT,
  HUNTER_CYCLE_RESET_DAY_DEFAULT,
  HUNTER_DAILY_REVEAL_CAP_DEFAULT,
  HUNTER_PEOPLE_EMPLOYEE_RANGES,
  HUNTER_PEOPLE_PER_PASS_DEFAULT,
  HUNTER_REVEAL_CAP_CEILING_DEFAULT,
  HUNTER_SIZE_WEIGHTS,
  hunterCycleAllowance,
  hunterCyclePushEnd,
  hunterCycleResetDay,
  hunterDailyRevealCap,
  hunterPeoplePerPass,
  hunterPeopleSearchEnabled,
  hunterRevealCapCeiling,
  hunterWeekdayCapCeiling,
  HUNTER_WEEKDAY_CAP_CEILING_DEFAULT,
} from "./hunter-config.ts";
import { applyReviewExpiry } from "./hunter-phase.ts";
import {
  apolloCreditsForRun,
  cycleBounds,
  cycleCreditAlarms,
  cycleCreditsUsed,
  cycleHardStop,
  dailyRevealCap,
  HUNTER_CYCLE_OPENING_USAGE,
  isEdmontonWeekday,
  steadyRevealCap,
  weekdayRevealCap,
  weekdaysLeftInCycle,
  bcorpPass2CountsAsBuyer,
  bcorpPass2TitleTier,
  chooseBcorpPass2Buyer,
  defaultSegmentMap,
  floorReached,
  headcountCountsAsBuyer,
  preferPeopleLead,
  projectionOverAllowance,
  pushWindowOpen,
  segmentMapFromRaw,
  segmentTagsFor,
  sizeWeight,
  titleClass,
} from "./hunter-people.ts";
import { heldCardCounts } from "./hunter-read.ts";
import { companiesForLeadLists } from "./lead-list.ts";
import { leadOnDesk } from "./lead-card-view.ts";
import type { Company } from "./lead-score.ts";
import { DEFAULT_BRIEF_DERIVATION, HUNTER_BRIEF_DERIVATION_KEY, fileHunterCards, type HunterCard } from "./leads-hunter.ts";
import { leadsForCounts } from "./usable-email.ts";
import { withinWorkingHours } from "./hunter-time.ts";
import { HUNTER_SEARCH_MODEL } from "./xai-search.ts";

const KEY = "test-key-should-not-leak";

function yesJudgment() {
  return {
    buyer: true,
    confidence: "high" as const,
    reason: "The company context and the role fit a team retreat.",
    model: HUNTER_SEARCH_MODEL,
  };
}

function deskCompany(over: Partial<Company> = {}): Company {
  return {
    id: "C-1",
    org: "Northwind Example",
    domain: "northwind.example",
    city: "Calgary",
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
    filedOn: "2026-12-01",
    enrichment: "enriched",
    profileHits: [{ id: "purpose", label: "Purpose", sourceUrl: "https://northwind.example/about" }],
    hunterScore: 40,
    place: "Calgary, Canada",
    ...over,
  };
}

function hunterCard(over: Partial<HunterCard> = {}): HunterCard {
  return {
    domain: "northwind.example",
    org: "Northwind Example",
    city: "Calgary",
    place: "Calgary, Canada",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "Apollo people search.",
    whySources: [],
    signals: [],
    buyerName: "Ada North",
    buyerTitle: "Chief People Officer",
    email: "",
    emailSource: "",
    profileHits: [{ id: "purpose", label: "Purpose", sourceUrl: "https://northwind.example/about" }],
    hunterRegion: "canada",
    apolloBacked: true,
    apolloHeadcount: "120",
    apolloKeywords: ["outdoor retreat"],
    apolloSearchPersonId: "person-1",
    hunterBreak: { profile: 10, access: 10, timing: 0, travel: 10, total: 30 },
    hunterScore: 40,
    buyerJudgment: yesJudgment(),
    ...over,
  };
}

test("config defaults: reveal cap 80, ceiling 190, cycle day 19, allowance 2500, push ends 2026-12-19", () => {
  assert.equal(HUNTER_DAILY_REVEAL_CAP_DEFAULT, 80);
  assert.equal(HUNTER_REVEAL_CAP_CEILING_DEFAULT, 190);
  assert.equal(HUNTER_CYCLE_RESET_DAY_DEFAULT, 19);
  assert.equal(HUNTER_CYCLE_ALLOWANCE_DEFAULT, 2500);
  assert.equal(HUNTER_CYCLE_PUSH_END_DEFAULT, "2026-12-19");
  assert.equal(HUNTER_PEOPLE_PER_PASS_DEFAULT, 40);
  assert.equal(hunterDailyRevealCap(""), 80);
  assert.equal(hunterRevealCapCeiling(""), 190);
  assert.equal(hunterCycleResetDay(""), 19);
  assert.equal(hunterCycleAllowance(""), 2500);
  assert.equal(hunterCyclePushEnd(""), "2026-12-19");
  assert.equal(hunterPeoplePerPass(""), 40);
  assert.equal(hunterPeopleSearchEnabled(""), false);
  assert.equal(hunterPeopleSearchEnabled("company"), false);
  assert.equal(hunterPeopleSearchEnabled("people"), true);
  assert.equal(CAMPAIGN_COMPANIES_PER_PASS, 4);
  assert.deepEqual(CAMPAIGN_SPLIT, { canada: 38, us: 10 });
});

test("the 19 Nov cycle opens at 590, so 0 counted leaves 1,910 and the hard stop includes that opening", () => {
  assert.equal(HUNTER_CYCLE_OPENING_USAGE["2026-11-19"], 590);
  assert.equal(cycleCreditsUsed(0, "2026-11-19"), 590);
  const remaining = 2500 - cycleCreditsUsed(0, "2026-11-19");
  assert.equal(remaining, 1910);
  assert.equal(cycleBounds("2026-12-09", 19).daysLeft, 10);
  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: true, remaining }), 190);
  assert.equal(cycleHardStop(cycleCreditsUsed(1909, "2026-11-19"), 2500), false);
  assert.equal(cycleHardStop(cycleCreditsUsed(1910, "2026-11-19"), 2500), true);
  assert.equal(cycleCreditsUsed(10, "2026-11-19"), 600);
  assert.equal(cycleCreditsUsed(0, "2026-12-19"), 0);
});

test("the steady cap is 80, and an env can only lower it", () => {
  assert.equal(steadyRevealCap(80, null), 80);
  assert.equal(steadyRevealCap(100, null), 80);
  assert.equal(steadyRevealCap(50, null), 50);
  assert.equal(steadyRevealCap(80, 200), 80);
  assert.equal(steadyRevealCap(80, 40), 40);
  assert.equal(steadyRevealCap(60, 40), 40);
  assert.equal(steadyRevealCap(80, 0), 0);
});

test("the daily reveal cap is 80, the push ceiling is 190, it never exceeds the balance, and it reverts on 19 Dec 2026", () => {
  assert.equal(cycleBounds("2026-12-09", 19).start, "2026-11-19");
  assert.equal(cycleBounds("2026-12-09", 19).resetOn, "2026-12-19");
  assert.equal(cycleBounds("2026-12-09", 19).daysLeft, 10);
  assert.equal(cycleBounds("2026-12-19", 19).start, "2026-12-19");
  assert.equal(cycleBounds("2026-12-19", 19).resetOn, "2027-01-19");
  assert.equal(cycleBounds("2027-01-05", 19).start, "2026-12-19");

  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: false, remaining: 2500 }), 80);
  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: true, remaining: 2500 }), 190);
  assert.equal(dailyRevealCap({ today: "2026-12-18", peopleFirst: true, remaining: 2500 }), 190);
  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: true, remaining: 40 }), 4);
  assert.equal(dailyRevealCap({ today: "2026-12-18", peopleFirst: true, remaining: 40 }), 40);
  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: true, remaining: 0 }), 0);
  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: false, remaining: 12 }), 12);
  assert.equal(pushWindowOpen("2026-12-18"), true);
  assert.equal(pushWindowOpen("2026-12-19"), false);
  assert.equal(dailyRevealCap({ today: "2026-12-19", peopleFirst: true, remaining: 2500 }), 80);
  assert.equal(
    dailyRevealCap({ today: "2027-01-05", peopleFirst: true, remaining: 2500 }),
    weekdayRevealCap({ today: "2027-01-05", remaining: 2500 }),
  );
});

test("a reveal is requested only after the buyer judge passes, and the headcount rule can still stop it", async () => {
  const urls: string[] = [];
  const events: string[] = [];
  const base = deskCompany({
    apolloSearchPersonId: "person-1",
    buyerTitle: "Head of People",
    buyerName: "Ada North",
    apolloHeadcount: "80",
    email: "",
    emailSource: "",
  });
  const fetchImpl = async (url: string) => {
    urls.push(url);
    events.push(url.includes("/people/match") ? "reveal" : "other");
    return new Response(
      JSON.stringify({
        person: {
          id: "person-1",
          name: "Ada North",
          title: "Head of People",
          email: "ada@northwind.example",
          email_status: "verified",
          updated_at: "2026-06-01T00:00:00.000Z",
          organization: { name: "Northwind Example", primary_domain: "northwind.example" },
        },
      }),
      { status: 200 },
    );
  };
  const blocked = await enrichHunterContacts({
    companies: [base],
    domains: ["northwind.example"],
    today: "2026-12-09",
    revealsUsed: 0,
    cap: 80,
    apiKey: KEY,
    limit: 2,
    sleep: async () => {},
    fetchImpl,
    judgeContact: async () => {
      events.push("judge");
      return { ok: true, judgment: { ...yesJudgment(), buyer: false, confidence: "low" }, fit: null };
    },
  });
  assert.equal(blocked.reveals, 0);
  assert.deepEqual(events, ["judge"]);

  events.length = 0;
  const allowed = await enrichHunterContacts({
    companies: [base],
    domains: ["northwind.example"],
    today: "2026-12-09",
    revealsUsed: 0,
    cap: 80,
    apiKey: KEY,
    limit: 2,
    sleep: async () => {},
    fetchImpl,
    judgeContact: async () => {
      events.push("judge");
      return { ok: true, judgment: yesJudgment(), fit: null };
    },
  });
  assert.equal(allowed.reveals, 1);
  assert.deepEqual(events, ["judge", "reveal"]);
  const revealUrl = urls.find((url) => url.includes("/people/match")) ?? "";
  assert.equal(revealUrl.includes(KEY), false);
  assert.equal(new URL(revealUrl).searchParams.get("reveal_phone_number"), "false");
  assert.equal(new URL(revealUrl).searchParams.get("run_waterfall_email"), "false");
  assert.equal(new URL(revealUrl).searchParams.get("run_waterfall_phone"), "false");
  assert.equal(apolloRevealParams("person-1").get("reveal_personal_emails"), "false");

  events.length = 0;
  const tooBig = await enrichHunterContacts({
    companies: [{ ...base, buyerTitle: "CEO", apolloHeadcount: "800" }],
    domains: ["northwind.example"],
    today: "2026-12-09",
    revealsUsed: 0,
    cap: 80,
    apiKey: KEY,
    limit: 2,
    sleep: async () => {},
    fetchImpl,
    judgeContact: async () => {
      events.push("judge");
      return { ok: true, judgment: yesJudgment(), fit: null };
    },
  });
  assert.equal(tooBig.reveals, 0);
  assert.equal(tooBig.notBuyer, 1);
  assert.deepEqual(events, ["judge"]);
});

test("size weights rank a company and the headcount rule decides who can be the buyer", () => {
  assert.equal(sizeWeight(8), HUNTER_SIZE_WEIGHTS["1-10"]);
  assert.equal(sizeWeight(30), 1);
  assert.equal(sizeWeight(120), 1);
  assert.equal(sizeWeight(300), 0.7);
  assert.equal(sizeWeight(800), 0.3);
  assert.equal(sizeWeight(null), 0.25);
  assert.equal(headcountCountsAsBuyer("Founder", 80), true);
  assert.equal(headcountCountsAsBuyer("CEO", 200), true);
  assert.equal(headcountCountsAsBuyer("Owner", 50), true);
  assert.equal(headcountCountsAsBuyer("Chief Operating Officer", 200), true);
  assert.equal(headcountCountsAsBuyer("Founder", 201), false);
  assert.equal(headcountCountsAsBuyer("Chief Executive Officer", 400), false);
  assert.equal(headcountCountsAsBuyer("Chief People Officer", 400), true);
  assert.equal(headcountCountsAsBuyer("Chief of Staff", 500), true);
  assert.equal(headcountCountsAsBuyer("Head of Learning", 400), false);
  assert.equal(headcountCountsAsBuyer("Founder", 800), false);
  assert.equal(headcountCountsAsBuyer("CEO", 2000), false);
  assert.equal(headcountCountsAsBuyer("Owner", 900), false);
  assert.equal(headcountCountsAsBuyer("Chief of Staff", 900), false);
  assert.equal(headcountCountsAsBuyer("Head of People", 2000), true);
  assert.equal(headcountCountsAsBuyer("Head of Events", 900), true);
  assert.equal(headcountCountsAsBuyer("L&D Lead", 900), true);
  assert.equal(headcountCountsAsBuyer("CEO", null), false);
  assert.equal(headcountCountsAsBuyer("Head of People", null), true);
  assert.equal(titleClass("Assistant to the CEO"), "other");
  assert.equal(titleClass("Culture Manager"), "other");
  assert.equal(bcorpPass2TitleTier("Chief People Officer"), "tier1");
  assert.equal(bcorpPass2TitleTier("Culture Manager"), "tier1");
  assert.equal(bcorpPass2TitleTier("Events Manager"), "tier1");
  assert.equal(bcorpPass2TitleTier("Chief Executive Officer"), "tier2");
  assert.equal(bcorpPass2TitleTier("General Manager"), "tier2");
  assert.equal(bcorpPass2TitleTier("Assistant to the CEO"), "excluded");
  assert.equal(bcorpPass2TitleTier("Sales Director"), "excluded");
  assert.equal(bcorpPass2TitleTier("Marketing Manager"), "excluded");
  assert.equal(bcorpPass2TitleTier("Software Engineer"), "excluded");
  assert.equal(bcorpPass2TitleTier("People Coordinator"), "other");
  assert.equal(bcorpPass2CountsAsBuyer("People Coordinator", 40), false);
  assert.equal(bcorpPass2CountsAsBuyer("Chief People Officer", null), true);
  assert.equal(bcorpPass2CountsAsBuyer("Culture Manager", null), true);
  assert.equal(bcorpPass2CountsAsBuyer("CEO", null), false);
  assert.equal(bcorpPass2CountsAsBuyer("CEO", 80), true);
  assert.equal(bcorpPass2CountsAsBuyer("CEO", 400), true);
  assert.equal(bcorpPass2CountsAsBuyer("CEO", 900), false);
  assert.equal(bcorpPass2CountsAsBuyer("President, Canada", 900), true);
  assert.equal(bcorpPass2CountsAsBuyer("General Manager", 150), true);
  assert.equal(bcorpPass2CountsAsBuyer("General Manager", null), false);
  assert.equal(bcorpPass2CountsAsBuyer("Software Engineer", 40), false);
  const ranked = chooseBcorpPass2Buyer(
    [
      { id: "ceo", title: "CEO" },
      { id: "culture", title: "Culture Manager" },
      { id: "people", title: "Head of People" },
    ],
    40,
  );
  assert.equal(ranked?.id, "people");
  const chosen = preferPeopleLead([
    { title: "Founder", name: "Pat" },
    { title: "Head of People", name: "Ada" },
  ]);
  assert.equal(chosen?.name, "Ada");
});

test("projection and floor alarms use the 19th cycle, and the hard stop blocks a reveal", async () => {
  const bounds = cycleBounds("2026-12-09", 19);
  assert.equal(bounds.start, "2026-11-19");
  assert.equal(projectionOverAllowance(1700, 80, bounds.daysLeft, 2500), false);
  assert.equal(projectionOverAllowance(1701, 80, bounds.daysLeft, 2500), true);
  assert.equal(floorReached(2099, 80, 2500), false);
  assert.equal(floorReached(2100, 80, 2500), true);
  const lines = cycleCreditAlarms({ used: 2100, dailyCap: 80, daysLeft: bounds.daysLeft, allowance: 2500 });
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /2500/);
  assert.match(lines[1] ?? "", /5 times the daily cap/);
  assert.equal(cycleCreditAlarms({ used: 100, dailyCap: 80, daysLeft: 10, allowance: 2500 }).length, 0);
  assert.equal(cycleHardStop(2499, 2500), false);
  assert.equal(cycleHardStop(2500, 2500), true);
  assert.equal(dailyRevealCap({ today: "2026-12-09", peopleFirst: true, remaining: 0 }), 0);
  let calls = 0;
  const stopped = await enrichHunterContacts({
    companies: [deskCompany({ apolloSearchPersonId: "person-1", buyerTitle: "Head of People", apolloHeadcount: "80" })],
    domains: ["northwind.example"],
    today: "2026-12-09",
    revealsUsed: 0,
    cap: 0,
    apiKey: KEY,
    limit: 2,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
    judgeContact: async () => ({ ok: true, judgment: yesJudgment(), fit: null }),
  });
  assert.equal(stopped.reveals, 0);
  assert.equal(calls, 0);
  assert.equal(
    apolloCreditsForRun({ peopleSearchCalls: 3, companySearchPages: 2, organizationEnrichments: 0, reveals: 4 }),
    6,
  );
});

test("people search asks for the 11-500 band, returns no email, and is logged at zero credits", async () => {
  const body = peopleSearchBody({ locations: ["Canada"], page: 1, perPage: 25 });
  assert.deepEqual(body.organization_num_employees_ranges, [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);
  assert.equal("reveal_phone_number" in body, false);
  assert.equal("run_waterfall_email" in body, false);
  assert.equal("run_waterfall_phone" in body, false);
  assert.equal("q_organization_keyword_tags" in body, false);
  assert.equal("organization_industry_tag_ids" in body, false);
  let posted = "";
  let url = "";
  const result = await searchApolloPeople({
    locations: ["Canada"],
    page: 1,
    perPage: 25,
    apiKey: KEY,
    sleep: async () => {},
    fetchImpl: async (called, init) => {
      url = called;
      posted = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          people: [
            {
              id: "person-1",
              name: "Ada North",
              title: "Head of People",
              email: "ada@northwind.example",
              organization: { id: "org-1", name: "Northwind Example", primary_domain: "northwind.example", estimated_num_employees: 80 },
            },
          ],
          pagination: { total_pages: 2 },
        }),
        { status: 200 },
      );
    },
  });
  assert.equal("failure" in result, false);
  if ("failure" in result) return;
  assert.equal(result.credits, 0);
  assert.equal(result.people.length, 1);
  assert.equal("email" in result.people[0]!, false);
  assert.equal(url.includes("/mixed_people/api_search"), true);
  assert.equal(url.includes(KEY), false);
  const sent = JSON.parse(posted) as { reveal_phone_number?: boolean; organization_num_employees_ranges?: string[] };
  assert.equal(sent.reveal_phone_number, undefined);
  assert.deepEqual(sent.organization_num_employees_ranges, [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);
});

test("held cards stay out of send lists, Coco, and expiry, and other unreviewed cards still expire", () => {
  const open = deskCompany({ review: "unreviewed", cocoDraft: "pending" });
  const held = deskCompany({ review: "held", revealOn: "2026-12-01", cocoDraft: undefined });
  assert.equal(leadOnDesk(open), true);
  assert.equal(leadOnDesk(held), false);
  assert.equal(leadsForCounts([open, held]).length, 1);
  assert.deepEqual(
    companiesForLeadLists([open, held], true).map((row) => row.review),
    ["unreviewed"],
  );
  const checked = deskCompany({ review: "unreviewed", cocoDraft: "checked" });
  assert.equal(leadOnDefaultView(checked), true);
  assert.equal(leadOnDefaultView({ ...checked, review: "held" }), false);
  assert.equal(predraftBlock(deskCompany({ review: "held", filedOn: "2026-12-09", cocoDraft: undefined }), new Map(), [], "2026-12-09"), "skipped");
  assert.notEqual(
    predraftBlock(deskCompany({ review: "unreviewed", filedOn: "2026-12-09", cocoDraft: undefined, hunterScore: 40 }), new Map(), [], "2026-12-09"),
    "skipped",
  );

  const old = "2026-11-01";
  const expired = applyReviewExpiry(
    [
      { id: "open", review: "unreviewed" as const, filedOn: old },
      { id: "held", review: "held" as const, filedOn: old, revealOn: "2026-12-01" },
      { id: "approved", review: "approved" as const, filedOn: old },
    ],
    "2026-12-09",
    5,
  );
  assert.equal(expired.expired, 1);
  assert.equal(expired.companies[0]?.review, "expired-unreviewed");
  assert.equal(expired.companies[1]?.review, "held");
  assert.equal(expired.companies[1]?.revealOn, "2026-12-01");
  assert.equal(expired.companies[2]?.review, "approved");
  assert.equal(contactReadyFiledToday([open, { ...open, id: "C-2", review: "held", domain: "other.example" }], "2026-12-01"), 1);
});

test("the read counts held cards for today and the month", () => {
  const counts = heldCardCounts(
    [
      { review: "held", filedOn: "2026-12-09" },
      { review: "held", filedOn: "2026-12-02" },
      { review: "unreviewed", filedOn: "2026-12-09" },
      { review: "held", filedOn: "2026-11-19", isTestCard: true },
    ],
    "2026-12-09",
  );
  assert.deepEqual(counts, { today: 1, month: 2 });
});

test("segment tags use the code default when the brief key has no order, and the stored order when it does", () => {
  assert.equal(HUNTER_BRIEF_DERIVATION_KEY, "unearth:hunter:brief-derivation");
  const fromEmpty = segmentMapFromRaw(DEFAULT_BRIEF_DERIVATION);
  assert.deepEqual(fromEmpty, defaultSegmentMap());
  assert.deepEqual(fromEmpty.order, ["ab-drive", "tech", "growth", "distributed", "energy"]);
  assert.deepEqual(fromEmpty.boosters, ["purpose", "outdoor"]);
  const input = {
    place: "Calgary, Canada",
    industry: "energy",
    keywords: ["outdoor retreat"],
    signalIds: ["purpose"],
    title: "Chief People Officer",
    headcount: 120,
    fitBand: "strong",
  };
  const tagged = segmentTagsFor(input, fromEmpty);
  assert.equal(tagged.tags.segment, "ab-drive");
  assert.equal(tagged.tags.titleClass, "people");
  assert.equal(tagged.tags.sizeBand, "51-200");
  assert.equal(tagged.tags.country, "Canada");
  assert.equal(tagged.tags.fitBand, "strong");
  assert.equal(tagged.boosterPoints, 8);
  const stored = segmentMapFromRaw({ order: ["energy", "ab-drive"], boosters: ["outdoor"] });
  const overridden = segmentTagsFor(input, stored);
  assert.equal(overridden.tags.segment, "energy");
  assert.equal(overridden.boosterPoints, 4);
  assert.equal(segmentTagsFor({ industry: "civic", title: "Analyst" }).tags.segment, "unassigned");

  const heldFile = fileHunterCards([], [hunterCard({ holdForPush: true })], { today: "2026-12-09" });
  assert.equal(heldFile.filed, 1);
  assert.equal(heldFile.companies[0]?.review, "held");
  assert.equal(heldFile.companies[0]?.cocoDraft, undefined);
  assert.equal(heldFile.companies[0]?.segmentTags?.segment, "ab-drive");
  assert.equal(heldFile.companies[0]?.segmentTags?.titleClass, "people");
  assert.equal(heldFile.companies[0]?.segmentTags?.sizeBand, "51-200");
  assert.equal(heldFile.companies[0]?.segmentTags?.country, "Canada");
  assert.equal(heldFile.companies[0]?.hunterScore, 48);
  assert.equal(heldFile.companies[0]?.apolloSearchPersonId, "person-1");
  assert.equal(heldFile.companies[0]?.source, "hunter");
  assert.equal(heldFile.companies[0]?.capturedOn, "2026-12-09");
  assert.equal(heldFile.companies[0]?.filedOn, "2026-12-09");

  const mappedFile = fileHunterCards([], [hunterCard()], {
    today: "2026-12-09",
    segmentMap: stored,
  });
  assert.equal(mappedFile.companies[0]?.review, "unreviewed");
  assert.equal(mappedFile.companies[0]?.cocoDraft, "pending");
  assert.equal(mappedFile.companies[0]?.segmentTags?.segment, "energy");
  assert.equal(mappedFile.companies[0]?.hunterScore, 44);
});

test("a held reveal keeps the reveal date and does not request a phone", () => {
  const person = {
    id: "person-1",
    name: "Ada North",
    title: "Head of People",
    email: "ada@northwind.example",
    emailStatus: "verified",
    updatedOn: "2026-06-01",
    organizationName: "Northwind Example",
    organizationDomain: "northwind.example",
  };
  const held = applyApolloContact(deskCompany({ review: "held", email: "", emailSource: "", revealOn: "2026-12-01" }), person, "2026-12-09");
  assert.equal(held.revealOn, "2026-12-01");
  assert.equal(held.review, "held");
  const first = applyApolloContact(deskCompany({ review: "held", email: "", emailSource: "" }), person, "2026-12-09");
  assert.equal(first.revealOn, "2026-12-09");
  const open = applyApolloContact(deskCompany({ review: "unreviewed", email: "", emailSource: "" }), person, "2026-12-09");
  assert.equal(open.revealOn, undefined);
});

function shiftDate(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function dateWithWeekdaysLeft(target: number) {
  let cursor = "2026-01-01";
  for (let step = 0; step < 900; step += 1) {
    if (isEdmontonWeekday(cursor) && weekdaysLeftInCycle(cursor) === target) return cursor;
    cursor = shiftDate(cursor, 1);
  }
  return "";
}

test("after 19 Dec the weekday cap is 0 on a weekend and min(125, floor(remaining / weekdays left)) on a weekday", () => {
  assert.equal(HUNTER_WEEKDAY_CAP_CEILING_DEFAULT, 125);
  assert.equal(hunterWeekdayCapCeiling(), 125);
  assert.equal(isEdmontonWeekday("2026-12-20"), false);
  assert.equal(withinWorkingHours(new Date("2026-12-20T19:00:00.000Z")), true);
  assert.equal(dailyRevealCap({ today: "2026-12-20", peopleFirst: true, remaining: 2500 }), 0);
  assert.equal(dailyRevealCap({ today: "2026-12-20", peopleFirst: false, remaining: 2500 }), 0);

  const twenty = dateWithWeekdaysLeft(20);
  assert.ok(twenty);
  assert.equal(weekdayRevealCap({ today: twenty, remaining: 2500, ceiling: 125 }), 125);
  assert.equal(dailyRevealCap({ today: twenty, peopleFirst: true, remaining: 2500, pushEnd: shiftDate(twenty, -1) }), 125);

  const twentyTwo = dateWithWeekdaysLeft(22);
  assert.ok(twentyTwo);
  assert.equal(weekdayRevealCap({ today: twentyTwo, remaining: 2500, ceiling: 125 }), Math.min(125, Math.floor(2500 / 22)));
  let remaining = 2500;
  let total = 0;
  let cursor = twentyTwo;
  const resetOn = cycleBounds(twentyTwo).resetOn;
  while (cursor < resetOn) {
    const cap = weekdayRevealCap({ today: cursor, remaining, ceiling: 125 });
    total += cap;
    remaining -= cap;
    cursor = shiftDate(cursor, 1);
  }
  assert.ok(total <= 2500);
  assert.ok(total > 0);
  assert.equal(remaining, 2500 - total);

  const roomy = dateWithWeekdaysLeft(10);
  assert.equal(weekdayRevealCap({ today: roomy, remaining: 2500, ceiling: 125 }), 125);
  assert.equal(weekdayRevealCap({ today: roomy, remaining: 2500, ceiling: 125, lowerCaps: [40] }), 40);
  assert.equal(weekdayRevealCap({ today: roomy, remaining: 2500, ceiling: 125, lowerCaps: [400] }), 125);
  assert.equal(weekdayRevealCap({ today: roomy, remaining: 2500, ceiling: 125, lowerCaps: [0] }), 0);
  assert.equal(cycleHardStop(2500) ? 0 : weekdayRevealCap({ today: roomy, remaining: 2500, ceiling: 125 }), 0);
  assert.equal(weekdayRevealCap({ today: roomy, remaining: 0, ceiling: 125 }), 0);
  assert.equal(dailyRevealCap({ today: "2026-12-21", peopleFirst: false, remaining: 2500 }), weekdayRevealCap({ today: "2026-12-21", remaining: 2500 }));
});
