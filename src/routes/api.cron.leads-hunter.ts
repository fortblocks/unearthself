import { createFileRoute } from "@tanstack/react-router";
import { predraftFiledLeads, predraftFollowsHunter } from "@/lib/coco-predraft";
import { clearLeakedDrafts, clearUnsourcedSitePredrafts } from "@/lib/hunter-outreach";
import { runHunterBatch } from "@/lib/leads-hunter";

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
        const result = await runHunterBatch();
        if (predraftFollowsHunter(result)) {
          try {
            await predraftFiledLeads();
          } catch {
            console.info(JSON.stringify({ coco: "predraft", error: "failed" }));
          }
        }
        return Response.json(result, { status: result.ok ? 200 : 500 });
      },
    },
  },
});
