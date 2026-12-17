import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, test } from "node:test";
import { HUNTER_DNC_KEY, HUNTER_PEOPLE_EMPLOYEE_RANGES } from "./hunter-config.ts";
import { LEADS_KEY } from "./leads-desk.ts";
import type { ApolloFetch } from "./apollo.ts";
import {
  APOLLO_HARVEST_HARD_CAP,
  APOLLO_HARVEST_RATE_LIMIT_RETRIES,
  APOLLO_HARVEST_RATE_WINDOW_MS,
  APOLLO_HARVEST_SEARCH_GAP_MS,
  HARVEST_CSV_COLUMNS,
  HARVEST_ORDER_KEY,
  HARVEST_PASS2_STATE_KEY,
  HARVEST_ROWS_KEY,
  HARVEST_STATE_KEY,
  chooseHarvestBuyer,
  defaultHarvestSegments,
  dncDomains,
  estimateHarvest,
  handleApolloHarvest,
  harvestPageIsLast,
  harvestSearchBody,
  parseHarvestBudget,
  pass2HarvestSegments,
  pass2Plan,
  renderHarvestCsv,
  resolveHarvestPlan,
  rollPass2Remainder,
  rollSegmentRemainder,
  segmentLedgerLeft,
  runHarvestChunk,
  sentCardDomains,
  type HarvestRedis,
  type HarvestRow,
  type HarvestSegmentState,
} from "./apollo-harvest.ts";

const TOKEN = "h".repeat(32);
const previousWriteToken = process.env.HUNTER_WRITE_TOKEN;
process.env.HUNTER_WRITE_TOKEN = TOKEN;
after(() => {
  if (previousWriteToken == null) delete process.env.HUNTER_WRITE_TOKEN;
  else process.env.HUNTER_WRITE_TOKEN = previousWriteToken;
});

function memoryRedis(): HarvestRedis & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Map<string, string>>();
  const lists = new Map<string, string[]>();
  return {
    values,
    async get<T>(key: string) {
      return (values.has(key) ? values.get(key) : null) as T | null;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    async del(key: string) {
      values.delete(key);
      return 1;
    },
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      // @upstash/redis 1.41 accepts hset(key, { field: value }) and ignores a third argument.
      if (typeof field !== "object" || field == null || Array.isArray(field) || value !== undefined) return 0;
      const hash = hashes.get(key) ?? new Map<string, string>();
      hashes.set(key, hash);
      for (const [name, item] of Object.entries(field)) hash.set(name, item);
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.get(field) ?? null;
    },
    async hgetall(key: string) {
      const hash = hashes.get(key);
      if (!hash || hash.size === 0) return null;
      return Object.fromEntries(hash);
    },
    async rpush(key: string, value: string) {
      const list = lists.get(key) ?? [];
      list.push(value);
      lists.set(key, list);
      return list.length;
    },
    async lrange(key: string, start: number, stop: number) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop : stop;
      return list.slice(start, end + 1);
    },
  };
}

function org(input: { id: string; name: string; domain: string; country?: string; state?: string; employees?: number; industry?: string }) {
  const state = input.state ?? "British Columbia";
  return {
    id: input.id,
    name: input.name,
    primary_domain: input.domain,
    country: input.country ?? "Canada",
    state,
    organization_state: state,
    estimated_num_employees: input.employees ?? 80,
    industry: input.industry ?? "",
  };
}

type Person = { id: string; name: string; title: string; email: string; domain: string; org: string; employees?: number | null };

function apolloMock(pages: Record<string, ReturnType<typeof org>[]>, people: Record<string, Person | null>) {
  const calls: string[] = [];
  const fetchImpl: ApolloFetch = async (url) => {
    calls.push(url);
    const parsed = new URL(url);
    if (url.includes("mixed_companies/search")) {
      const locations = parsed.searchParams.getAll("organization_locations[]").join("|");
      const found = pages[locations] ?? [];
      return new Response(JSON.stringify({ organizations: found, pagination: { total_pages: 1, total_entries: found.length } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("mixed_people/api_search")) {
      const domain = parsed.searchParams.getAll("q_organization_domains_list[]")[0] ?? "";
      const person = people[domain];
      const body = person
        ? [{ id: person.id, name: person.name, title: person.title, has_email: true, organization: { id: "org", name: person.org, primary_domain: person.domain, estimated_num_employees: person.employees === undefined ? 80 : person.employees } }]
        : [];
      return new Response(JSON.stringify({ people: body }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("people/match")) {
      const id = parsed.searchParams.get("id") ?? "";
      const person = Object.values(people).find((item) => item?.id === id) ?? null;
      if (!person) return new Response(JSON.stringify({ person: null }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(
        JSON.stringify({
          person: {
            id: person.id,
            name: person.name,
            title: person.title,
            email: person.email,
            email_status: "verified",
            organization: { name: person.org, primary_domain: person.domain },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected apollo path ${parsed.pathname}`);
  };
  return { calls, fetchImpl };
}

function movingClock(start = 0) {
  let clock = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => clock,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock += ms;
    },
  };
}

function buyer(domain: string, id: string, orgName: string): Person {
  return { id, name: "Ada North", title: "Head of People", email: `ada@${domain}`, domain, org: orgName };
}

function segment(over: Partial<HarvestSegmentState> & Pick<HarvestSegmentState, "id" | "key" | "budget">): HarvestSegmentState {
  return {
    label: over.id,
    spent: 0,
    rolledIn: 0,
    rolledOut: 0,
    acceptsRollover: true,
    share: "canada",
    industries: [],
    keywords: [],
    employeeRanges: null,
    estimatedCompanies: null,
    steps: [{ locations: ["Canada"], region: "rest of Canada" }],
    catalogueId: null,
    gap: "",
    ...over,
  };
}

describe("apollo harvest plan", () => {
  test("the locked order, budgets, and 83/17 split are the default", () => {
    const segments = defaultHarvestSegments();
    assert.deepEqual(segments.map((item) => item.id), [
      "ca-bcorp",
      "ab-drive",
      "energy",
      "brief:tech:rest-of-canada",
      "brief:tech:alberta",
      "brief:tech:us",
      "prof",
    ]);
    assert.deepEqual(segments.map((item) => item.key), ["ca-bcorp", "ab-drive", "energy", "brief:tech", "brief:tech", "brief:tech", "prof"]);
    assert.deepEqual(segments.map((item) => item.budget), [300, 400, 250, 250, 100, 300, 200]);
    const total = segments.reduce((sum, item) => sum + item.budget, 0);
    assert.equal(total, 1800);
    const canada = segments.filter((item) => item.share === "canada").reduce((sum, item) => sum + item.budget, 0);
    const us = segments.filter((item) => item.share === "us").reduce((sum, item) => sum + item.budget, 0);
    assert.equal(canada, 1500);
    assert.equal(us, 300);
    assert.equal(segments.find((item) => item.id === "brief:tech:us")?.acceptsRollover, false);
  });

  test("filters reuse the catalogue where it exists, and name the gaps", () => {
    const segments = defaultHarvestSegments();
    const bcorp = segments[0]!;
    const bcorpBody = harvestSearchBody(bcorp);
    assert.deepEqual(bcorpBody.q_organization_keyword_tags, ["b corp"]);
    assert.deepEqual(bcorpBody.organization_industries, []);
    assert.equal(Object.hasOwn(bcorpBody, "organization_num_employees_ranges"), false);
    assert.deepEqual(bcorpBody.organization_locations, ["Canada"]);
    assert.equal(bcorp.catalogueId, null);

    const drive = segments[1]!;
    const driveBody = harvestSearchBody(drive);
    assert.deepEqual(driveBody.organization_industries, []);
    assert.deepEqual(driveBody.q_organization_keyword_tags, []);
    assert.deepEqual(driveBody.organization_locations, ["Alberta, Canada"]);
    assert.deepEqual(driveBody.organization_num_employees_ranges, [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);

    const energy = segments[2]!;
    assert.deepEqual(energy.industries, ["oil & energy"]);
    assert.deepEqual(harvestSearchBody(energy, 0).organization_locations, ["Alberta, Canada"]);
    const energyRest = harvestSearchBody(energy, 1).organization_locations;
    assert.ok(Array.isArray(energyRest));
    assert.equal(energyRest[0], "British Columbia, Canada");

    const tech = segments[3]!;
    assert.deepEqual(tech.industries, ["information technology & services"]);
    assert.equal(tech.key, "brief:tech");
    const prof = segments[6]!;
    assert.equal(prof.catalogueId, "professional");
    assert.deepEqual(prof.industries, ["management consulting"]);
    assert.match(prof.gap, /management consulting/);
  });

  test("a request budget cannot rise above the hard cap", () => {
    assert.equal(parseHarvestBudget(5000), APOLLO_HARVEST_HARD_CAP);
    assert.equal(parseHarvestBudget("1800"), 1800);
    assert.equal(Number.isNaN(parseHarvestBudget("nope")), true);
    const capped = resolveHarvestPlan({ budget: 9000, envBudget: "" });
    assert.equal("error" in capped, false);
    if (!("error" in capped)) assert.equal(capped.budget, 1800);
    const custom = resolveHarvestPlan({
      budget: 1800,
      envBudget: "",
      segments: [
        { id: "ca-bcorp", budget: 1800 },
        { id: "prof", budget: 1800 },
      ],
    });
    assert.deepEqual(custom, { error: "segments" });
  });

  test("canadian leftover skips the US tranche and is logged", () => {
    const segments = defaultHarvestSegments();
    segments[4]!.spent = 40;
    const events = rollSegmentRemainder(segments, 4);
    assert.equal(events.some((event) => event.reason === "us-share" && event.to === "brief:tech:us" && event.applied === false && event.credits === 60), true);
    assert.equal(events.some((event) => event.reason === "next-segment" && event.to === "prof" && event.applied && event.credits === 60), true);
    assert.equal(segments[5]!.rolledIn, 0);
    assert.equal(segments[6]!.rolledIn, 60);
    assert.equal(segments[4]!.rolledOut, 60);
    const again = rollSegmentRemainder(segments, 4);
    assert.deepEqual(again, []);
  });

  test("a full page is not the last page when total_pages is missing", () => {
    assert.equal(harvestPageIsLast({ page: 1, perPage: 100, orgCount: 100, totalPages: 1 }), false);
    assert.equal(harvestPageIsLast({ page: 1, perPage: 100, orgCount: 12, totalPages: 1 }), true);
    assert.equal(harvestPageIsLast({ page: 3, perPage: 100, orgCount: 100, totalPages: 3 }), true);
    assert.equal(harvestPageIsLast({ page: 1, perPage: 100, rawRows: 100, totalPages: 1, totalEntries: 5242 }), false);
    assert.equal(harvestPageIsLast({ page: 1, perPage: 100, rawRows: 91, totalPages: 53 }), true);
    assert.equal(harvestPageIsLast({ page: 2, perPage: 100, rawRows: 40, totalPages: 8 }), true);
    assert.equal(harvestPageIsLast({ page: 25, perPage: 100, rawRows: 100, totalPages: 53, maxPages: 25 }), true);
  });

  test("the buyer is a title the existing check accepts", () => {
    const chosen = chooseHarvestBuyer([
      { id: "eng", name: "Sam", title: "Software Engineer", headcount: "80" },
      { id: "ceo", name: "Pat", title: "Chief Executive Officer", headcount: "800" },
      { id: "people", name: "Ada", title: "Head of People", headcount: "800" },
    ]);
    assert.equal(chosen?.id, "people");
    assert.equal(chooseHarvestBuyer([{ id: "eng", name: "Sam", title: "Software Engineer", headcount: "40" }]), null);
  });

  test("dry run estimates the known B Corp pages and calls nothing", () => {
    const estimate = estimateHarvest(defaultHarvestSegments(), 1800);
    assert.equal(estimate.paidEndpointsCalled, false);
    assert.equal(estimate.segments[0]?.estimatedPages, 3);
    assert.equal(estimate.segments[0]?.estimatedReveals, 287);
    assert.equal(estimate.segments[0]?.estimatedCredits, 290);
    assert.equal(estimate.segments[1]?.estimatedPages, null);
    assert.equal(estimate.peopleSearchCredit, 0);
    assert.equal(estimate.orgSearchCredit, 1);
    assert.equal(estimate.canadaBudget, 1500);
    assert.equal(estimate.usBudget, 300);
  });

  test("sent card ids and every DNC domain are collected", () => {
    const sent = sentCardDomains([
      { id: "C-1191", domain: "https://www.Sent.example/about" },
      { id: "C-1", domain: "other.example" },
    ]);
    assert.deepEqual(sent.domains, ["sent.example"]);
    assert.equal(sent.missingIds.includes("C-1191"), false);
    assert.equal(sent.missingIds.length, 10);
    assert.deepEqual(dncDomains([{ domain: "DNC.example" }, { domain: "dnc.example" }]), ["dnc.example"]);
  });
});

describe("apollo harvest run", () => {
  test("stops at the run budget and does not reveal past it", async () => {
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example" }), org({ id: "2", name: "Beta", domain: "b.example" })] },
      { "a.example": buyer("a.example", "p1", "Alpha"), "b.example": buyer("b.example", "p2", "Beta") },
    );
    const redis = memoryRedis();
    const result = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: { budget: 2, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 300 })] },
    });
    assert.equal(result.spent, 2);
    assert.equal(result.done, true);
    assert.equal(result.stopReason, "budget");
    assert.equal(result.rows, 1);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
    assert.equal(result.calls.filter((call) => call.kind === "org-search" && call.credits === 1).length, 1);
    assert.equal(result.calls.filter((call) => call.kind === "reveal" && call.credits === 1).length, 1);
    assert.equal(result.calls.some((call) => call.kind === "people-search" && call.credits === 0), true);
  });

  test("a segment budget stops that segment even when the run budget remains", async () => {
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example" }), org({ id: "2", name: "Beta", domain: "b.example" })] },
      { "a.example": buyer("a.example", "p1", "Alpha"), "b.example": buyer("b.example", "p2", "Beta") },
    );
    const result = await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: { budget: 50, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 2 })] },
    });
    assert.equal(result.spent, 2);
    assert.equal(result.remaining, 48);
    assert.equal(result.rows, 1);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
    assert.equal(result.segments[0]?.spent, 2);
  });

  test("skips sent and DNC domains before the free people search", async () => {
    const mock = apolloMock(
      {
        Canada: [
          org({ id: "s", name: "Sent Co", domain: "sent.example" }),
          org({ id: "d", name: "Dnc Co", domain: "dnc.example" }),
          org({ id: "g", name: "Good Co", domain: "good.example", state: "Alberta" }),
        ],
      },
      {
        "sent.example": buyer("sent.example", "ps", "Sent Co"),
        "dnc.example": buyer("dnc.example", "pd", "Dnc Co"),
        "good.example": buyer("good.example", "pg", "Good Co"),
      },
    );
    const result = await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      blocked: { sent: ["sent.example"], dnc: ["dnc.example"] },
      plan: { budget: 20, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 20 })] },
    });
    assert.equal(result.skips.sent, 1);
    assert.equal(result.skips.dnc, 1);
    assert.equal(result.rows, 1);
    assert.equal(mock.calls.some((url) => url.includes("mixed_people") && url.includes("sent.example")), false);
    assert.equal(mock.calls.some((url) => url.includes("mixed_people") && url.includes("dnc.example")), false);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
  });

  test("a domain revealed in an earlier segment is not revealed again", async () => {
    const mock = apolloMock(
      {
        "Alpha, Canada": [org({ id: "1", name: "Same Co", domain: "same.example" })],
        "Beta, Canada": [org({ id: "1", name: "Same Co", domain: "same.example" })],
      },
      { "same.example": buyer("same.example", "p1", "Same Co") },
    );
    const result = await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: {
        budget: 20,
        segments: [
          segment({ id: "first", key: "ca-bcorp", budget: 10, steps: [{ locations: ["Alpha, Canada"], region: "Alberta" }] }),
          segment({ id: "second", key: "ab-drive", budget: 10, steps: [{ locations: ["Beta, Canada"], region: "rest of Canada" }] }),
        ],
      },
    });
    assert.equal(result.rows, 1);
    assert.equal(result.revealCredits, 1);
    assert.equal(result.skips.duplicate, 1);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
    assert.equal(mock.calls.filter((url) => url.includes("mixed_people")).length, 1);
    assert.equal(result.segments.find((item) => item.id === "first")?.spent, 2);
  });

  test("unspent segment credits roll forward and skip a segment that does not accept them", async () => {
    const mock = apolloMock(
      {
        "First, Canada": [org({ id: "1", name: "Alpha", domain: "a.example", state: "Alberta" })],
        "California, United States": [],
        "Prof, Canada": [],
      },
      { "a.example": buyer("a.example", "p1", "Alpha") },
    );
    const result = await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: {
        budget: 20,
        segments: [
          segment({ id: "first", key: "ca-bcorp", budget: 5, steps: [{ locations: ["First, Canada"], region: "Alberta" }] }),
          segment({
            id: "brief:tech:us",
            key: "brief:tech",
            budget: 3,
            share: "us",
            acceptsRollover: false,
            steps: [{ locations: ["California, United States"], region: "United States" }],
          }),
          segment({ id: "prof", key: "prof", budget: 2, steps: [{ locations: ["Prof, Canada"], region: "rest of Canada" }] }),
        ],
      },
    });
    assert.equal(result.rollovers.some((event) => event.from === "first" && event.to === "brief:tech:us" && event.applied === false && event.reason === "us-share" && event.credits === 3), true);
    assert.equal(result.rollovers.some((event) => event.from === "first" && event.to === "prof" && event.applied && event.credits === 3), true);
    assert.equal(result.segments.find((item) => item.id === "brief:tech:us")?.rolledIn, 0);
    assert.ok((result.segments.find((item) => item.id === "prof")?.rolledIn ?? 0) >= 3);
    assert.equal(result.spent <= 20, true);
  });

  test("a later chunk resumes without paying for the same page or domain", async () => {
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example", state: "Alberta" })] },
      { "a.example": buyer("a.example", "p1", "Alpha") },
    );
    const redis = memoryRedis();
    const first = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      maxPaidCalls: 1,
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(first.done, false);
    assert.equal(first.spent, 1);
    assert.equal(first.rows, 0);
    assert.equal(mock.calls.filter((url) => url.includes("mixed_companies")).length, 1);
    const second = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(second.done, true);
    assert.equal(second.rows, 1);
    assert.equal(second.revealCredits, 1);
    assert.equal(second.orgCredits, 1);
    assert.equal(mock.calls.filter((url) => url.includes("mixed_companies")).length, 1);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
    const callsBefore = mock.calls.length;
    const third = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(third.done, true);
    assert.equal(mock.calls.length, callsBefore);
  });

  test("the csv has the harvest columns and one row per domain", async () => {
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha, Inc", domain: "a.example", state: "Alberta", employees: 80 })] },
      { "a.example": buyer("a.example", "person-1", "Alpha, Inc") },
    );
    const redis = memoryRedis();
    await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    const stored = JSON.parse(String(redis.values.get(HARVEST_STATE_KEY))) as { revealCredits: number };
    assert.equal(stored.revealCredits, 1);
    const saved = await redis.hget?.(HARVEST_ROWS_KEY, "a.example");
    assert.match(String(saved), /"kind":"row"/);
    const response = await handleApolloHarvest(new Request("https://unearth.test/api/hunter/staff/apollo-harvest?format=csv", { headers: { authorization: `Bearer ${TOKEN}` } }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    const lines = text.trim().split("\n");
    assert.equal(lines[0], HARVEST_CSV_COLUMNS.join(","));
    assert.equal(lines.length, 2);
    assert.match(lines[1] ?? "", /^"Alpha, Inc",a\.example,ca-bcorp,Alberta,80,,Ada North,Head of People,ada@a\.example,verified,2026-12-17,person-1,1$/);
  });

  test("a three-argument hash write does not store a row", async () => {
    const redis = memoryRedis();
    await redis.hset?.(HARVEST_ROWS_KEY, "a.example", JSON.stringify({ kind: "claim" }));
    assert.equal(await redis.hget?.(HARVEST_ROWS_KEY, "a.example"), null);
  });

  test("a claimed domain is not revealed twice", async () => {
    const mock = apolloMock(
      {
        "Alpha, Canada": [org({ id: "1", name: "Quiet Co", domain: "quiet.example" })],
        "Beta, Canada": [org({ id: "1", name: "Quiet Co", domain: "quiet.example" })],
      },
      {},
    );
    const redis = memoryRedis();
    const result = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: {
        budget: 20,
        segments: [
          segment({ id: "first", key: "ca-bcorp", budget: 10, steps: [{ locations: ["Alpha, Canada"], region: "Alberta" }] }),
          segment({ id: "second", key: "ab-drive", budget: 10, steps: [{ locations: ["Beta, Canada"], region: "rest of Canada" }] }),
        ],
      },
    });
    assert.equal(result.skips.noPerson, 1);
    assert.equal(result.skips.claimed, 1);
    assert.equal(result.rows, 0);
    assert.equal(mock.calls.filter((url) => url.includes("mixed_people")).length, 1);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 0);
    assert.match(String(await redis.hget?.(HARVEST_ROWS_KEY, "quiet.example")), /"kind":"claim"/);
  });

  test("search calls stay at least 340ms apart", async () => {
    const clock = movingClock();
    const mock = apolloMock(
      {
        Canada: [
          org({ id: "1", name: "Alpha", domain: "a.example" }),
          org({ id: "2", name: "Beta", domain: "b.example" }),
          org({ id: "3", name: "Gamma", domain: "c.example" }),
        ],
      },
      {},
    );
    const stamps: number[] = [];
    const fetchImpl: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_companies") || url.includes("mixed_people")) stamps.push(clock.now());
      return mock.fetchImpl(url, init);
    };
    await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      plan: { budget: 20, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 20 })] },
    });
    assert.equal(stamps.length, 4);
    for (let index = 1; index < stamps.length; index += 1) {
      assert.ok((stamps[index] ?? 0) - (stamps[index - 1] ?? 0) >= APOLLO_HARVEST_SEARCH_GAP_MS);
    }
    assert.equal(clock.sleeps.length > 0 && clock.sleeps.every((ms) => ms >= APOLLO_HARVEST_SEARCH_GAP_MS), true);
    assert.equal(mock.calls.some((url) => url.includes("people/match")), false);
  });

  test("http 429 honours Retry-After, then the minute window, and stops inside the deadline", async () => {
    const clock = movingClock();
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example", state: "Alberta" })] },
      { "a.example": buyer("a.example", "p1", "Alpha") },
    );
    let peopleCalls = 0;
    const fetchImpl: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_people")) {
        peopleCalls += 1;
        if (peopleCalls === 1) return new Response("{}", { status: 429, headers: { "retry-after": "2" } });
      }
      return mock.fetchImpl(url, init);
    };
    const honoured = await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(peopleCalls, 2);
    assert.equal(clock.sleeps.includes(2_000), true);
    assert.equal(honoured.rows, 1);
    assert.equal(honoured.error, "");

    const limited = movingClock();
    let limitedCalls = 0;
    const alwaysLimited: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_people")) {
        limitedCalls += 1;
        return new Response("{}", { status: 429 });
      }
      return mock.fetchImpl(url, init);
    };
    const exhausted = await runHarvestChunk({
      redis: memoryRedis(),
      fetchImpl: alwaysLimited,
      apiKey: "test-key",
      today: "2026-12-17",
      now: limited.now,
      sleep: limited.sleep,
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(limitedCalls, APOLLO_HARVEST_RATE_LIMIT_RETRIES + 1);
    assert.equal(limited.sleeps.filter((ms) => ms === APOLLO_HARVEST_RATE_WINDOW_MS).length, APOLLO_HARVEST_RATE_LIMIT_RETRIES);
    assert.equal(exhausted.stopReason, "error");
    assert.equal(exhausted.error, "http-429");
    assert.equal(exhausted.rows, 0);

    const deadline = movingClock();
    let deadlineCalls = 0;
    const redis = memoryRedis();
    const next = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example", state: "Alberta" })] },
      { "a.example": buyer("a.example", "p1", "Alpha") },
    );
    const deadlineFetch: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_people")) {
        deadlineCalls += 1;
        return new Response("{}", { status: 429, headers: { "retry-after": "60" } });
      }
      return next.fetchImpl(url, init);
    };
    const stopped = await runHarvestChunk({
      redis,
      fetchImpl: deadlineFetch,
      apiKey: "test-key",
      today: "2026-12-17",
      now: deadline.now,
      sleep: deadline.sleep,
      deadlineMs: 10_000,
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(stopped.stopReason, "time");
    assert.equal(stopped.done, false);
    assert.equal(deadlineCalls, 1);
    assert.equal(deadline.sleeps.includes(60_000), false);
    const continued = await runHarvestChunk({
      redis,
      fetchImpl: next.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10 })] },
    });
    assert.equal(continued.rows, 1);
    assert.equal(next.calls.filter((url) => url.includes("people/match")).length, 1);
  });
});

describe("apollo harvest route", () => {
  test("dry run is token protected and does not call Apollo", async () => {
    let called = false;
    const fetchImpl: ApolloFetch = async () => {
      called = true;
      throw new Error("apollo was called");
    };
    const denied = await handleApolloHarvest(new Request("https://unearth.test/api/hunter/staff/apollo-harvest?dryRun=1"), { fetchImpl, envBudget: "" });
    assert.equal(denied.status, 401);
    const response = await handleApolloHarvest(
      new Request("https://unearth.test/api/hunter/staff/apollo-harvest?dryRun=1", { headers: { authorization: `Bearer ${TOKEN}` } }),
      { fetchImpl, envBudget: "9000" },
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { paidEndpointsCalled: boolean; budget: number; segments: { id: string; estimatedPages: number | null }[] };
    assert.equal(body.paidEndpointsCalled, false);
    assert.equal(body.budget, 1800);
    assert.equal(body.segments[0]?.id, "ca-bcorp");
    assert.equal(body.segments[0]?.estimatedPages, 3);
    assert.equal(called, false);
    const bad = await handleApolloHarvest(
      new Request("https://unearth.test/api/hunter/staff/apollo-harvest?dryRun=1&budget=nope", { headers: { authorization: `Bearer ${TOKEN}` } }),
      { fetchImpl, envBudget: "" },
    );
    assert.equal(bad.status, 400);
    assert.equal(called, false);
  });

  test("a real run without a key does not call Apollo", async () => {
    let called = false;
    const response = await handleApolloHarvest(new Request("https://unearth.test/api/hunter/staff/apollo-harvest", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }), {
      apiKey: null,
      envBudget: "",
      redis: memoryRedis(),
      fetchImpl: async () => {
        called = true;
        throw new Error("apollo was called");
      },
    });
    assert.equal(response.status, 503);
    assert.equal(called, false);
  });

  test("the route reads sent cards and the do-not-contact list", async () => {
    const redis = memoryRedis();
    await redis.set(LEADS_KEY, { companies: [{ id: "C-1191", domain: "sent.example", org: "Sent Co" }], morningCount: 0, morning: null, draftRevision: 0 });
    await redis.hset?.(HUNTER_DNC_KEY, { "dnc.example|": JSON.stringify({ domain: "dnc.example", email: "", reason: "dont-contact", addedOn: "2026-12-01", until: "never" }) });
    const mock = apolloMock(
      {
        Canada: [
          org({ id: "s", name: "Sent Co", domain: "sent.example" }),
          org({ id: "d", name: "Dnc Co", domain: "dnc.example" }),
          org({ id: "g", name: "Good Co", domain: "good.example" }),
        ],
      },
      { "good.example": buyer("good.example", "pg", "Good Co"), "sent.example": buyer("sent.example", "ps", "Sent Co"), "dnc.example": buyer("dnc.example", "pd", "Dnc Co") },
    );
    const response = await handleApolloHarvest(
      new Request("https://unearth.test/api/hunter/staff/apollo-harvest", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ budget: 10, segments: [{ id: "ca-bcorp", budget: 10 }] }),
      }),
      { redis, apiKey: "test-key", envBudget: "", fetchImpl: mock.fetchImpl, sleep: async () => {} },
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { skips: { sent: number; dnc: number }; rows: number; missingSentIds: string[] };
    assert.equal(body.skips.sent, 1);
    assert.equal(body.skips.dnc, 1);
    assert.equal(body.rows, 1);
    assert.equal(body.missingSentIds.includes("C-1191"), false);
    assert.equal(mock.calls.some((url) => url.includes("sent.example") && url.includes("mixed_people")), false);
  });

  test("the harvest does not touch the daily cap, and the cron does not call it", () => {
    const source = readFileSync(new URL("./apollo-harvest.ts", import.meta.url), "utf8");
    const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
    const route = readFileSync(new URL("../routes/api.hunter.staff.apollo-harvest.ts", import.meta.url), "utf8");
    const vite = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
    assert.equal(source.includes("steadyRevealCap"), false);
    assert.equal(source.includes("apollo-credits"), false);
    assert.equal(source.includes("HUNTER_DAILY_REVEAL"), false);
    assert.equal(cron.includes("apollo-harvest"), false);
    assert.equal(route.includes("handleApolloHarvest"), true);
    assert.equal(vite.includes('"/api/hunter/staff/apollo-harvest": { maxDuration: 300 }'), true);
    assert.equal(vite.includes('{ path: "/api/cron/leads-hunter", schedule: "*/30 * * * *" }'), true);
    const row: HarvestRow = {
      company: "A",
      domain: "a.example",
      campaign: "ca-bcorp",
      region: "Alberta",
      headcount: "80",
      industry: "",
      person: "Ada",
      title: "Head of People",
      email: "ada@a.example",
      emailStatus: "verified",
      revealDate: "2026-12-17",
      apolloId: "p1",
      creditsSpent: 1,
    };
    assert.equal(renderHarvestCsv([row]).startsWith(`${HARVEST_CSV_COLUMNS.join(",")}\n`), true);
  });

  test("a failed row write stops the chunk and is not swallowed", async () => {
    const redis = memoryRedis();
    const write = redis.hset!.bind(redis);
    redis.hset = async (key, field, value) => {
      if (typeof field === "object" && Object.values(field).some((item) => item.includes('"kind":"row"'))) throw new Error("harvest row write failed");
      return write(key, field, value);
    };
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example", state: "Alberta" })] },
      { "a.example": buyer("a.example", "p1", "Alpha") },
    );
    const response = await handleApolloHarvest(harvestPost({ budget: 10, segments: [{ id: "ca-bcorp", budget: 10 }] }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: mock.fetchImpl,
      sleep: async () => {},
    });
    assert.equal(response.status, 502);
    const body = (await response.json()) as { stopReason: string; error: string; rows: number; revealCredits: number; retryable?: boolean };
    assert.equal(body.stopReason, "error");
    assert.equal(body.error, "harvest row write failed");
    assert.equal(body.rows, 0);
    assert.equal(body.revealCredits, 1);
    assert.equal(body.retryable, undefined);
    const again = await handleApolloHarvest(harvestPost({ budget: 10, segments: [{ id: "ca-bcorp", budget: 10 }] }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: mock.fetchImpl,
      sleep: async () => {},
    });
    assert.equal(again.status, 200);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
  });

  test("http 429 from the route is retryable and not a 502", async () => {
    let peopleCalls = 0;
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example" })] },
      { "a.example": buyer("a.example", "p1", "Alpha") },
    );
    const fetchImpl: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_people")) {
        peopleCalls += 1;
        return new Response("{}", { status: 429 });
      }
      return mock.fetchImpl(url, init);
    };
    const response = await handleApolloHarvest(harvestPost({ budget: 10, segments: [{ id: "ca-bcorp", budget: 10 }] }), {
      redis: memoryRedis(),
      apiKey: "test-key",
      envBudget: "",
      fetchImpl,
      sleep: async () => {},
      now: new Date("2026-12-17T18:00:00Z"),
    });
    assert.equal(response.status, 429);
    const body = (await response.json()) as { error: string; retryable: boolean; stopReason: string };
    assert.equal(body.retryable, true);
    assert.equal(body.error, "http-429");
    assert.equal(body.stopReason, "error");
    assert.equal(peopleCalls, APOLLO_HARVEST_RATE_LIMIT_RETRIES + 1);
  });

  test("replay recaptures saved-call domains without lowering spend or repeating a saved row", async () => {
    const redis = memoryRedis();
    const rollover = { from: "ca-bcorp", to: "ab-drive", credits: 3, applied: true, reason: "next-segment" as const };
    const segments = [
      segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 300, spent: 72 }),
      segment({ id: "ab-drive", key: "ab-drive", budget: 400, spent: 50 }),
      segment({ id: "energy", key: "energy", budget: 250, spent: 25, steps: [{ locations: ["Alberta, Canada"], region: "Alberta" }] }),
    ];
    await redis.set(
      HARVEST_STATE_KEY,
      JSON.stringify({
        version: 1,
        budget: 1800,
        hardCap: 1800,
        spent: 147,
        orgCredits: 5,
        revealCredits: 142,
        peopleSearches: 142,
        segmentIndex: 2,
        stepIndex: 0,
        page: 1,
        perPage: 100,
        pending: {
          segmentIndex: 2,
          stepIndex: 0,
          page: 1,
          lastPage: false,
          cursor: 1,
          orgs: [{ id: "e1", name: "Energy Co", domain: "energy.example", country: "Canada", state: "Alberta", place: "Calgary", employees: 80 }],
        },
        segments,
        rollovers: [rollover],
        skips: { sent: 0, dnc: 0, duplicate: 0, notBuyer: 0, noPerson: 0, outside: 0, claimed: 0 },
        calls: [
          { kind: "org-search", credits: 1, segmentId: "ca-bcorp", domain: "" },
          { kind: "reveal", credits: 1, segmentId: "ca-bcorp", domain: "lost.example" },
          { kind: "reveal", credits: 1, segmentId: "ab-drive", domain: "drive.example" },
          { kind: "reveal", credits: 1, segmentId: "energy", domain: "energy.example" },
          { kind: "reveal", credits: 1, segmentId: "ca-bcorp", domain: "kept.example" },
        ],
        done: false,
        stopReason: "time",
        error: "",
        startedOn: "2026-12-17",
        updatedAt: "2026-12-17T00:00:00.000Z",
      }),
    );
    await redis.hset?.(HARVEST_ROWS_KEY, {
      "kept.example": JSON.stringify({
        kind: "row",
        row: {
          company: "Kept Co",
          domain: "kept.example",
          campaign: "ca-bcorp",
          region: "Alberta",
          headcount: "40",
          person: "Ada North",
          title: "Head of People",
          email: "ada@kept.example",
          emailStatus: "verified",
          revealDate: "2026-12-17",
          apolloId: "kept-person",
          creditsSpent: 1,
        },
      }),
    });
    const mock = apolloMock(
      { "Alberta, Canada": [] },
      {
        "lost.example": buyer("lost.example", "lost-person", "Lost Co"),
        "drive.example": buyer("drive.example", "drive-person", "Drive Co"),
        "energy.example": buyer("energy.example", "energy-person", "Energy Co"),
        "kept.example": buyer("kept.example", "kept-person", "Kept Co"),
      },
    );
    const resumed = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      sleep: async () => {},
      maxPaidCalls: 1,
      plan: { budget: 1800, segments },
    });
    assert.equal(resumed.rows, 2);
    assert.equal(resumed.spent, 148);
    assert.equal(resumed.orgCredits, 5);
    assert.equal(resumed.segmentIndex, 2);
    assert.deepEqual(resumed.rollovers, [rollover]);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
    assert.equal(mock.calls.some((url) => url.includes("lost.example")), false);

    const replay = await handleApolloHarvest(harvestPost({ replay: ["ca-bcorp", "ab-drive"] }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: mock.fetchImpl,
      sleep: async () => {},
      loadBlocked: async () => ({ sent: [], dnc: [], missingSentIds: [] }),
    });
    assert.equal(replay.status, 200);
    const body = (await replay.json()) as {
      spent: number;
      remaining: number;
      rows: number;
      replayLeft: number;
      orgCredits: number;
      revealCredits: number;
      segmentIndex: number;
      rollovers: typeof rollover[];
      done: boolean;
    };
    assert.equal(body.spent, 150);
    assert.equal(body.remaining, 1650);
    assert.ok(body.remaining <= 1653);
    assert.equal(body.orgCredits, 5);
    assert.equal(body.revealCredits, 145);
    assert.equal(body.rows, 4);
    assert.equal(body.replayLeft, 0);
    assert.equal(body.segmentIndex, 2);
    assert.equal(body.done, false);
    assert.deepEqual(body.rollovers, [rollover]);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 3);
    assert.equal(mock.calls.filter((url) => url.includes("kept.example") && url.includes("mixed_people")).length, 0);

    const matches = mock.calls.filter((url) => url.includes("people/match")).length;
    const again = await handleApolloHarvest(harvestPost({ replay: ["ca-bcorp", "ab-drive"] }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: mock.fetchImpl,
      sleep: async () => {},
      loadBlocked: async () => ({ sent: [], dnc: [], missingSentIds: [] }),
    });
    assert.equal(again.status, 200);
    const second = (await again.json()) as { spent: number; replayLeft: number; rows: number };
    assert.equal(second.spent, 150);
    assert.equal(second.replayLeft, 0);
    assert.equal(second.rows, 4);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, matches);

    const csv = await handleApolloHarvest(new Request("https://unearth.test/api/hunter/staff/apollo-harvest?format=csv", { headers: { authorization: `Bearer ${TOKEN}` } }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
    });
    assert.equal(csv.status, 200);
    const text = await csv.text();
    assert.match(text, /lost\.example/);
    assert.match(text, /drive\.example/);
    assert.match(text, /energy\.example/);
    assert.match(text, /kept\.example/);
    assert.equal(text.trim().split("\n").length, 5);
  });

  test("replay stays inside the hard cap and rejects an unknown tranche", async () => {
    const redis = memoryRedis();
    await redis.set(
      HARVEST_STATE_KEY,
      JSON.stringify({
        version: 1,
        budget: 148,
        hardCap: 1800,
        spent: 147,
        orgCredits: 5,
        revealCredits: 142,
        peopleSearches: 0,
        segmentIndex: 0,
        stepIndex: 0,
        page: 1,
        perPage: 100,
        pending: null,
        segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 300, spent: 147 })],
        rollovers: [],
        skips: { sent: 0, dnc: 0, duplicate: 0, notBuyer: 0, noPerson: 0, outside: 0, claimed: 0 },
        calls: [
          { kind: "reveal", credits: 1, segmentId: "ca-bcorp", domain: "one.example" },
          { kind: "reveal", credits: 1, segmentId: "ca-bcorp", domain: "two.example" },
        ],
        done: false,
        stopReason: "",
        error: "",
        startedOn: "2026-12-17",
        updatedAt: "",
      }),
    );
    const mock = apolloMock(
      {},
      {
        "one.example": buyer("one.example", "p1", "One"),
        "two.example": buyer("two.example", "p2", "Two"),
      },
    );
    const response = await handleApolloHarvest(harvestPost({ replay: ["ca-bcorp"] }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: mock.fetchImpl,
      sleep: async () => {},
      loadBlocked: async () => ({ sent: [], dnc: [], missingSentIds: [] }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { spent: number; done: boolean; stopReason: string; replayLeft: number; rows: number };
    assert.equal(body.spent, 148);
    assert.equal(body.done, true);
    assert.equal(body.stopReason, "budget");
    assert.equal(body.rows, 1);
    assert.equal(body.replayLeft, 1);
    assert.equal(mock.calls.filter((url) => url.includes("people/match")).length, 1);
    const unknown = await handleApolloHarvest(harvestPost({ replay: ["nope"] }), {
      redis: memoryRedis(),
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: async () => {
        throw new Error("apollo was called");
      },
      loadBlocked: async () => ({ sent: [], dnc: [], missingSentIds: [] }),
    });
    assert.equal(unknown.status, 400);
  });
});

async function seedPass1(redis: HarvestRedis, spent = 576, calls: unknown[] = []) {
  await redis.set(
    HARVEST_STATE_KEY,
    JSON.stringify({
      version: 1,
      budget: 1800,
      hardCap: 1800,
      spent,
      orgCredits: 12,
      revealCredits: Math.max(0, spent - 12),
      peopleSearches: 0,
      segmentIndex: defaultHarvestSegments().length,
      stepIndex: 0,
      page: 1,
      perPage: 100,
      pending: null,
      segments: defaultHarvestSegments(),
      rollovers: [],
      skips: { sent: 0, dnc: 0, duplicate: 0, notBuyer: 0, noPerson: 0, outside: 0, claimed: 0 },
      calls,
      done: true,
      stopReason: "budget",
      error: "",
      startedOn: "2026-12-16",
      updatedAt: "",
    }),
  );
}

describe("pass 2 harvest", () => {
  test("the pass 2 plan keeps 1224 credits and sends widened titles only on ca-bcorp", () => {
    const plan = pass2Plan(576);
    assert.equal(plan.budget, 1224);
    assert.equal(plan.segments.reduce((sum, item) => sum + item.budget, 0), 1224);
    assert.deepEqual(
      plan.segments.map((item) => item.id),
      ["energy-ab", "tech-roc", "ab-drive", "ca-bcorp", "tech-us"],
    );
    assert.deepEqual(
      plan.segments.map((item) => item.budget),
      [550, 300, 150, 50, 174],
    );
    assert.deepEqual(
      plan.segments.filter((item) => item.widenedTitles).map((item) => item.id),
      ["ca-bcorp"],
    );
    assert.deepEqual(plan.segments.find((item) => item.id === "ca-bcorp")?.keywords, ["b corp"]);
    assert.equal(plan.segments.find((item) => item.id === "ca-bcorp")?.employeeRanges, null);
    assert.deepEqual(plan.segments.find((item) => item.id === "energy-ab")?.keywords, []);
    assert.equal(plan.segments.find((item) => item.id === "tech-us")?.acceptsRollover, false);
    const canadian = pass2HarvestSegments();
    canadian[1]!.spent = 1;
    const rolled = rollPass2Remainder(canadian, 1);
    assert.equal(canadian[0]?.rolledIn, 299);
    assert.equal(canadian.find((item) => item.id === "tech-us")?.rolledIn, 0);
    assert.equal(rolled.some((event) => event.reason === "us-share" && event.applied), false);
    assert.equal(rolled.some((event) => event.to === "energy-ab" && event.applied && event.credits === 299), true);
    const united = pass2HarvestSegments();
    united[4]!.spent = 1;
    rollPass2Remainder(united, 4);
    assert.equal(united[0]?.rolledIn, 173);
    assert.equal(united[4]?.rolledOut, 173);
    assert.equal(segmentLedgerLeft({ budget: 100, rolledIn: 0, spent: 80, rolledOut: 40 }), 0);
  });

  test("a full apollo page with dropped rows continues, and the reported last page stops", async () => {
    const pages: string[] = [];
    const fetchImpl: ApolloFetch = async (url) => {
      const parsed = new URL(url);
      if (url.includes("mixed_companies")) {
        const page = parsed.searchParams.get("page") ?? "1";
        pages.push(page);
        const count = page === "1" ? 100 : 20;
        const organizations = Array.from({ length: count }, (_, index) => {
          const id = `${page}-${index}`;
          if (page === "1" && index >= 87) return { id, name: `Dropped ${id}` };
          return org({ id, name: `Co ${id}`, domain: `co-${id}.example`, state: "Alberta", country: "Canada" });
        });
        return new Response(JSON.stringify({ organizations, pagination: { total_pages: 2, total_entries: 120 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("mixed_people")) return new Response(JSON.stringify({ people: [] }), { status: 200, headers: { "content-type": "application/json" } });
      throw new Error(parsed.pathname);
    };
    const logs: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      if (typeof line === "string") logs.push(line);
    };
    const clock = movingClock();
    try {
      await runHarvestChunk({
        redis: memoryRedis(),
        fetchImpl,
        apiKey: "test-key",
        today: "2026-12-17",
        now: clock.now,
        sleep: clock.sleep,
        plan: { budget: 50, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 50, keywords: [] })] },
      });
    } finally {
      console.info = original;
    }
    assert.deepEqual(pages, ["1", "2"]);
    const pageLogs = logs
      .map((line) => {
        try {
          return JSON.parse(line) as { harvest?: string; rawRows?: number; keptRows?: number; page?: number };
        } catch {
          return null;
        }
      })
      .filter((item) => item?.harvest === "org-search-page");
    assert.equal(pageLogs[0]?.rawRows, 100);
    assert.equal(pageLogs[0]?.keptRows, 87);
    assert.equal(pageLogs[1]?.rawRows, 20);
  });

  test("ten reveals keep spent plus remaining on the cap, and a resume does not reveal them again", async () => {
    const redis = memoryRedis();
    await seedPass1(redis, 576);
    const people: Record<string, Person | null> = {};
    const companies = Array.from({ length: 12 }, (_, index) => {
      const domain = `n${index}.example`;
      people[domain] = { ...buyer(domain, `p${index}`, `Co ${index}`), employees: 80 };
      return org({ id: `o${index}`, name: `Co ${index}`, domain, state: "Alberta", country: "Canada", employees: 80, industry: "oil & energy" });
    });
    const mock = apolloMock({ "Alberta, Canada": companies }, people);
    const plan = {
      budget: 40,
      segments: [
        segment({
          id: "energy-ab",
          key: "brief:energy-ab",
          budget: 40,
          keywords: [],
          industries: ["oil & energy"],
          employeeRanges: ["11,20", "21,50", "51,100", "101,200", "201,500"],
          steps: [{ locations: ["Alberta, Canada"], region: "Alberta" }],
        }),
      ],
    };
    const clock = movingClock();
    const first = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      plan,
      pass: 2,
      maxPaidCalls: 11,
    });
    assert.equal(first.spent + first.remaining, 1800);
    assert.equal(first.priorSpent, 576);
    assert.equal(first.rows, 10);
    assert.equal(first.done, false);
    const matches = () => mock.calls.filter((url) => url.includes("people/match"));
    assert.equal(matches().length, 10);
    const second = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      plan,
      pass: 2,
    });
    assert.equal(second.spent + second.remaining, 1800);
    assert.equal(second.rows, 12);
    assert.equal(matches().length, 12);
    assert.equal(new Set(matches().map((url) => new URL(url).searchParams.get("id"))).size, 12);
    const held = await redis.hget?.(HARVEST_ROWS_KEY, "n0.example");
    const saved = JSON.parse(String(held)) as { row: HarvestRow };
    assert.equal(saved.row.headcount, "80");
    assert.equal(saved.row.industry, "oil & energy");
    assert.equal(saved.row.pass, 2);
    const third = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      plan,
      pass: 2,
    });
    assert.equal(third.done, true);
    assert.equal(third.spent, second.spent);
    assert.equal(matches().length, 12);
    const pass1 = JSON.parse(String(await redis.get(HARVEST_STATE_KEY))) as { spent: number };
    assert.equal(pass1.spent, 576);
  });

  test("pass 2 reopens only ca-bcorp not-buyer claims and keeps the daily rule on other tranches", async () => {
    const redis = memoryRedis();
    await seedPass1(redis, 576, [{ kind: "people-search", credits: 0, segmentId: "ca-bcorp", domain: "legacy.example" }]);
    const row: HarvestRow = {
      company: "Kept",
      domain: "kept.example",
      campaign: "ca-bcorp",
      region: "rest of Canada",
      headcount: "40",
      industry: "",
      person: "Ada North",
      title: "Head of People",
      email: "ada@kept.example",
      emailStatus: "verified",
      revealDate: "2026-12-16",
      apolloId: "kept-person",
      creditsSpent: 1,
      pass: 1,
    };
    await redis.hset?.(HARVEST_ROWS_KEY, {
      "kept.example": JSON.stringify({ kind: "row", row }),
      "skipped.example": JSON.stringify({ kind: "claim", reason: "notBuyer" }),
      "empty.example": JSON.stringify({ kind: "claim", reason: "noPerson" }),
      "legacy.example": JSON.stringify({ kind: "claim" }),
    });
    const people: Record<string, Person | null> = {
      "skipped.example": { id: "skip", name: "Cam", title: "Culture Manager", email: "cam@skipped.example", domain: "skipped.example", org: "Skipped", employees: 40 },
      "legacy.example": { id: "leg", name: "Pat", title: "CEO", email: "pat@legacy.example", domain: "legacy.example", org: "Legacy", employees: 80 },
      "sales.example": { id: "sale", name: "Sal", title: "Sales Director", email: "sal@sales.example", domain: "sales.example", org: "Sales", employees: 40 },
      "empty.example": { id: "none", name: "Nobody", title: "CEO", email: "x@empty.example", domain: "empty.example", org: "Empty", employees: 40 },
      "kept.example": buyer("kept.example", "kept-person", "Kept"),
    };
    const companies = ["kept.example", "skipped.example", "empty.example", "legacy.example", "sales.example"].map((domain, index) =>
      org({ id: `b${index}`, name: domain, domain, state: "Ontario", country: "Canada", employees: 80 }),
    );
    const mock = apolloMock({ Canada: companies }, people);
    const clock = movingClock();
    const result = await runHarvestChunk({
      redis,
      fetchImpl: mock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      pass: 2,
      plan: {
        budget: 20,
        segments: [segment({ id: "ca-bcorp", key: "brief:ca-bcorp", budget: 20, keywords: ["b corp"], widenedTitles: true, employeeRanges: null })],
      },
    });
    const matched = mock.calls.filter((url) => url.includes("people/match")).map((url) => new URL(url).searchParams.get("id"));
    assert.deepEqual(matched.sort(), ["leg", "skip"]);
    assert.equal(mock.calls.some((url) => url.includes("empty.example") && url.includes("mixed_people")), false);
    assert.equal(mock.calls.some((url) => url.includes("kept.example") && url.includes("mixed_people")), false);
    const sales = JSON.parse(String(await redis.hget?.(HARVEST_ROWS_KEY, "sales.example"))) as { kind: string; reason?: string };
    assert.equal(sales.kind, "claim");
    assert.equal(sales.reason, "notBuyer");
    const kept = JSON.parse(String(await redis.hget?.(HARVEST_ROWS_KEY, "kept.example"))) as { row: HarvestRow };
    assert.equal(kept.row.apolloId, "kept-person");
    assert.equal(result.spent + result.remaining, 1800);

    const energyRedis = memoryRedis();
    await seedPass1(energyRedis, 576);
    const energyPeople: Record<string, Person | null> = {
      "culture.example": { id: "cul", name: "Cam", title: "Culture Manager", email: "cam@culture.example", domain: "culture.example", org: "Culture", employees: null },
      "chief.example": { id: "ceo", name: "Pat", title: "CEO", email: "pat@chief.example", domain: "chief.example", org: "Chief", employees: null },
    };
    const energyMock = apolloMock(
      {
        "Alberta, Canada": [
          org({ id: "c1", name: "Culture", domain: "culture.example", state: "Alberta", employees: 40 }),
          org({ id: "c2", name: "Chief", domain: "chief.example", state: "Alberta", employees: 80 }),
          org({ id: "c3", name: "Grindstone", domain: "grindstonepaving.com", state: "Alberta", employees: 80 }),
        ],
      },
      energyPeople,
    );
    await runHarvestChunk({
      redis: energyRedis,
      fetchImpl: energyMock.fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      pass: 2,
      plan: {
        budget: 10,
        segments: [
          segment({
            id: "energy-ab",
            key: "brief:energy-ab",
            budget: 10,
            keywords: [],
            industries: ["oil & energy"],
            steps: [{ locations: ["Alberta, Canada"], region: "Alberta" }],
          }),
        ],
      },
    });
    const energyMatches = energyMock.calls.filter((url) => url.includes("people/match")).map((url) => new URL(url).searchParams.get("id"));
    assert.deepEqual(energyMatches, ["ceo"]);
    assert.equal(energyMock.calls.some((url) => url.includes("grindstonepaving.com")), false);
  });

  test("a reveal saved before a 429 stays saved", async () => {
    const redis = memoryRedis();
    let peopleCalls = 0;
    const mock = apolloMock(
      { Canada: [org({ id: "1", name: "Alpha", domain: "a.example" }), org({ id: "2", name: "Beta", domain: "b.example" })] },
      { "a.example": buyer("a.example", "p1", "Alpha"), "b.example": buyer("b.example", "p2", "Beta") },
    );
    const fetchImpl: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_people")) {
        peopleCalls += 1;
        if (peopleCalls > 1) return new Response("{}", { status: 429, headers: { "retry-after": "60" } });
      }
      return mock.fetchImpl(url, init);
    };
    const result = await runHarvestChunk({
      redis,
      fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: () => Date.parse("2026-12-17T18:00:00Z"),
      sleep: async () => {},
      plan: { budget: 10, segments: [segment({ id: "ca-bcorp", key: "ca-bcorp", budget: 10, keywords: [] })] },
    });
    assert.equal(result.stopReason, "error");
    assert.equal(result.error, "http-429");
    const held = await redis.hget?.(HARVEST_ROWS_KEY, "a.example");
    assert.match(String(held), /"kind":"row"/);
  });

  test("the csv lists a domain once when the order repeats it", async () => {
    const redis = memoryRedis();
    const row: HarvestRow = {
      company: "Alpha",
      domain: "a.example",
      campaign: "ca-bcorp",
      region: "Alberta",
      headcount: "80",
      industry: "oil & energy",
      person: "Ada",
      title: "Head of People",
      email: "ada@a.example",
      emailStatus: "verified",
      revealDate: "2026-12-17",
      apolloId: "p1",
      creditsSpent: 1,
    };
    await redis.hset?.(HARVEST_ROWS_KEY, { "a.example": JSON.stringify({ kind: "row", row }) });
    await redis.rpush?.(HARVEST_ORDER_KEY, "a.example");
    await redis.rpush?.(HARVEST_ORDER_KEY, "a.example");
    const csv = await handleApolloHarvest(new Request("https://unearth.test/api/hunter/staff/apollo-harvest?format=csv", { headers: { authorization: `Bearer ${TOKEN}` } }), {
      redis,
      apiKey: "test-key",
      envBudget: "",
    });
    const lines = (await csv.text()).trim().split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[1] ?? "", /oil & energy/);
  });

  test("pass 2 is idempotent, leaves pass 1 spend, and sends explicit keywords", async () => {
    const redis = memoryRedis();
    await seedPass1(redis, 576);
    const calls: string[] = [];
    const fetchImpl: ApolloFetch = async (url) => {
      calls.push(url);
      if (url.includes("mixed_companies")) {
        return new Response(JSON.stringify({ organizations: [], pagination: { total_pages: 1, total_entries: 0 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(url);
    };
    const deps = { redis, apiKey: "test-key", envBudget: "", fetchImpl, now: new Date("2026-12-17T18:00:00Z"), sleep: async () => {} };
    const plain = await handleApolloHarvest(harvestPost({}), deps);
    assert.equal(plain.status, 200);
    const plainBody = (await plain.json()) as { spent: number; done: boolean; pass?: number };
    assert.equal(plainBody.spent, 576);
    assert.equal(plainBody.done, true);
    assert.equal(calls.length, 0);
    const first = await handleApolloHarvest(harvestPost({ pass: 2 }), deps);
    assert.equal(first.status, 200);
    const body = (await first.json()) as { spent: number; remaining: number; done: boolean; pass: number; priorSpent: number };
    assert.equal(body.pass, 2);
    assert.equal(body.priorSpent, 576);
    assert.equal(body.done, true);
    assert.equal(body.spent + body.remaining, 1800);
    assert.equal(calls.length, 7);
    const energy = calls.find((url) => url.includes("Alberta")) ?? "";
    assert.equal(energy.includes("q_organization_keyword_tags"), false);
    assert.equal(energy.includes("organization_num_employees_ranges"), true);
    const bcorp = calls.find((url) => decodeURIComponent(url).includes("b corp")) ?? "";
    assert.equal(bcorp.includes("organization_num_employees_ranges"), false);
    const again = await handleApolloHarvest(harvestPost({ pass: 2 }), deps);
    const second = (await again.json()) as { spent: number; remaining: number };
    assert.equal(calls.length, 7);
    assert.equal(second.spent, body.spent);
    assert.equal(second.spent + second.remaining, 1800);
    const pass1 = JSON.parse(String(await redis.get(HARVEST_STATE_KEY))) as { spent: number };
    assert.equal(pass1.spent, 576);
    assert.equal(await redis.get(HARVEST_PASS2_STATE_KEY) == null, false);
  });

  test("pass 2 without pass 1 does not call Apollo", async () => {
    let called = false;
    const missing = await handleApolloHarvest(harvestPost({ pass: 2 }), {
      redis: memoryRedis(),
      apiKey: "test-key",
      envBudget: "",
      fetchImpl: async () => {
        called = true;
        throw new Error("apollo was called");
      },
    });
    assert.equal(missing.status, 409);
    const body = (await missing.json()) as { error: string };
    assert.equal(body.error, "pass1-missing");
    assert.equal(called, false);
    const bad = await handleApolloHarvest(harvestPost({ pass: 3 }), { redis: memoryRedis(), apiKey: "test-key", envBudget: "" });
    assert.equal(bad.status, 400);
    const replay = await handleApolloHarvest(harvestPost({ pass: 2, replay: ["ca-bcorp"] }), { redis: memoryRedis(), apiKey: "test-key", envBudget: "" });
    assert.equal(replay.status, 400);
  });

  test("energy-ab resumes the next page after the other tranche, not page 1", async () => {
    const redis = memoryRedis();
    await seedPass1(redis, 576);
    const seen: string[] = [];
    const fetchImpl: ApolloFetch = async (url) => {
      const parsed = new URL(url);
      if (!url.includes("mixed_companies")) {
        return new Response(JSON.stringify({ people: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const page = parsed.searchParams.get("page") ?? "1";
      const location = parsed.searchParams.getAll("organization_locations[]").join("|");
      seen.push(`${location}#${page}`);
      if (location.includes("Alberta") && page === "1") {
        const organizations = Array.from({ length: 100 }, (_, index) => org({ id: `a${index}`, name: `A${index}`, domain: `a${index}.example`, state: "Alberta" }));
        return new Response(JSON.stringify({ organizations, pagination: { total_pages: 3, total_entries: 250 } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (location.includes("Alberta")) {
        return new Response(JSON.stringify({ organizations: [org({ id: "z", name: "Zed", domain: "z.example", state: "Alberta" })], pagination: { total_pages: 3, total_entries: 250 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ organizations: [], pagination: { total_pages: 1, total_entries: 0 } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const clock = movingClock();
    await runHarvestChunk({
      redis,
      fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      pass: 2,
      plan: {
        budget: 20,
        segments: [
          segment({
            id: "energy-ab",
            key: "brief:energy-ab",
            budget: 8,
            keywords: [],
            maxPages: 1,
            steps: [{ locations: ["Alberta, Canada"], region: "Alberta" }],
          }),
          segment({
            id: "tech-us",
            key: "brief:tech",
            budget: 1,
            keywords: [],
            acceptsRollover: false,
            share: "us",
            steps: [{ locations: ["California, United States"], region: "United States" }],
          }),
        ],
      },
    });
    assert.deepEqual(seen, ["Alberta, Canada#1", "California, United States#1", "Alberta, Canada#2"]);
  });

  test("energy-ab holds the unfinished page when its credits run out, then spends leftovers there", async () => {
    const redis = memoryRedis();
    await seedPass1(redis, 576);
    const people: Record<string, Person | null> = {
      "one.example": buyer("one.example", "p1", "One"),
      "two.example": buyer("two.example", "p2", "Two"),
      "three.example": buyer("three.example", "p3", "Three"),
    };
    const companies = ["one.example", "two.example", "three.example"].map((domain, index) =>
      org({ id: `e${index}`, name: domain, domain, state: "Alberta", employees: 80 }),
    );
    const seen: string[] = [];
    const mock = apolloMock({ "Alberta, Canada": companies }, people);
    const fetchImpl: ApolloFetch = async (url, init) => {
      if (url.includes("mixed_companies")) {
        const parsed = new URL(url);
        seen.push(`${parsed.searchParams.getAll("organization_locations[]").join("|")}#${parsed.searchParams.get("page") ?? "1"}`);
        if (!url.includes("Alberta")) {
          return new Response(JSON.stringify({ organizations: [], pagination: { total_pages: 1, total_entries: 0 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return mock.fetchImpl(url, init);
    };
    const clock = movingClock();
    const result = await runHarvestChunk({
      redis,
      fetchImpl,
      apiKey: "test-key",
      today: "2026-12-17",
      now: clock.now,
      sleep: clock.sleep,
      pass: 2,
      plan: {
        budget: 20,
        segments: [
          segment({
            id: "energy-ab",
            key: "brief:energy-ab",
            budget: 2,
            keywords: [],
            steps: [{ locations: ["Alberta, Canada"], region: "Alberta" }],
          }),
          segment({
            id: "tech-us",
            key: "brief:tech",
            budget: 3,
            keywords: [],
            acceptsRollover: false,
            share: "us",
            steps: [{ locations: ["California, United States"], region: "United States" }],
          }),
        ],
      },
    });
    assert.deepEqual(seen, ["Alberta, Canada#1", "California, United States#1"]);
    const matched = mock.calls.filter((url) => url.includes("people/match")).map((url) => new URL(url).searchParams.get("id"));
    assert.deepEqual(matched, ["p1", "p2", "p3"]);
    assert.equal(result.spent + result.remaining, 1800);
    assert.equal(result.segments.find((item) => item.id === "tech-us")?.rolledIn, 0);
    assert.ok((result.segments.find((item) => item.id === "energy-ab")?.rolledIn ?? 0) >= 2);
  });
});

function harvestPost(body: unknown) {
  return new Request("https://unearth.test/api/hunter/staff/apollo-harvest", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
