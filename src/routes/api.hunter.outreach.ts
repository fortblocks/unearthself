import { createFileRoute } from "@tanstack/react-router";
import { handleOutreach } from "@/lib/hunter-outreach";

/**
 * Coco writes one outreach event at a time.
 * Authorization: Bearer token in the Authorization header. The value stays in HUNTER_WRITE_TOKEN.
 *
 * Draft return, the same route. checked is the only new field.
 * Method: POST
 * Route: /api/hunter/outreach
 * Header name: Authorization
 * Content-Type: application/json
 * Body:
 * {
 *   "eventId": "<uuid v4>",
 *   "cardId": "<card id>",
 *   "type": "drafted",
 *   "at": "<ISO-8601 timestamp>",
 *   "touch": 1,
 *   "subject": "<one line>",
 *   "body": "<letter>",
 *   "experimentId": "<slug>",
 *   "variantId": "<slug>",
 *   "checked": true
 * }
 * checked true means the Copy Humanizer pass is done and the card becomes checked.
 * checked true also runs the deterministic QA script on the stored draft.
 * The response then includes qa.status of PASS or HOLD, plus failedRules.
 * The script does not send mail, does not change the letter, and does not message anyone.
 * Omit checked, or send false, and the card becomes drafted. QA does not run.
 * Bots draft only. sent, followup_sent, send_approved, and send_withdrawn are refused.
 * Chris sends from /admin.
 */
export const Route = createFileRoute("/api/hunter/outreach")({
  server: {
    handlers: {
      GET: async ({ request }) => handleOutreach(request),
      POST: async ({ request }) => handleOutreach(request),
    },
  },
});
