import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { noHookLetter } from "./coco-letter.ts";
import {
  cleanExactFooter,
  exactFooterSpans,
  runFooterScan,
  staffFooterScanMode,
} from "./footer-scan.ts";
import {
  HUNTER_OUTREACH_KEY,
  setBadlandsFooterChoiceForTests,
  unsubscribeBlock,
  unsubscribePlain,
  unsubscribeUrl,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const redis = {
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return (values.get(key) as T) ?? null;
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
    hashes,
  };
  return redis;
}

function company(id: string): Company {
  return {
    id,
    org: "Northwind Example",
    domain: "northwind.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
    emailSource: "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: "approved",
  };
}

function record(cardId: string, body: string, editedBody?: string): OutreachRecord {
  return {
    cardId,
    touches: 0,
    events: [],
    drafts: {
      "1": {
        subject: "A short note",
        body,
        ...(editedBody != null ? { editedBody } : {}),
        noHook: true,
      },
    },
  };
}

beforeEach(() => {
  process.env.HUNTER_WRITE_TOKEN = WRITE;
  setBadlandsFooterChoiceForTests("A");
});

afterEach(() => {
  setBadlandsFooterChoiceForTests(null);
  delete process.env.HUNTER_WRITE_TOKEN;
  useRedisClientForTests(null);
});

test("GET is a dry run, and POST writes only when confirm is true", () => {
  assert.equal(staffFooterScanMode("GET", { confirm: true }), "dry-run");
  assert.equal(staffFooterScanMode("POST", null), "dry-run");
  assert.equal(staffFooterScanMode("POST", {}), "dry-run");
  assert.equal(staffFooterScanMode("POST", { confirm: false }), "dry-run");
  assert.equal(staffFooterScanMode("POST", { confirm: "true" }), "dry-run");
  assert.equal(staffFooterScanMode("POST", { mode: "write" }), "dry-run");
  assert.equal(staffFooterScanMode("POST", { confirm: true }), "write");
});

test("an exact legal footer is a span, and a similar sentence is not", () => {
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const plain = unsubscribePlain(link);
  const stored = `${letter.body}\n\n${plain}`;
  const found = exactFooterSpans(stored, link);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.text, plain);
  assert.equal(stored.slice(found[0]?.start, found[0]?.end), plain);
  const cleaned = cleanExactFooter(stored, link);
  assert.equal(cleaned.cleaned, `${letter.body}\n\n`);
  assert.equal(cleaned.cleaned.includes("Don't want these emails?"), false);

  const block = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  const whole = cleanExactFooter(block, link);
  assert.equal(whole.spans.length, 1);
  assert.equal(whole.spans[0]?.text, unsubscribeBlock(link));
  assert.equal(whole.cleaned, `${letter.body}\n\n`);

  assert.equal(exactFooterSpans(`${letter.body}\n\nChristopher Mair is our guide.`, link).length, 0);
  assert.equal(
    exactFooterSpans(
      `${letter.body}\n\nDon't want these emails? Unsubscribe here and we won't contact you again. Then the letter continues.`,
      link,
    ).length,
    0,
  );
  assert.equal(exactFooterSpans(`${letter.body}\n\n${plain.slice(0, plain.length - 8)}`, link).length, 0);
  const other = unsubscribeUrl("C-1257");
  assert.ok(other);
  assert.equal(exactFooterSpans(`${letter.body}\n\n${unsubscribePlain(other)}`, link).length, 0);
});

test("dry run lists the exact span and writes nothing", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const stored = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  const clean = record("C-1258", letter.body);
  const hit = record("C-1113", stored, `${letter.body}\n\nChristopher Mair is our guide.`);
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify(hit),
    "C-1258": JSON.stringify(clean),
  });
  const before = await redis.hgetall(HUNTER_OUTREACH_KEY);
  const report = await runFooterScan({ mode: staffFooterScanMode("GET", { confirm: true }) });
  assert.equal(report.mode, "dry-run");
  assert.equal(report.wrote, false);
  assert.equal(report.applied, 0);
  assert.deepEqual(await redis.hgetall(HUNTER_OUTREACH_KEY), before);
  assert.equal(report.matches.length, 1);
  const match = report.matches[0];
  assert.equal(match?.cardId, "C-1113");
  assert.equal(match?.touch, "1");
  assert.equal(match?.field, "body");
  assert.equal(match?.spans.length, 1);
  assert.equal(match?.spans[0]?.text, unsubscribeBlock(link));
  assert.equal(stored.slice(match?.spans[0]?.start, match?.spans[0]?.end), unsubscribeBlock(link));
  assert.equal(match?.cleaned, `${letter.body}\n\n`);
  assert.equal(report.matches.some((item) => item.cardId === "C-1258"), false);
});

test("write mode removes only the exact footer, and a dry run never does", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1257");
  assert.ok(link);
  const letter = noHookLetter(company("C-1257"));
  assert.ok(letter);
  const plain = unsubscribePlain(link);
  const body = `${letter.body}\n\n${plain}`;
  const edited = `${letter.body}\n\n${plain}\n\n${plain}`;
  const note = "Christopher Mair is our guide.";
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1257": JSON.stringify({
      ...record("C-1257", body, edited),
      touches: 0,
      events: [{ eventId: "kept", cardId: "C-1257", type: "drafted", at: "2026-12-01T00:00:00.000Z", touch: 1 }],
    }),
    "C-note": JSON.stringify(record("C-note", `${letter.body}\n\n${note}`)),
  });

  const held = await runFooterScan({ mode: staffFooterScanMode("POST", { confirm: false }) });
  assert.equal(held.wrote, false);
  assert.equal(await redis.hget(HUNTER_OUTREACH_KEY, "C-1257"), JSON.stringify({
    ...record("C-1257", body, edited),
    touches: 0,
    events: [{ eventId: "kept", cardId: "C-1257", type: "drafted", at: "2026-12-01T00:00:00.000Z", touch: 1 }],
  }));

  const report = await runFooterScan({ mode: staffFooterScanMode("POST", { confirm: true }) });
  assert.equal(report.mode, "write");
  assert.equal(report.wrote, true);
  assert.equal(report.applied, 2);
  const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-1257")) ?? "{}") as OutreachRecord;
  assert.equal(saved.drafts?.["1"]?.body, `${letter.body}\n\n`);
  assert.equal(saved.drafts?.["1"]?.editedBody, `${letter.body}\n\n\n\n`);
  assert.equal(saved.drafts?.["1"]?.body?.includes(plain), false);
  assert.equal(saved.drafts?.["1"]?.subject, "A short note");
  assert.equal(saved.drafts?.["1"]?.noHook, true);
  assert.equal(saved.events.length, 1);
  const untouched = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-note")) ?? "{}") as OutreachRecord;
  assert.equal(untouched.drafts?.["1"]?.body, `${letter.body}\n\n${note}`);
});
