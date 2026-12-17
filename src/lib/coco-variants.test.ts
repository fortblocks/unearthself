import assert from "node:assert/strict";
import test from "node:test";
import { COCO_INTRO } from "./coco-letter.ts";
import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";
import {
  NO_HOOK_VARIANT_ID,
  STYLE_VARIANT_IDS,
  isStyleVariantId,
  styleVariantAt,
  styleVariantTemplateCheck,
} from "./coco-variants.ts";

const HOOK = "I saw that Northwind is a Certified B Corporation.";

const LETTER = `Hi Ada,

${COCO_INTRO}

${HOOK} It made me wonder whether a team retreat is on your list for next year.

Instead of a meeting room, your team would be out in the coulees, among the hoodoos, where a proper conversation comes much more easily. We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience, and each evening ends at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If it's worth a look, reply and I'll tell you more about how a team spends its days there.

${LETTER_SIGN_OFF}`;

test("the three style ids are the only ones the template gate allows", () => {
  assert.deepEqual(STYLE_VARIANT_IDS, ["us-v1-values", "us-v2-direct", "us-v3-question"]);
  assert.equal(isStyleVariantId("us-v2-direct"), true);
  assert.equal(isStyleVariantId("us-v1-values-nh"), false);
  assert.equal(isStyleVariantId(NO_HOOK_VARIANT_ID), false);
  assert.equal(styleVariantAt(0), "us-v1-values");
  assert.equal(styleVariantAt(1), "us-v2-direct");
  assert.equal(styleVariantAt(2), "us-v3-question");
  assert.equal(styleVariantAt(3), "us-v1-values");
});

test("a style variant passes with the canon anchors and does not have to match the fixed paragraphs", () => {
  const passed = styleVariantTemplateCheck({
    variantId: "us-v2-direct",
    subject: "A 2027 team retreat for Northwind?",
    body: LETTER,
    hook: HOOK,
  });
  assert.equal(passed.ok, true);
  if (passed.ok) assert.equal(passed.variantId, "us-v2-direct");

  const values = styleVariantTemplateCheck({
    variantId: "us-v1-values",
    subject: "A retreat for a team that values its people",
    body: LETTER.replace(
      "It made me wonder whether a team retreat is on your list for next year.",
      "That tells me looking after your people matters at Northwind, and I think a retreat built around the same idea might interest you.",
    ),
    hook: HOOK,
  });
  assert.equal(values.ok, true);

  const unknown = styleVariantTemplateCheck({
    variantId: "us-v9-other",
    subject: "A 2027 team retreat for Northwind?",
    body: LETTER,
    hook: HOOK,
  });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.reasons.some((reason) => reason.includes("three style variants")), true);

  const noHook = styleVariantTemplateCheck({
    variantId: "us-v3-question",
    subject: "A 2027 team retreat for Northwind?",
    body: LETTER,
    hook: HOOK,
    noHook: true,
  });
  assert.equal(noHook.ok, false);
  if (!noHook.ok) assert.match(noHook.reasons.join(" "), /approved no-hook template/);
});

test("a style variant fails when a canon anchor, the hook, or the word count is missing", () => {
  const missingPace = styleVariantTemplateCheck({
    variantId: "us-v1-values",
    subject: "A retreat",
    body: LETTER.replace("Play, Adaptability, Connection and Experience", "the same four ideas"),
    hook: HOOK,
  });
  assert.equal(missingPace.ok, false);

  const missingHook = styleVariantTemplateCheck({
    variantId: "us-v1-values",
    subject: "A retreat",
    body: LETTER.replace(HOOK, "I was thinking about teams."),
    hook: HOOK,
  });
  assert.equal(missingHook.ok, false);

  const listed = styleVariantTemplateCheck({
    variantId: "us-v3-question",
    subject: "A retreat",
    body: LETTER.replace("Instead of a meeting room", "- Instead of a meeting room"),
    hook: HOOK,
  });
  assert.equal(listed.ok, false);

  const short = styleVariantTemplateCheck({
    variantId: "us-v2-direct",
    subject: "A retreat",
    body: `Hi Ada,\n\n${COCO_INTRO}\n\n${HOOK}\n\n${LETTER_SIGN_OFF}`,
    hook: HOOK,
  });
  assert.equal(short.ok, false);
});
