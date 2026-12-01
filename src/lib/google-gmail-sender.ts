/**
 * Chris's Gmail sender. Mail API calls for this feature live in this file.
 * Enquiry alerts stay in enquiry.ts. Nothing else posts to a mail API.
 * The access token is closed over for sendRaw and is not a property of the sender.
 */

import { createServerFn } from "@tanstack/react-start";
import type { GmailSender } from "./gmail-sender.ts";
import { getRedisClient } from "./leads-book.ts";
import {
  CHRIS_GMAIL_ACCOUNT,
  GOOGLE_GMAIL_GRANT_KEY,
  GOOGLE_GMAIL_SUB_KEY,
  decryptAccessToken,
  googleFetch,
  grantIsFresh,
  isStoredGmailGrant,
  readGoogleOauthConfig,
  requireBoundStaffSession,
  revokeGoogleAccessToken,
  verifyGoogleCsrf,
} from "./google-oauth.ts";

export { googleCsrfOriginAllowed, issueChrisGmailCsrf, issueGoogleCsrfToken, verifyGoogleCsrf } from "./google-oauth.ts";

const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

export type ChrisGmailSenderResult =
  | { ok: true; sender: GmailSender }
  | { ok: false; error: "reconnect" | "not configured" | "misconfigured" | "unauthorized" };

export type DisconnectChrisGmailResult =
  | { ok: true }
  | { ok: false; error: "not configured" | "misconfigured" | "unauthorized" | "csrf" | "unavailable" };

async function postChrisGmail(accessToken: string, rawRfc822Base64Url: string) {
  if (!rawRfc822Base64Url || rawRfc822Base64Url.length > 1_000_000) throw new Error("Gmail send failed");
  let response: Response;
  try {
    response = await googleFetch(GMAIL_SEND_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ raw: rawRfc822Base64Url }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Gmail send failed");
  }
  if (!response.ok) throw new Error("Gmail send failed");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Gmail send failed");
  }
  if (!body || typeof body !== "object") throw new Error("Gmail send failed");
  const row = body as { id?: unknown; threadId?: unknown };
  if (typeof row.id !== "string" || !row.id || typeof row.threadId !== "string" || !row.threadId) {
    throw new Error("Gmail send failed");
  }
  return { id: row.id, threadId: row.threadId };
}

export async function getChrisGmailSender(staffSession: { email: string }): Promise<ChrisGmailSenderResult> {
  let live: { email: string };
  try {
    live = await requireBoundStaffSession();
  } catch {
    return { ok: false, error: "unauthorized" };
  }
  if (staffSession.email !== live.email) return { ok: false, error: "unauthorized" };
  const config = readGoogleOauthConfig();
  if (!config.ok) return { ok: false, error: config.error };
  const redis = await getRedisClient();
  if (!redis) return { ok: false, error: "reconnect" };
  const stored = await redis.get<unknown>(GOOGLE_GMAIL_GRANT_KEY);
  const pin = await redis.get<unknown>(GOOGLE_GMAIL_SUB_KEY);
  if (!isStoredGmailGrant(stored) || !grantIsFresh(stored)) return { ok: false, error: "reconnect" };
  const pinnedSub =
    pin && typeof pin === "object" && typeof (pin as { sub?: unknown }).sub === "string"
      ? (pin as { sub: string }).sub
      : "";
  if (!pinnedSub || pinnedSub !== stored.googleSub || stored.accountEmail !== CHRIS_GMAIL_ACCOUNT) {
    return { ok: false, error: "reconnect" };
  }
  const accessToken = decryptAccessToken(stored.ciphertext, config.key);
  if (!accessToken) return { ok: false, error: "reconnect" };
  const sender: GmailSender = {
    accountEmail: stored.accountEmail,
    googleSub: stored.googleSub,
    sendRaw(rawRfc822Base64Url: string) {
      return postChrisGmail(accessToken, rawRfc822Base64Url);
    },
  };
  return { ok: true, sender };
}

export async function runDisconnectChrisGmail(data: { csrfToken: string }): Promise<DisconnectChrisGmailResult> {
  try {
    await requireBoundStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return { ok: false, error: "unauthorized" };
    return { ok: false, error: "unavailable" };
  }
  const config = readGoogleOauthConfig();
  if (!config.ok) return { ok: false, error: config.error };
  const csrf = await verifyGoogleCsrf(data.csrfToken);
  if (!csrf.ok) return { ok: false, error: csrf.error === "unauthorized" ? "unauthorized" : "csrf" };
  const redis = await getRedisClient();
  if (!redis?.del) return { ok: false, error: "unavailable" };
  const stored = await redis.get<unknown>(GOOGLE_GMAIL_GRANT_KEY);
  if (isStoredGmailGrant(stored)) {
    const accessToken = decryptAccessToken(stored.ciphertext, config.key);
    if (accessToken) await revokeGoogleAccessToken(accessToken);
  }
  await redis.del(GOOGLE_GMAIL_GRANT_KEY);
  console.info(JSON.stringify({ googleOauth: "disconnected" }));
  return { ok: true };
}

export const disconnectChrisGmail = createServerFn({ method: "POST" })
  .validator((data: { csrfToken?: string }) => ({
    csrfToken: typeof data?.csrfToken === "string" ? data.csrfToken : "",
  }))
  .handler(async ({ data }) => runDisconnectChrisGmail(data));
