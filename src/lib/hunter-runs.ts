/**
 * One line per Hunter run. Newest first. The list is capped at about 90 days of the minute cron.
 * Read only on the Bots page. Nothing here stores a secret.
 */

import { HUNTER_RUN_OPEN_KEY } from "./hunter-config.ts";
import type { HunterFunnel } from "./hunter-phase.ts";
import { edmontonToday } from "./lead-score.ts";
import { getRedisClient } from "./leads-book.ts";

export const HUNTER_RUNS_KEY = "unearth:hunter:runs:v1";
/** Kept at the old one-a-minute size, so the 30 minute cadence still has a long window. */
export const HUNTER_RUN_KEEP = 90 * 24 * 60;
/** Newest runs read when summing one Edmonton day. The cron is every 30 minutes, so a day fits. */
export const HUNTER_DAY_RUN_WINDOW = 80;

export type HunterRunName = "always-on" | "nightly";

export type HunterRunOutcome =
  | "fired"
  | "skipped-paused"
  | "skipped-killed"
  | "skipped-hours"
  | "skipped-not-4am"
  | "skipped-already-swept"
  | "skipped-target-met"
  | "capped-budget"
  | "capped-spend"
  | "skipped-busy"
  | "stopped-time"
  | "stopped-sweep"
  | "error";

export type HunterRunEntry = {
  at: string;
  run: HunterRunName;
  outcome: HunterRunOutcome;
  modelCalls: number;
  candidates: number;
  /** New rows this run. Not the day's contact-ready total. */
  cardsFiled: number;
  contactReady: number;
  apolloSearches: number;
  apolloReveals: number;
  error: string;
  model: string;
  alarms: string[];
  inputTokens: number;
  outputTokens: number;
  dollars: number | null;
  /** Stand-in dollars for calls with no cost field. Not actual spend. */
  estimatedDollars: number;
  funnel: HunterFunnel | null;
};

const OUTCOMES = new Set<HunterRunOutcome>([
  "fired",
  "skipped-paused",
  "skipped-killed",
  "skipped-hours",
  "skipped-not-4am",
  "skipped-already-swept",
  "skipped-target-met",
  "capped-budget",
  "capped-spend",
  "skipped-busy",
  "stopped-time",
  "stopped-sweep",
  "error",
]);

function count(value: number) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

export function hunterRunEntry(input: Omit<HunterRunEntry, "at" | "model" | "alarms" | "inputTokens" | "outputTokens" | "dollars" | "estimatedDollars" | "funnel"> & Partial<Pick<HunterRunEntry, "at" | "model" | "alarms" | "inputTokens" | "outputTokens" | "dollars" | "estimatedDollars" | "funnel">>): HunterRunEntry {
  return {
    at: input.at?.trim() || new Date().toISOString(),
    run: input.run,
    outcome: input.outcome,
    modelCalls: count(input.modelCalls),
    candidates: count(input.candidates),
    cardsFiled: count(input.cardsFiled),
    contactReady: count(input.contactReady),
    apolloSearches: count(input.apolloSearches),
    apolloReveals: count(input.apolloReveals),
    error: input.error.trim(),
    model: input.model?.trim() || "",
    alarms: Array.isArray(input.alarms) ? input.alarms.filter((item) => item.trim()).map((item) => item.trim()) : [],
    inputTokens: count(input.inputTokens ?? 0),
    outputTokens: count(input.outputTokens ?? 0),
    dollars: typeof input.dollars === "number" && Number.isFinite(input.dollars) ? input.dollars : null,
    estimatedDollars: typeof input.estimatedDollars === "number" && Number.isFinite(input.estimatedDollars) ? input.estimatedDollars : 0,
    funnel: input.funnel ?? null,
  };
}

export function parseHunterRun(raw: unknown): HunterRunEntry | null {
  const row = typeof raw === "string" ? safeJson(raw) : raw;
  if (!row || typeof row !== "object") return null;
  const record = row as Partial<HunterRunEntry>;
  if (record.run !== "always-on" && record.run !== "nightly") return null;
  if (!record.outcome || !OUTCOMES.has(record.outcome)) return null;
  return hunterRunEntry({
    at: typeof record.at === "string" ? record.at : "",
    run: record.run,
    outcome: record.outcome,
    modelCalls: Number(record.modelCalls ?? 0),
    candidates: Number(record.candidates ?? 0),
    cardsFiled: Number(record.cardsFiled ?? 0),
    contactReady: Number(record.contactReady ?? 0),
    apolloSearches: Number(record.apolloSearches ?? 0),
    apolloReveals: Number(record.apolloReveals ?? 0),
    error: typeof record.error === "string" ? record.error : "",
    model: typeof record.model === "string" ? record.model : "",
    alarms: Array.isArray(record.alarms) ? record.alarms.filter((item) => typeof item === "string") : [],
    inputTokens: Number(record.inputTokens ?? 0),
    outputTokens: Number(record.outputTokens ?? 0),
    dollars: typeof record.dollars === "number" ? record.dollars : null,
    estimatedDollars: typeof record.estimatedDollars === "number" ? record.estimatedDollars : 0,
    funnel: record.funnel ?? null,
  });
}

export type OpenRun = { run: HunterRunName; id: string; at: string };

export function parseOpenRun(raw: unknown): OpenRun | null {
  const row = typeof raw === "string" ? safeJson(raw) : raw;
  if (!row || typeof row !== "object") return null;
  const record = row as Partial<OpenRun>;
  if (record.run !== "always-on" && record.run !== "nightly") return null;
  if (!record.id || !record.at) return null;
  return { run: record.run, id: record.id, at: record.at };
}

export async function readUnfinishedRun(): Promise<OpenRun | null> {
  const redis = await getRedisClient();
  if (!redis) return null;
  return parseOpenRun(await redis.get(HUNTER_RUN_OPEN_KEY));
}

export async function markRunStarted(run: HunterRunName, id: string, at: string) {
  const redis = await getRedisClient();
  if (!redis) return;
  await redis.set(HUNTER_RUN_OPEN_KEY, JSON.stringify({ run, id, at }));
}

export async function clearRunStarted(id: string) {
  const redis = await getRedisClient();
  if (!redis) return;
  const open = parseOpenRun(await redis.get(HUNTER_RUN_OPEN_KEY));
  if (!open || open.id !== id) return;
  await redis.del?.(HUNTER_RUN_OPEN_KEY);
}

/** Counts for the run summary. No names, emails, or response bodies. */
export type HunterApolloSummary = {
  searches: number;
  reveals: number;
  verifiedEmails: number;
  contactReady: number;
  failures: Record<string, number>;
  note?: string;
  failed?: boolean;
};

export type HunterStageSource = "campaign-queue" | "new-page" | "xai" | "none";

/** One pass, with the reason a stage was empty or stopped. No names or emails. */
export type HunterPassStage = {
  pass: number;
  source: HunterStageSource;
  /** Campaign queue this pass drew. Empty when the pass did not draw a campaign queue. */
  queue: "cities" | "canada" | "us" | "";
  /** True when a Canada pass drew the other Canada queue after its own was empty. */
  fallThrough: boolean;
  drawn: number;
  verifyInput: number;
  modelCalls: number;
  verified: number;
  fileInput: number;
  filed: number;
  drops: HunterFunnel["drops"];
  why: string;
};

/** Run-level stages. reachedVerification is false when no candidate was sent to verify. */
export type HunterRunStages = {
  passes: HunterPassStage[];
  reachedVerification: boolean;
  why: string;
};

const APOLLO_FAILURE_NOTES: Record<string, string> = {
  "no-key": "no Apollo key",
  deprecated: "Apollo request failed: deprecated",
  "unexpected-shape": "Apollo request failed: unexpected shape",
  timeout: "Apollo request failed: timeout",
  "request-failed": "Apollo request failed",
  ceiling: "Apollo reveal ceiling reached",
  stale: "Stale",
  unverified: "Apollo email not verified",
};

/** Sentences Hunter itself writes. A response body is never one of these. */
const APOLLO_SAFE_NOTES = [
  "no Apollo key",
  "Apollo people queue is empty",
  "Apollo off: no key",
  "Apollo reveal ceiling reached",
  "Stopped for time.",
  "Apollo region size lookup failed",
  "Apollo company search failed",
  "Apollo buyer title lookup failed",
  "Stale",
  "Apollo email not verified",
];

/** Failure codes become fixed sentences. The Apollo body never does. */
export function apolloLogNote(failures: Record<string, number> | undefined, raw?: string) {
  const parts: string[] = [];
  for (const [code, count] of Object.entries(failures ?? {})) {
    if (!count) continue;
    const http = /^http-(\d+)$/.exec(code);
    const fixed = http ? `Apollo request failed: HTTP ${http[1]}` : APOLLO_FAILURE_NOTES[code];
    if (fixed && !parts.includes(fixed)) parts.push(fixed);
  }
  for (const sentence of APOLLO_SAFE_NOTES) {
    if (raw?.includes(sentence) && !parts.includes(sentence)) parts.push(sentence);
  }
  return parts.join(" ");
}

/** One line in the Vercel runtime log. No secrets, no webhook URL, no key, no Apollo body. */
export function logHunterRunLine(line: {
  runId: string;
  run: HunterRunName;
  startedAt: string;
  endedAt: string;
  passes: number;
  calls: number;
  funnel: HunterFunnel | null;
  /** New rows this run. A skip is 0. */
  cardsFiled: number;
  /** Contact-ready gains for the Edmonton day. Not new rows. */
  contactReadyToday?: number;
  spendActual: number;
  spendEstimated: number;
  alarms: string[];
  outcome: string;
  apollo?: HunterApolloSummary;
  /** New cards still in the book on the read-back. Id and domain only. */
  cards?: { id: string; domain: string }[];
  stages?: HunterRunStages;
}) {
  try {
    const cards = (line.cards ?? [])
      .filter((card) => card.id.trim() && card.domain.trim())
      .map((card) => ({ id: card.id, domain: card.domain }));
    const apollo = line.apollo
      ? { ...line.apollo, note: apolloLogNote(line.apollo.failures, line.apollo.note) }
      : line.apollo;
    const payload = JSON.stringify({ hunterRun: { ...line, cards, apollo } });
    const skipped = line.outcome.startsWith("skipped");
    const noVerification = line.stages?.reachedVerification === false && !skipped;
    if (line.outcome === "error" || apollo?.failed || noVerification) {
      console.error(payload);
      return;
    }
    if (apollo?.note) {
      console.warn(payload);
      return;
    }
    console.log(payload);
  } catch {
    return;
  }
}

/** New rows on runs stamped this Edmonton day. A skip contributes 0. */
export function newCardsFiledOnDay(runs: { at: string; cardsFiled: number }[], today: string) {
  let total = 0;
  for (const run of runs) {
    const stamp = Date.parse(run.at);
    if (!Number.isFinite(stamp) || edmontonToday(new Date(stamp)) !== today) continue;
    const filed = run.cardsFiled;
    if (Number.isFinite(filed) && filed > 0) total += filed;
  }
  return total;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

type RunList = {
  lpush: (key: string, value: unknown) => Promise<unknown>;
  ltrim: (key: string, start: number, stop: number) => Promise<unknown>;
  lrange: (key: string, start: number, stop: number) => Promise<unknown[]>;
};

export async function appendHunterRun(entry: HunterRunEntry, client?: RunList | null) {
  try {
    const redis = client === undefined ? await getRedisClient() : client;
    if (!redis) return;
    await redis.lpush(HUNTER_RUNS_KEY, entry);
    await redis.ltrim(HUNTER_RUNS_KEY, 0, HUNTER_RUN_KEEP - 1);
  } catch {
    console.error("[hunter] run log failed");
  }
}

export async function readHunterRuns(limit = 20, client?: RunList | null): Promise<HunterRunEntry[]> {
  const redis = client === undefined ? await getRedisClient() : client;
  if (!redis) return [];
  const rows = await redis.lrange(HUNTER_RUNS_KEY, 0, Math.max(0, limit - 1));
  return rows.flatMap((row) => {
    const entry = parseHunterRun(row);
    return entry ? [entry] : [];
  });
}
