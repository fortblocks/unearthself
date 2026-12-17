/** Score 100 = Fit 60 + Access 25 + Timing 15. Computed, never guessed. */

import type { ConsentConfirmation, ConsentConflict } from "./consent-conflict.ts";

export type LeadCity = "Calgary" | "Edmonton" | "Red Deer" | "Alberta" | "Elsewhere";
export type SizeBand = "1-49" | "50-79" | "80-800" | "801-1500" | "1500+" | "unknown";
export type Industry =
  | "energy"
  | "construction"
  | "professional"
  | "healthcare"
  | "engineering"
  | "logistics"
  | "education"
  | "civic"
  | "tech"
  | "other";
export type ScoreBand = "pursue" | "sequence" | "watch" | "hold";
export type CompanyStatus = "watch" | "sequence" | "stopped" | "filed";

export type Buyer = {
  name: string;
  title: string;
  email: string;
  emailSource: string;
};

/** Dated public signals. Timing is derived from these, never typed in. */
export type SignalKind = "hiring" | "office" | "expansion" | "win" | "year-end";

/** Stored with an Archer hook or signal. Eligibility does not read it. */
export type PackMeta = {
  clientClaim?: string;
  intakeLine?: string;
  angle?: string;
  segment?: string;
  leadFlag?: string;
  foundBy?: string;
  g2Stamp?: string;
};

export type DatedSignal = {
  id: string;
  kind: SignalKind;
  date: string;
  sourceUrl: string;
  note: string;
  pack?: PackMeta;
};

export type WhySource = {
  url: string;
  label: string;
};

/** Section 9 of the Hunter spec. Only Enriched and No-signal can count as contact-ready. */
export type EnrichmentState = "not-enriched" | "enriched" | "no-signal";

/** Where the name, title, and email on a card came from. */
export type ContactSource = "Apollo" | "Public page";

/** yes means the published page has no "no unsolicited email" statement. */
export type ConsentYesNo = "yes" | "no";

/** Legal fields a stamp can own. Evidence is stored per field, beside that stamp's writer and time. */
export type ConsentFieldName = "emailSource" | "checkedOn" | "noUnsolicitedStatement" | "roleFit" | "state";

/**
 * Proof for the fields one stamp wrote.
 * Archer stores the https Legal page and the date it was checked.
 * Hunter stores the Apollo organization or person id and the pull date.
 * A staff stamp stores a page only when the save already carried an https source.
 */
export type ConsentEvidence = {
  pageUrl?: string;
  /** ISO calendar date. The desk prints the human form. */
  checkedOn?: string;
  /** Apollo organization id or person id. Not an email address. */
  apolloId?: string;
  /** ISO calendar date the Apollo row was pulled. */
  pulledOn?: string;
};

export type ConsentEvidenceMap = Partial<Record<ConsentFieldName, ConsentEvidence>>;

/**
 * One earlier consent record kept on the card.
 * A stamp lists the legal fields it wrote, who wrote them, when, and the evidence for those fields.
 * Older stamps have no `wrote` list. Those writers own every legal field that has a value.
 * History is append-only and unbounded. No path caps or trims it.
 */
export type ConsentHistoryEntry = {
  country: "Canada" | "United States";
  emailSource?: string;
  publishedEmailUrl?: string;
  checkedOn?: string;
  noUnsolicitedStatement?: ConsentYesNo;
  roleFit?: string;
  state?: string;
  recordedAt?: string;
  writer?: string;
  /** Apollo organization id or person id. Not an email address. */
  source?: string;
  /** The same Apollo id, stored apart from emailSource. */
  apolloId?: string;
  /** ISO calendar date the Apollo row was pulled. The desk prints a human date. */
  pulledOn?: string;
  /** Legal fields this stamp wrote. Absent on a whole-record stamp from before per-field writes. */
  wrote?: string[];
  /** Why this stamp was written when it is not a legal-field change. A cleared mailbox records one. */
  reason?: string;
  /** Evidence for the fields in `wrote`. Absent on stamps written before evidence was stored. */
  evidence?: ConsentEvidenceMap;
};

/**
 * Legal consent for a Canadian card.
 * emailSource is the literal "Apollo", or the https page where the email is published.
 * Records written before emailSource store that page on publishedEmailUrl. Reads treat it as emailSource.
 * checkedOn is the ISO date the source was checked.
 * noUnsolicitedStatement is yes only when the source shows no "no unsolicited email" statement.
 * roleFit is one line on why the role fits.
 * recordedAt and writer are set by a stamped consent write (staff or Archer).
 * history is append-only and unbounded. No path caps or trims it.
 */
export type CanadaConsent = {
  country: "Canada";
  emailSource?: string;
  /** Legacy field. A page URL written before emailSource. Reads use it as the email source. */
  publishedEmailUrl?: string;
  /** Absent while Hunter has recorded only the email source and Archer has not checked the page. */
  checkedOn?: string;
  noUnsolicitedStatement?: ConsentYesNo;
  roleFit?: string;
  /** ISO timestamp set by the server when this stamp was written. */
  recordedAt?: string;
  /** Staff email, "staff", "archer", or "hunter". */
  writer?: string;
  /** Prior records, oldest first. Append-only and unbounded. No path caps or trims this list. */
  history?: ConsentHistoryEntry[];
  /** Apollo person id when the email source is Apollo. Separate from the emailSource string. */
  source?: string;
  apolloId?: string;
  /** ISO calendar date. Not the desk's human date. */
  pulledOn?: string;
  /** Legal fields this stamp wrote. */
  wrote?: string[];
  /** Why this stamp was written when it is not a legal-field change. A cleared mailbox records one. */
  reason?: string;
  /** Evidence for the fields in `wrote`. Absent on stamps written before evidence was stored. */
  evidence?: ConsentEvidenceMap;
};

/** Legal consent for a United States card. state is the full state name. */
export type UnitedStatesConsent = {
  country: "United States";
  state: string;
  /** ISO timestamp set by the server when this stamp was written. */
  recordedAt?: string;
  /** Staff email, "staff", "archer", or "hunter". */
  writer?: string;
  /** Prior records, oldest first. Append-only and unbounded. No path caps or trims this list. */
  history?: ConsentHistoryEntry[];
  /** Apollo organization id. Separate from the state name. */
  source?: string;
  apolloId?: string;
  /** ISO calendar date the organization row was pulled. */
  pulledOn?: string;
  /** Legal fields this stamp wrote. */
  wrote?: string[];
  /** Why this stamp was written when it is not a legal-field change. */
  reason?: string;
  /** Evidence for the fields in `wrote`. Absent on stamps written before evidence was stored. */
  evidence?: ConsentEvidenceMap;
};

/** The consent record. Which fields it holds follows the card's country. */
export type LeadConsent = CanadaConsent | UnitedStatesConsent;

/**
 * One Archer finding that was not applied because a human record is already on the card.
 * The list on the card is append-only and unbounded.
 */
export type ConsentPendingReview = {
  id: string;
  sourceUrl: string;
  /** The source passage Archer quoted. This is not roleFit. */
  quote: string;
  checkedOn: string;
  recordedAt: string;
  writer: "archer" | "hunter";
  narrows: boolean;
  /** The finding's own legal fields. They do not replace the gate record. */
  country?: "Canada" | "United States";
  emailSource?: string;
  noUnsolicitedStatement?: ConsentYesNo;
  roleFit?: string;
  state?: string;
  /** Apollo organization or person id, for a Hunter conflict's source line. */
  apolloId?: string;
  /** ISO calendar date Apollo was pulled, for a Hunter conflict's source line. */
  pulledOn?: string;
};

export type Company = {
  id: string;
  org: string;
  domain: string;
  city: LeadCity;
  industry: Industry;
  sizeBand: SizeBand;
  sourceUrl: string;
  why: string;
  whySources?: WhySource[];
  signals?: DatedSignal[];
  buyerName: string;
  buyerTitle: string;
  email: string;
  emailSource: string;
  timingNote: string;
  timingScore: number;
  status: CompanyStatus;
  filedLeadId: string;
  draftSubject: string;
  draftBody: string;
  lastTouch: string;
  scoutBatch: string;
  /** Who filed the card. Missing on older nightly and hand cards. The stored value "scout" is Hunter's nightly run. */
  source?: "scout" | "hunter" | "hand";
  /** Staff unsubscribe test. The desk, counts, predraft, wakes, and the daily cap leave it out. */
  isTestCard?: boolean;
  /** City and country as printed on the source page, or the Apollo place. */
  place?: string;
  /** Apollo industry text, or the industry filter that returned the company. Not the short score label. */
  apolloIndustry?: string;
  /** Apollo employee count when the search returned one. Blank when it did not. */
  apolloHeadcount?: string;
  /** Apollo keyword tags from the company search. */
  apolloKeywords?: string[];
  /**
   * State on Apollo's organization object. Not the person row, the place line, or the site.
   * Blank when Apollo's organization did not send one.
   */
  apolloState?: string;
  /** Apollo organization id for the state above. */
  apolloOrgId?: string;
  /**
   * Country from Apollo. The search stores the organization record.
   * A reveal may fill a blank from that organization, or from the person when the organization country is blank.
   * It is never taken from the domain or from the searched queue.
   */
  apolloCountry?: string;
  /** Set when a reveal filled a blank apolloCountry. Says which Apollo object the country came from. */
  apolloCountryVia?: "organization" | "person";
  /** ISO date Hunter read that organization. */
  apolloPulledOn?: string;
  /** Search region used when the Hunter filed or updated the card. */
  hunterRegion?: string;
  profileHits?: { id: string; label: string; sourceUrl: string; snippet?: string }[];
  /** Set when a Hunter run evaluates the card. Absent on older cards. */
  enrichment?: EnrichmentState;
  /** Edmonton date the card was marked Enriched or No-signal. */
  enrichmentOn?: string;
  /** Apollo or a public page. Absent until a contact is sourced. */
  contactSource?: ContactSource;
  /** Apollo person id. The logged source for a licensed contact. */
  apolloPersonId?: string;
  /** Apollo email_status, stored even when the email is not used. */
  apolloEmailStatus?: string;
  /** Edmonton date the contact was retrieved. */
  contactRetrievedOn?: string;
  /** Apollo's last-updated date, when the response includes one. */
  apolloUpdatedOn?: string;
  /** Set after a search, including a search that found nobody, so the same company is not revealed again. */
  apolloCheckedOn?: string;
  /** Visible flags such as Stale or Apollo email not verified. */
  cardFlags?: string[];
  /**
   * Set when the card's own country is blank, unknown, or not Canada or the United States.
   * The card stays stored. Coco, the leads lists, the lead counts, and Send leave it out.
   */
  holdReason?: "country-unconfirmed";
  /** Hunter profile score, kept with the card. The leads table still shows the 100-point score. */
  hunterScore?: number;
  hunterBreak?: { profile: number; access: number; timing: number; travel: number; total: number };
  lineage?: {
    method: string;
    query: string;
    promptVersion: string;
    model: string;
    scoreVersion: string;
    signals: string[];
    sourceUrl: string;
    experimentId: string;
    axis: "" | "subject" | "opener" | "angle";
    variants?: { id: string; text: string; status: "live" | "winner" | "retired" }[];
    assignments?: { cardId: string; variantId: string; approvedAt: string; sentAt: string; fromAddress: string }[];
    sampleFloor: number;
    exploration?: boolean;
  };
  caslStatus?: "recorded" | "awaiting-chris";
  review?: "unreviewed" | "approved" | "skipped" | "expired-unreviewed" | "held" | "research";
  /** Edmonton date the card was captured into the held backlog. filedOn stays the filing date. */
  capturedOn?: string;
  /** Edmonton date the card was fed to Archer. */
  fedOn?: string;
  /** Edmonton date an email was revealed. Held cards keep this. Expiry does not start from it. */
  revealOn?: string;
  /** Person chosen by people search, before the paid reveal. */
  apolloSearchPersonId?: string;
  /** Segment, title class, size band, country, and fit band stamped at filing. */
  segmentTags?: {
    segment: string;
    titleClass: string;
    sizeBand: string;
    country: string;
    fitBand: string;
  };
  /** Edmonton date a staff archive marked this card. The expiry alarm ignores it. */
  archivedOn?: string;
  /**
   * Coco's draft on this card.
   * pending: Hunter filed it, or the wake asked Coco to write.
   * drafted: A draft is stored and the automatic check has not passed.
   * checked: The automatic check passed. An exact no-hook letter passes without the Copy Humanizer.
   */
  cocoDraft?: "pending" | "drafted" | "checked";
  skipReason?: "wrong-size" | "wrong-sector" | "no-retreat-signal" | "bad-contact" | "duplicate" | "other";
  pipeline?: "" | "sent" | "replied" | "booked" | "won" | "lost";
  pipelineOn?: string;
  reviewedOn?: string;
  filedOn?: string;
  dedupeKey?: string;
  casl?: {
    publishedOn: string;
    roleFit: boolean;
    noUnsolicitedNotice: boolean;
    provider?: "Apollo";
    pulledOn?: string;
    statement?: string;
  };
  /**
   * Legal consent required before Send. This is not the Hunter casl basis.
   * Canada holds the email source (Apollo, or an https page), the date checked, the unsolicited-statement answer, and the role line.
   * A record that still has publishedEmailUrl is read as that email source.
   * The United States holds the state. The shape follows the card's country.
   * A stamped save sets recordedAt, writer, and history. History records the fields that stamp wrote, with writer, time, and evidence.
   * history is append-only and unbounded. No path caps or trims it.
   */
  consent?: LeadConsent;
  /**
   * Archer findings kept beside a human consent record. Append-only and unbounded.
   * This is not consent and it is not consent history. It does not govern Send.
   */
  consentPendingReview?: ConsentPendingReview[];
  /**
   * Open and resolved consent conflicts. Append-only and unbounded.
   * A resolved conflict has an events entry. The original fields are not rewritten.
   */
  consentConflicts?: ConsentConflict[];
  /** Identical Archer findings. Append-only. These do not block Send. */
  consentConfirmations?: ConsentConfirmation[];
  /**
   * Set only by a migration write, which is not enabled.
   * This is not the consent stamp. recordedAt is never backdated.
   */
  consentMigratedAt?: string;
  emailMx?: boolean;
  contactLastSeenOn?: string;
  facts?: { sourceUrl: string; fetchedOn: string; snippet: string }[];
  /** Stored buyer-fit judgement. Absent on older cards. The desk hides a card only when this says not a buyer. */
  buyerJudgment?: {
    buyer: boolean;
    confidence: "low" | "medium" | "high";
    reason: string;
    model: string;
  };
  /** Company fit band. Absent on older cards. Not a filing gate. Shown on the open card. */
  fitRating?: {
    band: "strong" | "maybe" | "weak";
    reason: string;
    ratedOn: string;
    model: string;
  };
  fieldSources?: FieldSources;
  hook?: CardHook;
  /**
   * Reply Watcher log for this person.
   * The same message id can be stored again when the type differs, or when an opt-out widens from this person to the company.
   * Earlier events are left as stored. The route does not change consent, review, archive, drafts, segment, or cocoDraft.
   */
  replyWatch?: {
    events: ReplyWatchEvent[];
  };
  /**
   * Suppression check stamps. Each value is a date and a result.
   * It has no name, email, domain, or letter.
   * reserved is written when the card is filed. drafted and pre_send are written at those checks.
   */
  complianceStamps?: {
    suppression_check_reserved: string;
    suppression_check_drafted: string;
    suppression_check_pre_send: string;
  };
};

/** One inbox event on a card. recordedAt is set by the server when the event is first stored. */
export type ReplyWatchEvent = {
  type: "reply" | "opt-out" | "bounce";
  at: string;
  messageId: string;
  recordedAt?: string;
  /** The caller's time string when it was missing, not ISO, or not the stored instant. */
  rawAt?: string;
  /** Set only when this opt-out asked to stop the whole company. */
  removeCompany?: boolean;
  mailbox?: string;
  threadId?: string;
  /** The phrase quoted from the message, or "human read". */
  evidence?: string;
  bounceKind?: "hard" | "soft";
  bounceCode?: string;
  writer?: string;
};

export type FieldSource = {
  url: string;
  via: "Public page" | "Apollo";
  seenOn: string;
  sourceDate?: string;
};

export type FieldSources = Partial<
  Record<"buyerName" | "buyerTitle" | "email" | "place" | "industry" | "sizeBand", FieldSource>
>;

export type CardHook = {
  text: string;
  sourceUrl: string;
  sourceDate: string;
  kind: string;
  pack?: PackMeta;
};

export type ScoutIngest = {
  domain: string;
  org?: string;
  city?: string;
  industry?: string;
  sizeBand?: string;
  sourceUrl?: string;
  why?: string;
  buyer?: {
    name?: string;
    title?: string;
    email?: string;
    emailSource?: string;
  };
  buyerJudgment?: Company["buyerJudgment"];
  fitRating?: Company["fitRating"];
  hook?: CardHook;
  signals?: unknown;
  whySources?: unknown;
};

/** Drop a Partner flag so the leads table cannot grow that column back. The Hunter score and lineage stay. */
export function asLeadCompany(company: Company): Company {
  const next = { ...company } as Company & { partnerFlag?: unknown };
  delete next.partnerFlag;
  return next;
}

export type ScoreBreak = {
  fit: number;
  geo: number;
  size: number;
  industry: number;
  access: number;
  named: number;
  publishedEmail: number;
  source: number;
  timing: number;
  total: number;
  band: ScoreBand;
};

export const FIRST_WAVE: Industry[] = [
  "energy",
  "construction",
  "professional",
  "healthcare",
  "engineering",
  "logistics",
  "education",
  "civic",
];

export const ADJACENT: Industry[] = ["tech"];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function publicSource(url: string, seenOn: string): FieldSource | null {
  const page = url.trim();
  if (!/^https?:\/\//i.test(page) || !ISO_DATE.test(seenOn)) return null;
  return { url: page, via: "Public page", seenOn };
}

/** Sources already verified on a page. Unknown fields stay absent. */
export function publicFieldSources(input: {
  buyerName: string;
  buyerTitle: string;
  email: string;
  emailSource: string;
  place: string;
  industry: string;
  sizeBand: string;
  sourceUrl: string;
  seenOn: string;
}): FieldSources {
  const sources: FieldSources = {};
  const contact = publicSource(input.emailSource, input.seenOn);
  const page = publicSource(input.sourceUrl, input.seenOn);
  if (contact && input.buyerName.trim()) sources.buyerName = contact;
  if (contact && input.buyerTitle.trim()) sources.buyerTitle = contact;
  if (contact && input.email.trim()) sources.email = contact;
  if (page && input.place.trim()) sources.place = page;
  if (page && input.industry.trim() && input.industry !== "other") sources.industry = page;
  if (page && input.sizeBand.trim() && input.sizeBand !== "unknown") sources.sizeBand = page;
  return sources;
}

/** Apollo has no page URL. seenOn is the pull date. sourceDate is Apollo's updated date when we have it. */
export function apolloFieldSources(input: {
  buyerName: string;
  buyerTitle: string;
  email: string;
  seenOn: string;
  sourceDate?: string;
}): FieldSources {
  if (!ISO_DATE.test(input.seenOn)) return {};
  const sourceDate = input.sourceDate && ISO_DATE.test(input.sourceDate) ? input.sourceDate : undefined;
  const entry: FieldSource = { url: "", via: "Apollo", seenOn: input.seenOn, ...(sourceDate ? { sourceDate } : {}) };
  const sources: FieldSources = {};
  if (input.buyerName.trim()) sources.buyerName = entry;
  if (input.buyerTitle.trim()) sources.buyerTitle = entry;
  if (input.email.trim()) sources.email = entry;
  return sources;
}

/** Same email on another card is a duplicate. A blank address matches nothing. */
export function isDuplicateEmail(existing: { email?: string }[], email: string) {
  const mail = email.trim().toLowerCase();
  if (!mail.includes("@")) return false;
  return existing.some((row) => (row.email ?? "").trim().toLowerCase() === mail);
}

export function normalizeDomain(raw: string) {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.includes("@") && !trimmed.includes("/")) {
    return trimmed.split("@").pop()?.replace(/^www\./, "") ?? "";
  }
  return trimmed
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split("?")[0]
    .replace(/\.$/, "");
}

function namedPerson(name: string) {
  const n = name.trim();
  if (!n) return false;
  const lower = n.toLowerCase();
  if (lower.includes("unnamed") || lower === "people" || lower === "hr" || lower === "team") return false;
  return n.split(/\s+/).filter(Boolean).length >= 2;
}

function publishedEmail(email: string, emailSource: string) {
  if (!email.trim() || !emailSource.trim()) return false;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim().toLowerCase())) return false;
  if (emailSource.trim().toLowerCase() === "apollo") return true;
  return /^https?:\/\//i.test(emailSource.trim());
}

export function geoPoints(city: LeadCity): number {
  if (city === "Calgary") return 22;
  if (city === "Edmonton") return 20;
  if (city === "Red Deer") return 16;
  return 6;
}

/** Headcount is a soft guide. A very small company and a very large company still score. */
export function sizePoints(band: SizeBand): number {
  if (band === "80-800") return 22;
  if (band === "50-79" || band === "801-1500") return 10;
  if (band === "1-49" || band === "1500+") return 10;
  return 8;
}

export function industryPoints(industry: Industry): number {
  if (FIRST_WAVE.includes(industry)) return 16;
  if (ADJACENT.includes(industry)) return 8;
  return 0;
}

const SIGNAL_WEIGHT: Record<SignalKind, number> = {
  hiring: 8,
  office: 6,
  expansion: 6,
  win: 5,
  "year-end": 4,
};

/** 1 within 14 days, then 0.7, 0.4, 0.2, then nothing after 180 days. */
export function recencyFactor(days: number): number {
  if (!Number.isFinite(days) || days < 0) return 0;
  if (days <= 14) return 1;
  if (days <= 45) return 0.7;
  if (days <= 90) return 0.4;
  if (days <= 180) return 0.2;
  return 0;
}

export function edmontonToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Edmonton",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function utcDayNumber(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return Math.round(utc / 86_400_000);
}

export function daysBetween(today: string, earlier: string): number | null {
  const a = utcDayNumber(today);
  const b = utcDayNumber(earlier);
  if (a == null || b == null) return null;
  return a - b;
}

export function coerceSignalKind(raw: string | undefined): SignalKind | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (/hir|job|recruit|career/.test(v)) return "hiring";
  if (/office|move|relocat|new (hq|head)/.test(v)) return "office";
  if (/expand|growth|new market|opened/.test(v)) return "expansion";
  if (/win|award|contract|project/.test(v)) return "win";
  if (/year-end|year end|fiscal|results|earnings/.test(v)) return "year-end";
  if (v === "hiring" || v === "office" || v === "expansion" || v === "win" || v === "year-end") return v;
  return null;
}

export function normalizeSignals(raw: unknown, idPrefix = "S"): DatedSignal[] {
  if (!Array.isArray(raw)) return [];
  const out: DatedSignal[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const kind = coerceSignalKind(String(row.kind ?? row.type ?? ""));
    const date = String(row.date ?? "").trim();
    const sourceUrl = String(row.sourceUrl ?? row.url ?? row.source ?? "").trim();
    if (!kind || utcDayNumber(date) == null || !/^https?:\/\//i.test(sourceUrl)) continue;
    out.push({
      id: String(row.id ?? `${idPrefix}-${out.length + 1}`),
      kind,
      date: date.slice(0, 10),
      sourceUrl,
      note: String(row.note ?? row.label ?? "").trim(),
    });
  }
  return out;
}

export function normalizeWhySources(raw: unknown): WhySource[] {
  if (!Array.isArray(raw)) return [];
  const out: WhySource[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const url = String(row.url ?? row.sourceUrl ?? "").trim();
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({ url, label: String(row.label ?? row.title ?? "Source").trim() || "Source" });
  }
  return out;
}

/**
 * Timing /15.
 * Each dated signal with a source URL contributes its weight times a recency factor.
 * A last touch in the last 13 days subtracts 4. A touch 14 to 60 days ago adds 3.
 * A touch 61 to 120 days ago adds 1. The result is rounded and clamped to 0-15.
 */
export function signalContribution(
  signal: Pick<DatedSignal, "kind" | "date" | "sourceUrl">,
  today: string,
): number {
  if (!/^https?:\/\//i.test(signal.sourceUrl.trim())) return 0;
  const age = daysBetween(today, signal.date);
  if (age == null) return 0;
  return SIGNAL_WEIGHT[signal.kind] * recencyFactor(age);
}

export function timingFromSignals(input: {
  signals: Array<Pick<DatedSignal, "kind" | "date" | "sourceUrl">>;
  lastTouch?: string;
  today: string;
}): { timing: number; signalPoints: number; touchPoints: number } {
  let signalPoints = 0;
  for (const signal of input.signals) {
    if (!/^https?:\/\//i.test(signal.sourceUrl.trim())) continue;
    const age = daysBetween(input.today, signal.date);
    if (age == null) continue;
    signalPoints += SIGNAL_WEIGHT[signal.kind] * recencyFactor(age);
  }
  let touchPoints = 0;
  if (input.lastTouch?.trim()) {
    const since = daysBetween(input.today, input.lastTouch);
    if (since != null && since >= 0) {
      if (since <= 13) touchPoints = -4;
      else if (since <= 60) touchPoints = 3;
      else if (since <= 120) touchPoints = 1;
    }
  }
  const timing = Math.max(0, Math.min(15, Math.round(signalPoints + touchPoints)));
  return { timing, signalPoints, touchPoints };
}

export function scoreCompany(c: {
  city: LeadCity;
  industry: Industry;
  sizeBand: SizeBand;
  sourceUrl: string;
  buyerName: string;
  email: string;
  emailSource: string;
  timingScore?: number;
  signals?: DatedSignal[];
  lastTouch?: string;
  today?: string;
}): ScoreBreak {
  const geo = geoPoints(c.city);
  const size = sizePoints(c.sizeBand);
  const industry = industryPoints(c.industry);
  const fit = geo + size + industry;
  const named = namedPerson(c.buyerName) ? 12 : 0;
  const mail = publishedEmail(c.email, c.emailSource) ? 10 : 0;
  const source = /^https?:\/\//i.test(c.sourceUrl.trim()) ? 3 : 0;
  const access = named + mail + source;
  const timing = Array.isArray(c.signals)
    ? timingFromSignals({
        signals: c.signals,
        lastTouch: c.lastTouch,
        today: c.today ?? edmontonToday(),
      }).timing
    : Math.max(0, Math.min(15, Math.round(c.timingScore ?? 0)));
  const total = fit + access + timing;
  return { fit, geo, size, industry, access, named, publishedEmail: mail, source, timing, total, band: bandFor(total) };
}

export function bandFor(total: number): ScoreBand {
  if (total >= 90) return "pursue";
  if (total >= 70) return "sequence";
  if (total >= 50) return "watch";
  return "hold";
}

export function bandLabel(band: ScoreBand) {
  if (band === "pursue") return "Pursue";
  if (band === "sequence") return "Sequence if sendable";
  if (band === "watch") return "Watch";
  return "Do not email";
}

/** Named person + published email + source URL. Draft is allowed without this; send is not. */
export function hasAccess(c: {
  buyerName: string;
  email: string;
  emailSource: string;
  sourceUrl: string;
}) {
  return (
    namedPerson(c.buyerName) &&
    publishedEmail(c.email, c.emailSource) &&
    /^https?:\/\//i.test(c.sourceUrl.trim())
  );
}

export function isSendable(c: Company, score: ScoreBreak) {
  if (c.status === "stopped") return false;
  if (score.band === "hold") return false;
  if (score.band === "watch") return false;
  return hasAccess(c);
}

export function parseScoutBatch(raw: string): { rows: ScoutIngest[]; error: string | null } {
  const text = raw.trim();
  if (!text) return { rows: [], error: "Paste JSON from Hunter's nightly run." };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { rows: [], error: "That is not JSON." };
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { companies?: unknown }).companies)
      ? (data as { companies: unknown[] }).companies
      : data && typeof data === "object" && Array.isArray((data as { leads?: unknown }).leads)
        ? (data as { leads: unknown[] }).leads
        : data && typeof data === "object"
          ? [data]
          : [];
  const rows: ScoutIngest[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const domain = normalizeDomain(String(row.domain ?? row.website ?? row.url ?? ""));
    if (!domain) continue;
    const buyerRaw = (row.buyer ?? row.contact ?? {}) as Record<string, unknown>;
    rows.push({
      domain,
      org: String(row.org ?? row.name ?? row.company ?? "").trim(),
      city: String(row.city ?? "").trim(),
      industry: String(row.industry ?? row.sector ?? "").trim(),
      sizeBand: String(row.sizeBand ?? row.size ?? row.headcount ?? "").trim(),
      sourceUrl: String(row.sourceUrl ?? row.source ?? row.url ?? "").trim(),
      why: String(row.why ?? row.note ?? "").trim(),
      buyer: {
        name: String(buyerRaw.name ?? buyerRaw.buyer ?? "").trim(),
        title: String(buyerRaw.title ?? buyerRaw.role ?? "").trim(),
        email: String(buyerRaw.email ?? row.email ?? "").trim(),
        emailSource: String(buyerRaw.emailSource ?? buyerRaw.source ?? row.emailSource ?? "").trim(),
      },
      signals: Array.isArray(row.signals) ? row.signals : undefined,
      whySources: Array.isArray(row.whySources) ? row.whySources : undefined,
    });
  }
  if (!rows.length) return { rows: [], error: "No rows with a domain." };
  return { rows, error: null };
}

export function sourcedEmail(email: string, emailSource: string) {
  const e = email.trim().toLowerCase();
  const s = emailSource.trim();
  if (!e || !s) return { email: "", emailSource: "" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { email: "", emailSource: "" };
  if (!/^https?:\/\//i.test(s)) return { email: "", emailSource: "" };
  return { email: e, emailSource: s };
}

function mergeSignals(current: DatedSignal[] | undefined, incoming: DatedSignal[]): DatedSignal[] {
  const merged = [...(current ?? [])];
  for (const signal of incoming) {
    const dup = merged.some(
      (have) => have.kind === signal.kind && have.date === signal.date && have.sourceUrl === signal.sourceUrl,
    );
    if (!dup) merged.push(signal);
  }
  return merged;
}

function nextCompanyId(rows: { id: string }[]) {
  const nums = rows
    .map((r) => Number(String(r.id).replace(/\D/g, "")))
    .filter((n) => Number.isFinite(n));
  const n = (nums.length ? Math.max(...nums) : 0) + 1;
  return `C-${String(n).padStart(3, "0")}`;
}

/** A filed note, or blank. Never an internal ingest label. */
export function ingestWhy(why: string | undefined) {
  return why?.trim() ?? "";
}

/** Deduplicate on domain. Unsourced emails are dropped. Never invented. */
export function mergeScoutRows(
  companies: Company[],
  rows: ScoutIngest[],
  opts: { batch: string; today: string },
): { companies: Company[]; added: number; merged: number; skipped: number } {
  const next = [...companies];
  let added = 0;
  let merged = 0;
  let skipped = 0;
  for (const row of rows) {
    const domain = normalizeDomain(row.domain);
    if (!domain) {
      skipped += 1;
      continue;
    }
    const mail = sourcedEmail(row.buyer?.email ?? "", row.buyer?.emailSource ?? "");
    const incomingSignals = normalizeSignals(row.signals);
    const existingEarly = next.find((c) => c.domain === domain);
    if (!existingEarly && isDuplicateEmail(next, mail.email)) {
      skipped += 1;
      continue;
    }
    const incomingWhy = normalizeWhySources(row.whySources);
    const existing = next.find((c) => c.domain === domain);
    if (existing) {
      const idx = next.findIndex((c) => c.id === existing.id);
      next[idx] = {
        ...existing,
        org: row.org || existing.org,
        city: row.city ? coerceCity(row.city, existing.city) : existing.city,
        industry: row.industry ? coerceIndustry(row.industry, existing.industry) : existing.industry,
        sizeBand: row.sizeBand ? coerceSize(row.sizeBand, existing.sizeBand) : existing.sizeBand,
        sourceUrl: row.sourceUrl || existing.sourceUrl,
        why: row.why || existing.why,
        buyerName: row.buyer?.name || existing.buyerName,
        buyerTitle: row.buyer?.title || existing.buyerTitle,
        email: mail.email || existing.email,
        emailSource: mail.email ? mail.emailSource : existing.emailSource,
        signals: incomingSignals.length ? mergeSignals(existing.signals, incomingSignals) : existing.signals,
        whySources: incomingWhy.length ? incomingWhy : existing.whySources,
        lastTouch: opts.today,
        scoutBatch: opts.batch,
        buyerJudgment: existing.buyerJudgment ?? row.buyerJudgment,
        fitRating: existing.fitRating ?? row.fitRating,
      };
      if (Array.isArray(next[idx].signals)) {
        next[idx].timingScore = timingFromSignals({
          signals: next[idx].signals ?? [],
          lastTouch: next[idx].lastTouch,
          today: opts.today,
        }).timing;
      }
      merged += 1;
      continue;
    }
    const signals = incomingSignals;
    const created: Company = {
      id: nextCompanyId(next),
      org: row.org || domain,
      domain,
      city: coerceCity(row.city),
      industry: coerceIndustry(row.industry),
      sizeBand: coerceSize(row.sizeBand),
      sourceUrl: row.sourceUrl || "",
      why: ingestWhy(row.why),
      whySources: incomingWhy,
      signals,
      buyerName: row.buyer?.name ?? "",
      buyerTitle: row.buyer?.title ?? "",
      email: mail.email,
      emailSource: mail.emailSource,
      timingNote: signals.length ? "Timing from dated signals." : "No dated signals yet.",
      timingScore: timingFromSignals({ signals, lastTouch: opts.today, today: opts.today }).timing,
      status: "watch",
      filedLeadId: "",
      draftSubject: "",
      draftBody: "",
      lastTouch: opts.today,
      scoutBatch: opts.batch,
      cocoDraft: "pending",
      buyerJudgment: row.buyerJudgment,
      fitRating: row.fitRating,
      hook: row.hook,
      fieldSources: publicFieldSources({
        buyerName: row.buyer?.name ?? "",
        buyerTitle: row.buyer?.title ?? "",
        email: mail.email,
        emailSource: mail.emailSource,
        place: "",
        industry: "other",
        sizeBand: "unknown",
        sourceUrl: row.sourceUrl || "",
        seenOn: opts.today,
      }),
    };
    next.unshift(created);
    added += 1;
  }
  return { companies: next, added, merged, skipped };
}

export function coerceCity(raw: string | undefined, fallback: LeadCity = "Alberta"): LeadCity {
  const v = (raw ?? "").trim().toLowerCase();
  if (v.includes("calgary") || v.includes("okotoks") || v.includes("airdrie")) return "Calgary";
  if (v.includes("edmonton") || v.includes("strathcona") || v.includes("st. albert") || v.includes("st albert"))
    return "Edmonton";
  if (v.includes("red deer")) return "Red Deer";
  if (v.includes("alberta") || v === "ab") return "Alberta";
  return fallback;
}

export function coerceIndustry(raw: string | undefined, fallback: Industry = "other"): Industry {
  const v = (raw ?? "").trim().toLowerCase();
  if (/energy|oil|gas|e&p|producer/.test(v)) return "energy";
  if (/construct|build|trades|contractor/.test(v)) return "construction";
  if (/law|legal|account|advisory|professional|consult/.test(v)) return "professional";
  if (/health|care|nursing|hospital/.test(v)) return "healthcare";
  if (/engineer|consulting eng/.test(v)) return "engineering";
  if (/logistics|transport|freight|trucking/.test(v)) return "logistics";
  if (/college|polytech|universit|education|sait|nait/.test(v)) return "education";
  if (/civic|municipal|city of|county|public sector/.test(v)) return "civic";
  if (/tech|software|saas|information technology|cyber|information security/.test(v)) return "tech";
  return fallback;
}

export function coerceSize(raw: string | undefined, fallback: SizeBand = "80-800"): SizeBand {
  const v = (raw ?? "").trim().toLowerCase().replace(/\s/g, "");
  if (["1-49", "1–49", "<50", "small"].includes(v)) return "1-49";
  if (["50-79", "50–79"].includes(v)) return "50-79";
  if (["80-800", "80–800", "mid", "80-500", "100-500", "100-800"].includes(v)) return "80-800";
  if (["801-1500", "801–1500", "800-1500", "800–1500"].includes(v)) return "801-1500";
  if (["1500+", ">1500", "large"].includes(v)) return "1500+";
  const n = Number(v.replace(/[^\d]/g, ""));
  if (n > 0) {
    if (n < 50) return "1-49";
    if (n < 80) return "50-79";
    if (n <= 800) return "80-800";
    if (n <= 1500) return "801-1500";
    return "1500+";
  }
  return fallback;
}
