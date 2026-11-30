import { createServerFn } from "@tanstack/react-start";
import { cocoWebhookEnv, readCocoWakeFailures } from "@/lib/coco-wake";
import {
  archiveUnreviewedBeforeToday,
  readArchiveBackup,
  restoreArchivedFromBackup,
  type ArchiveBackup,
  type ArchiveResult,
  type RestoreResult,
} from "@/lib/lead-archive";
import { removeCardsWithNoCocoDraft, type RemoveNoDraftResult } from "@/lib/lead-remove";
import {
  clampMorningCount,
  DRAFT_REVISION,
  loadBook,
  saveBook,
  upsertCompany,
  type LeadsBook,
} from "@/lib/leads-book";
import { readCocoDesk, type CocoJoin } from "@/lib/hunter-outreach";
import { requireStaffSession } from "@/lib/staff-session";
import type { Company } from "@/lib/lead-score";

export type LeadsLoad =
  | { storage: "redis"; book: LeadsBook; coco: Record<string, CocoJoin>; wakeFailures: number; webhookReady: boolean }
  | { storage: "browser"; book: null; coco: Record<string, CocoJoin>; wakeFailures: number; webhookReady: boolean };

async function wakeReport() {
  const [wakeFailures, webhook] = await Promise.all([
    readCocoWakeFailures().catch(() => 0),
    Promise.resolve(cocoWebhookEnv()),
  ]);
  return { wakeFailures, webhookReady: webhook.ready };
}

export const getLeadsBook = createServerFn({ method: "GET" }).handler(async (): Promise<LeadsLoad> => {
  await requireStaffSession();
  const loaded = await loadBook();
  const wake = await wakeReport();
  if (loaded.storage === "browser") return { storage: "browser", book: null, coco: {}, ...wake };
  let coco: Record<string, CocoJoin> = {};
  try {
    coco = await readCocoDesk(loaded.book.companies);
  } catch (error) {
    console.error("[leads] outreach join was not read", error instanceof Error ? error.name : "error");
  }
  return { storage: "redis", book: loaded.book, coco, ...wake };
});

export const archiveUnreviewedLeads = createServerFn({ method: "POST" }).handler(async (): Promise<ArchiveResult> => {
  await requireStaffSession();
  return archiveUnreviewedBeforeToday();
});

export const restoreArchivedLeads = createServerFn({ method: "POST" })
  .validator((data: { backupKey: string }) => data)
  .handler(async ({ data }): Promise<RestoreResult> => {
    await requireStaffSession();
    return restoreArchivedFromBackup(data.backupKey);
  });

export const removeNoDraftLeads = createServerFn({ method: "POST" }).handler(async (): Promise<RemoveNoDraftResult> => {
  await requireStaffSession();
  return removeCardsWithNoCocoDraft();
});

export const downloadArchiveBackup = createServerFn({ method: "POST" })
  .validator((data: { backupKey: string }) => data)
  .handler(async ({ data }): Promise<ArchiveBackup> => {
    await requireStaffSession();
    return readArchiveBackup(data.backupKey);
  });

export const importLeadsCompanies = createServerFn({ method: "POST" })
  .validator((data: { companies: Company[] }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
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
    await requireStaffSession();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") throw new Error("Redis is not configured");
    const next: LeadsBook = {
      ...loaded.book,
      companies: data.companies,
      draftRevision: data.draftRevision === DRAFT_REVISION ? DRAFT_REVISION : loaded.book.draftRevision,
    };
    await saveBook(next);
    return next;
  });

export const saveLeadsCompany = createServerFn({ method: "POST" })
  .validator((data: { company: Company; draftRevision?: number }) => data)
  .handler(async ({ data }): Promise<LeadsBook> => {
    await requireStaffSession();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") throw new Error("Redis is not configured");
    const next = upsertCompany(loaded.book, data.company);
    if (data.draftRevision === DRAFT_REVISION) next.draftRevision = DRAFT_REVISION;
    await saveBook(next);
    return next;
  });
