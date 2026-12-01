/**
 * Coco draft status on a lead card.
 * pending: Hunter filed the card, or the wake asked Coco to write.
 * drafted: Coco posted a draft. The Copy Humanizer pass is not done.
 * checked: Coco posted checked true. The Copy Humanizer pass is done.
 *
 * Coco posts the draft to the existing outreach route. The only new field is checked.
 * POST /api/hunter/outreach
 * Header name: Authorization. Scheme: Bearer. The token value stays in HUNTER_WRITE_TOKEN.
 * Content-Type: application/json
 * Body:
 * {
 *   "eventId": "<uuid v4>",
 *   "cardId": "<card id>",
 *   "type": "drafted",
 *   "at": "<ISO-8601 timestamp>",
 *   "touch": 1,
 *   "subject": "<one line>",
 *   "body": "<letter>",
 *   "experimentId": "<slug>",
 *   "variantId": "<slug>",
 *   "checked": true
 * }
 * checked is optional. true sets checked. Omit it, or send false, and the card becomes drafted.
 * sources may still be sent. It is not required.
 */

import { composedFact, letterSpecifics, NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
import { getRedisClient, loadBook, saveBook } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";

export type CocoDraftStatus = "pending" | "drafted" | "checked";

export const COCO_DRAFT_RETURN = {
  method: "POST",
  route: "/api/hunter/outreach",
  contentType: "application/json",
  authHeader: "Authorization",
  authScheme: "Bearer",
  type: "drafted",
  checkedMeans: "Copy Humanizer pass is done",
} as const;

const SENT_PIPELINE = new Set(["sent", "replied", "booked", "won"]);

/** A verified hook or a dated signal note. Markup is not a source. A sentence built only from the org, industry, and place is not a source. */
export function cardHasNothingSourced(company: Company) {
  const { hookText, signalNote, sourcedFact } = letterSpecifics(company);
  if (hookText || signalNote) return false;
  if (!sourcedFact) return true;
  return sourcedFact === composedFact(company);
}

export function needsResearchWithNothingSourced(company: Company, skipReason: string) {
  if (skipReason !== NEEDS_RESEARCH_REASON) return false;
  return cardHasNothingSourced(company);
}

/** Already sent, wording-approved, or review-approved. These stay on the desk. */
export function leadKeptInFlight(
  company: { review?: string | null; pipeline?: string | null },
  cues: { sent?: boolean; sendApproved?: boolean } = {},
) {
  if (company.review === "approved") return true;
  if (company.pipeline && SENT_PIPELINE.has(company.pipeline)) return true;
  if (cues.sent || cues.sendApproved) return true;
  return false;
}

/**
 * Default desk views. Checked cards, plus anything already sent or approved.
 * A Needs research card with nothing sourced stays off those views.
 */
export function leadOnDefaultView(
  company: Company,
  cues: { sent?: boolean; sendApproved?: boolean; needsResearch?: boolean } = {},
) {
  if (leadKeptInFlight(company, cues)) return true;
  if (cues.needsResearch && cardHasNothingSourced(company)) return false;
  return company.cocoDraft === "checked";
}

/** Hidden from the default views, and not already archived. The waiting toggle shows these. */
export function leadWaitingOnCoco(
  company: Company,
  cues: { sent?: boolean; sendApproved?: boolean; needsResearch?: boolean } = {},
) {
  if (company.review === "expired-unreviewed" || company.review === "skipped") return false;
  return !leadOnDefaultView(company, cues);
}

export function deskCocoCues(coco?: { stage?: string; stageLabel?: string; skipNote?: string } | null) {
  const stage = coco?.stage ?? "";
  return {
    sent: stage === "sent" || stage === "replied" || stage === "booked" || stage === "won",
    sendApproved: stage === "wording-approved",
    needsResearch: coco?.stageLabel === NEEDS_RESEARCH_REASON || coco?.skipNote === NEEDS_RESEARCH_REASON,
  };
}

/** Pending from a filing or a wake does not walk a drafted or checked card backwards. A draft return replaces the status. */
export function advanceCocoDraft(current: CocoDraftStatus | undefined, next: CocoDraftStatus): CocoDraftStatus {
  if (next === "pending" && (current === "drafted" || current === "checked")) return current;
  return next;
}

/** A stored letter, or a status Coco already moved past pending. Blank text is not a draft. */
export function hasCompletedCocoDraft(
  company: { cocoDraft?: string | null },
  drafts?: Record<string, { subject?: string; body?: string; editedSubject?: string; editedBody?: string } | undefined> | null,
) {
  if (company.cocoDraft === "drafted" || company.cocoDraft === "checked") return true;
  if (!drafts) return false;
  return Object.values(drafts).some((draft) => {
    if (!draft) return false;
    return [draft.subject, draft.body, draft.editedSubject, draft.editedBody].some((text) => (text ?? "").trim().length > 0);
  });
}

/** Waiting cards are not expired backlog and must not keep the alarm ringing. */
export function cocoDraftBlocksBacklog(company: { cocoDraft?: string | null }) {
  return company.cocoDraft === "pending" || company.cocoDraft === "drafted";
}

export async function setCocoDraftStatus(cardId: string, next: CocoDraftStatus) {
  const redis = await getRedisClient();
  if (!redis || !cardId) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await loadBook();
    if (fresh.storage !== "redis") return;
    const current = fresh.book.companies.find((company) => company.id === cardId);
    if (!current) return;
    const status = advanceCocoDraft(current.cocoDraft, next);
    if (status === current.cocoDraft) return;
    const companies = fresh.book.companies.map((company) => (company.id === cardId ? { ...company, cocoDraft: status } : company));
    await saveBook({ ...fresh.book, companies });
    const check = await loadBook();
    const after = check.book.companies.find((company) => company.id === cardId);
    if (!after || after.cocoDraft === status) return;
    if (next === "pending" && (after.cocoDraft === "drafted" || after.cocoDraft === "checked")) return;
  }
}
