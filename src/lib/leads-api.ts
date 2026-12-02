/**
 * Client-safe leads server functions.
 * Top level imports nothing Node-only. Handlers load the server modules.
 */

import { createServerFn } from "@tanstack/react-start";
import type { CocoJoin } from "@/lib/hunter-outreach";
import type { LeadsBook } from "@/lib/leads-book";
import type { Company } from "@/lib/lead-score";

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
    const { loadBook, saveBook } = await import("@/lib/leads-book");
    await requireStaffSession();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") throw new Error("Redis is not configured");
    if (loaded.book.companies.length > 0) return loaded.book;
    const next: LeadsBook = { ...loaded.book, companies: data.companies };
    await saveBook(next);
    return next;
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
    const { DRAFT_REVISION, loadBook, saveBook } = await import("@/lib/leads-book");
    await requireStaffSession();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") throw new Error("Redis is not configured");
    const next: LeadsBook = {
      ...loaded.book,
      companies: data.companies,
      draftRevision: data.draftRevision === DRAFT_REVISION ? DRAFT_REVISION : loaded.book.draftRevision,
    };
    const submitted = new Set(data.companies.map((company) => company.id));
    const removeIds = loaded.book.companies.filter((company) => !submitted.has(company.id)).map((company) => company.id);
    await saveBook(next, { removeIds });
    return next;
  });

export const saveLeadsCompany = createServerFn({ method: "POST" })
  .validator((data: { company: Company; draftRevision?: number }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { DRAFT_REVISION, loadBook, saveBook, upsertCompany } = await import("@/lib/leads-book");
    await requireStaffSession();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") throw new Error("Redis is not configured");
    const next = upsertCompany(loaded.book, data.company);
    if (data.draftRevision === DRAFT_REVISION) next.draftRevision = DRAFT_REVISION;
    await saveBook(next);
    return next;
  });
