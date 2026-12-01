import { createFileRoute } from "@tanstack/react-router";
import { handleGoogleOauthCallback } from "@/lib/google-oauth";
import { requireStaffSession } from "@/lib/staff-session";

async function staffOnly(request: Request) {
  try {
    await requireStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
    }
    throw error;
  }
  return handleGoogleOauthCallback(request);
}

/** Staff only. Verifies the Google ID token and stores an encrypted access token. */
export const Route = createFileRoute("/api/oauth/google/callback")({
  server: {
    handlers: {
      GET: ({ request }) => staffOnly(request),
    },
  },
});
