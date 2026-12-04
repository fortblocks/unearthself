import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { emptyCoco, LeadCardActions } from "./lead-card-view.ts";
import { footerBlock, plainTextPreview, previewFailedBanner, sendNowButton } from "./lead-send-panel.ts";
import { outreachFooterPreview } from "./outreach-desk.ts";
import type { SendNowView } from "./desk-view.ts";

const view = (look: SendNowView["look"], line = ""): SendNowView => ({ look, line, banner: false, link: null, retry: false, refresh: false });
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

test("a disabled Send now is aria-disabled, focusable, iconless and linked to its helper", () => {
  const html = renderToStaticMarkup(sendNowButton(view("disabled", "Preview the letter to turn on Send now."), false, () => undefined, "c-send-line"));
  assert.match(html, /aria-disabled="true"/);
  assert.equal(/\sdisabled(=|\s|>)/.test(html), false, "no native disabled, so the helper stays reachable");
  assert.match(html, /aria-describedby="c-send-line"/);
  assert.equal(html.includes("<svg"), false, "disabled Send now has no icon (LD-16)");
  assert.equal(html.includes("opacity"), false);
});

test("blocked Send now shows a Lock, enabled shows Send, loading reads Sending…", () => {
  assert.match(renderToStaticMarkup(sendNowButton(view("blocked", "x"), false, undefined, "id")), /lucide-lock/);
  const enabled = renderToStaticMarkup(sendNowButton(view("primary"), true, undefined, "id"));
  assert.match(enabled, /lucide-send/);
  assert.equal(enabled.includes("aria-disabled"), false);
  const loading = renderToStaticMarkup(sendNowButton(view("loading"), false, undefined, "id"));
  assert.match(loading, /Sending…/);
  assert.match(loading, /aria-busy="true"/);
});

test("the footer block's text is the footer string byte for byte, one element per line", () => {
  const footer = outreachFooterPreview();
  const html = renderToStaticMarkup(footerBlock(footer));
  assert.equal(text(html), footer);
  assert.equal(html.includes("<a"), false);
  assert.equal((html.match(/<span class="block/g) ?? []).length, footer.split("\n").length);
});

test("the plain-text preview never trims or collapses the letter", () => {
  const letter = "Hello Ada,  \n\n\n\nKind regards,\nChris\n\nChristopher Mair\nFounding Partner\n+1 (403) 823 0506";
  const html = renderToStaticMarkup(plainTextPreview(letter));
  assert.match(html, /whitespace-pre-wrap/);
  assert.equal(html.includes("Hello Ada,  \n\n\n\nKind regards,\nChris\n"), true);
  assert.match(html, /data-preview-footer="plain"/);
  // Body and footer sit in two blocks; only the line break between them is structural.
  assert.equal(text(html), letter.replace("Chris\n\nChristopher", "Chris\nChristopher"));
  const unanchored = renderToStaticMarkup(plainTextPreview("Just a letter.\n\n"));
  assert.equal(unanchored.includes("data-preview-footer"), false);
  assert.equal(unanchored.includes("Just a letter.\n\n"), true);
});

test("a failed preview shows the banner and Try again, not a toast", () => {
  const html = renderToStaticMarkup(previewFailedBanner(() => undefined));
  assert.equal(html.includes("Couldn&#x27;t load the preview."), true);
  assert.match(html, />Try again<\/button>/);
  const panel = renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: "c",
      coco: emptyCoco({ stage: "draft-ready", touch: 1, subject: "A note", body: "Hello." }),
      subject: "A note",
      body: "Hello.",
      previewFailed: true,
      canSend: false,
    }),
  );
  assert.match(panel, /data-preview="failed"/);
  assert.match(panel, /data-send-look="disabled"/);
});

test("the send panel orders Save draft, Preview and Send now, with one primary", () => {
  const html = renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: "c",
      coco: emptyCoco({ stage: "draft-ready", touch: 1, subject: "A note", body: "Hello.", canWithdraw: true }),
      subject: "A note",
      body: "Hello.",
      canSend: true,
      sendView: view("primary"),
    }),
  );
  const save = html.indexOf(">Save draft<");
  const preview = html.indexOf("Preview</button>");
  const send = html.indexOf("Send now</button>");
  assert.ok(save > 0 && preview > save && send > preview);
  assert.equal((html.match(/[\s"]bg-ember[\s"]/g) ?? []).length, 1, "one primary per view");
  assert.equal(html.includes("Wording approved"), true);
  assert.equal(html.includes("Take back wording approval"), true);
  assert.equal(html.includes("This email has not been sent from chris@badlandsbootcamp.com. Preview the letter, then use Send now."), true);
  assert.equal(html.includes("opacity"), false);
});
