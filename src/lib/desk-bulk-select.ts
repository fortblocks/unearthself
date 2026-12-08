/**
 * Which visible lead cards Send All may select, and the controls above the list.
 * This file has no Node-only imports. Sending stays in the server function.
 */

import { createElement, type ReactNode } from "react";
import { CONSENT_CONFLICT_OPEN, sendBlockedByConflict } from "./consent-conflict.ts";
import {
  CONSENT_LEGACY_UNSTAMPED,
  consentDesk,
  consentSendRefusal,
  consentSendingHeld,
  SEND_ALL_HELD_HELPER,
  SEND_ALL_HELD_LABEL,
} from "./lead-consent.ts";
import type { LeadConsent } from "./lead-score.ts";

export const BULK_UNCHECKED = "Coco has not checked this letter.";
export const BULK_NO_LETTER = "No letter on this card.";
export const BULK_ALREADY_SENT = "Already sent for this touch.";
export const BULK_SELECT_ALL = "Select all";
export const BULK_CONFIRM_TITLE = "Send these emails";
export const BULK_CONFIRM_BUTTON = "Send these";
export const BULK_CANCEL_BUTTON = "Cancel";
export const BULK_CLOSE_BUTTON = "Close";
export const BULK_CONSENT_LINE = "Every card has a complete consent record.";
export const BULK_NOTHING_LINE = "Nothing to send. The selected letters are no longer ready.";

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
  place?: string | null;
  city?: string | null;
  consent?: LeadConsent | null;
  consentConflicts?: unknown;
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

export function bulkLeftOutLine(leftOut: number, selected: number) {
  return `${leftOut} of ${selected} left out for missing consent.`;
}

export type BulkLeftOut = {
  id: string;
  org: string;
  fields: string[];
};

export type BulkConsentSplit = {
  /** Selected letters considered for Send All. */
  n: number;
  /** How many of those consentSendRefusal left out. */
  k: number;
  passIds: string[];
  leftOut: BulkLeftOut[];
  line: string;
  nothingToSend: boolean;
};

type LetterCard = Pick<BulkCard, "cocoDraft" | "touch" | "subject" | "body">;
type ConsentFields = Pick<BulkCard, "place" | "city" | "consent" | "consentConflicts">;

function sendRefusal(card: ConsentFields) {
  if (sendBlockedByConflict(card)) return CONSENT_CONFLICT_OPEN;
  return consentSendRefusal(card);
}

/** Coco checked, a touch still open, and a letter. Consent is a separate check. */
function letterChoice(card: LetterCard) {
  if (card.cocoDraft !== "checked") return { sendable: false, reason: BULK_UNCHECKED };
  if (card.touch == null) return { sendable: false, reason: BULK_ALREADY_SENT };
  if (!card.subject.trim() || !card.body.trim()) return { sendable: false, reason: BULK_NO_LETTER };
  return { sendable: true, reason: "" };
}

/** Missing consent-desk lines. A refusal with no missing line keeps the desk line that explains it. */
function consentGapFields(card: ConsentFields) {
  if (sendBlockedByConflict(card)) return [CONSENT_CONFLICT_OPEN];
  const lines = consentDesk(card).lines;
  const missing = lines.filter((line) => line.missing).map((line) => line.text);
  if (missing.length) return missing;
  const refusal = consentSendRefusal(card);
  if (refusal === "") return [];
  if (refusal === CONSENT_LEGACY_UNSTAMPED) return [refusal];
  const statement = lines.find((line) => line.label === "noUnsolicitedStatement");
  return statement ? [statement.text] : [refusal];
}

/**
 * A visible card is sendable when Coco's letter is checked, that touch has not been sent,
 * and consentSendRefusal is empty. Anything else stays on the list with a disabled checkbox.
 */
export function bulkSendChoice(card: LetterCard & ConsentFields) {
  const letter = letterChoice(card);
  if (!letter.sendable) return letter;
  const refusal = sendRefusal(card);
  if (refusal !== "") return { sendable: false, reason: refusal };
  return { sendable: true, reason: "" };
}

/**
 * Split the selected letters by consentSendRefusal.
 * Only an empty refusal passes. n is the selected count. k is how many were left out.
 */
export function splitBulkConsent(cards: readonly BulkCard[]): BulkConsentSplit {
  const passIds: string[] = [];
  const leftOut: BulkLeftOut[] = [];
  for (const card of cards) {
    if (sendRefusal(card) === "") {
      passIds.push(card.id);
      continue;
    }
    leftOut.push({ id: card.id, org: card.org, fields: consentGapFields(card) });
  }
  const n = cards.length;
  const k = leftOut.length;
  if (n > 0 && k === n) {
    return { n, k, passIds, leftOut, line: BULK_NOTHING_LINE, nothingToSend: true };
  }
  if (k > 0) {
    return { n, k, passIds, leftOut, line: bulkLeftOutLine(k, n), nothingToSend: false };
  }
  return { n, k, passIds, leftOut, line: BULK_CONSENT_LINE, nothingToSend: false };
}

/** Letter-ready cards in the selection, then the consent split. Checked letters that fail consent stay in n and are left out. */
export function bulkConfirmSelection(cards: readonly BulkCard[], selected: ReadonlySet<string>) {
  return splitBulkConsent(cards.filter((card) => selected.has(card.id) && letterChoice(card).sendable));
}

export type BulkSendClick = { send: true; ids: string[] } | { send: false; split: BulkConsentSplit };

/**
 * Click of Send these. Only snapshot ids are considered, in snapshot order.
 * Every snapshot id must still pass consent or nothing is sent.
 * A revised split is the fresh confirm. None left is the nothing-to-send state.
 */
export function decideBulkSendClick(snapshotIds: readonly string[], cards: readonly BulkCard[]): BulkSendClick {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const present = snapshotIds.flatMap((id) => {
    const card = byId.get(id);
    return card ? [card] : [];
  });
  const passing = present.filter((card) => sendRefusal(card) === "").map((card) => card.id);
  if (snapshotIds.length > 0 && passing.length === snapshotIds.length) return { send: true, ids: passing };
  const split = splitBulkConsent(present);
  const missing = snapshotIds.length - present.length;
  if (missing === 0 && split.passIds.length > 0) return { send: false, split };
  const n = snapshotIds.length;
  const k = n - split.passIds.length;
  if (split.passIds.length === 0) {
    return { send: false, split: { ...split, n, k, passIds: [], line: BULK_NOTHING_LINE, nothingToSend: true } };
  }
  return { send: false, split: { ...split, n, k, line: bulkLeftOutLine(k, n), nothingToSend: false } };
}

/** Send All's confirm opens only when sending is not held. The other checks stay. */
export function openLeadBulkConfirm(input: {
  held: boolean;
  selectionLocked: boolean;
  googleConnected: boolean;
  cards: readonly BulkCard[];
  selected: ReadonlySet<string>;
}): { opened: false } | { opened: true; split: BulkConsentSplit } {
  if (input.held) return { opened: false };
  if (input.selectionLocked || !input.googleConnected) return { opened: false };
  const split = bulkConfirmSelection(input.cards, input.selected);
  if (split.n === 0) return { opened: false };
  return { opened: true, split };
}

/** Send these does nothing while sending is held. A changed snapshot revises the confirm instead of sending. */
export function confirmLeadBulkSend(input: {
  held: boolean;
  sending: boolean;
  items: readonly { id: string }[] | null;
  cards: readonly BulkCard[];
}): { kind: "blocked" } | { kind: "revise"; split: BulkConsentSplit } | { kind: "send"; ids: string[] } {
  if (input.held) return { kind: "blocked" };
  if (!input.items || input.sending) return { kind: "blocked" };
  const decision = decideBulkSendClick(
    input.items.map((item) => item.id),
    input.cards,
  );
  if (!decision.send) return { kind: "revise", split: decision.split };
  return { kind: "send", ids: decision.ids };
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
const buttonDisabledClass =
  "inline-flex h-11 cursor-not-allowed items-center justify-center gap-2 whitespace-nowrap rounded-xs border border-line bg-fossil px-3 text-sm font-semibold text-muted";
const quietClass =
  "inline-flex h-11 items-center justify-center whitespace-nowrap px-3 text-sm font-semibold text-shale underline decoration-shale/40 underline-offset-2";

export function LeadBulkCheckbox({
  id,
  org,
  sendable,
  reason,
  checked,
  locked = false,
  onToggle,
}: {
  id: string;
  org: string;
  sendable: boolean;
  reason: string;
  checked: boolean;
  locked?: boolean;
  onToggle: () => void;
}) {
  const open = sendable && !locked;
  return createElement("input", {
    id: `lead-select-${id}`,
    type: "checkbox",
    className: "size-4 shrink-0 accent-ember",
    checked: sendable && checked,
    disabled: !open,
    title: sendable ? `Select ${org}` : reason,
    "aria-label": sendable ? `Select ${org}` : `${org}. ${reason}`,
    "data-bulk-sendable": sendable ? "true" : "false",
    "data-bulk-locked": locked ? "true" : "false",
    onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    onChange: () => {
      if (open) onToggle();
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
  sending,
  confirming,
  confirmItems,
  confirmConsent,
  onSelectAll,
  onOpenConfirm,
  onConfirm,
  onCancel,
}: {
  sendableCount: number;
  selectedCount: number;
  selection: BulkSelection;
  googleConnected: boolean;
  sending: boolean;
  confirming: boolean;
  confirmItems: Array<{ id: string; to: string; email: string; subject: string }>;
  confirmConsent?: BulkConsentSplit;
  onSelectAll: () => void;
  onOpenConfirm: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const held = consentSendingHeld();
  const selectionHeld = held && selectedCount > 0;
  const sendDisabled = !googleConnected || selectedCount === 0 || sending || selectionHeld;
  const title = !googleConnected
    ? "Reconnect Google"
    : selectedCount === 0
      ? "Select a letter to send"
      : selectionHeld
        ? SEND_ALL_HELD_HELPER
        : undefined;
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
          disabled: sendableCount === 0 || confirming,
          "aria-checked": selection === "some" ? "mixed" : selection === "all" && sendableCount > 0 ? "true" : "false",
          ref: (node: HTMLInputElement | null) => {
            if (node) node.indeterminate = selection === "some";
          },
          onChange: () => {
            if (!confirming) onSelectAll();
          },
        }),
        BULK_SELECT_ALL,
      ),
      createElement(
        "button",
        {
          id: "lead-send-all",
          type: "button",
          className: sendDisabled ? buttonDisabledClass : buttonClass,
          disabled: sendDisabled,
          "aria-disabled": sendDisabled ? "true" : "false",
          ...(selectionHeld
            ? { "aria-describedby": "send-all-hold", "aria-label": `${SEND_ALL_HELD_LABEL}. ${sendAllLabel(selectedCount)}` }
            : {}),
          title,
          onClick: selectionHeld ? undefined : onOpenConfirm,
        },
        selectionHeld ? SEND_ALL_HELD_LABEL : sendAllLabel(selectedCount),
      ),
      selectionHeld
        ? createElement("p", { id: "send-all-hold", className: "text-sm text-coal" }, SEND_ALL_HELD_HELPER)
        : null,
    ),
  ];
  if (confirming) {
    const consent = confirmConsent ?? {
      n: confirmItems.length,
      k: 0,
      passIds: confirmItems.map((item) => item.id),
      leftOut: [],
      line: BULK_CONSENT_LINE,
      nothingToSend: false,
    };
    const leftOutList =
      consent.leftOut.length === 0
        ? null
        : createElement(
            "ul",
            { className: "grid gap-2", "data-bulk-left-out": "true" },
            consent.leftOut.map((item) =>
              createElement(
                "li",
                { key: item.id, className: "text-sm text-coal", "data-bulk-left-out-id": item.id },
                createElement("p", { className: "font-medium" }, item.org),
                ...item.fields.map((field, index) => createElement("p", { key: `${item.id}-${index}` }, field)),
              ),
            ),
          );
    const sendList = createElement(
      "ul",
      {
        key: "send",
        className: "grid gap-2",
        ...(consent.k > 0 ? { "data-bulk-will-send": "true" } : {}),
      },
      confirmItems.map((item) =>
        createElement(
          "li",
          { key: item.id, className: "text-sm text-coal" },
          createElement("p", null, `To ${item.to}`),
          createElement("p", null, item.email),
          createElement("p", null, `Subject ${item.subject}`),
        ),
      ),
    );
    nodes.push(
      createElement(
        "div",
        {
          key: "confirm",
          className: "mb-3 grid gap-3 border border-line bg-paper p-4",
          "data-bulk-confirm": "true",
          "data-bulk-consent": consent.nothingToSend ? "none" : consent.k > 0 ? "partial" : "all",
        },
        ...(consent.nothingToSend
          ? [
              createElement("p", { key: "none", className: "text-sm text-coal" }, consent.line),
              leftOutList,
              createElement(
                "div",
                { key: "close", className: "flex flex-wrap gap-2" },
                createElement(
                  "button",
                  {
                    id: "lead-send-close",
                    type: "button",
                    className: quietClass,
                    onClick: onCancel,
                  },
                  BULK_CLOSE_BUTTON,
                ),
              ),
            ]
          : [
              createElement("p", { key: "title", className: "text-sm font-semibold text-coal" }, BULK_CONFIRM_TITLE),
              createElement(
                "p",
                { key: "count", className: "text-sm text-coal", "data-bulk-count": String(confirmItems.length) },
                bulkConfirmCount(confirmItems.length),
              ),
              createElement("p", { key: "consent", className: "text-sm text-coal" }, consent.line),
              ...(consent.k > 0
                ? [
                    createElement(
                      "p",
                      { key: "will-head", className: "text-sm font-semibold text-coal" },
                      `Will send (${consent.n - consent.k})`,
                    ),
                    sendList,
                    createElement(
                      "p",
                      { key: "left-head", className: "text-sm font-semibold text-coal" },
                      `Left out (${consent.k})`,
                    ),
                    leftOutList,
                  ]
                : [sendList]),
              createElement(
                "div",
                { key: "actions", className: "flex flex-wrap gap-2" },
                createElement(
                  "button",
                  {
                    id: "lead-send-these",
                    type: "button",
                    className: sending || held ? buttonDisabledClass : buttonClass,
                    disabled: sending || confirmItems.length === 0 || held,
                    "aria-disabled": sending || confirmItems.length === 0 || held ? "true" : "false",
                    ...(held ? { "aria-describedby": "send-these-hold" } : {}),
                    onClick: held ? undefined : onConfirm,
                  },
                  BULK_CONFIRM_BUTTON,
                ),
                held
                  ? createElement("p", { id: "send-these-hold", className: "text-sm text-coal" }, SEND_ALL_HELD_HELPER)
                  : null,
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
            ]),
      ),
    );
  }
  return createElement("div", { "data-bulk-send": "desk" }, ...nodes);
}
