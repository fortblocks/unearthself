import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ShieldAlert, Copy } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { StatusChip } from "@/components/desk/StatusChip";
import { deskButtonClass, deskFocusRing, deskLabelClass } from "@/lib/desk-styles";
import {
  DESK_GROUP_LABEL,
  DESK_GROUP_PAGE,
  formatCount,
  listOpenKey,
  placeLabel,
  placeShort,
  repeatLine,
  SIZE_UNKNOWN_CELL,
  SIZE_UNKNOWN_LABEL,
  sizeDisplay,
  type DeskGroupKind,
  type DeskGroupLayout,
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
        className={`relative inline-flex min-h-10 items-center gap-1 rounded-xs bg-transparent px-0 after:absolute after:inset-x-0 after:-inset-y-0.5 after:content-[''] text-xs font-semibold tracking-widest uppercase transition-colors duration-150 ease-brand hover:text-coal ${deskFocusRing} ${active ? "text-coal" : "text-sandstone-ink"}`}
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

/**
 * The grouped list (§7.5). One flat <ul> per group, keyed by lead id. The layout (which rows, which group) comes
 * from deskGroupLayout() in the parent, so an open row stays put and keeps its panel state (W2).
 */
export function DeskGroupedList({
  scope,
  groups,
  chipFor,
  openKey,
  onToggle,
  onGroupOpen,
  onShowAll,
  sizeVisible,
  selected,
  renderCheckbox,
  renderPanel,
}: {
  scope: "morning" | "all";
  groups: ReadonlyArray<DeskGroupLayout<DeskListRow>>;
  chipFor: (company: Company) => RowChip;
  openKey: string;
  onToggle: (key: string) => void;
  onGroupOpen: (kind: DeskGroupKind, open: boolean) => void;
  onShowAll: (kind: DeskGroupKind, all: boolean) => void;
  sizeVisible: boolean;
  selected?: ReadonlySet<string>;
  renderCheckbox?: (company: Company) => ReactNode;
  renderPanel: (row: DeskListRow, chip: RowChip) => ReactNode;
}) {
  return (
    <div className="grid" data-desk-list={scope}>
      {groups.map((group) => (
        <DeskGroup
          key={group.kind}
          scope={scope}
          group={group}
          chipFor={chipFor}
          onOpen={(open) => onGroupOpen(group.kind, open)}
          onShowAll={(all) => onShowAll(group.kind, all)}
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
  group,
  chipFor,
  onOpen,
  onShowAll,
  openKey,
  onToggle,
  sizeVisible,
  selected,
  renderCheckbox,
  renderPanel,
}: {
  scope: "morning" | "all";
  group: DeskGroupLayout<DeskListRow>;
  chipFor: (company: Company) => RowChip;
  onOpen: (open: boolean) => void;
  onShowAll: (all: boolean) => void;
  openKey: string;
  onToggle: (key: string) => void;
  sizeVisible: boolean;
  selected?: ReadonlySet<string>;
  renderCheckbox?: (company: Company) => ReactNode;
  renderPanel: (row: DeskListRow, chip: RowChip) => ReactNode;
}) {
  const { kind, rows, open, showAll, repeats, bandOf, mounted } = group;
  const headerId = `${scope}-group-${kind}`;
  const listId = `${scope}-group-${kind}-rows`;
  const label = DESK_GROUP_LABEL[kind];
  return (
    <section aria-labelledby={headerId} data-desk-group={kind} data-state={open ? "open" : "closed"}>
      <button
        type="button"
        id={headerId}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => onOpen(!open)}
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
      </button>
      {/* Closed: the list stays mounted but hidden, holding only the open row, so its typed text survives (W2). */}
      <ul id={listId} className="grid" hidden={!open}>
        {mounted.map((row, index) => {
          const chip = chipFor(row.company);
          const key = listOpenKey(scope, row.id);
          const band = bandOf.get(row.id);
          const startsBand = open && band != null && (index === 0 || bandOf.get(mounted[index - 1]?.id ?? "") !== band);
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
      {open && group.paged ? (
        <div className="flex h-14 items-center border-b border-line bg-paper px-4">
          <button type="button" className={deskButtonClass("tertiary")} onClick={() => onShowAll(!showAll)}>
            {showAll ? `Show first ${formatCount(DESK_GROUP_PAGE)}` : `Show all ${formatCount(group.visible.length + group.pastPage.length)}`}
          </button>
          <span className="sr-only" aria-live="polite">
            {`Showing ${formatCount(group.visible.length)} of ${formatCount(group.visible.length + group.pastPage.length)}`}
          </span>
        </div>
      ) : null}
    </section>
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
            {/* B1-18: below xl the name gets two lines rather than "Northwind Ener…"; one line with an ellipsis from xl. */}
            <span className="line-clamp-2 text-sm font-semibold text-coal [overflow-wrap:anywhere] xl:line-clamp-none xl:truncate" title={company.org}>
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
          {/* B1-13: at 390 there is no Size column, so an unknown size is said in words on line 2. */}
          {size.empty ? <span className="text-xs text-muted sm:hidden">{SIZE_UNKNOWN_LABEL}</span> : null}
        </span>
        <span className="hidden truncate text-sm text-shale xl:block" title={place}>
          {place}
        </span>
        {sizeVisible ? (
          <span className={`hidden text-sm font-normal xl:block ${size.empty ? "text-muted" : "text-shale"}`}>
            {/* B1-13 / W8: the dash is decoration; the name is real text a screen reader reads. */}
            {size.empty ? (
              <>
                <span aria-hidden="true">{size.value}</span>
                <span className="sr-only">{SIZE_UNKNOWN_CELL}</span>
              </>
            ) : (
              size.value
            )}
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
