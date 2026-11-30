/**
 * Coco draft wake failures. The count is a number. The webhook settings are
 * reported as present or missing. Nothing here reads a secret out loud.
 */

import { getRedisClient } from "./leads-book.ts";

export const COCO_WAKE_FAILURE_KEY = "unearth:coco:wake-failures:v1";

export type CocoWebhookEnv = {
  url: boolean;
  key: boolean;
  header: boolean;
  ready: boolean;
};

/** Names only. The values stay in the environment. */
export function cocoWebhookEnv(): CocoWebhookEnv {
  const url = (process.env.COCO_DRAFT_WEBHOOK_URL ?? "").trim().length > 0;
  const key = (process.env.COCO_DRAFT_WEBHOOK_KEY ?? "").trim().length > 0;
  const header = (process.env.COCO_DRAFT_WEBHOOK_HEADER ?? "").trim();
  const headerOk = header.length > 0 && /^[A-Za-z0-9-]+$/.test(header);
  return { url, key, header: headerOk, ready: url && key && headerOk };
}

export async function noteCocoWakeFailure() {
  const redis = await getRedisClient();
  if (!redis) return;
  try {
    await redis.incr(COCO_WAKE_FAILURE_KEY);
  } catch {
    // The error log already names the card. A missed counter must not throw into the draft.
  }
}

export async function readCocoWakeFailures(): Promise<number> {
  const redis = await getRedisClient();
  if (!redis) return 0;
  try {
    const raw = await redis.get<string | number>(COCO_WAKE_FAILURE_KEY);
    const count = typeof raw === "number" ? raw : Number(raw ?? 0);
    if (!Number.isFinite(count) || count < 0) return 0;
    return Math.round(count);
  } catch {
    return 0;
  }
}
