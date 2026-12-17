import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { companySearchBody } from "./apollo.ts";
import { logCompliance, preservedSentPlaceholders, routeCompliance } from "./compliance-route.ts";
import { handleOutreach, HUNTER_OUTREACH_KEY } from "./hunter-outreach.ts";
import { cocoLetter, noHookLetter } from "./coco-letter.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { setHumanSendModeForTests, sendOutreachNow, previewOutreach, HUMAN_SEND_ACCOUNT } from "./outreach-send.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";
import { stageCronSearch } from "./staged-search.ts";
import { apolloEntryQuery } from "./staged-campaign.ts";
import type { Company } from "./lead-score.ts";
import type { GmailSender } from "./gmail-sender.ts";

const WRITE = "w".repeat(32);

function memoryRedis() {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
  const lock = redisLockStore(values);
  return {
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return (values.get(key) as T) ?? null;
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
    async eval(script: string, keys: string[] = [], args: string[] = []) {
      return evalBookScript(script, keys, args, lock);
    },
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      const hash = hashes.get(key) ?? {};
      if (field && typeof field === "object") {
        for (const [name, item] of Object.entries(field)) hash[name] = item;
      } else if (typeof field === "string" && typeof value === "string") hash[field] = value;
      hashes.set(key, hash);
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async rpush(key: string, value: string) {
      const list = lists.get(key) ?? [];
      list.push(String(value));
      lists.set(key, list);
      return list.length;
    },
    hashes,
  };
}

function card(partial: Partial<Company> & { id: string; domain: string; email: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain,
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    whySources: [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: partial.email,
    emailSource: "https://northwind.example/contact",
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
    hunterScore: 70,
    filedOn: "2026-11-01",
    enrichment: "enriched",
    contactSource: "Public page",
    place: "Calgary, Alberta, Canada",
    emailMx: true,
    cardFlags: [],
    pipeline: "",
    pipelineOn: "",
    cocoDraft: "checked",
    consent: partial.consent ?? {
      country: "Canada",
      publishedEmailUrl: `https://${partial.domain}/team`,
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People lead for the team a retreat is offered to.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    },
  };
}

function captureInfo() {
  const lines: string[] = [];
  const original = console.info;
  console.info = (line?: unknown) => {
    lines.push(String(line ?? ""));
  };
  return {
    lines,
    restore() {
      console.info = original;
    },
  };
}

function complianceLogs(lines: string[]) {
  return lines.flatMap((line) => {
    try {
      const row = JSON.parse(line) as { compliance?: string; result?: string; reason?: string; dedupe?: string };
      return row.compliance ? [row] : [];
    } catch {
      return [];
    }
  });
}

async function postDraft(company: Company, redis: ReturnType<typeof memoryRedis>) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [company] });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [company.id]: JSON.stringify({
      cardId: company.id,
      touches: 0,
      events: [],
      queue: { queuedAt: "2026-12-16T15:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
    }),
  });
  return handleOutreach(
    new Request("https://www.unearthself.xyz/api/hunter/outreach", {
      method: "POST",
      headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
      body: JSON.stringify({
        eventId: randomUUID(),
        cardId: company.id,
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
}

test("a suite-listed lead is not drafted, and the log has the reason without the person", async () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = WRITE;
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const company = card({ id: "suite-draft", domain: "wsp.com", email: "people@wsp.com" });
  const info = captureInfo();
  try {
    const response = await postDraft(company, redis);
    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: string; reasons?: string[] };
    assert.equal(body.error, "compliance");
    assert.match(body.reasons?.join(" ") ?? "", /suite/);
    const stored = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[company.id] ?? "";
    assert.equal(stored.includes("drafted"), false);
    const logged = complianceLogs(info.lines);
    assert.equal(logged.at(-1)?.compliance, "draft");
    assert.equal(logged.at(-1)?.result, "blocked");
    assert.match(logged.at(-1)?.reason ?? "", /suite/);
    const text = info.lines.join("\n");
    assert.equal(text.includes(company.email), false);
    assert.equal(text.includes("Ada North"), false);
    assert.equal(text.includes(company.domain), false);
  } finally {
    info.restore();
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  }
});

test("a lead that passes the gate can be drafted and sent, and a suite lead is not sent", async () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = WRITE;
  setHumanSendModeForTests("live");
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const ready = card({ id: "clear-lead", domain: "clear.example", email: "ada@clear.example" });
  const suite = card({ id: "suite-send", domain: "grindstonepaving.com", email: "people@grindstonepaving.com" });
  const info = captureInfo();
  const sent: string[] = [];
  const mailbox: GmailSender = {
    accountEmail: HUMAN_SEND_ACCOUNT,
    googleSub: "google-sub-1",
    async sendRaw(raw: string) {
      sent.push(raw);
      return { id: "m-1", threadId: "thread-1" };
    },
  };
  try {
    const drafted = await postDraft(ready, redis);
    assert.equal(drafted.status, 200);
    const filed = (await redis.get(LEADS_KEY)) as { companies: Company[] };
    filed.companies = filed.companies.map((item) => (item.id === ready.id ? { ...item, cocoDraft: "checked" } : item));
    await redis.set(LEADS_KEY, filed);
    const record = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[ready.id] ?? "{}") as {
      drafts?: { "1"?: { subject?: string; body?: string } };
    };
    assert.equal(record.drafts?.["1"]?.subject, "A short note");
    const clearLog = complianceLogs(info.lines).find((row) => row.result === "clear");
    assert.equal(clearLog?.compliance, "draft");

    const letter = noHookLetter(ready) ?? cocoLetter(ready);
    assert.ok(letter);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [ready.id]: JSON.stringify({
        cardId: ready.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const preview = await previewOutreach(ready.id, 1);
    const passed = await sendOutreachNow({
      cardId: ready.id,
      touch: 1,
      contentHash: preview.contentHash,
      sender: mailbox,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(passed.ok, true, passed.reason);
    assert.equal(sent.length, 1);
    const sendClear = complianceLogs(info.lines).filter((row) => row.compliance === "pre-send" && row.result === "clear");
    assert.equal(sendClear.length, 2);

    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [suite] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [suite.id]: JSON.stringify({
        cardId: suite.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const suiteLetter = noHookLetter(suite) ?? cocoLetter(suite);
    assert.ok(suiteLetter);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [suite.id]: JSON.stringify({
        cardId: suite.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: suiteLetter.subject, body: suiteLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const suitePreview = await previewOutreach(suite.id, 1);
    const blocked = await sendOutreachNow({
      cardId: suite.id,
      touch: 1,
      contentHash: suitePreview.contentHash,
      sender: mailbox,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "compliance");
    assert.equal(sent.length, 1);
    const sendBlock = complianceLogs(info.lines).filter((row) => row.compliance === "pre-send" && row.result === "blocked");
    assert.equal(sendBlock.length, 1);
    assert.match(sendBlock[0]?.reason ?? "", /suite/);
    const text = info.lines.join("\n");
    assert.equal(text.includes(suite.email), false);
    assert.equal(text.includes(ready.email), false);
    assert.equal(text.includes("Ada North"), false);
  } finally {
    info.restore();
    setHumanSendModeForTests(null);
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  }
});

test("the leads cron stages company search through the planner", () => {
  const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
  const hunter = readFileSync(new URL("./leads-hunter.ts", import.meta.url), "utf8");
  const vite = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
  assert.match(cron, /stageSearch: stageCronSearch/);
  assert.match(hunter, /stageSearch\?\.\(\{[\s\S]*segmentId: segment\.id/);
  assert.equal(vite.includes('{ path: "/api/cron/leads-hunter", schedule: "*/30 * * * *" }'), true);

  const alberta = stageCronSearch({ segmentId: "tech", queue: "cities", page: 2, perPage: 100 });
  assert.deepEqual(alberta && companySearchBody(alberta), apolloEntryQuery("tech", 0, 2, 100));
  const energyUs = stageCronSearch({ segmentId: "energy", queue: "us", page: 1, perPage: 100 });
  assert.deepEqual(energyUs && companySearchBody(energyUs), apolloEntryQuery("tech", 2, 1, 100));
  const professional = stageCronSearch({ segmentId: "professional", queue: "canada", page: 1, perPage: 100 });
  assert.deepEqual(professional && companySearchBody(professional), apolloEntryQuery("prof", 0, 1, 100));
  assert.equal(stageCronSearch({ segmentId: "healthcare", queue: "cities", page: 1, perPage: 100 }), null);

  const decision = routeCompliance({
    company: card({ id: "log-only", domain: "clear.example", email: "ada@clear.example" }),
    companies: preservedSentPlaceholders(),
    dnc: [],
    point: "drafted",
    on: "2026-12-17",
  });
  assert.equal(decision.draft, true);
  const info = captureInfo();
  try {
    logCompliance("draft", decision);
    assert.equal(info.lines.join("").includes("ada@clear.example"), false);
  } finally {
    info.restore();
  }
});
