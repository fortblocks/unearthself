import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  COMPLIANCE_ARCHIVE_KEYS,
  PRESERVED_SENT_CARD_IDS,
  STATE_PER_APOLLO_BASIS,
  SUITE_RENTAL_SUPPRESSION,
  appendConsentRecord,
  assessCompliance,
  deletionAllowed,
  parseSuiteSuppression,
  queueContacts,
  roleIsRelevant,
  type ComplianceLists,
  type ContactRow,
} from "./compliance-gate.ts";

const ON = "2026-12-17";

const sentCards = PRESERVED_SENT_CARD_IDS.map((cardId, index) => ({
  cardId,
  domain: `sent-${index}.example`,
  email: `person@sent-${index}.example`,
}));

function lists(extra: Partial<ComplianceLists> = {}): ComplianceLists {
  return { sentCards, sendLog: [], dnc: [], optOuts: [], ...extra };
}

function canada(over: Partial<ContactRow> = {}): ContactRow {
  return {
    domain: "northwind.example",
    email: "ada@northwind.example",
    country: "Canada",
    campaignId: "brief:ca-bcorp",
    title: "Director of People",
    emailSource: "Public page",
    emailSourceDate: "2026-12-01",
    publicationUrl: "https://northwind.example/team",
    noUnsolicitedStatement: "yes",
    roleRelevanceNote: "People lead for the team a retreat is offered to.",
    ...over,
  };
}

test("a Canadian draft keeps the six consent fields, and a gap or a refusal rules the row out", () => {
  const ready = assessCompliance(canada(), lists(), "drafted", ON);
  assert.equal(ready.draft, true);
  assert.equal(ready.fields.email_source, "Public page");
  assert.equal(ready.fields.email_source_date, "2026-12-01");
  assert.equal(ready.fields.publication_url, "https://northwind.example/team");
  assert.equal(ready.fields.no_refusal_check, "no statement found");
  assert.equal(ready.fields.title, "Director of People");
  assert.equal(ready.fields.role_relevance_note, "People lead for the team a retreat is offered to.");
  assert.equal(ready.stamps.suppression_check_drafted, `${ON} clear`);

  const apollo = assessCompliance(canada({
    emailSource: "",
    publicationUrl: "",
    apolloOnly: true,
    emailSourceDate: "2026-12-02",
  }), lists(), "reserved", ON);
  assert.equal(apollo.draft, true);
  assert.equal(apollo.fields.email_source, "Apollo");
  assert.equal(apollo.fields.publication_url, "");

  const refusal = assessCompliance(canada({ noUnsolicitedStatement: "no" }), lists(), "drafted", ON);
  assert.equal(refusal.draft, false);
  assert.equal(refusal.reason, "no unsolicited email");

  const role = assessCompliance(canada({ title: "Account Executive" }), lists(), "drafted", ON);
  assert.equal(role.draft, false);
  assert.equal(role.reason, "role not relevant");

  const gap = assessCompliance(canada({ roleRelevanceNote: "" }), lists(), "drafted", ON);
  assert.equal(gap.draft, false);
  assert.match(gap.reason, /role_relevance_note/);
});

test("a United States row carries the Apollo state and does not need the Canadian fields", () => {
  const ready = assessCompliance(canada({
    country: "United States",
    campaignId: "brief:tech",
    statePerApollo: "Washington",
    emailSource: "",
    publicationUrl: "",
    noUnsolicitedStatement: "",
    roleRelevanceNote: "",
  }), lists(), "reserved", ON);
  assert.equal(ready.draft, true);
  assert.equal(ready.fields.state_per_apollo, "Washington");
  assert.equal(ready.fields.email_source, "");
  assert.equal(STATE_PER_APOLLO_BASIS, "Company state per Apollo");

  const missing = assessCompliance(canada({
    country: "United States",
    statePerApollo: "",
  }), lists(), "reserved", ON);
  assert.equal(missing.draft, false);
  assert.equal(missing.reason, "state per Apollo missing");

  const label = assessCompliance(canada({
    country: "United States",
    statePerApollo: STATE_PER_APOLLO_BASIS,
  }), lists(), "reserved", ON);
  assert.equal(label.draft, false);
});

test("do-not-contact, opt-out, and already-sent rows are never drafted, at each of the three checks", () => {
  const row = canada();
  const dnc = assessCompliance(row, lists({ dnc: [{ domain: "northwind.example", email: "" }] }), "reserved", ON);
  assert.equal(dnc.draft, false);
  assert.equal(dnc.reason, "do not contact");
  assert.equal(dnc.stamps.suppression_check_reserved, `${ON} dnc`);

  const again = assessCompliance(row, lists({ dnc: [{ domain: "other.example", email: "ada@northwind.example" }] }), "pre_send", ON, dnc.stamps);
  assert.equal(again.draft, false);
  assert.equal(again.stamps.suppression_check_reserved, `${ON} dnc`);
  assert.equal(again.stamps.suppression_check_pre_send, `${ON} dnc`);

  const opted = { domain: "northwind.example", email: "ada@northwind.example" };
  for (const campaignId of ["brief:tech", "brief:ca-bcorp", "brief:us-bcorp", "brief:open"]) {
    const decision = assessCompliance(canada({ campaignId, email: "bob@northwind.example" }), lists({ optOuts: [opted] }), "drafted", ON);
    assert.equal(decision.draft, false, campaignId);
    assert.equal(decision.reason, "opt-out");
  }
  const suiteLane = assessCompliance(canada({ lane: "suite", campaignId: "suite", email: "bob@northwind.example" }), lists({ optOuts: [opted] }), "pre_send", ON);
  assert.equal(suiteLane.draft, false);
  assert.equal(suiteLane.reason, "opt-out");

  const sent = assessCompliance(canada({ domain: "sent-0.example", email: "new@sent-0.example" }), lists(), "drafted", ON);
  assert.equal(sent.draft, false);
  assert.equal(sent.dedupe, "sent");

  const logged = assessCompliance(canada(), lists({ sendLog: [{ domain: "elsewhere.example", email: "ada@northwind.example" }] }), "pre_send", ON);
  assert.equal(logged.draft, false);
  assert.equal(logged.dedupe, "send-log");
  assert.equal(logged.stamps.suppression_check_pre_send, `${ON} already-sent`);
});

test("a short sent-card set fails closed, and the three checks stay idempotent when the row is clear", () => {
  const short = sentCards.filter((card) => card.cardId !== "C-1266");
  const held = assessCompliance(canada(), lists({ sentCards: short }), "reserved", ON);
  assert.equal(held.draft, false);
  assert.equal(held.dedupe, "incomplete-sent-set");

  const first = assessCompliance(canada(), lists(), "reserved", ON);
  const second = assessCompliance(canada(), lists(), "reserved", ON, first.stamps);
  assert.deepEqual(second.stamps, first.stamps);
  const drafted = assessCompliance(canada(), lists(), "drafted", ON, second.stamps);
  const pre = assessCompliance(canada(), lists(), "pre_send", "2026-12-18", drafted.stamps);
  assert.equal(pre.draft, true);
  assert.equal(pre.stamps.suppression_check_reserved, `${ON} clear`);
  assert.equal(pre.stamps.suppression_check_drafted, `${ON} clear`);
  assert.equal(pre.stamps.suppression_check_pre_send, "2026-12-18 clear");
});

test("dedupe covers the suite-rental list by domain and email, and only one person is queued per company", () => {
  const suite = assessCompliance(canada({ domain: "wsp.com", email: "people@wsp.com" }), lists(), "reserved", ON);
  assert.equal(suite.draft, false);
  assert.equal(suite.dedupe, "suite");

  const shunda = assessCompliance(canada({ domain: "shunda.ca", email: "other@shunda.ca" }), lists(), "drafted", ON);
  assert.equal(shunda.draft, false);

  const ownLane = assessCompliance(canada({ lane: "suite", campaignId: "suite", domain: "fresh.example" }), lists(), "drafted", ON);
  assert.equal(ownLane.draft, false);
  assert.match(ownLane.reason, /own list/);

  const queued = queueContacts([
    canada(),
    canada({ email: "blair@northwind.example" }),
    canada({ domain: "other.example", email: "blair@other.example" }),
  ], lists(), "reserved", ON);
  assert.equal(queued[0]?.draft, true);
  assert.equal(queued[1]?.draft, false);
  assert.equal(queued[1]?.reason, "one person per company");
  assert.equal(queued[2]?.draft, true);
});

test("consent history and the compliance archives are kept, never deleted", () => {
  const original = [{ id: "consent-1" }];
  const same = appendConsentRecord(original, { id: "consent-1" });
  const added = appendConsentRecord(same, { id: "consent-2" });
  assert.equal(original.length, 1);
  assert.equal(same.length, 1);
  assert.equal(added.length, 2);
  assert.deepEqual(added[0], original[0]);

  for (const key of COMPLIANCE_ARCHIVE_KEYS) assert.equal(deletionAllowed(key), false);
  assert.equal(deletionAllowed("consent-history"), false);
  assert.equal(deletionAllowed("opt-outs"), false);

  const source = readFileSync(new URL("./compliance-gate.ts", import.meta.url), "utf8");
  assert.equal(source.includes("process.env"), false);
  assert.equal(source.includes("fetch("), false);
  assert.equal(source.includes("@upstash"), false);
});

test("the suite file is domains and the published inbox only", () => {
  const csv = readFileSync(new URL("../data/suite-rental-suppression.csv", import.meta.url), "utf8");
  assert.deepEqual(parseSuiteSuppression(csv), SUITE_RENTAL_SUPPRESSION);
  assert.equal(csv.includes("kranenborg"), false);
  assert.equal(csv.includes("named_contact"), false);
  assert.equal(csv.includes("proof_"), false);
  assert.deepEqual(SUITE_RENTAL_SUPPRESSION.map((entry) => entry.domain), [
    "grindstonepaving.com",
    "wilcosouthwest.ca",
    "pidherneys.com",
    "wsp.com",
    "shunda.ca",
    "poweringresults.ca",
  ]);
  assert.equal(SUITE_RENTAL_SUPPRESSION.find((entry) => entry.domain === "shunda.ca")?.email, "admin@shunda.ca");
});

test("buyer titles match the people, culture, and senior-team rule", () => {
  assert.equal(roleIsRelevant("Director of People"), true);
  assert.equal(roleIsRelevant("VP of Sales"), false);
  assert.equal(roleIsRelevant("Founder"), true);
  assert.equal(roleIsRelevant("Head of L&D"), true);
  assert.equal(roleIsRelevant("Chief Executive Officer"), true);
  assert.equal(roleIsRelevant("Workplace Experience Lead"), true);
});
