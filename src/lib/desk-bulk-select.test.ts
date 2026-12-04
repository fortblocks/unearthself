import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BULK_ALREADY_SENT,
  BULK_CANCEL_BUTTON,
  BULK_CONFIRM_BUTTON,
  bulkConfirmCount,
  BULK_NO_LETTER,
  BULK_SELECT_ALL,
  BULK_UNCHECKED,
  LeadBulkBar,
  LeadBulkCheckbox,
  bulkSelectionState,
  bulkSendChoice,
  bulkSendableIds,
  bulkToAddress,
  sendAllLabel,
  toggleBulkSelectAll,
  type BulkCard,
} from "./desk-bulk-select.ts";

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
  const rows = [pending, ready, sent, drafted, blank, follow];
  assert.equal(bulkSendChoice(pending).reason, BULK_UNCHECKED);
  assert.equal(bulkSendChoice(sent).reason, BULK_ALREADY_SENT);
  assert.equal(bulkSendChoice(blank).reason, BULK_NO_LETTER);
  assert.equal(bulkSendChoice(ready).sendable, true);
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
  assert.match(ready, /Sending held/);
  assert.match(ready, /id="lead-send-all"[^>]*disabled/);
  assert.match(ready, /aria-describedby="send-all-hold"/);
  assert.match(ready, /Sending is on hold until the consent rules are signed off\./);
  assert.equal(ready.includes("Consent saved. Sending is on hold"), false);
  assert.match(ready, /id="lead-send-these"[^>]*disabled/);
  assert.match(ready, /aria-disabled="true"/);
  assert.match(ready, /aria-describedby="send-these-hold"/);
  assert.match(ready, new RegExp(bulkConfirmCount(2)));
  assert.match(ready, /data-bulk-count="2"/);
  assert.equal(ready.includes("consent sending held pending CO-15"), false);
  assert.equal(ready.includes("consent sheet"), false);
  assert.match(ready, /Ada North &lt;ada@northwind\.example&gt;/);
  assert.equal(ready.includes("To Ada North"), false);
  assert.match(ready, /Subject: A different room/);
  assert.match(ready, /Subject: A second room/);
  assert.match(ready, new RegExp(`>${BULK_CONFIRM_BUTTON}<`));
  assert.match(ready, new RegExp(`>${BULK_CANCEL_BUTTON}<`));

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
});
