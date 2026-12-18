import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { SignJWT } from "jose";
import { saveLeadConsentRecord } from "./lead-consent-desk-server.ts";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { ARCHER_FACT_RETURN, handleArcherFacts } from "./archer-facts.ts";
import { applyApolloContact } from "./apollo.ts";
import { applyHunterApolloEmail } from "./hunter-consent.ts";
import { leadInPhaseOne, leadOnDesk } from "./lead-card-view.ts";
import { canonicalUsState, consentDesk, consentSendRefusal } from "./lead-consent.ts";
import { useConsentClockForTests } from "./lead-consent-clock.ts";
import { ARCHER_WAKE_ENV, wakeArcherResearch } from "./archer-wake.ts";
import { leadOnDefaultView } from "./coco-draft.ts";
import { composedFact, isSourcedFact, NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
import {
  approvableLetter,
  archerPredraftWake,
  needsArcherResearch,
  noHookLetter,
  predraftCounterKey,
  predraftFiledLeads,
  predraftWakeTarget,
  PREDRAFT_LOOKBACK_DAYS,
} from "./coco-predraft.ts";
import { handleHunterRead } from "./hunter-read.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { makeLineage } from "./hunter-phase.ts";
import { HUNTER_OUTREACH_KEY, OUTREACH_SEND_ENABLED, type OutreachRecord, type WakeFetch } from "./hunter-outreach.ts";
import {
  LEADS_KEY,
  LEADS_LOCK_KEY,
  emptyBook,
  useBookLockAttemptsForTests,
  useNoRedisForTests,
  useRedisClientForTests,
  type LeadsRedis,
} from "./leads-book.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { STAFF_EMAIL } from "./staff.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";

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
    consent: partial.consent,
    casl: partial.casl,
    signals: partial.signals,
    facts: partial.facts,
    profileHits: partial.profileHits,
  };
}

function memoryRedis(onLock?: (values: Map<string, unknown>) => void) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const redis = {
    hashes,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      if (opts?.nx && key === LEADS_LOCK_KEY && onLock) onLock(values);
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

const DRAFT_CONSENT: NonNullable<Company["consent"]> = {
  country: "Canada",
  publishedEmailUrl: "https://northwind.example/team",
  checkedOn: "2026-12-01",
  noUnsolicitedStatement: "yes",
  roleFit: "People Lead books team offsites.",
  recordedAt: "2026-12-01T12:00:00.000Z",
  writer: "Chris",
};

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

async function seedReady(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await seed(
    redis,
    companies.map((card) => (card.consent ? card : { ...card, consent: DRAFT_CONSENT })),
  );
}

function openCountryCard(over: Partial<Company> & { id: string }): Company {
  const base = company({
    id: over.id,
    org: over.org,
    domain: over.domain,
    city: over.city ?? "Elsewhere",
    filedOn: over.filedOn ?? edmontonToday(),
    place: over.place ?? "",
    review: over.review ?? "unreviewed",
    hunterScore: over.hunterScore,
  });
  return {
    ...base,
    ...(over.apolloCountry !== undefined ? { apolloCountry: over.apolloCountry } : {}),
    ...(over.apolloOrgId !== undefined ? { apolloOrgId: over.apolloOrgId } : {}),
    ...(over.segmentTags !== undefined ? { segmentTags: over.segmentTags } : {}),
    ...(over.hook !== undefined ? { hook: over.hook } : {}),
    ...(over.signals !== undefined ? { signals: over.signals } : {}),
    ...(over.facts !== undefined ? { facts: over.facts } : {}),
    ...(over.lineage !== undefined ? { lineage: over.lineage } : {}),
    ...(over.holdReason !== undefined ? { holdReason: over.holdReason } : {}),
  };
}

function searchQueueLineage(queue: "us" | "canada" | "cities") {
  return makeLineage({
    method: "apollo-campaign",
    query: `campaign:tech|queue:${queue}|brief:distributed`,
    signals: [],
    sourceUrl: "https://northwind.example/about",
  });
}

function archerPost(cardId: string, body: Record<string, unknown>) {
  return new Request("https://www.unearthself.xyz/api/hunter/archer", {
    method: "POST",
    headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ cardId, ...body }),
  });
}

async function withInfo(run: () => Promise<void>) {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(args.map((item) => String(item)).join(" "));
    original(...args);
  };
  try {
    await run();
  } finally {
    console.info = original;
  }
  return lines;
}

type CountryFillLog = {
  hunter: string;
  cardId?: string;
  domain?: string;
  old?: string;
  new?: string;
  source?: string;
  date?: string;
};

function countryFillLogs(lines: string[]): CountryFillLog[] {
  return lines.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as { hunter?: string };
      return parsed.hunter === "country-fill" ? [parsed as CountryFillLog] : [];
    } catch {
      return [];
    }
  });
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
    "HUNTER_READ_TOKEN",
    "STAFF_SESSION_SECRET",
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
    useNoRedisForTests(false);
    useConsentClockForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("a needs-research card with a verified contact wakes Archer, and one without is unchanged", async () => {
    assert.equal(OUTREACH_SEND_ENABLED, true);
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
    await seedReady(redis, [verified, fresh, plain, sourced, stale]);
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
    assert.deepEqual(archer.sort(), ["verified"]);
    assert.deepEqual(coco, ["sourced", "fresh"]);
    assert.equal(archer.includes("plain"), false);
    assert.equal(archer.includes("stale"), false);
    assert.deepEqual(result.drafted, ["sourced", "fresh"]);
    assert.deepEqual(result.needsResearch, []);
    assert.equal(readRecord(redis, "verified")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    assert.equal(typeof readRecord(redis, "verified")?.archerWokenAt, "string");
    assert.equal(readRecord(redis, "fresh")?.drafts?.["1"]?.noHook, true);
    assert.equal((readRecord(redis, "fresh")?.drafts?.["1"]?.body ?? "").includes("I came across Northwind Example while looking for teams who might like a few days away from the office"), true);
    assert.equal(readRecord(redis, "fresh")?.draftSkipped, undefined);
    assert.equal(readRecord(redis, "plain")?.draftSkipped?.reason, NEEDS_RESEARCH_REASON);
    assert.equal(readRecord(redis, "plain")?.archerWokenAt, undefined);
    assert.equal(readRecord(redis, "stale"), null);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const sourcedCard = book?.companies.find((item) => item.id === "sourced");
    assert.equal(sourcedCard?.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(sourcedCard ?? sourced), true);
    assert.equal(leadOnDefaultView({ ...(sourcedCard ?? sourced), cocoDraft: "checked" }), true);
    const again: WakeCall[] = [];
    await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(again) });
    assert.deepEqual(again, []);
  });

  test("an Authorization research header is sent as Bearer, and a custom header keeps the raw key plus Bearer", async () => {
    useNoRedisForTests(true);
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "Authorization";
    const seen: { custom: string; authorization: string }[] = [];
    const logged: string[] = [];
    const previousError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map((item) => String(item)).join(" "));
    };
    try {
      await wakeArcherResearch("C-header", async (_url, init) => {
        seen.push({ custom: "", authorization: init.headers.Authorization ?? "" });
        return { status: 202 };
      });
      process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
      await wakeArcherResearch("C-header-2", async (_url, init) => {
        seen.push({
          custom: init.headers["X-Archer-Key"] ?? "",
          authorization: init.headers.Authorization ?? "",
        });
        return { status: 401 };
      });
    } finally {
      console.error = previousError;
    }
    assert.equal(seen[0]?.authorization, "Bearer archer-secret");
    assert.equal(seen[1]?.custom, "archer-secret");
    assert.equal(seen[1]?.authorization, "Bearer archer-secret");
    assert.equal(logged.join("\n").includes("archer-secret"), false);
  });

  test("a 401 research wake is recorded once and the card is marked noFact", async () => {
    const redis = use(memoryRedis());
    const verified = company({ id: "verified", filedOn: TODAY, hunterScore: 80 });
    await seedReady(redis, [verified]);
    await redis.hset(HUNTER_OUTREACH_KEY, { verified: skipped("verified") });
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    const calls: WakeCall[] = [];
    const denied: WakeFetch = async (url, init) => {
      const body = JSON.parse(init.body) as { cardId?: string };
      calls.push({ url, cardId: body.cardId ?? "" });
      return { status: url.includes("archer") ? 401 : 202 };
    };
    const first = await predraftFiledLeads({ today: TODAY, fetchImpl: denied });
    assert.deepEqual(calls.map((call) => call.url), ["https://hooks.example/archer"]);
    assert.equal(typeof readRecord(redis, "verified")?.archerWokenAt, "string");
    assert.equal(readRecord(redis, "verified")?.researchedNoFact?.reason, "Research wake did not return a pack.");
    assert.equal(readRecord(redis, "verified")?.researchedNoFact?.checkedOn, TODAY);
    assert.equal(readRecord(redis, "verified")?.draftSkipped, undefined);
    assert.deepEqual(first.drafted, []);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const second: WakeCall[] = [];
    const again = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(second) });
    assert.deepEqual(second.map((call) => call.url), ["https://hooks.example/coco"]);
    assert.deepEqual(again.drafted, ["verified"]);
    assert.equal(readRecord(redis, "verified")?.drafts?.["1"]?.noHook, true);
    const third: WakeCall[] = [];
    await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(third) });
    assert.deepEqual(third, []);
  });

  test("today's needs-research card takes the last cap slot before an older one", async () => {
    const redis = use(memoryRedis());
    const todayCard = company({ id: "today-card", filedOn: TODAY, hunterScore: 10 });
    const older = company({ id: "older-card", filedOn: shiftDay(TODAY, -1), hunterScore: 99 });
    await seedReady(redis, [older, todayCard]);
    await redis.set(predraftCounterKey(TODAY), HUNTER_DAILY_CARD_TARGET - 1);
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    const calls: WakeCall[] = [];
    const result = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(calls) });
    assert.deepEqual(calls, []);
    assert.deepEqual(result.drafted, ["today-card"]);
    assert.equal(readRecord(redis, "today-card")?.drafts?.["1"]?.noHook, true);
    assert.equal((readRecord(redis, "today-card")?.drafts?.["1"]?.body ?? "").includes("I came across Northwind Example while looking for teams who might like a few days away from the office"), true);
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
    assert.equal(predraftWakeTarget().name, "coco");
    assert.match(predraft, /await predraftWakeTarget\(\)\.wake\(company\.id, options\?\.fetchImpl\)/);
    const redis = use(memoryRedis());
    const hooked = company({ id: "hooked", filedOn: TODAY });
    const signalled = company({ id: "signalled", filedOn: TODAY, org: "Harbor Example" });
    await seedReady(redis, [hooked, signalled]);
    const marked = await predraftFiledLeads({ today: TODAY, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(marked.drafted.sort(), ["hooked", "signalled"]);
    assert.equal(readRecord(redis, "hooked")?.drafts?.["1"]?.noHook, true);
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
    assert.equal(readRecord(redis, "hooked")?.drafts?.["1"]?.humanizerPass, true);
    assert.equal((readRecord(redis, "hooked")?.drafts?.["1"]?.body ?? "").includes(HOOK.replace(/\.$/, "")), true);
    assert.equal(hookedCard.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(hookedCard), true);
    assert.equal(leadOnDefaultView({ ...hookedCard, cocoDraft: "checked" }), true);
  });

  test("a fact pack with no sourced fact leaves the card ineligible for a hooked letter", async () => {
    const redis = use(memoryRedis());
    const card = company({ id: "notes-only", filedOn: TODAY });
    await seedReady(redis, [card]);
    await predraftFiledLeads({ today: TODAY, fetchImpl: async () => ({ status: 200 }) });
    assert.equal(readRecord(redis, "notes-only")?.drafts?.["1"]?.noHook, true);
    assert.equal((readRecord(redis, "notes-only")?.drafts?.["1"]?.body ?? "").includes("I came across Northwind Example while looking for teams who might like a few days away from the office"), true);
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
    assert.equal(approvableLetter(stored)?.body.includes("I came across Northwind Example while looking for teams who might like a few days away from the office"), true);
    assert.equal(stored.facts?.[0]?.snippet, "Northwind Example publishes a short about page for visitors.");
    assert.equal(readRecord(redis, "notes-only")?.draftSkipped, undefined);
    assert.equal((readRecord(redis, "notes-only")?.drafts?.["1"]?.body ?? "").includes("I came across Northwind Example while looking for teams who might like a few days away from the office"), true);
    assert.equal((readRecord(redis, "notes-only")?.drafts?.["1"]?.body ?? "").includes(stored.facts?.[0]?.snippet ?? "missing"), false);
    assert.equal(stored.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(stored, { needsResearch: true }), false);
  });

  test("http and a date that is not a real day are rejected, and an existing http card stays sourced", async () => {
    const letter = readFileSync(new URL("./coco-letter.ts", import.meta.url), "utf8");
    const route = readFileSync(new URL("./archer-facts.ts", import.meta.url), "utf8");
    assert.equal(letter.includes("https?:\\/\\/"), true);
    assert.equal(route.includes('parsed.protocol !== "https:"'), true);
    const already = company({
      id: "already-http",
      hook: {
        text: HOOK,
        sourceUrl: "http://northwind.example/about",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    assert.equal(isSourcedFact(already), true);
    const redis = use(memoryRedis());
    const card = company({ id: "strict", filedOn: TODAY });
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const bodies = [
      { hook: { text: HOOK, sourceUrl: "http://northwind.example/about", sourceDate: "2026-11-01" } },
      { hook: { text: HOOK, sourceUrl: "ftp://northwind.example/about", sourceDate: "2026-11-01" } },
      { hook: { text: HOOK, sourceUrl: "https://", sourceDate: "2026-11-01" } },
      { hook: { text: HOOK, sourceUrl: "https://northwind.example/about", sourceDate: "2026-02-31" } },
      { hook: { text: HOOK, sourceUrl: "https://northwind.example/about", sourceDate: "2026-13-01" } },
      { hook: { text: HOOK, sourceUrl: "https://northwind.example/about", sourceDate: "2026-11-31" } },
      { signals: [{ note: HOOK, sourceUrl: "http://northwind.example/news", date: "2026-11-01", kind: "win" }] },
      {
        facts: [{ sourceUrl: "http://northwind.example/about", fetchedOn: "2026-11-01", snippet: "A short about page." }],
      },
    ];
    const fields = ["sourceUrl", "sourceUrl", "sourceUrl", "sourceDate", "sourceDate", "sourceDate", "sourceUrl", "sourceUrl"];
    for (const [index, body] of bodies.entries()) {
      const posted = await handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ cardId: "strict", ...body }),
        }),
      );
      assert.equal(posted.status, 400);
      const payload = (await posted.json()) as { field?: string };
      assert.equal(payload.field, fields[index]);
    }
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === "strict")?.hook, undefined);
    assert.equal(isSourcedFact(already), true);
  });

  test("pack metadata is stored and shown, and a pack with no sourced fact is not eligible", async () => {
    const redis = use(memoryRedis());
    const meta = company({ id: "meta", filedOn: TODAY, hunterScore: 80 });
    const plain = company({ id: "plain-meta", filedOn: TODAY, org: "Harbor Example", hunterScore: 70 });
    await seedReady(redis, [meta, plain]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.HUNTER_READ_TOKEN = "r".repeat(32);
    const posted = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "meta",
          hook: {
            text: composedFact(meta),
            sourceUrl: "https://northwind.example/about",
            sourceDate: "2026-11-01",
            client_claim: "They host an offsite",
            intake_line: "IC-07",
            angle: `${"x".repeat(81)}`,
            segment: "brief:exclude",
            lead_flag: "<skip>",
            found_by: "archer",
            g2_stamp: "G2 PASS",
          },
        }),
      }),
    );
    assert.equal(posted.status, 200);
    const body = (await posted.json()) as { sourced?: boolean; coco?: string };
    assert.equal(body.sourced, false);
    assert.equal(body.coco, "ineligible");
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((item) => item.id === "meta");
    assert.ok(stored);
    assert.equal(isSourcedFact(stored), false);
    assert.equal(approvableLetter(stored)?.body.includes("I came across Northwind Example while looking for teams who might like a few days away from the office"), true);
    assert.equal(approvableLetter(stored)?.body.includes("They host an offsite"), false);
    assert.equal(stored.hook?.pack?.intakeLine, "IC-07");
    assert.equal(stored.hook?.pack?.segment, "brief:exclude");
    assert.equal(stored.hook?.pack?.clientClaim, "They host an offsite");
    assert.equal(stored.hook?.pack?.foundBy, "archer");
    assert.equal(stored.hook?.pack?.g2Stamp, "G2 PASS");
    assert.equal(stored.hook?.pack?.angle, undefined);
    assert.equal(stored.hook?.pack?.leadFlag, undefined);
    assert.equal(needsArcherResearch(stored), true);
    const read = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read", {
        headers: { authorization: `Bearer ${"r".repeat(32)}` },
      }),
    );
    assert.equal(read.status, 200);
    const snapshot = (await read.json()) as { cards: { domain?: string; pack?: { segment?: string; intakeLine?: string } }[] };
    const shown = snapshot.cards.find((item) => item.domain === "meta.example");
    const other = snapshot.cards.find((item) => item.domain === "plain-meta.example");
    assert.equal(shown?.pack?.segment, "brief:exclude");
    assert.equal(shown?.pack?.intakeLine, "IC-07");
    assert.equal(other?.pack, undefined);
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    const calls: WakeCall[] = [];
    await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(calls) });
    assert.deepEqual(calls, []);
    assert.equal(readRecord(redis, "meta")?.drafts?.["1"]?.noHook, true);
    assert.equal(readRecord(redis, "plain-meta")?.drafts?.["1"]?.noHook, true);
  });

  test("an Archer noFact post files the approved no-hook letter and does not send", async () => {
    assert.equal(OUTREACH_SEND_ENABLED, true);
    const redis = use(memoryRedis());
    const quiet = company({ id: "quiet", filedOn: TODAY, buyerName: "Ada North", industry: "energy" });
    await seedReady(redis, [quiet]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const posted = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "quiet",
          noFact: true,
          reason: "No dated fact on the about page.",
          checkedOn: "2026-12-01",
        }),
      }),
    );
    assert.equal(posted.status, 200);
    const body = (await posted.json()) as { noFact?: boolean; letter?: string };
    assert.equal(body.noFact, true);
    assert.equal(body.letter, "letter");
    const record = readRecord(redis, "quiet");
    assert.equal(record?.drafts?.["1"]?.noHook, true);
    assert.equal(record?.drafts?.["1"]?.humanizerPass, false);
    assert.equal(record?.drafts?.["1"]?.sent, undefined);
    assert.equal(record?.sendApproved, undefined);
    assert.equal(record?.touches ?? 0, 0);
    assert.equal(record?.firstSentAt, undefined);
    assert.equal((record?.drafts?.["1"]?.body ?? "").includes("Hi Ada,"), true);
    assert.equal((record?.drafts?.["1"]?.body ?? "").includes("I came across Northwind Example while looking for teams who might like a few days away from the office."), true);
    assert.equal((record?.drafts?.["1"]?.subject ?? ""), "A team retreat in the Canadian Badlands");
    assert.equal(record?.draftSkipped, undefined);
    assert.equal(record?.researchedNoFact?.reason, "No dated fact on the about page.");
    const book = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    const stored = book?.companies.find((item) => item.id === "quiet");
    assert.equal(stored?.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(stored ?? quiet), true);
  });

  test("a no-fact post is not woken again, and a later fact still wakes Coco", async () => {
    assert.ok(noHookLetter(company({ id: "quiet" })));
    const redis = use(memoryRedis());
    const quiet = company({ id: "quiet", filedOn: TODAY, hunterScore: 40 });
    const sibling = company({ id: "sibling", filedOn: TODAY, org: "Harbor Example", hunterScore: 90 });
    await seedReady(redis, [quiet, sibling]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const badDate = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ cardId: "quiet", noFact: true, reason: "No dated fact on the about page.", checkedOn: "2026-02-31" }),
      }),
    );
    assert.equal(badDate.status, 400);
    assert.equal(((await badDate.json()) as { field?: string }).field, "checkedOn");
    const badReason = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ cardId: "quiet", noFact: true, reason: "No", checkedOn: "2026-12-01" }),
      }),
    );
    assert.equal(badReason.status, 400);
    assert.equal(readRecord(redis, "quiet"), null);
    const posted = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "quiet",
          noFact: true,
          reason: "No dated fact on the about page.",
          checkedOn: "2026-12-01",
        }),
      }),
    );
    assert.equal(posted.status, 200);
    const body = (await posted.json()) as { noFact?: boolean; letter?: string };
    assert.equal(body.noFact, true);
    assert.equal(body.letter, "letter");
    assert.equal(readRecord(redis, "quiet")?.draftSkipped, undefined);
    assert.equal(readRecord(redis, "quiet")?.drafts?.["1"]?.noHook, true);
    assert.equal(readRecord(redis, "quiet")?.sendApproved, undefined);
    assert.equal((readRecord(redis, "quiet")?.drafts?.["1"]?.body ?? "").includes("I came across Northwind Example while looking for teams who might like a few days away from the office."), true);
    assert.equal(readRecord(redis, "quiet")?.researchedNoFact?.reason, "No dated fact on the about page.");
    assert.equal(readRecord(redis, "quiet")?.researchedNoFact?.checkedOn, "2026-12-01");
    assert.equal(readRecord(redis, "quiet")?.archerWokenAt, undefined);
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    const calls: WakeCall[] = [];
    await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(calls) });
    assert.deepEqual(calls, []);
    assert.equal(readRecord(redis, "sibling")?.drafts?.["1"]?.noHook, true);
    assert.equal(readRecord(redis, "quiet")?.archerWokenAt, undefined);
    const again: WakeCall[] = [];
    await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(again) });
    assert.deepEqual(again, []);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const cocoCalls: WakeCall[] = [];
    const fact = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "quiet",
          hook: { text: HOOK, sourceUrl: "https://northwind.example/about", sourceDate: "2026-11-01" },
        }),
      }),
      wakeFetch(cocoCalls),
    );
    assert.equal(fact.status, 200);
    const factBody = (await fact.json()) as { sourced?: boolean; coco?: string };
    assert.equal(factBody.sourced, true);
    assert.equal(factBody.coco, "woken");
    assert.deepEqual(cocoCalls, [{ url: "https://hooks.example/coco", cardId: "quiet" }]);
    assert.equal(predraftWakeTarget().name, "coco");
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = book?.companies.find((item) => item.id === "quiet");
    assert.ok(stored);
    assert.equal(isSourcedFact(stored), true);
    assert.equal(readRecord(redis, "quiet")?.researchedNoFact, undefined);
    assert.equal(readRecord(redis, "quiet")?.draftSkipped, undefined);
    assert.equal(readRecord(redis, "quiet")?.drafts?.["1"]?.noHook, undefined);
    assert.equal(readRecord(redis, "quiet")?.sendApproved, undefined);
    assert.equal((readRecord(redis, "quiet")?.drafts?.["1"]?.body ?? "").includes(HOOK.replace(/\.$/, "")), true);
    assert.equal(stored.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(stored), true);
  });

  test("Archer consent uses the same token and rejects a bad url, date, or country", async () => {
    const states: Array<[string, string]> = [
      ["AL", "Alabama"],
      ["CO", "Colorado"],
      ["DC", "District of Columbia"],
      ["NY", "New York"],
      ["WY", "Wyoming"],
    ];
    for (const [code, name] of states) {
      assert.equal(canonicalUsState(code), name);
      assert.equal(canonicalUsState(name), name);
    }
    assert.equal(canonicalUsState("n.y."), "New York");
    assert.equal(canonicalUsState("Alberta"), "");
    const redis = use(memoryRedis());
    const canadaCard = company({ id: "consent-ca", filedOn: TODAY });
    const usCard = company({
      id: "consent-us",
      filedOn: TODAY,
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
    });
    const unknownCard = company({ id: "consent-unknown", filedOn: TODAY, place: "", city: "Elsewhere" });
    const berlin = company({ id: "consent-berlin", filedOn: TODAY, place: "Berlin, Germany", city: "Elsewhere" });
    const testCard = { ...company({ id: "consent-test", filedOn: TODAY }), isTestCard: true as const };
    const timeCard = company({ id: "consent-time", filedOn: TODAY });
    await seed(redis, [canadaCard, usCard, unknownCard, berlin, testCard, timeCard]);
    const canada = {
      country: "Canada",
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
    };
    const apollo = { ...canada, emailSource: "Apollo" };
    const calls: WakeCall[] = [];
    async function post(cardId: string, consent: unknown, token?: string, extra?: Record<string, unknown>) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (token) headers.authorization = `Bearer ${token}`;
      return handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers,
          body: JSON.stringify({ cardId, consent, ...extra }),
        }),
        wakeFetch(calls),
      );
    }
    async function rejected(cardId: string, consent: unknown, field: string, extra?: Record<string, unknown>) {
      const response = await post(cardId, consent, ARCHER_TOKEN, extra);
      assert.equal(response.status, 400);
      const body = (await response.json()) as { error?: string; field?: string };
      assert.equal(body.error, "invalid");
      assert.equal(body.field, field);
    }
    delete process.env[ARCHER_FACT_RETURN.tokenEnv];
    const unset = await post("consent-ca", canada, ARCHER_TOKEN);
    assert.equal(unset.status, 401);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const missing = await post("consent-ca", canada);
    assert.equal(missing.status, 401);
    const wrong = await post("consent-ca", canada, "b".repeat(32));
    assert.equal(wrong.status, 401);
    await rejected("consent-ca", { ...canada, emailSource: "http://northwind.example/team" }, "emailSource");
    await rejected("consent-ca", { ...canada, emailSource: "https://user:pass@northwind.example/team" }, "emailSource");
    await rejected("consent-ca", { ...canada, emailSource: "apollo" }, "emailSource");
    await rejected("consent-ca", { ...canada, emailSource: "" }, "emailSource");
    await rejected("consent-ca", { ...canada, emailSource: "not-a-url" }, "emailSource");
    await rejected(
      "consent-ca",
      {
        country: "Canada",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
      },
      "emailSource",
    );
    await rejected("consent-ca", { ...canada, publishedEmailUrl: "https://northwind.example/legacy" }, "publishedEmailUrl");
    await rejected("consent-ca", { ...canada, checkedOn: "2026-11-31" }, "checkedOn");
    const stampedTime = await post("consent-time", { ...canada, checkedOn: "2026-12-01T00:00:00Z" }, ARCHER_TOKEN, {
      evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-11-30" },
    });
    assert.equal(stampedTime.status, 200);
    const stampedBody = (await stampedTime.json()) as { consent?: { checkedOn?: string } };
    assert.equal(stampedBody.consent?.checkedOn, "2026-11-30");
    await rejected("consent-ca", { ...canada, checkedOn: "2099-01-01" }, "checkedOn");
    await rejected("consent-ca", { ...canada, noUnsolicitedStatement: true }, "noUnsolicitedStatement");
    await rejected("consent-ca", { ...canada, roleFit: "no" }, "roleFit");
    await rejected("consent-ca", { ...canada, roleFit: "People Lead\nbooks offsites." }, "roleFit");
    await rejected("consent-ca", { ...canada, state: "Alberta" }, "state");
    await rejected("consent-ca", { ...canada, country: "United States", state: "Colorado" }, "country");
    await rejected("consent-unknown", canada, "country");
    await rejected("consent-berlin", canada, "country");
    await rejected("consent-us", { country: "United States" }, "state");
    await rejected("consent-us", { country: "United States", state: "Alberta" }, "state");
    await rejected("consent-us", canada, "country");
    await rejected("consent-ca", canada, "consent", {
      hook: { text: HOOK, sourceUrl: "https://northwind.example/about", sourceDate: "2026-11-01" },
    });
    const skipped = await post("consent-test", canada, ARCHER_TOKEN);
    assert.equal(skipped.status, 200);
    assert.equal(((await skipped.json()) as { skipped?: string }).skipped, "test-card");
    const noted = await post("consent-ca", { ...canada, noUnsolicitedStatement: " No " }, ARCHER_TOKEN, {
      evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
    });
    assert.equal(noted.status, 200);
    const savedNo = (await noted.json()) as { consent?: { noUnsolicitedStatement?: string } };
    assert.equal(savedNo.consent?.noUnsolicitedStatement, "no");
    const posted = await post("consent-ca", { ...canada, noUnsolicitedStatement: " Yes " }, ARCHER_TOKEN, {
      evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
    });
    assert.equal(posted.status, 200);
    const saved = (await posted.json()) as {
      ok?: boolean;
      consent?: typeof canada & {
        writer?: string;
        recordedAt?: string;
        wrote?: string[];
        evidence?: {
          emailSource?: { pageUrl?: string; checkedOn?: string };
          noUnsolicitedStatement?: { pageUrl?: string };
        };
        history?: Array<{
          noUnsolicitedStatement?: string;
          writer?: string;
          evidence?: { emailSource?: { pageUrl?: string; checkedOn?: string }; roleFit?: { pageUrl?: string } };
        }>;
      };
    };
    assert.equal(saved.ok, true);
    assert.equal(saved.consent?.writer, "archer");
    assert.match(saved.consent?.recordedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(saved.consent?.history?.length, 1);
    assert.equal(saved.consent?.history?.[0]?.noUnsolicitedStatement, "no");
    assert.equal(saved.consent?.history?.[0]?.writer, "archer");
    const savedLegal = { ...(saved.consent ?? {}) };
    delete savedLegal.writer;
    delete savedLegal.recordedAt;
    delete savedLegal.history;
    delete savedLegal.wrote;
    delete savedLegal.evidence;
    assert.deepEqual(savedLegal, canada);
    const prior = saved.consent?.history?.[0]?.evidence?.emailSource;
    assert.equal(prior?.pageUrl, "https://northwind.example/team");
    assert.equal(prior?.checkedOn, "2026-12-01");
    assert.equal(saved.consent?.history?.[0]?.evidence?.roleFit?.pageUrl, "https://northwind.example/team");
    assert.equal(saved.consent?.evidence?.emailSource, undefined);
    assert.equal(saved.consent?.evidence?.noUnsolicitedStatement?.pageUrl, "https://northwind.example/team");
    const us = await post("consent-us", { country: "United States", state: "co" }, ARCHER_TOKEN, {
      evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-01" },
    });
    assert.equal(us.status, 200);
    const usBody = (await us.json()) as {
      consent?: { country?: string; state?: string; writer?: string; recordedAt?: string; history?: unknown };
    };
    assert.equal(usBody.consent?.writer, "archer");
    assert.match(usBody.consent?.recordedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(usBody.consent?.history, undefined);
    assert.deepEqual(
      { country: usBody.consent?.country, state: usBody.consent?.state },
      { country: "United States", state: "Colorado" },
    );
    assert.deepEqual(calls, []);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const storedCa = book?.companies.find((item) => item.id === "consent-ca");
    const storedUs = book?.companies.find((item) => item.id === "consent-us");
    const storedTest = book?.companies.find((item) => item.id === "consent-test");
    assert.equal(storedCa?.consent?.writer, "archer");
    assert.equal(storedCa?.consent?.history?.length, 1);
    assert.equal(storedCa?.consent?.history?.[0]?.noUnsolicitedStatement, "no");
    assert.equal(storedCa?.cocoDraft, undefined);
    assert.equal(storedCa?.hook, undefined);
    assert.equal(storedUs?.consent?.writer, "archer");
    assert.equal(storedUs?.consent?.history, undefined);
    assert.equal(storedUs?.consent?.country === "United States" ? storedUs.consent.state : "", "Colorado");
    assert.equal(storedTest?.consent, undefined);
    assert.equal(JSON.stringify(saved).includes(ARCHER_TOKEN), false);
    const apolloPosted = await post("consent-ca", { ...apollo, emailSource: " Apollo " }, ARCHER_TOKEN, {
      evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-01" },
    });
    assert.equal(apolloPosted.status, 400);
    const apolloBody = (await apolloPosted.json()) as { field?: string; message?: string };
    assert.equal(apolloBody.field, "evidence");
    assert.match(apolloBody.message ?? "", /Apollo email source/);
    const afterApollo = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const storedApollo = afterApollo?.companies.find((item) => item.id === "consent-ca")?.consent;
    assert.equal(storedApollo?.country === "Canada" ? storedApollo.emailSource : "", "https://northwind.example/team");
    assert.deepEqual(calls, []);
  });

  test("a busy consent write maps to 503", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    useBookLockAttemptsForTests(1);
    try {
      await seed(redis, [company({ id: "consent-ca", filedOn: TODAY })]);
      await redis.set(LEADS_LOCK_KEY, "other-writer");
      const response = await handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${ARCHER_TOKEN}` },
          body: JSON.stringify({
            cardId: "consent-ca",
            consent: {
              country: "Canada",
              emailSource: "https://northwind.example/team",
              checkedOn: "2026-12-01",
              noUnsolicitedStatement: "yes",
              roleFit: "People Lead books team offsites.",
            },
            evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
          }),
        }),
      );
      assert.equal(response.status, 503);
      const body = (await response.json()) as { error?: string; retryable?: boolean };
      assert.equal(body.error, "Unavailable");
      assert.equal(body.retryable, true);
    } finally {
      useBookLockAttemptsForTests(null);
    }
  });

  test("Archer over a staff record is refused, keeps the gate record, and appends a pending entry", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    const staff = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    await seed(redis, [company({ id: "staffed", filedOn: TODAY, consent: staff })]);
    useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "staffed",
          consent: {
            country: "Canada",
            emailSource: "https://other.example/team",
            checkedOn: "2026-12-04",
            noUnsolicitedStatement: "no",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-04" },
          quote: "The page now says no unsolicited email.",
        }),
      }),
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, reason: "staff record present" });
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "staffed");
    assert.deepEqual(stored?.consent, staff);
    assert.equal(stored?.consentPendingReview?.length, 1);
    const pending = stored?.consentPendingReview?.[0];
    assert.equal(pending?.writer, "archer");
    assert.equal(pending?.sourceUrl, "https://other.example/team");
    assert.equal(pending?.quote, "The page now says no unsolicited email.");
    assert.equal(pending?.roleFit, "People Lead books team offsites.");
    assert.notEqual(pending?.quote, pending?.roleFit);
    assert.equal(pending?.emailSource, "https://other.example/team");
    assert.equal(pending?.noUnsolicitedStatement, "no");
    assert.equal(pending?.country, "Canada");
    assert.equal(pending?.checkedOn, "2026-12-04");
    assert.equal(pending?.recordedAt, "2026-12-04T18:00:00.000Z");
    assert.equal(pending?.narrows, true);
    assert.equal(stored?.consentConflicts?.length, 1);
    assert.equal(stored?.consentConflicts?.[0]?.narrows, true);
    assert.equal(stored?.consentConflicts?.[0]?.events.length, 0);
    assert.equal(stored?.consentConflicts?.[0]?.findingId, pending?.id);
    assert.equal(stored?.consentConflicts?.[0]?.finding?.emailSource, "https://other.example/team");
    assert.equal(stored?.consentConflicts?.[0]?.finding?.noUnsolicitedStatement, "no");
    assert.equal(stored?.consentConflicts?.[0]?.finding?.optOut, false);
    assert.equal(stored?.consentConflicts?.[0]?.human?.emailSource, "https://northwind.example/team");
    assert.equal(stored?.consentConflicts?.[0]?.human?.noUnsolicitedStatement, "yes");
    assert.equal(stored?.consentConfirmations, undefined);
  });

  test("a do-not-contact flag is the human opt-out, not Archer's finding", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    const staff = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    await seed(redis, [
      company({ id: "dnc-card", domain: "dnc-card.example", email: "ada@dnc-card.example", filedOn: TODAY, consent: staff }),
    ]);
    await redis.hset(
      HUNTER_DNC_KEY,
      "dnc-card.example|ada@dnc-card.example",
      JSON.stringify({
        domain: "dnc-card.example",
        email: "ada@dnc-card.example",
        reason: "unsubscribe",
        addedOn: "2026-12-01",
        until: "never",
      }),
    );
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "dnc-card",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-04",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-04" },
          quote: "The page still lists the address.",
        }),
      }),
    );
    assert.equal(response.status, 409);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "dnc-card");
    assert.deepEqual(stored?.consent, staff);
    assert.deepEqual(stored?.consentConflicts?.[0]?.fields, ["optOut"]);
    assert.equal(stored?.consentConflicts?.[0]?.human?.optOut, true);
    assert.equal(stored?.consentConflicts?.[0]?.finding?.optOut, false);
  });

  test("an identical Archer finding is a confirmation and does not open a conflict", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    const staff = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    await seed(redis, [company({ id: "same", filedOn: TODAY, consent: staff })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "same",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-03",
            noUnsolicitedStatement: "yes",
            roleFit: "A different sentence that is not a conflict field.",
          },
          evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-03" },
        }),
      }),
    );
    assert.equal(response.status, 409);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "same");
    assert.deepEqual(stored?.consent, staff);
    assert.equal(stored?.consentConflicts, undefined);
    assert.equal(stored?.consentConfirmations?.length, 1);
    assert.equal(stored?.consentPendingReview?.length, 1);
  });

  test("a concurrent Archer finding and staff save keep both records", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.STAFF_SESSION_SECRET = "s".repeat(32);
    const redis = use(memoryRedis());
    const staff = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
      history: [
        {
          country: "Canada" as const,
          emailSource: "https://northwind.example/team",
          checkedOn: "2026-11-01",
          noUnsolicitedStatement: "yes" as const,
          roleFit: "Earlier note.",
          recordedAt: "2026-11-02T15:00:00.000Z",
          writer: "desk@unearthself.xyz",
        },
      ],
    };
    const seeded = company({ id: "race", filedOn: TODAY, consent: staff });
    seeded.consentPendingReview = [
      {
        id: "already",
        sourceUrl: "https://northwind.example/old",
        quote: "Earlier finding.",
        checkedOn: "2026-11-30",
        recordedAt: "2026-11-30T18:00:00.000Z",
        writer: "archer",
        narrows: false,
      },
    ];
    await seed(redis, [seeded]);
    const cookie = await new SignJWT({ email: STAFF_EMAIL, role: "staff" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("7d")
      .sign(new TextEncoder().encode("s".repeat(32)));
    await import("@tanstack/react-start/server");
    const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<{ request: Request; requestUrl: URL }> | undefined })[
      Symbol.for("tanstack-start:event-storage")
    ];
    assert.ok(storage);
    const request = new Request("https://www.unearthself.xyz/admin/leads", {
      method: "POST",
      headers: { cookie: `us_desk=${cookie}` },
    });
    const [response, saved] = await Promise.all([
      handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({
            cardId: "race",
            consent: {
              country: "Canada",
              emailSource: "https://other.example/team",
              checkedOn: "2026-12-03",
              noUnsolicitedStatement: "yes",
              roleFit: "People Lead books team offsites.",
            },
            evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-03" },
          }),
        }),
      ),
      storage.run({ request, requestUrl: new URL(request.url) }, () =>
        saveLeadConsentRecord({
          cardId: "race",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
            recordedAt: "2026-12-02T15:00:00.000Z",
          },
        }),
      ),
    ]);
    assert.equal(response.status, 409);
    assert.equal(saved.ok, true);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "race");
    assert.equal(stored?.consent?.writer, "desk@unearthself.xyz");
    assert.ok((stored?.consent?.history?.length ?? 0) >= 1);
    assert.ok((stored?.consentPendingReview?.length ?? 0) >= 1);
    assert.equal(stored?.consentPendingReview?.some((item) => item.id === "already"), true);
    assert.ok((stored?.consentConflicts?.length ?? 0) <= 1);
    delete process.env.STAFF_SESSION_SECRET;
  });

  test("an Archer checkedOn of today's UTC date uses the Edmonton date that evening", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "evening", filedOn: TODAY })]);
    useConsentClockForTests(() => "2026-12-05T03:00:00.000Z");
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({
            cardId: "evening",
            consent: {
              country: "Canada",
              emailSource: "https://northwind.example/team",
              checkedOn: "2026-12-05",
              noUnsolicitedStatement: "yes",
              roleFit: "People Lead books team offsites.",
            },
            evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-04" },
          }),
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { consent?: { checkedOn?: string; writer?: string } };
    assert.equal(body.consent?.checkedOn, "2026-12-04");
    assert.equal(body.consent?.writer, "archer");
    const future = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "evening",
          consent: {
            country: "Canada",
            emailSource: "Apollo",
            checkedOn: "2099-01-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
        }),
      }),
    );
    assert.equal(future.status, 400);
  });

  test("Archer consent returns 503 when Redis is unavailable", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    useRedisClientForTests(null);
    useNoRedisForTests(true);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "missing",
          consent: {
            country: "Canada",
            emailSource: "Apollo",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
        }),
      }),
    );
    assert.equal(response.status, 503);
  });

  test("an Archer consent write without an https page is a 400", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [
      company({ id: "apollo-only", filedOn: TODAY }),
      company({ id: "us-only", filedOn: TODAY, place: "Denver, Colorado, United States", city: "Elsewhere" }),
      company({ id: "http-page", filedOn: TODAY }),
    ]);
    async function post(cardId: string, body: Record<string, unknown>) {
      return handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ cardId, ...body }),
        }),
      );
    }
    const legal = {
      country: "Canada",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
    };
    const apollo = await post("apollo-only", { consent: { ...legal, emailSource: "Apollo" } });
    assert.equal(apollo.status, 400);
    assert.equal(((await apollo.json()) as { field?: string }).field, "evidence");
    const httpPage = await post("http-page", {
      consent: { ...legal, emailSource: "https://northwind.example/team" },
      evidence: { pageUrl: "http://unearthself.xyz/privacy", checkedOn: "2026-12-01" },
    });
    assert.equal(httpPage.status, 400);
    assert.equal(((await httpPage.json()) as { field?: string }).field, "evidence");
    const state = await post("us-only", { consent: { country: "United States", state: "Colorado" } });
    assert.equal(state.status, 400);
    assert.equal(((await state.json()) as { field?: string }).field, "evidence");
    const kept = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(kept?.companies.every((item) => item.consent == null), true);
  });

  test("an Archer write with no evidence returns 400 and saves nothing", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "bare", filedOn: TODAY })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "bare",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
        }),
      }),
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { field?: string; message?: string };
    assert.equal(body.field, "evidence");
    assert.match(body.message ?? "", /page and the date checked/);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "bare");
    assert.equal(stored?.consent, undefined);
  });

  test("an Archer write with only part of the evidence returns 400", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "page-only", filedOn: TODAY }), company({ id: "date-only", filedOn: TODAY })]);
    const consent = {
      country: "Canada",
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
    };
    async function post(cardId: string, evidence: Record<string, string>) {
      return handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ cardId, consent, evidence }),
        }),
      );
    }
    const pageOnly = await post("page-only", { pageUrl: "https://northwind.example/team" });
    const dateOnly = await post("date-only", { checkedOn: "2026-12-01" });
    assert.equal(pageOnly.status, 400);
    assert.equal(dateOnly.status, 400);
    assert.equal(((await pageOnly.json()) as { field?: string }).field, "evidence");
    assert.equal(((await dateOnly.json()) as { field?: string }).field, "evidence");
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(stored?.companies.every((item) => item.consent == null), true);
  });

  test("an Archer write with matching evidence saves", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "matched", filedOn: TODAY })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "matched",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
        }),
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      consent?: { evidence?: { emailSource?: { pageUrl?: string; checkedOn?: string }; roleFit?: { pageUrl?: string } } };
    };
    assert.equal(body.consent?.evidence?.emailSource?.pageUrl, "https://northwind.example/team");
    assert.equal(body.consent?.evidence?.emailSource?.checkedOn, "2026-12-01");
    assert.equal(body.consent?.evidence?.roleFit?.pageUrl, "https://northwind.example/team");
  });

  test("an Archer evidence page on a different site returns 400", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "other-site", filedOn: TODAY })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "other-site",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-01" },
        }),
      }),
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { field?: string; message?: string };
    assert.equal(body.field, "evidence");
    assert.match(body.message ?? "", /https email source/);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "other-site");
    assert.equal(stored?.consent, undefined);
  });

  test("an Archer evidence date that differs returns 400", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "other-date", filedOn: TODAY })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "other-date",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-04",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
        }),
      }),
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { message?: string };
    assert.match(body.message ?? "", /date checked/);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "other-date");
    assert.equal(stored?.consent, undefined);
  });

  test("a non-https email source with evidence returns 400", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "http-source", filedOn: TODAY })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "http-source",
          consent: {
            country: "Canada",
            emailSource: "http://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
        }),
      }),
    );
    assert.equal(response.status, 400);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "http-source");
    assert.equal(stored?.consent, undefined);
  });

  test("an Apollo email source with a page is not accepted as evidence", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "apollo-page", filedOn: TODAY })]);
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "apollo-page",
          consent: {
            country: "Canada",
            emailSource: "Apollo",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-01" },
        }),
      }),
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { field?: string; message?: string };
    assert.equal(body.field, "evidence");
    assert.match(body.message ?? "", /Apollo email source/);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "apollo-page");
    assert.equal(stored?.consent, undefined);
  });

  test("an Apollo-sourced Canadian card keeps Archer's check and does not refuse Send without it", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    const revealed = applyApolloContact(
      company({
        id: "apollo-bare",
        filedOn: TODAY,
        org: "Acme Alpine",
        domain: "acme.example",
        email: "",
        emailSource: "",
        buyerName: "",
        buyerTitle: "",
      }),
      {
        id: "person-9",
        name: "Jordan Blake",
        title: "Head of People",
        email: "jordan.blake@acme.example",
        emailStatus: "verified",
        updatedOn: "2026-06-01",
        organizationName: "Acme Alpine",
        organizationDomain: "acme.example",
      },
      TODAY,
    );
    assert.equal(revealed.emailSource, "Apollo");
    assert.equal(revealed.consent, undefined);
    assert.equal(consentSendRefusal(revealed), "");
    assert.equal(consentDesk(revealed).lines.some((line) => line.text === "Missing: no unsolicited statement"), false);
    assert.equal(consentDesk(revealed).lines.some((line) => line.text === "Missing: role fit"), false);
    assert.equal(consentDesk(revealed).lines.some((line) => line.text.startsWith("No unsolicited statement: yes")), true);
    const hunter = applyHunterApolloEmail({ ...revealed, id: "apollo-hunter" });
    assert.equal(hunter.consent?.country === "Canada" ? hunter.consent.noUnsolicitedStatement : "", "yes");
    assert.equal(
      hunter.consent?.country === "Canada" ? hunter.consent.roleFit : "",
      "Head of People is a people, HR, culture, events, or workplace role.",
    );
    assert.equal(consentSendRefusal(hunter), "");
    assert.equal(consentDesk(hunter).lines.filter((line) => line.missing).map((line) => line.label).join(), "");
    const dateOnly = { ...revealed, id: "apollo-date" };
    await seed(redis, [revealed, hunter, dateOnly]);
    const evidence = { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-01" };
    const checked = {
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
    };
    async function post(cardId: string, consent: unknown) {
      return handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ cardId, consent, evidence }),
        }),
      );
    }
    const bare = await post("apollo-bare", checked);
    const bareBody = (await bare.json()) as { error?: string; field?: string; message?: string };
    assert.equal(bare.status, 200, JSON.stringify(bareBody));
    const hunterPosted = await post("apollo-hunter", checked);
    assert.equal(hunterPosted.status, 200, JSON.stringify(await hunterPosted.json()));
    const onlyDate = await post("apollo-date", { country: "Canada", emailSource: "Apollo", checkedOn: "2026-12-01" });
    assert.equal(onlyDate.status, 200, JSON.stringify(await onlyDate.json()));
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const savedBare = book?.companies.find((item) => item.id === "apollo-bare");
    const savedHunter = book?.companies.find((item) => item.id === "apollo-hunter");
    const savedDate = book?.companies.find((item) => item.id === "apollo-date");
    assert.ok(savedBare && savedHunter && savedDate);
    assert.equal(consentSendRefusal(savedBare), "");
    assert.equal(consentSendRefusal(savedHunter), "");
    assert.equal(consentSendRefusal(savedDate), "");
    assert.equal(consentDesk(savedDate).lines.some((line) => line.text === "Missing: no unsolicited statement"), true);
    assert.equal(consentDesk(savedDate).lines.some((line) => line.text === "Missing: role fit"), true);
    assert.equal(savedDate.consent?.country === "Canada" ? savedDate.consent.noUnsolicitedStatement : "set", undefined);
    assert.equal(savedDate.consent?.country === "Canada" ? savedDate.consent.roleFit : "set", undefined);
    assert.equal(savedBare.consent?.country === "Canada" ? savedBare.consent.noUnsolicitedStatement : "", "yes");
    assert.equal(savedBare.consent?.country === "Canada" ? savedBare.consent.roleFit : "", "People Lead books team offsites.");
    assert.equal(savedBare.consent?.country === "Canada" ? savedBare.consent.evidence?.emailSource?.pageUrl : "page", undefined);
    assert.equal(savedBare.consent?.country === "Canada" ? savedBare.consent.evidence?.emailSource?.apolloId : "", "person-9");
    assert.equal(savedBare.consent?.country === "Canada" ? savedBare.consent.evidence?.emailSource?.pulledOn : "", "2026-12-01");
    assert.equal(savedBare.consent?.country === "Canada" ? savedBare.consent.evidence?.roleFit?.pageUrl : "", "https://unearthself.xyz/privacy");
    assert.equal(savedHunter.consent?.country === "Canada" ? savedHunter.consent.evidence?.emailSource : "set", undefined);
    assert.equal(savedHunter.consent?.history?.[0]?.evidence?.emailSource?.apolloId, "person-9");
    assert.equal(savedHunter.consent?.country === "Canada" ? savedHunter.consent.evidence?.roleFit?.pageUrl : "", "https://unearthself.xyz/privacy");
  });

  test("a no-change Archer write on a staff-held card keeps the existing source URL", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const redis = use(memoryRedis());
    const staff = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    await seed(redis, [
      company({
        id: "staff-same",
        filedOn: TODAY,
        sourceUrl: "https://northwind.example/about",
        consent: staff,
      }),
    ]);
    useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "staff-same",
          consent: {
            country: "Canada",
            emailSource: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          quote: "The same page.",
        }),
      }),
    );
    assert.equal(response.status, 409);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "staff-same");
    assert.deepEqual(stored?.consent, staff);
    assert.equal(stored?.consentPendingReview?.length, 1);
    assert.equal(stored?.consentPendingReview?.[0]?.sourceUrl, "https://northwind.example/team");
    assert.notEqual(stored?.consentPendingReview?.[0]?.sourceUrl, "");
    assert.notEqual(stored?.consentPendingReview?.[0]?.sourceUrl, stored?.sourceUrl);
  });

  test("an in-lock evidence refusal returns the message and saves nothing", async () => {
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const hunter = {
      country: "Canada" as const,
      emailSource: "Apollo",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "hunter",
      wrote: ["emailSource"],
      apolloId: "person-9",
      pulledOn: "2026-12-01",
      source: "person-9",
      evidence: { emailSource: { apolloId: "person-9", pulledOn: "2026-12-01" } },
    };
    const redis = use(
      memoryRedis((values) => {
        const book = values.get(LEADS_KEY) as { companies: Company[] } | undefined;
        const card = book?.companies.find((item) => item.id === "lock-evidence");
        if (card?.consent?.country === "Canada") {
          card.consent = { ...card.consent, emailSource: "https://other.example/team" };
        }
      }),
    );
    await seed(redis, [company({ id: "lock-evidence", filedOn: TODAY, consent: hunter })]);
    useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
    const response = await handleArcherFacts(
      new Request("https://www.unearthself.xyz/api/hunter/archer", {
        method: "POST",
        headers: { authorization: `Bearer ${ARCHER_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          cardId: "lock-evidence",
          consent: {
            country: "Canada",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
          },
          evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-01" },
        }),
      }),
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { field?: string; message?: string };
    assert.equal(body.field, "evidence");
    assert.equal(body.message, "Evidence page must be the https email source.");
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "lock-evidence");
    assert.equal(stored?.consent?.writer, "hunter");
    assert.equal(stored?.consent?.country === "Canada" ? stored.consent.roleFit : "set", undefined);
    assert.equal(stored?.consent?.history, undefined);
  });

  test("a blank country is filled from the stored Apollo organisation and the sourced card is handed to Coco", async () => {
    const redis = use(memoryRedis());
    const card = openCountryCard({
      id: "apollo-blank",
      domain: "harbour.example",
      apolloCountry: "Canada",
      apolloOrgId: "org-harbour",
    });
    assert.equal(leadOnDesk(card), true);
    await seedReady(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const calls: WakeCall[] = [];
    let postedStatus = 0;
    let coco = "";
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("apollo-blank", {
          hook: { text: HOOK, sourceUrl: "https://harbour.example/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
        wakeFetch(calls),
      );
      postedStatus = posted.status;
      coco = ((await posted.json()) as { coco?: string }).coco ?? "";
    });
    assert.equal(postedStatus, 200);
    assert.equal(coco, "woken");
    assert.deepEqual(calls, [{ url: "https://hooks.example/coco", cardId: "apollo-blank" }]);
    const fills = countryFillLogs(lines);
    assert.equal(fills.length, 1);
    assert.equal(fills[0]?.cardId, "apollo-blank");
    assert.equal(fills[0]?.domain, "harbour.example");
    assert.equal(fills[0]?.old, "");
    assert.equal(fills[0]?.new, "Canada");
    assert.equal(fills[0]?.source, "apollo-row");
    assert.equal(fills[0]?.date, edmontonToday());
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "apollo-blank");
    assert.ok(stored);
    assert.equal(stored.place, "Canada");
    assert.equal(stored.segmentTags?.country, "Canada");
    assert.equal(stored.apolloCountry, "Canada");
    assert.equal(stored.review, "unreviewed");
    assert.equal(leadOnDesk(stored), true);
    assert.equal(isSourcedFact(stored), true);
    const again = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("apollo-blank", {
          hook: { text: HOOK, sourceUrl: "https://harbour.example/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
        wakeFetch([]),
      );
      assert.equal(posted.status, 200);
    });
    assert.equal(countryFillLogs(again).length, 0);
    const repeated = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "apollo-blank");
    assert.equal(repeated?.place, "Canada");
    assert.equal(repeated?.review, "unreviewed");
    assert.equal(repeated?.facts?.length, 1);
  });

  test("a .ca domain with no stored Apollo country stays blank and off the desk", async () => {
    const redis = use(memoryRedis());
    const card = openCountryCard({ id: "dot-ca", domain: "retreat.ca", apolloCountry: "" });
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const calls: WakeCall[] = [];
    let coco = "";
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("dot-ca", {
          hook: { text: HOOK, sourceUrl: "https://retreat.ca/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
        wakeFetch(calls),
      );
      assert.equal(posted.status, 200);
      coco = ((await posted.json()) as { coco?: string }).coco ?? "";
    });
    assert.equal(coco, "ineligible");
    assert.deepEqual(calls, []);
    assert.equal(countryFillLogs(lines).length, 0);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "dot-ca");
    assert.ok(stored);
    assert.equal(stored.place, "");
    assert.equal(stored.segmentTags, undefined);
    assert.equal(stored.apolloCountry, "");
    assert.equal(stored.domain, "retreat.ca");
    assert.equal(stored.review, "unreviewed");
    assert.equal(leadOnDesk(stored), false);
  });

  test("a card that already has a country is not rewritten from stored Apollo data", async () => {
    const redis = use(memoryRedis());
    const tags = { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "United States" as const, fitBand: "strong" };
    const card = openCountryCard({
      id: "already",
      domain: "kept.example",
      place: "Denver, Colorado, United States",
      apolloCountry: "Canada",
      apolloOrgId: "org-kept",
      segmentTags: tags,
    });
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("already", {
          hook: { text: HOOK, sourceUrl: "https://kept.example/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
      );
      assert.equal(posted.status, 200);
    });
    assert.equal(countryFillLogs(lines).length, 0);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "already");
    assert.ok(stored);
    assert.equal(stored.place, "Denver, Colorado, United States");
    assert.equal(stored.city, "Elsewhere");
    assert.deepEqual(stored.segmentTags, tags);
    assert.equal(stored.apolloCountry, "Canada");
    assert.equal(stored.domain, "kept.example");
    assert.equal(stored.review, "unreviewed");
  });

  test("filling a country leaves review unreviewed", async () => {
    const redis = use(memoryRedis());
    const card = openCountryCard({
      id: "still-open",
      domain: "open.example",
      apolloCountry: "United States",
      apolloOrgId: "org-open",
      review: "unreviewed",
    });
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const posted = await handleArcherFacts(
      archerPost("still-open", {
        hook: { text: HOOK, sourceUrl: "https://open.example/about", sourceDate: "2026-11-01", kind: "offsite" },
      }),
    );
    assert.equal(posted.status, 200);
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "still-open");
    assert.ok(stored);
    assert.equal(stored.place, "United States");
    assert.equal(stored.segmentTags?.country, "United States");
    assert.equal(stored.review, "unreviewed");
    assert.equal(stored.fedOn, undefined);
  });

  test("a noFact post fills a blank country from the stored Apollo organisation", async () => {
    const redis = use(memoryRedis());
    const card = openCountryCard({
      id: "nofact-blank",
      domain: "quiet.example",
      apolloCountry: "Canada",
      apolloOrgId: "org-quiet",
    });
    assert.equal(card.hook, undefined);
    assert.equal(card.signals, undefined);
    assert.equal(card.facts, undefined);
    await seedReady(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    let letter = "";
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("nofact-blank", {
          noFact: true,
          reason: "No dated fact on the about page.",
          checkedOn: edmontonToday(),
        }),
      );
      assert.equal(posted.status, 200);
      const body = (await posted.json()) as { noFact?: boolean; letter?: string };
      assert.equal(body.noFact, true);
      letter = body.letter ?? "";
    });
    assert.equal(letter, "letter");
    const fills = countryFillLogs(lines);
    assert.equal(fills.length, 1);
    assert.equal(fills[0]?.cardId, "nofact-blank");
    assert.equal(fills[0]?.new, "Canada");
    assert.equal(fills[0]?.source, "apollo-row");
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "nofact-blank");
    assert.ok(stored);
    assert.equal(stored.place, "Canada");
    assert.equal(stored.segmentTags?.country, "Canada");
    assert.equal(stored.review, "unreviewed");
    assert.equal(stored.hook, undefined);
    assert.equal(stored.signals, undefined);
    assert.equal(stored.facts, undefined);
    assert.equal(leadOnDesk(stored), true);
  });

  test("a blank US-queue card is filled as the United States and a sourced post hands it to Coco", async () => {
    const redis = use(memoryRedis());
    const tags = { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "", fitBand: "strong" };
    const card = openCountryCard({
      id: "queue-us",
      domain: "extenet.example",
      apolloCountry: "",
      segmentTags: tags,
      holdReason: "country-unconfirmed",
      lineage: searchQueueLineage("us"),
    });
    assert.equal(leadOnDesk(card), false);
    assert.equal(leadInPhaseOne(card), false);
    card.consent = {
      country: "United States",
      state: "Colorado",
      recordedAt: "2026-12-01T12:00:00.000Z",
      writer: "Chris",
    };
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const calls: WakeCall[] = [];
    let coco = "";
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("queue-us", {
          hook: { text: HOOK, sourceUrl: "https://extenet.example/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
        wakeFetch(calls),
      );
      assert.equal(posted.status, 200);
      coco = ((await posted.json()) as { coco?: string }).coco ?? "";
    });
    assert.equal(coco, "woken");
    assert.deepEqual(calls, [{ url: "https://hooks.example/coco", cardId: "queue-us" }]);
    const fills = countryFillLogs(lines);
    assert.equal(fills.length, 1);
    assert.equal(fills[0]?.source, "search-queue-us");
    assert.equal(fills[0]?.new, "United States");
    assert.equal(fills[0]?.old, "");
    assert.equal(fills[0]?.cardId, "queue-us");
    assert.equal(fills[0]?.domain, "extenet.example");
    assert.equal(fills[0]?.date, edmontonToday());
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "queue-us");
    assert.ok(stored);
    assert.equal(stored.place, "United States");
    assert.equal(stored.segmentTags?.country, "United States");
    assert.equal(stored.segmentTags?.segment, "tech");
    assert.equal(stored.apolloCountry, "");
    assert.equal(stored.holdReason, undefined);
    assert.equal(stored.review, "unreviewed");
    assert.equal(leadInPhaseOne(stored), true);
    assert.equal(leadOnDesk(stored), true);
    assert.equal(isSourcedFact(stored), true);
    assert.equal(consentDesk(stored).country, "United States");
    const gaps = consentDesk(stored).lines.filter((line) => line.missing).map((line) => line.label);
    assert.equal(gaps.includes("country"), false);
    const again = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("queue-us", {
          hook: { text: HOOK, sourceUrl: "https://extenet.example/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
        wakeFetch([]),
      );
      assert.equal(posted.status, 200);
    });
    assert.equal(countryFillLogs(again).length, 0);
    const repeated = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "queue-us");
    assert.deepEqual(repeated, stored);
  });

  test("a noFact post fills a blank US-queue card and leaves apolloCountry blank", async () => {
    const redis = use(memoryRedis());
    const card = openCountryCard({
      id: "queue-us-nofact",
      domain: "span.example",
      apolloCountry: "",
      lineage: searchQueueLineage("us"),
    });
    card.consent = {
      country: "United States",
      state: "Colorado",
      recordedAt: "2026-12-01T12:00:00.000Z",
      writer: "Chris",
    };
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    let letter = "";
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("queue-us-nofact", {
          noFact: true,
          reason: "No dated fact on the about page.",
          checkedOn: edmontonToday(),
        }),
      );
      assert.equal(posted.status, 200);
      const body = (await posted.json()) as { noFact?: boolean; letter?: string };
      assert.equal(body.noFact, true);
      letter = body.letter ?? "";
    });
    assert.equal(letter, "letter");
    const fills = countryFillLogs(lines);
    assert.equal(fills.length, 1);
    assert.equal(fills[0]?.source, "search-queue-us");
    assert.equal(fills[0]?.new, "United States");
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "queue-us-nofact");
    assert.ok(stored);
    assert.equal(stored.place, "United States");
    assert.equal(stored.apolloCountry, "");
    assert.equal(stored.hook, undefined);
    assert.equal(leadOnDesk(stored), true);
    const again = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("queue-us-nofact", {
          noFact: true,
          reason: "No dated fact on the about page.",
          checkedOn: edmontonToday(),
        }),
      );
      assert.equal(posted.status, 200);
    });
    assert.equal(countryFillLogs(again).length, 0);
    const repeated = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "queue-us-nofact");
    assert.equal(repeated?.place, "United States");
    assert.equal(repeated?.apolloCountry, "");
    assert.deepEqual(repeated, stored);
  });

  test("a blank card from a Canada or Alberta queue stays blank on an Archer post", async () => {
    const redis = use(memoryRedis());
    const canada = openCountryCard({
      id: "queue-ca",
      domain: "harbour.example",
      apolloCountry: "",
      lineage: searchQueueLineage("canada"),
    });
    const cities = openCountryCard({
      id: "queue-cities",
      domain: "retreat.ca",
      apolloCountry: "",
      lineage: searchQueueLineage("cities"),
    });
    await seed(redis, [canada, cities]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    for (const id of ["queue-ca", "queue-cities"] as const) {
      const calls: WakeCall[] = [];
      let coco = "";
      const lines = await withInfo(async () => {
        const posted = await handleArcherFacts(
          archerPost(id, {
            hook: { text: HOOK, sourceUrl: `https://${id}.example/about`, sourceDate: "2026-11-01", kind: "offsite" },
          }),
          wakeFetch(calls),
        );
        assert.equal(posted.status, 200);
        coco = ((await posted.json()) as { coco?: string }).coco ?? "";
      });
      assert.equal(coco, "ineligible");
      assert.deepEqual(calls, []);
      assert.equal(countryFillLogs(lines).length, 0);
      const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === id);
      assert.ok(stored);
      assert.equal(stored.place, "");
      assert.equal(stored.apolloCountry, "");
      assert.equal(stored.segmentTags, undefined);
      assert.equal(leadOnDesk(stored), false);
      assert.equal(leadInPhaseOne(stored), false);
    }
  });

  test("an existing country on a US-queue card is not replaced", async () => {
    const redis = use(memoryRedis());
    const canadaTags = { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "Canada", fitBand: "strong" };
    const usTags = { segment: "tech", titleClass: "people", sizeBand: "51-200", country: "United States", fitBand: "strong" };
    await seed(redis, [
      openCountryCard({
        id: "kept-ca",
        domain: "kept-ca.example",
        place: "Calgary, Alberta, Canada",
        apolloCountry: "",
        segmentTags: canadaTags,
        lineage: searchQueueLineage("us"),
      }),
      openCountryCard({
        id: "kept-us",
        domain: "kept-us.example",
        place: "Austin, United States",
        apolloCountry: "",
        segmentTags: usTags,
        lineage: searchQueueLineage("us"),
      }),
    ]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    for (const id of ["kept-ca", "kept-us"] as const) {
      const lines = await withInfo(async () => {
        const posted = await handleArcherFacts(
          archerPost(id, {
            hook: { text: HOOK, sourceUrl: `https://${id}.example/about`, sourceDate: "2026-11-01", kind: "offsite" },
          }),
        );
        assert.equal(posted.status, 200);
      });
      assert.equal(countryFillLogs(lines).length, 0);
    }
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const keptCanada = book?.companies.find((item) => item.id === "kept-ca");
    const keptUs = book?.companies.find((item) => item.id === "kept-us");
    assert.equal(keptCanada?.place, "Calgary, Alberta, Canada");
    assert.equal(keptCanada?.apolloCountry, "");
    assert.deepEqual(keptCanada?.segmentTags, canadaTags);
    assert.equal(keptUs?.place, "Austin, United States");
    assert.equal(keptUs?.apolloCountry, "");
    assert.deepEqual(keptUs?.segmentTags, usTags);
  });

  test("a stored Apollo country wins over the US search queue", async () => {
    const redis = use(memoryRedis());
    const card = openCountryCard({
      id: "apollo-wins",
      domain: "harbour.example",
      apolloCountry: "Canada",
      apolloOrgId: "org-harbour",
      lineage: searchQueueLineage("us"),
    });
    await seed(redis, [card]);
    process.env[ARCHER_FACT_RETURN.tokenEnv] = ARCHER_TOKEN;
    const lines = await withInfo(async () => {
      const posted = await handleArcherFacts(
        archerPost("apollo-wins", {
          hook: { text: HOOK, sourceUrl: "https://harbour.example/about", sourceDate: "2026-11-01", kind: "offsite" },
        }),
      );
      assert.equal(posted.status, 200);
    });
    const fills = countryFillLogs(lines);
    assert.equal(fills.length, 1);
    assert.equal(fills[0]?.source, "apollo-row");
    assert.equal(fills[0]?.new, "Canada");
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies.find((item) => item.id === "apollo-wins");
    assert.ok(stored);
    assert.equal(stored.place, "Canada");
    assert.equal(stored.segmentTags?.country, "Canada");
    assert.equal(stored.apolloCountry, "Canada");
  });
});
