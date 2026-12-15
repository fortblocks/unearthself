import assert from "node:assert/strict";
import test from "node:test";
import { LEADS_KEY, emptyBook, useRedisClientForTests } from "./leads-book.ts";
import { HUNTER_ALARM_KEY, HUNTER_DNC_KEY, HUNTER_RUN_DEADLINE_MS, HUNTER_RUN_OPEN_KEY } from "./hunter-config.ts";
import { useBuyerJudgeForTests } from "./buyer-judgment-server.ts";
import { HUNTER_SEARCH_MODEL } from "./xai-search.ts";
import { hunterBotsTodayLine } from "./hunter-cap.ts";
import { HUNTER_RUNS_KEY, hunterRunEntry } from "./hunter-runs.ts";
import { qualifyingFailures } from "./hunter-outreach.ts";
import { useMxFetchForTests } from "./hunter-phase.ts";
import { FALSE_EMAIL_MX_RECHECK_CAP, HUNTER_KEY, appendDoNotContact, enrichUnderApolloCap, readHunterDesk, recheckStoredEmailMx, runHunterBatch, useMxLookupForTests } from "./leads-hunter.ts";
import { runNightlyCron } from "./hunter-nightly.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";

const ABOUT = "https://northwind.example/about";
const TEAM = "https://northwind.example/team";
const HUNT_AT = new Date("2026-11-19T18:00:00.000Z");
const NIGHT_AT = new Date("2026-11-19T10:00:00.000Z");

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, unknown[]>();
  return {
    values,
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
      hashes.delete(key);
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
    async eval(script: string, keys: string[] = [], args: string[] = []) {
      return evalBookScript(script, keys, args, lock);
    },
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      const hash = hashes.get(key) ?? {};
      if (field && typeof field === "object") {
        for (const [name, item] of Object.entries(field)) hash[name] = item;
      } else if (typeof field === "string" && typeof value === "string") {
        hash[field] = value;
      }
      hashes.set(key, hash);
      return 1;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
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

function oldCompany(): Company {
  return {
    id: "C-old",
    org: "Old Co",
    domain: "oldco.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://oldco.example",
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
  } as Company;
}

function xaiBody(companies: unknown[]) {
  return {
    output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", content: [{ type: "output_text", text: JSON.stringify({ companies }) }] },
    ],
    usage: { cost_in_usd_ticks: 10_000_000_000 },
  };
}

const northwind = {
  org: "Northwind Example",
  domain: "northwind.example",
  place: "Calgary, Canada",
  sourceUrl: ABOUT,
  profileSignals: [{ id: "distributed", sourceUrl: ABOUT }],
  buyer: {
    name: "Ada North",
    title: "Head of People",
    email: "ada@northwind.test",
    emailSource: TEAM,
  },
};

function install(redis: ReturnType<typeof memoryRedis>) {
  process.env.HUNTER_COMPANY_SOURCE = "xai";
  useRedisClientForTests(redis);
  useMxLookupForTests(async (host) => {
    if (host === "northwind.test") return [{ exchange: "mail.northwind.test" }];
    return [];
  });
  useBuyerJudgeForTests(async () => ({
    ok: true,
    usage: { inputTokens: 0, outputTokens: 0, dollars: null },
    judgment: {
      buyer: true,
      confidence: "high",
      reason: "The company context and the role fit a team retreat.",
      model: HUNTER_SEARCH_MODEL,
    },
  }));
}

async function restore(previousFetch: typeof fetch, env: Record<string, string | undefined>) {
  globalThis.fetch = previousFetch;
  useRedisClientForTests(null);
  useMxLookupForTests(null);
  useMxFetchForTests(null);
  useBuyerJudgeForTests(null);
  delete process.env.HUNTER_COMPANY_SOURCE;
  for (const [key, value] of Object.entries(env)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

test("a contact on a contact page is filed, a pause and a desk edit survive, and a second search waits", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { XAI_API_KEY: process.env.XAI_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  install(redis);
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [oldCompany()] });
  let xaiCalls = 0;
  let edited = false;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.x.ai")) {
      xaiCalls += 1;
      return Response.json(xaiBody([northwind]));
    }
    if (url === ABOUT) {
      if (!edited) {
        edited = true;
        const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
        const companies = (book?.companies ?? []).map((company) =>
          company.id === "C-old" ? { ...company, review: "approved" as const } : company,
        );
        await redis.set(LEADS_KEY, { ...(book ?? emptyBook()), companies });
        await redis.set(HUNTER_KEY, { paused: true, reviewEpoch: "2026-11-19" });
      }
      return new Response("Northwind Example in Calgary, Canada runs a distributed team.");
    }
    if (url === TEAM) return new Response("Ada North, Head of People, ada@northwind.test");
    return new Response("missing", { status: 404 });
  };
  let ticks = 0;
  const start = HUNT_AT.getTime();
  try {
    const result = await runHunterBatch(HUNT_AT, {
      clock: () => {
        ticks += 1;
        return ticks === 1 ? start : start + 210_000;
      },
    });
    assert.equal(result.ok, true);
    assert.equal(xaiCalls, 1);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const filed = book?.companies.find((company) => company.domain === "northwind.example");
    const old = book?.companies.find((company) => company.id === "C-old");
    assert.equal(filed?.email, "ada@northwind.test");
    assert.equal(filed?.emailSource, TEAM);
    assert.ok((filed?.profileHits?.length ?? 0) > 0);
    assert.match(filed?.lineage?.query ?? "", /\|canada\|/);
    assert.equal(old?.review, "approved");
    const state = await redis.get<{ paused?: boolean }>(HUNTER_KEY);
    assert.equal(state?.paused, true);
  } finally {
    await restore(previousFetch, env);
  }
});

test("a timeout after the first pass keeps the card that was already filed", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { XAI_API_KEY: process.env.XAI_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  install(redis);
  let xaiCalls = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.x.ai")) {
      xaiCalls += 1;
      if (xaiCalls > 1) {
        const error = new Error("timed out");
        error.name = "TimeoutError";
        throw error;
      }
      return Response.json(xaiBody([northwind]));
    }
    if (url === ABOUT) return new Response("Northwind Example in Calgary, Canada runs a distributed team.");
    if (url === TEAM) return new Response("Ada North, Head of People, ada@northwind.test");
    return new Response("missing", { status: 404 });
  };
  try {
    const result = await runHunterBatch(HUNT_AT);
    assert.equal(result.ok, false);
    assert.equal(xaiCalls, 4);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.some((company) => company.domain === "northwind.example" && company.email === "ada@northwind.test"), true);
  } finally {
    await restore(previousFetch, env);
  }
});

test("the nightly route and Apollo both honour do-not-contact", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = {
    XAI_API_KEY: process.env.XAI_API_KEY,
    APOLLO_API_KEY: process.env.APOLLO_API_KEY,
    CRON_SECRET: process.env.CRON_SECRET,
    HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH,
  };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  process.env.APOLLO_API_KEY = "apollo-test-key";
  process.env.CRON_SECRET = "cron-test-secret";
  install(redis);
  useMxLookupForTests(async (host) => (host === "northwind.test" ? [{ exchange: "mail.northwind.test" }] : []));
  await appendDoNotContact({ domain: "blocked.example", reason: "dont-contact", today: "2026-11-19" });
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("api.x.ai")) {
      return Response.json(
        xaiBody([
          {
            org: "Blocked Co",
            domain: "blocked.example",
            city: "Calgary",
            industry: "energy",
            sizeBand: "80-800",
            sourceUrl: "https://blocked.example",
            why: "A public page.",
          },
          {
            org: "Open Co",
            domain: "open.example",
            city: "Calgary",
            industry: "energy",
            sizeBand: "80-800",
            sourceUrl: "https://open.example",
            why: "A public page.",
          },
        ]),
      );
    }
    if (url.includes("apollo.io") && url.includes("people/match")) {
      return Response.json({
        person: {
          id: "person-1",
          name: "Ada North",
          title: "Head of People",
          email: "ada@northwind.test",
          email_status: "verified",
          organization: { name: "Open Co", primary_domain: "open.example" },
        },
      });
    }
    if (url.includes("apollo.io")) {
      return Response.json({ people: [{ id: "person-1", first_name: "Ada", title: "Head of People", has_email: true }] });
    }
    if (url.startsWith("https://blocked.example") || url.startsWith("https://open.example")) return new Response("Calgary energy company.");
    return new Response("missing", { status: 404 });
  };
  try {
    const response = await runNightlyCron(new Request("https://unearth.test/api/cron/leads-scout", { headers: { authorization: "Bearer cron-test-secret" } }), NIGHT_AT);
    assert.equal(response.status, 200);
    assert.equal(urls.some((url) => url.includes("api.x.ai")), false);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies ?? [];
    assert.equal(stored.some((company) => company.domain === "blocked.example"), false);
    assert.equal(stored.some((company) => company.domain === "open.example"), false);
    const apolloUrlsBefore = urls.filter((url) => url.includes("apollo.io")).length;
    const openCard = {
      ...oldCompany(),
      id: "C-open",
      org: "Open Co",
      domain: "open.example",
      email: "",
      buyerName: "",
      buyerTitle: "",
      emailSource: "",
      apolloCheckedOn: "",
      apolloPersonId: "",
    };
    const blockedCard = {
      ...openCard,
      id: "C-blocked",
      org: "Blocked Co",
      domain: "blocked.example",
    };
    const enriched = await enrichUnderApolloCap({
      companies: [openCard, blockedCard],
      domains: ["blocked.example", "open.example"],
      today: "2026-11-19",
      limit: 8,
    });
    const apolloUrls = urls.filter((url) => url.includes("apollo.io")).slice(apolloUrlsBefore);
    assert.equal(apolloUrls.some((url) => url.includes("blocked.example")), false);
    const open = enriched.companies.find((company) => company.domain === "open.example");
    assert.equal(open?.email, "ada@northwind.test");
    assert.equal(open?.emailMx, true);
    assert.equal(open?.caslStatus, "recorded");
    assert.equal(open?.casl?.provider, "Apollo");
    assert.equal(open?.casl?.publishedOn, "Apollo");
    assert.equal(open?.casl?.pulledOn, "2026-11-19");
    assert.equal(open?.emailSource, "Apollo");
    assert.equal(/^https?:\/\//i.test(open?.emailSource ?? ""), false);
    assert.equal(/^https?:\/\//i.test(open?.casl?.publishedOn ?? ""), false);
  } finally {
    useMxLookupForTests(null);
    await restore(previousFetch, env);
  }
});

test("a skipped run logs zero new cards and the contact-ready day total on its own", async () => {
  const redis = memoryRedis();
  const env = { XAI_API_KEY: process.env.XAI_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  delete process.env.XAI_API_KEY;
  install(redis);
  const today = edmontonToday(HUNT_AT);
  await redis.set(HUNTER_KEY, { paused: false, filedOn: today, filedToday: 48, callsOn: today, callsToday: 4 });
  const lines: string[] = [];
  const original = console.log;
  console.log = (line?: unknown) => {
    lines.push(String(line ?? ""));
  };
  try {
    const result = await runHunterBatch(HUNT_AT);
    assert.equal(result.ok, true);
    assert.equal("skipped" in result && result.skipped, "cards");
    const logged = lines.flatMap((line) => {
      try {
        const row = JSON.parse(line) as { hunterRun?: { cardsFiled?: number; contactReadyToday?: number; outcome?: string } };
        return row.hunterRun ? [row.hunterRun] : [];
      } catch {
        return [];
      }
    });
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.outcome, "skipped-target-met");
    assert.equal(logged[0]?.cardsFiled, 0);
    assert.equal(logged[0]?.contactReadyToday, 48);
    const stored = await redis.lrange(HUNTER_RUNS_KEY, 0, 0);
    const entry = stored[0] as { cardsFiled?: number; contactReadyToday?: number };
    assert.equal(entry.cardsFiled, 0);
    assert.equal(entry.contactReadyToday, undefined);
  } finally {
    console.log = original;
    await restore(globalThis.fetch, env);
  }
});

test("the desk counts new cards from today's runs and contact-ready from the day counter", async () => {
  const redis = memoryRedis();
  install(redis);
  const today = edmontonToday(HUNT_AT);
  await redis.set(HUNTER_KEY, { paused: false, filedOn: today, filedToday: 11, callsOn: today, callsToday: 4 });
  const push = (at: string, cardsFiled: number, outcome: "fired" | "skipped-hours") =>
    redis.lpush(
      HUNTER_RUNS_KEY,
      hunterRunEntry({
        at,
        run: "always-on",
        outcome,
        modelCalls: 1,
        candidates: 1,
        cardsFiled,
        contactReady: 0,
        apolloSearches: 0,
        apolloReveals: 0,
        error: "",
      }),
    );
  await push("2026-11-19T18:00:00.000Z", 2, "fired");
  await push("2026-11-19T17:30:00.000Z", 1, "fired");
  await push("2026-11-19T17:00:00.000Z", 0, "skipped-hours");
  await push("2026-11-18T18:00:00.000Z", 9, "fired");
  try {
    const desk = await readHunterDesk(today, HUNT_AT);
    assert.equal(desk.newCardsFiled, 3);
    assert.equal(desk.contactReadyToday, 11);
    assert.equal(desk.filedToday, 11);
    assert.equal(desk.cardTarget, 48);
    assert.equal(
      hunterBotsTodayLine(desk.newCardsFiled, desk.contactReadyToday, desk.cardTarget),
      "New cards today: 3. Contact-ready: 11 of 48.",
    );
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("an empty search records an alarm for the last day and posts it when the webhook is set", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = {
    XAI_API_KEY: process.env.XAI_API_KEY,
    HUNTER_ALARM_WEBHOOK_URL: process.env.HUNTER_ALARM_WEBHOOK_URL,
    HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH,
  };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  process.env.HUNTER_ALARM_WEBHOOK_URL = "https://hooks.example/hunter";
  install(redis);
  const posted: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("hooks.example")) {
      posted.push(String(init?.body ?? ""));
      return new Response("ok");
    }
    if (url.includes("api.x.ai")) return Response.json(xaiBody([]));
    return new Response("missing", { status: 404 });
  };
  let ticks = 0;
  const start = HUNT_AT.getTime();
  try {
    await runHunterBatch(HUNT_AT, {
      clock: () => {
        ticks += 1;
        return ticks === 1 ? start : start + 210_000;
      },
    });
    assert.equal(posted.length, 1);
    assert.match(posted[0] ?? "", /Zero candidates/);
    const desk = await readHunterDesk("2026-11-19", HUNT_AT);
    assert.equal(desk.alarms.some((alarm) => alarm.includes("Zero candidates")), true);
  } finally {
    await restore(previousFetch, env);
  }
});

test("a permanent reason replaces Skip or Lost, including a card with no email", async () => {
  const redis = memoryRedis();
  install(redis);
  try {
    await appendDoNotContact({ domain: "skip.example", reason: "skipped", today: "2026-11-01" });
    const skipped = await appendDoNotContact({ domain: "skip.example", reason: "dont-contact", today: "2026-11-19" });
    assert.equal(skipped.find((entry) => entry.domain === "skip.example")?.until, "never");
    assert.equal(skipped.find((entry) => entry.domain === "skip.example")?.reason, "dont-contact");
    await appendDoNotContact({ domain: "lost.example", email: "ada@lost.example", reason: "lost", today: "2026-11-01" });
    const unsubscribed = await appendDoNotContact({
      domain: "lost.example",
      email: "ada@lost.example",
      reason: "unsubscribe",
      today: "2026-11-19",
    });
    const lost = unsubscribed.find((entry) => entry.email === "ada@lost.example");
    assert.equal(lost?.reason, "unsubscribe");
    assert.equal(lost?.until, "never");
    await appendDoNotContact({ domain: "blank.example", email: "ada@blank.example", reason: "skipped", today: "2026-11-01" });
    const noEmail = await appendDoNotContact({ domain: "blank.example", reason: "dont-contact", today: "2026-11-19" });
    assert.equal(noEmail.some((entry) => entry.domain === "blank.example" && entry.email === "" && entry.until === "never"), true);
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("forty-eight company rows with no named person do not stop the day", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = {
    XAI_API_KEY: process.env.XAI_API_KEY,
    HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH,
    APOLLO_API_KEY: process.env.APOLLO_API_KEY,
  };
  delete process.env.HUNTER_KILL_SWITCH;
  delete process.env.APOLLO_API_KEY;
  process.env.XAI_API_KEY = "xai-test-key";
  install(redis);
  const today = edmontonToday(HUNT_AT);
  const shells = Array.from({ length: 48 }, (_, index) => ({
    ...oldCompany(),
    id: `C-shell-${index}`,
    org: `Shell ${index}`,
    domain: `shell-${index}.example`,
    filedOn: today,
    buyerName: "",
    buyerTitle: "",
    email: "",
    emailSource: "",
  }));
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: shells });
  let xaiCalls = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.x.ai")) {
      xaiCalls += 1;
      return Response.json(xaiBody([]));
    }
    return new Response("missing", { status: 404 });
  };
  try {
    const result = await runHunterBatch(HUNT_AT, { clock: () => HUNT_AT.getTime() });
    assert.equal(result.ok, true);
    assert.equal("skipped" in result ? result.skipped : "", "");
    assert.equal(xaiCalls > 0, true);
  } finally {
    await restore(previousFetch, env);
  }
});

test("the next run alarms when a previous run started and never finished", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { XAI_API_KEY: process.env.XAI_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  install(redis);
  await redis.set(HUNTER_RUN_OPEN_KEY, JSON.stringify({ run: "always-on", id: "old-run", at: "2026-11-19T12:00:00.000Z" }));
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.x.ai")) return Response.json(xaiBody([]));
    return new Response("missing", { status: 404 });
  };
  try {
    await runHunterBatch(HUNT_AT, { clock: () => HUNT_AT.getTime() });
    const stored = await redis.lrange(HUNTER_ALARM_KEY, 0, 10);
    assert.match(JSON.stringify(stored), /never finished/);
    assert.equal(await redis.get(HUNTER_RUN_OPEN_KEY), null);
  } finally {
    await restore(previousFetch, env);
  }
});

test("a stage change can write do-not-contact when that key is already a hash", async () => {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const redis = {
    async get<T>(key: string): Promise<T | null> {
      if (hashes.has(key)) throw new Error("WRONGTYPE Operation against a key holding the wrong kind of value");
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
      hashes.delete(key);
      return 1;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async hset(key: string, field: Record<string, string>) {
      const hash = hashes.get(key) ?? {};
      Object.assign(hash, field);
      hashes.set(key, hash);
      return 1;
    },
    async incr() {
      return 1;
    },
    async decr() {
      return 0;
    },
    async incrby() {
      return 0;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
    },
  };
  hashes.set(HUNTER_DNC_KEY, {
    "kept.example|": JSON.stringify({
      domain: "kept.example",
      email: "",
      reason: "unsubscribe",
      addedOn: "2026-11-01",
      until: "never",
    }),
  });
  useRedisClientForTests(redis as never);
  try {
    const saved = await appendDoNotContact({
      domain: "centricsoftware.com",
      email: "nn.srinivas@centricsoftware.com",
      reason: "lost",
      today: "2026-11-25",
    });
    assert.equal(saved.some((entry) => entry.domain === "centricsoftware.com" && entry.reason === "lost"), true);
    assert.equal(saved.some((entry) => entry.domain === "kept.example"), true);
    assert.equal(hashes.has(HUNTER_DNC_KEY), true);
    assert.equal(values.has(HUNTER_DNC_KEY), false);
  } finally {
    useRedisClientForTests(null);
  }
});

function heldCard(id: string, domain: string): Company {
  return {
    ...oldCompany(),
    id,
    org: "Held Co",
    domain,
    email: `ada@${domain}`,
    emailSource: "Apollo",
    emailMx: false,
    review: "approved",
    contactSource: "Apollo",
  };
}

function timeoutLookup(): Promise<{ exchange?: string }[]> {
  const error = new Error("timed out");
  (error as { code?: string }).code = "ETIMEOUT";
  return Promise.reject(error);
}

async function revealHeld(lookup: (host: string) => Promise<{ exchange?: string }[]>) {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { APOLLO_API_KEY: process.env.APOLLO_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.APOLLO_API_KEY = "apollo-test-key";
  install(redis);
  useMxLookupForTests(lookup);
  const domain = "held.test";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("people/match")) {
      return Response.json({
        person: {
          id: "person-1",
          name: "Ada North",
          title: "Head of People",
          email: "ada@held.test",
          email_status: "verified",
          organization: { name: "Held Co", primary_domain: domain },
        },
      });
    }
    if (url.includes("apollo.io")) {
      return Response.json({ people: [{ id: "person-1", first_name: "Ada", title: "Head of People", has_email: true }] });
    }
    return new Response("missing", { status: 404 });
  };
  try {
    const enriched = await enrichUnderApolloCap({
      companies: [{
        ...oldCompany(),
        id: "C-held",
        org: "Held Co",
        domain,
        email: "",
        buyerName: "",
        buyerTitle: "",
        emailSource: "",
        apolloCheckedOn: "",
        apolloPersonId: "",
      }],
      domains: [domain],
      today: "2026-11-19",
      limit: 4,
    });
    return enriched.companies.find((company) => company.domain === domain);
  } finally {
    await restore(previousFetch, env);
  }
}

test("an unknown mailbox is not stored as false", async () => {
  const card = await revealHeld(() => timeoutLookup());
  assert.equal(card?.email, "ada@held.test");
  assert.equal(card?.emailMx, undefined);
  assert.equal(card ? Object.hasOwn(card, "emailMx") : false, false);
  assert.equal(card ? qualifyingFailures(card, null, [], "2026-11-19").includes("email-mx") : true, false);
});

test("a confirmed missing mailbox still blanks the email and holds the card", async () => {
  const card = await revealHeld(async () => []);
  assert.equal(card?.email, "");
  assert.equal(card?.emailMx, false);
  const failures = card ? qualifyingFailures(card, null, [], "2026-11-19") : [];
  assert.equal(failures.includes("email-mx"), true);
  assert.equal(failures.includes("email-blank"), true);
});

test("a stored false mailbox with an email recovers on yes, and a second pass does nothing", async () => {
  const redis = memoryRedis();
  install(redis);
  useMxLookupForTests(async (host) => (host === "held.test" ? [{ exchange: "mail.held.test" }] : []));
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [heldCard("C-held", "held.test"), { ...heldCard("C-blank", "blank.test"), email: "" }],
  });
  try {
    assert.ok(FALSE_EMAIL_MX_RECHECK_CAP >= 49);
    const first = await recheckStoredEmailMx();
    assert.equal(first.checked, 1);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((company) => company.id === "C-held");
    const blank = book?.companies.find((company) => company.id === "C-blank");
    assert.equal(stored?.email, "ada@held.test");
    assert.equal(stored?.emailMx, true);
    assert.equal(stored ? qualifyingFailures(stored, null, [], "2026-11-19").includes("email-mx") : true, false);
    assert.equal(blank?.email, "");
    assert.equal(blank?.emailMx, false);
    const second = await recheckStoredEmailMx();
    assert.equal(second.checked, 0);
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("a stored false mailbox stays with the email when the recheck is unknown", async () => {
  const redis = memoryRedis();
  install(redis);
  useMxLookupForTests(() => timeoutLookup());
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [heldCard("C-held", "held.test")] });
  try {
    const result = await recheckStoredEmailMx();
    assert.equal(result.checked, 1);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((company) => company.id === "C-held");
    assert.equal(stored?.email, "ada@held.test");
    assert.equal(stored?.emailMx, undefined);
    assert.equal(stored ? Object.hasOwn(stored, "emailMx") : false, false);
    assert.equal(stored ? qualifyingFailures(stored, null, [], "2026-11-19").includes("email-mx") : true, false);
    const again = await recheckStoredEmailMx();
    assert.equal(again.checked, 0);
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("a stored false mailbox is blanked when the recheck confirms no mail server", async () => {
  const redis = memoryRedis();
  install(redis);
  useMxLookupForTests(async () => []);
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [heldCard("C-held", "held.test")] });
  try {
    const result = await recheckStoredEmailMx();
    assert.equal(result.checked, 1);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((company) => company.id === "C-held");
    assert.equal(stored?.email, "");
    assert.equal(stored?.emailSource, "");
    assert.equal(stored?.emailMx, false);
    const failures = stored ? qualifyingFailures(stored, null, [], "2026-11-19") : [];
    assert.equal(failures.includes("email-mx"), true);
    assert.equal(failures.includes("email-blank"), true);
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("the mailbox recheck stops at the cap and when the run clock is out", async () => {
  const redis = memoryRedis();
  install(redis);
  let lookups = 0;
  useMxLookupForTests(async () => {
    lookups += 1;
    return [{ exchange: "mail.test" }];
  });
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [heldCard("C-a", "a.test"), heldCard("C-b", "b.test")],
  });
  try {
    const capped = await recheckStoredEmailMx({ cap: 1 });
    assert.equal(capped.checked, 1);
    assert.equal(lookups, 1);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "C-a")?.emailMx, true);
    assert.equal(book?.companies.find((company) => company.id === "C-b")?.emailMx, false);
    const stopped = await recheckStoredEmailMx({ stopped: () => true });
    assert.equal(stopped.checked, 0);
    assert.equal(lookups, 1);
    const still = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(still?.companies.find((company) => company.id === "C-b")?.email, "ada@b.test");
    assert.equal(still?.companies.find((company) => company.id === "C-b")?.emailMx, false);
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("the cron rechecks a false mailbox before it skips for hours", async () => {
  const redis = memoryRedis();
  const env = { HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  install(redis);
  useMxLookupForTests(async () => [{ exchange: "mail.held.test" }]);
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [heldCard("C-held", "held.test")] });
  try {
    const result = await runHunterBatch(NIGHT_AT);
    assert.equal(result.ok, true);
    assert.equal("skipped" in result && result.skipped, "hours");
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((company) => company.id === "C-held");
    assert.equal(stored?.email, "ada@held.test");
    assert.equal(stored?.emailMx, true);
  } finally {
    await restore(globalThis.fetch, env);
  }
});

test("a run clock that is already out leaves a stored false mailbox for the next cron", async () => {
  const redis = memoryRedis();
  const env = { HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  install(redis);
  let lookups = 0;
  useMxLookupForTests(async () => {
    lookups += 1;
    return [{ exchange: "mail.held.test" }];
  });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [heldCard("C-held", "held.test")] });
  let ticks = 0;
  const start = NIGHT_AT.getTime();
  try {
    const result = await runHunterBatch(NIGHT_AT, {
      clock: () => {
        ticks += 1;
        return ticks === 1 ? start : start + HUNTER_RUN_DEADLINE_MS;
      },
    });
    assert.equal(result.ok, true);
    assert.equal("skipped" in result && result.skipped, "hours");
    assert.equal(lookups, 0);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((company) => company.id === "C-held");
    assert.equal(stored?.email, "ada@held.test");
    assert.equal(stored?.emailMx, false);
  } finally {
    await restore(globalThis.fetch, env);
  }
});

test("the MX recheck keeps a stored consent record missing from its snapshot and still accepts an incoming one", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const storedConsent = {
    country: "Canada" as const,
    emailSource: "Apollo",
    checkedOn: "2026-12-01",
    noUnsolicitedStatement: "yes" as const,
    roleFit: "People Lead books the offsite.",
  };
  const incomingConsent = { country: "United States" as const, state: "Colorado" };
  install(redis);
  useMxLookupForTests(async () => {
    const current = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const companies = (current?.companies ?? []).map((company) =>
      company.id === "C-held" && company.consent == null ? { ...company, consent: storedConsent } : company,
    );
    await redis.set(LEADS_KEY, { ...emptyBook(), ...current, companies });
    return [{ exchange: "mail.held.test" }];
  });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [heldCard("C-held", "held.test")] });
  try {
    const first = await recheckStoredEmailMx();
    assert.equal(first.checked, 1);
    const keptBook = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const kept = keptBook?.companies.find((company) => company.id === "C-held");
    assert.equal(kept?.email, "ada@held.test");
    assert.equal(kept?.emailMx, true);
    assert.deepEqual(kept?.consent, storedConsent);
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: [{ ...heldCard("C-held", "held.test"), consent: incomingConsent }],
    });
    const second = await recheckStoredEmailMx();
    assert.equal(second.checked, 1);
    const replacedBook = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const replaced = replacedBook?.companies.find((company) => company.id === "C-held");
    assert.equal(replaced?.emailMx, true);
    assert.deepEqual(replaced?.consent, incomingConsent);
  } finally {
    await restore(previousFetch, {});
  }
});

test("the cron recheck keeps a desk edit, a new email, and a manual true made during the lookup", async () => {
  const redis = memoryRedis();
  install(redis);
  const companies = [
    heldCard("C-desk", "desk.test"),
    heldCard("C-moved", "moved.test"),
    heldCard("C-manual", "manual.test"),
    { ...heldCard("C-none", "nomail.test"), why: "Before" },
  ];
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
  let edited = false;
  useMxLookupForTests(async (host) => {
    if (!edited) {
      edited = true;
      const current = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      const next = (current?.companies ?? []).map((company) => {
        if (company.id === "C-desk") return { ...company, buyerName: "During" };
        if (company.id === "C-moved") return { ...company, email: "other@moved.test", emailSource: "desk" };
        if (company.id === "C-manual") return { ...company, emailMx: true, buyerTitle: "Kept" };
        if (company.id === "C-none") return { ...company, why: "During" };
        return company;
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: next });
    }
    if (host === "nomail.test") return [];
    return [{ exchange: "mail.test" }];
  });
  try {
    const result = await recheckStoredEmailMx();
    assert.equal(result.checked, 4);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = new Map((book?.companies ?? []).map((company) => [company.id, company]));
    const desk = stored.get("C-desk");
    assert.equal(desk?.email, "ada@desk.test");
    assert.equal(desk?.emailMx, true);
    assert.equal(desk?.buyerName, "During");
    const moved = stored.get("C-moved");
    assert.equal(moved?.email, "other@moved.test");
    assert.equal(moved?.emailSource, "desk");
    assert.equal(moved?.emailMx, false);
    const manual = stored.get("C-manual");
    assert.equal(manual?.email, "ada@manual.test");
    assert.equal(manual?.emailMx, true);
    assert.equal(manual?.buyerTitle, "Kept");
    const none = stored.get("C-none");
    assert.equal(none?.email, "");
    assert.equal(none?.emailMx, false);
    assert.equal(none?.why, "During");
  } finally {
    await restore(globalThis.fetch, {});
  }
});

test("a cron lookup that is unknown or a clean no leaves a mailbox set true during the lookup", async () => {
  const redis = memoryRedis();
  install(redis);
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      heldCard("C-unknown", "pathpoint.com"),
      heldCard("C-none", "nomail.test"),
    ],
  });
  let edited = false;
  useMxLookupForTests(async (host) => {
    if (!edited) {
      edited = true;
      const current = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      const next = (current?.companies ?? []).map((company) => {
        if (company.id === "C-unknown") return { ...company, emailMx: true, buyerTitle: "Kept" };
        if (company.id === "C-none") return { ...company, emailMx: true, buyerName: "Kept" };
        return company;
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: next });
    }
    if (host === "nomail.test") return [];
    return timeoutLookup();
  });
  try {
    const result = await recheckStoredEmailMx();
    assert.equal(result.checked, 2);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = new Map((book?.companies ?? []).map((company) => [company.id, company]));
    const unknown = stored.get("C-unknown");
    assert.equal(unknown?.email, "ada@pathpoint.com");
    assert.equal(unknown?.emailMx, true);
    assert.equal(unknown?.buyerTitle, "Kept");
    const none = stored.get("C-none");
    assert.equal(none?.email, "ada@nomail.test");
    assert.equal(none?.emailSource, "Apollo");
    assert.equal(none?.emailMx, true);
    assert.equal(none?.buyerName, "Kept");
  } finally {
    await restore(globalThis.fetch, {});
  }
});

async function enrichHeld(input: {
  company: Company;
  lookup: ((host: string) => Promise<{ exchange?: string }[]>) | null;
  doh?: (url: string) => Promise<Response> | Response;
}) {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { APOLLO_API_KEY: process.env.APOLLO_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.APOLLO_API_KEY = "apollo-test-key";
  install(redis);
  useMxLookupForTests(input.lookup);
  useMxFetchForTests(input.doh ? async (url) => input.doh!(url) : null);
  globalThis.fetch = async (request) => {
    const url = String(request);
    if (url.includes("people/match")) {
      return Response.json({
        person: {
          id: "person-1",
          name: "Ada North",
          title: "Head of People",
          email: "ada@held.test",
          email_status: "verified",
          organization: { name: "Held Co", primary_domain: "held.test" },
        },
      });
    }
    if (url.includes("apollo.io")) {
      return Response.json({ people: [{ id: "person-1", first_name: "Ada", title: "Head of People", has_email: true }] });
    }
    return new Response("missing", { status: 404 });
  };
  try {
    const enriched = await enrichUnderApolloCap({
      companies: [input.company],
      domains: [input.company.domain],
      today: "2026-11-19",
      limit: 4,
    });
    return enriched.companies.find((company) => company.id === input.company.id);
  } finally {
    await restore(previousFetch, env);
  }
}

test("a recorded mailbox is not settled again unless the email or domain changed", async () => {
  let lookups = 0;
  const kept = await enrichHeld({
    lookup: async () => {
      lookups += 1;
      return [];
    },
    company: {
      ...heldCard("C-held", "held.test"),
      emailMx: true,
      apolloCheckedOn: "2026-11-01",
      apolloPersonId: "person-1",
    },
  });
  assert.equal(lookups, 0);
  assert.equal(kept?.email, "ada@held.test");
  assert.equal(kept?.emailSource, "Apollo");
  assert.equal(kept?.emailMx, true);

  let changed = 0;
  const replaced = await enrichHeld({
    lookup: async () => {
      changed += 1;
      return [];
    },
    company: {
      ...heldCard("C-held", "held.test"),
      email: "",
      emailSource: "",
      emailMx: true,
      buyerName: "",
      buyerTitle: "",
      apolloCheckedOn: "",
      apolloPersonId: "",
    },
  });
  assert.equal(changed, 1);
  assert.equal(replaced?.email, "");
  assert.equal(replaced?.emailMx, false);
});

test("enrich stores a clean DoH no and never stores emailMx false for an unknown lookup", async () => {
  const blank = {
    ...heldCard("C-held", "held.test"),
    email: "",
    emailSource: "",
    buyerName: "",
    buyerTitle: "",
    apolloCheckedOn: "",
    apolloPersonId: "",
  };
  delete blank.emailMx;
  const unknownCalls: string[] = [];
  const unknown = await enrichHeld({
    lookup: null,
    doh: async (url) => {
      unknownCalls.push(url);
      return Response.json({ Status: 2 });
    },
    company: { ...blank },
  });
  assert.equal(unknown?.email, "ada@held.test");
  assert.equal(unknown?.emailMx, undefined);
  assert.equal(Object.hasOwn(unknown ?? {}, "emailMx"), false);
  assert.equal(unknownCalls.some((url) => url.startsWith("https://dns.google/resolve?")), true);
  assert.equal(unknownCalls.some((url) => url.startsWith("https://cloudflare-dns.com/dns-query?")), true);

  const missing = await enrichHeld({
    lookup: null,
    doh: async () => Response.json({ Status: 3 }),
    company: { ...blank, id: "C-nx" },
  });
  assert.equal(missing?.email, "");
  assert.equal(missing?.emailMx, false);

  const nullMx = await enrichHeld({
    lookup: null,
    doh: async () => Response.json({ Status: 0, Answer: [{ type: 15, data: "0 ." }] }),
    company: { ...blank, id: "C-null" },
  });
  assert.equal(nullMx?.email, "");
  assert.equal(nullMx?.emailMx, false);

  const found = await enrichHeld({
    lookup: null,
    doh: async () => Response.json({ Status: 0, Answer: [{ type: 15, data: "10 mail.held.test." }] }),
    company: { ...blank, id: "C-mx" },
  });
  assert.equal(found?.email, "ada@held.test");
  assert.equal(found?.emailSource, "Apollo");
  assert.equal(found?.emailMx, true);
});

test("runHunterBatch stores a Canadian Hunter consent stamp and does not stamp the US card as Canada", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = {
    XAI_API_KEY: process.env.XAI_API_KEY,
    APOLLO_API_KEY: process.env.APOLLO_API_KEY,
    HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH,
  };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  process.env.APOLLO_API_KEY = "apollo-test-key";
  install(redis);
  useMxLookupForTests(async (host) => (host === "calgary.test" || host === "denver.test" ? [{ exchange: `mail.${host}` }] : []));
  const calgaryPage = "https://calgary.example/about";
  const denverPage = "https://denver.example/about";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.x.ai")) {
      return Response.json(
        xaiBody([
          {
            org: "Calgary Co",
            domain: "calgary.example",
            place: "Calgary, Canada",
            sourceUrl: calgaryPage,
            profileSignals: [{ id: "distributed", sourceUrl: calgaryPage }],
            buyer: { name: "", title: "", email: "", emailSource: "" },
          },
          {
            org: "Denver Co",
            domain: "denver.example",
            place: "Denver, United States",
            sourceUrl: denverPage,
            profileSignals: [
              { id: "distributed", sourceUrl: denverPage },
              { id: "purpose", sourceUrl: denverPage },
            ],
            buyer: { name: "", title: "", email: "", emailSource: "" },
          },
        ]),
      );
    }
    if (url.includes("people/match")) {
      const personId = url.includes("person-us") ? "person-us" : "person-ca";
      const domain = personId === "person-us" ? "denver.example" : "calgary.example";
      const email = personId === "person-us" ? "ada@denver.test" : "ada@calgary.test";
      return Response.json({
        person: {
          id: personId,
          name: "Ada North",
          title: "Head of People",
          email,
          email_status: "verified",
          updated_at: "2026-11-01T00:00:00.000Z",
          organization: { name: personId === "person-us" ? "Denver Co" : "Calgary Co", primary_domain: domain },
        },
      });
    }
    if (url.includes("apollo.io")) {
      const personId = url.includes("denver.example") ? "person-us" : "person-ca";
      return Response.json({ people: [{ id: personId, title: "Head of People", has_email: true }] });
    }
    if (url === calgaryPage) return new Response("Calgary Co in Calgary, Canada runs a distributed team.");
    if (url === denverPage) return new Response("Denver Co in Denver, United States runs a distributed team with a public sustainability statement.");
    return new Response("missing", { status: 404 });
  };
  let ticks = 0;
  const start = HUNT_AT.getTime();
  try {
    const result = await runHunterBatch(HUNT_AT, {
      clock: () => {
        ticks += 1;
        return ticks === 1 ? start : start + 210_000;
      },
    });
    assert.equal(result.ok, true);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const canada = book?.companies.find((company) => company.domain === "calgary.example");
    const united = book?.companies.find((company) => company.domain === "denver.example");
    assert.ok(canada);
    assert.ok(united);
    assert.equal(canada?.consent?.country, "Canada");
    assert.equal(canada?.consent?.writer, "hunter");
    assert.equal(canada?.consent?.country === "Canada" ? canada.consent.emailSource : "", "Apollo");
    assert.equal(canada?.consent?.apolloId, "person-ca");
    assert.equal(canada?.consent?.evidence?.emailSource?.apolloId, "person-ca");
    assert.equal("state" in (canada?.consent ?? {}), false);
    assert.equal(united?.email, "ada@denver.test");
    assert.equal(united?.consent, undefined);
  } finally {
    await restore(previousFetch, env);
  }
});

test("enrichUnderApolloCap stamps a Canadian Apollo email and does not stamp a US card", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { APOLLO_API_KEY: process.env.APOLLO_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.APOLLO_API_KEY = "apollo-test-key";
  install(redis);
  useMxLookupForTests(async (host) => (host === "calgary.test" || host === "denver.test" ? [{ exchange: `mail.${host}` }] : []));
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("people/match")) {
      const personId = url.includes("person-us") ? "person-us" : "person-ca";
      const domain = personId === "person-us" ? "denver.example" : "calgary.example";
      return Response.json({
        person: {
          id: personId,
          name: "Ada North",
          title: "Head of People",
          email: personId === "person-us" ? "ada@denver.test" : "ada@calgary.test",
          email_status: "verified",
          updated_at: "2026-11-01T00:00:00.000Z",
          organization: { name: personId === "person-us" ? "Denver Co" : "Calgary Co", primary_domain: domain },
        },
      });
    }
    if (url.includes("apollo.io")) {
      const personId = url.includes("denver.example") ? "person-us" : "person-ca";
      return Response.json({ people: [{ id: personId, title: "Head of People", has_email: true }] });
    }
    return new Response("missing", { status: 404 });
  };
  const blank = {
    ...oldCompany(),
    email: "",
    buyerName: "",
    buyerTitle: "",
    emailSource: "",
    apolloCheckedOn: "",
    apolloPersonId: "",
  };
  try {
    const enriched = await enrichUnderApolloCap({
      companies: [
        { ...blank, id: "C-ca", org: "Calgary Co", domain: "calgary.example", city: "Calgary", place: "Calgary, Canada" },
        { ...blank, id: "C-us", org: "Denver Co", domain: "denver.example", city: "Elsewhere", place: "Denver, United States" },
      ],
      domains: ["calgary.example", "denver.example"],
      today: "2026-11-19",
      limit: 8,
    });
    const canada = enriched.companies.find((company) => company.id === "C-ca");
    const united = enriched.companies.find((company) => company.id === "C-us");
    assert.equal(canada?.email, "ada@calgary.test");
    assert.equal(canada?.emailSource, "Apollo");
    assert.equal(canada?.consent?.country, "Canada");
    assert.equal(canada?.consent?.writer, "hunter");
    assert.equal(canada?.consent?.country === "Canada" ? canada.consent.emailSource : "", "Apollo");
    assert.equal(canada?.consent?.apolloId, "person-ca");
    assert.equal(canada?.consent?.evidence?.emailSource?.apolloId, "person-ca");
    assert.equal("state" in (canada?.consent ?? {}), false);
    assert.equal(united?.email, "ada@denver.test");
    assert.equal(united?.emailSource, "Apollo");
    assert.equal(united?.consent, undefined);
  } finally {
    await restore(previousFetch, env);
  }
});

test("a run stores review expiry, the next run expires none of those cards, and a desk edit or a Coco draft wins", async () => {
  const redis = memoryRedis();
  const previousFetch = globalThis.fetch;
  const env = { XAI_API_KEY: process.env.XAI_API_KEY, HUNTER_KILL_SWITCH: process.env.HUNTER_KILL_SWITCH };
  delete process.env.HUNTER_KILL_SWITCH;
  process.env.XAI_API_KEY = "xai-test-key";
  install(redis);
  const aged = (id: string, over: Partial<Company> = {}): Company => ({
    ...oldCompany(),
    id,
    org: id,
    domain: `${id}.example`,
    filedOn: "2026-11-01",
    review: "unreviewed",
    ...over,
  });
  const cards = [
    aged("expire-me"),
    aged("approve-me"),
    aged("skip-me"),
    aged("coco-pending", { cocoDraft: "pending" }),
    aged("coco-drafted", { cocoDraft: "drafted" }),
    aged("coco-checked", { cocoDraft: "checked" }),
  ];
  await redis.set(HUNTER_KEY, { reviewEpoch: "2026-11-01" });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: cards });
  let edited = false;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.x.ai")) {
      if (!edited) {
        edited = true;
        const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
        const companies = (book?.companies ?? []).map((company) => {
          if (company.id === "approve-me") return { ...company, review: "approved" as const };
          if (company.id === "skip-me") return { ...company, review: "skipped" as const };
          return company;
        });
        await redis.set(LEADS_KEY, { ...(book ?? emptyBook()), companies });
      }
      return Response.json(xaiBody([]));
    }
    return new Response("missing", { status: 404 });
  };
  const clock = () => {
    const start = HUNT_AT.getTime();
    let ticks = 0;
    return () => {
      ticks += 1;
      return ticks === 1 ? start : start + 210_000;
    };
  };
  const alarmsOf = async () => {
    const stored = await redis.lrange(HUNTER_RUNS_KEY, 0, 0);
    const entry = stored[0] as { alarms?: string[] } | undefined;
    return entry?.alarms ?? [];
  };
  const reviewOf = async (id: string) => {
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    return book?.companies.find((company) => company.id === id);
  };
  try {
    const first = await runHunterBatch(HUNT_AT, { clock: clock() });
    assert.equal(first.ok, true);
    assert.equal("skipped" in first, false);
    assert.equal(edited, true);
    assert.equal((await alarmsOf()).includes("3 cards expired unreviewed."), true);
    assert.equal((await reviewOf("expire-me"))?.review, "expired-unreviewed");
    assert.equal((await reviewOf("approve-me"))?.review, "approved");
    assert.equal((await reviewOf("skip-me"))?.review, "skipped");
    for (const id of ["coco-pending", "coco-drafted", "coco-checked"]) {
      const card = await reviewOf(id);
      assert.equal(card?.review, "unreviewed", id);
      assert.equal(card?.cocoDraft, id.slice("coco-".length), id);
    }

    const second = await runHunterBatch(HUNT_AT, { clock: clock() });
    assert.equal(second.ok, true);
    assert.equal((await alarmsOf()).some((alarm) => alarm.includes("expired unreviewed")), false);
    assert.equal((await reviewOf("expire-me"))?.review, "expired-unreviewed");
    assert.equal((await reviewOf("approve-me"))?.review, "approved");
    assert.equal((await reviewOf("skip-me"))?.review, "skipped");
    assert.equal((await reviewOf("coco-pending"))?.review, "unreviewed");
    assert.equal((await reviewOf("coco-drafted"))?.review, "unreviewed");
    assert.equal((await reviewOf("coco-checked"))?.review, "unreviewed");
  } finally {
    await restore(previousFetch, env);
  }
});
