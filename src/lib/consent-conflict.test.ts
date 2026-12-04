import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  consentFacts,
  consentMigrationWriteRefused,
  consentRecordHash,
  differingConsentFields,
  scanConsentMigration,
} from "./consent-conflict.ts";
import { ConsentConflictPanel } from "./consent-conflict-view.ts";
import { resolveLeadConsentConflict } from "./lead-consent-desk-server.ts";
import { resolveConsentConflictRecord } from "./lead-consent-write.ts";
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
    narrows,
    events: [],
  };
}

describe("CO-15 consent conflicts", { concurrency: 1 }, () => {
  const previous = process.env.STAFF_SESSION_SECRET;
  afterEach(() => {
    useRedisClientForTests(null);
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
    const before = JSON.stringify([stamped, legacy, replaced]);
    const report = scanConsentMigration([stamped, legacy, replaced]);
    assert.equal(JSON.stringify([stamped, legacy, replaced]), before);
    assert.equal(report.write, false);
    assert.equal(report.stamped, 2);
    assert.equal(report.legacy, 1);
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
    const still = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(still?.companies[0]?.consentConflicts?.[0]?.events.length, 1);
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
      consentConflicts: [conflict(["state"], false)],
    };
    const html = renderToStaticMarkup(createElement(ConsentConflictPanel, { company, onResolved: () => undefined }));
    assert.match(html, /Send blocked: consent conflict/);
    assert.match(html, /Human record/);
    assert.match(html, /Archer finding/);
    assert.match(html, /https:\/\/other\.example\/team/);
    assert.match(html, /No unsolicited email\./);
    assert.match(html, /desk@unearthself\.xyz/);
    assert.match(html, /Reason/);
    assert.match(html, /disabled=""/);
    assert.equal(html.includes("Force send"), false);
    assert.equal(html.includes("override"), false);
  });
});
