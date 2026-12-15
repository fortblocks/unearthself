import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PANEL_LOCKS_PAGE_SCROLL,
  isEscapeKey,
  readPageScroll,
  restorePageScroll,
  type PageScrollSnapshot,
} from "./badlanderPanel.ts";

function view(scrollX: number, scrollY: number) {
  const calls: Array<[number, number]> = [];
  return {
    scrollX,
    scrollY,
    scrollTo(x: number, y: number) {
      calls.push([x, y]);
      this.scrollX = x;
      this.scrollY = y;
    },
    calls,
  };
}

function doc(bodyOverflow: string, htmlOverflow: string) {
  return {
    body: { style: { overflow: bodyOverflow } },
    documentElement: { style: { overflow: htmlOverflow } },
  };
}

test("escape closes the badlander panel and other keys do not", () => {
  assert.equal(isEscapeKey("Escape"), true);
  assert.equal(isEscapeKey("Esc"), false);
  assert.equal(isEscapeKey("Enter"), false);
  assert.equal(isEscapeKey("escape"), false);
});

test("closing a scroll-locked panel clears leftover overflow and restores position", () => {
  const before: PageScrollSnapshot = {
    bodyOverflow: "",
    htmlOverflow: "",
    scrollX: 0,
    scrollY: 480,
  };
  const page = doc("hidden", "hidden");
  const scrolling = view(0, 120);
  restorePageScroll(before, page, scrolling, true);
  assert.equal(page.body.style.overflow, "");
  assert.equal(page.documentElement.style.overflow, "");
  assert.deepEqual(scrolling.calls, [[0, 480]]);
  assert.equal(scrolling.scrollY, 480);
});

test("closing a scroll-locked panel does not jump when the position never moved", () => {
  const before = readPageScroll(doc("", ""), view(0, 240));
  const page = doc("hidden", "");
  const scrolling = view(before.scrollX, before.scrollY);
  restorePageScroll(before, page, scrolling, true);
  assert.equal(page.body.style.overflow, "");
  assert.equal(page.documentElement.style.overflow, "");
  assert.equal(scrolling.calls.length, 0);
  assert.equal(scrolling.scrollY, 240);
});

test("closing restores the overflow captured at open, including a pre-existing lock", () => {
  const before: PageScrollSnapshot = {
    bodyOverflow: "hidden",
    htmlOverflow: "clip",
    scrollX: 4,
    scrollY: 8,
  };
  const page = doc("hidden", "hidden");
  const scrolling = view(4, 90);
  restorePageScroll(before, page, scrolling, true);
  assert.equal(page.body.style.overflow, "hidden");
  assert.equal(page.documentElement.style.overflow, "clip");
  assert.deepEqual(scrolling.calls, [[4, 8]]);
});

test("when the panel does not lock scroll, close leaves overflow and position alone", () => {
  assert.equal(PANEL_LOCKS_PAGE_SCROLL, false);
  const before: PageScrollSnapshot = {
    bodyOverflow: "",
    htmlOverflow: "",
    scrollX: 0,
    scrollY: 320,
  };
  const page = doc("hidden", "hidden");
  const scrolling = view(12, 860);
  restorePageScroll(before, page, scrolling, PANEL_LOCKS_PAGE_SCROLL);
  assert.equal(page.body.style.overflow, "hidden");
  assert.equal(page.documentElement.style.overflow, "hidden");
  assert.equal(scrolling.calls.length, 0);
  assert.equal(scrolling.scrollX, 12);
  assert.equal(scrolling.scrollY, 860);
});

test("the panel wires escape, focus return, header offset, and reduced motion", () => {
  const source = readFileSync(new URL("./BadlanderChat.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../builder.css", import.meta.url), "utf8");
  const chrome = readFileSync(new URL("../site/SiteChrome.tsx", import.meta.url), "utf8");
  assert.match(source, /isEscapeKey\(event\.key\)/);
  assert.match(source, /restorePageScroll\(/);
  assert.match(source, /PANEL_LOCKS_PAGE_SCROLL/);
  assert.match(source, /focusControl\(opener\)/);
  assert.match(source, /hidden=\{open\}/);
  assert.match(css, /\.badlander-fab\[hidden\]\s*\{[^}]*display:\s*none/);
  assert.match(source, /aria-label="Close"/);
  assert.match(source, /role="dialog"/);
  assert.match(source, /aria-labelledby="badlander-panel-title"/);
  assert.match(source, /aria-modal="false"/);
  assert.doesNotMatch(source, /document\.body\.style\.overflow\s*=\s*"hidden"/);
  assert.match(css, /--site-header-height/);
  assert.match(css, /\.badlander-panel\s*\{[^}]*max-height:/s);
  assert.match(css, /prefers-reduced-motion:\s*reduce[\s\S]*\.badlander-panel\s*\{[^}]*animation:\s*none/);
  assert.match(css, /\.badlander-head-actions button:focus-visible/);
  assert.match(chrome, /--site-header-height/);
});
