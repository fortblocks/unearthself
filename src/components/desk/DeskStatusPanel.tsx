import * as Collapsible from "@radix-ui/react-collapsible";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { forwardRef } from "react";
import { StatusChip } from "@/components/desk/StatusChip";
import { deskFocusRing, deskLabelClass, deskLinkClass } from "@/lib/desk-styles";
import { formatCount, statusSummary, type StatusItem } from "@/lib/desk-view";

/**
 * Desk status (CO-10, spec §7.2): chips with a next step, replacing the status sentences.
 * Read-only. Each item reads a value the page already loads.
 */
export const DeskStatusPanel = forwardRef<
  HTMLDivElement,
  {
    items: StatusItem[] | null;
    apolloUnverified: { flagged: number; withOtherAddress: number } | null;
    needsResearch: string[];
    onRefreshGoogle: () => void;
  }
>(function DeskStatusPanel({ items, apolloUnverified, needsResearch, onRefreshGoogle }, ref) {
  const summary = items ? statusSummary(items) : null;
  const dataRow =
    apolloUnverified || needsResearch.length > 0 ? (
        <ul className="flex flex-wrap items-center gap-2 border-t border-line pt-2" aria-label="Data">
          {apolloUnverified && apolloUnverified.flagged > 0 ? (
            <li>
              <StatusChip kind="neutral" label={`Apollo unverified ${formatCount(apolloUnverified.flagged)}`} />
            </li>
          ) : null}
          {apolloUnverified ? (
            <li data-apollo-unverified="count">
              <StatusChip kind="neutral" label={`Other sourced address ${formatCount(apolloUnverified.withOtherAddress)}`} />
            </li>
          ) : null}
          {needsResearch.length > 0 ? (
            <li>
              <Popover.Root>
                <Popover.Trigger className={`-my-2.5 inline-flex min-h-11 items-center ${deskFocusRing}`}>
                  <StatusChip kind="neutral" label={`Needs research ${formatCount(needsResearch.length)}`} />
                  <span className="sr-only">. Show the companies</span>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    sideOffset={4}
                    align="start"
                    className="desk-reveal z-20 max-w-80 border border-line bg-paper p-3 text-sm text-coal shadow-sm"
                  >
                    <p className={deskLabelClass}>Needs research</p>
                    <ul className="mt-2 grid gap-1">
                      {needsResearch.map((org) => (
                        <li key={org}>{org}</li>
                      ))}
                    </ul>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </li>
          ) : null}
        </ul>
    ) : null;
  // Below sm the data row sits inside the collapsed panel with the status list (B1-09, §7.2).
  const list = (
    <>
      {items ? <StatusList items={items} onRefreshGoogle={onRefreshGoogle} /> : <StatusSkeleton />}
      {dataRow}
    </>
  );
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="region"
      aria-label="Desk status"
      id="desk-status"
      className={`grid gap-2 border border-line bg-paper p-4 ${deskFocusRing}`}
    >
      <Collapsible.Root className="grid gap-2 sm:contents">
        <div className="flex items-center justify-between gap-4">
          <h2 className={deskLabelClass}>Desk status</h2>
          {summary ? (
            <>
              <Collapsible.Trigger
                className={`group -my-2.5 inline-flex min-h-11 items-center gap-1 sm:hidden ${deskFocusRing}`}
                aria-label={`${summary.label}. Show desk status`}
              >
                <StatusChip kind={summary.kind} label={summary.label} />
                <ChevronDown
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="text-shale transition-transform duration-150 ease-brand group-data-[state=open]:rotate-180"
                />
              </Collapsible.Trigger>
              <span className="hidden sm:inline-flex">
                <StatusChip kind={summary.kind} label={summary.label} />
              </span>
            </>
          ) : null}
        </div>
        <Collapsible.Content className="desk-reveal grid gap-2 sm:hidden">{list}</Collapsible.Content>
        <div className="hidden gap-2 sm:grid">{list}</div>
      </Collapsible.Root>
    </div>
  );
});

function StatusList({ items, onRefreshGoogle }: { items: StatusItem[]; onRefreshGoogle: () => void }) {
  return (
    <ul className="flex flex-wrap items-start gap-x-4 gap-y-2" data-google-status="compact">
      {items.map((item) => (
        <li key={item.key} className="flex min-w-0 flex-wrap items-center gap-2" role={item.key === "google" ? "status" : undefined}>
          <StatusChip kind={item.kind} label={item.label} className="min-w-max" />
          {item.detail ? <span className="min-w-0 text-xs text-muted [text-wrap:pretty]">{item.detail}</span> : null}
          {item.action?.href ? (
            <a className={`text-xs ${deskLinkClass}`} href={item.action.href}>
              {item.action.label}
            </a>
          ) : item.action?.refresh ? (
            <button type="button" className={`-my-2.5 min-h-11 text-xs ${deskLinkClass}`} onClick={onRefreshGoogle}>
              {item.action.label}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function StatusSkeleton() {
  return (
    <div className="flex flex-wrap gap-2" aria-hidden="true">
      {[0, 1, 2, 3].map((index) => (
        <span key={index} className="desk-skeleton block h-6 w-30 rounded-xs" />
      ))}
    </div>
  );
}
