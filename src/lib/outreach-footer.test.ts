import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { noHookLetter } from "./coco-letter.ts";
import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";
import { emptyCoco, LeadCardActions } from "./lead-card-view.ts";
import type { Company } from "./lead-score.ts";
import { unsubscribePlain, unsubscribeUrl } from "./hunter-outreach.ts";
import { renderOutreachParts } from "./outreach-rfc822.ts";

const WRITE = "w".repeat(32);

function company(): Company {
  return {
    id: "footer-once",
    org: "Northwind Example",
    domain: "northwind.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
    emailSource: "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: "approved",
  };
}

function textarea(html: string) {
  const start = html.indexOf('id="round-body"');
  const open = html.indexOf(">", start);
  const close = html.indexOf("</textarea>", open);
  return html.slice(open + 1, close);
}

function once(text: string, html: string, link: string) {
  assert.equal(text.split("Don't want these emails?").length - 1, 1);
  assert.equal(html.split("Don't want these emails?").length - 1, 1);
  assert.equal(text.split(link).length - 1, 1);
  assert.equal(html.split(link).length - 1, 1);
  assert.equal(text.includes(unsubscribePlain(link)), true);
  assert.equal(text.split("Christopher Mair\nFounding Partner").length - 1, 1);
}

test("the editor shows the letter unchanged, including a typed name and text after the close", () => {
  let body = `Hi Ada,\n\nA short note.\n\n${LETTER_SIGN_OFF}`;
  const extra = "Christopher is our guide.\nA note after the close.";
  for (const character of extra) {
    body += character;
    const html = renderToStaticMarkup(
      createElement(LeadCardActions, {
        cardId: "round",
        coco: emptyCoco({
          stage: "draft-ready",
          stageLabel: "Draft ready",
          touch: 1,
          subject: "A note",
          body,
          canApproveWording: true,
        }),
        subject: "A note",
        body,
        onBody: (next) => {
          assert.equal(next, body);
        },
      }),
    );
    assert.equal(textarea(html), body);
    assert.equal(html.includes("Email footer (added automatically):"), true);
    assert.equal(textarea(html).includes("Don't want these emails?"), false);
  }
  assert.equal(body.endsWith("Christopher is our guide.\nA note after the close."), true);
  assert.equal(body.includes("Christopher "), true);
});

test("send renders the saved letter plus exactly one legal footer", () => {
  process.env.HUNTER_WRITE_TOKEN = WRITE;
  try {
    const card = company();
    const letter = noHookLetter(card);
    assert.ok(letter);
    assert.equal(letter.body.includes("Don't want these emails?"), false);
    assert.equal(letter.body.endsWith(LETTER_SIGN_OFF), true);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const rendered = renderOutreachParts({
      to: "Ada North <ada@northwind.example>",
      subject: letter.subject,
      letter: letter.body,
      unsubscribeUrl: link,
    });
    assert.ok(rendered);
    once(rendered.text, rendered.html, link);
    assert.equal(rendered.text.startsWith(letter.body), true);
    assert.equal(rendered.text, `${letter.body}\n\n${unsubscribePlain(link)}`);
    const typed = `${letter.body}\nChristopher is our guide.`;
    const kept = renderOutreachParts({
      to: "Ada North <ada@northwind.example>",
      subject: letter.subject,
      letter: typed,
      unsubscribeUrl: link,
    });
    assert.ok(kept);
    assert.equal(kept.text.includes("Christopher is our guide."), true);
    once(kept.text, kept.html, link);
  } finally {
    delete process.env.HUNTER_WRITE_TOKEN;
  }
});

test("every send path reaches the one place that appends the footer", () => {
  const send = readFileSync(new URL("./outreach-send.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("./desk-outreach.ts", import.meta.url), "utf8");
  const rfc = readFileSync(new URL("./outreach-rfc822.ts", import.meta.url), "utf8");
  assert.match(rfc, /const text = letter \? `\$\{letter\}\\n\\n\$\{textFooter\}` : textFooter;/);
  assert.equal(send.split("renderOutreachParts(").length - 1, 2);
  assert.match(send, /export async function previewOutreach/);
  assert.match(send, /export async function sendOutreachCurrent/);
  assert.match(send, /export async function sendOutreachNow/);
  assert.match(send, /return sendOutreachNow\(/);
  assert.match(desk, /const result = await sendOutreachNow\(/);
  assert.match(desk, /const sent = await sendOutreachCurrent\(/);
});
