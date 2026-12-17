/**
 * Wakes Archer for one card. The body is the card id only.
 * The URL, key, and header name stay in the environment:
 * ARCHER_RESEARCH_WEBHOOK_URL, ARCHER_RESEARCH_WEBHOOK_KEY, ARCHER_RESEARCH_WEBHOOK_HEADER.
 * A missing setting makes no call. This file does not set those values.
 */

import { alarmAuthorizationHeader } from "./hunter-phase.ts";
import type { WakeFetch } from "./hunter-outreach.ts";
import { loadBook } from "./leads-book.ts";
import { isTestCard } from "./test-card.ts";

export const ARCHER_WAKE_ENV = {
  url: "ARCHER_RESEARCH_WEBHOOK_URL",
  key: "ARCHER_RESEARCH_WEBHOOK_KEY",
  header: "ARCHER_RESEARCH_WEBHOOK_HEADER",
} as const;

const WEBHOOK_TIMEOUT_MS = 2500;

function archerWebhookReady() {
  const url = (process.env[ARCHER_WAKE_ENV.url] ?? "").trim();
  const key = (process.env[ARCHER_WAKE_ENV.key] ?? "").trim();
  const header = (process.env[ARCHER_WAKE_ENV.header] ?? "").trim();
  if (!url || !key || !header || !/^[A-Za-z0-9-]+$/.test(header)) return null;
  return { url, key, header };
}

/** True when the wake URL, key, and header name are all present. The values are not returned. */
export function archerWebhookConfigured() {
  return archerWebhookReady() !== null;
}

/**
 * The research wake sends the key as Authorization: Bearer.
 * A custom header name still carries the raw key, and Bearer is sent as well,
 * because the receiver that returned 401 checks Authorization, not the custom name.
 * The key is not logged.
 */
export function researchWakeHeaders(header: string, key: string): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const authorization = alarmAuthorizationHeader(key);
  if (/^authorization$/i.test(header)) {
    if (authorization) headers.Authorization = authorization;
    return headers;
  }
  headers[header] = key;
  if (authorization) headers.Authorization = authorization;
  return headers;
}

async function staffTestCard(cardId: string) {
  try {
    const loaded = await loadBook();
    const company = loaded.book.companies.find((item) => item.id === cardId);
    return Boolean(company && isTestCard(company));
  } catch {
    return false;
  }
}

/** Wakes Archer with the card id only. A missing setting makes no call. A staff test card is not woken. */
export async function wakeArcherResearch(cardId: string, fetchImpl?: WakeFetch) {
  if (await staffTestCard(cardId)) return { called: false, status: 0 };
  const ready = archerWebhookReady();
  if (!ready) return { called: false, status: 0 };
  const call = fetchImpl ?? fetch;
  try {
    const response = await call(ready.url, {
      method: "POST",
      headers: researchWakeHeaders(ready.header, ready.key),
      body: JSON.stringify({ cardId }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (response.status < 200 || response.status >= 300) {
      console.error(JSON.stringify({ webhook: "archer-research", cardId, status: response.status, reason: "http" }));
      return { called: true, status: response.status };
    }
    console.info(JSON.stringify({ webhook: "archer-research", cardId, status: response.status }));
    return { called: true, status: response.status };
  } catch {
    console.error(JSON.stringify({ webhook: "archer-research", cardId, status: 0, reason: "thrown" }));
    return { called: true, status: 0 };
  }
}
