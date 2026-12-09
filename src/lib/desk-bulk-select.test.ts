import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CONSENT_CONFLICT_OPEN } from "./consent-conflict.ts";
import { CONSENT_LEGACY_UNSTAMPED, useConsentSendingHeldForTests } from "./lead-consent.ts";
import {
  BULK_ALREADY_SENT,
  BULK_CANCEL_BUTTON,
  BULK_CLOSE_BUTTON,
  BULK_CONFIRM_BUTTON,
  BULK_CONFIRM_TITLE,
  BULK_CONSENT_LINE,
  BULK_NOTHING_LINE,
  bulkConfirmCount,
  bulkConfirmSelection,
  confirmLeadBulkSend,
  decideBulkSendClick,
  openLeadBulkConfirm,
  bulkLeftOutLine,
  BULK_NO_LETTER,
  BULK_SELECT_ALL,
  BULK_UNCHECKED,
  LeadBulkBar,
  LeadBulkCheckbox,
  bulkSelectionState,
  bulkSendChoice,
  bulkSendableIds,
  bulkToAddress,
  selectedSendableIds,
  sendAllLabel,
  splitBulkConsent,
  toggleBulkSelectAll,
  type BulkCard,
} from "./desk-bulk-select.ts";
import { consentSendRefusal } from "./lead-consent.ts";

function card(partial: Partial<BulkCard> & { id: string }): BulkCard {
  return {
    id: partial.id,
    org: partial.org ?? partial.id,
    email: partial.email ?? "ada@northwind.example",
    buyerName: partial.buyerName ?? "Ada North",
    cocoDraft: partial.cocoDraft ?? "checked",
    touch: partial.touch === undefined ? 1 : partial.touch,
    subject: partial.subject ?? "A different room",
    body: partial.body ?? "Ada, the leadership offsite is the reason for this note.",
    place: partial.place === undefined ? "Denver, Colorado, United States" : partial.place,
    city: partial.city === undefined ? "Denver" : partial.city,
    consent:
      partial.consent === undefined
        ? { country: "United States", state: "Colorado", recordedAt: "2026-12-02T15:00:00.000Z", writer: "desk@unearthself.xyz" }
        : partial.consent,
    consentConflicts: partial.consentConflicts,
  };
}

function topImports(source: string) {
  return source.split("\n").filter((line) => /^\s*import\s/.test(line) && !/^\s*import\s+type\s/.test(line));
}

test("select all picks only checked letters that are not already sent", () => {
  const ready = card({ id: "ready" });
  const follow = card({ id: "follow", touch: 2, subject: "Following up", body: "A second note." });
  const pending = card({ id: "pending", cocoDraft: "pending" });
  const drafted = card({ id: "drafted", cocoDraft: "drafted" });
  const sent = card({ id: "sent", touch: null });
  const blank = card({ id: "blank", subject: "  ", body: "" });
  const gap = card({ id: "gap", org: "Gap Co", consent: null });
  const rows = [pending, ready, sent, drafted, blank, follow, gap];
  assert.equal(bulkSendChoice(pending).reason, BULK_UNCHECKED);
  assert.equal(bulkSendChoice(sent).reason, BULK_ALREADY_SENT);
  assert.equal(bulkSendChoice(blank).reason, BULK_NO_LETTER);
  assert.equal(bulkSendChoice(ready).sendable, true);
  assert.equal(consentSendRefusal(gap), "Missing: state");
  assert.equal(bulkSendChoice(gap).sendable, false);
  assert.equal(bulkSendChoice(gap).reason, "Missing: state");
  assert.equal(bulkSendChoice(card({ id: "unchecked-gap", cocoDraft: "pending", consent: null })).reason, BULK_UNCHECKED);
  assert.deepEqual(bulkSendableIds(rows), ["ready", "follow"]);

  const sendable = bulkSendableIds(rows);
  const selected = toggleBulkSelectAll(sendable, new Set(["pending", "sent"]));
  assert.deepEqual([...selected], ["ready", "follow"]);
  assert.equal(selected.has("pending"), false);
  assert.equal(selected.has("sent"), false);
  assert.equal(bulkSelectionState(sendable.length, selected.size), "all");

  const cleared = toggleBulkSelectAll(sendable, selected);
  assert.equal(cleared.size, 0);
  assert.equal(bulkSelectionState(sendable.length, cleared.size), "none");

  const some = toggleBulkSelectAll(["ready"], new Set());
  assert.equal(bulkSelectionState(sendable.length, some.size), "some");
  assert.equal(sendAllLabel(some.size), "Send All (1)");
  assert.equal(sendAllLabel(0), "Send All (0)");
  assert.equal(bulkToAddress(ready), "Ada North <ada@northwind.example>");
  assert.equal(bulkToAddress({ ...ready, buyerName: "  " }), "ada@northwind.example");
});

test("the bulk controls name Select all, Send All, and the disabled reason", () => {
  const idle = renderToStaticMarkup(
    createElement(LeadBulkBar, {
      sendableCount: 2,
      selectedCount: 0,
      selection: "none",
      googleConnected: true,
      sending: false,
      confirming: false,
      confirmItems: [],
      onSelectAll: () => undefined,
      onOpenConfirm: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  assert.match(idle, new RegExp(BULK_SELECT_ALL));
  assert.match(idle, /id="lead-select-all"/);
  assert.match(idle, /aria-checked="false"/);
  assert.match(idle, /Send All \(0\)/);
  assert.match(idle, /id="lead-send-all"[^>]*disabled/);

  const mixed = renderToStaticMarkup(
    createElement(LeadBulkBar, {
      sendableCount: 2,
      selectedCount: 1,
      selection: "some",
      googleConnected: false,
      sending: false,
      confirming: false,
      confirmItems: [],
      onSelectAll: () => undefined,
      onOpenConfirm: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  assert.match(mixed, /aria-checked="mixed"/);
  assert.match(mixed, /Sending held/);
  assert.match(mixed, /Send All \(1\)/);
  assert.match(mixed, /id="lead-send-all"[^>]*disabled/);
  assert.match(mixed, /title="Reconnect Google"/);

  const ready = renderToStaticMarkup(
    createElement(LeadBulkBar, {
      sendableCount: 2,
      selectedCount: 2,
      selection: "all",
      googleConnected: true,
      sending: false,
      confirming: true,
      confirmItems: [
        { id: "ready", to: "Ada North <ada@northwind.example>", email: "ada@northwind.example", subject: "A different room" },
        { id: "second", to: "Bea North <bea@northwind.example>", email: "bea@northwind.example", subject: "A second room" },
      ],
      onSelectAll: () => undefined,
      onOpenConfirm: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  assert.match(ready, /aria-checked="true"/);
  const sendAll = ready.match(/<button id="lead-send-all"[^>]*>[\s\S]*?<\/button>/);
  assert.match(sendAll?.[0] ?? "", /Sending held/);
  assert.match(sendAll?.[0] ?? "", /Send All \(2\)/);
  assert.match(ready, /id="lead-send-all"[^>]*disabled/);
  assert.match(ready, /aria-describedby="send-all-hold"/);
  assert.match(ready, /Sending is on hold until the consent rules are signed off\./);
  assert.equal(ready.includes("Consent saved. Sending is on hold"), false);
  assert.equal(ready.includes("consent sending held pending CO-15"), false);
  assert.match(ready, /id="lead-send-these"[^>]*disabled/);
  assert.match(ready, /aria-describedby="send-these-hold"/);
  assert.match(ready, new RegExp(BULK_CONFIRM_TITLE));
  assert.match(ready, new RegExp(bulkConfirmCount(2)));
  assert.match(ready, /data-bulk-count="2"/);
  assert.equal(BULK_CONSENT_LINE, "Every card has a complete consent record.");
  assert.equal(ready.includes(BULK_CONSENT_LINE), true);
  assert.equal(ready.includes("Will send ("), false);
  assert.equal(ready.includes("Left out ("), false);
  assert.equal(ready.includes("consent sheet"), false);
  assert.match(ready, /id="lead-select-all"[^>]*disabled/);
  assert.match(ready, /To Ada North &lt;ada@northwind\.example&gt;/);
  assert.match(ready, /ada@northwind\.example/);
  assert.match(ready, /bea@northwind\.example/);
  assert.match(ready, /Subject A different room/);
  assert.match(ready, /Subject A second room/);
  assert.match(ready, new RegExp(`>${BULK_CONFIRM_BUTTON}<`));
  assert.match(ready, new RegExp(`>${BULK_CANCEL_BUTTON}<`));

  useConsentSendingHeldForTests(false);
  const released = renderToStaticMarkup(
    createElement(LeadBulkBar, {
      sendableCount: 2,
      selectedCount: 2,
      selection: "all",
      googleConnected: true,
      sending: false,
      confirming: true,
      confirmItems: [
        { id: "ready", to: "Ada North <ada@northwind.example>", email: "ada@northwind.example", subject: "A different room" },
      ],
      onSelectAll: () => undefined,
      onOpenConfirm: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  useConsentSendingHeldForTests(null);
  const releasedSendAll = released.match(/<button id="lead-send-all"[^>]*>[\s\S]*?<\/button>/);
  assert.equal(releasedSendAll?.[0]?.includes("disabled=\"\"") ?? true, false);
  assert.match(releasedSendAll?.[0] ?? "", /Send All \(2\)/);
  assert.equal(released.includes("Sending held"), false);
  const releasedSendThese = released.match(/<button id="lead-send-these"[^>]*>/);
  assert.equal(releasedSendThese?.[0]?.includes("disabled=\"\"") ?? true, false);

  const blocked = renderToStaticMarkup(
    createElement(LeadBulkCheckbox, {
      id: "sent",
      org: "Northwind",
      sendable: false,
      reason: BULK_ALREADY_SENT,
      checked: true,
      onToggle: () => undefined,
    }),
  );
  assert.match(blocked, /disabled/);
  assert.match(blocked, new RegExp(`title="${BULK_ALREADY_SENT}"`));
  assert.match(blocked, /aria-label="Northwind\. Already sent for this touch\."/);
  assert.match(blocked, /data-bulk-sendable="false"/);
  assert.equal(blocked.includes("checked"), false);

  const open = renderToStaticMarkup(
    createElement(LeadBulkCheckbox, {
      id: "ready",
      org: "Northwind",
      sendable: true,
      reason: "",
      checked: true,
      onToggle: () => undefined,
    }),
  );
  assert.equal(open.includes("disabled"), false);
  assert.match(open, /aria-label="Select Northwind"/);
  assert.match(open, /data-bulk-sendable="true"/);
  assert.match(open, /checked/);

  const held = renderToStaticMarkup(
    createElement(LeadBulkCheckbox, {
      id: "ready",
      org: "Northwind",
      sendable: true,
      reason: "",
      checked: true,
      locked: true,
      onToggle: () => undefined,
    }),
  );
  assert.match(held, /disabled/);
  assert.match(held, /checked/);
  assert.match(held, /data-bulk-locked="true"/);
});

test("Send All is reached through a client-safe server function", () => {
  const forbidden = ["outreach-send", "outreach-rfc822", "google-oauth", "google-gmail-sender", "leads-book", "desk-outreach"];
  const fn = readFileSync(new URL("./desk-gmail.ts", import.meta.url), "utf8");
  const select = readFileSync(new URL("./desk-bulk-select.ts", import.meta.url), "utf8");
  const leads = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
  const status = readFileSync(new URL("../components/desk/ChrisGmailStatus.tsx", import.meta.url), "utf8");
  const view = readFileSync(new URL("./lead-card-view.ts", import.meta.url), "utf8");
  const handler = fn.slice(fn.indexOf("export const sendDeskOutreachAll"));
  for (const name of forbidden) {
    assert.equal(
      topImports(fn).some((line) => line.includes(name)),
      false,
      name,
    );
    assert.equal(
      topImports(select).some((line) => line.includes(name)),
      false,
      name,
    );
    assert.equal(
      topImports(leads).some((line) => line.includes(name)),
      false,
      name,
    );
    assert.equal(
      topImports(status).some((line) => line.includes(name)),
      false,
      name,
    );
    assert.equal(view.includes(name), false, name);
  }
  assert.match(handler, /await import\("\.\/desk-outreach\.ts"\)/);
  assert.match(handler, /runSendDeskOutreachAll/);
  assert.match(topImports(fn).join("\n"), /@tanstack\/react-start/);
  assert.match(leads, /sendDeskOutreachAll/);
  assert.match(leads, /from "@\/lib\/desk-gmail"/);
  assert.equal(leads.includes("desk-bulk-fn"), false);
  assert.match(leads, /LeadBulkBar/);
  assert.match(leads, /LeadBulkCheckbox/);
  assert.equal(leads.includes("sendOutreachNow"), false);
  assert.equal(leads.includes("sendOutreachCurrent"), false);
  assert.match(leads, /id="lead-send-all"|LeadBulkBar/);
  assert.match(leads, /openLeadBulkConfirm/);
  assert.match(leads, /confirmLeadBulkSend/);
  assert.match(leads, /split\.passIds/);
  assert.equal(view.includes("holdBanner"), true);
  assert.equal(view.includes("consentHoldSentence"), true);
  const outreach = readFileSync(new URL("./hunter-outreach.ts", import.meta.url), "utf8");
  assert.equal(outreach.includes('consentSendingHeld() ? "Letter ready." : "Preview the letter, then use Send now."'), true);
});

test("Send these sends only the confirm snapshot that still passes", () => {
  const alpha = card({ id: "A", org: "A Co" });
  const beta = card({ id: "B", org: "B Co" });
  const kept = decideBulkSendClick(["A"], [alpha, beta]);
  assert.equal(kept.send, true);
  if (kept.send) assert.deepEqual(kept.ids, ["A"]);

  const lostAlpha = card({ id: "A", org: "A Co", consent: null });
  const revised = decideBulkSendClick(["A", "B"], [lostAlpha, beta]);
  assert.equal(revised.send, false);
  if (!revised.send) {
    assert.equal(revised.split.nothingToSend, false);
    assert.deepEqual(revised.split.passIds, ["B"]);
    assert.deepEqual(
      revised.split.leftOut.map((item) => item.id),
      ["A"],
    );
    assert.equal(revised.split.k, 1);
    assert.equal(revised.split.n, 2);
    assert.equal(revised.split.line, "1 of 2 left out for missing consent.");
  }

  const lostBeta = card({ id: "B", org: "B Co", consent: null });
  const none = decideBulkSendClick(["A", "B"], [lostAlpha, lostBeta]);
  assert.equal(none.send, false);
  if (!none.send) {
    assert.equal(none.split.nothingToSend, true);
    assert.deepEqual(none.split.passIds, []);
    assert.equal(none.split.line, BULK_NOTHING_LINE);
  }
});

test("Send All counts only selected sendable cards", () => {
  const ready = card({ id: "ready" });
  const gap = card({ id: "gap", consent: null });
  const counted = selectedSendableIds(bulkSendableIds([ready, gap]), new Set(["ready", "gap"]));
  assert.deepEqual(counted, ["ready"]);
  assert.equal(sendAllLabel(counted.length), "Send All (1)");
});

test("an empty selection is not a send", () => {
  const ready = card({ id: "ready" });
  const gap = card({ id: "gap", consent: null });
  const empty = bulkConfirmSelection([ready, gap], new Set());
  assert.equal(empty.n, 0);
  assert.equal(empty.k, 0);
  assert.deepEqual(empty.passIds, []);
  assert.deepEqual(empty.leftOut, []);
  assert.equal(empty.nothingToSend, false);
  assert.equal(empty.line, BULK_CONSENT_LINE);
  assert.deepEqual(splitBulkConsent([]), empty);
});

test("Send All leaves out cards whose consent record is incomplete", () => {
  const ready = card({ id: "ready", org: "Northwind" });
  const follow = card({ id: "follow", org: "Follow Co" });
  const all = splitBulkConsent([ready, follow]);
  assert.equal(all.n, 2);
  assert.equal(all.k, 0);
  assert.deepEqual(all.passIds, ["ready", "follow"]);
  assert.deepEqual(all.leftOut, []);
  assert.equal(all.line, BULK_CONSENT_LINE);
  assert.equal(all.nothingToSend, false);

  const gap = card({ id: "gap", org: "Gap Co", consent: null });
  const berlin = card({ id: "berlin", org: "Berlin Co", place: "Berlin, Germany", city: "Berlin", consent: null });
  const some = splitBulkConsent([ready, gap, follow, berlin]);
  assert.equal(some.n, 4);
  assert.equal(some.k, 2);
  assert.deepEqual(some.passIds, ["ready", "follow"]);
  assert.equal(some.line, "2 of 4 left out for missing consent.");
  assert.equal(some.line, bulkLeftOutLine(2, 4));
  assert.equal(some.nothingToSend, false);
  assert.deepEqual(
    some.leftOut.map((item) => item.id),
    ["gap", "berlin"],
  );
  assert.deepEqual(some.leftOut[0]?.fields, ["Missing: state"]);
  assert.deepEqual(some.leftOut[1]?.fields, ["This card is outside Canada and the United States."]);

  const canada = card({
    id: "canada",
    org: "Calgary Co",
    place: "Calgary, Alberta, Canada",
    city: "Calgary",
    consent: null,
  });
  const canadaSplit = splitBulkConsent([canada]);
  assert.deepEqual(canadaSplit.leftOut[0]?.fields, [
    "Missing: email source",
    "Missing: date checked",
    "Missing: no unsolicited statement",
    "Missing: role fit",
  ]);

  const none = splitBulkConsent([gap, berlin]);
  assert.equal(none.n, 2);
  assert.equal(none.k, 2);
  assert.deepEqual(none.passIds, []);
  assert.equal(none.line, BULK_NOTHING_LINE);
  assert.equal(none.nothingToSend, true);

  const pending = card({ id: "pending", cocoDraft: "pending" });
  const reviewed = bulkConfirmSelection([ready, gap, pending], new Set(["ready", "gap", "pending"]));
  assert.equal(reviewed.n, 2);
  assert.equal(reviewed.k, 1);
  assert.deepEqual(reviewed.passIds, ["ready"]);
  assert.deepEqual(reviewed.leftOut.map((item) => item.id), ["gap"]);

  const partial = renderToStaticMarkup(
    createElement(LeadBulkBar, {
      sendableCount: 2,
      selectedCount: some.n,
      selection: "some",
      googleConnected: true,
      sending: false,
      confirming: true,
      confirmItems: [
        { id: "ready", to: "Ada North <ada@northwind.example>", email: "ada@northwind.example", subject: "A different room" },
        { id: "follow", to: "Bea North <bea@northwind.example>", email: "bea@northwind.example", subject: "A second room" },
      ],
      confirmConsent: some,
      onSelectAll: () => undefined,
      onOpenConfirm: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  assert.match(partial, /data-bulk-consent="partial"/);
  assert.equal(partial.includes("2 of 4 left out for missing consent."), true);
  assert.equal(partial.indexOf("Will send (2)") > -1, true);
  assert.equal(partial.indexOf("Will send (2)") < partial.indexOf("Left out (2)"), true);
  assert.equal(partial.indexOf("Will send (2)") < partial.indexOf("Gap Co"), true);
  assert.match(partial, /data-bulk-will-send="true"/);
  assert.match(partial, /font-medium[^>]*>Gap Co/);
  assert.match(partial, /data-bulk-left-out-id="gap"/);
  assert.match(partial, /data-bulk-left-out-id="berlin"/);
  assert.equal(partial.includes("Gap Co"), true);
  assert.equal(partial.includes("Missing: state"), true);
  assert.equal(partial.includes("This card is outside Canada and the United States."), true);
  assert.match(partial, /data-bulk-count="2"/);
  assert.match(partial, new RegExp(`>${BULK_CONFIRM_BUTTON}<`));
  assert.match(partial, new RegExp(`>${BULK_CANCEL_BUTTON}<`));
  assert.equal(partial.includes(BULK_CONSENT_LINE), false);

  const blocked = renderToStaticMarkup(
    createElement(LeadBulkBar, {
      sendableCount: 0,
      selectedCount: none.n,
      selection: "none",
      googleConnected: true,
      sending: false,
      confirming: true,
      confirmItems: [],
      confirmConsent: none,
      onSelectAll: () => undefined,
      onOpenConfirm: () => undefined,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  assert.match(blocked, /data-bulk-consent="none"/);
  assert.equal(blocked.includes(BULK_NOTHING_LINE), true);
  assert.equal(blocked.includes("Gap Co"), true);
  assert.equal(blocked.includes("Missing: state"), true);
  assert.match(blocked, new RegExp(`>${BULK_CLOSE_BUTTON}<`));
  assert.equal(blocked.includes('id="lead-send-these"'), false);
  assert.equal(blocked.includes('id="lead-send-cancel"'), false);
  assert.equal(blocked.includes(BULK_CONFIRM_TITLE), false);
  assert.equal(blocked.includes(BULK_CONSENT_LINE), false);
  assert.equal(blocked.includes("Will send ("), false);
  assert.equal(blocked.includes("Left out ("), false);
  assert.match(blocked, /font-medium[^>]*>Gap Co/);

  const refused = renderToStaticMarkup(
    createElement(LeadBulkCheckbox, {
      id: "gap",
      org: "Gap Co",
      sendable: false,
      reason: bulkSendChoice(gap).reason,
      checked: true,
      onToggle: () => undefined,
    }),
  );
  assert.match(refused, /disabled/);
  assert.match(refused, /title="Missing: state"/);
  assert.match(refused, /data-bulk-sendable="false"/);
  assert.equal(refused.includes("checked"), false);
});

test("a legacy unstamped card is not sendable and is left out with the re-check reason", () => {
  const legacy = card({
    id: "legacy",
    org: "Legacy Co",
    consent: { country: "United States", state: "Colorado" },
  });
  const ready = card({ id: "ready" });
  assert.equal(bulkSendChoice(legacy).sendable, false);
  assert.equal(bulkSendChoice(legacy).reason, CONSENT_LEGACY_UNSTAMPED);
  assert.deepEqual(bulkSendableIds([ready, legacy]), ["ready"]);
  const split = splitBulkConsent([ready, legacy]);
  assert.equal(split.n, 2);
  assert.equal(split.k, 1);
  assert.deepEqual(split.passIds, ["ready"]);
  assert.deepEqual(split.leftOut[0]?.fields, [CONSENT_LEGACY_UNSTAMPED]);
  const click = decideBulkSendClick(["legacy"], [legacy]);
  assert.equal(click.send, false);
  if (!click.send) {
    assert.equal(click.split.nothingToSend, true);
    assert.deepEqual(click.split.passIds, []);
  }
  const writerOnly = card({
    id: "writer",
    consent: { country: "United States", state: "Colorado", writer: "desk@unearthself.xyz" },
  });
  assert.equal(bulkSendChoice(writerOnly).reason, CONSENT_LEGACY_UNSTAMPED);
});

test("an open consent conflict is left out of Send All", () => {
  const conflicted = card({
    id: "conflict",
    org: "Conflict Co",
    consentConflicts: [{ id: "c1", cardId: "conflict", events: [] }],
  });
  const ready = card({ id: "ready" });
  assert.equal(bulkSendChoice(conflicted).sendable, false);
  assert.equal(bulkSendChoice(conflicted).reason, CONSENT_CONFLICT_OPEN);
  assert.deepEqual(bulkSendableIds([ready, conflicted]), ["ready"]);
  const split = splitBulkConsent([ready, conflicted]);
  assert.deepEqual(split.passIds, ["ready"]);
  assert.deepEqual(split.leftOut[0]?.fields, [CONSENT_CONFLICT_OPEN]);
  const click = decideBulkSendClick(["ready", "conflict"], [ready, conflicted]);
  assert.equal(click.send, false);
  if (!click.send) assert.deepEqual(click.split.passIds, ["ready"]);
});

function elementButtons(node: unknown, found: Array<{ props: { id?: string; onClick?: () => void; disabled?: boolean } }> = []) {
  if (!node || typeof node !== "object") return found;
  const element = node as { props?: { id?: string; onClick?: () => void; disabled?: boolean; children?: unknown } };
  if (element.props?.id) found.push({ props: element.props });
  const children = element.props?.children;
  const list = Array.isArray(children) ? children : children == null ? [] : [children];
  for (const child of list) elementButtons(child, found);
  return found;
}

test("hold guards leave Send All and Send these without a click while held", () => {
  const item = { id: "ready", to: "Ada North <ada@northwind.example>", email: "ada@northwind.example", subject: "A different room" };
  let opened = 0;
  let confirmed = 0;
  const held = LeadBulkBar({
    sendableCount: 2,
    selectedCount: 2,
    selection: "all",
    googleConnected: true,
    sending: false,
    confirming: true,
    confirmItems: [item],
    onSelectAll: () => undefined,
    onOpenConfirm: () => {
      opened += 1;
    },
    onConfirm: () => {
      confirmed += 1;
    },
    onCancel: () => undefined,
  });
  const heldButtons = elementButtons(held);
  const heldAll = heldButtons.find((button) => button.props.id === "lead-send-all");
  const heldThese = heldButtons.find((button) => button.props.id === "lead-send-these");
  assert.equal(heldAll?.props.disabled, true);
  assert.equal(heldAll?.props.onClick, undefined);
  assert.equal(heldThese?.props.disabled, true);
  assert.equal(heldThese?.props.onClick, undefined);

  useConsentSendingHeldForTests(false);
  const released = LeadBulkBar({
    sendableCount: 2,
    selectedCount: 2,
    selection: "all",
    googleConnected: true,
    sending: false,
    confirming: true,
    confirmItems: [item],
    onSelectAll: () => undefined,
    onOpenConfirm: () => {
      opened += 1;
    },
    onConfirm: () => {
      confirmed += 1;
    },
    onCancel: () => undefined,
  });
  useConsentSendingHeldForTests(null);
  const releasedButtons = elementButtons(released);
  releasedButtons.find((button) => button.props.id === "lead-send-all")?.props.onClick?.();
  releasedButtons.find((button) => button.props.id === "lead-send-these")?.props.onClick?.();
  assert.equal(opened, 1);
  assert.equal(confirmed, 1);
});

test("the leads list does not open or send a bulk confirm while sending is held", () => {
  const ready = card({ id: "ready" });
  const opened = openLeadBulkConfirm({
    held: true,
    selectionLocked: false,
    googleConnected: true,
    cards: [ready],
    selected: new Set(["ready"]),
  });
  assert.equal(opened.opened, false);
  const confirmed = confirmLeadBulkSend({
    held: true,
    sending: false,
    items: [{ id: "ready" }],
    cards: [ready],
  });
  assert.equal(confirmed.kind, "blocked");
  const released = openLeadBulkConfirm({
    held: false,
    selectionLocked: false,
    googleConnected: true,
    cards: [ready],
    selected: new Set(["ready"]),
  });
  assert.equal(released.opened, true);
  const send = confirmLeadBulkSend({
    held: false,
    sending: false,
    items: [{ id: "ready" }],
    cards: [ready],
  });
  assert.equal(send.kind, "send");
  if (send.kind === "send") assert.deepEqual(send.ids, ["ready"]);
});
