/**
 * Leads desk behaviour tests (CO-10, QA W3). They mount the real /admin/leads route and desk components in jsdom,
 * with fake server functions, and check what Chris sees and can do. They replace reading source text.
 * Nothing here can send: every server call is a fake in `deskFakes`, and a call with no fake throws.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { deskFakes, document, setLoaderData, window } from "./desk-dom-harness.ts";

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { Route } = await import("../routes/admin.leads.tsx");
const { LeadBulkBar } = await import("./desk-bulk-select.ts");
const { ChrisGmailStatus } = await import("../components/desk/ChrisGmailStatus.tsx");
const { DeskTiles } = await import("../components/desk/DeskTiles.tsx");
const { emptyCoco } = await import("./lead-card-view.ts");
const { useDesk } = await import("./desk-store.ts");

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton" }).format(new Date());
const CONSENT = { country: "Canada", emailSource: "https://example.com/team", checkedOn: today, noUnsolicitedStatement: "yes", roleFit: "People Lead books team offsites." };

type Card = Record<string, unknown> & { id: string; org: string };

function card(id: string, org: string, extra: Record<string, unknown> = {}): Card {
  return {
    id,
    org,
    domain: `${id}.example`,
    city: "Calgary",
    industry: "tech",
    sizeBand: "unknown",
    sourceUrl: "https://example.com/about",
    why: "Public page names a leadership offsite.",
    buyerName: "Ada Example",
    buyerTitle: "People Lead",
    email: `ada-${id}@example.com`,
    emailSource: "https://example.com/team",
    timingNote: "",
    timingScore: 10,
    status: "new",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "scout",
    place: "Calgary, Alberta",
    filedOn: today,
    review: "unreviewed",
    contactSource: "Public page",
    contactRetrievedOn: today,
    enrichment: "enriched",
    whySources: [{ url: "https://example.com/news", label: "News" }],
    cocoDraft: "checked",
    consent: CONSENT,
    ...extra,
  };
}

/** A small book: 2 ready, 1 needs consent, 1 waiting, 1 archived (expired), 1 sent, 1 held with no email. */
function book(extraReady = 0) {
  const companies: Card[] = [
    card("r1", "Northwind Energy", { sizeBand: "51-200" }),
    card("r2", "Prairie Steelworks"),
    card("c1", "Consentless Co", { consent: undefined }),
    card("w1", "Waiting Works", { cocoDraft: "pending" }),
    card("a1", "Archived Analytics", { review: "expired-unreviewed" }),
    card("s1", "Sent Software", { pipeline: "sent", pipelineOn: today }),
    card("h1", "Held Holdings", { email: "", emailSource: "" }),
    ...Array.from({ length: extraReady }, (_, index) => card(`x${index}`, `Extra Ready ${String(index).padStart(3, "0")}`)),
  ];
  const coco: Record<string, unknown> = {};
  for (const company of companies) {
    coco[company.id] = emptyCoco({
      stage: company.id === "s1" ? "sent" : "draft-ready",
      touch: company.id === "s1" ? null : 1,
      subject: "A team retreat in the Canadian Badlands",
      body: "Hello Ada,\n\nA note.\n\nKind regards,\nChris",
    });
  }
  return { storage: "redis" as const, book: { companies, morningCount: 10, morning: null, draftRevision: 1 }, coco, wakeFailures: 0, webhookReady: true };
}

const CONNECTED = { state: "connected", label: "Connected as chris@unearthself.example" };
const NOT_CONNECTED = { state: "not-connected", label: "Not connected" };

function resetFakes(google: unknown | Error) {
  for (const key of Object.keys(deskFakes)) delete deskFakes[key];
  deskFakes.getChrisGmailDeskStatus = () => (google instanceof Error ? Promise.reject(google) : Promise.resolve(google));
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mount(element: unknown) {
  document.body.innerHTML = "";
  window.localStorage.clear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(element as never);
  });
  await flush();
  return { host, unmount: () => act(() => root.unmount()) };
}

async function mountDesk(load = book(), google: unknown = CONNECTED) {
  resetFakes(google);
  useDesk.setState({ companies: load.book.companies as never });
  setLoaderData(load);
  const Page = Route.options.component as unknown as () => null;
  return mount(React.createElement(Page));
}

const allList = () => document.querySelector('[data-desk-list="all"]') as HTMLElement | null;
const allOrgs = () => [...(allList()?.querySelectorAll("[data-desk-row] button[aria-expanded] .font-semibold") ?? [])].map((node) => node.textContent);
function button(name: string, within: ParentNode = document) {
  const found = [...within.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);
  assert.ok(found, `button "${name}"`);
  return found as HTMLButtonElement;
}
async function click(node: Element) {
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}
function tileValue(label: string) {
  const name = [...document.querySelectorAll('[aria-label="Desk counts"] p')].find((node) => node.textContent === label);
  assert.ok(name, `tile "${label}"`);
  return name.parentElement?.querySelector("p.font-display")?.textContent;
}
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

test("the default list hides archived, sent and waiting cards, and the tiles count the whole book", async () => {
  const view = await mountDesk();
  assert.deepEqual(allOrgs().sort(), ["Consentless Co", "Northwind Energy", "Prairie Steelworks"]);
  assert.equal(tileValue("Ready to send"), "2");
  assert.equal(tileValue("Waiting on Coco"), "1");
  assert.equal(tileValue("Held, no email"), "1");
  assert.equal(tileValue("Expired cards"), "1");
  await view.unmount();
});

test("each toggle chip adds only its own cards, and Showing X of Y matches the list", async () => {
  const view = await mountDesk();
  await click(document.getElementById("lead-waiting-coco") as Element);
  assert.ok(allOrgs().includes("Waiting Works"), "Waiting on Coco adds the waiting card");
  assert.ok(!allOrgs().includes("Sent Software"), "Waiting on Coco does not add sent cards");
  assert.ok(!allOrgs().includes("Archived Analytics"));
  assert.equal(document.querySelector("[data-desk-showing]")?.textContent, "Showing 4 of 4 companies");
  await click(document.getElementById("lead-waiting-coco") as Element);
  await click(document.getElementById("lead-archived") as Element);
  assert.ok(allOrgs().includes("Archived Analytics"), "Archived on desk adds the archived card");
  assert.ok(!allOrgs().includes("Sent Software"), "Archived on desk does not add sent cards");
  await click(document.getElementById("lead-archived") as Element);
  await click(document.getElementById("lead-sent") as Element);
  assert.ok(document.getElementById("all-group-sent"), "Sent adds the Sent group (collapsed by default, §7.5)");
  await click(document.getElementById("all-group-sent") as Element);
  assert.ok(allOrgs().includes("Sent Software"), "Sent adds the sent card");
  assert.ok(!allOrgs().includes("Waiting Works"));
  await view.unmount();
});

test("with Google not connected, Send All stays inert and says why, even with a letter selected", async () => {
  const view = await mountDesk(book(), NOT_CONNECTED);
  await click(document.getElementById("lead-select-r1") as Element);
  const sendAll = document.getElementById("lead-send-all") as HTMLButtonElement;
  assert.equal(sendAll.textContent, "Send All (1)");
  assert.equal(sendAll.getAttribute("aria-disabled"), "true");
  assert.equal(document.getElementById("lead-send-all-reason")?.textContent, "Reconnect Google");
  await click(sendAll);
  assert.equal(document.querySelector("[data-bulk-confirm]"), null, "no confirm opens");
  await view.unmount();
});

test("with Google connected, Send All opens the confirm, and nothing is sent until Send these", async () => {
  const view = await mountDesk();
  let sends = 0;
  deskFakes.sendDeskOutreachAll = () => {
    sends += 1;
    return Promise.resolve({ results: [], notice: "", stopReason: "" });
  };
  await click(document.getElementById("lead-select-r1") as Element);
  const sendAll = document.getElementById("lead-send-all") as HTMLButtonElement;
  assert.equal(sendAll.getAttribute("aria-disabled"), null);
  await click(sendAll);
  assert.ok(document.querySelector("[data-bulk-confirm]"), "the confirm opens");
  assert.equal(sends, 0);
  await click(button("Cancel"));
  await view.unmount();
});

test("a Google load failure reads Google status unknown with Refresh on the desk, and Send All stays off", async () => {
  const view = await mountDesk(book(), new Error("network"));
  const panel = document.body.textContent ?? "";
  assert.match(panel, /Google status unknown/);
  assert.ok(button("Refresh"));
  await click(document.getElementById("lead-select-r1") as Element);
  assert.equal(document.getElementById("lead-send-all")?.getAttribute("aria-disabled"), "true");
  await view.unmount();
});

test("/admin/bots: the shared ChrisGmailStatus still reads Not connected on a load failure, with no Refresh", async () => {
  resetFakes(new Error("network"));
  const view = await mount(React.createElement(ChrisGmailStatus));
  assert.match(document.body.textContent ?? "", /Not connected/);
  assert.doesNotMatch(document.body.textContent ?? "", /unknown/i);
  assert.equal([...document.querySelectorAll("button")].some((node) => node.textContent?.trim() === "Refresh"), false);
  await view.unmount();
});

test("Send All's button ignores clicks while it can't send (the bar itself, not only the page guard)", async () => {
  let opened = 0;
  const bar = (props: { googleConnected: boolean; selectedCount: number; sending?: boolean }) =>
    React.createElement(LeadBulkBar, {
      sendableCount: 3,
      selectedCount: props.selectedCount,
      selection: props.selectedCount ? "some" : "none",
      googleConnected: props.googleConnected,
      sending: props.sending ?? false,
      confirming: false,
      confirmItems: [],
      onSelectAll: () => undefined,
      onOpenConfirm: () => {
        opened += 1;
      },
      onConfirm: () => undefined,
      onCancel: () => undefined,
    });
  for (const props of [{ googleConnected: false, selectedCount: 2 }, { googleConnected: true, selectedCount: 0 }, { googleConnected: true, selectedCount: 2, sending: true }]) {
    const view = await mount(bar(props));
    const sendAll = document.getElementById("lead-send-all") as HTMLButtonElement;
    assert.equal(sendAll.getAttribute("aria-disabled"), "true");
    assert.ok(sendAll.className.includes("border-line"), "the §7.1 disabled look keeps its 1px border (B1-14)");
    assert.ok(document.getElementById("lead-send-all-reason")?.textContent, "the reason is a visible line");
    await click(sendAll);
    await view.unmount();
  }
  assert.equal(opened, 0);
  const view = await mount(bar({ googleConnected: true, selectedCount: 2 }));
  await click(document.getElementById("lead-send-all") as Element);
  assert.equal(opened, 1);
  await view.unmount();
});

test("an open row keeps its typed text when its chip moves it to another group", async () => {
  const view = await mountDesk();
  deskFakes.issueChrisGmailCsrf = () => Promise.resolve({ ok: true, token: "test" });
  deskFakes.sendDeskOutreachAll = () =>
    Promise.resolve({ results: [{ cardId: "r1", line: "Not sent: today's limit.", result: "refused", reason: "cap" }], notice: "", stopReason: "cap" });
  // The refresh after Send All finds no Redis book, so the company objects stay the same and only the chip moves.
  deskFakes.getLeadsBook = () => Promise.resolve({ ...book(), storage: "browser" });
  deskFakes.previewDeskOutreach = () => new Promise(() => undefined);
  const ready = () => allList()?.querySelector('[data-desk-group="ready"]') as HTMLElement;
  const row = [...ready().querySelectorAll("[data-desk-row] button[aria-expanded]")].find((node) => node.textContent?.includes("Northwind Energy"));
  await click(row as Element);
  const name = document.getElementById("r1-name") as HTMLInputElement;
  await typeInto(name, "half-typed note");
  await click(document.getElementById("lead-select-r1") as Element);
  await click(document.getElementById("lead-send-all") as Element);
  await click(document.getElementById("lead-send-these") as Element);
  const after = document.getElementById("r1-name") as HTMLInputElement;
  assert.equal(after, name, "the same input, not a remount");
  assert.equal(after.value, "half-typed note");
  assert.ok(ready().contains(after), "the open row stays in the group it was opened in");
  assert.match(ready().textContent ?? "", /Blocked/, "its chip already shows the new state");
  // Closing it lets it move to its new group.
  await click([...ready().querySelectorAll("[data-desk-row] button[aria-expanded]")].find((node) => node.textContent?.includes("Northwind Energy")) as Element);
  const blocked = allList()?.querySelector('[data-desk-group="blocked"]');
  assert.ok(blocked?.textContent?.includes("Northwind Energy"));
  await view.unmount();
});

test("a collapsed group keeps its open row mounted, so reopening it shows the typed text", async () => {
  const view = await mountDesk();
  deskFakes.previewDeskOutreach = () => new Promise(() => undefined);
  const ready = () => allList()?.querySelector('[data-desk-group="ready"]') as HTMLElement;
  await click([...ready().querySelectorAll("[data-desk-row] button[aria-expanded]")].find((node) => node.textContent?.includes("Northwind Energy")) as Element);
  await typeInto(document.getElementById("r1-name") as HTMLInputElement, "kept");
  await click(document.getElementById("all-group-ready") as Element);
  assert.equal(ready().querySelector("ul")?.hidden, true);
  await click(document.getElementById("all-group-ready") as Element);
  assert.equal((document.getElementById("r1-name") as HTMLInputElement).value, "kept");
  await view.unmount();
});

test("Select all picks only the letters shown, and says so when Show all would add more", async () => {
  const view = await mountDesk(book(55));
  // Ready shows its first 50 of 57; every other sendable row on screen counts too (main's checkbox rule, #117).
  const shown = [...(allList()?.querySelectorAll('ul:not([hidden]) [data-bulk-sendable="true"]') ?? [])].length;
  assert.ok(shown >= 50 && shown < 57, `${shown} sendable rows on screen`);
  const line = document.querySelector("[data-desk-select-scope]")?.textContent;
  assert.equal(line, `Select all picks the ${shown} letters shown. Use Show all to include the rest.`);
  await click(document.getElementById("lead-select-all") as Element);
  assert.equal(document.getElementById("lead-send-all")?.textContent, `Send All (${shown})`);
  assert.equal(document.querySelectorAll('[data-bulk-sendable="true"]:checked').length, shown, "only on-screen boxes are ticked");
  await click(button("Show all 57"));
  assert.equal(document.querySelector("[data-desk-select-scope]"), null);
  await view.unmount();
});

test("an unknown size is announced in words, not as a bare dash", async () => {
  const view = await mountDesk();
  const prairie = [...(allList()?.querySelectorAll("[data-desk-row]") ?? [])].find((node) => node.textContent?.includes("Prairie Steelworks"));
  assert.ok(prairie);
  const srOnly = [...prairie.querySelectorAll(".sr-only")].map((node) => node.textContent);
  assert.ok(srOnly.includes("Unknown"), "the Size cell has a real text name");
  const dash = [...prairie.querySelectorAll('[aria-hidden="true"]')].find((node) => node.textContent === "—");
  assert.ok(dash, "the dash is decoration");
  deskFakes.previewDeskOutreach = () => new Promise(() => undefined);
  await click(prairie.querySelector("button[aria-expanded]") as Element);
  assert.match(prairie.textContent ?? "", /· Size unknown/, "the open card's Company line prints the words");
  await view.unmount();
});

test("the column header sticks at the top and group headers stick under it", async () => {
  const view = await mountDesk();
  const columns = allList()?.parentElement?.querySelector("[data-desk-columns]") as HTMLElement;
  assert.ok(columns.className.split(" ").includes("sticky") && columns.className.split(" ").includes("top-0"));
  const group = document.getElementById("all-group-ready") as HTMLElement;
  assert.ok(group.className.split(" ").includes("sticky") && group.className.split(" ").includes("top-10"));
  await view.unmount();
});

test("the tiles never print names or addresses, only counts (privacy, replaces the old ExpiredBookCounts check)", async () => {
  const { emptyExpiredBookCounts } = await import("./expired-book.ts");
  const expired = { ...emptyExpiredBookCounts(), expired: 4, verifiedEmail: 2, archived: 1, last14Days: 2, last30Days: 3 };
  const view = await mount(React.createElement(DeskTiles, { ready: 2, waiting: 1, heldNoEmail: 1, expired: expired as never }));
  const text = document.body.textContent ?? "";
  assert.doesNotMatch(text, /@|Ada|Example/);
  assert.equal(tileValue("Expired cards"), "4");
  await view.unmount();
});
