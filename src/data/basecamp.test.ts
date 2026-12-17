import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { CLASS_OFFERINGS } from "./basecampClasses.ts";
import * as basecampCopy from "./basecampCopy.ts";
import { BASECAMP_OFFERINGS, LOUNGE_IMAGE, RECEPTION_IMAGE } from "./basecampOfferings.ts";
import * as basecampPages from "./basecampPages.ts";
import { HOME_BANNER_KICKER, TREATMENTS_BODY_LINE } from "./basecampPages.ts";
import { OPTIONAL_WORKSHOP_SPACES, PRIMARY_SPACES } from "./basecampSpaces.ts";
import * as basecampSpaces from "./basecampSpaces.ts";
import { publicTreatments } from "./treatments.ts";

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
  assert.equal(
    BASECAMP_OFFERINGS[0]?.summary,
    "Move between deep heat, cold immersion and red light in our Thermal Circuit, including infrared sauna, Himalayan salt sauna and cold plunge. Add bodywork, massage or another treatment to your visit.",
  );
  assert.equal(TREATMENTS_BODY_LINE, "Bodywork, massage and treatments, booked one at a time.");
  assert.match(BASECAMP_OFFERINGS[1]?.summary ?? "", /coming soon/i);
  assert.match(BASECAMP_OFFERINGS[2]?.summary ?? "", /Retreat Builder/);
  assert.match(BASECAMP_OFFERINGS[3]?.summary ?? "", /instructor, practitioner or facilitator/);
  assert.match(BASECAMP_OFFERINGS[4]?.summary ?? "", /corporate gatherings and seminars/);
});

test("offering thumbnails keep their photographs and show no temporary-photograph labels", () => {
  assert.deepEqual(
    BASECAMP_OFFERINGS.map((offering) => [offering.id, offering.image.src, offering.image.alt]),
    [
      [
        "treatments",
        "/images/basecamp/spa-room.jpg",
        "Basecamp spa room with a freestanding white bath, wooden sauna, shower, fireplace, and wave mural",
      ],
      ["classes", "/images/basecamp/lounge.jpg", "Basecamp lounge used for classes and workshops"],
      ["packages", "/images/exp-hoodoos.jpg", "Hoodoos in the Badlands"],
      [
        "host",
        "/images/basecamp/host-a-workshop.jpg",
        "Warm terracotta-lit Basecamp lounge and gathering space with low seating and floor cushions",
      ],
      ["venue", "/images/basecamp/reception.jpg", RECEPTION_IMAGE.alt],
    ],
  );
  assert.equal(BASECAMP_OFFERINGS[4]?.image, RECEPTION_IMAGE);
  assert.equal(LOUNGE_IMAGE.src, "/images/basecamp/lounge.jpg");
  assert.doesNotMatch(LOUNGE_IMAGE.alt, /temporary/i);
  assert.doesNotMatch(RECEPTION_IMAGE.alt, /temporary/i);
  assert.equal(existsSync(new URL("../../public/images/basecamp/host-a-workshop.jpg", import.meta.url)), true);
  assert.equal(existsSync(new URL("../../public/images/basecamp/reception.jpg", import.meta.url)), true);
  assert.equal(existsSync(new URL("../../public/images/basecamp/lounge.jpg", import.meta.url)), true);
  assert.equal(existsSync(new URL("./basecampImages.ts", import.meta.url)), false);

  const landing = readFileSync(new URL("../components/basecamp/BasecampLanding.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../components/basecamp/TreatmentMenu.tsx", import.meta.url), "utf8");
  const hero = landing.slice(0, landing.indexOf('aria-label="Basecamp offerings"'));
  assert.match(hero, /src=\{LOUNGE_IMAGE\.src\}/);
  assert.match(hero, /alt=\{LOUNGE_IMAGE\.alt\}/);
  assert.doesNotMatch(hero, /figcaption/);
  assert.match(landing, /src=\{offering\.image\.src\}/);
  assert.match(landing, /alt=\{offering\.image\.alt\}/);
  assert.doesNotMatch(landing, /figcaption/);
  assert.match(menu, /LOUNGE_IMAGE/);
  assert.match(menu, /RECEPTION_IMAGE/);
  assert.doesNotMatch(menu, /figcaption/);

  const sources = [
    "../components/basecamp/BasecampLanding.tsx",
    "../components/basecamp/TreatmentMenu.tsx",
    "../components/basecamp/ClassesPage.tsx",
    "../components/basecamp/HostWorkshopPage.tsx",
    "../components/basecamp/VenueRentalsPage.tsx",
    "../components/basecamp/Placeholder.tsx",
    "../routes/basecamp.tsx",
    "../routes/basecamp.index.tsx",
    "../routes/basecamp.classes.tsx",
    "../routes/basecamp.host-a-workshop.tsx",
    "../routes/basecamp.venue-rentals.tsx",
    "../routes/basecamp.treatments.tsx",
    "./basecampOfferings.ts",
    "./basecampPages.ts",
    "./basecampSpaces.ts",
    "./basecampCopy.ts",
    "./basecampClasses.ts",
  ];
  const temporaryCopy =
    /temporary photograph|temporary image|temporaryId|temporaryImage|TEMPORARY_IMAGES|TEMP_IMAGE_CAPTION|TEMP IMAGE|\(temporary image\)|stand-in/i;
  for (const page of sources) {
    const source = readFileSync(new URL(page, import.meta.url), "utf8");
    assert.doesNotMatch(source, temporaryCopy, page);
  }
  const rendered = JSON.stringify({
    offerings: BASECAMP_OFFERINGS,
    lounge: LOUNGE_IMAGE,
    reception: RECEPTION_IMAGE,
    copy: basecampCopy,
    pages: basecampPages,
    spaces: basecampSpaces,
    classes: CLASS_OFFERINGS,
  });
  assert.doesNotMatch(rendered, /temporary photograph|temporary image|\(temporary image\)|stand-in/i);
});

test("the offerings menu uses the Bootcamp hairline", () => {
  const landing = readFileSync(new URL("../components/basecamp/BasecampLanding.tsx", import.meta.url), "utf8");
  const nav = landing.slice(landing.indexOf('aria-label="Basecamp offerings"'), landing.indexOf("</nav>"));
  assert.doesNotMatch(nav, /border-b/);
  const afterNav = landing.slice(landing.indexOf("</nav>"), landing.indexOf("{STORY_LABEL}"));
  assert.match(afterNav, /<Divider \/>/);
});

test("host and venue section breaks are the Bootcamp hairline", () => {
  const host = readFileSync(new URL("../components/basecamp/HostWorkshopPage.tsx", import.meta.url), "utf8");
  const venue = readFileSync(new URL("../components/basecamp/VenueRentalsPage.tsx", import.meta.url), "utf8");
  const classes = readFileSync(new URL("../components/basecamp/ClassesPage.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../components/basecamp/TreatmentMenu.tsx", import.meta.url), "utf8");
  const rows = readFileSync(new URL("../components/basecamp/Placeholder.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(host, /border-t/);
  assert.doesNotMatch(venue, /border-t/);
  assert.match(host, /<Divider \/>/);
  assert.match(venue, /<Divider \/>/);
  assert.match(classes, /border-b border-fossil\/10/);
  assert.match(menu, /border-b border-fossil\/10/);
  assert.match(rows, /border-b border-fossil\/10/);
});

test("classes stay empty until a class is confirmed, with no placeholder sections", () => {
  assert.deepEqual(CLASS_OFFERINGS, []);
  const page = readFileSync(new URL("../components/basecamp/ClassesPage.tsx", import.meta.url), "utf8");
  assert.match(page, /Coming soon/);
  assert.match(page, /CLASSES_BRIDGE/);
  assert.equal(basecampPages.CLASSES_BRIDGE, "Nothing on this page can be booked yet.");
  assert.doesNotMatch(basecampPages.CLASSES_BRIDGE, /prices below are the template/);
  assert.match(page, /CLASS_OFFERINGS\.length > 0/);
  assert.doesNotMatch(page, /\[PLACEHOLDER/);
  assert.doesNotMatch(page, /sendEnquiryAlert/);
});

test("workshop and venue pages keep confirmed details and drop placeholder rows", () => {
  assert.deepEqual(
    PRIMARY_SPACES.map((space) => space.name),
    ["The Studio", "The Commons", "The Well"],
  );
  const host = readFileSync(new URL("../components/basecamp/HostWorkshopPage.tsx", import.meta.url), "utf8");
  const venue = readFileSync(new URL("../components/basecamp/VenueRentalsPage.tsx", import.meta.url), "utf8");
  const havenSuite = OPTIONAL_WORKSHOP_SPACES.find((space) => space.id === "haven-suite");
  assert.equal(havenSuite && "to" in havenSuite ? havenSuite.to : "", "/haven");
  assert.match(host, /to=\{space\.to\}/);
  assert.match(host, /hash="host-a-workshop"/);
  assert.match(venue, /to="\/haven"/);
  assert.match(venue, /to="\/basecamp\/treatments"/);
  assert.match(venue, /to="\/basecamp\/host-a-workshop"/);
  assert.match(venue, /hash="private-venue-rental"/);
  assert.doesNotMatch(host, /\[PLACEHOLDER/);
  assert.doesNotMatch(venue, /\[PLACEHOLDER/);
  assert.doesNotMatch(host, /sendEnquiryAlert/);
  assert.doesNotMatch(venue, /sendEnquiryAlert/);
});

test("rendered Basecamp page data contains no placeholder marker", () => {
  const pages = [
    "../components/basecamp/BasecampLanding.tsx",
    "../components/basecamp/ClassesPage.tsx",
    "../components/basecamp/HostWorkshopPage.tsx",
    "../components/basecamp/VenueRentalsPage.tsx",
    "../components/basecamp/TreatmentMenu.tsx",
    "../components/basecamp/Placeholder.tsx",
    "../routes/basecamp.index.tsx",
    "../routes/basecamp.classes.tsx",
    "../routes/basecamp.host-a-workshop.tsx",
    "../routes/basecamp.venue-rentals.tsx",
    "../routes/basecamp.treatments.tsx",
  ];
  for (const page of pages) {
    const source = readFileSync(new URL(page, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\[PLACEHOLDER/);
  }
  const rendered = JSON.stringify({
    offerings: BASECAMP_OFFERINGS,
    copy: basecampCopy,
    pages: basecampPages,
    spaces: basecampSpaces,
    classes: CLASS_OFFERINGS,
    treatments: publicTreatments(),
  });
  assert.doesNotMatch(rendered, /\[PLACEHOLDER/);
});

test("basecamp header menu opens from the label", () => {
  const chrome = readFileSync(new URL("../components/site/SiteChrome.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const delay = chrome.match(/const CLOSE_DELAY_MS = (\d+)/);
  assert.ok(delay);
  const ms = Number(delay[1]);
  assert.ok(ms >= 150 && ms <= 250);
  assert.match(chrome, /aria-haspopup="true"/);
  assert.match(chrome, /aria-expanded=\{open\}/);
  assert.match(chrome, /aria-controls="basecamp-offerings"/);
  assert.match(chrome, /onMouseEnter=\{showFromPointer\}/);
  assert.match(chrome, /onMouseLeave=\{scheduleClose\}/);
  assert.match(chrome, /\(hover: hover\) and \(pointer: fine\)/);
  assert.match(chrome, /trigger\.focus\(\)/);
  assert.match(chrome, /left-0/);
  assert.match(chrome, /PANEL_GUTTER = 16/);
  assert.match(chrome, /to="\/basecamp"/);
  assert.doesNotMatch(chrome, /Show Basecamp offerings/);
  assert.doesNotMatch(chrome, /DropdownMenu/);
  assert.doesNotMatch(chrome, /viewBox="0 0 10 10"/);
  assert.match(chrome, /aria-expanded=\{menuOpen\}/);
  assert.match(chrome, /aria-controls="site-menu"/);
  assert.match(chrome, /id="site-menu"/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.basecamp-nav-menu \{/);
});

test("nav and homepage banner point at the new Basecamp pages", () => {
  const chrome = readFileSync(new URL("../components/site/SiteChrome.tsx", import.meta.url), "utf8");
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
