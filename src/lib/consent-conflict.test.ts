import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  appendConfirmation,
  appendConflict,
  conflictFromFinding,
  conflictStatus,
  consentFacts,
  consentHashPayload,
  consentMigrationWriteRefused,
  consentRecordHash,
  CONSENT_REASON_MAX,
  differingConsentFields,
  legacyUnstamped,
  readConsentConflicts,
  scanConsentMigration,
  sendBlockedByConflict,
} from "./consent-conflict.ts";
import { ConsentConflictPanel, deskDate, OPT_OUT_DNC_LINE, skippedConsentCardsLine } from "./consent-conflict-view.ts";
import { resolveLeadConsentConflict } from "./lead-consent-desk-server.ts";
import {
  CONSENT_STAFF_RECORD,
  resolveConsentConflictRecord,
  useConsentClockForTests,
  writeStampedCardConsent,
} from "./lead-consent-write.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import type { Company, LeadConsent } from "./lead-score.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";
import { STAFF_EMAIL } from "./staff.ts";

const SECRET = "s".repeat(32);

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  return {
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, opts);
      return "OK";
    },
    async del(key: string) {
      values.delete(key);
      return 1;
    },
    async eval(script: string, keys: string[] = [], args: string[] = []) {
      return evalBookScript(script, keys, args, lock);
    },
  };
}

function card(consent: LeadConsent): Company {
  return {
    id: "ada",
    org: "Northwind",
    domain: "northwind.example",
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
    emailSource: "https://northwind.example/team",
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
    consent,
  };
}

const human: LeadConsent = {
  country: "Canada",
  emailSource: "https://northwind.example/team",
  checkedOn: "2026-12-01",
  noUnsolicitedStatement: "yes",
  roleFit: "People Lead books team offsites.",
  recordedAt: "2026-12-02T15:00:00.000Z",
  writer: STAFF_EMAIL,
};

function conflict(fields: string[], narrows: boolean) {
  return {
    id: "c1",
    cardId: "ada",
    openedAt: "2026-12-04T18:00:00.000Z",
    findingId: "p1",
    humanRecordedAt: human.recordedAt ?? "",
    humanHash: consentRecordHash(human),
    fields,
    human: consentFacts(human, false),
    finding: consentFacts({ ...human, emailSource: "https://archer.example/published" } as LeadConsent, false),
    narrows,
    events: [],
  };
}

describe("CO-15 consent conflicts", { concurrency: 1 }, () => {
  const previous = process.env.STAFF_SESSION_SECRET;
  afterEach(() => {
    useRedisClientForTests(null);
    useConsentClockForTests(null);
    if (previous == null) delete process.env.STAFF_SESSION_SECRET;
    else process.env.STAFF_SESSION_SECRET = previous;
  });

  test("a differing finding opens a conflict whether or not it narrows, and a match does not", () => {
    const narrowing = differingConsentFields(
      consentFacts(human, false),
      consentFacts({ ...human, noUnsolicitedStatement: "no" }, false),
    );
    assert.deepEqual(narrowing, ["noUnsolicitedStatement"]);
    const stateOnly = differingConsentFields(
      consentFacts({ country: "United States", state: "Colorado", recordedAt: human.recordedAt, writer: "staff" }, false),
      consentFacts({ country: "United States", state: "Texas" }, false),
    );
    assert.deepEqual(stateOnly, ["state"]);
    const same = differingConsentFields(
      consentFacts(human, false),
      consentFacts({ ...human, checkedOn: "2026-12-03", roleFit: "Different words." }, false),
    );
    assert.deepEqual(same, []);
  });

  test("migration does not rewrite recordedAt, and a legacy record is only reported", () => {
    const stamped = card(human);
    const legacy = card({
      country: "Canada",
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
    });
    const replaced = card({
      ...human,
      writer: "archer",
      history: [{ country: "Canada", checkedOn: "2026-11-01", noUnsolicitedStatement: "yes", roleFit: "Old.", writer: "staff" }],
    });
    const blankWriter = card({
      ...human,
      history: [
        { country: "Canada", roleFit: "No writer." },
        { country: "Canada", roleFit: "Named.", writer: "staff" },
      ],
    });
    const rows = [stamped, legacy, replaced, blankWriter];
    const before = JSON.stringify(rows);
    const report = scanConsentMigration(rows);
    assert.equal(JSON.stringify(rows), before);
    assert.equal(report.write, false);
    assert.equal(report.stamped, 3);
    assert.equal(report.legacy, 1);
    assert.equal(report.historyWithoutWriter, 1);
    assert.deepEqual(report.wouldMarkMigrated, ["ada"]);
    assert.equal(report.archerAfterStaff, 1);
    assert.equal(legacy.consent?.recordedAt, undefined);
    assert.equal(stamped.consent?.recordedAt, "2026-12-02T15:00:00.000Z");
    assert.deepEqual(consentMigrationWriteRefused(), {
      ok: false,
      error: "Migration write waits for Chris. This run does not write.",
    });
  });

  test("resolve appends an event, and Archer or a blank reason is refused", async () => {
    process.env.STAFF_SESSION_SECRET = SECRET;
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const company = {
      ...card(human),
      consentPendingReview: [
        {
          id: "p1",
          sourceUrl: "https://other.example/team",
          quote: "No unsolicited email.",
          checkedOn: "2026-12-04",
          recordedAt: "2026-12-04T18:00:00.000Z",
          writer: "archer" as const,
          narrows: true,
        },
      ],
      consentConflicts: [conflict(["emailSource"], true)],
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [company] });
    const archer = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "Archer must not close this.",
      writer: "archer",
    });
    assert.equal(archer.ok, false);
    const blank = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "   ",
      writer: STAFF_EMAIL,
    });
    assert.equal(blank.ok, false);
    const resolved = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "The page still publishes the address.",
      writer: STAFF_EMAIL,
    });
    assert.equal(resolved.ok, true);
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const saved = stored?.companies[0];
    assert.deepEqual(saved?.consent, human);
    assert.equal(saved?.consentConflicts?.length, 1);
    assert.equal(saved?.consentConflicts?.[0]?.fields.join(), "emailSource");
    assert.equal(saved?.consentConflicts?.[0]?.events.length, 1);
    assert.equal(saved?.consentConflicts?.[0]?.events[0]?.resolvedBy, STAFF_EMAIL);
    assert.equal(saved?.consentPendingReview?.length, 1);
    const again = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "new staff check",
      reason: "Second pass.",
      writer: STAFF_EMAIL,
    });
    assert.equal(again.ok, false);
    assert.equal(again.ok ? "" : again.error, "Already resolved.");
    const still = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(still?.companies[0]?.consentConflicts?.[0]?.events.length, 1);
    assert.equal(still?.companies[0]?.consent?.history, undefined);
    const withHistory = {
      ...company,
      consent: { ...human, history: [{ country: "Canada" as const, roleFit: "Earlier." }] },
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [withHistory] });
    const kept = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "History stays.",
      writer: STAFF_EMAIL,
    });
    assert.equal(kept.ok, true);
    const afterHistory = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(afterHistory?.companies[0]?.consent?.history?.length, 1);
    assert.equal(afterHistory?.companies[0]?.consentConflicts?.[0]?.events.length, 1);
  });

  test("a malformed event list is not resolved, and the hash is SHA-256 of the full record", () => {
    assert.equal(conflictStatus({ events: "x" }), "unreadable");
    assert.equal(conflictStatus({ events: [null] }), "open");
    assert.equal(conflictStatus({ events: { length: 1 } as unknown as never[] }), "unreadable");
    assert.equal(conflictStatus({ events: [{}] }), "open");
    assert.equal(
      conflictStatus({
        events: [{ resolvedBy: "archer", resolvedAt: "2026-12-04T18:00:00.000Z", resolution: "keep human record", reason: "no" }],
      }),
      "open",
    );
    assert.equal(sendBlockedByConflict({ consentConflicts: [{ ...conflict(["state"], false), events: "x" }] }), true);
    assert.equal(consentRecordHash(human), createHash("sha256").update(consentHashPayload(human)).digest("hex"));
    assert.notEqual(consentRecordHash(human), consentRecordHash({ ...human, roleFit: "A different line." }));
    assert.notEqual(consentRecordHash(human), consentRecordHash({ ...human, checkedOn: "2026-11-01" }));
    assert.notEqual(
      consentRecordHash(human),
      consentRecordHash({ ...human, history: [{ country: "Canada", roleFit: "Earlier." }] }),
    );
    assert.equal(deskDate("2026-12-02T15:00:00.000Z").replace(/\u202f/g, " "), "Dec 2, 2026, 8:00 AM MST");
  });

  test("an unauthenticated resolve is refused", async () => {
    process.env.STAFF_SESSION_SECRET = SECRET;
    await import("@tanstack/react-start/server");
    const storage = (globalThis as { [key: symbol]: AsyncLocalStorage<{ request: Request; requestUrl: URL }> | undefined })[
      Symbol.for("tanstack-start:event-storage")
    ];
    assert.ok(storage);
    const request = new Request("https://www.unearthself.xyz/admin/leads", { method: "POST" });
    const result = await storage.run({ request, requestUrl: new URL(request.url) }, () =>
      resolveLeadConsentConflict({
        cardId: "ada",
        conflictId: "c1",
        resolution: "keep human record",
        reason: "Because.",
      }),
    );
    assert.deepEqual(result, { ok: false, error: "Unauthorized" });
  });

  test("the blocked card shows both records and requires a reason", () => {
    const company = {
      ...card(human),
      consentPendingReview: [
        {
          id: "p1",
          sourceUrl: "https://other.example/team",
          quote: "No unsolicited email.",
          checkedOn: "2026-12-04",
          recordedAt: "2026-12-04T18:00:00.000Z",
          writer: "archer" as const,
          narrows: false,
        },
      ],
      consentConflicts: [conflict(["emailSource"], false)],
    };
    const html = renderToStaticMarkup(createElement(ConsentConflictPanel, { company, onResolved: () => undefined }));
    assert.match(html, /Northwind: Send blocked: consent conflict/);
    assert.match(html, /Sending is blocked because the human record and the Archer finding disagree/);
    assert.match(html, /Human record/);
    assert.match(html, /Archer finding/);
    assert.match(html, /Published email URL/);
    assert.match(html, /https:\/\/northwind\.example\/team/);
    assert.match(html, /https:\/\/archer\.example\/published/);
    assert.equal(html.includes("Differs"), false);
    assert.match(html, /https:\/\/other\.example\/team/);
    assert.match(html, /No unsolicited email\./);
    assert.match(html, /Archer \(research bot\)/);
    assert.match(html, /Recorded by/);
    assert.match(html, /Keep the human record/);
    assert.match(html, /Start a new staff check/);
    assert.match(html, /Enter a reason to resolve this conflict\./);
    assert.match(html, /aria-required="true"/);
    assert.match(html, /disabled=""/);
    assert.equal(html.includes('checked=""'), false);
    assert.equal(html.includes("Narrows"), false);
    assert.equal(html.includes("pending CO-15"), false);
    assert.equal(html.includes("Force send"), false);
    assert.equal(html.includes("override"), false);
    assert.equal(html.includes("offsites.."), false);
  });

  test("N2b a list length is not a resolution, and N3b checkedOn and roleFit change the hash", () => {
    assert.equal(conflictStatus({ events: { length: 1 } as unknown as never[] }), "unreadable");
    assert.equal(sendBlockedByConflict({ consentConflicts: [{ ...conflict(["emailSource"], false), events: [null] }] }), true);
    const checked = consentRecordHash({ ...human, checkedOn: "2026-11-30" });
    const role = consentRecordHash({ ...human, roleFit: "People Lead books the next offsite." });
    assert.notEqual(checked, consentRecordHash(human));
    assert.notEqual(role, consentRecordHash(human));
  });

  test("a new staff check requires a later staff stamp, and a blank unicode reason is refused", async () => {
    process.env.STAFF_SESSION_SECRET = SECRET;
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const company = { ...card(human), consentConflicts: [conflict(["emailSource"], true)] };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [company] });
    const early = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "new staff check",
      reason: "Staff looked again.",
      writer: STAFF_EMAIL,
    });
    assert.deepEqual(early, { ok: false, error: "Record a new staff check before this resolution." });
    const blank = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "\u200B \u00A0",
      writer: STAFF_EMAIL,
    });
    assert.deepEqual(blank, { ok: false, error: "A reason is required." });
    const kept = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "  The page still matches.\u200B",
      writer: STAFF_EMAIL,
    });
    assert.equal(kept.ok, true);
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(stored?.companies[0]?.consentConflicts?.[0]?.events[0]?.reason, "The page still matches.");
    assert.equal(stored?.companies[0]?.consent?.recordedAt, human.recordedAt);
  });

  test("W7 an identical re-run confirms the resolution, and a changed quote opens a new conflict", () => {
    const finding: LeadConsent = { ...human, emailSource: "https://other.example/team", noUnsolicitedStatement: "no" };
    const draft = {
      findingId: "p1",
      finding,
      findingOptedOut: false,
      humanOptedOut: false,
      narrows: true,
      sourceUrl: "https://other.example/team",
      quote: "The page says no unsolicited email.",
    };
    const opened = conflictFromFinding(card(human), draft, "2026-12-04T18:00:00.000Z");
    assert.ok(opened.conflict?.finding);
    assert.equal(opened.conflict.finding.emailSource, "https://other.example/team");
    assert.equal(opened.conflict.human?.emailSource, "https://northwind.example/team");
    const resolved = {
      ...opened.conflict,
      events: [
        {
          resolvedBy: STAFF_EMAIL,
          resolvedAt: "2026-12-04T19:00:00.000Z",
          resolution: "keep human record" as const,
          reason: "Checked the page.",
        },
      ],
    };
    const company: Company = {
      ...card(human),
      consentConflicts: [resolved],
      consentPendingReview: [
        {
          id: "p1",
          sourceUrl: draft.sourceUrl,
          quote: draft.quote,
          checkedOn: "2026-12-04",
          recordedAt: "2026-12-04T18:00:00.000Z",
          writer: "archer",
          narrows: true,
        },
      ],
    };
    const again = conflictFromFinding(
      company,
      { ...draft, findingId: "p2" },
      "2026-12-05T18:00:00.000Z",
    );
    assert.equal(again.conflict, undefined);
    assert.equal(again.confirmation?.conflictId, resolved.id);
    const otherQuote = conflictFromFinding(
      company,
      { ...draft, findingId: "p3", quote: "A different sentence." },
      "2026-12-05T18:00:00.000Z",
    );
    assert.ok(otherQuote.conflict);
    assert.equal(otherQuote.confirmation, undefined);
    const moved = conflictFromFinding(
      { ...company, consent: { ...human, recordedAt: "2026-12-06T18:00:00.000Z" } },
      { ...draft, findingId: "p4" },
      "2026-12-06T18:00:00.000Z",
    );
    assert.ok(moved.conflict);
    assert.equal(moved.confirmation, undefined);
  });

  test("human opt-out comes from the staff side, not the finding", () => {
    const opened = conflictFromFinding(
      card(human),
      {
        findingId: "p1",
        finding: human,
        findingOptedOut: false,
        humanOptedOut: true,
        narrows: true,
        sourceUrl: "https://northwind.example/team",
        quote: "Still listed.",
      },
      "2026-12-04T18:00:00.000Z",
    );
    assert.deepEqual(opened.conflict?.fields, ["optOut"]);
    assert.equal(opened.conflict?.human?.optOut, true);
    assert.equal(opened.conflict?.finding?.optOut, false);
  });

  test("N8 an unknown resolution is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [{ ...card(human), consentConflicts: [conflict(["emailSource"], false)] }] });
    const unknown = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "force",
      reason: "Because.",
      writer: STAFF_EMAIL,
    });
    assert.deepEqual(unknown, { ok: false, error: "Unknown resolution." });
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(stored?.companies[0]?.consentConflicts?.[0]?.events.length, 0);
    assert.deepEqual(stored?.companies[0]?.consent, human);
  });

  test("append keeps the earlier conflict and the earlier confirmation", () => {
    const first = conflict(["emailSource"], false);
    const second = { ...conflict(["state"], true), id: "c2" };
    const conflicts = appendConflict({ ...card(human), consentConflicts: [first] }, second);
    assert.equal(conflicts.length, 2);
    assert.equal(conflicts[0]?.id, "c1");
    assert.equal(conflicts[1]?.id, "c2");
    const earlier = {
      id: "k1",
      cardId: "ada",
      at: "2026-12-04T18:00:00.000Z",
      findingId: "p0",
      humanRecordedAt: human.recordedAt ?? "",
      humanHash: consentRecordHash(human),
    };
    const later = { ...earlier, id: "k2", findingId: "p9" };
    const confirmations = appendConfirmation({ ...card(human), consentConfirmations: [earlier] }, later);
    assert.equal(confirmations.length, 2);
    assert.equal(confirmations[0]?.id, "k1");
    assert.equal(confirmations[1]?.id, "k2");
  });

  test("a blank reason and an unknown resolution do not resolve a conflict", () => {
    const staff = { resolvedBy: STAFF_EMAIL, resolvedAt: "2026-12-04T18:00:00.000Z" };
    assert.equal(conflictStatus({ events: [{ ...staff, resolution: "keep human record", reason: "   " }] }), "open");
    assert.equal(conflictStatus({ events: [{ ...staff, resolution: "force", reason: "Because." }] }), "open");
    assert.equal(conflictStatus({ events: [{ ...staff, resolution: "keep human record", reason: "Because." }] }), "resolved");
  });

  test("a conflict list that is not an array fails closed at the read", () => {
    assert.throws(() => readConsentConflicts({ consentConflicts: "x" }), /unreadable/);
    assert.equal(sendBlockedByConflict({ consentConflicts: { length: 1 } }), true);
    assert.deepEqual(readConsentConflicts({}), []);
    assert.deepEqual(readConsentConflicts({ consentConflicts: undefined }), []);
  });

  test("legacy unstamped is each missing half, and a full stamp is not legacy", () => {
    const { recordedAt, writer, ...fields } = human;
    assert.equal(legacyUnstamped(undefined), false);
    assert.equal(legacyUnstamped({ ...fields, writer }), true);
    assert.equal(legacyUnstamped({ ...fields, recordedAt }), true);
    assert.equal(legacyUnstamped({ ...fields, recordedAt: "", writer }), true);
    assert.equal(legacyUnstamped({ ...fields, recordedAt, writer: "" }), true);
    assert.equal(legacyUnstamped(human), false);
  });

  test("a reason longer than 500 characters is refused and 500 is kept", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [{ ...card(human), consentConflicts: [conflict(["emailSource"], false)] }] });
    const tooLong = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: "a".repeat(CONSENT_REASON_MAX + 1),
      writer: STAFF_EMAIL,
    });
    assert.deepEqual(tooLong, { ok: false, error: "Reason is too long." });
    const capped = "b".repeat(CONSENT_REASON_MAX);
    const kept = await resolveConsentConflictRecord({
      cardId: "ada",
      conflictId: "c1",
      resolution: "keep human record",
      reason: capped,
      writer: STAFF_EMAIL,
    });
    assert.equal(kept.ok, true);
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(stored?.companies[0]?.consentConflicts?.[0]?.events[0]?.reason, capped);
  });

  test("repeating an unresolved identical finding does not open another conflict or pending entry", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card(human)] });
    const finding = { ...human, emailSource: "https://other.example/team" };
    const write = () =>
      writeStampedCardConsent({
        cardId: "ada",
        writer: "archer",
        expectedRecordedAt: null,
        consentFor: () => ({ ok: true, consent: finding }),
        pendingReview: {
          sourceUrl: "https://other.example/team",
          quote: "The same sentence.",
          checkedOn: "2026-12-04",
          narrows: true,
        },
        evidence: { pageUrl: "https://other.example/team", checkedOn: "2026-12-01" },
        conflict: { findingOptedOut: false, humanOptedOut: false, narrows: true },
      });
    const first = await write();
    assert.equal(first.ok, false);
    assert.equal("reason" in first ? first.reason : "", CONSENT_STAFF_RECORD);
    const opened = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const openedCard = opened?.companies[0];
    assert.equal(openedCard?.consentConflicts?.length, 1);
    assert.equal(openedCard?.consentPendingReview?.length, 1);
    const openId = openedCard?.consentConflicts?.[0]?.id;
    const second = await write();
    assert.equal(second.ok, false);
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const saved = stored?.companies[0];
    assert.equal(saved?.consentConflicts?.length, 1);
    assert.equal(saved?.consentConflicts?.[0]?.id, openId);
    assert.equal(saved?.consentPendingReview?.length, 1);
    assert.deepEqual(saved?.consent, human);
    const changed = conflictFromFinding(
      saved ?? card(human),
      {
        findingId: "other",
        finding,
        findingOptedOut: false,
        humanOptedOut: false,
        narrows: true,
        sourceUrl: "https://other.example/team",
        quote: "A different sentence.",
      },
      "2026-12-05T18:00:00.000Z",
    );
    assert.equal(changed.duplicateOpen, undefined);
    assert.ok(changed.conflict);
    useConsentClockForTests(null);
  });

  test("an opt-out conflict on a DNC card does not read as a dispute over the opt-out", () => {
    const facts = consentFacts(human, true);
    const finding = consentFacts(human, false);
    const company = {
      ...card(human),
      consentPendingReview: [
        {
          id: "p-dnc",
          sourceUrl: "https://northwind.example/team",
          quote: "Still listed.",
          checkedOn: "2026-12-04",
          recordedAt: "2026-12-04T18:00:00.000Z",
          writer: "archer" as const,
          narrows: false,
        },
      ],
      consentConflicts: [
        {
          ...conflict(["optOut"], false),
          id: "c-dnc",
          findingId: "p-dnc",
          fields: ["optOut"],
          human: facts,
          finding,
        },
      ],
    };
    const html = renderToStaticMarkup(createElement(ConsentConflictPanel, { company, onResolved: () => undefined }));
    assert.match(html, /Northwind: Send blocked: consent conflict/);
    assert.equal(OPT_OUT_DNC_LINE, "Opt-out on file (DNC). Archer's finding does not check opt-out.");
    assert.match(html, /Opt-out on file \(DNC\)\. Archer(?:'|&#x27;)s finding does not check opt-out\./);
    assert.equal(html.includes(">Yes<"), false);
    assert.equal(html.includes(">No<"), false);
    assert.equal(
      skippedConsentCardsLine([{ name: "Northwind", legacy: false }]),
      "1 card skipped: Northwind. Resolve the consent conflict on each card, then send again.",
    );
    assert.equal(
      skippedConsentCardsLine([
        { name: "Northwind", legacy: false },
        { name: "Range", legacy: false },
      ]),
      "2 cards skipped: Northwind, Range. Resolve the consent conflict on each card, then send again.",
    );
    assert.equal(
      skippedConsentCardsLine([{ name: "Northwind", legacy: true }]),
      "Sending skipped: this card needs a staff consent re-check. Northwind.",
    );
    assert.equal(
      skippedConsentCardsLine([
        { name: "Northwind", legacy: true },
        { name: "Range", legacy: true },
      ]),
      "Sending skipped: these cards need a staff consent re-check. Northwind, Range.",
    );
    assert.equal(
      skippedConsentCardsLine([
        { name: "Northwind", legacy: true },
        { name: "Range", legacy: false },
      ]),
      "1 card skipped: Range. Resolve the consent conflict on each card, then send again. Sending skipped: this card needs a staff consent re-check. Northwind.",
    );
  });

  test("the migration runner only prints the dry-run counts", () => {
    const source = readFileSync(new URL("../../scripts/consent-migration-dry-run.ts", import.meta.url), "utf8");
    assert.match(source, /scanConsentMigration/);
    assert.equal(source.includes("saveBook"), false);
    assert.equal(source.includes("redis.set"), false);
    assert.equal(source.includes("--write"), false);
  });
});
