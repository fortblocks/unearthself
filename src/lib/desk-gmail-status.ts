/**
 * The leads desk's view of Chris's Google status (CO-10, spec §7.2).
 * Client-only: the server type in chris-gmail-desk.ts is unchanged. "unknown" means the status could not be
 * loaded, which must never read as "Not connected". When the server gains its own "unknown" state, this union
 * absorbs it with no change here.
 */

import type { ChrisGmailDeskStatus } from "./chris-gmail-desk.ts";

export type DeskGmailUnknown = {
  state: "unknown";
  label: "Google status unknown";
  reason: "storage" | "session" | "unexpected";
};

export type DeskGmailStatus = ChrisGmailDeskStatus | DeskGmailUnknown;

export const GMAIL_STATUS_UNKNOWN: DeskGmailUnknown = {
  state: "unknown",
  label: "Google status unknown",
  reason: "unexpected",
};

export const GMAIL_UNKNOWN_DETAIL = "Couldn't check Google. Refresh to try again.";

/** The open card's send-panel line for the same state (W7a): matches the status panel chip, never "Reconnect Google". */
export const GMAIL_UNKNOWN_CARD = "Google status unknown. Refresh the page to check again.";
