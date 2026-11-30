/**
 * Staff archive for the lead backlog.
 * Sets review to expired-unreviewed and stamps archivedOn.
 * Does not delete a card, does not write do-not-contact, and does not send mail.
 * The book is re-read after the backup and merged, so a Hunter write in between is kept.
 */

import { COCO_PREDRAFT_BY, readOutreachMap, type OutreachRecord } from "./hunter-outreach.ts";
import type { Company } from "./lead-score.ts";
import { edmontonToday } from "./lead-score.ts";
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
  archived: number;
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
export function leadIsArchived(company: { review?: string | null }) {
  return company.review === "expired-unreviewed" || company.review === "skipped";
}

export function companiesForLeadLists<T extends { review?: string | null }>(companies: readonly T[], showArchived: boolean): T[] {
  if (showArchived) return [...companies];
  return companies.filter((company) => !leadIsArchived(company));
}

/** Filed date, or the nightly batch date on older cards. Blank when neither is a date. */
export function cardFiledOn(company: { filedOn?: string; scoutBatch?: string }) {
  if (company.filedOn && /^\d{4}-\d{2}-\d{2}$/.test(company.filedOn)) return company.filedOn;
  if (company.scoutBatch && /^\d{4}-\d{2}-\d{2}$/.test(company.scoutBatch)) return company.scoutBatch;
  return "";
}

/** A send, a wording approval, or a queue that is not Coco's background draft. A stored draft is not a block. */
export function outreachBlocksArchive(record: OutreachRecord | null | undefined) {
  if (!record) return false;
  if (record.firstSentAt || (record.touches ?? 0) > 0 || record.sendApproved) return true;
  if (Object.values(record.drafts ?? {}).some((draft) => Boolean(draft?.sent))) return true;
  if (!record.queue?.queuedAt) return false;
  if (record.queue.queuedBy === COCO_PREDRAFT_BY) {
    const draft = record.drafts?.["1"];
    const hasDraft = Boolean(draft?.subject || draft?.body || draft?.editedSubject || draft?.editedBody);
    return !hasDraft;
  }
  return true;
}

export function archiveEligible(
  company: Company,
  record: OutreachRecord | null | undefined,
  today: string,
) {
  if ((company.review ?? "unreviewed") !== "unreviewed") return false;
  if (company.pipeline && SENT_PIPELINE.has(company.pipeline)) return false;
  const filed = cardFiledOn(company);
  if (!filed || filed >= today) return false;
  if (outreachBlocksArchive(record)) return false;
  return true;
}

export function countUnreviewedBefore(companies: readonly Company[], today: string) {
  return companies.filter((company) => {
    if ((company.review ?? "unreviewed") !== "unreviewed") return false;
    const filed = cardFiledOn(company);
    return Boolean(filed) && filed < today;
  }).length;
}

/**
 * Apply the backup onto a freshly read book.
 * A card that was approved, queued, or sent since the backup is left alone.
 * Cards Hunter added stay. No card is removed.
 */
export function mergeArchive(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  backup: ArchiveBackup,
  today: string,
): { companies: Company[]; archived: number } {
  const ids = new Set(backup.cards.map((card) => card.id));
  let archived = 0;
  const next = companies.map((company) => {
    if (!ids.has(company.id)) return company;
    if (!archiveEligible(company, records.get(company.id) ?? null, today)) return company;
    archived += 1;
    return { ...company, review: "expired-unreviewed" as const, archivedOn: today };
  });
  return { companies: next, archived };
}

/**
 * Put archived cards back to the review they had in the backup.
 * Approved cards, and anything queued or sent, stay. Other fields stay as they are now.
 * Missing cards are not invented. Nothing is deleted.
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
    if (company.review === "approved") return company;
    if (company.review !== "expired-unreviewed" || !company.archivedOn) return company;
    if (outreachBlocksArchive(records.get(company.id) ?? null)) return company;
    if (company.pipeline && SENT_PIPELINE.has(company.pipeline)) return company;
    restored += 1;
    const restoredCard: Company = { ...company, review: old.review ?? "unreviewed" };
    delete restoredCard.archivedOn;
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

async function writeMergedBook(book: LeadsBook, companies: Company[]) {
  await saveBook({ ...book, companies });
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
  const targets = first.book.companies.filter((company) =>
    archiveEligible(company, firstRecords.get(company.id) ?? null, today),
  );
  const backup: ArchiveBackup = {
    at,
    today,
    cards: targets.map((company) => ({ ...company })),
  };
  const backupKey = archiveBackupKey(at);
  await redis.set(backupKey, backup);
  if (redis.lpush) await redis.lpush(ARCHIVE_BACKUP_INDEX_KEY, backupKey);

  let archived = 0;
  let before = 0;
  let after = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await loadBook();
    if (fresh.storage !== "redis") throw new Error("Redis is not configured");
    const records = await readOutreachMap(redis);
    before = countUnreviewedBefore(fresh.book.companies, today);
    const merged = mergeArchive(fresh.book.companies, records, backup, today);
    archived = merged.archived;
    await writeMergedBook(fresh.book, merged.companies);
    const check = await loadBook();
    if (check.storage !== "redis") break;
    const checkRecords = await readOutreachMap(redis);
    after = countUnreviewedBefore(check.book.companies, today);
    const missed = backup.cards.filter((card) => {
      const current = check.book.companies.find((item) => item.id === card.id);
      if (!current) return false;
      if (!archiveEligible(current, checkRecords.get(current.id) ?? null, today)) return false;
      return current.review !== "expired-unreviewed" || !current.archivedOn;
    });
    if (missed.length === 0) break;
  }
  console.info(JSON.stringify({ leads: "archive", before, after, archived, backupKey }));
  return { before, after, archived, backupKey, backup };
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
    await writeMergedBook(fresh.book, merged.companies);
    const check = await loadBook();
    if (check.storage !== "redis") break;
    const checkRecords = await readOutreachMap(redis);
    const missed = mergeRestore(check.book.companies, checkRecords, backup).restored;
    if (missed === 0) break;
  }
  console.info(JSON.stringify({ leads: "restore", backupKey, restored }));
  return { restored, backupKey };
}
