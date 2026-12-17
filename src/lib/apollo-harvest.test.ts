import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, test } from "node:test";
import { HUNTER_DNC_KEY, HUNTER_PEOPLE_EMPLOYEE_RANGES } from "./hunter-config.ts";
import { LEADS_KEY } from "./leads-desk.ts";
import type { ApolloFetch } from "./apollo.ts";
import {
  APOLLO_HARVEST_HARD_CAP,
  HARVEST_CSV_COLUMNS,
  HARVEST_STATE_KEY,
  chooseHarvestBuyer,
  defaultHarvestSegments,
  dncDomains,
  estimateHarvest,
  handleApolloHarvest,
  harvestPageIsLast,
  harvestSearchBody,
  parseHarvestBudget,
  renderHarvestCsv,
  resolveHarvestPlan,
  rollSegmentRemainder,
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
      const hash = hashes.get(key) ?? new Map<string, string>();
      hashes.set(key, hash);
      if (typeof field === "string") hash.set(field, value ?? "");
      else for (const [name, item] of Object.entries(field)) hash.set(name, item);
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

function org(input: { id: string; name: string; domain: string; country?: string; state?: string; employees?: number }) {
  const state = input.state ?? "British Columbia";
  return {
    id: input.id,
    name: input.name,
    primary_domain: input.domain,
    country: input.country ?? "Canada",
    state,
    organization_state: state,
    estimated_num_employees: input.employees ?? 80,
  };
}

type Person = { id: string; name: string; title: string; email: string; domain: string; org: string; employees?: number };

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
        ? [{ id: person.id, name: person.name, title: person.title, has_email: true, organization: { id: "org", name: person.org, primary_domain: person.domain, estimated_num_employees: person.employees ?? 80 } }]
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
    assert.match(lines[1] ?? "", /^"Alpha, Inc",a\.example,ca-bcorp,Alberta,80,Ada North,Head of People,ada@a\.example,verified,2026-12-17,person-1,1$/);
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
    await redis.hset?.(HUNTER_DNC_KEY, "dnc.example|", JSON.stringify({ domain: "dnc.example", email: "", reason: "dont-contact", addedOn: "2026-12-01", until: "never" }));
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
});
