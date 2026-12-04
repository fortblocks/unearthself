import * as Dialog from "@radix-ui/react-dialog";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";
import { deskButtonClass, deskFieldClass, deskFocusRing, deskLabelClass } from "@/lib/desk-styles";
import { toggleChipLabel } from "@/lib/desk-view";

/**
 * Leads desk filter bar (CO-10, spec §7.9 and §4). From xl the four selects sit inline (B1-03, pending a spec §4 update);
 * below xl they move into a "Filters" sheet. Filters are client-side and never send or save anything.
 */

export type FilterSelect = {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
};

export type FilterToggle = {
  id: string;
  label: string;
  count: number | null;
  pressed: boolean;
  onChange: (pressed: boolean) => void;
};

function SelectField({ select, idSuffix = "" }: { select: FilterSelect; idSuffix?: string }) {
  const id = `${select.id}${idSuffix}`;
  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor={id} className={deskLabelClass}>
        {select.label}
      </label>
      <select id={id} className={deskFieldClass} value={select.value} onChange={(event) => select.onChange(event.target.value)}>
        {select.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A desk toggle chip: same shape as the shared Chip, with the desk's coal focus ring (FE-9). */
function ToggleChip({ toggle }: { toggle: FilterToggle }) {
  return (
    <button
      type="button"
      id={toggle.id}
      aria-pressed={toggle.pressed}
      onClick={() => toggle.onChange(!toggle.pressed)}
      className={`inline-flex min-h-11 shrink-0 items-center rounded-xs px-3 text-sm font-semibold tabular-nums transition-colors duration-150 ease-brand ${deskFocusRing} ${
        toggle.pressed ? "bg-coal text-fossil" : "border border-line-field bg-paper text-shale hover:border-coal hover:text-coal"
      }`}
    >
      {toggleChipLabel(toggle.label, toggle.count)}
    </button>
  );
}

export function LeadsFilterBar({
  query,
  onQuery,
  selects,
  toggles,
  active,
  onClear,
}: {
  query: string;
  onQuery: (value: string) => void;
  selects: FilterSelect[];
  toggles: FilterToggle[];
  active: boolean;
  onClear: () => void;
}) {
  const [sheet, setSheet] = useState(false);
  const chosen = selects.filter((select) => select.value !== "all").length;
  return (
    <div className="grid gap-4 border border-line bg-paper p-4" role="search" aria-label="Filter companies">
      <div className="grid gap-4 xl:grid-cols-6 xl:items-end">
        <div className="grid gap-2 xl:col-span-2">
          <label htmlFor="lead-search" className={deskLabelClass}>
            Search
          </label>
          <div className="relative">
            <Search size={16} strokeWidth={1.75} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-shale" />
            <input
              id="lead-search"
              type="search"
              className={`${deskFieldClass} pl-9`}
              placeholder="Search companies"
              value={query}
              onChange={(event) => onQuery(event.target.value)}
            />
          </div>
        </div>
        <div className="contents max-xl:hidden">
          {selects.map((select) => (
            <SelectField key={select.id} select={select} />
          ))}
        </div>
        <Dialog.Root open={sheet} onOpenChange={setSheet}>
          <Dialog.Trigger className={`${deskButtonClass("secondary")} justify-self-start xl:hidden`}>
            <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
            Filters
            {chosen > 0 ? <span className="tabular-nums">{chosen}</span> : null}
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="desk-fade fixed inset-0 z-40 bg-coal/40" />
            <Dialog.Content
              className="desk-rise fixed inset-x-0 bottom-0 z-50 grid max-h-[85dvh] content-start gap-6 overflow-y-auto border-t border-line bg-paper p-4 sm:inset-x-auto sm:top-0 sm:right-0 sm:bottom-0 sm:max-h-none sm:w-[480px] sm:max-w-full sm:border-t-0 sm:border-l md:p-6"
              aria-describedby={undefined}
            >
              <div className="flex items-center justify-between gap-4">
                <Dialog.Title className={deskLabelClass}>Filters</Dialog.Title>
                <Dialog.Close className={deskButtonClass("tertiary", "min-h-11 min-w-11 px-3")} aria-label="Close filters">
                  <X size={16} strokeWidth={1.75} aria-hidden="true" />
                </Dialog.Close>
              </div>
              <div className="grid gap-4">
                {selects.map((select) => (
                  <SelectField key={select.id} select={select} idSuffix="-sheet" />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Dialog.Close className={deskButtonClass("secondary")}>Done</Dialog.Close>
                {active ? (
                  <button type="button" className={deskButtonClass("tertiary")} onClick={onClear}>
                    Clear filters
                  </button>
                ) : null}
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
      {/* Phone: the chips scroll sideways; the edge fade shows there is more (B1-11). */}
      <div className="flex gap-2 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:[mask-image:linear-gradient(to_right,transparent,#000_16px,#000_calc(100%-32px),transparent)] sm:flex-wrap">
        {toggles.map((toggle) => (
          <ToggleChip key={toggle.id} toggle={toggle} />
        ))}
        {active ? (
          <button type="button" className={deskButtonClass("tertiary", "shrink-0")} onClick={onClear}>
            Clear filters
          </button>
        ) : null}
      </div>
    </div>
  );
}
