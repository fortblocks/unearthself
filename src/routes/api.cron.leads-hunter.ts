import { createFileRoute } from "@tanstack/react-router";
import { rewakeUncheckedCocoDrafts } from "@/lib/coco-rewake";
import { predraftFiledLeads, predraftFollowsHunter } from "@/lib/coco-predraft";
import { emptyHunterPredraftFunnel, logHunterPredraftFunnel } from "@/lib/hunter-predraft-funnel";
import { clearLeakedDrafts, clearUnsourcedSitePredrafts } from "@/lib/hunter-outreach";
import { edmontonToday } from "@/lib/lead-score";
import { runHunterBatch } from "@/lib/leads-hunter";
import { stageCronSearch } from "@/lib/staged-search";

/**
 * Vercel cron hits this with Authorization: Bearer $CRON_SECRET.
 * The schedule lives in the Nitro config in vite.config.ts.
 */
export const Route = createFileRoute("/api/cron/leads-hunter")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const secret = process.env.CRON_SECRET?.trim();
        const auth = request.headers.get("authorization")?.trim();
        if (!secret || auth !== `Bearer ${secret}`) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }
        const now = new Date();
        const funnel = emptyHunterPredraftFunnel(edmontonToday(now));
        try {
          try {
            await clearLeakedDrafts();
          } catch {
            console.info(JSON.stringify({ coco: "cleared-leaked-drafts", error: "failed" }));
          }
          // Stored site predrafts with no sourced fact, including C-1204. Idempotent, so a later cron writes nothing.
          try {
            await clearUnsourcedSitePredrafts();
          } catch {
            console.info(JSON.stringify({ coco: "cleared-unsourced-predrafts", error: "failed" }));
          }
          // Drafted letters that are not checked. 7:00 and 7:30 Edmonton only.
          // The hunt's pause and working-hours gate do not apply. The kill switch does. Nothing here sends.
          try {
            await rewakeUncheckedCocoDrafts({ now, funnel });
          } catch {
            console.info(JSON.stringify({ coco: "rewake", error: "failed" }));
          }
          const result = await runHunterBatch(now, { hunterGates: funnel, stageSearch: stageCronSearch });
          if (predraftFollowsHunter(result)) {
            try {
              await predraftFiledLeads({ funnel });
            } catch {
              console.info(JSON.stringify({ coco: "predraft", error: "failed" }));
            }
          }
          return Response.json(result, { status: result.ok ? 200 : 500 });
        } finally {
          logHunterPredraftFunnel(funnel);
        }
      },
    },
  },
});
