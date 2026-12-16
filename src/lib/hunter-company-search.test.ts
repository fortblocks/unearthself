import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { companySearchBody, searchApolloCompanies, type ApolloFetch } from "./apollo.ts";
import { useBuyerJudgeForTests } from "./buyer-judgment-server.ts";
import {
  acceptPage,
  ALBERTA_LOCATIONS,
  CAMPAIGN_SEGMENTS,
  campaignCompanySearchInput,
  FIT_SEARCH_KEYWORDS,
  freshCampaign,
  HUNTER_CAMPAIGN_KEY,
  hunterCompanyEmployeeRanges,
  REST_OF_CANADA_LOCATIONS,
  searchDraw,
  type CampaignQueue,
} from "./hunter-campaign.ts";
import { HUNTER_PEOPLE_EMPLOYEE_RANGES, hunterPeopleSearchEnabled } from "./hunter-config.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { emptyBook, LEADS_KEY, useRedisClientForTests } from "./leads-book.ts";
import { hunterUsesPeopleSearch, runHunterBatch, useApolloCampaignForTests, useMxLookupForTests, usePageNoteForTests } from "./leads-hunter.ts";
import { redisLockStore } from "./redis-fake.ts";

const HUNT_AT = new Date("2026-11-19T18:00:00.000Z");
const PAGES: Record<CampaignQueue, number> = { cities: 6, canada: 15, us: 8 };
const QUEUES: CampaignQueue[] = ["cities", "canada", "us"];
const TEST_KEY = "apollo-test-key";

function locationsFor(queue: CampaignQueue) {
  if (queue === "cities") return [...ALBERTA_LOCATIONS];
  if (queue === "us") return ["United States"];
  return [...REST_OF_CANADA_LOCATIONS];
}

function keptRow(segmentId: string, queue: CampaignQueue) {
  const domain = `${segmentId}-${queue}.example`;
  const country = queue === "us" ? "United States" : "Canada";
  const city = queue === "us" ? "Seattle" : queue === "cities" ? "Calgary" : "Vancouver";
  const state = queue === "us" ? "Washington" : queue === "cities" ? "Alberta" : "British Columbia";
  return {
    id: `org-${segmentId}-${queue}`,
    name: `${segmentId} ${queue}`,
    primary_domain: domain,
    website_url: `https://${domain}`,
    city,
    state,
    country,
    industry: "oil & energy",
    estimated_num_employees: 80,
    keywords: ["outdoor"],
  };
}

function thinRow() {
  return { name: "Flags Only Co", has_industry: true, has_employee_count: true };
}

function organizationFixture(segmentId: string, queue: CampaignQueue, page: number) {
  return {
    organizations: [keptRow(segmentId, queue), thinRow()],
    pagination: { total_entries: 2, total_pages: 40, page, per_page: 100 },
  };
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const lists = new Map<string, unknown[]>();
  return {
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, opts);
      return "OK";
    },
    async del(key: string) {
      values.delete(key);
      return 1;
    },
    async incr(key: string) {
      const next = Number(values.get(key) ?? 0) + 1;
      values.set(key, String(next));
      return next;
    },
    async decr(key: string) {
      const next = Number(values.get(key) ?? 0) - 1;
      values.set(key, String(next));
      return next;
    },
    async incrby(key: string, amount: number) {
      const next = Number(values.get(key) ?? 0) + amount;
      values.set(key, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
    },
    async lpush(key: string, value: unknown) {
      const list = lists.get(key) ?? [];
      list.unshift(value);
      lists.set(key, list);
      return list.length;
    },
    async ltrim() {
      return "OK";
    },
    async lrange(key: string, start: number, stop: number) {
      const list = lists.get(key) ?? [];
      return list.slice(start, stop + 1);
    },
  };
}

function holdEnv(names: string[]) {
  const previous: Record<string, string | undefined> = {};
  for (const name of names) previous[name] = process.env[name];
  return {
    restore() {
      for (const [key, value] of Object.entries(previous)) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

describe("company-first organization search", { concurrency: 1 }, () => {
  test("an unset people-search switch is company search", () => {
    const env = holdEnv(["HUNTER_PEOPLE_SEARCH"]);
    delete process.env.HUNTER_PEOPLE_SEARCH;
    useApolloCampaignForTests(null);
    try {
      assert.equal(hunterPeopleSearchEnabled(), false);
      assert.equal(hunterPeopleSearchEnabled(""), false);
      assert.equal(hunterPeopleSearchEnabled("company"), false);
      assert.equal(hunterPeopleSearchEnabled("people"), true);
      assert.equal(hunterUsesPeopleSearch(), false);
    } finally {
      useApolloCampaignForTests(null);
      env.restore();
    }
  });

  test("each pass sends its segment industries, locations, the 11-500 ranges, and the stored page", async () => {
    assert.deepEqual(hunterCompanyEmployeeRanges(null), [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);
    assert.deepEqual(hunterCompanyEmployeeRanges({ min: 21, max: 100 }), ["21,100"]);
    const kept: { segment: string; queue: CampaignQueue; domain: string; orgId: string; page: number }[] = [];
    for (const segment of CAMPAIGN_SEGMENTS) {
      for (const queue of QUEUES) {
        const input = campaignCompanySearchInput({
          queue,
          industries: segment.industries,
          employeeRange: null,
          page: PAGES[queue],
          perPage: 100,
        });
        const expected = companySearchBody(input);
        assert.deepEqual(expected.organization_industries, segment.industries);
        assert.deepEqual(expected.organization_locations, locationsFor(queue));
        assert.deepEqual(expected.organization_num_employees_ranges, [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);
        assert.deepEqual(expected.q_organization_keyword_tags, [...FIT_SEARCH_KEYWORDS]);
        assert.equal(expected.page, PAGES[queue]);
        assert.equal(expected.per_page, 100);
        assert.equal("person_locations" in expected, false);
        assert.equal("organization_not_locations" in expected, false);
        assert.equal((expected.organization_industries as string[]).includes(segment.industries[0] ?? ""), true);
        assert.equal((expected.q_organization_keyword_tags as string[]).includes(segment.industries[0] ?? ""), false);
        let sentBody: Record<string, unknown> | null = null;
        const fetchImpl: ApolloFetch = async (url, init) => {
          assert.equal(String(url).includes(TEST_KEY), false);
          assert.equal(String(url).includes("mixed_companies/search"), true);
          const params = new URL(String(url)).searchParams;
          assert.deepEqual(params.getAll("organization_industries[]"), [...segment.industries]);
          assert.deepEqual(params.getAll("organization_locations[]"), locationsFor(queue));
          assert.deepEqual(params.getAll("organization_num_employees_ranges[]"), [...HUNTER_PEOPLE_EMPLOYEE_RANGES]);
          assert.equal(params.get("page"), String(PAGES[queue]));
          assert.equal(params.has("person_locations[]"), false);
          sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return Response.json(organizationFixture(segment.id, queue, PAGES[queue]));
        };
        const searched = await searchApolloCompanies({
          ...input,
          apiKey: TEST_KEY,
          sleep: async () => {},
          fetchImpl,
        });
        assert.deepEqual(sentBody, expected);
        if ("failure" in searched) assert.fail(searched.failure);
        assert.equal(searched.credits, 1);
        assert.equal(searched.rawRows, 2);
        assert.equal(searched.keptRows, 1);
        assert.equal(searched.dropReasons?.missingOrgDomain, 1);
        assert.equal(searched.dropReasons?.missingOrgId, 1);
        assert.equal(searched.dropReasons?.missingName, 0);
        assert.equal(searched.organizations.length, 1);
        const org = searched.organizations[0];
        assert.ok(org);
        assert.equal(org.domain, `${segment.id}-${queue}.example`);
        assert.equal(org.id, `org-${segment.id}-${queue}`);
        const accepted = acceptPage(freshCampaign("2026-11-20", segment), queue, searched.organizations, "2026-11-20", searched.totalPages);
        assert.equal(accepted.added, 1);
        assert.equal(accepted.state.queued[0]?.domain, org.domain);
        assert.equal(accepted.state.queued[0]?.id, org.id);
        assert.equal(accepted.state.queued[0]?.organization.id, org.id);
        kept.push({ segment: segment.id, queue, domain: org.domain, orgId: org.id, page: PAGES[queue] });
      }
    }
    const dryRun = { mode: "mocked-organization-search", keptRows: kept.length, kept };
    console.info(JSON.stringify(dryRun));
    assert.equal(dryRun.keptRows, CAMPAIGN_SEGMENTS.length * QUEUES.length);
    assert.deepEqual(
      dryRun.kept.map((row) => row.domain),
      CAMPAIGN_SEGMENTS.flatMap((segment) => QUEUES.map((queue) => `${segment.id}-${queue}.example`)),
    );
    assert.equal(dryRun.kept.every((row) => row.orgId.startsWith("org-") && row.domain.endsWith(".example")), true);
  });

  test("a hunter run sends one organization search per pass and files the kept domains", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_PEOPLE_SEARCH", "HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE", "APOLLO_API_KEY", "HUNTER_CALLS_PER_RUN"]);
    delete process.env.HUNTER_PEOPLE_SEARCH;
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    delete process.env.HUNTER_CALLS_PER_RUN;
    process.env.APOLLO_API_KEY = TEST_KEY;
    useApolloCampaignForTests(null);
    useRedisClientForTests(redis);
    usePageNoteForTests(() => null);
    useMxLookupForTests(async () => []);
    useBuyerJudgeForTests(async () => ({
      ok: true,
      usage: { inputTokens: 0, outputTokens: 0, dollars: null },
      judgment: { buyer: false, confidence: "high", reason: "Not the buyer for this test.", model: "test" },
    }));
    const previousFetch = globalThis.fetch;
    const info: string[] = [];
    const originalInfo = console.info;
    console.info = (line?: unknown) => {
      info.push(String(line ?? ""));
    };
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      assert.equal(url.includes(TEST_KEY), false);
      if (url.includes("mixed_companies/search")) {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        const body = bodies[bodies.length - 1] as { organization_locations?: string[]; page?: number };
        const locations = body.organization_locations ?? [];
        const queue: CampaignQueue = locations.includes("United States")
          ? "us"
          : locations.some((place) => /alberta/i.test(place))
            ? "cities"
            : "canada";
        return Response.json(organizationFixture("energy", queue, body.page ?? 1));
      }
      if (url.includes("apollo.io")) return Response.json({ people: [], person: null });
      return new Response("", { status: 404 });
    };
    const segment = CAMPAIGN_SEGMENTS.find((item) => item.id === "energy");
    assert.ok(segment);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(
      HUNTER_CAMPAIGN_KEY,
      JSON.stringify({
        ...freshCampaign(today, segment),
        canadaSize: 1200,
        usSize: 3400,
        nextPage: { ...PAGES },
        drawCursor: 0,
      }),
    );
    try {
      assert.equal(hunterUsesPeopleSearch(), false);
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      if ("filed" in result) assert.equal(result.filed, 3);
      const draws = [0, 1, 2].map((cursor) => searchDraw(cursor));
      assert.equal(bodies.length, draws.length);
      for (let index = 0; index < draws.length; index += 1) {
        const draw = draws[index];
        assert.ok(draw);
        const expected = companySearchBody(
          campaignCompanySearchInput({
            queue: draw.queue,
            industries: segment.industries,
            employeeRange: null,
            page: PAGES[draw.queue],
            perPage: 100,
          }),
        );
        assert.deepEqual(bodies[index], expected);
        assert.deepEqual(expected.organization_industries, ["oil & energy"]);
        assert.equal("person_locations" in expected, false);
      }
      const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      const filed = (book?.companies ?? []).map((company) => ({
        domain: company.domain,
        orgId: company.apolloOrgId ?? "",
      }));
      const wanted = draws.map((draw) => ({
        domain: `energy-${draw.queue}.example`,
        orgId: `org-energy-${draw.queue}`,
      }));
      assert.deepEqual(filed.sort((a, b) => a.domain.localeCompare(b.domain)), wanted.sort((a, b) => a.domain.localeCompare(b.domain)));
      const pages = info.flatMap((line) => {
        try {
          const row = JSON.parse(line) as { hunter?: string; keptRows?: number; rawRows?: number; dropReasons?: { missingOrgDomain?: number; missingOrgId?: number }; firstRowKeys?: string[] };
          return row.hunter === "campaign-page" ? [row] : [];
        } catch {
          return [];
        }
      });
      assert.equal(pages.length, 3);
      for (const page of pages) {
        assert.equal(page.rawRows, 2);
        assert.equal(page.keptRows, 1);
        assert.equal(page.dropReasons?.missingOrgDomain, 1);
        assert.equal(page.dropReasons?.missingOrgId, 1);
        const text = JSON.stringify(page);
        assert.equal(text.includes(".example"), false);
        assert.equal(text.includes("Flags Only"), false);
        assert.equal(text.includes("org-energy"), false);
        assert.equal(page.firstRowKeys?.includes("primary_domain"), true);
        assert.equal(page.firstRowKeys?.includes("id"), true);
      }
      originalInfo(JSON.stringify({ mode: "mocked-hunter-run", kept: wanted }));
    } finally {
      console.info = originalInfo;
      globalThis.fetch = previousFetch;
      useRedisClientForTests(null);
      usePageNoteForTests(null);
      useMxLookupForTests(null);
      useBuyerJudgeForTests(null);
      useApolloCampaignForTests(null);
      env.restore();
    }
  });
});
