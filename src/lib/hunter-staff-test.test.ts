import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { leadOnDefaultView } from "./coco-draft.ts";
import { handleArcherFacts } from "./archer-facts.ts";
import { ARCHER_WAKE_ENV, wakeArcherResearch } from "./archer-wake.ts";
import { predraftCounterKey, predraftFiledLeads, selectPredraftCompanies, type PredraftWakeTarget } from "./coco-predraft.ts";
import { contactReadyFiledToday, countContactReadyGain, hunterStop, isContactReady } from "./hunter-cap.ts";
import { deriveUnsubscribeKey, handleUnsubscribe, OUTREACH_SEND_ENABLED, readUnsubscribeCardId, wakeCocoDraft } from "./hunter-outreach.ts";
import { dailyFileRoom, methodStats } from "./hunter-phase.ts";
import { countExpiredBook } from "./expired-book.ts";
import { tallyOutcomeCards, readHunterSnapshot, edmontonWeekRanges } from "./hunter-read.ts";
import { handleStaffTestCard, STAFF_TEST_LINEAGE_METHOD, STAFF_TEST_ORG } from "./hunter-staff-test.ts";
import { companiesOnDesk, leadOnDesk } from "./lead-card-view.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { HUNTER_KEY } from "./leads-hunter.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { isTestCard } from "./test-card.ts";
import { redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const redis = {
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
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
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

function eligible(partial: Partial<Company> & { id: string }, options?: { hook?: false }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? `${partial.id}.example.com`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://example.com/about",
    why: partial.why ?? "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    whySources: [{ url: "https://example.com/about", label: "About" }],
    hook:
      options?.hook === false
        ? undefined
        : partial.hook === undefined
          ? {
              text: "The about page names a leadership offsite.",
              sourceUrl: "https://example.com/about",
              sourceDate: "2026-11-01",
              kind: "offsite",
            }
          : partial.hook,
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People Lead",
    email: partial.email ?? "ada@example.com",
    emailSource: partial.emailSource ?? "https://example.com/contact",
    timingNote: "",
    timingScore: 0,
    status: partial.status ?? "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: partial.source ?? "hunter",
    review: partial.review ?? "unreviewed",
    hunterScore: partial.hunterScore ?? 70,
    filedOn: partial.filedOn,
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    cocoDraft: partial.cocoDraft,
    isTestCard: partial.isTestCard,
    profileHits: partial.profileHits,
    lineage: partial.lineage,
  };
}

function post(email: string, token?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return handleStaffTestCard(
    new Request("https://www.unearthself.xyz/api/hunter/staff/test-card", {
      method: "POST",
      headers,
      body: JSON.stringify({ email }),
    }),
  );
}

describe("staff test card", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};
  let logs: string[] = [];
  let info: typeof console.info;

  beforeEach(() => {
    previous.HUNTER_WRITE_TOKEN = process.env.HUNTER_WRITE_TOKEN;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    logs = [];
    info = console.info;
    console.info = (line?: unknown) => {
      logs.push(String(line ?? ""));
    };
  });

  afterEach(() => {
    console.info = info;
    useRedisClientForTests(null);
    if (previous.HUNTER_WRITE_TOKEN == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous.HUNTER_WRITE_TOKEN;
  });

  test("the route requires the Hunter write token", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    delete process.env.HUNTER_WRITE_TOKEN;
    const missing = await post("one@example.com");
    assert.equal(missing.status, 401);
    process.env.HUNTER_WRITE_TOKEN = "short-token";
    const short = await post("one@example.com", "short-token");
    assert.equal(short.status, 401);
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    const wrong = await post("one@example.com", "x".repeat(32));
    assert.equal(wrong.status, 401);
    const get = await handleStaffTestCard(
      new Request("https://www.unearthself.xyz/api/hunter/staff/test-card", {
        method: "GET",
        headers: { authorization: `Bearer ${WRITE}` },
      }),
    );
    assert.equal(get.status, 405);
    const book = await redis.get<unknown>(LEADS_KEY);
    assert.equal(book, null);
    assert.equal(logs.join("\n").includes(WRITE), false);
  });

  test("a valid call creates one test card and a link that verifies, and the second call returns the same card", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const real = eligible({ id: "real-card", filedOn: today, email: "ada@example.com", domain: "real.example.com" });
    const hunter = { filedOn: today, filedToday: 47, callsOn: today, callsToday: 0 };
    await redis.set(HUNTER_KEY, hunter);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [real] });

    const invalid = await post("not-an-email", WRITE);
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { field: string }).field, "email");

    const first = await post("Staff-Test@Example.com", WRITE);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store");
    const created = (await first.json()) as { id: string; unsubscribeUrl: string };
    assert.deepEqual(Object.keys(created).sort(), ["id", "unsubscribeUrl"]);
    assert.match(created.unsubscribeUrl, /^https:\/\/www\.unearthself\.xyz\/u\/.+/);
    const token = created.unsubscribeUrl.slice("https://www.unearthself.xyz/u/".length);
    assert.equal(readUnsubscribeCardId(token), created.id);

    const key = deriveUnsubscribeKey(WRITE);
    assert.ok(key);
    const bodyText = JSON.stringify(created);
    for (const secret of [WRITE, key.toString("hex"), key.toString("base64"), key.toString("base64url")]) {
      assert.equal(bodyText.includes(secret), false);
      assert.equal(logs.join("\n").includes(secret), false);
    }

    const second = await post("staff-test@example.com", WRITE);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), created);

    const other = await post("two@example.com", WRITE);
    assert.equal(other.status, 200);
    const secondCard = (await other.json()) as { id: string; unsubscribeUrl: string };
    assert.notEqual(secondCard.id, created.id);
    assert.equal(readUnsubscribeCardId(secondCard.unsubscribeUrl.slice("https://www.unearthself.xyz/u/".length)), secondCard.id);

    const saved = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const tests = (saved?.companies ?? []).filter((company) => isTestCard(company));
    assert.equal(tests.length, 2);
    const stored = tests.find((company) => company.id === created.id);
    assert.ok(stored);
    assert.equal(stored.org, STAFF_TEST_ORG);
    assert.equal(stored.isTestCard, true);
    assert.equal(stored.lineage?.method, STAFF_TEST_LINEAGE_METHOD);
    assert.equal(stored.email, "staff-test@example.com");
    assert.equal(saved?.companies.some((company) => company.id === real.id), true);
    assert.deepEqual(await redis.get(HUNTER_KEY), hunter);
    assert.equal(OUTREACH_SEND_ENABLED, true);

    const page = await handleUnsubscribe(new Request(created.unsubscribeUrl, { method: "POST" }));
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /unsubscribed/i);
    assert.equal(html.includes(WRITE), false);
    assert.equal(html.includes(key.toString("hex")), false);
  });

  test("the test card is absent from the desk, counts, predraft, wakes, and the daily cap", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const real = eligible({ id: "real-card", filedOn: today, email: "ada@example.com", domain: "real.example.com", hunterScore: 10, cocoDraft: "pending" });
    real.consent = {
      country: "Canada",
      publishedEmailUrl: "https://example.com/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-01T12:00:00.000Z",
      writer: "Chris",
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [real] });
    await redis.set(HUNTER_KEY, { filedOn: today, filedToday: 3, callsOn: today, callsToday: 1 });
    const response = await post("staff-test@example.com", WRITE);
    assert.equal(response.status, 200);
    const created = (await response.json()) as { id: string };
    const saved = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stored = saved?.companies.find((company) => company.id === created.id);
    assert.ok(stored);
    assert.equal(isTestCard(stored), true);

    assert.equal(leadOnDesk(stored), false);
    assert.equal(leadOnDesk({ ...stored, isTestCard: false }), true);
    assert.equal(companiesOnDesk([stored, real]).some((company) => company.id === stored.id), false);
    assert.equal(leadOnDefaultView({ ...stored, cocoDraft: "checked" }), false);
    assert.equal(leadOnDefaultView({ ...stored, isTestCard: false, cocoDraft: "checked" }), true);

    const reals = Array.from({ length: 47 }, (_, index) =>
      eligible({
        id: `cap-${index}`,
        filedOn: today,
        email: `ada-${index}@example.com`,
        domain: `cap-${index}.example.com`,
      }),
    );
    assert.equal(isContactReady(stored), true);
    const counted = contactReadyFiledToday([...reals, stored], today);
    assert.equal(counted, 47);
    assert.equal(dailyFileRoom(counted, 48), 1);
    assert.equal(hunterStop({ filedOn: today, filedToday: counted, callsOn: today, callsToday: 0 }, today), null);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    assert.equal(countContactReadyGain(reals, [...reals, stored]), 0);
    assert.equal(countContactReadyGain([], [{ ...stored, isTestCard: false }]), 1);

    const snapshot = await readHunterSnapshot();
    assert.equal(snapshot.cards.some((card) => card.org === STAFF_TEST_ORG), false);
    assert.equal(snapshot.today.cardsFiledToday, 1);
    assert.equal(snapshot.today.contactReadyToday, 3);
    const expiredLive = {
      ...real,
      id: "expired-live",
      domain: "expired-live.example.com",
      email: "expired@example.com",
      review: "expired-unreviewed" as const,
    };
    const expiredTest = { ...stored, review: "expired-unreviewed" as const };
    const expiredCounts = countExpiredBook([expiredLive, expiredTest], today);
    assert.equal(expiredCounts.expired, 1);
    assert.equal(expiredCounts.verifiedEmail, 1);
    assert.equal(countExpiredBook([expiredTest], today).expired, 0);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [expiredLive, expiredTest] });
    const expiredSnapshot = await readHunterSnapshot();
    assert.equal(expiredSnapshot.expiredBook.expired, 1);
    assert.equal(expiredSnapshot.expiredBook.verifiedEmail, 1);
    assert.equal(expiredSnapshot.cards.some((card) => card.org === STAFF_TEST_ORG), false);
    const week = edmontonWeekRanges(today);
    const outcomes = tallyOutcomeCards(saved?.companies ?? [], week.weekToDate.start, week.weekToDate.end);
    assert.equal(outcomes.counts.cardsFiled, 1);
    assert.equal(outcomes.cards.some((card) => card.org === STAFF_TEST_ORG), false);
    const methods = methodStats(
      [
        { lineage: { method: "apollo-campaign" }, review: "approved", isTestCard: true },
        { lineage: { method: "apollo-campaign" }, review: "approved" },
      ],
      0,
    );
    assert.equal(methods.find((method) => method.method === "apollo-campaign")?.filed, 1);

    const hidden = {
      ...real,
      id: "hidden-test",
      domain: "hidden.example.com",
      email: "hidden@example.com",
      hunterScore: 99,
      isTestCard: true,
    };
    assert.deepEqual(
      selectPredraftCompanies([real, hidden, stored], new Map(), [], today).map((company) => company.id),
      ["real-card"],
    );

    await redis.set(predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET - 1);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [real, hidden, stored] });
    const woke: string[] = [];
    const archer: PredraftWakeTarget = {
      name: "archer",
      wake: async (cardId) => {
        woke.push(cardId);
        return { called: true, status: 202 };
      },
    };
    const drafted = await predraftFiledLeads({ today, wake: archer });
    assert.deepEqual(drafted.drafted, ["real-card"]);
    assert.deepEqual(woke, ["real-card"]);
    assert.equal(drafted.stopped, "");
    assert.equal(await redis.get(predraftCounterKey(today)), HUNTER_DAILY_CARD_TARGET);

    const cocoWoke: string[] = [];
    const blocked = await wakeCocoDraft(stored.id, async () => {
      cocoWoke.push(stored.id);
      return { status: 202 };
    });
    assert.equal(blocked.called, false);
    assert.deepEqual(cocoWoke, []);

    const unsourcedTest = eligible(
      {
        id: "unsourced-test",
        domain: "unsourced-test.example.com",
        email: "unsourced@example.com",
        filedOn: today,
        hunterScore: 99,
        isTestCard: true,
      },
      { hook: false },
    );
    const unsourcedReal = eligible(
      {
        id: "unsourced-real",
        domain: "unsourced-real.example.com",
        email: "unsourced-real@example.com",
        filedOn: today,
        hunterScore: 10,
      },
      { hook: false },
    );
    unsourcedReal.consent = {
      country: "Canada",
      publishedEmailUrl: "https://example.com/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-01T12:00:00.000Z",
      writer: "Chris",
    };
    const archerUrl = process.env[ARCHER_WAKE_ENV.url];
    const archerKey = process.env[ARCHER_WAKE_ENV.key];
    const archerHeader = process.env[ARCHER_WAKE_ENV.header];
    const archerToken = process.env.ARCHER_WRITE_TOKEN;
    const cocoUrl = process.env.COCO_DRAFT_WEBHOOK_URL;
    const cocoKey = process.env.COCO_DRAFT_WEBHOOK_KEY;
    const cocoHeader = process.env.COCO_DRAFT_WEBHOOK_HEADER;
    process.env[ARCHER_WAKE_ENV.url] = "https://hooks.example/archer";
    process.env[ARCHER_WAKE_ENV.key] = "archer-secret";
    process.env[ARCHER_WAKE_ENV.header] = "X-Archer-Key";
    process.env.ARCHER_WRITE_TOKEN = "b".repeat(32);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "coco-secret";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    try {
      await redis.del(predraftCounterKey(today));
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: [unsourcedReal, unsourcedTest] });
      const wakes: string[] = [];
      const archerPass = await predraftFiledLeads({
        today,
        fetchImpl: async (url, init) => {
          const body = JSON.parse(init.body) as { cardId?: string };
          wakes.push(`${url.includes("/archer") ? "archer" : "coco"}:${body.cardId ?? ""}`);
          return { status: 202 };
        },
      });
      assert.deepEqual(archerPass.drafted, ["unsourced-real"]);
      assert.deepEqual(wakes, ["coco:unsourced-real"]);
      assert.equal(archerPass.needsResearch.includes("unsourced-test"), false);
      assert.equal(await redis.get(predraftCounterKey(today)), 1);
      const directCalls: string[] = [];
      const direct = await wakeArcherResearch(unsourcedTest.id, async () => {
        directCalls.push("direct");
        return { status: 202 };
      });
      assert.equal(direct.called, false);
      assert.equal(directCalls.length, 0);
      const liveWake = await wakeArcherResearch(unsourcedReal.id, async () => {
        directCalls.push("live");
        return { status: 202 };
      });
      assert.equal(liveWake.called, true);
      assert.deepEqual(directCalls, ["live"]);
      const factCalls: string[] = [];
      const skippedPack = await handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${"b".repeat(32)}` },
          body: JSON.stringify({
            cardId: unsourcedTest.id,
            hook: {
              text: "The about page names a leadership offsite.",
              sourceUrl: "https://example.com/about",
              sourceDate: "2026-11-01",
              kind: "offsite",
            },
          }),
        }),
        async () => {
          factCalls.push(unsourcedTest.id);
          return { status: 202 };
        },
      );
      assert.equal(skippedPack.status, 200);
      assert.equal(((await skippedPack.json()) as { skipped?: string }).skipped, "test-card");
      const noFact = await handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${"b".repeat(32)}` },
          body: JSON.stringify({
            cardId: unsourcedTest.id,
            noFact: true,
            reason: "No public page names a fact.",
            checkedOn: today,
          }),
        }),
      );
      assert.equal(noFact.status, 200);
      assert.equal(((await noFact.json()) as { skipped?: string }).skipped, "test-card");
      const afterSkip = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      const skippedCard = afterSkip?.companies.find((company) => company.id === unsourcedTest.id);
      assert.equal(skippedCard?.hook, undefined);
      assert.equal(skippedCard?.isTestCard, true);
      assert.equal(factCalls.length, 0);
      const accepted = await handleArcherFacts(
        new Request("https://www.unearthself.xyz/api/hunter/archer", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${"b".repeat(32)}` },
          body: JSON.stringify({
            cardId: unsourcedReal.id,
            hook: {
              text: "The about page names a leadership offsite.",
              sourceUrl: "https://example.com/about",
              sourceDate: "2026-11-01",
              kind: "offsite",
            },
          }),
        }),
        async () => {
          factCalls.push(unsourcedReal.id);
          return { status: 202 };
        },
      );
      assert.equal(accepted.status, 200);
      const acceptedBody = (await accepted.json()) as { skipped?: string; sourced?: boolean };
      assert.equal(acceptedBody.skipped, undefined);
      assert.equal(acceptedBody.sourced, true);
      const afterPack = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      assert.equal(afterPack?.companies.find((company) => company.id === unsourcedReal.id)?.hook?.text, "The about page names a leadership offsite.");
      assert.equal(afterPack?.companies.find((company) => company.id === unsourcedTest.id)?.hook, undefined);
      assert.deepEqual(factCalls, [unsourcedReal.id]);
    } finally {
      if (archerUrl == null) delete process.env[ARCHER_WAKE_ENV.url];
      else process.env[ARCHER_WAKE_ENV.url] = archerUrl;
      if (archerKey == null) delete process.env[ARCHER_WAKE_ENV.key];
      else process.env[ARCHER_WAKE_ENV.key] = archerKey;
      if (archerHeader == null) delete process.env[ARCHER_WAKE_ENV.header];
      else process.env[ARCHER_WAKE_ENV.header] = archerHeader;
      if (archerToken == null) delete process.env.ARCHER_WRITE_TOKEN;
      else process.env.ARCHER_WRITE_TOKEN = archerToken;
      if (cocoUrl == null) delete process.env.COCO_DRAFT_WEBHOOK_URL;
      else process.env.COCO_DRAFT_WEBHOOK_URL = cocoUrl;
      if (cocoKey == null) delete process.env.COCO_DRAFT_WEBHOOK_KEY;
      else process.env.COCO_DRAFT_WEBHOOK_KEY = cocoKey;
      if (cocoHeader == null) delete process.env.COCO_DRAFT_WEBHOOK_HEADER;
      else process.env.COCO_DRAFT_WEBHOOK_HEADER = cocoHeader;
    }
    assert.equal(logs.join("\n").includes(WRITE), false);
  });
});
