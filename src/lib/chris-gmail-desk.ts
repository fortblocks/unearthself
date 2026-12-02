/**
 * Desk copy for Chris's Gmail send window.
 * This module is imported by the desk. It does not touch Node, KV, or the grant.
 */

export const CHRIS_GMAIL_STEP_UP_MS = 30 * 60 * 1000;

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

export function gmailSendWindowEnd(grant: { grantedAt: string; expiresAt: string }) {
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
