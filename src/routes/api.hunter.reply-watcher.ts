import { createFileRoute } from "@tanstack/react-router";
import { handleReplyWatcher } from "@/lib/reply-watcher";

/**
 * Reply Watcher writes one inbox event.
 * Method: POST
 * Route: /api/hunter/reply-watcher
 * Header name: Authorization
 * Scheme: Bearer
 * The token value stays in REPLY_WATCHER_WRITE_TOKEN. This route does not set it.
 * Content-Type: application/json
 * Body, one event:
 * {
 *   "type": "reply" | "opt-out" | "bounce",
 *   "email": "<recipient email>",
 *   "cardId": "<card id, optional>",
 *   "at": "<ISO-8601 timestamp>",
 *   "messageId": "<Gmail message id>"
 * }
 * Match the card on the recipient email. When cardId is present, that card must match too.
 * The event is stored on that person through saveBook. A reply, opt-out, or bounce stops further outreach to that person.
 * removeCompany true is accepted only on an opt-out, and it is the only company-wide stop.
 * The same Gmail message id posted again changes nothing.
 * This route does not send, reply, or draft.
 */
export const Route = createFileRoute("/api/hunter/reply-watcher")({
  server: {
    handlers: {
      POST: async ({ request }) => handleReplyWatcher(request),
    },
  },
});
