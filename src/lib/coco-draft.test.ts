import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import {
  COCO_DRAFT_RETURN,
  advanceCocoDraft,
  cardHasNothingSourced,
  deskCocoCues,
  hasCompletedCocoDraft,
  cardsStoppedWith,
  leadAsideFromActive,
  leadConfirmedSent,
  leadOnActiveDesk,
  leadOnDefaultView,
  leadStoppedOnDesk,
  leadWaitingOnCoco,
  withDoNotContactBlock,
} from "./coco-draft.ts";
import { setCocoDraftStatus } from "./coco-draft-server.ts";
import { cocoLetter } from "./coco-letter.ts";
import { cocoBlockCopy } from "./outreach-desk.ts";
import { handleOutreach, HUNTER_OUTREACH_KEY, wakeCocoDraft, type OutreachRecord } from "./hunter-outreach.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { applyReviewExpiry } from "./hunter-phase.ts";
import {
  ARCHIVE_BACKUP_PREFIX,
  archiveUnreviewedBeforeToday,
  countArchiveBacklog,
} from "./lead-archive.ts";
import { CONSENT_LOG_REMOVAL_REFUSED } from "./consent-conflict.ts";
import { mergeRemoveNoDraft, removeCardsWithNoCocoDraft, removeNoDraftEligible } from "./lead-remove.ts";
import { emptyBook, LEADS_KEY, LEADS_LOCK_KEY, useRedisClientForTests, type LeadsBook, type LeadsRedis } from "./leads-book.ts";
import { redisLockStore } from "./redis-fake.ts";
import { expiredUnreviewedAlarmCount } from "./leads-hunter.ts";
import type { Company } from "./lead-score.ts";

const TODAY = "2026-11-30";
const YESTERDAY = "2026-11-29";
const WRITE = "w".repeat(32);

function card(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? `Org ${partial.id}`,
    domain: partial.domain ?? `${partial.id}.example.com`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: "80-800",
    sourceUrl: "https://example.com/about",
    why: partial.why ?? "A public page.",
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: "People Lead",
    email: partial.email ?? `ada@${partial.id}.example.com`,
    emailSource: "https://example.com/contact",
    place: partial.place ?? "Calgary, Alberta, Canada",
    consent:
      "consent" in partial
        ? partial.consent
        : {
            country: "Canada",
            publishedEmailUrl: "https://example.com/contact",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People lead for the team a retreat is offered to.",
            recordedAt: "2026-12-02T15:00:00.000Z",
            writer: "desk@unearthself.xyz",
          },
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "unreviewed",
    filedOn: partial.filedOn,
    pipeline: partial.pipeline ?? "",
    archivedOn: partial.archivedOn,
    cocoDraft: partial.cocoDraft,
    hook: partial.hook,
    signals: partial.signals,
    facts: partial.facts,
    profileHits: partial.profileHits,
  };
}

function memoryRedis(
  mutateOnSecondBookRead?: (book: LeadsBook) => LeadsBook,
  onBookLock?: (values: Map<string, unknown>) => void,
) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, unknown>>();
  const written: string[] = [];
  const deleted: string[] = [];
  let bookReads = 0;
  const redis = {
    written,
    deleted,
    hashes,
    async get<T>(key: string): Promise<T | null> {
      if (key === LEADS_KEY && mutateOnSecondBookRead) {
        bookReads += 1;
        const current = values.get(key) as LeadsBook | undefined;
        if (bookReads === 2 && current) {
          const next = mutateOnSecondBookRead(current);
          values.set(key, next);
          return next as T;
        }
      }
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      if (opts?.nx && key === LEADS_LOCK_KEY && onBookLock) onBookLock(values);
      written.push(key);
      values.set(key, value);
      lock.keep(key, opts);
      return "OK";
    },
    async del(key: string) {
      deleted.push(key);
      values.delete(key);
      return 1;
    },
    async incr(key: string) {
      const next = Number(values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
    async decr(key: string) {
      const next = Number(values.get(key) ?? 0) - 1;
      values.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
    },
    async hset(key: string, field: string | Record<string, unknown>) {
      const hash = hashes.get(key) ?? {};
      if (field && typeof field === "object") Object.assign(hash, field);
      hashes.set(key, hash);
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async lpush() {
      return 1;
    },
    async ltrim() {
      return "OK";
    },
    async lrange() {
      return [];
    },
  };
  return redis;
}

function record(partial: Partial<OutreachRecord> & { cardId: string }): OutreachRecord {
  return {
    cardId: partial.cardId,
    touches: partial.touches ?? 0,
    events: partial.events ?? [],
    firstSentAt: partial.firstSentAt,
    sendApproved: partial.sendApproved,
    drafts: partial.drafts,
    draftSkipped: partial.draftSkipped,
  };
}

describe("coco draft gate", () => {
  const previous: Record<string, string | undefined> = {};

  afterEach(() => {
    useRedisClientForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("default views show a checked card and anything already sent", () => {
    const pending = card({ id: "pending", cocoDraft: "pending", filedOn: TODAY });
    const drafted = card({ id: "drafted", cocoDraft: "drafted", filedOn: TODAY });
    const checked = card({ id: "checked", cocoDraft: "checked", filedOn: TODAY });
    const approved = card({ id: "approved", review: "approved", cocoDraft: "pending", filedOn: TODAY });
    const sent = card({ id: "sent", pipeline: "sent", cocoDraft: "pending", filedOn: YESTERDAY });
    const bare = card({ id: "bare", filedOn: YESTERDAY });
    const unsourced = card({ id: "empty", org: "EdgeConneX", cocoDraft: "checked", filedOn: TODAY });
    const sourced = card({
      id: "sourced",
      cocoDraft: "checked",
      filedOn: TODAY,
      hook: {
        text: "The team is hiring a people lead this quarter.",
        sourceUrl: "https://example.com/news",
        sourceDate: "2026-11-01",
        kind: "hiring",
      },
    });
    assert.equal(cardHasNothingSourced(unsourced), true);
    assert.equal(cardHasNothingSourced(sourced), false);
    assert.equal(leadOnDefaultView(pending), false);
    assert.equal(leadOnDefaultView(drafted), false);
    assert.equal(leadOnDefaultView(checked), true);
    assert.equal(leadOnDefaultView(approved), false);
    assert.equal(leadOnDefaultView(sent), true);
    assert.equal(leadOnDefaultView(bare), false);
    assert.equal(leadOnDefaultView(unsourced, { needsResearch: true }), false);
    assert.equal(leadOnDefaultView(sourced, { needsResearch: true }), true);
    assert.equal(leadOnDefaultView(unsourced, { needsResearch: true, sent: true }), true);
    assert.equal(leadWaitingOnCoco(pending), true);
    assert.equal(leadWaitingOnCoco(drafted), true);
    assert.equal(leadWaitingOnCoco(bare), true);
    assert.equal(leadWaitingOnCoco(unsourced, { needsResearch: true }), true);
    assert.equal(leadWaitingOnCoco(checked), false);
    assert.equal(leadWaitingOnCoco(approved), true);
    assert.equal(leadWaitingOnCoco(card({ id: "old", review: "expired-unreviewed", cocoDraft: "pending" })), false);
    assert.equal(deskCocoCues({ stage: "draft-ready", stageLabel: "Draft ready", skipNote: "" }).sendApproved, false);
    assert.equal(deskCocoCues({ stage: "draft-skipped", stageLabel: "Needs research", skipNote: "Needs research" }).needsResearch, true);
    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.equal(page.includes("Waiting on Coco:"), true);
    assert.equal(page.includes('id="lead-waiting-coco"'), true);
    assert.equal(page.includes("Show cards waiting on Coco"), true);
    assert.equal(page.includes("leadOnActiveDesk"), true);
    assert.equal(page.includes('kicker="This morning"'), true);
    assert.equal(page.includes('kicker="All companies"'), true);
    assert.equal(page.includes("Contact-ready"), true);
    assert.equal(page.includes("Needs research"), true);
    assert.equal(advanceCocoDraft("checked", "pending"), "checked");
    assert.equal(advanceCocoDraft("drafted", "pending"), "drafted");
    assert.equal(advanceCocoDraft("pending", "drafted"), "drafted");
    assert.equal(advanceCocoDraft("drafted", "checked"), "checked");
    assert.equal(advanceCocoDraft("checked", "drafted"), "drafted");
  });

  test("the checked gate is unchanged", () => {
    const source = readFileSync(new URL("./coco-draft.ts", import.meta.url), "utf8");
    assert.equal(source.includes('return company.cocoDraft === "checked"'), true);
    assert.equal(leadOnDefaultView(card({ id: "checked", cocoDraft: "checked", filedOn: TODAY })), true);
    assert.equal(leadOnDefaultView(card({ id: "drafted", cocoDraft: "drafted", filedOn: TODAY })), false);
    assert.equal(leadOnDefaultView(card({ id: "pending", cocoDraft: "pending", filedOn: TODAY })), false);
    assert.equal(advanceCocoDraft("checked", "pending"), "checked");
    assert.equal(advanceCocoDraft("drafted", "pending"), "drafted");
  });

  test("a confirmed send leaves the active desk, and archive stays on its own toggle", () => {
    const off = { showArchived: false, showWaiting: false, showSent: false };
    const sent = card({ id: "sent", pipeline: "sent", cocoDraft: "checked", filedOn: TODAY });
    const replied = card({ id: "replied", pipeline: "replied", cocoDraft: "checked", filedOn: TODAY });
    const booked = card({ id: "booked", pipeline: "booked", cocoDraft: "pending", filedOn: TODAY });
    const won = card({ id: "won", pipeline: "won", cocoDraft: "checked", filedOn: TODAY });
    const checked = card({ id: "checked", cocoDraft: "checked", filedOn: TODAY });
    const noLetter = card({ id: "noletter", cocoDraft: "checked", pipeline: "", filedOn: TODAY });
    const pending = card({ id: "pending", cocoDraft: "pending", filedOn: TODAY });
    const approved = card({ id: "approved", review: "approved", cocoDraft: "pending", filedOn: TODAY });
    const lost = card({ id: "lost", pipeline: "lost", cocoDraft: "checked", filedOn: TODAY });
    const archived = card({ id: "archived", review: "expired-unreviewed", cocoDraft: "checked", filedOn: YESTERDAY });
    const archivedSent = card({
      id: "archived-sent",
      review: "expired-unreviewed",
      pipeline: "sent",
      cocoDraft: "checked",
      filedOn: YESTERDAY,
    });
    const skipped = card({ id: "skipped", review: "skipped", cocoDraft: "checked", filedOn: YESTERDAY });
    const rows = [sent, checked, pending, archived, archivedSent, skipped];
    const shown = (toggles: typeof off) => rows.filter((company) => leadOnActiveDesk(company, {}, toggles)).map((company) => company.id);

    assert.equal(leadConfirmedSent(sent), true);
    assert.equal(leadConfirmedSent(checked), false);
    assert.equal(leadConfirmedSent(noLetter), false);
    assert.equal(leadConfirmedSent(card({ id: "lift", pipeline: "" }), { sent: true }), true);
    assert.equal(leadConfirmedSent(checked, { sendApproved: true }), false);
    assert.equal(leadOnDefaultView(sent), true);
    assert.equal(leadOnDefaultView(checked), true);

    assert.deepEqual(shown(off), ["checked"]);
    assert.deepEqual(shown({ ...off, showSent: true }), ["sent", "checked"]);
    assert.deepEqual(shown({ ...off, showArchived: true }), ["checked", "archived", "archived-sent", "skipped"]);
    assert.deepEqual(shown({ ...off, showWaiting: true }), ["checked", "pending"]);
    assert.deepEqual(shown({ showArchived: true, showWaiting: true, showSent: true }), [
      "sent",
      "checked",
      "pending",
      "archived",
      "archived-sent",
      "skipped",
    ]);

    assert.equal(leadOnActiveDesk(sent, {}, off), false);
    assert.equal(leadOnActiveDesk(replied, {}, off), false);
    assert.equal(leadOnActiveDesk(booked, {}, off), false);
    assert.equal(leadOnActiveDesk(won, {}, off), false);
    assert.equal(leadOnActiveDesk(card({ id: "stage-sent", cocoDraft: "checked", pipeline: "" }), { sent: true }, off), false);
    assert.equal(leadOnActiveDesk(sent, deskCocoCues({ stage: "sent", stageLabel: "Sent, 1 of 3", skipNote: "" }), off), false);
    assert.equal(leadOnActiveDesk(sent, {}, { ...off, showSent: true }), true);
    assert.equal(leadOnActiveDesk(checked, {}, off), true);
    assert.equal(leadOnActiveDesk(noLetter, {}, off), true);
    assert.equal(leadOnActiveDesk(pending, {}, off), false);
    assert.equal(leadOnActiveDesk(pending, {}, { ...off, showWaiting: true }), true);
    assert.equal(leadOnActiveDesk(approved, { sendApproved: true }, off), true);
    assert.equal(leadOnActiveDesk(lost, {}, off), true);
    assert.equal(leadOnActiveDesk(archived, {}, off), false);
    assert.equal(leadOnActiveDesk(skipped, {}, off), false);
    assert.equal(leadOnActiveDesk(archivedSent, {}, off), false);
    assert.equal(leadOnActiveDesk(archived, {}, { ...off, showArchived: true }), true);
    assert.equal(leadOnActiveDesk(skipped, {}, { ...off, showArchived: true }), true);
    assert.equal(leadOnActiveDesk(archivedSent, {}, { ...off, showArchived: true }), true);
    assert.equal(leadOnActiveDesk(archivedSent, {}, { ...off, showSent: true }), false);

    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.equal(page.includes("leadOnActiveDesk"), true);
    assert.equal(page.includes("leadConfirmedSent"), true);
    assert.equal(page.includes('id="lead-sent"'), true);
    assert.equal(page.includes('id="lead-archived"'), true);
    assert.equal(page.includes("leadIsArchived"), true);
  });

  test("not a fit and a do-not-contact stop leave the active desk and count under Archived", () => {
    const off = { showArchived: false, showWaiting: false, showSent: false };
    const line = cocoBlockCopy("do-not-contact");
    const reasons = ["wrong-size", "wrong-sector", "no-retreat-signal", "bad-contact", "duplicate", "other"] as const;
    for (const reason of reasons) {
      const filed = card({ id: reason, review: "skipped", skipReason: reason, cocoDraft: "checked", filedOn: TODAY });
      assert.equal(leadAsideFromActive(filed), true);
      assert.equal(leadOnActiveDesk(filed, {}, off), false);
      assert.equal(leadOnActiveDesk(filed, {}, { ...off, showArchived: true }), true);
    }
    const notFit = card({ id: "not-fit", review: "skipped", skipReason: "wrong-size", cocoDraft: "checked", filedOn: TODAY });
    const person = card({ id: "person", cocoDraft: "checked", email: "ada@person.example", filedOn: TODAY });
    const company = card({ id: "company", cocoDraft: "checked", domain: "company.example", filedOn: TODAY });
    const sibling = card({ id: "sibling", cocoDraft: "checked", domain: "company.example", filedOn: TODAY });
    const other = card({ id: "other-co", cocoDraft: "checked", domain: "other.example", filedOn: TODAY });
    const checked = card({ id: "checked", cocoDraft: "checked", filedOn: TODAY });
    const lost = card({ id: "lost", pipeline: "lost", cocoDraft: "checked", filedOn: TODAY });
    const rows = [notFit, person, company, checked];
    const blockedFor = (company: Company) => (company.id === "person" || company.id === "company" ? [line] : []);
    const aside = rows.filter((company) => leadAsideFromActive(company, blockedFor(company)));
    const shown = (toggles: typeof off) =>
      rows.filter((company) => leadOnActiveDesk(company, {}, toggles, blockedFor(company))).map((company) => company.id);

    assert.equal(aside.length, 3);
    assert.deepEqual(
      aside.map((company) => company.id),
      ["not-fit", "person", "company"],
    );
    assert.deepEqual(shown(off), ["checked"]);
    assert.deepEqual(shown({ ...off, showArchived: true }), ["not-fit", "person", "company", "checked"]);
    assert.deepEqual(shown({ ...off, showSent: true }), ["checked"]);
    assert.deepEqual(shown({ ...off, showWaiting: true }), ["checked"]);
    assert.equal(leadOnActiveDesk(person, {}, off, [line]), false);
    assert.equal(leadOnActiveDesk(company, {}, off, [line]), false);
    assert.equal(leadOnActiveDesk(person, {}, { ...off, showArchived: true }, [line]), true);
    assert.equal(leadOnActiveDesk(company, {}, { ...off, showArchived: true }, [line]), true);
    assert.equal(leadOnActiveDesk(checked, {}, off, []), true);
    assert.equal(leadStoppedOnDesk(lost, [line]), false);
    assert.equal(leadOnActiveDesk(lost, {}, off, [line]), true);
    assert.equal(leadOnDefaultView(checked), true);
    assert.equal(leadOnDefaultView(person), true);

    assert.deepEqual(cardsStoppedWith([person, company, sibling, other], "person", "person"), ["person"]);
    assert.deepEqual(cardsStoppedWith([person, company, sibling, other], "company", "company"), ["company", "sibling"]);
    const once = withDoNotContactBlock({ blocked: [] as readonly string[] });
    const twice = withDoNotContactBlock(once);
    assert.deepEqual(once.blocked, [line]);
    assert.equal(twice, once);

    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    const draft = readFileSync(new URL("./coco-draft.ts", import.meta.url), "utf8");
    assert.equal(page.includes("leadAsideFromActive"), true);
    assert.equal(page.includes("cardsStoppedWith"), true);
    assert.equal(page.includes("onStopped(scope)"), true);
    assert.equal(page.includes('email: scope === "person" ? company.email : ""'), true);
    assert.equal(page.includes('reason: scope === "person" ? "dont-contact" : "unsubscribe"'), true);
    assert.equal(page.includes('review: "skipped", skipReason: reason'), true);
    assert.equal(page.includes('id="lead-archived"'), true);
    assert.equal(draft.includes('return company.cocoDraft === "checked"'), true);
  });

  test("the staff action permanently removes no-draft cards and leaves the rest", async () => {
    const companies = [
      card({ id: "today", org: "EdgeConneX", filedOn: TODAY, cocoDraft: "pending" }),
      card({ id: "old", org: "DHC Communications Inc.", filedOn: YESTERDAY }),
      card({ id: "research", org: "Ayspire", filedOn: TODAY, cocoDraft: "pending" }),
      card({ id: "archived", org: "Kept Archive", review: "expired-unreviewed", archivedOn: YESTERDAY, filedOn: YESTERDAY }),
      card({ id: "skipped", org: "Kept Skip", review: "skipped", filedOn: YESTERDAY }),
      card({ id: "approved", org: "Kept Approved", review: "approved", filedOn: TODAY }),
      card({ id: "piped", org: "Kept Sent", pipeline: "sent", filedOn: YESTERDAY }),
      card({ id: "replied", org: "Kept Reply", pipeline: "replied", filedOn: YESTERDAY }),
      card({ id: "wording", org: "Kept Wording", filedOn: TODAY }),
      card({ id: "touched", org: "Kept Touch", filedOn: YESTERDAY }),
      card({ id: "sent-draft", org: "Kept Sent Draft", filedOn: YESTERDAY }),
      card({ id: "letter", org: "Kept Letter", filedOn: YESTERDAY }),
      card({ id: "checked", org: "Kept Checked", cocoDraft: "checked", filedOn: TODAY }),
      card({ id: "flip", org: "Became Approved", filedOn: TODAY, cocoDraft: "pending" }),
    ];
    const outreach: Record<string, OutreachRecord> = {
      research: record({
        cardId: "research",
        draftSkipped: { reason: "Needs research", touch: 1, at: "2026-11-30T12:00:00.000Z" },
      }),
      wording: record({
        cardId: "wording",
        sendApproved: { eventId: "11111111-1111-4111-8111-111111111111", touch: 1, subject: "Hello", body: "Body", at: "2026-11-30T12:00:00.000Z" },
      }),
      touched: record({ cardId: "touched", touches: 1, firstSentAt: "2026-11-29T12:00:00.000Z" }),
      "sent-draft": record({
        cardId: "sent-draft",
        drafts: { "1": { sent: { subject: "Sent", body: "Gone", at: "2026-11-29T12:00:00.000Z" } } },
      }),
      letter: record({
        cardId: "letter",
        drafts: { "1": { subject: "A different room", body: "Hello from Drumheller.", draftedAt: "2026-11-29T12:00:00.000Z" } },
      }),
    };
    assert.equal(removeNoDraftEligible(companies[0]!, null), true);
    assert.equal(removeNoDraftEligible(companies[3]!, null), false);
    assert.equal(hasCompletedCocoDraft(companies[11]!, outreach.letter?.drafts), true);
    assert.equal(removeNoDraftEligible(companies[11]!, outreach.letter ?? null), false);

    const redis = memoryRedis((book) => ({
      ...book,
      companies: [
        ...book.companies.map((company) => (company.id === "flip" ? { ...company, review: "approved" as const } : company)),
        card({ id: "hunter-new", org: "Added Mid Run", filedOn: TODAY, cocoDraft: "pending" }),
      ],
    }));
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const backupKey = `${ARCHIVE_BACKUP_PREFIX}2026-11-29T120000.000Z`;
    const backup = { at: "2026-11-29T12:00:00.000Z", today: YESTERDAY, cards: [card({ id: "saved", org: "Backup Card" })] };
    await redis.set(backupKey, backup);
    await redis.set(HUNTER_DNC_KEY, [{ domain: "example.com", email: "", reason: "dont-contact" }]);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });
    for (const [id, row] of Object.entries(outreach)) {
      await redis.hset(HUNTER_OUTREACH_KEY, { [id]: JSON.stringify(row) });
    }
    const outreachBefore = JSON.stringify(redis.hashes.get(HUNTER_OUTREACH_KEY));
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    let result: { removed: number; companies: string[] };
    try {
      result = await removeCardsWithNoCocoDraft();
    } finally {
      console.info = original;
    }
    assert.equal(result.removed, 3);
    assert.deepEqual(result.companies, ["EdgeConneX", "DHC Communications Inc.", "Ayspire"]);
    const logged = JSON.parse(lines.find((line) => line.includes("remove-no-draft")) ?? "{}") as {
      removed: number;
      companies: string[];
    };
    assert.equal(logged.removed, 3);
    assert.deepEqual(logged.companies, result.companies);
    const book = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    const ids = book.map((company) => company.id).sort();
    assert.deepEqual(ids, [
      "approved",
      "archived",
      "checked",
      "flip",
      "hunter-new",
      "letter",
      "piped",
      "replied",
      "sent-draft",
      "skipped",
      "touched",
      "wording",
    ]);
    assert.equal(book.find((company) => company.id === "flip")?.review, "approved");
    assert.equal(book.find((company) => company.id === "hunter-new")?.org, "Added Mid Run");
    assert.equal(JSON.stringify(redis.hashes.get(HUNTER_OUTREACH_KEY)), outreachBefore);
    assert.deepEqual(await redis.get(HUNTER_DNC_KEY), [{ domain: "example.com", email: "", reason: "dont-contact" }]);
    assert.deepEqual(await redis.get(backupKey), backup);
    assert.equal(redis.written.some((key) => key.startsWith(ARCHIVE_BACKUP_PREFIX) && key !== backupKey), false);
    assert.equal(redis.deleted.length, 0);
    const api = readFileSync(new URL("./leads-api.ts", import.meta.url), "utf8");
    assert.equal(api.includes("export const removeNoDraftLeads"), false);
    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.equal(page.includes("No Coco draft"), false);
    assert.equal(page.includes("Permanently remove cards with no Coco draft"), false);
    assert.equal(page.includes("This permanently deletes them from the leads book."), false);
  });

  test("a waiting card is not expired backlog and does not ring the alarm", () => {
    const pending = card({ id: "pending", review: "unreviewed", filedOn: "2026-11-20", cocoDraft: "pending" });
    const drafted = card({ id: "drafted", review: "unreviewed", filedOn: "2026-11-20", cocoDraft: "drafted" });
    const checked = card({ id: "checked", review: "unreviewed", filedOn: "2026-11-20", cocoDraft: "checked" });
    const legacy = card({ id: "legacy", review: "unreviewed", filedOn: "2026-11-20" });
    const rows = applyReviewExpiry([pending, drafted, checked, legacy], TODAY, 5);
    assert.equal(rows.expired, 1);
    assert.equal(rows.companies.find((company) => company.id === "pending")?.review, "unreviewed");
    assert.equal(rows.companies.find((company) => company.id === "drafted")?.review, "unreviewed");
    assert.equal(rows.companies.find((company) => company.id === "checked")?.review, "unreviewed");
    assert.equal(rows.companies.find((company) => company.id === "legacy")?.review, "expired-unreviewed");
    const records = new Map<string, OutreachRecord>();
    assert.equal(countArchiveBacklog([pending, drafted, checked, legacy], records, TODAY), 1);
    const stale = card({ id: "stale", review: "expired-unreviewed", filedOn: "2026-11-01", cocoDraft: "pending" });
    assert.equal(expiredUnreviewedAlarmCount([stale, checked]), 0);
    assert.equal(expiredUnreviewedAlarmCount([legacy]), 0);
    assert.equal(
      expiredUnreviewedAlarmCount([card({ id: "open", review: "expired-unreviewed", filedOn: YESTERDAY })]),
      1,
    );
  });

  test("archive still takes a legacy card and leaves a waiting or checked card", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const companies = [
      card({ id: "pending", review: "unreviewed", filedOn: YESTERDAY, cocoDraft: "pending" }),
      card({ id: "checked", review: "unreviewed", filedOn: YESTERDAY, cocoDraft: "checked" }),
      card({ id: "legacy", review: "unreviewed", filedOn: YESTERDAY }),
    ];
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });
    const result = await archiveUnreviewedBeforeToday({ today: TODAY, now: new Date("2026-11-30T18:00:00.000Z") });
    assert.equal(result.archived, 1);
    assert.deepEqual(result.backup.cards.map((company) => company.id).sort(), ["legacy"]);
    const book = await redis.get<LeadsBook>(LEADS_KEY);
    const byId = new Map((book?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(byId.get("pending")?.review, "unreviewed");
    assert.equal(byId.get("pending")?.archivedOn, undefined);
    assert.equal(byId.get("checked")?.review, "unreviewed");
    assert.equal(byId.get("checked")?.archivedOn, undefined);
    assert.equal(byId.get("legacy")?.archivedOn, TODAY);
    assert.equal(result.backupKey.startsWith(ARCHIVE_BACKUP_PREFIX), true);
  });

  test("Hunter filing and the wake set pending, and Coco's draft return sets drafted or checked", async () => {
    previous.HUNTER_WRITE_TOKEN = process.env.HUNTER_WRITE_TOKEN;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const waiting = card({ id: "card-1", org: "Cloudwifi Inc.", filedOn: TODAY });
    const done = card({ id: "card-2", org: "Aviat Networks", filedOn: TODAY, cocoDraft: "checked" });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [waiting, done] });
    await setCocoDraftStatus("card-1", "pending");
    let book = await redis.get<LeadsBook>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "card-1")?.cocoDraft, "pending");
    await wakeCocoDraft("card-2");
    book = await redis.get<LeadsBook>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "card-2")?.cocoDraft, "checked");
    await wakeCocoDraft("card-1");
    book = await redis.get<LeadsBook>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "card-1")?.cocoDraft, "pending");

    const refused = await handleOutreach(
      new Request("https://www.unearthself.xyz/api/hunter/outreach", {
        method: "POST",
        headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
        body: JSON.stringify({
          eventId: randomUUID(),
          cardId: "card-1",
          type: "drafted",
          at: new Date().toISOString(),
          touch: 1,
          subject: "A short note",
          body: "Hello from Drumheller.",
          experimentId: "exp-1",
          variantId: "var-a",
          checked: "yes",
        }),
      }),
    );
    assert.equal(refused.status, 400);
    assert.equal(((await refused.json()) as { field: string }).field, "checked");

    await redis.hset(HUNTER_OUTREACH_KEY, {
      "card-1": JSON.stringify(record({ cardId: "card-1", queue: undefined })),
    });
    const queued = record({
      cardId: "card-1",
      events: [],
    });
    (queued as OutreachRecord & { queue?: { queuedAt: string; queuedBy: string } }).queue = {
      queuedAt: new Date().toISOString(),
      queuedBy: "coco-predraft",
    };
    await redis.hset(HUNTER_OUTREACH_KEY, { "card-1": JSON.stringify(queued) });

    const drafted = await handleOutreach(
      new Request("https://www.unearthself.xyz/api/hunter/outreach", {
        method: "POST",
        headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
        body: JSON.stringify({
          eventId: randomUUID(),
          cardId: "card-1",
          type: "drafted",
          at: new Date().toISOString(),
          touch: 1,
          subject: "A short note",
          body: "Hello from Drumheller.",
          experimentId: "exp-1",
          variantId: "var-a",
        }),
      }),
    );
    assert.equal(drafted.status, 200);
    book = await redis.get<LeadsBook>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "card-1")?.cocoDraft, "drafted");

    const checked = await handleOutreach(
      new Request("https://www.unearthself.xyz/api/hunter/outreach", {
        method: "POST",
        headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
        body: JSON.stringify({
          eventId: randomUUID(),
          cardId: "card-1",
          type: "drafted",
          at: new Date().toISOString(),
          touch: 1,
          subject: "A short note",
          body: "Hello from Drumheller.",
          experimentId: "exp-1",
          variantId: "var-a",
          checked: true,
        }),
      }),
    );
    assert.equal(checked.status, 200);
    book = await redis.get<LeadsBook>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "card-1")?.cocoDraft, "drafted");

    assert.ok(book);
    const stored = book.companies.find((company) => company.id === "card-1");
    assert.ok(stored);
    const sourced = {
      ...stored,
      hook: {
        text: "The team opened a second office in Calgary.",
        sourceUrl: "https://example.com/news",
        sourceDate: "2026-11-01",
        kind: "news",
      },
    };
    await redis.set(LEADS_KEY, {
      ...book,
      companies: (book?.companies ?? []).map((company) => (company.id === "card-1" ? sourced : company)),
    });
    const passing = cocoLetter(sourced);
    assert.ok(passing);
    const passed = await handleOutreach(
      new Request("https://www.unearthself.xyz/api/hunter/outreach", {
        method: "POST",
        headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
        body: JSON.stringify({
          eventId: randomUUID(),
          cardId: "card-1",
          type: "drafted",
          at: new Date().toISOString(),
          touch: 1,
          subject: passing.subject,
          body: passing.body,
          experimentId: "exp-1",
          variantId: "var-a",
        }),
      }),
    );
    assert.equal(passed.status, 200);
    book = await redis.get<LeadsBook>(LEADS_KEY);
    assert.equal(book?.companies.find((company) => company.id === "card-1")?.cocoDraft, "checked");

    const route = readFileSync(new URL("../routes/api.hunter.outreach.ts", import.meta.url), "utf8");
    assert.equal(route.includes("Method: POST"), true);
    assert.equal(route.includes("Route: /api/hunter/outreach"), true);
    assert.equal(route.includes("Header name: Authorization"), true);
    assert.equal(route.includes('"type": "drafted"'), true);
    assert.equal(route.includes('"checked": true'), true);
    assert.equal(COCO_DRAFT_RETURN.method, "POST");
    assert.equal(COCO_DRAFT_RETURN.route, "/api/hunter/outreach");
    assert.equal(COCO_DRAFT_RETURN.authHeader, "Authorization");
    assert.equal(route.includes(WRITE), false);
  });
});

test("a consent log refuses removal and a card with empty logs is still removed", async () => {
  const conflict = card({ id: "conflict", org: "Conflict Co", filedOn: TODAY });
  conflict.consentConflicts = [
    {
      id: "c1",
      cardId: "conflict",
      openedAt: "2026-12-04T18:00:00.000Z",
      findingId: "f",
      humanRecordedAt: "",
      humanHash: "h",
      fields: [],
      narrows: false,
      events: [],
    },
  ];
  const confirmation = card({ id: "confirm", org: "Confirm Co", filedOn: TODAY });
  confirmation.consentConfirmations = [
    { id: "k1", cardId: "confirm", at: "2026-12-04T18:00:00.000Z", findingId: "f", humanRecordedAt: "", humanHash: "h" },
  ];
  const pending = card({ id: "pending-log", org: "Pending Co", filedOn: TODAY });
  pending.consentPendingReview = [
    {
      id: "p1",
      sourceUrl: "https://example.com",
      quote: "A line.",
      checkedOn: "2026-12-01",
      recordedAt: "2026-12-04T18:00:00.000Z",
      writer: "archer",
      narrows: false,
    },
  ];
  const unreadable = card({ id: "unreadable", org: "Unreadable Co", filedOn: TODAY });
  (unreadable as { consentConflicts: unknown }).consentConflicts = "x";
  const clean = card({ id: "clean", org: "Clean Co", filedOn: TODAY });
  const emptyLogs = card({ id: "empty", org: "Empty Co", filedOn: TODAY });
  emptyLogs.consentConflicts = [];
  emptyLogs.consentConfirmations = [];
  emptyLogs.consentPendingReview = [];
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: [conflict, confirmation, pending, unreadable, clean, emptyLogs],
    });
    const result = await removeCardsWithNoCocoDraft();
    assert.equal(result.removed, 2);
    assert.deepEqual([...result.companies].sort(), ["Clean Co", "Empty Co"]);
    assert.equal(result.reason, CONSENT_LOG_REMOVAL_REFUSED);
    assert.equal(
      result.reason,
      "This card was not removed. Its consent conflict, confirmation, or pending-review log is still on file or could not be read.",
    );
    assert.deepEqual([...result.refused].sort(), ["Confirm Co", "Conflict Co", "Pending Co", "Unreadable Co"]);
    const stored = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    assert.deepEqual(stored.map((company) => company.id).sort(), ["confirm", "conflict", "pending-log", "unreadable"]);
    assert.equal(stored.find((company) => company.id === "conflict")?.consentConflicts?.length, 1);
    assert.equal(stored.find((company) => company.id === "confirm")?.consentConfirmations?.length, 1);
    assert.equal(stored.find((company) => company.id === "pending-log")?.consentPendingReview?.length, 1);
    assert.equal((stored.find((company) => company.id === "unreadable") as { consentConflicts?: unknown }).consentConflicts, "x");
  } finally {
    useRedisClientForTests(null);
  }
});

test("0, false, and an empty string refuse removal, and null is still removed", async () => {
  const zero = card({ id: "zero", org: "Zero Co", filedOn: TODAY });
  const flag = card({ id: "flag", org: "False Co", filedOn: TODAY });
  const blank = card({ id: "blank", org: "Blank Co", filedOn: TODAY });
  const emptyValue = card({ id: "null-log", org: "Null Co", filedOn: TODAY });
  (zero as { consentConflicts: unknown }).consentConflicts = 0;
  (flag as { consentConfirmations: unknown }).consentConfirmations = false;
  (blank as { consentPendingReview: unknown }).consentPendingReview = "";
  (emptyValue as { consentConflicts: unknown }).consentConflicts = null;
  (emptyValue as { consentConfirmations: unknown }).consentConfirmations = null;
  (emptyValue as { consentPendingReview: unknown }).consentPendingReview = null;
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [zero, flag, blank, emptyValue] });
    const result = await removeCardsWithNoCocoDraft();
    assert.deepEqual(result.companies, ["Null Co"]);
    assert.equal(result.removed, 1);
    assert.deepEqual([...result.refused].sort(), ["Blank Co", "False Co", "Zero Co"]);
    assert.equal(
      result.reason,
      "This card was not removed. Its consent conflict, confirmation, or pending-review log is still on file or could not be read.",
    );
    const stored = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    assert.deepEqual(stored.map((company) => company.id).sort(), ["blank", "flag", "zero"]);
    assert.equal((stored.find((company) => company.id === "zero") as { consentConflicts?: unknown }).consentConflicts, 0);
    assert.equal((stored.find((company) => company.id === "flag") as { consentConfirmations?: unknown }).consentConfirmations, false);
    assert.equal((stored.find((company) => company.id === "blank") as { consentPendingReview?: unknown }).consentPendingReview, "");
  } finally {
    useRedisClientForTests(null);
  }
});

function raceConflict(cardId: string) {
  return [
    {
      id: "race-conflict",
      cardId,
      openedAt: "2026-12-04T18:00:00.000Z",
      findingId: "f",
      humanRecordedAt: "",
      humanHash: "h",
      fields: ["emailSource"],
      narrows: false,
      events: [],
    },
  ];
}

test("a conflict written between the removal check and the book lock is kept", async () => {
  const raced = card({ id: "raced", org: "Race Co", filedOn: TODAY });
  const redis = memoryRedis(undefined, (values) => {
    const stored = values.get(LEADS_KEY) as LeadsBook | undefined;
    values.set(LEADS_KEY, {
      ...(stored ?? emptyBook()),
      companies: (stored?.companies ?? []).map((company) =>
        company.id === raced.id ? { ...company, consentConflicts: raceConflict(raced.id) } : company,
      ),
    });
  });
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [raced] });
    const result = await removeCardsWithNoCocoDraft();
    assert.equal(result.removed, 0);
    assert.deepEqual(result.companies, []);
    assert.deepEqual(result.refused, ["Race Co"]);
    assert.equal(
      result.reason,
      "This card was not removed. Its consent conflict, confirmation, or pending-review log is still on file or could not be read. Nothing was saved.",
    );
    const stored = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    assert.deepEqual(stored.map((company) => company.id), ["raced"]);
    assert.equal(stored[0]?.consentConflicts?.[0]?.id, "race-conflict");
  } finally {
    useRedisClientForTests(null);
  }
});

test("a locked refusal keeps the cards already refused and says nothing was saved", async () => {
  const logged = card({ id: "logged", org: "Logged Co", filedOn: TODAY });
  logged.consentConflicts = raceConflict(logged.id);
  const raced = card({ id: "raced", org: "Race Co", filedOn: TODAY });
  const redis = memoryRedis(undefined, (values) => {
    const stored = values.get(LEADS_KEY) as LeadsBook | undefined;
    values.set(LEADS_KEY, {
      ...(stored ?? emptyBook()),
      companies: (stored?.companies ?? []).map((company) =>
        company.id === raced.id ? { ...company, consentConflicts: raceConflict(raced.id) } : company,
      ),
    });
  });
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [logged, raced] });
    const result = await removeCardsWithNoCocoDraft();
    assert.equal(result.removed, 0);
    assert.deepEqual(result.companies, []);
    assert.deepEqual([...result.refused].sort(), ["Logged Co", "Race Co"]);
    assert.match(result.reason, /Nothing was saved\./);
    const stored = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    assert.deepEqual(stored.map((company) => company.id).sort(), ["logged", "raced"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a delete rethrows an error that is not a consent-log refusal", async () => {
  const redis = memoryRedis();
  const set = redis.set.bind(redis);
  let bookWrites = 0;
  redis.set = async (key: string, value: unknown, opts?: { nx?: true; ex?: number }) => {
    if (key === LEADS_KEY) {
      bookWrites += 1;
      if (bookWrites > 1) throw new Error("storage failed");
    }
    return set(key, value, opts);
  };
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const clean = card({ id: "clean", org: "Clean Co", filedOn: TODAY });
  try {
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [clean] });
    await assert.rejects(() => removeCardsWithNoCocoDraft(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "storage failed");
      return true;
    });
    const stored = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    assert.deepEqual(stored.map((company) => company.id), ["clean"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("merge keeps a card that was not in the original target set", () => {
  const kept = card({ id: "kept", org: "Kept", filedOn: TODAY, cocoDraft: "pending" });
  const added = card({ id: "added", org: "Added Mid Run", filedOn: TODAY, cocoDraft: "pending" });
  const merged = mergeRemoveNoDraft([kept, added], new Map(), new Set(["kept"]));
  assert.deepEqual(merged.removed.map((company) => company.id), ["kept"]);
  assert.deepEqual(merged.companies.map((company) => company.id), ["added"]);
});
