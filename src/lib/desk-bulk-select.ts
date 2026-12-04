/**
 * Which visible lead cards Send All may select, and the controls above the list.
 * This file has no Node-only imports. Sending stays in the server function.
 */

import { createElement, type ReactNode } from "react";

export const BULK_UNCHECKED = "Coco has not checked this letter.";
export const BULK_NO_LETTER = "No letter on this card.";
export const BULK_ALREADY_SENT = "Already sent for this touch.";
export const BULK_SELECT_ALL = "Select all";
export const BULK_CONFIRM_TITLE = "Send these emails";
export const BULK_CONFIRM_BUTTON = "Send these";
export const BULK_CANCEL_BUTTON = "Cancel";
export const BULK_CONSENT_LINE = "Every card has a complete consent record.";

export type BulkSelection = "none" | "some" | "all";

export type BulkCard = {
  id: string;
  org: string;
  email: string;
  buyerName: string;
  cocoDraft?: string | null;
  touch: number | null;
  subject: string;
  body: string;
};

export function sendAllLabel(count: number) {
  return `Send All (${count})`;
}

export function bulkConfirmCount(count: number) {
  return count === 1 ? "1 email" : `${count} emails`;
}

/** The To header Send now would use. Name and address only. */
export function bulkToAddress(card: Pick<BulkCard, "email" | "buyerName">) {
  const email = card.email.trim();
  const name = card.buyerName.replace(/[\r\n<>"]/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return email;
  return `${name} <${email}>`;
}

/**
 * A visible card is sendable when Coco's letter is checked and that touch has not been sent.
 * Anything else stays on the list with a disabled checkbox.
 */
export function bulkSendChoice(card: Pick<BulkCard, "cocoDraft" | "touch" | "subject" | "body">) {
  if (card.cocoDraft !== "checked") return { sendable: false, reason: BULK_UNCHECKED };
  if (card.touch == null) return { sendable: false, reason: BULK_ALREADY_SENT };
  if (!card.subject.trim() || !card.body.trim()) return { sendable: false, reason: BULK_NO_LETTER };
  return { sendable: true, reason: "" };
}

export function bulkSendableIds(cards: readonly BulkCard[]) {
  return cards.filter((card) => bulkSendChoice(card).sendable).map((card) => card.id);
}

export function selectedSendableIds(sendableIds: readonly string[], selected: ReadonlySet<string>) {
  return sendableIds.filter((id) => selected.has(id));
}

export function bulkSelectionState(sendableCount: number, selectedCount: number): BulkSelection {
  if (sendableCount === 0 || selectedCount === 0) return "none";
  if (selectedCount >= sendableCount) return "all";
  return "some";
}

/** Selects every currently sendable id, or clears those ids when they are already selected. */
export function toggleBulkSelectAll(sendableIds: readonly string[], selected: ReadonlySet<string>) {
  const next = new Set(selected);
  const all = sendableIds.length > 0 && sendableIds.every((id) => next.has(id));
  if (all) {
    for (const id of sendableIds) next.delete(id);
  } else {
    for (const id of sendableIds) next.add(id);
  }
  for (const id of [...next]) {
    if (!sendableIds.includes(id)) next.delete(id);
  }
  return next;
}

const buttonClass =
  "inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xs border border-ember bg-ember px-3 text-sm font-semibold text-coal";
/** §7.1 disabled (B1-14): solid fossil, muted text 5.61:1, the 1px line border kept, no opacity. Send All at zero, Send these while sending. */
const buttonDisabledClass =
  "inline-flex h-11 cursor-not-allowed items-center justify-center gap-2 whitespace-nowrap rounded-xs border border-line bg-fossil px-3 text-sm font-semibold text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coal";
const quietClass =
  "inline-flex h-11 items-center justify-center whitespace-nowrap px-3 text-sm font-semibold text-shale underline decoration-shale/40 underline-offset-2";

export function LeadBulkCheckbox({
  id,
  org,
  sendable,
  reason,
  checked,
  onToggle,
}: {
  id: string;
  org: string;
  sendable: boolean;
  reason: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return createElement("input", {
    id: `lead-select-${id}`,
    type: "checkbox",
    className: "size-4 shrink-0 accent-ember",
    checked: sendable && checked,
    disabled: !sendable,
    title: sendable ? `Select ${org}` : reason,
    "aria-label": sendable ? `Select ${org}` : `${org}. ${reason}`,
    "data-bulk-sendable": sendable ? "true" : "false",
    onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    onChange: () => {
      if (sendable) onToggle();
    },
  });
}

export function LeadBulkResult({ line, result, reason }: { line: string; result: string; reason: string }) {
  if (!line) return null;
  return createElement(
    "span",
    {
      className: "mt-1 block text-xs font-semibold normal-case tracking-normal text-coal",
      "data-bulk-result": result,
      "data-bulk-reason": reason,
    },
    line,
  );
}

export function LeadBulkBar({
  sendableCount,
  selectedCount,
  selection,
  googleConnected,
  googleUnknown = false,
  sending,
  confirming,
  confirmItems,
  onSelectAll,
  onOpenConfirm,
  onConfirm,
  onCancel,
}: {
  sendableCount: number;
  selectedCount: number;
  selection: BulkSelection;
  googleConnected: boolean;
  /** Google's status couldn't be loaded (CO-10). The reason then matches the status panel, not "Reconnect Google". */
  googleUnknown?: boolean;
  sending: boolean;
  confirming: boolean;
  confirmItems: Array<{ id: string; to: string; email: string; subject: string }>;
  onSelectAll: () => void;
  onOpenConfirm: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const sendDisabled = !googleConnected || selectedCount === 0 || sending;
  const title = !googleConnected ? (googleUnknown ? "Google status unknown" : "Reconnect Google") : selectedCount === 0 ? "Select a letter to send" : undefined;
  // W9: the reason is a visible line tied to the button, so keyboard and touch users get it too (not only title).
  const reason = sending ? "Sending…" : sendDisabled ? title : undefined;
  const nodes: ReactNode[] = [
    createElement(
      "div",
      { key: "bar", className: "flex flex-wrap items-center gap-4 py-2" },
      createElement(
        "label",
        { className: "flex items-center gap-2 text-sm text-coal", htmlFor: "lead-select-all" },
        createElement("input", {
          id: "lead-select-all",
          type: "checkbox",
          className: "size-4 accent-ember",
          checked: selection === "all" && sendableCount > 0,
          disabled: sendableCount === 0,
          "aria-checked": selection === "some" ? "mixed" : selection === "all" && sendableCount > 0 ? "true" : "false",
          ref: (node: HTMLInputElement | null) => {
            if (node) node.indeterminate = selection === "some";
          },
          onChange: onSelectAll,
        }),
        BULK_SELECT_ALL,
      ),
      createElement(
        "button",
        {
          id: "lead-send-all",
          type: "button",
          className: sendDisabled ? buttonDisabledClass : buttonClass,
          // Stays focusable so the reason line is reachable; a click is ignored while it cannot send.
          "aria-disabled": sendDisabled || undefined,
          "aria-describedby": reason ? "lead-send-all-reason" : undefined,
          title,
          onClick: sendDisabled ? undefined : onOpenConfirm,
        },
        sendAllLabel(selectedCount),
      ),
      reason ? createElement("span", { key: "reason", id: "lead-send-all-reason", className: "text-xs text-shale" }, reason) : null,
    ),
  ];
  if (confirming) {
    nodes.push(
      createElement(
        "div",
        {
          key: "confirm",
          className: "mb-3 grid gap-3 border border-line bg-paper p-4",
          "data-bulk-confirm": "true",
        },
        createElement("p", { className: "text-sm font-semibold text-coal" }, BULK_CONFIRM_TITLE),
        createElement(
          "p",
          { className: "text-sm text-coal", "data-bulk-count": String(confirmItems.length) },
          bulkConfirmCount(confirmItems.length),
        ),
        createElement("p", { className: "text-sm text-coal" }, BULK_CONSENT_LINE),
        createElement(
          "ul",
          { className: "grid gap-2" },
          confirmItems.map((item) =>
            createElement(
              "li",
              { key: item.id, className: "text-sm text-coal" },
              createElement("p", null, `To ${item.to}`),
              createElement("p", null, item.email),
              createElement("p", null, `Subject ${item.subject}`),
            ),
          ),
        ),
        createElement(
          "div",
          { className: "flex flex-wrap gap-2" },
          createElement(
            "button",
            {
              id: "lead-send-these",
              type: "button",
              className: sending ? buttonDisabledClass : buttonClass,
              disabled: sending || confirmItems.length === 0,
              onClick: onConfirm,
            },
            BULK_CONFIRM_BUTTON,
          ),
          createElement(
            "button",
            {
              id: "lead-send-cancel",
              type: "button",
              className: quietClass,
              disabled: sending,
              onClick: onCancel,
            },
            BULK_CANCEL_BUTTON,
          ),
        ),
      ),
    );
  }
  return createElement("div", { "data-bulk-send": "desk" }, ...nodes);
}
