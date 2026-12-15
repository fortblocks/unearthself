import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { APOLLO_QUEUE_EMPTY, buyerTitlesAtCompany, enrichHunterContacts, type ApolloOrganization } from "./apollo.ts";
import { useBuyerJudgeForTests } from "./buyer-judgment-server.ts";
import { acceptPage, ALBERTA_LOCATIONS, CAMPAIGN_PAGES_PER_REGION, freshCampaign, HUNTER_CAMPAIGN_KEY, REST_OF_CANADA_LOCATIONS, searchDraw, type CampaignState } from "./hunter-campaign.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { formatFunnelDrops } from "./hunter-drops.ts";
import { logHunterRunLine, type HunterRunStages } from "./hunter-runs.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { emptyBook, LEADS_KEY, parseBook, useRedisClientForTests } from "./leads-book.ts";
import {
  fileHunterCards,
  runHunterBatch,
  useApolloCampaignForTests,
  useMxLookupForTests,
  usePageNoteForTests,
  verifyHunterDrafts,
  type HunterCard,
  type HunterDraft,
} from "./leads-hunter.ts";
import { redisLockStore } from "./redis-fake.ts";

const HUNT_AT = new Date("2026-11-19T18:00:00.000Z");
const TODAY = "2026-11-19";

function cursorFor(queue: "cities" | "canada" | "us") {
  for (let cursor = 0; cursor < 48; cursor += 1) {
    if (searchDraw(cursor).queue === queue) return cursor;
  }
  throw new Error(`no ${queue} draw`);
}

function cursorCanadaThenUs() {
  for (let cursor = 0; cursor < 48; cursor += 1) {
    if (searchDraw(cursor).queue === "canada" && searchDraw(cursor + 1).queue === "us") return cursor;
  }
  throw new Error("no rest-of-Canada draw followed by the United States");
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

function company(over: Partial<Company> = {}): Company {
  return {
    id: "C-014",
    org: "Northwind",
    domain: "northwind.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example",
    why: "Already on the desk.",
    buyerName: "",
    buyerTitle: "",
    email: "",
    emailSource: "",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    review: "unreviewed",
    ...over,
  } as Company;
}

function apolloDraft(over: Partial<HunterDraft> = {}): HunterDraft {
  return {
    domain: "northwind.example",
    org: "Northwind",
    place: "Calgary, Alberta, Canada",
    industry: "information technology & services",
    sizeBand: "18",
    sourceUrl: "https://northwind.example",
    signals: [],
    profileSignals: [],
    buyer: { name: "", title: "", email: "", emailSource: "" },
    apolloBacked: true,
    method: "apollo-campaign",
    ...over,
  };
}

function verifiedCard(over: Partial<HunterDraft> = {}): HunterCard {
  const [card] = verifyHunterDrafts([apolloDraft(over)], {}, { regionId: "canada", today: TODAY });
  assert.ok(card);
  return card;
}

function org(over: Partial<ApolloOrganization> = {}): ApolloOrganization {
  return {
    id: "org-1",
    name: "Northwind",
    domain: "northwind.example",
    website: "https://northwind.example",
    place: "Calgary, Alberta, Canada",
    country: "Canada",
    state: "",
    orgCountry: "",
    industry: "information technology & services",
    employees: 18,
    revenue: null,
    latestFundingOn: "",
    latestFundingAmount: null,
    headcountGrowth: null,
    jobCount: null,
    jobTitles: [],
    keywords: ["outdoor"],
    technologies: [],
    ...over,
  };
}

type RunLog = {
  calls: number;
  outcome: string;
  alarms: string[];
  apollo?: { note?: string; failed?: boolean; failures?: Record<string, number> };
  stages?: HunterRunStages;
};

function hunterRuns(lines: string[]) {
  return lines.flatMap((line) => {
    try {
      const row = JSON.parse(line) as { hunterRun?: RunLog };
      return row.hunterRun ? [row.hunterRun] : [];
    } catch {
      return [];
    }
  });
}

function dropTotal(drops: Record<string, number | undefined> | undefined) {
  return Object.values(drops ?? {}).reduce((sum: number, count) => sum + (count ?? 0), 0);
}

function requeueLines(lines: string[]) {
  return lines.flatMap((line) => {
    try {
      const row = JSON.parse(line) as { hunter?: string; count?: number };
      return row.hunter === "requeued" ? [row] : [];
    } catch {
      return [];
    }
  });
}

function filingLines(lines: string[]) {
  return lines.flatMap((line) => {
    try {
      const row = JSON.parse(line) as { hunter?: string; reason?: string; matchedId?: string; changed?: boolean; domain?: string; id?: string };
      return row.hunter === "filing" ? [row] : [];
    } catch {
      return [];
    }
  });
}

function captureConsoles() {
  const logged: string[] = [];
  const warned: string[] = [];
  const erred: string[] = [];
  const info: string[] = [];
  const original = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = (line?: unknown) => {
    logged.push(String(line ?? ""));
  };
  console.warn = (line?: unknown) => {
    warned.push(String(line ?? ""));
  };
  console.error = (line?: unknown) => {
    erred.push(String(line ?? ""));
  };
  console.info = (line?: unknown) => {
    info.push(String(line ?? ""));
  };
  return {
    logged,
    warned,
    erred,
    info,
    restore() {
      console.log = original.log;
      console.warn = original.warn;
      console.error = original.error;
      console.info = original.info;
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

function installRun(redis: ReturnType<typeof memoryRedis>) {
  useRedisClientForTests(redis);
  usePageNoteForTests(() => null);
  useMxLookupForTests(async () => []);
  useBuyerJudgeForTests(async () => {
    throw new Error("buyer judgment should not run");
  });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("apollo.io")) return new Response("no", { status: 400 });
    if (url.includes("api.x.ai")) return new Response("not-a-real-key-marker", { status: 401 });
    return new Response("missing", { status: 404 });
  };
  return previousFetch;
}

function restoreRun(previousFetch: typeof fetch, env: { restore: () => void }) {
  globalThis.fetch = previousFetch;
  useRedisClientForTests(null);
  usePageNoteForTests(null);
  useMxLookupForTests(null);
  useBuyerJudgeForTests(null);
  useApolloCampaignForTests(null);
  env.restore();
}

function runLine(over: Parameters<typeof logHunterRunLine>[0]) {
  logHunterRunLine(over);
}

describe("hunter filing visibility", { concurrency: 1 }, () => {
  test("an empty domain is a named drop", () => {
    const consoles = captureConsoles();
    try {
      const filed = fileHunterCards([], [{ ...verifiedCard(), domain: "https://" }], { today: TODAY });
      assert.equal(filed.filed, 0);
      assert.equal(filed.drops["empty-domain"], 1);
      const lines = filingLines(consoles.info);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.reason, "empty-domain");
      assert.equal(lines.some((line) => JSON.stringify(line).includes("@")), false);
    } finally {
      consoles.restore();
    }
  });

  test("a verified candidate already on the book names the drop, the matched row, and whether a field changed", () => {
    const consoles = captureConsoles();
    try {
      const card = verifiedCard();
      const filed = fileHunterCards([company({ id: "C-014", domain: card.domain })], [card], { today: TODAY });
      assert.equal(filed.filed, 0);
      assert.equal(filed.updated, 1);
      assert.equal(filed.drops["merged-existing"], 1);
      assert.equal(filed.filed + dropTotal(filed.drops), 1);
      const lines = filingLines(consoles.info);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.reason, "merged-existing");
      assert.equal(formatFunnelDrops({ drops: filed.drops }), "Merged: 1 same-batch duplicate merged into an existing row");
      assert.equal(lines[0]?.matchedId, "C-014");
      assert.equal(lines[0]?.id, "C-014");
      assert.equal(typeof lines[0]?.changed, "boolean");
      assert.equal(lines[0]?.changed, true);
      assert.equal(lines.some((line) => JSON.stringify(line).includes("@")), false);
    } finally {
      consoles.restore();
    }
  });

  test("a new verified candidate still files and does not record a drop", () => {
    const consoles = captureConsoles();
    try {
      const filed = fileHunterCards([], [verifiedCard()], { today: TODAY });
      assert.equal(filed.filed, 1);
      assert.equal(Object.keys(filed.drops).length, 0);
      const lines = filingLines(consoles.info);
      assert.equal(lines.some((line) => line.reason === "filed"), true);
      assert.equal(lines.some((line) => JSON.stringify(line).includes("@")), false);
    } finally {
      consoles.restore();
    }
  });

  test("a large id above the safe integer range files a distinct card", () => {
    const consoles = captureConsoles();
    try {
      const existing = company({ id: "C-10000000000000000", domain: "other.example", org: "Other", status: "watch" });
      const filed = fileHunterCards([existing], [verifiedCard()], { today: TODAY });
      assert.equal(filed.drops["id-collision"], undefined);
      assert.equal(filed.collisionDomains.length, 0);
      assert.equal(filed.filed, 1);
      const kept = filed.companies.find((row) => row.domain === "other.example");
      const created = filed.companies.find((row) => row.domain === "northwind.example");
      assert.equal(kept?.id, "C-10000000000000000");
      assert.equal(kept?.status, "watch");
      assert.equal(created?.id, "C-10000000000000001");
      const lines = filingLines(consoles.info);
      assert.equal(lines.some((line) => line.reason === "id-collision"), false);
      assert.equal(lines.some((line) => line.reason === "filed" && line.id === "C-10000000000000001"), true);
      assert.equal(lines.some((line) => JSON.stringify(line).includes("@")), false);
    } finally {
      consoles.restore();
    }
  });

  test("an empty Apollo people queue is a note and does not fail", async () => {
    let called = false;
    const empty = await enrichHunterContacts({
      companies: [],
      domains: [],
      today: TODAY,
      revealsUsed: 0,
      cap: 48,
      apiKey: "test-only",
      limit: 8,
      fetchImpl: async () => {
        called = true;
        return new Response("no", { status: 500 });
      },
    });
    assert.equal(called, false);
    assert.equal(empty.note, APOLLO_QUEUE_EMPTY);
    assert.equal(empty.failed, false);

    const checked = await enrichHunterContacts({
      companies: [company({ apolloCheckedOn: TODAY })],
      domains: ["northwind.example"],
      today: TODAY,
      revealsUsed: 0,
      cap: 48,
      apiKey: "test-only",
      limit: 8,
      fetchImpl: async () => {
        called = true;
        return new Response("no", { status: 500 });
      },
    });
    assert.equal(called, false);
    assert.equal(checked.note, APOLLO_QUEUE_EMPTY);
    assert.equal(checked.failed, false);
  });

  test("a buyer-title lookup records a failed call and a non-OK response", async () => {
    const thrown = await buyerTitlesAtCompany({
      domain: "northwind.example",
      org: "Northwind",
      apiKey: "test-only",
      maxRetries: 0,
      sleep: async () => {},
      fetchImpl: async () => {
        throw new Error("socket down");
      },
    });
    assert.deepEqual(thrown.titles, []);
    assert.equal(thrown.failure.length > 0, true);
    assert.equal(thrown.failure.includes("test-only"), false);

    const http = await buyerTitlesAtCompany({
      domain: "northwind.example",
      org: "Northwind",
      apiKey: "test-only",
      maxRetries: 0,
      sleep: async () => {},
      fetchImpl: async () => new Response("no", { status: 400 }),
    });
    assert.deepEqual(http.titles, []);
    assert.equal(http.failure, "Apollo HTTP 400");
  });

  test("a failed Apollo note is an error, a quiet note is a warning, and a skip stays a log", () => {
    const consoles = captureConsoles();
    const base = {
      runId: "run-1",
      run: "always-on" as const,
      startedAt: HUNT_AT.toISOString(),
      endedAt: HUNT_AT.toISOString(),
      passes: 0,
      calls: 0,
      funnel: null,
      cardsFiled: 0,
      spendActual: 0,
      spendEstimated: 0,
      alarms: [] as string[],
    };
    try {
      runLine({
        ...base,
        outcome: "fired",
        apollo: { searches: 0, reveals: 0, verifiedEmails: 0, contactReady: 0, failures: { "no-key": 1 }, note: "no Apollo key", failed: true },
        stages: { passes: [], reachedVerification: false, why: "queue is empty: no Apollo key" },
      });
      runLine({
        ...base,
        outcome: "fired",
        apollo: { searches: 0, reveals: 0, verifiedEmails: 0, contactReady: 0, failures: {}, note: APOLLO_QUEUE_EMPTY, failed: false },
        stages: { passes: [], reachedVerification: true, why: "" },
      });
      runLine({
        ...base,
        outcome: "fired",
        stages: { passes: [], reachedVerification: false, why: "queue is empty" },
      });
      runLine({
        ...base,
        outcome: "skipped-target-met",
        stages: { passes: [], reachedVerification: false, why: "cap or stop: daily contact-ready cap" },
      });
      const errors = hunterRuns(consoles.erred);
      const warnings = hunterRuns(consoles.warned);
      const logs = hunterRuns(consoles.logged);
      assert.equal(errors.length, 2);
      assert.equal(errors.some((line) => line.apollo?.failed === true && line.apollo.note === "no Apollo key"), true);
      assert.equal(errors.some((line) => line.stages?.reachedVerification === false && line.stages.why === "queue is empty"), true);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.apollo?.failed, false);
      assert.equal(warnings[0]?.apollo?.note, APOLLO_QUEUE_EMPTY);
      assert.equal(logs.length, 1);
      assert.equal(logs[0]?.outcome, "skipped-target-met");
      assert.equal(logs[0]?.stages?.why, "cap or stop: daily contact-ready cap");
    } finally {
      consoles.restore();
    }
  });

  test("a campaign run with zero model calls still records verification", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    const accepted = acceptPage(freshCampaign(today), "cities", [org()], today, 2);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(
      HUNTER_CAMPAIGN_KEY,
      JSON.stringify({
        ...accepted.state,
        drawCursor: 0,
        canadaSize: 12,
        usSize: 40,
        exhausted: { cities: true, canada: true, us: true },
      }),
    );
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("company search should not run");
      },
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      const runs = [...hunterRuns(consoles.logged), ...hunterRuns(consoles.warned), ...hunterRuns(consoles.erred)];
      assert.equal(runs.length, 1);
      const line = runs[0];
      assert.ok(line);
      assert.equal(line.calls, 0);
      assert.equal(line.stages?.reachedVerification, true);
      const pass = line.stages?.passes.find((item) => item.verifyInput > 0);
      assert.ok(pass);
      assert.equal(pass.source, "campaign-queue");
      assert.equal(pass.drawn > 0, true);
      assert.equal(pass.verified > 0, true);
      assert.equal(pass.modelCalls, 0);
      assert.equal(pass.fileInput > 0, true);
      assert.equal(pass.filed > 0, true);
      assert.equal(pass.why.includes("no model call"), false);
      assert.equal(requeueLines(consoles.info).length, 1);
      assert.equal(typeof requeueLines(consoles.info)[0]?.count, "number");
      assert.equal(consoles.info.some((item) => item.includes("@")), false);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a run that never reaches verification is not a quiet log", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(
      HUNTER_CAMPAIGN_KEY,
      JSON.stringify({
        ...freshCampaign(today),
        canadaSize: 12,
        usSize: 40,
        exhausted: { cities: true, canada: true, us: true },
      }),
    );
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("company search should not run");
      },
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      assert.equal(hunterRuns(consoles.logged).length, 0);
      const runs = hunterRuns(consoles.erred);
      assert.equal(runs.length, 1);
      const line = runs[0];
      assert.ok(line);
      assert.equal(line.stages?.reachedVerification, false);
      assert.equal(line.stages?.why, "queue is empty");
      assert.equal((line.stages?.passes.length ?? 0) > 0, true);
      assert.equal(line.stages?.passes.every((pass) => pass.drawn === 0 && pass.verifyInput === 0 && pass.why === "queue is empty"), true);
      assert.equal(requeueLines(consoles.info).length, 1);
      assert.equal(requeueLines(consoles.info)[0]?.count, 0);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a failed region size lookup is on the run line and alarms", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(freshCampaign(today)));
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => ({ failure: "Apollo HTTP 503" }),
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      assert.equal(hunterRuns(consoles.logged).length, 0);
      const line = hunterRuns(consoles.erred)[0];
      assert.ok(line);
      assert.equal(line.apollo?.failed, true);
      assert.match(line.apollo?.note ?? "", /Apollo region size lookup failed/);
      assert.equal((line.apollo?.failures?.["http-503"] ?? 0) >= 1, true);
      assert.equal(line.alarms.includes("Apollo request failed."), true);
      assert.equal(line.stages?.reachedVerification, false);
      assert.equal(line.stages?.why, "Apollo request failed: http-503");
      assert.equal((line.apollo?.note ?? "").includes("HTTP 503"), true);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a failed model call logs the error class and not the response body", async () => {
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE", "XAI_API_KEY"]);
    delete process.env.HUNTER_KILL_SWITCH;
    process.env.HUNTER_COMPANY_SOURCE = "xai";
    process.env.XAI_API_KEY = "xai-test-key";
    const previousFetch = installRun(redis);
    await redis.set(LEADS_KEY, emptyBook());
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, false);
      assert.equal(hunterRuns(consoles.logged).length, 0);
      const line = hunterRuns(consoles.erred)[0];
      assert.ok(line);
      assert.equal(line.stages?.reachedVerification, false);
      const pass = line.stages?.passes.find((item) => item.why.startsWith("model call failed"));
      assert.ok(pass);
      assert.equal(pass.source, "xai");
      assert.equal(pass.modelCalls, 1);
      assert.equal(pass.why, "model call failed: http-401");
      assert.equal(JSON.stringify(line).includes("not-a-real-key-marker"), false);
      assert.equal(JSON.stringify(line).includes("xai-test-key"), false);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a filing log that throws still files the card", () => {
    const original = console.info;
    console.info = () => {
      throw new Error("log down");
    };
    try {
      const filed = fileHunterCards([], [verifiedCard()], { today: TODAY });
      assert.equal(filed.filed, 1);
      assert.equal(filed.companies.some((row) => row.domain === "northwind.example"), true);
    } finally {
      console.info = original;
    }
  });

  test("a throwing console on the buyer-judgment logs still finishes filing", () => {
    const original = console.info;
    console.info = () => {
      throw new Error("log down");
    };
    try {
      const filed = fileHunterCards([], [
        {
          ...verifiedCard(),
          domain: "judge.example",
          buyerName: "Ada North",
          buyerTitle: "Head of People",
        },
        {
          ...verifiedCard(),
          domain: "sales.example",
          buyerName: "Ada North",
          buyerTitle: "Head of People",
          buyerJudgment: { buyer: false, confidence: "high", reason: "The role is sales.", model: "test" },
        },
        {
          ...verifiedCard(),
          domain: "buyer.example",
          buyerName: "Ada North",
          buyerTitle: "Head of People",
          buyerJudgment: { buyer: true, confidence: "high", reason: "Owns the people budget.", model: "test" },
        },
      ], { today: TODAY });
      assert.equal(filed.drops.judgmentUnavailable, 1);
      assert.equal(filed.drops.notBuyerJudged, 1);
      assert.equal(filed.filed, 1);
      assert.equal(filed.filed + dropTotal(filed.drops), 3);
      assert.equal(filed.companies.some((row) => row.domain === "buyer.example"), true);
    } finally {
      console.info = original;
    }
  });

  test("an Apollo response body with an email and a phone number stays out of the console", async () => {
    const email = "ada@secret.example";
    const phone = "+1-403-555-0199";
    const body = JSON.stringify({ email, phone, person: { email, phone } });
    const consoles = captureConsoles();
    try {
      const result = await enrichHunterContacts({
        companies: [company({ buyerName: "", email: "", apolloCheckedOn: "" })],
        domains: ["northwind.example"],
        today: TODAY,
        revealsUsed: 0,
        cap: 48,
        apiKey: "test-only",
        limit: 1,
        maxRetries: 0,
        sleep: async () => {},
        fetchImpl: async () => new Response(body, { status: 400 }),
      });
      assert.equal(result.failed, true);
      assert.equal(result.note.includes(email), true);
      logHunterRunLine({
        runId: "run-body",
        run: "always-on",
        startedAt: HUNT_AT.toISOString(),
        endedAt: HUNT_AT.toISOString(),
        passes: 1,
        calls: 0,
        funnel: null,
        cardsFiled: 0,
        spendActual: 0,
        spendEstimated: 0,
        alarms: ["Apollo request failed."],
        outcome: "fired",
        apollo: {
          searches: result.searches,
          reveals: result.reveals,
          verifiedEmails: result.verifiedEmails,
          contactReady: 0,
          failures: result.failures,
          note: result.note,
          failed: result.failed,
        },
        stages: { passes: [], reachedVerification: true, why: "" },
      });
      const spoken = [...consoles.logged, ...consoles.warned, ...consoles.erred, ...consoles.info].join("\n");
      assert.equal(spoken.includes(email), false);
      assert.equal(spoken.includes(phone), false);
      const line = hunterRuns(consoles.erred)[0];
      assert.equal(line?.apollo?.note, "Apollo request failed: HTTP 400");
      assert.equal(line?.apollo?.failures?.["http-400"], 1);
      assert.equal(line?.outcome, "fired");
    } finally {
      consoles.restore();
    }
  });

  test("apollo.failed and outcome error each send the run line to the error log", () => {
    const consoles = captureConsoles();
    const base = {
      runId: "run-level",
      run: "always-on" as const,
      startedAt: HUNT_AT.toISOString(),
      endedAt: HUNT_AT.toISOString(),
      passes: 1,
      calls: 0,
      funnel: null,
      cardsFiled: 0,
      spendActual: 0,
      spendEstimated: 0,
      alarms: [] as string[],
      stages: { passes: [], reachedVerification: true, why: "" },
    };
    try {
      logHunterRunLine({
        ...base,
        outcome: "fired",
        apollo: { searches: 0, reveals: 0, verifiedEmails: 0, contactReady: 0, failures: { "http-400": 1 }, note: "ignored body ada@secret.example", failed: true },
      });
      logHunterRunLine({
        ...base,
        runId: "run-error",
        outcome: "error",
        apollo: { searches: 0, reveals: 0, verifiedEmails: 0, contactReady: 0, failures: {}, note: "", failed: false },
      });
      logHunterRunLine({ ...base, runId: "run-quiet", outcome: "fired" });
      assert.equal(hunterRuns(consoles.erred).some((line) => line.outcome === "fired" && line.apollo?.failed === true), true);
      assert.equal(hunterRuns(consoles.erred).some((line) => line.outcome === "error" && line.apollo?.failed === false), true);
      assert.equal(hunterRuns(consoles.logged).some((line) => line.outcome === "fired"), true);
      assert.equal([...consoles.logged, ...consoles.warned, ...consoles.erred].join("\n").includes("ada@secret.example"), false);
      assert.equal(hunterRuns(consoles.erred).find((line) => line.apollo?.failed)?.apollo?.note, "Apollo request failed: HTTP 400");
    } finally {
      consoles.restore();
    }
  });

  test("a thrown console on the run line does not escape", () => {
    const original = console.error;
    console.error = () => {
      throw new Error("error log down");
    };
    try {
      logHunterRunLine({
        runId: "run-throw",
        run: "always-on",
        startedAt: HUNT_AT.toISOString(),
        endedAt: HUNT_AT.toISOString(),
        passes: 0,
        calls: 0,
        funnel: null,
        cardsFiled: 0,
        spendActual: 0,
        spendEstimated: 0,
        alarms: ["Hunter run crashed."],
        outcome: "error",
        stages: { passes: [], reachedVerification: false, why: "verification was skipped" },
      });
    } finally {
      console.error = original;
    }
  });

  test("the older filing drops each log their reason", () => {
    const consoles = captureConsoles();
    try {
      const floor = fileHunterCards([], [{
        ...verifiedCard(),
        domain: "weak.example",
        apolloBacked: false,
        profileHits: [],
        hunterScore: 0,
        place: "",
        industry: "other",
        sizeBand: "unknown",
      }], { today: TODAY });
      assert.equal(floor.drops["below-quality-floor"], 1);
      assert.equal(floor.filed + dropTotal(floor.drops), 1);

      const blocked = fileHunterCards([], [verifiedCard()], {
        today: TODAY,
        dnc: [{ domain: "northwind.example", email: "", reason: "dont-contact", addedOn: TODAY, until: "never" }],
      });
      assert.equal(blocked.drops["do-not-contact"], 1);

      const duplicate = fileHunterCards(
        [company({ domain: "other.example", email: "ada@other.example" })],
        [{ ...verifiedCard(), domain: "fresh.example", email: "ada@other.example", buyerName: "", buyerTitle: "" }],
        { today: TODAY },
      );
      assert.equal(duplicate.drops.duplicate, 1);
      assert.equal(filingLines(consoles.info).some((line) => JSON.stringify(line).includes("ada@other.example")), false);

      const unavailable = fileHunterCards([], [{
        ...verifiedCard(),
        domain: "judge.example",
        buyerName: "Ada North",
        buyerTitle: "Head of People",
      }], { today: TODAY });
      assert.equal(unavailable.drops.judgmentUnavailable, 1);

      const rejected = fileHunterCards([], [{
        ...verifiedCard(),
        domain: "sales.example",
        buyerName: "Ada North",
        buyerTitle: "Head of People",
        buyerJudgment: { buyer: false, confidence: "high", reason: "The role is sales.", model: "test" },
      }], { today: TODAY });
      assert.equal(rejected.drops.notBuyerJudged, 1);

      const reasons = filingLines(consoles.info).map((line) => line.reason);
      for (const reason of ["below-quality-floor", "do-not-contact", "duplicate", "judgmentUnavailable", "notBuyerJudged"]) {
        assert.equal(reasons.includes(reason), true, reason);
      }
    } finally {
      consoles.restore();
    }
  });

  test("a pass that verifies and files nothing names the missing model call and the drop", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    const accepted = acceptPage(freshCampaign(today), "cities", [org()], today, 2);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(HUNTER_DNC_KEY, [{ domain: "northwind.example", email: "", reason: "dont-contact", addedOn: today, until: "never" }]);
    await redis.set(
      HUNTER_CAMPAIGN_KEY,
      JSON.stringify({
        ...accepted.state,
        drawCursor: 0,
        canadaSize: 12,
        usSize: 40,
        exhausted: { cities: true, canada: true, us: true },
      }),
    );
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("company search should not run");
      },
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      const line = [...hunterRuns(consoles.logged), ...hunterRuns(consoles.warned), ...hunterRuns(consoles.erred)][0];
      assert.ok(line);
      const held = line.stages?.passes.find((pass) => pass.verifyInput > 0);
      assert.ok(held);
      assert.equal(held.modelCalls, 0);
      assert.equal(held.fileInput > 0, true);
      assert.equal(held.filed, 0);
      assert.equal(held.drops["do-not-contact"], 1);
      assert.equal(held.why, "no model call: no buyer name or title");
      const later = line.stages?.passes.find((pass) => pass.pass !== held.pass && pass.drawn === 0);
      assert.ok(later);
      assert.equal(later.drops["do-not-contact"], undefined);
      assert.equal(line.alarms.includes("Verified cards were not filed."), true);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a company search failure alarms on its own", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(
      HUNTER_CAMPAIGN_KEY,
      JSON.stringify({ ...freshCampaign(today), canadaSize: 12, usSize: 40 }),
    );
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => ({ failure: "Apollo HTTP 503" }),
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      const line = hunterRuns(consoles.erred)[0];
      assert.ok(line);
      assert.equal(line.apollo?.failed, true);
      assert.equal((line.apollo?.note ?? "").includes("Apollo company search failed"), true);
      assert.equal((line.apollo?.note ?? "").includes("Apollo region size lookup failed"), false);
      assert.equal(line.alarms.includes("Apollo request failed."), true);
      assert.equal(line.stages?.why, "Apollo request failed: http-503");
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a buyer title lookup failure alarms and does not log the response body", async () => {
    const email = "bea@secret.example";
    const phone = "+1-780-555-0148";
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("apollo.io")) return new Response(JSON.stringify({ email, phone }), { status: 400 });
      return new Response("missing", { status: 404 });
    };
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(freshCampaign(today)));
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        if (input.perPage === 1) return { organizations: [], totalEntries: 12, totalPages: 1, credits: 1 as const };
        return { organizations: [org()], totalEntries: 1, totalPages: 1, credits: 1 as const };
      },
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      const line = [...hunterRuns(consoles.logged), ...hunterRuns(consoles.warned), ...hunterRuns(consoles.erred)][0];
      assert.ok(line);
      assert.equal(line.apollo?.failed, true);
      assert.equal((line.apollo?.note ?? "").includes("Apollo buyer title lookup failed"), true);
      assert.equal(line.alarms.includes("Apollo request failed."), true);
      const spoken = [...consoles.logged, ...consoles.warned, ...consoles.erred, ...consoles.info].join("\n");
      assert.equal(spoken.includes(email), false);
      assert.equal(spoken.includes(phone), false);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a crash line carries the stages gathered before the throw", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    const previousFetch = installRun(redis);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify({ ...freshCampaign(today), canadaSize: 12, usSize: 40 }));
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("campaign blew up");
      },
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, false);
      const line = hunterRuns(consoles.erred)[0];
      assert.ok(line);
      assert.equal(line.outcome, "error");
      assert.equal(line.alarms.includes("Hunter run crashed."), true);
      assert.ok(line.stages);
      assert.equal(Array.isArray(line.stages.passes), true);
      assert.equal(typeof line.stages.reachedVerification, "boolean");
      assert.equal(line.stages.why.length > 0, true);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("a run logs one requeue count for rows sent back to the queue", async () => {
    const today = edmontonToday(HUNT_AT);
    const redis = memoryRedis();
    const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE", "HUNTER_CALLS_PER_RUN"]);
    delete process.env.HUNTER_KILL_SWITCH;
    delete process.env.HUNTER_COMPANY_SOURCE;
    delete process.env.HUNTER_CALLS_PER_RUN;
    const previousFetch = installRun(redis);
    const accepted = acceptPage(freshCampaign(today), "cities", [org({ id: "blank-org", domain: "blank.example", name: "Blank Co" })], today, 2);
    const queued = accepted.state.queued.map((row) =>
      row.id === "blank-org" ? { ...row, domain: "", organization: { ...row.organization, domain: "" } } : row,
    );
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set(
      HUNTER_CAMPAIGN_KEY,
      JSON.stringify({
        ...accepted.state,
        queued,
        drawCursor: 0,
        canadaSize: 12,
        usSize: 40,
        exhausted: { cities: true, canada: true, us: true },
      }),
    );
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("company search should not run");
      },
    });
    const consoles = captureConsoles();
    try {
      const result = await runHunterBatch(HUNT_AT);
      assert.equal(result.ok, true);
      const lines = requeueLines(consoles.info);
      assert.equal(lines.length, 1);
      // Alberta, then the United States (no fall-through), then rest of Canada falling through to the same row.
      assert.equal(lines[0]?.count, 2);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });

  test("an empty cities pass draws Canada-wide and the cards stay region Canada", async () => {
    const today = edmontonToday(HUNT_AT);
    const wide = org({ id: "wide-1", name: "Wide Co", domain: "wide.example", website: "https://wide.example" });
    const south = org({ id: "south-1", name: "South Co", domain: "south.example", website: "https://south.example", place: "Seattle, WA", country: "United States" });
    const seeded = acceptPage(acceptPage(freshCampaign(today), "canada", [wide], today, 4).state, "us", [south], today, 4).state;
    const searches: { country?: string; locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        searches.push({ country: input.country, locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const run = await runOneCampaignPass(seeded);
    assert.equal(run.result.ok, true);
    const pass = run.pass;
    assert.ok(pass);
    assert.equal(pass.queue, "canada");
    assert.equal(pass.fallThrough, true);
    assert.equal(pass.drawn > 0, true);
    assert.equal(run.book.companies.length, 1);
    assert.equal(run.book.companies[0]?.domain, "wide.example");
    assert.equal(run.book.companies[0]?.hunterRegion, "canada");
    assert.equal(run.book.companies[0]?.lineage?.query.includes("queue:canada"), true);
    assert.equal(run.campaign.drawCursor, 1);
    assert.equal(run.campaign.pagesPulled.cities, 1);
    assert.equal(run.campaign.pagesPulled.canada, seeded.pagesPulled.canada);
    assert.equal(run.campaign.pagesPulled.us, seeded.pagesPulled.us);
    assert.equal(run.campaign.queued.find((row) => row.domain === "south.example")?.status, "queued");
    assert.equal(searches.some((call) => call.country === "United States" || call.locations?.includes("United States")), false);
    assert.deepEqual(searches[0]?.locations, [...ALBERTA_LOCATIONS]);
    assert.equal(searches.some((call) => call.locations?.includes("British Columbia, Canada")), false);
  });

  test("an empty Canada-wide pass draws the city queue and the cards stay region Canada", async () => {
    const today = edmontonToday(HUNT_AT);
    const city = org({ id: "city-1", name: "City Co", domain: "city.example", website: "https://city.example" });
    const south = org({ id: "south-2", name: "South Co", domain: "south.example", website: "https://south.example", place: "Seattle, WA", country: "United States" });
    const seeded = acceptPage(acceptPage(freshCampaign(today), "cities", [city], today, 4).state, "us", [south], today, 4).state;
    const searches: { country?: string; locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        searches.push({ country: input.country, locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const canadaCursor = cursorFor("canada");
    const run = await runOneCampaignPass({ ...seeded, drawCursor: canadaCursor });
    assert.equal(run.result.ok, true);
    const pass = run.pass;
    assert.ok(pass);
    assert.equal(pass.queue, "cities");
    assert.equal(pass.fallThrough, true);
    assert.equal(pass.drawn > 0, true);
    assert.equal(run.book.companies[0]?.domain, "city.example");
    assert.equal(run.book.companies[0]?.hunterRegion, "canada");
    assert.equal(run.campaign.drawCursor, canadaCursor + 1);
    assert.equal(run.campaign.pagesPulled.canada, 1);
    assert.equal(run.campaign.queued.find((row) => row.domain === "south.example")?.status, "queued");
    assert.equal(searches.some((call) => call.country === "United States" || call.locations?.includes("United States")), false);
    assert.deepEqual(searches[0]?.locations, [...REST_OF_CANADA_LOCATIONS]);
    assert.equal(searches[0]?.locations.some((place) => /alberta/i.test(place)), false);
  });

  test("both Canada queues empty ends the pass with no United States draw", async () => {
    const today = edmontonToday(HUNT_AT);
    const south = org({ id: "south-3", name: "South Co", domain: "south.example", website: "https://south.example", place: "Seattle, WA", country: "United States" });
    const seeded = acceptPage(freshCampaign(today), "us", [south], today, 4).state;
    const searches: { country?: string; locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        searches.push({ country: input.country, locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const run = await runOneCampaignPass(seeded);
    assert.equal(run.result.ok, true);
    if (run.result.ok) assert.equal("filed" in run.result ? run.result.filed : 0, 0);
    const pass = run.pass;
    assert.ok(pass);
    assert.equal(pass.drawn, 0);
    assert.equal(pass.queue, "canada");
    assert.equal(pass.fallThrough, true);
    assert.equal(pass.why, "queue is empty");
    assert.equal(run.book.companies.length, 0);
    assert.equal(run.campaign.drawCursor, 1);
    assert.equal(run.campaign.pagesPulled.cities, 1);
    assert.equal(run.campaign.pagesPulled.canada, 1);
    assert.equal(run.campaign.pagesPulled.us, seeded.pagesPulled.us);
    assert.equal(run.campaign.queued.find((row) => row.domain === "south.example")?.status, "queued");
    assert.equal(searches.some((call) => call.country === "United States" || call.locations?.includes("United States")), false);
    assert.equal(searches.length, 2);
  });

  test("a United States pass draws its own queue and never falls through", async () => {
    const today = edmontonToday(HUNT_AT);
    const wide = org({ id: "wide-2", name: "Wide Co", domain: "wide.example", website: "https://wide.example" });
    const city = org({ id: "city-2", name: "City Co", domain: "city.example", website: "https://city.example" });
    const south = org({ id: "south-4", name: "South Co", domain: "south.example", website: "https://south.example", place: "Seattle, WA", country: "United States" });
    const seeded = acceptPage(
      acceptPage(acceptPage(freshCampaign(today), "canada", [wide], today, 4).state, "cities", [city], today, 4).state,
      "us",
      [south],
      today,
      4,
    ).state;
    const searches: { country?: string; locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        searches.push({ country: input.country, locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const usCursor = cursorFor("us");
    const drawn = await runOneCampaignPass({ ...seeded, drawCursor: usCursor });
    assert.equal(drawn.result.ok, true);
    const pass = drawn.pass;
    assert.ok(pass);
    assert.equal(pass.queue, "us");
    assert.equal(pass.fallThrough, false);
    assert.equal(pass.drawn > 0, true);
    assert.equal(drawn.book.companies.length, 1);
    assert.equal(drawn.book.companies[0]?.domain, "south.example");
    assert.equal(drawn.book.companies[0]?.hunterRegion, "us");
    assert.equal(drawn.campaign.drawCursor, usCursor + 1);
    assert.equal(drawn.campaign.queued.find((row) => row.domain === "wide.example")?.status, "queued");
    assert.equal(drawn.campaign.queued.find((row) => row.domain === "city.example")?.status, "queued");
    assert.equal(searches.length, 0);

    const emptyUs = acceptPage(acceptPage(freshCampaign(today), "canada", [wide], today, 4).state, "cities", [city], today, 4).state;
    const emptySearches: { country?: string; locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        emptySearches.push({ country: input.country, locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const missed = await runOneCampaignPass({ ...emptyUs, drawCursor: usCursor });
    const emptyPass = missed.pass;
    assert.ok(emptyPass);
    assert.equal(emptyPass.queue, "us");
    assert.equal(emptyPass.fallThrough, false);
    assert.equal(emptyPass.drawn, 0);
    assert.equal(missed.book.companies.length, 0);
    assert.equal(missed.campaign.drawCursor, usCursor + 1);
    assert.equal(missed.campaign.queued.find((row) => row.domain === "wide.example")?.status, "queued");
    assert.equal(missed.campaign.queued.find((row) => row.domain === "city.example")?.status, "queued");
    assert.deepEqual(emptySearches.map((call) => call.country), ["United States"]);
    assert.equal(emptySearches.some((call) => call.locations?.includes("Alberta, Canada") || call.locations?.includes("British Columbia, Canada")), false);
  });

  test("the pass stage log includes the drawn queue and the fall-through flag", async () => {
    const today = edmontonToday(HUNT_AT);
    const wide = org({ id: "wide-3", name: "Wide Co", domain: "wide.example", website: "https://wide.example" });
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => ({ organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const }),
    });
    const fell = await runOneCampaignPass(acceptPage(freshCampaign(today), "canada", [wide], today, 4).state);
    const fellLine = fell.raw.find((line) => line.includes("\"hunterRun\""));
    assert.ok(fellLine);
    assert.match(fellLine, /"queue":"canada"/);
    assert.match(fellLine, /"fallThrough":true/);
    assert.equal(fell.pass?.queue, "canada");
    assert.equal(fell.pass?.fallThrough, true);

    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("company search should not run");
      },
    });
    const own = await runOneCampaignPass({
      ...acceptPage(freshCampaign(today), "cities", [org()], today, 4).state,
      exhausted: { cities: true, canada: true, us: true },
    });
    const ownLine = own.raw.find((line) => line.includes("\"hunterRun\""));
    assert.ok(ownLine);
    assert.match(ownLine, /"queue":"cities"/);
    assert.match(ownLine, /"fallThrough":false/);
    assert.equal(own.pass?.fallThrough, false);
    assert.equal(own.pass?.queue, "cities");
  });

  test("a fall-through page counts toward that queue's weekly cap", async () => {
    const today = edmontonToday(HUNT_AT);
    const capped = {
      ...freshCampaign(today),
      pagesPulled: { cities: 0, canada: CAMPAIGN_PAGES_PER_REGION, us: 0 },
      nextPage: { cities: 1, canada: CAMPAIGN_PAGES_PER_REGION + 1, us: 1 },
    };
    const searches: { locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        searches.push({ locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const run = await runOneCampaignPass(capped);
    assert.equal(run.pass?.fallThrough, true);
    assert.equal(run.pass?.queue, "canada");
    assert.equal(run.pass?.drawn, 0);
    assert.equal(run.campaign.pagesPulled.cities, 1);
    assert.equal(run.campaign.pagesPulled.canada, CAMPAIGN_PAGES_PER_REGION);
    assert.equal(run.campaign.pagesPulled.us, 0);
    assert.deepEqual(searches[0]?.locations, [...ALBERTA_LOCATIONS]);
    assert.equal(searches.some((call) => call.locations?.includes("British Columbia, Canada")), false);
    assert.equal(searches.some((call) => call.locations?.includes("United States")), false);
  });

  test("a failed partner search ends the pass, advances the cursor, and the next run reaches the United States", async () => {
    const today = edmontonToday(HUNT_AT);
    const south = org({ id: "south-w2", name: "South Co", domain: "south.example", website: "https://south.example", place: "Seattle, WA", country: "United States" });
    const canadaCursor = cursorCanadaThenUs();
    const seeded = {
      ...acceptPage(freshCampaign(today), "us", [south], today, 4).state,
      drawCursor: canadaCursor,
      exhausted: { cities: false, canada: true, us: true },
    };
    useApolloCampaignForTests({
      key: "test-only",
      search: async () => ({ failure: "Apollo HTTP 503" }),
    });
    const failed = await runOneCampaignPass(seeded, "2");
    assert.equal(failed.passes.length, 1);
    assert.equal(failed.passes[0]?.queue, "cities");
    assert.equal(failed.passes[0]?.fallThrough, true);
    assert.equal(failed.passes[0]?.drawn, 0);
    assert.equal(failed.passes[0]?.why, "Apollo request failed: http-503");
    assert.equal(failed.campaign.drawCursor, canadaCursor + 1);
    assert.equal(failed.campaign.planNote.includes("Apollo HTTP 503"), true);
    assert.equal((failed.line?.apollo?.failures?.["http-503"] ?? 0) >= 1, true);
    assert.match(failed.line?.apollo?.note ?? "", /Apollo company search failed/);
    assert.equal(failed.campaign.queued.find((row) => row.domain === "south.example")?.status, "queued");

    useApolloCampaignForTests({
      key: "test-only",
      search: async () => {
        throw new Error("the United States pass should draw its own queue");
      },
    });
    const next = await runOneCampaignPass(failed.campaign);
    assert.equal(next.pass?.queue, "us");
    assert.equal(next.pass?.fallThrough, false);
    assert.equal((next.pass?.drawn ?? 0) > 0, true);
    assert.equal(next.campaign.drawCursor, canadaCursor + 2);
  });

  test("an empty partner page does not stop the run before the United States slot", async () => {
    const today = edmontonToday(HUNT_AT);
    const south = org({ id: "south-w3", name: "South Co", domain: "south.example", website: "https://south.example", place: "Seattle, WA", country: "United States" });
    const canadaCursor = cursorCanadaThenUs();
    const seeded = {
      ...acceptPage(freshCampaign(today), "us", [south], today, 4).state,
      drawCursor: canadaCursor,
      exhausted: { cities: false, canada: true, us: true },
    };
    const searches: { country?: string; locations?: string[] }[] = [];
    useApolloCampaignForTests({
      key: "test-only",
      search: async (input) => {
        searches.push({ country: input.country, locations: input.locations });
        return { organizations: [], totalEntries: 0, totalPages: 1, credits: 1 as const };
      },
    });
    const run = await runOneCampaignPass(seeded, "2");
    assert.equal(run.passes.length, 2);
    assert.equal(run.passes[0]?.queue, "cities");
    assert.equal(run.passes[0]?.fallThrough, true);
    assert.equal(run.passes[0]?.drawn, 0);
    assert.equal(run.passes[0]?.why, "queue is empty");
    assert.equal(run.passes[1]?.queue, "us");
    assert.equal(run.passes[1]?.fallThrough, false);
    assert.equal((run.passes[1]?.drawn ?? 0) > 0, true);
    assert.equal(run.campaign.drawCursor, canadaCursor + 2);
    assert.equal(run.campaign.planNote.includes("out of Apollo results"), false);
    assert.equal(searches.length, 1);
    assert.equal(searches[0]?.locations?.includes("Alberta, Canada"), true);
    assert.equal(searches.some((call) => call.country === "United States" || call.locations?.includes("United States")), false);
  });
});

async function runOneCampaignPass(state: CampaignState, passes = "1") {
  const redis = memoryRedis();
  const env = holdEnv(["HUNTER_KILL_SWITCH", "HUNTER_COMPANY_SOURCE", "HUNTER_CALLS_PER_RUN"]);
  delete process.env.HUNTER_KILL_SWITCH;
  delete process.env.HUNTER_COMPANY_SOURCE;
  process.env.HUNTER_CALLS_PER_RUN = passes;
  const previousFetch = installRun(redis);
  await redis.set(LEADS_KEY, emptyBook());
  await redis.set(
    HUNTER_CAMPAIGN_KEY,
    JSON.stringify({
      ...state,
      canadaSize: state.canadaSize ?? 12,
      usSize: state.usSize ?? 40,
    }),
  );
  const consoles = captureConsoles();
  try {
    const result = await runHunterBatch(HUNT_AT);
    const raw = [...consoles.logged, ...consoles.warned, ...consoles.erred];
    const line = hunterRuns(raw)[0];
    const saved = await redis.get<string>(HUNTER_CAMPAIGN_KEY);
    const campaign = (typeof saved === "string" ? JSON.parse(saved) : saved) as CampaignState;
    const stages = line?.stages?.passes ?? [];
    return { result, pass: stages[0], passes: stages, line, book: parseBook(await redis.get(LEADS_KEY)), campaign, raw };
  } finally {
    consoles.restore();
    restoreRun(previousFetch, env);
  }
}
