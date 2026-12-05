import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SignJWT } from "jose";
import { CO21_CARD_IDS } from "../lib/apollo-contact-requeue.ts";
import { needsApolloContact } from "../lib/apollo.ts";
import { doNotContactKey, makeDncEntry } from "../lib/hunter-phase.ts";
import { HUNTER_OUTREACH_KEY, outreachLockKey } from "../lib/hunter-outreach.ts";
import { LEADS_KEY, LEADS_LOCK_KEY, emptyBook, useRedisClientForTests as setRedisClientForTests, type LeadsRedis } from "../lib/leads-book.ts";
import type { Company } from "../lib/lead-score.ts";
import { redisLockStore } from "../lib/redis-fake.ts";
import { STAFF_EMAIL } from "../lib/staff.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const rel = specifier.slice(2).replace(/^\//, "");
      const file = /\.[a-z]+$/i.test(rel) ? rel : `${rel}.ts`;
      return nextResolve(pathToFileURL(join(root, "src", file)).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { handleApolloContactRequeueRequest } = await import("./api.hunter.staff.apollo-contact-requeue.ts");

const SECRET = "s".repeat(32);
const PATH = "https://www.unearthself.xyz/api/hunter/staff/apollo-contact-requeue";
const EMAIL = "ada.secret@buyer.example";
const NAME = "Pat Secret";
const NOTE = "keep-note";
const PHONE = "555-0199";
const DOMAIN = "secret-domain.example";
const SECRETS = [EMAIL, NAME, NOTE, PHONE, DOMAIN];

const EXPECTED_IDS = [
  "C-806", "C-807", "C-802", "C-804", "C-780", "C-779", "C-712", "C-714", "C-709", "C-706",
  "C-685", "C-686", "C-665", "C-650", "C-651", "C-652", "C-631", "C-633", "C-533", "C-524",
  "C-518", "C-508", "C-509", "C-510", "C-504", "C-506", "C-507", "C-500", "C-501", "C-491",
  "C-480", "C-481", "C-465", "C-461", "C-457", "C-380", "C-357", "C-351", "C-342", "C-326",
  "C-320",
];

type DeskEvent = { request: Request; requestUrl: URL };

function memoryRedis() {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Record<string, unknown>>();
  const lock = redisLockStore(values);
  const writes: string[] = [];
  const redis = {
    writes,
    hashes,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return (values.get(key) as T) ?? null;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      writes.push(`set:${key}`);
      if (opts?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, opts);
      return "OK";
    },
    async del(key: string) {
      writes.push(`del:${key}`);
      values.delete(key);
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
    async hgetall(key: string) {
      const hash = hashes.get(key);
      return hash ? { ...hash } : null;
    },
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      writes.push("hset");
      const hash = { ...(hashes.get(key) ?? {}) };
      if (typeof field === "string") hash[field] = value ?? "";
      else Object.assign(hash, field);
      hashes.set(key, hash);
      return 1;
    },
    async lpush() {
      writes.push("lpush");
      return 1;
    },
    async rpush() {
      writes.push("rpush");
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
  };
  return redis;
}

function card(id: string, over: Partial<Company> = {}): Company {
  return {
    id,
    org: "Northwind",
    domain: DOMAIN,
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: `https://${DOMAIN}/about`,
    why: "Offsite",
    buyerName: NAME,
    buyerTitle: "People Lead",
    email: "",
    emailSource: "",
    timingNote: PHONE,
    timingScore: 4,
    hunterScore: 11,
    status: "watch",
    filedLeadId: "",
    draftSubject: "Kept subject",
    draftBody: "Kept body",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: "approved",
    emailMx: false,
    cocoDraft: "checked",
    cardFlags: ["Stale"],
    consent: {
      country: "Canada",
      checkedOn: "2026-11-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People lead",
    },
    apolloCheckedOn: "2026-11-01",
    ...over,
  };
}

function stamped(id: string, over: Partial<Company> = {}) {
  return Object.assign(card(id, over), { notes: NOTE, segment: "north" });
}

function seed(redis: ReturnType<typeof memoryRedis>) {
  const companies = [
    stamped("C-806"),
    stamped("C-807"),
    stamped("C-802", { email: EMAIL, emailSource: "Apollo" }),
    stamped("C-804", { apolloCheckedOn: "" }),
    stamped("C-780", { emailMx: true }),
    stamped("C-999"),
  ];
  return redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

async function staffCookie() {
  return new SignJWT({ email: STAFF_EMAIL, role: "staff" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

async function otherCookie() {
  return new SignJWT({ email: "lead@example.com", role: "lead" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

async function staffContext<T>(cookie: string | undefined, run: () => Promise<T>) {
  await import("@tanstack/react-start/server");
  const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<DeskEvent> | undefined })[
    Symbol.for("tanstack-start:event-storage")
  ];
  assert.ok(storage);
  const headers = new Headers();
  if (cookie) headers.set("cookie", `us_desk=${cookie}`);
  const request = new Request(PATH, { headers });
  return storage.run({ request, requestUrl: new URL(request.url) }, run);
}

function request(method: string, cookie: string | undefined, url = PATH, body?: string) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", `us_desk=${cookie}`);
  if (body != null) headers.set("content-type", "application/json");
  return new Request(url, { method, headers, body });
}

async function read(response: Response) {
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

function assertNoSecrets(text: string) {
  for (const secret of SECRETS) assert.equal(text.includes(secret), false, secret);
  assert.equal(text.includes("People lead"), false);
  assert.equal(text.includes("@"), false);
}

function bookMutations(redis: ReturnType<typeof memoryRedis>, from: number) {
  return redis.writes.slice(from).filter((line) => line.startsWith("set:") || line.startsWith("del:") || line === "hset" || line === "lpush" || line === "rpush");
}

async function companies(redis: ReturnType<typeof memoryRedis>) {
  const book = await redis.get<{ companies: Array<Company & { notes?: string; segment?: string }> }>(LEADS_KEY);
  return new Map((book?.companies ?? []).map((company) => [company.id, company]));
}

describe("CO-21 apollo contact requeue", { concurrency: 1 }, () => {
  const logs: string[] = [];
  const fetched: string[] = [];
  let info: typeof console.info;
  let fetchImpl: typeof globalThis.fetch;

  beforeEach(() => {
    process.env.STAFF_SESSION_SECRET = SECRET;
    info = console.info;
    console.info = (...args: unknown[]) => {
      logs.push(args.map((item) => String(item)).join(" "));
    };
    fetchImpl = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      fetched.push(String(input));
      throw new Error("unexpected fetch");
    }) as typeof fetch;
    logs.length = 0;
    fetched.length = 0;
  });

  afterEach(() => {
    console.info = info;
    globalThis.fetch = fetchImpl;
    delete process.env.STAFF_SESSION_SECRET;
    setRedisClientForTests(null);
  });

  test("the 41 ids are fixed and the route does not repeat them", () => {
    assert.equal(CO21_CARD_IDS.length, 41);
    assert.deepEqual([...CO21_CARD_IDS], EXPECTED_IDS);
    const route = readFileSync(new URL("./api.hunter.staff.apollo-contact-requeue.ts", import.meta.url), "utf8");
    const helper = readFileSync(new URL("../lib/apollo-contact-requeue.ts", import.meta.url), "utf8");
    assert.equal(route.includes("C-806"), false);
    assert.match(route, /await requireStaffSession\(\)/);
    assert.equal(helper.includes("fetch("), false);
    assert.equal(helper.includes("process.env"), false);
    assert.equal(route.includes("process.env"), false);
    for (const word of ["gmail", "resend", "api.apollo.io", "sendOutreach", "cocoDraft"]) {
      assert.equal(helper.toLowerCase().includes(word.toLowerCase()), false, word);
      assert.equal(route.toLowerCase().includes(word.toLowerCase()), false, word);
    }
    const hunter = readFileSync(new URL("../lib/leads-hunter.ts", import.meta.url), "utf8");
    const cron = readFileSync(new URL("./api.cron.leads-hunter.ts", import.meta.url), "utf8");
    assert.equal(hunter.includes("apollo-contact-requeue"), false);
    assert.equal(cron.includes("apollo-contact-requeue"), false);
  });

  test("no session and a non-staff session are 401 with no card data", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    const missing = await read(await staffContext(undefined, () => handleApolloContactRequeueRequest(request("GET", undefined))));
    assert.equal(missing.status, 401);
    assert.deepEqual(missing.json, { error: "Unauthorized" });
    assertNoSecrets(missing.text);
    assert.equal(missing.text.includes("C-806"), false);

    const other = await read(await staffContext(await otherCookie(), () => handleApolloContactRequeueRequest(request("POST", undefined, PATH, JSON.stringify({ confirm: true, ids: ["C-806"] })))));
    assert.equal(other.status, 401);
    assertNoSecrets(other.text);
    assert.equal(other.text.includes("C-806"), false);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);
    assert.deepEqual(fetched, []);
  });

  test("a public path and a lead /u/ path are 403 with no card data", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    for (const url of ["https://www.unearthself.xyz/", "https://www.unearthself.xyz/admin/leads", "https://www.unearthself.xyz/u/not-a-token"]) {
      const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, url, JSON.stringify({ confirm: true, ids: ["C-806"] })))));
      assert.equal(response.status, 403, url);
      assert.deepEqual(response.json, { error: "Forbidden" });
      assertNoSecrets(response.text);
      assert.equal(response.text.includes("C-806"), false);
    }
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);
  });

  test("GET is a dry run with skip reasons and totals and writes nothing", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    const cookie = await staffCookie();
    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("GET", cookie))));
    assert.equal(response.status, 200);
    assertNoSecrets(response.text);
    const report = response.json as {
      wrote: boolean;
      confirmed: boolean;
      totals: { listed: number; wouldClear: number; cleared: number; skipped: number };
      cards: Array<{ id: string; found: boolean; apolloCheckedOn: string | null; needsApolloContact: boolean; hasEmail: boolean; wouldClear: boolean; result: string; reason?: string }>;
    };
    assert.equal(report.wrote, false);
    assert.equal(report.confirmed, false);
    assert.equal(report.totals.listed, 41);
    assert.equal(report.totals.cleared, 0);
    assert.equal(report.totals.wouldClear, 2);
    assert.equal(report.totals.skipped, 39);
    const byId = new Map(report.cards.map((row) => [row.id, row]));
    assert.equal(byId.get("C-806")?.result, "would-clear");
    assert.equal(byId.get("C-806")?.wouldClear, true);
    assert.equal(byId.get("C-806")?.found, true);
    assert.equal(byId.get("C-806")?.hasEmail, false);
    assert.equal(byId.get("C-806")?.needsApolloContact, false);
    assert.equal(byId.get("C-806")?.apolloCheckedOn, "2026-11-01");
    assert.equal(byId.get("C-807")?.wouldClear, true);
    assert.equal(byId.get("C-802")?.reason, "has an email now");
    assert.equal(byId.get("C-802")?.hasEmail, true);
    assert.equal(byId.get("C-804")?.reason, "apolloCheckedOn already empty");
    assert.equal(byId.get("C-780")?.reason, "changed since the list");
    assert.equal(byId.get("C-320")?.reason, "not found");
    assert.equal(byId.get("C-320")?.found, false);
    assert.equal(byId.has("C-999"), false);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);
    assert.deepEqual(logs, []);
    assert.deepEqual(fetched, []);
  });

  test("POST without confirm true writes nothing and says so", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    for (const body of [undefined, "{}", JSON.stringify({ confirm: false, ids: ["C-806"] }), JSON.stringify({ ids: ["C-806"] }), JSON.stringify({ confirm: "true", ids: ["C-806"] }), JSON.stringify({ confirm: 1, ids: ["C-806"] })]) {
      const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, body))));
      assert.equal(response.status, 200, body ?? "empty");
      assert.equal(response.json.wrote, false);
      assert.equal(response.json.confirmed, false);
      assert.match(String(response.json.message), /Nothing was written/);
      assertNoSecrets(response.text);
    }
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);
    assert.deepEqual(fetched, []);
  });

  test("POST confirm clears only apolloCheckedOn on the requested ids", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const before = await companies(redis);
    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806"] })))));
    assert.equal(response.status, 200);
    assertNoSecrets(response.text);
    const report = response.json as { wrote: boolean; confirmed: boolean; totals: { cleared: number; wouldClear: number; skipped: number }; cards: Array<{ id: string; result: string; wouldClear: boolean }> };
    assert.equal(report.wrote, true);
    assert.equal(report.confirmed, true);
    assert.equal(report.totals.cleared, 1);
    assert.equal(report.totals.wouldClear, 0);
    assert.equal(report.cards[0]?.id, "C-806");
    assert.equal(report.cards[0]?.result, "cleared");
    const after = await companies(redis);
    const cleared = after.get("C-806");
    assert.ok(cleared);
    assert.equal(Object.hasOwn(cleared, "apolloCheckedOn"), false);
    assert.equal(needsApolloContact(cleared), true);
    const expected = { ...before.get("C-806") };
    delete expected.apolloCheckedOn;
    assert.deepEqual(cleared, expected);
    assert.equal(cleared.email, "");
    assert.equal(cleared.status, "watch");
    assert.equal(cleared.cocoDraft, "checked");
    assert.equal(cleared.notes, NOTE);
    assert.equal(cleared.segment, "north");
    assert.deepEqual(cleared.consent, before.get("C-806")?.consent);
    for (const id of ["C-807", "C-802", "C-804", "C-780", "C-999"]) {
      assert.deepEqual(after.get(id), before.get(id));
    }
    assert.equal(logs.length, 1);
    const line = JSON.parse(logs[0] ?? "{}") as { hunter: string; source: string; changeOrder: string; cardId: string };
    assert.deepEqual(line, { hunter: "apollo-contact-requeue", source: "staff-route", changeOrder: "CO-21", cardId: "C-806" });
    assertNoSecrets(logs[0] ?? "");
    assert.deepEqual(fetched, []);
  });

  test("an id outside the 41 is refused and nothing is processed", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806", "C-999"] })))));
    assert.equal(response.status, 400);
    assert.equal(response.json.wrote, false);
    assert.deepEqual(response.json.rejected, ["C-999"]);
    assert.equal(response.text.includes("would-clear"), false);
    assertNoSecrets(response.text);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);
    assert.deepEqual(logs, []);
  });

  test("a held outreach lock stops the POST and changes nothing", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    await redis.set(outreachLockKey("C-807"), "held-by-other", { ex: 60 });
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const cookie = await staffCookie();
    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806", "C-807"] })))));
    assert.equal(response.status, 409);
    assert.deepEqual(response.json, { error: "Outreach lock is held", wrote: false });
    assertNoSecrets(response.text);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.equal(await redis.get(outreachLockKey("C-807")), "held-by-other");
    assert.deepEqual(logs, []);
    assert.deepEqual(fetched, []);
  });

  test("a card that gained an email or left the stuck state is skipped", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const dry = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("GET", cookie))));
    const dryCards = (dry.json.cards as Array<{ id: string; wouldClear: boolean }>).filter((row) => row.id === "C-806" || row.id === "C-807");
    assert.deepEqual(dryCards.map((row) => row.wouldClear), [true, true]);

    const current = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.ok(current);
    current.companies = current.companies.map((company) => {
      if (company.id === "C-806") return { ...company, email: EMAIL };
      if (company.id === "C-807") return { ...company, emailMx: true };
      return company;
    });
    await redis.set(LEADS_KEY, current);

    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806", "C-807"] })))));
    assert.equal(response.status, 200);
    assert.equal(response.json.wrote, false);
    assertNoSecrets(response.text);
    const cards = response.json.cards as Array<{ id: string; result: string; reason?: string }>;
    assert.deepEqual(cards.map((row) => [row.id, row.result, row.reason]), [
      ["C-806", "skipped", "has an email now"],
      ["C-807", "skipped", "changed since the list"],
    ]);
    const after = await companies(redis);
    assert.equal(after.get("C-806")?.email, EMAIL);
    assert.equal(after.get("C-806")?.apolloCheckedOn, "2026-11-01");
    assert.equal(after.get("C-807")?.emailMx, true);
    assert.equal(after.get("C-807")?.apolloCheckedOn, "2026-11-01");
    assert.deepEqual(logs, []);
  });

  test("a second confirmed POST clears nothing and skips every card", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const body = JSON.stringify({ confirm: true, ids: ["C-806", "C-802", "C-804", "C-780", "C-320"] });
    const first = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, body))));
    assert.equal(first.json.wrote, true);
    assert.equal((first.json.totals as { cleared: number }).cleared, 1);
    const afterFirst = JSON.stringify(await redis.get(LEADS_KEY));
    logs.length = 0;
    const second = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, body))));
    assert.equal(second.status, 200);
    assert.equal(second.json.wrote, false);
    assertNoSecrets(second.text);
    const cards = second.json.cards as Array<{ id: string; result: string; reason?: string }>;
    assert.equal(cards.length, 5);
    assert.equal(cards.every((row) => row.result === "skipped"), true);
    assert.equal(cards.find((row) => row.id === "C-806")?.reason, "apolloCheckedOn already empty");
    assert.equal(cards.find((row) => row.id === "C-802")?.reason, "has an email now");
    assert.equal(cards.find((row) => row.id === "C-780")?.reason, "changed since the list");
    assert.equal(cards.find((row) => row.id === "C-320")?.reason, "not found");
    assert.equal((second.json.totals as { cleared: number }).cleared, 0);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), afterFirst);
    assert.deepEqual(logs, []);
    assert.deepEqual(fetched, []);
  });

  test("a busy book lock writes nothing", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    await redis.set(LEADS_LOCK_KEY, "held-by-other", { ex: 60 });
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const cookie = await staffCookie();
    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806"] })))));
    assert.equal(response.status, 503);
    assert.deepEqual(response.json, { error: "Lead book is busy", wrote: false });
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(logs, []);
  });

  test("GET and POST skip archived, lost, country-hold, and opt-out cards, and a card with no consent stays eligible", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    const open = stamped("C-706");
    delete open.consent;
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: [
        stamped("C-779", { review: "skipped" }),
        stamped("C-665", { archivedOn: "2026-12-01" }),
        stamped("C-712", { pipeline: "lost" }),
        stamped("C-714", { holdReason: "country-unconfirmed" }),
        stamped("C-709", { place: "Berlin", city: "Elsewhere" }),
        stamped("C-686", { replyWatch: { events: [{ type: "opt-out", at: "2026-12-01T00:00:00.000Z", messageId: "opt-1" }] } }),
        open,
      ],
    });
    const cookie = await staffCookie();
    const expected = new Map([
      ["C-779", "archived"],
      ["C-665", "archived"],
      ["C-712", "lost"],
      ["C-714", "on a country hold"],
      ["C-709", "on a country hold"],
      ["C-686", "unsubscribed or opted out"],
    ]);
    const dry = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("GET", cookie))));
    assert.equal(dry.status, 200);
    assert.equal(dry.json.wrote, false);
    assertNoSecrets(dry.text);
    const dryCards = dry.json.cards as Array<{ id: string; result: string; reason?: string; wouldClear: boolean }>;
    for (const [id, reason] of expected) {
      const row = dryCards.find((card) => card.id === id);
      assert.equal(row?.result, "skipped", id);
      assert.equal(row?.reason, reason, id);
      assert.equal(row?.wouldClear, false, id);
    }
    const consent = dryCards.find((card) => card.id === "C-706");
    assert.equal(consent?.result, "would-clear");
    assert.equal(consent?.wouldClear, true);

    const ids = [...expected.keys(), "C-706"];
    const posted = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids })))));
    assert.equal(posted.status, 200);
    assertNoSecrets(posted.text);
    const postedCards = posted.json.cards as Array<{ id: string; result: string; reason?: string }>;
    for (const [id, reason] of expected) {
      const row = postedCards.find((card) => card.id === id);
      assert.equal(row?.result, "skipped", id);
      assert.equal(row?.reason, reason, id);
    }
    assert.equal(postedCards.find((card) => card.id === "C-706")?.result, "cleared");
    const after = await companies(redis);
    for (const id of expected.keys()) assert.equal(after.get(id)?.apolloCheckedOn, "2026-11-01", id);
    assert.equal(Object.hasOwn(after.get("C-706") ?? {}, "apolloCheckedOn"), false);
    assert.equal(after.get("C-706")?.consent, undefined);
    assert.deepEqual(logs.map((line) => JSON.parse(line).cardId), ["C-706"]);
  });

  test("a status or archive change between GET and POST is skipped on confirm", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [stamped("C-806"), stamped("C-807")] });
    const cookie = await staffCookie();
    const dry = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("GET", cookie))));
    const ready = (dry.json.cards as Array<{ id: string; wouldClear: boolean }>).filter((card) => card.id === "C-806" || card.id === "C-807");
    assert.deepEqual(ready.map((card) => card.wouldClear), [true, true]);
    const current = await redis.get<{ companies: Array<Company & { archivedOn?: string }> }>(LEADS_KEY);
    assert.ok(current);
    current.companies = current.companies.map((company) => {
      if (company.id === "C-806") return { ...company, status: "stopped" as const };
      if (company.id === "C-807") return { ...company, archivedOn: "2026-12-04" };
      return company;
    });
    await redis.set(LEADS_KEY, current);
    const posted = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806", "C-807"] })))));
    assert.equal(posted.json.wrote, false);
    assertNoSecrets(posted.text);
    const cards = posted.json.cards as Array<{ id: string; result: string; reason?: string }>;
    assert.deepEqual(cards.map((card) => [card.id, card.result, card.reason]), [
      ["C-806", "skipped", "changed since the list"],
      ["C-807", "skipped", "archived"],
    ]);
    const after = await companies(redis);
    assert.equal(after.get("C-806")?.apolloCheckedOn, "2026-11-01");
    assert.equal(after.get("C-806")?.status, "stopped");
    assert.equal(after.get("C-807")?.apolloCheckedOn, "2026-11-01");
    assert.equal(after.get("C-807")?.archivedOn, "2026-12-04");
    assert.deepEqual(logs, []);
  });

  test("a non-string id is rejected and a repeated id is cleared once", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const cookie = await staffCookie();
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    const rejected = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: [true, "C-806"] })))));
    assert.equal(rejected.status, 400);
    assert.equal(rejected.json.wrote, false);
    assert.equal(rejected.json.error, "Invalid card id");
    assertNoSecrets(rejected.text);
    assert.equal(rejected.text.includes("C-806"), false);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);

    const repeated = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: ["C-806", "C-806"] })))));
    assert.equal(repeated.status, 200);
    assert.equal(repeated.json.wrote, true);
    assert.equal((repeated.json.totals as { cleared: number; listed: number }).listed, 1);
    assert.equal((repeated.json.totals as { cleared: number }).cleared, 1);
    assert.equal((repeated.json.cards as unknown[]).length, 1);
    assert.deepEqual(logs.map((line) => JSON.parse(line).cardId), ["C-806"]);
  });

  test("GET reports a non-watch status as changed, and reply or bounce events stay eligible", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: [
        stamped("C-524", { status: "sequence" }),
        stamped("C-633", { replyWatch: { events: [{ type: "reply", at: "2026-12-01T00:00:00.000Z", messageId: "reply-1" }] } }),
        stamped("C-533", { replyWatch: { events: [{ type: "bounce", at: "2026-12-01T00:00:00.000Z", messageId: "bounce-1", bounceKind: "soft" }] } }),
      ],
    });
    const cookie = await staffCookie();
    const dry = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("GET", cookie))));
    assert.equal(dry.status, 200);
    assert.equal(dry.json.wrote, false);
    assertNoSecrets(dry.text);
    const cards = dry.json.cards as Array<{ id: string; result: string; reason?: string; wouldClear: boolean }>;
    assert.equal(cards.find((card) => card.id === "C-524")?.reason, "changed since the list");
    assert.equal(cards.find((card) => card.id === "C-524")?.wouldClear, false);
    assert.equal(cards.find((card) => card.id === "C-633")?.result, "would-clear");
    assert.equal(cards.find((card) => card.id === "C-533")?.result, "would-clear");
  });

  test("GET and POST skip an /u/ unsubscribe, a desk Stop, a do-not-contact address, and a domain-wide do-not-contact entry", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    const held = "buyer@held.example";
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: [
        stamped("C-650"),
        stamped("C-651", { domain: "desk.example", email: held }),
        stamped("C-652", { domain: "listed.example", email: held }),
        stamped("C-631", { domain: "wide.example" }),
        stamped("C-633"),
      ],
    });
    redis.hashes.set(HUNTER_OUTREACH_KEY, {
      "C-650": JSON.stringify({
        cardId: "C-650",
        touches: 0,
        optedOutAt: "2026-12-01T00:00:00.000Z",
        optOutSource: "link",
        optOutScope: "person",
        events: [{ eventId: "link-C-650", type: "opted_out", at: "2026-12-01T00:00:00.000Z" }],
      }),
    });
    await redis.set(doNotContactKey(), [
      makeDncEntry({ domain: "desk.example", email: held, reason: "dont-contact", today: "2026-12-01" }),
      makeDncEntry({ domain: "other.example", email: held, reason: "dont-contact", today: "2026-12-01" }),
      makeDncEntry({ domain: "wide.example", email: "", reason: "dont-contact", today: "2026-12-01" }),
    ]);
    const cookie = await staffCookie();
    const expected = new Map([
      ["C-650", "unsubscribed or opted out"],
      ["C-651", "unsubscribed or opted out"],
      ["C-652", "unsubscribed or opted out"],
      ["C-631", "unsubscribed or opted out"],
    ]);
    const dry = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("GET", cookie))));
    assert.equal(dry.status, 200);
    assert.equal(dry.json.wrote, false);
    assertNoSecrets(dry.text);
    const dryCards = dry.json.cards as Array<{ id: string; result: string; reason?: string; wouldClear: boolean }>;
    for (const [id, reason] of expected) {
      assert.equal(dryCards.find((card) => card.id === id)?.reason, reason, id);
      assert.equal(dryCards.find((card) => card.id === id)?.wouldClear, false, id);
    }
    assert.equal(dryCards.find((card) => card.id === "C-633")?.result, "would-clear");

    const posted = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: true, ids: [...expected.keys(), "C-633"] })))));
    assert.equal(posted.status, 200);
    assertNoSecrets(posted.text);
    const postedCards = posted.json.cards as Array<{ id: string; result: string; reason?: string }>;
    for (const [id, reason] of expected) {
      assert.equal(postedCards.find((card) => card.id === id)?.result, "skipped", id);
      assert.equal(postedCards.find((card) => card.id === id)?.reason, reason, id);
    }
    assert.equal(postedCards.find((card) => card.id === "C-633")?.result, "cleared");
    const after = await companies(redis);
    for (const id of expected.keys()) assert.equal(after.get(id)?.apolloCheckedOn, "2026-11-01", id);
    assert.equal(Object.hasOwn(after.get("C-633") ?? {}, "apolloCheckedOn"), false);
    assert.equal(posted.text.includes(held), false);
    assert.equal(posted.text.includes("desk.example"), false);
    assert.equal(posted.text.includes("wide.example"), false);
  });

  test("confirm set to [true] is not a confirm and writes nothing", async () => {
    const redis = memoryRedis();
    setRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis);
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const writes = redis.writes.length;
    const cookie = await staffCookie();
    const response = await read(await staffContext(cookie, () => handleApolloContactRequeueRequest(request("POST", cookie, PATH, JSON.stringify({ confirm: [true], ids: ["C-806"] })))));
    assert.equal(response.status, 200);
    assert.equal(response.json.wrote, false);
    assert.equal(response.json.confirmed, false);
    assert.equal(response.json.message, "Nothing was written.");
    assertNoSecrets(response.text);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(bookMutations(redis, writes), []);
    assert.deepEqual(logs, []);
  });
});
