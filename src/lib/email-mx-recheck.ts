/**
 * One-off recheck of cards stored with emailMx false.
 * Dry run is the default. It reads the book and writes nothing.
 * Write mode sets emailMx true only where a mail server was found.
 * The Hunter cron, the build, and deploy do not call this.
 */

import { checkEmailMx, mxLookupFetch, resolveMxOverDoh, type MxStatus } from "./hunter-phase.ts";
import { loadBook, saveBook, type LeadsBook } from "./leads-book.ts";
import { normalizeDomain, type Company } from "./lead-score.ts";

export type FalseEmailMxRecheckMode = "dry-run" | "write";

export type FalseEmailMxCardRef = { id: string; domain: string };

export type FalseEmailMxRecheckReport = {
  mode: FalseEmailMxRecheckMode;
  wrote: boolean;
  considered: number;
  counts: { falseNegatives: number; possibles: number; trueNegatives: number };
  falseNegatives: FalseEmailMxCardRef[];
  possibles: FalseEmailMxCardRef[];
  trueNegatives: FalseEmailMxCardRef[];
};

/** The address to look up. A blank email uses the company domain. */
export function falseMxLookupEmail(company: { email?: string; domain?: string }) {
  const email = (company.email ?? "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  const fromEmail = at >= 0 ? email.slice(at + 1).trim() : "";
  if (fromEmail) return `postmaster@${fromEmail}`;
  const domain = normalizeDomain(company.domain ?? "");
  return domain ? `postmaster@${domain}` : "";
}

export function recheckCliMode(argv: readonly string[]): FalseEmailMxRecheckMode | "conflict" {
  const write = argv.includes("--write");
  const dry = argv.includes("--dry-run");
  if (write && dry) return "conflict";
  return write ? "write" : "dry-run";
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
    considered: 0,
    counts: { falseNegatives: 0, possibles: 0, trueNegatives: 0 },
    falseNegatives: [],
    possibles: [],
    trueNegatives: [],
  };
}

/**
 * Classify every emailMx false card.
 * Dry run returns the same card objects. Write copies a card only to set true.
 * Unknown and a clean no are left false. Nothing here clears an email.
 */
export async function recheckFalseEmailMx<T extends Company>(
  companies: readonly T[],
  input: { mode?: FalseEmailMxRecheckMode; lookup: (host: string) => Promise<{ exchange?: string }[]> },
): Promise<{ companies: T[]; report: FalseEmailMxRecheckReport }> {
  const mode = input.mode ?? "dry-run";
  const falseNegatives: FalseEmailMxCardRef[] = [];
  const possibles: FalseEmailMxCardRef[] = [];
  const trueNegatives: FalseEmailMxCardRef[] = [];
  const next: T[] = [];
  for (const company of companies) {
    if (company.emailMx !== false) {
      next.push(company);
      continue;
    }
    const probe = falseMxLookupEmail(company);
    const status: MxStatus = probe ? await checkEmailMx(probe, input.lookup) : "unknown";
    const ref = cardRef(company);
    if (status === "yes") {
      falseNegatives.push(ref);
      next.push(mode === "write" ? { ...company, emailMx: true } : company);
    } else if (status === "no") {
      trueNegatives.push(ref);
      next.push(company);
    } else {
      possibles.push(ref);
      next.push(company);
    }
  }
  return {
    companies: next,
    report: {
      mode,
      wrote: false,
      considered: falseNegatives.length + possibles.length + trueNegatives.length,
      counts: {
        falseNegatives: falseNegatives.length,
        possibles: possibles.length,
        trueNegatives: trueNegatives.length,
      },
      falseNegatives,
      possibles,
      trueNegatives,
    },
  };
}

type BookLoad = () => Promise<{ book: LeadsBook; storage: "redis" | "browser" }>;

/** Dry run unless mode is write. Write saves only when at least one false negative was confirmed. */
export async function runFalseEmailMxRecheck(input: {
  mode?: FalseEmailMxRecheckMode;
  lookup?: (host: string) => Promise<{ exchange?: string }[]>;
  load?: BookLoad;
  save?: (book: LeadsBook) => Promise<void>;
} = {}): Promise<FalseEmailMxRecheckReport> {
  const mode = input.mode ?? "dry-run";
  const loaded = await (input.load ?? loadBook)();
  if (loaded.storage !== "redis") return emptyReport(mode);
  const lookup = input.lookup ?? ((host: string) => resolveMxOverDoh(host, mxLookupFetch()));
  const checked = await recheckFalseEmailMx(loaded.book.companies, { mode, lookup });
  if (mode !== "write" || checked.report.counts.falseNegatives === 0) return checked.report;
  const save = input.save ?? (async (book: LeadsBook) => {
    await saveBook(book);
  });
  await save({ ...loaded.book, companies: checked.companies });
  return { ...checked.report, wrote: true };
}
