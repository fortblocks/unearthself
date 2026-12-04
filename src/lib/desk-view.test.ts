import assert from "node:assert/strict";
import test from "node:test";
import {
  collapsedRepeats,
  consentMissingCopy,
  deskGroupLayout,
  deskRowChip,
  deskStatusItems,
  expiredCaption,
  filtersActive,
  formatCount,
  googleStatusItem,
  listOpenKey,
  placeLabel,
  placeShort,
  rowRefusalCopy,
  selectAllScopeLine,
  visibleIds,
  REFUSAL_ROW_FALLBACK,
  repeatLine,
  showingLine,
  SIZE_UNKNOWN_LABEL,
  sizeColumnVisible,
  sizeDisplay,
  statusSummary,
  toggleChipLabel,
  type RowChip,
  type RowChipInput,
} from "./desk-view.ts";
import { CONSENT_OUTSIDE_COUNTRY, CONSENT_UNKNOWN_COUNTRY } from "./lead-consent.ts";
import { GMAIL_STATUS_UNKNOWN } from "./desk-gmail-status.ts";

const readyCard: RowChipInput = {
  sent: false,
  blocked: [],
  cocoDraft: "checked",
  contactReady: true,
  consentRefusal: "",
  hasLetter: true,
  touch: 1,
};

test("counts use en-CA thousands separators everywhere, and 0 stays 0", () => {
  assert.equal(formatCount(1031), "1,031");
  assert.equal(formatCount(5678), "5,678");
  assert.equal(formatCount(0), "0");
  assert.equal(formatCount(Number.NaN), "0");
  assert.equal(showingLine({ inView: 1234, filtered: 1234, total: 5678 }), "Showing 1,234 of 5,678 companies · 4,444 hidden by filters");
  assert.equal(showingLine({ inView: 7, filtered: 7, total: 7 }), "Showing 7 of 7 companies");
  assert.equal(showingLine({ inView: 1, filtered: 1, total: 1 }), "Showing 1 of 1 company");
  assert.equal(
    showingLine({ inView: 1, filtered: 3, total: 4 }),
    "Showing 1 of 4 companies · 1 hidden by filters · 2 in closed groups or under Show all",
    "X counts only rows in view (QA W10)",
  );
  assert.equal(toggleChipLabel("Archived on desk", 1031), "Archived on desk 1,031");
  assert.equal(toggleChipLabel("Archived on desk", 0), "Archived on desk");
  assert.equal(toggleChipLabel("Sent", null), "Sent …");
});

test("the row chip follows the spec order, first match wins", () => {
  assert.deepEqual(deskRowChip(readyCard).kind, "ready");
  assert.equal(deskRowChip(readyCard).label, "Ready to send");
  const sent = deskRowChip({ ...readyCard, sent: true, sentAt: "2026-12-03T23:42:00.000Z" });
  assert.equal(sent.kind, "sent");
  assert.equal(sent.label, "Sent · 3 Dec");
  assert.equal(deskRowChip({ ...readyCard, sent: true, hasLetter: false }).kind, "sent", "a sent card never reads Waiting on Coco");
  assert.equal(deskRowChip({ ...readyCard, draftFlag: "The draft has an em dash." }).label, "Draft flagged");
  assert.equal(deskRowChip({ ...readyCard, blocked: ["There is no email address."] }).kind, "blocked");
  assert.equal(deskRowChip({ ...readyCard, cocoDraft: "pending" }).kind, "waiting");
  assert.equal(deskRowChip({ ...readyCard, contactReady: false }).kind, "research");
  const consent = deskRowChip({ ...readyCard, consentRefusal: "Missing: email source, date checked, role fit" });
  assert.equal(consent.kind, "consent");
  assert.equal(consent.label, "Needs consent");
  assert.equal(consent.detail, "Missing email source, date checked and role fit.");
  assert.equal(deskRowChip({ ...readyCard, consentRefusal: CONSENT_UNKNOWN_COUNTRY }).kind, "blocked");
  const noLetter = deskRowChip({ ...readyCard, hasLetter: false, cocoDraft: undefined });
  assert.equal(noLetter.kind, "waiting");
  assert.equal(noLetter.label, "Waiting on Coco");
  assert.equal(deskRowChip({ ...readyCard, touch: null }).kind, "sent");
  assert.equal(deskRowChip({ ...readyCard, cocoDraft: undefined }).kind, "waiting");
  const refused = deskRowChip({ ...readyCard, bulkResult: { result: "refused", reason: "cap" } });
  assert.equal(refused.kind, "blocked");
  assert.equal(refused.detail, "Today's send limit is reached.");
  assert.equal(deskRowChip({ ...readyCard, bulkResult: { result: "sent", reason: "" } }).kind, "ready");
});

test("groups come out in the spec order with empty groups dropped (deskGroupLayout)", () => {
  const rows = [
    { id: "a", chip: { ...readyCard, contactReady: false } },
    { id: "b", chip: readyCard },
    { id: "c", chip: { ...readyCard, consentRefusal: "Missing: role fit" } },
  ];
  const groups = deskGroupLayout(rows, (row) => deskRowChip(row.chip), { isOpen: () => true, showAll: () => false });
  assert.deepEqual(
    groups.map((group) => [group.kind, group.rows.map((row) => row.id)]),
    [
      ["ready", ["b"]],
      ["consent", ["c"]],
      ["research", ["a"]],
    ],
  );
});

test("identical details shared by three or more rows collapse into one repeat line", () => {
  const detail = "Missing email source, date checked, no unsolicited statement and role fit.";
  const rows = [
    { id: "e", detail },
    { id: "f", detail },
    { id: "g", detail },
    { id: "h", detail: "Missing role fit." },
    { id: "i", detail: "Missing role fit." },
  ];
  const { repeats, covered } = collapsedRepeats(rows);
  assert.equal(repeats.length, 1);
  assert.deepEqual(repeats[0]?.ids, ["e", "f", "g"]);
  assert.equal(covered.has("h"), false);
  const line = repeatLine(3, detail);
  assert.equal(`${line.lead}${line.rest}`, "3 cards are missing the same 4 fields: email source, date checked, no unsolicited statement and role fit.");
  assert.equal(consentMissingCopy("Missing: role fit"), "Missing role fit.");
  assert.equal(
    consentMissingCopy("Missing: email source, date checked, no unsolicited statement, role fit"),
    "Missing email source, date checked, no-unsolicited-email check and role fit.",
    "desk wording follows the spec label (B1-10)",
  );
});

test("refusal codes map to the plain row copy, with the fallback", () => {
  assert.equal(rowRefusalCopy("touch"), "Three emails already sent to this contact. No more touches.");
  assert.equal(rowRefusalCopy("unauthorized"), "Your session ended. Sign in again.");
  assert.equal(rowRefusalCopy("Unauthorized"), REFUSAL_ROW_FALLBACK, "the free-text string is not a 401");
  assert.equal(rowRefusalCopy("Something new"), REFUSAL_ROW_FALLBACK);
  assert.equal(rowRefusalCopy("cap"), "Today's send limit is reached.");
  assert.equal(rowRefusalCopy("Reconnect Google"), "Google isn't connected.");
  assert.equal(rowRefusalCopy("timeout"), "Couldn't send. Nothing went out.");
  assert.equal(rowRefusalCopy(CONSENT_OUTSIDE_COUNTRY), "This card is outside Canada and the United States.");
  assert.equal(rowRefusalCopy("Missing: state"), "Missing state.");
});

test("the Expired caption drops repeats and keeps two lines", () => {
  const counts = {
    expired: 1031,
    archived: 1031,
    last14Days: 1030,
    last30Days: 1031,
    verifiedEmail: 271,
    verifiedEmailArchived: 271,
    verifiedEmailLast14Days: 270,
    verifiedEmailLast30Days: 271,
    region: { ca: 761, us: 253, other: 17 },
    verifiedEmailRegion: { ca: 200, us: 60, other: 11 },
  };
  const caption = expiredCaption(counts);
  assert.equal(caption.line1, "All archived in book · 1,030 in last 14 days");
  assert.equal(caption.line2, "Canada 761 · US 253 · Other 17");
  assert.equal(expiredCaption({ ...counts, archived: 900, last30Days: 1000, last14Days: 1000 }).line1, "900 archived in book · 1,000 in last 30 days");
});

test("desk status: Google never parses the label, and a load error is unknown, not Not connected", () => {
  const label = "Google connected as chris@unearthself.xyz, send window open until 11:45 (Edmonton)";
  assert.equal(googleStatusItem({ state: "connected", label })?.label, "Google connected");
  assert.equal(googleStatusItem({ state: "connected", label })?.detail, label, "the server label is shown whole, never parsed");
  assert.equal(googleStatusItem({ state: "connected", label })?.kind, "ok");
  const unknown = googleStatusItem(GMAIL_STATUS_UNKNOWN);
  assert.equal(unknown?.label, "Google status unknown");
  assert.equal(unknown?.detail, "Couldn't check Google. Refresh to try again.");
  assert.equal(unknown?.action?.label, "Refresh");
  assert.equal(googleStatusItem({ state: "not-connected", label: "Not connected" })?.label, "Google not connected");
  const items = deskStatusItems({ google: { state: "connected", label }, webhookReady: true, wakeFailures: 0, storage: "redis" });
  assert.deepEqual(statusSummary(items), { kind: "ok", label: "All systems normal" });
  const issues = deskStatusItems({ google: GMAIL_STATUS_UNKNOWN, webhookReady: false, wakeFailures: 2, storage: "browser" });
  assert.deepEqual(statusSummary(issues), { kind: "bad", label: "4 issues" });
});

test("open keys are scoped per list, and small helpers behave", () => {
  assert.equal(listOpenKey("morning", "a1"), "morning:a1");
  assert.equal(listOpenKey("all", "a1"), "all:a1");
  assert.notEqual(listOpenKey("morning", "a1"), listOpenKey("all", "a1"));
  assert.equal(sizeColumnVisible([{ sizeBand: "unknown" }, { sizeBand: "unknown" }]), false);
  assert.equal(sizeColumnVisible([{ sizeBand: "unknown" }, { sizeBand: "50-200" }]), true);
  assert.deepEqual(sizeDisplay("51-200"), { value: "51-200", empty: false });
  assert.deepEqual(sizeDisplay("unknown"), { value: "—", empty: true });
  assert.deepEqual(sizeDisplay(""), { value: "—", empty: true });
  assert.equal(SIZE_UNKNOWN_LABEL, "Size unknown");
  assert.equal(placeLabel({ place: "Calgary, Alberta, Canada", city: "Calgary" }), "Calgary, Alberta");
  assert.equal(placeLabel({ place: "Canada", city: "Elsewhere" }), "Canada");
  assert.equal(placeLabel({ place: "", city: "Red Deer" }), "Red Deer");
  assert.equal(placeShort({ place: "Calgary, Alberta, Canada", city: "Calgary" }), "Calgary, AB");
  assert.equal(placeShort({ place: "Austin, Texas", city: "Elsewhere" }), "Austin, TX");
  assert.equal(placeShort({ place: "Leeds, West Yorkshire", city: "Elsewhere" }), "Leeds, West Yorkshire");
  assert.equal(placeShort({ place: "", city: "Red Deer" }), "Red Deer");
  assert.equal(filtersActive({ query: "", city: "all", industry: "all", band: "all", origin: "all" }), false);
  assert.equal(filtersActive({ query: " acme ", city: "all", industry: "all", band: "all", origin: "all" }), true);
  assert.equal(filtersActive({ query: "", city: "all", industry: "all", band: "all", origin: "all", showSent: true }), true);
});

test("the grouped layout: repeat lines only for reasons, an open row pinned to its group, Select all scope", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
  const kinds: Record<string, RowChip> = {
    a: { kind: "ready", label: "Ready to send", detail: "Consent complete, letter checked." },
    b: { kind: "ready", label: "Ready to send", detail: "Consent complete, letter checked." },
    c: { kind: "ready", label: "Ready to send", detail: "Consent complete, letter checked." },
    d: { kind: "consent", label: "Needs consent", detail: "Missing role fit." },
  };
  const open = { isOpen: () => true, showAll: () => false };
  const [ready] = deskGroupLayout(rows, (row) => kinds[row.id], open);
  assert.equal(ready.kind, "ready");
  assert.deepEqual(ready.repeats, [], "no repeat line for the fixed Ready sentence");
  kinds.a = { kind: "blocked", label: "Blocked", detail: "Today's send limit is reached." };
  const pinned = deskGroupLayout(rows, (row) => kinds[row.id], { ...open, pin: { id: "a", kind: "ready" } });
  const pinnedReady = pinned.find((group) => group.kind === "ready");
  assert.deepEqual(pinnedReady?.mounted.map((row) => row.id), ["a", "b", "c"], "the open row stays displayed in Ready");
  assert.deepEqual(pinnedReady?.rows.map((row) => row.id), ["b", "c"], "but Ready's count is live (QA W1)");
  assert.deepEqual(pinned.find((group) => group.kind === "blocked")?.rows.map((row) => row.id), ["a"], "and Blocked counts it");
  assert.deepEqual(pinned.find((group) => group.kind === "blocked")?.mounted, [], "without showing it twice");
  const closed = deskGroupLayout(rows, (row) => kinds[row.id], { isOpen: () => false, showAll: () => false, pin: { id: "a", kind: "ready" } });
  assert.deepEqual(closed.find((group) => group.kind === "ready")?.mounted.map((row) => row.id), ["a"], "a closed group keeps only the open row mounted");
  assert.deepEqual(visibleIds(closed), [], "nothing in a closed group is on screen");
  assert.equal(selectAllScopeLine({ shown: 50, pastPage: 7, inClosed: 0 }), "Select all picks the 50 letters shown. Use Show all to include the rest.");
  assert.equal(selectAllScopeLine({ shown: 1, pastPage: 0, inClosed: 2 }), "Select all picks the 1 letter shown. Open the closed groups to include theirs.", "no Show all promised for a closed group (QA W2)");
  assert.equal(
    selectAllScopeLine({ shown: 50, pastPage: 7, inClosed: 2 }),
    "Select all picks the 50 letters shown. Use Show all to include the rest, and open the closed groups to include theirs.",
  );
  assert.equal(selectAllScopeLine({ shown: 3, pastPage: 0, inClosed: 0, tickedOutOfView: 2 }), "2 ticked letters out of view won't be sent.");
  assert.equal(selectAllScopeLine({ shown: 3, pastPage: 0, inClosed: 0 }), "");
});

test("R-6: /admin/bots keeps main's ChrisGmailStatus; the unknown state and Refresh stay on the leads desk", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const shared = read("../components/desk/ChrisGmailStatus.tsx");
  // Same as main: a failed load still reads "Not connected"; no desk copy, no Refresh, no desk status type.
  assert.match(shared, /const next = \{ state: "not-connected" as const, label: "Not connected" as const \};/);
  for (const desk of ["unknown", "Refresh", "desk-gmail-status", "GMAIL_UNKNOWN", "Couldn't check Google"]) {
    assert.equal(shared.includes(desk), false, desk);
  }
  assert.match(shared, /Connect Google/);
  assert.match(shared, /Disconnect Google/);
  const bots = read("../routes/admin.bots.tsx");
  assert.match(bots, /import \{ ChrisGmailStatus \} from "@\/components\/desk\/ChrisGmailStatus";/);
  assert.match(bots, /<ChrisGmailStatus \/>/);
  // The desk hook is used by the leads page and nothing else.
  const routes = new URL("../routes/", import.meta.url);
  const users = readdirSync(routes).filter((name) => read(`../routes/${name}`).includes("useChrisGmailStatus"));
  assert.deepEqual(users, ["admin.leads.tsx"]);
  const hook = read("../components/desk/useChrisGmailStatus.ts");
  assert.match(hook, /next = GMAIL_STATUS_UNKNOWN;/);
});
