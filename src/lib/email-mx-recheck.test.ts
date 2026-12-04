import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  falseMxLookupEmail,
  recheckCliMode,
  recheckFalseEmailMx,
  runFalseEmailMxRecheck,
  staffEmailMxRecheckMode,
} from "./email-mx-recheck.ts";
import { emptyBook, type LeadsBook } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";

function card(over: Partial<Company> & Pick<Company, "id" | "domain">): Company {
  return {
    org: "Held Co",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://example.com",
    why: "Research card.",
    buyerName: "Ada North",
    buyerTitle: "Head of People",
    email: "",
    emailSource: "",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: "approved",
    emailMx: false,
    ...over,
  } as Company;
}

const lookedUp: string[] = [];

function lookup(host: string) {
  lookedUp.push(host);
  if (host === "loopio.com") return Promise.resolve([{ exchange: "mail.loopio.com" }]);
  if (host === "pathpoint.com") {
    const error = new Error("timed out");
    (error as { code?: string }).code = "ETIMEOUT";
    return Promise.reject(error);
  }
  return Promise.resolve([]);
}

function book(companies: Company[]): { book: LeadsBook; storage: "redis" } {
  return { book: { ...emptyBook(), companies }, storage: "redis" };
}

test("the one-off recheck dry run reads and the write sets true only for a found mail server", async () => {
  const companies = [
    card({ id: "loopio", domain: "loopio.com", email: "" }),
    card({ id: "pathpoint", domain: "pathpoint.com", email: "ada@pathpoint.com", emailSource: "Apollo" }),
    card({ id: "nomail", domain: "nomail.test", email: "ada@nomail.test", emailSource: "Apollo" }),
    card({ id: "fixture", domain: "gone.example", email: "" }),
    card({ id: "ready", domain: "ready.test", email: "ada@ready.test", emailSource: "Apollo", emailMx: true }),
    card({ id: "open", domain: "open.test", email: "ada@open.test", emailSource: "Apollo", emailMx: undefined }),
  ];
  delete companies[5]?.emailMx;
  const before = JSON.stringify(companies);
  lookedUp.length = 0;
  assert.equal(falseMxLookupEmail(companies[0]!), "postmaster@loopio.com");
  assert.equal(falseMxLookupEmail(companies[1]!), "postmaster@pathpoint.com");

  let saves = 0;
  const dry = await runFalseEmailMxRecheck({
    lookup,
    load: async () => book(companies),
    save: async () => {
      saves += 1;
    },
  });
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.wrote, false);
  assert.equal(saves, 0);
  assert.equal(JSON.stringify(companies), before);
  assert.equal(dry.considered, 4);
  assert.deepEqual(dry.counts, { falseNegatives: 1, possibles: 1, trueNegatives: 2 });
  assert.deepEqual(dry.falseNegatives, [{ id: "loopio", domain: "loopio.com" }]);
  assert.deepEqual(dry.possibles, [{ id: "pathpoint", domain: "pathpoint.com" }]);
  assert.deepEqual(dry.trueNegatives, [
    { id: "nomail", domain: "nomail.test" },
    { id: "fixture", domain: "gone.example" },
  ]);
  assert.deepEqual(lookedUp, ["loopio.com", "pathpoint.com", "nomail.test"]);

  const saved: { book: LeadsBook | null } = { book: null };
  const written = await runFalseEmailMxRecheck({
    mode: "write",
    lookup,
    load: async () => book(companies),
    save: async (next) => {
      saves += 1;
      saved.book = next;
    },
  });
  assert.equal(written.mode, "write");
  assert.equal(written.wrote, true);
  assert.equal(saves, 1);
  assert.equal(JSON.stringify(companies), before);
  const stored = new Map((saved.book?.companies ?? []).map((company) => [company.id, company]));
  assert.equal(stored.get("loopio")?.emailMx, true);
  assert.equal(stored.get("loopio")?.email, "");
  assert.equal(stored.get("pathpoint")?.emailMx, false);
  assert.equal(stored.get("pathpoint")?.email, "ada@pathpoint.com");
  assert.equal(stored.get("nomail")?.emailMx, false);
  assert.equal(stored.get("nomail")?.email, "ada@nomail.test");
  assert.equal(stored.get("fixture")?.emailMx, false);
  assert.equal(stored.get("ready")?.emailMx, true);
  assert.equal(Object.hasOwn(stored.get("open") ?? {}, "emailMx"), false);

  const none = await recheckFalseEmailMx(
    [card({ id: "ready", domain: "ready.test", emailMx: true })],
    { mode: "write", lookup },
  );
  assert.equal(none.report.wrote, false);
  assert.equal(none.report.counts.falseNegatives, 0);
  assert.equal(none.companies[0]?.emailMx, true);
});

test("the recheck defaults to a dry run and nothing in the cron calls it", () => {
  assert.equal(recheckCliMode([]), "dry-run");
  assert.equal(recheckCliMode(["--dry-run"]), "dry-run");
  assert.equal(recheckCliMode(["--write"]), "write");
  assert.equal(recheckCliMode(["--dry-run", "--write"]), "conflict");
  assert.equal(staffEmailMxRecheckMode("GET", { mode: "write" }), "dry-run");
  assert.equal(staffEmailMxRecheckMode("POST", {}), "dry-run");
  assert.equal(staffEmailMxRecheckMode("POST", { mode: "dry-run" }), "dry-run");
  assert.equal(staffEmailMxRecheckMode("POST", { mode: "write" }), "write");

  const hunter = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../routes/api.hunter.staff.email-mx-recheck.ts", import.meta.url), "utf8");
  const script = readFileSync(new URL("../../scripts/recheck-false-email-mx.ts", import.meta.url), "utf8");
  assert.equal(hunter.includes("runFalseEmailMxRecheck"), false);
  assert.equal(hunter.includes("email-mx-recheck.ts"), false);
  assert.equal(cron.includes("runFalseEmailMxRecheck"), false);
  assert.equal(cron.includes("/api/hunter/staff/email-mx-recheck"), false);
  assert.match(route, /await requireStaffSession\(\)/);
  assert.match(route, /staffEmailMxRecheckMode/);
  assert.match(script, /recheckCliMode/);
  assert.match(script, /--write/);
});
