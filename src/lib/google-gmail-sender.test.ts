import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { getChrisGmailSender, runDisconnectChrisGmail } from "./google-gmail-sender.ts";
import {
  CHRIS_GMAIL_ACCOUNT,
  GOOGLE_CSRF_ORIGIN,
  GOOGLE_GMAIL_GRANT_KEY,
  GOOGLE_GMAIL_SUB_KEY,
  GOOGLE_OAUTH_REDIRECT_URI,
  GOOGLE_OAUTH_SCOPES,
  decryptAccessToken,
  googleCsrfOriginAllowed,
  googleOauthPendingKey,
  googleOauthRedirectUri,
  handleGoogleOauthCallback,
  handleGoogleOauthStart,
  issueGoogleCsrfToken,
  readGoogleOauthConfig,
  staffSessionBinding,
  useGoogleClockForTests,
  useGoogleFetchForTests,
  verifyGoogleCsrf,
} from "./google-oauth.ts";
import { useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { STAFF_EMAIL } from "./staff.ts";

const SECRET = "s".repeat(32);
const CLIENT_ID = "google-oauth-client-id-test";
const CLIENT_SECRET = "google-oauth-client-secret-test";
const ENC_KEY = Buffer.alloc(32, 9).toString("base64");
const ACCESS = "ya29.fake-access-token-not-a-secret-0123456789abcdef";
const REFRESH = "refresh-token-should-not-be-stored-999";
const ORIGIN = GOOGLE_CSRF_ORIGIN;
const GMAIL_SEND = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

type Call = { url: string; method: string; body: string; authorization: string };

type NextToken = {
  accessToken: string;
  idToken: string;
  expiresIn: number;
  refreshToken?: string;
  scope?: string;
};

let privateKey: CryptoKey;
let jwks: { keys: Array<Record<string, unknown>> };
let calls: Call[];
let nextToken: NextToken;
let savedEnv: Record<string, string | undefined>;

function memoryRedis() {
  const values = new Map<string, { value: unknown; expiresAt: number | null }>();
  const sets: { key: string; ex?: number; nx?: true }[] = [];
  const redis = {
    sets,
    async get<T>(key: string): Promise<T | null> {
      const row = values.get(key);
      if (!row) return null;
      if (row.expiresAt != null && row.expiresAt <= Date.now()) {
        values.delete(key);
        return null;
      }
      return row.value as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      const current = values.get(key);
      const live = current != null && (current.expiresAt == null || current.expiresAt > Date.now());
      sets.push({ key, ex: opts?.ex, nx: opts?.nx });
      if (opts?.nx && live) return null;
      values.set(key, {
        value,
        expiresAt: typeof opts?.ex === "number" ? Date.now() + opts.ex * 1000 : null,
      });
      return "OK";
    },
    async del(key: string) {
      values.delete(key);
      return 1;
    },
    async incr(key: string) {
      const next = Number((await redis.get(key)) ?? 0) + 1;
      await redis.set(key, next);
      return next;
    },
    async decr(key: string) {
      const next = Number((await redis.get(key)) ?? 0) - 1;
      await redis.set(key, next);
      return next;
    },
    async incrby(key: string, amount: number) {
      const next = Number((await redis.get(key)) ?? 0) + amount;
      await redis.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      const key = keys[0] ?? "";
      const current = await redis.get(key);
      if (current == null || current !== args[0]) return 0;
      values.delete(key);
      return 1;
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

let redis: ReturnType<typeof memoryRedis>;

type DeskEvent = { request: Request; requestUrl: URL };

async function withStaff<T>(cookie: string | undefined, origin: string | null, run: () => Promise<T>, extraHeaders?: HeadersInit) {
  await import("@tanstack/react-start/server");
  const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<DeskEvent> | undefined })[
    Symbol.for("tanstack-start:event-storage")
  ];
  assert.ok(storage);
  const headers = new Headers(extraHeaders);
  if (cookie) headers.set("cookie", `us_desk=${cookie}`);
  if (origin) headers.set("origin", origin);
  headers.set("host", "evil.example");
  headers.set("x-forwarded-host", "evil.example");
  const request = new Request("https://evil.example/admin", { method: "POST", headers });
  return storage.run({ request, requestUrl: new URL(request.url) }, run);
}

async function staffCookie(jti = "desk") {
  return new SignJWT({ email: STAFF_EMAIL, role: "staff", jti })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

async function signIdToken(opts: {
  sub: string;
  email: string;
  nonce: string;
  emailVerified?: boolean;
}) {
  return new SignJWT({
    email: opts.email,
    email_verified: opts.emailVerified ?? true,
    nonce: opts.nonce,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer("https://accounts.google.com")
    .setAudience(CLIENT_ID)
    .setSubject(opts.sub)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
}

function installFetch() {
  calls = [];
  useGoogleFetchForTests(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof URLSearchParams
          ? init.body.toString()
          : "";
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    calls.push({ url, method, body, authorization });
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json(jwks);
    if (url === TOKEN_URL) {
      return Response.json({
        access_token: nextToken.accessToken,
        expires_in: nextToken.expiresIn,
        id_token: nextToken.idToken,
        token_type: "Bearer",
        scope: nextToken.scope ?? GOOGLE_OAUTH_SCOPES.join(" "),
        ...(nextToken.refreshToken ? { refresh_token: nextToken.refreshToken } : {}),
      });
    }
    if (url === "https://oauth2.googleapis.com/revoke") return new Response(null, { status: 200 });
    if (url === GMAIL_SEND) return Response.json({ id: "msg-1", threadId: "thread-1" });
    throw new Error(`unexpected fetch ${url}`);
  });
}

function configure() {
  process.env.STAFF_SESSION_SECRET = SECRET;
  process.env.GOOGLE_OAUTH_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = CLIENT_SECRET;
  process.env.GOOGLE_TOKEN_ENC_KEY = ENC_KEY;
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
}

function clearGoogleEnv() {
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  delete process.env.GOOGLE_TOKEN_ENC_KEY;
}

async function assertHides(response: Response, secrets: string[]) {
  const text = await response.clone().text();
  const headers = [...response.headers].map(([key, value]) => `${key}: ${value}`).join("\n");
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false);
    assert.equal(headers.includes(secret), false);
  }
}

async function start(cookie: string) {
  const response = await withStaff(cookie, ORIGIN, () => handleGoogleOauthStart());
    assert.equal(response.status, 302);
    const location = response.headers.get("location");
    assert.ok(location);
    await assertHides(response, [ACCESS, REFRESH, CLIENT_SECRET]);
    const url = new URL(location);
    assert.equal(url.searchParams.get("redirect_uri"), googleOauthRedirectUri());
    assert.equal(url.hostname, "accounts.google.com");
    assert.equal(url.href.includes("evil.example"), false);
    return { response, location: url };
}

async function finish(
  cookie: string,
  location: URL,
  opts?: { sub?: string; email?: string; nonce?: string; emailVerified?: boolean; state?: string; expiresIn?: number; accessToken?: string; refreshToken?: string },
) {
  const nonce = opts?.nonce ?? location.searchParams.get("nonce") ?? "";
  nextToken = {
    accessToken: opts?.accessToken ?? ACCESS,
    idToken: await signIdToken({
      sub: opts?.sub ?? "sub-chris",
      email: opts?.email ?? CHRIS_GMAIL_ACCOUNT,
      nonce,
      emailVerified: opts?.emailVerified,
    }),
    expiresIn: opts?.expiresIn ?? 3500,
    refreshToken: opts?.refreshToken,
  };
  const state = opts?.state ?? location.searchParams.get("state") ?? "";
  const callbackUrl = `https://www.unearthself.xyz/api/oauth/google/callback?code=auth-code-test&state=${encodeURIComponent(state)}`;
  return withStaff(cookie, ORIGIN, () => handleGoogleOauthCallback(new Request(callbackUrl)));
}

before(async () => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  privateKey = keys.privateKey;
  const jwk = await exportJWK(keys.publicKey);
  jwk.kid = "test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  jwks = { keys: [jwk] };
});

beforeEach(() => {
  savedEnv = {
    STAFF_SESSION_SECRET: process.env.STAFF_SESSION_SECRET,
    GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    GOOGLE_TOKEN_ENC_KEY: process.env.GOOGLE_TOKEN_ENC_KEY,
    GOOGLE_OAUTH_REDIRECT_URI: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  configure();
  redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  useGoogleClockForTests(null);
  nextToken = { accessToken: ACCESS, idToken: "", expiresIn: 3500 };
  installFetch();
});

afterEach(() => {
  useRedisClientForTests(null);
  useGoogleFetchForTests(null);
  useGoogleClockForTests(null);
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value == null) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("Google sign-in for Chris's Gmail", () => {
  test("a missing Google setting reports not configured and does not call Google", async () => {
    const cookie = await staffCookie();
    for (const name of ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_TOKEN_ENC_KEY"] as const) {
      configure();
      delete process.env[name];
      calls = [];
      assert.deepEqual(readGoogleOauthConfig(), { ok: false, error: "not configured" });
      const started = await withStaff(cookie, ORIGIN, () => handleGoogleOauthStart());
      assert.equal(started.status, 503);
      assert.deepEqual(await started.json(), { error: "not configured" });
      const callback = await withStaff(cookie, ORIGIN, () =>
        handleGoogleOauthCallback(new Request("https://www.unearthself.xyz/api/oauth/google/callback?code=x&state=y")),
      );
      assert.equal(callback.status, 503);
      assert.deepEqual(await callback.json(), { error: "not configured" });
      const sender = await withStaff(cookie, ORIGIN, () => getChrisGmailSender({ email: STAFF_EMAIL }));
      assert.deepEqual(sender, { ok: false, error: "not configured" });
      const disconnected = await withStaff(cookie, ORIGIN, () => runDisconnectChrisGmail({ csrfToken: "unused" }));
      assert.deepEqual(disconnected, { ok: false, error: "not configured" });
      assert.equal(calls.length, 0);
    }
    clearGoogleEnv();
    process.env.GOOGLE_TOKEN_ENC_KEY = Buffer.alloc(16, 1).toString("base64");
    process.env.GOOGLE_OAUTH_CLIENT_ID = CLIENT_ID;
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = CLIENT_SECRET;
    assert.equal(readGoogleOauthConfig().ok, false);
  });

  test("a redirect URI is used only when it is the production callback", async () => {
    const cookie = await staffCookie();
    process.env.GOOGLE_OAUTH_REDIRECT_URI = GOOGLE_OAUTH_REDIRECT_URI;
    const allowed = await start(cookie);
    assert.equal(allowed.location.searchParams.get("redirect_uri"), GOOGLE_OAUTH_REDIRECT_URI);
    assert.equal(allowed.location.hostname, "accounts.google.com");

    delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    const fallback = await start(cookie);
    assert.equal(fallback.location.searchParams.get("redirect_uri"), GOOGLE_OAUTH_REDIRECT_URI);

    process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://evil.example/api/oauth/google/callback";
    calls = [];
    const started = await withStaff(cookie, ORIGIN, () => handleGoogleOauthStart());
    assert.equal(started.status, 503);
    assert.equal(started.headers.get("location"), null);
    const startedText = await started.text();
    assert.deepEqual(JSON.parse(startedText), { error: "misconfigured" });
    assert.equal(startedText.includes("evil.example"), false);
    const callback = await withStaff(cookie, ORIGIN, () =>
      handleGoogleOauthCallback(new Request("https://www.unearthself.xyz/api/oauth/google/callback?code=x&state=y")),
    );
    assert.equal(callback.status, 503);
    assert.equal(callback.headers.get("location"), null);
    const callbackText = await callback.text();
    assert.deepEqual(JSON.parse(callbackText), { error: "misconfigured" });
    assert.equal(callbackText.includes("evil.example"), false);
    const sender = await withStaff(cookie, ORIGIN, () => getChrisGmailSender({ email: STAFF_EMAIL }));
    assert.deepEqual(sender, { ok: false, error: "misconfigured" });
    const disconnected = await withStaff(cookie, ORIGIN, () => runDisconnectChrisGmail({ csrfToken: "unused" }));
    assert.deepEqual(disconnected, { ok: false, error: "misconfigured" });
    assert.equal(calls.length, 0);

    process.env.GOOGLE_OAUTH_REDIRECT_URI = `${GOOGLE_OAUTH_REDIRECT_URI}/`;
    const trailing = await withStaff(cookie, ORIGIN, () => handleGoogleOauthStart());
    assert.equal(trailing.status, 503);
    assert.equal(trailing.headers.get("location"), null);
    assert.deepEqual(await trailing.json(), { error: "misconfigured" });
  });

  test("start is refused without a staff session, including a bearer token", async () => {
    const response = await withStaff(undefined, ORIGIN, () => handleGoogleOauthStart(), {
      authorization: "Bearer hunter-write-token",
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Unauthorized" });
    assert.equal(calls.length, 0);
    const sender = await withStaff(undefined, ORIGIN, () => getChrisGmailSender({ email: STAFF_EMAIL }));
    assert.deepEqual(sender, { ok: false, error: "unauthorized" });
  });

  test("start uses PKCE, the fixed redirect URI, and only the Gmail send scopes", async () => {
    const cookie = await staffCookie();
    const { location, response } = await start(cookie);
    assert.equal(location.origin + location.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(location.searchParams.get("redirect_uri"), "https://www.unearthself.xyz/api/oauth/google/callback");
    assert.equal(location.searchParams.get("scope"), GOOGLE_OAUTH_SCOPES.join(" "));
    assert.equal(location.searchParams.get("access_type"), "online");
    assert.equal(location.searchParams.get("prompt"), "select_account consent");
    assert.equal(location.searchParams.get("login_hint"), CHRIS_GMAIL_ACCOUNT);
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    assert.equal(location.searchParams.get("response_type"), "code");
    assert.equal(location.searchParams.get("client_id"), CLIENT_ID);
    const pending = await redis.get<{ codeVerifier: string }>(googleOauthPendingKey(staffSessionBinding(cookie)));
    assert.ok(pending);
    const challenge = createHash("sha256").update(pending.codeVerifier).digest("base64url");
    assert.equal(location.searchParams.get("code_challenge"), challenge);
    assert.equal(location.href.includes(pending.codeVerifier), false);
    assert.equal(location.href.includes(CLIENT_SECRET), false);
    assert.equal(location.href.includes("access_type=offline"), false);
    const text = await response.text();
    assert.equal(text.includes(pending.codeVerifier), false);
  });

  test("the wrong email is refused and does not pin a sub", async () => {
    const cookie = await staffCookie();
    const { location } = await start(cookie);
    const response = await finish(cookie, location, { email: "other@example.com" });
    assert.equal(response.status, 303);
    const redirected = new URL(response.headers.get("location") ?? "");
    assert.equal(redirected.origin, "https://www.unearthself.xyz");
    assert.equal(redirected.searchParams.get("reason"), "email");
    await assertHides(response, [ACCESS, REFRESH, CLIENT_SECRET]);
    assert.equal(await redis.get(GOOGLE_GMAIL_SUB_KEY), null);
    assert.equal(await redis.get(GOOGLE_GMAIL_GRANT_KEY), null);
    assert.equal(calls.some((call) => call.url === "https://oauth2.googleapis.com/revoke"), true);
  });

  test("a different Google sub is refused after the first connect", async () => {
    const cookie = await staffCookie();
    const first = await start(cookie);
    const connected = await finish(cookie, first.location, { sub: "sub-pinned", accessToken: ACCESS });
    assert.equal(new URL(connected.headers.get("location") ?? "").searchParams.get("google"), "connected");
    const second = await start(cookie);
    const refused = await finish(cookie, second.location, {
      sub: "sub-other",
      accessToken: "ya29.second-access-token-must-not-replace",
    });
    assert.equal(new URL(refused.headers.get("location") ?? "").searchParams.get("reason"), "sub");
    const pin = await redis.get<{ sub: string }>(GOOGLE_GMAIL_SUB_KEY);
    assert.equal(pin?.sub, "sub-pinned");
    const grant = await redis.get<{ ciphertext: string }>(GOOGLE_GMAIL_GRANT_KEY);
    assert.ok(grant);
    const key = Buffer.from(ENC_KEY, "base64");
    assert.equal(decryptAccessToken(grant.ciphertext, key), ACCESS);
    assert.equal(JSON.stringify(grant).includes("ya29.second-access-token-must-not-replace"), false);
    await assertHides(refused, ["ya29.second-access-token-must-not-replace", ACCESS, CLIENT_SECRET]);
  });

  test("a stale grant needs reconnect and a fresh one can send", async () => {
    const cookie = await staffCookie();
    const begun = await start(cookie);
    const connected = await finish(cookie, begun.location);
    assert.equal(connected.status, 303);
    const stale = await redis.get<{ grantedAt: string; expiresAt: string }>(GOOGLE_GMAIL_GRANT_KEY);
    assert.ok(stale);
    stale.grantedAt = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    const reconnect = await withStaff(cookie, ORIGIN, () => getChrisGmailSender({ email: STAFF_EMAIL }));
    assert.deepEqual(reconnect, { ok: false, error: "reconnect" });
    assert.equal(JSON.stringify(reconnect).includes(ACCESS), false);

    stale.grantedAt = new Date(Date.now() - 29 * 60 * 1000).toISOString();
    const ready = await withStaff(cookie, ORIGIN, () => getChrisGmailSender({ email: STAFF_EMAIL }));
    assert.equal(ready.ok, true);
    if (!ready.ok) return;
    assert.equal(ready.sender.accountEmail, CHRIS_GMAIL_ACCOUNT);
    assert.equal(ready.sender.googleSub, "sub-chris");
    assert.equal(JSON.stringify(ready).includes(ACCESS), false);
    assert.equal("accessToken" in ready.sender, false);
    const before = calls.length;
    const sent = await ready.sender.sendRaw("raw-rfc822-base64url");
    assert.deepEqual(sent, { id: "msg-1", threadId: "thread-1" });
    const post = calls[before];
    assert.ok(post);
    assert.equal(post.url, GMAIL_SEND);
    assert.equal(post.method, "POST");
    assert.equal(post.authorization, `Bearer ${ACCESS}`);
    assert.deepEqual(JSON.parse(post.body), { raw: "raw-rfc822-base64url" });
  });

  test("the access token is never in a response body", async () => {
    const cookie = await staffCookie();
    const begun = await start(cookie);
    const connected = await finish(cookie, begun.location, { refreshToken: REFRESH });
    await assertHides(connected, [ACCESS, REFRESH, CLIENT_SECRET]);
    assert.equal((await connected.text()).includes(ACCESS), false);
    const sender = await withStaff(cookie, ORIGIN, () => getChrisGmailSender({ email: STAFF_EMAIL }));
    assert.equal(JSON.stringify(sender).includes(ACCESS), false);
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    assert.equal(issued.token.includes(ACCESS), false);
    const disconnected = await withStaff(cookie, ORIGIN, () => runDisconnectChrisGmail({ csrfToken: issued.token }));
    assert.deepEqual(disconnected, { ok: true });
    assert.equal(JSON.stringify(disconnected).includes(ACCESS), false);
    const grant = await redis.get(GOOGLE_GMAIL_GRANT_KEY);
    assert.equal(grant, null);
    assert.equal(JSON.stringify(grant ?? {}).includes(ACCESS), false);
  });

  test("CSRF is refused for the wrong origin, the wrong token, and a missing token", async () => {
    const cookie = await staffCookie();
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    const good = await withStaff(cookie, ORIGIN, () => verifyGoogleCsrf(issued.token));
    assert.deepEqual(good, { ok: true });
    const wrongOrigin = await withStaff(cookie, "https://evil.example", () => verifyGoogleCsrf(issued.token));
    assert.deepEqual(wrongOrigin, { ok: false, error: "csrf" });
    const missingOrigin = await withStaff(cookie, null, () => verifyGoogleCsrf(issued.token));
    assert.deepEqual(missingOrigin, { ok: false, error: "csrf" });
    const wrongToken = await withStaff(cookie, ORIGIN, () => verifyGoogleCsrf(`${issued.token}nope`));
    assert.deepEqual(wrongToken, { ok: false, error: "csrf" });
    const missingToken = await withStaff(cookie, ORIGIN, () => verifyGoogleCsrf(""));
    assert.deepEqual(missingToken, { ok: false, error: "csrf" });
    assert.equal(googleCsrfOriginAllowed("https://www.unearthself.xyz"), true);
    assert.equal(googleCsrfOriginAllowed("https://unearthself.xyz"), false);
    const other = await staffCookie("other-browser");
    const otherSession = await withStaff(other, ORIGIN, () => verifyGoogleCsrf(issued.token));
    assert.deepEqual(otherSession, { ok: false, error: "csrf" });
  });

  test("a state mismatch and a different staff session are refused", async () => {
    const cookie = await staffCookie("browser-a");
    const begun = await start(cookie);
    const mismatch = await finish(cookie, begun.location, { state: "not-the-stored-state" });
    assert.equal(new URL(mismatch.headers.get("location") ?? "").searchParams.get("reason"), "state");
    assert.equal(calls.some((call) => call.url === TOKEN_URL), false);
    assert.equal(await redis.get(GOOGLE_GMAIL_GRANT_KEY), null);
    await assertHides(mismatch, [ACCESS, CLIENT_SECRET]);

    const again = await start(cookie);
    const other = await staffCookie("browser-b");
    calls = [];
    const crossed = await finish(other, again.location);
    assert.equal(new URL(crossed.headers.get("location") ?? "").searchParams.get("reason"), "state");
    assert.equal(calls.some((call) => call.url === TOKEN_URL), false);
    assert.equal(await redis.get(GOOGLE_GMAIL_GRANT_KEY), null);
  });

  test("a nonce mismatch is refused and nothing is stored", async () => {
    const cookie = await staffCookie();
    const begun = await start(cookie);
    const response = await finish(cookie, begun.location, { nonce: "nonce-that-was-not-stored" });
    assert.equal(new URL(response.headers.get("location") ?? "").searchParams.get("reason"), "nonce");
    assert.equal(await redis.get(GOOGLE_GMAIL_GRANT_KEY), null);
    assert.equal(await redis.get(GOOGLE_GMAIL_SUB_KEY), null);
    await assertHides(response, [ACCESS, CLIENT_SECRET]);
  });

  test("disconnect deletes the grant, revokes it, and keeps the pinned sub", async () => {
    const cookie = await staffCookie();
    const begun = await start(cookie);
    await finish(cookie, begun.location, { refreshToken: REFRESH });
    const grant = await redis.get<{ ciphertext: string }>(GOOGLE_GMAIL_GRANT_KEY);
    assert.ok(grant);
    const plaintext = decryptAccessToken(grant.ciphertext, Buffer.from(ENC_KEY, "base64"));
    assert.equal(plaintext, ACCESS);
    assert.equal(JSON.stringify(grant).includes(ACCESS), false);
    assert.equal(JSON.stringify(grant).includes(REFRESH), false);
    const issued = await withStaff(cookie, ORIGIN, () => issueGoogleCsrfToken());
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    const refused = await withStaff(cookie, "https://evil.example", () => runDisconnectChrisGmail({ csrfToken: issued.token }));
    assert.deepEqual(refused, { ok: false, error: "csrf" });
    assert.ok(await redis.get(GOOGLE_GMAIL_GRANT_KEY));
    const before = calls.filter((call) => call.url === "https://oauth2.googleapis.com/revoke").length;
    const disconnected = await withStaff(cookie, ORIGIN, () => runDisconnectChrisGmail({ csrfToken: issued.token }));
    assert.deepEqual(disconnected, { ok: true });
    assert.equal(JSON.stringify(disconnected).includes(ACCESS), false);
    assert.equal(await redis.get(GOOGLE_GMAIL_GRANT_KEY), null);
    const pin = await redis.get<{ sub: string }>(GOOGLE_GMAIL_SUB_KEY);
    assert.equal(pin?.sub, "sub-chris");
    const revokes = calls.filter((call) => call.url === "https://oauth2.googleapis.com/revoke");
    assert.equal(revokes.length, before + 1);
    assert.equal(revokes.at(-1)?.body, new URLSearchParams({ token: ACCESS }).toString());
    const ttl = redis.sets.find((entry) => entry.key === GOOGLE_GMAIL_GRANT_KEY);
    assert.equal(ttl?.ex, 3500);
  });

  test("the stored grant TTL is capped at 60 minutes", async () => {
    const cookie = await staffCookie();
    const begun = await start(cookie);
    const response = await finish(cookie, begun.location, { expiresIn: 7200 });
    assert.equal(new URL(response.headers.get("location") ?? "").searchParams.get("google"), "connected");
    const ttl = redis.sets.filter((entry) => entry.key === GOOGLE_GMAIL_GRANT_KEY).at(-1);
    assert.equal(ttl?.ex, 60 * 60);
    const grant = await redis.get<{ grantedAt: string; expiresAt: string }>(GOOGLE_GMAIL_GRANT_KEY);
    assert.ok(grant);
    const life = Date.parse(grant.expiresAt) - Date.parse(grant.grantedAt);
    assert.equal(life, 60 * 60 * 1000);
  });

  test("the oauth routes call requireStaffSession and bot routes do not receive the grant", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const startRoute = readFileSync(join(root, "src/routes/api.oauth.google.start.ts"), "utf8");
    const callbackRoute = readFileSync(join(root, "src/routes/api.oauth.google.callback.ts"), "utf8");
    assert.match(startRoute, /requireStaffSession/);
    assert.match(callbackRoute, /requireStaffSession/);
    assert.match(startRoute, /handleGoogleOauthStart/);
    assert.match(callbackRoute, /handleGoogleOauthCallback/);
    const hunter = readdirSync(join(root, "src/routes")).filter((name) => name.startsWith("api.hunter"));
    for (const name of hunter) {
      const text = readFileSync(join(root, "src/routes", name), "utf8");
      assert.equal(text.includes("google-gmail-sender"), false);
      assert.equal(text.includes("google-oauth"), false);
      assert.equal(text.includes(GOOGLE_GMAIL_GRANT_KEY), false);
    }
  });

  test("mail APIs are only called from the Gmail sender and enquiry", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist" || name === ".vercel") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mjs|js)$/.test(name) && !name.endsWith(".test.ts") && !name.endsWith(".gen.ts")) files.push(path);
      }
    };
    walk(join(root, "src"));
    walk(join(root, "scripts"));
    const gmail = files.filter((path) => readFileSync(path, "utf8").includes("gmail.googleapis.com"));
    const resend = files.filter((path) => readFileSync(path, "utf8").includes("api.resend.com"));
    assert.deepEqual(
      gmail.map((path) => relative(root, path)),
      ["src/lib/google-gmail-sender.ts"],
    );
    assert.deepEqual(
      resend.map((path) => relative(root, path)),
      ["src/lib/enquiry.ts"],
    );
  });
});
