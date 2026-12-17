import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import { HUNTER_DNC_KEY, HUNTER_RESET_KEYS, HUNTER_SAMPLE_FLOOR } from "./hunter-config.ts";
import { handleHunterRead } from "./hunter-read.ts";
import {
  FROM_ADDRESS,
  OUTREACH_SEND_ENABLED,
  HUNTER_OUTREACH_KEY,
  OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER,
  UNSUBSCRIBE_KEY_RING_WINDOW_MS,
  outreachSendFromAddress,
  BOT_SEND_RECORD_ERROR,
  handleOutreach,
  handleUnsubscribe,
  recordOptOut,
  recordHumanOutreachSend,
  outreachLockKey,
  readUnsubscribeCardId,
  renderLegalReviewSample,
  unsubscribeHtml,
  plainFooterHasPhoneLine,
  OUTREACH_PHONE_LINE,
  unsubscribeKeysFromRing,
  unsubscribePlain,
  unsubscribeToken,
  unsubscribeUrl,
} from "./hunter-outreach.ts";
import { resetMayTouch, slotWeights } from "./hunter-phase.ts";
import { LEADS_KEY, emptyBook, saveBook, upsertCompany, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { appendDoNotContact, loadDoNotContact, persistCompanies, useConsentLookupForTests } from "./leads-hunter.ts";
import type { Company } from "./lead-score.ts";
import { HUMAN_SEND_MODE } from "./outreach-send.ts";
import { redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);
const PREVIOUS = "p".repeat(32);
const CARDS = "c".repeat(32);
const READ = "read-token-test";

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  let failDnc = false;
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
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      if (failDnc && key === HUNTER_DNC_KEY) throw new Error("dnc down");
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
    hashes,
    values,
    setFailDnc(next: boolean) {
      failDnc = next;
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
    whySources: partial.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People Lead",
    email: partial.email ?? "ada@northwind.example",
    emailSource: partial.emailSource ?? "https://northwind.example/contact",
    timingNote: "",
    timingScore: partial.timingScore ?? 0,
    status: partial.status ?? "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "approved",
    hunterScore: partial.hunterScore ?? 70,
    fitRating: partial.fitRating,
    hook: partial.hook,
    fieldSources: partial.fieldSources,
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    emailMx: partial.emailMx,
    cardFlags: partial.cardFlags,
    pipeline: partial.pipeline ?? "",
    pipelineOn: partial.pipelineOn ?? "",
    casl: partial.casl,
    caslStatus: partial.caslStatus,
    lineage: partial.lineage,
    signals: partial.signals,
    profileHits: partial.profileHits,
    hunterRegion: partial.hunterRegion,
    reviewedOn: partial.reviewedOn,
    consent: partial.consent,
  };
}

function sentBody(cardId: string, extra: Record<string, unknown> = {}) {
  return {
    eventId: randomUUID(),
    cardId,
    type: "sent",
    at: new Date().toISOString(),
    touch: 1,
    experimentId: "exp-1",
    variantId: "var-a",
    threadId: "thread-1",
    fromAddress: FROM_ADDRESS,
    consentBasis: "public-page",
    emailSource: "https://northwind.example/contact",
    subject: "A short note",
    body: "Hello from Drumheller.",
    ...extra,
  };
}

async function recordSent(redis: ReturnType<typeof memoryRedis>, card: Company, touch = 1, threadId = "thread-1") {
  return recordHumanOutreachSend({
    redis: redis as unknown as LeadsRedis,
    company: card,
    touch,
    subject: touch === 1 ? "A short note" : "A short follow-up",
    body: touch === 1 ? "Hello from Drumheller." : "Hello again.",
    messageId: `gmail-${touch}`,
    threadId,
  });
}

async function post(body: unknown, token = WRITE, headers: Record<string, string> = {}) {
  return handleOutreach(
    new Request("https://www.unearthself.xyz/api/hunter/outreach", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

async function read(path: string, token = CARDS) {
  return handleHunterRead(
    new Request(`https://www.unearthself.xyz${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  );
}

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

describe("coco lead book routes", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    previous.HUNTER_WRITE_TOKEN = process.env.HUNTER_WRITE_TOKEN;
    previous.HUNTER_WRITE_TOKEN_PREVIOUS = process.env.HUNTER_WRITE_TOKEN_PREVIOUS;
    previous.HUNTER_UNSUBSCRIBE_KEY_RING = process.env.HUNTER_UNSUBSCRIBE_KEY_RING;
    previous.HUNTER_CARDS_TOKEN = process.env.HUNTER_CARDS_TOKEN;
    previous.HUNTER_READ_TOKEN = process.env.HUNTER_READ_TOKEN;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    process.env.HUNTER_READ_TOKEN = READ;
    delete process.env.HUNTER_WRITE_TOKEN_PREVIOUS;
    delete process.env.HUNTER_UNSUBSCRIBE_KEY_RING;
  });

  afterEach(() => {
    useConsentLookupForTests(null);
    useRedisClientForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("1. write auth fails closed and does not log the token or the letter", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-auth", email: "ada.secret@northwind.example" });
    await seed(redis, [card]);
    delete process.env.HUNTER_WRITE_TOKEN;
    const unset = await post(sentBody(card.id, { emailSource: card.emailSource }));
    assert.equal(unset.status, 401);
    process.env.HUNTER_WRITE_TOKEN = "short-token";
    const short = await post(sentBody(card.id, { emailSource: card.emailSource }), "short-token");
    assert.equal(short.status, 401);
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    const readToken = await post(sentBody(card.id, { emailSource: card.emailSource }), READ);
    assert.equal(readToken.status, 401);
    const cardsToken = await post(sentBody(card.id, { emailSource: card.emailSource }), CARDS);
    assert.equal(cardsToken.status, 401);
    const wrong = await post(sentBody(card.id, { emailSource: card.emailSource }), "x".repeat(32));
    assert.equal(wrong.status, 401);
    const logs: string[] = [];
    const original = console.info;
    console.info = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      const refused = await post(
        sentBody(card.id, {
          emailSource: card.emailSource,
          subject: "SUBJECT-SECRET",
          body: "BODY-SECRET",
          note: "NOTE-SECRET",
        }),
      );
      assert.equal(refused.status, 403);
      assert.deepEqual(await refused.json(), { error: BOT_SEND_RECORD_ERROR });
      assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id], undefined);
      const ok = await post({
        eventId: randomUUID(),
        cardId: card.id,
        type: "bounced",
        at: new Date().toISOString(),
        note: "NOTE-SECRET",
      });
      assert.equal(ok.status, 200);
    } finally {
      console.info = original;
    }
    const text = logs.join("\n");
    assert.equal(text.includes(WRITE), false);
    assert.equal(text.includes("SUBJECT-SECRET"), false);
    assert.equal(text.includes("BODY-SECRET"), false);
    assert.equal(text.includes("NOTE-SECRET"), false);
    assert.equal(text.includes("ada.secret@northwind.example"), false);
    assert.match(text, /"status":403/);
    assert.match(text, /"status":200/);
  });

  test("2. methods, size, and unknown fields are refused without an echo", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-shape" });
    await seed(redis, [card]);
    const got = await handleOutreach(
      new Request("https://www.unearthself.xyz/api/hunter/outreach", {
        method: "GET",
        headers: { authorization: `Bearer ${WRITE}` },
      }),
    );
    assert.equal(got.status, 405);
    const text = await post("hello", WRITE, { "content-type": "text/plain" });
    assert.equal(text.status, 415);
    const bulky = await post(`${"{"}${"x".repeat(9000)}`);
    assert.equal(bulky.status, 413);
    const unknown = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "bounced",
      at: new Date().toISOString(),
      leak: "ECHO-ME-NOT",
    });
    assert.equal(unknown.status, 400);
    const unknownBody = await unknown.json();
    assert.deepEqual(unknownBody, { error: "invalid", field: "leak" });
    assert.equal(JSON.stringify(unknownBody).includes("ECHO-ME-NOT"), false);
    const invented = await post({ ...sentBody(card.id), type: "pigeon" });
    assert.equal(invented.status, 400);
    assert.equal(((await invented.json()) as { field: string }).field, "type");
  });

  test("3. an unknown card is 404", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis, []);
    const response = await post({
      eventId: randomUUID(),
      cardId: "missing-card",
      type: "bounced",
      at: new Date().toISOString(),
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "unknown-card" });
  });

  test("4. the same event is a duplicate, and a reused id with another type is 409", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-once" });
    await seed(redis, [card]);
    const body = {
      eventId: randomUUID(),
      cardId: card.id,
      type: "replied",
      at: new Date().toISOString(),
      replyType: "positive",
    };
    const first = await post(body);
    assert.equal(first.status, 200);
    const second = await post(body);
    assert.equal(second.status, 200);
    const payload = (await second.json()) as { duplicate: boolean; outreach: { events: unknown[] }; pipeline: string };
    assert.equal(payload.duplicate, true);
    assert.equal(payload.outreach.events.length, 1);
    assert.equal(payload.pipeline, "replied");
    const reused = await post({
      eventId: body.eventId,
      cardId: card.id,
      type: "bounced",
      at: body.at,
    });
    assert.equal(reused.status, 409);
    assert.equal(((await reused.json()) as { error: string }).error, "event-id");
  });

  test("5. the bearer route rejects send statuses and still accepts the others", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const blocked = ["sent", "followup_sent", "send_approved", "send_withdrawn"] as const;
    const cards = blocked.map((type) => company({ id: `block-${type}`, domain: `${type}.example`, email: `ada@${type}.example` }));
    const kept = company({ id: "block-kept", domain: "kept.example", email: "ada@kept.example" });
    await seed(redis, [...cards, kept]);
    await redis.hset(
      HUNTER_OUTREACH_KEY,
      kept.id,
      JSON.stringify({ cardId: kept.id, touches: 0, events: [], queue: { queuedAt: new Date().toISOString(), queuedBy: "chris@unearthself.xyz" } }),
    );
    const before = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[kept.id];
    for (const type of blocked) {
      const response = await post({
        ...sentBody(`block-${type}`, { emailSource: `https://${type}.example/contact` }),
        type,
        subject: "SUBJECT-SECRET",
        body: "BODY-SECRET",
      });
      assert.equal(response.status, 403, type);
      assert.deepEqual(await response.json(), { error: BOT_SEND_RECORD_ERROR });
      assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[`block-${type}`], undefined, type);
    }
    const echoed = await post({ ...sentBody(kept.id), leak: "ECHO-ME-NOT", body: "BODY-SECRET" });
    assert.equal(echoed.status, 403);
    const echoedBody = await echoed.json();
    assert.deepEqual(echoedBody, { error: BOT_SEND_RECORD_ERROR });
    assert.equal(JSON.stringify(echoedBody).includes("ECHO-ME-NOT"), false);
    assert.equal(JSON.stringify(echoedBody).includes("BODY-SECRET"), false);
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[kept.id], before);

    const others: Array<{ id: string; body: Record<string, unknown> }> = [
      { id: "other-replied", body: { type: "replied", replyType: "positive" } },
      { id: "other-opted", body: { type: "opted_out", optOutScope: "person" } },
      { id: "other-bounced", body: { type: "bounced" } },
      { id: "other-booked", body: { type: "booked" } },
      { id: "other-skipped", body: { type: "draft_skipped", touch: 1, reason: "No retreat fit" } },
    ];
    const draft = company({
      id: "other-draft",
      domain: "draft.example",
      email: "ada@draft.example",
      consent: {
        country: "Canada",
        publishedEmailUrl: "https://draft.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People lead for the team a retreat is offered to.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    await seed(redis, [
      ...cards,
      kept,
      draft,
      ...others.map((item) => company({ id: item.id, domain: `${item.id}.example`, email: `ada@${item.id}.example` })),
    ]);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [kept.id]: before ?? "",
      [draft.id]: JSON.stringify({
        cardId: draft.id,
        touches: 0,
        events: [],
        queue: { queuedAt: new Date().toISOString(), queuedBy: "chris@unearthself.xyz" },
      }),
    });
    for (const item of others) {
      const response = await post({
        eventId: randomUUID(),
        cardId: item.id,
        at: new Date().toISOString(),
        ...item.body,
      });
      assert.equal(response.status, 200, item.id);
      const payload = (await response.json()) as { ok: boolean; outreach: { events: { type: string }[] } };
      assert.equal(payload.ok, true, item.id);
      assert.equal(payload.outreach.events.at(-1)?.type, item.body.type, item.id);
    }
    const drafting = await post({ eventId: randomUUID(), cardId: draft.id, type: "drafting", at: new Date().toISOString(), touch: 1 });
    assert.equal(drafting.status, 200);
    const drafted = await post({
      eventId: randomUUID(),
      cardId: draft.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: "A short note",
      body: "Hello from Drumheller.",
      experimentId: "exp-1",
      variantId: "var-a",
    });
    assert.equal(drafted.status, 200);
    const draftRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[draft.id] ?? "{}") as {
      events: { type: string }[];
      drafts?: { "1"?: { subject?: string } };
    };
    assert.equal(draftRecord.events.some((event) => event.type === "drafting"), true);
    assert.equal(draftRecord.events.some((event) => event.type === "drafted"), true);
    assert.equal(draftRecord.drafts?.["1"]?.subject, "A short note");
    assert.equal(OUTREACH_SEND_ENABLED, true);
    assert.equal(HUMAN_SEND_MODE, "live");
  });

  test("5b. the human path still records sent and a follow-up", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "human-sent" });
    await seed(redis, [card]);
    const sent = await recordSent(redis, card);
    assert.equal(sent.ok, true);
    if (!sent.ok) return;
    assert.equal(sent.record.touches, 1);
    assert.equal(sent.record.events.at(-1)?.type, "sent");
    assert.equal(sent.record.events.at(-1)?.messageId, "gmail-1");
    assert.equal(sent.record.threadId, "thread-1");
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === card.id)?.pipeline, "sent");
    const bearer = await post(sentBody(card.id));
    assert.equal(bearer.status, 403);
    assert.deepEqual(await bearer.json(), { error: BOT_SEND_RECORD_ERROR });
    const follow = await recordSent(redis, card, 2);
    assert.equal(follow.ok, true);
    if (!follow.ok) return;
    assert.equal(follow.record.touches, 2);
    assert.equal(follow.record.events.at(-1)?.type, "followup_sent");
    assert.equal(follow.record.threadId, "thread-1");
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { events: { type: string }[] };
    assert.deepEqual(
      stored.events.map((event) => event.type),
      ["sent", "followup_sent"],
    );
  });

  test("6. a blocked human send stores nothing", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const person = company({ id: "card-person", domain: "person.example", email: "ada@person.example" });
    const org = company({ id: "card-org", domain: "org.example", email: "ada@org.example", emailSource: "https://org.example/contact" });
    const flagged = company({ id: "card-flag", cardFlags: ["No unsolicited email"] });
    await seed(redis, [person, org, flagged]);
    await redis.hset(
      HUNTER_DNC_KEY,
      "person.example|ada@person.example",
      JSON.stringify({ domain: "person.example", email: "ada@person.example", reason: "dont-contact", addedOn: "2026-11-01", until: "never" }),
    );
    await redis.hset(
      HUNTER_DNC_KEY,
      "org.example|",
      JSON.stringify({ domain: "org.example", email: "", reason: "dont-contact", addedOn: "2026-11-01", until: "never" }),
    );
    for (const card of [person, org, flagged]) {
      const response = await recordSent(redis, card);
      assert.equal(response.ok, false, card.id);
      if (!response.ok) assert.equal(response.error, card.id === "card-flag" ? "no-unsolicited" : "do-not-contact");
      assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id], undefined);
    }
  });

  test("7. an automatic reply stays in sequence, and a positive reply leaves it", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-reply" });
    await seed(redis, [card]);
    assert.equal((await recordSent(redis, card)).ok, true);
    const auto = await post({ eventId: randomUUID(), cardId: card.id, type: "replied", at: new Date().toISOString(), replyType: "auto_reply" });
    assert.equal(auto.status, 200);
    assert.equal(((await auto.json()) as { pipeline: string }).pipeline, "sent");
    let view = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string }[] };
    assert.ok(view.cards.some((item) => item.id === card.id));
    const positive = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "replied",
      at: new Date().toISOString(),
      replyType: "positive",
    });
    assert.equal(positive.status, 200);
    assert.equal(((await positive.json()) as { pipeline: string }).pipeline, "replied");
    view = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string }[] };
    assert.equal(view.cards.some((item) => item.id === card.id), false);
  });

  test("8. opt out writes do-not-contact, upgrades a cooldown, and a DNC failure stores nothing", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const person = company({ id: "card-opt-person" });
    const org = company({
      id: "card-opt-org",
      domain: "whole.example",
      email: "ada@whole.example",
      emailSource: "https://whole.example/contact",
    });
    const cooling = company({ id: "card-cooling", domain: "cool.example", email: "ada@cool.example", emailSource: "https://cool.example/contact" });
    const broken = company({ id: "card-broken", domain: "broken.example", email: "ada@broken.example", emailSource: "https://broken.example/contact" });
    await seed(redis, [person, org, cooling, broken]);
    await redis.hset(
      HUNTER_DNC_KEY,
      "cool.example|ada@cool.example",
      JSON.stringify({ domain: "cool.example", email: "ada@cool.example", reason: "skipped", addedOn: "2026-11-01", until: "2026-12-01" }),
    );
    const personRes = await post({ eventId: randomUUID(), cardId: person.id, type: "opted_out", at: new Date().toISOString(), optOutScope: "person" });
    assert.equal(personRes.status, 200);
    const personEntry = JSON.parse(redis.hashes.get(HUNTER_DNC_KEY)?.["northwind.example|ada@northwind.example"] ?? "{}") as {
      email: string;
      reason: string;
      until: string;
    };
    assert.equal(personEntry.email, "ada@northwind.example");
    assert.equal(personEntry.reason, "unsubscribe");
    assert.equal(personEntry.until, "never");
    const orgRes = await post({ eventId: randomUUID(), cardId: org.id, type: "opted_out", at: new Date().toISOString(), optOutScope: "company" });
    assert.equal(orgRes.status, 200);
    const orgEntry = JSON.parse(redis.hashes.get(HUNTER_DNC_KEY)?.["whole.example|"] ?? "{}") as { email: string; until: string };
    assert.equal(orgEntry.email, "");
    assert.equal(orgEntry.until, "never");
    const coolRes = await post({ eventId: randomUUID(), cardId: cooling.id, type: "opted_out", at: new Date().toISOString(), optOutScope: "person" });
    assert.equal(coolRes.status, 200);
    const coolEntry = JSON.parse(redis.hashes.get(HUNTER_DNC_KEY)?.["cool.example|ada@cool.example"] ?? "{}") as { reason: string; until: string };
    assert.equal(coolEntry.reason, "unsubscribe");
    assert.equal(coolEntry.until, "never");
    redis.setFailDnc(true);
    const failed = await post({ eventId: randomUUID(), cardId: broken.id, type: "opted_out", at: new Date().toISOString(), optOutScope: "person" });
    assert.equal(failed.status, 503);
    assert.equal(((await failed.json()) as { retryable: boolean }).retryable, true);
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[broken.id], undefined);
  });

  test("opt-out and do-not-contact keep the consent record beside the entry", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const consent = {
      country: "Canada" as const,
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
    };
    const legacy = {
      country: "Canada" as const,
      publishedEmailUrl: "https://northwind.example/team",
      checkedOn: "2026-11-20",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
    };
    const person = company({ id: "card-consent-opt", consent });
    const other = company({
      id: "card-consent-other",
      domain: "northwind.example",
      email: "bea@northwind.example",
      emailSource: "https://northwind.example/team",
      consent: legacy,
    });
    await seed(redis, [person, other]);
    const response = await post({
      eventId: randomUUID(),
      cardId: person.id,
      type: "opted_out",
      at: new Date().toISOString(),
      optOutScope: "person",
    });
    assert.equal(response.status, 200);
    const listed = await loadDoNotContact(redis as never);
    const entry = listed.find((item) => item.email === "ada@northwind.example");
    assert.deepEqual(entry?.consent, consent);
    assert.equal(Array.isArray(entry?.consent) ? "" : entry?.consent?.checkedOn, "2026-12-01");
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.deepEqual(book?.companies.find((item) => item.id === person.id)?.consent, consent);

    const domain = await appendDoNotContact({ domain: "northwind.example", reason: "dont-contact", today: "2026-12-02" });
    const wide = domain.find((item) => item.domain === "northwind.example" && item.email === "");
    assert.deepEqual(wide?.consent, [consent, legacy]);

    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: (book?.companies ?? []).filter((item) => item.id !== person.id),
    });
    const afterRemoval = await loadDoNotContact(redis as never);
    assert.deepEqual(afterRemoval.find((item) => item.email === "ada@northwind.example")?.consent, consent);
    assert.deepEqual(afterRemoval.find((item) => item.email === "")?.consent, [consent, legacy]);
  });

  test("a company opt-out from a reply and from an unsubscribe link copies every consented card, the same list as Stop", async () => {
    const ada = {
      country: "Canada" as const,
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
    };
    const bea = {
      country: "Canada" as const,
      publishedEmailUrl: "https://northwind.example/team",
      checkedOn: "2026-11-20",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
    };
    const cy = {
      country: "United States" as const,
      state: "Colorado",
    };
    const expected = [ada, bea, cy];
    const cards = (prefix: string) => [
      company({ id: `${prefix}-ada`, consent: ada }),
      company({
        id: `${prefix}-bea`,
        email: "bea@northwind.example",
        emailSource: "https://northwind.example/team",
        consent: bea,
      }),
      company({
        id: `${prefix}-cy`,
        email: "cy@northwind.example",
        emailSource: "https://northwind.example/denver",
        consent: cy,
      }),
      company({
        id: `${prefix}-plain`,
        email: "plain@northwind.example",
        emailSource: "https://northwind.example/plain",
      }),
      company({
        id: `${prefix}-other`,
        domain: "other.example",
        email: "ada@other.example",
        emailSource: "https://other.example/contact",
        consent: ada,
      }),
    ];

    const replyRedis = memoryRedis();
    useRedisClientForTests(replyRedis as unknown as LeadsRedis);
    const replyCards = cards("reply");
    await seed(replyRedis, replyCards);
    const reply = await post({
      eventId: randomUUID(),
      cardId: replyCards[0]?.id,
      type: "opted_out",
      at: new Date().toISOString(),
      optOutScope: "company",
    });
    assert.equal(reply.status, 200);
    const replyEntry = (await loadDoNotContact(replyRedis as never)).find((item) => item.domain === "northwind.example" && item.email === "");
    assert.deepEqual(replyEntry?.consent, expected);

    const linkRedis = memoryRedis();
    useRedisClientForTests(linkRedis as unknown as LeadsRedis);
    const linkCards = cards("link");
    await seed(linkRedis, linkCards);
    const linked = await recordOptOut({
      redis: linkRedis as unknown as LeadsRedis,
      company: linkCards[0]!,
      record: { cardId: linkCards[0]!.id, touches: 0, events: [] },
      scope: "company",
      at: new Date().toISOString(),
      source: "link",
    });
    assert.equal(linked.ok, true);
    const linkEntry = (await loadDoNotContact(linkRedis as never)).find((item) => item.domain === "northwind.example" && item.email === "");
    assert.deepEqual(linkEntry?.consent, expected);
    assert.equal(linkEntry?.reason, "unsubscribe");

    const deskRedis = memoryRedis();
    useRedisClientForTests(deskRedis as unknown as LeadsRedis);
    await seed(deskRedis, cards("desk"));
    const desk = await appendDoNotContact({ domain: "northwind.example", reason: "unsubscribe", today: "2026-12-02" });
    const deskEntry = desk.find((item) => item.domain === "northwind.example" && item.email === "");
    assert.deepEqual(deskEntry?.consent, expected);
    assert.deepEqual(replyEntry?.consent, deskEntry?.consent);
    assert.deepEqual(linkEntry?.consent, deskEntry?.consent);
  });

  test("a failed consent copy still writes the do-not-contact entry", async () => {
    assert.equal(HUNTER_DNC_KEY, "unearth:hunter:dnc:v1");
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const consent = {
      country: "Canada" as const,
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
    };
    const card = company({
      id: "card-copy-fail",
      domain: "copyfail.example",
      email: "ada@copyfail.example",
      emailSource: "https://copyfail.example/contact",
      consent,
    });
    await seed(redis, [card]);
    useConsentLookupForTests(async () => {
      throw new Error("book down");
    });
    const thrown = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "opted_out",
      at: new Date().toISOString(),
      optOutScope: "company",
    });
    assert.equal(thrown.status, 200);
    const thrownEntry = JSON.parse(redis.hashes.get(HUNTER_DNC_KEY)?.["copyfail.example|"] ?? "{}") as {
      reason?: string;
      email?: string;
      until?: string;
      consent?: unknown;
    };
    assert.equal(thrownEntry.reason, "unsubscribe");
    assert.equal(thrownEntry.email, "");
    assert.equal(thrownEntry.until, "never");
    assert.equal("consent" in thrownEntry, false);
    const thrownRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { optedOutAt?: string; optOutSource?: string };
    assert.ok(thrownRecord.optedOutAt);
    assert.equal(thrownRecord.optOutSource, "reply");

    const garbageCard = company({
      id: "card-copy-garbage",
      domain: "garbage.example",
      email: "ada@garbage.example",
      emailSource: "https://garbage.example/contact",
      consent,
    });
    await seed(redis, [card, garbageCard]);
    useConsentLookupForTests(async () => ({ nope: true, companies: "not-a-list" }));
    const garbage = await post({
      eventId: randomUUID(),
      cardId: garbageCard.id,
      type: "opted_out",
      at: new Date().toISOString(),
      optOutScope: "company",
    });
    assert.equal(garbage.status, 200);
    const garbageEntry = JSON.parse(redis.hashes.get(HUNTER_DNC_KEY)?.["garbage.example|"] ?? "{}") as { reason?: string; consent?: unknown };
    assert.equal(garbageEntry.reason, "unsubscribe");
    assert.equal("consent" in garbageEntry, false);
    const garbageRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[garbageCard.id] ?? "{}") as { optedOutAt?: string };
    assert.ok(garbageRecord.optedOutAt);

    useConsentLookupForTests(async () => {
      throw new Error("book down");
    });
    const desk = await appendDoNotContact({ domain: "deskfail.example", reason: "unsubscribe", today: "2026-12-02" });
    const deskEntry = desk.find((item) => item.domain === "deskfail.example");
    assert.equal(deskEntry?.reason, "unsubscribe");
    assert.equal(deskEntry?.email, "");
    assert.equal(deskEntry?.consent, undefined);
    assert.ok(redis.hashes.get(HUNTER_DNC_KEY)?.["deskfail.example|"]);
  });

  test("9. a bounce leaves both views until the email changes", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-bounce" });
    await seed(redis, [card]);
    let qualifying = (await (await read("/api/hunter/read?view=qualifying")).json()) as { cards: { id: string }[] };
    assert.ok(qualifying.cards.some((item) => item.id === card.id));
    assert.equal((await recordSent(redis, card)).ok, true);
    qualifying = (await (await read("/api/hunter/read?view=qualifying")).json()) as { cards: { id: string }[] };
    assert.equal(qualifying.cards.some((item) => item.id === card.id), false);
    let sequence = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string }[] };
    assert.ok(sequence.cards.some((item) => item.id === card.id));
    assert.equal((await post({ eventId: randomUUID(), cardId: card.id, type: "bounced", at: new Date().toISOString() })).status, 200);
    qualifying = (await (await read("/api/hunter/read?view=qualifying")).json()) as { cards: { id: string }[] };
    sequence = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string }[] };
    assert.equal(qualifying.cards.some((item) => item.id === card.id), false);
    assert.equal(sequence.cards.some((item) => item.id === card.id), false);
    const loaded = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const next = (loaded?.companies ?? []).map((item) => (item.id === card.id ? { ...item, email: "ada.new@northwind.example" } : item));
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: next });
    qualifying = (await (await read("/api/hunter/read?view=qualifying")).json()) as { cards: { id: string }[] };
    sequence = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string }[] };
    assert.ok(qualifying.cards.some((item) => item.id === card.id));
    assert.equal(sequence.cards.some((item) => item.id === card.id), false);
  });

  test("10. marks never move down, and lost or won stay put", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const booked = company({ id: "card-booked" });
    const lost = company({ id: "card-lost", pipeline: "lost", pipelineOn: "2026-11-01" });
    const won = company({ id: "card-won", pipeline: "won", pipelineOn: "2026-11-01" });
    await seed(redis, [booked, lost, won]);
    assert.equal((await recordSent(redis, booked)).ok, true);
    const booking = await post({ eventId: randomUUID(), cardId: booked.id, type: "booked", at: new Date().toISOString() });
    assert.equal(((await booking.json()) as { pipeline: string }).pipeline, "booked");
    const late = await post(sentBody(booked.id));
    assert.equal(late.status, 403);
    assert.deepEqual(await late.json(), { error: BOT_SEND_RECORD_ERROR });
    const again = await recordSent(redis, booked);
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.error, "touch");
    const after = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[booked.id] ?? "{}") as { touches: number };
    assert.equal(after.touches, 1);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === booked.id)?.pipeline, "booked");
    const lostRes = await post({ eventId: randomUUID(), cardId: lost.id, type: "replied", at: new Date().toISOString(), replyType: "positive" });
    assert.equal(((await lostRes.json()) as { pipeline: string }).pipeline, "lost");
    const wonRes = await post({ eventId: randomUUID(), cardId: won.id, type: "booked", at: new Date().toISOString() });
    assert.equal(((await wonRes.json()) as { pipeline: string }).pipeline, "won");
    const saved = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(saved?.companies.find((item) => item.id === lost.id)?.pipeline, "lost");
    assert.equal(saved?.companies.find((item) => item.id === won.id)?.pipeline, "won");
  });

  test("11. a stale desk save and a Hunter merge keep the lifted mark", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-heal", pipeline: "" });
    await seed(redis, [card]);
    const start = structuredClone(card);
    const hunter = structuredClone(card);
    assert.equal(
      (
        await post({
          eventId: randomUUID(),
          cardId: card.id,
          type: "replied",
          at: new Date().toISOString(),
          replyType: "positive",
        })
      ).status,
      200,
    );
    const lifted = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const current = lifted?.companies.find((item) => item.id === card.id);
    assert.equal(current?.pipeline, "replied");
    await saveBook(upsertCompany(lifted?.companies ? { ...emptyBook(), companies: lifted.companies } : emptyBook(), { ...current!, pipeline: "" }));
    const healed = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(healed?.companies.find((item) => item.id === card.id)?.pipeline, "replied");
    await persistCompanies([start], [hunter]);
    const merged = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(merged?.companies.find((item) => item.id === card.id)?.pipeline, "replied");
    const original = redis.hgetall.bind(redis);
    redis.hgetall = async () => {
      throw new Error("hash down");
    };
    await saveBook({ ...emptyBook(), companies: [{ ...current!, pipeline: "" }] });
    const unsaved = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(unsaved?.companies.find((item) => item.id === card.id)?.pipeline, "");
    redis.hgetall = original;
    await saveBook({ ...emptyBook(), companies: unsaved?.companies ?? [] });
    const restored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(restored?.companies.find((item) => item.id === card.id)?.pipeline, "replied");
  });

  test("12. slot weights use the lifted marks once the sample floor is cleared", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    assert.equal(HUNTER_SAMPLE_FLOOR, 30);
    const lineage = {
      method: "hunter",
      query: "hiring|calgary|teams",
      promptVersion: "v",
      model: "m",
      scoreVersion: "s",
      signals: [],
      sourceUrl: "https://northwind.example/about",
      experimentId: "",
      axis: "" as const,
      sampleFloor: 30,
    };
    const thin = { ...lineage, query: "office|edmonton|teams" };
    const cards = Array.from({ length: 30 }, (_, index) =>
      company({ id: `weight-${index}`, domain: `weight-${index}.example`, review: "approved", lineage, pipeline: "" }),
    );
    const extra = Array.from({ length: 29 }, (_, index) =>
      company({ id: `thin-${index}`, domain: `thin-${index}.example`, review: "approved", lineage: thin, pipeline: "" }),
    );
    await seed(redis, [...cards, ...extra]);
    await redis.hset(HUNTER_OUTREACH_KEY, "weight-0", JSON.stringify({ cardId: "weight-0", touches: 1, firstSentAt: new Date().toISOString(), repliedAt: new Date().toISOString(), events: [] }));
    await redis.hset(HUNTER_OUTREACH_KEY, "weight-1", JSON.stringify({ cardId: "weight-1", touches: 1, firstSentAt: new Date().toISOString(), bookedAt: new Date().toISOString(), events: [] }));
    const loaded = await redis.get<{ companies: Company[]; morningCount: number; morning: null; draftRevision: number }>(LEADS_KEY);
    await saveBook({ ...emptyBook(), companies: loaded?.companies ?? [] });
    const saved = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const weights = slotWeights(saved?.companies ?? []);
    assert.equal(weights["hiring|calgary"], 33);
    assert.equal(weights["office|edmonton"], undefined);
    assert.equal(saved?.companies.find((item) => item.id === "weight-0")?.pipeline, "replied");
    assert.equal(saved?.companies.find((item) => item.id === "weight-1")?.pipeline, "booked");
  });

  test("13. a book reset does not include the outreach hash or the do-not-contact list", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, emptyBook());
    await redis.set("unearth:hunter:v1", { paused: false });
    await redis.hset(HUNTER_OUTREACH_KEY, "card-1", JSON.stringify({ cardId: "card-1", touches: 0, events: [] }));
    await redis.hset(HUNTER_DNC_KEY, "keep.example|", JSON.stringify({ domain: "keep.example", email: "", reason: "unsubscribe", addedOn: "2026-11-01", until: "never" }));
    for (const key of HUNTER_RESET_KEYS) await redis.del(key);
    assert.equal(resetMayTouch(HUNTER_OUTREACH_KEY), false);
    assert.equal(resetMayTouch(HUNTER_DNC_KEY), false);
    assert.ok(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["card-1"]);
    assert.ok(redis.hashes.get(HUNTER_DNC_KEY)?.["keep.example|"]);
    assert.equal(redis.values.has(LEADS_KEY), false);
  });

  test("14. a card lock keeps both events, and a held lock returns 503", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-lock" });
    await seed(redis, [card]);
    const firstId = randomUUID();
    const secondId = randomUUID();
    const [left, right] = await Promise.all([
      post({ eventId: firstId, cardId: card.id, type: "replied", at: new Date().toISOString(), replyType: "auto_reply" }),
      post({ eventId: secondId, cardId: card.id, type: "replied", at: new Date().toISOString(), replyType: "auto_reply" }),
    ]);
    assert.equal(left.status, 200);
    assert.equal(right.status, 200);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { events: { eventId: string }[] };
    assert.deepEqual(stored.events.map((event) => event.eventId).sort(), [firstId, secondId].sort());
    await redis.set(outreachLockKey(card.id), "someone-else");
    const busy = await post({ eventId: randomUUID(), cardId: card.id, type: "replied", at: new Date().toISOString(), replyType: "auto_reply" });
    assert.equal(busy.status, 503);
    assert.equal(((await busy.json()) as { retryable: boolean }).retryable, true);
  });

  test("a stored fit band is on the card and does not change qualifying order", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const weak = company({
      id: "fit-weak",
      hunterScore: 90,
      filedOn: "2026-11-02",
      domain: "weak.example",
      email: "ada@weak.example",
      fitRating: { band: "weak", reason: "The company is a thin match for a retreat.", ratedOn: "2026-11-20", model: "grok-4.20-0309-non-reasoning" },
    });
    const strong = company({
      id: "fit-strong",
      hunterScore: 40,
      filedOn: "2026-11-01",
      domain: "strong.example",
      email: "ada@strong.example",
      fitRating: { band: "strong", reason: "The company matches the retreat profile.", ratedOn: "2026-11-20", model: "grok-4.20-0309-non-reasoning" },
    });
    const plain = company({ id: "fit-plain", hunterScore: 70, domain: "plain.example", email: "ada@plain.example" });
    await seed(redis, [strong, weak, plain]);
    const page = (await (await read("/api/hunter/read?view=qualifying&limit=10")).json()) as {
      cards: { id: string; fitRating: { band: string } | null }[];
    };
    assert.deepEqual(
      page.cards.map((card) => card.id),
      ["fit-weak", "fit-plain", "fit-strong"],
    );
    assert.equal(page.cards[0]?.fitRating?.band, "weak");
    assert.equal(page.cards[1]?.fitRating, null);
    const one = (await (await read("/api/hunter/read?view=card&id=fit-weak")).json()) as {
      card: { fitRating: { band: string; reason: string } | null; hook: unknown; fieldSources: unknown };
    };
    assert.equal(one.card.fitRating?.band, "weak");
    assert.equal(one.card.fitRating?.reason, "The company is a thin match for a retreat.");
    assert.equal(one.card.hook, null);
    assert.equal(one.card.fieldSources, null);
    const withHook = company({
      id: "fit-hook",
      domain: "hook.example",
      email: "ada@hook.example",
      hook: { text: "The team booked a retreat.", sourceUrl: "https://hook.example/about", sourceDate: "2026-11-01", kind: "retreat" },
      fieldSources: { email: { url: "https://hook.example/about", via: "Public page", seenOn: "2026-11-20" } },
    });
    await seed(redis, [withHook]);
    const hooked = (await (await read("/api/hunter/read?view=card&id=fit-hook")).json()) as {
      card: { hook: { sourceDate: string } | null; fieldSources: { email?: { via: string; url: string } } | null };
    };
    assert.equal(hooked.card.hook?.sourceDate, "2026-11-01");
    assert.equal(hooked.card.fieldSources?.email?.via, "Public page");
    assert.equal(hooked.card.fieldSources?.email?.url, "https://hook.example/about");
  });

  test("15. card views enforce each qualifying rule, sequence stops, and the snapshot stays put", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const ready = company({ id: "ready-high", hunterScore: 90, filedOn: "2026-11-02", place: "Calgary" });
    const readyOlder = company({ id: "ready-low", hunterScore: 40, filedOn: "2026-11-01", place: "Calgary, Alberta, Canada", domain: "older.example", email: "ada@older.example" });
    const notReady = company({ id: "not-ready", enrichment: "not-enriched" });
    const unreviewed = company({ id: "unreviewed", review: "unreviewed", domain: "review.example", email: "ada@review.example" });
    const piped = company({ id: "piped", pipeline: "sent", domain: "piped.example", email: "ada@piped.example" });
    const blocked = company({ id: "blocked", domain: "blocked.example", email: "ada@blocked.example" });
    const quiet = company({ id: "quiet", cardFlags: ["No unsolicited email"], domain: "quiet.example", email: "ada@quiet.example" });
    const stale = company({ id: "stale", cardFlags: ["Stale"], domain: "stale.example", email: "ada@stale.example" });
    const unverified = company({ id: "unverified", cardFlags: ["Apollo email not verified"], domain: "unverified.example", email: "ada@unverified.example" });
    const mx = company({ id: "mx", emailMx: false, domain: "mx.example", email: "ada@mx.example" });
    const blank = company({ id: "blank", email: "", buyerName: "Ada North", domain: "blank.example" });
    const bounced = company({ id: "bounced-mail", domain: "bounce.example", email: "ada@bounce.example" });
    const sentCard = company({
      id: "sent-card",
      domain: "sent.example",
      email: "ada@sent.example",
      emailSource: "https://sent.example/contact",
      review: "unreviewed",
    });
    await seed(redis, [ready, readyOlder, notReady, unreviewed, piped, blocked, quiet, stale, unverified, mx, blank, bounced, sentCard]);
    await redis.hset(
      HUNTER_DNC_KEY,
      "blocked.example|ada@blocked.example",
      JSON.stringify({ domain: "blocked.example", email: "ada@blocked.example", reason: "unsubscribe", addedOn: "2026-11-01", until: "never" }),
    );
    await redis.hset(
      HUNTER_DNC_KEY,
      "hidden-domain.example|secret.person@hidden-domain.example",
      JSON.stringify({ domain: "hidden-domain.example", email: "secret.person@hidden-domain.example", reason: "dont-contact", addedOn: "2026-11-01", until: "2099-01-01" }),
    );
    await redis.hset(
      HUNTER_OUTREACH_KEY,
      bounced.id,
      JSON.stringify({ cardId: bounced.id, touches: 0, bouncedEmail: "ada@bounce.example", events: [] }),
    );
    const queued = await read("/api/hunter/read?view=queued");
    assert.equal(queued.status, 200);
    assert.equal(((await queued.json()) as { total: number }).total, 0);
    const denied = await read("/api/hunter/read?view=qualifying", READ);
    assert.equal(denied.status, 401);
    process.env.HUNTER_CARDS_TOKEN = "c".repeat(31);
    const short = await read("/api/hunter/read?view=qualifying", "c".repeat(31));
    assert.equal(short.status, 401);
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    const page = await read("/api/hunter/read?view=qualifying&limit=1");
    assert.equal(page.status, 200);
    const first = (await page.json()) as {
      total: number;
      nextCursor: string | null;
      cards: { id: string; country: string; region: string; unsubscribeUrl: string | null; email?: string }[];
      skipped: Record<string, number>;
    };
    assert.equal(first.total, 4);
    assert.equal(first.cards[0]?.id, "ready-high");
    assert.equal(first.cards[0]?.country, "");
    assert.equal(first.cards[0]?.region, "");
    assert.ok(first.nextCursor);
    assert.ok(first.cards[0]?.unsubscribeUrl?.startsWith("https://www.unearthself.xyz/u/"));
    const second = (await (await read(`/api/hunter/read?view=qualifying&limit=1&cursor=${first.nextCursor}`)).json()) as {
      cards: { id: string; country: string; region: string }[];
    };
    assert.equal(second.cards[0]?.id, "sent-card");
    assert.equal(second.cards[0]?.country, "Canada");
    assert.equal(second.cards[0]?.region, "Alberta");
    const all = (await (await read("/api/hunter/read?view=qualifying&limit=50")).json()) as {
      cards: { id: string }[];
      skipped: Record<string, number>;
      heldNoEmail: number;
    };
    const ids = all.cards.map((item) => item.id);
    for (const id of ["not-ready", "piped", "blocked", "quiet", "stale", "unverified", "mx", "blank", "bounced-mail"]) {
      assert.equal(ids.includes(id), false, id);
    }
    assert.equal(ids.includes("unreviewed"), true);
    assert.ok(all.skipped["contact-ready"] >= 1);
    assert.equal(all.skipped.review, 0);
    assert.ok(all.skipped.pipeline >= 1);
    assert.ok(all.skipped["do-not-contact"] >= 1);
    assert.ok(all.skipped["no-unsolicited"] >= 1);
    assert.ok(all.skipped.stale >= 1);
    assert.ok(all.skipped["apollo-unverified"] >= 1);
    assert.ok(all.skipped["email-mx"] >= 1);
    assert.equal(all.skipped["email-blank"], 0);
    assert.equal(all.heldNoEmail, 1);
    assert.ok(all.skipped["bounced-email"] >= 1);
    delete process.env.HUNTER_WRITE_TOKEN;
    const blockedLink = (await (await read("/api/hunter/read?view=qualifying&limit=50")).json()) as { cards: { id: string }[]; skipped: Record<string, number> };
    assert.equal(blockedLink.cards.some((item) => item.id === "ready-high"), false);
    assert.ok(blockedLink.skipped["no-unsubscribe-link"] >= 1);
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    assert.equal((await recordSent(redis, sentCard)).ok, true);
    let sequence = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string; dnc: { blocked: boolean }; unsubscribeUrl: string | null }[] };
    assert.ok(sequence.cards.some((item) => item.id === sentCard.id && item.unsubscribeUrl));
    assert.equal((await post({ eventId: randomUUID(), cardId: sentCard.id, type: "replied", at: new Date().toISOString(), replyType: "neutral" })).status, 200);
    const afterReply = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { id: string }[] };
    assert.equal(afterReply.cards.some((item) => item.id === sentCard.id), false);
    const missing = await read("/api/hunter/read?view=card&id=no-such-card");
    assert.equal(missing.status, 404);
    const one = (await (await read("/api/hunter/read?view=card&id=ready-high")).json()) as { card: { id: string; stage?: string; draft?: string; email: string } };
    assert.equal(one.card.id, "ready-high");
    assert.equal(one.card.email, "ada@northwind.example");
    assert.equal(typeof one.card.stage, "string");
    assert.equal("draft" in one.card, false);
    const badLimit = await read("/api/hunter/read?view=qualifying&limit=nope");
    assert.equal(badLimit.status, 400);
    assert.equal(JSON.stringify(await badLimit.json()).includes("nope"), false);
    const snapshot = await read("/api/hunter/read", READ);
    assert.equal(snapshot.status, 200);
    const snap = (await snapshot.json()) as { cards: Record<string, unknown>[] };
    assert.deepEqual(Object.keys(snap.cards[0] ?? {}).sort(), [
      "briefSegment",
      "consentGaps",
      "contactStatus",
      "domain",
      "emailProvenance",
      "emailSource",
      "filedOn",
      "fitBand",
      "id",
      "org",
      "pipeline",
      "place",
      "profileHits",
      "queue",
      "reason",
      "score",
      "scoreParts",
      "segment",
      "status",
    ]);
    assert.equal("email" in (snap.cards[0] ?? {}), false);
    assert.equal(JSON.stringify(snap).includes("ada@northwind.example"), false);
  });

  test("16. read responses carry per-card do-not-contact flags and never the list", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-visible", domain: "visible.example", email: "ada@visible.example" });
    await seed(redis, [card]);
    await redis.hset(
      HUNTER_DNC_KEY,
      "hidden-domain.example|secret.person@hidden-domain.example",
      JSON.stringify({ domain: "hidden-domain.example", email: "secret.person@hidden-domain.example", reason: "dont-contact", addedOn: "2026-11-01", until: "2099-01-01" }),
    );
    await redis.hset(
      HUNTER_OUTREACH_KEY,
      card.id,
      JSON.stringify({ cardId: card.id, touches: 1, firstSentAt: new Date().toISOString(), lastSentAt: new Date().toISOString(), domain: card.domain, email: card.email, events: [{ eventId: randomUUID(), type: "sent", at: new Date().toISOString() }] }),
    );
    for (const path of ["/api/hunter/read?view=qualifying", "/api/hunter/read?view=in-sequence", "/api/hunter/read?view=outreach", "/api/hunter/read?view=card&id=card-visible"]) {
      const response = await read(path);
      assert.equal(response.status, 200, path);
      const text = JSON.stringify(await response.json());
      assert.equal(text.includes("hidden-domain.example"), false, path);
      assert.equal(text.includes("secret.person@hidden-domain.example"), false, path);
      assert.equal(text.includes("2099-01-01"), false, path);
    }
    const sequence = (await (await read("/api/hunter/read?view=in-sequence")).json()) as { cards: { dnc: { blocked: boolean; reason: string } }[] };
    assert.equal(sequence.cards[0]?.dnc.blocked, false);
  });

  test("card views omit consentCopy and keep the hash and history pointer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const copy = JSON.stringify({
      emailSource: "https://secret.example/team",
      apolloId: "person-secret",
      history: [{ emailSource: "https://secret.example/team" }],
    });
    const event = {
      eventId: "evt-copy",
      type: "sent",
      at: "2026-12-04T15:00:00.000Z",
      consentCopy: copy,
      consentCopyHash: "abc123hash",
      consentHistoryIndex: 2,
      consentHistoryRecordedAt: "2026-12-02T15:00:00.000Z",
    };
    const qualify = company({ id: "copy-qualify", domain: "qualify.example", email: "ada@qualify.example", hunterScore: 90 });
    const sequenceCard = company({ id: "copy-sequence", domain: "sequence.example", email: "ada@sequence.example" });
    const queued = company({ id: "copy-queued", domain: "queued.example", email: "ada@queued.example" });
    await seed(redis, [qualify, sequenceCard, queued]);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [qualify.id]: JSON.stringify({ cardId: qualify.id, touches: 0, domain: qualify.domain, events: [event] }),
      [sequenceCard.id]: JSON.stringify({
        cardId: sequenceCard.id,
        touches: 1,
        firstSentAt: event.at,
        lastSentAt: event.at,
        domain: sequenceCard.domain,
        events: [event],
      }),
      [queued.id]: JSON.stringify({
        cardId: queued.id,
        touches: 0,
        domain: queued.domain,
        queue: { queuedAt: "2026-12-04T12:00:00.000Z", queuedBy: "desk@unearthself.xyz" },
        events: [event],
      }),
    });
    const views = [
      "/api/hunter/read?view=outreach",
      "/api/hunter/read?view=card&id=copy-qualify",
      "/api/hunter/read?view=qualifying&limit=50",
      "/api/hunter/read?view=in-sequence",
      "/api/hunter/read?view=queued",
    ];
    for (const path of views) {
      const response = await read(path);
      assert.equal(response.status, 200, path);
      const body = (await response.json()) as {
        card?: { id?: string; outreach?: { events?: Array<Record<string, unknown>> } };
        cards?: Array<{ id?: string; outreach?: { events?: Array<Record<string, unknown>> } }>;
      };
      const cards = body.card ? [body.card] : (body.cards ?? []);
      const events = cards.flatMap((item) => item.outreach?.events ?? []);
      assert.ok(events.length > 0, path);
      for (const item of events) {
        assert.equal("consentCopy" in item, false, path);
        assert.equal(item.consentCopyHash, "abc123hash", path);
        assert.equal(item.consentHistoryIndex, 2, path);
        assert.equal(item.consentHistoryRecordedAt, "2026-12-02T15:00:00.000Z", path);
      }
      const text = JSON.stringify(body);
      assert.equal(text.includes("secret.example"), false, path);
      assert.equal(text.includes("person-secret"), false, path);
    }
  });

  test("unsubscribe: a valid link, a tampered link, and GET writes nothing", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-unsub", email: "ada.secret@northwind.example" });
    await seed(redis, [card]);
    const token = unsubscribeToken(card.id, WRITE);
    assert.ok(token);
    const payload = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    assert.deepEqual(payload, { id: card.id });
    assert.equal(token.includes("ada.secret@northwind.example"), false);
    const setsBefore = redis.values.size;
    const hashesBefore = JSON.stringify(redis.hashes);
    const page = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${token}`));
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
    const html = await page.text();
    assert.match(html, /Unsubscribe/);
    assert.match(html, /a•••@northwind\.example/);
    assert.equal(html.includes("ada.secret@northwind.example"), false);
    assert.equal(html.includes("<script"), false);
    assert.equal(html.includes("vercel"), false);
    assert.match(html, /method="post"/);
    assert.match(html, /356 4th Street West, Drumheller, Alberta, T0J 0Y3, Canada/);
    assert.match(html, /www\.unearthself\.xyz/);
    assert.equal(html.includes("356 4 Street West"), false);
    assert.match(html, /Unearth Self/);
    assert.equal(html.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER), false);
    assert.equal(redis.values.size, setsBefore);
    assert.equal(JSON.stringify(redis.hashes), hashesBefore);
    const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    const bad = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${tampered}`));
    const badHtml = await bad.text();
    assert.match(badHtml, /This link isn(?:'|&#39;)t valid/);
    assert.equal(badHtml.includes(card.id), false);
    assert.equal(badHtml.includes("ada.secret"), false);
    assert.equal(JSON.stringify(redis.hashes), hashesBefore);
  });

  test("unsubscribe: POST records the opt-out once, and a repeat is idempotent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-opt-link", email: "ada.secret@northwind.example" });
    await seed(redis, [card]);
    const token = unsubscribeToken(card.id, WRITE);
    assert.ok(token);
    const first = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${token}`, { method: "POST" }));
    assert.match(await first.text(), /unsubscribed/i);
    const entry = JSON.parse(redis.hashes.get(HUNTER_DNC_KEY)?.["northwind.example|ada.secret@northwind.example"] ?? "{}") as {
      reason: string;
      until: string;
      email: string;
    };
    assert.equal(entry.reason, "unsubscribe");
    assert.equal(entry.until, "never");
    assert.equal(entry.email, "ada.secret@northwind.example");
    const record = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      optedOutAt?: string;
      optOutSource?: string;
      events: unknown[];
    };
    assert.ok(record.optedOutAt);
    assert.equal(record.optOutSource, "link");
    assert.equal(record.events.length, 1);
    const fields = Object.keys(redis.hashes.get(HUNTER_DNC_KEY) ?? {});
    const second = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${token}`, { method: "POST" }));
    assert.match(await second.text(), /unsubscribed/i);
    const again = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { events: unknown[] };
    assert.equal(again.events.length, 1);
    assert.deepEqual(Object.keys(redis.hashes.get(HUNTER_DNC_KEY) ?? {}), fields);
  });

  test("unsubscribe: an unset write token records nothing, and the previous token is not a write credential", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-rotate" });
    await seed(redis, [card]);
    process.env.HUNTER_WRITE_TOKEN_PREVIOUS = PREVIOUS;
    delete process.env.HUNTER_WRITE_TOKEN;
    const oldLink = unsubscribeToken(card.id, PREVIOUS);
    assert.ok(oldLink);
    const unavailable = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${oldLink}`, { method: "POST" }));
    assert.match(await unavailable.text(), /unavailable/i);
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY), undefined);
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY), undefined);
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    const ignored = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${oldLink}`, { method: "POST" }));
    assert.match(await ignored.text(), /isn(?:'|&#39;)t valid/);
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY), undefined);
    const retiredAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    process.env.HUNTER_UNSUBSCRIBE_KEY_RING = JSON.stringify([{ id: "previous", secret: PREVIOUS, retiredAt }]);
    const still = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${oldLink}`, { method: "POST" }));
    assert.match(await still.text(), /unsubscribed/i);
    const record = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { optOutSource?: string };
    assert.equal(record.optOutSource, "link");
    const refused = await post(sentBody("card-rotate"), PREVIOUS);
    assert.equal(refused.status, 401);
    const fresh = company({ id: "card-current", domain: "current.example", email: "ada@current.example", emailSource: "https://current.example/contact" });
    await seed(redis, [card, fresh]);
    const allowed = await post({
      eventId: randomUUID(),
      cardId: fresh.id,
      type: "bounced",
      at: new Date().toISOString(),
    });
    assert.equal(allowed.status, 200);
    const minted = unsubscribeUrl(fresh.id);
    assert.equal(minted, `https://www.unearthself.xyz/u/${unsubscribeToken(fresh.id, WRITE)}`);
    assert.notEqual(minted, `https://www.unearthself.xyz/u/${unsubscribeToken(fresh.id, PREVIOUS)}`);
  });

  test("unsubscribe: a previous key works inside 60 days, and an expired or tampered link does not", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "card-window", email: "ada.secret@northwind.example" });
    await seed(redis, [card]);
    const token = unsubscribeToken(card.id, PREVIOUS);
    assert.ok(token);
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const ring = (retiredAt: string) => JSON.stringify([{ id: "previous", secret: PREVIOUS, retiredAt }]);
    const keysAt = (retiredAt: string) => {
      const current = unsubscribeKeysFromRing(undefined, now);
      assert.equal(current.length, 0);
      return unsubscribeKeysFromRing(ring(retiredAt), now);
    };
    const inside = new Date(now - UNSUBSCRIBE_KEY_RING_WINDOW_MS).toISOString();
    const outside = new Date(now - UNSUBSCRIBE_KEY_RING_WINDOW_MS - 1).toISOString();
    const future = new Date(now + 60_000).toISOString();
    assert.equal(keysAt(inside).length, 1);
    assert.equal(keysAt(outside).length, 0);
    assert.equal(keysAt(future).length, 0);
    assert.equal(unsubscribeKeysFromRing("{", now).length, 0);
    assert.equal(unsubscribeKeysFromRing(JSON.stringify([{ secret: PREVIOUS, retiredAt: inside }]), now).length, 0);
    assert.equal(unsubscribeKeysFromRing(JSON.stringify([{ id: "short", secret: "too-short", retiredAt: inside }]), now).length, 0);
    assert.equal(readUnsubscribeCardId(token, keysAt(inside)), card.id);
    assert.equal(readUnsubscribeCardId(token, keysAt(outside)), null);
    const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    assert.equal(readUnsubscribeCardId(tampered, keysAt(inside)), null);

    process.env.HUNTER_UNSUBSCRIBE_KEY_RING = ring(new Date(Date.now() - UNSUBSCRIBE_KEY_RING_WINDOW_MS - 24 * 60 * 60 * 1000).toISOString());
    const expired = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${token}`, { method: "POST" }));
    assert.match(await expired.text(), /isn(?:'|&#39;)t valid/);
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY), undefined);
    process.env.HUNTER_UNSUBSCRIBE_KEY_RING = ring(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString());
    const bad = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${tampered}`, { method: "POST" }));
    assert.match(await bad.text(), /isn(?:'|&#39;)t valid/);
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY), undefined);
    const kept = await handleUnsubscribe(new Request(`https://www.unearthself.xyz/u/${token}`, { method: "POST" }));
    assert.match(await kept.text(), /unsubscribed/i);
    assert.equal(JSON.stringify(redis.hashes).includes(PREVIOUS), false);
  });

  test("the legal footer matches Chris's order in HTML and plain text", () => {
    const link = "https://www.unearthself.xyz/u/example-not-a-live-link";
    const html = unsubscribeHtml(link);
    const text = unsubscribePlain(link);
    const sender = "Sent by Christopher Mair on behalf of Unearth Self, a trading name of RA Hamilton Limited.";
    const business = "Badlands Bootcamp is a programme of Unearth Self, a trading name of RA Hamilton Limited";
    const address = "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada";
    const notice = "Don't want these emails? Unsubscribe here and we won't contact you again.";
    const solicitation = "This is a business solicitation from Unearth Self.";
    const plainLines = [
      "Christopher Mair",
      "Founding Partner",
      "+1 (403) 823 0506",
      "unearthself.xyz",
      business,
      address,
      solicitation,
      notice,
    ];
    const htmlLines = [
      "Christopher Mair",
      "Founding Partner",
      '<a href="tel:+14038230506">+1 (403) 823 0506</a>',
      '<a href="https://unearthself.xyz">unearthself.xyz</a>',
      business,
      address,
      solicitation,
      `Don't want these emails? <a href="${link}">Unsubscribe here</a> and we won't contact you again.`,
    ];
    assert.equal(text, `${plainLines.join("\n")}\n${link}`);
    assert.equal(html, htmlLines.join("<br>"));
    assert.equal(text.includes(sender), false);
    assert.equal(html.includes(sender), false);
    assert.equal(text.includes(business), true);
    assert.equal(html.includes(business), true);
    assert.equal(text.split("\n")[2], "+1 (403) 823 0506");
    assert.equal(text.split("\n")[3], "unearthself.xyz");
    assert.equal(html.includes('href="https://unearthself.xyz"'), true);
    assert.equal(html.includes('href="tel:+14038230506"'), true);
    assert.equal(html.includes(">unearthself.xyz</a>"), true);
    assert.equal(html.includes("https://unearthself.xyz"), true);
    assert.equal(text.includes("unearthself.xyz"), true);
    assert.equal(text.includes("https://unearthself.xyz"), false);
    assert.equal(text.includes("Phone:"), false);
    assert.equal(html.includes("Phone:"), false);
    assert.equal(text.includes("Website:"), false);
    assert.equal(html.includes("Website:"), false);
    assert.equal(html.includes("Unearthself"), false);
    assert.equal(text.includes("Unearthself"), false);
    assert.equal(html.includes(`<a href="${link}">Unsubscribe here</a>`), true);
    assert.equal(text.endsWith(`\n${link}`), true);
    assert.equal(html.includes("mailto:"), false);
    assert.equal(text.includes("mailto:"), false);
    assert.equal(html.includes("chris@badlandsbootcamp.com"), false);
    assert.equal(text.includes("chris@badlandsbootcamp.com"), false);
    assert.equal(html.includes("http://"), false);
    assert.equal(text.includes("http://"), false);
    assert.equal(html.includes("Badlands Bootcamp is an Unearth Self programme."), false);
    assert.equal(text.includes(`${address}\n${solicitation}\n${notice}\n${link}`), true);
    assert.equal(html.includes(`${address}<br>${solicitation}<br>Don't want these emails? <a href="${link}">Unsubscribe here</a>`), true);
    const choiceB = [
      "Christopher Mair",
      "Founding Partner",
      "+1 (403) 823 0506",
      "unearthself.xyz",
      address,
      solicitation,
      notice,
    ];
    assert.equal(unsubscribePlain(link, "B"), `${choiceB.join("\n")}\n${link}`);
    assert.equal(unsubscribePlain(link, "B").includes(business), false);
    assert.equal(unsubscribeHtml(link, "B").includes(business), false);
    assert.equal(outreachSendFromAddress("A"), "chris@badlandsbootcamp.com");
    assert.equal(OUTREACH_SEND_ENABLED, true);
    const sample = renderLegalReviewSample(link);
    assert.equal(sample.html.includes(html), true);
    assert.equal(sample.text.includes(text), true);
    assert.equal(sample.html.includes(`<a href="${link}">Unsubscribe here</a>`), true);
    assert.equal(sample.text.includes(`${notice}\n${link}`), true);
    assert.equal(sample.html.includes("http://"), false);
    assert.equal(sample.text.includes("http://"), false);
    assert.equal(sample.html.includes("mailto:"), false);
    assert.equal(sample.text.includes("mailto:"), false);
    assert.equal(sample.html.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER), false);
    assert.equal(sample.text.includes("alex.rivera@northwind.example"), true);
    assert.equal((html.match(/<a /g) ?? []).length, 3);
    assert.equal((sample.html.match(/<a /g) ?? []).length, 3);
    assert.equal(html.includes('href="tel:+14038230506"'), true);
    assert.equal(text.includes("tel:"), false);
  });

  test("the phone gate accepts only the unlabeled number on its own line", () => {
    assert.equal(OUTREACH_PHONE_LINE, "+1 (403) 823 0506");
    assert.equal(plainFooterHasPhoneLine(`Hello\n${OUTREACH_PHONE_LINE}\n356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada`), true);
    assert.equal(plainFooterHasPhoneLine("Phone: +1 403 823 0506"), false);
    assert.equal(plainFooterHasPhoneLine("+1 403 823 0506"), false);
    assert.equal(plainFooterHasPhoneLine(`${OUTREACH_PHONE_LINE} extra`), false);
    assert.equal(plainFooterHasPhoneLine("a letter with no number"), false);
    const link = "https://www.unearthself.xyz/u/example-not-a-live-link";
    assert.equal(plainFooterHasPhoneLine(unsubscribePlain(link)), true);
  });
});
