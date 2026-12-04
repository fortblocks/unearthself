import * as Collapsible from "@radix-ui/react-collapsible";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ShieldAlert, Copy } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { StatusChip } from "@/components/desk/StatusChip";
import { deskButtonClass, deskFocusRing, deskLabelClass } from "@/lib/desk-styles";
import {
  collapsedRepeats,
  DESK_GROUP_LABEL,
  DESK_GROUP_PAGE,
  formatCount,
  groupRows,
  listOpenKey,
  placeLabel,
  placeShort,
  repeatLine,
  SIZE_UNKNOWN_LABEL,
  sizeDisplay,
  type DeskGroupKind,
  type RowChip,
} from "@/lib/desk-view";
import type { LeadSortKey } from "@/lib/leads-table";
import type { Company } from "@/lib/lead-score";

/**
 * Leads desk grouped list (CO-10, spec §4, §7.4, §7.5, §7.11). Display only: every value comes from the route.
 * Header, group headers and rows share one CSS grid so the columns line up (§6.3).
 */

type Sort = { key: LeadSortKey; dir: "asc" | "desc" };

/**
 * Phone: checkbox · company · score, with the chip and place on line 2.
 * sm to below xl: checkbox · company · chip (auto) · score. No fixed-width or spacer tracks, so the row fits the
 * ~440 px of content at 768 (B1-01). From xl: the §4 tracks.
 */
const GRID_BASE = "grid grid-cols-[44px_minmax(0,1fr)_64px] sm:grid-cols-[44px_minmax(0,1fr)_auto_64px]";
const GRID_XL = "xl:grid-cols-[44px_minmax(240px,1fr)_176px_160px_64px]";
const GRID_XL_SIZE = "xl:grid-cols-[44px_minmax(240px,1fr)_176px_160px_96px_64px]";

export function deskGrid(sizeVisible: boolean) {
  return `${GRID_BASE} gap-x-3 ${sizeVisible ? GRID_XL_SIZE : GRID_XL}`;
}

export type DeskListRow = { id: string; company: Company; score: number };

export function SortHeader({
  label,
  column,
  sort,
  onSort,
  className = "",
  align = "left",
}: {
  label: string;
  column: LeadSortKey;
  sort: Sort;
  onSort: (column: LeadSortKey) => void;
  className?: string;
  align?: "left" | "right";
}) {
  const active = sort.key === column;
  const Arrow = sort.dir === "asc" ? ArrowUp : ArrowDown;
  const arrow = active ? <Arrow size={12} strokeWidth={1.75} aria-hidden="true" /> : null;
  return (
    <span className={`flex min-w-0 items-center ${align === "right" ? "justify-end" : ""} ${className}`}>
      <button
        type="button"
        className={`inline-flex min-h-10 items-center gap-1 rounded-xs bg-transparent px-0 text-xs font-semibold tracking-widest uppercase transition-colors duration-150 ease-brand hover:text-coal ${deskFocusRing} ${active ? "text-coal" : "text-sandstone-ink"}`}
        onClick={() => onSort(column)}
      >
        {align === "right" ? arrow : null}
        {label}
        {align === "right" ? null : arrow}
        {active ? <span className="sr-only">{sort.dir === "asc" ? ", sorted ascending" : ", sorted descending"}</span> : null}
      </button>
    </span>
  );
}

/** Sticky column header at the top of the scrollport. Designer override of FE-11 (3 Dec review of 9823d4b). */
export function DeskColumnHeader({
  sort,
  onSort,
  sizeVisible,
  lead,
}: {
  sort: Sort;
  onSort: (column: LeadSortKey) => void;
  sizeVisible: boolean;
  lead?: ReactNode;
}) {
  return (
    <div className={`${deskGrid(sizeVisible)} sticky top-0 z-20 h-10 items-center border-b border-line bg-fossil px-4`} data-desk-columns="">
      <span className="flex items-center">{lead}</span>
      <SortHeader label="Company" column="company" sort={sort} onSort={onSort} />
      <span className={`hidden sm:flex sm:justify-end xl:justify-start ${deskLabelClass}`}>Status</span>
      <SortHeader label="Place" column="place" sort={sort} onSort={onSort} className="hidden xl:flex" />
      {sizeVisible ? <SortHeader label="Size" column="size" sort={sort} onSort={onSort} className="hidden xl:flex" /> : null}
      <SortHeader label="Score" column="score" sort={sort} onSort={onSort} align="right" />
    </div>
  );
}

export function DeskListSkeleton({ rows, sizeVisible = false }: { rows: number; sizeVisible?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading leads" role="status">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={`${deskGrid(sizeVisible)} h-14 items-center gap-0 border-b border-line bg-paper px-4`}>
          <span />
          <span className="desk-skeleton h-3 w-2/5 rounded-xs" />
          <span className="desk-skeleton hidden h-3 w-1/5 rounded-xs sm:block" />
          <span className="desk-skeleton ml-auto h-3 w-3/5 rounded-xs" />
        </div>
      ))}
    </div>
  );
}

export function DeskGroupedList({
  scope,
  rows,
  chipFor,
  openKey,
  onToggle,
  groupOpen,
  onGroupOpen,
  sizeVisible,
  selected,
  renderCheckbox,
  renderPanel,
}: {
  scope: "morning" | "all";
  rows: DeskListRow[];
  chipFor: (company: Company) => RowChip;
  openKey: string;
  onToggle: (key: string) => void;
  groupOpen: (kind: DeskGroupKind) => boolean;
  onGroupOpen: (kind: DeskGroupKind, open: boolean) => void;
  sizeVisible: boolean;
  selected?: ReadonlySet<string>;
  renderCheckbox?: (company: Company) => ReactNode;
  renderPanel: (row: DeskListRow, chip: RowChip) => ReactNode;
}) {
  const groups = groupRows(rows, (row) => chipFor(row.company));
  return (
    <div className="grid" data-desk-list={scope}>
      {groups.map((group) => (
        <DeskGroup
          key={group.kind}
          scope={scope}
          kind={group.kind}
          rows={group.rows}
          chipFor={chipFor}
          open={groupOpen(group.kind)}
          onOpen={(open) => onGroupOpen(group.kind, open)}
          openKey={openKey}
          onToggle={onToggle}
          sizeVisible={sizeVisible}
          selected={selected}
          renderCheckbox={renderCheckbox}
          renderPanel={renderPanel}
        />
      ))}
    </div>
  );
}

function DeskGroup({
  scope,
  kind,
  rows,
  chipFor,
  open,
  onOpen,
  openKey,
  onToggle,
  sizeVisible,
  selected,
  renderCheckbox,
  renderPanel,
}: {
  scope: "morning" | "all";
  kind: DeskGroupKind;
  rows: DeskListRow[];
  chipFor: (company: Company) => RowChip;
  open: boolean;
  onOpen: (open: boolean) => void;
  openKey: string;
  onToggle: (key: string) => void;
  sizeVisible: boolean;
  selected?: ReadonlySet<string>;
  renderCheckbox?: (company: Company) => ReactNode;
  renderPanel: (row: DeskListRow, chip: RowChip) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const headerId = `${scope}-group-${kind}`;
  const chips = rows.map((row) => ({ row, chip: chipFor(row.company) }));
  const { repeats, covered } = collapsedRepeats(chips.map(({ row, chip }) => ({ id: row.id, detail: chip.detail })));
  // Each repeat band sits directly above the rows it covers (B1-10): banded rows first, in sort order, then the rest.
  const bandOf = new Map<string, string>();
  for (const repeat of repeats) for (const id of repeat.ids) bandOf.set(id, repeat.detail);
  const ordered = [
    ...repeats.flatMap((repeat) => rows.filter((row) => bandOf.get(row.id) === repeat.detail)),
    ...rows.filter((row) => !covered.has(row.id)),
  ];
  const shown = all ? ordered : ordered.slice(0, DESK_GROUP_PAGE);
  const label = DESK_GROUP_LABEL[kind];
  return (
    <Collapsible.Root open={open} onOpenChange={onOpen} asChild>
      <section aria-labelledby={headerId} data-desk-group={kind}>
        <Collapsible.Trigger
          id={headerId}
          className={`${deskGrid(sizeVisible)} sticky top-10 z-10 h-10 w-full items-center border-b border-line bg-fossil px-4 text-left ${deskFocusRing} focus-visible:-outline-offset-2`}
        >
          <span className="flex items-center justify-start">
            <ChevronDown
              size={16}
              strokeWidth={1.75}
              aria-hidden="true"
              className={`text-shale transition-transform duration-150 ease-brand ${open ? "" : "-rotate-90"}`}
            />
          </span>
          <span className={`col-[2/-1] flex items-center gap-2 ${deskLabelClass}`}>
            {label}
            <span className="font-semibold tabular-nums text-coal">{formatCount(rows.length)}</span>
          </span>
        </Collapsible.Trigger>
        <Collapsible.Content>
          <ul className="grid">
            {shown.map((row, index) => {
              const chip = chipFor(row.company);
              const key = listOpenKey(scope, row.id);
              const band = bandOf.get(row.id);
              const startsBand = band != null && (index === 0 || bandOf.get(shown[index - 1]?.id ?? "") !== band);
              const repeat = startsBand ? repeats.find((item) => item.detail === band) : undefined;
              return (
                <Fragment key={row.id}>
                  {repeat ? <RepeatBand kind={kind} count={repeat.ids.length} detail={repeat.detail} /> : null}
                  <DeskRow
                    row={row}
                    chip={chip}
                    banded={band != null}
                    open={openKey === key}
                    onToggle={() => onToggle(openKey === key ? "" : key)}
                    sizeVisible={sizeVisible}
                    selected={Boolean(selected?.has(row.id))}
                    checkbox={renderCheckbox?.(row.company)}
                    panel={openKey === key ? renderPanel(row, chip) : null}
                  />
                </Fragment>
              );
            })}
          </ul>
          {rows.length > DESK_GROUP_PAGE ? (
            <div className="flex h-14 items-center border-b border-line bg-paper px-4">
              <button type="button" className={deskButtonClass("tertiary")} onClick={() => setAll((value) => !value)}>
                {all ? `Show first ${formatCount(DESK_GROUP_PAGE)}` : `Show all ${formatCount(rows.length)}`}
              </button>
              <span className="sr-only" aria-live="polite">
                {`Showing ${formatCount(shown.length)} of ${formatCount(rows.length)}`}
              </span>
            </div>
          ) : null}
        </Collapsible.Content>
      </section>
    </Collapsible.Root>
  );
}

function RepeatBand({ kind, count, detail }: { kind: DeskGroupKind; count: number; detail: string }) {
  const words = repeatLine(count, detail);
  const Icon = kind === "consent" ? ShieldAlert : Copy;
  return (
    <li
      className="flex items-start gap-2 border-b border-line bg-sandstone-tint px-4 py-3 text-sm text-coal"
      data-desk-repeat={count}
    >
      <span className="flex h-5 shrink-0 items-center">
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="text-sandstone-ink" />
      </span>
      <span>
        <span className="font-semibold tabular-nums">{words.lead}</span>
        {words.rest}
      </span>
    </li>
  );
}

function DeskRow({
  row,
  chip,
  banded = false,
  open,
  onToggle,
  sizeVisible,
  selected,
  checkbox,
  panel,
}: {
  row: DeskListRow;
  chip: RowChip;
  /** Covered by the repeat band above it: a sandstone-tint edge ties the row to its band. */
  banded?: boolean;
  open: boolean;
  onToggle: () => void;
  sizeVisible: boolean;
  selected: boolean;
  checkbox?: ReactNode;
  panel: ReactNode;
}) {
  const { company } = row;
  const place = placeLabel(company);
  const size = sizeDisplay(company.sizeBand);
  const panelId = `${row.id}-panel`;
  return (
    <li className="desk-motion" data-desk-row={chip.kind}>
      <div
        className={`${deskGrid(sizeVisible)} min-h-[72px] items-center border-b border-line px-4 transition-colors duration-150 ease-brand sm:min-h-14 ${selected || open ? "bg-row-selected" : "bg-paper hover:bg-fossil"} ${banded ? "shadow-[inset_4px_0_0_var(--color-sandstone-tint)]" : ""}`}
      >
        <span className="row-span-2 flex items-center sm:row-span-1">{checkbox}</span>
        <button
          type="button"
          className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xs text-left ${deskFocusRing}`}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={onToggle}
        >
          <ChevronRight
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className={`shrink-0 text-shale transition-transform duration-150 ease-brand ${open ? "rotate-90" : ""}`}
          />
          <span className="grid min-w-0">
            <span className="truncate text-sm font-semibold text-coal" title={company.org}>
              {company.org}
            </span>
            <span className="hidden truncate text-xs text-muted sm:block xl:hidden">{place}</span>
          </span>
        </button>
        <span className="col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pb-3 sm:col-start-auto sm:row-start-auto sm:justify-end sm:pb-0 xl:justify-start">
          {/* min-w-max: the chip always shows its whole label (B1-02, §7.4). */}
          <StatusChip kind={chip.kind} label={chip.label} title={chip.detail || undefined} className="min-w-max" />
          <span className="min-w-0 text-xs text-muted sm:hidden" title={place}>
            {placeShort(company)}
          </span>
        </span>
        <span className="hidden truncate text-sm text-shale xl:block" title={place}>
          {place}
        </span>
        {sizeVisible ? (
          <span
            className={`hidden text-sm font-normal xl:block ${size.empty ? "text-muted" : "text-shale"}`}
            aria-label={size.empty ? SIZE_UNKNOWN_LABEL : undefined}
          >
            {size.value}
          </span>
        ) : null}
        <span className="col-start-3 row-start-1 text-right text-sm tabular-nums text-coal sm:col-start-auto sm:row-start-auto">
          {formatCount(row.score)}
        </span>
        </div>
      {panel ? (
        <div id={panelId} className="desk-reveal">
          {panel}
        </div>
      ) : null}
    </li>
  );
}
