import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { cocoLetter, noHookLetter, noHookSlotText } from "./coco-letter.ts";
import { humanizerCheck } from "./humanizer.ts";
import {
  HUNTER_OUTREACH_KEY,
  RETIRED_SENDER_LINE,
  setDraftHumanizerForTests,
  settleStaleNoHookDraft,
  storeBackgroundDraft,
  unsubscribeBlock,
  unsubscribeUrl,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { STALE_NO_HOOK_BY } from "./hunter-outreach.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { NO_HOOK_SUBJECT } from "./coco-no-hook.ts";
import { noHookTemplateMatches } from "./no-hook-match.ts";

const WRITE = "w".repeat(32);

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? `${partial.id}.example`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "Research card from Hunter.",
    whySources: partial.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People lead",
    email: partial.email ?? "ada@northwind.example",
    emailSource: partial.emailSource ?? "https://northwind.example/team",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    review: partial.review ?? "unreviewed",
    filedOn: partial.filedOn ?? "2026-12-01",
    place: partial.place ?? "Calgary, Alberta, Canada",
    hook: partial.hook,
    signals: partial.signals,
    cocoDraft: partial.cocoDraft,
  };
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Record<string, string>>();
  return {
    async get<T>(key: string) {
      return (values.get(key) as T) ?? null;
    },
    async set(key: string, value: unknown, options?: { nx?: boolean }) {
      if (options?.nx && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    async del(key: string) {
      values.delete(key);
      return 1;
    },
    async incrby(key: string, amount: number) {
      const next = Number(values.get(key) ?? 0) + amount;
      values.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async eval(script: string, keys: string[], args: string[]) {
      if (values.get(keys[0] ?? "") === args[0]) {
        values.delete(keys[0] ?? "");
        return 1;
      }
      return 0;
    },
    async hset(key: string, field: string | Record<string, string>, value?: string) {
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
}

async function draftStatus(redis: ReturnType<typeof memoryRedis>, id: string) {
  const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
  return book?.companies.find((item) => item.id === id)?.cocoDraft;
}

async function recordOf(redis: ReturnType<typeof memoryRedis>, id: string) {
  const raw = await redis.hget(HUNTER_OUTREACH_KEY, id);
  return raw ? (JSON.parse(raw) as OutreachRecord) : null;
}

describe("no-hook template check", { concurrency: 1 }, () => {
  let calls = 0;

  beforeEach(() => {
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    calls = 0;
    setDraftHumanizerForTests((subject, body, reference) => {
      calls += 1;
      return humanizerCheck(subject, body, reference);
    });
  });

  afterEach(() => {
    setDraftHumanizerForTests(null);
    useRedisClientForTests(null);
  });

  test("an exact no-hook letter is checked and the humanizer is not called", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "exact" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    const outcome = await storeBackgroundDraft({ company: card, subject: letter.subject, body: letter.body, noHook: true });
    assert.equal(outcome, "ready");
    assert.equal(calls, 0);
    assert.equal(await draftStatus(redis, card.id), "checked");
    const stored = await recordOf(redis, card.id);
    assert.equal(stored?.draftRejected, undefined);
  });

  test("one character of drift is not checked and does not call the humanizer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "body-drift" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    const outcome = await storeBackgroundDraft({
      company: card,
      subject: letter.subject,
      body: letter.body.replace("Canadian", "Canadien"),
      noHook: true,
    });
    assert.equal(outcome, "ready");
    assert.equal(calls, 0);
    assert.notEqual(await draftStatus(redis, card.id), "checked");
    const stored = await recordOf(redis, card.id);
    assert.equal(stored?.draftRejected?.check, "no-hook-template-drift");

    const subjectCard = company({ id: "subject-drift" });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card, subjectCard] });
    await storeBackgroundDraft({
      company: subjectCard,
      subject: `${letter.subject}.`,
      body: letter.body,
      noHook: true,
    });
    assert.equal(calls, 0);
    const subjectRecord = await recordOf(redis, subjectCard.id);
    assert.equal(subjectRecord?.draftRejected?.check, "no-hook-template-drift");
    assert.notEqual(await draftStatus(redis, subjectCard.id), "checked");
  });

  test("Hello is the exact greeting when there is no usable first name", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "hello", buyerName: "" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    assert.match(letter.body, /^Hello,/);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await storeBackgroundDraft({ company: card, subject: letter.subject, body: letter.body, noHook: true });
    assert.equal(calls, 0);
    assert.equal(await draftStatus(redis, card.id), "checked");
  });

  test("a failing slot or an inexact footer is not pre-cleared", async () => {
    assert.equal(noHookSlotText("O'Reilly, Smith & Co"), true);
    assert.equal(noHookSlotText("Mary-Jane"), true);
    assert.equal(noHookSlotText("A".repeat(80)), true);
    assert.equal(noHookSlotText("A".repeat(81)), false);
    assert.equal(noHookSlotText("x.com"), false);
    assert.equal(noHookSlotText("www.northwind.example"), false);
    assert.equal(noHookSlotText("http://x.com"), false);
    assert.equal(noHookSlotText("https://x.com"), false);

    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const clean = company({ id: "clean-v2" });
    const letter = noHookLetter(clean);
    assert.ok(letter);
    const link = unsubscribeUrl(clean.id);
    assert.ok(link);
    assert.equal(noHookTemplateMatches(clean, letter.subject, letter.body, link), true);
    assert.equal(
      noHookTemplateMatches(clean, letter.subject, `${letter.body}\n\n${unsubscribeBlock(link)}`, link),
      true,
    );

    const allowed = company({ id: "allowed-name", org: "O'Reilly, Smith & Co" });
    const allowedLetter = noHookLetter(allowed);
    assert.ok(allowedLetter);
    const eighty = company({ id: "eighty", org: "N".repeat(80) });
    const eightyLetter = noHookLetter(eighty);
    assert.ok(eightyLetter);

    const cards = [
      clean,
      allowed,
      eighty,
      company({ id: "after-sender" }),
      company({ id: "blank-lines" }),
      company({ id: "trailing-space" }),
      company({ id: "url-company", org: "https://northwind.example" }),
      company({ id: "newline-company", org: "Northwind\nExample" }),
      company({ id: "second-sentence", org: "Northwind Example. They hire fast" }),
      company({ id: "too-long", org: "N".repeat(81) }),
      company({ id: "html-name", buyerName: "<b>Ada</b> North" }),
    ];
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: cards });

    const before = calls;
    await storeBackgroundDraft({ company: clean, subject: letter.subject, body: letter.body, noHook: true });
    assert.equal(await draftStatus(redis, clean.id), "checked");
    await storeBackgroundDraft({
      company: allowed,
      subject: allowedLetter.subject,
      body: allowedLetter.body,
      noHook: true,
    });
    assert.equal(await draftStatus(redis, allowed.id), "checked");
    await storeBackgroundDraft({
      company: eighty,
      subject: eightyLetter.subject,
      body: eightyLetter.body,
      noHook: true,
    });
    assert.equal(await draftStatus(redis, eighty.id), "checked");

    const spaceLink = unsubscribeUrl("trailing-space");
    assert.ok(spaceLink);
    const drifted: Array<{ id: string; body: string }> = [
      {
        id: "after-sender",
        body: `${letter.body}\n\n${RETIRED_SENDER_LINE}\nA second date is open.`,
      },
      {
        id: "blank-lines",
        body: letter.body.replace("\n\n", "\n\n\n"),
      },
      {
        id: "trailing-space",
        body: `${letter.body} \n\n${unsubscribeBlock(spaceLink)}`,
      },
      {
        id: "url-company",
        body: letter.body.replace("Northwind Example", "https://northwind.example"),
      },
      {
        id: "newline-company",
        body: letter.body.replace("Northwind Example", "Northwind\nExample"),
      },
      {
        id: "second-sentence",
        body: letter.body.replace("Northwind Example", "Northwind Example. They hire fast"),
      },
      {
        id: "too-long",
        body: letter.body.replace("Northwind Example", "N".repeat(81)),
      },
      {
        id: "html-name",
        body: letter.body.replace("Hi Ada,", "Hi <b>Ada</b>,"),
      },
    ];
    for (const item of drifted) {
      const card = cards.find((entry) => entry.id === item.id);
      assert.ok(card);
      const outcome = await storeBackgroundDraft({
        company: card,
        subject: letter.subject,
        body: item.body,
        noHook: true,
      });
      assert.equal(outcome, "ready", item.id);
      assert.notEqual(await draftStatus(redis, item.id), "checked", item.id);
      assert.equal((await recordOf(redis, item.id))?.draftRejected?.check, "no-hook-template-drift", item.id);
    }
    const htmlCard = cards.find((entry) => entry.id === "html-name");
    assert.ok(htmlCard);
    const htmlLetter = noHookLetter(htmlCard);
    assert.ok(htmlLetter);
    assert.match(htmlLetter.body, /^Hello,/);
    assert.equal(htmlLetter.body.includes("<"), false);
    assert.equal(noHookTemplateMatches(htmlCard, htmlLetter.subject, htmlLetter.body, unsubscribeUrl(htmlCard.id)), false);
    assert.equal(calls, before);
  });

  test("a hooked letter is checked only when the humanizer passes", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const short = company({
      id: "short",
      hook: { text: "Opened a second office.", sourceUrl: "https://northwind.example/news", sourceDate: "2026-11-01", kind: "news" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [short] });
    await storeBackgroundDraft({ company: short, subject: "A note", body: "Hello from Drumheller." });
    assert.ok(calls >= 1);
    assert.notEqual(await draftStatus(redis, short.id), "checked");
    assert.equal((await recordOf(redis, short.id))?.draftRejected?.check, "humanizer");

    const sourced = company({
      id: "hooked",
      hook: { text: "Opened a second office in Calgary.", sourceUrl: "https://northwind.example/news", sourceDate: "2026-11-01", kind: "news" },
    });
    const letter = cocoLetter(sourced);
    assert.ok(letter);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [short, sourced] });
    const before = calls;
    await storeBackgroundDraft({ company: sourced, subject: letter.subject, body: letter.body });
    assert.ok(calls > before);
    assert.equal(await draftStatus(redis, sourced.id), "checked");
    assert.equal((await recordOf(redis, sourced.id))?.draftRejected, undefined);
  });

  test("a stored v1 no-hook draft is kept, unchecked, and re-queued", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "v1", cocoDraft: "checked" });
    const body = "Hi Ada,\n\nI'm writing to you because Northwind Example is growing its team.";
    const subject = "A different room for the Northwind Example team";
    const record: OutreachRecord = {
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject, body, noHook: true } },
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
    const settled = await settleStaleNoHookDraft(card, { requeue: true });
    assert.equal(settled.kind, "stale");
    if (settled.kind === "stale") assert.equal(settled.wake, true);
    const after = await recordOf(redis, card.id);
    assert.equal(after?.drafts?.["1"]?.subject, subject);
    assert.equal(after?.drafts?.["1"]?.body, body);
    assert.equal(after?.retiredDrafts?.[0]?.subject, subject);
    assert.equal(after?.retiredDrafts?.[0]?.body, body);
    assert.equal(after?.retiredDrafts?.[0]?.reason, "no-hook-template-drift");
    assert.equal(after?.queue?.queuedBy, STALE_NO_HOOK_BY);
    assert.equal(after?.draftRejected?.check, "no-hook-template-drift");
    assert.equal(await draftStatus(redis, card.id), "drafted");
  });

  test("an exact v2 no-hook draft is left untouched", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "v2", cocoDraft: "checked" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    const record: OutreachRecord = {
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: letter.subject, body: letter.body, noHook: true } },
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
    const before = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const settled = await settleStaleNoHookDraft(card, { requeue: true });
    assert.equal(settled.kind, "fresh");
    assert.equal(await redis.hget(HUNTER_OUTREACH_KEY, card.id), before);
    assert.equal(await draftStatus(redis, card.id), "checked");
  });
});
