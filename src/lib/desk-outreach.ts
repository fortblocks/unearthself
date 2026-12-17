/**
 * Staff desk Preview and Send now.
 * The touch is the next unsent one. Follow-ups go through sendOutreachNow, which threads on the stored thread id.
 * This file does not call a mail host. sendOutreachNow is the only caller of sendRaw.
 */

import { edmontonClock } from "./chris-gmail-desk.ts";
import { CONSENT_CONFLICT_OPEN, CONSENT_LEGACY_UNSTAMPED, consentConflictsForSend, openConflicts } from "./consent-conflict.ts";
import { getChrisGmailSender } from "./google-gmail-sender.ts";
import { verifyGoogleCsrf } from "./google-oauth.ts";
import { readOutreachRecord } from "./hunter-outreach.ts";
import { LEADS_KEY, getRedisClient, parseBook } from "./leads-book.ts";
import {
  OutreachPreviewError,
  outreachSendRefusal,
  previewOutreach,
  logConflictSkip,
  sendOutreachCurrent,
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
      warning?: string;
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

const BULK_LIMIT = 200;
const BULK_STOP = new Set(["halt", "cap", "reconnect", "failed", "unknown"]);

export type DeskBulkItem = {
  cardId: string;
  ok: boolean;
  result: "sent" | "refused" | "failed" | "unknown" | "stopped";
  reason: string;
  id: string;
  threadId: string;
  notice: string;
  sentAt: string;
  line: string;
};

export type DeskBulkResult = {
  ok: boolean;
  stopped: boolean;
  stopReason: string;
  notice: string;
  results: DeskBulkItem[];
  blockedCount: number;
  blockedIds: string[];
};

async function conflictSkip(cardId: string): Promise<boolean> {
  const redis = await getRedisClient();
  if (!redis) return false;
  const book = parseBook(await redis.get<unknown>(LEADS_KEY));
  const card = book.companies.find((item) => item.id === cardId);
  if (!card) return false;
  return openConflicts(consentConflictsForSend(card)).length > 0;
}

function uniqueCardIds(ids: string[]) {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of ids) {
    const clean = id.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    unique.push(clean);
    if (unique.length >= BULK_LIMIT) break;
  }
  return unique;
}

function bulkLine(item: Pick<DeskBulkItem, "result" | "reason" | "id" | "notice" | "sentAt">) {
  if (item.result === "sent") {
    const clock = edmontonClock(new Date(item.sentAt));
    if (clock && item.id) return `Sent ${clock} ${item.id}`;
    if (item.id) return `Sent ${item.id}`;
    return "Sent";
  }
  if (item.result === "stopped" && item.reason === "halt") return "not sent (halt)";
  return item.notice || item.reason;
}

function bulkItem(
  cardId: string,
  result: OutreachSendResult["result"] | "stopped",
  reason: string,
  extra: { id?: string; threadId?: string; sentAt?: string; notice?: string } = {},
): DeskBulkItem {
  const notice = extra.notice ?? (reason === "reconnect" ? RECONNECT_GOOGLE : "");
  const item: DeskBulkItem = {
    cardId,
    ok: result === "sent",
    result,
    reason,
    id: extra.id ?? "",
    threadId: extra.threadId ?? "",
    notice,
    sentAt: result === "sent" ? (extra.sentAt ?? "") : "",
    line: "",
  };
  item.line = bulkLine(item);
  return item;
}

/**
 * Sends the selected cards one at a time through sendOutreachCurrent, which calls sendOutreachNow.
 * Halt, the daily cap, a failed or unknown send, and a revoked or expired Google grant stop the rest.
 * A compliance refusal is a skip. Any other refusal is recorded on that card and the batch continues.
 */
export async function runSendDeskOutreachAll(input: { cardIds: string[]; csrfToken: string }): Promise<DeskBulkResult> {
  const ids = uniqueCardIds(input.cardIds);
  const finish = (reason: string, results: DeskBulkItem[]): DeskBulkResult => {
    const blocked = results.filter(
      (item) => item.reason === CONSENT_CONFLICT_OPEN || item.reason === CONSENT_LEGACY_UNSTAMPED,
    );
    return {
      ok: results.some((item) => item.ok),
      stopped: BULK_STOP.has(reason),
      stopReason: reason,
      notice: reason === "reconnect" ? RECONNECT_GOOGLE : "",
      results,
      blockedCount: blocked.length,
      blockedIds: blocked.map((item) => item.cardId),
    };
  };
  const session = await staffEmail();
  if (!session.ok) return finish(session.reason, ids.map((cardId) => bulkItem(cardId, "stopped", session.reason)));
  const csrf = await verifyGoogleCsrf(input.csrfToken);
  if (!csrf.ok) {
    const reason = csrf.error === "unauthorized" ? "unauthorized" : "csrf";
    return finish(reason, ids.map((cardId) => bulkItem(cardId, "stopped", reason)));
  }

  const results: DeskBulkItem[] = [];
  let stopReason = "";
  for (const cardId of ids) {
    if (stopReason) {
      results.push(bulkItem(cardId, "stopped", stopReason));
      continue;
    }
    const sender = await getChrisGmailSender({ email: session.email });
    if (!sender.ok) {
      stopReason = sender.error === "reconnect" ? "reconnect" : sender.error;
      results.push(bulkItem(cardId, "stopped", stopReason));
      continue;
    }
    try {
      if (await conflictSkip(cardId)) {
        await logConflictSkip({
          cardId,
          actor: session.email,
          googleEmail: sender.sender.accountEmail,
          googleSub: sender.sender.googleSub,
        });
        results.push(bulkItem(cardId, "refused", CONSENT_CONFLICT_OPEN));
        continue;
      }
    } catch {
      await logConflictSkip({
        cardId,
        actor: session.email,
        googleEmail: sender.sender.accountEmail,
        googleSub: sender.sender.googleSub,
      });
      results.push(bulkItem(cardId, "refused", CONSENT_CONFLICT_OPEN));
      continue;
    }
    const picked = await resolveDeskTouch(cardId);
    const touch = picked.touch != null ? picked.touch : picked.reason === "touch" ? 3 : 0;
    const sent = await sendOutreachCurrent({
      cardId,
      touch,
      sender: sender.sender,
      actor: session.email,
    });
    let sentAt = "";
    if (sent.ok) {
      const redis = await getRedisClient();
      const record = redis ? await readOutreachRecord(redis, cardId) : null;
      sentAt = record?.lastSentAt ?? "";
    }
    if (sent.result === "failed" || sent.result === "unknown") stopReason = sent.result;
    else if (sent.reason === "halt" || sent.reason === "cap") stopReason = sent.reason;
    results.push(
      bulkItem(cardId, sent.result, sent.reason, {
        id: sent.id,
        threadId: sent.threadId,
        sentAt,
      }),
    );
  }
  return finish(stopReason, results);
}
