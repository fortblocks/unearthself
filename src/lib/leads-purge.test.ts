import assert from "node:assert/strict";
import test from "node:test";
import type { ApolloOrganization } from "./apollo.ts";
import { CONSENT_LOG_REMOVAL_REFUSED } from "./consent-conflict.ts";
import { acceptPage, collectRegion, freshCampaign, HUNTER_CAMPAIGN_KEY } from "./hunter-campaign.ts";
import { HUNTER_DNC_KEY, HUMAN_SEND_LOG_KEY, QA_LOG_KEY } from "./hunter-config.ts";
import { HUNTER_OUTREACH_KEY } from "./hunter-outreach.ts";
import { replaceLeadsCompaniesBook, saveBook, useRedisClientForTests, LEADS_KEY, LEADS_REMOVED_KEY, emptyBook, parseBook, type LeadsBook, type LeadsRedis } from "./leads-book.ts";
import { loadDoNotContact } from "./leads-hunter.ts";
import { normalizeDomain, type Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";
import { handleLeadsPurgeRequest } from "../routes/api.hunter.staff.leads-purge.ts";
import {
  KEPT_SENT_CARD_IDS,
  LEADS_BACKUP_PREFIX,
  LEADS_CONSENT_ARCHIVE_KEY,
  LEADS_PURGE_LOG_KEY,
  PURGE_UNTOUCHED_KEYS,
  bookFingerprint,
  commitLeadsPurge,
  hunterPullKnownDomains,
  rawCompanies,
  type ConsentArchive,
  type LeadsBackup,
  type PurgeReport,
} from "./leads-purge.ts";

const TOKEN = "p".repeat(32);
const SENT_EMAIL = "ada@sent-1191.example";
const PURGED_EMAIL = "bea@purged-log.example";

function card(id: string, domain: string, extra: Partial<Company> = {}): Company {
  return {
    id,
    org: extra.org ?? id,
    domain,
    source: "hunter",
    status: "watch",
    city: "Calgary",
    industry: "tech",
    sizeBand: "11-50",
    buyerName: "",
    buyerTitle: "",
    email: "",
    timingScore: 1,
    ...extra,
  } as Company;
}

function book(companies: Company[], extra: Partial<LeadsBook> = {}): LeadsBook {
  return {
    ...emptyBook(),
    draftRevision: 2,
    morning: { date: "2026-12-02", ids: companies.map((company) => company.id) },
    ...extra,
    companies,
  };
}

function org(over: Partial<ApolloOrganization> = {}): ApolloOrganization {
  return {
    id: "org-1",
    name: "Northwind",
    domain: "northwind.example",
    website: "https://northwind.example",
    place: "Calgary, Alberta, Canada",
    country: "Canada",
    state: "",
    orgCountry: "",
    industry: "information technology & services",
    employees: 40,
    revenue: null,
    latestFundingOn: "",
    latestFundingAmount: null,
    headcountGrowth: null,
    jobCount: null,
    jobTitles: [],
    keywords: [],
    technologies: [],
    ...over,
  };
}

function sentCards(): Company[] {
  return KEPT_SENT_CARD_IDS.map((id, index) => {
    const domain = `sent-${id.slice(2)}.example`;
    if (index !== 0) return card(id, domain, { org: `Sent ${id}`, pipeline: "sent", email: `person@${domain}` });
    return card(id, domain, {
      org: "Sent C-1191",
      pipeline: "sent",
      email: SENT_EMAIL,
      timingScore: 3,
      signals: [{ id: "sig", kind: "hiring", date: "2026-12-01", sourceUrl: "https://sent-1191.example/news", note: "Offsite" }],
      consent: {
        country: "Canada",
        emailSource: "Apollo",
        checkedOn: "2026-12-02",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books the offsite.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
        history: [
          {
            country: "Canada",
            emailSource: "Apollo",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "no",
            roleFit: "People Lead books the offsite.",
            recordedAt: "2026-12-01T15:00:00.000Z",
            writer: "archer",
          },
        ],
      },
      consentConflicts: [
        {
          id: "kept-conflict",
          cardId: id,
          openedAt: "2026-12-02T18:00:00.000Z",
          findingId: "finding-kept",
          humanRecordedAt: "",
          humanHash: "hash-kept",
          fields: ["emailSource"],
          narrows: false,
          events: [],
        },
      ],
    });
  });
}

function purgeCards(): Company[] {
  return [
    card("purged-log", "purged-log.example", {
      org: "Purged Log",
      email: PURGED_EMAIL,
      consentConflicts: [
        {
          id: "conflict-purged",
          cardId: "purged-log",
          openedAt: "2026-12-03T18:00:00.000Z",
          findingId: "finding-purged",
          humanRecordedAt: "",
          humanHash: "hash-purged",
          fields: ["optOut"],
          narrows: true,
          events: [],
        },
      ],
    }),
    card("purged-stamp", "purged-stamp.example", {
      org: "Purged Stamp",
      consent: { country: "United States", state: "Colorado", recordedAt: "2026-12-02T15:00:00.000Z", writer: "desk" },
    }),
    card("purged-bad", "purged-bad.example", {
      org: "Purged Unreadable",
      consentConflicts: "not-an-array" as unknown as Company["consentConflicts"],
    }),
    card("purged-plain", "purged-plain.example", { org: "Purged Plain" }),
  ];
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Record<string, string>>();
  const lock = redisLockStore(values);
  const protectedKeys = new Set<string>([HUNTER_OUTREACH_KEY, HUNTER_DNC_KEY, HUMAN_SEND_LOG_KEY]);
  let armed = false;
  const guard = (key: string) => {
    if (armed && protectedKeys.has(key)) throw new Error(`protected write ${key}`);
  };
  const redis = {
    values,
    hashes,
    arm() {
      armed = true;
    },
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return (values.get(key) as T) ?? null;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      guard(key);
      if (opts?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, opts);
      return "OK";
    },
    async del(key: string) {
      guard(key);
      values.delete(key);
      return 1;
    },
    async incr() {
      return 1;
    },
    async decr() {
      return 0;
    },
    async incrby() {
      return 0;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
    },
    async lpush(key: string) {
      guard(key);
      return 1;
    },
    async rpush(key: string) {
      guard(key);
      return 1;
    },
    async ltrim() {
      return "OK";
    },
    async lrange() {
      return [];
    },
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      guard(key);
      const hash = hashes.get(key) ?? {};
      if (field && typeof field === "object") {
        for (const [name, item] of Object.entries(field)) hash[name] = item;
      } else if (typeof field === "string" && typeof value === "string") {
        hash[field] = value;
      }
      hashes.set(key, hash);
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
  };
  return redis;
}

function useRedis(redis: ReturnType<typeof memoryRedis>) {
  useRedisClientForTests(redis as unknown as LeadsRedis);
}

function restoreToken(previous: string | undefined) {
  if (previous == null) delete process.env.LEADS_PURGE_TOKEN;
  else process.env.LEADS_PURGE_TOKEN = previous;
}

async function call(method: string, path: string, body?: unknown, token = TOKEN) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  return handleLeadsPurgeRequest(
    new Request(`https://www.unearthself.xyz/api/hunter/staff/leads-purge${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

function backupKeys(redis: ReturnType<typeof memoryRedis>) {
  return [...redis.values.keys()].filter((key) => key.startsWith(LEADS_BACKUP_PREFIX));
}

async function seedDesk(redis: ReturnType<typeof memoryRedis>, companies = [...sentCards(), ...purgeCards()]) {
  const prior = freshCampaign("2026-12-02");
  prior.seenIds = ["org-a", "org-b", "org-c"];
  await redis.set(LEADS_KEY, book(companies));
  await redis.set(HUNTER_CAMPAIGN_KEY, JSON.stringify(prior));
  await redis.hset(HUNTER_DNC_KEY, {
    "dnc-a.example|": JSON.stringify({
      domain: "DNC-A.example",
      email: "",
      reason: "unsubscribe",
      addedOn: "2026-12-01",
      until: "never",
    }),
    "dnc-b.example|ada@dnc-b.example": JSON.stringify({
      domain: "dnc-b.example",
      email: "ada@dnc-b.example",
      reason: "dont-contact",
      addedOn: "2026-12-01",
      until: "never",
    }),
  });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1191": JSON.stringify({ cardId: "C-1191", touches: 1, firstSentAt: "2026-12-02T15:00:00.000Z" }),
  });
  await redis.set(HUMAN_SEND_LOG_KEY, "send-log-sentinel");
  redis.arm();
  return companies;
}

function keptFrom(companies: readonly Company[]) {
  const ids = new Set<string>(KEPT_SENT_CARD_IDS);
  return companies.filter((company) => ids.has(company.id));
}

test("the purge names the live outreach, do-not-contact, send-log, and QA log keys and leaves them off the reset list", () => {
  assert.deepEqual(PURGE_UNTOUCHED_KEYS, [HUNTER_OUTREACH_KEY, HUNTER_DNC_KEY, HUMAN_SEND_LOG_KEY, QA_LOG_KEY]);
  assert.equal(PURGE_UNTOUCHED_KEYS.includes(LEADS_KEY), false);
  assert.equal(PURGE_UNTOUCHED_KEYS.includes(HUNTER_CAMPAIGN_KEY), false);
  assert.deepEqual([...KEPT_SENT_CARD_IDS], [
    "C-1191",
    "C-1196",
    "C-1204",
    "C-1214",
    "C-1217",
    "C-1223",
    "C-1238",
    "C-1242",
    "C-1245",
    "C-1250",
    "C-1266",
  ]);
});

test("a missing or wrong token is refused and writes nothing", async () => {
  const redis = memoryRedis();
  useRedis(redis);
  const previous = process.env.LEADS_PURGE_TOKEN;
  process.env.LEADS_PURGE_TOKEN = TOKEN;
  try {
    await seedDesk(redis);
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const missing = await call("POST", "", { confirm: true }, "");
    const wrong = await call("POST", "", { confirm: true }, "q".repeat(32));
    const short = await call("GET", "?format=json", undefined, "short");
    assert.equal(missing.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(short.status, 401);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    assert.deepEqual(backupKeys(redis), []);
    assert.equal(await redis.get(LEADS_CONSENT_ARCHIVE_KEY), null);
  } finally {
    restoreToken(previous);
    useRedisClientForTests(null);
  }
});

test("the dry run is the default and reports the exact keep and remove counts", async () => {
  const redis = memoryRedis();
  useRedis(redis);
  const previous = process.env.LEADS_PURGE_TOKEN;
  process.env.LEADS_PURGE_TOKEN = TOKEN;
  try {
    await seedDesk(redis);
    const beforeBook = JSON.stringify(await redis.get(LEADS_KEY));
    const beforeCampaign = await redis.get(HUNTER_CAMPAIGN_KEY);
    const beforeOutreach = JSON.stringify(redis.hashes.get(HUNTER_OUTREACH_KEY));
    const beforeDnc = JSON.stringify(redis.hashes.get(HUNTER_DNC_KEY));
    const beforeSend = await redis.get(HUMAN_SEND_LOG_KEY);
    const empty = await call("POST", "");
    const object = await call("POST", "", {});
    const word = await call("POST", "", { confirm: "true" });
    assert.equal(empty.status, 200);
    assert.equal(object.status, 200);
    assert.equal(word.status, 200);
    const report = (await object.json()) as PurgeReport;
    assert.equal(report.dryRun, true);
    assert.equal(report.backupKept, false);
    assert.equal(report.before, 15);
    assert.equal(report.keep, 11);
    assert.equal(report.remove, 4);
    assert.equal(report.consentToArchive, 3);
    assert.equal(report.consentArchived, 0);
    assert.equal(report.campaignReset, false);
    assert.equal(report.seenIdsBefore, 3);
    assert.equal(report.seenIdsAfter, null);
    assert.deepEqual([...report.keptIds].sort(), [...KEPT_SENT_CARD_IDS].sort());
    assert.deepEqual([...report.removedIds].sort(), ["purged-bad", "purged-log", "purged-plain", "purged-stamp"]);
    assert.equal(JSON.stringify(report).includes(PURGED_EMAIL), false);
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), beforeBook);
    assert.equal(await redis.get(HUNTER_CAMPAIGN_KEY), beforeCampaign);
    assert.equal(JSON.stringify(redis.hashes.get(HUNTER_OUTREACH_KEY)), beforeOutreach);
    assert.equal(JSON.stringify(redis.hashes.get(HUNTER_DNC_KEY)), beforeDnc);
    assert.equal(await redis.get(HUMAN_SEND_LOG_KEY), beforeSend);
    assert.deepEqual(backupKeys(redis), []);
    assert.equal(await redis.get(LEADS_CONSENT_ARCHIVE_KEY), null);
    const log = (await redis.get(LEADS_PURGE_LOG_KEY)) as { dryRun?: boolean }[];
    assert.equal(log.at(-1)?.dryRun, true);
    assert.equal(JSON.stringify(log).includes(PURGED_EMAIL), false);
  } finally {
    restoreToken(previous);
    useRedisClientForTests(null);
  }
});

test("a confirm refuses unless a stored backup matches the current book", async () => {
  const redis = memoryRedis();
  useRedis(redis);
  const previous = process.env.LEADS_PURGE_TOKEN;
  process.env.LEADS_PURGE_TOKEN = TOKEN;
  try {
    const companies = await seedDesk(redis);
    const before = JSON.stringify(await redis.get(LEADS_KEY));
    const missing = await call("POST", "", { confirm: true, backupId: "backup-not-stored" });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json() as { error: string }).error, "Backup was not found");
    await assert.rejects(() => commitLeadsPurge(redis as unknown as LeadsRedis, "backup-not-stored"), (error: unknown) => {
      assert.equal(error instanceof Error, true);
      assert.equal((error as Error).message, "Backup is required");
      return true;
    });
    assert.equal(JSON.stringify(await redis.get(LEADS_KEY)), before);
    const exported = await call("GET", "?format=json");
    assert.equal(exported.status, 200);
    const backupId = exported.headers.get("x-backup-id");
    assert.equal(typeof backupId, "string");
    await redis.set(LEADS_KEY, book([...companies, card("extra", "extra.example", { org: "Extra Co" })]));
    const stale = await call("POST", "", { confirm: true, backupId });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as { error: string }).error, "Backup does not match the current book");
    const still = parseBook(await redis.get(LEADS_KEY));
    assert.equal(still.companies.some((company) => company.id === "extra"), true);
    assert.equal(still.companies.length, 16);
    const campaign = JSON.parse(String(await redis.get(HUNTER_CAMPAIGN_KEY))) as { seenIds: string[] };
    assert.deepEqual(campaign.seenIds, ["org-a", "org-b", "org-c"]);
    assert.equal(await redis.get(HUMAN_SEND_LOG_KEY), "send-log-sentinel");
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY)?.["dnc-a.example|"]?.includes("unsubscribe"), true);
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-1191"]?.includes("firstSentAt"), true);
  } finally {
    restoreToken(previous);
    useRedisClientForTests(null);
  }
});

test("confirm backs up every card, keeps the 11 untouched, archives consent, and resets the campaign", async () => {
  const redis = memoryRedis();
  useRedis(redis);
  const previous = process.env.LEADS_PURGE_TOKEN;
  process.env.LEADS_PURGE_TOKEN = TOKEN;
  try {
    await seedDesk(redis);
    const snapshot = JSON.parse(JSON.stringify(await redis.get(LEADS_KEY))) as LeadsBook;
    const beforeKept = keptFrom(parseBook(snapshot).companies);
    const response = await call("POST", "", { confirm: true });
    assert.equal(response.status, 200);
    const report = (await response.json()) as PurgeReport;
    assert.equal(report.dryRun, false);
    assert.equal(report.backupKept, true);
    assert.equal(report.before, 15);
    assert.equal(report.keep, 11);
    assert.equal(report.remove, 4);
    assert.equal(report.consentArchived, 3);
    assert.equal(report.campaignReset, true);
    assert.equal(report.seenIdsAfter, 0);
    assert.equal(report.missingKeptIds.length, 0);
    assert.equal(JSON.stringify(report).includes(PURGED_EMAIL), false);
    const backup = (await redis.get(`${LEADS_BACKUP_PREFIX}${report.backupId}`)) as LeadsBackup;
    assert.equal(backup.cards, 15);
    assert.equal(rawCompanies(backup.raw).length, 15);
    assert.equal(bookFingerprint(backup.raw), bookFingerprint(snapshot));
    assert.deepEqual(rawCompanies(backup.raw), snapshot.companies);
    assert.equal(JSON.stringify(backup.raw).includes("conflict-purged"), true);
    assert.equal(JSON.stringify(backup.raw).includes("kept-conflict"), true);
    assert.equal(JSON.stringify(backup.raw).includes(PURGED_EMAIL), true);
    const after = parseBook(await redis.get(LEADS_KEY));
    assert.deepEqual(after.companies, beforeKept);
    assert.equal(after.companies.find((company) => company.id === "C-1191")?.timingScore, 3);
    assert.equal(after.companies.find((company) => company.id === "C-1191")?.consentConflicts?.[0]?.id, "kept-conflict");
    assert.equal(after.companies.some((company) => company.id.startsWith("purged-")), false);
    const archive = (await redis.get(LEADS_CONSENT_ARCHIVE_KEY)) as ConsentArchive;
    assert.deepEqual(archive.entries.map((entry) => entry.cardId).sort(), ["purged-bad", "purged-log", "purged-stamp"]);
    const logged = archive.entries.find((entry) => entry.cardId === "purged-log");
    assert.equal(logged?.record.consentConflicts && (logged.record.consentConflicts as { id: string }[])[0]?.id, "conflict-purged");
    assert.equal(archive.entries.find((entry) => entry.cardId === "purged-bad")?.record.consentConflicts, "not-an-array");
    assert.equal(archive.entries.find((entry) => entry.cardId === "purged-stamp")?.record.consent && (archive.entries.find((entry) => entry.cardId === "purged-stamp")?.record.consent as { state?: string }).state, "Colorado");
    assert.equal(archive.entries.some((entry) => entry.cardId === "C-1191"), false);
    const removed = (await redis.get(LEADS_REMOVED_KEY)) as { id: string }[];
    assert.equal(removed.some((cardRow) => cardRow.id === "purged-plain"), true);
    const campaign = JSON.parse(String(await redis.get(HUNTER_CAMPAIGN_KEY))) as { seenIds: string[]; queued: unknown[] };
    assert.deepEqual(campaign.seenIds, []);
    assert.deepEqual(campaign.queued, []);
    assert.equal(await redis.get(HUMAN_SEND_LOG_KEY), "send-log-sentinel");
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY)?.["dnc-a.example|"]?.includes("unsubscribe"), true);
    assert.equal(redis.hashes.get(HUNTER_DNC_KEY)?.["dnc-b.example|ada@dnc-b.example"]?.includes("dont-contact"), true);
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-1191"]?.includes("firstSentAt"), true);
    const csvResponse = await call("GET", `?format=csv&backupId=${report.backupId}`);
    assert.equal(csvResponse.status, 200);
    const csv = await csvResponse.text();
    const csvRows = csv.trim().split("\n");
    assert.equal(csvRows.length, 16);
    assert.equal(csv.includes("conflict-purged"), true);
    assert.equal(csv.includes(PURGED_EMAIL), true);
    assert.equal(csv.includes("kept-conflict"), true);
    for (const id of KEPT_SENT_CARD_IDS) assert.equal(csv.includes(id), true);
    const again = await call("GET", `?format=json&backupId=${report.backupId}`);
    const downloaded = (await again.json()) as LeadsBackup;
    assert.equal(downloaded.cards, 15);
    assert.deepEqual(rawCompanies(downloaded.raw), snapshot.companies);
    const second = (await (await call("POST", "", { confirm: true })).json()) as PurgeReport;
    assert.equal(second.remove, 0);
    assert.equal(second.keep, 11);
    assert.equal(second.consentArchived, 0);
    assert.equal(second.seenIdsAfter, 0);
    const archiveAfter = (await redis.get(LEADS_CONSENT_ARCHIVE_KEY)) as ConsentArchive;
    assert.equal(archiveAfter.entries.length, 3);
    assert.deepEqual(parseBook(await redis.get(LEADS_KEY)).companies, beforeKept);
    assert.equal(await redis.get(HUMAN_SEND_LOG_KEY), "send-log-sentinel");
    await saveBook(book([...after.companies, card("purged-plain", "purged-plain.example", { org: "Purged Plain" })]));
    assert.equal(parseBook(await redis.get(LEADS_KEY)).companies.some((company) => company.id === "purged-plain"), false);
  } finally {
    restoreToken(previous);
    useRedisClientForTests(null);
  }
});

test("a supplied backup id purges, and saveBook still refuses a consent log the archive already holds", async () => {
  const redis = memoryRedis();
  useRedis(redis);
  const previous = process.env.LEADS_PURGE_TOKEN;
  process.env.LEADS_PURGE_TOKEN = TOKEN;
  try {
    await seedDesk(redis);
    const exported = await call("GET", "?format=json");
    const backupId = exported.headers.get("x-backup-id") ?? "";
    const response = await call("POST", "", { confirm: true, backupId });
    assert.equal(response.status, 200);
    const report = (await response.json()) as PurgeReport;
    assert.equal(report.backupId, backupId);
    assert.equal(report.remove, 4);
    assert.equal(backupKeys(redis).length, 1);
    const logged = card("logged-again", "logged-again.example", {
      org: "Logged Again",
      consentConflicts: [
        {
          id: "conflict-again",
          cardId: "logged-again",
          openedAt: "2026-12-04T18:00:00.000Z",
          findingId: "f",
          humanRecordedAt: "",
          humanHash: "h",
          fields: ["emailSource"],
          narrows: false,
          events: [],
        },
      ],
    });
    const kept = parseBook(await redis.get(LEADS_KEY)).companies;
    await redis.set(LEADS_KEY, book([...kept, logged]));
    await assert.rejects(() => replaceLeadsCompaniesBook(kept), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, `${CONSENT_LOG_REMOVAL_REFUSED} Nothing was saved. Logged Again.`);
      return true;
    });
    const still = parseBook(await redis.get(LEADS_KEY));
    assert.equal(still.companies.some((company) => company.id === "logged-again"), true);
    assert.equal(still.companies.find((company) => company.id === "logged-again")?.consentConflicts?.[0]?.id, "conflict-again");
    const archive = (await redis.get(LEADS_CONSENT_ARCHIVE_KEY)) as ConsentArchive;
    assert.equal(archive.entries.some((entry) => entry.cardId === "logged-again"), false);
    assert.equal(await redis.get(HUMAN_SEND_LOG_KEY), "send-log-sentinel");
  } finally {
    restoreToken(previous);
    useRedisClientForTests(null);
  }
});

test("after the reset the 11 sent domains and the do-not-contact domains stay out of Hunter and Apollo pulls", async () => {
  const redis = memoryRedis();
  useRedis(redis);
  const previous = process.env.LEADS_PURGE_TOKEN;
  process.env.LEADS_PURGE_TOKEN = TOKEN;
  try {
    await seedDesk(redis);
    const response = await call("POST", "", { confirm: true });
    assert.equal(response.status, 200);
    const companies = parseBook(await redis.get(LEADS_KEY)).companies;
    const dnc = await loadDoNotContact(redis as unknown as Parameters<typeof loadDoNotContact>[0]);
    assert.equal(dnc.length, 2);
    const known = hunterPullKnownDomains(companies, dnc);
    for (const id of KEPT_SENT_CARD_IDS) assert.equal(known.has(`sent-${id.slice(2)}.example`), true);
    assert.equal(known.has("dnc-a.example"), true);
    assert.equal(known.has("dnc-b.example"), true);
    assert.equal(known.has("purged-log.example"), false);
    assert.equal(known.has("fresh.example"), false);
    const sentDomain = "sent-1191.example";
    const rows = [
      org({ id: "sent-org", domain: sentDomain, name: "Sent Co" }),
      org({ id: "dnc-org", domain: "dnc-a.example", name: "Dnc Co" }),
      org({ id: "dnc-person", domain: "dnc-b.example", name: "Dnc Person" }),
      org({ id: "fresh-org", domain: "fresh.example", name: "Fresh Co" }),
      org({ id: "purged-org", domain: "purged-log.example", name: "Purged Co" }),
    ];
    const page = acceptPage(freshCampaign("2026-12-17"), "canada", rows, "2026-12-17", undefined, undefined, known);
    assert.deepEqual(page.state.queued.map((row) => normalizeDomain(row.domain)).sort(), ["fresh.example", "purged-log.example"]);
    assert.equal(page.seen, 3);
    assert.equal(page.state.seenIds.includes("sent-org"), true);
    assert.equal(page.state.seenIds.includes("dnc-org"), true);
    assert.equal(page.state.seenIds.includes("fresh-org"), true);
    const open = acceptPage(freshCampaign("2026-12-17"), "canada", rows, "2026-12-17");
    const taken = (["cities", "canada", "us"] as const).flatMap((queue) => collectRegion(open.state, queue, known, 10).taken);
    const takenDomains = new Set(taken.map((row) => normalizeDomain(row.domain)));
    assert.equal(takenDomains.has(sentDomain), false);
    assert.equal(takenDomains.has("dnc-a.example"), false);
    assert.equal(takenDomains.has("dnc-b.example"), false);
    assert.equal(takenDomains.has("fresh.example"), true);
    assert.equal(takenDomains.has("purged-log.example"), true);
    assert.equal(await redis.get(HUMAN_SEND_LOG_KEY), "send-log-sentinel");
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-1191"]?.includes("firstSentAt"), true);
  } finally {
    restoreToken(previous);
    useRedisClientForTests(null);
  }
});
