import { createFileRoute } from "@tanstack/react-router";
import { handleGoogleOauthStart } from "@/lib/google-oauth";
import { requireStaffSession } from "@/lib/staff-session";

async function staffOnly(run: () => Promise<Response>) {
  try {
    await requireStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
    }
    throw error;
  }
  return run();
}

/** Staff only. Starts PKCE and redirects to Google. A missing config returns not configured. */
export const Route = createFileRoute("/api/oauth/google/start")({
  server: {
    handlers: {
      GET: () => staffOnly(() => handleGoogleOauthStart()),
    },
  },
});
