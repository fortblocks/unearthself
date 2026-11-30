import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Section } from "@/components/desk/Section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDesk } from "@/lib/desk-store";
import { deskCocoCues, leadOnDefaultView, leadWaitingOnCoco } from "@/lib/coco-draft";
import {
  cocoAwaitingDraft,
  draftPanelKind,
  COCO_DRAFT_POLL_MS,
  companiesOnDesk,
  leadOnDesk,
  draftPollDecision,
  emptyCoco,
  LeadCardActions,
} from "@/lib/lead-card-view";
import type { CocoJoin } from "@/lib/hunter-outreach";
import {
  clampMorningCount,
  DESK_STORAGE_KEY,
  morningCompanies,
  readLocalCompanies,
  type MorningBatch,
} from "@/lib/leads-book";
import {
  archiveUnreviewedLeads,
  downloadArchiveBackup,
  getLeadsBook,
  importLeadsCompanies,
  removeNoDraftLeads,
  restoreArchivedLeads,
  saveLeadsCompany,
  setLeadsMorningCount,
} from "@/lib/leads-api";
import type { RemoveNoDraftResult } from "@/lib/lead-remove";
import { leadIsArchived, type ArchiveBackup, type ArchiveResult } from "@/lib/lead-archive";
import { addDoNotContact, approveAndQueueForCoco, approveWording, getCocoCard, saveCocoDraftEdit, withdrawWording } from "@/lib/leads-hunter-api";
import { cardSource } from "@/lib/leads-hunter";
import { isContactReady } from "@/lib/hunter-cap";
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

const fieldClass =
  "h-11 w-full rounded-sm border border-line bg-paper px-3 text-sm text-coal outline-none focus:border-ember focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ember";

export const Route = createFileRoute("/admin/leads")({
  loader: () => getLeadsBook(),
  component: LeadsPage,
  pendingComponent: () => (
    <Section kicker="Leads">
      <div className="border border-line bg-paper p-8 text-center text-sm text-muted">Loading leads.</div>
    </Section>
  ),
  errorComponent: ({ error, reset }) => (
    <Section kicker="Leads">
      <div className="border border-line bg-paper p-8 text-center">
        <p className="text-sm text-coal">{error instanceof Error ? error.message : "Could not load leads."}</p>
        <Button onClick={() => reset()} className="mt-4">
          Try again
        </Button>
      </div>
    </Section>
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
  const [showWaiting, setShowWaiting] = useState(false);
  const [removeResult, setRemoveResult] = useState<RemoveNoDraftResult | null>(null);
  const [removing, setRemoving] = useState(false);
  const [archiveResult, setArchiveResult] = useState<ArchiveResult | null>(null);
  const [backupKey, setBackupKey] = useState("");
  const [archiving, setArchiving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [openId, setOpenId] = useState("");
  const [cocoById, setCocoById] = useState<Record<string, CocoJoin>>(loaded.coco ?? {});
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
      listed.filter((company) => {
        if (leadIsArchived(company)) return showArchived;
        const cues = deskCocoCues(cocoById[company.id]);
        if (leadOnDefaultView(company, cues)) return true;
        return showWaiting;
      }),
    [listed, showArchived, showWaiting, cocoById],
  );

  const waitingCount = useMemo(
    () => listed.filter((company) => leadWaitingOnCoco(company, deskCocoCues(cocoById[company.id]))).length,
    [listed, cocoById],
  );

  const archivedCount = useMemo(() => listed.filter((company) => leadIsArchived(company)).length, [listed]);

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
    const count = clampMorningCount(Number(value));
    setMorningCount(count);
    if (storage === "redis") {
      try {
        const book = await setLeadsMorningCount({ data: { morningCount: count } });
        setMorning(book.morning);
        setMorningCount(book.morningCount);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not save the morning count");
      }
      return;
    }
    localStorage.setItem(MORNING_LOCAL_KEY, String(count));
  }

  function saveBackupFile(backup: ArchiveBackup, key: string) {
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${key}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function archiveBacklog() {
    if (storage !== "redis") {
      toast.error("Redis is not connected. The archive stays on the server.");
      return;
    }
    if (!window.confirm("Archive unreviewed cards filed before today, and stamp cards that are already expired with no archive date? Approved cards, anything queued or sent, and cards still waiting on Coco, stay as they are.")) return;
    setArchiving(true);
    try {
      const result = await archiveUnreviewedLeads();
      setArchiveResult(result);
      setBackupKey(result.backupKey);
      saveBackupFile(result.backup, result.backupKey);
      const book = await getLeadsBook();
      if (book.storage === "redis" && book.book) {
        setRows(book.book.companies);
        useDesk.setState({ companies: book.book.companies });
        setCocoById(book.coco);
      }
      toast.success(
        `Newly archived from unreviewed: ${result.fromUnreviewed}. Already expired, now stamped: ${result.stampedExpired}. Total ${result.archived}.`,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not archive");
    } finally {
      setArchiving(false);
    }
  }

  async function restoreBackup() {
    const key = backupKey.trim();
    if (!key) {
      toast.error("Paste a backup key first.");
      return;
    }
    if (storage !== "redis") {
      toast.error("Redis is not connected. Restore stays on the server.");
      return;
    }
    if (!window.confirm("Restore cards from this backup? Nothing is deleted.")) return;
    setRestoring(true);
    try {
      const result = await restoreArchivedLeads({ data: { backupKey: key } });
      const book = await getLeadsBook();
      if (book.storage === "redis" && book.book) {
        setRows(book.book.companies);
        useDesk.setState({ companies: book.book.companies });
        setCocoById(book.coco);
      }
      toast.success(`Restored ${result.restored} from ${result.backupKey}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not restore");
    } finally {
      setRestoring(false);
    }
  }

  async function removeNoDraft() {
    if (storage !== "redis") {
      toast.error("Redis is not connected. Removal stays on the server.");
      return;
    }
    if (
      !window.confirm(
        "Permanently remove every card that has no completed Coco draft, including cards filed today? This permanently deletes them from the leads book. Archived cards, and anything sent or approved, stay. This cannot be undone.",
      )
    ) {
      return;
    }
    setRemoving(true);
    try {
      const result = await removeNoDraftLeads();
      setRemoveResult(result);
      const book = await getLeadsBook();
      if (book.storage === "redis" && book.book) {
        setRows(book.book.companies);
        useDesk.setState({ companies: book.book.companies });
        setCocoById(book.coco);
      }
      const names = result.companies.length ? ` ${result.companies.join(", ")}.` : "";
      toast.success(`Permanently removed ${result.removed}.${names}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove cards");
    } finally {
      setRemoving(false);
    }
  }

  async function downloadBackup() {
    const key = (archiveResult?.backupKey || backupKey).trim();
    if (!key) return;
    try {
      const backup = archiveResult?.backupKey === key ? archiveResult.backup : await downloadArchiveBackup({ data: { backupKey: key } });
      saveBackupFile(backup, key);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not download the backup");
    }
  }

  return (
    <div className="grid gap-10">
      <Section kicker="Leads">
        <div className="grid gap-3 border border-line bg-paper p-4 md:grid-cols-2 xl:grid-cols-5">
          <div>
            <Label htmlFor="lead-search">Search</Label>
            <Input id="lead-search" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
          <div>
            <Label htmlFor="lead-city">City</Label>
            <select id="lead-city" className={fieldClass} value={city} onChange={(event) => setCity(event.target.value as LeadCity | "all")}>
              {CITIES.map((item) => (
                <option key={item} value={item}>
                  {item === "all" ? "All cities" : item}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="lead-industry">Industry</Label>
            <select
              id="lead-industry"
              className={fieldClass}
              value={industry}
              onChange={(event) => setIndustry(event.target.value as Industry | "all")}
            >
              {INDUSTRIES.map((item) => (
                <option key={item} value={item}>
                  {item === "all" ? "All industries" : item}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="lead-band">Score band</Label>
            <select id="lead-band" className={fieldClass} value={band} onChange={(event) => setBand(event.target.value as ScoreBand | "all")}>
              {BANDS.map((item) => (
                <option key={item} value={item}>
                  {item === "all" ? "All bands" : bandLabel(item)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="lead-source">Source</Label>
            <select
              id="lead-source"
              className={fieldClass}
              value={origin}
              onChange={(event) => setOrigin(event.target.value as (typeof ORIGINS)[number])}
            >
              {ORIGINS.map((item) => (
                <option key={item} value={item}>
                  {originLabel(item)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-coal" htmlFor="lead-archived">
          <input
            id="lead-archived"
            type="checkbox"
            checked={showArchived}
            onChange={(event) => setShowArchived(event.target.checked)}
          />
          Archived{archivedCount > 0 ? ` (${archivedCount})` : ""}
        </label>
        <p className="mt-3 text-sm text-coal">Waiting on Coco: {waitingCount}</p>
        <label className="mt-1 flex items-center gap-2 text-sm text-coal" htmlFor="lead-waiting-coco">
          <input
            id="lead-waiting-coco"
            type="checkbox"
            checked={showWaiting}
            onChange={(event) => setShowWaiting(event.target.checked)}
          />
          Show cards waiting on Coco
        </label>
        <p className="mt-3 text-sm text-coal">
          Real data only. Every row here was filed by Hunter or added by hand.
        </p>
        {storage === "browser" ? (
          <p className="mt-3 text-sm text-shale">Redis is not connected. Changes stay in this browser.</p>
        ) : null}
        <p className="mt-3 text-sm text-coal">
          Coco wake failures: {loaded.wakeFailures}.{" "}
          {loaded.webhookReady ? "The draft webhook settings are present." : "Coco's draft webhook is not configured."}
        </p>
        {needsResearch.length > 0 ? (
          <p className="mt-3 text-sm text-coal">Needs research: {needsResearch.map((company) => company.org).join(", ")}.</p>
        ) : null}
        <div className="mt-4 grid gap-3 border border-line bg-paper p-4">
          <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">Archive</p>
          <p className="text-sm text-coal">
            Archive all unreviewed cards filed before today. Cards already expired with no archive date are stamped too, whatever their filed date. Approved cards, anything already queued or sent, and cards still waiting on Coco, stay as they are. Nothing is deleted.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={archiving || storage !== "redis"} onClick={() => void archiveBacklog()}>
              {archiving ? "Archiving" : "Archive all unreviewed cards filed before today"}
            </Button>
            <Button type="button" variant="outline" disabled={!archiveResult && !backupKey.trim()} onClick={() => void downloadBackup()}>
              Download backup
            </Button>
          </div>
          {archiveResult ? (
            <p className="text-sm text-coal">
              Newly archived from unreviewed: {archiveResult.fromUnreviewed}. Already expired, now stamped: {archiveResult.stampedExpired}. Total {archiveResult.archived}. In scope before {archiveResult.before}, after {archiveResult.after}. Backup {archiveResult.backupKey}.
            </p>
          ) : null}
          <div>
            <Label htmlFor="lead-backup-key">Restore from backup</Label>
            <Input
              id="lead-backup-key"
              value={backupKey}
              onChange={(event) => setBackupKey(event.target.value)}
              placeholder="unearth:leads:archive-backup:"
            />
          </div>
          <div>
            <Button type="button" variant="outline" disabled={restoring || storage !== "redis"} onClick={() => void restoreBackup()}>
              {restoring ? "Restoring" : "Restore from backup"}
            </Button>
          </div>
        </div>
        <div className="mt-4 grid gap-3 border border-line bg-paper p-4">
          <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">No Coco draft</p>
          <p className="text-sm text-coal">
            Permanently remove every card that has no completed Coco draft, including cards filed today. Archived cards, and anything sent or approved, stay. Nothing is backed up. Do-not-contact and the outreach records stay as they are.
          </p>
          <div>
            <Button type="button" variant="outline" disabled={removing || storage !== "redis"} onClick={() => void removeNoDraft()}>
              {removing ? "Removing" : "Permanently remove cards with no Coco draft"}
            </Button>
          </div>
          {removeResult ? (
            <p className="text-sm text-coal">
              Permanently removed {removeResult.removed}
              {removeResult.companies.length ? `: ${removeResult.companies.join(", ")}` : ""}.
            </p>
          ) : null}
        </div>
      </Section>

      <Section
        kicker="This morning"
        action={
          <label className="flex items-center gap-2 whitespace-nowrap text-xs tracking-widest text-[#7A5B2B] uppercase">
            How many
            <select className={`${fieldClass} w-20`} value={morningCount} onChange={(event) => void changeCount(event.target.value)} aria-label="How many each morning">
              {Array.from({ length: 11 }, (_, index) => 10 + index).map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
        }
      >
        {rows == null ? (
          <p className="border-y border-line py-4 text-sm text-muted">Loading this morning.</p>
        ) : morningRows.length === 0 ? (
          <p className="border-y border-line py-4 text-sm text-shale">No new leads for this morning.</p>
        ) : (
          <CompanyList
            rows={morningRows}
            openId={openId}
            threads={threads}
            today={today}
            cocoById={cocoById}
            onCoco={(id, card) => setCocoById((current) => ({ ...current, [id]: card }))}
            onToggle={setOpenId}
            onMutate={mutate}
          />
        )}
      </Section>

      <Section kicker="All companies">
        {rows == null ? (
          <p className="border-y border-line py-4 text-sm text-muted">Loading companies.</p>
        ) : rows.length === 0 ? (
          <p className="border-y border-line py-4 text-sm text-shale">No companies filed yet.</p>
        ) : filtered.length === 0 ? (
          <p className="border-y border-line py-4 text-sm text-shale">
            {!showArchived && archivedCount > 0 && listed.length === archivedCount
              ? "Archived cards are hidden. Turn on Archived to see them."
              : waitingCount > 0 && !showWaiting
                ? "Cards waiting on Coco are hidden. Turn on Show cards waiting on Coco to see them."
                : "No companies match."}
          </p>
        ) : (
          <CompanyList
            rows={filtered}
            openId={openId}
            threads={threads}
            today={today}
            cocoById={cocoById}
            onCoco={(id, card) => setCocoById((current) => ({ ...current, [id]: card }))}
            onToggle={setOpenId}
            onMutate={mutate}
          />
        )}
      </Section>
    </div>
  );
}

function SortHeader({
  label,
  column,
  sort,
  onSort,
  className,
  align = "left",
}: {
  label: string;
  column: LeadSortKey;
  sort: { key: LeadSortKey; dir: "asc" | "desc" };
  onSort: (column: LeadSortKey) => void;
  className: string;
  align?: "left" | "right";
}) {
  const active = sort.key === column;
  return (
    <span className={className}>
      <button
        type="button"
        className={`inline-flex items-center gap-1 bg-transparent p-0 text-xs tracking-widest uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ember ${align === "right" ? "w-full justify-end" : ""} ${active ? "text-coal" : "text-[#7A5B2B]"}`}
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
        onClick={() => onSort(column)}
      >
        {label}
        {active ? <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
      </button>
    </span>
  );
}

function CompanyList({
  rows,
  openId,
  threads,
  today,
  cocoById,
  onCoco,
  onToggle,
  onMutate,
}: {
  rows: Array<{ company: Company; score: ReturnType<typeof scoreCompany> }>;
  openId: string;
  threads: Array<{ id: string; companyId?: string; dir: string; subject: string; at: string }>;
  today: string;
  cocoById: Record<string, CocoJoin>;
  onCoco: (id: string, card: CocoJoin) => void;
  onToggle: (id: string) => void;
  onMutate: (id: string, act: () => string | null) => Promise<string | null>;
}) {
  const [sort, setSort] = useState(DEFAULT_LEAD_SORT);
  const ordered = useMemo(() => {
    const sorted = sortLeadRows(rows, sort);
    return {
      ready: sorted.filter(({ company }) => isContactReady(company)),
      research: sorted.filter(({ company }) => !isContactReady(company)),
    };
  }, [rows, sort]);
  return (
    <ul className="divide-y divide-line border-y border-line">
      <li className="flex items-center gap-4 py-2 text-xs tracking-widest uppercase">
        <span className="size-2.5 shrink-0" />
        <SortHeader label="Company" column="company" sort={sort} onSort={(column) => setSort((current) => nextLeadSort(current, column))} className="min-w-0 flex-1" />
        <SortHeader label="Place" column="place" sort={sort} onSort={(column) => setSort((current) => nextLeadSort(current, column))} className="hidden w-28 shrink-0 sm:block" />
        <SortHeader label="Size" column="size" sort={sort} onSort={(column) => setSort((current) => nextLeadSort(current, column))} className="hidden w-24 shrink-0 sm:block" />
        <SortHeader label="Score" column="score" sort={sort} onSort={(column) => setSort((current) => nextLeadSort(current, column))} className="w-14 shrink-0" align="right" />
      </li>
      {ordered.ready.length > 0 ? (
        <li className="py-2 text-xs tracking-widest text-[#7A5B2B] uppercase">Contact-ready</li>
      ) : null}
      {ordered.ready.map((row) => (
        <CompanyRow key={row.company.id} row={row} openId={openId} threads={threads} today={today} cocoById={cocoById} onCoco={onCoco} onToggle={onToggle} onMutate={onMutate} />
      ))}
      {ordered.research.length > 0 ? (
        <li className="py-2 text-xs tracking-widest text-[#7A5B2B] uppercase">Research cards, no contact yet</li>
      ) : null}
      {ordered.research.map((row) => (
        <CompanyRow key={row.company.id} row={row} openId={openId} threads={threads} today={today} cocoById={cocoById} onCoco={onCoco} onToggle={onToggle} onMutate={onMutate} />
      ))}
    </ul>
  );
}

function CompanyRow({
  row,
  openId,
  threads,
  today,
  cocoById,
  onCoco,
  onToggle,
  onMutate,
}: {
  row: { company: Company; score: ReturnType<typeof scoreCompany> };
  openId: string;
  threads: Array<{ id: string; companyId?: string; dir: string; subject: string; at: string }>;
  today: string;
  cocoById: Record<string, CocoJoin>;
  onCoco: (id: string, card: CocoJoin) => void;
  onToggle: (id: string) => void;
  onMutate: (id: string, act: () => string | null) => Promise<string | null>;
}) {
  const { company, score } = row;
  const open = openId === company.id;
  const sendable = leadOnDesk(company, cocoById[company.id]?.blocked ?? []);
  const rank = deskScoreRank({ company, score });
  const place = company.place?.trim() || company.city;
  return (
    <li>
      <button
        type="button"
        className="flex w-full items-center gap-4 py-3 text-left"
        aria-expanded={open}
        onClick={() => onToggle(open ? "" : company.id)}
      >
        <span
          className={`size-2.5 shrink-0 rounded-full ${sendable ? "bg-ember" : "bg-line"}`}
          aria-label={sendable ? "Ready" : "Not ready"}
        />
        <span className="min-w-0 flex-1 font-semibold">
          {company.org}
          <span className="ml-2 text-xs font-normal tracking-widest text-[#7A5B2B] uppercase">
            {originLabel(cardSource(company))}
          </span>
          {cocoById[company.id]?.stage === "draft-flagged" ? (
            <span className="mt-1 block text-xs font-semibold normal-case tracking-normal text-coal">
              Draft flagged. {cocoById[company.id]?.draftFlag}
            </span>
          ) : null}
          {cocoById[company.id]?.stage === "draft-ready" ? (
            <span className="mt-1 block text-xs font-normal normal-case tracking-normal text-shale">Draft ready</span>
          ) : null}
          {company.cocoDraft && company.cocoDraft !== "checked" ? (
            <span className="mt-1 block text-xs font-normal normal-case tracking-normal text-shale">
              Waiting on Coco. {company.cocoDraft === "pending" ? "Pending" : "Drafted"}
            </span>
          ) : null}
          {(cocoById[company.id]?.blocked ?? []).map((reason) => (
            <span key={reason} className="mt-1 block text-xs font-semibold normal-case tracking-normal text-coal">
              Cannot send yet. {reason}
            </span>
          ))}
        </span>
        <span className="hidden w-28 shrink-0 text-sm text-shale sm:block">{place}</span>
        <span className="hidden w-24 shrink-0 text-sm text-shale sm:block">
          {company.sizeBand === "unknown" ? "not stated" : company.sizeBand}
        </span>
        <span className="w-14 shrink-0 text-right text-sm tabular-nums">{rank.value}</span>
      </button>
      {open ? (
        <CompanyPanel
          company={company}
          coco={cocoById[company.id] ?? emptyCoco({ canApproveDraft: company.review !== "skipped" })}
          score={score}
          today={today}
          threads={threads.filter((thread) => thread.companyId === company.id)}
          onCoco={onCoco}
          onMutate={onMutate}
        />
      ) : null}
    </li>
  );
}

function CompanyPanel({
  company,
  coco,
  score,
  today,
  threads,
  onCoco,
  onMutate,
}: {
  company: Company;
  coco: CocoJoin;
  score: ReturnType<typeof scoreCompany>;
  today: string;
  threads: Array<{ id: string; dir: string; subject: string; at: string }>;
  onCoco: (id: string, card: CocoJoin) => void;
  onMutate: (id: string, act: () => string | null) => Promise<string | null>;
}) {
  const [subject, setSubject] = useState(coco.subject);
  const [body, setBody] = useState(coco.body);
  const [buyerName, setBuyerName] = useState(company.buyerName);
  const [buyerTitle, setBuyerTitle] = useState(company.buyerTitle);
  const [email, setEmail] = useState(company.email);
  const [emailSource, setEmailSource] = useState(company.emailSource);
  const [sourceUrl, setSourceUrl] = useState(company.sourceUrl);
  const [draftLate, setDraftLate] = useState(false);
  const onCocoRef = useRef(onCoco);
  onCocoRef.current = onCoco;
  const awaitingDraft = cocoAwaitingDraft(coco);
  const draftPanel = draftPanelKind(coco, draftLate);

  useEffect(() => {
    setSubject(coco.subject);
    setBody(coco.body);
  }, [coco.subject, coco.body, coco.stage]);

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

  async function markApproved() {
    await onMutate(company.id, () => {
      useDesk.setState({
        companies: useDesk.getState().companies.map((row) =>
          row.id === company.id ? { ...row, review: "approved", reviewedOn: today } : row,
        ),
      });
      return null;
    });
  }

  const since = company.lastTouch ? daysBetween(today, company.lastTouch) : null;

  return (
    <div className="mb-4 grid gap-6 border border-line bg-paper p-4">
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">Company</p>
          <p className="mt-2 text-sm text-coal">
            {company.org} · {company.place?.trim() || company.city} · {company.industry} ·{" "}
            {company.sizeBand === "unknown" ? "size not stated" : company.sizeBand}
          </p>
          <p className="mt-1 text-sm text-shale">{company.domain}</p>
          {company.sourceUrl ? (
            <a className="mt-2 inline-block text-sm font-semibold text-ember hover:underline" href={company.sourceUrl}>
              Company source
            </a>
          ) : (
            <p className="mt-2 text-sm text-shale">No company source URL.</p>
          )}
          <p className="mt-3 text-xs tracking-widest text-[#7A5B2B] uppercase">Status</p>
          <p className="mt-1 text-sm text-coal">
            {company.status}
            {hasAccess(company) ? "" : " · access incomplete"}
          </p>
          <p className="mt-3 text-xs tracking-widest text-[#7A5B2B] uppercase">Review</p>
          <p className="mt-1 text-sm text-coal">
            {company.review ?? "unreviewed"}
            {company.archivedOn ? ` · archived ${company.archivedOn}` : ""}
            {company.skipReason ? ` · ${company.skipReason}` : ""}
            {company.pipeline ? ` · ${company.pipeline}` : ""}
          </p>
          <p className="mt-3 text-xs tracking-widest text-[#7A5B2B] uppercase">Why this card</p>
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
          <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">Named contact</p>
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
            <a className="mt-2 inline-block text-sm font-semibold text-ember hover:underline" href={company.emailSource}>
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
        <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">Why they fit</p>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-coal">{company.why}</p>
        {company.whySources && company.whySources.length > 0 ? (
          <ul className="mt-3 space-y-1">
            {company.whySources.map((source) => (
              <li key={source.url}>
                <a className="text-sm font-semibold text-ember hover:underline" href={source.url}>
                  {source.label}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div>
        <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">Score</p>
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
                <a className="font-semibold text-ember hover:underline" href={signal.sourceUrl}>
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
          <Label className="!text-[#7A5B2B]" htmlFor={`${company.id}-name`}>Name</Label>
          <Input id={`${company.id}-name`} value={buyerName} onChange={(event) => setBuyerName(event.target.value)} />
        </div>
        <div>
          <Label className="!text-[#7A5B2B]" htmlFor={`${company.id}-title`}>Title</Label>
          <Input id={`${company.id}-title`} value={buyerTitle} onChange={(event) => setBuyerTitle(event.target.value)} />
        </div>
        <div>
          <Label className="!text-[#7A5B2B]" htmlFor={`${company.id}-email`}>Published email</Label>
          <Input id={`${company.id}-email`} value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div>
          <Label className="!text-[#7A5B2B]" htmlFor={`${company.id}-email-source`}>Page where the email was published</Label>
          <Input id={`${company.id}-email-source`} value={emailSource} onChange={(event) => setEmailSource(event.target.value)} />
        </div>
        <div className="md:col-span-2">
          <Label className="!text-[#7A5B2B]" htmlFor={`${company.id}-source`}>Company source URL</Label>
          <Input id={`${company.id}-source`} value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} />
        </div>
        <div>
          <Button type="submit" variant="outline">
            Save contact
          </Button>
        </div>
      </form>

      <LeadCardActions
        cardId={company.id}
        coco={coco}
        subject={subject}
        body={body}
        onSubject={setSubject}
        onBody={setBody}
        onApproveDraft={() => {
          void approveAndQueueForCoco({ data: { cardId: company.id, rewrite: coco.stage === "draft-flagged" } }).then(async (result) => {
            if (!result.ok && result.error === "blocked") {
              toast.error(result.reasons?.join(" ") || "This card cannot be queued.");
              return;
            }
            if (!result.ok && result.error === "draft-flagged") {
              toast.error("This draft is flagged. It is not ready.");
              await refreshCoco();
              return;
            }
            if (!result.ok && result.error === "queue") {
              await markApproved();
              toast.error("Could not queue, try again.");
              return;
            }
            if (!result.ok) {
              toast.error("Could not queue, try again.");
              return;
            }
            await markApproved();
            await refreshCoco();
            toast(coco.stage === "draft-flagged" ? "Asked Coco to rewrite. Nothing was sent." : "Asked Coco to draft. Nothing was sent.");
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
        onApproveWording={() => {
          void (async () => {
            if (company.review !== "approved") {
              const queued = await approveAndQueueForCoco({ data: { cardId: company.id } });
              if (!queued.ok && queued.error === "draft-flagged") {
                toast.error("This draft is flagged. It is not ready.");
                await refreshCoco();
                return;
              }
              if (!queued.ok) {
                toast.error(queued.reasons?.join(" ") || "Could not approve this lead.");
                return;
              }
              await markApproved();
            }
            const result = await approveWording({ data: { cardId: company.id, subject, body } });
            if (!result.ok && result.error === "unsubscribe") {
              toast.error("Approve to send needs the unsubscribe link in the email.");
              return;
            }
            if (!result.ok && result.error === "humanizer") {
              toast.error(result.reasons?.join(" ") || "The humanizer check failed. There is no override.");
              return;
            }
            if (!result.ok && result.error === "greeting-name") {
              toast.error("The greeting name is initials, one or two letters, or all capitals.");
              return;
            }
            if (!result.ok && result.error === "internal-text") {
              toast.error("The draft has internal notes or an unfilled slot.");
              return;
            }
            if (!result.ok && result.error === "tess-and-i") {
              toast.error('The draft says "Tess and I".');
              return;
            }
            if (!result.ok && (result.error === "em-dash" || result.error === "price")) {
              toast.error(result.error === "em-dash" ? "The draft has an em dash." : "The draft has a price.");
              return;
            }
            if (!result.ok && result.error === "send-approved") {
              toast.error("This letter is already approved to send. Take it back before approving again.");
              return;
            }
            if (!result.ok) {
              toast.error("Could not approve this letter to send.");
              return;
            }
            toast("Approved to send from chris@badlandsbootcamp.com. The email has not been sent. Send it in Coco's chat.");
            await refreshCoco();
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
            () => toast(scope === "person" ? "This person will not be contacted." : "This company will not be contacted."),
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
      />

      {threads.length > 0 ? (
        <div>
          <p className="text-xs tracking-widest text-[#7A5B2B] uppercase">Thread</p>
          <ul className="mt-2 space-y-2">
            {threads.map((thread) => (
              <li key={thread.id} className="text-sm text-shale">
                {thread.dir} · {thread.subject}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
