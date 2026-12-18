import { createFileRoute } from "@tanstack/react-router";
import { handleArcherFacts } from "@/lib/archer-facts";
import { handleArcherFeed } from "@/lib/hunter-feed-run";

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
 * sourceUrl must be https. http, a malformed URL, and a date that is not a real YYYY-MM-DD return 400.
 * isSourcedFact is unchanged. Optional pack fields are stored and do not gate the card.
 * A consent write uses the same Authorization Bearer token and does not wake Coco.
 * Canada: { "cardId", "consent": { "country": "Canada", "emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit" } }.
 * emailSource is the literal "Apollo" or an https page URL. A stored publishedEmailUrl is still read as the email source.
 * United States: { "cardId", "consent": { "country": "United States", "state" } }.
 * checkedOn must be a real YYYY-MM-DD, and country must match the card.
 * { "cardId", "noFact": true, "reason", "checkedOn" } marks researched-no-fact and calls noHookLetter.
 * A dated signal with note, sourceUrl, and date is the other sourced fact.
 * A facts snippet is stored and does not by itself make the card eligible.
 * GET uses the same Bearer token and feeds the next run from unresearched contact-ready cards, then the held backlog.
 * It returns at most the per-run size, and at most the nightly size across both runs.
 */
export const Route = createFileRoute("/api/hunter/archer")({
  server: {
    handlers: {
      POST: async ({ request }) => handleArcherFacts(request),
      GET: async ({ request }) => handleArcherFeed(request),
    },
  },
});
