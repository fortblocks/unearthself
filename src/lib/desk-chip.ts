/**
 * Leads desk StatusChip (CO-10, spec §7.4). One component for every status on the desk.
 * Meaning is carried by icon and label, never colour alone. Fills are solid tints, so ratios hold on any ground.
 * Written with createElement so the strip-types view tests can render it.
 */

import { createElement } from "react";
import { Ban, CircleCheck, CircleDot, CircleX, Clock, Search, Send, ShieldAlert, TriangleAlert, type LucideIcon } from "lucide-react";

export type StatusChipKind =
  | "ready"
  | "consent"
  | "blocked"
  | "waiting"
  | "research"
  | "sent"
  | "ok"
  | "warn"
  | "bad"
  | "neutral";

const CHIP: Record<StatusChipKind, { icon: LucideIcon; tone: string }> = {
  ready: { icon: CircleCheck, tone: "bg-ok-tint text-ok" },
  consent: { icon: ShieldAlert, tone: "bg-sandstone-tint text-sandstone-ink" },
  blocked: { icon: Ban, tone: "bg-bad-tint text-bad" },
  waiting: { icon: Clock, tone: "bg-neutral-tint text-coal" },
  research: { icon: Search, tone: "bg-neutral-tint text-muted" },
  sent: { icon: Send, tone: "bg-neutral-tint text-coal" },
  ok: { icon: CircleCheck, tone: "bg-ok-tint text-ok" },
  warn: { icon: TriangleAlert, tone: "bg-sandstone-tint text-sandstone-ink" },
  bad: { icon: CircleX, tone: "bg-bad-tint text-bad" },
  neutral: { icon: CircleDot, tone: "bg-neutral-tint text-coal" },
};

export function StatusChip({
  kind,
  label,
  size = "sm",
  title,
  className = "",
}: {
  kind: StatusChipKind;
  label: string;
  size?: "sm" | "md";
  title?: string;
  className?: string;
}) {
  const chip = CHIP[kind];
  const sizing = size === "md" ? "h-7 px-2.5 text-sm" : "h-6 px-2 text-xs";
  return createElement(
    "span",
    {
      className: `inline-flex max-w-full shrink-0 items-center gap-1 rounded-xs font-semibold whitespace-nowrap ${sizing} ${chip.tone} ${className}`.trim(),
      "data-chip": kind,
      title,
    },
    createElement(chip.icon, { size: 14, strokeWidth: 1.75, "aria-hidden": true, className: "shrink-0" }),
    createElement("span", { className: "truncate" }, label),
  );
}
