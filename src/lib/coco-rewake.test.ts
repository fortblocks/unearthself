import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  COCO_REWAKE_KEY_PREFIX,
  COCO_REWAKE_TTL_SECONDS,
  cocoRewakeKey,
  rewakeUncheckedCocoDrafts,
} from "./coco-rewake.ts";
import { predraftWakeTarget } from "./coco-predraft.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { emptyHunterPredraftFunnel } from "./hunter-predraft-funnel.ts";
import { HUNTER_OUTREACH_KEY, OUTREACH_SEND_ENABLED, wakeCocoDraft, type OutreachRecord } from "./hunter-outreach.ts";
import { cocoRewakeSlot, edmontonClock } from "./hunter-time.ts";
import { dncField, makeDncEntry } from "./hunter-phase.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { HUNTER_KEY } from "./leads-hunter.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";
import { HUMAN_SEND_MODE } from "./outreach-send.ts";

const DAY = "2026-12-02";
const WRITE = "w".repeat(32);

/** A UTC instant whose America/Edmonton clock is this date and time. Offset follows the zone, including daylight saving. */
function atEdmonton(date: string, hour: number, minute: number) {
  const [year, month, day] = date.split("-").map(Number);
  for (let offset = 5; offset <= 8; offset += 1) {
    const utc = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour + offset, minute));
    const clock = edmontonClock(utc);
    if (clock.date === date && clock.hour === hour && clock.minute === minute) return utc;
  }
  throw new Error(`no edmonton instant ${date} ${hour}:${minute}`);
}

const AT = {
  "0630": atEdmonton(DAY, 6, 30),
  "0700": atEdmonton(DAY, 7, 0),
  "0730": atEdmonton(DAY, 7, 30),
  "0800": atEdmonton(DAY, 8, 0),
} as const;

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? `${partial.id}.example`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "Desk card.",
    whySources: partial.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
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
    filedOn: partial.filedOn ?? DAY,
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    cocoDraft: partial.cocoDraft,
    archivedOn: partial.archivedOn,
    pipeline: partial.pipeline,
    isTestCard: partial.isTestCard,
    cardFlags: partial.cardFlags,
    emailMx: partial.emailMx,
  };
}

function record(partial: Partial<OutreachRecord> & { cardId: string }): OutreachRecord {
  return {
    cardId: partial.cardId,
    touches: partial.touches ?? 0,
    events: partial.events ?? [],
    firstSentAt: partial.firstSentAt,
    optedOutAt: partial.optedOutAt,
    drafts: partial.drafts,
  };
}

type SetCall = { key: string; value: unknown; opts?: { nx?: true; ex?: number } };

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const sets: SetCall[] = [];
  const redis = {
    sets,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, opts);
      sets.push({ key, value, opts });
      return "OK" as const;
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

function book(): Company[] {
  return [
    company({ id: "card-drafted", cocoDraft: "drafted" }),
    company({ id: "card-old", cocoDraft: "drafted", filedOn: "2026-01-01" }),
    company({
      id: "card-posted",
      cocoDraft: "pending",
    }),
    company({ id: "card-checked", cocoDraft: "checked" }),
    company({ id: "card-sent", cocoDraft: "drafted" }),
    company({ id: "card-dnc", cocoDraft: "drafted" }),
    company({ id: "card-archived", cocoDraft: "drafted", archivedOn: "2026-12-01" }),
    company({ id: "card-opted", cocoDraft: "drafted" }),
    company({ id: "card-blocked", cocoDraft: "drafted", pipeline: "lost" }),
    company({ id: "card-skipped", cocoDraft: "drafted", review: "skipped" }),
    company({ id: "card-pending", cocoDraft: "pending" }),
    company({ id: "card-test", cocoDraft: "drafted", isTestCard: true }),
  ];
}

const WOKE_IDS = ["card-drafted", "card-old", "card-posted"];

async function seed(redis: ReturnType<typeof memoryRedis>) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: book() });
  const posted = record({
    cardId: "card-posted",
    events: [{ eventId: "evt-posted", type: "drafted", at: "2026-12-01T18:00:00.000Z" }],
  });
  const sent = record({
    cardId: "card-sent",
    touches: 1,
    firstSentAt: "2026-12-01T18:00:00.000Z",
  });
  const opted = record({
    cardId: "card-opted",
    optedOutAt: "2026-12-01T18:00:00.000Z",
  });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [posted.cardId]: JSON.stringify(posted),
    [sent.cardId]: JSON.stringify(sent),
    [opted.cardId]: JSON.stringify(opted),
  });
  const dnc = book().find((item) => item.id === "card-dnc");
  const entry = makeDncEntry({
    domain: dnc?.domain ?? "card-dnc.example",
    reason: "dont-contact",
    today: DAY,
  });
  await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
}

function claims(redis: ReturnType<typeof memoryRedis>) {
  return redis.sets.filter((call) => call.key.startsWith(COCO_REWAKE_KEY_PREFIX));
}

function recorder() {
  const woke: string[] = [];
  const wake = async (cardId: string) => {
    woke.push(cardId);
    return { called: true, status: 202 };
  };
  return { woke, wake };
}

describe("coco rewake slots", () => {
  test("7:00 and 7:30 are the only morning slots, in both standard time and daylight time", () => {
    assert.equal(edmontonClock(AT["0700"]).date, DAY);
    assert.equal(edmontonClock(AT["0700"]).hour, 7);
    assert.equal(edmontonClock(AT["0700"]).minute, 0);
    assert.equal(edmontonClock(AT["0730"]).hour, 7);
    assert.equal(edmontonClock(AT["0730"]).minute, 30);
    assert.equal(edmontonClock(AT["0630"]).hour, 6);
    assert.equal(edmontonClock(AT["0630"]).minute, 30);
    assert.equal(edmontonClock(AT["0800"]).hour, 8);
    assert.equal(cocoRewakeSlot(AT["0700"]), "0700");
    assert.equal(cocoRewakeSlot(AT["0730"]), "0730");
    assert.equal(cocoRewakeSlot(AT["0630"]), null);
    assert.equal(cocoRewakeSlot(AT["0800"]), null);
    const summer = "2026-07-15";
    assert.equal(cocoRewakeSlot(atEdmonton(summer, 7, 0)), "0700");
    assert.equal(cocoRewakeSlot(atEdmonton(summer, 7, 30)), "0730");
    assert.equal(cocoRewakeSlot(atEdmonton(summer, 6, 30)), null);
    assert.equal(cocoRewakeSlot(atEdmonton(summer, 8, 0)), null);
  });
});

describe("morning coco rewake", { concurrency: 1 }, () => {
  let redis: ReturnType<typeof memoryRedis>;
  let killWas: string | undefined;
  let writeWas: string | undefined;

  beforeEach(async () => {
    killWas = process.env.HUNTER_KILL_SWITCH;
    writeWas = process.env.HUNTER_WRITE_TOKEN;
    delete process.env.HUNTER_KILL_SWITCH;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
  });

  afterEach(() => {
    useRedisClientForTests(null);
    if (killWas == null) delete process.env.HUNTER_KILL_SWITCH;
    else process.env.HUNTER_KILL_SWITCH = killWas;
    if (writeWas == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = writeWas;
  });

  test("drafted unchecked cards wake at 7:00 and at 7:30, and the others do not", async () => {
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    try {
      const funnel = emptyHunterPredraftFunnel(DAY);
      const first = recorder();
      const atSeven = await rewakeUncheckedCocoDrafts({ now: AT["0700"], funnel, wake: first.wake });
      assert.deepEqual(first.woke.slice().sort(), WOKE_IDS.slice().sort());
      assert.equal(atSeven.slot, "0700");
      assert.equal(atSeven.killed, false);
      assert.equal(atSeven.candidates, WOKE_IDS.length);
      assert.equal(atSeven.woken, WOKE_IDS.length);
      assert.equal(atSeven.candidates, atSeven.woken + atSeven.skipped.already + atSeven.skipped.failed);
      assert.equal(atSeven.skipped.checked, 1);
      assert.equal(atSeven.skipped.sent, 1);
      assert.equal(atSeven.skipped.optedOut, 1);
      assert.equal(atSeven.skipped.dnc, 1);
      assert.equal(atSeven.skipped.archived, 1);
      assert.equal(atSeven.skipped.blocked, 2);
      assert.equal(funnel.rewakeCandidates, atSeven.candidates);
      assert.equal(funnel.rewakeWoken, atSeven.woken);
      assert.equal(funnel.rewakeSkippedChecked, 1);
      assert.equal(funnel.rewakeSkippedSent, 1);
      assert.equal(funnel.rewakeSkippedOptedOut, 1);
      assert.equal(funnel.rewakeSkippedDnc, 1);
      assert.equal(funnel.rewakeSkippedArchived, 1);
      assert.equal(funnel.rewakeSkippedBlocked, 2);
      assert.equal(funnel.rewakeSkippedAlready, 0);
      const logged = lines.filter((line) => line.includes('"coco":"rewake"'));
      assert.equal(logged.length, 1);
      const parsed = JSON.parse(logged[0] ?? "{}") as {
        coco?: string;
        day?: string;
        slot?: string;
        candidates?: number;
        woken?: number;
        skipped?: { checked?: number; sent?: number; dnc?: number; archived?: number };
      };
      assert.equal(parsed.coco, "rewake");
      assert.equal(parsed.day, DAY);
      assert.equal(parsed.slot, "0700");
      assert.equal(parsed.candidates, WOKE_IDS.length);
      assert.equal(parsed.woken, WOKE_IDS.length);
      assert.equal(parsed.skipped?.checked, 1);
      assert.equal(parsed.skipped?.sent, 1);
      assert.equal(parsed.skipped?.dnc, 1);
      assert.equal(parsed.skipped?.archived, 1);
      assert.equal(logged[0]?.includes("card-"), false);
      assert.equal(logged[0]?.includes("@"), false);
      assert.equal(logged[0]?.includes("Northwind"), false);
      assert.equal(logged[0]?.includes("Ada"), false);
      const keys = claims(redis).map((call) => call.key).sort();
      assert.deepEqual(
        keys,
        WOKE_IDS.map((id) => cocoRewakeKey(DAY, "0700", id)).sort(),
      );
      for (const call of claims(redis)) {
        assert.equal(call.opts?.nx, true);
        assert.equal(call.opts?.ex, COCO_REWAKE_TTL_SECONDS);
        assert.equal(String(call.value).includes("@"), false);
        assert.equal(String(call.value).includes("Northwind"), false);
      }

      const second = recorder();
      const atHalf = await rewakeUncheckedCocoDrafts({ now: AT["0730"], wake: second.wake });
      assert.deepEqual(second.woke.slice().sort(), WOKE_IDS.slice().sort());
      assert.equal(atHalf.slot, "0730");
      assert.equal(atHalf.woken, WOKE_IDS.length);
      const both = claims(redis).map((call) => call.key).sort();
      assert.deepEqual(
        both,
        [
          ...WOKE_IDS.map((id) => cocoRewakeKey(DAY, "0700", id)),
          ...WOKE_IDS.map((id) => cocoRewakeKey(DAY, "0730", id)),
        ].sort(),
      );
    } finally {
      console.info = original;
    }
  });

  test("6:30 and 8:00 do nothing", async () => {
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    try {
      const early = recorder();
      const at630 = await rewakeUncheckedCocoDrafts({ now: AT["0630"], wake: early.wake });
      const late = recorder();
      const at800 = await rewakeUncheckedCocoDrafts({ now: AT["0800"], wake: late.wake });
      assert.equal(at630.slot, null);
      assert.equal(at800.slot, null);
      assert.deepEqual(early.woke, []);
      assert.deepEqual(late.woke, []);
      assert.equal(at630.woken, 0);
      assert.equal(at800.woken, 0);
      assert.equal(at630.candidates, 0);
      assert.deepEqual(claims(redis), []);
      assert.equal(lines.some((line) => line.includes('"coco":"rewake"')), false);
    } finally {
      console.info = original;
    }
  });

  test("a second call in the same slot does not re-wake", async () => {
    const first = recorder();
    await rewakeUncheckedCocoDrafts({ now: AT["0700"], wake: first.wake });
    const keys = claims(redis).map((call) => call.key);
    const again = recorder();
    const second = await rewakeUncheckedCocoDrafts({ now: AT["0700"], wake: again.wake });
    assert.deepEqual(again.woke, []);
    assert.equal(second.woken, 0);
    assert.equal(second.skipped.already, WOKE_IDS.length);
    assert.equal(second.candidates, WOKE_IDS.length);
    assert.deepEqual(claims(redis).map((call) => call.key), keys);
  });

  test("the kill switch stops the re-wake", async () => {
    process.env.HUNTER_KILL_SWITCH = "on";
    const woke = recorder();
    const result = await rewakeUncheckedCocoDrafts({ now: AT["0700"], wake: woke.wake });
    assert.equal(result.killed, true);
    assert.equal(result.slot, "0700");
    assert.equal(result.woken, 0);
    assert.equal(result.candidates, 0);
    assert.deepEqual(woke.woke, []);
    assert.deepEqual(claims(redis), []);
  });

  test("a paused hunt still re-wakes at 7:00", async () => {
    await redis.set(HUNTER_KEY, { paused: true });
    const woke = recorder();
    const result = await rewakeUncheckedCocoDrafts({ now: AT["0700"], wake: woke.wake });
    assert.equal(result.woken, WOKE_IDS.length);
    assert.deepEqual(woke.woke.slice().sort(), WOKE_IDS.slice().sort());
  });

  test("the cron uses the existing Coco wake and does not send", () => {
    assert.equal(predraftWakeTarget().wake, wakeCocoDraft);
    assert.equal(predraftWakeTarget().name, "coco");
    assert.equal(OUTREACH_SEND_ENABLED, true);
    // The re-wake does not send and does not change this switch. Live is the mode on main.
    assert.equal(HUMAN_SEND_MODE, "live");
    const root = fileURLToPath(new URL("..", import.meta.url));
    const rewake = readFileSync(new URL("./coco-rewake.ts", import.meta.url), "utf8");
    const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
    const gate = readFileSync(new URL("./coco-draft.ts", import.meta.url), "utf8");
    assert.match(rewake, /predraftWakeTarget\(\)\.wake/);
    assert.match(rewake, /hunterKilled\(\)/);
    assert.equal(rewake.includes("withinWorkingHours"), false);
    assert.equal(rewake.includes("HUNTER_KEY"), false);
    assert.equal(rewake.includes(".paused"), false);
    assert.equal(rewake.includes("@upstash/redis"), false);
    assert.match(cron, /await rewakeUncheckedCocoDrafts\(\{ now, funnel \}\)/);
    assert.ok(cron.indexOf("rewakeUncheckedCocoDrafts") < cron.indexOf("runHunterBatch"));
    assert.equal(gate.includes('return company.cocoDraft === "checked"'), true);
    assert.equal(cocoRewakeKey(DAY, "0700", "card-drafted"), `${COCO_REWAKE_KEY_PREFIX}${DAY}:0700:card-drafted`);
    const allowed = new Set([
      join(root, "routes/api.cron.leads-hunter.ts"),
      join(root, "lib/coco-rewake.ts"),
      join(root, "lib/coco-rewake.test.ts"),
    ]);
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name === "node_modules") continue;
          walk(path);
          continue;
        }
        if (!/\.(?:ts|tsx)$/.test(path) || allowed.has(path)) continue;
        const text = readFileSync(path, "utf8");
        if (text.includes("coco-rewake")) hits.push(path);
      }
    };
    walk(join(root, "components"));
    walk(join(root, "routes"));
    walk(join(root, "lib"));
    assert.deepEqual(hits, []);
  });
});
