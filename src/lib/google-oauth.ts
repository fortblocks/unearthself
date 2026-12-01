/**
 * Chris's Google sign-in for Gmail send.
 * The access token stays encrypted in KV. It is never logged and never written
 * into a response. State, nonce, and the PKCE verifier are stored for the staff
 * session that started the flow. The redirect origin is the production site,
 * not a request header.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { getRedisClient, type LeadsRedis } from "./leads-book.ts";

export const CHRIS_GMAIL_ACCOUNT = "chris@unearthself.xyz";

/** Production origin. Never taken from Host, X-Forwarded-Host, or any other request header. */
export const UNEARTH_ORIGIN = "https://www.unearthself.xyz";

export const GOOGLE_OAUTH_REDIRECT_PATH = "/api/oauth/google/callback";

/** The only redirect URI this server will send to Google. */
export const GOOGLE_OAUTH_REDIRECT_URI = `${UNEARTH_ORIGIN}${GOOGLE_OAUTH_REDIRECT_PATH}`;

export const GOOGLE_OAUTH_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.send"] as const;

export const GOOGLE_OAUTH_PENDING_PREFIX = "unearth:google:oauth:pending:";
export const GOOGLE_GMAIL_SUB_KEY = "unearth:google:gmail:sub";
export const GOOGLE_GMAIL_GRANT_KEY = "unearth:google:gmail:grant";
export const GOOGLE_CSRF_PREFIX = "unearth:google:csrf:";

export const GOOGLE_GRANT_MAX_TTL_SECONDS = 60 * 60;
export const CHRIS_GMAIL_STEP_UP_MS = 30 * 60 * 1000;

export const GOOGLE_CSRF_ORIGIN = UNEARTH_ORIGIN;

const OAUTH_PENDING_TTL_SECONDS = 10 * 60;
const CSRF_TTL_SECONDS = 12 * 60 * 60;
const GRANT_AAD = Buffer.from("unearth:google:gmail:grant:v1");
const IV_BYTES = 12;
const TAG_BYTES = 16;

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

const STAFF_COOKIE = "us_desk";
const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

const ALLOWED_GRANTED_SCOPES = new Set<string>([
  ...GOOGLE_OAUTH_SCOPES,
  "https://www.googleapis.com/auth/userinfo.email",
]);

type OauthPending = { v: 1; state: string; nonce: string; codeVerifier: string };
type SubPin = { sub: string; pinnedAt: string };
type CsrfRecord = { token: string; issuedAt: string };

export type StoredGmailGrant = {
  v: 1;
  ciphertext: string;
  grantedAt: string;
  expiresAt: string;
  googleSub: string;
  accountEmail: string;
};

export type GoogleOauthConfig =
  | { ok: true; clientId: string; clientSecret: string; key: Buffer; redirectUri: string }
  | { ok: false; error: "not configured" | "misconfigured" };

let fetchOverride: typeof fetch | null = null;
let clockOverride: (() => number) | null = null;

/** Tests point token, revoke, and cert requests at a fake. Production uses global fetch. */
export function useGoogleFetchForTests(fetchImpl: typeof fetch | null) {
  fetchOverride = fetchImpl;
}

export function useGoogleClockForTests(clock: (() => number) | null) {
  clockOverride = clock;
}

export function googleFetch(input: string, init?: RequestInit) {
  return (fetchOverride ?? fetch)(input, init);
}

function nowMs() {
  return clockOverride ? clockOverride() : Date.now();
}

export function googleOauthRedirectUri() {
  return GOOGLE_OAUTH_REDIRECT_URI;
}

/**
 * GOOGLE_OAUTH_REDIRECT_URI is optional. Unset means the production callback.
 * A set value is used only when it is that same URL. Anything else is misconfigured,
 * and the value is not copied into a redirect or a response.
 */
export function readGoogleOauthRedirectUri(): { ok: true; redirectUri: string } | { ok: false; error: "misconfigured" } {
  const value = process.env.GOOGLE_OAUTH_REDIRECT_URI;
  if (typeof value !== "string" || value.length === 0) return { ok: true, redirectUri: GOOGLE_OAUTH_REDIRECT_URI };
  if (value === GOOGLE_OAUTH_REDIRECT_URI) return { ok: true, redirectUri: value };
  return { ok: false, error: "misconfigured" };
}

export function googleOauthPendingKey(sessionId: string) {
  return `${GOOGLE_OAUTH_PENDING_PREFIX}${sessionId}`;
}

export function googleCsrfKey(sessionId: string) {
  return `${GOOGLE_CSRF_PREFIX}${sessionId}`;
}

export function staffSessionBinding(cookie: string) {
  return createHash("sha256").update(`us_desk:${cookie}`).digest("hex");
}

function envString(name: string) {
  const value = process.env[name];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readEncKey() {
  const raw = envString("GOOGLE_TOKEN_ENC_KEY");
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) return null;
  return key;
}

export function readGoogleOauthConfig(): GoogleOauthConfig {
  const redirect = readGoogleOauthRedirectUri();
  if (!redirect.ok) return redirect;
  const clientId = envString("GOOGLE_OAUTH_CLIENT_ID");
  const clientSecret = envString("GOOGLE_OAUTH_CLIENT_SECRET");
  const key = readEncKey();
  if (!clientId || !clientSecret || !key) return { ok: false, error: "not configured" };
  return { ok: true, clientId, clientSecret, key, redirectUri: redirect.redirectUri };
}

function safeEqual(left: string, right: string) {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

function randomToken() {
  return randomBytes(32).toString("base64url");
}

function codeChallenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function encryptAccessToken(plaintext: string, key: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(GRANT_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64url");
}

export function decryptAccessToken(encoded: string, key: Buffer) {
  try {
    const buf = Buffer.from(encoded, "base64url");
    if (buf.length <= IV_BYTES + TAG_BYTES) return null;
    const iv = buf.subarray(0, IV_BYTES);
    const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = buf.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(GRANT_AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return plain || null;
  } catch {
    return null;
  }
}

function json(body: { error: string }, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

function redirectAdmin(params: Record<string, string>) {
  const url = new URL("/admin", UNEARTH_ORIGIN);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return new Response(null, { status: 303, headers: { location: url.toString(), ...NO_STORE } });
}

function sessionFailure(error: unknown) {
  if (error instanceof Error && error.message === "Unauthorized") return json({ error: "Unauthorized" }, 401);
  console.error("[google-oauth] staff session unavailable");
  return json({ error: "unavailable" }, 503);
}

export async function requireBoundStaffSession() {
  const { requireStaffSession } = await import("./staff-session.ts");
  const session = await requireStaffSession();
  const { getCookie } = await import("@tanstack/react-start/server");
  const cookie = getCookie(STAFF_COOKIE);
  if (!cookie) throw new Error("Unauthorized");
  return { email: session.email, sessionId: staffSessionBinding(cookie) };
}

function isPending(value: unknown): value is OauthPending {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<OauthPending>;
  return row.v === 1 && typeof row.state === "string" && typeof row.nonce === "string" && typeof row.codeVerifier === "string";
}

function isSubPin(value: unknown): value is SubPin {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<SubPin>;
  return typeof row.sub === "string" && row.sub.length > 0 && typeof row.pinnedAt === "string";
}

function isCsrfRecord(value: unknown): value is CsrfRecord {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<CsrfRecord>;
  return typeof row.token === "string" && row.token.length > 0 && typeof row.issuedAt === "string";
}

export function isStoredGmailGrant(value: unknown): value is StoredGmailGrant {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<StoredGmailGrant>;
  return (
    row.v === 1 &&
    typeof row.ciphertext === "string" &&
    typeof row.grantedAt === "string" &&
    typeof row.expiresAt === "string" &&
    typeof row.googleSub === "string" &&
    typeof row.accountEmail === "string"
  );
}

function grantTtlSeconds(expiresIn: unknown) {
  const value =
    typeof expiresIn === "number"
      ? expiresIn
      : typeof expiresIn === "string" && /^\d+$/.test(expiresIn)
        ? Number(expiresIn)
        : NaN;
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(Math.floor(value), GOOGLE_GRANT_MAX_TTL_SECONDS);
}

function scopesAccepted(scope: unknown) {
  if (scope == null || scope === "") return true;
  if (typeof scope !== "string") return false;
  const granted = scope.split(/\s+/).filter(Boolean);
  if (!granted.includes("https://www.googleapis.com/auth/gmail.send")) return false;
  return granted.every((item) => ALLOWED_GRANTED_SCOPES.has(item));
}

async function deleteKey(redis: LeadsRedis, key: string) {
  if (redis.del) await redis.del(key);
}

async function readJsonLimited(response: Response) {
  const text = await response.text();
  if (text.length > 32_000) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function revokeGoogleAccessToken(accessToken: string) {
  try {
    await googleFetch(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: accessToken }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    console.info(JSON.stringify({ googleOauth: "revoke failed" }));
  }
}

async function requestOrigin() {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    return getRequest().headers.get("origin");
  } catch {
    return null;
  }
}

export function googleCsrfOriginAllowed(origin: string | null | undefined) {
  return origin === GOOGLE_CSRF_ORIGIN;
}

export async function issueGoogleCsrfToken(): Promise<
  { ok: true; token: string } | { ok: false; error: "unauthorized" | "unavailable" }
> {
  let session: { sessionId: string };
  try {
    session = await requireBoundStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return { ok: false, error: "unauthorized" };
    return { ok: false, error: "unavailable" };
  }
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "unavailable" };
  const token = randomToken();
  await redis.set(googleCsrfKey(session.sessionId), { token, issuedAt: new Date(nowMs()).toISOString() }, { ex: CSRF_TTL_SECONDS });
  return { ok: true, token };
}

export async function verifyGoogleCsrf(token: string | null | undefined): Promise<
  { ok: true } | { ok: false; error: "csrf" | "unauthorized" }
> {
  let session: { sessionId: string };
  try {
    session = await requireBoundStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return { ok: false, error: "unauthorized" };
    return { ok: false, error: "csrf" };
  }
  if (!googleCsrfOriginAllowed(await requestOrigin())) return { ok: false, error: "csrf" };
  if (typeof token !== "string" || token.length === 0 || token.length > 512) return { ok: false, error: "csrf" };
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "csrf" };
  const stored = await redis.get<unknown>(googleCsrfKey(session.sessionId));
  if (!isCsrfRecord(stored) || !safeEqual(stored.token, token)) return { ok: false, error: "csrf" };
  return { ok: true };
}

export const issueChrisGmailCsrf = createServerFn({ method: "GET" }).handler(async () => issueGoogleCsrfToken());

export async function handleGoogleOauthStart() {
  let session: { sessionId: string };
  try {
    session = await requireBoundStaffSession();
  } catch (error) {
    return sessionFailure(error);
  }
  const config = readGoogleOauthConfig();
  if (!config.ok) return json({ error: config.error }, 503);
  const redis = await getRedisClient();
  if (!redis) return json({ error: "unavailable" }, 503);

  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken();
  const pending: OauthPending = { v: 1, state, nonce, codeVerifier };
  await redis.set(googleOauthPendingKey(session.sessionId), pending, { ex: OAUTH_PENDING_TTL_SECONDS });

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: GOOGLE_OAUTH_SCOPES.join(" "),
    state,
    nonce,
    code_challenge: codeChallenge(codeVerifier),
    code_challenge_method: "S256",
    access_type: "online",
    prompt: "select_account consent",
    login_hint: CHRIS_GMAIL_ACCOUNT,
  });
  return new Response(null, {
    status: 302,
    headers: { location: `${GOOGLE_AUTH_URL}?${params.toString()}`, ...NO_STORE },
  });
}

type ExchangeResult =
  | { ok: true; accessToken: string; idToken: string; ttlSeconds: number }
  | { ok: false; error: "token" | "scope" };

async function exchangeCode(
  config: Extract<GoogleOauthConfig, { ok: true }>,
  code: string,
  codeVerifier: string,
): Promise<ExchangeResult> {
  let response: Response;
  try {
    response = await googleFetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, error: "token" };
  }
  if (!response.ok) return { ok: false, error: "token" };
  const payload = await readJsonLimited(response);
  if (!payload || typeof payload !== "object") return { ok: false, error: "token" };
  const row = payload as Record<string, unknown>;
  const accessToken = typeof row.access_token === "string" ? row.access_token : "";
  if (!scopesAccepted(row.scope)) {
    if (accessToken) await revokeGoogleAccessToken(accessToken);
    return { ok: false, error: "scope" };
  }
  const ttlSeconds = grantTtlSeconds(row.expires_in);
  const idToken = typeof row.id_token === "string" ? row.id_token : "";
  if (!accessToken || accessToken.length > 4096 || /[\r\n]/.test(accessToken) || !idToken || idToken.length > 16_000 || !ttlSeconds) {
    return { ok: false, error: "token" };
  }
  return { ok: true, accessToken, idToken, ttlSeconds };
}

type VerifiedId = { ok: true; email: string; sub: string } | { ok: false; error: "id_token" | "nonce" | "email" };

async function verifyGoogleIdToken(idToken: string, nonce: string, clientId: string): Promise<VerifiedId> {
  let jwks: JSONWebKeySet;
  try {
    const response = await googleFetch(GOOGLE_JWKS_URL, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { ok: false, error: "id_token" };
    const payload = await readJsonLimited(response);
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as { keys?: unknown }).keys)) {
      return { ok: false, error: "id_token" };
    }
    jwks = payload as JSONWebKeySet;
  } catch {
    return { ok: false, error: "id_token" };
  }

  let claims: Record<string, unknown>;
  try {
    const verified = await jwtVerify(idToken, createLocalJWKSet(jwks), {
      issuer: GOOGLE_ISSUERS,
      audience: clientId,
    });
    claims = verified.payload as Record<string, unknown>;
  } catch {
    return { ok: false, error: "id_token" };
  }

  const tokenNonce = typeof claims.nonce === "string" ? claims.nonce : "";
  if (!tokenNonce || !safeEqual(tokenNonce, nonce)) return { ok: false, error: "nonce" };
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (claims.email_verified !== true || email !== CHRIS_GMAIL_ACCOUNT) return { ok: false, error: "email" };
  const sub = typeof claims.sub === "string" ? claims.sub : "";
  if (!sub || sub.length > 255 || /[\r\n\u0000]/.test(sub)) return { ok: false, error: "id_token" };
  return { ok: true, email, sub };
}

async function pinSub(redis: LeadsRedis, sub: string) {
  const existing = await redis.get<unknown>(GOOGLE_GMAIL_SUB_KEY);
  if (isSubPin(existing)) return safeEqual(existing.sub, sub);
  const pin: SubPin = { sub, pinnedAt: new Date(nowMs()).toISOString() };
  const created = await redis.set(GOOGLE_GMAIL_SUB_KEY, pin, { nx: true });
  if (created) return true;
  const winner = await redis.get<unknown>(GOOGLE_GMAIL_SUB_KEY);
  return isSubPin(winner) && safeEqual(winner.sub, sub);
}

function boundedParam(value: string | null, max: number) {
  if (!value || value.length > max) return null;
  return value;
}

export async function handleGoogleOauthCallback(request: Request) {
  let session: { sessionId: string };
  try {
    session = await requireBoundStaffSession();
  } catch (error) {
    return sessionFailure(error);
  }
  const config = readGoogleOauthConfig();
  if (!config.ok) return json({ error: config.error }, 503);
  const redis = await getRedisClient();
  if (!redis) return json({ error: "unavailable" }, 503);

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return redirectAdmin({ google: "refused", reason: "state" });
  }
  if (url.searchParams.get("error")) return redirectAdmin({ google: "refused", reason: "denied" });

  const code = boundedParam(url.searchParams.get("code"), 2048);
  const state = boundedParam(url.searchParams.get("state"), 512);
  const pendingRaw = await redis.get<unknown>(googleOauthPendingKey(session.sessionId));
  await deleteKey(redis, googleOauthPendingKey(session.sessionId));
  const pending = isPending(pendingRaw) ? pendingRaw : null;
  if (!code || !state || !pending || !safeEqual(pending.state, state)) {
    return redirectAdmin({ google: "refused", reason: "state" });
  }

  const exchanged = await exchangeCode(config, code, pending.codeVerifier);
  if (!exchanged.ok) return redirectAdmin({ google: "refused", reason: exchanged.error });

  const verified = await verifyGoogleIdToken(exchanged.idToken, pending.nonce, config.clientId);
  if (!verified.ok) {
    await revokeGoogleAccessToken(exchanged.accessToken);
    return redirectAdmin({ google: "refused", reason: verified.error });
  }

  const pinned = await pinSub(redis, verified.sub);
  if (!pinned) {
    await revokeGoogleAccessToken(exchanged.accessToken);
    console.info(JSON.stringify({ googleOauth: "refused", reason: "sub" }));
    return redirectAdmin({ google: "refused", reason: "sub" });
  }

  const grantedAtMs = nowMs();
  const grant: StoredGmailGrant = {
    v: 1,
    ciphertext: encryptAccessToken(exchanged.accessToken, config.key),
    grantedAt: new Date(grantedAtMs).toISOString(),
    expiresAt: new Date(grantedAtMs + exchanged.ttlSeconds * 1000).toISOString(),
    googleSub: verified.sub,
    accountEmail: verified.email,
  };
  await redis.set(GOOGLE_GMAIL_GRANT_KEY, grant, { ex: exchanged.ttlSeconds });
  console.info(JSON.stringify({ googleOauth: "connected" }));
  return redirectAdmin({ google: "connected" });
}

export function grantIsFresh(grant: StoredGmailGrant, now = nowMs()) {
  const grantedAt = Date.parse(grant.grantedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  if (!Number.isFinite(grantedAt) || !Number.isFinite(expiresAt)) return false;
  if (now - grantedAt > CHRIS_GMAIL_STEP_UP_MS) return false;
  if (now >= expiresAt) return false;
  if (grant.accountEmail !== CHRIS_GMAIL_ACCOUNT) return false;
  return true;
}
