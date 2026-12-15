import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CLASS_OFFERINGS } from "./basecampClasses.ts";
import { TEMPORARY_IMAGES } from "./basecampImages.ts";
import { BASECAMP_OFFERINGS } from "./basecampOfferings.ts";
import { HOME_BANNER_KICKER } from "./basecampPages.ts";
import { HOST_FIELDS, OPTIONAL_WORKSHOP_SPACES, PRIMARY_SPACES, VENUE_FIELDS } from "./basecampSpaces.ts";

test("the five offerings keep the working-draft order, copy and links", () => {
  assert.deepEqual(
    BASECAMP_OFFERINGS.map((offering) => [offering.title, offering.to, offering.linkLabel, offering.comingSoon ?? false]),
    [
      ["Treatments & Thermal Circuit", "/basecamp/treatments", "Explore wellness", false],
      ["Classes & Workshops", "/basecamp/classes", "Explore classes", false],
      ["Adventure-Wellness Packages", "/packages", "Explore packages", false],
      ["Host a Workshop", "/basecamp/host-a-workshop", "Explore hosting options", true],
      ["Private Venue Rentals", "/basecamp/venue-rentals", "Explore venue rentals", false],
    ],
  );
  assert.equal(BASECAMP_OFFERINGS[2]?.secondary?.to, "/builder");
  assert.equal(BASECAMP_OFFERINGS[2]?.secondary?.label, "Build retreat");
  assert.match(BASECAMP_OFFERINGS[0]?.summary ?? "", /Thermal Therapy Circuit/);
  assert.match(BASECAMP_OFFERINGS[1]?.summary ?? "", /coming soon/i);
  assert.match(BASECAMP_OFFERINGS[2]?.summary ?? "", /Retreat Builder/);
  assert.match(BASECAMP_OFFERINGS[3]?.summary ?? "", /instructor, practitioner or facilitator/);
  assert.match(BASECAMP_OFFERINGS[4]?.summary ?? "", /corporate gatherings and seminars/);
});

test("temporary images are the lounge and reception stand-ins", () => {
  assert.deepEqual(
    TEMPORARY_IMAGES.map((image) => [image.id, image.src, image.replaces]),
    [
      ["thermal-circuit", "/images/basecamp/lounge.jpg", "thermal-circuit-from-lounge-TEMP"],
      ["treatment-space", "/images/basecamp/reception.jpg", "treatment-space-from-reception-TEMP"],
    ],
  );
  for (const image of TEMPORARY_IMAGES) {
    assert.match(image.alt, /\(temporary image\)$/);
  }
  const landing = readFileSync(new URL("../components/basecamp/BasecampLanding.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../components/basecamp/TreatmentMenu.tsx", import.meta.url), "utf8");
  assert.match(landing, /TEMP IMAGE:/);
  assert.match(menu, /TEMP IMAGE:/);
});

test("classes stay an empty template until a class is confirmed", () => {
  assert.deepEqual(CLASS_OFFERINGS, []);
  const page = readFileSync(new URL("../components/basecamp/ClassesPage.tsx", import.meta.url), "utf8");
  assert.match(page, /Coming soon/);
  assert.match(page, /name="class date"/);
  assert.match(page, /name="class name"/);
  assert.match(page, /name="class description"/);
  assert.match(page, /name="time"/);
  assert.match(page, /name="price"/);
  assert.match(page, /name="booking"/);
  assert.doesNotMatch(page, /sendEnquiryAlert/);
});

test("workshop and venue pages keep unconfirmed details as placeholders", () => {
  assert.deepEqual(
    PRIMARY_SPACES.map((space) => space.name),
    ["The Studio", "The Commons", "The Well"],
  );
  const host = readFileSync(new URL("../components/basecamp/HostWorkshopPage.tsx", import.meta.url), "utf8");
  const venue = readFileSync(new URL("../components/basecamp/VenueRentalsPage.tsx", import.meta.url), "utf8");
  const placeholder = readFileSync(new URL("../components/basecamp/Placeholder.tsx", import.meta.url), "utf8");
  assert.match(placeholder, /\[PLACEHOLDER: \{name\}\]/);
  assert.match(host, /HOST_FIELDS\.map/);
  assert.match(venue, /VENUE_FIELDS\.map/);
  assert.deepEqual(
    HOST_FIELDS.map((field) => field.placeholder),
    ["facilities and equipment", "capacity"],
  );
  assert.deepEqual(
    VENUE_FIELDS.map((field) => field.placeholder),
    [
      "floor area",
      "capacity",
      "facilities and equipment",
      "tables and chairs",
      "thermal circuit access",
      "treatment facilities",
      "catering",
      "photograph",
    ],
  );
  const havenSuite = OPTIONAL_WORKSHOP_SPACES.find((space) => space.id === "haven-suite");
  assert.equal(havenSuite && "to" in havenSuite ? havenSuite.to : "", "/haven");
  assert.match(host, /to=\{space\.to\}/);
  assert.match(host, /hash="host-a-workshop"/);
  assert.match(host, /name="price"/);
  assert.match(host, /name="capacity"/);
  assert.match(host, /name="location"/);
  assert.match(venue, /to="\/haven"/);
  assert.match(venue, /to="\/basecamp\/treatments"/);
  assert.match(venue, /to="\/basecamp\/host-a-workshop"/);
  assert.match(venue, /hash="private-venue-rental"/);
  assert.match(venue, /name="Canalta website"/);
  assert.match(venue, /name="event treatments"/);
  assert.doesNotMatch(host, /sendEnquiryAlert/);
  assert.doesNotMatch(venue, /sendEnquiryAlert/);
});

test("nav and homepage banner point at the new Basecamp pages", () => {
  const chrome = readFileSync(new URL("../components/site/SiteChrome.tsx", import.meta.url), "utf8");
  assert.match(chrome, /aria-label="Show Basecamp offerings"/);
  assert.match(chrome, /aria-expanded=\{menuOpen\}/);
  assert.match(chrome, /aria-controls="site-menu"/);
  assert.match(chrome, /event\.key !== "Escape"/);
  assert.match(chrome, /BASECAMP_OFFERINGS/);
  const home = readFileSync(new URL("../routes/index.tsx", import.meta.url), "utf8");
  const cards = home.indexOf("Haven and Basecamp cards");
  const banner = home.indexOf("Classes and private venue rentals");
  assert.ok(cards > 0 && banner > cards);
  assert.match(home, /to="\/basecamp\/classes"/);
  assert.match(home, /to="\/basecamp\/venue-rentals"/);
  assert.match(home, /to="\/bootcamp"/);
  assert.match(home, /to="\/builder"/);
  assert.match(home, /the thermal circuit, bodywork, red light and more/);
  assert.doesNotMatch(home, /body wraps/);
  assert.equal(HOME_BANNER_KICKER, "At Basecamp");
});
