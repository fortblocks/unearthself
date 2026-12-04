import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CircleX, Inbox, Search } from "lucide-react";
import { useChrisGmailStatus } from "@/components/desk/useChrisGmailStatus";
import { DeskSection } from "@/components/desk/DeskSection";
import { DeskStatusPanel } from "@/components/desk/DeskStatusPanel";
import { DeskTiles } from "@/components/desk/DeskTiles";
import { LeadsFilterBar, type FilterSelect, type FilterToggle } from "@/components/desk/LeadsFilterBar";
import { DeskColumnHeader, DeskGroupedList, DeskListSkeleton } from "@/components/desk/LeadsDeskList";
import { StatusChip } from "@/components/desk/StatusChip";
import { Button } from "@/components/ui/button";
import { deskButtonClass, deskFieldClass, deskLabelClass, deskLinkClass } from "@/lib/desk-styles";
import { useDesk } from "@/lib/desk-store";
import {
  cardsStoppedWith,
  deskCocoCues,
  leadAsideFromActive,
  leadConfirmedSent,
  leadOnActiveDesk,
  leadStoppedOnDesk,
  leadWaitingOnCoco,
  withDoNotContactBlock,
} from "@/lib/coco-draft";
import {
  cocoAwaitingDraft,
  draftPanelKind,
  COCO_DRAFT_POLL_MS,
  companiesOnDesk,
  draftPollDecision,
  emptyCoco,
  LeadCardActions,
} from "@/lib/lead-card-view";
import type { CocoJoin } from "@/lib/hunter-outreach";
import { consentDesk, consentSendRefusal } from "@/lib/lead-consent";
import {
  clampMorningCount,
  DESK_STORAGE_KEY,
  morningCompanies,
  readLocalCompanies,
  type MorningBatch,
} from "@/lib/leads-desk";
import { getLeadsBook, importLeadsCompanies, saveLeadsCompany, setLeadsMorningCount } from "@/lib/leads-api";
import { leadIsArchived } from "@/lib/lead-list";
import {
  getChrisGmailDeskStatus,
  issueChrisGmailCsrf,
  previewDeskOutreach,
  sendDeskOutreach,
  sendDeskOutreachAll,
} from "@/lib/desk-gmail";
import { GMAIL_STATUS_UNKNOWN, GMAIL_UNKNOWN_CARD, type DeskGmailStatus } from "@/lib/desk-gmail-status";
import {
  deskDay,
  deskGroupLayout,
  deskRowChip,
  deskStatusItems,
  DESK_GROUP_DEFAULT_OPEN,
  DESK_GROUPS_STORAGE_KEY,
  filtersActive,
  formatCount,
  listOpenKey,
  selectAllScopeLine,
  showingLine,
  sizeColumnVisible,
  sizeDisplay,
  SIZE_UNKNOWN_LABEL,
  visibleIds,
  type DeskGroupKind,
  type DeskPin,
  type RowChip,
} from "@/lib/desk-view";
import {
  LeadBulkBar,
  LeadBulkCheckbox,
  LeadBulkResult,
  bulkSelectionState,
  bulkSendChoice,
  bulkSendableIds,
  bulkToAddress,
  selectedSendableIds,
  toggleBulkSelectAll,
  type BulkCard,
} from "@/lib/desk-bulk-select";
import { addDoNotContact, getCocoCard, redraftFlaggedDraft, saveCocoDraftEdit, withdrawWording } from "@/lib/leads-hunter-api";
import { countApolloUnverified } from "@/lib/apollo-unverified";
import { cardSource } from "@/lib/card-source";
import { isContactReady } from "@/lib/hunter-cap";
import { countExpiredBook } from "@/lib/expired-book";
import { countHeldNoEmail } from "@/lib/usable-email";
import { DEFAULT_LEAD_SORT, deskScoreRank, nextLeadSort, sortLeadRows, type LeadSortKey } from "@/lib/leads-table";
import {
  bandLabel,
  daysBetween,
  edmontonToday,
  hasAccess,
  scoreCompany,
  signalContribution,
  type Company,
  type Industry,
  type PackMeta,
  type LeadCity,
  type ScoreBand,
} from "@/lib/lead-score";

const MORNING_LOCAL_KEY = "unearthself-leads-morning-count";

const SEND_ERR: Record<string, string> = {
  missing: "That card is not on the list.",
  closed: "Stopped. Do not email.",
  paused: "Corporate AE is paused.",
  access: "Named person, published email, and source URL are required.",
  band: "Band says do not email, or watch only.",
  unsourced: "Email without a source URL is not published. Do not invent it.",
  copy: "Draft fails house voice.",
};

const CITIES: Array<LeadCity | "all"> = ["all", "Calgary", "Edmonton", "Red Deer", "Alberta", "Elsewhere"];
const ORIGINS = ["all", "scout", "hunter", "hand"] as const;

function originLabel(origin: (typeof ORIGINS)[number]) {
  if (origin === "all") return "All";
  if (origin === "scout") return "Hunter nightly";
  if (origin === "hunter") return "Hunter";
  return "Hand";
}
const BANDS: Array<ScoreBand | "all"> = ["all", "pursue", "sequence", "watch", "hold"];
const INDUSTRIES: Array<Industry | "all"> = [
  "all",
  "energy",
  "construction",
  "professional",
  "engineering",
  "logistics",
  "healthcare",
  "education",
  "civic",
  "tech",
  "other",
];


export const Route = createFileRoute("/admin/leads")({
  loader: () => getLeadsBook(),
  component: LeadsPage,
  pendingComponent: () => (
    <div className="grid gap-8 md:gap-10" aria-busy="true">
      <div className="desk-skeleton h-24 border border-line" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="desk-skeleton min-h-28 border border-line" />
        ))}
      </div>
      <DeskListSkeleton rows={6} />
      <p className="sr-only" role="status">
        Loading leads.
      </p>
    </div>
  ),
  errorComponent: ({ error, reset }) => (
    <div className="grid justify-items-start gap-4 border border-line bg-paper p-6" role="alert">
      <CircleX size={24} strokeWidth={1.75} aria-hidden="true" className="text-bad" />
      <p className="text-sm font-semibold text-coal">Couldn't load leads.</p>
      <button type="button" className={deskButtonClass("secondary")} onClick={() => reset()}>
        Try again
      </button>
      {error instanceof Error && error.message ? (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Details</summary>
          <p className="mt-2 break-words">{error.message}</p>
        </details>
      ) : null}
    </div>
  ),
  head: () => ({ meta: [{ title: "Leads - Unearth Self Desk" }] }),
});

function LeadsPage() {
  const loaded = Route.useLoaderData();
  const threads = useDesk((s) => s.threads);
  const [rows, setRows] = useState<Company[] | null>(null);
  const [storage, setStorage] = useState<"redis" | "browser" | null>(null);
  const [morningCount, setMorningCount] = useState(10);
  const [morning, setMorning] = useState<MorningBatch | null>(null);
  const [query, setQuery] = useState("");
  const [city, setCity] = useState<LeadCity | "all">("all");
  const [industry, setIndustry] = useState<Industry | "all">("all");
  const [band, setBand] = useState<ScoreBand | "all">("all");
  const [origin, setOrigin] = useState<(typeof ORIGINS)[number]>("all");
  const [showArchived, setShowArchived] = useState(false);
  const [showSent, setShowSent] = useState(false);
  const [showWaiting, setShowWaiting] = useState(false);
  /** Scoped "morning:<id>" / "all:<id>" (FE-11), so a duplicate row in the other list stays shut. */
  const [openKey, setOpenKey] = useState("");
  const [cocoById, setCocoById] = useState<Record<string, CocoJoin>>(loaded.coco ?? {});
  const google = useChrisGmailStatus();
  // W7b: a Send All stop of "reconnect" holds the desk at Not connected until the page reloads, as main did.
  const [googleStopped, setGoogleStopped] = useState(false);
  const googleStatus: DeskGmailStatus | null = googleStopped ? { state: "not-connected", label: "Not connected" } : google.status;
  const googleConnected = googleStatus?.state === "connected";
  const statusRef = useRef<HTMLDivElement>(null);
  const [groupsOpen, setGroupsOpen] = useState<Record<string, boolean>>({});
  const [bulkSending, setBulkSending] = useState(false);
  const [bulkLines, setBulkLines] = useState<Record<string, { line: string; result: string; reason: string }>>({});
  const rowsRef = useRef<Company[]>([]);
  rowsRef.current = rows ?? [];
  const today = edmontonToday();

  useEffect(() => {
    let gone = false;
    const run = () => {
      void (async () => {
        if (loaded.storage === "browser") {
          const saved = Number(localStorage.getItem(MORNING_LOCAL_KEY));
          if (gone) return;
          setStorage("browser");
          setMorningCount(clampMorningCount(Number.isFinite(saved) && saved > 0 ? saved : 10));
          setMorning(null);
          setRows(useDesk.getState().companies);
          return;
        }
        let book = loaded.book;
        if (book.companies.length === 0) {
          const local = readLocalCompanies(localStorage.getItem(DESK_STORAGE_KEY));
          if (local.length) {
            book = await importLeadsCompanies({ data: { companies: local } });
          }
        }
        if (gone) return;
        setStorage("redis");
        setMorningCount(book.morningCount);
        setMorning(book.morning);
        if (book.companies.length) {
          const companies = book.companies;
          setRows(companies);
          useDesk.setState({ companies });
          setCocoById(loaded.coco ?? {});
        } else {
          setRows([]);
          useDesk.setState({ companies: [] });
        }
      })().catch((error: unknown) => {
        if (!gone) toast.error(error instanceof Error ? error.message : "Could not load leads");
      });
    };
    const unsub = useDesk.persist.hasHydrated()
      ? () => undefined
      : useDesk.persist.onFinishHydration(() => run());
    if (useDesk.persist.hasHydrated()) run();
    return () => {
      gone = true;
      unsub();
    };
  }, [loaded]);

  const listed = useMemo(
    () =>
      companiesOnDesk(
        rows ?? [],
        Object.fromEntries(Object.entries(cocoById).map(([id, card]) => [id, card.blocked])),
      ),
    [rows, cocoById],
  );

  const visible = useMemo(
    () =>
      listed.filter((company) =>
        leadOnActiveDesk(
          company,
          deskCocoCues(cocoById[company.id]),
          {
            showArchived,
            showWaiting,
            showSent,
          },
          cocoById[company.id]?.blocked ?? [],
        ),
      ),
    [listed, showArchived, showSent, showWaiting, cocoById],
  );

  const waitingCount = useMemo(
    () =>
      listed.filter((company) => {
        const blocked = cocoById[company.id]?.blocked ?? [];
        if (leadStoppedOnDesk(company, blocked)) return false;
        return leadWaitingOnCoco(company, deskCocoCues(cocoById[company.id]));
      }).length,
    [listed, cocoById],
  );

  const archivedCount = useMemo(
    () => listed.filter((company) => leadAsideFromActive(company, cocoById[company.id]?.blocked ?? [])).length,
    [listed, cocoById],
  );

  const heldNoEmail = useMemo(() => countHeldNoEmail(rows ?? []), [rows]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(DESK_GROUPS_STORAGE_KEY) ?? "{}") as unknown;
      if (saved && typeof saved === "object") setGroupsOpen(saved as Record<string, boolean>);
    } catch {
      // A bad saved value falls back to the defaults.
    }
  }, []);

  function isGroupOpen(scope: "morning" | "all", kind: DeskGroupKind) {
    return groupsOpen[`${scope}:${kind}`] ?? DESK_GROUP_DEFAULT_OPEN[kind];
  }

  function setGroupOpen(scope: "morning" | "all", kind: DeskGroupKind, open: boolean) {
    setGroupsOpen((current) => {
      const next = { ...current, [`${scope}:${kind}`]: open };
      try {
        localStorage.setItem(DESK_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Private mode: the choice lasts for this visit only.
      }
      return next;
    });
  }

  /** One chip per row (§7.4). Reads values the desk already loads; adds no gate. */
  const chipOf = useCallback(
    (company: Company): RowChip => {
      const coco = cocoById[company.id];
      return deskRowChip({
        sent: leadConfirmedSent(company, deskCocoCues(coco)),
        sentAt: company.pipelineOn ?? "",
        draftFlag: coco?.draftFlag,
        blocked: coco?.blocked ?? [],
        bulkResult: bulkLines[company.id] ?? null,
        cocoDraft: company.cocoDraft,
        contactReady: isContactReady(company),
        consentRefusal: consentSendRefusal(company),
        hasLetter: Boolean(coco?.subject.trim() && coco?.body.trim()),
        touch: coco?.touch ?? null,
      });
    },
    [cocoById, bulkLines],
  );
  // W11: one chip per card per change, shared by the tile, both lists and the groups.
  const chipCache = useMemo(() => new Map(listed.map((company) => [company.id, chipOf(company)])), [listed, chipOf]);
  const chipFor = useCallback((company: Company) => chipCache.get(company.id) ?? chipOf(company), [chipCache, chipOf]);

  /** The Ready to send tile counts the whole book on the desk, not the filtered list (FE-6). */
  const readyCount = useMemo(
    () =>
      listed.filter((company) => !leadAsideFromActive(company, cocoById[company.id]?.blocked ?? []) && chipFor(company).kind === "ready").length,
    [listed, cocoById, chipFor],
  );

  const sentCount = useMemo(
    () =>
      listed.filter((company) => {
        if (leadIsArchived(company)) return false;
        if (leadStoppedOnDesk(company, cocoById[company.id]?.blocked ?? [])) return false;
        return leadConfirmedSent(company, deskCocoCues(cocoById[company.id]));
      }).length,
    [listed, cocoById],
  );

  function markStopped(id: string, scope: "person" | "company") {
    const ids = cardsStoppedWith(useDesk.getState().companies, id, scope);
    setCocoById((current) => {
      let next: Record<string, CocoJoin> | null = null;
      for (const cardId of ids) {
        const card: CocoJoin = (next ?? current)[cardId] ?? emptyCoco();
        const stamped: CocoJoin = withDoNotContactBlock(card);
        if (stamped === card) continue;
        next = { ...(next ?? current), [cardId]: stamped };
      }
      return next ?? current;
    });
  }

  const expiredBook = useMemo(() => (rows ? countExpiredBook(rows, today) : null), [rows, today]);
  const apolloUnverified = useMemo(() => (rows ? countApolloUnverified(rows) : null), [rows]);

  const statusItems = useMemo(
    () =>
      storage && googleStatus
        ? deskStatusItems({ google: googleStatus, webhookReady: loaded.webhookReady, wakeFailures: loaded.wakeFailures, storage })
        : null,
    [storage, googleStatus, loaded.webhookReady, loaded.wakeFailures],
  );

  const needsResearch = useMemo(
    () =>
      visible.filter((company) => {
        const card = cocoById[company.id];
        return card?.stageLabel === "Needs research" || card?.skipNote === "Needs research";
      }),
    [visible, cocoById],
  );

  const scored = useMemo(() => {
    return visible.map((company) => ({
      company,
      score: scoreCompany({ ...company, today }),
    }));
  }, [visible, today]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scored.filter(({ company, score }) => {
      if (city !== "all" && company.city !== city) return false;
      if (industry !== "all" && company.industry !== industry) return false;
      if (band !== "all" && score.band !== band) return false;
      if (origin !== "all" && cardSource(company) !== origin) return false;
      if (!q) return true;
      return [company.org, company.city, company.domain, company.buyerName, company.email]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [scored, query, city, industry, band, origin]);

  const morningRows = useMemo(() => {
    if (!rows || !morning) return [];
    const ids = new Set(
      morningCompanies({ companies: visible, morningCount, morning, draftRevision: 0 }, today).map((company) => company.id),
    );
    return filtered.filter(({ company }) => ids.has(company.id));
  }, [rows, morning, morningCount, today, filtered, visible]);

  async function persistCard(id: string) {
    const company = useDesk.getState().companies.find((item) => item.id === id);
    if (!company) return;
    if (storage !== "redis") {
      setRows(useDesk.getState().companies);
      return;
    }
    const book = await saveLeadsCompany({ data: { company } });
    setRows(book.companies);
    useDesk.setState({ companies: book.companies });
  }

  async function mutate(id: string, act: () => string | null) {
    useDesk.setState({ companies: rowsRef.current });
    const err = act();
    try {
      await persistCard(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    }
    if (err) toast.error(SEND_ERR[err] ?? err);
    return err;
  }

  async function changeCount(value: string) {
    const old = morningCount;
    const count = clampMorningCount(Number(value));
    setMorningCount(count);
    if (storage === "redis") {
      try {
        const book = await setLeadsMorningCount({ data: { morningCount: count } });
        setMorning(book.morning);
        setMorningCount(book.morningCount);
      } catch {
        // §7.10: say what is still true and put the select back.
        setMorningCount(old);
        toast.error(`Couldn't save the number of leads shown. It's still ${formatCount(old)}.`);
      }
      return;
    }
    localStorage.setItem(MORNING_LOCAL_KEY, String(count));
  }

  async function sendSelected(ids: string[]) {
    setBulkSending(true);
    try {
      const issued = await issueChrisGmailCsrf();
      if (!issued.ok) {
        toast.error(issued.error === "unauthorized" ? "Unauthorized" : "Could not send these letters.");
        return;
      }
      const result = await sendDeskOutreachAll({ data: { cardIds: ids, csrfToken: issued.token } });
      const lines: Record<string, { line: string; result: string; reason: string }> = {};
      for (const item of result.results) lines[item.cardId] = { line: item.line, result: item.result, reason: item.reason };
      setBulkLines((current) => ({ ...current, ...lines }));
      if (result.notice) toast(result.notice);
      if (result.stopReason === "reconnect") setGoogleStopped(true);
      if (storage === "redis") {
        const fresh = await getLeadsBook();
        if (fresh.storage === "redis") {
          setRows(fresh.book.companies);
          useDesk.setState({ companies: fresh.book.companies });
          setMorning(fresh.book.morning);
          setMorningCount(fresh.book.morningCount);
          setCocoById(fresh.coco ?? {});
        }
      }
    } catch {
      toast.error("Could not send these letters.");
    } finally {
      setBulkSending(false);
    }
  }

  function clearFilters() {
    setQuery("");
    setCity("all");
    setIndustry("all");
    setBand("all");
    setOrigin("all");
    setShowArchived(false);
    setShowSent(false);
    setShowWaiting(false);
  }

  function showReadyToSend() {
    // W10: if search or a select hides every ready card, clear them first so the Ready group exists to scroll to.
    if (!filtered.some(({ company }) => chipFor(company).kind === "ready")) clearFilters();
    setGroupOpen("all", "ready", true);
    requestAnimationFrame(() => {
      const header = document.getElementById("all-group-ready");
      header?.scrollIntoView({ block: "start" });
      header?.focus({ preventScroll: true });
    });
  }

  const listProps = {
    threads,
    today,
    cocoById,
    chipFor,
    groupOpen: isGroupOpen,
    onGroupOpen: setGroupOpen,
    onCoco: (id: string, card: CocoJoin) => setCocoById((current) => ({ ...current, [id]: card })),
    onToggle: setOpenKey,
    openKey,
    onMutate: mutate,
    onStopped: markStopped,
  };

  const filterSelects: FilterSelect[] = [
    {
      id: "lead-city",
      label: "City",
      value: city,
      options: CITIES.map((item) => ({ value: item, label: item === "all" ? "All cities" : item })),
      onChange: (value) => setCity(value as LeadCity | "all"),
    },
    {
      id: "lead-industry",
      label: "Industry",
      value: industry,
      options: INDUSTRIES.map((item) => ({ value: item, label: item === "all" ? "All industries" : item })),
      onChange: (value) => setIndustry(value as Industry | "all"),
    },
    {
      id: "lead-band",
      label: "Score band",
      value: band,
      options: BANDS.map((item) => ({ value: item, label: item === "all" ? "All bands" : bandLabel(item) })),
      onChange: (value) => setBand(value as ScoreBand | "all"),
    },
    {
      id: "lead-source",
      label: "Source",
      value: origin,
      options: ORIGINS.map((item) => ({ value: item, label: originLabel(item) })),
      onChange: (value) => setOrigin(value as (typeof ORIGINS)[number]),
    },
  ];
  const counting = rows == null;
  const filterToggles: FilterToggle[] = [
    { id: "lead-archived", label: "Archived on desk", count: counting ? null : archivedCount, pressed: showArchived, onChange: setShowArchived },
    { id: "lead-sent", label: "Sent", count: counting ? null : sentCount, pressed: showSent, onChange: setShowSent },
    {
      // "Show cards waiting on Coco" is this chip's job: it adds the waiting cards to the list.
      id: "lead-waiting-coco",
      label: "Waiting on Coco",
      count: counting ? null : waitingCount,
      pressed: showWaiting,
      onChange: setShowWaiting,
    },
  ];
  const anyFilter = filtersActive({ query, city, industry, band, origin, showArchived, showSent, showWaiting });

  return (
    <div className="desk-scroll desk-motion grid gap-8 md:gap-10">
      <div className="grid gap-4">
        <DeskStatusPanel
          ref={statusRef}
          items={statusItems}
          apolloUnverified={apolloUnverified}
          needsResearch={needsResearch.map((company) => company.org)}
          onRefreshGoogle={() => void google.reload()}
        />
        <DeskTiles ready={rows ? readyCount : null} waiting={rows ? waitingCount : null} heldNoEmail={rows ? heldNoEmail : null} expired={expiredBook} />
      </div>

      <DeskSection
        id="this-morning"
        kicker="This morning"
        helper="How many new leads this list shows. It doesn't send anything."
        helperId="morning-count-help"
        action={
          <div className="flex items-center gap-2">
            <label htmlFor="morning-count" className={`whitespace-nowrap ${deskLabelClass}`}>
              Leads shown each morning
            </label>
            <select
              id="morning-count"
              className={`${deskFieldClass} max-w-20`}
              value={morningCount}
              aria-describedby="morning-count-help"
              onChange={(event) => void changeCount(event.target.value)}
            >
              {Array.from({ length: 11 }, (_, index) => 10 + index).map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </div>
        }
      >
        {rows == null ? (
          <DeskListSkeleton rows={3} />
        ) : morningRows.length === 0 ? (
          <DeskEmpty
            icon={Inbox}
            title="No new leads this morning."
            body={
              readyCount > 0
                ? "Hunter files new cards overnight. The ready cards from earlier days are below."
                : "Hunter files new cards overnight. No letters are ready to send yet."
            }
            action={
              readyCount > 0 ? (
                <button type="button" className={deskButtonClass("secondary")} onClick={showReadyToSend}>
                  Show ready to send
                </button>
              ) : undefined
            }
          />
        ) : (
          <CompanyList scope="morning" rows={morningRows} {...listProps} />
        )}
      </DeskSection>

      <DeskSection id="all-companies" kicker="All companies">
        <LeadsFilterBar
          query={query}
          onQuery={setQuery}
          selects={filterSelects}
          toggles={filterToggles}
          active={anyFilter}
          onClear={clearFilters}
        />
        {rows == null ? (
          <DeskListSkeleton rows={6} />
        ) : rows.length === 0 ? (
          <DeskEmpty
            icon={Inbox}
            title="No companies filed yet."
            body="Hunter files cards overnight. If none arrive by morning, check Desk status above."
            action={
              <button type="button" className={deskButtonClass("tertiary")} onClick={() => statusRef.current?.focus()}>
                Check Desk status
              </button>
            }
          />
        ) : filtered.length === 0 ? (
          !showArchived && archivedCount > 0 && listed.length === archivedCount ? (
            <DeskEmpty
              icon={Search}
              title="Archived cards are hidden."
              action={
                <button type="button" className={deskButtonClass("tertiary")} onClick={() => setShowArchived(true)}>
                  Show archived on desk
                </button>
              }
            />
          ) : !showSent && sentCount > 0 && listed.length === sentCount + (showArchived ? 0 : archivedCount) ? (
            <DeskEmpty
              icon={Search}
              title="Sent cards are hidden."
              action={
                <button type="button" className={deskButtonClass("tertiary")} onClick={() => setShowSent(true)}>
                  Show sent
                </button>
              }
            />
          ) : waitingCount > 0 && !showWaiting && !anyFilter ? (
            <DeskEmpty
              icon={Search}
              title="Cards waiting on Coco are hidden."
              action={
                <button type="button" className={deskButtonClass("tertiary")} onClick={() => setShowWaiting(true)}>
                  Show cards waiting on Coco
                </button>
              }
            />
          ) : (
            <DeskEmpty
              icon={Search}
              title="No companies match these filters."
              action={
                <button type="button" className={deskButtonClass("tertiary")} onClick={clearFilters}>
                  Clear filters
                </button>
              }
            />
          )
        ) : (
          <CompanyList
            scope="all"
            rows={filtered}
            {...listProps}
            showing={anyFilter ? { total: visible.length } : null}
            bulk={{
              googleConnected,
              googleUnknown: googleStatus?.state === "unknown",
              sending: bulkSending,
              results: bulkLines,
              onSend: sendSelected,
            }}
          />
        )}
      </DeskSection>

      <p className="text-xs text-muted">
        Every row was filed by Hunter or added by hand.
      </p>
    </div>
  );
}

function DeskEmpty({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: typeof Inbox;
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="grid justify-items-start gap-2 border border-line bg-paper p-6">
      <Icon size={24} strokeWidth={1.75} aria-hidden="true" className="text-shale" />
      <p className="text-sm font-semibold text-coal">{title}</p>
      {body ? <p className="max-w-prose text-sm text-shale">{body}</p> : null}
      {action}
    </div>
  );
}

type BulkLine = { line: string; result: string; reason: string };

type DeskListRowLike = { id: string };

const SORT_LABEL: Partial<Record<LeadSortKey, string>> = { company: "Company", place: "Place", size: "Size", score: "Score" };

function bulkCard(company: Company, coco: CocoJoin | undefined): BulkCard {
  return {
    id: company.id,
    org: company.org,
    email: company.email,
    buyerName: company.buyerName,
    cocoDraft: company.cocoDraft,
    touch: coco?.touch ?? null,
    subject: coco?.subject ?? "",
    body: coco?.body ?? "",
  };
}

function CompanyList({
  scope,
  rows,
  openKey,
  threads,
  today,
  cocoById,
  chipFor,
  groupOpen,
  onGroupOpen,
  onCoco,
  onToggle,
  onMutate,
  onStopped,
  showing,
  bulk,
}: {
  scope: "morning" | "all";
  rows: Array<{ company: Company; score: ReturnType<typeof scoreCompany> }>;
  openKey: string;
  threads: Array<{ id: string; companyId?: string; dir: string; subject: string; at: string }>;
  today: string;
  cocoById: Record<string, CocoJoin>;
  chipFor: (company: Company) => RowChip;
  groupOpen: (scope: "morning" | "all", kind: DeskGroupKind) => boolean;
  onGroupOpen: (scope: "morning" | "all", kind: DeskGroupKind, open: boolean) => void;
  onCoco: (id: string, card: CocoJoin) => void;
  onToggle: (key: string) => void;
  onMutate: (id: string, act: () => string | null) => Promise<string | null>;
  onStopped: (id: string, scope: "person" | "company") => void;
  /** All companies with filters on: the "Showing X of Y" line, Y being the cards in the current view (B1-15). */
  showing?: { total: number } | null;
  bulk?: {
    googleConnected: boolean;
    googleUnknown?: boolean;
    sending: boolean;
    results: Record<string, BulkLine>;
    onSend: (ids: string[]) => Promise<void>;
  };
}) {
  const [sort, setSort] = useState(DEFAULT_LEAD_SORT);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const sendingRef = useRef(false);
  const [groupsAll, setGroupsAll] = useState<Partial<Record<DeskGroupKind, boolean>>>({});
  const sorted = useMemo(() => sortLeadRows(rows, sort), [rows, sort]);
  // Send All batch and confirm order stay ready-first, as on main (W6b), whatever the list groups show.
  const cards = useMemo(
    () =>
      [...sorted.filter(({ company }) => isContactReady(company)), ...sorted.filter(({ company }) => !isContactReady(company))].map((row) =>
        bulkCard(row.company, cocoById[row.company.id]),
      ),
    [sorted, cocoById],
  );
  const sendableIds = useMemo(() => (bulk ? bulkSendableIds(cards) : []), [bulk, cards]);
  const listRows = useMemo(
    () => sorted.map((row) => ({ id: row.company.id, company: row.company, score: deskScoreRank(row).value, full: row })),
    [sorted],
  );
  const byId = useMemo(() => new Map(listRows.map((row) => [row.id, row.full])), [listRows]);
  const sizeVisible = sizeColumnVisible(sorted.map((row) => row.company));
  // W2: the open row keeps the group it was opened in until it closes, so its panel never remounts.
  const pinRef = useRef<DeskPin>(null);
  const openPrefix = listOpenKey(scope, "");
  const openId = openKey.startsWith(openPrefix) ? openKey.slice(openPrefix.length) : "";
  if ((pinRef.current?.id ?? "") !== openId) {
    const openRow = listRows.find((row) => row.id === openId);
    pinRef.current = openRow ? { id: openId, kind: chipFor(openRow.company).kind } : null;
  }
  const groups = deskGroupLayout(listRows, (row) => chipFor(row.company), {
    isOpen: (kind) => groupOpen(scope, kind),
    showAll: (kind) => groupsAll[kind] ?? false,
    pin: pinRef.current,
  });
  // LD-12, QA W3/W10: Select all picks, and Send All counts, only sendable letters in view (open groups, this page).
  const shown = new Set(visibleIds(groups));
  const shownSendableIds = sendableIds.filter((id) => shown.has(id));
  const chosen = selectedSendableIds(shownSendableIds, selected);
  const confirmItems = cards
    .filter((card) => chosen.includes(card.id))
    .map((card) => ({ id: card.id, to: bulkToAddress(card), email: card.email.trim(), subject: card.subject.trim() }));
  const sendable = new Set(sendableIds);
  const outOfView = (pick: (group: (typeof groups)[number]) => DeskListRowLike[]) =>
    groups.flatMap(pick).filter((row) => sendable.has(row.id)).length;
  const scopeLine = bulk
    ? selectAllScopeLine({
        shown: shownSendableIds.length,
        pastPage: outOfView((group) => group.pastPage),
        inClosed: outOfView((group) => group.inClosed),
        tickedOutOfView: sendableIds.filter((id) => selected.has(id) && !shown.has(id)).length,
      })
    : "";
  const selection = bulkSelectionState(shownSendableIds.length, chosen.length);
  const inView = groups.reduce((sum, group) => sum + group.visible.length, 0);
  const [sortNote, setSortNote] = useState("");
  function changeSort(column: LeadSortKey) {
    const next = nextLeadSort(sort, column);
    setSort(next);
    // QA W6: say the new order once, politely; the header's own name changes silently under focus.
    setSortNote(`Sorted by ${SORT_LABEL[next.key] ?? next.key}, ${next.dir === "asc" ? "ascending" : "descending"}`);
  }
  function toggleOne(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  return (
    <div className="grid gap-4">
      {bulk ? (
        <LeadBulkBar
          sendableCount={shownSendableIds.length}
          selectedCount={chosen.length}
          selection={selection}
          googleConnected={bulk.googleConnected}
          googleUnknown={bulk.googleUnknown}
          sending={bulk.sending}
          confirming={confirming}
          confirmItems={confirmItems}
          onSelectAll={() => setSelected((current) => toggleBulkSelectAll(shownSendableIds, current))}
          onOpenConfirm={() => {
            if (chosen.length > 0 && bulk.googleConnected) setConfirming(true);
          }}
          onConfirm={() => {
            if (sendingRef.current || bulk.sending || confirmItems.length === 0) return;
            sendingRef.current = true;
            const ids = confirmItems.map((item) => item.id);
            setConfirming(false);
            setSelected(new Set());
            void bulk.onSend(ids).finally(() => {
              sendingRef.current = false;
            });
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
      {scopeLine ? (
        <p className="text-sm text-shale" data-desk-select-scope="">
          {scopeLine}
        </p>
      ) : null}
      {showing ? (
        <p className="text-sm tabular-nums text-shale" aria-live="polite" data-desk-showing="">
          {showingLine({ inView, total: showing.total, filtered: rows.length })}
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite" data-desk-sort-status="">
        {sortNote}
      </p>
      <div className="border-t border-line">
        <DeskColumnHeader sort={sort} onSort={changeSort} sizeVisible={sizeVisible} />
        <DeskGroupedList
          scope={scope}
          groups={groups}
          chipFor={chipFor}
          openKey={openKey}
          onToggle={onToggle}
          onGroupOpen={(kind, open) => onGroupOpen(scope, kind, open)}
          onShowAll={(kind, all) => setGroupsAll((current) => ({ ...current, [kind]: all }))}
          sizeVisible={sizeVisible}
          selected={bulk ? new Set(chosen) : undefined}
          renderCheckbox={
            bulk
              ? (company) => {
                  const choice = bulkSendChoice(bulkCard(company, cocoById[company.id]));
                  return (
                    <LeadBulkCheckbox
                      id={company.id}
                      org={company.org}
                      sendable={choice.sendable}
                      reason={choice.reason}
                      checked={selected.has(company.id)}
                      onToggle={() => toggleOne(company.id)}
                    />
                  );
                }
              : undefined
          }
          renderPanel={(row, chip) => {
            const full = byId.get(row.id);
            if (!full) return null;
            const company = row.company;
            const bulkLine = bulk?.results[company.id];
            const choice = bulkSendChoice(bulkCard(company, cocoById[company.id]));
            return (
              <CompanyPanel
                company={company}
                coco={cocoById[company.id] ?? emptyCoco({ canApproveDraft: company.review !== "skipped" })}
                score={full.score}
                today={today}
                chip={chip}
                rowLines={
                  <>
                    {bulk && !choice.sendable ? <span className="block text-xs text-shale">{choice.reason}</span> : null}
                    {bulkLine ? <LeadBulkResult line={bulkLine.line} result={bulkLine.result} reason={bulkLine.reason} /> : null}
                  </>
                }
                threads={threads.filter((thread) => thread.companyId === company.id)}
                onCoco={onCoco}
                onMutate={onMutate}
                onStopped={(stopScope) => onStopped(company.id, stopScope)}
              />
            );
          }}
        />
      </div>
    </div>
  );
}

/** Thread chips read "Draft", "Sent" or "Reply" (B30); anything else keeps its own word. */
function threadLabel(dir: string) {
  const word = dir.trim().toLowerCase();
  if (word === "out" || word === "sent" || word === "outbound") return "Sent";
  if (word === "in" || word === "reply" || word === "inbound") return "Reply";
  if (word === "draft") return "Draft";
  return dir ? dir.charAt(0).toUpperCase() + dir.slice(1) : "Note";
}

const PACK_NOTES: [keyof PackMeta, string][] = [
  ["clientClaim", "Client claim"],
  ["intakeLine", "Intake"],
  ["angle", "Angle"],
  ["segment", "Segment"],
  ["leadFlag", "Lead flag"],
  ["foundBy", "Found by"],
  ["g2Stamp", "G2 stamp"],
];

function researchNotes(company: Company) {
  const notes: string[] = [];
  const seen = new Set<string>();
  const packs = [company.hook?.pack, ...(company.signals ?? []).map((signal) => signal.pack)];
  for (const pack of packs) {
    if (!pack) continue;
    for (const [key, label] of PACK_NOTES) {
      const value = pack[key];
      if (!value || seen.has(key)) continue;
      seen.add(key);
      notes.push(`${label}: ${value}`);
    }
  }
  return notes;
}

function CompanyPanel({
  company,
  coco,
  score,
  today,
  chip,
  rowLines,
  threads,
  onCoco,
  onMutate,
  onStopped,
}: {
  company: Company;
  coco: CocoJoin;
  score: ReturnType<typeof scoreCompany>;
  today: string;
  /** The row's chip, repeated in the header strip with its one sentence of detail (§7.4). */
  chip: RowChip;
  /** Lines that used to print under the org name (A5b): Send All result and selection reason. */
  rowLines?: React.ReactNode;
  threads: Array<{ id: string; dir: string; subject: string; at: string }>;
  onCoco: (id: string, card: CocoJoin) => void;
  onMutate: (id: string, act: () => string | null) => Promise<string | null>;
  onStopped: (scope: "person" | "company") => void;
}) {
  const [subject, setSubject] = useState(coco.subject);
  const [body, setBody] = useState(coco.body);
  const [buyerName, setBuyerName] = useState(company.buyerName);
  const [buyerTitle, setBuyerTitle] = useState(company.buyerTitle);
  const [email, setEmail] = useState(company.email);
  const [emailSource, setEmailSource] = useState(company.emailSource);
  const [sourceUrl, setSourceUrl] = useState(company.sourceUrl);
  const [draftLate, setDraftLate] = useState(false);
  const [gmail, setGmail] = useState<DeskGmailStatus | null>(null);
  const [letterPreview, setLetterPreview] = useState<{
    to: string;
    from: string;
    subject: string;
    html: string;
    text: string;
    contentHash: string;
    stamp: string;
    sendRefusal: string;
    sendRules: string[];
  } | null>(null);
  const [clickedRefusal, setClickedRefusal] = useState("");
  const [sending, setSending] = useState(false);
  const [justSent, setJustSent] = useState<{ at: string; id: string } | null>(null);
  const onCocoRef = useRef(onCoco);
  onCocoRef.current = onCoco;
  const awaitingDraft = cocoAwaitingDraft(coco);
  const draftPanel = draftPanelKind(coco, draftLate);

  useEffect(() => {
    setSubject(coco.subject);
    setBody(coco.body);
  }, [coco.subject, coco.body, coco.stage]);

  useEffect(() => {
    let gone = false;
    void getChrisGmailDeskStatus()
      .then((next) => {
        if (!gone) setGmail(next);
      })
      .catch(() => {
        // CO-10 (Back-end note b): a failed load is "unknown", never "Not connected". Until Engineering Lead's
        // server change lands, this only fires on failures the client sees. canSend still needs "connected".
        if (!gone) setGmail(GMAIL_STATUS_UNKNOWN);
      });
    return () => {
      gone = true;
    };
  }, [company.id]);

  useEffect(() => {
    setBuyerName(company.buyerName);
    setBuyerTitle(company.buyerTitle);
    setEmail(company.email);
    setEmailSource(company.emailSource);
    setSourceUrl(company.sourceUrl);
  }, [company]);

  useEffect(() => {
    if (!awaitingDraft) {
      setDraftLate(false);
      return;
    }
    const started = Date.now();
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (draftPollDecision({ awaiting: true, elapsedMs: Date.now() - started }) === "stop-timeout") {
        clearInterval(timer);
        setDraftLate(true);
        return;
      }
      if (inFlight) return;
      inFlight = true;
      void getCocoCard({ data: { cardId: company.id } })
        .then((next) => {
          if (!cancelled && next) onCocoRef.current(company.id, next);
        })
        .catch(() => {
          // A missed poll leaves the panel up. The next interval tries again.
        })
        .finally(() => {
          inFlight = false;
        });
    }, COCO_DRAFT_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [awaitingDraft, company.id]);

  async function refreshCoco() {
    const next = await getCocoCard({ data: { cardId: company.id } });
    if (next) onCoco(company.id, next);
  }

  function changeSubject(value: string) {
    setSubject(value);
    setLetterPreview(null);
    setClickedRefusal("");
  }

  function changeBody(value: string) {
    setBody(value);
    setLetterPreview(null);
    setClickedRefusal("");
  }

  function saveEditError(error: string) {
    if (error === "internal-text") return "The draft has internal notes or an unfilled slot.";
    if (error === "tess-and-i") return 'The draft says "Tess and I".';
    if (error === "greeting-name") return "The greeting name is initials, one or two letters, or all capitals.";
    return "Could not save the edit.";
  }

  async function previewLetter() {
    setClickedRefusal("");
    let stampSubject = subject;
    let stampBody = body;
    const editable = coco.stage === "draft-ready" || Boolean(coco.draftFlag);
    if (editable && coco.touch) {
      const saved = await saveCocoDraftEdit({ data: { cardId: company.id, touch: coco.touch, subject, body } });
      if (!saved.ok) {
        toast.error(saveEditError(saved.error));
        return;
      }
      for (const warning of saved.warnings ?? []) toast(warning);
      const next = await getCocoCard({ data: { cardId: company.id } });
      if (next) {
        onCoco(company.id, next);
        stampSubject = next.subject;
        stampBody = next.body;
        setSubject(next.subject);
        setBody(next.body);
      }
    }
    const result = await previewDeskOutreach({ data: { cardId: company.id } });
    if (!result.ok) {
      setLetterPreview(null);
      toast.error(result.reason === "unauthorized" ? "Unauthorized" : "Could not preview this letter.");
      return;
    }
    setLetterPreview({
      to: result.to,
      from: result.from,
      subject: result.subject,
      html: result.html,
      text: result.text,
      contentHash: result.contentHash,
      stamp: `${stampSubject}\n${stampBody}`,
      sendRefusal: result.sendRefusal,
      sendRules: result.sendRules,
    });
  }

  async function sendLetter() {
    if (!letterPreview) return;
    setSending(true);
    try {
      const issued = await issueChrisGmailCsrf();
      if (!issued.ok) {
        setClickedRefusal(issued.error === "unauthorized" ? "Unauthorized" : "csrf");
        return;
      }
      const result = await sendDeskOutreach({
        data: { cardId: company.id, contentHash: letterPreview.contentHash, csrfToken: issued.token },
      });
      if (!result.ok) {
        setClickedRefusal(result.notice || result.reason);
        if (result.reason === "reconnect") setGmail({ state: "not-connected", label: "Not connected" });
        return;
      }
      setJustSent({ at: result.sentAt || new Date().toISOString(), id: result.id });
      setLetterPreview(null);
      setClickedRefusal("");
      await refreshCoco();
    } catch {
      setClickedRefusal("unavailable");
    } finally {
      setSending(false);
    }
  }

  const previewFresh = letterPreview != null && letterPreview.stamp === `${subject}\n${body}`;
  const googleReason =
    gmail == null
      ? ""
      : gmail.state === "not-configured"
        ? "Not configured"
        : gmail.state === "connected"
          ? ""
          : gmail.state === "unknown"
            ? GMAIL_UNKNOWN_CARD // W7a: same words as the status panel, not "Reconnect Google".
            : "Reconnect Google";
  const gateReason = previewFresh && letterPreview ? letterPreview.sendRefusal : "";
  const shownReason = googleReason || gateReason || clickedRefusal;
  const shownRules = previewFresh && letterPreview && !googleReason && gateReason ? letterPreview.sendRules : [];
  const sendEnabled = Boolean(previewFresh && gmail?.state === "connected" && !gateReason && !clickedRefusal && !sending);

  const since = company.lastTouch ? daysBetween(today, company.lastTouch) : null;
  const notes = researchNotes(company);
  const size = sizeDisplay(company.sizeBand);

  return (
    <div className="grid gap-6 border-b border-line bg-paper p-4 md:px-6">
      <div className="grid gap-2" data-desk-strip="">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip kind={chip.kind} label={chip.label} size="md" />
          {chip.detail ? <p className="text-sm text-coal">{chip.detail}</p> : null}
        </div>
        <p className="text-xs text-shale">Source · {originLabel(cardSource(company))}</p>
        {coco.stage === "draft-ready" ? <p className="text-xs text-shale">Draft ready</p> : null}
        {company.cocoDraft && company.cocoDraft !== "checked" ? (
          <p className="text-xs text-shale">Waiting on Coco. {company.cocoDraft === "pending" ? "Pending" : "Drafted"}</p>
        ) : null}
        {coco.blocked.map((reason) => (
          <p key={reason} className="text-xs font-semibold text-coal">
            Cannot send yet. {reason}
          </p>
        ))}
        {rowLines}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <h3 className={deskLabelClass}>Company</h3>
          <p className="mt-2 text-sm text-coal">
            {company.org} · {company.place?.trim() || company.city} · {company.industry} ·{" "}
            {/* B1-13 / W8: a sentence line prints the words, not a bare dash. */}
            <span className={`font-normal ${size.empty ? "text-muted" : ""}`}>{size.empty ? SIZE_UNKNOWN_LABEL : size.value}</span>
          </p>
          <p className="mt-1 text-sm text-shale">{company.domain}</p>
          {company.sourceUrl ? (
            <a className={`mt-2 inline-block text-sm ${deskLinkClass}`} href={company.sourceUrl}>
              Company source
            </a>
          ) : (
            <p className="mt-2 text-sm text-shale">No company source URL.</p>
          )}
          <h3 className={`mt-4 ${deskLabelClass}`}>Status</h3>
          <p className="mt-1 text-sm text-coal">
            {company.status}
            {hasAccess(company) ? "" : " · access incomplete"}
          </p>
          <h3 className={`mt-4 ${deskLabelClass}`}>Review</h3>
          <p className="mt-1 text-sm text-coal">
            {company.review ?? "unreviewed"}
            {company.archivedOn ? ` · archived ${company.archivedOn}` : ""}
            {company.skipReason ? ` · ${company.skipReason}` : ""}
            {company.pipeline ? ` · ${company.pipeline}` : ""}
          </p>
          <h3 className={`mt-4 ${deskLabelClass}`}>Why this card</h3>
          <p className="mt-1 text-sm text-coal">
            {isContactReady(company) ? "Contact-ready." : company.buyerName.trim() ? "Named contact, not contact-ready." : "No contact yet. Kept off the contact-ready list."}
          </p>
          {company.buyerJudgment ? <p className="mt-1 text-sm text-shale">{company.buyerJudgment.reason}</p> : null}
          {company.fitRating ? <p className="mt-1 text-sm text-shale">Fit {company.fitRating.band}. {company.fitRating.reason}</p> : null}
          {company.hunterBreak ? (
            <p className="mt-1 text-sm text-shale">
              Score {company.hunterBreak.total}. Profile {company.hunterBreak.profile}, access {company.hunterBreak.access}, timing {company.hunterBreak.timing}, travel {company.hunterBreak.travel}.
            </p>
          ) : null}
          {company.lineage?.query ? <p className="mt-1 text-sm text-shale">Source {company.lineage.query}.</p> : null}
          {company.why ? <p className="mt-1 text-sm text-shale">{company.why}</p> : null}
        </div>
        <div>
          <h3 className={deskLabelClass}>Named contact</h3>
          {company.buyerName ? (
            <p className="mt-2 text-sm text-coal">
              {company.buyerName}
              {company.buyerTitle ? `, ${company.buyerTitle}` : ""}
            </p>
          ) : (
            <p className="mt-2 text-sm text-shale">No named contact yet.</p>
          )}
          {company.email ? <p className="mt-1 text-sm text-coal">{company.email}</p> : null}
          {company.contactSource === "Apollo" ? (
            <p className="mt-2 text-sm text-coal">
              CASL basis: Apollo. {company.casl?.statement || "Under Apollo's terms its data comes from public sources."}
              {company.casl?.pulledOn || company.contactRetrievedOn
                ? ` Pulled ${company.casl?.pulledOn || company.contactRetrievedOn}.`
                : ""}
            </p>
          ) : company.emailSource ? (
            <a className={`mt-2 inline-block text-sm ${deskLinkClass}`} href={company.emailSource}>
              Page where this contact was published
            </a>
          ) : (
            <p className="mt-2 text-sm text-shale">No published page for this contact.</p>
          )}
          {company.contactSource === "Public page" ? <p className="mt-2 text-sm text-coal">Source: Public page</p> : null}
          {company.contactSource === "Apollo" && company.apolloEmailStatus ? (
            <p className="mt-1 text-sm text-shale">Email status: {company.apolloEmailStatus}</p>
          ) : null}
          {company.contactRetrievedOn ? (
            <p className="mt-1 text-sm text-shale">Retrieved {company.contactRetrievedOn}</p>
          ) : null}
          {company.apolloUpdatedOn ? (
            <p className="mt-1 text-sm text-shale">Apollo last updated {company.apolloUpdatedOn}</p>
          ) : null}
          {company.cardFlags && company.cardFlags.length > 0 ? (
            <p className="mt-2 text-sm text-coal">Flags: {company.cardFlags.join(", ")}</p>
          ) : null}
        </div>
      </div>

      <div>
        <h3 className={deskLabelClass}>Why they fit</h3>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-coal">{company.why}</p>
        {company.whySources && company.whySources.length > 0 ? (
          <ul className="mt-3 space-y-1">
            {company.whySources.map((source) => (
              <li key={source.url}>
                <a className={`text-sm ${deskLinkClass}`} href={source.url}>
                  {source.label}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
        {notes.length > 0 ? (
          <div className="mt-3">
            <h3 className={deskLabelClass}>Research notes</h3>
            <ul className="mt-2 space-y-1">
              {notes.map((line) => (
                <li key={line} className="text-sm text-coal">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div>
        <h3 className={deskLabelClass}>Score</h3>
        <p className="mt-2 text-sm text-coal">
          Fit {score.fit} / 60. City {score.geo}, size {score.size}, industry {score.industry}.
        </p>
        <p className="mt-1 text-sm text-coal">
          Access {score.access} / 25. Named person {score.named}, published email {score.publishedEmail}, source {score.source}.
        </p>
        <p className="mt-1 text-sm text-coal">Timing {score.timing} / 15.</p>
        {company.signals && company.signals.length > 0 ? (
          <ul className="mt-3 space-y-2">
            {company.signals.map((signal) => (
              <li key={signal.id} className="text-sm text-shale">
                {signal.kind} · {signal.date} · {signalContribution(signal, today)} points
                {signal.note ? ` · ${signal.note}` : ""}{" "}
                <a className={deskLinkClass} href={signal.sourceUrl}>
                  Source
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-shale">
            No dated signals on this card yet.
            {company.timingNote ? ` ${company.timingNote}` : ""}
          </p>
        )}
        <p className="mt-2 text-sm text-shale">
          {since == null
            ? "No last touch."
            : `Last touch ${company.lastTouch}. ${since} day${since === 1 ? "" : "s"} ago.`}
        </p>
      </div>

      <form
        className="grid gap-3 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void onMutate(company.id, () =>
            useDesk.getState().setCompanyAccess(company.id, { buyerName, buyerTitle, email, emailSource, sourceUrl }),
          );
        }}
      >
        <div>
          <label className={deskLabelClass} htmlFor={`${company.id}-name`}>Name</label>
          <input className={deskFieldClass} id={`${company.id}-name`} value={buyerName} onChange={(event) => setBuyerName(event.target.value)} />
        </div>
        <div>
          <label className={deskLabelClass} htmlFor={`${company.id}-title`}>Title</label>
          <input className={deskFieldClass} id={`${company.id}-title`} value={buyerTitle} onChange={(event) => setBuyerTitle(event.target.value)} />
        </div>
        <div>
          <label className={deskLabelClass} htmlFor={`${company.id}-email`}>Published email</label>
          <input className={deskFieldClass} id={`${company.id}-email`} value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div>
          <label className={deskLabelClass} htmlFor={`${company.id}-email-source`}>Page where the email was published</label>
          <input className={deskFieldClass} id={`${company.id}-email-source`} value={emailSource} onChange={(event) => setEmailSource(event.target.value)} />
        </div>
        <div className="md:col-span-2">
          <label className={deskLabelClass} htmlFor={`${company.id}-source`}>Company source URL</label>
          <input className={deskFieldClass} id={`${company.id}-source`} value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} />
        </div>
        <div>
          <Button type="submit" variant="desk" level="secondary">
            Save contact
          </Button>
        </div>
      </form>

      <p className="text-sm text-shale">Preview the letter, then use Send now.</p>
      <LeadCardActions
        cardId={company.id}
        coco={coco}
        subject={subject}
        body={body}
        onSubject={changeSubject}
        onBody={changeBody}
        onApproveDraft={() => {
          void redraftFlaggedDraft({ data: { cardId: company.id } }).then(async (result) => {
            if (!result.ok && result.error === "blocked") {
              toast.error(result.reasons?.join(" ") || "This card cannot be queued.");
              return;
            }
            if (!result.ok) {
              toast.error("Could not ask Coco to redraft.");
              return;
            }
            await refreshCoco();
            toast("Asked Coco to redraft. Nothing was sent.");
          });
        }}
        onSkip={(reason) => {
          void (async () => {
            await onMutate(company.id, () => {
              useDesk.setState({
                companies: useDesk.getState().companies.map((row) =>
                  row.id === company.id ? { ...row, review: "skipped", skipReason: reason, reviewedOn: today } : row,
                ),
              });
              return null;
            });
            try {
              await addDoNotContact({
                data: { domain: company.domain, email: company.email, reason: "skipped", today },
              });
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not save do-not-contact");
            }
            toast("Marked as not a fit. Nothing was sent.");
          })();
        }}
        onSaveCopy={() => {
          if (!coco.touch) return;
          void saveCocoDraftEdit({ data: { cardId: company.id, touch: coco.touch, subject, body } }).then(async (result) => {
            if (!result.ok && result.error === "internal-text") {
              toast.error("The draft has internal notes or an unfilled slot.");
              return;
            }
            if (!result.ok && result.error === "tess-and-i") {
              toast.error('The draft says "Tess and I".');
              return;
            }
            if (!result.ok && result.error === "greeting-name") {
              toast.error("The greeting name is initials, one or two letters, or all capitals.");
              return;
            }
            if (!result.ok) {
              toast.error("Could not save the edit.");
              return;
            }
            for (const warning of result.warnings ?? []) toast(warning);
            toast("Saved. This lead stays on the list. Nothing was sent.");
            await refreshCoco();
          });
        }}
        onStage={(mark) => {
          void (async () => {
            await onMutate(company.id, () => {
              useDesk.setState({
                companies: useDesk.getState().companies.map((row) =>
                  row.id === company.id ? { ...row, pipeline: mark, pipelineOn: today } : row,
                ),
              });
              return null;
            });
            const label = mark === "replied" ? "Replied" : mark === "booked" ? "Booked" : mark === "won" ? "Won" : "Lost";
            toast(`Marked as ${label}. Nothing was sent.`);
            if (mark !== "lost") return;
            try {
              await addDoNotContact({
                data: { domain: company.domain, email: company.email, reason: "lost", today },
              });
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not save do-not-contact");
            }
          })();
        }}
        onStop={(scope) => {
          void addDoNotContact({
            data: {
              domain: company.domain,
              email: scope === "person" ? company.email : "",
              reason: scope === "person" ? "dont-contact" : "unsubscribe",
              today,
            },
          }).then(
            () => {
              onStopped(scope);
              toast(scope === "person" ? "This person will not be contacted." : "This company will not be contacted.");
            },
            (error: unknown) => toast.error(error instanceof Error ? error.message : "Could not save do-not-contact"),
          );
        }}
        onWithdraw={() => {
          void withdrawWording({ data: { cardId: company.id } }).then(async (result) => {
            if (!result.ok) {
              toast.error("Could not withdraw the wording approval.");
              return;
            }
            toast("Send approval taken back. Nothing was sent.");
            await refreshCoco();
          });
        }}
        draftWait={draftPanel ?? undefined}
        preview={previewFresh ? letterPreview : null}
        sendEnabled={sendEnabled}
        consent={consentDesk(company)}
        sendReason={shownReason}
        sendRules={shownRules}
        onPreview={() => void previewLetter()}
        onSend={() => void sendLetter()}
        sentAt={justSent?.at ?? ""}
        gmailMessageId={justSent?.id ?? ""}
      />

      {threads.length > 0 ? (
        <div>
          <h3 className={deskLabelClass}>Thread</h3>
          <ul className="mt-2 grid gap-2">
            {threads.map((thread) => (
              <li key={thread.id} className="flex flex-wrap items-center gap-2 text-sm text-shale">
                <StatusChip kind="neutral" label={threadLabel(thread.dir)} />
                <span className="text-coal">{thread.subject}</span>
                {deskDay(thread.at) ? <span className="tabular-nums">· {deskDay(thread.at)}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
