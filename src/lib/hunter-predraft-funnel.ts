/**
 * One count line for a Hunter-to-Coco run.
 * Counts only. No card text, names, emails, or secrets.
 */

import type { PredraftFunnelCounts } from "./coco-predraft.ts";

export type HunterPredraftFunnel = PredraftFunnelCounts & {
  funnel: "hunter-predraft";
  filed: number;
  apolloSearched: number;
  apolloNoPerson: number;
  notBuyer: number;
  revealed: number;
  verifiedEmail: number;
  contactReady: number;
  /** Morning re-wake. Zero outside the 7:00 and 7:30 Edmonton slots. */
  rewakeCandidates: number;
  rewakeWoken: number;
  rewakeSkippedChecked: number;
  rewakeSkippedSent: number;
  rewakeSkippedOptedOut: number;
  rewakeSkippedDnc: number;
  rewakeSkippedArchived: number;
  rewakeSkippedBlocked: number;
  rewakeSkippedAlready: number;
  rewakeSkippedFailed: number;
};

function count(value: number) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

function dayStamp(value: string) {
  const day = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

export function emptyHunterPredraftFunnel(day: string): HunterPredraftFunnel {
  return {
    funnel: "hunter-predraft",
    day: dayStamp(day),
    filed: 0,
    apolloSearched: 0,
    apolloNoPerson: 0,
    notBuyer: 0,
    revealed: 0,
    verifiedEmail: 0,
    contactReady: 0,
    predraftConsidered: 0,
    outsideLookback: 0,
    checked: 0,
    noScore: 0,
    skipped: 0,
    expired: 0,
    notContactReady: 0,
    notOnDesk: 0,
    needsResearch: 0,
    cocoAlreadyAnswered: 0,
    cocoBlockReasons: 0,
    rejected: 0,
    sent: 0,
    hasDraft: 0,
    unsourced: 0,
    letterFailed: 0,
    voiceFailed: 0,
    capped: 0,
    drafted: 0,
    cocoWoken: 0,
    rewakeCandidates: 0,
    rewakeWoken: 0,
    rewakeSkippedChecked: 0,
    rewakeSkippedSent: 0,
    rewakeSkippedOptedOut: 0,
    rewakeSkippedDnc: 0,
    rewakeSkippedArchived: 0,
    rewakeSkippedBlocked: 0,
    rewakeSkippedAlready: 0,
    rewakeSkippedFailed: 0,
  };
}

/** The line that is safe to print. Known count fields only. */
export function hunterPredraftFunnelLine(line: HunterPredraftFunnel): HunterPredraftFunnel {
  return {
    funnel: "hunter-predraft",
    day: dayStamp(line.day),
    filed: count(line.filed),
    apolloSearched: count(line.apolloSearched),
    apolloNoPerson: count(line.apolloNoPerson),
    notBuyer: count(line.notBuyer),
    revealed: count(line.revealed),
    verifiedEmail: count(line.verifiedEmail),
    contactReady: count(line.contactReady),
    predraftConsidered: count(line.predraftConsidered),
    outsideLookback: count(line.outsideLookback),
    checked: count(line.checked),
    noScore: count(line.noScore),
    skipped: count(line.skipped),
    expired: count(line.expired),
    notContactReady: count(line.notContactReady),
    notOnDesk: count(line.notOnDesk),
    needsResearch: count(line.needsResearch),
    cocoAlreadyAnswered: count(line.cocoAlreadyAnswered),
    cocoBlockReasons: count(line.cocoBlockReasons),
    rejected: count(line.rejected),
    sent: count(line.sent),
    hasDraft: count(line.hasDraft),
    unsourced: count(line.unsourced),
    letterFailed: count(line.letterFailed),
    voiceFailed: count(line.voiceFailed),
    capped: count(line.capped),
    drafted: count(line.drafted),
    cocoWoken: count(line.cocoWoken),
    rewakeCandidates: count(line.rewakeCandidates),
    rewakeWoken: count(line.rewakeWoken),
    rewakeSkippedChecked: count(line.rewakeSkippedChecked),
    rewakeSkippedSent: count(line.rewakeSkippedSent),
    rewakeSkippedOptedOut: count(line.rewakeSkippedOptedOut),
    rewakeSkippedDnc: count(line.rewakeSkippedDnc),
    rewakeSkippedArchived: count(line.rewakeSkippedArchived),
    rewakeSkippedBlocked: count(line.rewakeSkippedBlocked),
    rewakeSkippedAlready: count(line.rewakeSkippedAlready),
    rewakeSkippedFailed: count(line.rewakeSkippedFailed),
  };
}

export function logHunterPredraftFunnel(line: HunterPredraftFunnel) {
  console.info(JSON.stringify(hunterPredraftFunnelLine(line)));
}
