import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { ARCHER_FACT_RETURN, handleArcherFacts } from "./archer-facts.ts";
import { ARCHER_WAKE_ENV } from "./archer-wake.ts";
import { leadOnDefaultView } from "./coco-draft.ts";
import { isSourcedFact, NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
import {
  approvableLetter,
  archerPredraftWake,
  needsArcherResearch,
  predraftCounterKey,
  predraftFiledLeads,
  predraftWakeTarget,
  PREDRAFT_LOOKBACK_DAYS,
} from "./coco-predraft.ts";
import { HUNTER_OUTREACH_KEY, OUTREACH_SEND_ENABLED, type OutreachRecord, type WakeFetch } from "./hunter-outreach.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { edmontonToday, type Company } from "./lead-score.ts";

const TODAY = "2026-12-01";
const WRITE = "w".repeat(32);
const ARCHER_TOKEN = "a".repeat(32);
const HOOK = "The about page names a leadership offsite.";

function shiftDay(iso: string, days: number) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(iso);
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  return new Date(utc).toISOString().slice(0, 10);
}

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? `${partial.id}.example`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    whySources: [{ url: "https://northwind.example/about", label: "About" }],
    hook: "hook" in partial ? partial.hook : undefined,
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People Lead",
    email: partial.email ?? `ada@${partial.id}.example`,
    emailSource: partial.emailSource ?? "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: partial.status ?? "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "unreviewed",
    hunterScore: partial.hunterScore ?? 70,
    filedOn: partial.filedOn,
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: "place" in partial ? partial.place : "Calgary, Alberta, Canada",
    cocoDraft: partial.cocoDraft,
    cardFlags: partial.cardFlags,
    signals: partial.signals,
    facts: partial.facts,
    profileHits: partial.profileHits,
  };
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Record<string, string>>();
  const redis = {
    hashes,
    async get<T>(key: string): Promise<T | null> {
      return values.has(key) ? (values.get(key) as T) : null;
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
    async incr(key: string) {
      const next = Number(values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
    async decr(key: string) {
      const next = Number(values.get(key) ?? 0) - 1;
      values.set(key, next);
      return next;
    },
    async incrby(key: string, amount: number) {
      const next = Number(values.get(key) ?? 0) + amount;
      values.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[], args: string[]) {
      if (values.get(keys[0] ?? "") === args[0]) {
        values.delete(keys[0] ?? "");
        return 1;
      }
      return 0;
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
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async lpush() {
      return 1;
    },
    async ltrim() {
      return "OK";
    },
    async lrange() {
      return [];
    },
  };
  return redis;
}

function use(redis: ReturnType<typeof memoryRedis>) {
  useRedisClientForTests(redis as unknown as LeadsRedis);
  return redis;
}

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

function readRecord(redis: ReturnType<typeof memoryRedis>, cardId: string): OutreachRecord | null {
  const raw = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[cardId];
  if (!raw) return null;
  return JSON.parse(raw) as OutreachRecord;
}

type WakeCall = { url: string; cardId: string };

function wakeFetch(calls: WakeCall[]): WakeFetch {
  return async (url, init) => {
    const body = JSON.parse(init.body) as { cardId?: string };
    calls.push({ url, cardId: body.cardId ?? "" });
    return { status: 202 };
  };
}

function skipped(cardId: string) {
  return JSON.stringify({
    cardId,
    touches: 0,
    events: [],
    draftSkipped: { reason: NEEDS_RESEARCH_REASON, touch: 1, at: "2026-12-01T00:00:00.000Z" },
  });
}

describe("archer predraft", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};
  const envKeys = [
    "HUNTER_WRITE_TOKEN",
    "COCO_DRAFT_WEBHOOK_URL",
    "COCO_DRAFT_WEBHOOK_KEY",
    "COCO_DRAFT_WEBHOOK_HEADER",
    ARCHER_WAKE_ENV.url,
    ARCHER_WAKE_ENV.key,
    ARCHER_WAKE_ENV.header,
    ARCHER_FACT_RETURN.tokenEnv,
  ];

  beforeEach(() => {
    for (const key of envKeys) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
    process.env.HUNTER_WRITE_TOKEN = WRITE;
  });

  afterEach(() => {
    useRedisClientForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("a needs-research card with a verified contact wakes Archer, and one without is unchanged", async () => {
    assert.equal(OUTREACH_SEND_ENABLED, false);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    assert.equal(PREDRAFT_LOOKBACK_DAYS, 7);
    assert.equal(predraftWakeTarget().name, "coco");
    assert.equal(archerPredraftWake.name, "archer");
    const verified = company({ id: "verified", filedOn: TODAY, hunterScore: 80 });
    const fresh = company({ id: "fresh", filedOn: TODAY, hunterScore: 60 });
    const plain = company({
      id: "plain",
      filedOn: TODAY,
      emailSource: "guessed",
      hunterScore: 90,
    });
    const sourced = company({
      id: "sourced",
      filedOn: TODAY,
      hook: { text: HOOK, sourceUrl: "https://northwind.example/about", sourceDate: "2026-11-01", kind: "offsite" },
    });
    const stale = company({ id: "stale", filedOn: shiftDay(TODAY, -PREDRAFT_LOOKBACK_DAYS), hunterScore: 99 });
    assert.equal(needsArcherResearch(verified), true);
    assert.equal(needsArcherResearch(plain), false);
    assert.equal(needsArcherResearch(sourced), false);
    const redis = use(memoryRedis());
    await seed(redis, [verified, fresh, plain, sourced, stale]);
    await redis.hset(HUNTER_OUTREACH_KEY, { verified: skipped("verified"), plain: skipped("plain") });
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    const calls: WakeCall[] = [];
    const result = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(calls) });
    const archer = calls.filter((call) => call.url === "https://hooks.example/archer").map((call) => call.cardId);
    const coco = calls.filter((call) => call.url === "https://hooks.example/coco").map((call) => call.cardId);
    assert.deepEqual(archer.sort(), ["fresh", "verified"]);
    assert.deepEqual(coco, ["sourced"]);
    assert.equal(archer.includes("plain"), false);
    assert.equal(archer.includes("stale"), false);
    assert.deepEqual(result.drafted, ["sourced"]);
    assert.deepEqual(result.needsResearch.sort(), ["fresh"]);
    assert.equal(readRecord(redis, "verified")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    assert.equal(typeof readRecord(redis, "verified")?.archerWokenAt, "string");
    assert.equal(readRecord(redis, "fresh")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    assert.equal(readRecord(redis, "plain")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    assert.equal(readRecord(redis, "plain")?.archerWokenAt, undefined);
    assert.equal(readRecord(redis, "stale"), null);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const sourcedCard = book?.companies.find((item) => item.id === "sourced");
    assert.equal(sourcedCard?.cocoDraft, "pending");
    assert.notEqual(sourcedCard?.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(sourcedCard ?? sourced), false);
    assert.equal(leadOnDefaultView({ ...(sourcedCard ?? sourced), cocoDraft: "checked" }), true);
    const again: WakeCall[] = [];
    await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(again) });
    assert.deepEqual(again, []);
  });

  test("today's needs-research card takes the last cap slot before an older one", async () => {
    const redis = use(memoryRedis());
    const todayCard = company({ id: "today-card", filedOn: TODAY, hunterScore: 10 });
    const older = company({ id: "older-card", filedOn: shiftDay(TODAY, -1), hunterScore: 99 });
    await seed(redis, [older, todayCard]);
    await redis.set(predraftCounterKey(TODAY), HUNTER_DAILY_CARD_TARGET - 1);
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    const calls: WakeCall[] = [];
    const result = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(calls) });
    assert.deepEqual(
      calls.map((call) => call.cardId),
      ["today-card"],
    );
    assert.equal(result.stopped, "cap");
    assert.equal(readRecord(redis, "older-card"), null);
    assert.equal(await redis.get(predraftCounterKey(TODAY)), HUNTER_DAILY_CARD_TARGET);
  });

  test("a sourced fact pack makes the card eligible and hands it to Coco", async () => {
    const route = readFileSync(new URL("../routes/api.hunter.archer.ts", import.meta.url), "utf8");
    const gate = readFileSync(new URL("./coco-draft.ts", import.meta.url), "utf8");
    const predraft = readFileSync(new URL("./coco-predraft.ts", import.meta.url), "utf8");
    assert.equal(route.includes("Route: /api/hunter/archer"), true);
    assert.equal(route.includes("Header name: Authorization"), true);
    assert.equal(route.includes("ARCHER_WRITE_TOKEN"), true);
    assert.equal(ARCHER_FACT_RETURN.method, "POST");
    assert.equal(ARCHER_FACT_RETURN.route, "/api/hunter/archer");
    assert.equal(ARCHER_FACT_RETURN.authHeader, "Authorization");
    assert.equal(ARCHER_FACT_RETURN.tokenEnv, "ARCHER_WRITE_TOKEN");
    assert.equal(gate.includes('return company.cocoDraft === "checked"'), true);
    assert.equal(predraft.includes("colour: false"), true);
    const redis = use(memoryRedis());
    const hooked = company({ id: "hooked", filedOn: TODAY });
    const signalled = company({ id: "signalled", filedOn: TODAY, org: "Harbor Example" });
    await seed(redis, [hooked, signalled]);
    const marked = await predraftFiledLeads({ today: TODAY, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(marked.needsResearch.sort(), ["hooked", "signalled"]);
    assert.equal(readRecord(redis, "hooked")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const denied = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cardId: "hooked" }),
      }),
    );
    assert.equal(denied.status, 401);
    const calls: WakeCall[] = [];
    const posted = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "hooked",
          hook: {
            text: HOOK,
            sourceUrl: "https://northwind.example/about",
            sourceDate: "2026-11-01",
            kind: "offsite",
          },
        }),
      }),
      wakeFetch(calls),
    );
    assert.equal(posted.status, 200);
    const body = (await posted.json()) as { sourced?: boolean; coco?: string };
    assert.equal(body.sourced, true);
    assert.equal(body.coco, "woken");
    const signalPost = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "signalled",
          signals: [
            {
              note: "Harbor Example named a spring leadership week for its managers.",
              sourceUrl: "https://harbor.example/news",
              date: "2026-11-02",
              kind: "win",
            },
          ],
        }),
      }),
      wakeFetch(calls),
    );
    assert.equal(signalPost.status, 200);
    const signalBody = (await signalPost.json()) as { sourced?: boolean; coco?: string };
    assert.equal(signalBody.sourced, true);
    assert.equal(signalBody.coco, "woken");
    assert.deepEqual(
      calls.map((call) => call.cardId),
      ["hooked", "signalled"],
    );
    assert.deepEqual(
      calls.map((call) => call.url),
      ["https://hooks.example/coco", "https://hooks.example/coco"],
    );
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const hookedCard = book?.companies.find((item) => item.id === "hooked");
    const signalCard = book?.companies.find((item) => item.id === "signalled");
    assert.ok(hookedCard);
    assert.ok(signalCard);
    assert.equal(isSourcedFact(hookedCard), true);
    assert.equal(isSourcedFact(signalCard), true);
    assert.ok(approvableLetter(hookedCard));
    assert.ok(approvableLetter(signalCard));
    assert.equal(hookedCard.hook?.text, HOOK);
    assert.equal(hookedCard.facts?.some((fact) => fact.snippet === HOOK), true);
    assert.equal(readRecord(redis, "hooked")?.draftSkipped, undefined);
    assert.equal(readRecord(redis, "hooked")?.drafts?.["1"]?.humanizerPass, false);
    assert.equal((readRecord(redis, "hooked")?.drafts?.["1"]?.body ?? "").includes(HOOK.replace(/\.$/, "")), true);
    assert.equal(hookedCard.cocoDraft, "pending");
    assert.notEqual(hookedCard.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(hookedCard), false);
    assert.equal(leadOnDefaultView({ ...hookedCard, cocoDraft: "checked" }), true);
  });

  test("a fact pack with no sourced fact leaves the card ineligible for a hooked letter", async () => {
    const redis = use(memoryRedis());
    const card = company({ id: "notes-only", filedOn: TODAY });
    await seed(redis, [card]);
    await predraftFiledLeads({ today: TODAY, fetchImpl: async () => ({ status: 200 }) });
    assert.equal(readRecord(redis, "notes-only")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const calls: WakeCall[] = [];
    const posted = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "notes-only",
          facts: [
            {
              sourceUrl: "https://northwind.example/about",
              fetchedOn: "2026-11-01",
              snippet: "Northwind Example publishes a short about page for visitors.",
            },
          ],
        }),
      }),
      wakeFetch(calls),
    );
    assert.equal(posted.status, 200);
    const body = (await posted.json()) as { sourced?: boolean; coco?: string };
    assert.equal(body.sourced, false);
    assert.equal(body.coco, "ineligible");
    assert.deepEqual(calls, []);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((item) => item.id === "notes-only");
    assert.ok(stored);
    assert.equal(isSourcedFact(stored), false);
    assert.equal(approvableLetter(stored), null);
    assert.equal(stored.facts?.[0]?.snippet, "Northwind Example publishes a short about page for visitors.");
    assert.equal(readRecord(redis, "notes-only")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    assert.equal(readRecord(redis, "notes-only")?.drafts?.["1"]?.body, undefined);
    assert.notEqual(stored.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(stored, { needsResearch: true }), false);
  });
});
