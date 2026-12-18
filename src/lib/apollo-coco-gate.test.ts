import assert from "node:assert/strict";
import test from "node:test";
import { apolloLegalLines, reconciledApolloCasl } from "./apollo-consent.ts";
import { buyerCheckInput, buyerJudgmentPrompt } from "./buyer-judgment.ts";
import { PRESERVED_SENT_CARD_IDS, assessCompliance, type ComplianceLists } from "./compliance-gate.ts";
import { contactFromCompany } from "./compliance-route.ts";
import { isSourcedFact, noHookLetter } from "./coco-letter.ts";
import { approvableLetter } from "./coco-predraft.ts";
import { companyCountry, countryHoldReason, statedCountry } from "../data/hunter-profile.ts";
import { planArcherFeed } from "./hunter-feed.ts";
import { ownCountryDecision, stampSearchIndustry } from "./hunter-campaign.ts";
import { applyHunterApolloEmail } from "./hunter-consent.ts";
import { apolloCaslBasis, titleFitsBuyerRole } from "./hunter-phase.ts";
import { consentDesk } from "./lead-consent.ts";
import { coerceIndustry, type Company } from "./lead-score.ts";
import { cardBriefSegment } from "./leads-hunter.ts";

const PULLED = "2026-12-17";
const ON = "2026-12-18";

const sentCards = PRESERVED_SENT_CARD_IDS.map((cardId, index) => ({
  cardId,
  domain: `sent-${index}.example`,
  email: `person@sent-${index}.example`,
}));

function lists(): ComplianceLists {
  return { sentCards, sendLog: [], dnc: [], optOuts: [] };
}

function card(over: Partial<Company> = {}): Company {
  return {
    id: "C-apollo",
    org: "Clearoute",
    domain: "clearoute.com",
    city: "Calgary",
    industry: "tech",
    sizeBand: "80-800",
    sourceUrl: "https://clearoute.com",
    why: "People team.",
    buyerName: "Ada North",
    buyerTitle: "Head of HR",
    email: "ada.north@clearoute.com",
    emailSource: "Apollo",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    filedOn: "2026-12-17",
    place: "Toronto, ON",
    review: "unreviewed",
    contactSource: "Apollo",
    apolloPersonId: "person-hr",
    apolloEmailStatus: "verified",
    contactRetrievedOn: PULLED,
    enrichment: "enriched",
    enrichmentOn: "2026-12-17",
    casl: apolloCaslBasis(PULLED, "Head of HR"),
    caslStatus: "recorded",
    consent: {
      country: "Canada",
      emailSource: "Apollo",
      apolloId: "person-hr",
      source: "person-hr",
      pulledOn: PULLED,
      recordedAt: "2026-12-17T15:00:00.000Z",
      writer: "hunter",
      wrote: ["emailSource"],
    },
    ...over,
  };
}

function decision(company: Company) {
  return assessCompliance(contactFromCompany(company), lists(), "drafted", ON);
}

test("Apollo people titles pass roleFit, and the stored basis fills the three legal lines", () => {
  for (const title of ["Head of HR", "HR Manager", "VP People & Culture", "Chief People Officer", "Office Manager"]) {
    const company = card({ buyerTitle: title, casl: apolloCaslBasis(PULLED, title) });
    assert.equal(titleFitsBuyerRole(title), true, title);
    assert.equal(reconciledApolloCasl(company)?.roleFit, true, title);
    const lines = apolloLegalLines(company);
    assert.equal(lines.checkedOn, PULLED, title);
    assert.equal(lines.noUnsolicitedStatement, "yes", title);
    assert.match(lines.roleFit, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), title);
    const desk = consentDesk(company);
    assert.equal(desk.lines.filter((line) => line.missing).map((line) => line.label).join(), "", title);
    const gate = decision(company);
    assert.equal(gate.draft, true, title);
    assert.equal(gate.fields.email_source, "Apollo", title);
    assert.equal(gate.fields.email_source_date, PULLED, title);
    assert.equal(gate.fields.no_refusal_check, "no statement found", title);
  }
});

test("a no-fact Apollo card is eligible for the no-hook letter, and a hooked card stays on the hooked path", () => {
  const quiet = card({ hook: undefined, signals: [] });
  assert.equal(isSourcedFact(quiet), false);
  assert.ok(noHookLetter(quiet));
  assert.ok(approvableLetter(quiet));
  assert.equal(decision(quiet).draft, true);

  const hooked = card({
    hook: {
      text: "The team met in Banff for a planning offsite.",
      sourceUrl: "https://clearoute.com/about",
      sourceDate: "2026-12-01",
      kind: "offsite",
    },
  });
  assert.equal(isSourcedFact(hooked), true);
  assert.equal(noHookLetter(hooked), null);
  assert.equal(decision(hooked).draft, true);
});

test("a missing pull date, a prohibition, a non-matching role, and a person's blank stay blocked", () => {
  const undated = card({
    casl: { ...apolloCaslBasis("", "Head of HR"), pulledOn: "" },
    contactRetrievedOn: "",
    apolloPulledOn: "",
    consent: {
      country: "Canada",
      emailSource: "Apollo",
      apolloId: "person-hr",
      source: "person-hr",
      recordedAt: "2026-12-17T15:00:00.000Z",
      writer: "hunter",
      wrote: ["emailSource"],
    },
  });
  assert.equal(apolloLegalLines(undated).noUnsolicitedStatement, "");
  assert.equal(decision(undated).draft, false);
  assert.match(decision(undated).reason, /email_source_date/);

  const refused = card({ casl: { ...apolloCaslBasis(PULLED, "Head of HR"), noUnsolicitedNotice: false } });
  assert.equal(apolloLegalLines(refused).noUnsolicitedStatement, "no");
  assert.equal(decision(refused).draft, false);
  assert.equal(decision(refused).reason, "no unsolicited email");

  for (const title of ["Account Executive", "Software Engineer"]) {
    const company = card({ buyerTitle: title, casl: apolloCaslBasis(PULLED, title) });
    assert.equal(titleFitsBuyerRole(title), false, title);
    assert.equal(reconciledApolloCasl(company)?.roleFit, false, title);
    assert.equal(apolloLegalLines(company).roleFit, "");
    const gate = decision(company);
    assert.equal(gate.draft, false, title);
    assert.equal(gate.reason, "role not relevant", title);
  }

  const staff = card({
    consent: {
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: PULLED,
      noUnsolicitedStatement: "yes",
      recordedAt: "2026-12-17T15:00:00.000Z",
      writer: "ada@example.com",
      wrote: ["emailSource", "checkedOn", "noUnsolicitedStatement"],
    },
  });
  assert.equal(consentDesk(staff).lines.some((line) => line.text === "Missing: role fit"), true);
  assert.equal(decision(staff).draft, false);
  assert.match(decision(staff).reason, /role_relevance_note/);
});

test("a hunter stamp fills blank Apollo lines and a second stamp of the same contact does not rewrite them", () => {
  const stored = card({ casl: apolloCaslBasis(PULLED, "Head of HR") });
  const stamped = applyHunterApolloEmail(stored, "2026-12-18T12:00:00.000Z");
  assert.equal(stamped.consent?.country === "Canada" ? stamped.consent.checkedOn : "", PULLED);
  assert.equal(stamped.consent?.country === "Canada" ? stamped.consent.noUnsolicitedStatement : "", "yes");
  assert.match(stamped.consent?.country === "Canada" ? stamped.consent.roleFit ?? "" : "", /Head of HR/);
  const again = applyHunterApolloEmail(stamped, "2026-12-18T13:00:00.000Z");
  assert.equal(again.consent?.recordedAt, stamped.consent?.recordedAt);
  assert.equal(again.consent?.history?.length, stamped.consent?.history?.length);
});

test("a real Apollo industry is kept, and briefSegment comes from the company's own segment", () => {
  const blank = stampSearchIndustry(
    {
      id: "blank",
      name: "Wellness Living",
      domain: "wellnessliving.com",
      website: "https://wellnessliving.com",
      place: "Vancouver, Canada",
      country: "Canada",
      state: "BC",
      orgCountry: "Canada",
      industry: "",
      employees: 80,
      revenue: null,
      latestFundingOn: "",
      latestFundingAmount: null,
      headcountGrowth: null,
      jobCount: null,
      jobTitles: [],
      keywords: [],
      technologies: [],
    },
    ["oil & energy"],
  );
  assert.equal(blank.industry, "");
  const software = stampSearchIndustry({ ...blank, industry: "computer software" }, ["oil & energy"]);
  assert.equal(software.industry, "computer software");
  assert.equal(coerceIndustry(software.industry), "tech");
  assert.equal(coerceIndustry("oil & energy"), "energy");

  const tagged = card({
    industry: "tech",
    apolloIndustry: "computer software",
    segmentTags: { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "Canada", fitBand: "" },
    lineage: { method: "apollo-campaign", query: "campaign:energy|queue:canada" } as Company["lineage"],
  });
  assert.equal(cardBriefSegment(tagged), "tech");
  const old = card({
    segmentTags: undefined,
    lineage: { method: "apollo-campaign", query: "campaign:energy|queue:canada" } as Company["lineage"],
  });
  assert.equal(cardBriefSegment(old), null);
});

test("stored country, a province, and an Apollo country are Canada or the United States, and a blank is not outside", () => {
  assert.equal(companyCountry({ apolloCountry: "Canada", place: "" }), "Canada");
  assert.equal(companyCountry({ country: "CA", place: "" }), "Canada");
  assert.equal(companyCountry({ apolloCountry: "CA", place: "" }), "Canada");
  assert.equal(companyCountry({ state: "ON", place: "London" }), "Canada");
  assert.equal(companyCountry({ place: "London, ON" }), "Canada");
  assert.equal(companyCountry({ state: "Ontario" }), "Canada");
  assert.equal(companyCountry({ state: "CA", place: "" }), "United States");
  assert.equal(companyCountry({ place: "CA" }), "unknown");
  assert.equal(countryHoldReason({ place: "CA" }), "country-unconfirmed");
  assert.equal(companyCountry({ place: "", city: "" }), "unknown");
  assert.equal(ownCountryDecision({ country: "", place: "", state: "" }), "hold");
  assert.equal(ownCountryDecision({ country: "CA", place: "" }), "keep");
  assert.equal(ownCountryDecision({ country: "", place: "London, ON", state: "ON" }), "keep");
  assert.equal(ownCountryDecision({ country: "Germany", place: "Berlin" }), "outside");
  assert.equal(ownCountryDecision({ country: "", place: "" }), "hold");

  const stored = card({ place: "", city: "Elsewhere", apolloCountry: "Canada", apolloState: "ON" });
  assert.equal(countryHoldReason(stored), null);
  assert.equal(statedCountry(stored), "Canada");
  const prompt = buyerJudgmentPrompt(buyerCheckInput({
    org: stored.org,
    domain: stored.domain,
    place: "",
    city: "Elsewhere",
    apolloCountry: "Canada",
    apolloState: "ON",
    industry: "computer software",
    role: "Head of HR",
  }));
  assert.match(prompt, /Country: Canada/);
  const blankPrompt = buyerJudgmentPrompt(buyerCheckInput({
    org: "Blank Co",
    domain: "blank.example",
    place: "",
    city: "",
    industry: "",
    role: "Head of HR",
  }));
  assert.match(blankPrompt, /Country: not stated/);
});

test("GET /api/hunter/archer returns an unresearched contact-ready card and does not flip its review", () => {
  const waiting = card({
    id: "waiting",
    domain: "waiting.example",
    place: "",
    city: "Elsewhere",
    apolloCountry: "Canada",
    segmentTags: undefined,
    review: "unreviewed",
  });
  const sourced = card({
    id: "sourced",
    domain: "sourced.example",
    review: "unreviewed",
    hook: {
      text: "The team met in Banff for a planning offsite.",
      sourceUrl: "https://clearoute.com/about",
      sourceDate: "2026-12-01",
      kind: "offsite",
    },
  });
  const open = card({
    id: "open",
    domain: "open.example",
    review: "unreviewed",
    enrichment: undefined,
    contactSource: "Public page",
    emailSource: "https://open.example/contact",
    apolloPersonId: "",
    apolloEmailStatus: "",
  });
  const held = card({ id: "held", domain: "held.example", review: "held", place: "Calgary, Canada" });
  const first = planArcherFeed({
    companies: [waiting, sourced, open, held],
    today: "2026-12-18",
    nightly: 48,
    perRun: 24,
  });
  assert.deepEqual(first.cards.map((row) => row.id), ["waiting", "held"]);
  const savedWaiting = first.companies.find((row) => row.id === "waiting");
  assert.equal(savedWaiting?.review, "unreviewed");
  assert.equal(savedWaiting?.fedOn, "2026-12-18");
  assert.equal(first.companies.find((row) => row.id === "held")?.review, "research");
  const second = planArcherFeed({
    companies: first.companies,
    today: "2026-12-18",
    nightly: 48,
    perRun: 24,
  });
  assert.equal(second.cards.some((row) => row.id === "waiting"), false);
});
