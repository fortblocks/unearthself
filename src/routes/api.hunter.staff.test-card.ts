import { createFileRoute } from "@tanstack/react-router";
import { handleStaffTestCard } from "@/lib/hunter-staff-test";

/**
 * Staff test card and its signed unsubscribe link.
 * Chris or the app calls this. A bot does not.
 * Authorization: Bearer $HUNTER_WRITE_TOKEN, the same check the other Hunter write routes use.
 */
export const Route = createFileRoute("/api/hunter/staff/test-card")({
  server: {
    handlers: {
      POST: async ({ request }) => handleStaffTestCard(request),
    },
  },
});
