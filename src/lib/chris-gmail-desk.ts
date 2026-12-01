/**
 * Desk status for Chris's Gmail send window.
 * The access token is never read into this status and never returned.
 */

import { createServerFn } from "@tanstack/react-start";
import { requireStaffSession } from "./staff-session.ts";
import { getRedisClient } from "./leads-book.ts";
import {
  CHRIS_GMAIL_STEP_UP_MS,
  GOOGLE_GMAIL_GRANT_KEY,
  grantIsFresh,
  isStoredGmailGrant,
  readGoogleOauthConfig,
  type StoredGmailGrant,
} from "./google-oauth.ts";

export type ChrisGmailDeskStatus =
  | { state: "connected"; label: string }
  | { state: "not-connected"; label: "Not connected" }
  | { state: "not-configured"; label: "Not configured" };

export function edmontonClock(date: Date) {
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Edmonton",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  let hour = (parts.find((part) => part.type === "hour")?.value ?? "").replace(/\D/g, "");
  const minute = (parts.find((part) => part.type === "minute")?.value ?? "").replace(/\D/g, "");
  if (hour === "24") hour = "00";
  if (hour.length === 1) hour = `0${hour}`;
  if (hour.length !== 2 || minute.length !== 2) return "";
  return `${hour}:${minute}`;
}

export function chrisGmailConnectedLabel(accountEmail: string, until: string) {
  return `Google connected as ${accountEmail}, send window open until ${until} (Edmonton)`;
}

export function gmailSendWindowEnd(grant: Pick<StoredGmailGrant, "grantedAt" | "expiresAt">) {
  const grantedAt = Date.parse(grant.grantedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  if (!Number.isFinite(grantedAt) || !Number.isFinite(expiresAt)) return null;
  return Math.min(grantedAt + CHRIS_GMAIL_STEP_UP_MS, expiresAt);
}

export function sentDeskLine(at: string) {
  const clock = edmontonClock(new Date(at));
  if (!clock) return "";
  return `Sent ${clock}`;
}

export async function readChrisGmailDeskStatus(): Promise<ChrisGmailDeskStatus> {
  await requireStaffSession();
  const config = readGoogleOauthConfig();
  if (!config.ok) return { state: "not-configured", label: "Not configured" };
  const redis = await getRedisClient();
  if (!redis) return { state: "not-connected", label: "Not connected" };
  const stored = await redis.get<unknown>(GOOGLE_GMAIL_GRANT_KEY);
  if (!isStoredGmailGrant(stored) || !grantIsFresh(stored)) {
    return { state: "not-connected", label: "Not connected" };
  }
  const end = gmailSendWindowEnd(stored);
  const until = end == null ? "" : edmontonClock(new Date(end));
  if (!until) return { state: "not-connected", label: "Not connected" };
  return { state: "connected", label: chrisGmailConnectedLabel(stored.accountEmail, until) };
}

export const getChrisGmailDeskStatus = createServerFn({ method: "GET" }).handler(async () => readChrisGmailDeskStatus());
