import { createFileRoute } from "@tanstack/react-router";
import { bearerConfigured } from "../lib/hunter-read.ts";
import { handleLeadsPurge, LeadsPurgeRefused } from "../lib/leads-purge.ts";

const NO_STORE = { "cache-control": "no-store" };

/**
 * Admin backup and purge for the leads book.
 * Authorization: Bearer $LEADS_PURGE_TOKEN. The comparison does not log the token.
 *
 * Dry run, which does not write the book, the backup, the archive, or the campaign:
 *   POST /api/hunter/staff/leads-purge
 *   POST /api/hunter/staff/leads-purge   {"confirm":false}
 *
 * Real run. confirm must be the boolean true. A string does not confirm.
 *   POST /api/hunter/staff/leads-purge   {"confirm":true}
 *   POST /api/hunter/staff/leads-purge   {"confirm":true,"backupId":"backup-..."}
 *
 * The real run writes a backup of the current book first, unless backupId names one
 * already stored for this exact book. It then archives consent records and purges.
 *
 * Download. A GET without backupId stores a new backup, then downloads that copy.
 *   GET /api/hunter/staff/leads-purge?format=json
 *   GET /api/hunter/staff/leads-purge?format=csv
 *   GET /api/hunter/staff/leads-purge?format=json&backupId=backup-...
 *
 * This route does not send mail. It does not write outreach, do-not-contact, or the send log.
 */
export async function handleLeadsPurgeRequest(request: Request) {
  if (!bearerConfigured(request.headers.get("authorization"), process.env.LEADS_PURGE_TOKEN)) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }
  try {
    return await handleLeadsPurge(request);
  } catch (error) {
    if (error instanceof LeadsPurgeRefused) {
      return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
    }
    console.error(JSON.stringify({ leads: "purge", error: "failed" }));
    return Response.json({ error: "Unavailable", retryable: true }, { status: 503, headers: NO_STORE });
  }
}

export const Route = createFileRoute("/api/hunter/staff/leads-purge")({
  server: {
    handlers: {
      GET: ({ request }) => handleLeadsPurgeRequest(request),
      POST: ({ request }) => handleLeadsPurgeRequest(request),
    },
  },
});
