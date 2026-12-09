import { createFileRoute } from "@tanstack/react-router";
import { handleHunterRead } from "@/lib/hunter-read";

/**
 * Read-only Hunter snapshot for the Grok Bot.
 * Authorization: Bearer $HUNTER_READ_TOKEN. The token stays unset until Chris sets it.
 * This route writes nothing.
 *
 * Snapshot params apply when `view` is omitted or `view=snapshot`. With none of them,
 * `cards` stays the first 40, contact-ready first, and each card includes `id`.
 * `id` is the book id. POST /api/hunter/archer accepts that same value as `cardId`.
 * `limit` — page size, an integer from 1 to 200. Defaults to 40.
 * `cursor` — the previous page's `nextCursor`. Follow it to read every matching card once.
 * `offset` — zero-based start index. Do not send `cursor` and `offset` together (400, field `offset`).
 * `date` — `YYYY-MM-DD`. Keeps cards whose returned `filedOn` is that day
 * (`filedOn`, or `scoutBatch` when `filedOn` is absent).
 * Any of these adds `total`, `limit`, `offset`, `nextCursor`, and `date` (`null` when no date).
 * A bad value is 400 `{ "error": "invalid", "field": "<param>" }`. Over 200 for `limit` is rejected.
 * `view=weekly` ignores these params. Card views keep their own `limit` and `cursor`.
 * `view=outcomes` uses the same bearer token. `month` is `YYYY-MM` (Edmonton). Omit it for the current month.
 * The body is `{ month, outcomes }`. Each line is card id, domain, outcome, timestamp, and yardstick context.
 * A bad month is 400 `{ "error": "invalid", "field": "month" }`. This view writes nothing.
 */
export const Route = createFileRoute("/api/hunter/read")({
  server: {
    handlers: {
      GET: async ({ request }) => handleHunterRead(request),
    },
  },
});
