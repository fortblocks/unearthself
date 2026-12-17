import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import {
  COCO_PREDRAFT_BURST,
  COCO_PREDRAFT_MAX_PASSES,
  PREDRAFT_LOOKBACK_DAYS,
  cocoPredraftWake,
  predraftCounterKey,
  predraftFiledLeads,
  predraftWakeTarget,
  selectPredraftCompanies,
  type PredraftWakeTarget,
} from "./coco-predraft.ts";
import { HUNTER_OUTREACH_KEY, wakeCocoDraft, type OutreachRecord, type WakeFetch } from "./hunter-outreach.ts";
import { spendCounterKey } from "./hunter-phase.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const TODAY = "2026-12-01";
const WRITE = "w".repeat(32);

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
    hook:
      "hook" in partial
        ? partial.hook
        : {
            text: "The about page names a leadership offsite.",
            sourceUrl: "https://northwind.example/about",
            sourceDate: "2026-11-01",
            kind: "offsite",
          },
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
    emailMx: partial.emailMx,
    pipeline: partial.pipeline,
    signals: partial.signals,
    facts: partial.facts,
    profileHits: partial.profileHits,
    consent:
      "consent" in partial
        ? partial.consent
        : {
            country: "Canada",
            publishedEmailUrl: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
            recordedAt: "2026-12-01T12:00:00.000Z",
            writer: "Chris",
          },
  };
}

function outreach(partial: Partial<OutreachRecord> & { cardId: string }): OutreachRecord {
  return {
    cardId: partial.cardId,
    touches: partial.touches ?? 0,
    events: partial.events ?? [],
    firstSentAt: partial.firstSentAt,
    sendApproved: partial.sendApproved,
    draftSkipped: partial.draftSkipped,
    draftRejected: partial.draftRejected,
    drafts: partial.drafts,
  };
}

function memoryRedis() {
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

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

function use(redis: ReturnType<typeof memoryRedis>) {
  useRedisClientForTests(redis as unknown as LeadsRedis);
  return redis;
}

function wakeFetch(woke: string[]): WakeFetch {
  return async (_url, init) => {
    const body = JSON.parse(init.body) as { cardId?: string };
    if (body.cardId) woke.push(body.cardId);
    return { status: 202 };
  };
}

describe("predraft lookback", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ["HUNTER_WRITE_TOKEN", "COCO_DRAFT_WEBHOOK_URL", "COCO_DRAFT_WEBHOOK_KEY", "COCO_DRAFT_WEBHOOK_HEADER"]) {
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

  test("an older contact-ready card inside the window is picked, and one outside is not", () => {
    assert.equal(PREDRAFT_LOOKBACK_DAYS, 7);
    const inside = shiftDay(TODAY, -(PREDRAFT_LOOKBACK_DAYS - 1));
    const outside = shiftDay(TODAY, -PREDRAFT_LOOKBACK_DAYS);
    const picked = selectPredraftCompanies(
      [
        company({ id: "older", filedOn: inside, cocoDraft: "pending", hunterScore: 40 }),
        company({ id: "stale", filedOn: outside, cocoDraft: "pending", hunterScore: 99 }),
        company({ id: "blank", cocoDraft: "pending", hunterScore: 99 }),
        company({ id: "future", filedOn: shiftDay(TODAY, 1), hunterScore: 99 }),
      ],
      new Map(),
      [],
      TODAY,
    );
    assert.deepEqual(
      picked.map((item) => item.id),
      ["older"],
    );
  });

  test("today's cards come first, then older cards by score, with the oldest last", () => {
    const yesterday = shiftDay(TODAY, -1);
    const mid = shiftDay(TODAY, -3);
    const oldest = shiftDay(TODAY, -(PREDRAFT_LOOKBACK_DAYS - 1));
    const todayHigh = company({ id: "today-high", filedOn: TODAY, hunterScore: 90 });
    const rows = [
      company({ id: "today-low", filedOn: TODAY, hunterScore: 10 }),
      todayHigh,
      { ...todayHigh },
      company({ id: "older-top", filedOn: yesterday, hunterScore: 100 }),
      company({ id: "older-mid", filedOn: mid, hunterScore: 50 }),
      company({ id: "older-old-high", filedOn: oldest, hunterScore: 80 }),
      company({ id: "older-oldest", filedOn: oldest, hunterScore: 50 }),
    ];
    const picked = selectPredraftCompanies(rows, new Map(), [], TODAY);
    assert.deepEqual(
      picked.map((item) => item.id),
      ["today-high", "today-low", "older-top", "older-old-high", "older-mid", "older-oldest"],
    );
  });

  test("existing screens still leave out skipped, expired, checked, blocked, and answered cards", () => {
    const filedOn = shiftDay(TODAY, -2);
    const records = new Map<string, OutreachRecord>([
      [
        "needs",
        outreach({
          cardId: "needs",
          draftSkipped: { reason: "Needs research", touch: 1, at: "2026-11-29T00:00:00.000Z" },
        }),
      ],
      [
        "answered-draft",
        outreach({
          cardId: "answered-draft",
          events: [{ eventId: "evt-drafted", type: "drafted", at: "2026-11-29T00:00:00.000Z", touch: 1 }],
        }),
      ],
      [
        "answered-skip",
        outreach({
          cardId: "answered-skip",
          events: [
            {
              eventId: "evt-skip",
              type: "draft_skipped",
              at: "2026-11-29T00:00:00.000Z",
              touch: 1,
              reason: "No angle",
            },
          ],
        }),
      ],
      [
        "rejected",
        outreach({
          cardId: "rejected",
          draftRejected: { at: "2026-11-29T00:00:00.000Z", check: "em-dash" },
        }),
      ],
      ["sent", outreach({ cardId: "sent", firstSentAt: "2026-11-29T00:00:00.000Z", touches: 1 })],
      [
        "has-draft",
        outreach({
          cardId: "has-draft",
          drafts: { "1": { subject: "A note", body: "Hello from Drumheller." } },
        }),
      ],
    ]);
    const picked = selectPredraftCompanies(
      [
        company({ id: "ready", filedOn, cocoDraft: "pending" }),
        company({ id: "skipped", filedOn, review: "skipped" }),
        company({ id: "expired", filedOn, review: "expired-unreviewed" }),
        company({ id: "checked", filedOn, cocoDraft: "checked" }),
        company({ id: "drafted-status", filedOn, cocoDraft: "drafted" }),
        company({ id: "needs", filedOn, cocoDraft: "pending" }),
        company({ id: "answered-draft", filedOn, cocoDraft: "pending" }),
        company({ id: "answered-skip", filedOn, cocoDraft: "pending" }),
        company({ id: "rejected", filedOn, cocoDraft: "pending" }),
        company({ id: "sent", filedOn, cocoDraft: "pending" }),
        company({ id: "has-draft", filedOn, cocoDraft: "pending" }),
        company({ id: "no-email", filedOn, email: "", cocoDraft: "pending" }),
        company({ id: "abroad", filedOn, place: "Berlin, Germany", city: "Elsewhere", cocoDraft: "pending" }),
      ],
      records,
      [],
      TODAY,
    );
    assert.deepEqual(
      picked.map((item) => item.id),
      ["ready"],
    );
  });

  test("predraft wakes an older undrafted card once, and does not wake it again", async () => {
    const redis = use(memoryRedis());
    const card = company({
      id: "older",
      filedOn: shiftDay(TODAY, -4),
      cocoDraft: "pending",
      hunterScore: 55,
    });
    await seed(redis, [card, { ...card }]);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const woke: string[] = [];
    const first = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(woke) });
    assert.deepEqual(first.drafted, ["older"]);
    assert.deepEqual(woke, ["older"]);
    assert.equal(first.stopped, "");
    const second = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(woke) });
    assert.deepEqual(second.drafted, []);
    assert.deepEqual(woke, ["older"]);
  });

  test("a card Coco already answered is not woken", async () => {
    const redis = use(memoryRedis());
    const filedOn = shiftDay(TODAY, -2);
    await seed(redis, [
      company({ id: "clean", filedOn, cocoDraft: "pending", hunterScore: 60 }),
      company({ id: "drafted-status", filedOn, cocoDraft: "drafted", hunterScore: 90 }),
      company({ id: "checked", filedOn, cocoDraft: "checked", hunterScore: 90 }),
      company({ id: "answered-draft", filedOn, cocoDraft: "pending", hunterScore: 90 }),
      company({ id: "answered-skip", filedOn, cocoDraft: "pending", hunterScore: 90 }),
    ]);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      "answered-draft": JSON.stringify(
        outreach({
          cardId: "answered-draft",
          events: [{ eventId: "evt-drafted", type: "drafted", at: "2026-11-29T00:00:00.000Z", touch: 1 }],
        }),
      ),
      "answered-skip": JSON.stringify(
        outreach({
          cardId: "answered-skip",
          events: [
            {
              eventId: "evt-skip",
              type: "draft_skipped",
              at: "2026-11-29T00:00:00.000Z",
              touch: 1,
              reason: "No angle",
            },
          ],
        }),
      ),
    });
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const woke: string[] = [];
    const result = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(woke) });
    assert.deepEqual(result.drafted, ["clean"]);
    assert.deepEqual(woke, ["clean"]);
  });

  test("the burst, daily counter, and spend cap are unchanged", async () => {
    assert.equal(COCO_PREDRAFT_BURST, 4);
    assert.equal(COCO_PREDRAFT_MAX_PASSES, 12);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    assert.equal(COCO_PREDRAFT_BURST * COCO_PREDRAFT_MAX_PASSES, HUNTER_DAILY_CARD_TARGET);

    const burstRedis = use(memoryRedis());
    const burstCards = ["a", "b", "c", "d", "e"].map((id) =>
      company({ id, filedOn: TODAY, hunterScore: 70, cocoDraft: "pending" }),
    );
    await seed(burstRedis, burstCards);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const burstWoke: string[] = [];
    const burst = await predraftFiledLeads({ today: TODAY, maxPasses: 1, fetchImpl: wakeFetch(burstWoke) });
    assert.deepEqual(burst.drafted, ["a", "b", "c", "d"]);
    assert.deepEqual(burstWoke, ["a", "b", "c", "d"]);
    assert.equal(burst.stopped, "");

    const capRedis = use(memoryRedis());
    await seed(capRedis, [
      company({ id: "today-low", filedOn: TODAY, hunterScore: 10, cocoDraft: "pending" }),
      company({ id: "older-high", filedOn: shiftDay(TODAY, -3), hunterScore: 99, cocoDraft: "pending" }),
    ]);
    await capRedis.set(predraftCounterKey(TODAY), HUNTER_DAILY_CARD_TARGET - 1);
    const capWoke: string[] = [];
    const capped = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(capWoke) });
    assert.deepEqual(capped.drafted, ["today-low"]);
    assert.deepEqual(capWoke, ["today-low"]);
    assert.equal(capped.stopped, "cap");
    assert.equal(await capRedis.get(predraftCounterKey(TODAY)), HUNTER_DAILY_CARD_TARGET);

    const spentRedis = use(memoryRedis());
    await seed(spentRedis, [
      company({ id: "older-spent", filedOn: shiftDay(TODAY, -2), hunterScore: 80, cocoDraft: "pending" }),
    ]);
    await spentRedis.set(spendCounterKey(TODAY.slice(0, 7)), "99999999");
    const spentWoke: string[] = [];
    const spent = await predraftFiledLeads({ today: TODAY, fetchImpl: wakeFetch(spentWoke) });
    assert.deepEqual(spent.drafted, []);
    assert.deepEqual(spentWoke, []);
    assert.equal(spent.stopped, "spend");
  });

  test("the wake target defaults to Coco and the pass can call another target", async () => {
    assert.equal(predraftWakeTarget().name, "coco");
    assert.equal(predraftWakeTarget(), cocoPredraftWake);
    assert.equal(predraftWakeTarget().wake, wakeCocoDraft);

    const redis = use(memoryRedis());
    await seed(redis, [company({ id: "older", filedOn: shiftDay(TODAY, -1), cocoDraft: "pending" })]);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const urls: string[] = [];
    const drafted = await predraftFiledLeads({
      today: TODAY,
      fetchImpl: async (url, init) => {
        urls.push(url);
        const body = JSON.parse(init.body) as { cardId?: string };
        assert.equal(body.cardId, "older");
        return { status: 202 };
      },
    });
    assert.deepEqual(drafted.drafted, ["older"]);
    assert.deepEqual(urls, ["https://hooks.example/coco"]);

    const other = use(memoryRedis());
    await seed(other, [company({ id: "later", filedOn: shiftDay(TODAY, -1), cocoDraft: "pending" })]);
    let fetched = false;
    const called: string[] = [];
    const wake: PredraftWakeTarget = {
      name: "later-step",
      wake: async (cardId) => {
        called.push(cardId);
        return { called: true, status: 202 };
      },
    };
    const swapped = await predraftFiledLeads({
      today: TODAY,
      wake,
      fetchImpl: async () => {
        fetched = true;
        return { status: 200 };
      },
    });
    assert.deepEqual(swapped.drafted, ["later"]);
    assert.deepEqual(called, ["later"]);
    assert.equal(fetched, false);
    assert.equal(predraftWakeTarget().name, "coco");
  });
});
