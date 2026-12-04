import { createFileRoute } from "@tanstack/react-router";
import { emailMxRecheckErrorResponse, recheckLimit, runFalseEmailMxRecheck, staffEmailMxRecheckMode } from "@/lib/email-mx-recheck";
import { requireStaffSession } from "@/lib/staff-session";

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 2048;

/**
 * Staff-only mailbox recheck. GET is a dry run and writes nothing.
 * POST writes only when the JSON body is { "mode": "write" }.
 * ?limit= caps the cards looked up. The default cap is 64.
 * A limit that is not an integer from 0 through 64 is 400.
 * A busy lead book is 503.
 * The Hunter cron does not call this route.
 */
async function handle(request: Request) {
  try {
    await requireStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    throw error;
  }
  if (request.method !== "GET" && request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: NO_STORE });
  }
  let body: unknown = null;
  if (request.method === "POST") {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_BODY_BYTES) {
      return Response.json({ error: "Payload too large" }, { status: 413, headers: NO_STORE });
    }
    if (bytes.byteLength > 0) {
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
      }
    }
  }
  try {
    const report = await runFalseEmailMxRecheck({
      mode: staffEmailMxRecheckMode(request.method, body),
      limit: recheckLimit(new URL(request.url).searchParams.get("limit")),
    });
    return Response.json(report, { headers: NO_STORE });
  } catch (error) {
    const mapped = emailMxRecheckErrorResponse(error);
    if (mapped) return Response.json({ error: mapped.error }, { status: mapped.status, headers: NO_STORE });
    throw error;
  }
}

export const Route = createFileRoute("/api/hunter/staff/email-mx-recheck")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
    },
  },
});
