/**
 * Staff archive for the lead backlog.
 * Sets review to expired-unreviewed and stamps archivedOn.
 * Does not delete a card, does not write do-not-contact, and does not send mail.
 * The book is re-read after the backup and merged, so a Hunter write in between is kept.
 */

import { cocoDraftBlocksBacklog } from "./coco-draft.ts";
import { leadIsArchived } from "./lead-list.ts";
import { COCO_PREDRAFT_BY, readOutreachMap, type OutreachRecord } from "./hunter-outreach.ts";
import type { Company } from "./lead-score.ts";
import { edmontonToday } from "./lead-score.ts";
import { recordReviewExpiry } from "./lead-outcomes.ts";
import { getRedisClient, loadBook, saveBook, type LeadsBook } from "./leads-book.ts";

export const ARCHIVE_BACKUP_PREFIX = "unearth:leads:archive-backup:";
export const ARCHIVE_BACKUP_INDEX_KEY = "unearth:leads:archive-backup-index";

const SENT_PIPELINE = new Set(["sent", "replied", "booked", "won"]);

export type ArchiveBackup = {
  at: string;
  today: string;
  cards: Company[];
};

export type ArchiveResult = {
  before: number;
  after: number;
  /** Newly archived from unreviewed, plus already expired cards that gained archivedOn. */
  archived: number;
  /** Cards whose review was unreviewed and is now expired-unreviewed. */
  fromUnreviewed: number;
  /** Cards that were already expired-unreviewed and had no archivedOn. */
  stampedExpired: number;
  backupKey: string;
  backup: ArchiveBackup;
};

export type RestoreResult = {
  restored: number;
  backupKey: string;
};

export function archiveBackupKey(at: string) {
  const stamp = at.replace(/[:]/g, "");
  return `${ARCHIVE_BACKUP_PREFIX}${stamp}`;
}

export function isArchiveBackupKey(key: string) {
  return key.startsWith(ARCHIVE_BACKUP_PREFIX) && key.length > ARCHIVE_BACKUP_PREFIX.length && !/[\s*]/.test(key);
}

/** Expired-unreviewed and skipped stay out of the working lists until the Archived toggle is on. */
export { companiesForLeadLists, leadIsArchived } from "./lead-list.ts";

/** Filed date, or the nightly batch date on older cards. Blank when neither is a date. */
export function cardFiledOn(company: { filedOn?: string; scoutBatch?: string }) {
  if (company.filedOn && /^\d{4}-\d{2}-\d{2}$/.test(company.filedOn)) return company.filedOn;
  if (company.scoutBatch && /^\d{4}-\d{2}-\d{2}$/.test(company.scoutBatch)) return company.scoutBatch;
  return "";
}

/** A send or an approved wording. A stored draft and any queue, including a stale predraft, do not block. */
function sentOrWordingBlocksArchive(record: OutreachRecord | null | undefined) {
  if (!record) return false;
  if (record.firstSentAt || (record.touches ?? 0) > 0 || record.sendApproved) return true;
  return Object.values(record.drafts ?? {}).some((draft) => Boolean(draft?.sent));
}

/** A send, a wording approval, or a queue that is not Coco's background draft. Restore and the expired stamp still use this. */
export function outreachBlocksArchive(record: OutreachRecord | null | undefined) {
  if (sentOrWordingBlocksArchive(record)) return true;
  if (!record?.queue?.queuedAt) return false;
  if (record.queue.queuedBy === COCO_PREDRAFT_BY) {
    const draft = record.drafts?.["1"];
    const hasDraft = Boolean(draft?.subject || draft?.body || draft?.editedSubject || draft?.editedBody);
    return !hasDraft;
  }
  return true;
}

function pipelineBlocksArchive(company: { pipeline?: string }) {
  return Boolean(company.pipeline && SENT_PIPELINE.has(company.pipeline));
}

/** Filed before today and still unreviewed, unless it was sent, wording-approved, or its review is approved. A card still waiting on Coco is not backlog. */
export function archiveEligible(
  company: Company,
  record: OutreachRecord | null | undefined,
  today: string,
) {
  if (cocoDraftBlocksBacklog(company)) return false;
  if (liveDraftBlocksArchive(record)) return false;
  if (company.review === "held") return false;
  if ((company.review ?? "unreviewed") !== "unreviewed") return false;
  if (pipelineBlocksArchive(company)) return false;
  const filed = cardFiledOn(company);
  if (!filed || filed >= today) return false;
  if (sentOrWordingBlocksArchive(record)) return false;
  return true;
}

/** Already expired, with no archive date, on any filed date. Queued and sent cards stay out. */
export function expiredNeedsStamp(company: Company, record: OutreachRecord | null | undefined) {
  if (cocoDraftBlocksBacklog(company)) return false;
  if (company.review !== "expired-unreviewed" || company.archivedOn) return false;
  if (pipelineBlocksArchive(company)) return false;
  if (outreachBlocksArchive(record)) return false;
  return true;
}

/** Same cards the archive will take: archiveEligible, plus expired cards that still need an archivedOn stamp. */
export function countArchiveBacklog(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  today: string,
) {
  return companies.filter((company) => {
    const record = records.get(company.id) ?? null;
    return archiveEligible(company, record, today) || expiredNeedsStamp(company, record);
  }).length;
}

/**
 * Apply the backup onto a freshly read book.
 * A card that was approved or sent since the backup is left alone.
 * Cards Hunter added stay. No card is removed.
 */
export function mergeArchive(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  backup: ArchiveBackup,
  today: string,
): { companies: Company[]; archived: number; fromUnreviewed: number; stampedExpired: number } {
  const ids = new Set(backup.cards.map((card) => card.id));
  let fromUnreviewed = 0;
  let stampedExpired = 0;
  const next = companies.map((company) => {
    if (!ids.has(company.id)) return company;
    const record = records.get(company.id) ?? null;
    if (archiveEligible(company, record, today)) {
      fromUnreviewed += 1;
      return { ...company, review: "expired-unreviewed" as const, archivedOn: today };
    }
    if (expiredNeedsStamp(company, record)) {
      stampedExpired += 1;
      return { ...company, review: "expired-unreviewed" as const, archivedOn: today };
    }
    return company;
  });
  return { companies: next, archived: fromUnreviewed + stampedExpired, fromUnreviewed, stampedExpired };
}

function liveDraftBlocksArchive(record: OutreachRecord | null | undefined) {
  if (!record?.drafts) return false;
  return Object.values(record.drafts).some((draft) => {
    if (!draft || draft.sent) return false;
    return Boolean(draft.subject || draft.body || draft.editedSubject || draft.editedBody);
  });
}

function restoreBlocked(company: Company, record: OutreachRecord | null | undefined) {
  if (company.review === "approved") return true;
  if (company.cocoDraft === "checked" || company.cocoDraft === "drafted" || company.cocoDraft === "pending") return true;
  if (liveDraftBlocksArchive(record)) return true;
  if (pipelineBlocksArchive(company)) return true;
  if (outreachBlocksArchive(record)) return true;
  return false;
}

/** Review and archivedOn already match the backup, so another write would change nothing. */
function matchesBackup(company: Company, old: Company) {
  if ((company.review ?? "unreviewed") !== (old.review ?? "unreviewed")) return false;
  if (old.archivedOn) return company.archivedOn === old.archivedOn;
  return !company.archivedOn;
}

/**
 * Put every backed-up card back to the review and archivedOn it had.
 * A card that has since been approved, queued, or sent stays as it is.
 * Other fields stay as they are now. Missing cards are not invented. Nothing is deleted.
 */
export function mergeRestore(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  backup: ArchiveBackup,
): { companies: Company[]; restored: number } {
  const prior = new Map(backup.cards.map((card) => [card.id, card]));
  let restored = 0;
  const next = companies.map((company) => {
    const old = prior.get(company.id);
    if (!old) return company;
    const record = records.get(company.id) ?? null;
    if (restoreBlocked(company, record) || matchesBackup(company, old)) return company;
    restored += 1;
    const restoredCard: Company = { ...company, review: old.review ?? "unreviewed" };
    if (old.archivedOn) restoredCard.archivedOn = old.archivedOn;
    else delete restoredCard.archivedOn;
    return restoredCard;
  });
  return { companies: next, restored };
}

function asBackup(raw: unknown): ArchiveBackup | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Partial<ArchiveBackup>;
  if (typeof row.at !== "string" || typeof row.today !== "string" || !Array.isArray(row.cards)) return null;
  const cards = row.cards.filter(
    (card): card is Company =>
      Boolean(card) && typeof card === "object" && typeof card.id === "string" && typeof card.org === "string",
  );
  return { at: row.at, today: row.today, cards };
}

async function writeMergedBook(book: LeadsBook, companies: Company[], releaseArchiveIds?: readonly string[]) {
  await saveBook({ ...book, companies }, releaseArchiveIds ? { releaseArchiveIds } : undefined);
}

export async function archiveUnreviewedBeforeToday(options?: { today?: string; now?: Date }): Promise<ArchiveResult> {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const now = options?.now ?? new Date();
  const today = options?.today ?? edmontonToday(now);
  const at = now.toISOString();
  const first = await loadBook();
  if (first.storage !== "redis") throw new Error("Redis is not configured");
  const firstRecords = await readOutreachMap(redis);
  const targets = first.book.companies.filter((company) => {
    const record = firstRecords.get(company.id) ?? null;
    return archiveEligible(company, record, today) || expiredNeedsStamp(company, record);
  });
  const backup: ArchiveBackup = {
    at,
    today,
    cards: targets.map((company) => ({ ...company })),
  };
  const backupKey = archiveBackupKey(at);
  await redis.set(backupKey, backup);
  if (redis.lpush) await redis.lpush(ARCHIVE_BACKUP_INDEX_KEY, backupKey);

  let archived = 0;
  let fromUnreviewed = 0;
  let stampedExpired = 0;
  let before = 0;
  let after = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await loadBook();
    if (fresh.storage !== "redis") throw new Error("Redis is not configured");
    const records = await readOutreachMap(redis);
    before = countArchiveBacklog(fresh.book.companies, records, today);
    const merged = mergeArchive(fresh.book.companies, records, backup, today);
    archived = merged.archived;
    fromUnreviewed = merged.fromUnreviewed;
    stampedExpired = merged.stampedExpired;
    await writeMergedBook(fresh.book, merged.companies);
    const check = await loadBook();
    if (check.storage !== "redis") break;
    const checkRecords = await readOutreachMap(redis);
    after = countArchiveBacklog(check.book.companies, checkRecords, today);
    const missed = backup.cards.filter((card) => {
      const current = check.book.companies.find((item) => item.id === card.id);
      if (!current) return false;
      const record = checkRecords.get(current.id) ?? null;
      if (!archiveEligible(current, record, today) && !expiredNeedsStamp(current, record)) return false;
      return current.review !== "expired-unreviewed" || !current.archivedOn;
    });
    if (missed.length === 0) break;
  }
  console.info(JSON.stringify({ leads: "archive", before, after, archived, fromUnreviewed, stampedExpired, backupKey }));
  const finalBook = await loadBook();
  if (finalBook.storage === "redis") {
    try {
      await recordReviewExpiry(first.book.companies, finalBook.book.companies, at);
    } catch (error) {
      console.error("[leads] outcome was not recorded", error instanceof Error ? error.name : "error");
    }
  }
  return { before, after, archived, fromUnreviewed, stampedExpired, backupKey, backup };
}

export async function readArchiveBackup(backupKey: string): Promise<ArchiveBackup> {
  if (!isArchiveBackupKey(backupKey)) throw new Error("Unknown backup");
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const backup = asBackup(await redis.get<unknown>(backupKey));
  if (!backup) throw new Error("Backup not found");
  return backup;
}

export async function restoreArchivedFromBackup(backupKey: string): Promise<RestoreResult> {
  const backup = await readArchiveBackup(backupKey);
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  let restored = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await loadBook();
    if (fresh.storage !== "redis") throw new Error("Redis is not configured");
    const records = await readOutreachMap(redis);
    const merged = mergeRestore(fresh.book.companies, records, backup);
    restored = merged.restored;
    await writeMergedBook(fresh.book, merged.companies, backup.cards.map((card) => card.id));
    const check = await loadBook();
    if (check.storage !== "redis") break;
    const checkRecords = await readOutreachMap(redis);
    const missed = mergeRestore(check.book.companies, checkRecords, backup).restored;
    if (missed === 0) break;
  }
  console.info(JSON.stringify({ leads: "restore", backupKey, restored }));
  return { restored, backupKey };
}
