/**
 * Staff delete for lead cards that have no completed Coco draft.
 * Removes the card from the book. Does not write a backup.
 * A card whose consent conflict, confirmation, or pending-review log is non-empty or unreadable stays.
 * Empty, readable logs leave with the card. They are not archived.
 * Does not touch archived cards, archive backup keys, do-not-contact, or outreach records.
 * The book is re-read and merged, so a card Hunter adds during the run stays.
 */

import { hasCompletedCocoDraft } from "./coco-draft.ts";
import { CONSENT_LOG_REMOVAL_REFUSED, ConsentLogRemovalError, consentLogBlocksRemoval } from "./consent-conflict.ts";
import { readOutreachMap, type OutreachRecord } from "./hunter-outreach.ts";
import { leadIsArchived } from "./lead-archive.ts";
import type { Company } from "./lead-score.ts";
import { getRedisClient, loadBook, saveBook, type LeadsBook } from "./leads-book.ts";

const SENT_PIPELINE = new Set(["sent", "replied", "booked", "won"]);

export type RemoveNoDraftResult = {
  removed: number;
  companies: string[];
  refused: string[];
  reason: string;
};

function sentOrApproved(company: Company, record: OutreachRecord | null) {
  if ((company.review ?? "unreviewed") === "approved") return true;
  if (company.pipeline && SENT_PIPELINE.has(company.pipeline)) return true;
  if (!record) return false;
  if (record.firstSentAt || (record.touches ?? 0) > 0 || record.sendApproved) return true;
  return Object.values(record.drafts ?? {}).some((draft) => Boolean(draft?.sent));
}

/** Non-archived, not sent, not approved, and no completed Coco draft. Filed date does not matter. */
export function removeNoDraftEligible(company: Company, record: OutreachRecord | null) {
  if (leadIsArchived(company)) return false;
  if (sentOrApproved(company, record)) return false;
  if (hasCompletedCocoDraft(company, record?.drafts)) return false;
  return true;
}

/**
 * Drop eligible targets from a freshly read book.
 * A card that is not in the original target set stays, including one Hunter added mid-run.
 * A target that was sent or approved since the first read stays.
 */
export function mergeRemoveNoDraft(
  companies: readonly Company[],
  records: ReadonlyMap<string, OutreachRecord>,
  targetIds: ReadonlySet<string>,
): { companies: Company[]; removed: Company[]; refused: Company[] } {
  const removed: Company[] = [];
  const refused: Company[] = [];
  const next = companies.filter((company) => {
    if (!targetIds.has(company.id)) return true;
    if (!removeNoDraftEligible(company, records.get(company.id) ?? null)) return true;
    if (consentLogBlocksRemoval(company)) {
      refused.push(company);
      return true;
    }
    removed.push(company);
    return false;
  });
  return { companies: next, removed, refused };
}

async function writeMergedBook(book: LeadsBook, companies: Company[], removeIds: readonly string[]) {
  await saveBook({ ...book, companies }, { removeIds });
}

export async function removeCardsWithNoCocoDraft(): Promise<RemoveNoDraftResult> {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const first = await loadBook();
  if (first.storage !== "redis") throw new Error("Redis is not configured");
  const firstRecords = await readOutreachMap(redis);
  const targetIds = new Set(
    first.book.companies
      .filter((company) => removeNoDraftEligible(company, firstRecords.get(company.id) ?? null))
      .map((company) => company.id),
  );

  let removed: Company[] = [];
  let refused: Company[] = [];
  let lockedRefusal: string[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await loadBook();
    if (fresh.storage !== "redis") throw new Error("Redis is not configured");
    const records = await readOutreachMap(redis);
    const merged = mergeRemoveNoDraft(fresh.book.companies, records, targetIds);
    try {
      await writeMergedBook(fresh.book, merged.companies, merged.removed.map((company) => company.id));
    } catch (error) {
      if (!(error instanceof ConsentLogRemovalError)) throw error;
      refused = merged.refused;
      lockedRefusal = error.names;
      break;
    }
    removed = merged.removed;
    refused = merged.refused;
    const check = await loadBook();
    if (check.storage !== "redis") break;
    const checkRecords = await readOutreachMap(redis);
    const stillThere = check.book.companies.some(
      (company) =>
        targetIds.has(company.id) &&
        removeNoDraftEligible(company, checkRecords.get(company.id) ?? null) &&
        !consentLogBlocksRemoval(company),
    );
    if (!stillThere) break;
  }

  const companies = removed.map((company) => company.org);
  const refusedNames = [...new Set([...refused.map((company) => company.org), ...lockedRefusal])];
  const reason =
    refusedNames.length === 0
      ? ""
      : lockedRefusal.length > 0
        ? `${CONSENT_LOG_REMOVAL_REFUSED} Nothing was saved.`
        : CONSENT_LOG_REMOVAL_REFUSED;
  console.info(
    JSON.stringify({
      leads: "remove-no-draft",
      removed: companies.length,
      companies,
      ...(reason ? { refused: refusedNames, reason } : {}),
    }),
  );
  return { removed: companies.length, companies, refused: refusedNames, reason };
}
