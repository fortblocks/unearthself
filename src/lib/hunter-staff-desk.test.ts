import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { SignJWT } from "jose";
import {
  deriveUnsubscribeKey,
  readUnsubscribeCardId,
} from "./hunter-outreach.ts";
import {
  DESK_STAFF_TEST_EMAIL,
  createDeskStaffTestCard,
} from "./hunter-staff-test.ts";
import { runStaffTestCardOnDesk } from "./hunter-staff-desk-server.ts";
import { type Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";
import {
  LEADS_KEY,
  emptyBook,
  useRedisClientForTests,
  type LeadsRedis,
} from "./leads-book.ts";
import { clientBundleHits } from "./client-bundle-guard.ts";
import { STAFF_EMAIL } from "./staff.ts";
import { isTestCard } from "./test-card.ts";

const WRITE = "w".repeat(32);
const SECRET = "s".repeat(32);
const COOKIE = "us_desk";

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  let writes = 0;
  const redis = {
    writes: () => writes,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, opts);
      writes += 1;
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

type DeskEvent = { request: Request; requestUrl: URL };

async function asDesk<T>(
  cookie: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  await import("@tanstack/react-start/server");
  const storage = (
    globalThis as { [key: symbol]: AsyncLocalStorage<DeskEvent> | undefined }
  )[Symbol.for("tanstack-start:event-storage")];
  assert.ok(storage);
  const headers = new Headers();
  if (cookie) headers.set("cookie", `${COOKIE}=${cookie}`);
  const request = new Request("https://www.unearthself.xyz/admin/bots", {
    method: "POST",
    headers,
  });
  return storage.run({ request, requestUrl: new URL(request.url) }, run);
}

async function staffCookie() {
  return new SignJWT({ email: STAFF_EMAIL, role: "staff" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

function realCard(): Company {
  return {
    id: "real-card",
    org: "Northwind Example",
    domain: "real.example.com",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://example.com/about",
    why: "A real card that stays on the book.",
    whySources: [{ url: "https://example.com/about", label: "About" }],
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@example.com",
    emailSource: "https://example.com/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: "unreviewed",
    hunterScore: 70,
    enrichment: "enriched",
    contactSource: "Public page",
    place: "Calgary, Alberta, Canada",
  };
}

describe("staff desk test card", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};
  let logs: string[] = [];
  let info: typeof console.info;
  let fetchImpl: typeof fetch;

  beforeEach(() => {
    previous.HUNTER_WRITE_TOKEN = process.env.HUNTER_WRITE_TOKEN;
    previous.STAFF_SESSION_SECRET = process.env.STAFF_SESSION_SECRET;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    process.env.STAFF_SESSION_SECRET = SECRET;
    logs = [];
    info = console.info;
    console.info = (line?: unknown) => {
      logs.push(String(line ?? ""));
    };
    fetchImpl = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("the desk action called fetch");
    };
  });

  afterEach(() => {
    console.info = info;
    globalThis.fetch = fetchImpl;
    useRedisClientForTests(null);
    if (previous.HUNTER_WRITE_TOKEN == null)
      delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous.HUNTER_WRITE_TOKEN;
    if (previous.STAFF_SESSION_SECRET == null)
      delete process.env.STAFF_SESSION_SECRET;
    else process.env.STAFF_SESSION_SECRET = previous.STAFF_SESSION_SECRET;
  });

  test("the action creates the card once and a second call returns the same card", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [realCard()] });
    const writesAfterSeed = redis.writes();
    const cookie = await staffCookie();

    const first = await asDesk(cookie, () => runStaffTestCardOnDesk());
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.deepEqual(Object.keys(first).sort(), ["id", "ok", "unsubscribeUrl"]);
    assert.match(
      first.unsubscribeUrl,
      /^https:\/\/www\.unearthself\.xyz\/u\/.+/,
    );
    const token = first.unsubscribeUrl.slice(
      "https://www.unearthself.xyz/u/".length,
    );
    assert.equal(readUnsubscribeCardId(token), first.id);

    const key = deriveUnsubscribeKey(WRITE);
    assert.ok(key);
    const bodyText = JSON.stringify(first);
    for (const secret of [
      WRITE,
      SECRET,
      key.toString("hex"),
      key.toString("base64"),
      key.toString("base64url"),
    ]) {
      assert.equal(bodyText.includes(secret), false);
      assert.equal(logs.join("\n").includes(secret), false);
    }
    assert.equal(bodyText.includes("HUNTER_WRITE_TOKEN"), false);

    const created = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const tests = (created?.companies ?? []).filter((company) =>
      isTestCard(company),
    );
    assert.equal(tests.length, 1);
    assert.equal(tests[0]?.id, first.id);
    assert.equal(tests[0]?.email, DESK_STAFF_TEST_EMAIL);
    assert.equal(
      created?.companies.some((company) => company.id === "real-card"),
      true,
    );
    const writesAfterCreate = redis.writes();
    // One set takes the lock and one set writes the book. Release is a compare-and-delete.
    assert.equal(writesAfterCreate, writesAfterSeed + 2);

    const second = await asDesk(cookie, () => runStaffTestCardOnDesk());
    assert.deepEqual(second, first);
    assert.equal(redis.writes(), writesAfterCreate);
    const again = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(
      (again?.companies ?? []).filter((company) => isTestCard(company)).length,
      1,
    );
  });

  test("the action is refused without staff sign-in", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [realCard()] });
    const before = await redis.get(LEADS_KEY);
    const writes = redis.writes();

    const missing = await asDesk(undefined, () => runStaffTestCardOnDesk());
    assert.deepEqual(missing, { ok: false, error: "Unauthorized" });
    const wrong = await asDesk("not-a-staff-session", () =>
      runStaffTestCardOnDesk(),
    );
    assert.deepEqual(wrong, { ok: false, error: "Unauthorized" });
    delete process.env.STAFF_SESSION_SECRET;
    const unsigned = await asDesk(await staffCookie(), () =>
      runStaffTestCardOnDesk(),
    );
    assert.deepEqual(unsigned, { ok: false, error: "Unauthorized" });

    assert.deepEqual(await redis.get(LEADS_KEY), before);
    assert.equal(redis.writes(), writes);
    assert.equal(JSON.stringify(missing).includes(WRITE), false);
    assert.equal(JSON.stringify(missing).includes("stack"), false);
    assert.equal(logs.join("\n").includes(WRITE), false);
  });

  test("a storage failure is a plain error with no stack and no secret", async () => {
    const redis = memoryRedis();
    redis.get = async () => {
      throw new Error(`redis failed\n${WRITE}\n    at secret`);
    };
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const result = await asDesk(await staffCookie(), () =>
      runStaffTestCardOnDesk(),
    );
    assert.deepEqual(result, {
      ok: false,
      error: "Could not create the staff test card.",
    });
    const text = JSON.stringify(result);
    assert.equal(text.includes(WRITE), false);
    assert.equal(text.includes("stack"), false);
    assert.equal(text.includes("redis failed"), false);
  });

  test("the direct desk helper is also refused without a staff session", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const result = await asDesk(undefined, () => createDeskStaffTestCard());
    assert.deepEqual(result, { ok: false, error: "Unauthorized" });
    assert.equal(await redis.get(LEADS_KEY), null);
  });

  test("the desk client and the action response carry no write token", () => {
    const desk = readFileSync(
      new URL("../routes/admin.bots.tsx", import.meta.url),
      "utf8",
    );
    const action = readFileSync(
      new URL("./hunter-staff-desk.ts", import.meta.url),
      "utf8",
    );
    const api = readFileSync(
      new URL("./leads-hunter-api.ts", import.meta.url),
      "utf8",
    );
    assert.match(desk, /Create staff test card/);
    assert.match(desk, /createStaffTestCardOnDesk\(\)/);
    assert.doesNotMatch(desk, /createStaffTestCardOnDesk\(\s*\{/);
    assert.equal(desk.includes("HUNTER_WRITE_TOKEN"), false);
    assert.equal(desk.includes("chris@unearthself.xyz"), false);
    assert.equal(desk.includes("/api/hunter/staff/test-card"), false);
    assert.equal(desk.includes("Bearer"), false);
    assert.match(action, /await import\("\.\/hunter-staff-desk-server\.ts"\)/);
    assert.equal(action.includes("hunter-staff-test"), false);
    assert.equal(action.includes("HUNTER_WRITE_TOKEN"), false);
    assert.equal(action.includes("/api/hunter/staff/test-card"), false);
    assert.equal(action.includes("fetch("), false);
    const runner = readFileSync(
      new URL("./hunter-staff-desk-server.ts", import.meta.url),
      "utf8",
    );
    assert.match(runner, /await requireStaffSession\(\)/);
    assert.match(runner, /createDeskStaffTestCard/);
    assert.equal(runner.includes("HUNTER_WRITE_TOKEN"), false);
    assert.equal(runner.includes("/api/hunter/staff/test-card"), false);
    assert.equal(runner.includes("fetch("), false);
    assert.match(api, /export \{ createStaffTestCardOnDesk \}/);
    const card = readFileSync(
      new URL("./hunter-staff-test.ts", import.meta.url),
      "utf8",
    );
    assert.match(
      card,
      /export const DESK_STAFF_TEST_EMAIL = "chris@unearthself\.xyz"/,
    );
    assert.match(
      card,
      /export async function createStaffTestCard\(email: string\)/,
    );
    assert.match(card, /const result = await createStaffTestCard\(email\)/);
  });

  test("the client bundle guard flags Buffer, node builtins, and secret env names", () => {
    const hits = clientBundleHits([
      {
        path: "leak.js",
        text: 'h(),Buffer.from("unearth:google:gmail:grant:v1"); import "node:crypto"; ({}.HUNTER_WRITE_TOKEN)',
      },
      {
        path: "safe.js",
        text: 'typeof Buffer !== "undefined" ? Buffer.from(bytes) : btoa(bytes); const buf = node.Buffer; new ArrayBuffer(8)',
      },
      { path: "readme.txt", text: 'Buffer.from("not a script") and HUNTER_WRITE_TOKEN' },
    ]);
    assert.deepEqual(
      hits.map((hit) => `${hit.kind}:${hit.detail}`).sort(),
      ['buffer:h(),Buffer.from("unearth:google:gmail:grant:v1"); im', "node:\"node:crypto\"", "secret:HUNTER_WRITE_TOKEN"].sort(),
    );
  });

  test(
    "the built client bundle does not contain the write token",
    { timeout: 120_000 },
    async () => {
      const sentinel =
        "staff-desk-bundle-sentinel-token-value-0123456789abcdef";
      const root = fileURLToPath(new URL("../..", import.meta.url));
      const routeTree = join(root, "src/routeTree.gen.ts");
      const routeTreeBefore = readFileSync(routeTree);
      try {
        await promisify(execFile)("npm", ["run", "build"], {
          cwd: root,
          env: { ...process.env, HUNTER_WRITE_TOKEN: sentinel },
          timeout: 110_000,
        });
        const client = join(root, ".vercel/output/static");
        const files: string[] = [];
        const walk = (dir: string) => {
          for (const name of readdirSync(dir)) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) walk(path);
            else files.push(path);
          }
        };
        walk(client);
        const desk = files.filter((path) => path.includes("/assets/admin.bots-"));
        assert.equal(desk.length, 1);
        const deskText = readFileSync(desk[0] ?? "", "utf8");
        assert.match(deskText, /Create staff test card/);
        assert.equal(deskText.includes(sentinel), false);
        assert.equal(deskText.includes("HUNTER_WRITE_TOKEN"), false);
        assert.equal(deskText.includes("chris@unearthself.xyz"), false);
        assert.equal(deskText.includes("/api/hunter/staff/test-card"), false);
        const texts: Array<{ path: string; text: string }> = [];
        for (const path of files) {
          const text = readFileSync(path, "utf8");
          assert.equal(text.includes(sentinel), false, path);
          texts.push({ path, text });
        }
        const leaks = clientBundleHits(texts).map((hit) => `${hit.kind} ${hit.file} ${hit.detail}`);
        assert.deepEqual(leaks, []);
        const server = await import(
          pathToFileURL(join(root, ".vercel/output/functions/__server.func/index.mjs")).href
        );
        for (const [path, status, location] of [
          ["/", 200, null],
          ["/login", 200, null],
          ["/admin/bots", 307, "/login"],
          ["/admin/leads", 307, "/login"],
        ] as const) {
          const response = await server.default.fetch(
            new Request(`https://preview.local${path}`, { redirect: "manual" }),
          );
          const body = await response.text();
          assert.equal(response.status, status, path);
          assert.equal(response.headers.get("location"), location, path);
          assert.equal(body.includes("Buffer is not defined"), false, path);
        }
      } finally {
        writeFileSync(routeTree, routeTreeBefore);
      }
    },
  );
});
