import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import { archiveUnreviewedBeforeToday } from "./lead-archive.ts";
import {
  LEAD_OUTCOMES_KEY_PREFIX,
  leadOutcomeKey,
  readLeadOutcomes,
  recordCardOptOut,
  recordLeadOutcome,
  recordReviewExpiry,
  type LeadOutcomeRecord,
} from "./lead-outcomes.ts";
import { handleOutreach, recordHumanOutreachSend, recordOptOut, type OutreachRecord } from "./hunter-outreach.ts";
import { handleHunterRead } from "./hunter-read.ts";
import { REPLY_WATCHER_WRITE_TOKEN_ENV, handleReplyWatcher } from "./reply-watcher.ts";
import { LEADS_KEY, emptyBook, saveLeadsCompanyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);
const READ = "r".repeat(32);
const WATCH = "k".repeat(32);
const AT = new Date().toISOString();
const MONTH = edmontonToday(new Date(AT)).slice(0, 7);

const ENV_KEYS = ["HUNTER_WRITE_TOKEN", "HUNTER_READ_TOKEN", REPLY_WATCHER_WRITE_TOKEN_ENV] as const;

function memoryRedis(options?: { rpush?: "throw" | "missing" }) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
  const redis = {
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
    async lpush(key: string, value: unknown) {
      const list = lists.get(key) ?? [];
      list.unshift(String(value));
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
    ...(options?.rpush === "missing"
      ? {}
      : {
          async rpush(key: string, value: string) {
            if (options?.rpush === "throw") throw new Error("store down");
            const list = lists.get(key) ?? [];
            list.push(String(value));
            lists.set(key, list);
            return list.length;
          },
        }),
  };
  return redis;
}

function card(id: string, extra: Partial<Company> = {}): Company {
  return {
    id,
    org: extra.org ?? `Org ${id}`,
    domain: extra.domain ?? `${id}.example`,
    city: extra.city ?? "Calgary",
    industry: extra.industry ?? "energy",
    sizeBand: extra.sizeBand ?? "80-800",
    sourceUrl: "https://example.com/about",
    why: "A public page names a leadership offsite.",
    buyerName: extra.buyerName ?? "Pat Buyer",
    buyerTitle: "People Lead",
    email: extra.email ?? `pat@${id}.example`,
    emailSource: extra.emailSource ?? "https://example.com/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: extra.scoutBatch ?? "",
    source: extra.source ?? "hunter",
    review: extra.review ?? "unreviewed",
    place: extra.place ?? "Calgary, Alberta, Canada",
    pipeline: extra.pipeline ?? "",
    filedOn: extra.filedOn,
    contactRetrievedOn: extra.contactRetrievedOn,
    lineage: extra.lineage,
    isTestCard: extra.isTestCard,
    cocoDraft: extra.cocoDraft,
    consent: extra.consent,
  };
}

function use(redis: ReturnType<typeof memoryRedis>) {
  useRedisClientForTests(redis as unknown as LeadsRedis);
  return redis;
}

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

async function outcomes() {
  return readLeadOutcomes(MONTH);
}

function forCard(rows: LeadOutcomeRecord[], cardId: string, outcome: LeadOutcomeRecord["outcome"]) {
  return rows.filter((row) => row.cardId === cardId && row.outcome === outcome);
}

async function watch(body: Record<string, unknown>) {
  return handleReplyWatcher(
    new Request("https://www.unearthself.xyz/api/hunter/reply-watcher", {
      method: "POST",
      headers: { authorization: `Bearer ${WATCH}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

async function postOutreach(body: Record<string, unknown>) {
  return handleOutreach(
    new Request("https://www.unearthself.xyz/api/hunter/outreach", {
      method: "POST",
      headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("lead card outcomes", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) previous[key] = process.env[key];
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    process.env.HUNTER_READ_TOKEN = READ;
    process.env[REPLY_WATCHER_WRITE_TOKEN_ENV] = WATCH;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (previous[key] == null) delete process.env[key];
      else process.env[key] = previous[key];
    }
    useRedisClientForTests(null);
  });

  test("each live event writes one outcome, and the read route returns them without PII", async () => {
    const redis = use(memoryRedis());
    const approved = card("approved", {
      domain: "approved.example",
      source: "hunter",
      place: "Calgary, Alberta, Canada",
      filedOn: "2026-11-01",
      contactRetrievedOn: "2026-11-18",
      lineage: {
        method: "search",
        query: "campaign:tech|brief:energy-offsite",
        promptVersion: "1",
        model: "test",
        scoreVersion: "1",
        signals: [],
        sourceUrl: "https://approved.example/about",
        experimentId: "",
        axis: "",
        sampleFloor: 0,
      },
    });
    await saveLeadsCompanyBook(approved);
    await saveLeadsCompanyBook({ ...approved, review: "approved" });
    await saveLeadsCompanyBook({ ...approved, review: "approved" });
    const inserted = card("inserted", { review: "approved" });
    await saveLeadsCompanyBook(inserted);
    const practice = card("practice", { isTestCard: true, review: "unreviewed" });
    await saveLeadsCompanyBook(practice);
    await saveLeadsCompanyBook({ ...practice, review: "approved" });

    const sent = card("sent", {
      domain: "sent.example",
      email: "pat@sent.example",
      buyerName: "Pat Buyer",
      emailSource: "https://sent.example/contact",
    });
    const bookAfterApprove = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies ?? [];
    await seed(redis, [...bookAfterApprove, sent]);
    const sentResult = await recordHumanOutreachSend({
      redis: redis as unknown as LeadsRedis,
      company: sent,
      touch: 1,
      subject: "A short note",
      body: "Hello from Drumheller.",
      messageId: "gmail-1",
      threadId: "thread-1",
    });
    assert.equal(sentResult.ok, true);
    const follow = await recordHumanOutreachSend({
      redis: redis as unknown as LeadsRedis,
      company: sent,
      touch: 2,
      subject: "A short follow-up",
      body: "Hello again from Drumheller.",
      messageId: "gmail-2",
      threadId: "thread-1",
    });
    assert.equal(follow.ok, true);

    const replyCard = card("reply");
    const bounceCard = card("bounce");
    const optCard = card("optwatch");
    const current = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies ?? [];
    await seed(redis, [...current, replyCard, bounceCard, optCard]);
    const reply = await watch({ type: "reply", email: replyCard.email, at: AT, messageId: "reply-1" });
    assert.equal(reply.status, 200);
    const replyAgain = await watch({ type: "reply", email: replyCard.email, at: AT, messageId: "reply-1" });
    assert.equal(replyAgain.status, 200);
    assert.equal(((await replyAgain.json()) as { duplicate: boolean }).duplicate, true);
    const bounce = await watch({ type: "bounce", email: bounceCard.email, at: AT, messageId: "bounce-1", bounceKind: "hard" });
    assert.equal(bounce.status, 200);
    const opted = await watch({ type: "opt-out", email: optCard.email, at: AT, messageId: "opt-1" });
    assert.equal(opted.status, 200);

    const deskBooked = card("deskbook");
    await saveLeadsCompanyBook(deskBooked);
    await saveLeadsCompanyBook({ ...deskBooked, pipeline: "booked" });
    const deskReplied = card("deskreply");
    await saveLeadsCompanyBook(deskReplied);
    await saveLeadsCompanyBook({ ...deskReplied, pipeline: "replied" });

    const apiBooked = card("apibook");
    const apiReplied = card("apireply");
    const optLink = card("optlink");
    const deskOpt = card("deskopt");
    const stored = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies ?? [];
    await seed(redis, [...stored, apiBooked, apiReplied, optLink, deskOpt]);
    const booking = await postOutreach({ eventId: randomUUID(), cardId: apiBooked.id, type: "booked", at: AT });
    assert.equal(booking.status, 200);
    const ingest = await postOutreach({
      eventId: randomUUID(),
      cardId: apiReplied.id,
      type: "replied",
      at: AT,
      replyType: "positive",
    });
    assert.equal(ingest.status, 200);
    const blank: OutreachRecord = { cardId: optLink.id, touches: 0, events: [] };
    const firstOpt = await recordOptOut({
      redis: redis as unknown as LeadsRedis,
      company: optLink,
      record: blank,
      scope: "person",
      at: AT,
      source: "link",
    });
    assert.equal(firstOpt.ok, true);
    if (firstOpt.ok) {
      const secondOpt = await recordOptOut({
        redis: redis as unknown as LeadsRedis,
        company: optLink,
        record: firstOpt.record,
        scope: "person",
        at: AT,
        source: "link",
      });
      assert.equal(secondOpt.ok, true);
    }
    await recordCardOptOut(deskOpt.id, deskOpt.domain, AT);

    const backlog = card("expire", { filedOn: "2020-01-01", review: "unreviewed", buyerName: "Back Log" });
    const already = card("already", { filedOn: "2020-01-01", review: "expired-unreviewed" });
    const latest = (await redis.get<{ companies: Company[] }>(LEADS_KEY))?.companies ?? [];
    await seed(redis, [...latest, backlog, already]);
    await archiveUnreviewedBeforeToday({ today: edmontonToday(new Date(AT)), now: new Date(AT) });

    const beforeExpiry = card("reviewjob", { review: "unreviewed", filedOn: "2026-11-01" });
    const afterExpiry = { ...beforeExpiry, review: "expired-unreviewed" as const };
    await recordReviewExpiry([beforeExpiry, already], [afterExpiry, already], AT);

    const rows = await outcomes();
    assert.equal(forCard(rows, "approved", "approved").length, 1);
    assert.equal(forCard(rows, "inserted", "approved").length, 0);
    assert.equal(forCard(rows, "practice", "approved").length, 0);
    const approvedRow = forCard(rows, "approved", "approved")[0];
    assert.equal(approvedRow?.domain, "approved.example");
    assert.equal(approvedRow?.segment, "tech");
    assert.equal(approvedRow?.briefSegment, "energy-offsite");
    assert.equal(approvedRow?.country, "Canada");
    assert.equal(approvedRow?.source, "hunter");
    assert.equal(approvedRow?.filedOn, "2026-11-01");
    assert.equal(approvedRow?.revealedOn, "2026-11-18");
    assert.equal(forCard(rows, "sent", "sent").length, 2);
    assert.equal(forCard(rows, "reply", "replied").length, 1);
    assert.equal(forCard(rows, "apireply", "replied").length, 1);
    assert.equal(forCard(rows, "deskreply", "replied").length, 1);
    assert.equal(forCard(rows, "deskbook", "booked").length, 1);
    assert.equal(forCard(rows, "apibook", "booked").length, 1);
    assert.equal(forCard(rows, "optwatch", "opted-out").length, 1);
    assert.equal(forCard(rows, "optlink", "opted-out").length, 1);
    assert.equal(forCard(rows, "deskopt", "opted-out").length, 1);
    assert.equal(forCard(rows, "bounce", "bounced").length, 1);
    assert.equal(forCard(rows, "expire", "expired-unreviewed").length, 1);
    assert.equal(forCard(rows, "already", "expired-unreviewed").length, 0);
    assert.equal(forCard(rows, "reviewjob", "expired-unreviewed").length, 1);

    const packed = JSON.stringify(rows);
    assert.equal(packed.includes("pat@"), false);
    assert.equal(packed.includes("Pat Buyer"), false);
    assert.equal(packed.includes("Hello from Drumheller"), false);
    assert.equal(packed.includes("Hello again from Drumheller"), false);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).filter((key) => !["cardId", "domain", "outcome", "at", "segment", "briefSegment", "country", "source", "filedOn", "revealedOn"].includes(key)), []);
    }

    const key = leadOutcomeKey(MONTH);
    assert.equal(key.startsWith(LEAD_OUTCOMES_KEY_PREFIX), true);
    const beforeRead = (redis.lists.get(key) ?? []).length;
    const denied = await handleHunterRead(new Request(`https://www.unearthself.xyz/api/hunter/read?view=outcomes&month=${MONTH}`));
    assert.equal(denied.status, 401);
    const wrong = await handleHunterRead(
      new Request(`https://www.unearthself.xyz/api/hunter/read?view=outcomes&month=${MONTH}`, {
        headers: { authorization: "Bearer not-the-read-token" },
      }),
    );
    assert.equal(wrong.status, 401);
    const badMonth = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read?view=outcomes&month=2026-13", {
        headers: { authorization: `Bearer ${READ}` },
      }),
    );
    assert.equal(badMonth.status, 400);
    assert.deepEqual(await badMonth.json(), { error: "invalid", field: "month" });
    const read = await handleHunterRead(
      new Request(`https://www.unearthself.xyz/api/hunter/read?view=outcomes&month=${MONTH}`, {
        headers: { authorization: `Bearer ${READ}` },
      }),
    );
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("cache-control"), "no-store");
    const body = (await read.json()) as { month: string; outcomes: LeadOutcomeRecord[] };
    assert.equal(body.month, MONTH);
    assert.equal(body.outcomes.length, rows.length);
    assert.equal(JSON.stringify(body).includes("pat@"), false);
    assert.equal((redis.lists.get(key) ?? []).length, beforeRead);
  });

  test("a stored line that carries an address is returned without that field", async () => {
    const redis = use(memoryRedis());
    await redis.rpush?.(
      leadOutcomeKey(MONTH),
      JSON.stringify({
        cardId: "kept",
        domain: "kept.example",
        outcome: "sent",
        at: AT,
        email: "pat@kept.example",
        buyerName: "Pat Buyer",
        body: "Hello from Drumheller.",
      }),
    );
    const rows = await readLeadOutcomes(MONTH);
    assert.equal(rows.length, 1);
    assert.equal(JSON.stringify(rows).includes("pat@"), false);
    assert.equal(JSON.stringify(rows).includes("Pat Buyer"), false);
    assert.equal(JSON.stringify(rows).includes("Drumheller"), false);
    assert.equal(rows[0]?.cardId, "kept");
  });

  test("a failing outcome write does not fail the action", async () => {
    const redis = use(memoryRedis({ rpush: "throw" }));
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      const company = card("still-saved");
      await saveLeadsCompanyBook(company);
      const saved = await saveLeadsCompanyBook({ ...company, review: "approved" });
      assert.equal(saved.companies.find((item) => item.id === "still-saved")?.review, "approved");
      const sent = await recordHumanOutreachSend({
        redis: redis as unknown as LeadsRedis,
        company,
        touch: 1,
        subject: "A short note",
        body: "Hello from Drumheller.",
        messageId: "gmail-1",
        threadId: "thread-1",
      });
      assert.equal(sent.ok, true);
      assert.equal(await readLeadOutcomes(MONTH).then((rows) => rows.length), 0);
      assert.equal(errors.some((args) => args[0] === "[leads] outcome was not recorded"), true);
    } finally {
      console.error = original;
    }
  });

  test("a store without rpush appends with lpush", async () => {
    const redis = use(memoryRedis({ rpush: "missing" }));
    const company = card("push", { domain: "push.example" });
    await recordLeadOutcome(company, "bounced", AT);
    const rows = await readLeadOutcomes(MONTH);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.outcome, "bounced");
    assert.equal(redis.lists.get(leadOutcomeKey(MONTH))?.length, 1);
  });
});
