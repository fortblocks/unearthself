import { createElement, useState, type FormEvent, type ReactNode } from "react";
import { formatConsentPulledDate } from "./lead-consent.ts";
import { resolveLeadConsentConflict } from "./leads-api.ts";
import {
  CONSENT_FACT_LABELS,
  CONSENT_REASON_MAX,
  consentFacts,
  findingForConflict,
  openConflicts,
  readConsentConflicts,
  sendBlockedByConflict,
  type ConflictFacts,
  type ConsentConflict,
  type ConsentResolution,
} from "./consent-conflict.ts";
import type { Company, ConsentPendingReview } from "./lead-score.ts";

/** Heading on a US state conflict Hunter opened. Archer's heading stays "Archer finding". */
export const HUNTER_CONFLICT_HEADING = "Apollo company data (Hunter, bot)";
/** Heading on a Canadian email-source conflict Hunter opened. */
export const HUNTER_PERSON_CONFLICT_HEADING = "Apollo data (Hunter, bot)";
/** Column heading in a US state conflict's comparison. */
export const HUNTER_CONFLICT_COLUMN = "Apollo company data";
/** Column heading in a Canadian email-source conflict's comparison. */
export const HUNTER_PERSON_CONFLICT_COLUMN = "Apollo data";
/** The blocked-send sentence for a US state conflict Hunter opened. */
export const HUNTER_CONFLICT_INTRO =
  "Sending is blocked because the human record and the Apollo company data disagree. Compare the rows, choose a resolution, and enter a reason.";
/** The blocked-send sentence for a Canadian email-source conflict Hunter opened. */
export const HUNTER_PERSON_CONFLICT_INTRO =
  "Sending is blocked because the human record and the Apollo data disagree. Compare the rows, choose a resolution, and enter a reason.";
/** Shown when a US state conflict's pending row is missing. */
export const HUNTER_CONFLICT_MISSING = "The Apollo company data is not on this card.";
/** Shown when a Canadian email-source conflict's pending row is missing. */
export const HUNTER_PERSON_CONFLICT_MISSING = "The Apollo data is not on this card.";
/** Who recorded a Hunter conflict. */
export const HUNTER_CONFLICT_RECORDED_BY = "Hunter (bot)";
/** Label for the Apollo org id and pull date. */
export const HUNTER_CONFLICT_SOURCE = "Apollo source";

type ResolvedBook = { companies: Company[] };

const resolveDisabledClass =
  "inline-flex h-11 cursor-not-allowed items-center justify-center whitespace-nowrap rounded-xs border border-line bg-fossil px-3 text-sm font-semibold text-muted";
const resolveEnabledClass =
  "inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xs border border-ember bg-ember px-3 text-sm font-semibold text-coal";
const fieldClass = "min-h-16 w-full border border-shale bg-paper p-2 text-sm text-coal";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Second Sunday in March, or the first Sunday in November, as a UTC instant. */
function edmontonSunday(year: number, month: number, which: number, utcHour: number) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const date = 1 + ((7 - first.getUTCDay()) % 7) + (which - 1) * 7;
  return Date.UTC(year, month - 1, date, utcHour, 0, 0);
}

/** Alberta is MDT (UTC-6) from the second Sunday in March until the first Sunday in November. */
function edmontonDst(utcMs: number) {
  const year = new Date(utcMs).getUTCFullYear();
  const start = edmontonSunday(year, 3, 2, 9);
  const end = edmontonSunday(year, 11, 1, 8);
  return utcMs >= start && utcMs < end;
}

/** Desk dates in Edmonton. A calendar date is not shifted. A timestamp becomes local time. */
export function deskDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return `${MONTHS[(month ?? 1) - 1]} ${day}, ${year}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const dst = edmontonDst(date.getTime());
  const shifted = new Date(date.getTime() + (dst ? -6 : -7) * 60 * 60 * 1000);
  const hour24 = shifted.getUTCHours();
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour = hour24 % 12 || 12;
  const minute = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${MONTHS[shifted.getUTCMonth()]} ${shifted.getUTCDate()}, ${shifted.getUTCFullYear()}, ${hour}:${minute} ${suffix} ${dst ? "MDT" : "MST"}`;
}

function recordedBy(writer: string | undefined) {
  if (!writer) return "";
  if (writer === "archer") return "Archer (research bot)";
  return writer;
}

function factText(facts: ConflictFacts, key: keyof ConflictFacts) {
  const value = facts[key];
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value;
}

function plainResolveError(error: string) {
  if (error === "Unauthorized") return "Sign in again to resolve this conflict.";
  if (error === "A reason is required.") return "Enter a reason to resolve this conflict.";
  if (error === "Reason is too long.") return "Shorten the reason and try again.";
  if (error === "Unknown resolution.") return "Choose a resolution.";
  if (error === "Only staff can resolve a consent conflict.") return "Only staff can resolve this conflict.";
  if (error === "Already resolved.") return "This conflict is already resolved.";
  if (error === "Record a new staff check before this resolution.") return "Record a new staff check before this resolution.";
  if (error === "Unknown conflict.") return "This conflict is no longer on the card. Reload the desk.";
  return "The conflict was not saved. Try again.";
}

function hunterConflict(conflict: ConsentConflict) {
  return conflict.findingId.startsWith("hunter:");
}

/** A Canadian email-source conflict. Its source is an Apollo person record, not the company. */
function hunterEmailConflict(conflict: ConsentConflict, company: Company) {
  return (
    conflict.fields.includes("emailSource") ||
    conflict.finding?.country === "Canada" ||
    company.consent?.country === "Canada"
  );
}

function hunterHeading(conflict: ConsentConflict, company: Company) {
  if (!hunterConflict(conflict)) return "Archer finding";
  return hunterEmailConflict(conflict, company) ? HUNTER_PERSON_CONFLICT_HEADING : HUNTER_CONFLICT_HEADING;
}

function hunterColumn(conflict: ConsentConflict, company: Company) {
  return hunterEmailConflict(conflict, company) ? HUNTER_PERSON_CONFLICT_COLUMN : HUNTER_CONFLICT_COLUMN;
}

function hunterIntro(conflict: ConsentConflict, company: Company) {
  return hunterEmailConflict(conflict, company) ? HUNTER_PERSON_CONFLICT_INTRO : HUNTER_CONFLICT_INTRO;
}

function hunterMissing(conflict: ConsentConflict, company: Company) {
  return hunterEmailConflict(conflict, company) ? HUNTER_PERSON_CONFLICT_MISSING : HUNTER_CONFLICT_MISSING;
}

function apolloSource(finding: ConsentPendingReview) {
  return [finding.apolloId?.trim() ?? "", formatConsentPulledDate(finding.pulledOn ?? "")].filter(Boolean).join(", ");
}

function FindingRows({ conflict, company }: { conflict: ConsentConflict; company: Company }) {
  const finding = findingForConflict(company.consentPendingReview, conflict);
  if (!finding) {
    const missing = hunterConflict(conflict) ? hunterMissing(conflict, company) : "The Archer finding is not on this card.";
    return createElement("p", { className: "text-sm text-coal" }, missing);
  }
  const rows: Array<[string, string]> = hunterConflict(conflict)
    ? [
        ...(apolloSource(finding) ? [[HUNTER_CONFLICT_SOURCE, apolloSource(finding)] as [string, string]] : []),
        ["Recorded by", HUNTER_CONFLICT_RECORDED_BY],
        ["Recorded", deskDate(finding.recordedAt)],
      ]
    : [
        ["Source URL", finding.sourceUrl],
        ["Quote", finding.quote],
        ["Date checked", deskDate(finding.checkedOn)],
        ["Recorded by", recordedBy(finding.writer)],
        ["Recorded", deskDate(finding.recordedAt)],
      ];
  return createElement(
    "div",
    { "data-conflict-finding": conflict.id, className: "grid gap-1" },
    ...rows.map(([label, value]) =>
      createElement(
        "p",
        { key: label, className: "text-sm text-coal" },
        createElement("span", { className: "font-semibold" }, `${label}. `),
        value,
      ),
    ),
  );
}

/** Shown instead of a Yes/No opt-out row when the human record is the do-not-contact list. */
export const OPT_OUT_DNC_LINE = "Opt-out on file (DNC). Archer's finding does not check opt-out.";

/** Shown when a skipped card has an open consent conflict. */
export const SKIPPED_CONFLICT_TAIL = "Resolve the consent conflict on each card, then send again.";
/** Shown when the only skipped card in that sentence is legacy or unstamped. */
export const SKIPPED_LEGACY_ONE = "Sending skipped: this card needs a staff consent re-check.";
/** Shown when several skipped cards in that sentence are legacy or unstamped. */
export const SKIPPED_LEGACY_MANY = "Sending skipped: these cards need a staff consent re-check.";

/**
 * The skip line above the list.
 * Conflict cards keep the resolve sentence. Legacy-only cards get the re-check sentence.
 * One conflict card is singular. One legacy card says "this card".
 */
export function skippedConsentCardsLine(cards: readonly { name: string; legacy: boolean }[]): string {
  const conflicts = cards.filter((card) => !card.legacy).map((card) => card.name);
  const legacy = cards.filter((card) => card.legacy).map((card) => card.name);
  const lines: string[] = [];
  if (conflicts.length > 0) {
    const noun = conflicts.length === 1 ? "card" : "cards";
    lines.push(`${conflicts.length} ${noun} skipped: ${conflicts.join(", ")}. ${SKIPPED_CONFLICT_TAIL}`);
  }
  if (legacy.length > 0) {
    const lead = legacy.length === 1 ? SKIPPED_LEGACY_ONE : SKIPPED_LEGACY_MANY;
    lines.push(`${lead} ${legacy.join(", ")}.`);
  }
  return lines.join(" ");
}

function comparisonTable(company: Company, conflict: ConsentConflict) {
  const human = conflict.human ?? consentFacts(company.consent, false);
  const finding = conflict.finding;
  const keys = (Object.keys(CONSENT_FACT_LABELS) as (keyof ConflictFacts)[]).filter((key) =>
    conflict.fields.includes(key),
  );
  return createElement(
    "table",
    { className: "w-full border-collapse text-sm text-coal" },
    createElement(
      "thead",
      null,
      createElement(
        "tr",
        null,
        createElement("th", { className: "border border-shale px-2 py-1 text-left" }, "Field"),
        createElement("th", { className: "border border-shale px-2 py-1 text-left" }, "Human record"),
        createElement(
          "th",
          { className: "border border-shale px-2 py-1 text-left" },
          hunterConflict(conflict) ? hunterColumn(conflict, company) : "Archer finding",
        ),
      ),
    ),
    createElement(
      "tbody",
      null,
      ...keys.map((key) => {
        const dncOptOut = key === "optOut" && human.optOut === true;
        return createElement(
          "tr",
          { key, className: "bg-ember/10", "data-conflict-differs": key },
          createElement("th", { className: "border border-shale px-2 py-1 text-left font-semibold" }, CONSENT_FACT_LABELS[key]),
          ...(dncOptOut
            ? [
                createElement(
                  "td",
                  {
                    colSpan: 2,
                    className: "border border-shale px-2 py-1",
                    "data-conflict-opt-out": "dnc",
                  },
                  OPT_OUT_DNC_LINE,
                ),
              ]
            : [
                createElement("td", { className: "border border-shale px-2 py-1" }, factText(human, key)),
                createElement(
                  "td",
                  { className: "border border-shale px-2 py-1", "data-conflict-finding-value": key },
                  finding ? factText(finding, key) : "Differs",
                ),
              ]),
        );
      }),
    ),
  );
}

function ResolveForm({
  company,
  conflict,
  onResolved,
}: {
  company: Company;
  conflict: ConsentConflict;
  onResolved: (book: ResolvedBook) => void;
}) {
  const [reason, setReason] = useState("");
  const [resolution, setResolution] = useState<ConsentResolution | "">("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const reasonId = `resolve-reason-${conflict.id}`;
  const errorId = `resolve-error-${conflict.id}`;
  const helpId = `resolve-help-${conflict.id}`;
  const ready = reason.trim().length > 0 && resolution !== "";
  return createElement(
    "form",
    {
      className: "grid gap-3",
      "data-conflict-resolve": conflict.id,
      "aria-busy": pending ? "true" : "false",
      onSubmit: (event: FormEvent) => {
        event.preventDefault();
        if (!ready || pending || !resolution) return;
        setPending(true);
        setError("");
        void resolveLeadConsentConflict({
          data: { cardId: company.id, conflictId: conflict.id, resolution, reason },
        })
          .then((result) => {
            setPending(false);
            if (!result.ok) {
              setError(plainResolveError(result.error));
              return;
            }
            document.getElementById(`lead-card-${company.id}`)?.focus();
            onResolved(result.book);
          })
          .catch(() => {
            setPending(false);
            setError("The conflict was not saved. Try again.");
          });
      },
    },
    createElement(
      "fieldset",
      { className: "grid gap-2 border border-shale p-3" },
      createElement("legend", { className: "px-1 text-sm font-semibold text-coal" }, "Resolution"),
      createElement(
        "label",
        { className: "flex items-center gap-2 text-sm text-coal" },
        createElement("input", {
          type: "radio",
          name: `resolution-${conflict.id}`,
          value: "keep human record",
          checked: resolution === "keep human record",
          onChange: () => setResolution("keep human record"),
        }),
        "Keep the human record",
      ),
      createElement(
        "label",
        { className: "flex items-center gap-2 text-sm text-coal" },
        createElement("input", {
          type: "radio",
          name: `resolution-${conflict.id}`,
          value: "new staff check",
          checked: resolution === "new staff check",
          onChange: () => setResolution("new staff check"),
        }),
        "Start a new staff check",
      ),
      createElement(
        "p",
        { className: "text-sm text-coal" },
        "A new staff check keeps both records and asks staff to record consent again.",
      ),
    ),
    createElement(
      "label",
      { className: "grid gap-1 text-sm text-coal", htmlFor: reasonId },
      "Reason",
      createElement("textarea", {
        id: reasonId,
        className: fieldClass,
        required: true,
        "aria-required": "true",
        "aria-invalid": error ? "true" : "false",
        "aria-describedby": error ? `${helpId} ${errorId}` : helpId,
        maxLength: CONSENT_REASON_MAX,
        value: reason,
        onChange: (event: FormEvent<HTMLTextAreaElement>) => setReason(event.currentTarget.value),
      }),
    ),
    createElement(
      "button",
      {
        type: "submit",
        className: ready && !pending ? resolveEnabledClass : resolveDisabledClass,
        disabled: pending || !ready,
        "aria-disabled": pending || !ready ? "true" : "false",
        "aria-describedby": helpId,
      },
      pending ? "Saving…" : "Resolve",
    ),
    createElement("p", { id: helpId, className: "text-sm text-coal" }, "Enter a reason to resolve this conflict."),
    error
      ? createElement("p", { id: errorId, className: "text-sm text-coal", role: "alert" }, error)
      : null,
  );
}

function ConflictCard({
  company,
  conflict,
  onResolved,
}: {
  company: Company;
  conflict: ConsentConflict;
  onResolved: (book: ResolvedBook) => void;
}) {
  const consent = company.consent;
  return createElement(
    "div",
    { className: "grid gap-3", "data-conflict-id": conflict.id },
    comparisonTable(company, conflict),
    createElement(
      "div",
      null,
      createElement("p", { className: "text-xs tracking-widest text-[#7A5B2B] uppercase" }, "Human record"),
      createElement(
        "p",
        { className: "mt-1 text-sm text-coal" },
        consent
          ? `Recorded by ${recordedBy(consent.writer) || "staff"}. ${consent.recordedAt ? deskDate(consent.recordedAt) : ""}`
          : "No consent record.",
      ),
    ),
    createElement(
      "div",
      null,
      createElement(
        "p",
        { className: "text-xs tracking-widest text-[#7A5B2B] uppercase" },
        hunterHeading(conflict, company),
      ),
      createElement(FindingRows, { conflict, company }),
    ),
    createElement(ResolveForm, { company, conflict, onResolved }),
  );
}

/** Both records, and a resolve form per conflict. There is no force-send. */
export function ConsentConflictPanel({
  company,
  onResolved,
}: {
  company: Company;
  onResolved: (book: ResolvedBook) => void;
}) {
  if (!sendBlockedByConflict(company)) return null;
  let conflicts: ConsentConflict[] = [];
  try {
    conflicts = openConflicts(readConsentConflicts(company));
  } catch {
    return createElement(
      "div",
      { className: "grid gap-2 border border-line bg-fossil p-3", "data-consent-conflict": "unreadable" },
      createElement(
        "p",
        { className: "text-sm font-semibold text-coal" },
        `${company.org}: Send blocked: consent conflict`,
      ),
      createElement(
        "p",
        { className: "text-sm text-coal", "data-conflict-unreadable": "true" },
        "The conflict record could not be read. Reload the desk before sending.",
      ),
    );
  }
  if (conflicts.length === 0) return null;
  const intros: string[] = [];
  for (const conflict of conflicts) {
    const line = hunterConflict(conflict)
      ? hunterIntro(conflict, company)
      : "Sending is blocked because the human record and the Archer finding disagree. Compare the rows, choose a resolution, and enter a reason.";
    if (!intros.includes(line)) intros.push(line);
  }
  const blocks: ReactNode[] = [
    createElement(
      "p",
      { className: "text-sm font-semibold text-coal" },
      `${company.org}: Send blocked: consent conflict`,
    ),
    ...intros.map((line, index) => createElement("p", { key: `conflict-intro-${index}`, className: "text-sm text-coal" }, line)),
  ];
  for (const conflict of conflicts) {
    blocks.push(createElement(ConflictCard, { key: conflict.id, company, conflict, onResolved }));
  }
  return createElement(
    "div",
    { className: "grid gap-3 border border-line bg-fossil p-3", "data-consent-conflict": "open" },
    ...blocks,
  );
}
