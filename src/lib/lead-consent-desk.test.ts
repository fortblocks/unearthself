import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { SignJWT } from "jose";
import { saveLeadConsentRecord } from "./lead-consent-desk-server.ts";
import { readConsentWrite } from "./lead-consent.ts";
import fengari, { type LuaState } from "fengari";
import {
  CONSENT_FENCE_SCRIPT,
  CONSENT_NOT_SAVED,
  CONSENT_STAFF_RECORD,
  useBeforeConsentCommitForTests,
  useConsentClockForTests,
  useConsentReleaseForTests,
  writeStampedCardConsent,
} from "./lead-consent-write.ts";
import { edmontonToday, type Company, type LeadConsent } from "./lead-score.ts";
import {
  LEADS_KEY,
  LEADS_LOCK_KEY,
  emptyBook,
  saveBook,
  saveLeadsCompanyBook,
  useBookLockAttemptsForTests,
  useNoRedisForTests,
  useRedisClientForTests,
  type LeadsBook,
  type LeadsRedis,
} from "./leads-book.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";
import { STAFF_EMAIL } from "./staff.ts";

const SECRET = "s".repeat(32);
const COOKIE = "us_desk";

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  let writes = 0;
  let bookReads = 0;
  let tamper: ((book: LeadsBook) => LeadsBook) | null = null;
  return {
    writes: () => writes,
    tamperReadBack(fn: (book: LeadsBook) => LeadsBook) {
      bookReads = 0;
      tamper = fn;
    },
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      if (key === LEADS_KEY && tamper) {
        bookReads += 1;
        if (bookReads > 1) return tamper(values.get(key) as LeadsBook) as T;
      }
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
    async eval(script: string, keys: string[] = [], args: string[] = []) {
      return evalBookScript(script, keys, args, lock);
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
    useConsentClockForTests(null);
    useBeforeConsentCommitForTests(null);
    useConsentReleaseForTests(null);
    useBookLockAttemptsForTests(null);
    if (previousSecret == null) delete process.env.STAFF_SESSION_SECRET;
    else process.env.STAFF_SESSION_SECRET = previousSecret;
  });

  test("a valid Canada save stores the server record and the merged book", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const other = card("other", { org: "Other", domain: "other.example" });
    await redis.set(LEADS_KEY, book([card("ada"), other]));
    useConsentClockForTests(() => "2026-12-03T12:00:00.000Z");
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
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
    assert.equal(consent.recordedAt, "2026-12-03T12:00:00.000Z");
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
    useConsentClockForTests(() => "2026-12-03T12:00:01.000Z");
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({
        cardId: "tex",
        consent: { country: "Canada", state: "TX", writer: "archer", history: [] },
      }),
    );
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
    assert.equal(consent.recordedAt, "2026-12-03T12:00:01.000Z");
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
    assert.deepEqual(await redis.get(LEADS_KEY), before);
  });

  test("an unknown card is refused and nothing is saved", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    const before = await redis.get(LEADS_KEY);
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "missing", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, error: "Unknown card." });
    assert.deepEqual(await redis.get(LEADS_KEY), before);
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
    const times = ["2026-12-03T18:00:00.000Z", "2026-12-03T18:00:01.000Z", "2026-12-03T18:00:02.000Z"];
    let tick = 0;
    useConsentClockForTests(() => times[tick++] ?? "2026-12-03T18:00:09.000Z");
    const cookie = await staffCookie();
    const first = await asDesk(cookie, () => saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }));
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const firstConsent = storedConsent(first.book, "ada");
    assert.equal(firstConsent?.recordedAt, times[0]);
    assert.equal(firstConsent?.history, undefined);
    const second = await asDesk(cookie, () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({
          roleFit: "People Lead books the leadership offsite.",
          history: [{ country: "United States", state: "Ohio" }],
          recordedAt: firstConsent?.recordedAt,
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
    assert.equal(consent.recordedAt, times[1]);
    assert.notEqual(consent.recordedAt, firstConsent?.recordedAt);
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
        consent: canadaBody({
          roleFit: "People Lead still books the offsite.",
          recordedAt: consent.recordedAt,
        }),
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
    const admin = readFileSync(new URL("../routes/admin.tsx", import.meta.url), "utf8");
    const leads = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.match(admin, /getStaffSession/);
    assert.match(admin, /redirect\(\{ to: "\/login" \}\)/);
    assert.match(leads, /createFileRoute\("\/admin\/leads"\)/);
    assert.match(server, /readConsentWrite/);
    assert.match(server, /writeStampedCardConsent/);
    assert.equal(server.includes("saveBook("), false);
    assert.equal(server.includes("sendDeskOutreach"), false);
    assert.equal(server.includes("OUTREACH_SEND_ENABLED"), false);
    const writer = readFileSync(new URL("./lead-consent-write.ts", import.meta.url), "utf8");
    assert.match(writer, /History is append-only and unbounded/);
    assert.equal(writer.includes(".slice("), false);
  });

  test("three concurrent saves of one card keep one record and refuse the others", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const prior: LeadConsent = {
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T00:00:00.000Z",
      writer: "archer",
      history: [{ country: "United States", state: "Texas", recordedAt: "2026-11-01T00:00:00.000Z", writer: "archer" }],
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: prior, buyerTitle: "Director" })]));
    const times = ["2026-12-03T19:00:00.000Z", "2026-12-03T19:00:01.000Z"];
    let tick = 0;
    useConsentClockForTests(() => times[tick++] ?? "2026-12-03T19:00:09.000Z");
    let waits = 0;
    useBeforeConsentCommitForTests(async () => {
      waits += 1;
      if (waits === 1) await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const cookie = await staffCookie();
    const [left, right, third] = await Promise.all([
      asDesk(cookie, () =>
        saveLeadConsentRecord({
          cardId: "ada",
          consent: canadaBody({ roleFit: "People Lead books the Calgary offsite.", recordedAt: prior.recordedAt }),
        }),
      ),
      asDesk(cookie, () =>
        saveLeadConsentRecord({
          cardId: "ada",
          consent: canadaBody({ roleFit: "People Lead books the Edmonton offsite.", recordedAt: prior.recordedAt }),
        }),
      ),
      asDesk(cookie, () =>
        saveLeadConsentRecord({
          cardId: "ada",
          consent: canadaBody({ roleFit: "People Lead books the Red Deer offsite.", recordedAt: prior.recordedAt }),
        }),
      ),
    ]);
    const results = [left, right, third];
    assert.equal(results.filter((item) => item.ok).length, 1);
    assert.equal(results.filter((item) => !item.ok && "reason" in item && item.reason === "changed, reload").length, 2);
    const stored = await redis.get<LeadsBook>(LEADS_KEY);
    const consent = storedConsent(stored, "ada");
    const fits = [
      "People Lead books the Calgary offsite.",
      "People Lead books the Edmonton offsite.",
      "People Lead books the Red Deer offsite.",
    ];
    const winner = consent?.country === "Canada" ? (consent.roleFit ?? "") : "";
    assert.equal(fits.includes(winner), true);
    assert.equal(consent?.recordedAt, times[0]);
    assert.equal(consent?.history?.length, 2);
    assert.equal(consent?.history?.[0]?.state, "Texas");
    assert.equal(consent?.history?.[0]?.recordedAt, "2026-11-01T00:00:00.000Z");
    assert.equal(consent?.history?.[1]?.roleFit, "People Lead books team offsites.");
    assert.equal(consent?.history?.[1]?.recordedAt, prior.recordedAt);
    assert.equal(stored?.companies.find((company) => company.id === "ada")?.buyerTitle, "Director");
  });

  test("concurrent saves of different cards both keep their consent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(
      LEADS_KEY,
      book([
        card("ada", { buyerTitle: "Director", why: "Ada stays." }),
        card("tex", { place: "Austin, Texas, United States", city: "Elsewhere", buyerTitle: "Chief People Officer" }),
        card("other", { why: "Leave this card alone." }),
      ]),
    );
    let waits = 0;
    useBeforeConsentCommitForTests(async () => {
      waits += 1;
      if (waits === 1) await new Promise((resolve) => setTimeout(resolve, 40));
    });
    const cookie = await staffCookie();
    const [canada, texas] = await Promise.all([
      asDesk(cookie, () => saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() })),
      asDesk(cookie, () =>
        saveLeadConsentRecord({
          cardId: "tex",
          consent: { country: "Canada", state: "TX" },
        }),
      ),
    ]);
    assert.equal(canada.ok, true);
    assert.equal(texas.ok, true);
    const stored = await redis.get<LeadsBook>(LEADS_KEY);
    const ada = stored?.companies.find((company) => company.id === "ada");
    const tex = stored?.companies.find((company) => company.id === "tex");
    const other = stored?.companies.find((company) => company.id === "other");
    assert.equal(ada?.consent?.country, "Canada");
    assert.equal(ada?.consent?.country === "Canada" ? ada.consent.roleFit : "", "People Lead books team offsites.");
    assert.equal(ada?.buyerTitle, "Director");
    assert.equal(ada?.why, "Ada stays.");
    assert.equal(tex?.consent?.country, "United States");
    assert.equal(tex?.consent?.country === "United States" ? tex.consent.state : "", "Texas");
    assert.equal(tex?.buyerTitle, "Chief People Officer");
    assert.equal(other?.why, "Leave this card alone.");
    assert.equal(other?.consent, undefined);
  });

  test("a stale tab holding an older consent is refused and the stored record stays", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const current: LeadConsent = {
      country: "Canada",
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-03T12:00:00.000Z",
      writer: STAFF_EMAIL,
      history: [{ country: "United States", state: "Texas", recordedAt: "2026-12-01T00:00:00.000Z", writer: "archer" }],
    };
    await redis.set(LEADS_KEY, book([card("ada", { buyerTitle: "Director", consent: current })]));
    const before = await redis.get(LEADS_KEY);
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({
          roleFit: "People Lead books an older offsite.",
          recordedAt: "2026-12-01T00:00:00.000Z",
          history: [],
        }),
      }),
    );
    assert.deepEqual(result, { ok: false, reason: "changed, reload" });
    assert.deepEqual(await redis.get(LEADS_KEY), before);
    assert.equal(storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada")?.history?.length, 1);
  });

  test("a card removed before the write is read back is not reported as saved", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    let leadReads = 0;
    const read = redis.get.bind(redis);
    redis.get = async <T>(key: string) => {
      if (key === LEADS_KEY) {
        leadReads += 1;
        if (leadReads >= 2) {
          const current = await read<LeadsBook>(key);
          return { ...(current ?? book([])), companies: [] } as T;
        }
      }
      return read<T>(key);
    };
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, error: CONSENT_NOT_SAVED });
  });

  test("a held lock times out and the book is unchanged", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    useBookLockAttemptsForTests(1);
    await redis.set(LEADS_KEY, book([card("ada")]));
    await redis.set(LEADS_LOCK_KEY, "someone-else", { ex: 15 });
    const before = await redis.get(LEADS_KEY);
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, error: "Lead book is busy" });
    assert.deepEqual(await redis.get(LEADS_KEY), before);
  });

  test("a lock release failure after a saved record still returns ok", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    useConsentClockForTests(() => "2026-12-03T15:00:00.000Z");
    useConsentReleaseForTests(async () => {
      throw new Error("release failed");
    });
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const result = await asDesk(await staffCookie(), () =>
        saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      const consent = storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada");
      assert.equal(consent?.recordedAt, "2026-12-03T15:00:00.000Z");
      assert.notEqual(consent?.recordedAt, "2000-01-01T00:00:00.000Z");
      assert.equal(warnings.some((line) => line.includes("lock-release-failed")), true);
    } finally {
      console.warn = original;
    }
  });

  test("a same-millisecond stamp moves one millisecond past the stored record", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const storedAt = "2026-12-03T15:00:00.000Z";
    const prior: LeadConsent = {
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: storedAt,
      writer: STAFF_EMAIL,
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: prior })]));
    useConsentClockForTests(() => storedAt);
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({ roleFit: "People Lead books the next offsite.", recordedAt: storedAt }),
      }),
    );
    assert.equal(result.ok, true);
    const consent = storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada");
    assert.equal(consent?.recordedAt, "2026-12-03T15:00:00.001Z");
    assert.notEqual(consent?.recordedAt, storedAt);
  });

  test("read-back refuses a pending entry whose writer is not archer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const staff: LeadConsent = {
      country: "Canada",
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: STAFF_EMAIL,
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: staff })]));
    redis.tamperReadBack((stored) => ({
      ...stored,
      companies: stored.companies.map((company) =>
        company.id === "ada"
          ? {
              ...company,
              consentPendingReview: (company.consentPendingReview ?? []).map((entry, index, list) =>
                index === list.length - 1 ? { ...entry, writer: "desk" as "archer" } : entry,
              ),
            }
          : company,
      ),
    }));
    const result = await writeStampedCardConsent({
      cardId: "ada",
      writer: "archer",
      expectedRecordedAt: null,
      consentFor: (company) =>
        readConsentWrite(company, {
          country: "Canada",
          emailSource: "https://other.example/team",
          checkedOn: "2026-12-01",
          noUnsolicitedStatement: "no",
          roleFit: "People Lead books team offsites.",
        }),
      pendingReview: {
        sourceUrl: "https://other.example/team",
        quote: "The page says no unsolicited email.",
        checkedOn: "2026-12-01",
        narrows: true,
      },
      evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-01" },
    });
    assert.deepEqual(result, { ok: false, error: CONSENT_NOT_SAVED });
  });

  test("M5 a commit whose lock token was replaced does not write the book", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    useBeforeConsentCommitForTests(async () => {
      await redis.set(LEADS_LOCK_KEY, "stolen");
    });
    const before = await redis.get(LEADS_KEY);
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, error: "Lead book is busy" });
    assert.deepEqual(await redis.get(LEADS_KEY), before);
  });

  test("M8 Archer does not replace a staff consent record", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const staff: LeadConsent = {
      country: "Canada",
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: STAFF_EMAIL,
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: staff })]));
    const result = await writeStampedCardConsent({
      cardId: "ada",
      writer: "archer",
      expectedRecordedAt: null,
      consentFor: (company) =>
        readConsentWrite(company, {
          country: "Canada",
          emailSource: "https://other.example/team",
          checkedOn: "2026-12-01",
          noUnsolicitedStatement: "no",
          roleFit: "People Lead books team offsites.",
        }),
      pendingReview: {
        sourceUrl: "https://other.example/team",
        quote: "The page says no unsolicited email.",
        checkedOn: "2026-12-01",
        narrows: true,
      },
      evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-01" },
    });
    assert.equal(result.ok, false);
    if (result.ok || !("reason" in result)) return;
    assert.equal(result.reason, CONSENT_STAFF_RECORD);
    assert.deepEqual(storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada"), staff);
  });

  test("M3c a stamped card is refused when the desk sends no seen version", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const staff: LeadConsent = {
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: STAFF_EMAIL,
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: staff })]));
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({ cardId: "ada", consent: canadaBody() }),
    );
    assert.deepEqual(result, { ok: false, reason: "changed, reload" });
    assert.deepEqual(storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada"), staff);
  });

  test("M9 the stored stamp is the server clock, not the version the desk sent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const seen = "2026-12-02T15:00:00.000Z";
    const staff: LeadConsent = {
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: seen,
      writer: STAFF_EMAIL,
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: staff })]));
    useConsentClockForTests(() => "2026-12-05T18:00:00.000Z");
    const result = await asDesk(await staffCookie(), () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({ recordedAt: seen, roleFit: "People Lead books the next offsite." }),
      }),
    );
    assert.equal(result.ok, true);
    const consent = storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada");
    assert.equal(consent?.recordedAt, "2026-12-05T18:00:00.000Z");
    assert.notEqual(consent?.recordedAt, seen);
    assert.equal(consent?.writer, STAFF_EMAIL);
  });

  test("M1b and M1c history keeps every prior record and ignores a client history", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, book([card("ada")]));
    const cookie = await staffCookie();
    const first = await asDesk(cookie, () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({ roleFit: "First offsite.", history: [{ country: "Canada", roleFit: "forged history" }] }),
      }),
    );
    assert.equal(first.ok, true);
    const second = await asDesk(cookie, () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({
          roleFit: "Second offsite.",
          recordedAt: first.ok ? storedConsent(first.book, "ada")?.recordedAt : "",
          history: [{ country: "Canada", roleFit: "forged history" }],
        }),
      }),
    );
    assert.equal(second.ok, true);
    const third = await asDesk(cookie, () =>
      saveLeadConsentRecord({
        cardId: "ada",
        consent: canadaBody({
          roleFit: "Third offsite.",
          recordedAt: second.ok ? storedConsent(second.book, "ada")?.recordedAt : "",
        }),
      }),
    );
    assert.equal(third.ok, true);
    const consent = storedConsent(await redis.get<LeadsBook>(LEADS_KEY), "ada");
    assert.equal(consent?.history?.length, 2);
    assert.equal(consent?.history?.[0]?.roleFit, "First offsite.");
    assert.equal(consent?.history?.[1]?.roleFit, "Second offsite.");
    assert.equal(JSON.stringify(consent?.history).includes("forged history"), false);
  });

  test("M11 a later Archer finding appends a pending entry and the stamp stays monotonic when the clock moves back", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const staff: LeadConsent = {
      country: "Canada",
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: STAFF_EMAIL,
    };
    await redis.set(LEADS_KEY, book([card("ada", { consent: staff })]));
    const finding = {
      country: "Canada" as const,
      emailSource: "https://other.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "no" as const,
      roleFit: "People Lead books team offsites.",
    };
    useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
    const first = await writeStampedCardConsent({
      cardId: "ada",
      writer: "archer",
      expectedRecordedAt: null,
      consentFor: (company) => readConsentWrite(company, finding),
      pendingReview: {
        sourceUrl: "https://other.example/team",
        quote: "First source quote.",
        checkedOn: "2026-12-01",
        narrows: true,
      },
      evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-01" },
    });
    assert.equal(first.ok, false);
    useConsentClockForTests(() => "2026-12-04T17:00:00.000Z");
    const second = await writeStampedCardConsent({
      cardId: "ada",
      writer: "archer",
      expectedRecordedAt: null,
      consentFor: (company) => readConsentWrite(company, finding),
      pendingReview: {
        sourceUrl: "https://other.example/team",
        quote: "Second source quote.",
        checkedOn: "2026-12-01",
        narrows: true,
      },
      evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-01" },
    });
    assert.equal(second.ok, false);
    const saved = (await redis.get<LeadsBook>(LEADS_KEY))?.companies.find((company) => company.id === "ada");
    assert.deepEqual(saved?.consent, staff);
    assert.equal(saved?.consentPendingReview?.length, 2);
    assert.equal(saved?.consentPendingReview?.[0]?.quote, "First source quote.");
    assert.equal(saved?.consentPendingReview?.[0]?.roleFit, "People Lead books team offsites.");
    assert.notEqual(saved?.consentPendingReview?.[0]?.quote, saved?.consentPendingReview?.[0]?.roleFit);
    assert.equal(saved?.consentPendingReview?.[1]?.quote, "Second source quote.");
    assert.equal(saved?.consentPendingReview?.[0]?.recordedAt, "2026-12-04T18:00:00.000Z");
    assert.equal(saved?.consentPendingReview?.[1]?.recordedAt, "2026-12-04T18:00:00.001Z");
  });

  test("the consent fence Lua writes the book only while the lock token matches", () => {
    const store = new Map<string, string>();
    store.set("lock", "held-token");
    store.set("book", "original-book");
    const { lua, lauxlib, lualib, to_jsstring, to_luastring } = fengari;

    function redisCall(state: LuaState) {
      const count = lua.lua_gettop(state);
      const args: string[] = [];
      for (let index = 1; index <= count; index += 1) {
        if (lua.lua_type(state, index) === lua.LUA_TNIL) args.push("");
        else args.push(to_jsstring(lua.lua_tostring(state, index)));
      }
      const [command, key, value] = args;
      if (command === "get") {
        const stored = store.get(key ?? "");
        if (stored === undefined) lua.lua_pushnil(state);
        else lua.lua_pushliteral(state, stored);
        return 1;
      }
      if (command === "set") {
        store.set(key ?? "", value ?? "");
        lua.lua_pushliteral(state, "OK");
        return 1;
      }
      throw new Error(`unexpected redis command ${command ?? ""}`);
    }

    function run(token: string, book: string) {
      const state = lauxlib.luaL_newstate();
      lualib.luaL_openlibs(state);
      lua.lua_newtable(state);
      lua.lua_pushjsfunction(state, redisCall);
      lua.lua_setfield(state, -2, to_luastring("call"));
      lua.lua_setglobal(state, to_luastring("redis"));
      function pushList(name: string, values: string[]) {
        lua.lua_newtable(state);
        values.forEach((item, index) => {
          lua.lua_pushliteral(state, item);
          lua.lua_rawseti(state, -2, index + 1);
        });
        lua.lua_setglobal(state, to_luastring(name));
      }
      pushList("KEYS", ["lock", "book"]);
      pushList("ARGV", [token, book]);
      const loaded = lauxlib.luaL_loadstring(state, to_luastring(CONSENT_FENCE_SCRIPT));
      if (loaded !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
      const ran = lua.lua_pcall(state, 0, 1, 0);
      if (ran !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
      const result = lua.lua_tointeger(state, -1);
      lua.lua_close(state);
      return result;
    }

    assert.equal(run("stolen-token", "replacement-book"), 0);
    assert.equal(store.get("book"), "original-book");
    assert.equal(run("held-token", "replacement-book"), 1);
    assert.equal(store.get("book"), "replacement-book");
  });
});
