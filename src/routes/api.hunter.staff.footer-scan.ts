import { createFileRoute } from "@tanstack/react-router";
import { runFooterScan, staffFooterScanMode } from "@/lib/footer-scan";
import { requireStaffSession } from "@/lib/staff-session";

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 2048;

/**
 * Staff-only scan of saved drafts that already contain a legal footer.
 * GET is a dry run and writes nothing.
 * GET also returns signatoryOnly: card ids Send would newly refuse for a leftover signatory.
 * POST writes only when the JSON body is { "confirm": true }. The write response is unchanged.
 * An empty body is not confirmation. Invalid JSON is rejected and writes nothing.
 * A write removes only an exact historical footer. A near-match is listed and left as stored.
 * The Hunter cron does not call this route.
 */
export async function handleFooterScanRequest(request: Request) {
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
  const report = await runFooterScan({
    mode: staffFooterScanMode(request.method, body),
    listSignatoryOnly: request.method === "GET",
  });
  return Response.json(report, { headers: NO_STORE });
}

export const Route = createFileRoute("/api/hunter/staff/footer-scan")({
  server: {
    handlers: {
      GET: ({ request }) => handleFooterScanRequest(request),
      POST: ({ request }) => handleFooterScanRequest(request),
    },
  },
});
