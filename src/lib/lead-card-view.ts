import { createElement, useState, type ReactNode } from "react";
import { countryHoldReason } from "../data/hunter-profile.ts";
import { isClearBuyer, isStoredJudgment } from "./buyer-judgment.ts";
import type { CocoJoin, DraftSource } from "./hunter-outreach.ts";
import {
  draftEditWarnings,
  draftRejectionCheck,
  draftRejectionReason,
  emailableLead,
  ensureUnsubscribeLink,
  letterWithoutUnsubscribe,
  outreachFooterPreview,
} from "./outreach-desk.ts";
import { greetingNameCheck } from "./coco-letter.ts";
import { humanizerCheck } from "./humanizer.ts";
import { sentDeskLine } from "./chris-gmail-desk.ts";
import { wordCount } from "./lead-copy.ts";
import type { ConsentDesk } from "./lead-consent.ts";
import type { Company } from "./lead-score.ts";
import { isTestCard } from "./test-card.ts";
import { hasUsableEmail } from "./usable-email.ts";
import { ChevronDown } from "lucide-react";
import { StatusChip } from "./desk-chip.ts";
import { deskButtonClass, deskFieldClass, deskLabelClass, deskLinkClass } from "./desk-styles.ts";
import { refusalCopy, sentReceipt, type SendNowView } from "./desk-view.ts";
import {
  consentPanel,
  footerBlock,
  letterIssueBanner,
  previewFailedBanner,
  previewFallback,
  secondaryButton,
  sendNowButton,
  sendNowLine,
  tertiaryButton,
} from "./lead-send-panel.ts";

export const SKIP_REASONS = [
  ["wrong-size", "Wrong size"],
  ["wrong-sector", "Wrong sector"],
  ["no-retreat-signal", "No retreat signal"],
  ["bad-contact", "Bad contact"],
  ["duplicate", "Duplicate"],
  ["other", "Other"],
] as const;

const STAGE_MARKS = [
  ["replied", "Replied"],
  ["booked", "Booked"],
  ["won", "Won"],
  ["lost", "Lost"],
] as const;

/** Menu items in Not a fit: full-width rows, 44 px high (CO-10 desk look). */
const menuItemClass =
  "flex min-h-11 w-full items-center rounded-xs px-3 text-left text-sm text-coal hover:bg-fossil focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coal";
const kickerClass = deskLabelClass;
/** A gap in the consent record. Tied to line.missing, so a missing line reads in the bad tone. */
export { CONSENT_MISSING_LINE_CLASS } from "./lead-send-panel.ts";

const APPROVED_LINE =
  "This email has not been sent from chris@badlandsbootcamp.com. Preview the letter, then use Send now.";

/** The named contact's published email. Blank and whitespace count as none. */
export function hasPublishedEmail(company: { email?: string | null }) {
  return typeof company.email === "string" && company.email.trim().length > 0;
}

/** Display only. A card outside Canada and the United States, or with no country, stays stored and stays off the lists. */
export function leadInPhaseOne(company: { place?: string | null; city?: string | null }) {
  return !countryHoldReason({ place: company.place, city: company.city });
}

/**
 * A stored judgement hides a card only when it says this contact is not a clear buyer.
 * A card with no stored judgement stays. Nothing here re-judges or rewrites the book.
 */
export function storedJudgmentHides(company: { buyerJudgment?: unknown }) {
  if (!isStoredJudgment(company.buyerJudgment)) return false;
  return !isClearBuyer(company.buyerJudgment);
}

/**
 * A card the desk may list. Canada or the United States, a named person, a verified or published email, and a source URL.
 * Score band is not a gate. A stored buyer judgement of no hides the card.
 * A send block from the outreach join does not remove the card. The card shows the reason instead.
 */
export function leadOnDesk(company: Company, _blocked: readonly string[] = []) {
  if (isTestCard(company)) return false;
  return leadInPhaseOne(company) && hasPublishedEmail(company) && emailableLead(company) && !storedJudgmentHides(company);
}

/** Display list only. The stored book is not changed. */
export function companiesOnDesk<T extends Company>(
  companies: readonly T[],
  blockedById?: Readonly<Record<string, readonly string[] | undefined>>,
): T[] {
  return companies.filter((company) => hasUsableEmail(company) && leadOnDesk(company, blockedById?.[company.id] ?? []));
}

/** Stage and status stay free of the reason. The stored skip reason is one plain line. */
export function skipReasonLines(coco: { stage: string; stageLabel: string; status: string; skipNote: string }) {
  const reason = coco.skipNote.trim();
  if (coco.stageLabel === "Needs research" || reason === "Needs research") return { stage: "Needs research", status: "", note: "" };
  if (coco.stage !== "queued" || !reason) return { stage: coco.stageLabel, status: coco.status, note: "" };
  const stage = coco.stageLabel === "Queued" ? "Queued" : coco.stageLabel;
  const status = coco.status.includes(reason) ? "" : coco.status;
  return { stage, status, note: reason };
}

/** How often an open card asks whether Coco's draft has landed. */
export const COCO_DRAFT_POLL_MS = 12_000;

/** Stop asking after this long and leave the card for Coco's next sweep. */
export const COCO_DRAFT_WAIT_MS = 20 * 60 * 1000;

/** Queued or drafting, with no subject or email for the current touch. A rejected write-back still waits. */
export function cocoAwaitingDraft(coco: Pick<CocoJoin, "stage" | "subject" | "body">) {
  if (coco.stage !== "queued" && coco.stage !== "drafting") return false;
  return coco.subject.trim() === "" && coco.body.trim() === "";
}

/** A Coco draft or Christopher's edited copy. Blank text is not a draft. */
export function hasDraftCopy(...texts: Array<string | null | undefined>) {
  return texts.some((text) => (text ?? "").trim().length > 0);
}

/** The waiting panel. A rejected write-back replaces the blank wait until a draft is accepted. */
export function draftPanelKind(
  coco: Pick<CocoJoin, "stage" | "subject" | "body" | "draftRejected">,
  late = false,
): "writing" | "late" | "rejected" | null {
  if (!cocoAwaitingDraft(coco)) return null;
  if (coco.draftRejected?.at && coco.draftRejected.check) return "rejected";
  return late ? "late" : "writing";
}

export const DRAFT_FLAGGED_COPY = "Draft flagged";

export const UNSUBSCRIBE_ADDED_COPY = "The unsubscribe link was added automatically.";

export type DraftPoll = "poll" | "stop-ready" | "stop-left" | "stop-timeout";

/** Whether the open card should ask again. A failed ask stays on poll and tries later. */
export function draftPollDecision(input: {
  awaiting: boolean;
  elapsedMs: number;
  waitMs?: number;
  closed?: boolean;
}): DraftPoll {
  if (input.closed) return "stop-left";
  if (!input.awaiting) return "stop-ready";
  if (input.elapsedMs >= (input.waitMs ?? COCO_DRAFT_WAIT_MS)) return "stop-timeout";
  return "poll";
}

export type LeadCardActionsProps = {
  cardId: string;
  coco: CocoJoin;
  subject: string;
  body: string;
  menusOpen?: boolean;
  openMenu?: "skip" | "stop" | "stage" | "more" | null;
  onSubject?: (value: string) => void;
  onBody?: (value: string) => void;
  onApproveDraft?: () => void;
  onSkip?: (reason: (typeof SKIP_REASONS)[number][0]) => void;
  onApproveWording?: () => void;
  onSaveCopy?: () => void;
  onStage?: (mark: "replied" | "booked" | "won" | "lost") => void;
  onStop?: (scope: "person" | "company") => void;
  onUnreview?: () => void;
  onWithdraw?: () => void;
  onRefresh?: () => void;
  onHandFile?: () => void;
  /** Set once the wait has run out, or when the last write-back was rejected. */
  draftWait?: "writing" | "late" | "rejected";
  preview?: { to: string; from: string; subject: string; html: string; text: string } | null;
  /** Client-only: this Send now may send (was `sendEnabled`; not OUTREACH_SEND_ENABLED). */
  canSend?: boolean;
  /** How Send now looks and what its line says (desk-view sendNowView). Defaults from canSend and sendReason. */
  sendView?: SendNowView;
  /** The last preview request failed: show the banner and Try again. */
  previewFailed?: boolean;
  onRetrySend?: () => void;
  onRefreshGoogle?: () => void;
  /** The route's preview renderer (sandboxed iframe and tabs). Defaults to the plain-text view. */
  renderPreview?: (preview: { to: string; from: string; subject: string; html: string; text: string }) => ReactNode;
  /** Google isn't connected: "Before you send" adds the line. */
  googleMissing?: boolean;
  /** Legal consent for this card. Shown above Send now. */
  consent?: ConsentDesk;
  sendReason?: string;
  sendRules?: string[];
  onPreview?: () => void;
  onSend?: () => void;
  sentAt?: string;
  gmailMessageId?: string;
};

/** The banner already names this check, so the line under the word count does not repeat it. */
function bannerAlreadyStates(warning: string, notes: string[]) {
  const fact = warning.includes("Tess and I")
    ? "tess and i"
    : warning.includes("em dash")
      ? "em dash"
      : warning.includes("a price")
        ? "price"
        : "";
  if (!fact) return false;
  return notes.some((note) => note.toLowerCase().includes(fact));
}

function optionButton(label: string, onClick: (() => void) | undefined, key?: string) {
  return createElement("button", { key, type: "button", role: "menuitem", className: menuItemClass, onClick }, label);
}

export function LeadCardActions({
  cardId,
  coco,
  subject,
  body,
  menusOpen = false,
  openMenu = null,
  onSubject,
  onBody,
  onApproveDraft,
  onSkip,
  onApproveWording,
  onSaveCopy,
  onStage,
  onStop,
  onWithdraw,
  draftWait,
  preview = null,
  canSend = false,
  sendView,
  previewFailed = false,
  onRetrySend,
  onRefreshGoogle,
  renderPreview,
  googleMissing = false,
  consent,
  sendReason = "",
  sendRules = [],
  onPreview,
  onSend,
  sentAt = "",
  gmailMessageId = "",
}: LeadCardActionsProps) {
  const [fitOpen, setFitOpen] = useState(false);
  const warnings = draftEditWarnings(subject, body);
  const voice = humanizerCheck(
    subject,
    body,
    coco.voiceReference ?? { hookText: coco.letterHook, signalNote: coco.letterSignal },
  );
  const badGreeting = greetingNameCheck(body);
  const letterCheck = draftRejectionCheck(subject, body);
  const editable = coco.stage === "draft-ready" || Boolean(coco.draftFlag);
  const awaiting = cocoAwaitingDraft(coco);
  const editorFlag = coco.draftFlag || "";
  const waitReason =
    awaiting && (draftWait === "rejected" || Boolean(coco.draftRejected?.check))
      ? draftRejectionReason(coco.draftRejected?.check ?? "rejected")
      : "";
  const wait = waitReason ? null : !awaiting ? null : draftWait === "late" ? "late" : "writing";
  const skip = skipReasonLines(coco);
  const hasDraft = hasDraftCopy(subject, body, coco.subject, coco.body);
  const showEditor = hasDraft || Boolean(coco.draftFlag);
  const link = coco.unsubscribeUrl;
  const letter = link ? letterWithoutUnsubscribe(body, link) : body;
  const rows = Math.min(
    40,
    Math.max(4, letter.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 68)), 0)),
  );
  const words = letter.trim() ? `${wordCount(letter)} words` : "No draft yet.";
  const sources = hasDraft ? (coco.sources ?? []) : [];
  const approveBlocked = !voice.pass || badGreeting || Boolean(letterCheck);
  const shownStage = approveBlocked && coco.stage === "draft-ready" ? "Needs edit" : skip.stage;
  const fitMenu = menusOpen || openMenu === "skip" || openMenu === "stop" || fitOpen;
  function toggleFit() {
    if (menusOpen || openMenu) return;
    setFitOpen((open) => !open);
  }
  const ruleNotes = [
    ...(editorFlag ? [editorFlag] : []),
    ...(badGreeting ? ["The greeting name is initials, one or two letters, or all capitals."] : []),
    ...voice.notes,
  ];
  const shownWarnings = warnings.filter((warning) => !bannerAlreadyStates(warning, ruleNotes));
  const showRedraft = Boolean(coco.draftFlag);
  const receiptAt = sentAt || coco.lastSentAt;
  const receiptId = gmailMessageId || coco.gmailMessageId;
  const receipt = receiptId ? sentReceipt(receiptAt) || sentDeskLine(receiptAt) || "Sent" : "";
  const consentBlock = consentPanel(consent, { googleMissing });
  const send: SendNowView = sendView ?? {
    look: canSend ? "primary" : sendReason ? "blocked" : "disabled",
    line: sendReason ? refusalCopy(sendReason).copy : canSend ? "" : "Preview the letter to turn on Send now.",
    banner: Boolean(sendReason),
    link: null,
    retry: false,
    refresh: false,
  };
  const sendLineId = `${cardId}-send-line`;
  return createElement(
    "div",
    { className: "grid gap-6", "data-stage": coco.stage },
    receipt
      ? createElement(
          "div",
          { className: "grid gap-1", "data-sent": "gmail" },
          createElement(StatusChip, { kind: "sent", label: receipt.startsWith("Sent") ? receipt : `Sent · ${receipt}`, size: "md" }),
          createElement("p", { className: "text-xs text-muted" }, `Gmail message ID ${receiptId}`),
        )
      : null,
    createElement(
      "div",
      { className: "grid gap-1" },
      createElement("p", { className: kickerClass }, "Stage"),
      createElement("p", { className: "text-sm text-coal" }, shownStage),
      skip.status ? createElement("p", { className: "text-sm text-shale" }, skip.status) : null,
      skip.note ? createElement("p", { className: "text-sm text-coal" }, skip.note) : null,
    ),
    waitReason ? flaggedPanel(waitReason) : wait ? draftingPanel(wait) : null,
    coco.blocked.length > 0
      ? createElement(
          "ul",
          { className: "grid gap-1" },
          coco.blocked.map((reason) => createElement("li", { key: reason, className: "text-sm text-coal" }, reason)),
        )
      : null,
    showEditor
      ? createElement(
          "div",
          { className: "grid gap-6" },
          createElement(
            "div",
            { className: "grid gap-2" },
          coco.touch ? createElement("p", { className: "text-sm text-shale" }, `Touch ${coco.touch} of 3.`) : null,
          coco.greetingNote
            ? createElement("p", { className: "text-sm text-coal", "data-greeting": "neutral" }, coco.greetingNote)
            : null,
          coco.wordingNote ? createElement("p", { className: "text-sm text-coal" }, coco.wordingNote) : null,
          approveBlocked && ruleNotes.length > 0
            ? letterIssueBanner({
                flagged: Boolean(editorFlag),
                title: editorFlag ? DRAFT_FLAGGED_COPY : "This letter is not ready to send.",
                notes: ruleNotes,
                dataHooks: {
                  "data-humanizer": voice.pass ? "pass" : "fail",
                  ...(editorFlag ? { "data-draft-flag": "failed" } : {}),
                },
              })
            : null,
          createElement(
            "label",
            { className: "grid gap-2", htmlFor: `${cardId}-subject` },
            createElement("span", { className: kickerClass }, "Subject"),
            createElement("input", {
              id: `${cardId}-subject`,
              className: deskFieldClass,
              value: subject,
              readOnly: !editable,
              onChange: (event: { target: { value: string } }) => onSubject?.(event.target.value),
            }),
          ),
          createElement(
            "label",
            { className: "grid gap-2", htmlFor: `${cardId}-body` },
            createElement("span", { className: kickerClass }, "Email"),
            createElement("textarea", {
              id: `${cardId}-body`,
              rows,
              className: `${deskFieldClass} h-auto py-2 whitespace-pre-wrap [field-sizing:content]`,
              value: letter,
              readOnly: !editable,
              onChange: (event: { target: { value: string } }) => {
                const next = event.target.value;
                onBody?.(link ? ensureUnsubscribeLink(next, link).body : next);
              },
            }),
          ),
          createElement(
            "div",
            { className: "flex flex-wrap items-baseline justify-between gap-4 text-xs" },
            createElement("span", { className: "text-shale" }, coco.problems[0] ?? ""),
            createElement("span", { className: "tabular-nums text-muted" }, words),
          ),
          shownWarnings.map((warning) => createElement("p", { key: warning, className: "text-sm text-coal" }, warning)),
          footerBlock(
            outreachFooterPreview(),
          ),
          ),
          consentBlock,
          coco.canWithdraw
            ? createElement(
                "div",
                { className: "grid gap-2", "data-wording": "approved" },
                createElement(StatusChip, { kind: "ok", label: "Wording approved" }),
                createElement("p", { className: "text-sm text-coal", "data-send-path": "explicit" }, APPROVED_LINE),
              )
            : null,
          createElement(
            "div",
            {
              className:
                "sticky bottom-0 z-10 -mx-4 grid gap-4 border-t border-line bg-paper px-4 py-4 sm:static sm:mx-0 sm:px-0 sm:pb-0",
              "data-actions": "send",
            },
            createElement(
              "div",
              { className: "grid gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-4" },
              createElement(
                "div",
                { className: "flex flex-wrap items-center gap-2" },
                tertiaryButton("Save draft", onSaveCopy, "save"),
                showRedraft ? secondaryButton("Redraft", onApproveDraft, { key: "redraft" }) : null,
                coco.canWithdraw ? secondaryButton("Take back wording approval", onWithdraw, { key: "withdraw" }) : null,
              ),
              createElement(
                "div",
                { className: "flex gap-2" },
                secondaryButton("Preview", onPreview, { icon: "eye", className: "flex-1 sm:flex-none" }),
                sendNowButton(send, canSend, onSend, sendLineId),
              ),
            ),
            sendNowLine(send, sendLineId, sendRules, { onRetry: onRetrySend ?? onSend, onRefresh: onRefreshGoogle }),
          ),
          previewFailed
            ? previewFailedBanner(onPreview)
            : preview
              ? createElement("div", { className: "desk-reveal" }, renderPreview ? renderPreview(preview) : previewFallback(preview))
              : null,
        )
      : null,
    createElement(
      "div",
      { className: "flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4", "data-actions": "card" },
      createElement(
        "label",
        { className: "flex items-center gap-2" },
        createElement("span", { className: kickerClass }, "Outcome"),
        createElement(
          "select",
          {
            className: `${deskFieldClass} w-56`,
            "aria-label": "Outcome",
            defaultValue: "",
            onChange: (event: { target: { value: string } }) => {
              const mark = event.target.value;
              if (mark === "replied" || mark === "booked" || mark === "won" || mark === "lost") onStage?.(mark);
            },
          },
          createElement("option", { value: "" }, "None yet"),
          ...STAGE_MARKS.map(([mark, label]) => createElement("option", { key: mark, value: mark }, label)),
        ),
      ),
      createElement(
        "div",
        { className: "relative", "data-actions": "lead-card" },
        createElement(
          "button",
          {
            type: "button",
            className: deskButtonClass("tertiary", fitMenu ? "text-coal" : ""),
            "aria-expanded": fitMenu,
            "aria-haspopup": "menu",
            onClick: toggleFit,
          },
          "Not a fit",
          createElement(ChevronDown, {
            size: 16,
            strokeWidth: 1.75,
            "aria-hidden": true,
            className: `transition-transform duration-150 ease-brand ${fitMenu ? "rotate-180" : ""}`,
          }),
        ),
        fitMenu
          ? createElement(
              "div",
              {
                className: "desk-reveal absolute right-0 z-20 mt-1 w-64 border border-line bg-paper p-2 shadow-sm",
                "data-menu": "skip",
                role: "menu",
              },
              ...SKIP_REASONS.map(([reason, label]) => optionButton(label, () => onSkip?.(reason), reason)),
              createElement("div", { className: "my-2 border-t border-line", role: "separator" }),
              optionButton("Do not contact this person", () => onStop?.("person"), "person"),
              optionButton("Do not contact this company", () => onStop?.("company"), "company"),
            )
          : null,
      ),
    ),
    sources.length > 0 ? draftSourceList(sources) : null,
  );
}

function draftSourceList(sources: DraftSource[]) {
  return createElement(
    "div",
    null,
    createElement("p", { className: kickerClass }, "Sources"),
    createElement(
      "ul",
      { className: "mt-2 grid gap-1" },
      sources.map((source, index) =>
        createElement(
          "li",
          { key: `${source.url}-${index}` },
          createElement(
            "a",
            {
              className: `text-sm ${deskLinkClass}`,
              target: "_blank",
              href: source.url,
              rel: "noopener noreferrer",
            },
            source.url,
          ),
          source.note ? createElement("span", { className: "block text-sm text-shale" }, source.note) : null,
        ),
      ),
    ),
  );
}

function flaggedPanel(reason: string) {
  return createElement(
    "div",
    {
      className: "grid gap-1 rounded-xs bg-bad-tint p-3 text-sm text-bad",
      role: "status",
      "data-draft-flag": "failed",
    },
    createElement("p", { className: "font-semibold" }, DRAFT_FLAGGED_COPY),
    createElement("p", null, reason),
  );
}

function draftingPanel(kind: "writing" | "late") {
  const late = kind === "late";
  return createElement(
    "div",
    {
      className: "grid gap-2 border border-line bg-fossil p-4",
      role: "status",
      "data-draft-wait": kind,
    },
    createElement(
      "div",
      { className: "flex items-center gap-3" },
      late ? null : spinner(),
      createElement("p", { className: "text-sm font-semibold text-coal" }, "Coco drafting"),
    ),
    createElement(
      "p",
      { className: "text-sm text-shale" },
      late
        ? "The draft has not arrived yet. Coco's next sweep will pick it up."
        : "This usually takes a few minutes. You can leave this page.",
    ),
  );
}

function spinner() {
  return createElement(
    "svg",
    {
      className: "size-4 shrink-0 animate-spin text-sandstone-ink",
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
    },
    createElement("circle", {
      cx: "12",
      cy: "12",
      r: "9",
      stroke: "currentColor",
      strokeWidth: "2",
      opacity: "0.25",
    }),
    createElement("path", {
      d: "M12 3a9 9 0 0 1 9 9",
      stroke: "currentColor",
      strokeWidth: "2",
      strokeLinecap: "round",
    }),
  );
}

export function emptyCoco(partial: Partial<CocoJoin> = {}): CocoJoin {
  return {
    stage: "queued",
    stageLabel: "Queued",
    status: "",
    touch: null,
    subject: "",
    body: "",
    problems: [],
    blocked: [],
    skipNote: "",
    draftRejected: null,
    draftFlag: "",
    unsubscribeAppended: false,
    sources: [],
    canApproveDraft: true,
    canApproveWording: false,
    canWithdraw: false,
    wordingNote: "",
    unsubscribeUrl: null,
    lastSentAt: "",
    gmailMessageId: "",
    humanizerPass: false,
    humanizerNotes: [],
    greetingNote: "",
    ...partial,
  };
}
