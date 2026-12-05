import { createFileRoute } from "@tanstack/react-router";
import {
  commitApolloContactRequeue,
  inspectApolloContactRequeue,
  nothingWritten,
  requeuePathAllowed,
  unknownRequeueIds,
  type RequeueFailure,
  type RequeueReport,
} from "@/lib/apollo-contact-requeue";
import { requireStaffSession } from "@/lib/staff-session";

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 8192;

/**
 * Staff-only re-queue of Apollo contact checks for the CO-21 card list.
 * GET is a dry run and writes nothing.
 * POST writes only when the JSON body is { "confirm": true, "ids": [...] }
 * and every id is on the fixed list.
 * A public path or a /u/ path is refused. No session is 401.
 * The Hunter cron does not call this route.
 */
export async function handleApolloContactRequeueRequest(request: Request) {
  if (!requeuePathAllowed(request.url)) {
    return json({ error: "Forbidden" }, 403);
  }
  try {
    await requireStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return json({ error: "Unauthorized" }, 401);
    throw error;
  }
  if (request.method === "GET") {
    const report = await inspectApolloContactRequeue();
    return fromResult(report);
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) return json({ error: "Payload too large", wrote: false }, 413);
  let body: unknown = null;
  if (bytes.byteLength > 0) {
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return json({ error: "Invalid JSON", wrote: false }, 400);
    }
  }
  if (body == null) return json(nothingWritten(), 200);
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid body", wrote: false }, 400);
  const record = body as { confirm?: unknown; ids?: unknown };
  const confirmed = record.confirm === true;
  if (!confirmed) {
    if (record.ids === undefined) return json(nothingWritten(), 200);
    if (!Array.isArray(record.ids)) return json({ error: "Invalid card id", wrote: false }, 400);
    const unknown = unknownRequeueIds(record.ids);
    if ("invalid" in unknown) return json({ error: "Invalid card id", wrote: false }, 400);
    if (unknown.rejected.length > 0) {
      const refused = await inspectApolloContactRequeue(record.ids as string[]);
      return fromResult(refused);
    }
    const preview = await inspectApolloContactRequeue(record.ids as string[]);
    if ("ok" in preview) return fromResult(preview);
    return json({ ...preview, confirmed: false, message: "Nothing was written." }, 200);
  }
  if (!Array.isArray(record.ids) || record.ids.length === 0) return json({ error: "ids are required", wrote: false }, 400);
  const committed = await commitApolloContactRequeue(record.ids as string[]);
  return fromResult(committed);
}

function fromResult(result: RequeueReport | RequeueFailure) {
  if ("ok" in result) return json(result.body, result.status);
  return json(result, 200);
}

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

export const Route = createFileRoute("/api/hunter/staff/apollo-contact-requeue")({
  server: {
    handlers: {
      GET: ({ request }) => handleApolloContactRequeueRequest(request),
      POST: ({ request }) => handleApolloContactRequeueRequest(request),
    },
  },
});
