/**
 * One-off recheck of cards stored with emailMx false.
 * Dry run is the default. It reads the book and writes nothing.
 * Write mode sets emailMx true only where a mail server was found,
 * and only after a locked re-read of the current card.
 * The Hunter cron, the build, and deploy do not call this.
 */

import { commitEmailMxPatches, loadBook, type LeadsBook } from "./leads-book.ts";
import { checkEmailMx, mxLookupFetch, resolveMxOverDoh, type MxStatus } from "./hunter-phase.ts";
import { normalizeDomain, type Company } from "./lead-score.ts";

export type FalseEmailMxRecheckMode = "dry-run" | "write";

export type FalseEmailMxCardRef = { id: string; domain: string };

export type FalseEmailMxRecheckReport = {
  mode: FalseEmailMxRecheckMode;
  wrote: boolean;
  /** Patches that changed a card still marked false for the looked-up email. */
  applied: number;
  /** Patches skipped because that card's email or emailMx changed before the write. */
  skippedChanged: number;
  considered: number;
  processed: number;
  remaining: number;
  counts: { falseNegatives: number; possibles: number; trueNegatives: number; skipped: number };
  falseNegatives: FalseEmailMxCardRef[];
  possibles: FalseEmailMxCardRef[];
  trueNegatives: FalseEmailMxCardRef[];
  skipped: FalseEmailMxCardRef[];
  remainingCards: FalseEmailMxCardRef[];
};

/** How many false-mailbox cards one run looks up. A request above this is clamped. */
export const FALSE_EMAIL_MX_RECHECK_LIMIT = 64;

/** Lookups in flight during one one-off run. */
export const EMAIL_MX_RECHECK_CONCURRENCY = 4;

export type ConfirmedMailbox = { id: string; email: string };

/** The address to look up. A blank email is not probed. */
export function falseMxLookupEmail(company: { email?: string; domain?: string }) {
  const email = (company.email ?? "").trim().toLowerCase();
  if (!email) return "";
  const at = email.lastIndexOf("@");
  const fromEmail = at >= 0 ? email.slice(at + 1).trim() : "";
  if (fromEmail) return `postmaster@${fromEmail}`;
  const domain = normalizeDomain(company.domain ?? "");
  return domain ? `postmaster@${domain}` : "";
}

export class RecheckLimitError extends Error {
  constructor() {
    super("Invalid limit");
    this.name = "RecheckLimitError";
  }
}

/**
 * A missing limit uses the default cap.
 * A present limit must be an integer from 0 through the cap. Anything else throws.
 */
export function recheckLimit(value: unknown, fallback: number | null = FALSE_EMAIL_MX_RECHECK_LIMIT): number {
  if (value == null || value === "") {
    if (fallback == null) throw new RecheckLimitError();
    return fallback;
  }
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > FALSE_EMAIL_MX_RECHECK_LIMIT) throw new RecheckLimitError();
  return parsed;
}

/** 400 for a bad limit, 503 when the book lock is held. Other errors stay unhandled. */
export function emailMxRecheckErrorResponse(error: unknown): { status: 400 | 503; error: string } | null {
  if (error instanceof RecheckLimitError) return { status: 400, error: "Invalid limit" };
  if (error instanceof Error && error.message === "Lead book is busy") return { status: 503, error: "Lead book is busy" };
  return null;
}

export function recheckCliMode(argv: readonly string[]): FalseEmailMxRecheckMode | "conflict" {
  const write = argv.includes("--write");
  const dry = argv.includes("--dry-run");
  if (write && dry) return "conflict";
  return write ? "write" : "dry-run";
}

export function recheckCliLimit(argv: readonly string[]): number {
  const inline = argv.find((arg) => arg.startsWith("--limit="));
  if (inline) return recheckLimit(inline.slice("--limit=".length), null);
  const index = argv.indexOf("--limit");
  if (index >= 0) return recheckLimit(argv[index + 1], null);
  return FALSE_EMAIL_MX_RECHECK_LIMIT;
}

/** GET is always a dry run. POST writes only when the body mode is exactly "write". */
export function staffEmailMxRecheckMode(method: string, body: unknown): FalseEmailMxRecheckMode {
  if (method.toUpperCase() !== "POST") return "dry-run";
  if (!body || typeof body !== "object") return "dry-run";
  return (body as { mode?: unknown }).mode === "write" ? "write" : "dry-run";
}

function cardRef(company: { id: string; domain?: string }): FalseEmailMxCardRef {
  return { id: company.id, domain: company.domain ?? "" };
}

function emptyReport(mode: FalseEmailMxRecheckMode): FalseEmailMxRecheckReport {
  return {
    mode,
    wrote: false,
    applied: 0,
    skippedChanged: 0,
    considered: 0,
    processed: 0,
    remaining: 0,
    counts: { falseNegatives: 0, possibles: 0, trueNegatives: 0, skipped: 0 },
    falseNegatives: [],
    possibles: [],
    trueNegatives: [],
    skipped: [],
    remainingCards: [],
  };
}

function hostOf(probe: string) {
  const at = probe.lastIndexOf("@");
  return at >= 0 ? probe.slice(at + 1) : probe;
}

async function lookupStatuses(
  probes: readonly string[],
  lookup: (host: string) => Promise<{ exchange?: string }[]>,
  concurrency: number,
) {
  const cache = new Map<string, Promise<MxStatus>>();
  const statusFor = (probe: string) => {
    if (!probe) return Promise.resolve<MxStatus>("unknown");
    const key = hostOf(probe);
    let pending = cache.get(key);
    if (!pending) {
      pending = checkEmailMx(probe, lookup);
      cache.set(key, pending);
    }
    return pending;
  };
  const statuses = new Array<MxStatus>(probes.length);
  let cursor = 0;
  const workers = Math.max(1, Math.min(concurrency, probes.length));
  async function run() {
    for (;;) {
      const index = cursor;
      if (index >= probes.length) return;
      cursor += 1;
      statuses[index] = await statusFor(probes[index] ?? "");
    }
  }
  await Promise.all(Array.from({ length: workers }, () => run()));
  return statuses;
}

/**
 * Classify emailMx false cards.
 * A blank or missing email is skipped and is not looked up.
 * At most `limit` cards with an email are looked up. The rest are remaining.
 * The returned companies are the same objects. This function does not write the book.
 */
export async function recheckFalseEmailMx<T extends Company>(
  companies: readonly T[],
  input: {
    mode?: FalseEmailMxRecheckMode;
    lookup: (host: string) => Promise<{ exchange?: string }[]>;
    limit?: number;
    concurrency?: number;
  },
): Promise<{
  companies: T[];
  report: FalseEmailMxRecheckReport;
  confirmed: ConfirmedMailbox[];
  outcomes: { id: string; email: string; status: MxStatus }[];
}> {
  const mode = input.mode ?? "dry-run";
  const limit = recheckLimit(input.limit);
  const concurrency = input.concurrency ?? EMAIL_MX_RECHECK_CONCURRENCY;
  const skipped: FalseEmailMxCardRef[] = [];
  const remainingCards: FalseEmailMxCardRef[] = [];
  const jobs: { company: T; email: string; probe: string }[] = [];
  for (const company of companies) {
    if (company.emailMx !== false) continue;
    if (!(company.email ?? "").trim()) {
      skipped.push(cardRef(company));
      continue;
    }
    if (jobs.length >= limit) {
      remainingCards.push(cardRef(company));
      continue;
    }
    jobs.push({ company, email: company.email, probe: falseMxLookupEmail(company) });
  }
  const statuses = jobs.length === 0 ? [] : await lookupStatuses(jobs.map((job) => job.probe), input.lookup, concurrency);
  const falseNegatives: FalseEmailMxCardRef[] = [];
  const possibles: FalseEmailMxCardRef[] = [];
  const trueNegatives: FalseEmailMxCardRef[] = [];
  const confirmed: ConfirmedMailbox[] = [];
  const outcomes: { id: string; email: string; status: MxStatus }[] = [];
  jobs.forEach((job, index) => {
    const status = statuses[index] ?? "unknown";
    const ref = cardRef(job.company);
    outcomes.push({ id: job.company.id, email: job.email, status });
    if (status === "yes") {
      falseNegatives.push(ref);
      confirmed.push({ id: job.company.id, email: job.email });
    } else if (status === "no") {
      trueNegatives.push(ref);
    } else {
      possibles.push(ref);
    }
  });
  return {
    companies: [...companies],
    outcomes,
    report: {
      mode,
      wrote: false,
      applied: 0,
      skippedChanged: 0,
      considered: jobs.length + remainingCards.length + skipped.length,
      processed: jobs.length,
      remaining: remainingCards.length,
      counts: {
        falseNegatives: falseNegatives.length,
        possibles: possibles.length,
        trueNegatives: trueNegatives.length,
        skipped: skipped.length,
      },
      falseNegatives,
      possibles,
      trueNegatives,
      skipped,
      remainingCards,
    },
    confirmed,
  };
}

type BookLoad = () => Promise<{ book: LeadsBook; storage: "redis" | "browser" }>;

/**
 * Dry run unless mode is write.
 * Lookups finish first. Write mode then re-reads under the book lock and sets
 * emailMx true only on a card whose email still matches and whose emailMx is still false.
 * It does not write false and does not change any other field.
 */
export async function runFalseEmailMxRecheck(input: {
  mode?: FalseEmailMxRecheckMode;
  limit?: number;
  lookup?: (host: string) => Promise<{ exchange?: string }[]>;
  load?: BookLoad;
} = {}): Promise<FalseEmailMxRecheckReport> {
  const mode = input.mode ?? "dry-run";
  const loaded = await (input.load ?? loadBook)();
  if (loaded.storage !== "redis") return emptyReport(mode);
  const lookup = input.lookup ?? ((host: string) => resolveMxOverDoh(host, mxLookupFetch()));
  const checked = await recheckFalseEmailMx(loaded.book.companies, { mode, lookup, limit: input.limit });
  if (mode !== "write" || checked.outcomes.length === 0) return checked.report;
  const committed = await commitEmailMxPatches(
    checked.outcomes.map((row) => ({
      id: row.id,
      email: row.email,
      // Yes records a mailbox. Unknown and a clean no do not, and the lock skips a card that is no longer false.
      apply: row.status === "yes"
        ? (company: Company) => ({ ...company, emailMx: true })
        : (company: Company) => ({ ...company, emailMx: false }),
    })),
  );
  return {
    ...checked.report,
    wrote: committed.wrote,
    applied: committed.applied,
    skippedChanged: committed.skippedChanged,
  };
}
