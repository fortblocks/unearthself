/**
 * Leads desk view rules (CO-10). Pure functions only: chips, groups, counts and copy.
 * Nothing here sends, saves or adds a gate. Every input is a value the desk already loads.
 * Spec: /workspace/clients/unearth-self/design/leads-desk/spec.md (§7–§9) and the FE answers file.
 */

import type { ExpiredBookCounts } from "./expired-book.ts";
import { CONSENT_OUTSIDE_COUNTRY, CONSENT_UNKNOWN_COUNTRY, CONSENT_UNSOLICITED } from "./lead-consent.ts";
import { GMAIL_UNKNOWN_DETAIL, type DeskGmailStatus } from "./desk-gmail-status.ts";

// ---------------------------------------------------------------- numbers and dates (§9)

const COUNT = new Intl.NumberFormat("en-CA");

/** 1031 → "1,031". 0 stays "0". */
export function formatCount(n: number) {
  return COUNT.format(Number.isFinite(n) ? n : 0);
}

/** "a, b and c" (§9). */
export function joinList(items: readonly string[]) {
  return new Intl.ListFormat("en-CA", { type: "conjunction" }).format(items);
}

const DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Edmonton", day: "numeric", month: "short" });

/** "3 Dec" in Edmonton, or "" for a missing date. */
export function deskDay(iso: string) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "";
  return DAY.format(date);
}

// ---------------------------------------------------------------- row chip and groups (§7.4, §7.5)

export type DeskGroupKind = "ready" | "consent" | "blocked" | "waiting" | "research" | "sent";

export const DESK_GROUP_ORDER: readonly DeskGroupKind[] = ["ready", "consent", "blocked", "waiting", "research", "sent"];

export const DESK_GROUP_LABEL: Record<DeskGroupKind, string> = {
  ready: "Ready to send",
  consent: "Needs consent",
  blocked: "Blocked",
  waiting: "Waiting on Coco",
  research: "Research, no contact yet",
  sent: "Sent",
};

/** Research and Sent start collapsed (§7.5). */
export const DESK_GROUP_DEFAULT_OPEN: Record<DeskGroupKind, boolean> = {
  ready: true,
  consent: true,
  blocked: true,
  waiting: true,
  research: false,
  sent: false,
};

export const DESK_GROUPS_STORAGE_KEY = "unearthself-leads-groups";

/** A group renders this many rows until "Show all" (LD-12). */
export const DESK_GROUP_PAGE = 50;

export type RowChipInput = {
  /** leadConfirmedSent, or the touch is already sent. */
  sent: boolean;
  sentAt?: string;
  draftFlag?: string;
  blocked: readonly string[];
  /** The last Send All result for this card, if any. */
  bulkResult?: { result: string; reason: string } | null;
  cocoDraft?: string | null;
  contactReady: boolean;
  /** consentSendRefusal(company). */
  consentRefusal: string;
  /** A subject and body are on the card. */
  hasLetter: boolean;
  /** The touch Send All would send; null when this touch is already sent. */
  touch: number | null;
};

export type RowChip = { kind: DeskGroupKind; label: string; detail: string };

function isConsentReason(reason: string) {
  return reason.startsWith("Missing:") || reason === CONSENT_UNKNOWN_COUNTRY || reason === CONSENT_OUTSIDE_COUNTRY || reason === CONSENT_UNSOLICITED;
}

/** lead-consent.ts field words → the spec's desk labels (§7.6, drawer). Display only (B1-10). */
const DESK_FIELD_LABEL: Record<string, string> = {
  "no unsolicited statement": "no-unsolicited-email check",
};

/** The fields named in a "Missing: a, b, c" refusal, in the spec's desk wording. */
export function consentMissingFields(reason: string) {
  if (!reason.startsWith("Missing:")) return [];
  return reason
    .slice("Missing:".length)
    .split(",")
    .map((field) => DESK_FIELD_LABEL[field.trim()] ?? field.trim())
    .filter(Boolean);
}

/** "Missing: a, b, c" → "Missing a, b and c." (§8.3). */
export function consentMissingCopy(reason: string) {
  const fields = consentMissingFields(reason);
  if (!fields.length) return "";
  return `Missing ${joinList(fields)}.`;
}

/**
 * Which chip a row gets. First match wins (§7.4). Revoked (rule 2) is pending CO-8 and not in this build.
 * Rules 7 and 9 together make the Ready to send group exactly the cards Send All can select.
 */
export function deskRowChip(input: RowChipInput): RowChip {
  if (input.sent) {
    const day = deskDay(input.sentAt ?? "");
    return { kind: "sent", label: day ? `Sent · ${day}` : "Sent", detail: "Already sent for this touch." };
  }
  if (input.draftFlag) return { kind: "blocked", label: "Draft flagged", detail: input.draftFlag };
  if (input.blocked.length > 0) return { kind: "blocked", label: "Blocked", detail: input.blocked[0] ?? "" };
  if (input.bulkResult && input.bulkResult.result !== "sent" && input.bulkResult.reason && !isConsentReason(input.bulkResult.reason)) {
    return { kind: "blocked", label: "Blocked", detail: rowRefusalCopy(input.bulkResult.reason) };
  }
  if (input.cocoDraft === "pending" || input.cocoDraft === "drafted") {
    return { kind: "waiting", label: "Waiting on Coco", detail: "Coco is drafting or checking this letter." };
  }
  if (!input.contactReady) return { kind: "research", label: "Research", detail: "No named contact with a published email yet." };
  if (input.consentRefusal) {
    if (input.consentRefusal.startsWith("Missing:")) {
      return { kind: "consent", label: "Needs consent", detail: consentMissingCopy(input.consentRefusal) };
    }
    return { kind: "blocked", label: "Can't send", detail: rowRefusalCopy(input.consentRefusal) };
  }
  if (!input.hasLetter) return { kind: "waiting", label: "Waiting on Coco", detail: "No letter on this card yet." };
  if (input.touch == null) return { kind: "sent", label: "Sent", detail: "Already sent for this touch." };
  if (input.cocoDraft !== "checked") return { kind: "waiting", label: "Waiting on Coco", detail: "Coco hasn't checked this letter yet." };
  return { kind: "ready", label: "Ready to send", detail: "Consent complete, letter checked." };
}

/**
 * Collapsed repeats (§7.5): a detail sentence shared by three or more rows in one group gets one repeat line.
 * Returns the repeats, biggest first, and the set of ids they cover.
 */
export function collapsedRepeats(rows: ReadonlyArray<{ id: string; detail: string }>, min = 3) {
  const byDetail = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.detail) continue;
    const ids = byDetail.get(row.detail) ?? [];
    ids.push(row.id);
    byDetail.set(row.detail, ids);
  }
  const repeats = [...byDetail.entries()]
    .filter(([, ids]) => ids.length >= min)
    .map(([detail, ids]) => ({ detail, ids }))
    .sort((a, b) => b.ids.length - a.ids.length);
  return { repeats, covered: new Set(repeats.flatMap((repeat) => repeat.ids)) };
}

const NO_REPEATS = new Set<DeskGroupKind>(["ready", "sent"]);

/** An open row stays in the group it was opened in until it closes (W2), so its panel never remounts. */
export type DeskPin = { id: string; kind: DeskGroupKind } | null;

export type DeskGroupLayout<T extends { id: string }> = {
  kind: DeskGroupKind;
  /** Rows whose live chip is this group: the header count and "Show all {n}". A pinned row counts where its chip is now. */
  rows: T[];
  open: boolean;
  showAll: boolean;
  /** True when the group has more rows than one page, so it has a Show all button (when open). */
  paged: boolean;
  repeats: Array<{ detail: string; ids: string[] }>;
  /** Row id → the repeat detail that covers it. */
  bandOf: Map<string, string>;
  /** Rows to mount, in display order. A closed group mounts only its pinned open row (hidden). */
  mounted: T[];
  /** Rows a person can see: an open group's page (or all), plus the pinned row. Collapsed groups show none. */
  visible: T[];
  /** Displayed here but out of view: in a closed group, or past the first page. */
  inClosed: T[];
  pastPage: T[];
};

/**
 * The grouped list, as data (§7.5, LD-12, W2). Repeat bands sit directly above the rows they cover, banded rows
 * first in sort order, then the rest. The pinned open row stays displayed in the group it was opened in and is
 * always mounted, but it is counted in the group its chip is in now (QA W1), so no count goes stale.
 */
export function deskGroupLayout<T extends { id: string }>(
  rows: readonly T[],
  chipOf: (row: T) => RowChip,
  options: { isOpen: (kind: DeskGroupKind) => boolean; showAll: (kind: DeskGroupKind) => boolean; pin?: DeskPin },
): Array<DeskGroupLayout<T>> {
  const pin = options.pin ?? null;
  const pinned = (row: T) => pin != null && row.id === pin.id;
  const shownIn = new Map<DeskGroupKind, T[]>();
  const countedIn = new Map<DeskGroupKind, T[]>();
  const add = (map: Map<DeskGroupKind, T[]>, kind: DeskGroupKind, row: T) => {
    const list = map.get(kind) ?? [];
    list.push(row);
    map.set(kind, list);
  };
  for (const row of rows) {
    const live = chipOf(row).kind;
    add(countedIn, live, row);
    add(shownIn, pinned(row) && pin ? pin.kind : live, row);
  }
  return DESK_GROUP_ORDER.filter((kind) => shownIn.has(kind) || countedIn.has(kind)).map((kind) => {
    const display = shownIn.get(kind) ?? [];
    const counted = countedIn.get(kind) ?? [];
    // Ready and Sent rows all carry the same fixed sentence, so a repeat line there says nothing (§7.5 is for reasons).
    const { repeats, covered } = NO_REPEATS.has(kind)
      ? { repeats: [], covered: new Set<string>() }
      : collapsedRepeats(display.map((row) => ({ id: row.id, detail: chipOf(row).detail })));
    const bandOf = new Map<string, string>();
    for (const repeat of repeats) for (const id of repeat.ids) bandOf.set(id, repeat.detail);
    const ordered = [
      ...repeats.flatMap((repeat) => display.filter((row) => bandOf.get(row.id) === repeat.detail)),
      ...display.filter((row) => !covered.has(row.id)),
    ];
    const open = options.isOpen(kind);
    const showAll = options.showAll(kind);
    const page = showAll ? ordered : ordered.filter((row, index) => index < DESK_GROUP_PAGE || pinned(row));
    const pageIds = new Set(page.map((row) => row.id));
    return {
      kind,
      rows: counted,
      open,
      showAll,
      paged: ordered.length > DESK_GROUP_PAGE,
      repeats,
      bandOf,
      mounted: open ? page : ordered.filter(pinned),
      visible: open ? page : [],
      inClosed: open ? [] : ordered,
      pastPage: open ? ordered.filter((row) => !pageIds.has(row.id)) : [],
    };
  });
}

/** Ids a person can see, in list order: what Select all picks and what Send All counts (LD-12, QA W3/W10). */
export function visibleIds<T extends { id: string }>(groups: ReadonlyArray<DeskGroupLayout<T>>) {
  return groups.flatMap((group) => group.visible.map((row) => row.id));
}

/**
 * The line under the bulk bar when some sendable letters are out of view (LD-12).
 * Past the first page: the spec's own words, since that group has a Show all button. In a closed group: there is
 * no Show all there, so it points at opening the group (QA W2). Ticked letters out of view are named, since they
 * don't count and won't be sent (QA W3).
 */
export function selectAllScopeLine(input: { shown: number; pastPage: number; inClosed: number; tickedOutOfView?: number }) {
  const parts: string[] = [];
  const word = (n: number) => (n === 1 ? "letter" : "letters");
  if (input.pastPage > 0 || input.inClosed > 0) {
    const reach = [
      input.pastPage > 0 ? "Use Show all to include the rest" : "",
      input.inClosed > 0 ? `${input.pastPage > 0 ? "open" : "Open"} the closed groups to include theirs` : "",
    ].filter(Boolean);
    parts.push(`Select all picks the ${formatCount(input.shown)} ${word(input.shown)} shown. ${reach.join(", and ")}.`);
  }
  const ticked = input.tickedOutOfView ?? 0;
  if (ticked > 0) parts.push(`${formatCount(ticked)} ticked ${word(ticked)} out of view won't be sent.`);
  return parts.join(" ");
}

/**
 * "Showing X of Y companies" (FE-6, B1-15, QA W5/W10). X is the rows in view: open groups, first page or Show all.
 * Y is the cards in the current view (after the Archived / Sent / Waiting chips). The rest is named by cause.
 */
export function showingLine(input: { inView: number; total: number; filtered: number }) {
  const noun = input.total === 1 ? "company" : "companies";
  const parts = [`Showing ${formatCount(input.inView)} of ${formatCount(input.total)} ${noun}`];
  const byFilters = Math.max(0, input.total - input.filtered);
  const byGroups = Math.max(0, input.filtered - input.inView);
  if (byFilters > 0) parts.push(`${formatCount(byFilters)} hidden by filters`);
  if (byGroups > 0) parts.push(`${formatCount(byGroups)} in closed groups or under Show all`);
  return parts.join(" · ");
}

/** The repeat line's words. Consent repeats name the fields once. */
export function repeatLine(count: number, detail: string) {
  const cards = `${formatCount(count)} cards`;
  const fields = detail.startsWith("Missing ") ? detail.slice("Missing ".length).replace(/\.$/, "") : "";
  if (fields) {
    const n = fields.split(/,| and /).map((item) => item.trim()).filter(Boolean).length;
    return { lead: cards, rest: ` are missing the same ${n === 1 ? "field" : `${n} fields`}: ${fields}.` };
  }
  return { lead: cards, rest: ` have the same reason: ${detail}` };
}

/** Scoped open-row keys, so the morning list and the all-companies list never expand each other's duplicate. */
export function listOpenKey(scope: "morning" | "all", id: string) {
  return `${scope}:${id}`;
}

/** Hide the Size column when every visible row is unknown (§7.4). */
export function sizeColumnVisible(rows: ReadonlyArray<{ sizeBand?: string | null }>) {
  return rows.some((row) => Boolean(row.sizeBand) && row.sizeBand !== "unknown");
}

/** Empty size: a muted em dash in the Size column (read as "Unknown"); the words "Size unknown" in a sentence line. */
export const SIZE_UNKNOWN_LABEL = "Size unknown";
/** The Size column cell's screen-reader word under the "Size" header (B1-13). */
export const SIZE_UNKNOWN_CELL = "Unknown";

export function sizeDisplay(sizeBand?: string | null): { value: string; empty: boolean } {
  if (sizeBand && sizeBand !== "unknown") return { value: sizeBand, empty: false };
  return { value: "—", empty: true };
}

/** "City, region" when the place has them; otherwise the country, then the desk city (B26). */
export function placeLabel(company: { place?: string | null; city?: string | null }) {
  const parts = (company.place ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length >= 2) return `${parts[0]}, ${parts[1]}`;
  if (parts.length === 1) return parts[0] ?? "";
  return company.city ?? "";
}

const REGION_ABBR: Record<string, string> = {
  alberta: "AB", "british columbia": "BC", manitoba: "MB", "new brunswick": "NB", "newfoundland and labrador": "NL",
  "nova scotia": "NS", ontario: "ON", "prince edward island": "PE", quebec: "QC", "québec": "QC", saskatchewan: "SK",
  "northwest territories": "NT", nunavut: "NU", yukon: "YT",
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT",
  delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE",
  nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC",
  "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA",
  washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};

/** Phone place line (B1-04, wireframes): "Calgary, AB". Unknown regions keep their own name. */
export function placeShort(company: { place?: string | null; city?: string | null }) {
  const full = placeLabel(company);
  const [city, region] = full.split(", ");
  if (!region) return full;
  return `${city}, ${REGION_ABBR[region.trim().toLowerCase()] ?? region}`;
}

// ---------------------------------------------------------------- tiles (§7.3)

/** The Expired tile caption: repeats dropped, two lines at most. */
export function expiredCaption(counts: ExpiredBookCounts) {
  const parts = [counts.archived === counts.expired ? "All archived in book" : `${formatCount(counts.archived)} archived in book`];
  let last = counts.expired;
  if (counts.last30Days !== counts.expired) {
    parts.push(`${formatCount(counts.last30Days)} in last 30 days`);
    last = counts.last30Days;
  }
  if (counts.last14Days !== last) parts.push(`${formatCount(counts.last14Days)} in last 14 days`);
  const line1 = parts.join(" · ");
  const line2 = `Canada ${formatCount(counts.region.ca)} · US ${formatCount(counts.region.us)} · Other ${formatCount(counts.region.other)}`;
  return { line1, line2, full: `${line1}. ${line2}.` };
}

// ---------------------------------------------------------------- refusal copy (§8.3)

const NETWORK = new Set(["unavailable", "timeout", "failed", "unknown", "log-write", "unknown-card", "csrf"]);

const ROW_COPY: Record<string, string> = {
  [CONSENT_UNKNOWN_COUNTRY]: "The card's country is unknown.",
  [CONSENT_OUTSIDE_COUNTRY]: "This card is outside Canada and the United States.",
  [CONSENT_UNSOLICITED]: "The page asks for no unsolicited email.",
  humanizer: "The letter fails the house-voice check.",
  "coco-draft": "Coco hasn't checked this letter yet.",
  "do-not-contact": "This person or company is on do-not-contact.",
  touch: "Three emails already sent to this contact. No more touches.",
  qualifying: "This card no longer qualifies.",
  unsubscribe: "The unsubscribe link is missing.",
  "sender-identification": "The sending account doesn't match.",
  "sender-account": "The sending account doesn't match.",
  "content-hash": "The letter changed after preview.",
  cap: "Today's send limit is reached.",
  halt: "Sending is paused.",
  mode: "Sending is off for this desk.",
  "test-only": "Sending is off for this desk.",
  idempotency: "Already sent.",
  "already-sent": "Already sent.",
  reconnect: "Google isn't connected.",
  "Reconnect Google": "Google isn't connected.",
  unauthorized: "Your session ended. Sign in again.",
};

export const REFUSAL_ROW_FALLBACK = "Can't send this card yet. Open it to see why.";

/**
 * A row's plain line for a refusal code (§8.3). Free text, including the string "Unauthorized", falls back;
 * only the typed 401 code reads as a session end. The send panel's own copy waits for PR-B.
 */
export function rowRefusalCopy(reason: string): string {
  const code = reason.trim();
  if (code.startsWith("Missing:")) return consentMissingCopy(code);
  if (NETWORK.has(code)) return "Couldn't send. Nothing went out.";
  return ROW_COPY[code] ?? REFUSAL_ROW_FALLBACK;
}

// ---------------------------------------------------------------- desk status (§7.2)

export type StatusItem = {
  key: string;
  kind: "ok" | "warn" | "bad" | "neutral";
  label: string;
  detail: string;
  action: { label: string; href?: string; refresh?: boolean } | null;
};

/**
 * The Google item. The chip is short and comes from the state alone (B1-06); the server's label goes, verbatim and
 * unparsed (Back-end note b), into the muted detail on one line. Nothing here says or implies that sending is live.
 */
const CONNECT_GOOGLE = { label: "Connect Google", href: "/api/oauth/google/start" };

/** The Google chip: short copy; the full server label, unparsed, is the detail (B1-06). */
export function googleStatusItem(status: DeskGmailStatus | null): StatusItem | null {
  if (!status) return null;
  if (status.state === "connected") return { key: "google", kind: "ok", label: "Google connected", detail: status.label, action: null };
  if (status.state === "not-configured") return { key: "google", kind: "neutral", label: "Google not configured", detail: "", action: null };
  if (status.state === "unknown") {
    return { key: "google", kind: "warn", label: "Google status unknown", detail: GMAIL_UNKNOWN_DETAIL, action: { label: "Refresh", refresh: true } };
  }
  return { key: "google", kind: "warn", label: "Google not connected", detail: "", action: { label: "Connect Google", href: CONNECT_GOOGLE.href } };
}

export function deskStatusItems(input: {
  google: DeskGmailStatus | null;
  webhookReady: boolean;
  wakeFailures: number;
  storage: "redis" | "browser" | null;
}): StatusItem[] {
  const items: StatusItem[] = [];
  const google = googleStatusItem(input.google);
  if (google) items.push(google);
  items.push(
    input.webhookReady
      ? { key: "webhook", kind: "ok", label: "Coco webhook ready", detail: "", action: null }
      : { key: "webhook", kind: "bad", label: "Coco webhook not set up", detail: "Ask Rex to set it up.", action: null },
  );
  items.push(
    input.wakeFailures > 0
      ? { key: "wake", kind: "bad", label: `${formatCount(input.wakeFailures)} wake failure${input.wakeFailures === 1 ? "" : "s"}`, detail: "Tell Rex.", action: null }
      : { key: "wake", kind: "ok", label: "0 wake failures", detail: "", action: null },
  );
  if (input.storage === "redis") items.push({ key: "storage", kind: "ok", label: "Shared book", detail: "", action: null });
  if (input.storage === "browser") {
    items.push({
      key: "storage",
      kind: "warn",
      label: "Browser only",
      detail: "Changes stay in this browser. Ask Engineering Lead to reconnect Redis.",
      action: null,
    });
  }
  return items;
}

const SEVERITY = { ok: 0, neutral: 1, warn: 2, bad: 3 } as const;

/** "All systems normal", or "{n} issue(s)" in the worst tone (§7.2). */
export function statusSummary(items: readonly StatusItem[]): { kind: "ok" | "warn" | "bad"; label: string } {
  const issues = items.filter((item) => item.kind !== "ok");
  if (!issues.length) return { kind: "ok", label: "All systems normal" };
  const worst = issues.reduce((top, item) => (SEVERITY[item.kind] > SEVERITY[top] ? item.kind : top), "neutral" as StatusItem["kind"]);
  return { kind: worst === "bad" ? "bad" : "warn", label: `${issues.length} issue${issues.length === 1 ? "" : "s"}` };
}

// ---------------------------------------------------------------- filters (§7.9)

export function filtersActive(input: {
  query: string;
  city: string;
  industry: string;
  band: string;
  origin: string;
  showArchived?: boolean;
  showSent?: boolean;
  showWaiting?: boolean;
}) {
  return Boolean(
    input.query.trim() ||
      input.city !== "all" ||
      input.industry !== "all" ||
      input.band !== "all" ||
      input.origin !== "all" ||
      input.showArchived ||
      input.showSent ||
      input.showWaiting,
  );
}

/** A toggle chip's label: the count only when it is above 0 (§7.9). */
export function toggleChipLabel(label: string, count: number | null) {
  if (count == null) return `${label} …`;
  return count > 0 ? `${label} ${formatCount(count)}` : label;
}
