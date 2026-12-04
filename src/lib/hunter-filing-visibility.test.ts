import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { APOLLO_QUEUE_EMPTY, buyerTitlesAtCompany, enrichHunterContacts, type ApolloOrganization } from "./apollo.ts";
import { useBuyerJudgeForTests } from "./buyer-judgment-server.ts";
import { acceptPage, freshCampaign, HUNTER_CAMPAIGN_KEY } from "./hunter-campaign.ts";
import { logHunterRunLine, type HunterRunStages } from "./hunter-runs.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { emptyBook, LEADS_KEY, useRedisClientForTests } from "./leads-book.ts";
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
      assert.equal(filed.drops["already-on-book"], 1);
      assert.equal(Object.keys(filed.drops).length > 0, true);
      const lines = filingLines(consoles.info);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.reason, "already-on-book");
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

  test("an id collision is named and the insert still happens", () => {
    const consoles = captureConsoles();
    try {
      const existing = company({ id: "C-10000000000000000", domain: "other.example", org: "Other" });
      const filed = fileHunterCards([existing], [verifiedCard()], { today: TODAY });
      assert.equal(filed.drops["id-collision"], 1);
      assert.equal(filed.filed, 1);
      assert.equal(filed.companies.some((row) => row.domain === "other.example"), true);
      assert.equal(filed.companies.some((row) => row.domain === "northwind.example"), true);
      const lines = filingLines(consoles.info);
      assert.equal(lines.some((line) => line.reason === "id-collision"), true);
      assert.equal(lines.some((line) => line.reason === "filed"), false);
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
      assert.match(pass.why, /no model call/);
      assert.equal(consoles.info.some((line) => line.includes("@")), false);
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
      assert.match(line.stages?.why ?? "", /queue is empty|verification was skipped|no Apollo key/);
      assert.equal((line.stages?.passes.length ?? 0) > 0, true);
      assert.equal(line.stages?.passes.every((pass) => pass.drawn === 0 && pass.verifyInput === 0 && pass.why.length > 0), true);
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
      assert.match(line.stages?.why ?? "", /Apollo request failed: http-503|queue is empty/);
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
      assert.equal(pass.why, "model call failed: http-401");
      assert.equal(JSON.stringify(line).includes("not-a-real-key-marker"), false);
      assert.equal(JSON.stringify(line).includes("xai-test-key"), false);
    } finally {
      consoles.restore();
      restoreRun(previousFetch, env);
    }
  });
});
