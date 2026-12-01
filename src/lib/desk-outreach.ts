/**
 * Staff desk Preview and Send now.
 * The touch is the next unsent one. Follow-ups go through sendOutreachNow, which threads on the stored thread id.
 * This file does not call a mail host. sendOutreachNow is the only caller of sendRaw.
 */

import { createServerFn } from "@tanstack/react-start";
import { getChrisGmailSender } from "./google-gmail-sender.ts";
import { verifyGoogleCsrf } from "./google-oauth.ts";
import { readOutreachRecord } from "./hunter-outreach.ts";
import { getRedisClient } from "./leads-book.ts";
import {
  OutreachPreviewError,
  outreachSendRefusal,
  previewOutreach,
  sendOutreachNow,
  type OutreachSendResult,
} from "./outreach-send.ts";
import { requireStaffSession } from "./staff-session.ts";

export const RECONNECT_GOOGLE = "Reconnect Google";

export type DeskOutreachPreview =
  | {
      ok: true;
      to: string;
      from: string;
      subject: string;
      html: string;
      text: string;
      contentHash: string;
      touch: number;
      sendRefusal: string;
      sendRules: string[];
    }
  | { ok: false; reason: string };

export type DeskOutreachSend = OutreachSendResult & { notice?: string; sentAt?: string };

async function staffEmail() {
  try {
    return { ok: true as const, email: (await requireStaffSession()).email };
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return { ok: false as const, reason: "unauthorized" };
    }
    return { ok: false as const, reason: "unavailable" };
  }
}

export async function resolveDeskTouch(cardId: string): Promise<{ touch: number } | { touch: null; reason: string }> {
  const redis = await getRedisClient();
  if (!redis) return { touch: null, reason: "unavailable" };
  const record = await readOutreachRecord(redis, cardId);
  const touches = record?.touches ?? 0;
  if (touches >= 3) return { touch: null, reason: "touch" };
  return { touch: touches + 1 };
}

export async function runPreviewDeskOutreach(cardId: string): Promise<DeskOutreachPreview> {
  const session = await staffEmail();
  if (!session.ok) return { ok: false, reason: session.reason };
  const picked = await resolveDeskTouch(cardId);
  if (picked.touch == null) return { ok: false, reason: picked.reason };
  try {
    const preview = await previewOutreach(cardId, picked.touch);
    const refusal = await outreachSendRefusal({
      cardId,
      touch: picked.touch,
      contentHash: preview.contentHash,
    });
    return { ok: true, ...preview, touch: picked.touch, sendRefusal: refusal.reason, sendRules: refusal.rules };
  } catch (error) {
    const reason = error instanceof OutreachPreviewError ? error.reason : "draft";
    return { ok: false, reason };
  }
}

export async function runSendDeskOutreach(input: {
  cardId: string;
  contentHash: string;
  csrfToken: string;
}): Promise<DeskOutreachSend> {
  const refused = (reason: string, notice?: string): DeskOutreachSend => ({
    ok: false,
    result: "refused",
    reason,
    id: "",
    threadId: "",
    ...(notice ? { notice } : {}),
  });
  const session = await staffEmail();
  if (!session.ok) return refused(session.reason);
  const csrf = await verifyGoogleCsrf(input.csrfToken);
  if (!csrf.ok) return refused(csrf.error === "unauthorized" ? "unauthorized" : "csrf");
  const sender = await getChrisGmailSender({ email: session.email });
  if (!sender.ok) {
    if (sender.error === "reconnect") return refused("reconnect", RECONNECT_GOOGLE);
    return refused(sender.error);
  }
  const picked = await resolveDeskTouch(input.cardId);
  if (picked.touch == null) return refused(picked.reason);
  const result = await sendOutreachNow({
    cardId: input.cardId,
    touch: picked.touch,
    contentHash: input.contentHash,
    sender: sender.sender,
    actor: session.email,
  });
  if (!result.ok) return result;
  const redis = await getRedisClient();
  const record = redis ? await readOutreachRecord(redis, input.cardId) : null;
  return { ...result, sentAt: record?.lastSentAt ?? "" };
}

export const previewDeskOutreach = createServerFn({ method: "POST" })
  .validator((data: { cardId?: string }) => ({
    cardId: typeof data?.cardId === "string" ? data.cardId : "",
  }))
  .handler(async ({ data }) => runPreviewDeskOutreach(data.cardId));

export const sendDeskOutreach = createServerFn({ method: "POST" })
  .validator((data: { cardId?: string; contentHash?: string; csrfToken?: string }) => ({
    cardId: typeof data?.cardId === "string" ? data.cardId : "",
    contentHash: typeof data?.contentHash === "string" ? data.contentHash : "",
    csrfToken: typeof data?.csrfToken === "string" ? data.csrfToken : "",
  }))
  .handler(async ({ data }) => runSendDeskOutreach(data));
