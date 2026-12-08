import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { HUNTER_CAMPAIGN_KEY, freshCampaign, rankOrganizations, STARTING_WEIGHTS, loadCampaignState, type RankedCompany } from "./hunter-campaign.ts";
import type { ApolloOrganization } from "./apollo.ts";
import { LEADS_KEY, LEADS_REMOVED_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { applyLostCardRecovery, planLostCardRecovery, recoverLostCampaignCards } from "./leads-recover.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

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
    employees: 18,
    revenue: null,
    latestFundingOn: "",
    latestFundingAmount: null,
    headcountGrowth: null,
    jobCount: 0,
    jobTitles: [],
    keywords: [],
    technologies: [],
    ...over,
  };
}

function worked(rows: RankedCompany[]): RankedCompany[] {
  return rows.map((row) => ({ ...row, status: "worked" as const }));
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  return {
    values,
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
}

function campaignWith(rows: RankedCompany[], seenIds: string[]) {
  return { ...freshCampaign("2026-12-02"), queued: rows, seenIds };
}

test("recovery lists worked rows with no card and leaves the rest of seenIds alone", () => {
  const ranked = rankOrganizations(
    [
      org({ id: "lost-org", domain: "lost.example", name: "Lost Co" }),
      org({ id: "kept-org", domain: "kept.example", name: "Kept Co" }),
      org({ id: "wait-org", domain: "wait.example", name: "Waiting Co" }),
    ],
    "canada",
    STARTING_WEIGHTS,
    1,
  );
  const queued = worked(ranked).map((row) => (row.id === "wait-org" ? { ...row, status: "queued" as const } : row));
  const state = campaignWith(queued, ["lost-org", "kept-org", "unrelated-org"]);
  const companies = [{ domain: "kept.example" }] as Company[];
  const plan = planLostCardRecovery(state, companies, []);
  assert.equal(plan.count, 1);
  assert.equal(plan.seenIdsRemoved, 1);
  assert.deepEqual(plan.rows.map((row) => row.orgId), ["lost-org"]);
  assert.equal(plan.rows[0]?.domain, "lost.example");
  assert.equal(plan.rows[0]?.name, "Lost Co");
  assert.equal(plan.skippedDeleted.length, 0);
  const next = applyLostCardRecovery(state, plan.rows);
  assert.equal(next.queued.find((row) => row.id === "lost-org")?.status, "queued");
  assert.equal(next.queued.find((row) => row.id === "kept-org")?.status, "worked");
  assert.equal(next.queued.find((row) => row.id === "wait-org")?.status, "queued");
  assert.deepEqual(next.seenIds.sort(), ["kept-org", "unrelated-org"]);
});

test("a domain deleted on purpose is listed and not requeued", () => {
  const ranked = worked(rankOrganizations([org({ id: "gone-org", domain: "gone.example", name: "Gone Co" })], "canada", STARTING_WEIGHTS, 1));
  const state = campaignWith(ranked, ["gone-org"]);
  const plan = planLostCardRecovery(state, [], [{ id: "C-9", domain: "gone.example" }]);
  assert.equal(plan.count, 0);
  assert.equal(plan.seenIdsRemoved, 0);
  assert.equal(plan.skippedDeleted[0]?.orgId, "gone-org");
  const next = applyLostCardRecovery(state, plan.rows);
  assert.equal(next.queued[0]?.status, "worked");
  assert.deepEqual(next.seenIds, ["gone-org"]);
});

test("the dry run writes nothing and the real run requeues only the missing rows", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    const ranked = worked(
      rankOrganizations(
        [
          org({ id: "lost-org", domain: "lost.example", name: "Lost Co" }),
          org({ id: "kept-org", domain: "kept.example", name: "Kept Co" }),
        ],
        "canada",
        STARTING_WEIGHTS,
        1,
      ),
    );
    const state = campaignWith(ranked, ["lost-org", "kept-org", "unrelated-org"]);
    const storedCampaign = JSON.stringify(state);
    await redis.set(HUNTER_CAMPAIGN_KEY, storedCampaign);
    const leadBook = {
      ...emptyBook(),
      companies: [{ id: "C-kept", org: "Kept Co", domain: "kept.example", source: "hunter" } as Company],
    };
    await redis.set(LEADS_KEY, leadBook);
    const dry = await recoverLostCampaignCards({ now: new Date("2026-12-02T18:00:00.000Z") });
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.wrote, false);
    assert.equal(dry.count, 1);
    assert.equal(dry.rows[0]?.orgId, "lost-org");
    assert.equal(dry.rows[0]?.domain, "lost.example");
    assert.equal(await redis.get(HUNTER_CAMPAIGN_KEY), storedCampaign);
    assert.deepEqual(await redis.get(LEADS_KEY), leadBook);

    const committed = await recoverLostCampaignCards({ commit: true, now: new Date("2026-12-02T18:00:00.000Z") });
    assert.equal(committed.mode, "commit");
    assert.equal(committed.wrote, true);
    assert.equal(committed.count, 1);
    assert.equal(committed.seenIdsRemoved, 1);
    const after = loadCampaignState(await redis.get(HUNTER_CAMPAIGN_KEY), "2026-12-02");
    assert.equal(after.queued.find((row) => row.id === "lost-org")?.status, "queued");
    assert.equal(after.queued.find((row) => row.id === "kept-org")?.status, "worked");
    assert.deepEqual([...after.seenIds].sort(), ["kept-org", "unrelated-org"]);
    assert.deepEqual(await redis.get(LEADS_KEY), leadBook);
    assert.equal(await redis.get(LEADS_REMOVED_KEY), null);

    const again = await recoverLostCampaignCards({ now: new Date("2026-12-02T18:00:00.000Z") });
    assert.equal(again.count, 0);
    assert.equal(again.wrote, false);
  } finally {
    useRedisClientForTests(null);
  }
});

test("the hunter cron and the build do not run the recovery", () => {
  const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
  const vite = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
  const script = readFileSync(new URL("../../scripts/recover-lost-hunter-cards.ts", import.meta.url), "utf8");
  assert.equal(cron.includes("recoverLost"), false);
  assert.equal(cron.includes("recover-lost-hunter-cards"), false);
  assert.equal(vite.includes("recover-lost"), false);
  assert.equal(script.includes('process.argv.includes("--commit")'), true);
  assert.match(script, /commit: commit && !dryRun/);
});
