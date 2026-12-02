/**
 * Morning re-wake for a Coco letter that is drafted and not checked.
 * The cron calls this on every tick. Only 7:00 and 7:30 America/Edmonton do the work.
 * The hunt's pause flag and working-hours gate do not apply. The kill switch does.
 * Nothing here sends mail.
 *
 * One claim per card, per Edmonton date, per slot:
 * unearth:coco:rewake:v1:{date}:{slot}:{cardId}
 * Tests install a fake Redis client. This module never opens a client of its own.
 */

import { predraftBlock, predraftWakeTarget, type PredraftGate } from "./coco-predraft.ts";
import { hunterKilled } from "./hunter-config.ts";
import { cocoBlockReasons, readOutreachMap, type OutreachRecord, type WakeFetch } from "./hunter-outreach.ts";
import type { HunterPredraftFunnel } from "./hunter-predraft-funnel.ts";
import { dncBlocks, type DncEntry } from "./hunter-phase.ts";
import { cocoRewakeSlot, edmontonClock, type CocoRewakeSlot } from "./hunter-time.ts";
import { getRedisClient, loadBook } from "./leads-book.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import type { Company } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";

export const COCO_REWAKE_KEY_PREFIX = "unearth:coco:rewake:v1:";

/** Long enough that a retry in the same half-hour still sees the claim. The next slot is a different key. */
export const COCO_REWAKE_TTL_SECONDS = 36 * 60 * 60;

const SENT_PIPELINE = new Set(["sent", "replied", "booked", "won"]);

/**
 * predraftBlock stops a first draft. A letter that is already drafted trips
 * cocoAlreadyAnswered or hasDraft, and an old filing trips outsideLookback.
 * Those are not reasons to skip the re-wake. These gates still are.
 */
const PREDRAFT_STOPS: ReadonlySet<PredraftGate> = new Set([
  "skipped",
  "notContactReady",
  "needsResearch",
  "cocoBlockReasons",
  "rejected",
  "sent",
]);

export type CocoRewakeSkipReason =
  | "checked"
  | "sent"
  | "optedOut"
  | "dnc"
  | "archived"
  | "blocked"
  | "already"
  | "failed";

export type CocoRewakeSkipped = Record<CocoRewakeSkipReason, number>;

export type CocoRewakeCounts = {
  candidates: number;
  woken: number;
  skipped: CocoRewakeSkipped;
};

export type CocoRewakeResult = CocoRewakeCounts & {
  day: string;
  slot: CocoRewakeSlot | null;
  killed: boolean;
};

type Wake = (cardId: string, fetchImpl?: WakeFetch) => Promise<{ called: boolean; status: number }>;

export function cocoRewakeKey(date: string, slot: CocoRewakeSlot, cardId: string) {
  return `${COCO_REWAKE_KEY_PREFIX}${date}:${slot}:${cardId}`;
}

function emptySkipped(): CocoRewakeSkipped {
  return {
    checked: 0,
    sent: 0,
    optedOut: 0,
    dnc: 0,
    archived: 0,
    blocked: 0,
    already: 0,
    failed: 0,
  };
}

function emptyCounts(): CocoRewakeCounts {
  return { candidates: 0, woken: 0, skipped: emptySkipped() };
}

function letterSent(company: Company, record: OutreachRecord | null) {
  if (company.pipeline && SENT_PIPELINE.has(company.pipeline)) return true;
  if (!record) return false;
  if (record.firstSentAt || record.sendApproved || (record.touches ?? 0) > 0) return true;
  return Object.values(record.drafts ?? {}).some((draft) => Boolean(draft?.sent));
}

/** Coco posted the letter. Checked is a later status. Pending, with or without a site predraft, is not this letter. */
function cocoLetterDrafted(company: Company, record: OutreachRecord | null) {
  if (company.cocoDraft === "drafted") return true;
  return Boolean(record?.events.some((event) => event.type === "drafted"));
}

/**
 * Wake, ignore, or one skip reason.
 * Checked is a skip. A card that is not drafted is ignored.
 * predraftBlock's already-drafted and lookback gates do not stop the wake.
 * DNC, a send, an opt-out, an archive, and a blocked card do.
 */
export function rewakeDisposition(
  company: Company,
  records: ReadonlyMap<string, OutreachRecord>,
  dnc: DncEntry[],
  today: string,
): "wake" | "ignore" | CocoRewakeSkipReason {
  if (isTestCard(company)) return "ignore";
  if (company.cocoDraft === "checked") return "checked";
  const record = records.get(company.id) ?? null;
  if (!cocoLetterDrafted(company, record)) return "ignore";
  if ((company.archivedOn ?? "").trim()) return "archived";
  if (record?.optedOutAt) return "optedOut";
  if (letterSent(company, record)) return "sent";
  if (dncBlocks(dnc, company.domain, company.email, today)) return "dnc";
  if (record?.bouncedAt) return "blocked";
  if (cocoBlockReasons(company, record, dnc, today).length > 0) return "blocked";
  const gate = predraftBlock(company, records, dnc, today);
  if (gate && PREDRAFT_STOPS.has(gate)) return "blocked";
  return "wake";
}

function applyFunnel(funnel: HunterPredraftFunnel, counts: CocoRewakeCounts) {
  funnel.rewakeCandidates = counts.candidates;
  funnel.rewakeWoken = counts.woken;
  funnel.rewakeSkippedChecked = counts.skipped.checked;
  funnel.rewakeSkippedSent = counts.skipped.sent;
  funnel.rewakeSkippedOptedOut = counts.skipped.optedOut;
  funnel.rewakeSkippedDnc = counts.skipped.dnc;
  funnel.rewakeSkippedArchived = counts.skipped.archived;
  funnel.rewakeSkippedBlocked = counts.skipped.blocked;
  funnel.rewakeSkippedAlready = counts.skipped.already;
  funnel.rewakeSkippedFailed = counts.skipped.failed;
}

function logLine(day: string, slot: CocoRewakeSlot, killed: boolean, counts: CocoRewakeCounts) {
  return {
    coco: "rewake" as const,
    day,
    slot,
    killed,
    candidates: counts.candidates,
    woken: counts.woken,
    skipped: counts.skipped,
  };
}

function wokeOk(result: { called: boolean; status: number }) {
  return result.called && result.status >= 200 && result.status < 300;
}

/**
 * Re-wakes Coco for each drafted, unchecked card in this slot.
 * The claim is written only after the card passes the skips, and only through the Redis client
 * the caller already installed. A second call in the same slot finds the key and does not wake.
 */
export async function rewakeUncheckedCocoDrafts(options?: {
  now?: Date;
  funnel?: HunterPredraftFunnel;
  wake?: Wake;
  fetchImpl?: WakeFetch;
}): Promise<CocoRewakeResult> {
  const now = options?.now ?? new Date();
  const day = edmontonClock(now).date;
  const slot = cocoRewakeSlot(now);
  const quiet = { day, slot, killed: false, ...emptyCounts() };
  if (!slot) return quiet;
  if (hunterKilled()) {
    const counts = emptyCounts();
    console.info(JSON.stringify(logLine(day, slot, true, counts)));
    return { day, slot, killed: true, ...counts };
  }
  const redis = await getRedisClient();
  const counts = emptyCounts();
  if (!redis) {
    console.info(JSON.stringify(logLine(day, slot, false, counts)));
    return { day, slot, killed: false, ...counts };
  }
  const loaded = await loadBook();
  if (loaded.storage !== "redis") {
    console.info(JSON.stringify(logLine(day, slot, false, counts)));
    return { day, slot, killed: false, ...counts };
  }
  const dnc = await loadDoNotContact(redis);
  const records = await readOutreachMap(redis);
  const wake = options?.wake ?? predraftWakeTarget().wake;
  for (const company of loaded.book.companies) {
    const reason = rewakeDisposition(company, records, dnc, day);
    if (reason === "ignore") continue;
    if (reason !== "wake") {
      counts.skipped[reason] += 1;
      continue;
    }
    counts.candidates += 1;
    const key = cocoRewakeKey(day, slot, company.id);
    const claimed = await redis.set(key, JSON.stringify({ at: now.toISOString(), slot }), {
      nx: true,
      ex: COCO_REWAKE_TTL_SECONDS,
    });
    if (claimed !== "OK") {
      counts.skipped.already += 1;
      continue;
    }
    try {
      const result = await wake(company.id, options?.fetchImpl);
      if (wokeOk(result)) counts.woken += 1;
      else counts.skipped.failed += 1;
    } catch {
      counts.skipped.failed += 1;
    }
  }
  if (options?.funnel) applyFunnel(options.funnel, counts);
  console.info(JSON.stringify(logLine(day, slot, false, counts)));
  return { day, slot, killed: false, ...counts };
}
