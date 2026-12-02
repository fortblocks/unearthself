/**
 * Staff-session read of Chris's Gmail send window.
 * The access token is never read into this status and never returned.
 * Client routes do not import this module.
 */

import { requireStaffSession } from "./staff-session.ts";
import { getRedisClient } from "./leads-book.ts";
import { chrisGmailConnectedLabel, edmontonClock, gmailSendWindowEnd } from "./chris-gmail-desk.ts";
import {
  GOOGLE_GMAIL_GRANT_KEY,
  grantIsFresh,
  isStoredGmailGrant,
  readGoogleOauthConfig,
} from "./google-oauth.ts";

export async function readChrisGmailDeskStatus() {
  await requireStaffSession();
  const config = readGoogleOauthConfig();
  if (!config.ok) return { state: "not-configured" as const, label: "Not configured" as const };
  const redis = await getRedisClient();
  if (!redis) return { state: "not-connected" as const, label: "Not connected" as const };
  const stored = await redis.get<unknown>(GOOGLE_GMAIL_GRANT_KEY);
  if (!isStoredGmailGrant(stored) || !grantIsFresh(stored)) {
    return { state: "not-connected" as const, label: "Not connected" as const };
  }
  const end = gmailSendWindowEnd(stored);
  const until = end == null ? "" : edmontonClock(new Date(end));
  if (!until) return { state: "not-connected" as const, label: "Not connected" as const };
  return { state: "connected" as const, label: chrisGmailConnectedLabel(stored.accountEmail, until) };
}
