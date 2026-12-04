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
 * Auth is checked first. An opt-out or a hard bounce then writes the do-not-contact list before the card.
 * An opt-out or a hard bounce stops every card on that address. A reply or a soft bounce matches one card; cardId must match that email when it is sent.
 * removeCompany true is accepted only on an opt-out, and it is the only company-wide stop.
 * The same type and Gmail message id posted again changes nothing. A different type, or an opt-out that widens to the company, is stored.
 * This route does not send, reply, or draft.
 */
export const Route = createFileRoute("/api/hunter/reply-watcher")({
  server: {
    handlers: {
      POST: async ({ request }) => handleReplyWatcher(request),
    },
  },
});
