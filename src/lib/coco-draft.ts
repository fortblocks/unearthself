/**
 * Coco draft status on a lead card.
 * pending: Hunter filed the card, or the wake asked Coco to write.
 * drafted: Coco posted a draft. The Copy Humanizer pass is not done.
 * checked: The Copy Humanizer passed on store, or the stored letter is the exact no-hook template.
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
 * checked on the event is ignored. The server runs the check when the draft is stored.
 * sources may still be sent. It is not required.
 */

import { isSourcedFact, NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
import { leadIsArchived } from "./lead-list.ts";
import type { Company } from "./lead-score.ts";
import { cocoBlockCopy } from "./outreach-desk.ts";
import { isTestCard } from "./test-card.ts";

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

/** No verified hook and no dated signal with a page URL. A description, a website line, an org/industry/place sentence, and markup are not sources. */
export function cardHasNothingSourced(company: Company) {
  return !isSourcedFact(company);
}

export function needsResearchWithNothingSourced(company: Company, skipReason: string) {
  if (skipReason !== NEEDS_RESEARCH_REASON) return false;
  return cardHasNothingSourced(company);
}

/** Already sent, or a stored send approval that has not been withdrawn. The default view still includes a send. The active list hides it. */
export function leadKeptInFlight(
  company: { review?: string | null; pipeline?: string | null },
  cues: { sent?: boolean; sendApproved?: boolean } = {},
) {
  if (company.pipeline && SENT_PIPELINE.has(company.pipeline)) return true;
  if (cues.sent || cues.sendApproved) return true;
  return false;
}

/** A send, reply, booking, or win already recorded on the card or the desk stage. Wording approval is not a send. */
export function leadConfirmedSent(
  company: { pipeline?: string | null },
  cues: { sent?: boolean; sendApproved?: boolean } = {},
) {
  if (cues.sent) return true;
  return Boolean(company.pipeline && SENT_PIPELINE.has(company.pipeline));
}

export type ActiveDeskToggles = {
  showArchived: boolean;
  showWaiting: boolean;
  showSent: boolean;
};

/**
 * Person or company do-not-contact, as the desk already prints it.
 * A lost outcome writes the same sentence and stays on the active list.
 */
export function leadStoppedOnDesk(
  company: { pipeline?: string | null },
  blocked: readonly string[] = [],
) {
  if (company.pipeline === "lost") return false;
  return blocked.includes(cocoBlockCopy("do-not-contact"));
}

/** Not a fit and expired reviews, plus a person or company stop. View only. The book is unchanged. */
export function leadAsideFromActive(
  company: { review?: string | null; pipeline?: string | null },
  blocked: readonly string[] = [],
) {
  return leadIsArchived(company) || leadStoppedOnDesk(company, blocked);
}

/** Cards the same stop covers. A person stop is that card. A company stop is every card on its domain. */
export function cardsStoppedWith(
  companies: readonly { id: string; domain?: string | null }[],
  id: string,
  scope: "person" | "company",
) {
  if (scope === "person") return [id];
  const clicked = companies.find((row) => row.id === id);
  const domain = (clicked?.domain ?? "").trim().toLowerCase();
  if (!domain) return [id];
  const ids = companies
    .filter((row) => (row.domain ?? "").trim().toLowerCase() === domain)
    .map((row) => row.id);
  return ids.length > 0 ? ids : [id];
}

/** The block line a successful stop already stores. A second call does not add it again. */
export function withDoNotContactBlock<T extends { blocked: readonly string[] }>(card: T): T {
  const line = cocoBlockCopy("do-not-contact");
  if (card.blocked.includes(line)) return card;
  return { ...card, blocked: [...card.blocked, line] };
}

/**
 * One row of the leads desk. Archived and stopped cards follow only the Archived toggle.
 * A confirmed send leaves the active list until Sent is on.
 * An unsent card still uses leadOnDefaultView, including cocoDraft === "checked".
 */
export function leadOnActiveDesk(
  company: Company,
  cues: { sent?: boolean; sendApproved?: boolean; needsResearch?: boolean } = {},
  toggles: ActiveDeskToggles,
  blocked: readonly string[] = [],
) {
  if (leadAsideFromActive(company, blocked)) return toggles.showArchived;
  if (leadConfirmedSent(company, cues)) return toggles.showSent;
  if (leadOnDefaultView(company, cues)) return true;
  return toggles.showWaiting;
}

/**
 * Default desk views. Checked cards, plus anything already sent.
 * A Needs research card with nothing sourced stays off those views.
 */
export function leadOnDefaultView(
  company: Company,
  cues: { sent?: boolean; sendApproved?: boolean; needsResearch?: boolean } = {},
) {
  if (isTestCard(company)) return false;
  if (company.review === "held" || company.review === "research") return false;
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
    sendApproved: false,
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
  return company.cocoDraft === "pending" || company.cocoDraft === "drafted" || company.cocoDraft === "checked";
}
