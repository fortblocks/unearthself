import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { SignJWT } from "jose";
import { cocoLetter } from "./coco-letter.ts";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { chrisGmailConnectedLabel, edmontonClock } from "./chris-gmail-desk.ts";
import { readChrisGmailDeskStatus } from "./chris-gmail-desk-server.ts";
import { RECONNECT_GOOGLE, runPreviewDeskOutreach, runSendDeskOutreach } from "./desk-outreach.ts";
import {
  CHRIS_GMAIL_ACCOUNT,
  GOOGLE_GMAIL_GRANT_KEY,
  GOOGLE_GMAIL_SUB_KEY,
  encryptAccessToken,
  issueGoogleCsrfToken,
  useGoogleClockForTests,
  useGoogleFetchForTests,
} from "./google-oauth.ts";
import { HUNTER_OUTREACH_KEY, OUTREACH_SEND_ENABLED } from "./hunter-outreach.ts";
import { emptyBook, LEADS_KEY, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { HUMAN_SEND_ACCOUNT, setHumanSendModeForTests } from "./outreach-send.ts";
import { STAFF_EMAIL } from "./staff.ts";
import type { Company } from "./lead-score.ts";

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
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
  const redis = {
    async get<T>(key: string): Promise<T | null> {
      return values.has(key) ? (values.get(key) as T) : null;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && values.has(key)) return null;
      values.set(key, value);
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
    async eval(_script: string, keys: string[], args: string[]) {
      if (values.get(keys[0] ?? "") === args[0]) {
        values.delete(keys[0] ?? "");
        return 1;
      }
      return 0;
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
          },
  };
}

async function seed(redis: ReturnType<typeof memoryRedis>, card: Company, body: string, subject: string) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [card.id]: JSON.stringify({
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject, body, experimentId: "exp-1", variantId: "var-a" } },
    }),
  });
}

function passingLetter(card: Company) {
  const letter = cocoLetter(card);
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
    assert.match(leads, /Preview the letter, then use Send now/);
    assert.match(leads, /ChrisGmailStatus compact/);
    assert.match(bots, /Connect Google|ChrisGmailStatus/);
    assert.match(status, /Connect Google/);
    assert.match(status, /Disconnect Google/);
    assert.match(status, /\/api\/oauth\/google\/start/);
    assert.match(view, /"Preview"/);
    assert.match(view, /"Send now"/);
    const outreach = readFileSync(new URL("./hunter-outreach.ts", import.meta.url), "utf8");
    const queue = outreach.slice(
      outreach.indexOf("export async function approveAndQueueForCoco"),
      outreach.indexOf("export async function saveCocoDraftEdit"),
    );
    const wording = outreach.slice(
      outreach.indexOf("export async function approveWording"),
      outreach.indexOf("export async function withdrawWording"),
    );
    assert.equal(queue.includes("wakeCocoDraft"), false);
    assert.equal(wording.includes("wakeCocoDraft"), false);
    const predraft = readFileSync(new URL("./coco-predraft.ts", import.meta.url), "utf8");
    assert.equal(predraft.includes("wakeCocoDraft"), true);
    assert.equal(OUTREACH_SEND_ENABLED, false);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    assert.match(outreach, /Preview the letter, then use Send now/);
  });
});
