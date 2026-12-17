import assert from "node:assert/strict";
import test from "node:test";
import { PRESERVED_SENT_CARD_IDS } from "./compliance-gate.ts";
import { routeCompliance, storeComplianceStamps } from "./compliance-route.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { dncField, makeDncEntry } from "./hunter-phase.ts";
import { HUNTER_OUTREACH_KEY, storeBackgroundDraft } from "./hunter-outreach.ts";
import { fileHunterCards, type HunterCard } from "./leads-hunter.ts";
import {
  LEADS_KEY,
  acquireBookLock,
  emptyBook,
  releaseBookLock,
  useBookLockAttemptsForTests,
  useRedisClientForTests,
  type LeadsRedis,
} from "./leads-book.ts";
import { cocoLetter, noHookLetter } from "./coco-letter.ts";
import {
  HUMAN_SEND_ACCOUNT,
  previewOutreach,
  sendOutreachNow,
  setHumanSendModeForTests,
  useBeforeOutreachSendRawForTests,
} from "./outreach-send.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";
import type { Company } from "./lead-score.ts";
import type { GmailSender } from "./gmail-sender.ts";

const ON = "2026-12-17";

function preservedRows() {
  return PRESERVED_SENT_CARD_IDS.map((id) => ({
    id,
    domain: `preserved-sent-${id.toLowerCase()}.example`,
    email: `kept@preserved-sent-${id.toLowerCase()}.example`,
    org: id,
    city: "Calgary" as const,
    industry: "energy" as const,
    sizeBand: "80-800" as const,
    sourceUrl: "https://preserved.example",
    why: "",
    buyerName: "Kept",
    buyerTitle: "People Lead",
    timingNote: "",
    timingScore: 0,
    status: "watch" as const,
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
  }));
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
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: "enriched",
    place: "Calgary, Alberta, Canada",
    pipeline: partial.pipeline ?? "",
    cocoDraft: partial.cocoDraft ?? "checked",
    consent: {
      country: "Canada",
      publishedEmailUrl: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-01T12:00:00.000Z",
      writer: "Chris",
    },
  };
}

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

test("a colleague marked replied, booked, or won, or with a sent outreach record, blocks a second person", () => {
  const book = preservedRows();
  const subject = card({ id: "second", domain: "shared.example", email: "bea@shared.example" });
  for (const pipeline of ["replied", "booked", "won"] as const) {
    const colleague = card({
      id: `first-${pipeline}`,
      domain: "shared.example",
      email: "ada@shared.example",
      pipeline,
      cocoDraft: "checked",
    });
    const decision = routeCompliance({
      company: subject,
      companies: [...book, colleague, subject],
      dnc: [],
      point: "pre_send",
      on: ON,
    });
    assert.equal(decision.draft, false, pipeline);
    assert.equal(decision.reason, "one person per company", pipeline);
  }
  const sentColleague = card({
    id: "first-record",
    domain: "shared.example",
    email: "ada@shared.example",
    pipeline: "",
  });
  const fromRecord = routeCompliance({
    company: subject,
    companies: [...book, sentColleague, subject],
    dnc: [],
    records: new Map([[sentColleague.id, { firstSentAt: "2026-12-02T15:00:00.000Z", touches: 1 }]]),
    point: "pre_send",
    on: ON,
  });
  assert.equal(fromRecord.draft, false);
  assert.equal(fromRecord.reason, "already sent");
});

test("a drafted colleague blocks the later card at pre-send", () => {
  const earlier = card({
    id: "earlier",
    domain: "shared.example",
    email: "ada@shared.example",
    filedOn: "2026-11-01",
    cocoDraft: "checked",
  });
  const later = card({
    id: "later",
    domain: "shared.example",
    email: "bea@shared.example",
    filedOn: "2026-12-01",
    cocoDraft: "checked",
  });
  const decision = routeCompliance({
    company: later,
    companies: [...preservedRows(), earlier, later],
    dnc: [],
    point: "pre_send",
    on: ON,
  });
  assert.equal(decision.draft, false);
  assert.equal(decision.reason, "one person per company");
  const first = routeCompliance({
    company: earlier,
    companies: [...preservedRows(), earlier, later],
    dnc: [],
    point: "pre_send",
    on: ON,
  });
  assert.equal(first.draft, true);
});

test("a preserved sent card with no domain or email blocks, and a later firstSentAt blocks that domain", () => {
  useRedisClientForTests(null);
  const subject = card({ id: "open-lead", domain: "fresh.example", email: "ada@fresh.example" });
  const missing = routeCompliance({
    company: subject,
    companies: [subject],
    dnc: [],
    point: "pre_send",
    on: ON,
  });
  assert.equal(missing.draft, false);
  assert.match(missing.reason, /cannot be matched/);

  const colleague = card({ id: "later-send", domain: "fresh.example", email: "bea@fresh.example", pipeline: "" });
  const sent = routeCompliance({
    company: subject,
    companies: [...preservedRows(), colleague, subject],
    dnc: [],
    records: new Map([[colleague.id, { firstSentAt: "2026-12-03T15:00:00.000Z", touches: 1 }]]),
    point: "drafted",
    on: ON,
  });
  assert.equal(sent.draft, false);
  assert.equal(sent.reason, "already sent");
});

test("filing a card stores the reserved suppression stamp", () => {
  const hunter: HunterCard = {
    domain: "reserve.example",
    org: "Reserve Co",
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://reserve.example/about",
    why: "A leadership offsite.",
    whySources: [],
    signals: [],
    buyerName: "",
    buyerTitle: "",
    email: "",
    emailSource: "",
    profileHits: [],
    hunterRegion: "Alberta",
    apolloBacked: true,
    hunterScore: 70,
    hunterBreak: { profile: 10, access: 10, timing: 10, travel: 10, total: 40 },
  };
  const filed = fileHunterCards([], [hunter], { today: ON });
  const row = filed.companies.find((company) => company.domain === "reserve.example");
  assert.equal(filed.filed, 1);
  assert.match(row?.complianceStamps?.suppression_check_reserved ?? "", /^2026-12-17 /);
});

test("a background draft is skipped when the gate blocks", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const company = card({ id: "suite-predraft", domain: "wsp.com", email: "people@wsp.com" });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [company] });
  try {
    const outcome = await storeBackgroundDraft({ company, subject: "A note", body: "Hello from Drumheller." });
    assert.equal(outcome, "skipped");
    const stored = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[company.id] ?? "";
    assert.equal(stored.includes("Hello from Drumheller"), false);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a do-not-contact entry written after the first check and before sendRaw is not sent", async () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  setHumanSendModeForTests("live");
  const ready = card({ id: "late-dnc", domain: "late-dnc.example", email: "ada@late-dnc.example" });
  const letter = noHookLetter(ready) ?? cocoLetter(ready);
  assert.ok(letter);
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [{ ...ready, cocoDraft: "checked" }] });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [ready.id]: JSON.stringify({
      cardId: ready.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "var-a" } },
    }),
  });
  const sent: string[] = [];
  const mailbox: GmailSender = {
    accountEmail: HUMAN_SEND_ACCOUNT,
    googleSub: "google-sub-1",
    async sendRaw(raw: string) {
      sent.push(raw);
      return { id: "m-1", threadId: "thread-1" };
    },
  };
  useBeforeOutreachSendRawForTests(async () => {
    const entry = makeDncEntry({ domain: ready.domain, reason: "dont-contact", today: ON });
    await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
  });
  try {
    const preview = await previewOutreach(ready.id, 1);
    const result = await sendOutreachNow({
      cardId: ready.id,
      touch: 1,
      contentHash: preview.contentHash,
      sender: mailbox,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "compliance");
    assert.equal(sent.length, 0);
  } finally {
    useBeforeOutreachSendRawForTests(null);
    setHumanSendModeForTests(null);
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  }
});

test("a consent change made during a stamp write survives", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const subject = card({ id: "stamp-card", domain: "stamp.example", email: "ada@stamp.example" });
  const other = card({ id: "other-card", domain: "other.example", email: "bea@other.example" });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [subject, other] });
  const originalGet = redis.get.bind(redis);
  let planted = false;
  redis.get = async <T>(key: string): Promise<T | null> => {
    const value = await originalGet<T>(key);
    if (key !== LEADS_KEY || planted || !value || typeof value !== "object") return value;
    planted = true;
    const stale = structuredClone(value);
    const live = structuredClone(value) as unknown as { companies: Company[] };
    live.companies = live.companies.filter((company) => company.id !== other.id);
    const row = live.companies.find((company) => company.id === subject.id);
    if (row?.consent?.country === "Canada") {
      row.consent = {
        ...row.consent,
        roleFit: "People Lead booked the consent during the stamp.",
        recordedAt: "2026-12-17T18:00:00.000Z",
      };
    }
    live.companies.push(card({ id: "filed-during", domain: "filed.example", email: "cam@filed.example" }));
    await redis.set(LEADS_KEY, live);
    return stale;
  };
  try {
    const result = await storeComplianceStamps(subject.id, {
      suppression_check_reserved: "2026-12-17 clear",
      suppression_check_drafted: "2026-12-17 clear",
      suppression_check_pre_send: "2026-12-17 clear",
    });
    assert.equal(result, "stored");
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const row = stored?.companies.find((company) => company.id === subject.id);
    assert.equal(row?.consent?.country === "Canada" ? row.consent.roleFit : "", "People Lead booked the consent during the stamp.");
    assert.equal(row?.consent?.country === "Canada" ? row.consent.recordedAt : "", "2026-12-17T18:00:00.000Z");
    assert.equal(row?.complianceStamps?.suppression_check_pre_send, "2026-12-17 clear");
    assert.equal(stored?.companies.some((company) => company.id === other.id), false);
    assert.equal(stored?.companies.some((company) => company.id === "filed-during"), true);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a pre-send re-check that cannot store its stamp is not sent", async () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  setHumanSendModeForTests("live");
  const ready = card({ id: "unstamped", domain: "unstamped.example", email: "ada@unstamped.example" });
  const letter = noHookLetter(ready) ?? cocoLetter(ready);
  assert.ok(letter);
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [{ ...ready, cocoDraft: "checked" }] });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [ready.id]: JSON.stringify({
      cardId: ready.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "var-a" } },
    }),
  });
  const sent: string[] = [];
  const mailbox: GmailSender = {
    accountEmail: HUMAN_SEND_ACCOUNT,
    googleSub: "google-sub-1",
    async sendRaw(raw: string) {
      sent.push(raw);
      return { id: "m-1", threadId: "thread-1" };
    },
  };
  useBeforeOutreachSendRawForTests(async () => {
    useBookLockAttemptsForTests(1);
    assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "stamp-held"), true);
  });
  try {
    const preview = await previewOutreach(ready.id, 1);
    const result = await sendOutreachNow({
      cardId: ready.id,
      touch: 1,
      contentHash: preview.contentHash,
      sender: mailbox,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "compliance");
    assert.equal(sent.length, 0);
  } finally {
    await releaseBookLock(redis as unknown as LeadsRedis, "stamp-held");
    useBookLockAttemptsForTests(null);
    useBeforeOutreachSendRawForTests(null);
    setHumanSendModeForTests(null);
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  }
});
