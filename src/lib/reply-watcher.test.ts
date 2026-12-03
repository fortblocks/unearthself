import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { CLIENT_SECRET_ENV_NAMES } from "./client-bundle-guard.ts";
import { HUNTER_OUTREACH_KEY, qualifyingFailures, readOutreachRecord, type OutreachRecord } from "./hunter-outreach.ts";
import { dncBlocks } from "./hunter-phase.ts";
import { REPLY_WATCHER_RETURN, REPLY_WATCHER_WRITE_TOKEN_ENV, handleReplyWatcher } from "./reply-watcher.ts";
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
  const redis = {
    hashes,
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
      assert.deepEqual(stored.replyWatch?.events, [{ type: item.type, at, messageId: item.messageId }]);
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

  test("posting the same Gmail message id again changes nothing", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    const sibling = company({ id: "bea", email: "bea@northwind.example", buyerName: "Bea North" });
    await seed(redis, [person, sibling]);
    const first = await post(event({ type: "opt-out", messageId: "samegmailid01" }), `Bearer ${TOKEN}`);
    assert.equal(first.status, 200);
    const before = await snapshot(redis);
    const second = await post(
      event({ type: "opt-out", messageId: "samegmailid01", removeCompany: true, at: new Date(Date.now() - 60_000).toISOString() }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(second.status, 200);
    const body = (await second.json()) as { duplicate: boolean };
    assert.equal(body.duplicate, true);
    assert.deepEqual(await snapshot(redis), before);
    const today = edmontonToday();
    const dnc = await loadDoNotContact(redis as unknown as LeadsRedis);
    assert.equal(dncBlocks(dnc, sibling.domain, sibling.email, today), false);
  });

  test("an unknown recipient is refused and nothing is written", async () => {
    const redis = use(memoryRedis());
    const person = company({ id: "ada" });
    await seed(redis, [person]);
    const before = await snapshot(redis);
    const unknown = await post(event({ email: "nobody@northwind.example", messageId: "unknownmsg0001" }), `Bearer ${TOKEN}`);
    assert.equal(unknown.status, 404);
    assert.deepEqual((await unknown.json()) as { error: string }, { error: "unknown-recipient" });
    const wrongCard = await post(
      event({ cardId: "missing", messageId: "unknownmsg0002" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(wrongCard.status, 404);
    const otherCard = await post(
      event({ cardId: "bea", email: "ada@northwind.example", messageId: "unknownmsg0003" }),
      `Bearer ${TOKEN}`,
    );
    assert.equal(otherCard.status, 404);
    assert.deepEqual(await snapshot(redis), before);
  });
});
