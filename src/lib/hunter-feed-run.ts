/**
 * GET /api/hunter/archer
 * Authorization: Bearer, the same ARCHER_WRITE_TOKEN the fact pack uses.
 * One call feeds one run. Two runs share the nightly total. This file does not set the token.
 */

import { ARCHER_WRITE_TOKEN_ENV } from "./archer-facts.ts";
import { planArcherFeed } from "./hunter-feed.ts";
import { hunterFeedNightly, hunterFeedPerRun, hunterRevealStaleDays } from "./hunter-config.ts";
import { bearerConfigured } from "./hunter-read.ts";
import { getRedisClient, loadBook, saveBook } from "./leads-book.ts";
import { edmontonToday } from "./lead-score.ts";

const NO_STORE = { "cache-control": "no-store" };

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

export async function handleArcherFeed(request: Request) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (!bearerConfigured(request.headers.get("authorization"), process.env[ARCHER_WRITE_TOKEN_ENV])) {
    return json({ error: "Unauthorized" }, 401);
  }
  try {
    const redis = await getRedisClient();
    if (!redis) return json({ error: "Unavailable", retryable: true }, 503);
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return json({ error: "Unavailable", retryable: true }, 503);
    const today = edmontonToday();
    const nightly = hunterFeedNightly();
    const perRun = Math.min(hunterFeedPerRun(), nightly);
    const plan = planArcherFeed({
      companies: loaded.book.companies,
      today,
      nightly,
      perRun,
      staleDays: hunterRevealStaleDays(),
    });
    if (plan.changed) {
      await saveBook({ ...loaded.book, companies: plan.companies });
    }
    for (const fill of plan.fills) {
      console.info(JSON.stringify({ hunter: "country-fill", ...fill }));
    }
    console.info(
      JSON.stringify({
        hunter: "backlog-feed",
        date: today,
        fedThisRun: plan.fedThisRun,
        fedTonight: plan.fedTonight.total,
        shortfall: plan.shortfall.total,
      }),
    );
    return json(
      {
        ok: true,
        date: today,
        nightly,
        perRun,
        fedThisRun: plan.fedThisRun,
        held: plan.held,
        fedTonight: plan.fedTonight,
        shortfall: plan.shortfall,
        cards: plan.cards,
      },
      200,
    );
  } catch {
    return json({ error: "Unavailable", retryable: true }, 503);
  }
}
