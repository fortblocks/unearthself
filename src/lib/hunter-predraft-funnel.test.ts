import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { enrichHunterContacts } from "./apollo.ts";
import { NEEDS_RESEARCH_REASON } from "./coco-letter.ts";
import {
  countPredraftBook,
  selectNeedsResearchCompanies,
  selectPredraftCompanies,
} from "./coco-predraft.ts";
import { emptyHunterPredraftFunnel, hunterPredraftFunnelLine, logHunterPredraftFunnel } from "./hunter-predraft-funnel.ts";
import type { OutreachRecord } from "./hunter-outreach.ts";
import type { Company } from "./lead-score.ts";

const TODAY = "2026-12-01";
const WRITE = "w".repeat(32);

function company(over: Partial<Company> = {}): Company {
  return {
    id: over.id ?? "card",
    org: over.org ?? "Northwind Example",
    domain: over.domain ?? `${over.id ?? "card"}.example`,
    city: over.city ?? "Calgary",
    industry: over.industry ?? "energy",
    sizeBand: over.sizeBand ?? "80-800",
    sourceUrl: over.sourceUrl ?? "https://northwind.example/about",
    why: over.why ?? "Desk card.",
    whySources: over.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: over.buyerName ?? "Ada North",
    buyerTitle: over.buyerTitle ?? "People Lead",
    email: over.email ?? "ada@northwind.example",
    emailSource: over.emailSource ?? "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: over.status ?? "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: over.review ?? "unreviewed",
    hunterScore: "hunterScore" in over ? over.hunterScore : 70,
    filedOn: "filedOn" in over ? over.filedOn : TODAY,
    enrichment: "enrichment" in over ? over.enrichment : "enriched",
    contactSource: over.contactSource ?? "Public page",
    place: "place" in over ? over.place : "Calgary, Alberta, Canada",
    hook: "hook" in over
      ? over.hook
      : {
          text: "The about page names a leadership offsite.",
          sourceUrl: "https://northwind.example/about",
          sourceDate: "2026-11-01",
          kind: "offsite",
        },
    signals: over.signals,
    facts: over.facts,
    profileHits: over.profileHits,
    pipeline: over.pipeline,
    cardFlags: over.cardFlags,
    emailMx: over.emailMx,
    cocoDraft: over.cocoDraft,
  };
}

function record(cardId: string, over: Partial<OutreachRecord> = {}): OutreachRecord {
  return { cardId, touches: 0, events: [], ...over };
}

function blankContact(over: Partial<Company>): Company {
  return {
    id: over.id ?? "C-100",
    org: over.org ?? "Acme Alpine",
    domain: over.domain ?? "acme.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://acme.example",
    why: "Research card.",
    buyerName: "",
    buyerTitle: "",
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
    ...over,
  };
}

describe("hunter predraft funnel counts", { concurrency: 1 }, () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;

  beforeEach(() => {
    process.env.HUNTER_WRITE_TOKEN = WRITE;
  });

  afterEach(() => {
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  });

  test("counts add up per gate on a fixture book", () => {
    const longHook = Array.from({ length: 6 }, () => "The public page says the firm inspects pipelines for its crews across Alberta.").join(" ");
    const outsideLookback = company({ id: "outside-lookback", filedOn: "2026-11-24" });
    const outsideLookbackAgain = company({ id: "outside-again", filedOn: "2026-11-01", org: "Second Old" });
    const noScore = company({ id: "no-score", hunterScore: undefined });
    const skipped = company({ id: "skipped", review: "skipped" });
    const expired = company({ id: "expired", review: "expired-unreviewed" });
    const notContactReady = company({ id: "not-ready", buyerName: "", email: "", enrichment: "not-enriched" });
    const notOnDesk = company({ id: "off-desk", place: "Berlin, Germany", city: "Elsewhere" });
    const needsResearch = company({ id: "needs-research" });
    const blocked = company({ id: "blocked", pipeline: "lost" });
    const rejected = company({ id: "rejected" });
    const sent = company({ id: "sent" });
    const hasDraft = company({ id: "has-draft" });
    const unsourced = company({ id: "unsourced", hook: undefined, signals: [], facts: [], profileHits: [] });
    const noCompany = company({ id: "no-company", org: "   ", hook: undefined, signals: [], facts: [], profileHits: [] });
    const letterFailed = company({
      id: "letter-failed",
      org: "Affinity Bridge",
      hook: { text: longHook, sourceUrl: "https://affinity.example/about", sourceDate: "2026-11-01", kind: "offsite" },
      signals: [],
    });
    const voiceFailed = company({
      id: "voice-failed",
      hook: {
        text: "The about page names a synergy offsite.",
        sourceUrl: "https://northwind.example/about",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    const draftable = company({ id: "draftable" });
    const lookback = company({ id: "lookback", filedOn: "2026-11-25" });
    const checked = company({ id: "checked", cocoDraft: "checked" });
    const answered = company({ id: "answered", cocoDraft: "drafted" });
    const companies = [
      outsideLookback,
      outsideLookbackAgain,
      noScore,
      skipped,
      expired,
      notContactReady,
      notOnDesk,
      needsResearch,
      blocked,
      rejected,
      sent,
      hasDraft,
      unsourced,
      noCompany,
      letterFailed,
      voiceFailed,
      draftable,
      lookback,
      checked,
      answered,
    ];
    const records = new Map<string, OutreachRecord>([
      [needsResearch.id, record(needsResearch.id, { draftSkipped: { reason: NEEDS_RESEARCH_REASON, touch: 1, at: "2026-12-01T00:00:00.000Z" } })],
      [rejected.id, record(rejected.id, { draftRejected: { at: "2026-12-01T00:00:00.000Z", check: "em-dash" } })],
      [sent.id, record(sent.id, { touches: 1 })],
      [hasDraft.id, record(hasDraft.id, { drafts: { "1": { subject: "A note", body: "Hello from Drumheller." } } })],
    ]);
    const counts = countPredraftBook(companies, records, [], TODAY);
    const ready = selectPredraftCompanies(companies, records, [], TODAY);
    const research = selectNeedsResearchCompanies(companies, records, [], TODAY);
    const gates = [
      counts.outsideLookback,
      counts.checked,
      counts.noScore,
      counts.skipped,
      counts.expired,
      counts.notContactReady,
      counts.notOnDesk,
      counts.needsResearch,
      counts.cocoAlreadyAnswered,
      counts.cocoBlockReasons,
      counts.rejected,
      counts.sent,
      counts.hasDraft,
      counts.unsourced,
      counts.letterFailed,
      counts.voiceFailed,
    ];
    assert.equal(counts.predraftConsidered, companies.length);
    assert.equal(gates.reduce((sum, n) => sum + n, 0) + ready.length, counts.predraftConsidered);
    assert.equal(counts.outsideLookback, 2);
    assert.equal(counts.checked, 1);
    assert.equal(counts.cocoAlreadyAnswered, 1);
    assert.equal(counts.noScore, 1);
    assert.equal(counts.skipped, 1);
    assert.equal(counts.expired, 1);
    assert.equal(counts.notContactReady, 1);
    assert.equal(counts.notOnDesk, 1);
    assert.equal(counts.needsResearch, 1);
    assert.equal(counts.cocoBlockReasons, 1);
    assert.equal(counts.rejected, 1);
    assert.equal(counts.sent, 1);
    assert.equal(counts.hasDraft, 1);
    assert.equal(counts.unsourced, 1);
    assert.equal(counts.letterFailed, 1);
    assert.equal(counts.voiceFailed, 1);
    assert.equal(counts.unsourced + counts.letterFailed + counts.voiceFailed, research.length);
    assert.deepEqual(ready.map((card) => card.id), ["draftable", "unsourced", "lookback"]);
    assert.deepEqual(research.map((card) => card.id).sort(), ["letter-failed", "no-company", "voice-failed"]);

    const line = emptyHunterPredraftFunnel(TODAY);
    Object.assign(line, counts);
    const printed = hunterPredraftFunnelLine(line);
    const logged = JSON.stringify(printed);
    assert.equal(logged.includes("ada@"), false);
    assert.equal(logged.includes("Northwind"), false);
    assert.equal(logged.includes("Ada"), false);
    assert.equal(logged.includes(longHook.slice(0, 40)), false);
    assert.deepEqual(Object.keys(printed), [
      "funnel",
      "day",
      "filed",
      "apolloSearched",
      "apolloNoPerson",
      "notBuyer",
      "revealed",
      "verifiedEmail",
      "contactReady",
      "predraftConsidered",
      "outsideLookback",
      "checked",
      "noScore",
      "skipped",
      "expired",
      "notContactReady",
      "notOnDesk",
      "needsResearch",
      "cocoAlreadyAnswered",
      "cocoBlockReasons",
      "rejected",
      "sent",
      "hasDraft",
      "unsourced",
      "letterFailed",
      "voiceFailed",
      "capped",
      "drafted",
      "cocoWoken",
      "rewakeCandidates",
      "rewakeWoken",
      "rewakeSkippedChecked",
      "rewakeSkippedSent",
      "rewakeSkippedOptedOut",
      "rewakeSkippedDnc",
      "rewakeSkippedArchived",
      "rewakeSkippedBlocked",
      "rewakeSkippedAlready",
      "rewakeSkippedFailed",
    ]);
    assert.equal(printed.funnel, "hunter-predraft");
    assert.equal(printed.day, TODAY);
    assert.equal(printed.predraftConsidered, companies.length);
  });

  test("apollo search counts add up on a fixture book", async () => {
    const empty = blankContact({ id: "empty", org: "Empty Co", domain: "empty.example" });
    const buyerNo = blankContact({ id: "no-buyer", org: "No Buyer Co", domain: "nobuyer.example" });
    const verified = blankContact({ id: "verified", org: "Verified Co", domain: "verified.example" });
    const result = await enrichHunterContacts({
      companies: [empty, buyerNo, verified],
      domains: [empty.domain, buyerNo.domain, verified.domain],
      today: TODAY,
      revealsUsed: 0,
      cap: 48,
      apiKey: "test-key-should-not-leak",
      limit: 8,
      judgeContact: async (input) => {
        const buyer = input.domain !== buyerNo.domain;
        return { ok: true, judgment: { buyer, confidence: "high", reason: buyer ? "Buys retreats." : "Does not buy.", model: "test" } };
      },
      fetchImpl: async (url) => {
        if (url.includes("/people/match")) {
          return Response.json({
            person: {
              id: "person-1",
              name: "Jordan Blake",
              title: "Head of People",
              email: "jordan.blake@verified.example",
              email_status: "verified",
              updated_at: "2026-06-01T12:00:00.000Z",
              organization: { name: "Verified Co", primary_domain: "verified.example" },
            },
          });
        }
        if (url.includes("empty.example")) return Response.json({ people: [] });
        return Response.json({
          people: [{ id: "person-1", first_name: "Jordan", title: "Head of People", has_email: true, organization: { name: "Verified Co" } }],
        });
      },
    });
    assert.equal(result.searches, result.apolloNoPerson + result.notBuyer + result.reveals);
    assert.equal(result.apolloNoPerson, 1);
    assert.equal(result.notBuyer, 1);
    assert.equal(result.reveals, 1);
    assert.equal(result.verifiedEmails, 1);
    const line = emptyHunterPredraftFunnel(TODAY);
    line.filed = 3;
    line.apolloSearched = result.searches;
    line.apolloNoPerson = result.apolloNoPerson;
    line.notBuyer = result.notBuyer;
    line.revealed = result.reveals;
    line.verifiedEmail = result.verifiedEmails;
    line.contactReady = result.companies.filter((card) => card.email.trim()).length;
    assert.equal(line.apolloSearched, line.apolloNoPerson + line.notBuyer + line.revealed);
    assert.equal(line.verifiedEmail, 1);
    assert.equal(line.contactReady, 1);
    const logged = JSON.stringify(hunterPredraftFunnelLine(line));
    assert.equal(logged.includes("jordan.blake"), false);
    assert.equal(logged.includes("test-key"), false);
  });

  test("the funnel log is one count line", () => {
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    try {
      const funnel = emptyHunterPredraftFunnel(TODAY);
      funnel.filed = 4;
      funnel.drafted = 1;
      funnel.cocoWoken = 1;
      logHunterPredraftFunnel(funnel);
    } finally {
      console.info = original;
    }
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0] ?? "{}") as { funnel?: string; day?: string; filed?: number; drafted?: number; cocoWoken?: number };
    assert.equal(parsed.funnel, "hunter-predraft");
    assert.equal(parsed.day, TODAY);
    assert.equal(parsed.filed, 4);
    assert.equal(parsed.drafted, 1);
    assert.equal(parsed.cocoWoken, 1);
  });
});
