/**
 * Client-safe leads server functions.
 * Top level imports nothing Node-only. Handlers load the server modules.
 */

import { createServerFn } from "@tanstack/react-start";
import type { CocoJoin } from "@/lib/hunter-outreach";
import type { LeadsBook } from "@/lib/leads-book";
import type { Company } from "@/lib/lead-score";

export type SaveLeadConsentResult =
  | { ok: true; book: LeadsBook }
  | { ok: false; field: string }
  | { ok: false; reason: "changed, reload" }
  | { ok: false; error: string };

export type LeadsLoad =
  | { storage: "redis"; book: LeadsBook; coco: Record<string, CocoJoin>; wakeFailures: number; webhookReady: boolean }
  | { storage: "browser"; book: null; coco: Record<string, CocoJoin>; wakeFailures: number; webhookReady: boolean };

export const getLeadsBook = createServerFn({ method: "GET" }).handler(async (): Promise<LeadsLoad> => {
  const { requireStaffSession } = await import("@/lib/staff-session");
  const { loadBook } = await import("@/lib/leads-book");
  const { readCocoDesk } = await import("@/lib/hunter-outreach");
  const { cocoWebhookEnv, readCocoWakeFailures } = await import("@/lib/coco-wake");
  await requireStaffSession();
  const loaded = await loadBook();
  const [wakeFailures, webhook] = await Promise.all([
    readCocoWakeFailures().catch(() => 0),
    Promise.resolve(cocoWebhookEnv()),
  ]);
  const wake = { wakeFailures, webhookReady: webhook.ready };
  if (loaded.storage === "browser") return { storage: "browser", book: null, coco: {}, ...wake };
  let coco: Record<string, CocoJoin> = {};
  try {
    coco = await readCocoDesk(loaded.book.companies);
  } catch (error) {
    console.error("[leads] outreach join was not read", error instanceof Error ? error.name : "error");
  }
  return { storage: "redis", book: loaded.book, coco, ...wake };
});

export const importLeadsCompanies = createServerFn({ method: "POST" })
  .validator((data: { companies: Company[] }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { importLeadsCompaniesBook } = await import("@/lib/leads-book");
    const session = await requireStaffSession();
    return importLeadsCompaniesBook(data.companies, session.email);
  });

export const setLeadsMorningCount = createServerFn({ method: "POST" })
  .validator((data: { morningCount: number }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { clampMorningCount, loadBook, saveBook } = await import("@/lib/leads-book");
    await requireStaffSession();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") throw new Error("Redis is not configured");
    const next: LeadsBook = { ...loaded.book, morningCount: clampMorningCount(data.morningCount) };
    await saveBook(next);
    return next;
  });

export const replaceLeadsCompanies = createServerFn({ method: "POST" })
  .validator((data: { companies: Company[]; draftRevision?: number }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { replaceLeadsCompaniesBook } = await import("@/lib/leads-book");
    const session = await requireStaffSession();
    return replaceLeadsCompaniesBook(data.companies, data.draftRevision, session.email);
  });

export const saveLeadsCompany = createServerFn({ method: "POST" })
  .validator((data: { company: Company; draftRevision?: number }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { saveLeadsCompanyBook } = await import("@/lib/leads-book");
    const session = await requireStaffSession();
    return saveLeadsCompanyBook(data.company, data.draftRevision, session.email);
  });

/**
 * Staff save of one card's consent record from the leads desk.
 * requireStaffSession runs inside saveLeadConsentRecord, the same check the other desk writers use.
 * The drawer that calls this is not part of this module.
 */
export const saveLeadConsent = createServerFn({ method: "POST" })
  .validator((data: { cardId?: unknown; consent?: unknown }) => ({
    cardId: typeof data?.cardId === "string" ? data.cardId : "",
    consent: data && typeof data === "object" ? data.consent : undefined,
  }))
  .handler(async ({ data }): Promise<SaveLeadConsentResult> => {
    const { saveLeadConsentRecord } = await import("@/lib/lead-consent-desk-server");
    return saveLeadConsentRecord(data);
  });

export const resolveLeadConsentConflict = createServerFn({ method: "POST" })
  .validator((data: { cardId?: unknown; conflictId?: unknown; resolution?: unknown; reason?: unknown }) => ({
    cardId: typeof data?.cardId === "string" ? data.cardId : "",
    conflictId: typeof data?.conflictId === "string" ? data.conflictId : "",
    resolution: typeof data?.resolution === "string" ? data.resolution : "",
    reason: typeof data?.reason === "string" ? data.reason : "",
  }))
  .handler(async ({ data }) => {
    const { resolveLeadConsentConflict: resolve } = await import("@/lib/lead-consent-desk-server");
    return resolve(data);
  });
