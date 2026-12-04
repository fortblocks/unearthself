import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";
import { letterForWordCount, wordCount } from "./lead-copy.ts";
import { emptyCoco, LeadCardActions } from "./lead-card-view.ts";
import { letterBodyForSend } from "./hunter-outreach.ts";
import { renderOutreachParts } from "./outreach-rfc822.ts";
import { OUTREACH_PHONE_LINE, OUTREACH_PHONE_TEL, unsubscribeBlock, unsubscribeHtml, unsubscribePlain } from "./outreach-desk.ts";
import { shownLetter, stripFooter } from "./strip-footer.ts";

const LINK = "https://www.unearthself.xyz/u/example-card";

const STORED_OPENER = "I'm Christopher, one of the founders of Unearth Self";
const OPENER = "I'm Chris, one of the founders of Unearth Self";

const LETTER = `Hi Ada,

${OPENER}. This example is for Northwind Example.

${LETTER_SIGN_OFF}`;

const OLD_CLOSE = `Hi Ada,

${STORED_OPENER}. This example letter stands in for a stored draft.

Christopher
Founding Partner`;

function storedTwice(letter: string) {
  return `${letter}\n\n${unsubscribeBlock(LINK)}`;
}

test("a letter with no footer stays a letter, and a stored footer comes off once or twice", () => {
  assert.equal(stripFooter(LETTER), LETTER);
  const once = storedTwice(LETTER);
  const twice = `${once}\n\n${unsubscribeBlock(LINK)}`;
  assert.equal(stripFooter(once), LETTER);
  assert.equal(stripFooter(twice), LETTER);
  assert.equal(stripFooter(stripFooter(twice)), LETTER);
  assert.equal(stripFooter(once).includes("Unsubscribe"), false);
  assert.equal(stripFooter(once).includes("<a "), false);
});

test("C-1113 and C-1257 shapes drop the stored html and plain footers and the old close", () => {
  const jasperShape = storedTwice(OLD_CLOSE);
  const perkedShape = `${OLD_CLOSE.replace("Ada", "Hello")}\n\n${unsubscribeHtml(LINK)}\n${unsubscribePlain(LINK)}\n\n${unsubscribeHtml(LINK)}\n${unsubscribePlain(LINK)}`;
  for (const stored of [jasperShape, perkedShape]) {
    const cleaned = shownLetter(stored);
    assert.equal(cleaned.endsWith(LETTER_SIGN_OFF), true);
    assert.equal(cleaned.includes("Founding Partner"), false);
    assert.equal(cleaned.includes("Unsubscribe"), false);
    assert.equal(cleaned.includes("Christopher Mair"), false);
    assert.equal(cleaned.includes(LINK), false);
    assert.equal(cleaned.includes(OPENER), true);
    assert.equal(cleaned.includes(STORED_OPENER), false);
    assert.equal(shownLetter(cleaned), cleaned);
  }
});

test("an older one-line html footer with the comma title and a tel link comes off", () => {
  const legacy = `${OLD_CLOSE}\n\nChristopher Mair, Founding Partner<br><a href="tel:+14038230506">+1 (403) 823 0506</a><br><a href="https://unearthself.xyz">unearthself.xyz</a><br>Don't want these emails? <a href="${LINK}">Unsubscribe here</a> and we won't contact you again.`;
  const cleaned = shownLetter(legacy);
  assert.equal(cleaned.endsWith(LETTER_SIGN_OFF), true);
  assert.equal(cleaned.includes("tel:"), false);
  assert.equal(cleaned.includes("Founding Partner"), false);
});

test("send and preview render one footer, the four-line block, and the brand link only in html", () => {
  const rendered = renderOutreachParts({
    to: "ada@northwind.example",
    subject: "A note for Northwind Example",
    letter: `${storedTwice(OLD_CLOSE)}\n\n${unsubscribeBlock(LINK)}`,
    unsubscribeUrl: LINK,
  });
  assert.ok(rendered);
  const { html, text } = rendered;
  assert.equal(html.split("Don't want these emails?").length - 1, 1);
  assert.equal(text.split("Don't want these emails?").length - 1, 1);
  assert.equal(html.split(LINK).length - 1, 1);
  assert.equal(text.split(LINK).length - 1, 1);
  assert.equal(html.includes(`<a href="${LINK}">Unsubscribe here</a>`), true);
  assert.equal(text.includes(LETTER_SIGN_OFF), true);
  assert.equal(html.includes(LETTER_SIGN_OFF.replace("\n", "<br>\n")), true);
  assert.equal(text.includes("Founding Partner"), true);
  assert.equal(text.split("Founding Partner").length - 1, 1);
  const block = ["Christopher Mair", "Founding Partner", OUTREACH_PHONE_LINE, "unearthself.xyz"].join("\n");
  assert.equal(text.includes(block), true);
  assert.equal(html.includes(`Christopher Mair<br>Founding Partner<br><a href="${OUTREACH_PHONE_TEL}">${OUTREACH_PHONE_LINE}</a><br><a href="https://unearthself.xyz">unearthself.xyz</a>`), true);
  assert.equal(text.includes(OUTREACH_PHONE_LINE), true);
  assert.equal(html.includes(OUTREACH_PHONE_LINE), true);
  assert.equal(text.includes("tel:"), false);
  assert.equal(html.includes(`<a href="https://unearthself.xyz">${OPENER.slice(OPENER.lastIndexOf("Unearth"))}</a>`), true);
  assert.equal(html.includes('<a href="https://unearthself.xyz">Unearth Self</a>'), true);
  assert.equal(text.includes("<a "), false);
  assert.equal(text.includes(OPENER), true);
  assert.equal(text.includes(STORED_OPENER), false);
  assert.equal(text.includes("Christopher Mair"), true);
  const uneven = renderOutreachParts({
    to: "ada@northwind.example",
    subject: "A note for Northwind Example",
    letter: `Hi Ada,\n\nI write from Unearthself.\n\n${LETTER_SIGN_OFF}`,
    unsubscribeUrl: LINK,
  });
  assert.ok(uneven);
  assert.equal(uneven.html.includes('<a href="https://unearthself.xyz">Unearthself</a>'), true);
  assert.equal(uneven.text.includes("Unearthself"), true);
  assert.equal(uneven.text.includes("<a "), false);
});

test("the word count is the letter, including on the card", () => {
  const dirty = storedTwice(LETTER);
  assert.equal(wordCount(letterForWordCount(dirty)), wordCount(LETTER));
  const html = renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: "example-card",
      coco: emptyCoco({
        stage: "draft-ready",
        stageLabel: "Draft ready",
        touch: 1,
        subject: "A note",
        body: dirty,
        unsubscribeUrl: LINK,
      }),
      subject: "A note",
      body: dirty,
    }),
  );
  assert.equal(html.includes(`${wordCount(LETTER)} words`), true);
  assert.equal(html.includes(`${wordCount(dirty)} words`), false);
  const textarea = html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/);
  assert.equal(textarea?.[1]?.includes("Founding Partner") ?? false, false);
  assert.equal(textarea?.[1]?.includes("Unsubscribe") ?? false, false);
  assert.equal(html.includes("Email footer (added automatically):"), true);
  assert.equal(html.includes(OUTREACH_PHONE_LINE), true);
});

test("a name in the letter stays, and a trailing client opt-out still comes off", () => {
  const named = `Hi Ada,\n\nChristopher Mair hosts a short walk before supper.\n\n${LETTER_SIGN_OFF}`;
  const sent = letterBodyForSend(
    `${named}\n\nDon't want these emails? CLIENT-FOOTER keep this out\n${LINK}`,
    LINK,
  );
  assert.equal(sent.includes("Christopher Mair hosts a short walk before supper."), true);
  assert.equal(sent.includes("CLIENT-FOOTER"), false);
  assert.equal(sent.includes(LINK), false);
  assert.equal(sent.endsWith(LETTER_SIGN_OFF), true);
});

test("a hooked letter with the old intro and a trailing separator renders the current wording", () => {
  const stored = `Hi Ada,\n\n${STORED_OPENER}, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.\n\nThe days follow PACE.\n\nKind regards,\nChristopher\n\n---`;
  const rendered = renderOutreachParts({
    to: "ada@northwind.example",
    subject: "A note for Northwind Example",
    letter: stored,
    unsubscribeUrl: LINK,
  });
  assert.ok(rendered);
  assert.equal(
    rendered.text.includes(
      "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.",
    ),
    true,
  );
  assert.equal(rendered.text.includes(STORED_OPENER), false);
  assert.equal(rendered.text.includes("Kind regards,\nChris"), true);
  assert.equal(rendered.text.includes("---"), false);
  assert.equal(rendered.text.includes("Christopher Mair\nFounding Partner"), true);
  assert.equal(rendered.text.split("Christopher Mair").length - 1, 1);
});
