import { createFileRoute } from "@tanstack/react-router";
import { handleApolloHarvest } from "@/lib/apollo-harvest";

/**
 * One-time Apollo credit harvest. Chris calls this. The Hunter cron does not.
 * Authorization: Bearer $HUNTER_WRITE_TOKEN.
 * GET ?dryRun=1 estimates pages and credits and calls no Apollo endpoint.
 * POST runs one chunk and stops before the function limit. Call it again to resume.
 * GET ?format=csv downloads the domain-deduped sheet.
 */
export const Route = createFileRoute("/api/hunter/staff/apollo-harvest")({
  server: {
    handlers: {
      GET: async ({ request }) => handleApolloHarvest(request),
      POST: async ({ request }) => handleApolloHarvest(request),
    },
  },
});
