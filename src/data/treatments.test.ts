import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HERO_KICKER,
  HERO_SENTENCE,
  MENU_NOTE,
  STORY_LABEL,
  VISIT_ACCOMMODATION,
  VISIT_INQUIRIES,
  VISIT_INTRO,
  VISIT_LABEL,
  VISIT_LOCATION,
  WHAT_IT_IS,
  WHAT_IT_IS_PARAGRAPHS,
} from "./basecampCopy.ts";
import {
  isPublicService,
  PUBLIC_SECTIONS,
  publicTreatmentById,
  publicTreatments,
  TREATMENT_GROUPS,
  TREATMENTS,
  treatmentById,
} from "./treatments.ts";

const PLACEHOLDER = /lorem ipsum|coming soon|add what you want|book opens the same panel|\bTODO\b/i;

const MENU = [
  ["quad-ir", "Quad infrared sauna", "40 min", 55],
  ["single-ir", "Single infrared sauna", "40 min", 55],
  ["steam", "Salt stone steam", "30 min", 55],
  ["plunge", "Cold plunge", "15 min", 40],
  ["circuit", "Fire and Ice circuit", "A set", 100],
  ["mud-bath", "Mud bath", "Bath", 65],
  ["herbal-bath", "Herbal bath", "Bath", 75],
  ["red-light", "Red light", "20 min", 20],
  ["reiki", "Reiki", "55 min", 80],
  ["lymph", "Lymphatic bodywork", "55 min", 80],
  ["stone", "Stone, hot or cool", "55 min", 90],
  ["unearthed", "Unearthed Bodyworks", "75 min", 115],
  ["exfoliation", "Full body exfoliation", "45 min", 85],
  ["herbal-wrap", "Herbal wrap", "90 min", 199],
  ["mud-wrap", "Mud wrap", "55 min", 110],
  ["seaweed", "Seaweed wrap", "55 min", 110],
  ["mud-red", "Mud and red light", "30 min", 75],
  ["facial", "Advanced facial", "55 min", 160],
  ["brow", "Brow tint", "20 min", 25],
  ["rmt", "RMT massage", "55 min", 140],
  ["sound", "Sound bath", "55 min", 250],
] as const;

test("launch menu names, times and prices stay as published", () => {
  assert.deepEqual(
    TREATMENTS.map((t) => [t.id, t.name, t.mins, t.price]),
    MENU.map((row) => [...row]),
  );
});

const LINES: Record<string, string> = {
  "quad-ir": "Forty minutes of shared infrared heat, for up to four people.",
  "single-ir": "Forty minutes of infrared heat, for one person.",
  steam: "Thirty minutes in the steam room.",
  plunge: "Fifteen minutes in cold water.",
  circuit: "A set that moves you between heat and cold.",
  "mud-bath": "A warm mud bath in Fire and Ice.",
  "herbal-bath": "A warm herbal bath, for two people at most.",
  "red-light": "Twenty minutes with three panels. An extra panel is five dollars.",
  reiki: "Fifty-five minutes on the treatment table.",
  lymph: "Fifty-five minutes on the treatment table.",
  stone: "Fifty-five minutes of hot or cool stone therapy.",
  unearthed: "Seventy-five minutes. Our longer signature treatment.",
  exfoliation: "Forty-five minutes on the treatment table.",
  "herbal-wrap": "An hour and a half in a clinician room.",
  "mud-wrap": "Fifty-five minutes in a clinician room.",
  seaweed: "Fifty-five minutes in a clinician room.",
  "mud-red": "Thirty minutes combining mud and red light.",
  facial: "Fifty-five minutes on the treatment table.",
  brow: "A twenty-minute add-on.",
  rmt: "Fifty-five minutes with a registered massage therapist.",
  sound: "A fifty-five-minute group session, on dates when we have one.",
};

const DESCRIPTIONS: Record<string, string> = {
  "quad-ir":
    "You have forty minutes in our shared infrared sauna, in the Fire and Ice room. It is set up for up to four people, so you can come on your own or sit in the heat with others.",
  "single-ir":
    "Forty minutes in a private infrared sauna, just for you. This one is in a clinician room rather than the shared Fire and Ice space, so it stays quiet and you have the heat to yourself.",
  steam:
    "Thirty minutes in the salt stone steam room, in Fire and Ice. The room fills with warm steam so you can sit and breathe while the heat builds around you. This is booked for one session at a time.",
  plunge:
    "A fifteen-minute session in the cold plunge, in the Fire and Ice room. You step into cold water, stay as long as you want within that time, and get out. It is meant to be brisk, not a long soak.",
  circuit:
    "This visit takes you through heat and cold in the Fire and Ice room: the steam, the cold plunge, and the infrared sauna, so you can move between them in one booking. It is priced as a set rather than booking each part on its own.",
  "mud-bath":
    "A warm bath drawn with mud, in the Fire and Ice room. You settle into the water and stay with the mud and the heat for the length of the booking.",
  "herbal-bath":
    "A warm bath prepared with flowers, potpourri, and essential oils, in the Fire and Ice room. It is held for two people at most, so you can come on your own or share it with someone else.",
  "red-light":
    "Twenty minutes with our red light panels. The session includes three panels, and you can add another for five dollars if you want more coverage. You can book this on its own or add it to a table treatment.",
  reiki:
    "Fifty-five minutes of Reiki on the treatment table. It is a quiet session with a light touch, giving you time to rest while the practitioner works.",
  lymph:
    "Fifty-five minutes on the treatment table. This pairs gentle energy work with a light, soft lymphatic massage, and a touch of magnesium is blended into the oil. The pace is quiet, and easy to rest with.",
  stone:
    "Fifty-five minutes of stone therapy on the treatment table, using stones that are warmed or cooled, depending on what you need that day. You get both the pressure of the hands and the temperature of the stones.",
  unearthed:
    "Seventy-five minutes on the table. The session starts with massage work on the head, face, and neck, so you can settle and rest. Then comes a dry body brushing to gently exfoliate, and the body is worked with a blend of massage and essential oils. It finishes with stones that are warmed or cooled, applied where they are needed.",
  exfoliation:
    "Forty-five minutes on the treatment table. This is a brisk massage that exfoliates the whole body, lifting away dry and rough skin. It is a good treatment on its own, and it works well before a body wrap.",
  "herbal-wrap":
    "An hour and a half in a clinician room for a full body herbal wrap. You are wrapped and left to rest for the session. A shorter facial can be booked alongside if you want one.",
  "mud-wrap":
    "Fifty-five minutes in a clinician room for a full body mud wrap. The session includes a dry brush exfoliation, then the mud is applied and you rest while wrapped. A shorter facial can be booked alongside if you want one.",
  seaweed:
    "Fifty-five minutes in a clinician room for a seaweed wrap. The seaweed is applied and you rest while wrapped, then it is rinsed away. You can add infrared time, a shorter facial, or an exfoliation to the same visit if you like.",
  "mud-red":
    "A shorter thirty-minute session that pairs mud with red light. You apply the mud yourself and spend the time with the red light panels, then wash it off. It is a simple combined treatment if you do not want a full wrap.",
  facial:
    "Fifty-five minutes on the treatment table for an advanced facial. It is cleansing and hydrating, and it includes glycolic acid, so it goes further than a quick refresh.",
  brow: "A twenty-minute brow tint to deepen the colour of your brows. It is a short add-on you can book on its own or beside another treatment.",
  rmt: "Fifty-five minutes of massage with a registered massage therapist, a regulated health professional. The work is clinical, focused on the soft tissues and joints. We provide the room; their diary is their own, so this session depends on their availability.",
  sound:
    "A fifty-five-minute group sound bath. You lie back on a mat, with a blanket and pillow, and sometimes an eye mask, while a practitioner plays instruments such as crystal singing bowls, gongs, and chimes. These run on dates when we have a session booked, rather than every day, so we will let you know what is coming up if you want to join.",
};

const ACTIVE = [
  "quad-ir",
  "single-ir",
  "steam",
  "plunge",
  "circuit",
  "red-light",
  "lymph",
  "stone",
  "unearthed",
  "rmt",
  "sound",
] as const;

const ARCHIVED = [
  "mud-bath",
  "herbal-bath",
  "reiki",
  "exfoliation",
  "herbal-wrap",
  "mud-wrap",
  "seaweed",
  "mud-red",
  "facial",
  "brow",
] as const;

test("archived services stay on record and leave the public menu", () => {
  assert.deepEqual(
    TREATMENTS.filter((t) => t.status === "active").map((t) => t.id),
    [...ACTIVE],
  );
  assert.deepEqual(
    TREATMENTS.filter((t) => t.status === "archived").map((t) => t.id),
    [...ARCHIVED],
  );
  assert.equal(TREATMENTS.filter((t) => t.status === "hidden").length, 0);
  assert.deepEqual(
    publicTreatments().map((t) => t.id),
    [...ACTIVE],
  );
  assert.equal(isPublicService("active"), true);
  assert.equal(isPublicService("hidden"), false);
  assert.equal(isPublicService("archived"), false);
  assert.equal(publicTreatmentById("reiki"), undefined);
  assert.equal(publicTreatmentById("stone")?.name, "Stone, hot or cool");
  assert.equal(treatmentById("reiki")?.status, "archived");
  assert.deepEqual(
    PUBLIC_SECTIONS.flatMap((section) => section.ids),
    ["quad-ir", "single-ir", "steam", "plunge", "circuit", "red-light", "stone", "lymph", "unearthed", "rmt", "sound"],
  );
  assert.equal(
    TREATMENTS.some((t) => /guided thermal/i.test(t.name)),
    false,
  );
});

test("treatment copy is the approved guest sentences", () => {
  assert.deepEqual(
    TREATMENT_GROUPS.map((group) => [group.id, group.line]),
    [
      [
        "heat",
        "Book the shared infrared sauna, the single sauna, salt stone steam, the cold plunge, or the Fire and Ice circuit.",
      ],
      [
        "light",
        "Twenty minutes of red light, in front of three panels. On its own, or added to a treatment.",
      ],
      [
        "table",
        "One person in a private room: stone work, lymphatic bodywork and Unearthed Bodyworks.",
      ],
      [
        "with",
        "We provide the room, and the practitioner keeps their own diary. Sound baths are planned group sessions.",
      ],
    ],
  );
  for (const treatment of TREATMENTS) {
    assert.equal(treatmentById(treatment.id), treatment);
    assert.equal(treatment.line, LINES[treatment.id]);
    assert.equal(treatment.description, DESCRIPTIONS[treatment.id]);
    assert.doesNotMatch(treatment.name, PLACEHOLDER);
    assert.doesNotMatch(treatment.line, PLACEHOLDER);
    assert.doesNotMatch(treatment.description ?? "", PLACEHOLDER);
    assert.doesNotMatch(`${treatment.line} ${treatment.description}`, /foot paddling|darkening the brows|Darcie|Barb/i);
  }
  assert.equal(treatmentById("missing"), undefined);
});

test("Basecamp landing uses the working-draft copy and keeps the hero frame", () => {
  assert.equal(HERO_KICKER, "Wellness in the heart of the valley");
  assert.equal(HERO_SENTENCE, "A place to reset, reconnect and experience something different.");
  assert.equal(STORY_LABEL, "Return to center");
  assert.equal(WHAT_IT_IS, "A place to gather, restore and explore.");
  assert.deepEqual(WHAT_IT_IS_PARAGRAPHS, [
    "Basecamp is a multi-faceted space for wellness, connection and belonging.",
    "Across three distinct spaces, you'll find room for quiet reflection, personal restoration, shared experiences and gatherings of all kinds.",
    "Spend time in the Thermal Circuit, book a restorative treatment, explore a class or workshop, or bring people together for a retreat or private event.",
    "Whether you're visiting the Valley or part of the local community, Basecamp offers a place to pause, reconnect and restore body, mind and spirit.",
  ]);
  assert.doesNotMatch(WHAT_IT_IS_PARAGRAPHS.join("\n"), /—|–/);
  assert.equal(VISIT_LABEL, "Plan your visit");
  assert.match(VISIT_INTRO, /Located in Drumheller, Alberta/);
  assert.equal(VISIT_LOCATION, "Drumheller, Alberta, Canada. 356 4 St. W");
  assert.equal(
    VISIT_ACCOMMODATION,
    "Explore stays at The Haven and our nearby accommodation partner, Canalta.",
  );
  assert.equal(VISIT_INQUIRIES, "Get in touch with our team to plan your visit.");
  assert.equal(
    MENU_NOTE,
    "Prices in Canadian dollars, from a single sauna or steam to a full afternoon.",
  );
  const opening = [HERO_KICKER, HERO_SENTENCE, WHAT_IT_IS, ...WHAT_IT_IS_PARAGRAPHS].join("\n");
  assert.doesNotMatch(opening, PLACEHOLDER);
  assert.doesNotMatch(opening, /boutique hotel|under one roof|Base Camp|Not a gym floor|Check in\. Exhale/i);

  const book = readFileSync(new URL("../components/basecamp/BasecampLanding.tsx", import.meta.url), "utf8");
  assert.match(book, /min-h-\[70vh\]/);
  assert.match(book, /max-w-5xl px-6 pb-16 pt-28/);
  assert.match(book, /mb-5 text-\[clamp\(2\.6rem,7vw,5\.2rem\)\]/);
  assert.match(book, /Badlands/);
  assert.match(book, /Book your visit/);
  assert.match(book, /setOpen\(true\)/);
  assert.match(book, /\{STORY_LABEL\}/);
  assert.match(book, /\{WHAT_IT_IS\}/);
  assert.match(book, /WHAT_IT_IS_PARAGRAPHS/);
  assert.match(book, /aria-label="Basecamp offerings"/);
  assert.match(book, /\{VISIT_LABEL\}/);
  assert.match(book, /to="\/haven"/);
  assert.match(book, /to="\/book\/retreat"/);
  assert.match(book, /\[PLACEHOLDER: Canalta website\]/);
  const hero = book.indexOf("{HERO_KICKER}");
  const buttons = book.indexOf("Basecamp offerings");
  const story = book.indexOf("{STORY_LABEL}");
  const visit = book.indexOf("{VISIT_LABEL}");
  assert.ok(hero > 0 && buttons > hero && story > buttons && visit > story);
  assert.doesNotMatch(book, /Mud bath|Reiki|Herbal wrap|Advanced facial|Brow tint/);
  assert.doesNotMatch(book, /Not a gym floor with a candle/);
  assert.doesNotMatch(book, /Check in\. Exhale/);

  const menu = readFileSync(new URL("../components/basecamp/TreatmentMenu.tsx", import.meta.url), "utf8");
  assert.match(menu, /publicTreatmentById/);
  assert.match(menu, /aria-expanded/);
  assert.match(menu, /Add \$\{treatment\.name\}/);
  assert.doesNotMatch(menu, /Mud bath|Reiki|Full body exfoliation/);
  assert.doesNotMatch(menu, PLACEHOLDER);

  const request = readFileSync(new URL("../routes/book.treatment.tsx", import.meta.url), "utf8");
  assert.match(request, /publicTreatments\(\)/);
  assert.doesNotMatch(request, /TREATMENTS\.map/);

  const booking = readFileSync(new URL("../lib/booking/context.tsx", import.meta.url), "utf8");
  assert.match(booking, /t\.status !== "active"/);
});
