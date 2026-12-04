import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { spawnSync } from "node:child_process";
import {
  EMAIL_MX_RECHECK_CONCURRENCY,
  FALSE_EMAIL_MX_RECHECK_LIMIT,
  RecheckLimitError,
  emailMxRecheckErrorResponse,
  falseMxLookupEmail,
  recheckCliLimit,
  recheckCliMode,
  recheckFalseEmailMx,
  recheckLimit,
  runFalseEmailMxRecheck,
  staffEmailMxRecheckMode,
} from "./email-mx-recheck.ts";
import { LEADS_KEY, acquireBookLock, emptyBook, releaseBookLock, useRedisClientForTests, type LeadsBook, type LeadsRedis } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

function card(over: Partial<Company> & Pick<Company, "id" | "domain">): Company {
  return {
    org: "Held Co",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://example.com",
    why: "Research card.",
    buyerName: "Ada North",
    buyerTitle: "Head of People",
    email: "",
    emailSource: "",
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
    emailMx: false,
    ...over,
  } as Company;
}

const lookedUp: string[] = [];

function lookup(host: string) {
  lookedUp.push(host);
  if (host === "loopio.com") return Promise.resolve([{ exchange: "mail.loopio.com" }]);
  if (host === "pathpoint.com") {
    const error = new Error("timed out");
    (error as { code?: string }).code = "ETIMEOUT";
    return Promise.reject(error);
  }
  return Promise.resolve([]);
}

function book(companies: Company[]): { book: LeadsBook; storage: "redis" } {
  return { book: { ...emptyBook(), companies }, storage: "redis" };
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const redis: LeadsRedis = {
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
  return { values, redis };
}

test("the one-off recheck dry run reads and the write sets true only for a found mail server", async () => {
  const companies = [
    card({ id: "loopio", domain: "loopio.com", email: "ada@loopio.com", emailSource: "Apollo" }),
    card({ id: "pathpoint", domain: "pathpoint.com", email: "ada@pathpoint.com", emailSource: "Apollo" }),
    card({ id: "nomail", domain: "nomail.test", email: "ada@nomail.test", emailSource: "Apollo" }),
    card({ id: "fixture", domain: "gone.example", email: "ada@gone.example", emailSource: "Apollo" }),
    card({ id: "blank", domain: "blank.test", email: "" }),
    card({ id: "ready", domain: "ready.test", email: "ada@ready.test", emailSource: "Apollo", emailMx: true }),
    card({ id: "open", domain: "open.test", email: "ada@open.test", emailSource: "Apollo", emailMx: undefined }),
  ];
  delete companies[6]?.emailMx;
  const before = JSON.stringify(companies);
  lookedUp.length = 0;
  assert.equal(falseMxLookupEmail(companies[0]!), "postmaster@loopio.com");
  assert.equal(falseMxLookupEmail(companies[1]!), "postmaster@pathpoint.com");
  assert.equal(falseMxLookupEmail(companies[4]!), "");

  const dry = await runFalseEmailMxRecheck({
    lookup,
    load: async () => book(companies),
  });
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.wrote, false);
  assert.equal(JSON.stringify(companies), before);
  assert.equal(dry.considered, 5);
  assert.equal(dry.processed, 4);
  assert.equal(dry.remaining, 0);
  assert.deepEqual(dry.counts, { falseNegatives: 1, possibles: 1, trueNegatives: 2, skipped: 1 });
  assert.deepEqual(dry.falseNegatives, [{ id: "loopio", domain: "loopio.com" }]);
  assert.deepEqual(dry.possibles, [{ id: "pathpoint", domain: "pathpoint.com" }]);
  assert.deepEqual(dry.trueNegatives, [
    { id: "nomail", domain: "nomail.test" },
    { id: "fixture", domain: "gone.example" },
  ]);
  assert.deepEqual(dry.skipped, [{ id: "blank", domain: "blank.test" }]);
  assert.deepEqual(lookedUp, ["loopio.com", "pathpoint.com", "nomail.test"]);

  const store = memoryRedis();
  useRedisClientForTests(store.redis);
  await store.redis.set(LEADS_KEY, { ...emptyBook(), companies });
  try {
    const written = await runFalseEmailMxRecheck({ mode: "write", lookup });
    assert.equal(written.mode, "write");
    assert.equal(written.wrote, true);
    assert.equal(written.applied, 1);
    assert.equal(written.skippedChanged, 0);
    assert.equal(written.counts.skipped, 1);
    assert.equal(JSON.stringify(companies), before);
    const saved = await store.redis.get<LeadsBook>(LEADS_KEY);
    const stored = new Map((saved?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(stored.get("loopio")?.emailMx, true);
    assert.equal(stored.get("loopio")?.email, "ada@loopio.com");
    assert.equal(stored.get("pathpoint")?.emailMx, false);
    assert.equal(stored.get("pathpoint")?.email, "ada@pathpoint.com");
    assert.equal(stored.get("nomail")?.emailMx, false);
    assert.equal(stored.get("nomail")?.email, "ada@nomail.test");
    assert.equal(stored.get("fixture")?.emailMx, false);
    assert.equal(stored.get("blank")?.emailMx, false);
    assert.equal(stored.get("blank")?.email, "");
    assert.equal(stored.get("ready")?.emailMx, true);
    assert.equal(Object.hasOwn(stored.get("open") ?? {}, "emailMx"), false);
  } finally {
    useRedisClientForTests(null);
  }

  const none = await recheckFalseEmailMx(
    [card({ id: "ready", domain: "ready.test", emailMx: true })],
    { mode: "write", lookup },
  );
  assert.equal(none.report.wrote, false);
  assert.equal(none.report.counts.falseNegatives, 0);
  assert.equal(none.companies[0]?.emailMx, true);
});

test("a write re-reads under the lock and keeps edits made while the lookup ran", async () => {
  const store = memoryRedis();
  const companies = [
    card({ id: "desk", domain: "desk.test", email: "ada@desk.test", emailSource: "Apollo", buyerName: "Before" }),
    card({ id: "moved", domain: "moved.test", email: "ada@moved.test", emailSource: "Apollo" }),
    card({ id: "manual", domain: "manual.test", email: "ada@manual.test", emailSource: "Apollo" }),
    card({ id: "nomail", domain: "nomail.test", email: "ada@nomail.test", emailSource: "Apollo", why: "Before" }),
  ];
  useRedisClientForTests(store.redis);
  await store.redis.set(LEADS_KEY, { ...emptyBook(), companies });
  let edited = false;
  try {
    const written = await runFalseEmailMxRecheck({
      mode: "write",
      lookup: async (host) => {
        if (!edited) {
          edited = true;
          const current = await store.redis.get<LeadsBook>(LEADS_KEY);
          const next = (current?.companies ?? []).map((company) => {
            if (company.id === "desk") return { ...company, buyerName: "During" };
            if (company.id === "moved") return { ...company, email: "other@moved.test", emailSource: "desk" };
            if (company.id === "manual") return { ...company, emailMx: true, buyerTitle: "Kept" };
            if (company.id === "nomail") return { ...company, why: "During" };
            return company;
          });
          await store.redis.set(LEADS_KEY, { ...emptyBook(), ...current, companies: next });
        }
        if (host === "nomail.test") return [];
        return [{ exchange: `mail.${host}` }];
      },
    });
    assert.equal(written.wrote, true);
    assert.deepEqual(written.falseNegatives.map((row) => row.id), ["desk", "moved", "manual"]);
    assert.deepEqual(written.trueNegatives.map((row) => row.id), ["nomail"]);
    const saved = await store.redis.get<LeadsBook>(LEADS_KEY);
    const stored = new Map((saved?.companies ?? []).map((company) => [company.id, company]));
    const desk = stored.get("desk");
    assert.equal(desk?.email, "ada@desk.test");
    assert.equal(desk?.emailMx, true);
    assert.equal(desk?.buyerName, "During");
    const moved = stored.get("moved");
    assert.equal(moved?.email, "other@moved.test");
    assert.equal(moved?.emailSource, "desk");
    assert.equal(moved?.emailMx, false);
    const manual = stored.get("manual");
    assert.equal(manual?.email, "ada@manual.test");
    assert.equal(manual?.emailMx, true);
    assert.equal(manual?.buyerTitle, "Kept");
    const nomail = stored.get("nomail");
    assert.equal(nomail?.email, "ada@nomail.test");
    assert.equal(nomail?.emailMx, false);
    assert.equal(nomail?.why, "During");
  } finally {
    useRedisClientForTests(null);
  }
});

test("the one-off recheck caps lookups, shares a domain, and skips a blank email", async () => {
  const companies = [
    card({ id: "a", domain: "a.test", email: "ada@a.test" }),
    card({ id: "b", domain: "b.test", email: "ada@b.test" }),
    card({ id: "c", domain: "c.test", email: "ada@c.test" }),
    card({ id: "blank", domain: "blank.test", email: "  " }),
    card({ id: "same-1", domain: "loopio.com", email: "ada@loopio.com" }),
    card({ id: "same-2", domain: "loopio.com", email: "bob@loopio.com" }),
  ];
  const hosts: string[] = [];
  const limited = await recheckFalseEmailMx(companies.slice(0, 4), {
    lookup: async (host) => {
      hosts.push(host);
      return [{ exchange: `mail.${host}` }];
    },
    limit: 1,
  });
  assert.equal(limited.report.processed, 1);
  assert.equal(limited.report.remaining, 2);
  assert.equal(limited.report.counts.skipped, 1);
  assert.deepEqual(limited.report.skipped, [{ id: "blank", domain: "blank.test" }]);
  assert.deepEqual(limited.report.remainingCards.map((row) => row.id), ["b", "c"]);
  assert.deepEqual(hosts, ["a.test"]);
  assert.equal(limited.companies[0]?.emailMx, false);

  let shared = 0;
  const cached = await recheckFalseEmailMx(companies.slice(4), {
    lookup: async () => {
      shared += 1;
      return [{ exchange: "mail.loopio.com" }];
    },
  });
  assert.equal(shared, 1);
  assert.equal(cached.report.processed, 2);
  assert.equal(cached.report.counts.falseNegatives, 2);

  let active = 0;
  let maxActive = 0;
  const many = Array.from({ length: EMAIL_MX_RECHECK_CONCURRENCY + 2 }, (_, index) =>
    card({ id: `n${index}`, domain: `n${index}.test`, email: `ada@n${index}.test` }),
  );
  await recheckFalseEmailMx(many, {
    lookup: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return [{ exchange: "mail.test" }];
    },
  });
  assert.equal(maxActive, EMAIL_MX_RECHECK_CONCURRENCY);

  const drySkipped = await runFalseEmailMxRecheck({
    load: async () => book([card({ id: "blank", domain: "blank.test" })]),
    lookup: async () => {
      throw new Error("blank email was looked up");
    },
  });
  assert.equal(drySkipped.counts.skipped, 1);
  assert.equal(drySkipped.processed, 0);
  const store = memoryRedis();
  useRedisClientForTests(store.redis);
  await store.redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [card({ id: "blank", domain: "blank.test" }), card({ id: "loopio", domain: "loopio.com", email: "ada@loopio.com" })],
  });
  try {
    const written = await runFalseEmailMxRecheck({
      mode: "write",
      lookup: async (host) => {
        assert.equal(host, "loopio.com");
        return [{ exchange: "mail.loopio.com" }];
      },
    });
    assert.equal(written.counts.skipped, 1);
    assert.equal(written.wrote, true);
    const saved = await store.redis.get<LeadsBook>(LEADS_KEY);
    const blank = saved?.companies.find((company) => company.id === "blank");
    assert.equal(blank?.email, "");
    assert.equal(blank?.emailMx, false);
  } finally {
    useRedisClientForTests(null);
  }
});

test("the recheck defaults to a dry run and nothing in the cron calls it", () => {
  assert.equal(recheckCliMode([]), "dry-run");
  assert.equal(recheckCliMode(["--dry-run"]), "dry-run");
  assert.equal(recheckCliMode(["--write"]), "write");
  assert.equal(recheckCliMode(["--dry-run", "--write"]), "conflict");
  assert.equal(recheckCliLimit([]), FALSE_EMAIL_MX_RECHECK_LIMIT);
  assert.equal(recheckCliLimit(["--limit", "10"]), 10);
  assert.equal(recheckCliLimit(["--write", "--limit=4"]), 4);
  assert.equal(recheckLimit(null), FALSE_EMAIL_MX_RECHECK_LIMIT);
  assert.equal(recheckLimit(0), 0);
  assert.throws(() => recheckCliLimit(["--limit", "1000"]), RecheckLimitError);
  assert.throws(() => recheckCliLimit(["--limit"]), RecheckLimitError);
  assert.throws(() => recheckCliLimit(["--limit="]), RecheckLimitError);
  assert.throws(() => recheckLimit("nope"), RecheckLimitError);
  assert.throws(() => recheckLimit("10.5", null), RecheckLimitError);
  assert.deepEqual(emailMxRecheckErrorResponse(new RecheckLimitError()), { status: 400, error: "Invalid limit" });
  assert.deepEqual(emailMxRecheckErrorResponse(new Error("Lead book is busy")), { status: 503, error: "Lead book is busy" });
  assert.equal(emailMxRecheckErrorResponse(new Error("other")), null);
  assert.equal(staffEmailMxRecheckMode("GET", { mode: "write" }), "dry-run");
  assert.equal(staffEmailMxRecheckMode("POST", {}), "dry-run");
  assert.equal(staffEmailMxRecheckMode("POST", { mode: "dry-run" }), "dry-run");
  assert.equal(staffEmailMxRecheckMode("POST", { mode: "write" }), "write");

  const hunter = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../routes/api.hunter.staff.email-mx-recheck.ts", import.meta.url), "utf8");
  const script = readFileSync(new URL("../../scripts/recheck-false-email-mx.ts", import.meta.url), "utf8");
  assert.equal(hunter.includes("runFalseEmailMxRecheck"), false);
  assert.equal(hunter.includes("email-mx-recheck.ts"), false);
  assert.equal(cron.includes("runFalseEmailMxRecheck"), false);
  assert.equal(cron.includes("/api/hunter/staff/email-mx-recheck"), false);
  assert.match(route, /await requireStaffSession\(\)/);
  assert.match(route, /staffEmailMxRecheckMode/);
  assert.match(route, /searchParams\.get\("limit"\)/);
  assert.match(route, /emailMxRecheckErrorResponse/);
  assert.match(route, /status: mapped\.status/);
  assert.match(script, /recheckCliMode/);
  assert.match(script, /recheckCliLimit/);
  assert.match(script, /process\.exit\(1\)/);
  assert.match(script, /--write/);
  assert.match(script, /--limit/);
});

test("an unknown or clean no leaves a mailbox that was set true during the one-off lookup", async () => {
  const store = memoryRedis();
  const companies = [
    card({ id: "unknown", domain: "pathpoint.com", email: "ada@pathpoint.com", emailSource: "Apollo", buyerTitle: "Before" }),
    card({ id: "nomail", domain: "nomail.test", email: "ada@nomail.test", emailSource: "Apollo", buyerName: "Before" }),
  ];
  useRedisClientForTests(store.redis);
  await store.redis.set(LEADS_KEY, { ...emptyBook(), companies });
  let edited = false;
  try {
    const written = await runFalseEmailMxRecheck({
      mode: "write",
      lookup: async (host) => {
        if (!edited) {
          edited = true;
          const current = await store.redis.get<LeadsBook>(LEADS_KEY);
          const next = (current?.companies ?? []).map((company) => {
            if (company.id === "unknown") return { ...company, emailMx: true, buyerTitle: "Kept" };
            if (company.id === "nomail") return { ...company, emailMx: true, buyerName: "Kept" };
            return company;
          });
          await store.redis.set(LEADS_KEY, { ...emptyBook(), ...current, companies: next });
        }
        if (host === "nomail.test") return [];
        const error = new Error("timed out");
        (error as { code?: string }).code = "ETIMEOUT";
        return Promise.reject(error);
      },
    });
    assert.equal(written.wrote, false);
    assert.equal(written.applied, 0);
    assert.equal(written.skippedChanged, 2);
    const saved = await store.redis.get<LeadsBook>(LEADS_KEY);
    const stored = new Map((saved?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(stored.get("unknown")?.email, "ada@pathpoint.com");
    assert.equal(stored.get("unknown")?.emailMx, true);
    assert.equal(stored.get("unknown")?.buyerTitle, "Kept");
    assert.equal(stored.get("nomail")?.email, "ada@nomail.test");
    assert.equal(stored.get("nomail")?.emailMx, true);
    assert.equal(stored.get("nomail")?.buyerName, "Kept");
  } finally {
    useRedisClientForTests(null);
  }
});

test("a dry run leaves the seeded book byte-identical", async () => {
  const store = memoryRedis();
  const seeded = {
    ...emptyBook(),
    companies: [card({ id: "loopio", domain: "loopio.com", email: "ada@loopio.com", emailSource: "Apollo", buyerName: "Seeded" })],
  };
  useRedisClientForTests(store.redis);
  await store.redis.set(LEADS_KEY, seeded);
  const before = JSON.stringify(store.values.get(LEADS_KEY));
  try {
    const dry = await runFalseEmailMxRecheck({
      lookup: async () => [{ exchange: "mail.loopio.com" }],
    });
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.wrote, false);
    assert.equal(dry.applied, 0);
    assert.equal(dry.skippedChanged, 0);
    assert.equal(dry.counts.falseNegatives, 1);
    assert.equal(JSON.stringify(store.values.get(LEADS_KEY)), before);
    assert.equal((store.values.get(LEADS_KEY) as LeadsBook).companies[0]?.emailMx, false);
    assert.equal((store.values.get(LEADS_KEY) as LeadsBook).companies[0]?.buyerName, "Seeded");
  } finally {
    useRedisClientForTests(null);
  }
});

test("an invalid limit is rejected and a busy book is reported as busy", async () => {
  const cli = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/recheck-false-email-mx.ts", "--limit", "nope"],
    { cwd: new URL("../..", import.meta.url).pathname, encoding: "utf8" },
  );
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /Invalid limit/);

  const store = memoryRedis();
  useRedisClientForTests(store.redis);
  await store.redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: [card({ id: "loopio", domain: "loopio.com", email: "ada@loopio.com" })],
  });
  assert.equal(await acquireBookLock(store.redis, "held"), true);
  try {
    await assert.rejects(
      () => runFalseEmailMxRecheck({
        mode: "write",
        lookup: async () => [{ exchange: "mail.loopio.com" }],
      }),
      (error: unknown) => error instanceof Error && error.message === "Lead book is busy",
    );
  } finally {
    await releaseBookLock(store.redis, "held");
    useRedisClientForTests(null);
  }
});
