/**
 * Staff test card.
 * Chris or the app calls this. A bot does not.
 * Authorization: Bearer $HUNTER_WRITE_TOKEN, the same check the other Hunter write routes use.
 * One labelled card per address, and its signed /u/ link. Nothing here sends mail.
 */

import { createHash } from "node:crypto";
import { bearerConfigured } from "./hunter-read.ts";
import { unsubscribeUrl } from "./hunter-outreach.ts";
import { getRedisClient, loadBook, saveBook, upsertCompany } from "./leads-book.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";

const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 2048;

/** Visible label. The card is a test, not a company. */
export const STAFF_TEST_ORG = "TEST CARD (staff)";

/** Lineage method that marks the card as a staff test. The exclusion flag is isTestCard. */
export const STAFF_TEST_LINEAGE_METHOD = "staff-test";

const EMAIL =
  /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: NO_STORE });
}

/** Lowercased address, or null when it is not a single mailbox. */
export function staffTestEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  if (!EMAIL.test(email)) return null;
  return email;
}

/** Same address always maps to the same card id. */
export function staffTestCardId(email: string) {
  const digest = createHash("sha256").update(email).digest("hex").slice(0, 24);
  return `staff-test-${digest}`;
}

function staffTestCard(email: string, today: string): Company {
  const id = staffTestCardId(email);
  const page = "https://example.com/staff-test";
  return {
    id,
    org: STAFF_TEST_ORG,
    domain: `${id}.example.com`,
    city: "Calgary",
    industry: "other",
    sizeBand: "unknown",
    sourceUrl: page,
    why: "Staff test card for the unsubscribe link.",
    whySources: [{ url: page, label: "Example" }],
    buyerName: "Staff Test",
    buyerTitle: "Test contact",
    email,
    emailSource: page,
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hand",
    place: "Calgary, Alberta, Canada",
    review: "unreviewed",
    hunterScore: 1,
    filedOn: today,
    enrichment: "enriched",
    enrichmentOn: today,
    contactSource: "Public page",
    profileHits: [{ id: "purpose", label: "Purpose", sourceUrl: page }],
    hook: {
      text: "The about page names a leadership offsite.",
      sourceUrl: page,
      sourceDate: today,
      kind: "offsite",
    },
    isTestCard: true,
    lineage: {
      method: STAFF_TEST_LINEAGE_METHOD,
      query: "staff-test",
      promptVersion: "",
      model: "",
      scoreVersion: "",
      signals: [],
      sourceUrl: page,
      experimentId: "",
      axis: "",
      sampleFloor: 0,
    },
  };
}

function cardLink(cardId: string) {
  const unsubscribe = unsubscribeUrl(cardId);
  if (!unsubscribe || !unsubscribe.includes("/u/")) return null;
  return { id: cardId, unsubscribeUrl: unsubscribe };
}

export type StaffTestCardResult =
  | { status: 200; body: { id: string; unsubscribeUrl: string } }
  | { status: 503; body: { error: "Unavailable"; retryable: true } };

function unavailable(): StaffTestCardResult {
  return { status: 503, body: { error: "Unavailable", retryable: true } };
}

/** File one staff test card for an address that already passed auth and parsing. The same address returns the same card and link. */
export async function createStaffTestCard(email: string): Promise<StaffTestCardResult> {
  try {
    const redis = await getRedisClient();
    if (!redis) return unavailable();
    const loaded = await loadBook();
    if (loaded.storage !== "redis") return unavailable();
    const id = staffTestCardId(email);
    const existing = loaded.book.companies.find(
      (company) => isTestCard(company) && (company.id === id || company.email.trim().toLowerCase() === email),
    );
    const cardId = existing?.id ?? id;
    const body = cardLink(cardId);
    if (!body) return unavailable();
    if (!existing) {
      const today = edmontonToday();
      await saveBook(upsertCompany(loaded.book, staffTestCard(email, today), today));
    }
    console.info(JSON.stringify({ staffTestCard: true, id: cardId, created: !existing }));
    return { status: 200, body };
  } catch {
    return unavailable();
  }
}

/** Desk button mailbox. The browser does not send an address. */
export const DESK_STAFF_TEST_EMAIL = "chris@unearthself.xyz";

const DESK_TEST_CARD_ERROR = "Could not create the staff test card.";

export type DeskStaffTestCardResult = { ok: true; id: string; unsubscribeUrl: string } | { ok: false; error: string };

/** Staff desk action. The address is fixed. The staff session check is the same one the desk uses. */
export async function createDeskStaffTestCard(): Promise<DeskStaffTestCardResult> {
  try {
    const { requireStaffSession } = await import("./staff-session.ts");
    await requireStaffSession();
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return { ok: false, error: "Unauthorized" };
    return { ok: false, error: DESK_TEST_CARD_ERROR };
  }
  const email = staffTestEmail(DESK_STAFF_TEST_EMAIL);
  if (!email) return { ok: false, error: DESK_TEST_CARD_ERROR };
  const result = await createStaffTestCard(email);
  if (result.status !== 200) return { ok: false, error: DESK_TEST_CARD_ERROR };
  return { ok: true, id: result.body.id, unsubscribeUrl: result.body.unsubscribeUrl };
}

/**
 * POST /api/hunter/staff/test-card
 * Body: { "email": "<recipient>" }
 * Chris or the app calls this. A bot does not.
 * A second call for the same address returns the same card and link.
 */
export async function handleStaffTestCard(request: Request) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!bearerConfigured(request.headers.get("authorization"), process.env.HUNTER_WRITE_TOKEN)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return json({ error: "Unsupported media type" }, 415);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: "invalid", field: "body" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json({ error: "invalid", field: "body" }, 400);
  const email = staffTestEmail((payload as Record<string, unknown>).email);
  if (!email) return json({ error: "invalid", field: "email" }, 400);
  const result = await createStaffTestCard(email);
  return json(result.body, result.status);
}
