/**
 * Puts campaign rows back in the queue when they were marked worked and seen
 * but the lead book has no card for that domain.
 * Staff run this. Nothing in the cron, the build, or deploy calls it.
 * A dry run writes nothing. A real run writes only the campaign key.
 */

import { HUNTER_CAMPAIGN_KEY, loadCampaignState, type CampaignState } from "./hunter-campaign.ts";
import { edmontonToday, normalizeDomain } from "./lead-score.ts";
import { getRedisClient, LEADS_REMOVED_KEY, loadBook, parseRemovedCards, type RemovedCard } from "./leads-book.ts";

export type LostCardRow = {
  orgId: string;
  domain: string;
  name: string;
  queue: string;
  inSeenIds: boolean;
};

export type LostCardPlan = {
  workedRows: number;
  count: number;
  seenIdsRemoved: number;
  rows: LostCardRow[];
  skippedDeleted: LostCardRow[];
};

export type LostCardRecovery = LostCardPlan & {
  ok: true;
  mode: "dry-run" | "commit";
  wrote: boolean;
};

function rowOf(row: { id: string; domain: string; name: string; queue?: string }, seen: ReadonlySet<string>): LostCardRow {
  return {
    orgId: row.id,
    domain: normalizeDomain(row.domain),
    name: row.name,
    queue: row.queue ?? "",
    inSeenIds: seen.has(row.id),
  };
}

/** Worked campaign rows whose domain is not in the book. Tombstoned domains are listed and left alone. */
export function planLostCardRecovery(
  state: CampaignState,
  companies: readonly { domain?: string }[],
  removed: readonly RemovedCard[],
): LostCardPlan {
  const inBook = new Set(companies.map((company) => normalizeDomain(company.domain ?? "")).filter(Boolean));
  const deleted = new Set(removed.map((card) => normalizeDomain(card.domain)).filter(Boolean));
  const seen = new Set(state.seenIds);
  const worked = state.queued.filter((row) => row.status === "worked");
  const rows: LostCardRow[] = [];
  const skippedDeleted: LostCardRow[] = [];
  for (const row of worked) {
    const domain = normalizeDomain(row.domain);
    if (!domain || inBook.has(domain)) continue;
    const item = rowOf(row, seen);
    if (deleted.has(domain)) skippedDeleted.push(item);
    else rows.push(item);
  }
  return {
    workedRows: worked.length,
    count: rows.length,
    seenIdsRemoved: rows.filter((row) => row.inSeenIds).length,
    rows,
    skippedDeleted,
  };
}

/** Requeue only the planned rows. Other seen ids and other queue rows stay. */
export function applyLostCardRecovery(state: CampaignState, rows: readonly Pick<LostCardRow, "orgId">[]): CampaignState {
  const ids = new Set(rows.map((row) => row.orgId));
  if (ids.size === 0) return state;
  return {
    ...state,
    seenIds: state.seenIds.filter((id) => !ids.has(id)),
    queued: state.queued.map((row) => {
      if (!ids.has(row.id) || row.status !== "worked") return row;
      const note = "Requeued. The card was not in the book.";
      const inputs = row.inputs.includes(note) ? row.inputs : [...row.inputs, note];
      return { ...row, status: "queued" as const, inputs };
    }),
  };
}

export async function recoverLostCampaignCards(options: { commit?: boolean; now?: Date } = {}): Promise<LostCardRecovery> {
  const commit = options.commit === true;
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const today = edmontonToday(options.now ?? new Date());
  const readPlan = async () => {
    const loaded = await loadBook();
    const removed = parseRemovedCards(await redis.get<unknown>(LEADS_REMOVED_KEY));
    const state = loadCampaignState(await redis.get<unknown>(HUNTER_CAMPAIGN_KEY), today);
    return { state, plan: planLostCardRecovery(state, loaded.book.companies, removed) };
  };
  if (!commit) {
    const { plan } = await readPlan();
    return { ok: true, mode: "dry-run", wrote: false, ...plan };
  }
  const { state, plan } = await readPlan();
  const next = applyLostCardRecovery(state, plan.rows);
  await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(next));
  return { ok: true, mode: "commit", wrote: true, ...plan };
}
