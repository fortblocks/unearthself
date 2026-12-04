/**
 * Leads desk view rules (CO-10). Pure functions only: chips, counts, copy, the footer split and the Send now guard.
 * Nothing here sends, saves or adds a gate. Every input is a value the desk already loads.
 * Spec: /workspace/clients/unearth-self/design/leads-desk/spec.md (§7–§9) and the FE answers file.
 */

import type { ExpiredBookCounts } from "./expired-book.ts";
import { CONSENT_OUTSIDE_COUNTRY, CONSENT_UNKNOWN_COUNTRY, CONSENT_UNSOLICITED } from "./lead-consent.ts";
import type { StatusChipKind } from "./desk-chip.ts";
import { GMAIL_UNKNOWN_DETAIL, type DeskGmailStatus } from "./desk-gmail-status.ts";

// ---------------------------------------------------------------- numbers and dates (§9)

const COUNT = new Intl.NumberFormat("en-CA");

/** 1031 → "1,031". 0 stays "0". */
export function formatCount(n: number) {
  return COUNT.format(Number.isFinite(n) ? n : 0);
}

/** The list header when filters hide rows (FE-6). */
export function showingLine(shown: number, total: number) {
  return `Showing ${formatCount(shown)} of ${formatCount(total)}`;
}

/** "a, b and c" (§9). */
export function joinList(items: readonly string[]) {
  return new Intl.ListFormat("en-CA", { type: "conjunction" }).format(items);
}

function edmontonParts(iso: string) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return null;
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Edmonton", day: "numeric", month: "short" }).format(date);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Edmonton",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
  }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const period = pick("dayPeriod").replace(/\./g, "").toLowerCase();
  const time = `${pick("hour")}:${pick("minute")} ${period}`.trim();
  return { day, time, zone: pick("timeZoneName") };
}

/** "3 Dec" in Edmonton, or "" for a missing date. */
export function deskDay(iso: string) {
  return edmontonParts(iso)?.day ?? "";
}

/** "3 Dec, 5:42 pm MST" (§9 sent receipts). */
export function sentReceipt(iso: string) {
  const parts = edmontonParts(iso);
  if (!parts) return "";
  return `${parts.day}, ${parts.time} ${parts.zone}`.trim();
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
    return { kind: "blocked", label: "Blocked", detail: refusalCopy(input.bulkResult.reason, "row").copy };
  }
  if (input.cocoDraft === "pending" || input.cocoDraft === "drafted") {
    return { kind: "waiting", label: "Waiting on Coco", detail: "Coco is drafting or checking this letter." };
  }
  if (!input.contactReady) return { kind: "research", label: "Research", detail: "No named contact with a published email yet." };
  if (input.consentRefusal) {
    if (input.consentRefusal.startsWith("Missing:")) {
      return { kind: "consent", label: "Needs consent", detail: consentMissingCopy(input.consentRefusal) };
    }
    return { kind: "blocked", label: "Can't send", detail: refusalCopy(input.consentRefusal, "row").copy };
  }
  if (!input.hasLetter) return { kind: "waiting", label: "Waiting on Coco", detail: "No letter on this card yet." };
  if (input.touch == null) return { kind: "sent", label: "Sent", detail: "Already sent for this touch." };
  if (input.cocoDraft !== "checked") return { kind: "waiting", label: "Waiting on Coco", detail: "Coco hasn't checked this letter yet." };
  return { kind: "ready", label: "Ready to send", detail: "Consent complete, letter checked." };
}

/** Groups in display order, empty groups dropped (§7.5). */
export function groupRows<T>(rows: readonly T[], chipOf: (row: T) => RowChip) {
  const groups = new Map<DeskGroupKind, T[]>();
  for (const row of rows) {
    const kind = chipOf(row).kind;
    const list = groups.get(kind) ?? [];
    list.push(row);
    groups.set(kind, list);
  }
  return DESK_GROUP_ORDER.filter((kind) => groups.has(kind)).map((kind) => ({ kind, rows: groups.get(kind) ?? [] }));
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

/** Empty size is always an em dash in muted, announced as "Size unknown". */
export const SIZE_UNKNOWN_LABEL = "Size unknown";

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

export type RefusalContext = "panel" | "row";

export type RefusalCopy = { chip: StatusChipKind; copy: string; next: string };

const NETWORK = new Set(["unavailable", "timeout", "failed", "unknown", "log-write", "unknown-card", "csrf"]);

const TABLE: Record<string, RefusalCopy> = {
  [CONSENT_UNKNOWN_COUNTRY]: { chip: "blocked", copy: "The card's country is unknown.", next: "Ask Hunter to confirm the country." },
  [CONSENT_OUTSIDE_COUNTRY]: { chip: "blocked", copy: "This card is outside Canada and the United States.", next: "Mark Not a fit." },
  [CONSENT_UNSOLICITED]: { chip: "blocked", copy: "The page asks for no unsolicited email.", next: "Mark Not a fit." },
  humanizer: { chip: "blocked", copy: "The letter fails the house-voice check.", next: "Edit the letter, then Preview." },
  "coco-draft": { chip: "waiting", copy: "Coco hasn't checked this letter yet.", next: "Wait, or Redraft." },
  "do-not-contact": { chip: "blocked", copy: "This person or company is on do-not-contact.", next: "" },
  touch: { chip: "blocked", copy: "Three emails already sent to this contact. No more touches.", next: "" },
  qualifying: { chip: "blocked", copy: "This card no longer qualifies.", next: "Open the card." },
  unsubscribe: { chip: "blocked", copy: "The unsubscribe link is missing.", next: "Preview again." },
  "sender-identification": { chip: "blocked", copy: "The sending account doesn't match.", next: "Reconnect Google." },
  "sender-account": { chip: "blocked", copy: "The sending account doesn't match.", next: "Reconnect Google." },
  "content-hash": { chip: "blocked", copy: "The letter changed after preview.", next: "Preview again." },
  cap: { chip: "blocked", copy: "Today's send limit is reached.", next: "Try tomorrow." },
  halt: { chip: "blocked", copy: "Sending is paused.", next: "" },
  mode: { chip: "blocked", copy: "Sending is off for this desk.", next: "" },
  "test-only": { chip: "blocked", copy: "Sending is off for this desk.", next: "" },
  idempotency: { chip: "sent", copy: "Already sent.", next: "" },
  "already-sent": { chip: "sent", copy: "Already sent.", next: "" },
  reconnect: { chip: "blocked", copy: "Google isn't connected.", next: "Connect Google." },
  "Reconnect Google": { chip: "blocked", copy: "Google isn't connected.", next: "Connect Google." },
  /** The server's typed session refusal: the staff session is gone (HTTP 401). */
  unauthorized: { chip: "blocked", copy: "Your session ended. Sign in again.", next: "Sign in again." },
};

export const REFUSAL_PANEL_FALLBACK = "Can't send right now. Refresh the page; if it keeps happening, tell Engineering.";
export const REFUSAL_ROW_FALLBACK = "Can't send this card yet. Open it to see why.";
export const SEND_NETWORK_COPY = "Couldn't reach Gmail. Nothing was sent.";

/** Is this a refusal where trying the same send again is the next step? */
export function isNetworkRefusal(reason: string) {
  return NETWORK.has(reason);
}

/**
 * Plain desk copy for a refusal code (§8.3). The raw text stays available under "Details".
 * Free text, including the string "Unauthorized", falls back; only the typed 401 code reads as a session end.
 */
export function refusalCopy(reason: string, context: RefusalContext = "panel"): RefusalCopy {
  const code = reason.trim();
  if (code.startsWith("Missing:")) return { chip: "consent", copy: consentMissingCopy(code), next: "Fix consent record." };
  if (NETWORK.has(code)) {
    return context === "panel"
      ? { chip: "blocked", copy: SEND_NETWORK_COPY, next: "Try again." }
      : { chip: "blocked", copy: "Couldn't send. Nothing went out.", next: "Try again." };
  }
  const known = TABLE[code];
  if (known) return known;
  return { chip: "blocked", copy: context === "panel" ? REFUSAL_PANEL_FALLBACK : REFUSAL_ROW_FALLBACK, next: context === "panel" ? "Refresh." : "" };
}

/** A thrown server-function error that carries an HTTP 401. */
export function isUnauthorizedError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status ?? (error as { response?: { status?: unknown } }).response?.status;
  return status === 401;
}

// ---------------------------------------------------------------- Send now (§7.1, §7.6, FE-4)

export type GoogleState = DeskGmailStatus["state"] | null;

/**
 * The client-only "can this button send" flag (was `sendEnabled`; renamed so it never reads as OUTREACH_SEND_ENABLED).
 * The enable condition is unchanged from main.
 */
export function canSendNow(input: {
  previewFresh: boolean;
  google: GoogleState;
  gateReason: string;
  clickedRefusal: string;
  sending: boolean;
}) {
  return Boolean(input.previewFresh && input.google === "connected" && !input.gateReason && !input.clickedRefusal && !input.sending);
}

/**
 * Runs one send only when the button may send and no send is in flight. The guard runs before anything else,
 * so a click, Enter or Space on a disabled Send now never asks for a CSRF token or calls the send.
 */
export async function runGuardedSend<T>(gate: { canSend: boolean; inFlight: { current: boolean } }, run: () => Promise<T>) {
  if (!gate.canSend || gate.inFlight.current) return { ran: false as const };
  gate.inFlight.current = true;
  try {
    return { ran: true as const, value: await run() };
  } finally {
    gate.inFlight.current = false;
  }
}

type KeyEventLike = { key: string; preventDefault: () => void };
type ClickEventLike = { preventDefault: () => void };

/**
 * Handlers for the aria-disabled (still focusable) Send now. When it can't send, click is swallowed and
 * Enter/Space never synthesise a click.
 */
export function sendNowHandlers(canSend: boolean, onSend: (() => void) | undefined) {
  return {
    onClick: (event: ClickEventLike) => {
      if (!canSend) {
        event.preventDefault();
        return;
      }
      onSend?.();
    },
    onKeyDown: (event: KeyEventLike) => {
      if (!canSend && (event.key === "Enter" || event.key === " " || event.key === "Spacebar")) event.preventDefault();
    },
  };
}

export type SendNowLook = "primary" | "disabled" | "blocked" | "loading";

export type SendNowView = {
  look: SendNowLook;
  /** The helper or banner line under Send now. Referenced by aria-describedby. */
  line: string;
  /** Show the line as a bad-tone banner. */
  banner: boolean;
  /** A link after the line. */
  link: { label: string; href: string } | null;
  /** Offer "Try again" (the same sendLetter). */
  retry: boolean;
  /** Offer "Refresh" (re-runs the Google status load). */
  refresh: boolean;
};

const CONNECT_GOOGLE = { label: "Connect Google", href: "/api/oauth/google/start" };

/** Which look and line Send now shows. The look always follows the real enable value (§7.6). */
export function sendNowView(input: {
  canSend: boolean;
  sending: boolean;
  google: GoogleState;
  previewFresh: boolean;
  /** A preview existed and the letter changed since. */
  previewStale: boolean;
  /** The last preview request failed. */
  previewFailed: boolean;
  gateReason: string;
  clickedRefusal: string;
  draftFlag: string;
}): SendNowView {
  const base: SendNowView = { look: "disabled", line: "", banner: false, link: null, retry: false, refresh: false };
  if (input.sending) return { ...base, look: "loading" };
  if (input.canSend) return { ...base, look: "primary" };
  if (input.google === "unknown") return { ...base, look: "blocked", line: GMAIL_UNKNOWN_DETAIL, banner: true, refresh: true };
  if (input.google === "not-connected") {
    return { ...base, look: "blocked", line: "Google isn't connected, so nothing can be sent.", banner: true, link: CONNECT_GOOGLE };
  }
  if (input.google === "not-configured") {
    return { ...base, look: "blocked", line: "Google isn't set up on this desk, so nothing can be sent.", banner: true };
  }
  const refusal = input.clickedRefusal || input.gateReason;
  if (refusal) {
    if (refusal.startsWith("Missing:")) {
      return { ...base, look: "blocked", line: `Consent record incomplete: ${joinList(consentMissingFields(refusal))}.`, banner: true };
    }
    const copy = refusalCopy(refusal, "panel");
    return { ...base, look: "blocked", line: copy.copy, banner: true, retry: isNetworkRefusal(refusal), link: refusal === "reconnect" || refusal === "Reconnect Google" ? CONNECT_GOOGLE : null };
  }
  if (input.draftFlag) return { ...base, look: "blocked", line: "This draft is flagged. Edit it or redraft, then Preview." };
  if (input.previewFailed) return { ...base, look: "disabled" };
  if (input.previewStale && !input.previewFresh) return { ...base, line: "You changed the letter. Preview it again to send." };
  return { ...base, line: "Preview the letter to turn on Send now." };
}

export const PREVIEW_FAILED_COPY = "Couldn't load the preview.";

// ---------------------------------------------------------------- letter preview (§7.6b, §7.6e, LD-17)

const ANCHOR_NAME = "Christopher Mair";
const ANCHOR_TITLE = "Founding Partner";
const ANCHOR_LEGACY = "Christopher Mair, Founding Partner";

/**
 * Display-only split of the plain-text preview into body and footer. Anchors: a line "Christopher Mair"
 * followed by "Founding Partner" (the #116 footer), or the legacy one-line "Christopher Mair, Founding Partner".
 * The last match wins, so a signature mentioned in the letter never cuts it. No match: everything is body.
 * body + "\n" + footer.join("\n") is the input, byte for byte.
 */
export function splitLetterFooter(text: string): { body: string; footer: string[] | null } {
  const lines = text.split("\n");
  let at = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? "").trim();
    if (line === ANCHOR_LEGACY || (line === ANCHOR_NAME && (lines[index + 1] ?? "").trim() === ANCHOR_TITLE)) {
      at = index;
      break;
    }
  }
  if (at < 0) return { body: text, footer: null };
  // Never trim or normalise: blank-line runs and trailing spaces render exactly as they will be sent (#116).
  return { body: lines.slice(0, at).join("\n"), footer: lines.slice(at) };
}

const NOWRAP = "356 4th Street West";

/** One footer line as segments; the street address is kept on one line (LD-17). */
export function footerLineSegments(line: string): Array<{ text: string; nowrap: boolean }> {
  const at = line.indexOf(NOWRAP);
  if (at < 0) return [{ text: line, nowrap: false }];
  return [
    { text: line.slice(0, at), nowrap: false },
    { text: NOWRAP, nowrap: true },
    { text: line.slice(at + NOWRAP.length), nowrap: false },
  ].filter((segment) => segment.text.length > 0);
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
