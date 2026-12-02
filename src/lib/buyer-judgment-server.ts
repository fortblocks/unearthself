/**
 * The model call that judges a buyer. The desk imports the pure checks, not this file.
 */

import {
  BUYER_JUDGMENT_SYSTEM,
  buyerJudgmentPrompt,
  parseBuyerJudgment,
  parseFitRating,
  type BuyerJudgmentInput,
  type BuyerJudgmentResult,
} from "./buyer-judgment.ts";
import { edmontonToday } from "./lead-score.ts";
import { callXaiJson, type XaiUsage } from "./xai-search.ts";

const EMPTY_USAGE: XaiUsage = { inputTokens: 0, outputTokens: 0, dollars: null };

type TestJudge = (input: BuyerJudgmentInput) => Promise<BuyerJudgmentResult>;

let testJudge: TestJudge | null = null;

/** Tests pass a fake judgement so a run does not call xAI. Production leaves this unset. */
export function useBuyerJudgeForTests(judge: TestJudge | null) {
  testJudge = judge;
}

export async function judgeBuyerFit(input: BuyerJudgmentInput, opts?: { timeoutMs?: number }): Promise<BuyerJudgmentResult> {
  if (testJudge) {
    try {
      return await testJudge(input);
    } catch {
      return { ok: false, usage: EMPTY_USAGE };
    }
  }
  const timeoutMs = Math.max(1_000, Math.min(20_000, opts?.timeoutMs ?? 20_000));
  const called = await callXaiJson(BUYER_JUDGMENT_SYSTEM, buyerJudgmentPrompt(input), timeoutMs);
  if ("error" in called) return { ok: false, usage: EMPTY_USAGE };
  await rememberSpend(called.usage);
  const judgment = parseBuyerJudgment(called.json);
  if (!judgment) return { ok: false, usage: called.usage };
  return { ok: true, judgment, fit: parseFitRating(called.json, edmontonToday()), usage: called.usage };
}

async function rememberSpend(usage: XaiUsage) {
  if (!usage.inputTokens && !usage.outputTokens && usage.dollars == null) return;
  try {
    const { noteModelSpend } = await import("./hunter-phase.ts");
    const { getRedisClient } = await import("./leads-book.ts");
    const redis = await getRedisClient();
    if (!redis) return;
    const month = edmontonToday().slice(0, 7);
    await noteModelSpend(redis, month, usage.dollars);
  } catch {
    // A spend note must not turn a real judgement into a guess, and it must not throw into the run.
  }
}
