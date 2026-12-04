import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import { readCocoWakeFailures } from "./coco-wake.ts";
import { COCO_PREDRAFT_BY, HUNTER_OUTREACH_KEY, wakeCocoDraft, type OutreachRecord } from "./hunter-outreach.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { applyReviewExpiry, mergeHunterCompanies } from "./hunter-phase.ts";
import {
  ARCHIVE_BACKUP_PREFIX,
  archiveUnreviewedBeforeToday,
  companiesForLeadLists,
  countArchiveBacklog,
  leadIsArchived,
  readArchiveBackup,
  restoreArchivedFromBackup,
} from "./lead-archive.ts";
import { emptyBook, LEADS_KEY, useRedisClientForTests, type LeadsBook, type LeadsRedis } from "./leads-book.ts";
import { expiredUnreviewedAlarmCount, readHunterDesk } from "./leads-hunter.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const TODAY = "2026-11-30";
const YESTERDAY = "2026-11-29";

function card(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? `Org ${partial.id}`,
    domain: `${partial.id}.example.com`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: "80-800",
    sourceUrl: "https://example.com/about",
    why: partial.why ?? "A public page.",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: partial.email ?? `ada@${partial.id}.example.com`,
    emailSource: "https://example.com/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: partial.scoutBatch ?? "",
    source: "hunter",
    review: partial.review ?? "unreviewed",
    filedOn: partial.filedOn,
    pipeline: partial.pipeline ?? "",
    archivedOn: partial.archivedOn,
    consent: partial.consent,
  };
}

function memoryRedis(onBackup?: (book: LeadsBook) => LeadsBook) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, unknown>>();
  const lists = new Map<string, unknown[]>();
  const written: string[] = [];
  const deleted: string[] = [];
  let patched = false;
  const redis = {
    written,
    deleted,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      if (!patched && onBackup && key.startsWith(ARCHIVE_BACKUP_PREFIX)) {
        patched = true;
        const current = values.get(LEADS_KEY) as LeadsBook;
        values.set(LEADS_KEY, onBackup(current));
      }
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
    async incrby(key: string, amount: number) {
      const next = Number(values.get(key) ?? 0) + amount;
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
    async lpush(key: string, value: unknown) {
      const list = lists.get(key) ?? [];
      list.unshift(value);
      lists.set(key, list);
      return list.length;
    },
    async ltrim() {
      return "OK";
    },
    async lrange() {
      return [];
    },
    hashes,
  };
  return redis;
}

describe("lead archive", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  afterEach(() => {
    useRedisClientForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("working lists hide expired and skipped cards until Archived is on", () => {
    const rows = [
      card({ id: "open", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "yes", review: "approved", filedOn: YESTERDAY }),
      card({ id: "old", review: "expired-unreviewed", filedOn: YESTERDAY, archivedOn: YESTERDAY }),
      card({ id: "skip", review: "skipped", filedOn: YESTERDAY }),
    ];
    assert.equal(leadIsArchived(rows[2]!), true);
    assert.equal(leadIsArchived(rows[3]!), true);
    assert.deepEqual(
      companiesForLeadLists(rows, false).map((item) => item.id),
      ["open", "yes"],
    );
    assert.deepEqual(
      companiesForLeadLists(rows, true).map((item) => item.id),
      ["open", "yes", "old", "skip"],
    );
    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.equal(page.includes('id: "lead-archived"'), true);
    assert.equal(page.includes("Archive all unreviewed cards filed before today"), false);
    assert.equal(page.includes("Download backup"), false);
    assert.equal(page.includes("Restore from backup"), false);
    assert.equal(page.includes('kicker="This morning"'), true);
    assert.equal(page.includes('kicker="All companies"'), true);
    assert.equal(page.includes("leadIsArchived"), true);
    const api = readFileSync(new URL("./leads-api.ts", import.meta.url), "utf8");
    for (const name of ["archiveUnreviewedLeads", "restoreArchivedLeads", "downloadArchiveBackup"]) {
      assert.equal(api.includes(`export const ${name}`), false, name);
    }
    const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
    assert.equal(cron.includes("predraftFollowsHunter"), true);
  });

  test("archive stamps yesterday's unreviewed cards, keeps a backup, and restores without deleting", async () => {
    const originalEmail = "ada@old-a.example.com";
    const companies = [
      card({ id: "old-a", review: "unreviewed", filedOn: YESTERDAY, email: originalEmail }),
      card({ id: "old-b", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "old-c", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "drafted", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "inflight", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "queued", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "sent", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "piped", review: "unreviewed", filedOn: YESTERDAY, pipeline: "sent" }),
      card({ id: "approved", review: "approved", filedOn: YESTERDAY }),
      card({ id: "today", review: "unreviewed", filedOn: TODAY }),
      card({ id: "skipped", review: "skipped", filedOn: YESTERDAY }),
      card({ id: "already", review: "expired-unreviewed", filedOn: YESTERDAY }),
      card({ id: "nodate", review: "unreviewed", filedOn: "" }),
      card({ id: "batch", review: "unreviewed", scoutBatch: YESTERDAY }),
    ];
    const redis = memoryRedis((book) => ({
      ...book,
      companies: [
        ...book.companies.map((company) => {
          if (company.id === "old-a") return { ...company, email: "new@old-a.example.com" };
          if (company.id === "old-c") return { ...company, review: "approved" as const };
          return company;
        }),
        card({ id: "new-co", review: "unreviewed", filedOn: YESTERDAY }),
      ],
    }));
    redis.hashes.set(HUNTER_OUTREACH_KEY, {
      drafted: {
        cardId: "drafted",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-11-29T15:00:00.000Z", queuedBy: COCO_PREDRAFT_BY },
        drafts: { "1": { subject: "A different room", body: "Hello from Drumheller.", draftedAt: "2026-11-29T15:00:00.000Z" } },
      },
      inflight: {
        cardId: "inflight",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-11-29T15:00:00.000Z", queuedBy: COCO_PREDRAFT_BY },
      },
      queued: {
        cardId: "queued",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-11-29T15:00:00.000Z", queuedBy: "chris" },
      },
      sent: { cardId: "sent", touches: 1, events: [] },
    });
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });

    const now = new Date("2026-11-30T18:00:00.000Z");
    const result = await archiveUnreviewedBeforeToday({ today: TODAY, now });
    assert.equal(result.before, 7);
    assert.equal(result.after, 1);
    assert.equal(result.fromUnreviewed, 5);
    assert.equal(result.stampedExpired, 1);
    assert.equal(result.archived, 6);
    assert.equal(result.backupKey.startsWith(ARCHIVE_BACKUP_PREFIX), true);
    assert.equal(result.backup.cards.find((item) => item.id === "old-a")?.email, originalEmail);
    const priorExpired = result.backup.cards.find((item) => item.id === "already");
    assert.equal(priorExpired?.review, "expired-unreviewed");
    assert.equal(priorExpired?.archivedOn, undefined);
    assert.equal(redis.written.includes(HUNTER_DNC_KEY), false);

    const book = await redis.get<LeadsBook>(LEADS_KEY);
    const byId = new Map((book?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(byId.size, 15);
    assert.equal(byId.get("old-a")?.review, "expired-unreviewed");
    assert.equal(byId.get("old-a")?.archivedOn, TODAY);
    assert.equal(byId.get("old-a")?.email, "new@old-a.example.com");
    assert.equal(byId.get("old-b")?.review, "expired-unreviewed");
    assert.equal(byId.get("drafted")?.review, "unreviewed");
    assert.equal(byId.get("drafted")?.archivedOn, undefined);
    assert.equal(byId.get("batch")?.archivedOn, TODAY);
    assert.equal(byId.get("old-c")?.review, "approved");
    assert.equal(byId.get("old-c")?.archivedOn, undefined);
    assert.equal(byId.get("new-co")?.review, "unreviewed");
    assert.equal(byId.get("new-co")?.archivedOn, undefined);
    assert.equal(byId.get("today")?.review, "unreviewed");
    assert.equal(byId.get("approved")?.review, "approved");
    assert.equal(byId.get("inflight")?.review, "expired-unreviewed");
    assert.equal(byId.get("inflight")?.archivedOn, TODAY);
    assert.equal(byId.get("queued")?.review, "expired-unreviewed");
    assert.equal(byId.get("queued")?.archivedOn, TODAY);
    assert.equal(byId.get("sent")?.review, "unreviewed");
    assert.equal(byId.get("piped")?.review, "unreviewed");
    assert.equal(byId.get("skipped")?.review, "skipped");
    assert.equal(byId.get("already")?.review, "expired-unreviewed");
    assert.equal(byId.get("already")?.archivedOn, TODAY);
    assert.equal(byId.get("nodate")?.review, "unreviewed");
    assert.equal(expiredUnreviewedAlarmCount(book?.companies ?? []), 0);

    const downloaded = await readArchiveBackup(result.backupKey);
    assert.equal(downloaded.cards.length, 7);
    assert.equal(downloaded.at, now.toISOString());

    const drafted = redis.hashes.get(HUNTER_OUTREACH_KEY)?.drafted as { touches: number };
    drafted.touches = 1;
    const current = await redis.get<LeadsBook>(LEADS_KEY);
    await redis.set(LEADS_KEY, {
      ...current,
      companies: (current?.companies ?? []).map((company) => {
        if (company.id === "old-a") return { ...company, email: "later@old-a.example.com" };
        if (company.id === "old-b") return { ...company, review: "approved" as const };
        return company;
      }),
    });
    const restored = await restoreArchivedFromBackup(result.backupKey);
    assert.equal(restored.restored, 3);
    assert.equal(restored.backupKey, result.backupKey);
    const after = await redis.get<LeadsBook>(LEADS_KEY);
    const next = new Map((after?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(next.size, 15);
    assert.equal(next.get("old-a")?.review, "unreviewed");
    assert.equal(next.get("old-a")?.archivedOn, undefined);
    assert.equal(next.get("old-a")?.email, "later@old-a.example.com");
    assert.equal(next.get("old-b")?.review, "approved");
    assert.equal(next.get("drafted")?.review, "unreviewed");
    assert.equal(next.get("drafted")?.archivedOn, undefined);
    assert.equal(next.get("inflight")?.review, "expired-unreviewed");
    assert.equal(next.get("inflight")?.archivedOn, TODAY);
    assert.equal(next.get("queued")?.review, "expired-unreviewed");
    assert.equal(next.get("queued")?.archivedOn, TODAY);
    assert.equal(next.get("batch")?.review, "unreviewed");
    assert.equal(next.get("batch")?.archivedOn, undefined);
    assert.equal(next.get("already")?.review, "expired-unreviewed");
    assert.equal(next.get("already")?.archivedOn, undefined);
    assert.equal(expiredUnreviewedAlarmCount(after?.companies ?? []), 1);
    assert.equal((await redis.get(result.backupKey)) != null, true);
    assert.equal(redis.deleted.includes(result.backupKey), false);
    await assert.rejects(() => readArchiveBackup("not-a-key"), /Unknown backup/);
    await assert.rejects(() => restoreArchivedFromBackup(`${ARCHIVE_BACKUP_PREFIX}missing`), /Backup not found/);
  });

  test("both backlog groups are stamped, drop out of the alarm, and restore to their prior review", async () => {
    const companies = [
      card({ id: "fresh", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "old-expired", review: "expired-unreviewed", filedOn: "" }),
      card({ id: "expired-today", review: "expired-unreviewed", filedOn: TODAY }),
      card({ id: "expired-queued", review: "expired-unreviewed", filedOn: "2026-01-01" }),
      card({ id: "expired-sent", review: "expired-unreviewed", filedOn: "2026-01-02", pipeline: "sent" }),
      card({ id: "approved", review: "approved", filedOn: YESTERDAY }),
      card({ id: "stamped", review: "expired-unreviewed", filedOn: YESTERDAY, archivedOn: YESTERDAY }),
      card({ id: "open-today", review: "unreviewed", filedOn: TODAY }),
    ];
    const redis = memoryRedis();
    redis.hashes.set(HUNTER_OUTREACH_KEY, {
      "expired-queued": {
        cardId: "expired-queued",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-11-01T15:00:00.000Z", queuedBy: "chris" },
      },
    });
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });
    assert.equal(expiredUnreviewedAlarmCount(companies), 4);

    const result = await archiveUnreviewedBeforeToday({ today: TODAY, now: new Date("2026-11-30T18:00:00.000Z") });
    assert.equal(result.fromUnreviewed, 1);
    assert.equal(result.stampedExpired, 2);
    assert.equal(result.archived, 3);
    assert.equal(result.before, result.archived);
    assert.equal(result.after, 0);
    assert.deepEqual(
      result.backup.cards.map((item) => item.id).sort(),
      ["expired-today", "fresh", "old-expired"],
    );
    assert.equal(result.backup.cards.find((item) => item.id === "fresh")?.review, "unreviewed");
    assert.equal(result.backup.cards.find((item) => item.id === "old-expired")?.archivedOn, undefined);
    assert.equal(redis.written.includes(HUNTER_DNC_KEY), false);

    const book = await redis.get<LeadsBook>(LEADS_KEY);
    const byId = new Map((book?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(byId.size, companies.length);
    assert.equal(byId.get("fresh")?.review, "expired-unreviewed");
    assert.equal(byId.get("fresh")?.archivedOn, TODAY);
    assert.equal(byId.get("old-expired")?.review, "expired-unreviewed");
    assert.equal(byId.get("old-expired")?.archivedOn, TODAY);
    assert.equal(byId.get("expired-today")?.archivedOn, TODAY);
    assert.equal(byId.get("expired-queued")?.archivedOn, undefined);
    assert.equal(byId.get("expired-sent")?.archivedOn, undefined);
    assert.equal(byId.get("approved")?.review, "approved");
    assert.equal(byId.get("stamped")?.archivedOn, YESTERDAY);
    assert.equal(byId.get("open-today")?.review, "unreviewed");
    assert.equal(expiredUnreviewedAlarmCount(book?.companies ?? []), 2);
    const desk = await readHunterDesk(TODAY, new Date("2026-11-30T04:00:00.000Z"));
    assert.equal(desk.alarms.includes("2 cards expired unreviewed."), true);

    const current = await redis.get<LeadsBook>(LEADS_KEY);
    await redis.set(LEADS_KEY, {
      ...current,
      companies: (current?.companies ?? []).map((company) =>
        company.id === "fresh" ? { ...company, review: "approved" as const } : company,
      ),
    });
    const restored = await restoreArchivedFromBackup(result.backupKey);
    assert.equal(restored.restored, 2);
    const after = await redis.get<LeadsBook>(LEADS_KEY);
    const next = new Map((after?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(next.size, companies.length);
    assert.equal(next.get("fresh")?.review, "approved");
    assert.equal(next.get("fresh")?.archivedOn, TODAY);
    assert.equal(next.get("old-expired")?.review, "expired-unreviewed");
    assert.equal(next.get("old-expired")?.archivedOn, undefined);
    assert.equal(next.get("expired-today")?.review, "expired-unreviewed");
    assert.equal(next.get("expired-today")?.archivedOn, undefined);
    assert.equal(next.get("stamped")?.archivedOn, YESTERDAY);
    assert.equal((await redis.get(result.backupKey)) != null, true);
    assert.equal(expiredUnreviewedAlarmCount(after?.companies ?? []), 4);
  });

  test("queued, drafted, and stale-predraft cards filed before today are archived", async () => {
    const queuedAt = "2026-11-29T15:00:00.000Z";
    const companies = [
      card({ id: "queued", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "drafted", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "stale", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "sent", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "sent-draft", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "send", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "wording", review: "unreviewed", filedOn: YESTERDAY }),
      card({ id: "approved", review: "approved", filedOn: YESTERDAY }),
      card({ id: "today", review: "unreviewed", filedOn: TODAY }),
      card({ id: "piped", review: "unreviewed", filedOn: YESTERDAY, pipeline: "sent" }),
    ];
    const records = new Map<string, OutreachRecord>([
      [
        "queued",
        {
          cardId: "queued",
          touches: 0,
          events: [],
          queue: { queuedAt, queuedBy: "chris" },
        },
      ],
      [
        "drafted",
        {
          cardId: "drafted",
          touches: 0,
          events: [],
          queue: { queuedAt, queuedBy: "ada@unearthself.xyz" },
          drafts: { "1": { subject: "A different room", body: "Hello from Drumheller.", draftedAt: queuedAt } },
        },
      ],
      [
        "stale",
        {
          cardId: "stale",
          touches: 0,
          events: [],
          queue: { queuedAt, queuedBy: COCO_PREDRAFT_BY },
        },
      ],
      ["sent", { cardId: "sent", touches: 1, events: [] }],
      [
        "sent-draft",
        {
          cardId: "sent-draft",
          touches: 0,
          events: [],
          drafts: { "1": { subject: "Sent", body: "Already gone.", sent: { subject: "Sent", body: "Already gone.", at: queuedAt } } },
        },
      ],
      ["send", { cardId: "send", touches: 0, events: [], firstSentAt: queuedAt }],
      [
        "wording",
        {
          cardId: "wording",
          touches: 0,
          events: [],
          sendApproved: { eventId: "evt-wording", touch: 1, subject: "Approved", body: "The wording stands.", at: queuedAt },
        },
      ],
      ["today", { cardId: "today", touches: 0, events: [], queue: { queuedAt, queuedBy: "chris" } }],
    ]);
    assert.equal(countArchiveBacklog(companies, records, TODAY), 2);
    const redis = memoryRedis();
    redis.hashes.set(HUNTER_OUTREACH_KEY, Object.fromEntries(records));
    const outreachBefore = structuredClone(redis.hashes.get(HUNTER_OUTREACH_KEY));
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });

    const result = await archiveUnreviewedBeforeToday({ today: TODAY, now: new Date("2026-11-30T18:00:00.000Z") });
    assert.equal(result.before, 2);
    assert.equal(result.before, result.archived);
    assert.equal(result.after, 0);
    assert.equal(result.fromUnreviewed, 2);
    assert.equal(result.stampedExpired, 0);
    assert.deepEqual(result.backup.cards.map((item) => item.id).sort(), ["queued", "stale"]);
    assert.equal(redis.written.includes(HUNTER_DNC_KEY), false);
    assert.equal(redis.written.includes(HUNTER_OUTREACH_KEY), false);
    assert.deepEqual(redis.hashes.get(HUNTER_OUTREACH_KEY), outreachBefore);

    const book = await redis.get<LeadsBook>(LEADS_KEY);
    const byId = new Map((book?.companies ?? []).map((company) => [company.id, company]));
    assert.equal(byId.size, companies.length);
    for (const id of ["queued", "stale"]) {
      assert.equal(byId.get(id)?.review, "expired-unreviewed", id);
      assert.equal(byId.get(id)?.archivedOn, TODAY, id);
    }
    for (const id of ["drafted", "sent", "sent-draft", "send", "wording", "approved", "today", "piped"]) {
      assert.equal(byId.get(id)?.review, id === "approved" ? "approved" : "unreviewed", id);
      assert.equal(byId.get(id)?.archivedOn, undefined, id);
    }
    assert.equal(countArchiveBacklog(book?.companies ?? [], records, TODAY), result.after);
    assert.equal(expiredUnreviewedAlarmCount(book?.companies ?? []), 0);
  });

  test("the expiry alarm skips cards that were archived", async () => {
    const companies = [
      card({ id: "kept", review: "expired-unreviewed", filedOn: YESTERDAY, archivedOn: YESTERDAY }),
      card({ id: "also", review: "expired-unreviewed", filedOn: YESTERDAY, archivedOn: YESTERDAY }),
      card({ id: "open", review: "expired-unreviewed", filedOn: YESTERDAY }),
    ];
    assert.equal(expiredUnreviewedAlarmCount(companies), 1);
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });
    const desk = await readHunterDesk(TODAY, new Date("2026-11-30T04:00:00.000Z"));
    assert.equal(desk.alarms.includes("1 cards expired unreviewed."), true);
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: companies.map((company) => ({ ...company, archivedOn: YESTERDAY })),
    });
    const quiet = await readHunterDesk(TODAY, new Date("2026-11-30T04:00:00.000Z"));
    assert.equal(quiet.alarms.some((alarm) => alarm.includes("expired unreviewed")), false);
  });

  test("a Hunter merge keeps an archive stamp written while the run was in flight", () => {
    type Row = { id: string; review: string; why: string; archivedOn?: string };
    const start: Row[] = [{ id: "a", review: "unreviewed", why: "old" }];
    const hunter: Row[] = [
      { id: "a", review: "unreviewed", why: "new from the run" },
      { id: "b", review: "unreviewed", why: "filed during the run" },
    ];
    const fresh: Row[] = [{ id: "a", review: "expired-unreviewed", archivedOn: TODAY, why: "old" }];
    const merged = mergeHunterCompanies(start, hunter, fresh);
    const kept = merged.find((company) => company.id === "a");
    assert.equal(kept?.review, "expired-unreviewed");
    assert.equal(kept?.archivedOn, TODAY);
    assert.equal(kept?.why, "new from the run");
    assert.equal(merged.some((company) => company.id === "b"), true);
  });

  test("a failed Coco wake is counted and the log leaves the secret out", async () => {
    for (const key of ["COCO_DRAFT_WEBHOOK_URL", "COCO_DRAFT_WEBHOOK_KEY", "COCO_DRAFT_WEBHOOK_HEADER"]) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const errors: string[] = [];
    const lines: string[] = [];
    const originalError = console.error;
    const original = console.info;
    console.error = (line?: unknown) => {
      errors.push(String(line ?? ""));
    };
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    try {
      const missing = await wakeCocoDraft("card-1");
      assert.equal(missing.called, false);
      assert.equal(await readCocoWakeFailures(), 1);
      process.env.COCO_DRAFT_WEBHOOK_URL = "https://coco.example/hook";
      process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
      process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
      const http = await wakeCocoDraft("card-2", async () => ({ status: 500 }));
      assert.equal(http.called, true);
      assert.equal(http.status, 500);
      const thrown = await wakeCocoDraft("card-3", async () => {
        throw new Error("webhook down");
      });
      assert.equal(thrown.status, 0);
      assert.equal(await readCocoWakeFailures(), 3);
      const ok = await wakeCocoDraft("card-4", async () => ({ status: 202 }));
      assert.equal(ok.status, 202);
      assert.equal(await readCocoWakeFailures(), 3);
    } finally {
      console.error = originalError;
      console.info = original;
    }
    assert.equal(JSON.parse(errors[0] ?? "{}").reason, "not-configured");
    assert.equal(JSON.parse(errors[1] ?? "{}").reason, "http");
    assert.equal(JSON.parse(errors[2] ?? "{}").reason, "thrown");
    assert.equal(JSON.parse(lines[0] ?? "{}").status, 202);
    const text = `${errors.join("\n")}\n${lines.join("\n")}`;
    assert.equal(text.includes("secret-key"), false);
    assert.equal(text.includes("https://coco.example/hook"), false);
    assert.equal(text.includes("webhook down"), false);
  });

  test("expiring a card into the archive keeps the consent record and its date", async () => {
    const consent = {
      country: "Canada" as const,
      emailSource: "Apollo",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
    };
    const companies = [card({ id: "kept", review: "unreviewed", filedOn: YESTERDAY, consent })];
    const expired = applyReviewExpiry(companies, TODAY, 1);
    assert.equal(expired.companies[0]?.review, "expired-unreviewed");
    assert.deepEqual(expired.companies[0]?.consent, consent);
    assert.equal(expired.companies[0]?.consent && "checkedOn" in expired.companies[0].consent ? expired.companies[0].consent.checkedOn : "", "2026-12-01");

    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies });
    const result = await archiveUnreviewedBeforeToday({ today: TODAY, now: new Date("2026-11-30T18:00:00.000Z") });
    const book = await redis.get<LeadsBook>(LEADS_KEY);
    const stored = book?.companies.find((item) => item.id === "kept");
    assert.equal(stored?.review, "expired-unreviewed");
    assert.equal(stored?.archivedOn, TODAY);
    assert.deepEqual(stored?.consent, consent);
    assert.deepEqual(result.backup.cards.find((item) => item.id === "kept")?.consent, consent);
    const downloaded = await readArchiveBackup(result.backupKey);
    assert.deepEqual(downloaded.cards.find((item) => item.id === "kept")?.consent, consent);
  });
});
