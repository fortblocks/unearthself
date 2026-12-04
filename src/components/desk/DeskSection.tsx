import type { ReactNode } from "react";
import { deskLabelClass } from "@/lib/desk-styles";

/**
 * Leads desk section (CO-10, spec §6.2). Same shape as Section, with a heading-level kicker in sandstone-ink
 * (5.56:1 on fossil). Section itself is unchanged for every other page.
 */
export function DeskSection({
  id,
  kicker,
  action,
  helper,
  helperId,
  children,
}: {
  id?: string;
  kicker: string;
  action?: ReactNode;
  helper?: ReactNode;
  helperId?: string;
  children: ReactNode;
}) {
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className="grid gap-4">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 id={headingId} className={deskLabelClass}>
            {kicker}
          </h2>
          {action}
        </div>
        {helper ? (
          <p id={helperId} className="text-xs text-muted">
            {helper}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}
