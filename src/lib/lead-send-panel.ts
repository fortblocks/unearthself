/**
 * Leads desk send panel pieces (CO-10, spec §7.6). Presentation only: every button calls the handler it was given,
 * under the enable value it was given. Nothing here sends, schedules or approves anything.
 * Kept apart from lead-card-view.ts so the #116 rebase touches as little of that file as possible.
 * createElement (no JSX) so the strip-types view tests can render it.
 */

import { createElement, type ReactNode } from "react";
import { Ban, CircleCheck, CircleX, Eye, Info, LoaderCircle, Lock, Send } from "lucide-react";
import { StatusChip } from "./desk-chip.ts";
import { deskBannerClass, deskButtonClass, deskLabelClass, deskLinkClass } from "./desk-styles.ts";
import { footerLineSegments, PREVIEW_FAILED_COPY, sendNowHandlers, splitLetterFooter, type SendNowView } from "./desk-view.ts";
import type { ConsentDesk } from "./lead-consent.ts";

const icon16 = { size: 16, strokeWidth: 1.75, "aria-hidden": true, className: "shrink-0" } as const;

/** A 16 px icon centred on the first 20 px text line (no mt-0.5 nudges, spec §5). */
function lineIcon(Icon: typeof CircleX, tone = "") {
  return createElement("span", { className: `flex h-5 shrink-0 items-center ${tone}`.trim() }, createElement(Icon, icon16));
}

/**
 * One footer or letter line in its own element, with the street address kept together (LD-17).
 * Every line but the last keeps its "\n", so the block's text content is the source string byte for byte.
 */
function previewLine(line: string, key: string, last: boolean) {
  const end = last ? "" : "\n";
  if (line === "") return createElement("span", { key, className: "block min-h-[1lh]" }, end);
  return createElement(
    "span",
    { key, className: "block [text-wrap:pretty]" },
    ...footerLineSegments(line).map((segment, index) =>
      segment.nowrap
        ? createElement("span", { key: index, style: { whiteSpace: "nowrap" } }, segment.text)
        : segment.text,
    ),
    end,
  );
}

function previewLines(text: string | string[]) {
  const lines = Array.isArray(text) ? text : text.split("\n");
  return lines.map((line, index) => previewLine(line, String(index), index === lines.length - 1));
}

/** §7.6b: the frozen footer string, verbatim and in full, one element per line. No label, icon or link. */
export function footerBlock(text: string) {
  return createElement(
    "p",
    { className: "border-t border-line pt-2 text-xs leading-[18px] text-muted", "data-unsubscribe": "preview" },
    ...previewLines(text),
  );
}

/** §7.6c "Before you send". Lines and data hooks come straight from consentDesk; only the look changes. */
export function consentPanel(consent: ConsentDesk | undefined, options: { googleMissing?: boolean } = {}) {
  if (!consent) return null;
  const missing = consent.lines.filter((line) => line.missing).length;
  const outside = consent.country !== "Canada" && consent.country !== "United States";
  const chip = outside
    ? createElement(StatusChip, { kind: "blocked", label: "Can't send" })
    : missing
      ? createElement(StatusChip, { kind: "consent", label: `${missing} missing` })
      : createElement(StatusChip, { kind: "ready", label: "Consent complete" });
  return createElement(
    "div",
    {
      className: "grid gap-2 border border-line bg-fossil p-4",
      "data-consent": "record",
      "data-consent-country": consent.country,
    },
    createElement(
      "div",
      { className: "flex flex-wrap items-center justify-between gap-2" },
      createElement("p", { className: deskLabelClass }, "Before you send"),
      chip,
    ),
    createElement(
      "ul",
      { className: "grid gap-1" },
      ...consent.lines.map((line) =>
        createElement(
          "li",
          { key: line.label, className: "flex items-start gap-2" },
          lineIcon(line.missing ? CircleX : CircleCheck, line.missing ? "text-bad" : "text-ok"),
          createElement(
            "p",
            {
              className: line.missing ? CONSENT_MISSING_LINE_CLASS : CONSENT_LINE_CLASS,
              "data-consent-line": line.label,
              "data-consent-missing": line.missing ? "true" : "false",
            },
            line.href
              ? createElement(
                  "span",
                  null,
                  "Published email URL: ",
                  createElement(
                    "a",
                    { href: line.href, target: "_blank", rel: "noopener noreferrer", className: deskLinkClass },
                    line.href,
                  ),
                )
              : line.text,
          ),
        ),
      ),
      options.googleMissing
        ? createElement(
            "li",
            { key: "google", className: "flex items-start gap-2" },
            lineIcon(CircleX, "text-bad"),
            createElement(
              "p",
              { className: CONSENT_MISSING_LINE_CLASS },
              "Google not connected. ",
              createElement("a", { href: "/api/oauth/google/start", className: deskLinkClass }, "Connect Google"),
            ),
          )
        : null,
    ),
  );
}

/** A gap in the consent record: bad text (5.36:1 on the fossil panel), never red-600. */
export const CONSENT_MISSING_LINE_CLASS = "text-sm text-bad";
export const CONSENT_LINE_CLASS = "text-sm text-coal";

/** §7.6 flag / not-ready banner above the editor. The flag reason shows only here (LC-12). */
export function letterIssueBanner(input: { flagged: boolean; title: string; notes: string[]; dataHooks: Record<string, string> }) {
  return createElement(
    "div",
    { className: `${deskBannerClass.bad} mb-2`, role: "status", ...input.dataHooks },
    lineIcon(Ban),
    createElement(
      "div",
      { className: "grid gap-1" },
      createElement("p", { className: "font-semibold" }, input.title),
      ...input.notes.map((note) => createElement("p", { key: note }, note)),
      input.flagged ? createElement("p", { key: "next" }, "Edit the letter below, or ask Coco to redraft it.") : null,
    ),
  );
}

/** Primary Send now in its four looks. The Send icon only shows when it can send or is sending (LD-16). */
export function sendNowButton(view: SendNowView, canSend: boolean, onSend: (() => void) | undefined, describedBy: string) {
  const handlers = sendNowHandlers(canSend, onSend);
  const look = view.look;
  const level = look === "primary" ? "primary" : look === "loading" ? "loading" : look === "blocked" ? "blocked" : "disabled";
  const iconNode =
    look === "primary"
      ? createElement(Send, icon16)
      : look === "loading"
        ? createElement(LoaderCircle, { ...icon16, className: "shrink-0 animate-spin" })
        : look === "blocked"
          ? createElement(Lock, icon16)
          : null;
  return createElement(
    "button",
    {
      type: "button",
      className: deskButtonClass(level, "flex-1 sm:flex-none"),
      "aria-disabled": canSend ? undefined : "true",
      "aria-busy": look === "loading" ? "true" : undefined,
      "aria-describedby": view.line ? describedBy : undefined,
      "data-send-look": look,
      onClick: handlers.onClick,
      onKeyDown: handlers.onKeyDown,
    },
    iconNode,
    look === "loading" ? "Sending…" : "Send now",
  );
}

/** The line under Send now: a helper, or a bad-tone banner with its next step. */
export function sendNowLine(
  view: SendNowView,
  id: string,
  rules: string[],
  actions: { onRetry?: () => void; onRefresh?: () => void },
) {
  if (!view.line) return null;
  const extras: ReactNode[] = [];
  if (view.link) extras.push(" ", createElement("a", { key: "link", href: view.link.href, className: deskLinkClass }, view.link.label));
  const buttons: ReactNode[] = [];
  if (view.retry && actions.onRetry) {
    buttons.push(createElement("button", { key: "retry", type: "button", className: deskButtonClass("secondary"), onClick: actions.onRetry }, "Try again"));
  }
  if (view.refresh && actions.onRefresh) {
    buttons.push(createElement("button", { key: "refresh", type: "button", className: deskButtonClass("secondary"), onClick: actions.onRefresh }, "Refresh"));
  }
  const ruleList = rules.length
    ? createElement("ul", { className: "grid list-disc gap-1 pl-5 text-xs text-muted" }, ...rules.map((rule) => createElement("li", { key: rule }, rule)))
    : null;
  if (!view.banner) {
    return createElement(
      "div",
      { className: "grid justify-items-end gap-2 text-right" },
      createElement("p", { id, className: "text-sm text-shale", "data-send-path": "explicit" }, view.line, ...extras),
      ruleList,
    );
  }
  return createElement(
    "div",
    { className: "grid gap-2" },
    createElement(
      "div",
      { className: deskBannerClass.bad, role: "status" },
      lineIcon(CircleX),
      createElement("p", { id, "data-send-refusal": "true", "data-send-path": "explicit" }, view.line, ...extras),
    ),
    ruleList,
    buttons.length ? createElement("div", { className: "flex justify-end gap-2" }, ...buttons) : null,
  );
}

/** §7.6 preview failure: banner plus a secondary Try again. Replaces the old toast. */
export function previewFailedBanner(onRetry: (() => void) | undefined) {
  return createElement(
    "div",
    { className: `${deskBannerClass.bad} items-center justify-between`, role: "status", "data-preview": "failed" },
    createElement(
      "span",
      { className: "flex items-start gap-2" },
      lineIcon(CircleX),
      createElement("span", null, `${PREVIEW_FAILED_COPY} Try again.`),
    ),
    createElement("button", { type: "button", className: deskButtonClass("secondary"), onClick: onRetry }, "Try again"),
  );
}

export const PREVIEW_LINKS_NOTE = "Links are off in this preview. They work in the sent email.";

/** To / From / Subject, as a definition grid (§7.6e). */
export function previewHeader(preview: { to: string; from: string; subject: string }) {
  const row = (label: string, value: string) => [
    createElement("dt", { key: `${label}-dt`, className: deskLabelClass }, label),
    createElement("dd", { key: `${label}-dd`, className: "min-w-0 break-words text-coal" }, value),
  ];
  return createElement(
    "dl",
    { className: "grid grid-cols-[64px_1fr] items-baseline gap-x-4 gap-y-1 text-sm" },
    ...row("To", preview.to),
    ...row("From", preview.from),
    ...row("Subject", preview.subject),
  );
}

export function previewLinksNote() {
  return createElement(
    "p",
    { className: "flex items-center gap-1 text-xs text-muted" },
    createElement(Info, { size: 12, strokeWidth: 1.75, "aria-hidden": true }),
    PREVIEW_LINKS_NOTE,
  );
}

/**
 * The plain-text preview: white-space pre-wrap, never trimmed, collapsed or auto-linked, so it matches the
 * send byte for byte. The footer, when anchored, sits under a divider in 12 px muted, one element per line.
 */
export function plainTextPreview(text: string) {
  const split = splitLetterFooter(text);
  return createElement(
    "div",
    { className: "grid gap-2", "data-preview-text": "plain" },
    createElement("div", { className: "whitespace-pre-wrap break-words text-sm text-coal" }, split.body),
    split.footer
      ? createElement(
          "div",
          { className: "border-t border-line pt-2 text-xs leading-[18px] text-muted", "data-preview-footer": "plain" },
          ...previewLines(split.footer),
        )
      : null,
  );
}

/** Default preview when the route gives no renderer (tests, other callers): header, note and plain text. */
export function previewFallback(preview: { to: string; from: string; subject: string; text: string }) {
  return createElement(
    "div",
    { className: "grid gap-4 border border-line bg-paper p-4", "data-preview": "outreach" },
    previewHeader(preview),
    previewLinksNote(),
    plainTextPreview(preview.text),
  );
}

export function secondaryButton(label: string, onClick: (() => void) | undefined, extra: { icon?: "eye"; key?: string; className?: string } = {}) {
  return createElement(
    "button",
    { key: extra.key, type: "button", className: deskButtonClass("secondary", extra.className ?? ""), onClick },
    extra.icon === "eye" ? createElement(Eye, icon16) : null,
    label,
  );
}

export function tertiaryButton(label: string, onClick: (() => void) | undefined, key?: string) {
  return createElement("button", { key, type: "button", className: deskButtonClass("tertiary", "justify-self-start"), onClick }, label);
}
