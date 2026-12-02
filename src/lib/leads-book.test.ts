import assert from "node:assert/strict";
import test from "node:test";
import type { Company } from "./lead-score.ts";
import {
  LEADS_KEY,
  LEADS_LOCK_KEY,
  LEADS_REMOVED_KEY,
  acquireBookLock,
  emptyBook,
  mergeSavedCompanies,
  releaseBookLock,
  saveBook,
  useRedisClientForTests,
  type LeadsBook,
  type LeadsRedis,
} from "./leads-book.ts";
import { redisLockStore } from "./redis-fake.ts";

function card(id: string, domain: string, extra: Partial<Company> = {}): Company {
  return {
    id,
    org: extra.org ?? id,
    domain,
    source: "hunter",
    review: extra.review ?? "unreviewed",
    archivedOn: extra.archivedOn,
    status: "watch",
    ...extra,
  } as Company;
}

function book(companies: Company[], extra: Partial<LeadsBook> = {}): LeadsBook {
  return { ...emptyBook(), ...extra, companies };
}

function memoryRedis(now: () => number = () => 0) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values, now);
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
    async lrange() {
      return [];
    },
  };
}

function ids(value: unknown) {
  const companies = (value as LeadsBook | null)?.companies ?? [];
  return companies.map((company) => company.id).sort();
}

test("replacing the key with a stale snapshot drops a card; the union keeps both", () => {
  const base = [card("base", "base.example")];
  const afterHunter = [...base, card("filed", "filed.example")];
  const staleWriter = [...base, card("archer", "archer.example")];
  const replaced = staleWriter;
  assert.equal(replaced.some((company) => company.id === "filed"), false);
  const kept = mergeSavedCompanies(afterHunter, staleWriter, []);
  assert.deepEqual(kept.companies.map((company) => company.id).sort(), ["archer", "base", "filed"]);
});

test("two saves that each read the old book both keep their new cards", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, book([card("base", "base.example")]));
    await Promise.all([
      saveBook(book([card("base", "base.example"), card("filed-a", "a.example")])),
      saveBook(book([card("base", "base.example"), card("filed-b", "b.example")])),
    ]);
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["base", "filed-a", "filed-b"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a staff delete stays deleted when a stale book still contains the card", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await saveBook(book([card("keep", "keep.example"), card("gone", "gone.example"), card("other", "other.example")]));
    await saveBook(book([card("keep", "keep.example"), card("other", "other.example")]), { removeIds: ["gone"] });
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["keep", "other"]);
    await saveBook(book([card("keep", "keep.example"), card("gone", "gone.example"), card("other", "other.example")]));
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["keep", "other"]);
    const removed = await redis.get<{ id: string; domain: string }[]>(LEADS_REMOVED_KEY);
    assert.equal(removed?.some((row) => row.id === "gone" && row.domain === "gone.example"), true);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a delete and a concurrent add both stick, and the deleted card does not come back", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await saveBook(book([card("keep", "keep.example"), card("gone", "gone.example")]));
    await Promise.all([
      saveBook(book([card("keep", "keep.example")]), { removeIds: ["gone"] }),
      saveBook(book([card("keep", "keep.example"), card("gone", "gone.example"), card("filed", "filed.example")])),
    ]);
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["filed", "keep"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a stale snapshot does not clear an archive stamp, and a release does", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    const archived = card("old", "old.example", { review: "expired-unreviewed", archivedOn: "2026-12-01" });
    await saveBook(book([archived]));
    await saveBook(book([
      card("old", "old.example", { review: "unreviewed" }),
      card("filed", "filed.example"),
    ]));
    const kept = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    const old = kept.find((company) => company.id === "old");
    assert.equal(old?.archivedOn, "2026-12-01");
    assert.equal(old?.review, "expired-unreviewed");
    assert.equal(kept.some((company) => company.id === "filed"), true);
    await saveBook(
      book([card("old", "old.example", { review: "unreviewed" }), card("filed", "filed.example")]),
      { releaseArchiveIds: ["old"] },
    );
    const released = (await redis.get<LeadsBook>(LEADS_KEY))?.companies.find((company) => company.id === "old");
    assert.equal(released?.archivedOn, undefined);
    assert.equal(released?.review, "unreviewed");
    assert.equal(ids(await redis.get(LEADS_KEY)).includes("filed"), true);
  } finally {
    useRedisClientForTests(null);
  }
});

test("the read-back logs a filed id that is missing after the write", async () => {
  const redis = memoryRedis();
  const realSet = redis.set.bind(redis);
  redis.set = async (key, value, opts) => {
    if (key === LEADS_KEY && value && typeof value === "object") {
      const next = value as LeadsBook;
      return realSet(key, { ...next, companies: next.companies.filter((company) => company.id !== "filed") }, opts);
    }
    return realSet(key, value, opts);
  };
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const lines: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    lines.push(String(line ?? ""));
  };
  try {
    const saved = await saveBook(book([card("base", "base.example"), card("filed", "filed.example")]), {
      filed: [{ id: "filed", domain: "filed.example" }],
    });
    assert.equal(saved.missingFiled.length, 1);
    assert.equal(saved.missingFiled[0]?.domain, "filed.example");
    const logged = JSON.parse(lines.find((line) => line.includes("save-book-missing")) ?? "{}") as {
      missing?: { id: string; domain: string }[];
    };
    assert.deepEqual(logged.missing, [{ id: "filed", domain: "filed.example" }]);
    assert.equal(lines.some((line) => line.includes("@")), false);
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["base"]);
  } finally {
    console.error = original;
    useRedisClientForTests(null);
  }
});

test("two concurrent acquirers, only one holds the lock", async () => {
  const redis = memoryRedis();
  const [first, second] = await Promise.all([
    acquireBookLock(redis as unknown as LeadsRedis, "owner-a"),
    acquireBookLock(redis as unknown as LeadsRedis, "owner-b"),
  ]);
  assert.equal(Number(first) + Number(second), 1);
  assert.equal(await redis.get(LEADS_LOCK_KEY), first ? "owner-a" : "owner-b");
});

test("a release by a non-owner does not free the lock", async () => {
  const redis = memoryRedis();
  assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "owner"), true);
  await releaseBookLock(redis as unknown as LeadsRedis, "other");
  assert.equal(await redis.get(LEADS_LOCK_KEY), "owner");
  await releaseBookLock(redis as unknown as LeadsRedis, "owner");
  assert.equal(await redis.get(LEADS_LOCK_KEY), null);
});

test("an expired lock can be taken again, and the old token cannot clear the new one", async () => {
  const clock = { now: 1_000 };
  const redis = memoryRedis(() => clock.now);
  assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "old"), true);
  clock.now += 15_000;
  assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "new"), true);
  assert.equal(await redis.get(LEADS_LOCK_KEY), "new");
  await releaseBookLock(redis as unknown as LeadsRedis, "old");
  assert.equal(await redis.get(LEADS_LOCK_KEY), "new");
  await releaseBookLock(redis as unknown as LeadsRedis, "new");
  assert.equal(await redis.get(LEADS_LOCK_KEY), null);
});
