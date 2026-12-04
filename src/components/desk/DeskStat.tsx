import type { ReactNode } from "react";
import { deskLabelClass } from "@/lib/desk-styles";

/**
 * Leads desk number tile (CO-10, spec §7.3): a 36 px value over a 12 px label. Stat is unchanged elsewhere.
 * `value` null shows the loading skeleton; `error` shows "—" and the reload hint.
 */
export function DeskStat({
  label,
  value,
  hint,
  hintTitle,
  error = false,
  children,
}: {
  label: string;
  value: string | null;
  hint?: ReactNode;
  /** Full hint text when the hint truncates (title and aria). */
  hintTitle?: string;
  error?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="grid min-h-28 min-w-0 content-start gap-2 border border-line bg-paper p-4">
      {/* Two lines reserved, so the 36 px values share a baseline across a row of tiles (R-3). */}
      <p className={`min-h-[2lh] ${deskLabelClass}`}>{label}</p>
      {error ? (
        <p className="font-display text-4xl leading-none tabular-nums text-coal">—</p>
      ) : value == null ? (
        <span className="desk-skeleton block h-9 w-16 rounded-xs" aria-hidden="true" />
      ) : (
        <p className="font-display text-4xl leading-none tabular-nums text-coal">{value}</p>
      )}
      {error ? (
        <p className="text-xs text-muted">Couldn't load. Reload the page.</p>
      ) : hint && hintTitle ? (
        <p className="min-w-0 text-xs text-muted" title={hintTitle}>
          <span aria-hidden="true">{hint}</span>
          <span className="sr-only">{hintTitle}</span>
        </p>
      ) : hint ? (
        <p className="min-w-0 text-xs text-muted">{hint}</p>
      ) : null}
      {children}
    </div>
  );
}
