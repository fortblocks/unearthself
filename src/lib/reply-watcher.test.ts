import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { CLIENT_SECRET_ENV_NAMES } from "./client-bundle-guard.ts";
import { HUNTER_OUTREACH_KEY, qualifyingFailures, readOutreachRecord, type OutreachRecord } from "./hunter-outreach.ts";
import { dncBlocks } from "./hunter-phase.ts";
import { REPLY_WATCHER_RETURN, REPLY_WATCHER_UNMATCHED_KEY, REPLY_WATCHER_WRITE_TOKEN_ENV, handleReplyWatcher } from "./reply-watcher.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { LEADS_KEY, emptyBook, loadBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import { edmontonToday, type Company, type LeadConsent } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const TOKEN = "r".repeat(32);
const CONSENT: LeadConsent = {
  country: "Canada",
  emailSource: "Apollo",
  checkedOn: "2026-12-01",
  noUnsolicitedStatement: "yes",
  roleFit: "People Lead books team offsites.",
};

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
  const redis = {
    hashes,
    lists,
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
    async lpush(key: string, value: unknown) {
      const list = lists.get(key) ?? [];
      list.unshift(String(value));
      lists.set(key, list);
      return list.length;
    },
    async rpush(key: string, value: string) {
      const list = lists.get(key) ?? [];
      list.push(String(value));
      lists.set(key, list);
      return list.length;
    },
    async ltrim() {
      return "OK";
    },
    async lrange(key: string, start: number, stop: number) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length : stop + 1;
      return list.slice(start, end);
    },
  };
  return redis;
}

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? "northwind.example",
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "The about page names a leadership offsite.",
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People Lead",
    email: partial.email ?? "ada@northwind.example",
    emailSource: partial.emailSource ?? "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: partial.status ?? "watch",
    filedLeadId: "",
    draftSubject: partial.draftSubject ?? "Kept subject",
    draftBody: partial.draftBody ?? "Kept body",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "approved",
    archivedOn: partial.archivedOn ?? "2026-11-02",
    cocoDraft: partial.cocoDraft ?? "checked",
    consent: "consent" in partial ? partial.consent : CONSENT,
    hunterScore: partial.hunterScore ?? 70,
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: "enriched",
    contactSource: "Public page",
    place: "Calgary, Alberta, Canada",
    pipeline: partial.pipeline ?? "",
    pipelineOn: partial.pipelineOn ?? "",
    hook: partial.hook ?? {
      text: "The about page names a leadership offsite.",
      sourceUrl: "https://northwind.example/about",
      sourceDate: "2026-11-01",
      kind: "offsite",
      pack: { segment: "tech" },
    },
  };
}

function use(redis: ReturnType<typeof memoryRedis>) {
  useRedisClientForTests(redis as unknown as LeadsRedis);
  return redis;
}

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

function post(body: unknown, authorization?: string) {
  const headers = new Headers({ "content-type": "application/json" });
  if (authorization !== undefined) headers.set("authorization", authorization);
  return handleReplyWatcher(
    new Request("https://www.unearthself.xyz/api/hunter/reply-watcher", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

function event(partial: Record<string, unknown> = {}) {
  return {
    type: "reply",
    email: "ada@northwind.example",
    at: new Date().toISOString(),
    messageId: "18c5f3a1b2c3d4e5",
    ...partial,
  };
}

function withoutWatch(company: Company) {
  const { replyWatch: _replyWatch, ...rest } = company;
  return rest;
}

async function snapshot(redis: ReturnType<typeof memoryRedis>) {
  const book = await loadBook();
  return {
    companies: book.book.companies,
    outreach: { ...(redis.hashes.get(HUNTER_OUTREACH_KEY) ?? {}) },
    dnc: { ...(redis.hashes.get(HUNTER_DNC_KEY) ?? {}) },
  };
}

describe("POST /api/hunter/reply-watcher", () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env[REPLY_WATCHER_WRITE_TOKEN_ENV];
    process.env[REPLY_WATCHER_WRITE_TOKEN_ENV] = TOKEN;
  });

  afterEach(() => {
    if (previous == null) delete process.env[REPLY_WATCHER_WRITE_TOKEN_ENV];
    else process.env[REPLY_WATCHER_WRITE_TOKEN_ENV] = previous;
    useRedisClientForTests(null);
  });

  test("the route names the bearer token and the client bundle guard lists that name", () => {
    const route = readFileSync(new URL("../routes/api.hunter.reply-watcher.ts", import.meta.url), "utf8");
    const source = readFileSync(new URL("./reply-watcher.ts", import.meta.url), "utf8");
    assert.equal(route.includes("Route: /api/hunter/reply-watcher"), true);
    assert.equal(route.includes("Header name: Authorization"), true);
    assert.equal(route.includes("Scheme: Bearer"), true);
    assert.equal(route.includes("REPLY_WATCHER_WRITE_TOKEN"), true);
    assert.equal(REPLY_WATCHER_RETURN.method, "POST");
    assert.equal(REPLY_WATCHER_RETURN.route, "/api/hunter/reply-watcher");
    assert.equal(REPLY_WATCHER_RETURN.authHeader, "Authorization");
    assert.equal(REPLY_WATCHER_RETURN.authScheme, "Bearer");
    assert.equal(REPLY_WATCHER_RETURN.tokenEnv, "REPLY_WATCHER_WRITE_TOKEN");
    assert.equal(source.includes("bearerConfigured"), true);
    assert.equal(source.includes("outreach-send"), false);
    assert.equal(source.includes("saveBook"), true);
    assert.equal(CLIENT_SECRET_ENV_NAMES.includes("REPLY_WATCHER_WRITE_TOKEN"), true);
  });

  test("a missing, wrong, or unset token is refused", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const missing = await post(event());
    assert.equal(missing.status, 401);
    const wrong = await post(event(), "Bearer wrong-token-value-that-is-long-enough");
    assert.equal(wrong.status, 401);
    delete process.env[REPLY_WATCHER_WRITE_TOKEN_ENV];
    const unset = await post(event(), `Bearer ${TOKEN}`);
    assert.equal(unset.status, 401);
    assert.deepEqual(await snapshot(redis), before);
  });

  test("a reply, an opt-out, and a bounce each record and stop only that person", async () => {
    const today = edmontonToday();
    const cases = [
      { type: "reply", messageId: "replymsg0001", stop: "pipeline" },
      { type: "opt-out", messageId: "optoutmsg001", stop: "do-not-contact" },
      { type: "bounce", messageId: "bouncemsg001", stop: "bounced-email" },
    ] as const;
    const at = new Date().toISOString();
    for (const item of cases) {
      const redis = use(memoryRedis());
      const person = company({ id: "ada", email: "ada@northwind.example" });
      const sibling = company({
        id: "bea",
        email: "bea@northwind.example",
        buyerName: "Bea North",
        org: "Northwind Example",
      });
      const other = company({
        id: "cy",
        domain: "other.example",
        email: "cy@other.example",
        org: "Other Example",
      });
      await seed(redis, [person, sibling, other]);
      const draft: OutreachRecord = {
        cardId: "ada",
        touches: 0,
        drafts: { "1": { subject: "Kept subject", body: "Kept body", draftedAt: "2026-12-01T00:00:00.000Z" } },
        events: [],
      };
      await redis.hset(HUNTER_OUTREACH_KEY, { ada: JSON.stringify(draft) });
      const response = await post(event({ type: item.type, messageId: item.messageId, at }), `Bearer ${TOKEN}`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as { ok: boolean; duplicate: boolean; cardId: string; type: string };
      assert.equal(body.ok, true);
      assert.equal(body.duplicate, false);
      assert.equal(body.cardId, "ada");
      assert.equal(body.type, item.type);
      const book = await loadBook();
      const stored = book.book.companies.find((row) => row.id === "ada");
      const keptSibling = book.book.companies.find((row) => row.id === "bea");
      const keptOther = book.book.companies.find((row) => row.id === "cy");
      assert.ok(stored);
      assert.deepEqual(withoutWatch(stored), person);
      assert.equal(stored.replyWatch?.events.length, 1);
      assert.equal(stored.replyWatch?.events[0]?.type, item.type);
      assert.equal(stored.replyWatch?.events[0]?.at, at);
      assert.equal(stored.replyWatch?.events[0]?.messageId, item.messageId);
      assert.equal(typeof stored.replyWatch?.events[0]?.recordedAt, "string");
      assert.equal(stored.consent?.country, "Canada");
      assert.equal(stored.cocoDraft, "checked");
      assert.equal(stored.review, "approved");
      assert.equal(stored.archivedOn, "2026-11-02");
      assert.equal(stored.hook?.pack?.segment, "tech");
      assert.deepEqual(keptSibling, sibling);
      assert.deepEqual(keptOther, other);
      const record = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
      assert.equal(record?.drafts?.["1"]?.subject, "Kept subject");
      assert.equal(record?.drafts?.["1"]?.body, "Kept body");
      assert.equal(record?.events.length, 1);
      assert.equal(record?.events[0]?.messageId, item.messageId);
      assert.equal(await readOutreachRecord(redis as unknown as LeadsRedis, "bea"), null);
      const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
      const personFailures = qualifyingFailures(stored, record, dnc, today);
      const siblingFailures = qualifyingFailures(keptSibling ?? sibling, null, dnc, today);
      assert.equal(personFailures.includes(item.stop), true);
      assert.equal(siblingFailures.includes(item.stop), false);
      assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), false);
      assert.equal(dncBlocks(dnc, other.domain, other.email, today), false);
      if (item.type === "opt-out") assert.equal(dncBlocks(dnc, person.domain, person.email, today), true);
      if (item.type !== "opt-out") assert.equal(dncBlocks(dnc, person.domain, person.email, today), false);
    }
  });

  test("an opt-out with removeCompany stops the company and leaves the other cards' fields", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    const sibling = company({ id: "bea", email: "bea@northwind.example", buyerName: "Bea North" });
    const other = company({ id: "cy", domain: "other.example", email: "cy@other.example", org: "Other Example" });
    await seed(redis, [person, sibling, other]);
    const response = await post(
      event({ type: "opt-out", messageId: "companyremove1", removeCompany: true }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const book = await loadBook();
    const stored = book.book.companies.find((row) => row.id === "ada");
    const keptSibling = book.book.companies.find((row) => row.id === "bea");
    const keptOther = book.book.companies.find((row) => row.id === "cy");
    assert.deepEqual(withoutWatch(stored ?? person), person);
    assert.equal(stored?.replyWatch?.events[0]?.removeCompany, true);
    assert.deepEqual(keptSibling, sibling);
    assert.deepEqual(keptOther, other);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), true);
    assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), true);
    assert.equal(dncBlocks(dnc, other.domain, other.email, today), false);
    const record = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    assert.equal(record?.optOutScope, "company");
    assert.equal(await readOutreachRecord(redis as unknown as LeadsRedis, "bea"), null);
  });

  test("posting the same type and Gmail message id again changes nothing", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    const sibling = company({ id: "bea", email: "bea@northwind.example", buyerName: "Bea North" });
    await seed(redis, [person, sibling]);
    const first = await post(event({ type: "opt-out", messageId: "samegmailid01" }), `Bearer ${TOKEN}`);
    assert.equal(first.status, 200);
    const before = await snapshot(redis);
    const second = await post(
      event({ type: "opt-out", messageId: "samegmailid01", at: new Date(Date.now() - 60_000).toISOString(), mailbox: "later@badlandsbootcamp.com" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(second.status, 200);
    const body = (await second.json()) as { duplicate: boolean };
    assert.equal(body.duplicate, true);
    assert.deepEqual(await snapshot(redis), before);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), false);
    const book = await loadBook();
    assert.equal(book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events.length, 1);
    assert.equal(book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events[0]?.mailbox, undefined);
  });

  test("an unknown recipient is refused and nothing is written", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const wrongCard = await post(
      event({ cardId: "missing", messageId: "unknownmsg0002" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(wrongCard.status, 404);
    assert.deepEqual((await wrongCard.json()) as { error: string }, { error: "unknown-recipient" });
    const otherCard = await post(
      event({ cardId: "bea", email: "ada@northwind.example", messageId: "unknownmsg0003" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(otherCard.status, 404);
    assert.deepEqual((await otherCard.json()) as { error: string }, { error: "unknown-recipient" });
    assert.deepEqual(await snapshot(redis), before);
    assert.equal((redis.lists.get(REPLY_WATCHER_UNMATCHED_KEY) ?? []).length, 0);
  });

  test("an unmatched reply is logged and suppresses nothing", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const response = await post(
      event({ type: "reply", email: "nobody@northwind.example", messageId: "unknownmsg0001" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; type: string; unmatched: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.type, "reply");
    assert.equal(body.unmatched, true);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, "northwind.example", "nobody@northwind.example", today), false);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), false);
    const lines = redis.lists.get(REPLY_WATCHER_UNMATCHED_KEY) ?? [];
    assert.equal(lines.length, 1);
    const logged = JSON.parse(lines[0] ?? "{}") as { reason: string; type: string; email: string };
    assert.equal(logged.reason, "unmatched");
    assert.equal(logged.type, "reply");
    assert.equal(logged.email, "nobody@northwind.example");
    assert.deepEqual(await snapshot(redis), before);
  });

  test("a 5.x.x bounce with no bounceKind is hard and suppresses an unmatched address", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const response = await post(
      event({
        type: "bounce",
        email: "nobody@northwind.example",
        bounceCode: "5.1.3",
        messageId: "hard-unmatched-513",
      }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; type: string; unmatched: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.type, "bounce");
    assert.equal(body.unmatched, true);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, "northwind.example", "nobody@northwind.example", today), true);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), false);
    const lines = redis.lists.get(REPLY_WATCHER_UNMATCHED_KEY) ?? [];
    assert.equal(lines.length, 1);
    const logged = JSON.parse(lines[0] ?? "{}") as { reason: string; type: string; bounceKind?: string; bounceCode?: string };
    assert.equal(logged.reason, "unmatched");
    assert.equal(logged.type, "bounce");
    assert.equal(logged.bounceKind, "hard");
    assert.equal(logged.bounceCode, "5.1.3");
    const after = await snapshot(redis);
    assert.deepEqual(after.companies, before.companies);
    assert.deepEqual(after.outreach, before.outreach);
  });

  test("an explicit soft bounce with a 5.x.x code stays soft", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const response = await post(
      event({
        type: "bounce",
        email: "nobody@northwind.example",
        bounceKind: "soft",
        bounceCode: "5.1.1",
        messageId: "soft-5xx-unmatched",
      }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; type: string; unmatched: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.type, "bounce");
    assert.equal(body.unmatched, true);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, "northwind.example", "nobody@northwind.example", today), false);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), false);
    const lines = redis.lists.get(REPLY_WATCHER_UNMATCHED_KEY) ?? [];
    assert.equal(lines.length, 1);
    const logged = JSON.parse(lines[0] ?? "{}") as { reason: string; bounceKind?: string; bounceCode?: string };
    assert.equal(logged.reason, "unmatched");
    assert.equal(logged.bounceKind, "soft");
    assert.equal(logged.bounceCode, "5.1.1");
    assert.deepEqual(await snapshot(redis), before);
  });

  test("an unmatched opt-out still writes the do-not-contact list and logs the event", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const response = await post(
      event({
        type: "opt-out",
        email: "nobody@northwind.example",
        messageId: "<odd@mail.gmail.com>",
        at: "not-a-time",
      }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; unmatched: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.unmatched, true);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, "northwind.example", "nobody@northwind.example", today), true);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), false);
    const lines = redis.lists.get(REPLY_WATCHER_UNMATCHED_KEY) ?? [];
    assert.equal(lines.length, 1);
    const logged = JSON.parse(lines[0] ?? "{}") as { reason: string; email: string; messageId: string; at: string; rawAt?: string };
    assert.equal(logged.reason, "unmatched");
    assert.equal(logged.email, "nobody@northwind.example");
    assert.equal(logged.messageId, "<odd@mail.gmail.com>");
    assert.equal(logged.rawAt, "not-a-time");
    assert.notEqual(logged.at, "not-a-time");
    assert.equal(Number.isNaN(Date.parse(logged.at)), false);
    const book = await loadBook();
    assert.deepEqual(book.book.companies, before.companies);
    assert.equal(book.book.companies[0]?.consent?.country, "Canada");
  });

  test("an opt-out stops every card on that address", async () => {
    const redis = use(memoryRedis());
    const ada = company({ id: "ada", email: "ada@northwind.example" });
    const copy = company({ id: "bea", email: "ada@northwind.example", buyerName: "Bea North" });
    const other = company({ id: "cy", email: "cy@northwind.example", buyerName: "Cy North" });
    await seed(redis, [ada, copy, other]);
    const at = "2020-01-01T00:00:00Z";
    const response = await post(
      event({ type: "opt-out", cardId: "ada", messageId: "<id@mail.gmail.com>", at }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const book = await loadBook();
    const storedAda = book.book.companies.find((row) => row.id === "ada");
    const storedCopy = book.book.companies.find((row) => row.id === "bea");
    const storedOther = book.book.companies.find((row) => row.id === "cy");
    assert.equal(storedAda?.replyWatch?.events.length, 1);
    assert.equal(storedCopy?.replyWatch?.events.length, 1);
    assert.equal(storedAda?.replyWatch?.events[0]?.messageId, "<id@mail.gmail.com>");
    assert.equal(storedAda?.replyWatch?.events[0]?.at, "2020-01-01T00:00:00.000Z");
    assert.equal(storedAda?.replyWatch?.events[0]?.rawAt, at);
    assert.equal(storedCopy?.replyWatch?.events[0]?.messageId, "<id@mail.gmail.com>");
    assert.equal(storedOther?.replyWatch, undefined);
    assert.deepEqual(withoutWatch(storedOther ?? other), other);
    const adaRecord = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    const copyRecord = await readOutreachRecord(redis as unknown as LeadsRedis, "bea");
    assert.ok(adaRecord?.optedOutAt);
    assert.ok(copyRecord?.optedOutAt);
    assert.equal(await readOutreachRecord(redis as unknown as LeadsRedis, "cy"), null);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, ada.domain, ada.email, today), true);
    assert.equal(dncBlocks(dnc, other.domain, other.email, today), false);
    assert.equal(storedAda?.consent?.country, "Canada");
  });

  test("the event cap does not block an opt-out", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    person.replyWatch = {
      events: Array.from({ length: 50 }, (_, index) => ({
        type: "reply" as const,
        at: "2026-12-01T00:00:00.000Z",
        messageId: `prior-${index}`,
      })),
    };
    await seed(redis, [person]);
    const response = await post(event({ type: "opt-out", messageId: "optout-past-cap" }), `Bearer ${TOKEN}`);
    assert.equal(response.status, 200);
    const book = await loadBook();
    const stored = book.book.companies.find((row) => row.id === "ada");
    assert.equal(stored?.replyWatch?.events.length, 51);
    assert.equal(stored?.replyWatch?.events[50]?.type, "opt-out");
    assert.equal(stored?.replyWatch?.events[0]?.messageId, "prior-0");
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), true);
    const blocked = await post(event({ type: "reply", messageId: "reply-past-cap" }), `Bearer ${TOKEN}`);
    assert.equal(blocked.status, 409);
    const after = await loadBook();
    assert.equal(after.book.companies.find((row) => row.id === "ada")?.replyWatch?.events.length, 51);
  });

  test("a reply followed by an opt-out on the same message id records both", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const messageId = "same-id-two-types";
    const reply = await post(event({ type: "reply", messageId }), `Bearer ${TOKEN}`);
    assert.equal(reply.status, 200);
    const optOut = await post(event({ type: "opt-out", messageId }), `Bearer ${TOKEN}`);
    assert.equal(optOut.status, 200);
    const body = (await optOut.json()) as { duplicate: boolean };
    assert.equal(body.duplicate, false);
    const book = await loadBook();
    const events = book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events ?? [];
    assert.deepEqual(events.map((item) => item.type), ["reply", "opt-out"]);
    assert.equal(events[0]?.messageId, messageId);
    assert.equal(events[1]?.messageId, messageId);
    const record = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    assert.ok(record?.repliedAt);
    assert.ok(record?.optedOutAt);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), true);
  });

  test("an opt-out that widens from the person to the company is recorded", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    const sibling = company({ id: "bea", email: "bea@northwind.example", buyerName: "Bea North" });
    await seed(redis, [person, sibling]);
    const messageId = "widen-scope-1";
    const first = await post(event({ type: "opt-out", messageId }), `Bearer ${TOKEN}`);
    assert.equal(first.status, 200);
    const book = await loadBook();
    const earlier = structuredClone(book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events[0]);
    const optedOutAt = (await readOutreachRecord(redis as unknown as LeadsRedis, "ada"))?.optedOutAt;
    const second = await post(event({ type: "opt-out", messageId, removeCompany: true }), `Bearer ${TOKEN}`);
    assert.equal(second.status, 200);
    const widened = (await second.json()) as { duplicate: boolean };
    assert.equal(widened.duplicate, false);
    const after = await loadBook();
    const events = after.book.companies.find((row) => row.id === "ada")?.replyWatch?.events ?? [];
    assert.equal(events.length, 2);
    assert.deepEqual(events[0], earlier);
    assert.equal(events[1]?.removeCompany, true);
    assert.equal(events[1]?.messageId, messageId);
    const record = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    assert.equal(record?.optOutScope, "company");
    assert.equal(record?.optedOutAt, optedOutAt);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), true);
    assert.deepEqual(after.book.companies.find((row) => row.id === "bea"), sibling);
    const third = await post(event({ type: "opt-out", messageId }), `Bearer ${TOKEN}`);
    assert.equal(third.status, 200);
    assert.equal(((await third.json()) as { duplicate: boolean }).duplicate, true);
    const still = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    assert.equal(still?.optOutScope, "company");
    const finalBook = await loadBook();
    assert.equal(finalBook.book.companies.find((row) => row.id === "ada")?.replyWatch?.events.length, 2);
  });

  test("mailbox, thread, evidence, bounce fields, and writer are stored", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const response = await post(
      event({
        type: "bounce",
        messageId: "fields-msg-1",
        bounceKind: "soft",
        bounceCode: "4.2.2",
        mailbox: "chris@badlandsbootcamp.com",
        threadId: "thread-1",
        evidence: "human read",
        writer: "reply-watcher",
      }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const book = await loadBook();
    const logged = book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events[0];
    assert.equal(logged?.mailbox, "chris@badlandsbootcamp.com");
    assert.equal(logged?.threadId, "thread-1");
    assert.equal(logged?.evidence, "human read");
    assert.equal(logged?.bounceKind, "soft");
    assert.equal(logged?.bounceCode, "4.2.2");
    assert.equal(logged?.writer, "reply-watcher");
    assert.equal(typeof logged?.recordedAt, "string");
    assert.equal(Number.isNaN(Date.parse(logged?.recordedAt ?? "")), false);
    const record = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    const stored = record?.events[0] as { mailbox?: string; evidence?: string; writer?: string; recordedAt?: string };
    assert.equal(stored?.mailbox, "chris@badlandsbootcamp.com");
    assert.equal(stored?.evidence, "human read");
    assert.equal(stored?.writer, "reply-watcher");
    assert.equal(typeof stored?.recordedAt, "string");
  });

  test("an earlier event is left unchanged when a later event is stored", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const first = await post(event({ type: "reply", messageId: "earlier-msg" }), `Bearer ${TOKEN}`);
    assert.equal(first.status, 200);
    const book = await loadBook();
    const earlier = structuredClone(book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events[0]);
    const second = await post(
      event({
        type: "reply",
        messageId: "later-msg",
        mailbox: "chris@badlandsbootcamp.com",
        evidence: "the quoted phrase",
        writer: "reply-watcher",
      }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(second.status, 200);
    const after = await loadBook();
    const events = after.book.companies.find((row) => row.id === "ada")?.replyWatch?.events ?? [];
    assert.equal(events.length, 2);
    assert.deepEqual(events[0], earlier);
    assert.equal(events[1]?.mailbox, "chris@badlandsbootcamp.com");
    assert.equal(events[0]?.mailbox, undefined);
  });

  test("a hard bounce suppresses every card on that address, including one already at the cap", async () => {
    const redis = use(memoryRedis());
    const ada = company({ id: "ada", email: "ada@northwind.example" });
    const copy = company({ id: "bea", email: "ada@northwind.example", buyerName: "Bea North" });
    const other = company({ id: "cy", email: "cy@northwind.example", buyerName: "Cy North" });
    const full = Array.from({ length: 50 }, (_, index) => ({
      type: "reply" as const,
      at: "2026-12-01T00:00:00.000Z",
      messageId: `prior-${index}`,
    }));
    ada.replyWatch = { events: full };
    copy.replyWatch = { events: full.map((item) => ({ ...item })) };
    await seed(redis, [ada, copy, other]);
    const response = await post(
      event({ type: "bounce", bounceKind: "hard", bounceCode: "5.1.1", messageId: "hard-bounce-1" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const book = await loadBook();
    const storedAda = book.book.companies.find((row) => row.id === "ada");
    const storedCopy = book.book.companies.find((row) => row.id === "bea");
    const storedOther = book.book.companies.find((row) => row.id === "cy");
    assert.equal(storedAda?.replyWatch?.events.length, 51);
    assert.equal(storedCopy?.replyWatch?.events.length, 51);
    assert.equal(storedAda?.replyWatch?.events[50]?.bounceKind, "hard");
    assert.equal(storedCopy?.replyWatch?.events[50]?.bounceKind, "hard");
    assert.equal(storedAda?.replyWatch?.events[0]?.messageId, "prior-0");
    assert.equal(storedOther?.replyWatch, undefined);
    const adaRecord = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    const copyRecord = await readOutreachRecord(redis as unknown as LeadsRedis, "bea");
    assert.ok(adaRecord?.bouncedAt);
    assert.equal(adaRecord?.bouncedEmail, "ada@northwind.example");
    assert.ok(copyRecord?.bouncedAt);
    assert.equal(copyRecord?.bouncedEmail, "ada@northwind.example");
    assert.equal(await readOutreachRecord(redis as unknown as LeadsRedis, "cy"), null);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, ada.domain, ada.email, today), true);
    assert.equal(dncBlocks(dnc, copy.domain, copy.email, today), true);
    assert.equal(dncBlocks(dnc, other.domain, other.email, today), false);
    assert.equal(qualifyingFailures(storedAda ?? ada, adaRecord, dnc, today).includes("do-not-contact"), true);
    assert.equal(qualifyingFailures(storedCopy ?? copy, copyRecord, dnc, today).includes("do-not-contact"), true);
  });

  test("a soft bounce is marked soft and does not suppress the address", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    const copy = company({ id: "bea", email: "ada@northwind.example", buyerName: "Bea North" });
    await seed(redis, [person, copy]);
    const response = await post(
      event({ type: "bounce", cardId: "ada", bounceKind: "soft", bounceCode: "4.2.2", messageId: "soft-bounce-1" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const book = await loadBook();
    const stored = book.book.companies.find((row) => row.id === "ada");
    const keptCopy = book.book.companies.find((row) => row.id === "bea");
    assert.equal(stored?.replyWatch?.events.length, 1);
    assert.equal(stored?.replyWatch?.events[0]?.bounceKind, "soft");
    assert.equal(stored?.replyWatch?.events[0]?.bounceCode, "4.2.2");
    assert.deepEqual(keptCopy, copy);
    const record = await readOutreachRecord(redis as unknown as LeadsRedis, "ada");
    assert.equal(record?.bouncedAt, undefined);
    assert.equal(record?.bouncedEmail, undefined);
    assert.equal(record?.events.length, 1);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), false);
    assert.equal(qualifyingFailures(stored ?? person, record, dnc, today).includes("bounced-email"), false);
    assert.equal(qualifyingFailures(stored ?? person, record, dnc, today).includes("do-not-contact"), false);
  });

  test("a company-wide opt-out from a free-mail address writes the company domain and blocks a sibling", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada", email: "ada@gmail.com" });
    const sibling = company({ id: "bea", email: "bea@northwind.example", buyerName: "Bea North" });
    const outsider = company({ id: "cy", domain: "other.example", email: "cy@gmail.com", org: "Other Example" });
    await seed(redis, [person, sibling, outsider]);
    const response = await post(
      event({ type: "opt-out", email: "ada@gmail.com", messageId: "gmail-company-1", removeCompany: true }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dnc.some((entry) => entry.domain === "northwind.example" && entry.email === ""), true);
    assert.equal(dnc.some((entry) => entry.domain === "gmail.com" && entry.email === ""), false);
    assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), true);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), true);
    assert.equal(dncBlocks(dnc, "gmail.com", "other@gmail.com", today), false);
    assert.equal(dncBlocks(dnc, outsider.domain, outsider.email, today), false);
    const book = await loadBook();
    assert.deepEqual(book.book.companies.find((row) => row.id === "bea"), sibling);
    assert.equal(book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events[0]?.removeCompany, true);
    assert.equal(book.book.companies.find((row) => row.id === "ada")?.consent?.country, "Canada");
  });

  test("an address-level stop on a free-mail address blocks only that address", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada", email: "ada@gmail.com" });
    const sibling = company({ id: "bea", email: "bea@northwind.example", buyerName: "Bea North" });
    const otherGmail = company({ id: "cy", domain: "other.example", email: "cy@gmail.com", org: "Other Example" });
    await seed(redis, [person, sibling, otherGmail]);
    const response = await post(
      event({ type: "opt-out", email: "ada@gmail.com", messageId: "gmail-person-1" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(response.status, 200);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dnc.some((entry) => entry.domain === "gmail.com" && entry.email === "ada@gmail.com"), true);
    assert.equal(dnc.some((entry) => entry.email === ""), false);
    assert.equal(dncBlocks(dnc, person.domain, person.email, today), true);
    assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), false);
    assert.equal(dncBlocks(dnc, otherGmail.domain, otherGmail.email, today), false);
    assert.equal(dncBlocks(dnc, "gmail.com", "other@gmail.com", today), false);
    const book = await loadBook();
    assert.deepEqual(book.book.companies.find((row) => row.id === "bea"), sibling);
    assert.equal(book.book.companies.find((row) => row.id === "cy")?.replyWatch, undefined);
    assert.equal(book.book.companies.find((row) => row.id === "ada")?.replyWatch?.events.length, 1);
  });
});
