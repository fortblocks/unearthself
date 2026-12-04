import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { SignJWT } from "jose";
import { saveLeadConsentRecord } from "./lead-consent-desk-server.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import {
  LEADS_KEY,
  emptyBook,
  saveBook,
  saveLeadsCompanyBook,
  useNoRedisForTests,
  useRedisClientForTests,
  type LeadsBook,
  type LeadsRedis,
} from "./leads-book.ts";
import { redisLockStore } from "./redis-fake.ts";
import { STAFF_EMAIL } from "./staff.ts";

const SECRET = "s".repeat(32);
const COOKIE = "us_desk";

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  let writes = 0;
  return {
    writes: () => writes,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return (values.get(key) as T) ?? null;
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

function card(id: string, extra: Partial<Company> = {}): Company {
  return {
    id,
    org: extra.org ?? "Northwind",
    domain: extra.domain ?? `${id}.example`,
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example",
    why: "",
    buyerName: "Ada Lovelace",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
    emailSource: "Apollo",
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
    ...extra,
  };
}

function book(companies: Company[]): LeadsBook {
  return { ...emptyBook(), companies };
}

function dayAfter(iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 1)).toISOString().slice(0, 10);
}

function canadaBody(extra: Record<string, unknown> = {}) {
  return {
    country: "United States",
    emailSource: " Apollo ",
    checkedOn: edmontonToday(),
    noUnsolicitedStatement: "yes",
    roleFit: "People   Lead books team offsites.",
    recordedAt: "1999-01-01T00:00:00.000Z",
    writer: "archer",
    history: [{ country: "United States", state: "Texas" }],
    ...extra,
  };
}

type DeskEvent = { request: Request; requestUrl: URL };

async function asDesk<T>(cookie: string | undefined, run: () => Promise<T>): Promise<T> {
  await import("@tanstack/react-start/server");
  const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<DeskEvent> | undefined })[
    Symbol.for("tanstack-start:event-storage")
  ];
  assert.ok(storage);
  const headers = new Headers();
  if (cookie) headers.set("cookie", `${COOKIE}=${cookie}`);
  const request = new Request("https://www.unearthself.xyz/admin/leads", { method: "POST", headers });
  return storage.run({ request, requestUrl: new URL(request.url) }, run);
}

async function staffCookie() {
  return new SignJWT({ email: STAFF_EMAIL, role: "staff" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

function storedConsent(saved: LeadsBook | null, id: string) {
  return saved?.companies.find((company) => company.id === id)?.consent;
}

describe("SOW D10 consent save", { concurrency: 1 }, () => {
  let previousSecret: string | undefined;

  beforeEach(() => {
    previousSecret = process.env.STAFF_SESSION_SECRET;
    process.env.STAFF_SESSION_SECRET = SECRET;
    useNoRedisForTests(false);
  });

  afterEach(() => {
    useRedisClientForTests(null);
    useNoRedisForTests(false);
    if (previousSecret == null) delete process.env.STAFF_SESSION_SECRET;
    else process.env.STAFF_SESSION_SECRET = previousSecret;
  });

  test("a valid Canada save stores the server record and the merged book", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const other = card("other", { org: "Other", domain: "other.example" });
    await redis.set(LEADS_KEY, book([card("ada"), other]));
    const before = Date.now();
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    const after = Date.now();
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const stored = await redis.get<LeadsBook>(LEADS_KEY);
    assert.deepEqual(result.book, stored);
    const consent = storedConsent(stored, "ada");
    assert.equal(consent?.country, "Canada");
    if (consent?.country !== "Canada") return;
    assert.equal(consent.emailSource, "Apollo");
    assert.equal(consent.checkedOn, edmontonToday());
    assert.equal(consent.noUnsolicitedStatement, "yes");
    assert.equal(consent.roleFit, "People Lead books team offsites.");
    assert.equal(consent.writer, STAFF_EMAIL);
    assert.equal(consent.history, undefined);
    assert.notEqual(consent.recordedAt, "1999-01-01T00:00:00.000Z");
    const recorded = Date.parse(consent.recordedAt ?? "");
    assert.equal(Number.isNaN(recorded), false);
    assert.ok(recorded >= before && recorded <= after);
    assert.equal(stored?.companies.some((company) => company.id === "other"), true);
    assert.equal(storedConsent(stored, "other"), undefined);
  });

  test("a valid United States save turns the postal code TX into Texas", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(
      LEADS_KEY,
      book([card("tex", { place: "Austin, Texas, United States", city: "Elsewhere", domain: "tex.example" })]),
    );
    const before = Date.now();
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({
        cardId: "tex",
        consent: { country: "Canada", state: "TX", recordedAt: "1999-01-01T00:00:00.000Z" },
      }),
    );
    const after = Date.now();
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const consent = storedConsent(result.book, "tex");
    assert.deepEqual(
      consent && consent.country === "United States"
        ? { country: consent.country, state: consent.state, writer: consent.writer }
        : consent,
      { country: "United States", state: "Texas", writer: STAFF_EMAIL },
    );
    if (consent?.country !== "United States") return;
    const recorded = Date.parse(consent.recordedAt ?? "");
    assert.ok(recorded >= before && recorded <= after);
    assert.equal(consent.history, undefined);
    assert.deepEqual(result.book, await redis.get(LEADS_KEY));
  });

  test("each invalid field is returned and nothing is saved", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    await redis.set(
      LEADS_KEY,
      book([
        card("ada"),
        card("tex", { place: "Austin, Texas, United States", city: "Elsewhere" }),
        card("blank", { place: "", city: "Elsewhere" }),
        card("berlin", { place: "Berlin, Germany", city: "Elsewhere" }),
      ]),
    );
    const seeded = redis.writes();
    const before = await redis.get(LEADS_KEY);
    const cases: Array<{ name: string; cardId: string; consent: unknown; field: string }> = [
      { name: "emailSource", cardId: "ada", consent: canadaBody({ emailSource: "http://northwind.example/team" }), field: "emailSource" },
      { name: "checkedOn", cardId: "ada", consent: canadaBody({ checkedOn: "2026-11-31" }), field: "checkedOn" },
      { name: "checkedOn after today", cardId: "ada", consent: canadaBody({ checkedOn: dayAfter(today) }), field: "checkedOn" },
      { name: "noUnsolicitedStatement", cardId: "ada", consent: canadaBody({ noUnsolicitedStatement: "maybe" }), field: "noUnsolicitedStatement" },
      { name: "roleFit", cardId: "ada", consent: canadaBody({ roleFit: "No" }), field: "roleFit" },
      { name: "state", cardId: "tex", consent: { country: "United States", state: "ZZ" }, field: "state" },
      { name: "consent", cardId: "ada", consent: null, field: "consent" },
      { name: "extra", cardId: "ada", consent: canadaBody({ note: "no" }), field: "note" },
      { name: "unknown country", cardId: "blank", consent: canadaBody(), field: "country" },
      { name: "outside country", cardId: "berlin", consent: canadaBody(), field: "country" },
    ];
    const cookie = await staffCookie();
    for (const item of cases) {
      const result = await asDesk(cookie, () => saveLeadConsentRecord({ cardId: item.cardId, consent: item.consent }));
      assert.deepEqual(result, { ok: false, field: item.field }, item.name);
    }
    assert.equal(redis.writes(), seeded);
    assert.deepEqual(await redis.get(LEADS_KEY), before);
  });

  test("an unknown card is refused and nothing is saved", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    const seeded = redis.writes();
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "missing", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, error: "Unknown card." });
    assert.equal(redis.writes(), seeded);
  });

  test("an unauthenticated save is refused and nothing is saved", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    const before = await redis.get(LEADS_KEY);
    const seeded = redis.writes();
    const missing = await asDesk(undefined, () => saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }));
    assert.deepEqual(missing, { ok: false, error: "Unauthorized" });
    const wrong = await asDesk("not-a-staff-session", () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.deepEqual(wrong, { ok: false, error: "Unauthorized" });
    assert.equal(redis.writes(), seeded);
    assert.deepEqual(await redis.get(LEADS_KEY), before);
  });

  test("browser storage is refused and nothing is written", async () => {
    useRedisClientForTests(null);
    useNoRedisForTests(true);
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, error: "Redis is not configured. The consent record was not saved." });
  });

  test("a later stale-tab save and an Archer book save keep the staff record", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada", { buyerTitle: "Director" })]));
    const saved = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    const staff = storedConsent(saved.book, "ada");
    assert.ok(staff?.recordedAt);

    const stale = await saveLeadsCompanyBook(card("ada", { buyerTitle: "Chief People Officer" }));
    const afterTab = stale.companies.find((company) => company.id === "ada");
    assert.equal(afterTab?.buyerTitle, "Chief People Officer");
    assert.deepEqual(afterTab?.consent, staff);

    await saveBook(
      book([
        card("ada", { buyerTitle: "Director" }),
        card("filed", { domain: "filed.example" }),
      ]),
    );
    const stored = await redis.get<LeadsBook>(LEADS_KEY);
    const afterArcher = stored?.companies.find((company) => company.id === "ada");
    assert.deepEqual(afterArcher?.consent, staff);
    assert.equal(stored?.companies.some((company) => company.id === "filed"), true);
    assert.equal(afterArcher?.consent?.recordedAt, staff?.recordedAt);
    assert.equal(afterArcher?.consent?.writer, STAFF_EMAIL);
  });

  test("a later staff save appends the previous record and keeps a new recordedAt", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    const cookie = await staffCookie();
    const first = await asDesk(cookie, () => saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }));
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const firstConsent = storedConsent(first.book, "ada");
    assert.equal(firstConsent?.history, undefined);
    const second = await asDesk(cookie, () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({
          roleFit: "People Lead books the leadership offsite.",
          history: [{ country: "United States", state: "Ohio" }],
          recordedAt: "2001-01-01T00:00:00.000Z",
        }),
      }),
    );
    assert.equal(second.ok, true);
    if (!second.ok) return;
    const consent = storedConsent(second.book, "ada");
    if (consent?.country !== "Canada") {
      assert.fail("stored consent is not Canadian");
      return;
    }
    assert.equal(consent.roleFit, "People Lead books the leadership offsite.");
    assert.notEqual(consent.recordedAt, firstConsent?.recordedAt);
    assert.notEqual(consent.recordedAt, "2001-01-01T00:00:00.000Z");
    assert.equal(consent.history?.length, 1);
    const prior = consent.history?.[0];
    assert.equal(prior && "history" in prior, false);
    assert.equal(prior?.roleFit, "People Lead books team offsites.");
    assert.equal(prior?.recordedAt, firstConsent?.recordedAt);
    assert.equal(prior?.writer, STAFF_EMAIL);
    assert.equal(prior?.country, "Canada");

    const third = await asDesk(cookie, () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({ roleFit: "People Lead still books the offsite." }),
      }),
    );
    assert.equal(third.ok, true);
    if (!third.ok) return;
    const latest = storedConsent(third.book, "ada");
    assert.equal(latest?.history?.length, 2);
    assert.equal(latest?.history?.[0]?.recordedAt, firstConsent?.recordedAt);
    assert.equal(latest?.history?.[1]?.roleFit, "People Lead books the leadership offsite.");
    assert.equal(latest?.history?.[1]?.recordedAt, consent.recordedAt);
  });

  test("the desk function checks the staff session and saves through the lead book", () => {
    const api = readFileSync(new URL("./leads-api.ts", import.meta.url), "utf8");
    const server = readFileSync(new URL("./lead-consent-desk-server.ts", import.meta.url), "utf8");
    assert.match(api, /export const saveLeadConsent = createServerFn\(\{ method: "POST" \}\)/);
    assert.match(api, /saveLeadConsentRecord/);
    assert.match(server, /await requireStaffSession\(\)/);
    assert.match(server, /readConsentWrite/);
    assert.match(server, /saveBook/);
    assert.equal(server.includes("sendDeskOutreach"), false);
    assert.equal(server.includes("OUTREACH_SEND_ENABLED"), false);
  });
});
