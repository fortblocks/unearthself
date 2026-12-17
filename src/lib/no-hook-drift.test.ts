import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { cocoLetter, letterVoiceReference, noHookCompanyText, noHookFirstNameText, noHookLetter } from "./coco-letter.ts";
import { humanizerCheck } from "./humanizer.ts";
import {
  cocoJoin,
  HUNTER_OUTREACH_KEY,
  readCocoCard,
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
import { redisLockStore } from "./redis-fake.ts";
import { NO_HOOK_SUBJECT, OLD_OPENER_REASON, RETIRED_NO_HOOK_OPENER } from "./coco-no-hook.ts";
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
    consent:
      "consent" in partial
        ? partial.consent
        : {
            country: "Canada",
            publishedEmailUrl: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People lead books team offsites.",
            recordedAt: "2026-12-01T12:00:00.000Z",
            writer: "Chris",
          },
  };
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  return {
    async get<T>(key: string) {
      if (!lock.unexpired(key)) return null;
      return (values.get(key) as T) ?? null;
    },
    async set(key: string, value: unknown, options?: { nx?: boolean; ex?: number }) {
      if (options?.nx && lock.unexpired(key)) return null;
      values.set(key, value);
      lock.keep(key, options);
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
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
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

  test("an old no-hook opener is flagged for a re-draft, and the new openers are not", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "old-opener", cocoDraft: "checked" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    const opener =
      "I'm Chris, one of the founders of Unearth Self. We run team retreats in Drumheller, Alberta, in the Canadian Badlands.";
    assert.equal(letter.body.includes(opener), true);
    const oldBody = letter.body.replace(opener, RETIRED_NO_HOOK_OPENER);
    const link = unsubscribeUrl(card.id);
    assert.equal(noHookTemplateMatches(card, letter.subject, letter.body, link), true);
    assert.equal(noHookTemplateMatches(card, letter.subject, oldBody, link), false);
    const record: OutreachRecord = {
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: letter.subject, body: oldBody, noHook: true, draftedAt: "2026-12-01T00:00:00.000Z" } },
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
    const shown = cocoJoin(card, record, [], "2026-12-02");
    assert.equal(shown.draftFlag, OLD_OPENER_REASON);
    assert.equal(shown.status, OLD_OPENER_REASON);
    const settled = await settleStaleNoHookDraft(card, { requeue: true });
    assert.equal(settled.kind, "stale");
    const after = await recordOf(redis, card.id);
    assert.equal(after?.drafts?.["1"]?.body, oldBody);
    assert.equal(after?.draftRejected?.check, "old-opener");
    assert.equal(cocoJoin(card, after, [], "2026-12-02").draftFlag, OLD_OPENER_REASON);

    const current = company({ id: "new-opener", cocoDraft: "checked" });
    const fresh = noHookLetter(current);
    assert.ok(fresh);
    const freshRecord: OutreachRecord = {
      cardId: current.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: fresh.subject, body: fresh.body, noHook: true } },
    };
    assert.equal(cocoJoin(current, freshRecord, [], "2026-12-02").draftFlag, "");

    const sourced = company({
      id: "hooked-opener",
      hook: {
        text: "Opened a second office in Calgary.",
        sourceUrl: "https://northwind.example/news",
        sourceDate: "2026-11-01",
        kind: "news",
      },
    });
    const hooked = cocoLetter(sourced);
    assert.ok(hooked);
    assert.equal(hooked.body.includes("near Drumheller"), false);
    const voice = humanizerCheck(hooked.subject, hooked.body, letterVoiceReference(sourced));
    assert.equal(voice.pass, true);
    const hookedRecord: OutreachRecord = {
      cardId: sourced.id,
      touches: 0,
      events: [],
      drafts: {
        "1": {
          subject: hooked.subject,
          body: hooked.body.replace(
            "in Drumheller, Alberta, in the Canadian Badlands.",
            "in the Canadian Badlands near Drumheller, Alberta.",
          ),
        },
      },
    };
    assert.equal(cocoJoin(sourced, hookedRecord, [], "2026-12-02").draftFlag, "");
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card, sourced] });
    await redis.hset(HUNTER_OUTREACH_KEY, { [sourced.id]: JSON.stringify(hookedRecord) });
    assert.equal((await settleStaleNoHookDraft(sourced, { requeue: true })).kind, "none");
  });

  test("a failing slot or an inexact footer is not pre-cleared", async () => {
    assert.equal(noHookCompanyText("O'Brien & Sons"), true);
    assert.equal(noHookCompanyText("Smith-Jones (Canada)"), true);
    assert.equal(noHookCompanyText("Café Ñandú"), true);
    assert.equal(noHookCompanyText("O'Reilly, Smith & Co"), true);
    assert.equal(noHookFirstNameText("Mary-Jane"), true);
    assert.equal(noHookFirstNameText("O'Brien"), true);
    assert.equal(noHookCompanyText("A".repeat(80)), true);
    assert.equal(noHookCompanyText("A".repeat(81)), false);
    assert.equal(noHookCompanyText("Acme Co."), false);
    assert.equal(noHookCompanyText("Northwind  Example"), false);
    assert.equal(noHookCompanyText("x.com"), false);
    assert.equal(noHookCompanyText("www.northwind.example"), false);
    assert.equal(noHookCompanyText("http://x.com"), false);
    assert.equal(noHookCompanyText("https://x.com"), false);
    assert.equal(noHookCompanyText("team@northwind"), false);
    assert.equal(noHookFirstNameText("team@northwind"), false);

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
      false,
    );

    const allowedNames = [
      company({ id: "allowed-name", org: "O'Reilly, Smith & Co" }),
      company({ id: "obrien", org: "O'Brien & Sons" }),
      company({ id: "smith", org: "Smith-Jones (Canada)" }),
      company({ id: "cafe", org: "Café Ñandú" }),
      company({ id: "eighty", org: "N".repeat(80) }),
    ];
    const allowedLetters = allowedNames.map((card) => {
      const filled = noHookLetter(card);
      assert.ok(filled, card.id);
      return filled;
    });

    const slotOrgs = [
      ["nel", `Northwind${"\u0085"}`],
      ["c1", `Northwind${"\u0081"}`],
      ["ideographic", "example。com"],
      ["fullwidth", "www．example．com"],
      ["bang", "Northwind！Hire now"],
      ["markdown", "[example。com](www．example．com)"],
      ["at-sign", "team@northwind"],
      ["zwsp", `Northwind${"\u200B"}`],
      ["bom", `${"\uFEFF"}Northwind`],
      ["bidi", `Northwind${"\u202E"}Example`],
      ["double-space", "Northwind  Example"],
      ["co", "Acme Co."],
      ["url-company", "https://northwind.example"],
      ["newline-company", "Northwind\nExample"],
      ["second-sentence", "Northwind Example. They hire fast"],
      ["too-long", "N".repeat(81)],
    ] as const;
    const cards = [
      clean,
      ...allowedNames,
      company({ id: "after-sender" }),
      company({ id: "blank-lines" }),
      company({ id: "trailing-space" }),
      ...slotOrgs.map(([id, org]) => company({ id, org })),
      company({ id: "html-name", buyerName: "<b>Ada</b> North" }),
    ];
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: cards });

    const before = calls;
    await storeBackgroundDraft({ company: clean, subject: letter.subject, body: letter.body, noHook: true });
    assert.equal(await draftStatus(redis, clean.id), "checked");
    for (let index = 0; index < allowedNames.length; index += 1) {
      const card = allowedNames[index];
      const filled = allowedLetters[index];
      assert.ok(card && filled);
      await storeBackgroundDraft({ company: card, subject: filled.subject, body: filled.body, noHook: true });
      assert.equal(await draftStatus(redis, card.id), "checked", card.id);
    }
    assert.equal(calls, before);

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
    assert.equal(calls, before);

    const slotBodies = [
      ...slotOrgs.map(([id, org]) => ({ id, body: letter.body.replace("Northwind Example", org) })),
      { id: "html-name", body: letter.body.replace("Hi Ada,", "Hi <b>Ada</b>,") },
    ];
    for (const item of slotBodies) {
      const card = cards.find((entry) => entry.id === item.id);
      assert.ok(card);
      const at = calls;
      const outcome = await storeBackgroundDraft({
        company: card,
        subject: letter.subject,
        body: item.body,
        noHook: true,
      });
      assert.equal(outcome, "ready", item.id);
      assert.ok(calls > at, item.id);
      const stored = await recordOf(redis, item.id);
      // The HTML token is not pre-cleared. The company sentence is still clean, so the Humanizer can pass.
      if (item.id === "html-name") {
        assert.equal(await draftStatus(redis, item.id), "checked", item.id);
        assert.equal(stored?.draftRejected, undefined, item.id);
        assert.equal(stored?.drafts?.["1"]?.humanizerPass, true, item.id);
      } else {
        assert.notEqual(await draftStatus(redis, item.id), "checked", item.id);
        assert.equal(stored?.draftRejected?.check, "humanizer", item.id);
      }
    }
    const htmlCard = cards.find((entry) => entry.id === "html-name");
    assert.ok(htmlCard);
    const htmlLetter = noHookLetter(htmlCard);
    assert.ok(htmlLetter);
    assert.match(htmlLetter.body, /^Hello,/);
    assert.equal(htmlLetter.body.includes("<"), false);
    assert.equal(noHookTemplateMatches(htmlCard, htmlLetter.subject, htmlLetter.body, unsubscribeUrl(htmlCard.id)), false);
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

  test("a stored no-hook letter with the old intro, old close, and trailing separator matches and stays checked", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "stored-intro", cocoDraft: "checked" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    const stored = letter.body
      .replace(
        "I'm Chris, one of the founders of Unearth Self",
        "I'm Christopher, one of the founders of Unearth Self",
      )
      .replace(/\nKind regards,\nChris$/, "\nKind regards,\nChristopher\n\n---");
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    assert.equal(noHookTemplateMatches(card, letter.subject, stored, link), true);
    assert.equal(noHookTemplateMatches(card, letter.subject, `${stored}\n\n${unsubscribeBlock(link)}`, link), false);
    const record: OutreachRecord = {
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: letter.subject, body: stored, noHook: true } },
    };
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
    const settled = await settleStaleNoHookDraft(card);
    assert.equal(settled.kind, "fresh");
    assert.equal(await draftStatus(redis, card.id), "checked");
    const opened = await readCocoCard(card.id);
    assert.equal(opened?.body, stored);
    assert.equal(opened?.body.includes("I'm Christopher, one of the founders of Unearth Self"), true);
    assert.equal(opened?.body.endsWith("Kind regards,\nChristopher\n\n---"), true);
    assert.equal(await draftStatus(redis, card.id), "checked");
    const after = await recordOf(redis, card.id);
    assert.equal(after?.drafts?.["1"]?.body, stored);
    assert.equal(after?.draftRejected, undefined);

    const sourced = company({
      id: "stored-hooked-intro",
      hook: {
        text: "Opened a second office in Calgary.",
        sourceUrl: "https://northwind.example/news",
        sourceDate: "2026-11-01",
        kind: "news",
      },
    });
    const hooked = cocoLetter(sourced);
    assert.ok(hooked);
    const hookedStored = hooked.body
      .replace(
        "I'm Chris, one of the founders of Unearth Self",
        "I'm Christopher, one of the founders of Unearth Self",
      )
      .replace(/\nKind regards,\nChris$/, "\nKind regards,\nChristopher\n\n---");
    const view = cocoJoin(
      sourced,
      {
        cardId: sourced.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: hooked.subject, body: hookedStored } },
      },
      [],
      "2026-12-02",
    );
    assert.equal(view.body, hookedStored);
    assert.equal(view.body.includes("I'm Christopher, one of the founders"), true);
    assert.equal(view.body.endsWith("Kind regards,\nChristopher\n\n---"), true);
  });
});
