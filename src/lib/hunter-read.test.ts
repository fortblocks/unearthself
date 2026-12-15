import assert from "node:assert/strict";
import test from "node:test";
import { edmontonToday } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests } from "./leads-book.ts";
import { HUNTER_KEY } from "./leads-hunter.ts";
import { HUNTER_CAMPAIGN_KEY, freshCampaign } from "./hunter-campaign.ts";
import { HUNTER_RUNS_KEY } from "./hunter-runs.ts";
import { spendCounterKey } from "./hunter-phase.ts";
import { handleHunterSegment } from "./hunter-segment.ts";
import { handleArcherFacts } from "./archer-facts.ts";
import {
  contactStatus,
  dateInRange,
  edmontonWeekRanges,
  handleHunterRead,
  hunterReadAuthorized,
  readHunterSnapshot,
  segmentIdFromQuery,
  tallyOutcomeCards,
  tallyRunWindow,
} from "./hunter-read.ts";
import type { Company } from "./lead-score.ts";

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
    async del() {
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
    async lpush() {
      return 1;
    },
    async ltrim() {
      return "OK";
    },
    async lrange(key: string) {
      return lists.get(key) ?? [];
    },
    lists,
  };
}

test("the read token is compared without accepting a missing or wrong value", () => {
  assert.equal(hunterReadAuthorized("Bearer read-token-test", ""), false);
  assert.equal(hunterReadAuthorized(null, "read-token-test"), false);
  assert.equal(hunterReadAuthorized("Bearer wrong-token", "read-token-test"), false);
  assert.equal(hunterReadAuthorized("Bearer read-token-test", "read-token-test"), true);
});

test("GET /api/hunter/read is read-only, no-store, and 401 without the token", async () => {
  const previous = process.env.HUNTER_READ_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  await redis.set(HUNTER_KEY, { paused: true, callsOn: today, callsToday: 2, filedOn: today, filedToday: 1 });
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      {
        id: "C-1",
        org: "Northwind Example",
        domain: "northwind.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 42,
        filedOn: today,
        email: "ada@northwind.test",
      },
    ],
  });
  useRedisClientForTests(redis);
  delete process.env.HUNTER_READ_TOKEN;
  try {
    const missing = await handleHunterRead(new Request("https://unearthself.example/api/hunter/read"));
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("cache-control"), "no-store");
    const wrong = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", { headers: { authorization: "Bearer wrong-token" } }),
    );
    assert.equal(wrong.status, 401);
    process.env.HUNTER_READ_TOKEN = "read-token-test";
    const posted = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", {
        method: "POST",
        headers: { authorization: "Bearer read-token-test" },
      }),
    );
    assert.equal(posted.status, 405);
    const ok = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", { headers: { authorization: "Bearer read-token-test" } }),
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    const body = (await ok.json()) as {
      paused: boolean;
      today: { calls: number; cardsFiled: number; newCardsFiled: number; cardsFiledToday: number; contactReadyToday: number; spendActual: number; spendEstimated: number };
      runs: unknown[];
      cards: { org: string; status: string; score: number | null; email?: string; contactStatus?: string }[];
    };
    assert.equal(body.paused, true);
    assert.equal(body.today.calls, 2);
    assert.equal(body.today.contactReadyToday, 1);
    assert.equal(body.today.newCardsFiled, 0);
    assert.equal(body.today.cardsFiled, body.today.contactReadyToday);
    assert.equal(body.today.cardsFiledToday, 1);
    assert.equal(body.cards[0]?.contactStatus, "no-contact");
    assert.equal("email" in (body.cards[0] ?? {}), false);
    assert.equal(typeof body.today.spendActual, "number");
    assert.equal(body.cards[0]?.org, "Northwind Example");
    assert.equal(body.cards[0]?.status, "unreviewed");
    assert.equal(body.cards[0]?.score, 42);
    assert.equal(body.cards[0]?.email, undefined);
    const text = JSON.stringify(body);
    assert.equal(text.includes("read-token-test"), false);
    assert.equal(text.includes("ada@northwind.test"), false);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});

test("today.contactReadyToday is the day counter and newCardsFiled sums today's run rows", async () => {
  const redis = memoryRedis();
  const now = new Date("2026-11-19T18:30:00.000Z");
  const today = edmontonToday(now);
  assert.equal(today, "2026-11-19");
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 4, filedOn: today, filedToday: 11 });
  const runs = Array.from({ length: 21 }, (_, index) => ({
    at: new Date(Date.parse("2026-11-19T18:00:00.000Z") - index * 60_000).toISOString(),
    run: "always-on",
    outcome: index === 0 ? "skipped-hours" : "fired",
    modelCalls: 1,
    candidates: 1,
    cardsFiled: index === 0 ? 0 : 1,
    contactReady: 0,
    apolloSearches: 0,
    apolloReveals: 0,
    error: "",
    dollars: 0,
  }));
  runs.push({
    at: "2026-11-18T18:00:00.000Z",
    run: "always-on",
    outcome: "fired",
    modelCalls: 1,
    candidates: 4,
    cardsFiled: 9,
    contactReady: 4,
    apolloSearches: 0,
    apolloReveals: 0,
    error: "",
    dollars: 0,
  });
  redis.lists.set(HUNTER_RUNS_KEY, runs);
  useRedisClientForTests(redis);
  try {
    const body = await readHunterSnapshot(now);
    assert.equal(body.today.date, today);
    assert.equal(body.today.contactReadyToday, 11);
    assert.equal(body.today.newCardsFiled, 20);
    assert.equal(body.today.cardsFiled, 11);
    assert.equal(body.runs.length, 20);
    assert.equal(body.runs.reduce((sum, run) => sum + run.cardsFiled, 0), 19);
  } finally {
    useRedisClientForTests(null);
  }
});

test("today spend is the day's run lines, and the month counter stays on the cap", async () => {
  const redis = memoryRedis();
  const today = edmontonToday();
  const month = today.slice(0, 7);
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 0, filedOn: today, filedToday: 0 });
  await redis.set(spendCounterKey(month), "889");
  redis.lists.set(HUNTER_RUNS_KEY, [
    JSON.stringify({
      at: new Date().toISOString(),
      run: "always-on",
      outcome: "fired",
      modelCalls: 9,
      candidates: 12,
      cardsFiled: 0,
      contactReady: 0,
      apolloSearches: 0,
      apolloReveals: 0,
      error: "",
      model: "test",
      alarms: [],
      inputTokens: 1,
      outputTokens: 1,
      dollars: 0.017,
      estimatedDollars: 0,
      funnel: null,
    }),
  ]);
  useRedisClientForTests(redis);
  const previous = process.env.HUNTER_READ_TOKEN;
  process.env.HUNTER_READ_TOKEN = "read-token-test";
  try {
    const ok = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", { headers: { authorization: "Bearer read-token-test" } }),
    );
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { today: { spendActual: number }; month: { spendActual: number } };
    assert.equal(body.today.spendActual, 0.017);
    assert.equal(body.month.spendActual, 8.89);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});

test("Edmonton weeks run Monday to Sunday", () => {
  const tuesday = edmontonWeekRanges("2026-11-24");
  assert.equal(tuesday.weekStart, "2026-11-23");
  assert.deepEqual(tuesday.weekToDate, { start: "2026-11-23", end: "2026-11-24" });
  assert.deepEqual(tuesday.lastWeek, { start: "2026-11-16", end: "2026-11-22" });
  const monday = edmontonWeekRanges("2026-11-23");
  assert.deepEqual(monday.weekToDate, { start: "2026-11-23", end: "2026-11-23" });
  assert.equal(dateInRange("2026-11-22", monday.lastWeek.start, monday.lastWeek.end), true);
  assert.equal(dateInRange("2026-11-23", monday.lastWeek.start, monday.lastWeek.end), false);
  assert.equal(segmentIdFromQuery("campaign:energy|city:calgary"), "energy");
  assert.equal(segmentIdFromQuery("technology"), "");
});

test("weekly totals count cards, contact-ready names, and Edmonton run spend", () => {
  const ranges = edmontonWeekRanges("2026-11-24");
  const cards = [
    {
      org: "Range Co",
      domain: "range.example",
      filedOn: "2026-11-24",
      industry: "energy",
      buyerName: "Ada North",
      buyerTitle: "People lead",
      email: "ada@range.example",
      review: "approved",
      pipeline: "booked",
      lineage: { query: "campaign:energy" },
    },
    {
      org: "Peak Civic",
      domain: "peak.example",
      filedOn: "2026-11-18",
      industry: "healthcare",
      buyerName: "",
      buyerTitle: "Director",
      email: "skip@peak.example",
      review: "skipped",
      pipeline: "lost",
      lineage: { query: "campaign:healthcare" },
    },
    {
      org: "Old Mill",
      domain: "oldmill.example",
      filedOn: "2026-11-01",
      industry: "tech",
      review: "expired-unreviewed",
      lineage: { query: "campaign:tech" },
    },
  ] as Company[];
  const week = tallyOutcomeCards(cards, ranges.weekToDate.start, ranges.weekToDate.end);
  assert.equal(week.counts.cardsFiled, 1);
  assert.equal(week.counts.contactReady, 1);
  assert.equal(week.counts.reviewed.approved, 1);
  assert.equal(week.counts.sent, 1);
  assert.equal(week.counts.replied, 1);
  assert.equal(week.counts.booked, 1);
  assert.equal(week.cards[0]?.segment, "energy");
  assert.equal(week.cards[0]?.industry, "energy");
  assert.equal(week.cards[0]?.contactReady, true);
  assert.equal("email" in (week.cards[0] ?? {}), false);
  const last = tallyOutcomeCards(cards, ranges.lastWeek.start, ranges.lastWeek.end);
  assert.equal(last.counts.cardsFiled, 1);
  assert.equal(last.counts.contactReady, 0);
  assert.equal(last.counts.reviewed.skipped, 1);
  assert.equal(last.counts.lost, 1);
  assert.equal(last.bySegment[0]?.id, "healthcare");
  assert.equal(last.bySector[0]?.id, "healthcare");
  const at = "2026-11-24T18:00:00.000Z";
  const day = edmontonToday(new Date(at));
  const window = edmontonWeekRanges(day);
  const runs = tallyRunWindow([{ at, apolloReveals: 3, dollars: 0.125 }], window.weekToDate.start, window.weekToDate.end);
  assert.equal(runs.apolloEmailLookups, 3);
  assert.equal(runs.xaiSpend, 0.125);
  const earlier = tallyRunWindow([{ at, apolloReveals: 3, dollars: 0.125 }], window.lastWeek.start, window.lastWeek.end);
  assert.equal(earlier.apolloEmailLookups, 0);
  assert.equal(earlier.xaiSpend, 0);
});

test("read cards report the brief segment and profile hits, with an unassigned brief bucket", () => {
  const ranges = edmontonWeekRanges("2026-11-24");
  const cards = [
    {
      org: "Purpose Co",
      domain: "purpose.example",
      filedOn: "2026-11-24",
      industry: "tech",
      review: "approved",
      pipeline: "replied",
      profileHits: [
        { id: "purpose", label: "Purpose", sourceUrl: "https://purpose.example" },
        { id: "outdoor", label: "Outdoor", sourceUrl: "https://purpose.example" },
        { id: "not-a-signal", label: "Nope", sourceUrl: "https://purpose.example" },
        { id: "purpose", label: "Purpose again", sourceUrl: "https://purpose.example/team" },
      ],
      lineage: { query: "campaign:tech|queue:canada|brief:purpose" },
    },
    {
      org: "Fintech Co",
      domain: "fintech.example",
      filedOn: "2026-11-24",
      industry: "tech",
      review: "approved",
      pipeline: "booked",
      lineage: { query: "campaign:professional|queue:us|brief:q1-fintech" },
    },
    {
      org: "Bad Brief",
      domain: "bad-brief.example",
      filedOn: "2026-11-24",
      industry: "tech",
      review: "unreviewed",
      pipeline: "",
      lineage: { query: "campaign:tech|queue:canada|brief:Not_Valid" },
    },
    {
      org: "Old Energy",
      domain: "old-energy.example",
      filedOn: "2026-11-24",
      industry: "energy",
      review: "unreviewed",
      pipeline: "",
      lineage: { query: "campaign:energy|queue:canada" },
    },
  ] as Company[];
  const week = tallyOutcomeCards(cards, ranges.weekToDate.start, ranges.weekToDate.end);
  assert.equal(week.counts.cardsFiled, 4);
  assert.equal(week.bySegment.find((row) => row.id === "tech")?.cardsFiled, 2);
  assert.equal(week.bySegment.find((row) => row.id === "professional")?.cardsFiled, 1);
  assert.equal(week.bySegment.find((row) => row.id === "energy")?.cardsFiled, 1);
  assert.equal((week.bySegment.find((row) => row.id === "energy")?.label ?? "").length > 0, true);
  assert.equal(week.cards[0]?.segment, "tech");
  assert.equal(week.cards[0]?.queue, "canada");
  assert.equal(week.cards[0]?.briefSegment, "purpose");
  assert.deepEqual(week.cards[0]?.profileHits, ["purpose", "outdoor"]);
  assert.equal(week.cards.find((card) => card.org === "Fintech Co")?.briefSegment, "q1-fintech");
  assert.equal(week.cards.find((card) => card.org === "Bad Brief")?.briefSegment, null);
  assert.equal(week.cards.find((card) => card.org === "Old Energy")?.briefSegment, null);
  assert.deepEqual(week.cards.find((card) => card.org === "Old Energy")?.profileHits, []);
  assert.equal(week.cards.find((card) => card.org === "Old Energy")?.segment, "energy");
  assert.equal(week.cards.find((card) => card.org === "Old Energy")?.queue, "canada");
  const purpose = week.byBriefSegment.find((row) => row.id === "purpose");
  const fintech = week.byBriefSegment.find((row) => row.id === "q1-fintech");
  const unassigned = week.byBriefSegment.find((row) => row.id === "unassigned");
  assert.equal(purpose?.cardsFiled, 1);
  assert.equal(purpose?.label, "purpose");
  assert.equal(purpose?.replied, 1);
  assert.equal(fintech?.cardsFiled, 1);
  assert.equal(fintech?.label, "q1-fintech");
  assert.equal(fintech?.booked, 1);
  assert.equal(unassigned?.cardsFiled, 2);
  assert.equal(unassigned?.label, "Unassigned");
  assert.deepEqual(week.byBriefSegment.map((row) => row.id).sort(), ["purpose", "q1-fintech", "unassigned"]);
  assert.equal(week.byBriefSegment.some((row) => row.id === "not-a-signal"), false);
  assert.equal(week.byBriefSegment.some((row) => row.id === "tech"), false);
});

test("GET /api/hunter/read puts briefSegment and profileHits on each snapshot card", async () => {
  const previous = process.env.HUNTER_READ_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 0, filedOn: today, filedToday: 0 });
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      {
        id: "C-brief",
        org: "City Outdoor",
        domain: "city-outdoor.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 40,
        filedOn: today,
        pipeline: "",
        profileHits: [
          { id: "funding", label: "Funding", sourceUrl: "Apollo" },
          { id: "distributed", label: "Distributed", sourceUrl: "https://city-outdoor.example" },
        ],
        lineage: { method: "apollo-campaign", query: "campaign:tech|queue:cities|brief:ab-drive" },
      },
    ],
  });
  useRedisClientForTests(redis);
  process.env.HUNTER_READ_TOKEN = "read-token-test";
  try {
    const ok = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", { headers: { authorization: "Bearer read-token-test" } }),
    );
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as {
      cards: { org: string; status: string; score: number | null; segment: string; queue: string; briefSegment: string | null; profileHits: string[]; email?: string }[];
    };
    assert.equal(body.cards[0]?.org, "City Outdoor");
    assert.equal(body.cards[0]?.status, "unreviewed");
    assert.equal(body.cards[0]?.score, 40);
    assert.equal(body.cards[0]?.segment, "tech");
    assert.equal(body.cards[0]?.queue, "cities");
    assert.equal(body.cards[0]?.briefSegment, "ab-drive");
    assert.deepEqual(body.cards[0]?.profileHits, ["funding", "distributed"]);
    assert.equal(body.cards[0]?.email, undefined);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});

test("GET /api/hunter/read?view=weekly returns the Monday plan without emails", async () => {
  const previous = process.env.HUNTER_READ_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  const ranges = edmontonWeekRanges(today);
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 0, filedOn: today, filedToday: 0 });
  await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify({ ...freshCampaign("2026-11-16"), seenIds: ["org-1", "org-2"] }));
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      {
        id: "C-week",
        org: "Range Co",
        domain: "range.example",
        source: "hunter",
        filedOn: today,
        industry: "energy",
        buyerName: "Ada North",
        buyerTitle: "People lead",
        email: "ada@range.example",
        review: "unreviewed",
        lineage: { method: "apollo-campaign", query: "campaign:energy" },
      },
    ],
  });
  redis.lists.set(HUNTER_RUNS_KEY, [
    {
      at: `${today}T18:00:00.000Z`,
      run: "always-on",
      outcome: "fired",
      modelCalls: 1,
      candidates: 1,
      cardsFiled: 1,
      contactReady: 1,
      apolloSearches: 1,
      apolloReveals: 1,
      error: "",
      dollars: 0.2,
    },
  ]);
  useRedisClientForTests(redis);
  process.env.HUNTER_READ_TOKEN = "read-token-test";
  try {
    const denied = await handleHunterRead(new Request("https://unearthself.example/api/hunter/read?view=weekly"));
    assert.equal(denied.status, 401);
    const ok = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read?view=weekly", {
        headers: { authorization: "Bearer read-token-test" },
      }),
    );
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as {
      today: { date: string; cardsFiledToday: number; contactReadyToday: number };
      weekStart: string;
      previousWeek: { start: string; end: string };
      campaign: {
        segmentId: string;
        source: string;
        seenCount: number;
        split: { canada: number; us: number };
        splitReason: string;
        nextPage: { cities: number; canada: number; us: number };
        exhausted: { cities: boolean; canada: boolean; us: boolean };
      };
      weekToDate: { cardsFiled: number; contactReady: number; apolloEmailLookups: number; xaiSpend: number; reviewed: { unreviewed: number } };
      lastWeek: { cardsFiled: number };
      bySegment: { weekToDate: { id: string }[] };
      byBriefSegment: { weekToDate: { id: string; label: string; cardsFiled: number }[]; lastWeek: { id: string }[] };
      bySector: { weekToDate: { id: string }[] };
      methods: { method: string; filed: number }[];
      cards: { id?: string; segment: string; queue: string; briefSegment: string | null; profileHits: string[]; industry: string; contactReady: boolean; email?: string }[];
    };
    assert.equal(body.today.date, today);
    assert.equal(typeof body.today.cardsFiledToday, "number");
    assert.equal(typeof body.today.contactReadyToday, "number");
    assert.equal(body.weekStart, ranges.weekStart);
    assert.deepEqual(body.previousWeek, ranges.lastWeek);
    assert.equal(body.campaign.segmentId, "tech");
    assert.equal(body.campaign.source, "Build");
    assert.equal(body.campaign.seenCount, 2);
    assert.equal(body.campaign.split.canada, 38);
    assert.equal(body.campaign.split.us, 10);
    assert.equal(body.campaign.splitReason, "16 Alberta, 22 rest of Canada, and 10 United States, approved by Christopher 15 Dec 2026");
    assert.equal(body.campaign.nextPage.cities, 1);
    assert.deepEqual(body.campaign.exhausted, { cities: false, canada: false, us: false });
    assert.equal(body.weekToDate.cardsFiled, 1);
    assert.equal(body.weekToDate.contactReady, 1);
    assert.equal(body.weekToDate.reviewed.unreviewed, 1);
    assert.equal(body.weekToDate.apolloEmailLookups, 1);
    assert.equal(body.weekToDate.xaiSpend, 0.2);
    assert.equal(body.lastWeek.cardsFiled, 0);
    assert.equal(body.bySegment.weekToDate[0]?.id, "energy");
    assert.equal(body.byBriefSegment.weekToDate[0]?.id, "unassigned");
    assert.equal(body.bySector.weekToDate[0]?.id, "energy");
    assert.equal(body.cards[0]?.id, "C-week");
    assert.equal(body.cards[0]?.segment, "energy");
    assert.equal(body.cards[0]?.queue, "");
    assert.equal(body.cards[0]?.briefSegment, null);
    assert.deepEqual(body.cards[0]?.profileHits, []);
    assert.equal(body.cards[0]?.contactReady, true);
    assert.equal(body.cards[0]?.email, undefined);
    assert.equal(body.methods.find((method) => method.method === "apollo-campaign")?.filed, 1);
    const text = JSON.stringify(body);
    assert.equal(text.includes("ada@range.example"), false);
    assert.equal(text.includes("read-token-test"), false);
    assert.equal(text.includes("Ada North"), false);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});

test("POST /api/hunter/segment requires the write token, a real segment, and a reason", async () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(freshCampaign(today)));
  useRedisClientForTests(redis);
  const write = "hunter-write-token-0123456789abcd";
  const logs: string[] = [];
  const original = console.info;
  console.info = (line?: unknown) => {
    logs.push(String(line ?? ""));
  };
  const post = (body: unknown, token = write) =>
    handleHunterSegment(
      new Request("https://unearthself.example/api/hunter/segment", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      new Date(`${today}T18:30:00.000Z`),
    );
  try {
    delete process.env.HUNTER_WRITE_TOKEN;
    assert.equal((await post({ segmentId: "energy", reason: "Energy replies converted more often than technology." })).status, 401);
    process.env.HUNTER_WRITE_TOKEN = write;
    assert.equal((await post({ segmentId: "energy", reason: "Energy replies converted more often than technology." }, "wrong-token-0123456789abcdef")).status, 401);
    const get = await handleHunterSegment(new Request("https://unearthself.example/api/hunter/segment", { headers: { authorization: `Bearer ${write}` } }));
    assert.equal(get.status, 405);
    const badSegment = await post({ segmentId: "sales", reason: "Energy replies converted more often than technology." });
    assert.equal(badSegment.status, 400);
    assert.equal(((await badSegment.json()) as { field: string }).field, "segmentId");
    const short = await post({ segmentId: "energy", reason: "short" });
    assert.equal(short.status, 400);
    assert.equal(((await short.json()) as { field: string }).field, "reason");
    const ok = await post({ segmentId: "energy", reason: "Energy replies converted more often than technology." });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { switched: boolean; from: string; to: string; source: string; reason: string };
    assert.equal(body.switched, true);
    assert.equal(body.from, "tech");
    assert.equal(body.to, "energy");
    assert.equal(body.source, "Hunter's choice");
    assert.match(body.reason, /Energy replies converted/);
    const saved = JSON.parse(String(await redis.get(HUNTER_CAMPAIGN_KEY))) as {
      segmentId: string;
      segmentSource: string;
      switches: { from: string; to: string; reason: string; at: string }[];
      planNote: string;
      weights: { funding: number };
    };
    assert.equal(saved.segmentId, "energy");
    assert.equal(saved.segmentSource, "hunter");
    assert.equal(saved.switches.length, 1);
    assert.equal(saved.switches[0]?.from, "tech");
    assert.equal(saved.switches[0]?.to, "energy");
    assert.match(saved.planNote, /from tech to energy/);
    assert.equal(saved.weights.funding, freshCampaign(today).weights.funding);
    assert.match(logs.join("\n"), /segment-switch/);
    assert.match(logs.join("\n"), /"from":"tech"/);
    assert.match(logs.join("\n"), /"to":"energy"/);
    assert.equal(logs.join("\n").includes(write), false);
    const again = await post({ segmentId: "energy", reason: "Energy replies converted more often than technology." });
    const repeat = (await again.json()) as { switched: boolean };
    assert.equal(repeat.switched, false);
    const kept = JSON.parse(String(await redis.get(HUNTER_CAMPAIGN_KEY))) as { switches: unknown[] };
    assert.equal(kept.switches.length, 1);
  } finally {
    console.info = original;
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  }
});

const READ_TOKEN = "read-token-test";

type StoredCard = {
  id: string;
  org: string;
  domain: string;
  source?: string;
  review?: string;
  hunterScore?: number;
  filedOn?: string;
  scoutBatch?: string;
  email?: string;
  buyerName?: string;
  buyerTitle?: string;
  emailSource?: string;
  enrichment?: string;
  profileHits?: { sourceUrl: string }[];
};

type SnapshotCard = {
  id: string;
  org: string;
  domain: string;
  status: string;
  score: number | null;
  filedOn: string;
  email?: string;
  emailSource?: string;
  contactStatus?: string;
};

type SnapshotBody = {
  paused: boolean;
  today: { calls: number; cardsFiled: number };
  month: { spendActual: number };
  runs: unknown[];
  cards: SnapshotCard[];
  feed: {
    nightly: number;
    held: { total: number };
    fedTonight: { total: number };
    shortfall: { total: number; canada: number; unitedStates: number };
  };
  reveal: { cap: number; weekdaysLeft: number };
  total?: number;
  limit?: number;
  offset?: number;
  nextCursor?: string | null;
  date?: string | null;
};

function snapshotBook(): StoredCard[] {
  const companies: StoredCard[] = [];
  for (let i = 0; i < 205; i++) {
    const ready = i % 7 === 0;
    companies.push({
      id: `card-${i}`,
      org: `Org ${i}`,
      domain: `card-${i}.example`,
      source: "hunter",
      review: "unreviewed",
      hunterScore: 10 + (i % 5),
      filedOn: ready ? "2026-11-02" : "2026-11-01",
      email: `ada@card-${i}.example`,
      ...(ready
        ? {
            buyerName: "Ada North",
            buyerTitle: "People lead",
            emailSource: `https://card-${i}.example/team`,
            enrichment: "enriched",
            profileHits: [{ sourceUrl: `https://card-${i}.example/about` }],
          }
        : {}),
    });
  }
  companies.push(
    {
      id: "scout-batch",
      org: "Scout Batch",
      domain: "scout-batch.example",
      source: "scout",
      scoutBatch: "2026-11-18",
      email: "ada@scout-batch.example",
    },
    {
      id: "blank-filed",
      org: "Blank Filed",
      domain: "blank-filed.example",
      source: "hunter",
      filedOn: "",
      scoutBatch: "2026-11-18",
      hunterScore: 4,
      email: "ada@blank-filed.example",
    },
    {
      id: "hand-scored",
      org: "Hand Scored",
      domain: "hand-scored.example",
      source: "hand",
      hunterScore: 8,
      filedOn: "2026-11-18",
      email: "ada@hand-scored.example",
    },
    {
      id: "hand-skip",
      org: "Hand Skip",
      domain: "hand-skip.example",
      source: "hand",
      email: "ada@hand-skip.example",
    },
  );
  return companies;
}

function shownFiledOn(company: StoredCard) {
  return company.filedOn ?? company.scoutBatch ?? "";
}

function isListed(company: StoredCard) {
  return company.source === "hunter" || company.source === "scout" || company.hunterScore != null;
}

function orderedDomains(companies: StoredCard[], date?: string) {
  const rows = companies
    .map((company, index) => ({ company, index }))
    .filter(({ company }) => isListed(company))
    .filter(({ company }) => date == null || shownFiledOn(company) === date);
  const ready = rows.filter(({ company }) => contactStatus(company) === "contact-ready");
  const rest = rows.filter(({ company }) => contactStatus(company) !== "contact-ready");
  return [...ready, ...rest].map(({ company }) => company.domain);
}

function readSnapshot(params: Record<string, string> = {}, token: string | null = READ_TOKEN) {
  const url = new URL("https://unearthself.example/api/hunter/read");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const headers = token == null ? undefined : { authorization: `Bearer ${token}` };
  return handleHunterRead(new Request(url, { headers }));
}

async function withBook(run: (companies: StoredCard[]) => Promise<void>) {
  const previous = process.env.HUNTER_READ_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  const companies = snapshotBook();
  await redis.set(HUNTER_KEY, { paused: true, callsOn: today, callsToday: 3, filedOn: today, filedToday: 2 });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
  let writes = 0;
  const countWrite = () => {
    writes += 1;
  };
  redis.set = async () => {
    countWrite();
    return "OK";
  };
  redis.del = async () => {
    countWrite();
    return 1;
  };
  redis.incr = async () => {
    countWrite();
    return 1;
  };
  redis.decr = async () => {
    countWrite();
    return 0;
  };
  redis.incrby = async () => {
    countWrite();
    return 0;
  };
  redis.lpush = async () => {
    countWrite();
    return 1;
  };
  redis.ltrim = async () => {
    countWrite();
    return "OK";
  };
  redis.eval = async () => {
    countWrite();
    return 0;
  };
  useRedisClientForTests(redis);
  process.env.HUNTER_READ_TOKEN = READ_TOKEN;
  try {
    await run(companies);
    assert.equal(writes, 0);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
}

const CARD_KEYS = [
  "briefSegment",
  "consentGaps",
  "contactStatus",
  "domain",
  "emailProvenance",
  "emailSource",
  "filedOn",
  "fitBand",
  "id",
  "org",
  "pipeline",
  "place",
  "profileHits",
  "queue",
  "reason",
  "score",
  "scoreParts",
  "segment",
  "status",
];

test("GET /api/hunter/read keeps the 40-card snapshot when no page params are sent", async () => {
  await withBook(async (companies) => {
    const expected = orderedDomains(companies);
    assert.ok(expected.length > 200);
    assert.equal(contactStatus(companies[0]!), "contact-ready");
    assert.equal(contactStatus(companies[1]!), "no-contact");
    const plain = await readSnapshot();
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get("cache-control"), "no-store");
    const body = (await plain.json()) as SnapshotBody;
    assert.deepEqual(Object.keys(body).sort(), ["cards", "expiredBook", "feed", "month", "paused", "reveal", "runs", "today"]);
    assert.equal(body.feed.nightly, 48);
    assert.equal(typeof body.feed.held.total, "number");
    assert.equal(typeof body.feed.fedTonight.total, "number");
    assert.equal(typeof body.feed.shortfall.total, "number");
    assert.equal(typeof body.feed.shortfall.canada, "number");
    assert.equal(typeof body.feed.shortfall.unitedStates, "number");
    assert.equal(typeof body.reveal.cap, "number");
    assert.equal(typeof body.reveal.weekdaysLeft, "number");
    assert.equal(body.paused, true);
    assert.equal(body.today.calls, 3);
    assert.equal(body.today.cardsFiled, 2);
    assert.equal(body.cards.length, 40);
    assert.deepEqual(
      body.cards.map((card) => card.domain),
      expected.slice(0, 40),
    );
    assert.equal(body.cards[0]?.contactStatus, "contact-ready");
    assert.deepEqual(Object.keys(body.cards[0] ?? {}).sort(), CARD_KEYS);
    const personal = ["buyerEmail", "buyerName", "buyerTitle", "email"];
    const leaked = body.cards.flatMap((card) => personal.filter((key) => Object.hasOwn(card, key)));
    assert.deepEqual(leaked, []);
    assert.equal(body.cards.every((card) => !String(card.emailSource ?? "").includes("@")), true);
    assert.equal(body.cards[0]?.email, undefined);
    assert.equal(JSON.stringify(body).includes("ada@"), false);
    assert.equal(JSON.stringify(body).includes("Ada North"), false);
    assert.equal(JSON.stringify(body).includes(READ_TOKEN), false);
    const named = await readSnapshot({ view: "snapshot" });
    assert.deepEqual(await named.json(), body);
    const samePage = (await (await readSnapshot({ limit: "40" })).json()) as SnapshotBody;
    assert.deepEqual(samePage.cards, body.cards);
    assert.equal(samePage.total, expected.length);
    assert.equal(samePage.limit, 40);
    assert.equal(samePage.offset, 0);
    assert.equal(typeof samePage.nextCursor, "string");
    assert.equal(samePage.date, null);
  });
});

test("cursor and offset pagination read every snapshot card once", async () => {
  await withBook(async (companies) => {
    const expected = orderedDomains(companies);
    const domains: string[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null;
    let total = 0;
    let finished = false;
    for (let step = 0; step < 20 && !finished; step++) {
      const params: Record<string, string> = { limit: "80" };
      if (cursor) params.cursor = cursor;
      const response = await readSnapshot(params);
      assert.equal(response.status, 200);
      const body = (await response.json()) as SnapshotBody;
      total = body.total ?? -1;
      domains.push(...body.cards.map((card) => card.domain));
      assert.equal(body.cards.some((card) => card.domain === "hand-skip.example"), false);
      assert.equal(JSON.stringify(body).includes("ada@"), false);
      if (!body.nextCursor) {
        finished = true;
        break;
      }
      assert.equal(cursors.has(body.nextCursor), false);
      cursors.add(body.nextCursor);
      cursor = body.nextCursor;
    }
    assert.equal(finished, true);
    assert.equal(total, expected.length);
    assert.equal(new Set(domains).size, domains.length);
    assert.deepEqual(domains, expected);
    const byOffset: string[] = [];
    for (let offset = 0; offset < expected.length + 80; offset += 80) {
      const response = await readSnapshot({ limit: "80", offset: String(offset) });
      assert.equal(response.status, 200);
      const body = (await response.json()) as SnapshotBody;
      assert.equal(body.offset, offset);
      assert.equal(body.limit, 80);
      byOffset.push(...body.cards.map((card) => card.domain));
      if (!body.nextCursor) break;
    }
    assert.deepEqual(byOffset, expected);
    const capped = (await (await readSnapshot({ limit: "200" })).json()) as SnapshotBody;
    assert.equal(capped.cards.length, 200);
    assert.equal(capped.limit, 200);
    assert.equal(typeof capped.nextCursor, "string");
    const rest = (await (await readSnapshot({ limit: "200", cursor: capped.nextCursor ?? "" })).json()) as SnapshotBody;
    assert.deepEqual(
      [...capped.cards, ...rest.cards].map((card) => card.domain),
      expected,
    );
    assert.equal(rest.nextCursor, null);
    const past = (await (await readSnapshot({ offset: "10000" })).json()) as SnapshotBody;
    assert.deepEqual(past.cards, []);
    assert.equal(past.total, expected.length);
    assert.equal(past.nextCursor, null);
  });
});

test("GET /api/hunter/read?date=YYYY-MM-DD returns that filedOn only", async () => {
  await withBook(async (companies) => {
    const day = "2026-11-18";
    const expected = orderedDomains(companies, day);
    assert.deepEqual(expected, ["scout-batch.example", "hand-scored.example"]);
    const page = await readSnapshot({ date: day, limit: "1" });
    assert.equal(page.status, 200);
    const first = (await page.json()) as SnapshotBody;
    assert.equal(first.date, day);
    assert.equal(first.total, expected.length);
    assert.equal(first.cards.length, 1);
    assert.equal(first.cards[0]?.domain, expected[0]);
    assert.equal(first.cards[0]?.filedOn, day);
    assert.equal(typeof first.nextCursor, "string");
    const second = (await (await readSnapshot({ date: day, limit: "1", cursor: first.nextCursor ?? "" })).json()) as SnapshotBody;
    assert.equal(second.cards[0]?.domain, expected[1]);
    assert.equal(second.cards[0]?.filedOn, day);
    assert.equal(second.nextCursor, null);
    const november = orderedDomains(companies, "2026-11-02");
    assert.ok(november.length > 10);
    const walked: string[] = [];
    let cursor: string | null = null;
    for (let step = 0; step < 10; step++) {
      const params: Record<string, string> = { date: "2026-11-02", limit: "10" };
      if (cursor) params.cursor = cursor;
      const body = (await (await readSnapshot(params)).json()) as SnapshotBody;
      assert.equal(body.cards.every((card) => card.filedOn === "2026-11-02"), true);
      walked.push(...body.cards.map((card) => card.domain));
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    assert.equal(new Set(walked).size, walked.length);
    assert.deepEqual(walked, november);
    const other = await readSnapshot({ date: "2026-11-01", cursor: first.nextCursor ?? "" });
    assert.equal(other.status, 400);
    assert.equal(((await other.json()) as { field: string }).field, "cursor");
    const empty = (await (await readSnapshot({ date: "2020-01-01" })).json()) as SnapshotBody;
    assert.deepEqual(empty.cards, []);
    assert.equal(empty.total, 0);
    assert.equal(empty.nextCursor, null);
    for (const date of ["2026-11-31", "2026-02-29", "2026-13-01", "11-18-2026", "2026-11-18T00:00:00"]) {
      const bad = await readSnapshot({ date });
      assert.equal(bad.status, 400);
      assert.equal(((await bad.json()) as { error: string; field: string }).field, "date");
      assert.equal(bad.headers.get("cache-control"), "no-store");
    }
  });
});

test("snapshot page params keep the read token and reject an oversized page", async () => {
  await withBook(async () => {
    const missing = await readSnapshot({ limit: "10", date: "2026-11-01" }, null);
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("cache-control"), "no-store");
    const wrong = await readSnapshot({ limit: "200", cursor: "not-a-cursor" }, "wrong-token");
    assert.equal(wrong.status, 401);
    const oversizeHidden = await readSnapshot({ limit: "201" }, null);
    assert.equal(oversizeHidden.status, 401);
    const posted = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read?limit=10", {
        method: "POST",
        headers: { authorization: `Bearer ${READ_TOKEN}` },
      }),
    );
    assert.equal(posted.status, 405);
    for (const limit of ["201", "0", "00", "-1", "1.5", "nope", ""]) {
      const bad = await readSnapshot({ limit });
      assert.equal(bad.status, 400, limit);
      const payload = (await bad.json()) as { error: string; field: string };
      assert.equal(payload.error, "invalid");
      assert.equal(payload.field, "limit");
      if (limit !== "") assert.equal(JSON.stringify(payload).includes(limit), false);
    }
    for (const offset of ["-1", "1.5", "nope", ""]) {
      const bad = await readSnapshot({ offset });
      assert.equal(bad.status, 400);
      assert.equal(((await bad.json()) as { field: string }).field, "offset");
    }
    const both = await readSnapshot({ cursor: "abc", offset: "1" });
    assert.equal(both.status, 400);
    assert.equal(((await both.json()) as { field: string }).field, "offset");
    const badCursor = await readSnapshot({ cursor: "not-a-real-cursor" });
    assert.equal(badCursor.status, 400);
    assert.equal(((await badCursor.json()) as { field: string }).field, "cursor");
    assert.equal(badCursor.headers.get("cache-control"), "no-store");
    const ok = await readSnapshot({ limit: "1" });
    assert.equal(ok.status, 200);
    const text = JSON.stringify(await ok.json());
    assert.equal(text.includes(READ_TOKEN), false);
    assert.equal(text.includes("ada@"), false);
  });
});

test("a read card id is accepted by POST /api/hunter/archer, and a test card filed today stays out", async () => {
  const previousRead = process.env.HUNTER_READ_TOKEN;
  const previousWrite = process.env.ARCHER_WRITE_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  const archerToken = "a".repeat(32);
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 0, filedOn: today, filedToday: 0 });
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      {
        id: "C-round",
        org: "Northwind Example",
        domain: "northwind.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 40,
        filedOn: today,
      },
      {
        id: "C-test-today",
        org: "Staff Test",
        domain: "staff-test.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 99,
        filedOn: today,
        isTestCard: true,
      },
    ],
  });
  useRedisClientForTests(redis);
  process.env.HUNTER_READ_TOKEN = READ_TOKEN;
  process.env.ARCHER_WRITE_TOKEN = archerToken;
  try {
    const missing = await handleHunterRead(new Request("https://unearthself.example/api/hunter/read"));
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("cache-control"), "no-store");
    const wrong = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", { headers: { authorization: "Bearer wrong-token" } }),
    );
    assert.equal(wrong.status, 401);
    const ok = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", { headers: { authorization: `Bearer ${READ_TOKEN}` } }),
    );
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as {
      today: { cardsFiledToday: number };
      cards: {
        id: string;
        org: string;
        domain: string;
        status: string;
        score: number | null;
        filedOn: string;
        pipeline: string;
        reason: string;
        fitBand: string;
        segment: string;
        queue: string;
        briefSegment: string | null;
        profileHits: string[];
        contactStatus: string;
        scoreParts: unknown;
        email?: string;
      }[];
    };
    assert.equal(body.today.cardsFiledToday, 1);
    assert.equal(body.cards.length, 1);
    assert.deepEqual(body.cards[0], {
      id: "C-round",
      org: "Northwind Example",
      domain: "northwind.example",
      status: "unreviewed",
      score: 40,
      filedOn: today,
      pipeline: "",
      place: "",
      consentGaps: ["country"],
      emailSource: "",
      emailProvenance: { kind: "" },
      reason: "",
      fitBand: "",
      segment: "",
      queue: "",
      briefSegment: null,
      profileHits: [],
      contactStatus: "no-contact",
      scoreParts: null,
    });
    assert.equal(body.cards.some((card) => card.id === "C-test-today" || card.domain === "staff-test.example"), false);
    assert.equal(JSON.stringify(body).includes("staff-test.example"), false);
    const dated = await handleHunterRead(
      new Request(`https://unearthself.example/api/hunter/read?date=${today}&limit=10`, {
        headers: { authorization: `Bearer ${READ_TOKEN}` },
      }),
    );
    assert.equal(dated.status, 200);
    const page = (await dated.json()) as { cards: { id: string; domain: string }[] };
    assert.deepEqual(
      page.cards.map((card) => card.id),
      ["C-round"],
    );
    const weekly = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read?view=weekly", {
        headers: { authorization: `Bearer ${READ_TOKEN}` },
      }),
    );
    assert.equal(weekly.status, 200);
    const week = (await weekly.json()) as { cards: { id: string; domain: string }[] };
    assert.deepEqual(
      week.cards.map((card) => card.id),
      ["C-round"],
    );
    const denied = await handleArcherFacts(
      new Request("https://unearthself.example/api/hunter/archer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cardId: body.cards[0]?.id }),
      }),
    );
    assert.equal(denied.status, 401);
    const bad = await handleArcherFacts(
      new Request("https://unearthself.example/api/hunter/archer", {
        method: "POST",
        headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
        body: JSON.stringify({ cardId: body.cards[0]?.id }),
      }),
    );
    assert.equal(bad.status, 401);
    const posted = await handleArcherFacts(
      new Request("https://unearthself.example/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${archerToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: body.cards[0]?.id,
          facts: [
            {
              sourceUrl: "https://northwind.example/about",
              fetchedOn: "2026-11-01",
              snippet: "Northwind Example publishes a short about page for visitors.",
            },
          ],
        }),
      }),
    );
    assert.equal(posted.status, 200);
    const accepted = (await posted.json()) as { ok?: boolean; cardId?: string; error?: string };
    assert.equal(accepted.ok, true);
    assert.equal(accepted.cardId, "C-round");
    assert.equal(accepted.error, undefined);
  } finally {
    useRedisClientForTests(null);
    if (previousRead == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previousRead;
    if (previousWrite == null) delete process.env.ARCHER_WRITE_TOKEN;
    else process.env.ARCHER_WRITE_TOKEN = previousWrite;
  }
});

test("the read route place is the location and carries no contact data", async () => {
  const previous = process.env.HUNTER_READ_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 0, filedOn: today, filedToday: 0 });
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      {
        id: "C-place",
        org: "Range Co",
        domain: "range.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 40,
        filedOn: today,
        place: "Austin, Texas, United States",
        email: "ada@range.example",
        buyerName: "Ada North",
        buyerTitle: "Head of People +1-555-0100",
        emailSource: "Apollo",
        apolloPersonId: "person-9",
      },
    ],
  });
  useRedisClientForTests(redis);
  process.env.HUNTER_READ_TOKEN = READ_TOKEN;
  try {
    const response = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", {
        headers: { authorization: `Bearer ${READ_TOKEN}` },
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      cards: {
        place?: string;
        email?: string;
        buyerName?: string;
        emailSource?: string;
        emailProvenance?: { kind?: string; apolloPersonId?: string };
      }[];
    };
    const card = body.cards[0];
    assert.equal(card?.place, "Austin, Texas, United States");
    const dumped = JSON.stringify(card);
    for (const bit of ["ada@range.example", "Ada North", "+1-555-0100", "Head of People"]) {
      assert.equal(card?.place?.includes(bit), false);
      assert.equal(dumped.includes(bit), false);
    }
    for (const bit of ["person-9", "Apollo"]) {
      assert.equal(card?.place?.includes(bit), false);
    }
    assert.equal(card?.email, undefined);
    assert.equal(card?.buyerName, undefined);
    assert.equal(card?.emailSource, "Apollo");
    assert.equal(card?.emailProvenance?.kind, "apollo-reveal");
    assert.equal(card?.emailProvenance?.apolloPersonId, "person-9");
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});

test("the snapshot shows where an email came from and leaves the address out", async () => {
  const previous = process.env.HUNTER_READ_TOKEN;
  const redis = memoryRedis();
  const today = edmontonToday();
  await redis.set(HUNTER_KEY, { paused: false, callsOn: today, callsToday: 0, filedOn: today, filedToday: 0 });
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [
      {
        id: "C-apollo",
        org: "Range Co",
        domain: "range.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 40,
        filedOn: today,
        place: "Calgary, Alberta, Canada",
        email: "ada@range.example",
        buyerName: "Ada North",
        buyerTitle: "Head of People",
        emailSource: "Apollo",
        contactSource: "Apollo",
        apolloPersonId: "person-9",
        contactRetrievedOn: "2026-12-01",
        apolloUpdatedOn: "2026-06-01",
        apolloCheckedOn: "2026-12-01",
        fieldSources: { email: { url: "", via: "Apollo", seenOn: "2026-12-01", sourceDate: "2026-06-01" } },
      },
      {
        id: "C-site",
        org: "Site Co",
        domain: "site.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 30,
        filedOn: today,
        email: "ada@site.example",
        buyerName: "Ada North",
        buyerTitle: "People Lead",
        emailSource: "https://site.example/team",
        contactSource: "Public page",
        fieldSources: { email: { url: "https://site.example/team", via: "Public page", seenOn: "2026-11-02" } },
      },
      {
        id: "C-other",
        org: "Other Co",
        domain: "other.example",
        source: "hunter",
        review: "unreviewed",
        hunterScore: 20,
        filedOn: today,
        email: "ada@other.example",
        emailSource: "desk",
      },
    ],
  });
  useRedisClientForTests(redis);
  process.env.HUNTER_READ_TOKEN = READ_TOKEN;
  try {
    const response = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", {
        headers: { authorization: `Bearer ${READ_TOKEN}` },
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      cards: {
        id: string;
        email?: string;
        emailSource?: string;
        emailProvenance?: {
          kind?: string;
          contactSource?: string;
          via?: string;
          url?: string;
          seenOn?: string;
          sourceDate?: string;
          contactRetrievedOn?: string;
          apolloUpdatedOn?: string;
          apolloCheckedOn?: string;
          apolloPersonId?: string;
        };
      }[];
    };
    const dumped = JSON.stringify(body);
    for (const bit of ["ada@range.example", "ada@site.example", "ada@other.example", "Ada North", "Head of People"]) {
      assert.equal(dumped.includes(bit), false);
    }
    const apollo = body.cards.find((card) => card.id === "C-apollo");
    const site = body.cards.find((card) => card.id === "C-site");
    const other = body.cards.find((card) => card.id === "C-other");
    assert.equal(apollo?.emailSource, "Apollo");
    assert.deepEqual(apollo?.emailProvenance, {
      kind: "apollo-reveal",
      contactSource: "Apollo",
      via: "Apollo",
      seenOn: "2026-12-01",
      sourceDate: "2026-06-01",
      contactRetrievedOn: "2026-12-01",
      apolloUpdatedOn: "2026-06-01",
      apolloCheckedOn: "2026-12-01",
      apolloPersonId: "person-9",
    });
    assert.equal(site?.emailSource, "https://site.example/team");
    assert.deepEqual(site?.emailProvenance, {
      kind: "site",
      contactSource: "Public page",
      via: "Public page",
      url: "https://site.example/team",
      seenOn: "2026-11-02",
    });
    assert.equal(other?.emailSource, "desk");
    assert.deepEqual(other?.emailProvenance, { kind: "other" });
    assert.equal(apollo?.email, undefined);
    assert.equal(site?.email, undefined);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});
