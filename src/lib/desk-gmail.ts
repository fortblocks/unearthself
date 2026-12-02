/**
 * Client-safe desk server functions.
 * Top level imports nothing Node-only. Handlers load the server modules.
 */

import { createServerFn } from "@tanstack/react-start";
import type { ChrisGmailDeskStatus } from "./chris-gmail-desk.ts";

export type { ChrisGmailDeskStatus };

export const getChrisGmailDeskStatus = createServerFn({ method: "GET" }).handler(async (): Promise<ChrisGmailDeskStatus> => {
  const { readChrisGmailDeskStatus } = await import("./chris-gmail-desk-server.ts");
  return readChrisGmailDeskStatus();
});

export const issueChrisGmailCsrf = createServerFn({ method: "GET" }).handler(async () => {
  const { issueGoogleCsrfToken } = await import("./google-oauth.ts");
  return issueGoogleCsrfToken();
});

export const disconnectChrisGmail = createServerFn({ method: "POST" })
  .validator((data: { csrfToken?: string }) => ({
    csrfToken: typeof data?.csrfToken === "string" ? data.csrfToken : "",
  }))
  .handler(async ({ data }) => {
    const { runDisconnectChrisGmail } = await import("./google-gmail-sender.ts");
    return runDisconnectChrisGmail(data);
  });

export const previewDeskOutreach = createServerFn({ method: "POST" })
  .validator((data: { cardId?: string }) => ({
    cardId: typeof data?.cardId === "string" ? data.cardId : "",
  }))
  .handler(async ({ data }) => {
    const { runPreviewDeskOutreach } = await import("./desk-outreach.ts");
    return runPreviewDeskOutreach(data.cardId);
  });

export const sendDeskOutreach = createServerFn({ method: "POST" })
  .validator((data: { cardId?: string; contentHash?: string; csrfToken?: string }) => ({
    cardId: typeof data?.cardId === "string" ? data.cardId : "",
    contentHash: typeof data?.contentHash === "string" ? data.contentHash : "",
    csrfToken: typeof data?.csrfToken === "string" ? data.csrfToken : "",
  }))
  .handler(async ({ data }) => {
    const { runSendDeskOutreach } = await import("./desk-outreach.ts");
    return runSendDeskOutreach(data);
  });

export const sendDeskOutreachAll = createServerFn({ method: "POST" })
  .validator((data: { cardIds?: unknown; csrfToken?: unknown }) => ({
    cardIds: Array.isArray(data?.cardIds) ? data.cardIds.filter((id): id is string => typeof id === "string") : [],
    csrfToken: typeof data?.csrfToken === "string" ? data.csrfToken : "",
  }))
  .handler(async ({ data }) => {
    const { runSendDeskOutreachAll } = await import("./desk-outreach.ts");
    return runSendDeskOutreachAll(data);
  });
