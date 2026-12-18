import assert from "node:assert/strict";
import test from "node:test";
import { conversationalCompanyNames } from "./company-name.ts";
import { companyBridge } from "./coco-letter.ts";
import { humanizerCheck } from "./humanizer.ts";
import { renderOutreachParts } from "./outreach-rfc822.ts";
import { unsubscribeHtml, unsubscribePlain } from "./outreach-desk.ts";
import type { Company } from "./lead-score.ts";
import {
  NO_HOOK_VARIANT_IDS,
  STYLE_VARIANT_IDS,
  VALUES_VARIANT_ID,
  VARIANT_SITE_URL,
  approvedVariantCheck,
  fillApprovedVariant,
  isApprovedVariantId,
  isNoHookVariantId,
  isStyleVariantId,
  linkVariantBrand,
  styleVariantAt,
  type ApprovedVariantId,
} from "./coco-variants.ts";

const COMPANY = "Northwind";
const HOOK = "Northwind is a Certified B Corporation.";
const LINK = "https://www.unearthself.xyz/u/example-not-a-live-link";
const HTML_BRAND = `<a href="${VARIANT_SITE_URL}">Unearth Self</a>`;
const PLAIN_BRAND = `Unearth Self (${VARIANT_SITE_URL})`;

function filled(id: ApprovedVariantId, hook = HOOK) {
  const letter = fillApprovedVariant(id, { company: COMPANY, firstName: "Ada", hook });
  assert.ok(letter, id);
  return letter;
}

test("the six approved ids rotate by whether a hook exists", () => {
  assert.deepEqual(STYLE_VARIANT_IDS, ["us-v1-values", "us-v2-direct", "us-v3-question"]);
  assert.deepEqual(NO_HOOK_VARIANT_IDS, ["us-v1-values-nh", "us-v2-direct-nh", "us-v3-question-nh"]);
  assert.equal(isStyleVariantId("us-v1-values"), true);
  assert.equal(isStyleVariantId("us-v1-values-nh"), false);
  assert.equal(isNoHookVariantId("us-v1-values-nh"), true);
  assert.equal(isApprovedVariantId("us-v3-question-nh"), true);
  assert.equal(styleVariantAt(0), "us-v1-values");
  assert.equal(styleVariantAt(1), "us-v2-direct");
  assert.equal(styleVariantAt(3), "us-v1-values");
  assert.equal(styleVariantAt(0, false), "us-v1-values-nh");
  assert.equal(styleVariantAt(1, false), "us-v2-direct-nh");
  assert.equal(styleVariantAt(2, false), "us-v3-question-nh");
});

test("stored copy is the approved plain text, with no HTML and no site URL", () => {
  const values = filled("us-v1-values");
  assert.equal(values.subject, "A retreat for a team that values its people");
  assert.equal(values.body.includes("<"), false);
  assert.equal(values.body.includes(VARIANT_SITE_URL), false);
  assert.match(values.body, /^Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands\.\n\nNorthwind is a Certified B Corporation\. That tells me looking after your people matters at Northwind/);
  assert.match(values.body, /Kind regards,\nChris$/);

  const direct = filled("us-v2-direct");
  assert.equal(direct.subject, "A 2027 team retreat for Northwind?");
  assert.match(direct.body, /I'll keep this short\.\n\nNorthwind is a Certified B Corporation\. It made me wonder whether a team retreat is on your list for next year\./);

  const question = filled("us-v3-question");
  assert.equal(question.subject, "Where does the Northwind team go to talk properly?");
  assert.match(question.body, /When did your team last have time to talk properly, with no agenda in front of you\?/);
  assert.match(question.body, /Would a retreat like this suit the Northwind team\?/);

  const valuesNh = filled("us-v1-values-nh");
  assert.match(valuesNh.body, /somewhere quite different from the office\./);
  assert.equal(valuesNh.body.includes("That tells me"), false);
  assert.equal(valuesNh.body.includes(HOOK), false);

  const directNh = filled("us-v2-direct-nh");
  assert.match(directNh.body, /I'm writing to ask whether a team retreat is on your list for next year at Northwind\./);

  const questionNh = filled("us-v3-question-nh");
  assert.match(questionNh.body, /I have a question for you\. When did your team last have time to talk properly/);
  assert.equal(fillApprovedVariant("us-v2-direct", { company: COMPANY, firstName: "Ada" }), null);

  const hello = fillApprovedVariant("us-v1-values-nh", { company: COMPANY, firstName: "" });
  assert.ok(hello);
  assert.match(hello.body, /^Hello,\n/);
});

test("us-v1-values links the first Unearth Self in HTML and shows the URL in plain text", () => {
  const letter = filled("us-v1-values");
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: letter.subject,
    letter: letter.body,
    unsubscribeUrl: LINK,
    variantId: "us-v1-values",
  });
  assert.ok(rendered);
  assert.equal(rendered.html.split(HTML_BRAND).length - 1, 1);
  assert.equal(rendered.text.split(PLAIN_BRAND).length - 1, 1);
  assert.match(rendered.html, /<p>I(?:'|&#39;)m Chris, one of the founders of <a href="https:\/\/www\.unearthself\.xyz">Unearth Self<\/a>, and we run team retreats/);
  assert.match(rendered.text, /I'm Chris, one of the founders of Unearth Self \(https:\/\/www\.unearthself\.xyz\), and we run team retreats/);
});

test("us-v2-direct links the first Unearth Self in HTML and shows the URL in plain text", () => {
  const letter = filled("us-v2-direct");
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: letter.subject,
    letter: letter.body,
    unsubscribeUrl: LINK,
    variantId: "us-v2-direct",
  });
  assert.ok(rendered);
  assert.equal(rendered.html.split(HTML_BRAND).length - 1, 1);
  assert.equal(rendered.text.split(PLAIN_BRAND).length - 1, 1);
});

test("us-v3-question links the first Unearth Self in HTML and shows the URL in plain text", () => {
  const letter = filled("us-v3-question");
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: letter.subject,
    letter: letter.body,
    unsubscribeUrl: LINK,
    variantId: "us-v3-question",
  });
  assert.ok(rendered);
  assert.equal(rendered.html.split(HTML_BRAND).length - 1, 1);
  assert.equal(rendered.text.split(PLAIN_BRAND).length - 1, 1);
});

test("us-v1-values-nh links the first Unearth Self in HTML and shows the URL in plain text", () => {
  const letter = filled("us-v1-values-nh");
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: letter.subject,
    letter: letter.body,
    unsubscribeUrl: LINK,
    variantId: "us-v1-values-nh",
  });
  assert.ok(rendered);
  assert.equal(rendered.html.split(HTML_BRAND).length - 1, 1);
  assert.equal(rendered.text.split(PLAIN_BRAND).length - 1, 1);
});

test("us-v2-direct-nh links the first Unearth Self in HTML and shows the URL in plain text", () => {
  const letter = filled("us-v2-direct-nh");
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: letter.subject,
    letter: letter.body,
    unsubscribeUrl: LINK,
    variantId: "us-v2-direct-nh",
  });
  assert.ok(rendered);
  assert.equal(rendered.html.split(HTML_BRAND).length - 1, 1);
  assert.equal(rendered.text.split(PLAIN_BRAND).length - 1, 1);
});

test("us-v3-question-nh links the first Unearth Self in HTML and shows the URL in plain text", () => {
  const letter = filled("us-v3-question-nh");
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: letter.subject,
    letter: letter.body,
    unsubscribeUrl: LINK,
    variantId: "us-v3-question-nh",
  });
  assert.ok(rendered);
  assert.equal(rendered.html.split(HTML_BRAND).length - 1, 1);
  assert.equal(rendered.text.split(PLAIN_BRAND).length - 1, 1);
});

test("only the first Unearth Self is linked, and the legal footer snapshot is unchanged", () => {
  const twice = "Unearth Self starts it. Later Unearth Self stays plain.";
  assert.equal(
    linkVariantBrand(twice, "html"),
    `<a href="${VARIANT_SITE_URL}">Unearth Self</a> starts it. Later Unearth Self stays plain.`,
  );
  assert.equal(
    linkVariantBrand(twice, "plain"),
    `Unearth Self (${VARIANT_SITE_URL}) starts it. Later Unearth Self stays plain.`,
  );
  const html = unsubscribeHtml(LINK);
  const text = unsubscribePlain(LINK);
  assert.equal(
    html,
    [
      "Christopher Mair",
      "Founding Partner",
      '<a href="tel:+14038230506">+1 (403) 823 0506</a>',
      '<a href="https://unearthself.xyz">unearthself.xyz</a>',
      "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited",
      "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada",
      "This is a business solicitation from Unearth Self.",
      `Don't want these emails? <a href="${LINK}">Unsubscribe here</a> and we won't contact you again.`,
    ].join("<br>"),
  );
  assert.equal(
    text,
    [
      "Christopher Mair",
      "Founding Partner",
      "+1 (403) 823 0506",
      "unearthself.xyz",
      "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited",
      "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada",
      "This is a business solicitation from Unearth Self.",
      "Don't want these emails? Unsubscribe here and we won't contact you again.",
      LINK,
    ].join("\n"),
  );
  assert.equal(html.includes(HTML_BRAND), false);
  assert.equal(text.includes(PLAIN_BRAND), false);
});

test("That tells me is allowed only on us-v1-values, and the no-hook variants pass the humanizer", () => {
  const values = filled("us-v1-values");
  const allowed = humanizerCheck(values.subject, values.body, { hookText: HOOK }, undefined, VALUES_VARIANT_ID);
  assert.equal(allowed.pass, true, allowed.notes.join("; "));
  for (const variantId of [undefined, "us-v2-direct", "us-v3-question", "us-v1-values-nh", "no-hook"]) {
    const blocked = humanizerCheck(values.subject, values.body, { hookText: HOOK }, undefined, variantId);
    assert.equal(blocked.notes.some((note) => note.includes("That tells me")), true, variantId ?? "unset");
  }
  const bridge = companyBridge(
    { org: COMPANY, industry: "software", place: "Calgary", city: "Calgary", why: "" } as unknown as Company,
    "They announced an offsite.",
  );
  assert.equal(bridge.includes("That tells me"), false);
  const bridged = humanizerCheck("A note", `${bridge} That tells me offsite matters.`, { hookText: "offsite" });
  assert.equal(bridged.notes.some((note) => note.includes("That tells me")), true);

  for (const id of NO_HOOK_VARIANT_IDS) {
    const letter = filled(id);
    const check = approvedVariantCheck({
      variantId: id,
      subject: letter.subject,
      body: letter.body,
      company: COMPANY,
      firstName: "Ada",
    });
    assert.equal(check.ok, true, id);
    const voice = humanizerCheck(letter.subject, letter.body, { sourcedFact: COMPANY }, undefined, id);
    assert.equal(voice.pass, true, `${id}: ${voice.notes.join("; ")}`);
  }
});

test("a hooked variant accepts a natural hook and a no-hook variant stays exact", () => {
  const natural = "I saw your team got together with a couple of the other Vancouver studios for a charity softball game.";
  for (const id of STYLE_VARIANT_IDS) {
    const letter = fillApprovedVariant(id, { company: "Atomic Cartoons", firstName: "Ada", hook: natural });
    assert.ok(letter, id);
    const check = approvedVariantCheck({
      variantId: id,
      subject: letter.subject,
      body: letter.body,
      company: "Atomic Cartoons",
      firstName: "Ada",
      hook: "We posted a photo from our charity game.",
    });
    assert.equal(check.ok, true, `${id}: ${check.ok ? "" : check.reasons.join("; ")}`);
    const tampered = approvedVariantCheck({
      variantId: id,
      subject: letter.subject,
      body: letter.body.replace("hoodoos", "hills"),
      company: "Atomic Cartoons",
      firstName: "Ada",
      hook: natural,
    });
    assert.equal(tampered.ok, false, id);
    if (!tampered.ok) assert.match(tampered.reasons.join(" "), /approved template/);
  }
  const nh = filled("us-v2-direct-nh");
  const edited = approvedVariantCheck({
    variantId: "us-v2-direct-nh",
    subject: nh.subject,
    body: nh.body.replace("hoodoos", "hills"),
    company: COMPANY,
    firstName: "Ada",
  });
  assert.equal(edited.ok, false);
  if (!edited.ok) assert.match(edited.reasons.join(" "), /approved variant text/);
});

const MAPLESOFT = "Maplesoft Group, an SEB Company";
const MAPLESOFT_HOOK = "I saw Maplesoft Group celebrated its 30th anniversary.";
const MAPLESOFT_SOURCE = "Maplesoft Group marked 30 years with its team.";
const LEGAL_NAMES: Array<[string, string]> = [
  ["Acme Widgets, Inc.", "Acme Widgets"],
  ["Acme Widgets Inc", "Acme Widgets"],
  ["North Line Ltd.", "North Line"],
  ["North Line Ltd", "North Line"],
  ["North Line Limited", "North Line"],
  ["Harbor Corp.", "Harbor"],
  ["Harbor Corp", "Harbor"],
  ["Harbor Corporation", "Harbor"],
  ["Bright Path LLC", "Bright Path"],
  ["Bright Path, L.L.C.", "Bright Path"],
  ["Summit LLP", "Summit"],
  ["Summit LP", "Summit"],
  ["Prairie ULC", "Prairie"],
  ["Field Co.", "Field"],
  ["Alpine PLC", "Alpine"],
  ["Keller GmbH", "Keller"],
  ["Foo Labs, a division of Bar Holdings", "Foo Labs"],
  ["Foo Labs, part of Bar Holdings", "Foo Labs"],
  ["Foo Labs, a Canadian Company", "Foo Labs"],
];

test("conversational company names keep the exact org and only the stripped forms", () => {
  assert.deepEqual(conversationalCompanyNames(MAPLESOFT), [MAPLESOFT, "Maplesoft Group", "Maplesoft"]);
  assert.deepEqual(conversationalCompanyNames("Maplesoft Group Inc."), ["Maplesoft Group Inc.", "Maplesoft Group", "Maplesoft"]);
  assert.deepEqual(conversationalCompanyNames("Widgets, Inc."), ["Widgets, Inc.", "Widgets"]);
  assert.deepEqual(conversationalCompanyNames("The Group"), ["The Group"]);
  assert.deepEqual(conversationalCompanyNames("Burnet, Duckworth & Palmer"), ["Burnet, Duckworth & Palmer"]);
  assert.equal(conversationalCompanyNames("Maple").includes("Maplesoft"), false);
  for (const [full, short] of LEGAL_NAMES) {
    const names = conversationalCompanyNames(full);
    assert.equal(names[0], full, full);
    assert.equal(names.includes(short), true, `${full} -> ${short}`);
    assert.equal(names.includes("OtherCo"), false, full);
    assert.equal(names.includes("Bar"), false, full);
    assert.equal(names.includes("Bar Holdings"), false, full);
  }
});

test("shortened company names pass hooked and no-hook checks, and a different name does not", () => {
  const spoken = [MAPLESOFT, "Maplesoft Group", "Maplesoft"] as const;
  for (const company of spoken) {
    for (const variantId of STYLE_VARIANT_IDS) {
      const letter = fillApprovedVariant(variantId, { company, firstName: "Ada", hook: MAPLESOFT_HOOK });
      assert.ok(letter, `${variantId} ${company}`);
      const check = approvedVariantCheck({
        variantId,
        subject: letter.subject,
        body: letter.body,
        company: MAPLESOFT,
        firstName: "Ada",
        hook: MAPLESOFT_SOURCE,
      });
      assert.equal(check.ok, true, `${variantId} ${company}: ${check.ok ? "" : check.reasons.join("; ")}`);
      const voice = humanizerCheck(
        letter.subject,
        letter.body,
        { hookText: MAPLESOFT_SOURCE },
        { org: MAPLESOFT, buyerName: "Ada North", hook: { text: MAPLESOFT_SOURCE } },
        variantId,
      );
      assert.equal(voice.pass, true, `${variantId} ${company}: ${voice.notes.join("; ")}`);
      assert.equal(voice.notes.some((note) => note.includes("specific reference")), false, company);
    }
    for (const variantId of NO_HOOK_VARIANT_IDS) {
      const letter = fillApprovedVariant(variantId, { company, firstName: "Ada" });
      assert.ok(letter, `${variantId} ${company}`);
      const check = approvedVariantCheck({
        variantId,
        subject: letter.subject,
        body: letter.body,
        company: MAPLESOFT,
        firstName: "Ada",
      });
      assert.equal(check.ok, true, `${variantId} ${company}: ${check.ok ? "" : check.reasons.join("; ")}`);
      const voice = humanizerCheck(
        letter.subject,
        letter.body,
        { sourcedFact: MAPLESOFT },
        { org: MAPLESOFT, buyerName: "Ada North" },
        variantId,
      );
      assert.equal(voice.pass, true, `${variantId} ${company}: ${voice.notes.join("; ")}`);
    }
  }

  const other = fillApprovedVariant("us-v3-question", { company: "OtherCo", firstName: "Ada", hook: MAPLESOFT_HOOK });
  assert.ok(other);
  const unrelated = approvedVariantCheck({
    variantId: "us-v3-question",
    subject: other.subject,
    body: other.body,
    company: MAPLESOFT,
    firstName: "Ada",
    hook: MAPLESOFT_SOURCE,
  });
  assert.equal(unrelated.ok, false);
  if (!unrelated.ok) assert.match(unrelated.reasons.join(" "), /approved template/);

  const short = fillApprovedVariant("us-v3-question", { company: "Maplesoft", firstName: "Ada", hook: MAPLESOFT_HOOK });
  const mid = fillApprovedVariant("us-v3-question", { company: "Maplesoft Group", firstName: "Ada", hook: MAPLESOFT_HOOK });
  assert.ok(short && mid);
  const mixed = approvedVariantCheck({
    variantId: "us-v3-question",
    subject: short.subject,
    body: mid.body,
    company: MAPLESOFT,
    firstName: "Ada",
  });
  assert.equal(mixed.ok, false);
  if (!mixed.ok) assert.match(mixed.reasons.join(" "), /approved template/);

  const bare = humanizerCheck(
    short.subject,
    short.body,
    { hookText: MAPLESOFT_SOURCE },
    { hook: { text: MAPLESOFT_SOURCE } },
    "us-v3-question",
  );
  assert.equal(bare.notes.some((note) => note.includes("specific reference")), true);

  for (const [full, shortName] of LEGAL_NAMES) {
    for (const variantId of ["us-v2-direct", "us-v2-direct-nh"] as const) {
      const hooked = variantId === "us-v2-direct";
      const letter = fillApprovedVariant(variantId, {
        company: shortName,
        firstName: "Ada",
        hook: hooked ? "I saw the team celebrated its 30th anniversary." : undefined,
      });
      assert.ok(letter, `${variantId} ${full}`);
      const check = approvedVariantCheck({
        variantId,
        subject: letter.subject,
        body: letter.body,
        company: full,
        firstName: "Ada",
      });
      assert.equal(check.ok, true, `${variantId} ${full}: ${check.ok ? "" : check.reasons.join("; ")}`);
      const voice = hooked
        ? humanizerCheck(
            letter.subject,
            letter.body,
            { hookText: "The team marked 30 years together." },
            { org: full, buyerName: "Ada North", hook: { text: "The team marked 30 years together." } },
            variantId,
          )
        : humanizerCheck(letter.subject, letter.body, { sourcedFact: full }, { org: full, buyerName: "Ada North" }, variantId);
      assert.equal(voice.pass, true, `${variantId} ${full}: ${voice.notes.join("; ")}`);
    }
  }
});
