import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { SignJWT } from "jose";
import { cocoLetter, noHookLetter } from "./coco-letter.ts";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { chrisGmailConnectedLabel, edmontonClock } from "./chris-gmail-desk.ts";
import { readChrisGmailDeskStatus } from "./chris-gmail-desk-server.ts";
import { RECONNECT_GOOGLE, runPreviewDeskOutreach, runSendDeskOutreach, runSendDeskOutreachAll } from "./desk-outreach.ts";
import {
  CHRIS_GMAIL_ACCOUNT,
  GOOGLE_GMAIL_GRANT_KEY,
  GOOGLE_GMAIL_SUB_KEY,
  encryptAccessToken,
  issueGoogleCsrfToken,
  useGoogleClockForTests,
  useGoogleFetchForTests,
} from "./google-oauth.ts";
import { HUMAN_SEND_HALT_KEY, HUMAN_SEND_LOG_KEY, HUNTER_DNC_KEY } from "./hunter-config.ts";
import { dncField, makeDncEntry } from "./hunter-phase.ts";
import { CONSENT_CONFLICT_OPEN, CONSENT_LEGACY_UNSTAMPED } from "./consent-conflict.ts";
import { consentSendSnapshot, consentSendSnapshotHash } from "./lead-consent-evidence.ts";
import { HUNTER_OUTREACH_KEY, OUTREACH_SEND_ENABLED } from "./hunter-outreach.ts";
import { emptyBook, LEADS_KEY, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { edmontonToday } from "./lead-score.ts";
import { HUMAN_SEND_ACCOUNT, humanSendCapKey, humanSendClaimKey, previewOutreach, setHumanSendModeForTests } from "./outreach-send.ts";
import { STAFF_EMAIL } from "./staff.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const SECRET = "s".repeat(32);
const WRITE = "w".repeat(32);
const CLIENT_ID = "google-oauth-client-id-test";
const CLIENT_SECRET = "google-oauth-client-secret-test";
const ENC_KEY = Buffer.alloc(32, 7).toString("base64");
const ACCESS = "ya29.desk-test-access-token";
const ORIGIN = "https://www.unearthself.xyz";
const GMAIL_NAME = ["gm", "ail"].join("");
const GMAIL_SEND = `https://${GMAIL_NAME}.googleapis.com/${GMAIL_NAME}/v1/users/me/messages/send`;
const GRANTED = Date.parse("2026-12-01T20:00:00.000Z");

type DeskEvent = { request: Request; requestUrl: URL };

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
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
    async lrange(key: string, start: number, stop: number) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop : stop;
      return list.slice(start, end + 1);
    },
    async rpush(key: string, value: string) {
      const list = lists.get(key) ?? [];
      list.push(String(value));
      lists.set(key, list);
      return list.length;
    },
    hashes,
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
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    emailMx: partial.emailMx ?? true,
    cardFlags: partial.cardFlags ?? [],
    pipeline: partial.pipeline ?? "",
    pipelineOn: partial.pipelineOn ?? "",
    cocoDraft: partial.cocoDraft ?? "checked",
    hook: partial.hook,
    signals: partial.signals,
    consent:
      "consent" in partial
        ? partial.consent
        : {
            country: "Canada",
            publishedEmailUrl: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
            recordedAt: "2026-12-02T15:00:00.000Z",
            writer: "desk@unearthself.xyz",
          },
  };
}

async function seed(redis: ReturnType<typeof memoryRedis>, card: Company, body: string, subject: string) {
  await seedBook(redis, [{ card, body, subject }]);
}

async function seedBook(
  redis: ReturnType<typeof memoryRedis>,
  cards: Array<{ card: Company; body: string; subject: string }>,
) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: cards.map((item) => item.card) });
  const fields: Record<string, string> = {};
  for (const item of cards) {
    fields[item.card.id] = JSON.stringify({
      cardId: item.card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: item.subject, body: item.body, experimentId: "exp-1", variantId: "var-a" } },
    });
  }
  await redis.hset(HUNTER_OUTREACH_KEY, fields);
}

function chrisCard(id: string, org: string) {
  return company({
    id,
    org,
    domain: `${id}.example`,
    email: HUMAN_SEND_ACCOUNT,
    buyerName: "Ada North",
    sourceUrl: `https://${id}.example/about`,
    emailSource: `https://${id}.example/contact`,
    whySources: [{ url: `https://${id}.example/about`, label: "About" }],
  });
}

async function readyCards(redis: ReturnType<typeof memoryRedis>, specs: Array<{ id: string; org: string; email?: string }>) {
  const cards = specs.map((spec) => {
    const card = company({ ...chrisCard(spec.id, spec.org), email: spec.email ?? `ada@${spec.id}.example` });
    const letter = passingLetter(card);
    return { card, body: letter.body, subject: letter.subject };
  });
  await seedBook(redis, cards);
  return cards.map((item) => item.card);
}

async function sendLog(redis: ReturnType<typeof memoryRedis>) {
  const lines = await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1);
  return lines.map((line) => JSON.parse(line) as { card: string; reason: string; result: string; contentHash: string; gmailId: string });
}

async function touchCount(redis: ReturnType<typeof memoryRedis>, id: string) {
  const raw = await redis.hget(HUNTER_OUTREACH_KEY, id);
  if (!raw) return 0;
  return (JSON.parse(String(raw)) as { touches?: number }).touches ?? 0;
}

function passingLetter(card: Company) {
  const letter = noHookLetter(card) ?? cocoLetter(card);
  if (!letter) throw new Error(`expected a letter for ${card.id}`);
  return letter;
}

async function withStaff<T>(cookie: string | undefined, origin: string | null, run: () => Promise<T>) {
  await import("@tanstack/react-start/server");
  const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<DeskEvent> | undefined })[
    Symbol.for("tanstack-start:event-storage")
  ];
  assert.ok(storage);
  const headers = new Headers();
  if (cookie) headers.set("cookie", `us_desk=${cookie}`);
  if (origin) headers.set("origin", origin);
  const request = new Request("https://www.unearthself.xyz/admin/leads", { method: "POST", headers });
  return storage.run({ request, requestUrl: new URL(request.url) }, run);
}

async function staffCookie() {
  return new SignJWT({ email: STAFF_EMAIL, role: "staff", jti: "desk-send" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

function configure() {
  process.env.STAFF_SESSION_SECRET = SECRET;
  process.env.HUNTER_WRITE_TOKEN = WRITE;
  process.env.GOOGLE_OAUTH_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = CLIENT_SECRET;
  process.env.GOOGLE_TOKEN_ENC_KEY = ENC_KEY;
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
}

async function storeGrant(redis: ReturnType<typeof memoryRedis>, grantedAt: string) {
  const key = Buffer.from(ENC_KEY, "base64");
  await redis.set(GOOGLE_GMAIL_GRANT_KEY, {
    v: 1,
    ciphertext: encryptAccessToken(ACCESS, key),
    grantedAt,
    expiresAt: new Date(Date.parse(grantedAt) + 50 * 60 * 1000).toISOString(),
    googleSub: "sub-chris",
    accountEmail: CHRIS_GMAIL_ACCOUNT,
  });
  await redis.set(GOOGLE_GMAIL_SUB_KEY, { sub: "sub-chris", pinnedAt: grantedAt });
}

describe("desk preview and send", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};
  let redis: ReturnType<typeof memoryRedis>;
  let gmailPosts: string[];

  beforeEach(() => {
    for (const name of [
      "STAFF_SESSION_SECRET",
      "HUNTER_WRITE_TOKEN",
      "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_OAUTH_CLIENT_SECRET",
      "GOOGLE_TOKEN_ENC_KEY",
      "GOOGLE_OAUTH_REDIRECT_URI",
    ]) {
      previous[name] = process.env[name];
    }
    configure();
    redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    useGoogleClockForTests(() => GRANTED + 60_000);
    setHumanSendModeForTests(null);
    gmailPosts = [];
    useGoogleFetchForTests(async (input, init) => {
      const url = String(input);
      if (url !== GMAIL_SEND) throw new Error(`unexpected fetch ${url}`);
      const body = typeof init?.body === "string" ? init.body : "";
      const raw = JSON.parse(body) as { raw?: string };
      gmailPosts.push(Buffer.from(raw.raw ?? "", "base64url").toString("utf8"));
      return Response.json({ id: `msg-${gmailPosts.length}`, threadId: "thread-1" });
    });
  });

  afterEach(() => {
    useRedisClientForTests(null);
    useGoogleFetchForTests(null);
    useGoogleClockForTests(null);
    setHumanSendModeForTests(null);
    for (const [name, value] of Object.entries(previous)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test("live mode still refuses a missing session, a non-Chris session, a missing grant, and a stale grant", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const missingSession = await withStaff(undefined, ORIGIN, () =>
      runSendDeskOutreach({ cardId: "card", contentHash: "hash", csrfToken: "token" }),
    );
    assert.equal(missingSession.reason, "unauthorized");
    assert.equal(missingSession.ok, false);
    assert.equal(gmailPosts.length, 0);

    const notChris = await new SignJWT({ email: "other@example.com", role: "staff", jti: "not-chris" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("7d")
      .sign(new TextEncoder().encode(SECRET));
    const otherSession = await withStaff(notChris, ORIGIN, () =>
      runSendDeskOutreach({ cardId: "card", contentHash: "hash", csrfToken: "token" }),
    );
    assert.equal(otherSession.reason, "unauthorized");
    assert.equal(otherSession.ok, false);
    assert.equal(gmailPosts.length, 0);

    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    const absent = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: "card", contentHash: "hash", csrfToken: issued.token }),
    );
    assert.equal(absent.reason, "reconnect");
    assert.equal(absent.notice, RECONNECT_GOOGLE);
    assert.equal(gmailPosts.length, 0);
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const missingToken = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: "card", contentHash: "hash", csrfToken: "" }),
    );
    assert.equal(missingToken.reason, "csrf");
    const wrongOrigin = await withStaff(cookie, "https://evil.example", () =>
      runSendDeskOutreach({ cardId: "card", contentHash: "hash", csrfToken: issued.token }),
    );
    assert.equal(wrongOrigin.reason, "csrf");

    const staleAt = new Date(GRANTED - 31 * 60 * 1000).toISOString();
    await storeGrant(redis, staleAt);
    const stale = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: "card", contentHash: "hash", csrfToken: issued.token }),
    );
    assert.equal(stale.reason, "reconnect");
    assert.equal(stale.notice, RECONNECT_GOOGLE);
    assert.equal(gmailPosts.length, 0);
  });

  test("a stale preview is refused, and a real address is allowed only in live mode", async () => {
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());

    setHumanSendModeForTests("test-only");
    const other = company({ id: "other-recipient" });
    assert.notEqual(other.email, HUMAN_SEND_ACCOUNT);
    const otherLetter = passingLetter(other);
    await seed(redis, other, otherLetter.body, otherLetter.subject);
    const previewOther = await withStaff(cookie, ORIGIN, () => runPreviewDeskOutreach(other.id));
    assert.equal(previewOther.ok, true);
    if (!previewOther.ok) return;
    assert.equal(previewOther.sendRefusal, "test-only");
    assert.equal(previewOther.text.includes("Unsubscribe"), true);
    assert.equal(previewOther.html.includes("Unsubscribe"), true);
    const refused = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: other.id, contentHash: previewOther.contentHash, csrfToken: issued.token }),
    );
    assert.equal(refused.reason, "test-only");
    assert.equal(refused.ok, false);
    assert.equal(gmailPosts.length, 0);

    setHumanSendModeForTests(null);
    const card = company({ id: "live-card" });
    assert.notEqual(card.email, HUMAN_SEND_ACCOUNT);
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const preview = await withStaff(cookie, ORIGIN, () => runPreviewDeskOutreach(card.id));
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.touch, 1);
    assert.equal(preview.sendRefusal, "");
    assert.equal(preview.from.includes("chris@badlandsbootcamp.com"), true);
    assert.equal(preview.html.includes("Unsubscribe"), true);
    assert.equal(preview.text.includes("Unsubscribe"), true);
    const staleHash = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: card.id, contentHash: `${preview.contentHash}nope`, csrfToken: issued.token }),
    );
    assert.equal(staleHash.reason, "content-hash");
    assert.equal(staleHash.result, "refused");
    assert.equal(gmailPosts.length, 0);

    const sent = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: card.id, contentHash: preview.contentHash, csrfToken: issued.token }),
    );
    assert.equal(sent.ok, true, sent.reason);
    assert.equal(sent.id, "msg-1");
    assert.equal(gmailPosts.length, 1);
    assert.equal(gmailPosts[0]?.includes("In-Reply-To:"), false);

    const stored = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, card.id))) as {
      touches: number;
      threadId: string;
      drafts?: Record<string, { subject?: string; body?: string }>;
    };
    stored.drafts = { ...(stored.drafts ?? {}), "2": { subject: letter.subject, body: letter.body } };
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(stored) });
    const followPreview = await withStaff(cookie, ORIGIN, () => runPreviewDeskOutreach(card.id));
    assert.equal(followPreview.ok, true);
    if (!followPreview.ok) return;
    assert.equal(followPreview.touch, 2);
    const follow = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: card.id, contentHash: followPreview.contentHash, csrfToken: issued.token }),
    );
    assert.equal(follow.ok, true, follow.reason);
    assert.equal(follow.threadId, "thread-1");
    assert.match(gmailPosts[1] ?? "", /X-Gmail-Thread-Id: thread-1/);
    assert.match(gmailPosts[1] ?? "", /In-Reply-To:/);
    const after = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, card.id))) as {
      touches: number;
      events: { type?: string; messageId?: string }[];
    };
    assert.equal(after.touches, 2);
    assert.equal(after.events.at(-1)?.type, "followup_sent");
    assert.equal(after.events.at(-1)?.messageId, "msg-2");
  });

  test("the Google status line names the account and the Edmonton send window", async () => {
    const cookie = await staffCookie();
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    const missing = await withStaff(cookie, ORIGIN, () => readChrisGmailDeskStatus());
    assert.deepEqual(missing, { state: "not-configured", label: "Not configured" });
    process.env.GOOGLE_OAUTH_CLIENT_ID = CLIENT_ID;
    const absent = await withStaff(cookie, ORIGIN, () => readChrisGmailDeskStatus());
    assert.deepEqual(absent, { state: "not-connected", label: "Not connected" });
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const connected = await withStaff(cookie, ORIGIN, () => readChrisGmailDeskStatus());
    const until = edmontonClock(new Date(GRANTED + 30 * 60 * 1000));
    assert.match(until, /^\d{2}:\d{2}$/);
    assert.deepEqual(connected, {
      state: "connected",
      label: chrisGmailConnectedLabel(CHRIS_GMAIL_ACCOUNT, until),
    });
    assert.equal(
      connected.label,
      `Google connected as chris@unearthself.xyz, send window open until ${until} (Edmonton)`,
    );
    assert.equal(JSON.stringify(connected).includes(ACCESS), false);
  });

  test("desk copy points at Preview and Send now, and approve does not wake Coco", () => {
    const files = [
      "../routes/admin.leads.tsx",
      "../routes/admin.bots.tsx",
      "./lead-card-view.ts",
      "./hunter-outreach.ts",
      "../components/desk/ChrisGmailStatus.tsx",
    ];
    for (const file of files) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      assert.equal(text.includes("Coco's chat"), false, file);
    }
    const leads = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    const bots = readFileSync(new URL("../routes/admin.bots.tsx", import.meta.url), "utf8");
    const view = readFileSync(new URL("./lead-card-view.ts", import.meta.url), "utf8");
    const status = readFileSync(new URL("../components/desk/ChrisGmailStatus.tsx", import.meta.url), "utf8");
    assert.equal(leads.includes("Consent saved, sending held."), false);
    assert.equal(leads.includes("consent sending held pending CO-15"), false);
    assert.match(leads, /ChrisGmailStatus compact/);
    assert.match(bots, /Connect Google|ChrisGmailStatus/);
    assert.match(status, /Connect Google/);
    assert.match(status, /Disconnect Google/);
    assert.match(status, /\/api\/oauth\/google\/start/);
    assert.match(view, /"Preview"/);
    assert.match(view, /"Send now"/);
    const outreach = readFileSync(new URL("./hunter-outreach.ts", import.meta.url), "utf8");
    assert.equal(outreach.includes("export async function approveAndQueueForCoco"), false);
    assert.equal(outreach.includes("export async function approveWording"), false);
    const enqueue = outreach.slice(
      outreach.indexOf("export async function enqueueOutreach"),
      outreach.indexOf("export async function redraftFlaggedDraft"),
    );
    assert.equal(enqueue.includes("wakeCocoDraft"), false);
    const redraft = outreach.slice(
      outreach.indexOf("export async function redraftFlaggedDraft"),
      outreach.indexOf("export async function saveCocoDraftEdit"),
    );
    assert.equal(redraft.includes("wakeCocoDraft"), true);
    const predraft = readFileSync(new URL("./coco-predraft.ts", import.meta.url), "utf8");
    assert.equal(predraft.includes("wakeCocoDraft"), true);
    assert.equal(OUTREACH_SEND_ENABLED, true);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    assert.match(outreach, /Preview the letter, then use Send now\./);
    assert.equal(outreach.includes("Letter ready."), false);
    assert.equal(outreach.includes("consent sending held pending CO-15"), false);
  });

  test("Send All calls sendOutreachNow once per selected card and records the fresh preview hash", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [first, second, held] = await readyCards(redis, [
      { id: "bulk-one", org: "Northwind One" },
      { id: "bulk-two", org: "Northwind Two" },
      { id: "bulk-held", org: "Northwind Held" },
    ]);
    assert.ok(first && second && held);
    const hashes = new Map<string, string>();
    for (const card of [first, second]) {
      hashes.set(card.id, (await previewOutreach(card.id, 1)).contentHash);
    }
    const result = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [first.id, second.id], csrfToken: issued.token }),
    );
    assert.equal(result.ok, true);
    assert.equal(result.stopped, false);
    assert.equal(gmailPosts.length, 2);
    assert.deepEqual(
      result.results.map((item) => item.cardId),
      [first.id, second.id],
    );
    assert.match(result.results[0]?.line ?? "", /^Sent \d{2}:\d{2} msg-1$/);
    assert.match(result.results[1]?.line ?? "", /^Sent \d{2}:\d{2} msg-2$/);
    assert.equal(await touchCount(redis, held.id), 0);
    const logs = await sendLog(redis);
    assert.deepEqual(
      logs.map((item) => item.card),
      [first.id, second.id],
    );
    assert.equal(logs[0]?.contentHash, hashes.get(first.id));
    assert.equal(logs[1]?.contentHash, hashes.get(second.id));
    assert.equal(logs[0]?.result, "sent");
    assert.match(gmailPosts[0] ?? "", /Unsubscribe/);
    assert.equal(OUTREACH_SEND_ENABLED, true);
    const desk = readFileSync(new URL("./desk-outreach.ts", import.meta.url), "utf8");
    const sendSource = readFileSync(new URL("./outreach-send.ts", import.meta.url), "utf8");
    const bulkStart = desk.indexOf("export async function runSendDeskOutreachAll");
    assert.ok(bulkStart > 0);
    const bulk = desk.slice(bulkStart);
    const current = sendSource.slice(
      sendSource.indexOf("export async function sendOutreachCurrent"),
      sendSource.indexOf("export async function sendOutreachNow"),
    );
    const now = sendSource.slice(sendSource.indexOf("export async function sendOutreachNow"));
    assert.equal(bulk.includes("createServerFn"), false);
    assert.match(bulk, /sendOutreachCurrent\(/);
    assert.equal(bulk.includes("sendRaw"), false);
    assert.equal(bulk.includes("sendOutreachNow("), false);
    assert.equal(bulk.includes("assessOutreachSend"), false);
    assert.match(current, /return sendOutreachNow\(/);
    assert.match(now, /assessOutreachSend\(/);
  });

  test("Send All stores one consent copy per card sent and none for a refused card", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const first = { ...chrisCard("copy-one", "Copy One"), email: "ada@copy-one.example" };
    const second = { ...chrisCard("copy-two", "Copy Two"), email: "ada@copy-two.example" };
    const refused = company({
      id: "copy-refused",
      org: "Copy Refused",
      domain: "copy-refused.example",
      email: HUMAN_SEND_ACCOUNT,
      buyerName: "Ada North",
      sourceUrl: "https://copy-refused.example/about",
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
      consent: undefined,
    });
    await seedBook(
      redis,
      [first, second, refused].map((card) => {
        const letter = passingLetter(card);
        return { card, body: letter.body, subject: letter.subject };
      }),
    );
    const result = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [first.id, second.id, refused.id], csrfToken: issued.token }),
    );
    assert.equal(result.results[0]?.ok, true, result.results[0]?.reason);
    assert.equal(result.results[1]?.ok, true, result.results[1]?.reason);
    assert.equal(result.results[2]?.ok, false);
    assert.equal(result.results[2]?.reason, "Missing: state");
    for (const card of [first, second]) {
      const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
      const record = JSON.parse(String(raw)) as {
        events?: Array<{ type?: string; consentCopy?: string; consentCopyHash?: string }>;
      };
      const event = record.events?.find((item) => item.type === "sent");
      const snapshot = consentSendSnapshot(card.consent);
      assert.equal(event?.consentCopy, snapshot);
      assert.equal(event?.consentCopyHash, consentSendSnapshotHash(snapshot));
    }
    const refusedRaw = await redis.hget(HUNTER_OUTREACH_KEY, refused.id);
    const refusedRecord = JSON.parse(String(refusedRaw ?? "{}")) as {
      events?: Array<{ type?: string; consentCopy?: string }>;
    };
    assert.equal(
      refusedRecord.events?.some((item) => item.type === "sent" || item.type === "followup_sent" || Boolean(item.consentCopy)),
      false,
    );
  });

  test("the daily cap stops Send All at 48 and does not send the rest", async () => {
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [first, second, third] = await readyCards(redis, [
      { id: "cap-one", org: "Cap One" },
      { id: "cap-two", org: "Cap Two" },
      { id: "cap-three", org: "Cap Three" },
    ]);
    assert.ok(first && second && third);
    const capKey = humanSendCapKey(edmontonToday());
    await redis.set(capKey, 47);
    const result = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [first.id, second.id, third.id], csrfToken: issued.token }),
    );
    assert.equal(result.stopped, true);
    assert.equal(result.stopReason, "cap");
    assert.equal(result.results[0]?.ok, true, result.results[0]?.reason);
    assert.equal(result.results[1]?.reason, "cap");
    assert.equal(result.results[1]?.result, "refused");
    assert.equal(result.results[2]?.result, "stopped");
    assert.equal(result.results[2]?.reason, "cap");
    assert.equal(gmailPosts.length, 1);
    assert.equal(await redis.get(capKey), 48);
    assert.equal(await touchCount(redis, first.id), 1);
    assert.equal(await touchCount(redis, second.id), 0);
    assert.equal(await touchCount(redis, third.id), 0);
    const logs = await sendLog(redis);
    assert.deepEqual(
      logs.map((item) => item.card),
      [first.id, second.id],
    );
  });

  test("a halt stops Send All and a duplicate claim is skipped", async () => {
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [claimed, open] = await readyCards(redis, [
      { id: "idem-one", org: "Idem One" },
      { id: "idem-two", org: "Idem Two" },
    ]);
    assert.ok(claimed && open);
    await redis.set(humanSendClaimKey(claimed.id, 1), "held");
    const skipped = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [claimed.id, open.id], csrfToken: issued.token }),
    );
    assert.equal(skipped.stopped, false);
    assert.equal(skipped.results[0]?.reason, "idempotency");
    assert.equal(skipped.results[0]?.ok, false);
    assert.equal(skipped.results[1]?.ok, true, skipped.results[1]?.reason);
    assert.equal(gmailPosts.length, 1);
    assert.equal(await touchCount(redis, claimed.id), 0);
    assert.equal(await touchCount(redis, open.id), 1);

    const [halted, later] = await readyCards(redis, [
      { id: "halt-one", org: "Halt One" },
      { id: "halt-two", org: "Halt Two" },
    ]);
    assert.ok(halted && later);
    await redis.set(HUMAN_SEND_HALT_KEY, "1");
    const stopped = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [halted.id, later.id], csrfToken: issued.token }),
    );
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.stopReason, "halt");
    assert.equal(stopped.results[0]?.reason, "halt");
    assert.equal(stopped.results[1]?.result, "stopped");
    assert.equal(stopped.results[1]?.reason, "halt");
    assert.equal(stopped.results[1]?.line, "not sent (halt)");
    assert.equal(gmailPosts.length, 1);
    assert.equal(await touchCount(redis, halted.id), 0);
    assert.equal(await touchCount(redis, later.id), 0);
    const logs = await sendLog(redis);
    assert.equal(logs.some((item) => item.card === later.id), false);
  });

  test("test-only blocks another recipient and a stale Google grant stops with Reconnect Google", async () => {
    setHumanSendModeForTests("test-only");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [other, allowed] = await readyCards(redis, [
      { id: "other-to", org: "Other Recipient", email: "ada@northwind.example" },
      { id: "chris-to", org: "Chris Recipient", email: HUMAN_SEND_ACCOUNT },
    ]);
    assert.ok(other && allowed);
    const mixed = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [other.id, allowed.id], csrfToken: issued.token }),
    );
    assert.equal(mixed.stopped, false);
    assert.equal(mixed.results[0]?.reason, "test-only");
    assert.equal(mixed.results[0]?.ok, false);
    assert.equal(mixed.results[1]?.ok, true, mixed.results[1]?.reason);
    assert.equal(gmailPosts.length, 1);
    assert.equal(await touchCount(redis, other.id), 0);

    const [staleOne, staleTwo] = await readyCards(redis, [
      { id: "stale-one", org: "Stale One" },
      { id: "stale-two", org: "Stale Two" },
    ]);
    assert.ok(staleOne && staleTwo);
    await storeGrant(redis, new Date(GRANTED - 31 * 60 * 1000).toISOString());
    const stale = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [staleOne.id, staleTwo.id], csrfToken: issued.token }),
    );
    assert.equal(stale.stopped, true);
    assert.equal(stale.stopReason, "reconnect");
    assert.equal(stale.notice, RECONNECT_GOOGLE);
    assert.equal(stale.results[0]?.line, RECONNECT_GOOGLE);
    assert.equal(stale.results[1]?.line, RECONNECT_GOOGLE);
    assert.equal(stale.results[1]?.result, "stopped");
    assert.equal(gmailPosts.length, 1);
    assert.equal(await touchCount(redis, staleOne.id), 0);
    assert.equal(await touchCount(redis, staleTwo.id), 0);
    const logs = await sendLog(redis);
    assert.equal(logs.some((item) => item.card === staleOne.id || item.card === staleTwo.id), false);
  });

  test("a failed gate is skipped and listed, and the next card still sends", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [blocked, open] = await readyCards(redis, [
      { id: "gate-blocked", org: "Blocked Gate" },
      { id: "gate-open", org: "Open Gate", email: "bea@gate-open.example" },
    ]);
    assert.ok(blocked && open);
    const entry = makeDncEntry({
      domain: blocked.domain,
      email: blocked.email,
      reason: "dont-contact",
      today: edmontonToday(),
    });
    await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    const result = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [blocked.id, open.id], csrfToken: issued.token }),
    );
    assert.equal(result.stopped, false);
    assert.equal(result.results[0]?.ok, false);
    assert.equal(result.results[0]?.reason, "do-not-contact");
    assert.equal(result.results[0]?.line, "do-not-contact");
    assert.equal(result.results[1]?.ok, true, result.results[1]?.reason);
    assert.equal(gmailPosts.length, 1);
    assert.equal(await touchCount(redis, blocked.id), 0);
    assert.equal(await touchCount(redis, open.id), 1);
  });

  test("single Send and Send All share the Edmonton cap and the batch stops at 48", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [single, first, second] = await readyCards(redis, [
      { id: "shared-single", org: "Shared Single" },
      { id: "shared-one", org: "Shared One" },
      { id: "shared-two", org: "Shared Two" },
    ]);
    assert.ok(single && first && second);
    const capKey = humanSendCapKey(edmontonToday());
    await redis.set(capKey, 47);
    const preview = await previewOutreach(single.id, 1);
    const sent = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: single.id, contentHash: preview.contentHash, csrfToken: issued.token }),
    );
    assert.equal(sent.ok, true, sent.reason);
    assert.equal(await redis.get(capKey), 48);
    const result = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [first.id, second.id], csrfToken: issued.token }),
    );
    assert.equal(result.stopped, true);
    assert.equal(result.stopReason, "cap");
    assert.equal(result.results[0]?.ok, false);
    assert.equal(result.results[0]?.reason, "cap");
    assert.equal(result.results[1]?.result, "stopped");
    assert.equal(result.results[1]?.reason, "cap");
    assert.equal(gmailPosts.length, 1);
    assert.equal(await redis.get(capKey), 48);
    assert.equal(await touchCount(redis, first.id), 0);
    assert.equal(await touchCount(redis, second.id), 0);
  });

  test("the halt key is re-checked before each card and the rest are not sent", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [first, second, third] = await readyCards(redis, [
      { id: "halt-mid-one", org: "Halt Mid One" },
      { id: "halt-mid-two", org: "Halt Mid Two" },
      { id: "halt-mid-three", org: "Halt Mid Three" },
    ]);
    assert.ok(first && second && third);
    useGoogleFetchForTests(async (input, init) => {
      const url = String(input);
      if (url !== GMAIL_SEND) throw new Error(`unexpected fetch ${url}`);
      const body = typeof init?.body === "string" ? init.body : "";
      const raw = JSON.parse(body) as { raw?: string };
      gmailPosts.push(Buffer.from(raw.raw ?? "", "base64url").toString("utf8"));
      await redis.set(HUMAN_SEND_HALT_KEY, "1");
      return Response.json({ id: `msg-${gmailPosts.length}`, threadId: "thread-1" });
    });
    const result = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [first.id, second.id, third.id], csrfToken: issued.token }),
    );
    assert.equal(result.results[0]?.ok, true, result.results[0]?.reason);
    assert.equal(result.stopped, true);
    assert.equal(result.stopReason, "halt");
    assert.equal(result.results[1]?.ok, false);
    assert.equal(result.results[1]?.reason, "halt");
    assert.equal(result.results[2]?.result, "stopped");
    assert.equal(result.results[2]?.reason, "halt");
    assert.equal(result.results[2]?.line, "not sent (halt)");
    assert.equal(gmailPosts.length, 1);
    assert.equal(await touchCount(redis, second.id), 0);
    assert.equal(await touchCount(redis, third.id), 0);
    assert.equal(HUMAN_SEND_HALT_KEY, "unearth:hunter:send-halt:v1");
  });

  test("a fully consented checked card passes single send and Send All, and an open conflict still refuses", async () => {
    assert.equal(OUTREACH_SEND_ENABLED, true);
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [first, second] = await readyCards(redis, [
      { id: "pass-one", org: "Pass One" },
      { id: "pass-two", org: "Pass Two" },
    ]);
    assert.ok(first && second);
    assert.equal(first.cocoDraft, "checked");
    assert.equal(second.cocoDraft, "checked");
    const preview = await withStaff(cookie, ORIGIN, () => runPreviewDeskOutreach(first.id));
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.sendRefusal, "");
    const single = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreach({ cardId: first.id, contentHash: preview.contentHash, csrfToken: issued.token }),
    );
    assert.equal(single.ok, true, single.reason);
    const bulk = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [second.id], csrfToken: issued.token }),
    );
    assert.equal(bulk.results.every((item) => item.ok === true), true);
    assert.equal(gmailPosts.length, 2);
    const [blockedCard, clear] = await readyCards(redis, [
      { id: "open-conflict", org: "Open Conflict" },
      { id: "still-clear", org: "Still Clear" },
    ]);
    assert.ok(blockedCard && clear);
    const blocked = { ...blockedCard };
    blocked.consentConflicts = [
      {
        id: "c-block",
        cardId: blocked.id,
        openedAt: "2026-12-04T18:00:00.000Z",
        findingId: "f-block",
        humanRecordedAt: "",
        humanHash: "abc",
        fields: ["emailSource"],
        narrows: true,
        events: [],
      },
    ];
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    await redis.set(LEADS_KEY, {
      ...(book ?? { companies: [] }),
      companies: (book?.companies ?? []).map((item) => (item.id === blocked.id ? blocked : item)),
    });
    const skipped = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [blocked.id, clear.id], csrfToken: issued.token }),
    );
    assert.equal(skipped.blockedCount, 1);
    assert.deepEqual(skipped.blockedIds, [blocked.id]);
    assert.equal(skipped.results.find((item) => item.cardId === blocked.id)?.reason, CONSENT_CONFLICT_OPEN);
    assert.equal(skipped.results.find((item) => item.cardId === clear.id)?.ok, true);
    const skipLog = (await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).map((line) => JSON.parse(line) as { card?: string; reason?: string });
    assert.equal(skipLog.some((entry) => entry.card === blocked.id && entry.reason === CONSENT_CONFLICT_OPEN), true);
    assert.equal(gmailPosts.length, 3);
    const gmail = readFileSync(new URL("./desk-gmail.ts", import.meta.url), "utf8");
    assert.match(gmail, /runSendDeskOutreach\(/);
    assert.match(gmail, /runSendDeskOutreachAll\(/);
  });

  test("Send All counts a legacy unstamped United States refusal in the blocked ids", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const legacy = company({
      id: "legacy-card",
      org: "Legacy Co",
      domain: "legacy-card.example",
      email: HUMAN_SEND_ACCOUNT,
      buyerName: "Ada North",
      sourceUrl: "https://legacy-card.example/about",
      emailSource: "https://legacy-card.example/contact",
      whySources: [{ url: "https://legacy-card.example/about", label: "About" }],
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
      consent: { country: "United States", state: "Colorado" },
    });
    const clear = chrisCard("clear-card", "Clear Co");
    const legacyLetter = passingLetter(legacy);
    const clearLetter = passingLetter(clear);
    await seedBook(redis, [
      { card: legacy, body: legacyLetter.body, subject: legacyLetter.subject },
      { card: clear, body: clearLetter.body, subject: clearLetter.subject },
    ]);
    const bulk = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [legacy.id, clear.id], csrfToken: issued.token }),
    );
    assert.equal(bulk.blockedCount, 1);
    assert.deepEqual(bulk.blockedIds, [legacy.id]);
    assert.equal(bulk.results.find((item) => item.cardId === legacy.id)?.reason, CONSENT_LEGACY_UNSTAMPED);
    assert.equal(bulk.results.find((item) => item.cardId === clear.id)?.ok, true);
    assert.equal(gmailPosts.length, 1);
  });

  test("Send All stops after an unknown send and continues after a compliance refusal", async () => {
    setHumanSendModeForTests("live");
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    await storeGrant(redis, new Date(GRANTED).toISOString());
    const [first, second] = await readyCards(redis, [
      { id: "unknown-one", org: "Unknown One" },
      { id: "unknown-two", org: "Unknown Two" },
    ]);
    assert.ok(first && second);
    let calls = 0;
    useGoogleFetchForTests(async () => {
      calls += 1;
      return Response.json({ error: "rejected" }, { status: 500 });
    });
    const stopped = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [first.id, second.id], csrfToken: issued.token }),
    );
    assert.equal(stopped.results[0]?.result, "unknown");
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.stopReason, "unknown");
    assert.equal(stopped.results[1]?.result, "stopped");
    assert.equal(stopped.results[1]?.reason, "unknown");
    assert.equal(calls, 1);

    useGoogleFetchForTests(async (input, init) => {
      const url = String(input);
      if (url !== GMAIL_SEND) throw new Error(`unexpected fetch ${url}`);
      const body = typeof init?.body === "string" ? init.body : "";
      const raw = JSON.parse(body) as { raw?: string };
      gmailPosts.push(Buffer.from(raw.raw ?? "", "base64url").toString("utf8"));
      return Response.json({ id: `msg-${gmailPosts.length}`, threadId: "thread-1" });
    });
    gmailPosts.length = 0;
    const suite = company({
      id: "suite-bulk",
      org: "Suite Co",
      domain: "grindstonepaving.com",
      email: HUMAN_SEND_ACCOUNT,
      sourceUrl: "https://grindstonepaving.com/about",
      emailSource: "https://grindstonepaving.com/contact",
      whySources: [{ url: "https://grindstonepaving.com/about", label: "About" }],
    });
    const clear = chrisCard("after-suite", "After Suite");
    const suiteLetter = passingLetter(suite);
    const clearLetter = passingLetter(clear);
    await seedBook(redis, [
      { card: suite, body: suiteLetter.body, subject: suiteLetter.subject },
      { card: clear, body: clearLetter.body, subject: clearLetter.subject },
    ]);
    const continued = await withStaff(cookie, ORIGIN, () =>
      runSendDeskOutreachAll({ cardIds: [suite.id, clear.id], csrfToken: issued.token }),
    );
    assert.equal(continued.results[0]?.reason, "compliance");
    assert.equal(continued.results[0]?.result, "refused");
    assert.equal(continued.stopped, false);
    assert.equal(continued.results[1]?.ok, true, continued.results[1]?.reason);
    assert.equal(gmailPosts.length, 1);
  });
});
