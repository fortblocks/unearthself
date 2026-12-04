import assert from "node:assert/strict";
import test from "node:test";
import {
  canSendNow,
  collapsedRepeats,
  consentMissingCopy,
  deskRowChip,
  deskStatusItems,
  expiredCaption,
  filtersActive,
  footerLineSegments,
  formatCount,
  googleStatusItem,
  groupRows,
  listOpenKey,
  placeLabel,
  placeShort,
  refusalCopy,
  REFUSAL_PANEL_FALLBACK,
  REFUSAL_ROW_FALLBACK,
  repeatLine,
  runGuardedSend,
  sendNowHandlers,
  sendNowView,
  sentReceipt,
  showingLine,
  SIZE_UNKNOWN_LABEL,
  sizeColumnVisible,
  sizeDisplay,
  splitLetterFooter,
  statusSummary,
  toggleChipLabel,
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
  assert.equal(showingLine(1234, 5678), "Showing 1,234 of 5,678");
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

test("groups come out in the spec order with empty groups dropped", () => {
  const rows = [
    { id: "a", chip: { ...readyCard, contactReady: false } },
    { id: "b", chip: readyCard },
    { id: "c", chip: { ...readyCard, consentRefusal: "Missing: role fit" } },
  ];
  const groups = groupRows(rows, (row) => deskRowChip(row.chip));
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

test("refusal codes map to the plain desk copy, with the two fallbacks", () => {
  assert.equal(refusalCopy("touch").copy, "Three emails already sent to this contact. No more touches.");
  assert.equal(refusalCopy("unauthorized").copy, "Your session ended. Sign in again.");
  assert.equal(refusalCopy("Unauthorized").copy, REFUSAL_PANEL_FALLBACK, "the free-text string is not a 401");
  assert.equal(refusalCopy("The server said something new.").copy, REFUSAL_PANEL_FALLBACK);
  assert.equal(refusalCopy("Something new", "row").copy, REFUSAL_ROW_FALLBACK);
  assert.equal(refusalCopy("cap").copy, "Today's send limit is reached.");
  assert.equal(refusalCopy("halt").copy, "Sending is paused.");
  assert.equal(refusalCopy("coco-draft").chip, "waiting");
  assert.equal(refusalCopy("idempotency").chip, "sent");
  assert.equal(refusalCopy("Reconnect Google").copy, "Google isn't connected.");
  assert.equal(refusalCopy("timeout").copy, "Couldn't reach Gmail. Nothing was sent.");
  assert.equal(refusalCopy("timeout", "row").copy, "Couldn't send. Nothing went out.");
  assert.equal(refusalCopy(CONSENT_OUTSIDE_COUNTRY).copy, "This card is outside Canada and the United States.");
  assert.equal(refusalCopy("Missing: state").copy, "Missing state.");
});

test("Send now: canSend keeps main's enable condition and needs Google connected", () => {
  const ok = { previewFresh: true, google: "connected" as const, gateReason: "", clickedRefusal: "", sending: false };
  assert.equal(canSendNow(ok), true);
  assert.equal(canSendNow({ ...ok, previewFresh: false }), false);
  assert.equal(canSendNow({ ...ok, google: "unknown" }), false);
  assert.equal(canSendNow({ ...ok, google: "not-connected" }), false);
  assert.equal(canSendNow({ ...ok, google: null }), false);
  assert.equal(canSendNow({ ...ok, gateReason: "halt" }), false);
  assert.equal(canSendNow({ ...ok, clickedRefusal: "cap" }), false);
  assert.equal(canSendNow({ ...ok, sending: true }), false);
});

test("a disabled Send now never asks for a CSRF token or calls the send, by click, Enter or Space", async () => {
  let csrf = 0;
  let sends = 0;
  const inFlight = { current: false };
  const sendLetter = () =>
    runGuardedSend({ canSend: false, inFlight }, async () => {
      csrf += 1;
      sends += 1;
    });
  const handlers = sendNowHandlers(false, () => void sendLetter());
  let prevented = 0;
  const event = (key = "") => ({ key, preventDefault: () => (prevented += 1) });
  handlers.onClick(event());
  handlers.onKeyDown(event("Enter"));
  handlers.onKeyDown(event(" "));
  assert.equal((await sendLetter()).ran, false);
  assert.equal(csrf, 0);
  assert.equal(sends, 0);
  assert.equal(prevented, 3, "click is swallowed and Enter/Space never synthesise a click");
});

test("an enabled Send now sends once, and a second press while in flight does nothing", async () => {
  let calls = 0;
  let release: () => void = () => undefined;
  const inFlight = { current: false };
  const run = () =>
    runGuardedSend({ canSend: true, inFlight }, async () => {
      calls += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return "sent";
    });
  const first = run();
  const second = await run();
  assert.equal(second.ran, false);
  release();
  const done = await first;
  assert.equal(done.ran, true);
  assert.equal(calls, 1);
  assert.equal(inFlight.current, false);
  let clicked = 0;
  sendNowHandlers(true, () => (clicked += 1)).onClick({ preventDefault: () => undefined });
  assert.equal(clicked, 1);
});

test("Send now's look and line follow the real enable value", () => {
  const base = {
    canSend: false,
    sending: false,
    google: "connected" as const,
    previewFresh: false,
    previewStale: false,
    previewFailed: false,
    gateReason: "",
    clickedRefusal: "",
    draftFlag: "",
  };
  assert.deepEqual(sendNowView({ ...base, canSend: true, previewFresh: true }).look, "primary");
  assert.equal(sendNowView({ ...base, sending: true }).look, "loading");
  assert.equal(sendNowView(base).line, "Preview the letter to turn on Send now.");
  assert.equal(sendNowView({ ...base, previewStale: true }).line, "You changed the letter. Preview it again to send.");
  const google = sendNowView({ ...base, google: "not-connected" });
  assert.equal(google.look, "blocked");
  assert.equal(google.link?.href, "/api/oauth/google/start");
  const unknown = sendNowView({ ...base, google: "unknown" });
  assert.equal(unknown.line, "Couldn't check Google. Refresh to try again.");
  assert.equal(unknown.refresh, true);
  assert.equal(sendNowView({ ...base, previewFresh: true, gateReason: "Missing: email source, role fit" }).line, "Consent record incomplete: email source and role fit.");
  const network = sendNowView({ ...base, clickedRefusal: "unavailable" });
  assert.equal(network.line, "Couldn't reach Gmail. Nothing was sent.");
  assert.equal(network.retry, true);
  assert.equal(sendNowView({ ...base, draftFlag: "x" }).line, "This draft is flagged. Edit it or redraft, then Preview.");
  assert.equal(sendNowView({ ...base, previewFailed: true }).look, "disabled");
});

test("the plain-text footer split anchors on the #116 two-line signature and the legacy one-liner", () => {
  const body = "Hello Ada,\n\nI'm Chris, one of the founders of Unearth Self.\n\nKind regards,\nChris";
  const footer116 = "Christopher Mair\nFounding Partner\n+1 (403) 823 0506\nunearthself.xyz\nBadlands Bootcamp is a programme of Unearth Self\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada";
  const whole = `${body}\n\n${footer116}`;
  const split = splitLetterFooter(whole);
  assert.equal(split.body, `${body}\n`, "the blank line before the footer is kept, not trimmed");
  assert.equal(`${split.body}\n${split.footer?.join("\n")}`, whole, "body and footer rejoin to the sent text byte for byte");
  const spaced = splitLetterFooter(`Hello  \n\n\n\nKind regards,\nChris  \n\nChristopher Mair, Founding Partner`);
  assert.equal(spaced.body, "Hello  \n\n\n\nKind regards,\nChris  \n", "blank-line runs and trailing spaces survive");
  assert.equal(split.footer?.[0], "Christopher Mair");
  assert.equal(split.footer?.[1], "Founding Partner");
  const legacy = splitLetterFooter(`${body}\n\nChristopher Mair, Founding Partner\n+1 403 823 0506`);
  assert.equal(legacy.body, `${body}\n`);
  assert.equal(legacy.footer?.[0], "Christopher Mair, Founding Partner");
  const none = splitLetterFooter("Hello.\n\nChristopher Mair\nSomething else");
  assert.equal(none.footer, null);
  assert.equal(none.body, "Hello.\n\nChristopher Mair\nSomething else");
  assert.deepEqual(footerLineSegments("356 4th Street West, Drumheller, Alberta"), [
    { text: "356 4th Street West", nowrap: true },
    { text: ", Drumheller, Alberta", nowrap: false },
  ]);
  assert.deepEqual(footerLineSegments("unearthself.xyz"), [{ text: "unearthself.xyz", nowrap: false }]);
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
  assert.match(sentReceipt("2026-12-03T23:42:00.000Z"), /^3 Dec, \d{1,2}:42 pm M[SD]T$/, "the zone label comes from the tz data, not a hard-coded MST");
  assert.equal(sentReceipt(""), "");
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
