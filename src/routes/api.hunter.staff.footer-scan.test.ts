import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SignJWT } from "jose";
import { noHookLetter } from "../lib/coco-letter.ts";
import { HUNTER_OUTREACH_KEY, letterBodyForSend, unsubscribeBlock, unsubscribeUrl } from "../lib/hunter-outreach.ts";
import { useRedisClientForTests, type LeadsRedis } from "../lib/leads-book.ts";
import type { Company } from "../lib/lead-score.ts";
import { renderOutreachParts } from "../lib/outreach-rfc822.ts";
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

const { handleFooterScanRequest } = await import("./api.hunter.staff.footer-scan.ts");

const SECRET = "s".repeat(32);
const WRITE = "w".repeat(32);

type DeskEvent = { request: Request; requestUrl: URL };

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  let hsets = 0;
  const redis = {
    hashes,
    hsets: () => hsets,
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
      hsets += 1;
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

async function withStaff<T>(cookie: string | undefined, run: () => Promise<T>) {
  await import("@tanstack/react-start/server");
  const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<DeskEvent> | undefined })[
    Symbol.for("tanstack-start:event-storage")
  ];
  assert.ok(storage);
  const headers = new Headers();
  if (cookie) headers.set("cookie", `us_desk=${cookie}`);
  const request = new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", { headers });
  return storage.run({ request, requestUrl: new URL(request.url) }, run);
}

async function staffCookie() {
  return new SignJWT({ email: STAFF_EMAIL, role: "staff" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

function storedBody(redis: ReturnType<typeof memoryRedis>, cardId: string) {
  const raw = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[cardId];
  if (!raw) return "";
  return (JSON.parse(raw) as { drafts?: { "1"?: { body?: string } } }).drafts?.["1"]?.body ?? "";
}

beforeEach(() => {
  process.env.STAFF_SESSION_SECRET = SECRET;
  process.env.HUNTER_WRITE_TOKEN = WRITE;
});

afterEach(() => {
  delete process.env.STAFF_SESSION_SECRET;
  delete process.env.HUNTER_WRITE_TOKEN;
  useRedisClientForTests(null);
});

test("a request without a staff session is refused and writes nothing", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const body = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify({ cardId: "C-1113", touches: 0, events: [], drafts: { "1": { subject: "A short note", body } } }),
  });
  const writes = redis.hsets();
  const response = await withStaff(undefined, () =>
    handleFooterScanRequest(new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan")),
  );
  assert.equal(response.status, 401);
  assert.equal(storedBody(redis, "C-1113"), body);
  assert.equal(redis.hsets(), writes);
});

test("an empty POST is a dry run and a bad JSON POST is a 400", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const body = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify({ cardId: "C-1113", touches: 0, events: [], drafts: { "1": { subject: "A short note", body } } }),
  });
  const cookie = await staffCookie();
  const empty = await withStaff(cookie, () =>
    handleFooterScanRequest(
      new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", { method: "POST", headers: { cookie: `us_desk=${cookie}` } }),
    ),
  );
  assert.equal(empty.status, 200);
  const emptyReport = (await empty.json()) as { mode: string; wrote: boolean };
  assert.equal(emptyReport.mode, "dry-run");
  assert.equal(emptyReport.wrote, false);
  assert.equal(storedBody(redis, "C-1113"), body);

  const writes = redis.hsets();
  const bad = await withStaff(cookie, () =>
    handleFooterScanRequest(
      new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", {
        method: "POST",
        headers: { cookie: `us_desk=${cookie}`, "content-type": "application/json" },
        body: "{",
      }),
    ),
  );
  assert.equal(bad.status, 400);
  assert.equal(storedBody(redis, "C-1113"), body);
  assert.equal(redis.hsets(), writes);
});

test("write mode skips a draft that changed after the scan read", async () => {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const body = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  const changed = "Ada wrote a new letter about the offsite.";
  hashes.set(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify({
      cardId: "C-1113",
      touches: 0,
      events: [],
      drafts: { "1": { subject: "A short note", body } },
    }),
  });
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
      const raw = hashes.get(key)?.[field] ?? null;
      if (key !== HUNTER_OUTREACH_KEY || field !== "C-1113" || raw == null) return raw;
      const record = JSON.parse(raw) as { drafts: { "1": { body: string } } };
      record.drafts["1"].body = changed;
      return JSON.stringify(record);
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
  };
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const cookie = await staffCookie();
  const response = await withStaff(cookie, () =>
    handleFooterScanRequest(
      new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", {
        method: "POST",
        headers: { cookie: `us_desk=${cookie}`, "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      }),
    ),
  );
  assert.equal(response.status, 200);
  const report = (await response.json()) as { applied: number; skippedChanged: number; wrote: boolean };
  assert.equal(report.applied, 0);
  assert.equal(report.skippedChanged, 1);
  assert.equal(report.wrote, false);
  assert.equal(storedBody({ hashes } as ReturnType<typeof memoryRedis>, "C-1113"), body);
  assert.equal(storedBody({ hashes } as ReturnType<typeof memoryRedis>, "C-1113").includes(changed), false);
});

test("sending does not cut the letter at the first Christopher Mair", () => {
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = "Hi Ada,\n\nChristopher Mair is our guide.\n\nKind regards,\nChris";
  assert.equal(letterBodyForSend(letter, link).includes("Christopher Mair is our guide."), true);
  const rendered = renderOutreachParts({
    to: "Ada North <ada@northwind.example>",
    subject: "A short note",
    letter,
    unsubscribeUrl: link,
  });
  assert.ok(rendered);
  assert.equal(rendered.text.includes("Christopher Mair is our guide."), true);
  assert.equal(rendered.html.includes("Christopher Mair is our guide."), true);
  assert.equal(rendered.text.split("Don't want these emails?").length - 1, 1);
  assert.equal(rendered.text.includes("Kind regards,\nChris"), true);
});

test("a POST larger than 2 KB is refused and writes nothing", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const body = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify({ cardId: "C-1113", touches: 0, events: [], drafts: { "1": { subject: "A short note", body } } }),
  });
  const writes = redis.hsets();
  const cookie = await staffCookie();
  const payload = JSON.stringify({ confirm: true, pad: "x".repeat(2100) });
  assert.ok(Buffer.byteLength(payload) > 2048);
  const response = await withStaff(cookie, () =>
    handleFooterScanRequest(
      new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", {
        method: "POST",
        headers: { cookie: `us_desk=${cookie}`, "content-type": "application/json" },
        body: payload,
      }),
    ),
  );
  assert.equal(response.status, 413);
  assert.equal(storedBody(redis, "C-1113"), body);
  assert.equal(redis.hsets(), writes);
});

test("GET lists signatory-only card ids, and POST write stays the same shape", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const letter = noHookLetter(company("C-clean"));
  assert.ok(letter);
  const oldLink = unsubscribeUrl("C-old");
  const bothLink = unsubscribeUrl("C-both");
  assert.ok(oldLink && bothLink);
  const signatory = `${letter.body}\n\nChristopher Mair\n+1 (403) 823 0506\nunearthself.xyz`;
  const oldBody = `${letter.body}\n\n${unsubscribeBlock(oldLink)}`;
  const bothBody = `${letter.body}\n\n${unsubscribeBlock(bothLink)}`;
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-clean": JSON.stringify({ cardId: "C-clean", touches: 0, events: [], drafts: { "1": { subject: "A short note", body: letter.body } } }),
    "C-sign": JSON.stringify({ cardId: "C-sign", touches: 0, events: [], drafts: { "1": { subject: "A short note", body: signatory } } }),
    "C-old": JSON.stringify({ cardId: "C-old", touches: 0, events: [], drafts: { "1": { subject: "A short note", body: oldBody } } }),
    "C-both": JSON.stringify({
      cardId: "C-both",
      touches: 0,
      events: [],
      drafts: { "1": { subject: "A short note", body: bothBody, editedBody: signatory } },
    }),
  });
  const cookie = await staffCookie();
  const got = await withStaff(cookie, () =>
    handleFooterScanRequest(new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", { headers: { cookie: `us_desk=${cookie}` } })),
  );
  assert.equal(got.status, 200);
  const dry = (await got.json()) as {
    mode: string;
    wrote: boolean;
    signatoryOnly?: { count: number; cardIds: string[] };
    matches: Array<{ cardId: string }>;
  };
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.wrote, false);
  assert.deepEqual(dry.signatoryOnly, { count: 2, cardIds: ["C-both", "C-sign"] });
  assert.equal(JSON.stringify(dry.signatoryOnly).includes("Christopher"), false);
  assert.equal(JSON.stringify(dry.signatoryOnly).includes("823"), false);
  assert.equal(dry.matches.some((item) => item.cardId === "C-old"), true);
  assert.equal(dry.matches.some((item) => item.cardId === "C-sign"), false);
  assert.equal(storedBody(redis, "C-sign"), signatory);
  assert.equal(storedBody(redis, "C-old"), oldBody);

  const posted = await withStaff(cookie, () =>
    handleFooterScanRequest(
      new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", {
        method: "POST",
        headers: { cookie: `us_desk=${cookie}`, "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      }),
    ),
  );
  assert.equal(posted.status, 200);
  const raw = await posted.text();
  assert.equal(raw.includes("signatoryOnly"), false);
  const report = JSON.parse(raw) as { mode: string; wrote: boolean; applied: number; matches: unknown[]; skippedChanged: number };
  assert.deepEqual(Object.keys(report), ["mode", "wrote", "matches", "applied", "skippedChanged"]);
  assert.equal(report.mode, "write");
  assert.equal(report.wrote, true);
  assert.equal(report.applied, 2);
  assert.equal(storedBody(redis, "C-sign"), signatory);
  assert.equal(storedBody(redis, "C-old"), letter.body);
  const both = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-both"] ?? "{}") as {
    drafts?: { "1"?: { body?: string; editedBody?: string } };
  };
  assert.equal(both.drafts?.["1"]?.body, letter.body);
  assert.equal(both.drafts?.["1"]?.editedBody, signatory);

  const empty = await withStaff(cookie, () =>
    handleFooterScanRequest(
      new Request("https://www.unearthself.xyz/api/hunter/staff/footer-scan", { method: "POST", headers: { cookie: `us_desk=${cookie}` } }),
    ),
  );
  const emptyText = await empty.text();
  assert.equal(emptyText.includes("signatoryOnly"), false);
  const emptyReport = JSON.parse(emptyText) as { mode: string };
  assert.equal(emptyReport.mode, "dry-run");
  assert.deepEqual(Object.keys(JSON.parse(emptyText)), ["mode", "wrote", "matches", "applied", "skippedChanged"]);
});
