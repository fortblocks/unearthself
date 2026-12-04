/**
 * Leads desk only (CO-10). Class strings for the desk's buttons, labels and banners.
 * Plain strings, so the createElement views under strip-types tests and the .tsx components share one look.
 * Nothing here is used outside /admin/leads, and the shared ui/button variants are unchanged.
 */

export type DeskButtonLevel = "primary" | "secondary" | "tertiary" | "disabled" | "blocked" | "loading";

const deskButtonBase =
  "inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xs px-4 text-sm font-semibold transition-colors duration-150 ease-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coal";

const press = "active:translate-y-[0.5px] motion-reduce:active:translate-y-0";

const deskButtonLevels: Record<DeskButtonLevel, string> = {
  primary: `border border-ember bg-ember text-coal hover:border-ember-soft hover:bg-ember-soft ${press}`,
  secondary: `border border-line-field bg-paper text-coal hover:border-coal ${press}`,
  tertiary: `border border-transparent bg-transparent px-3 text-shale underline-offset-2 hover:text-coal hover:underline ${press}`,
  disabled: "cursor-not-allowed border border-transparent bg-fossil text-muted",
  blocked: "cursor-not-allowed border border-dashed border-muted bg-fossil text-shale",
  loading: "pointer-events-none border border-ember bg-ember text-coal",
};

/** One look per level (spec §7.1). No opacity on any state. */
export function deskButtonClass(level: DeskButtonLevel = "primary", extra = "") {
  return [deskButtonBase, deskButtonLevels[level], extra].filter(Boolean).join(" ");
}

/** The only uppercase style on the desk: kickers, column heads, form labels (spec §6.2). */
export const deskLabelClass = "text-xs font-semibold tracking-widest text-sandstone-ink uppercase";

/** Fields on the desk: solid line-field border (3.99:1) and the coal focus ring. */
export const deskFieldClass =
  "h-11 w-full rounded-sm border border-line-field bg-paper px-3 text-sm text-coal outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coal";

export const deskFocusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coal";

/** Banners (spec §7.6d). Text ratios: bad 5.36, warn-text 5.21, ok 4.90 on their solid tints. */
export const deskBannerClass = {
  bad: "flex items-start gap-2 rounded-xs bg-bad-tint p-3 text-sm text-bad",
  warn: "flex items-start gap-2 rounded-xs bg-sandstone-tint p-3 text-sm text-warn-text",
  ok: "flex items-start gap-2 rounded-xs bg-ok-tint p-3 text-sm text-ok",
} as const;

/** A link inside desk copy: coal text, coal underline (spec §10). */
export const deskLinkClass = `font-semibold text-coal underline decoration-coal underline-offset-2 hover:decoration-2 ${deskFocusRing}`;
