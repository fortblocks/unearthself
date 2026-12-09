import assert from "node:assert/strict";
import test from "node:test";
import { CONSENT_LEGACY_UNSTAMPED, consentDesk, consentFindingNarrows, consentSendRefusal, readConsentWrite } from "./lead-consent.ts";
import { edmontonToday } from "./lead-score.ts";

const canadaCard = { place: "Calgary, Alberta, Canada", city: "Calgary" };
const roleFit = "People Lead books team offsites.";
const checked = {
  country: "Canada" as const,
  checkedOn: "2026-12-01",
  noUnsolicitedStatement: "yes" as const,
  roleFit,
};
const stamp = { recordedAt: "2026-12-02T15:00:00.000Z", writer: "desk@unearthself.xyz" };

test("an Apollo email source passes and the desk line is exact", () => {
  const card = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", ...stamp } };
  assert.equal(consentSendRefusal(card), "");
  const line = consentDesk(card).lines.find((item) => item.label === "emailSource");
  assert.equal(line?.missing, false);
  assert.equal(line?.href, undefined);
  assert.equal(line?.text, "Email source: Apollo (risk accepted by Chris, 1 Dec)");
  const written = readConsentWrite(canadaCard, { ...checked, emailSource: " Apollo " });
  assert.equal(written.ok, true);
  if (written.ok) {
    assert.deepEqual(written.consent, {
      ...checked,
      emailSource: "Apollo",
      wrote: ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit"],
    });
  }
});

test("an https email source passes and the desk line is the link", () => {
  const card = { ...canadaCard, consent: { ...checked, emailSource: "https://northwind.example/team", ...stamp } };
  assert.equal(consentSendRefusal(card), "");
  const line = consentDesk(card).lines.find((item) => item.label === "emailSource");
  assert.equal(line?.href, "https://northwind.example/team");
  assert.equal(line?.text, "Published email URL: https://northwind.example/team");
  assert.equal(line?.missing, false);
  const written = readConsentWrite(canadaCard, { ...checked, emailSource: "https://northwind.example/team" });
  assert.equal(written.ok, true);
  if (written.ok && written.consent.country === "Canada") assert.equal(written.consent.emailSource, "https://northwind.example/team");
});

test("a missing email source stays on the desk and does not refuse Send", () => {
  const card = { ...canadaCard, consent: { ...checked } };
  assert.equal(consentSendRefusal(card), "");
  assert.equal(consentDesk(card).lines[0]?.text, "Missing: email source");
  const written = readConsentWrite(canadaCard, { ...checked });
  assert.equal(written.ok, false);
  if (!written.ok) assert.equal(written.field, "emailSource");
});

test("a bad email source stays off the record and does not refuse Send", () => {
  for (const emailSource of [
    "http://northwind.example/team",
    "apollo",
    "APOLLO",
    "not-a-url",
    "https://user:pass@northwind.example/team",
    "",
    "https://",
  ]) {
    const card = { ...canadaCard, consent: { ...checked, emailSource } };
    assert.equal(consentSendRefusal(card), "", emailSource);
    const written = readConsentWrite(canadaCard, { ...checked, emailSource });
    assert.equal(written.ok, false, emailSource);
    if (!written.ok) assert.equal(written.field, "emailSource", emailSource);
  }
});

test("a legacy publishedEmailUrl is read as the email source", () => {
  const card = {
    ...canadaCard,
    consent: { ...checked, publishedEmailUrl: "https://northwind.example/team", ...stamp },
  };
  assert.equal(consentSendRefusal(card), "");
  const line = consentDesk(card).lines.find((item) => item.label === "emailSource");
  assert.equal(line?.href, "https://northwind.example/team");
  assert.equal(line?.text, "Published email URL: https://northwind.example/team");
  assert.equal(line?.missing, false);
});

test("a missing date or role line stays on the desk and does not refuse Send", () => {
  const noDate = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", checkedOn: "" } };
  assert.equal(consentSendRefusal(noDate), "");
  assert.equal(consentDesk(noDate).lines.some((line) => line.text === "Missing: date checked"), true);
  const timestamp = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", checkedOn: "2026-12-01T00:00:00Z" } };
  assert.equal(consentSendRefusal(timestamp), "");
  const noRole = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", roleFit: "" } };
  assert.equal(consentSendRefusal(noRole), "");
  const blankRole = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", roleFit: "   " } };
  assert.equal(consentSendRefusal(blankRole), "");
  assert.equal(consentDesk(blankRole).lines.some((line) => line.text === "Missing: role fit"), true);
  assert.equal(readConsentWrite(canadaCard, { ...checked, emailSource: "Apollo", checkedOn: "2026-11-31" }).ok, false);
  assert.equal(readConsentWrite(canadaCard, { ...checked, emailSource: "Apollo", roleFit: "" }).ok, false);
  const future = readConsentWrite(canadaCard, { ...checked, emailSource: "Apollo", checkedOn: "2099-01-01" });
  assert.equal(future.ok, false);
  if (!future.ok) assert.equal(future.field, "checkedOn");
  const today = readConsentWrite(canadaCard, { ...checked, emailSource: "Apollo", checkedOn: edmontonToday() });
  assert.equal(today.ok, true);
});

test("a no on the unsolicited statement stays on the record and does not refuse Send", () => {
  const card = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", noUnsolicitedStatement: "no" as const } };
  assert.equal(consentSendRefusal(card), "");
  assert.equal(consentDesk(card).lines.some((line) => line.text === "No unsolicited statement: no"), true);
  const written = readConsentWrite(canadaCard, { ...checked, emailSource: "Apollo", noUnsolicitedStatement: "no" });
  assert.equal(written.ok, true);
  if (written.ok && written.consent.country === "Canada") assert.equal(written.consent.noUnsolicitedStatement, "no");
});

test("a United States card still requires a state and ignores the Canadian source", () => {
  const place = { place: "Denver, Colorado, United States", city: "Elsewhere" };
  assert.equal(consentSendRefusal(place), "Missing: state");
  assert.equal(consentDesk(place).lines[0]?.text, "Missing: state");
  const ready = { ...place, consent: { country: "United States" as const, state: "Colorado", ...stamp } };
  assert.equal(consentSendRefusal(ready), "");
  assert.equal(consentDesk(ready).lines[0]?.text, "State: Colorado");
  const written = readConsentWrite(place, { country: "United States", state: "co" });
  assert.equal(written.ok, true);
  if (written.ok) assert.deepEqual(written.consent, { country: "United States", state: "Colorado", wrote: ["state"] });
  const canadianShape = readConsentWrite(place, { ...checked, emailSource: "Apollo" });
  assert.equal(canadianShape.ok, false);
  if (!canadianShape.ok) assert.equal(canadianShape.field, "country");
});

test("a legacy unstamped Canadian card can send, and a United States card still needs the stamp", () => {
  const canada = { ...canadaCard, consent: { ...checked, emailSource: "Apollo" } };
  assert.equal(consentSendRefusal(canada), "");
  assert.equal(consentDesk(canada).recorded, true);
  assert.equal(consentDesk(canada).complete, false);
  const writerOnly = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", writer: "desk@unearthself.xyz" } };
  assert.equal(consentSendRefusal(writerOnly), "");
  const timeOnly = { ...canadaCard, consent: { ...checked, emailSource: "Apollo", recordedAt: stamp.recordedAt } };
  assert.equal(consentSendRefusal(timeOnly), "");
  const united = { place: "Denver, Colorado, United States", city: "Elsewhere", consent: { country: "United States" as const, state: "Colorado" } };
  assert.equal(consentSendRefusal(united), CONSENT_LEGACY_UNSTAMPED);
  const none = consentDesk(canadaCard);
  assert.equal(none.recorded, false);
  assert.equal(none.complete, false);
  const full = consentDesk({ ...canadaCard, consent: { ...checked, emailSource: "Apollo", ...stamp } });
  assert.equal(full.recorded, true);
  assert.equal(full.complete, true);
});

test("narrows is true for a no-unsolicited statement, an unpublished source, or an opt-out, and false otherwise", () => {
  const finding = {
    country: "Canada" as const,
    emailSource: "https://northwind.example/team",
    checkedOn: "2026-12-01",
    noUnsolicitedStatement: "yes" as const,
    roleFit,
  };
  const prior = "https://northwind.example/team";
  assert.equal(consentFindingNarrows({ finding, priorEmailSource: prior }), false);
  assert.equal(
    consentFindingNarrows({ finding: { ...finding, noUnsolicitedStatement: "no" }, priorEmailSource: prior }),
    true,
  );
  assert.equal(consentFindingNarrows({ finding, noUnsolicitedNotice: false, priorEmailSource: prior }), true);
  assert.equal(consentFindingNarrows({ finding, cardFlags: ["No unsolicited email"], priorEmailSource: prior }), true);
  assert.equal(consentFindingNarrows({ finding, priorEmailSource: "https://other.example/team" }), true);
  assert.equal(consentFindingNarrows({ finding, priorEmailSource: prior, optedOut: true }), true);
  assert.equal(consentFindingNarrows({ finding, priorEmailSource: "Apollo", optedOut: false }), false);
});

test("an unknown country is not a consent refusal, and any other country still is", () => {
  assert.equal(consentSendRefusal({ place: "", city: "Elsewhere" }), "");
  assert.equal(consentDesk({ place: "", city: "Elsewhere" }).lines[0]?.text, "The card's country is unknown.");
  assert.equal(consentDesk({ place: "", city: "Elsewhere" }).complete, false);
  assert.equal(consentSendRefusal({ place: "Berlin, Germany", city: "Elsewhere" }), "This card is outside Canada and the United States.");
  assert.equal(readConsentWrite({ place: "", city: "Elsewhere" }, { ...checked, emailSource: "Apollo" }).ok, false);
  assert.equal(readConsentWrite({ place: "Berlin, Germany", city: "Elsewhere" }, { ...checked, emailSource: "Apollo" }).ok, false);
});
