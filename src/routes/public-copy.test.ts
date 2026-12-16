import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(path: string) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const bootcamp = source("./bootcamp.tsx");
const teams = source("./for.teams.tsx");
const families = source("./for.families.tsx");
const privateGroups = source("./for.private-groups.tsx");
const crews = source("./for.crews.tsx");
const friends = source("./for.friends.tsx");
const about = source("./about.tsx");
const spring = source("./spring.tsx");
const home = source("./index.tsx");
const bookPanel = source("../components/booking/BookPanel.tsx");
const footer = source("../components/site/SiteChrome.tsx");
const runeTape = source("../components/site/RuneTape.tsx");
const runeCards = source("../components/site/RuneCards.tsx");
const audience = source("../components/site/AudiencePage.tsx");

test("shared footer carries the Drumheller address and phone above hello", () => {
  const connect = footer.slice(footer.indexOf("Connect"));
  const addressAt = connect.indexOf("356 4 St. W,");
  const localityAt = connect.indexOf("Drumheller, AB, T0J 0Y3");
  const phoneAt = connect.indexOf("+1 (403) 823-4567");
  const helloAt = connect.indexOf("hello@unearthself.xyz");
  assert.ok(addressAt > -1 && localityAt > addressAt && phoneAt > localityAt && helloAt > phoneAt);
  assert.equal(connect.includes("tel:+14038234567"), true);
  assert.equal(footer.includes("Add address and phone number"), false);
  assert.equal(runeTape.includes("A door, if you are looking"), false);
});

test("booking panel keeps the form and only changes the specified labels", () => {
  assert.equal(bookPanel.includes("Hold a date for a group of 6 to 24."), true);
  assert.equal(bookPanel.includes("6 to 30"), false);
  assert.equal(
    bookPanel.includes("Book an appointment or add a body treatment, or Thermal Therapy session to your stay."),
    true,
  );
  assert.equal(bookPanel.includes("Ask about one of our four on-site apartment suites"), true);
  assert.equal(
    bookPanel.includes("Additional nearby accommodation available through our hotel partner, Canalta."),
    true,
  );
  assert.equal(bookPanel.includes("Submit Inquiry"), true);
  assert.equal(bookPanel.includes(">Hold a date<"), false);
  assert.equal(
    bookPanel.includes(
      "6–24 people · 3-day, 2-night expedition · Extend your Badlands adventure with optional extra days · No payment until confirmed.",
    ),
    true,
  );
  assert.equal((bookPanel.match(/6–24 people · 3-day, 2-night expedition/g) ?? []).length, 1);
  assert.equal(bookPanel.includes("sendEnquiryAlert"), true);
  assert.equal(bookPanel.includes('min={6}'), true);
  assert.equal(bookPanel.includes("max={24}"), true);
  assert.match(bookPanel, />\s*Guest\s*</);
  assert.match(bookPanel, />\s*Member\s*</);
  assert.equal(
    bookPanel.includes("Add a treatment from Treatments and Thermal Circuit. The + on each line puts it here."),
    true,
  );
});

test("bootcamp copy matches the locked brief", () => {
  assert.match(
    bootcamp,
    /A 3 day 2 night expedition in the Canadian Badlands for groups of 6 to 24\. Land, PACE, recovery at Basecamp\. Drumheller\./,
  );
  assert.equal(bootcamp.includes("The expedition, in Drumheller"), false);
  assert.equal(bootcamp.includes(">The expedition<"), true);
  assert.match(bootcamp, /navigates challenges, discovers new perspectives/);
  assert.equal(bootcamp.includes("A few days on the land."), true);
  assert.equal(bootcamp.includes("A few days on the land, for a group."), false);
  assert.match(bootcamp, /Play, Adaptability, Connection and Experience/);
  assert.equal(bootcamp.includes('v: "2 nights 3 days"'), true);
  assert.equal(bootcamp.includes("+ options to extend"), true);
  assert.equal(bootcamp.includes("2–5"), false);
  assert.equal(bootcamp.includes("two to five"), false);
  assert.equal(bootcamp.includes('to: "/for/families"'), true);
  assert.equal(bootcamp.includes('to: "/for/private-groups"'), true);
  assert.equal(bootcamp.includes('to: "/for/crews"'), false);
  assert.equal(bootcamp.includes('to: "/for/friends"'), false);
  assert.equal(bootcamp.includes("The discovery is in the journey"), true);
  assert.equal(bootcamp.includes("aria-expanded"), true);
  assert.equal(bootcamp.includes('aria-haspopup="dialog"'), true);
  assert.equal(bootcamp.includes("PACE is the path. Unearth Self is the purpose."), true);
  assert.equal(bootcamp.includes("on the wall at Basecamp"), false);
  assert.equal(bootcamp.includes("that sequence is held."), true);
  assert.match(bootcamp, /TrailQuest is your digital expedition companion/);
  assert.equal(bootcamp.includes("There is no guest-facing AI coach"), false);
  assert.equal(bootcamp.includes(">Stay<"), true);
  assert.equal(bootcamp.includes(">Restore<"), true);
  assert.equal(bootcamp.includes("Explore Haven"), true);
  assert.equal(bootcamp.includes("Explore Basecamp"), false);
  assert.equal(bootcamp.includes("Haven, then Canalta"), false);
  assert.equal(bootcamp.includes("Plan your expedition."), true);
  assert.equal(bootcamp.includes("Start a conversation"), true);
  assert.equal(bootcamp.includes('to="/book/retreat"'), true);
  assert.equal(bootcamp.includes("Talk to us"), false);
  assert.equal(bootcamp.includes("6 to 24 people. Two to five days."), false);
  assert.equal(runeCards.includes('name: "Experience"') || bootcamp.includes('name: "Experience"'), true);
  assert.equal(bootcamp.includes('name: "Experience"'), true);
  assert.equal(runeCards.includes("Four principles. Each stands on its own. Each layers on the last."), true);
  assert.equal(runeCards.includes("embodied presence"), true);
});

test("duration lock on the other public pages only changes the old fact", () => {
  assert.match(about, /three days and two nights on the land, for a group of six to twenty-four/);
  assert.equal(about.includes("two to five days"), false);
  assert.match(spring, /a three-day, two-night expedition in Drumheller, and we are taking enquiries/);
  assert.equal(spring.includes('v: "3 days / 2 nights"'), true);
  assert.equal(spring.includes("2–5"), false);
  assert.equal(spring.includes("2 to 5"), false);
  assert.match(home, /Groups of 6–24/);
  assert.equal(home.includes("6–30"), false);
  assert.equal(home.includes("6 to 30"), false);
});

test("audience routes, redirects and practical summary", () => {
  assert.match(families, /createFileRoute\("\/for\/families"\)/);
  assert.match(privateGroups, /createFileRoute\("\/for\/private-groups"\)/);
  assert.match(crews, /redirect\(\{ to: "\/for\/families", statusCode: 301 \}\)/);
  assert.match(friends, /redirect\(\{ to: "\/for\/private-groups", statusCode: 301 \}\)/);
  assert.equal(crews.includes("component:"), false);
  assert.equal(friends.includes("component:"), false);
  for (const page of [teams, families, privateGroups]) {
    assert.match(page, /6–24 people/);
    assert.match(page, /three-day, two-night expedition/);
    assert.equal(page.includes("2 to 5"), false);
    assert.equal(page.includes("two to five"), false);
  }
  assert.match(teams, /More than another offsite/);
  assert.match(families, /More than a family getaway/);
  assert.match(privateGroups, /More than a group getaway/);
  assert.match(privateGroups, /word="Private groups"/);
  assert.match(audience, /Group size/);
  assert.match(audience, /3 days \/ 2 nights/);
  assert.match(audience, /The Haven \+ Canalta \(nearby hotel partner\)/);
  assert.match(audience, /The discovery is in the journey\./);
  assert.match(audience, /to="\/book\/retreat"/);
  assert.match(audience, /Make more of your stay/);
  assert.match(audience, /to: "\/builder" \| "\/haven"/);
  assert.match(audience, /Explore bootcamp/);
  assert.equal(audience.includes("quote"), false);
  assert.equal(teams.includes('to: "/builder"'), true);
  assert.equal(teams.includes('to: "/haven"'), true);
  assert.match(teams, /title: "Experience"|title: "Presence"/);
  assert.equal(families.includes('title: "Self-awareness"'), true);
  assert.equal(privateGroups.includes('title: "Self-discovery"'), true);
  assert.equal(bootcamp.includes("Wisdom"), false);
  assert.equal(runeCards.includes("Wisdom"), false);
});
