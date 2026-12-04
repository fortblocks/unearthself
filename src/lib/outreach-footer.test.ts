import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";
import { letterForWordCount, wordCount } from "./lead-copy.ts";
import { emptyCoco, LeadCardActions } from "./lead-card-view.ts";
import { letterBodyForSend } from "./hunter-outreach.ts";
import { renderOutreachParts } from "./outreach-rfc822.ts";
import { OUTREACH_PHONE_LINE, OUTREACH_PHONE_TEL, unsubscribeBlock, unsubscribeHtml, unsubscribePlain } from "./outreach-desk.ts";
import { letterForStore, shownLetter, stripFooter } from "./strip-footer.ts";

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

const KEPT = `Hi Ada,

I'm Chris, one of the founders of Unearth Self. This example is for Northwind Example.

Kind regards,
Chris`;

function sentOnce(stored: string) {
  const shown = shownLetter(stored, LINK);
  const sent = letterBodyForSend(stored, LINK);
  assert.equal(shown, sent);
  assert.equal(shown, KEPT);
  const rendered = renderOutreachParts({
    to: "ada@northwind.example",
    subject: "A note for Northwind Example",
    letter: stored,
    unsubscribeUrl: LINK,
  });
  assert.ok(rendered);
  assert.equal(rendered.text.split("Don't want these emails?").length - 1, 1);
  assert.equal(rendered.text.split(LINK).length - 1, 1);
  assert.equal(rendered.text.startsWith(KEPT), true);
}

test("a letter's own url, hostname, phone, or address stays", () => {
  const pages = [
    `${KEPT}\n\nHere is our page:\n\nhttps://www.unearthself.xyz/badlands`,
    `${KEPT}\n\nunearthself.xyz`,
    `${KEPT}\n\n+1 (403) 823 0506`,
    `${KEPT}\n\nPhone: +1 403 823 0506`,
    `${KEPT}\n\n+1 403 823 0506`,
    `${KEPT}\n\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada`,
  ];
  for (const page of pages) {
    assert.equal(letterForStore(page, LINK), page);
    assert.equal(shownLetter(page, LINK), page);
    assert.equal(letterBodyForSend(page, LINK), page);
  }
});

test("show and send use one letter, including a trailing opt-out", () => {
  const blanks = `${KEPT}\n\n\nA third blank stays.`;
  assert.equal(shownLetter(blanks, LINK), blanks);
  assert.equal(letterBodyForSend(blanks, LINK), blanks);
  const spaced = `${KEPT} `;
  assert.equal(shownLetter(spaced, LINK), spaced);
  assert.equal(letterBodyForSend(spaced, LINK), spaced);
  const optOut = `${KEPT}\n\nDon't want these emails? CLIENT-FOOTER keep this out\n${LINK}`;
  assert.equal(shownLetter(optOut, LINK), KEPT);
  assert.equal(letterBodyForSend(optOut, LINK), KEPT);
});

test("stored footers with a folded apostrophe, a mid-line cut, or a non-breaking space come off once", () => {
  sentOnce(`${KEPT}\n\nChristopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\nBadlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon&#39;t want these emails? Unsubscribe here and we won&#39;t contact you again.\n${LINK}`);
  sentOnce(`${KEPT}\n\nChristopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\nDon\u2019t want these emails? Unsubscribe here and we won\u2019t contact you again.\n${LINK}`);
  sentOnce(`Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self. This example is for Northwind Example.\n\nKind regards,\nChrisDon&#39;t want these emails? Unsubscribe here and we wo`);
  sentOnce(`${KEPT}\n\nChristopher\u00a0Mair\nFounding Partner\n+1\u00a0(403)\u00a0823\u00a00506\nunearthself.xyz\nDon't&nbsp;want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`);
});

test("historical footer wordings, written out in full, come off once", () => {
  const historical = [
    `${KEPT}\n\nChristopher Mair\nFounding Partner\nPhone: +1 403 823 0506\nhttps://unearthself.xyz\nBadlands Bootcamp is a programme by Unearthself, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    `${KEPT}\n\nSent by Christopher Mair on behalf of Unearth Self, a trading name of RA Hamilton Limited.\nChristopher Mair\nFounding Partner\nPhone: +1 403 823 0506\nhttps://unearthself.xyz\nBadlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    `${KEPT}\n\nChristopher Mair\nFounding Partner\nPhone: +1 403 823 0506\nhttps://unearthself.xyz\nBadlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    `${KEPT}\n\nChristopher Mair, Founding Partner\n+1 403 823 0506\nunearthself.xyz\nBadlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    `${KEPT}\n\nChristopher Mair, Founding Partner\n+1 403 823 0506\nunearthself.xyz\nBadlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    `${KEPT}\n\nChristopher Mair, Founding Partner\n+1 403 823 0506\nunearthself.xyz\n\nBadlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada\nThis is a business solicitation from Unearth Self.\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    `${KEPT}\n\nChristopher Mair<br>Founding Partner<br><a href="tel:+14038230506">+1 (403) 823 0506</a><br><a href="https://unearthself.xyz">unearthself.xyz</a><br>Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited<br>356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada<br>This is a business solicitation from Unearth Self.<br>Don't want these emails? <a href="${LINK}">Unsubscribe here</a> and we won't contact you again.`,
    `${KEPT}\n\nChristopher Mair, Founding Partner<br><a href="tel:+14038230506">+1 403 823 0506</a><br><a href="https://www.unearthself.xyz">unearthself.xyz</a><br><br>Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited<br>356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada<br>This is a business solicitation from Unearth Self.<br>Don't want these emails? <a href="${LINK}">Unsubscribe here</a> and we won't contact you again.`,
    `${KEPT}\n\nDon't want these emails? Unsubscribe here: ${LINK} and we won't contact you again.`,
    `${KEPT}\n\nDon't want these emails? <a href="${LINK}">Unsubscribe here</a> and we won't contact you again.`,
    `${KEPT}\n\n<a href="${LINK}">unsubscribe</a>`,
    `${KEPT}\n\nunsubscribe: ${LINK}`,
  ];
  for (const stored of historical) sentOnce(stored);
});

test("the opening phrase swap accepts a curly apostrophe, I am, and a double space", () => {
  assert.equal(
    shownLetter(`Hi Ada,\n\nI\u2019m Christopher, one of the founders of Unearth Self. Hello.\n\n${LETTER_SIGN_OFF}`, LINK),
    `Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self. Hello.\n\n${LETTER_SIGN_OFF}`,
  );
  assert.equal(
    shownLetter(`Hi Ada,\n\nI am Christopher, one of the founders of Unearth Self. Hello.\n\n${LETTER_SIGN_OFF}`, LINK),
    `Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self. Hello.\n\n${LETTER_SIGN_OFF}`,
  );
  assert.equal(
    shownLetter(`Hi Ada,\n\nI'm  Christopher,  one of the founders of Unearth Self. Hello.\n\n${LETTER_SIGN_OFF}`, LINK),
    `Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self. Hello.\n\n${LETTER_SIGN_OFF}`,
  );
  assert.equal(shownLetter("Christopher Mair hosts the walk.", LINK), "Christopher Mair hosts the walk.");
});

const ADDRESS = "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada";
const SOLICIT = "This is a business solicitation from Unearth Self.";
const BUSINESS = "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited";

function expectLetter(stored: string, body: string) {
  assert.equal(letterForStore(stored, LINK), body);
  assert.equal(shownLetter(stored, LINK), body);
  assert.equal(letterBodyForSend(stored, LINK), body);
  const rendered = renderOutreachParts({
    to: "ada@northwind.example",
    subject: "A note for Northwind Example",
    letter: stored,
    unsubscribeUrl: LINK,
  });
  assert.ok(rendered);
  assert.equal(rendered.text, `${body}\n\n${unsubscribePlain(LINK)}`);
}

test("trailing spaces, tabs, and NBSP on footer lines still come off with the lines above the marker", () => {
  expectLetter(
    `${KEPT}\n\nChristopher Mair   \nFounding Partner\t\n+1 (403) 823 0506\u00a0\nunearthself.xyz  \n${ADDRESS} \n${SOLICIT}\t\nDon't want these emails? Unsubscribe here and we won't contact you again.  \n${LINK}`,
    KEPT,
  );
  expectLetter(
    `${KEPT}\n\n+1 (403) 823 0506   \nunearthself.xyz\t\n${ADDRESS}\u00a0\n${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
    KEPT,
  );
  expectLetter(`${KEPT}\n\n${ADDRESS}  \n${SOLICIT}\t\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`, KEPT);
});

test("a notice cut off before the question mark, and a one-line footer, come off once", () => {
  expectLetter(
    `${KEPT}\n\nChristopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\n${BUSINESS}\n${ADDRESS}\n${SOLICIT}\nDon't want these ema`,
    KEPT,
  );
  expectLetter(
    `${KEPT}\n\nChristopher Mair Founding Partner +1 (403) 823 0506 unearthself.xyz ${BUSINESS} ${ADDRESS} ${SOLICIT} Don't want these emails? Unsubscribe here and we won't contact you again. ${LINK}`,
    KEPT,
  );
});

test("marker text inside a last sentence stays, in the letter and in the editor", () => {
  const sentences = [
    `${KEPT}\n\nChristopher Mair hosts the walk.`,
    `${KEPT}\n\nI wrote Don't want these emails? in the last line.`,
    `${KEPT}\n\nMeet Christopher Mair, Founding Partner of the afternoon walk.`,
    `${KEPT}\n\nThis is a business solicitation from Unearth Self, or so the sentence says.`,
  ];
  for (const sentence of sentences) {
    assert.equal(letterForStore(sentence, LINK), sentence);
    assert.equal(shownLetter(sentence, LINK), sentence);
  }
  const html = renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: "example-card",
      coco: emptyCoco({
        stage: "draft-ready",
        stageLabel: "Draft ready",
        touch: 1,
        subject: "A note",
        body: sentences[1],
        unsubscribeUrl: LINK,
      }),
      subject: "A note",
      body: sentences[1],
    }),
  );
  const textarea = html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/);
  assert.equal(textarea?.[1]?.includes("in the last line.") ?? false, true);
  assert.equal(textarea?.[1]?.includes("hosts the walk") ?? false, false);
});

test("a close with trailing whitespace or a padded separator still swaps", () => {
  assert.equal(
    letterForStore(
      `Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self. This example is for Northwind Example.\n\nKind regards,\nChristopher   `,
      LINK,
    ),
    KEPT,
  );
  assert.equal(
    shownLetter(
      `Hi Ada,\n\nI'm Chris, one of the founders of Unearth Self. This example is for Northwind Example.\n\nKind regards,\nChristopher\n\n---  `,
      LINK,
    ),
    KEPT,
  );
  assert.equal(shownLetter(`${KEPT} `, LINK), `${KEPT} `);
});

test("folded amp and apostrophe entities come off", () => {
  const amped = `Hi Ada,\n\nNorthwind &amp; Co.\n\nKind regards,\nChris`;
  expectLetter(
    `${amped}\n\nChristopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\n${BUSINESS}\n${ADDRESS}\n${SOLICIT}\nDon&rsquo;t want these emails? Unsubscribe here and we won&#8217;t contact you again.\n${LINK}`,
    amped,
  );
  assert.equal(letterForStore(amped, LINK), amped);
  assert.equal(letterForStore(`${KEPT}\n\n+1 (403) 823 0506`, LINK), `${KEPT}\n\n+1 (403) 823 0506`);
});

test("a letter that ends on its own phone, host, or address keeps those lines", () => {
  const endings = [
    `P.S. You can find us here:\n${ADDRESS}\nunearthself.xyz`,
    `Call me any time:\n+1 (403) 823 0506\nunearthself.xyz`,
    `P.S. Visit or call:\n+1 403 823 0506\n${ADDRESS}`,
  ];
  for (const ending of endings) {
    for (const stored of [`${KEPT}\n\n${ending}`, `${KEPT}\r\n\r\n${ending.replaceAll("\n", "\r\n")}`]) {
      const body = stored.replace(/\r\n/g, "\n");
      assert.equal(shownLetter(stored, LINK), body);
      assert.equal(letterBodyForSend(stored, LINK), body);
      assert.equal(letterForStore(stored, LINK), body);
    }
  }
});

test("w1CutExactThreeLineRemnant cuts phone, host, address after a blank line and no colon", () => {
  expectLetter(`${KEPT}\n\n+1 (403) 823 0506\nunearthself.xyz\n${ADDRESS}`, KEPT);
  const afterColon = `${KEPT}\n\nCall me any time:\n\n+1 (403) 823 0506\nunearthself.xyz\n${ADDRESS}`;
  assert.equal(shownLetter(afterColon, LINK), afterColon);
  assert.equal(letterBodyForSend(afterColon, LINK), afterColon);
  assert.equal(letterForStore(afterColon, LINK), afterColon);
});

test("a phone and host in the footer slot come off, and a signature typed under the close stays", () => {
  expectLetter(`${KEPT}\n\n+1 (403) 823 0506\nunearthself.xyz`, KEPT);
  const typedUnder = `${KEPT}\n+1 (403) 823 0506\nunearthself.xyz`;
  assert.equal(shownLetter(typedUnder, LINK), typedUnder);
  assert.equal(letterBodyForSend(typedUnder, LINK), typedUnder);
  assert.equal(letterForStore(typedUnder, LINK), typedUnder);
  const signature = `${KEPT}\nChristopher Mair\nFounding Partner`;
  assert.equal(shownLetter(signature, LINK), signature);
  assert.equal(letterBodyForSend(signature, LINK), signature);
  assert.equal(letterForStore(signature, LINK), signature);
  expectLetter(`${KEPT}\nChristopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz`, KEPT);
  expectLetter(`${KEPT}\n${ADDRESS}\n${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`, KEPT);
  const legal = `${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`;
  const afterColon = `${KEPT}\n\nCall me any time:\n+1 (403) 823 0506\nunearthself.xyz\n\n${legal}`;
  expectLetter(afterColon, `${KEPT}\n\nCall me any time:\n+1 (403) 823 0506\nunearthself.xyz`);
});

test("a P.S., a three-line run with no blank, and a lead-in keep their contact lines", () => {
  const postscript = `${KEPT}\n\nP.S. Reach me\n\n+1 (403) 823 0506\nunearthself.xyz`;
  assert.equal(shownLetter(postscript, LINK), postscript);
  assert.equal(letterBodyForSend(postscript, LINK), postscript);
  assert.equal(letterForStore(postscript, LINK), postscript);
  const threeLines = `${KEPT}\n+1 (403) 823 0506\nunearthself.xyz\n${ADDRESS}`;
  assert.equal(shownLetter(threeLines, LINK), threeLines);
  assert.equal(letterBodyForSend(threeLines, LINK), threeLines);
  assert.equal(letterForStore(threeLines, LINK), threeLines);
  const legal = `${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`;
  const leadIns = ["Call me :)", "Reach me \u2014", "Reach me\uFF1A", "Note: the number is below"];
  for (const lead of leadIns) {
    const stored = `${KEPT}\n\n${lead}\n+1 (403) 823 0506\nunearthself.xyz\n\n${legal}`;
    expectLetter(stored, `${KEPT}\n\n${lead}\n+1 (403) 823 0506\nunearthself.xyz`);
  }
});

test("a marker inside a sentence stays, including quotes, dashes, marks, emoji, and digits", () => {
  const sentences = [
    `If you ever wonder "Don't want these emails?" just tell me.`,
    `(Don't want these emails? Tell me.)`,
    `Welcome Dr.Christopher Mair, Founding Partner`,
    `If you ever wonder \u201cDon't want these emails?\u201d just tell me.`,
    `Wait\u2014Don't want these emails? just tell me.`,
    `*Don't want these emails? just tell me.`,
    `[Don't want these emails? just tell me.`,
    `👋Don't want these emails? just tell me.`,
    `Room 4Don't want these emails? just tell me.`,
  ];
  for (const sentence of sentences) {
    assert.equal(shownLetter(sentence, LINK), sentence);
    assert.equal(letterBodyForSend(sentence, LINK), sentence);
    assert.equal(letterForStore(sentence, LINK), sentence);
  }
  const html = renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: "example-card",
      coco: emptyCoco({
        stage: "draft-ready",
        stageLabel: "Draft ready",
        touch: 1,
        subject: "A note",
        body: sentences[0],
        unsubscribeUrl: LINK,
      }),
      subject: "A note",
      body: sentences[0],
    }),
  );
  const textarea = html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/);
  assert.equal(textarea?.[1]?.includes("just tell me.") ?? false, true);
});

test("a truncated notice, a double-spaced footer, and a mid-line phone cut come off once", () => {
  const prose = `Hi Ada,\n\nHello there.\n\nKind regards,\nChris`;
  const notice = "Don't want these emails? Unsubscribe here and we won't contact you again.";
  const footer = unsubscribePlain(LINK);
  assert.equal(footer.startsWith("Christopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\n"), true);
  for (let length = 1; length <= notice.length; length += 1) {
    const prefix = notice.slice(0, length);
    const plain = `${prose}\n\n${prefix}`;
    const glued = `${prose}${prefix}`;
    const crlf = plain.replaceAll("\n", "\r\n");
    if (length < 12) {
      assert.equal(shownLetter(plain, LINK), plain, prefix);
      assert.equal(shownLetter(glued, LINK), glued, prefix);
      continue;
    }
    assert.equal(shownLetter(plain, LINK), prose, prefix);
    assert.equal(letterBodyForSend(plain, LINK), prose, prefix);
    assert.equal(letterForStore(plain, LINK), prose, prefix);
    assert.equal(shownLetter(glued, LINK), prose, `glued ${prefix}`);
    assert.equal(letterBodyForSend(glued, LINK), prose, `glued ${prefix}`);
    assert.equal(letterForStore(glued, LINK), prose, `glued ${prefix}`);
    assert.equal(shownLetter(crlf, LINK), prose, `crlf ${prefix}`);
  }
  const pastName = "Christopher Mair\n".length;
  for (let length = 1; length <= footer.length; length += 1) {
    const prefix = footer.slice(0, length);
    const plain = `${prose}\n\n${prefix}`;
    const glued = `${prose}${prefix}`;
    if (length < pastName) {
      assert.equal(shownLetter(plain, LINK), plain, `footer ${length}`);
      assert.equal(letterBodyForSend(plain, LINK), plain, `footer ${length}`);
      assert.equal(letterForStore(plain, LINK), plain, `footer ${length}`);
    } else {
      assert.equal(shownLetter(plain, LINK), prose, `footer ${length}`);
      assert.equal(letterBodyForSend(plain, LINK), prose, `footer ${length}`);
      assert.equal(letterForStore(plain, LINK), prose, `footer ${length}`);
      if (length % 25 === 0) assert.equal(shownLetter(plain.replaceAll("\n", "\r\n"), LINK), prose, `crlf footer ${length}`);
    }
    if (length < 12) {
      assert.equal(shownLetter(glued, LINK), glued, `glued footer ${length}`);
      continue;
    }
    assert.equal(shownLetter(glued, LINK), prose, `glued footer ${length}`);
    assert.equal(letterBodyForSend(glued, LINK), prose, `glued footer ${length}`);
    assert.equal(letterForStore(glued, LINK), prose, `glued footer ${length}`);
  }
  const phoneAt = footer.indexOf("+1 (403) 823 0506");
  const midPhone = `${footer.slice(0, phoneAt)}+1 (40`;
  expectLetter(`${prose}\n\n${midPhone}`, prose);
  expectLetter(`${prose}\n\n${footer.split("\n").join("\n\n")}`, prose);
  const room = `Room 4Don't want these emails? Unsubscribe here, I tell clients. Thanks!`;
  assert.equal(shownLetter(room, LINK), room);
  assert.equal(letterBodyForSend(room, LINK), room);
  assert.equal(letterForStore(room, LINK), room);
  const sameLine = `ThanksChristopher Mair, Founding Partner and welcome.`;
  assert.equal(shownLetter(sameLine, LINK), sameLine);
  assert.equal(letterBodyForSend(sameLine, LINK), sameLine);
  assert.equal(letterForStore(sameLine, LINK), sameLine);
});

function textareaLetter(body: string) {
  const html = renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: "example-card",
      coco: emptyCoco({
        stage: "draft-ready",
        stageLabel: "Draft ready",
        touch: 1,
        subject: "A note",
        body,
        unsubscribeUrl: LINK,
      }),
      subject: "A note",
      body,
      onBody: (value: string) => value,
    }),
  );
  const textarea = html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/);
  return (textarea?.[1] ?? "")
    .replaceAll("&amp;", "&")
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function typeInTextarea(start: string, typed: string) {
  let body = start;
  for (const char of typed) {
    const shown = textareaLetter(body);
    body = `${shown}${char}`;
  }
  return textareaLetter(body);
}

test("typing a name after a blank line keeps the sentence", () => {
  const start = `Hi Ada,\n\nHello there.\n\n`;
  for (const typed of ["Christopher is our guide.", "Christopher Mair is our guide."]) {
    const shown = typeInTextarea(start, typed);
    assert.equal(shown, `${start}${typed}`);
  }
  const name = `${start}Christopher Mair`;
  assert.equal(textareaLetter(name), name);
  expectLetter(name, name);
});

test("a notice or solicitation joined on one line comes off once", () => {
  const prose = `Hi Ada,\n\nKind regards,\nChris`;
  const notice = "Don't want these emails? Unsubscribe here and we won't contact you again.";
  expectLetter(`${prose}\n\n${notice} https://unearthself.xyz/u/abc`, prose);
  expectLetter(`${prose}\n\n${SOLICIT} ${notice}`, prose);
  const sentence = `${prose}\n\nDon't want these emails? Unsubscribe here, I tell clients. Thanks!`;
  expectLetter(sentence, sentence);
  const htmlNotice = `Don't want these emails? <a href="${LINK}">Unsubscribe here</a> and we won't contact you again.`;
  expectLetter(`${prose}\n\n${htmlNotice}`, prose);
  const htmlSentence = `${prose}\n\n${htmlNotice} See you in the coulees.`;
  expectLetter(htmlSentence, htmlSentence);
});

test("a same-line tail, a truncated phone, a close, and a short html notice stay or go with the footer", () => {
  const prose = `Hi Ada,\n\nHello there.\n\nKind regards,\nChris`;
  const welcome = `${prose}\n\nThanksChristopher Mair, Founding Partner and welcome.`;
  expectLetter(welcome, welcome);
  const bareName = `${prose}\n\nThanksChristopher Mair`;
  expectLetter(bareName, bareName);
  const footer = unsubscribePlain(LINK);
  const phoneAt = footer.indexOf("+1 (403) 823 0506");
  expectLetter(`${prose}\n\n${footer.slice(0, phoneAt)}+1 (40`, prose);
  const addressAt = footer.indexOf("356 4th Street West");
  expectLetter(`${prose}\n\n${footer.slice(0, addressAt)}356 4th`, prose);
  const plainNotice = "Don't want these emails? Unsubscribe here and we won't contact you again.";
  expectLetter(`${prose}\n\n${plainNotice}\nPhone: +1 40`, prose);
  expectLetter(`${prose}\n\n${plainNotice}\n356 4th`, prose);
  const notice = `Don't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`;
  const against = `${KEPT}\n+1 (403) 823 0506\nunearthself.xyz\n\n${notice}`;
  expectLetter(against, `${KEPT}\n+1 (403) 823 0506\nunearthself.xyz`);
  expectLetter(`${KEPT}\n\n+1 (403) 823 0506\nunearthself.xyz\n\n${notice}`, KEPT);
  const shortHtml = `${prose}\n\n<a>x</a>`;
  expectLetter(shortHtml, shortHtml);
});

test("a sign-off is not a one-character footer prefix", () => {
  const bodies = [
    `Kind regards,\n\nChris`,
    `Hello there.\n\nChris`,
    `Christopher`,
    `Hello there.\n\nChristopher`,
    `Ch`,
    `Hello there.\n\nCh`,
    `C`,
    `Hello there.\n\nC`,
    `Kind regards,\nChris\n\nC`,
  ];
  for (const body of bodies) expectLetter(body, body);
});

test("a seeded letter never loses a non-footer line", () => {
  const seed = 20261204;
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let next = Math.imul(state ^ (state >>> 15), 1 | state);
    next = (next + Math.imul(next ^ (next >>> 7), 61 | next)) ^ next;
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
  const sentences = [
    "The hoodoos are the point of the week.",
    "We walk the coulees in the afternoon.",
    `If you ever wonder "Don't want these emails?" just tell me.`,
    "(Don't want these emails? Tell me.)",
    "Welcome Dr.Christopher Mair, Founding Partner",
    "Room 4Don't want these emails? just tell me.",
    "ThanksChristopher Mair, Founding Partner and welcome.",
    "P.S. Reach me",
    "The evenings end at Basecamp.",
    "Northwind Example is a made-up company.",
  ];
  const footer = unsubscribePlain(LINK);
  const notice = "Don't want these emails? Unsubscribe here and we won't contact you again.";
  for (let trial = 0; trial < 48; trial += 1) {
    const count = 2 + Math.floor(random() * 3);
    const picked: string[] = [];
    for (let index = 0; index < count; index += 1) picked.push(sentences[Math.floor(random() * sentences.length)] ?? sentences[0]);
    const letter = `Hi Ada,\n\n${picked.join("\n\n")}\n\nKind regards,\nChris`;
    const mode = Math.floor(random() * 3);
    const source = mode === 2 ? notice : footer;
    const length = 1 + Math.floor(random() * source.length);
    const prefix = source.slice(0, mode === 2 ? Math.max(12, length) : length).slice(0, source.length);
    const trailingPool = [
      "The team walks back before supper.",
      "Christopher is our guide.",
      "Christopher Mair is our guide.",
      "Christopher Mair",
      "ThanksChristopher Mair, Founding Partner and welcome.",
      "P.S. The hoodoos can wait until morning.",
    ];
    const trailing = trailingPool[trial % trailingPool.length] ?? trailingPool[0];
    const withParagraph = `${letter}\n\n${trailing}`;
    for (const source of [letter, withParagraph]) {
      const stored =
        mode === 1 ? `${source}${prefix}` : mode === 0 ? `${source}\n\n${prefix}`.replaceAll("\n", "\r\n") : `${source}\n\n${prefix}`;
      const shown = shownLetter(stored, LINK);
      const sent = letterBodyForSend(stored, LINK);
      const saved = letterForStore(stored, LINK);
      for (const line of source.split("\n")) {
        if (!line.trim()) continue;
        assert.equal(shown.startsWith(source) || shown.includes(`\n${line}\n`) || shown.endsWith(line), true, `seed ${seed} trial ${trial} lost ${line}`);
        assert.equal(sent.includes(line), true, `seed ${seed} trial ${trial} lost ${line}`);
        assert.equal(saved.includes(line), true, `seed ${seed} trial ${trial} lost ${line}`);
      }
      assert.equal(shown.startsWith(source), true, `seed ${seed} trial ${trial} lost the paragraph after the close`);
      assert.equal(sent.startsWith(source), true, `seed ${seed} trial ${trial} lost the paragraph after the close`);
      assert.equal(saved.startsWith(source), true, `seed ${seed} trial ${trial} lost the paragraph after the close`);
    }
  }
});

test("the corporate follow-up closes with Kind regards, Chris", () => {
  const source = readFileSync(new URL("./bot-copy.ts", import.meta.url), "utf8");
  assert.equal(source.includes("twenty-minute call is the next useful thing. If it has moved, say so and we release it.\\n\\nKind regards,\\nChris"), true);
  assert.equal(source.includes("\\n\\nChristopher"), false);
});

const FOOTER_BASES = [
  `Christopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\n${BUSINESS}\n${ADDRESS}\n${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
  `Christopher Mair\nFounding Partner\nPhone: +1 403 823 0506\nhttps://unearthself.xyz\nBadlands Bootcamp is a programme by Unearthself, a trading name of RA Hamilton Limited\n${ADDRESS}\n${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
  `Sent by Christopher Mair on behalf of Unearth Self, a trading name of RA Hamilton Limited.\nChristopher Mair\nFounding Partner\nPhone: +1 403 823 0506\nhttps://unearthself.xyz\nBadlands Bootcamp is a programme by Unearth Self, a trading name of RA Hamilton Limited\n${ADDRESS}\n${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
  `Christopher Mair, Founding Partner\n+1 403 823 0506\nunearthself.xyz\n\n${BUSINESS}\n${ADDRESS}\n${SOLICIT}\nDon't want these emails? Unsubscribe here and we won't contact you again.\n${LINK}`,
];

const PROPERTY_BODIES = [
  KEPT,
  `${KEPT}\n\nHere is our page:\n\nhttps://www.unearthself.xyz/badlands`,
  `${KEPT}\n\nunearthself.xyz`,
  `${KEPT}\n\n+1 (403) 823 0506`,
  `${KEPT}\n\nPhone: +1 403 823 0506`,
  `${KEPT}\n\n+1 403 823 0506`,
  `${KEPT}\n\n${ADDRESS}`,
  `${KEPT}\n\nChristopher Mair hosts the walk.`,
  `${KEPT}\n\nI wrote Don't want these emails? in the last line.`,
  `${KEPT}\n\nMeet Christopher Mair, Founding Partner of the afternoon walk.`,
  `Hi Ada,\n\nNorthwind &amp; Co.\n\nKind regards,\nChris`,
];

function shaped(footer: string, shape: "full" | "truncate" | "oneline" | "phone" | "address") {
  let next = footer;
  if (shape === "phone") {
    const lines = next.split("\n");
    const at = lines.findIndex((line) => /^(\+1 |Phone: )/.test(line.trim()));
    next = at < 0 ? next : lines.slice(at).join("\n");
  }
  if (shape === "address") {
    const lines = next.split("\n");
    const at = lines.findIndex((line) => line.includes("356 4th Street West"));
    next = at < 0 ? next : lines.slice(at).join("\n");
  }
  if (shape === "truncate") {
    const at = next.indexOf("Don't want these emails?");
    next = at < 0 ? next : `${next.slice(0, at)}Don't want these ema`;
  }
  if (shape === "oneline") next = next.replaceAll("\n", " ");
  return next;
}

test("any letter plus any stored footer variant sends one footer and keeps the letter", () => {
  const shapes = ["full", "truncate", "oneline", "phone", "address"] as const;
  const apostrophes = ["'", "&#39;", "&rsquo;", "&#8217;", "\u2019"];
  const pads = ["", "  ", "\t", "\u00a0"];
  const footers: { label: string; text: string }[] = [];
  FOOTER_BASES.forEach((base, baseIndex) => {
    for (const shape of shapes) {
      for (const mark of apostrophes) {
        for (const pad of pads) {
          let text = shaped(base, shape).replaceAll("'", mark);
          if (pad) text = text.split("\n").map((line) => (line ? `${line}${pad}` : line)).join("\n");
          footers.push({ label: `${baseIndex}:${shape}:${mark}:${JSON.stringify(pad)}`, text });
        }
        let nbsp = shaped(base, shape).replaceAll("'", mark).replaceAll(" ", "\u00a0");
        footers.push({ label: `${baseIndex}:${shape}:${mark}:nbsp`, text: nbsp });
      }
    }
  });
  const remnant = `+1 (403) 823 0506\nunearthself.xyz\n${ADDRESS}`;
  for (const pad of pads) {
    const text = pad ? remnant.split("\n").map((line) => `${line}${pad}`).join("\n") : remnant;
    footers.push({ label: `remnant:${JSON.stringify(pad)}`, text });
  }
  footers.push({ label: "remnant:nbsp", text: remnant.replaceAll(" ", "\u00a0") });
  for (const body of PROPERTY_BODIES) {
    for (const footer of footers) {
      const stored = `${body}\n\n${footer.text}`;
      assert.equal(letterForStore(stored, LINK), body, footer.label);
      assert.equal(shownLetter(stored, LINK), body, footer.label);
      const rendered = renderOutreachParts({
        to: "ada@northwind.example",
        subject: "A note for Northwind Example",
        letter: stored,
        unsubscribeUrl: LINK,
      });
      assert.ok(rendered, footer.label);
      assert.equal(rendered.text, `${body}\n\n${unsubscribePlain(LINK)}`, footer.label);
    }
  }
});
