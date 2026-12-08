import { createElement, type ReactNode } from "react";

/**
 * Warn status as words on paper.
 * text-warn is #9a6b2f and paper is #fffdfa, about 4.6:1, which clears AA for this size.
 * The words are the signal. The colour is not.
 */
const tones = {
  warn: "inline-block max-w-full whitespace-normal break-words border border-warn bg-paper px-2 py-0.5 text-sm text-warn",
} as const;

export function StatusChip({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return createElement("span", { className: tones[tone], "data-status-chip": tone }, children);
}
