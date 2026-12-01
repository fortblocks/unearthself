import { createFileRoute } from "@tanstack/react-router";
import { handleArcherFacts } from "@/lib/archer-facts";

/**
 * Archer writes one fact pack.
 * Method: POST
 * Route: /api/hunter/archer
 * Header name: Authorization
 * Scheme: Bearer
 * The token value stays in ARCHER_WRITE_TOKEN. This route does not set it.
 * Content-Type: application/json
 * Body:
 * {
 *   "cardId": "<card id>",
 *   "hook": {
 *     "text": "<sourced sentence>",
 *     "sourceUrl": "https://example.com/about",
 *     "sourceDate": "YYYY-MM-DD",
 *     "kind": "offsite"
 *   }
 * }
 * A dated signal with note, sourceUrl, and date is the other sourced fact.
 * A facts snippet is stored and does not by itself make the card eligible.
 */
export const Route = createFileRoute("/api/hunter/archer")({
  server: {
    handlers: {
      POST: async ({ request }) => handleArcherFacts(request),
    },
  },
});
