import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, test } from "node:test";
import { draftFor } from "./bot-copy.ts";
import {
  COCO_INTRO,
  COCO_INTROS,
  cocoLetter,
  cocoLetterSubject,
  draftLeaksInternal,
  letterParagraph,
  draftMentionsTessAndI,
  greetingNameCheck,
  isCodeLikeFact,
  isSourcedFact,
  letterSpecifics,
  letterVoiceReference,
  noHookLetter,
  noHookLetterReference,
  renderCocoLetter,
  usableFirstName,
} from "./coco-letter.ts";
import { NO_HOOK_FALLBACK, NO_HOOK_SUBJECT, NO_HOOK_TEMPLATE, setNoHookSlotForTests } from "./coco-no-hook.ts";
import type { Lead } from "../data/desk.ts";
import { humanizerCheck } from "./humanizer.ts";
import { approvableLetter, predraftFiledLeads, predraftFollowsHunter } from "./coco-predraft.ts";
import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { cardHasNothingSourced, leadOnDefaultView } from "./coco-draft.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import { handleHunterRead } from "./hunter-read.ts";
import {
  HUNTER_OUTREACH_KEY,
  enqueueOutreach,
  cocoJoin,
  cocoStage,
  BOT_SEND_RECORD_ERROR,
  handleOutreach,
  recordHumanOutreachSend,
  draftRejectionCheck,
  readCocoCard,
  replaceUnsentNoHookDraft,
  saveCocoDraftEdit,
  clearLeakedDrafts,
  clearUnsourcedSitePredrafts,
  COCO_PREDRAFT_BY,
  BADLANDS_BUSINESS_LINE,
  OUTREACH_EMAIL_ADDRESS,
  OUTREACH_SOLICITATION_LINE,
  UNSUBSCRIBE_NOTICE,
  OUTREACH_SEND_ENABLED,
  OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER,
  setBadlandsFooterChoiceForTests,
  SEND_DISABLED,
  sendingOffDeskLine,
  setOutreachSendEnabledForTests,
  setUnearthFromAddressForTests,
  storeBackgroundDraft,
  unsubscribeBlock,
  unsubscribePlain,
  unsubscribeUrl,
  wakeCocoDraft,
  withdrawWording,
} from "./hunter-outreach.ts";
import { mergeHunterCompanies, spendCounterKey } from "./hunter-phase.ts";
import { hunterCardWhy } from "./leads-hunter.ts";
import { LEADS_KEY, emptyBook, loadBook, saveBook, upsertCompany, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { LeadCardActions } from "./lead-card-view.ts";
import { draftProblems, letterForWordCount, refreshUnsentDrafts, wordCount } from "./lead-copy.ts";
import { ensureUnsubscribeLink, outreachFooterPlainLines } from "./outreach-desk.ts";
import { renderOutreachParts } from "./outreach-rfc822.ts";
import { edmontonToday, ingestWhy, type Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);
const CARDS = "c".repeat(32);

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  let failOutreach = false;
  const redis = {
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
    async hset(key: string, field: string | Record<string, string>, value?: string) {
      if (failOutreach && key === HUNTER_OUTREACH_KEY) throw new Error("outreach down");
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
    hashes,
    setFailOutreach(next: boolean) {
      failOutreach = next;
    },
  };
  return redis;
}

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? "northwind.example",
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: "https://northwind.example/about",
    why: partial.why ?? "The about page names a leadership offsite.",
    whySources: [{ url: "https://northwind.example/about", label: "About" }],
    hook:
      "hook" in partial
        ? partial.hook
        : {
            text: "The about page names a leadership offsite.",
            sourceUrl: "https://northwind.example/about",
            sourceDate: "2026-11-01",
            kind: "offsite",
          },
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: "People Lead",
    email: partial.email ?? "ada@northwind.example",
    emailSource: partial.emailSource ?? "https://northwind.example/contact",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: partial.draftSubject ?? "",
    draftBody: partial.draftBody ?? "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "unreviewed",
    hunterScore: partial.hunterScore ?? 70,
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: partial.enrichment ?? "enriched",
    contactSource: "Public page",
    place: "place" in partial ? partial.place : "Calgary, Alberta, Canada",
    apolloIndustry: partial.apolloIndustry,
    facts: partial.facts,
    emailMx: partial.emailMx,
    cardFlags: partial.cardFlags,
    pipeline: partial.pipeline ?? "",
    signals: partial.signals,
    profileHits: partial.profileHits,
    consent:
      "consent" in partial
        ? partial.consent
        : {
            country: "Canada",
            publishedEmailUrl: "https://northwind.example/contact",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead, checked 2026-12-01",
            recordedAt: "2026-12-01T12:00:00.000Z",
            writer: "Chris",
          },
  };
}

/**
 * @upstash/redis 1.41 hset is (key, fields). The third argument is ignored.
 * A string in the fields slot is stored as one character per index, not as a card.
 */
function upstashRedis() {
  const redis = memoryRedis();
  const hashes = redis.hashes;
  redis.hset = async (key: string, fieldOrFields: string | Record<string, string>, value?: string) => {
    const hash = hashes.get(key) ?? {};
    if (fieldOrFields && typeof fieldOrFields === "object") {
      for (const [field, item] of Object.entries(fieldOrFields)) hash[field] = item;
    } else if (typeof fieldOrFields === "string") {
      for (const [index, char] of Object.entries(fieldOrFields)) hash[index] = char;
      void value;
    }
    hashes.set(key, hash);
    return 1;
  };
  return redis;
}

async function seed(redis: ReturnType<typeof memoryRedis>, companies: Company[]) {
  await redis.set(LEADS_KEY, { ...emptyBook(), companies });
}

async function post(body: unknown) {
  return handleOutreach(
    new Request("https://www.unearthself.xyz/api/hunter/outreach", {
      method: "POST",
      headers: { authorization: `Bearer ${WRITE}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

function letter(cardId: string, type: string, extra: Record<string, unknown> = {}) {
  const event: Record<string, unknown> = {
    eventId: randomUUID(),
    cardId,
    type,
    at: new Date().toISOString(),
    touch: 1,
    ...extra,
  };
  if (type === "drafted" || type === "send_approved") {
    event.subject = extra.subject ?? "A short note";
    event.body = extra.body ?? "Hello from Drumheller.";
  }
  if (type === "drafted") {
    event.variantId = extra.variantId ?? "var-a";
    event.experimentId = extra.experimentId ?? "exp-1";
  }
  return event;
}

function approvableCopy(card: Company, link: string) {
  const draft = cocoLetter(card);
  if (!draft) throw new Error("expected a letter");
  void link;
  return { subject: draft.subject, body: draft.body };
}

/** Stores a desk edit. The automatic check sets checked. This does not write sendApproved. */
async function approveWording(input: { cardId: string; subject: string; body: string }) {
  const loaded = await loadBook();
  const company = loaded.book.companies.find((item) => item.id === input.cardId);
  const rejection = draftRejectionCheck(input.subject, input.body, company?.org);
  if (rejection) return { ok: false as const, error: rejection };
  if (input.body.includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER)) {
    return { ok: false as const, error: "sender-identification" };
  }
  if (greetingNameCheck(input.body)) return { ok: false as const, error: "greeting-name" };
  const voice = humanizerCheck(input.subject, input.body, company ? letterVoiceReference(company) : undefined, company);
  if (!voice.pass) return { ok: false as const, error: "humanizer", reasons: voice.notes };
  const saved = await saveCocoDraftEdit({ cardId: input.cardId, touch: 1, subject: input.subject, body: input.body });
  if (!saved.ok) return saved;
  return { ok: true as const, stage: "draft-ready" as const, warnings: saved.warnings };
}

describe("coco approve and draft", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ["HUNTER_WRITE_TOKEN", "HUNTER_CARDS_TOKEN", "HUNTER_READ_TOKEN", "COCO_DRAFT_WEBHOOK_URL", "COCO_DRAFT_WEBHOOK_KEY", "COCO_DRAFT_WEBHOOK_HEADER"]) {
      previous[key] = process.env[key];
    }
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    setBadlandsFooterChoiceForTests("A");
    setOutreachSendEnabledForTests(true);
    setUnearthFromAddressForTests(null);
    setNoHookSlotForTests(null);
    delete process.env.COCO_DRAFT_WEBHOOK_URL;
    delete process.env.COCO_DRAFT_WEBHOOK_KEY;
    delete process.env.COCO_DRAFT_WEBHOOK_HEADER;
  });

  afterEach(() => {
    setBadlandsFooterChoiceForTests(null);
    setOutreachSendEnabledForTests(null);
    setUnearthFromAddressForTests(null);
    setNoHookSlotForTests(null);
    useRedisClientForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("a rejected coco event logs the card id and the reason code", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "campfire" });
    await seed(redis, [card]);
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    try {
      const drafting = await post(letter(card.id, "drafting"));
      assert.equal(drafting.status, 409);
    } finally {
      console.info = original;
    }
    const reason = lines
      .map((line) => {
        try {
          return JSON.parse(line) as { coco?: string; cardId?: string; error?: string };
        } catch {
          return null;
        }
      })
      .find((item) => item?.coco === "rejected");
    assert.equal(reason?.error, "queue");
    assert.equal(reason?.cardId, card.id);
    assert.equal(JSON.stringify(reason).includes("@"), false);
  });

  test("a 400 names the failed check and stores no draft text", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "reject-card" });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    const secret = "BODY-SECRET-REJECT";
    try {
      const cases: Array<{ body: Record<string, unknown>; check: string; field: string }> = [
        { body: letter(card.id, "drafted", { eventId: "not-a-uuid" }), check: "eventId-not-uuidv4", field: "eventId" },
        { body: letter(card.id, "drafted", { subject: "SUBJECT-SECRET\nline", body: "Hello." }), check: "subject-multiline", field: "subject" },
        { body: letter(card.id, "drafted", { body: `${secret}${"a".repeat(4096)}` }), check: "body-too-long", field: "body" },
        { body: letter(card.id, "drafted", { body: `${secret} \u2014 there` }), check: "em-dash", field: "body" },
        { body: letter(card.id, "drafted", { body: `${secret} is $12` }), check: "price", field: "body" },
        { body: letter(card.id, "drafted", { experimentId: "not a slug" }), check: "experimentId", field: "experimentId" },
        { body: letter(card.id, "drafted", { variantId: "not a slug" }), check: "variantId", field: "variantId" },
        { body: letter(card.id, "drafted", { touch: undefined }), check: "missing-touch", field: "touch" },
      ];
      for (const item of cases) {
        const response = await post(item.body);
        assert.equal(response.status, 400, item.check);
        assert.deepEqual(await response.json(), { error: "invalid", field: item.field });
      }
    } finally {
      console.info = original;
    }
    const logged = lines.map((line) => JSON.parse(line) as { cardId?: string; type?: string; status?: number; check?: string });
    for (const check of ["eventId-not-uuidv4", "subject-multiline", "body-too-long", "em-dash", "price", "experimentId", "variantId", "missing-touch"]) {
      const line = logged.find((item) => item.check === check);
      assert.equal(line?.cardId, card.id, check);
      assert.equal(line?.type, "drafted", check);
      assert.equal(line?.status, 400, check);
    }
    const text = lines.join("\n");
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes("SUBJECT-SECRET"), false);
    assert.equal(text.includes(WRITE), false);
    assert.equal(text.includes("\u2014"), false);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      draftRejected?: { at?: string; check?: string };
      drafts?: unknown;
    };
    assert.equal(stored.draftRejected?.check, "missing-touch");
    assert.match(stored.draftRejected?.at ?? "", /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(JSON.stringify(stored).includes("a".repeat(80)), false);
    assert.equal(JSON.stringify(stored).includes("SUBJECT-SECRET"), false);
    const view = await readCocoCard(card.id);
    assert.equal(view?.draftRejected?.check, "missing-touch");
    assert.equal(view?.subject, "A short note");
    assert.equal(view?.body.includes("$12"), true);
    const accepted = await post(letter(card.id, "drafted", { subject: "A short note", body: "Hello from Drumheller." }));
    assert.equal(accepted.status, 200);
    const after = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { draftRejected?: { check?: string } };
    assert.equal(after.draftRejected?.check, "humanizer");
    const ready = await readCocoCard(card.id);
    assert.equal(ready?.draftRejected?.check, "humanizer");
    assert.equal(ready?.subject, "A short note");
    assert.equal(ready?.body.includes("Hello from Drumheller."), true);
  });

  test("draft sources are stored beside the letter and stay out of the email", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "sourced", why: "A public team page." });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const link = unsubscribeUrl(card.id) ?? "";
    const page = "https://northwind.example/offsite";
    const later = "https://northwind.example/news";

    const plain = await post(letter(card.id, "drafted", { subject: "A short note", body: "Hello from Drumheller." }));
    assert.equal(plain.status, 200);
    const bare = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { body: string; sources?: unknown } };
    };
    assert.equal(bare.drafts["1"].sources, undefined);
    assert.equal(bare.drafts["1"].body.includes(page), false);
    assert.equal(bare.drafts["1"].body.includes(link), false);

    const cited = await post(letter(card.id, "drafted", {
      subject: "A short note",
      body: "Hello from Drumheller.",
      sources: [{ url: page, note: "Leadership offsite" }, { url: `${page}/team` }],
    }));
    assert.equal(cited.status, 200);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { subject: string; body: string; sources?: Array<{ url: string; note?: string }> } };
      events: Array<Record<string, unknown>>;
    };
    assert.deepEqual(stored.drafts["1"].sources, [
      { url: page, note: "Leadership offsite" },
      { url: `${page}/team` },
    ]);
    assert.equal(stored.drafts["1"].body.includes(page), false);
    assert.equal(stored.drafts["1"].body.includes(link), false);
    assert.equal(stored.events.some((event) => "sources" in event), false);
    const joined = await readCocoCard(card.id);
    assert.deepEqual(joined?.sources, stored.drafts["1"].sources);
    assert.equal(joined?.body.includes(page), false);

    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    const junk: Array<{ sources: unknown; label: string }> = [
      { label: "http", sources: [{ url: "http://northwind.example/offsite" }] },
      { label: "script", sources: [{ url: "javascript:alert(1)" }] },
      { label: "extra", sources: [{ url: page, label: "nope" }] },
      { label: "note", sources: [{ url: page, note: 4 }] },
      { label: "shape", sources: "https://northwind.example/offsite" },
      { label: "missing-url", sources: [{ note: "Leadership offsite" }] },
      { label: "cap", sources: Array.from({ length: 11 }, (_, index) => ({ url: `https://northwind.example/p${index}` })) },
    ];
    try {
      for (const item of junk) {
        const response = await post(letter(card.id, "drafted", { sources: item.sources }));
        assert.equal(response.status, 400, item.label);
        assert.deepEqual(await response.json(), { error: "invalid", field: "sources" });
      }
      const onSend = await post(letter(card.id, "send_approved", { body: `Hello from Drumheller.\n${link}`, sources: [{ url: page }] }));
      assert.equal(onSend.status, 403);
      assert.deepEqual(await onSend.json(), { error: BOT_SEND_RECORD_ERROR });
    } finally {
      console.info = original;
    }
    const logged = lines.map((line) => JSON.parse(line) as { cardId?: string; type?: string; status?: number; check?: string; field?: string });
    const rejected = logged.filter((item) => item.check === "sources");
    assert.equal(rejected.length, junk.length);
    for (const line of rejected) {
      assert.equal(line.cardId, card.id);
      assert.equal(line.status, 400);
    }
    assert.equal(lines.join("\n").includes(page), false);
    const kept = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { sources?: Array<{ url: string }> } };
      sendApproved?: unknown;
    };
    assert.deepEqual(kept.drafts["1"].sources, stored.drafts["1"].sources);
    assert.equal(kept.sendApproved, undefined);

    const ten = Array.from({ length: 10 }, (_, index) => ({ url: `https://northwind.example/p${index}` }));
    assert.equal((await post(letter(card.id, "drafted", { sources: ten }))).status, 200);
    const capped = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { sources?: unknown[] } };
    };
    assert.equal(capped.drafts["1"].sources?.length, 10);

    const edited = await saveCocoDraftEdit({
      cardId: card.id,
      touch: 1,
      subject: "Edited subject",
      body: "Edited letter.",
    });
    assert.equal(edited.ok, true);
    const afterEdit = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { editedSubject?: string; editedBody?: string; sources?: Array<{ url: string }> } };
    };
    assert.equal(afterEdit.drafts["1"].editedSubject, "Edited subject");
    assert.equal(afterEdit.drafts["1"].editedBody?.includes(page), false);
    assert.equal(afterEdit.drafts["1"].editedBody?.includes("https://northwind.example/p0"), false);
    assert.equal(afterEdit.drafts["1"].editedBody?.includes(link), false);
    assert.deepEqual(afterEdit.drafts["1"].sources, ten);

    const replaced = await post(letter(card.id, "drafted", {
      body: "The latest letter.",
      sources: [{ url: later, note: "A later page" }],
    }));
    assert.equal(replaced.status, 200);
    const next = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { body: string; sources?: Array<{ url: string; note?: string }> } };
    };
    assert.deepEqual(next.drafts["1"].sources, [{ url: later, note: "A later page" }]);
    assert.equal(next.drafts["1"].body.includes(later), false);
    assert.equal(next.drafts["1"].body.includes("https://northwind.example/p0"), false);

    const cleared = await post(letter(card.id, "drafted", { body: "No citations." }));
    assert.equal(cleared.status, 200);
    const gone = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { sources?: unknown } };
    };
    assert.equal(gone.drafts["1"].sources, undefined);

    const restored = await post(letter(card.id, "drafted", {
      body: "Hello from Drumheller.",
      sources: [{ url: page, note: "Leadership offsite" }],
    }));
    assert.equal(restored.status, 200);
    const approved = await approveWording({ cardId: card.id, ...approvableCopy(card, link) });
    assert.equal(approved.ok, true);
    const sent = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      sendApproved?: Record<string, unknown>;
      drafts: { "1": { sources?: Array<{ url: string; note?: string }> } };
    };
    assert.equal(sent.sendApproved, undefined);
    assert.deepEqual(sent.drafts["1"].sources, [{ url: page, note: "Leadership offsite" }]);

    const cardView = await handleHunterRead(
      new Request(`https://www.unearthself.xyz/api/hunter/read?view=card&id=${card.id}`, {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    const cardBody = (await cardView.json()) as { card: { sendApproved: Record<string, unknown> | null } };
    assert.equal(JSON.stringify(cardBody.card.sendApproved).includes(page), false);
    assert.equal(JSON.stringify(cardBody.card.sendApproved).includes("sources"), false);
  });

  test("the coco wake log names the card and not the key", async () => {
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://coco.example/hook";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const lines: string[] = [];
    const errors: string[] = [];
    const original = console.info;
    const originalError = console.error;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    console.error = (line?: unknown) => {
      errors.push(String(line ?? ""));
    };
    try {
      const woke = await wakeCocoDraft("ready-card", async () => ({ status: 202 }));
      assert.equal(woke.status, 202);
      const failed = await wakeCocoDraft("ready-card", async () => {
        throw new Error("webhook down");
      });
      assert.equal(failed.status, 0);
    } finally {
      console.info = original;
      console.error = originalError;
    }
    assert.deepEqual(JSON.parse(lines[0] ?? "{}"), { webhook: "coco-draft", cardId: "ready-card", status: 202 });
    assert.deepEqual(JSON.parse(errors[0] ?? "{}"), { webhook: "coco-draft", cardId: "ready-card", status: 0, reason: "thrown" });
    const text = `${lines.join("\n")}\n${errors.join("\n")}`;
    assert.equal(text.includes("secret-key"), false);
    assert.equal(text.includes("X-Coco-Key"), false);
    assert.equal(text.includes("webhook down"), false);
  });

  test("a draft gains the plain unsubscribe link once, and a missing token is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "lupio" });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    const secret = "BODY-SECRET-DRAFT";
    try {
      const missing = await post(letter(card.id, "drafted", { body: secret }));
      assert.equal(missing.status, 200);
      const present = await post(letter(card.id, "drafted", { body: `Already linked.\n\n${link}` }));
      assert.equal(present.status, 200);
    } finally {
      console.info = original;
    }
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { body: string; unsubscribeAppended?: boolean } };
    };
    assert.equal(stored.drafts["1"].body, `Already linked.\n\n${link}`);
    assert.equal(stored.drafts["1"].body.includes("Don't want these emails?"), false);
    assert.equal(stored.drafts["1"].unsubscribeAppended, undefined);
    const added = lines
      .map((line) => {
        try {
          return JSON.parse(line) as { coco?: string };
        } catch {
          return null;
        }
      })
      .filter((item) => item?.coco === "draft-missing-unsubscribe");
    assert.equal(added.length, 0);
    assert.equal(lines.join("\n").includes(secret), false);

    const edited = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: "Newer", body: "Edited letter" });
    assert.equal(edited.ok, true);
    const afterEdit = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { editedBody?: string; unsubscribeAppended?: boolean } };
    };
    assert.equal(afterEdit.drafts["1"].editedBody, "Edited letter");
    assert.equal(afterEdit.drafts["1"].unsubscribeAppended, undefined);
    const again = await saveCocoDraftEdit({
      cardId: card.id,
      touch: 1,
      subject: "Newer",
      body: afterEdit.drafts["1"].editedBody ?? "",
    });
    assert.equal(again.ok, true);
    const kept = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { editedBody?: string } };
    };
    assert.equal(kept.drafts["1"].editedBody, "Edited letter");

    const view = await readCocoCard(card.id);
    assert.equal(view?.body, "Edited letter");
    assert.equal(view?.canApproveWording, false);
    assert.equal((view?.humanizerNotes ?? []).some((note) => note.includes("120 to 180")), true);
    assert.equal(view?.unsubscribeAppended, false);
    assert.equal(view?.wordingNote, "");

    await redis.hset(
      HUNTER_OUTREACH_KEY,
      card.id,
      JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: "Old", body: "Stored without a link." } },
      }),
    );
    const backfillLines: string[] = [];
    console.info = (line?: unknown) => {
      backfillLines.push(String(line ?? ""));
    };
    let filled: Awaited<ReturnType<typeof readCocoCard>> = null;
    try {
      filled = await readCocoCard(card.id);
      const second = await readCocoCard(card.id);
      assert.equal(second?.body, "Stored without a link.");
    } finally {
      console.info = original;
    }
    assert.equal(filled?.body, "Stored without a link.");
    assert.equal(filled?.canApproveWording, false);
    assert.equal(filled?.unsubscribeAppended, false);
    const fills = backfillLines.filter((line) => line.includes("draft-missing-unsubscribe"));
    assert.equal(fills.length, 0);
    const backed = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { body: string } };
    };
    assert.equal(backed.drafts["1"].body, "Stored without a link.");
    assert.equal(backed.drafts["1"].body.includes(link), false);

    assert.equal(unsubscribeUrl(card.id, ""), null);
    delete process.env.HUNTER_WRITE_TOKEN;
    const refusedLines: string[] = [];
    console.info = (line?: unknown) => {
      refusedLines.push(String(line ?? ""));
    };
    let refused: Awaited<ReturnType<typeof saveCocoDraftEdit>>;
    try {
      refused = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: "Newer", body: "TOKEN-SECRET-BODY" });
    } finally {
      console.info = original;
    }
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.error, "no-unsubscribe");
    const reason = refusedLines
      .map((line) => {
        try {
          return JSON.parse(line) as { coco?: string; cardId?: string; error?: string; status?: number };
        } catch {
          return null;
        }
      })
      .find((item) => item?.coco === "rejected");
    assert.deepEqual(reason, { coco: "rejected", cardId: card.id, error: "no-unsubscribe", status: 409 });
    assert.equal(refusedLines.join("\n").includes("TOKEN-SECRET-BODY"), false);
    const quiet = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts: { "1": { body: string; editedBody?: string } };
    };
    assert.equal(quiet.drafts["1"].body.includes("TOKEN-SECRET-BODY"), false);
    assert.equal(quiet.drafts["1"].editedBody ?? "", "");
    process.env.HUNTER_WRITE_TOKEN = WRITE;
  });

  test("approve leaves the card queued when Redis hset stores a field map", async () => {
    const redis = upstashRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "campfire", org: "Campfire Company" });
    await seed(redis, [card]);
    const result = await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" });
    assert.equal(result.ok, true);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.campfire ?? "{}") as {
      queue?: { queuedAt?: string; queuedBy?: string };
    };
    assert.equal(stored.queue?.queuedBy, "chris@unearthself.xyz");
    assert.equal((await readCocoCard(card.id))?.stage, "queued");
    const drafting = await post(letter(card.id, "drafting"));
    assert.equal(drafting.status, 200);
  });

  test("a card under 70 with a person and a verified email can be queued", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const watch = company({ id: "watch-band", city: "Calgary", sizeBand: "80-800", industry: "other" });
    const hold = company({ id: "hold-band", city: "Elsewhere", sizeBand: "unknown", industry: "other" });
    const flagged = company({ id: "stale-band", cardFlags: ["Stale"] });
    const blank = company({ id: "blank-band", email: "   " });
    await seed(redis, [watch, hold, flagged, blank]);
    for (const card of [watch, hold]) {
      assert.equal(cocoJoin(card, null, [], "2026-11-20").canApproveDraft, false, card.id);
      const result = await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" });
      assert.equal(result.ok, true, card.id);
    }
    for (const card of [flagged, blank]) {
      assert.equal(cocoJoin(card, null, [], "2026-11-20").canApproveDraft, false, card.id);
      const result = await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" });
      assert.equal(result.ok, false, card.id);
    }
  });

  test("blocked cards are refused with no write, and a second press queues once", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const cases = [
      company({ id: "not-ready", enrichment: "not-enriched" }),
      company({ id: "quiet", cardFlags: ["No unsolicited email"] }),
      company({ id: "stale", cardFlags: ["Stale"] }),
      company({ id: "unverified", cardFlags: ["Apollo email not verified"] }),
      company({ id: "mx", emailMx: false }),
      company({ id: "blank", email: "" }),
      company({ id: "blocked", domain: "blocked.example", email: "ada@blocked.example" }),
      company({ id: "bounced-mail" }),
      company({ id: "sent-card" }),
    ];
    await seed(redis, cases);
    await redis.hset(
      HUNTER_DNC_KEY,
      "blocked.example|ada@blocked.example",
      JSON.stringify({ domain: "blocked.example", email: "ada@blocked.example", reason: "unsubscribe", addedOn: "2026-11-01", until: "never" }),
    );
    await redis.hset(
      HUNTER_OUTREACH_KEY,
      "bounced-mail",
      JSON.stringify({ cardId: "bounced-mail", touches: 0, bouncedEmail: "ada@northwind.example", events: [] }),
    );
    await redis.hset(
      HUNTER_OUTREACH_KEY,
      "sent-card",
      JSON.stringify({ cardId: "sent-card", touches: 1, firstSentAt: new Date().toISOString(), events: [] }),
    );
    for (const card of cases) {
      const result = await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" });
      assert.equal(result.ok, false, card.id);
      if (!result.ok) assert.ok((result.reasons?.length ?? 0) > 0, card.id);
    }
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.every((item) => item.review !== "approved"), true);
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["not-ready"], undefined);

    delete process.env.HUNTER_WRITE_TOKEN;
    const noLink = await enqueueOutreach({ cardId: "not-ready", queuedBy: "chris@unearthself.xyz" });
    assert.equal(noLink.ok, false);
    process.env.HUNTER_WRITE_TOKEN = WRITE;

    const ready = company({ id: "ready" });
    await seed(redis, [ready]);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://coco.example/hook";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const previousFetch = globalThis.fetch;
    let wakes = 0;
    globalThis.fetch = (async () => {
      wakes += 1;
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    let first: Awaited<ReturnType<typeof enqueueOutreach>>;
    let second: Awaited<ReturnType<typeof enqueueOutreach>>;
    try {
      first = await enqueueOutreach({ cardId: ready.id, queuedBy: "chris@unearthself.xyz" });
      second = await enqueueOutreach({ cardId: ready.id, queuedBy: "chris@unearthself.xyz" });
    } finally {
      globalThis.fetch = previousFetch;
    }
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(wakes, 0);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.ready ?? "{}") as { queue?: { queuedAt: string } };
    assert.ok(stored.queue?.queuedAt);

    const quiet = company({ id: "quiet-hook" });
    await seed(redis, [ready, quiet]);
    delete process.env.COCO_DRAFT_WEBHOOK_URL;
    delete process.env.COCO_DRAFT_WEBHOOK_KEY;
    delete process.env.COCO_DRAFT_WEBHOOK_HEADER;
    const unset = await enqueueOutreach({
      cardId: quiet.id,
      queuedBy: "chris@unearthself.xyz",
    });
    assert.equal(unset.ok, true);
    assert.ok(JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["quiet-hook"] ?? "{}").queue?.queuedAt);
  });

  test("approving queues the card and does not wake Coco", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis, [company({ id: "wake" }), company({ id: "slow" })]);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://coco.example/hook";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const previousFetch = globalThis.fetch;
    let wakes = 0;
    globalThis.fetch = (async () => {
      wakes += 1;
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    try {
      const failed = await enqueueOutreach({ cardId: "wake", queuedBy: "chris@unearthself.xyz" });
      assert.equal(failed.ok, true);
      const hung = await enqueueOutreach({ cardId: "slow", queuedBy: "chris@unearthself.xyz" });
      assert.equal(hung.ok, true);
    } finally {
      globalThis.fetch = previousFetch;
    }
    assert.equal(wakes, 0);
    assert.ok(JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.slow ?? "{}").queue?.queuedAt);
  });

  test("if the queue write fails the card stays approved and is not listed", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis, [company({ id: "queue-fail" })]);
    redis.setFailOutreach(true);
    const result = await enqueueOutreach({ cardId: "queue-fail", queuedBy: "chris@unearthself.xyz" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "queue");
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies[0]?.review, "unreviewed");
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["queue-fail"], undefined);
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    const queued = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read?view=queued", {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    assert.equal(queued.status, 200);
    assert.equal(((await queued.json()) as { total: number }).total, 0);
  });

  test("claims, drafts, send approval, skips, and follow-up touches", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "coco", why: "A public team page." });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const firstClaim = await post({ eventId: randomUUID(), cardId: card.id, type: "drafting", at: new Date().toISOString(), touch: 1 });
    assert.equal(firstClaim.status, 200);
    const secondClaim = await post({ eventId: randomUUID(), cardId: card.id, type: "drafting", at: new Date().toISOString(), touch: 1 });
    assert.equal(secondClaim.status, 409);
    assert.equal(((await secondClaim.json()) as { error: string }).error, "claimed");

    const raw = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.coco ?? "{}") as {
      drafts: { "1": { claim: { at: string } } };
    };
    raw.drafts["1"].claim.at = new Date(Date.now() - 16 * 60 * 1000).toISOString();
    await redis.hset(HUNTER_OUTREACH_KEY, "coco", JSON.stringify(raw));
    const takeover = await post({ eventId: randomUUID(), cardId: card.id, type: "drafting", at: new Date().toISOString(), touch: 1 });
    assert.equal(takeover.status, 200);

    const bare = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.coco ?? "{}") as {
      drafts: { "1": { claim?: { eventId: string; at: string } } };
      events: unknown[];
    };
    bare.drafts["1"].claim = { eventId: randomUUID(), at: new Date().toISOString() };
    await redis.hset(HUNTER_OUTREACH_KEY, "coco", JSON.stringify(bare));
    const stolen = await post(letter(card.id, "drafted"));
    assert.equal(stolen.status, 409);

    const expired = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.coco ?? "{}") as {
      drafts: { "1": { claim?: { at: string } } };
    };
    if (expired.drafts["1"].claim) expired.drafts["1"].claim.at = new Date(Date.now() - 16 * 60 * 1000).toISOString();
    await redis.hset(HUNTER_OUTREACH_KEY, "coco", JSON.stringify(expired));
    const logs: string[] = [];
    const original = console.info;
    console.info = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    const link = unsubscribeUrl(card.id) ?? "";
    const drafted = await post(letter(card.id, "drafted", { subject: "SUBJECT-SECRET", body: `BODY-SECRET\n${link}` }));
    console.info = original;
    assert.equal(drafted.status, 200);
    assert.equal(logs.join("\n").includes("SUBJECT-SECRET"), false);
    assert.equal(logs.join("\n").includes("BODY-SECRET"), false);
    const afterDraft = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.coco ?? "{}") as {
      events: Array<Record<string, unknown>>;
      drafts: { "1": { subject: string; body: string } };
    };
    assert.equal(JSON.stringify(afterDraft.events).includes("SUBJECT-SECRET"), false);
    assert.equal(afterDraft.drafts["1"].subject, "SUBJECT-SECRET");

    const again = await post(letter(card.id, "drafted", { subject: "Newer", body: "The latest letter." }));
    assert.equal(again.status, 200);
    const latest = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.coco ?? "{}") as { drafts: { "1": { subject: string } } };
    assert.equal(latest.drafts["1"].subject, "Newer");

    const huge = await post(letter(card.id, "drafted", { body: "a".repeat(4097) }));
    assert.equal(huge.status, 400);
    const dash = await post(letter(card.id, "drafted", { body: "Hello \u2014 there" }));
    assert.equal(dash.status, 400);
    const price = await post(letter(card.id, "drafted", { body: "The fee is $12" }));
    assert.equal(price.status, 400);

    const edited = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: "Newer", body: "Edited \u2014 copy is $12" });
    assert.equal(edited.ok, true);
    if (edited.ok) assert.equal((edited.warnings ?? []).length, 2);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies[0]?.draftBody ?? "", "");

    const missingLink = await approveWording({ cardId: card.id, subject: "Newer", body: "No link here." });
    assert.equal(missingLink.ok, false);
    const copy = approvableCopy(card, link);
    const approved = await approveWording({ cardId: card.id, ...copy });
    assert.equal(approved.ok, true);
    if (approved.ok) assert.equal(approved.stage, "draft-ready");
    const duplicateApproval = await post(letter(card.id, "send_approved", { body: `Again\n${link}` }));
    assert.equal(duplicateApproval.status, 403);
    assert.deepEqual(await duplicateApproval.json(), { error: BOT_SEND_RECORD_ERROR });

    const cardView = await handleHunterRead(
      new Request(`https://www.unearthself.xyz/api/hunter/read?view=card&id=${card.id}`, {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    const cardBody = (await cardView.json()) as {
      card: { stage: string; sendApproved: { eventId: string; subject: string; body: string; touch: number } | null };
    };
    assert.equal(cardBody.card.stage, "draft-ready");
    assert.equal(cardBody.card.sendApproved, null);

    const queued = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read?view=queued", {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    const queuedBody = (await queued.json()) as { cards: { id: string }[] };
    assert.equal(queuedBody.cards.some((item) => item.id === card.id), true);

    const withdrawn = await withdrawWording({ cardId: card.id });
    assert.equal(withdrawn.ok, false);
    if (!withdrawn.ok) assert.equal(withdrawn.error, "none");
    const reapproved = await approveWording({ cardId: card.id, ...approvableCopy(card, link) });
    assert.equal(reapproved.ok, true);

    const sent = await recordHumanOutreachSend({
      redis: redis as unknown as LeadsRedis,
      company: card,
      touch: 1,
      subject: "Changed in chat",
      body: `Changed in chat.\n${link}`,
      messageId: "gmail-1",
      threadId: "thread-1",
    });
    assert.equal(sent.ok, true);
    const sentRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.coco ?? "{}") as {
      edited?: boolean;
      sendApproved?: { body: string };
      drafts: { "1": { sent?: { body: string } } };
    };
    assert.equal(sentRecord.edited, true);
    assert.equal(sentRecord.sendApproved, undefined);
    assert.equal(sentRecord.drafts["1"].sent?.body.includes("Changed in chat"), true);

    const follow = await post(letter(card.id, "drafted", { touch: 2, subject: "Follow up", body: "A second note." }));
    assert.equal(follow.status, 200);
    const followApproved = await post(letter(card.id, "send_approved", { touch: 2, body: `A second note.\n${link}` }));
    assert.equal(followApproved.status, 403);
    assert.deepEqual(await followApproved.json(), { error: BOT_SEND_RECORD_ERROR });
    const third = await post(letter(card.id, "drafted", { touch: 3, subject: "Third", body: "Too soon." }));
    assert.equal(third.status, 409);

    const skipped = company({ id: "skip-me" });
    await seed(redis, [card, skipped]);
    assert.equal((await enqueueOutreach({ cardId: skipped.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const skip = await post({
      eventId: randomUUID(),
      cardId: skipped.id,
      type: "draft_skipped",
      at: new Date().toISOString(),
      touch: 1,
      reason: "Title does not fit a team retreat",
    });
    assert.equal(skip.status, 200);
    const skipView = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read?view=card&id=skip-me", {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    const skipCard = (await skipView.json()) as { card: { stage: string; draftSkipped: { reason: string } | null } };
    assert.equal(skipCard.card.stage, "queued");
    assert.equal(skipCard.card.draftSkipped?.reason, "Title does not fit a team retreat");
  });

  test("stage precedence and a desk save leave the outreach draft alone", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const base = company({ id: "stage", review: "approved" });
    const now = Date.now();
    assert.equal(cocoStage(company({ id: "lost", pipeline: "lost" }), { cardId: "lost", touches: 1, repliedAt: new Date().toISOString(), events: [] }, now), "lost");
    assert.equal(cocoStage(company({ id: "won", pipeline: "won" }), { cardId: "won", touches: 0, bookedAt: new Date().toISOString(), events: [] }, now), "won");
    assert.equal(cocoStage(company({ id: "booked", pipeline: "booked" }), null, now), "booked");
    assert.equal(cocoStage(base, { cardId: "stage", touches: 1, repliedAt: new Date().toISOString(), events: [] }, now), "replied");
    assert.equal(cocoStage(base, { cardId: "stage", touches: 1, optedOutAt: new Date().toISOString(), events: [] }, now), "lost");
    assert.equal(cocoStage(base, { cardId: "stage", touches: 1, bouncedAt: new Date().toISOString(), events: [] }, now), "sent");
    assert.equal(
      cocoStage(base, { cardId: "stage", touches: 0, sendApproved: { eventId: "e", touch: 1, subject: "S", body: "B", at: new Date().toISOString() }, drafts: { "1": { subject: "S", body: "B" } }, events: [] }, now),
      "draft-ready",
    );
    assert.equal(cocoStage(base, { cardId: "stage", touches: 0, drafts: { "1": { subject: "S", body: "B" } }, events: [] }, now), "draft-ready");
    assert.equal(
      cocoStage(base, { cardId: "stage", touches: 0, drafts: { "1": { claim: { eventId: "e", at: new Date().toISOString() } } }, events: [] }, now),
      "drafting",
    );
    assert.equal(
      cocoStage(base, { cardId: "stage", touches: 0, draftSkipped: { reason: "No retreat fit", touch: 1, at: new Date().toISOString() }, queue: { queuedAt: new Date().toISOString(), queuedBy: "a@b.c" }, events: [] }, now),
      "queued",
    );
    assert.equal(cocoStage(base, { cardId: "stage", touches: 1, firstSentAt: new Date().toISOString(), events: [] }, now), "sent");
    assert.equal(cocoStage(base, { cardId: "stage", touches: 0, queue: { queuedAt: new Date().toISOString(), queuedBy: "a@b.c" }, events: [] }, now), "queued");
    assert.equal(cocoStage(base, null, now), "queued");
    assert.equal(cocoStage(company({ id: "fresh", review: "unreviewed" }), null, now), "queued");

    await seed(redis, [company({ id: "desk", draftSubject: "stale subject", draftBody: "stale body" })]);
    assert.equal((await enqueueOutreach({ cardId: "desk", queuedBy: "chris@unearthself.xyz" })).ok, true);
    assert.equal((await post(letter("desk", "drafted", { subject: "Desk subject", body: "Desk body" }))).status, 200);
    const loaded = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const stale = loaded?.companies[0];
    assert.ok(stale);
    await saveBook(upsertCompany({ ...emptyBook(), companies: loaded?.companies ?? [] }, { ...stale, draftSubject: "", draftBody: "", why: "Edited on the desk." }));
    const kept = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.desk ?? "{}") as { drafts?: { "1"?: { subject?: string } }; queue?: { queuedAt?: string } };
    assert.equal(kept.drafts?.["1"]?.subject, "Desk subject");
    assert.ok(kept.queue?.queuedAt);
    const refreshed = refreshUnsentDrafts([{ ...stale, draftSubject: "leave me" }], [], new Set(["desk"]));
    assert.equal(refreshed.companies[0]?.draftSubject, "leave me");
  });

  test("a blank buyer is filled from Hunter when the desk has not typed one", () => {
    const start = [{ id: "c", buyerName: "", buyerTitle: "", email: "", emailSource: "", review: "unreviewed" }];
    const hunter = [{ id: "c", buyerName: "Ada North", buyerTitle: "People Lead", email: "ada@northwind.example", emailSource: "https://northwind.example/contact", review: "unreviewed" }];
    const fresh = [{ id: "c", buyerName: "", buyerTitle: "", email: "", emailSource: "", review: "unreviewed" }];
    const filled = mergeHunterCompanies(start, hunter, fresh);
    assert.equal(filled[0]?.buyerName, "Ada North");
    assert.equal(filled[0]?.email, "ada@northwind.example");
    const edited = mergeHunterCompanies(start, hunter, [{ id: "c", buyerName: "Kept Name", buyerTitle: "", email: "", emailSource: "", review: "approved" }]);
    assert.equal(edited[0]?.buyerName, "Kept Name");
    assert.equal(edited[0]?.review, "approved");
  });

  test("the live desk no longer calls the file 27 template or a mail link", () => {
    const desk = readFileSync(new URL("./desk-store.ts", import.meta.url), "utf8");
    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.equal(desk.includes("refreshUnsentDrafts"), false);
    assert.equal(desk.includes("draftForCompany"), false);
    assert.equal(desk.includes("mailto:"), false);
    assert.equal(page.includes("refreshUnsentDrafts"), false);
    assert.equal(page.includes("Write the draft"), false);
    assert.equal(page.includes("mailto:"), false);
    assert.equal(page.includes(">Send<"), false);
  });

  test("a background letter uses one approved intro and never says Tess and I", () => {
    const card = company({
      id: "campfire",
      org: "Northwind Example",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    });
    const letter = cocoLetter(card);
    assert.ok(letter);
    const chosen = COCO_INTROS.filter((intro) => letter.body.includes(intro));
    assert.equal(chosen.length, 1);
    assert.equal(letter.body.includes(COCO_INTRO), true);
    assert.equal(letter.subject, cocoLetterSubject("Northwind Example"));
    assert.equal(letter.body.includes("The about page names a leadership offsite."), true);
    assert.equal(letter.body.includes("Research card"), false);
    assert.equal(letter.body.includes("Hunter"), false);
    assert.equal(letter.body.includes("Play, Adaptability, Connection and Experience"), true);
    assert.equal(letter.body.includes("We are taking bookings for 2027."), false);
    assert.equal(letter.body.includes("We're taking bookings for 2027 now."), true);
    assert.equal(/first window|that window|Spring 2027/i.test(letter.body), false);
    assert.equal(letter.body.includes("If you're curious, reply and I'll tell you more."), true);
    assert.equal(letter.body.endsWith("Kind regards,\nChris"), true);
    assert.equal(letter.body.includes("I'm Chris, one of the founders"), true);
    assert.equal(letter.body.includes("Founding Partner"), false);
    assert.equal(draftMentionsTessAndI(letter.subject) || draftMentionsTessAndI(letter.body), false);
    assert.equal(letter.body.includes("\u2014"), false);
    assert.equal(draftRejectionCheck(letter.subject, letter.body, card.org), null);
    assert.equal(draftLeaksInternal(letter.body, card.org), false);
    assert.equal(humanizerCheck(letter.subject, letter.body).pass, false);
    assert.equal(humanizerCheck(letter.subject, letter.body, letterSpecifics(card)).pass, true);
    assert.deepEqual(draftProblems(letter.body), []);
    const fallback = readFileSync(new URL("./bot-copy.ts", import.meta.url), "utf8");
    assert.equal(/tess\s+and\s+i\b/i.test(fallback), false);
    assert.equal(fallback.includes("renderCocoLetter"), true);
    assert.equal(fallback.includes("Hello,"), true);
    assert.equal(fallback.includes("We are taking bookings for 2027"), false);
    assert.equal(fallback.includes("I am not going to put a price in this mail"), false);
    assert.equal(fallback.includes("Tell me a week that works"), false);
  });

  test("a drafted event that says Tess and I is rejected and flagged", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "campfire" });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => {
      lines.push(String(line ?? ""));
    };
    let refused: Response;
    try {
      refused = await post(letter(card.id, "drafted", { body: "Tess and I will write." }));
    } finally {
      console.info = original;
    }
    assert.equal(refused.status, 400);
    const logged = lines
      .map((line) => {
        try {
          return JSON.parse(line) as { check?: string };
        } catch {
          return null;
        }
      })
      .find((item) => item?.check);
    assert.equal(logged?.check, "tess-and-i");
    const view = await readCocoCard(card.id);
    assert.equal(view?.stage, "draft-ready");
    assert.equal(view?.body.includes("Tess and I"), true);
    assert.equal(view?.draftFlag, 'The draft says "Tess and I".');
  });

  test("filed leads are drafted before approve, and a flagged letter is not shown as done", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const cards = ["a", "b", "c", "d", "e", "f"].map((id) =>
      company({
        id,
        filedOn: today,
        org: `Org ${id}`,
        domain: `${id}.example`,
        email: `ada@${id}.example`,
        why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      }),
    );
    await seed(redis, cards);
    const calls: string[] = [];
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const first = await predraftFiledLeads({
      today,
      fetchImpl: async (url) => {
        calls.push(url);
        return { status: 200 };
      },
    });
    assert.deepEqual(first.drafted, ["a", "b", "c", "d", "e", "f"]);
    assert.deepEqual(first.flagged, []);
    assert.equal(first.stopped, "");
    assert.equal(calls.length, 6);
    const ready = await readCocoCard("a");
    assert.equal(ready?.stage, "draft-ready");
    assert.equal(ready?.body.includes("<a href="), false);
    assert.equal(ready?.body.includes("Unsubscribe here"), false);
    assert.equal(ready?.body.endsWith("Kind regards,\nChris"), true);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.a ?? "{}") as {
      sendApproved?: unknown;
      touches?: number;
    };
    assert.equal(stored.sendApproved, undefined);
    assert.equal(stored.touches ?? 0, 0);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === "a")?.review, "unreviewed");

    calls.length = 0;
    const approved = await enqueueOutreach({
      cardId: "a",
      queuedBy: "chris",
    });
    assert.equal(approved.ok, true);
    assert.equal(calls.length, 0);
    if (approved.ok) assert.equal(approved.stage, "draft-ready");

    const flagged = await storeBackgroundDraft({
      company: company({ id: "bad-letter", filedOn: today }),
      subject: "A week in Drumheller for your team",
      body: "Tess and I will write tomorrow.",
    });
    assert.equal(flagged, "flagged");
    await seed(redis, [...cards, company({ id: "bad-letter", filedOn: today })]);
    const failed = await readCocoCard("bad-letter");
    assert.equal(failed?.stage, "draft-ready");
    assert.equal(failed?.body.includes("Tess and I"), true);
    assert.equal(failed?.draftFlag.includes("Tess and I"), true);
  });

  test("background drafting stops when the monthly cap is spent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    await seed(redis, [company({ id: "spent", filedOn: today })]);
    await redis.set(spendCounterKey(today.slice(0, 7)), "99999999");
    const result = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(result.drafted, []);
    assert.equal(result.stopped, "spend");
    assert.equal(redis.hashes.get(HUNTER_OUTREACH_KEY)?.spent, undefined);
  });

  test("a newer rejection hides an older draft, and an older rejection does not", () => {
    const card = company({ id: "campfire", review: "approved" });
    const older = cocoStage(card, {
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: "A note", body: "Hello from Drumheller.", draftedAt: "2026-11-20T20:00:00.000Z" } },
      draftRejected: { at: "2026-11-20T19:00:00.000Z", check: "em-dash" },
    });
    assert.equal(older, "draft-ready");
    const newerRecord = {
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: "A note", body: "Hello from Drumheller.", draftedAt: "2026-11-20T19:00:00.000Z" } },
      draftRejected: { at: "2026-11-20T20:00:00.000Z", check: "tess-and-i" },
    };
    const newer = cocoStage(card, newerRecord);
    assert.equal(newer, "draft-ready");
    assert.equal(cocoJoin(card, newerRecord, [], "2026-12-02").draftFlag.includes("Tess and I"), true);
  });

  test("an initials greeting is rejected, and a short letter cannot be approved to send", async () => {
    assert.equal(usableFirstName("NN Srinivas"), "");
    assert.equal(usableFirstName("nn.srinivas@centricsoftware.com"), "");
    assert.equal(usableFirstName("Ada North"), "Ada");
    const neutral = cocoLetter(company({ id: "centric", buyerName: "NN Srinivas", org: "Centric Software" }));
    assert.ok(neutral);
    assert.equal(neutral.body.startsWith("Hello,"), true);
    assert.equal(greetingNameCheck(neutral.body), false);
    assert.equal(greetingNameCheck("Hello NN, thanks for reading."), true);
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "campfire", review: "approved" });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const drafted = await post(letter(card.id, "drafted", { body: `Hello from Drumheller.\n${link}` }));
    assert.equal(drafted.status, 200);
    const initials = await approveWording({ cardId: card.id, subject: "A note", body: `Hello NN, thanks for reading.\n${link}` });
    assert.equal(initials.ok, false);
    if (!initials.ok) assert.equal(initials.error, "greeting-name");
    const short = await approveWording({ cardId: card.id, subject: "A note", body: `Hello from Drumheller.\n${link}` });
    assert.equal(short.ok, false);
    if (!short.ok) assert.equal(short.error, "humanizer");
    const ready = approvableCopy(card, link);
    assert.equal(humanizerCheck(ready.subject, ready.body, letterSpecifics(card)).pass, true);
  });

  test("a letter is built from a hook or a signal note, never from why", () => {
    const hunterWhy = "Research card from Hunter. No profile signal was verified on a fetched page.";
    const publicWhy = "Research card from Hunter. Public pages show: Distributed or high-performing team; B Corp, sustainability, or purpose.";
    for (const why of [hunterWhy, publicWhy]) {
      const bare = cocoLetter(company({ id: "bare", org: "Affinity Bridge", why, hook: undefined, signals: [] }));
      assert.ok(bare);
      assert.equal(bare.body.includes(why), false);
      assert.equal(bare.body.includes("Research card"), false);
    }
    assert.equal(
      cocoLetter(
        company({
          id: "bare-empty",
          org: "Affinity Bridge",
          why: hunterWhy,
          hook: undefined,
          signals: [],
          industry: "other",
          place: "",
          city: "Elsewhere",
        }),
      ),
      null,
    );
    const hook = {
      text: "Affinity Bridge is a Certified B Corp and full-service digital agency.",
      sourceUrl: "https://affinitybridge.example/about",
      sourceDate: "2026-11-26",
      kind: "purpose",
    };
    const fromHook = cocoLetter(
      company({ id: "hooked", org: "Affinity Bridge", why: publicWhy, hook, buyerName: "Mack Hardy" }),
    );
    assert.ok(fromHook);
    assert.equal(fromHook.body.includes(hook.text.replace(/\.$/, "")), true);
    assert.equal(fromHook.body.includes("Research card"), false);
    assert.equal(fromHook.body.includes("Hunter"), false);
    assert.equal(draftLeaksInternal(fromHook.body, "Affinity Bridge"), false);
    const fromSignal = cocoLetter(
      company({
        id: "signalled",
        org: "Northwind Example",
        why: hunterWhy,
        hook: undefined,
        signals: [
          {
            id: "s1",
            kind: "hiring",
            date: "2026-11-20",
            sourceUrl: "https://northwind.example/news",
            note: "The news post says the leadership team booked a retreat.",
          },
        ],
      }),
    );
    assert.ok(fromSignal);
    assert.equal(fromSignal.body.includes("The news post says the leadership team booked a retreat"), true);
    assert.equal(fromSignal.body.includes("Research card"), false);
  });

  test("internal draft text is rejected, including the Affinity Bridge letter, and company names are not", () => {
    const affinity = `Hi Mack,

I'm Christopher, a founder of Unearth Self, a place for teams in the Canadian Badlands.

I read this about Affinity Bridge: Research card from Hunter. That is the reason for this letter.

The days follow PACE: Play, Adaptability, Connection, Experience. Play is the start, out on the land, before the group has to perform. Adaptability is the middle, when the route changes and the team has to choose together. Connection is the work between people. Experience is the last stretch, when the week has a shape they can take home. The evenings end at Basecamp in Drumheller.

We are taking bookings for 2027. I am holding the first window of that year.

A short reply is enough. If a week in that window is useful for the people you are responsible for, tell me and I will come back with three dates. If it is not, say so and I will leave the file quiet.

Christopher`;
    assert.equal(draftRejectionCheck(cocoLetterSubject("Affinity Bridge"), affinity, "Affinity Bridge"), "internal-text");
    const voice = humanizerCheck(cocoLetterSubject("Affinity Bridge"), affinity);
    assert.equal(voice.pass, false);
    assert.equal(voice.notes.some((note) => note.includes("internal notes")), true);
    assert.equal(voice.notes.some((note) => /2027|first window|that window/i.test(note)), true);
    assert.equal(draftLeaksInternal("The team is nullable and the booking was annulled.", "Nullable Systems"), false);
    assert.equal(draftLeaksInternal("Ask about coconut and the hunters nearby.", "Northwind Example"), false);
    assert.equal(
      draftLeaksInternal("I read this about Hunter Engineering: The about page names a leadership offsite.", "Hunter Engineering"),
      false,
    );
    assert.equal(draftLeaksInternal("I read this about Coco Collective: The founders described a leadership week.", "Coco Collective"), false);
    assert.equal(draftLeaksInternal("Research card from Hunter.", "Hunter Engineering"), true);
    assert.equal(draftLeaksInternal("The value is null."), true);
    assert.equal(draftLeaksInternal("This is undefined placeholder text with a TODO and {{name}} and ${role} and [ ]."), true);
    assert.equal(draftLeaksInternal("Public pages show the work. Nightly ingest left this."), true);
    const token = "https://www.unearthself.xyz/u/eyJpZCI.ab-null-cd";
    assert.equal(draftLeaksInternal(`Hello from Drumheller.\n\n${token}`, "Northwind Example"), false);
  });

  test("approve rejects the Affinity Bridge letter", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "C-450",
      org: "Affinity Bridge",
      buyerName: "Mack Hardy",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: undefined,
      signals: [],
    });
    await seed(redis, [card]);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const body = `Hi Mack,\n\nI read this about Affinity Bridge: Research card from Hunter. That is the reason for this letter.\n\nChristopher\n\n${unsubscribeBlock(link)}`;
    const approved = await approveWording({ cardId: card.id, subject: cocoLetterSubject("Affinity Bridge"), body });
    assert.equal(approved.ok, false);
    if (!approved.ok) assert.equal(approved.error, "internal-text");
    const saved = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: cocoLetterSubject("Affinity Bridge"), body });
    assert.equal(saved.ok, false);
    if (!saved.ok) assert.equal(saved.error, "internal-text");
  });

  test("an unsourced card gets the no-hook letter and does not quote the why", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const why = "Research card from Hunter. Public pages show: Distributed or high-performing team.";
    const card = company({
      id: "no-hook",
      org: "Affinity Bridge",
      filedOn: today,
      why,
      hook: undefined,
      signals: [],
      facts: [],
      profileHits: [],
      industry: "energy",
      place: "Calgary, Alberta, Canada",
    });
    assert.equal(cardHasNothingSourced(card), true);
    await seed(redis, [card]);
    const result = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(result.drafted, ["no-hook"]);
    assert.deepEqual(result.needsResearch, []);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["no-hook"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; subject?: string; humanizerPass?: boolean; noHook?: boolean } };
      draftSkipped?: { reason?: string };
    };
    assert.equal(stored.drafts?.["1"]?.noHook, true);
    assert.equal(stored.drafts?.["1"]?.humanizerPass, false);
    assert.equal(stored.drafts?.["1"]?.subject, NO_HOOK_SUBJECT);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes("Hi Ada,"), true);
    assert.equal(
      (stored.drafts?.["1"]?.body ?? "").includes(
        "I came across Affinity Bridge while looking for teams who might like a few days away from the office.",
      ),
      true,
    );
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes(why), false);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes("Research card"), false);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes("People Lead"), false);
    assert.equal(stored.draftSkipped, undefined);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies[0]?.why, why);
    assert.equal(book?.companies[0]?.cocoDraft, "checked");
  });

  test("a markup-only signal is never rendered", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const scrap =
      '})(window,document);var cmagility={init:function(){return document.querySelector("#app");}}; <div class="hero">CM Agility</div>';
    assert.equal(isCodeLikeFact(scrap), true);
    assert.equal(isCodeLikeFact(".hero{color:#fff;margin:0;}"), true);
    assert.equal(isCodeLikeFact("CM Agility&nbsp;builds field software for its crews."), true);
    assert.equal(isCodeLikeFact("The about page names a leadership offsite."), false);
    assert.equal(isCodeLikeFact("GAM Tech builds field software for crews in Edmonton."), false);
    assert.equal(isCodeLikeFact("Affinity Bridge is an energy company in Calgary, Alberta, Canada."), false);
    const card = company({
      id: "markup",
      org: "CM Agility",
      filedOn: today,
      why: "Research card from Hunter.",
      hook: undefined,
      signals: [
        {
          id: "code",
          kind: "win",
          date: "2026-11-20",
          sourceUrl: "https://cmagility.com/",
          note: scrap,
        },
      ],
      facts: [{ sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: scrap }],
      profileHits: [{ id: "code", label: "Code", sourceUrl: "https://cmagility.com/", snippet: scrap }],
      industry: "tech",
      place: "Calgary, Alberta",
    });
    assert.equal(cardHasNothingSourced(card), true);
    const specifics = letterSpecifics(card);
    assert.equal(specifics.hookText, "");
    assert.equal(specifics.signalNote, "");
    assert.equal(specifics.sourcedFact.includes("querySelector"), false);
    assert.equal(specifics.sourcedFact.includes("<div"), false);
    const letter = cocoLetter(card);
    const rendered = `${letter?.body ?? ""}\n${renderCocoLetter({ org: card.org, greeting: "Hello,", hookParagraph: scrap }).body}`;
    assert.equal(rendered.includes(scrap), false);
    assert.equal(rendered.includes("querySelector"), false);
    assert.equal(rendered.includes("function()"), false);
    assert.equal(rendered.includes("<div"), false);
    assert.equal(rendered.includes("cmagility={"), false);
    await seed(redis, [card]);
    const result = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(result.drafted, ["markup"]);
    assert.deepEqual(result.needsResearch, []);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.markup ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    const storedBody = stored.drafts?.["1"]?.body ?? "";
    assert.equal(
      storedBody.includes("I came across CM Agility while looking for teams who might like a few days away from the office."),
      true,
    );
    assert.equal(storedBody.includes(scrap), false);
    assert.equal(storedBody.includes("querySelector"), false);
    assert.equal(storedBody.includes("<div"), false);
    assert.equal(storedBody.includes("cmagility={"), false);
  });

  test("a sourced card still predrafts and the predraft never sets the Copy Humanizer pass", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const hook = "The about page names a leadership offsite.";
    const card = company({
      id: "sourced",
      org: "Northwind Example",
      filedOn: today,
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: { text: hook, sourceUrl: "https://northwind.example/about", sourceDate: "2026-11-01", kind: "offsite" },
      signals: [],
    });
    card.cocoDraft = "pending";
    assert.equal(cardHasNothingSourced(card), false);
    await seed(redis, [card]);
    const result = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(result.drafted, ["sourced"]);
    assert.deepEqual(result.needsResearch, []);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.sourced ?? "{}") as {
      drafts?: { "1"?: { body?: string; humanizerPass?: boolean } };
    };
    assert.equal(stored.drafts?.["1"]?.humanizerPass, true);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes(hook.replace(/\.$/, "")), true);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(book?.companies[0]?.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(card), false);
    assert.equal(leadOnDefaultView({ ...card, cocoDraft: "checked" }), true);
  });

  test("clearing the C-1204 site predraft is idempotent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const scrap =
      '})(window,document);var cmagility={init:function(){return document.querySelector("#app");}}; <div class="hero">CM Agility</div>';
    const agility = company({
      id: "C-1204",
      org: "CM Agility",
      filedOn: today,
      why: "Research card from Hunter.",
      hook: undefined,
      signals: [
        {
          id: "undated",
          kind: "win",
          date: "",
          sourceUrl: "https://cmagility.com/",
          note: scrap,
        },
      ],
      facts: [
        { sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: "CM Agility builds field software for crews across Alberta." },
        { sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: scrap },
      ],
      profileHits: [{ id: "site", label: "Website", sourceUrl: "https://cmagility.com/", snippet: "Website: https://cmagility.com" }],
      industry: "tech",
      place: "Calgary, Alberta",
    });
    agility.cocoDraft = "pending";
    const kept = company({
      id: "kept",
      org: "GAM Tech",
      filedOn: today,
      hook: {
        text: "GAM Tech is a Certified B Corporation and an Alberta Living Wage Employer.",
        sourceUrl: "https://gamtech.example/about",
        sourceDate: "2026-11-27",
        kind: "purpose",
      },
      signals: [],
    });
    kept.cocoDraft = "checked";
    assert.equal(isSourcedFact(agility), false);
    assert.equal(cardHasNothingSourced(agility), true);
    assert.equal(isSourcedFact(kept), true);
    assert.equal(cardHasNothingSourced(kept), false);
    const keptLetter = cocoLetter(kept);
    assert.ok(keptLetter);
    await seed(redis, [agility, kept]);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      "C-1204": JSON.stringify({
        cardId: "C-1204",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-11-30T12:00:00.000Z", queuedBy: COCO_PREDRAFT_BY },
        drafts: {
          "1": {
            subject: "A different room for the CM Agility team",
            body: `Hello,\n\n${scrap}\n\nChristopher`,
            draftedAt: "2026-11-30T12:00:00.000Z",
            humanizerPass: true,
            humanizerNotes: [],
          },
        },
      }),
      kept: JSON.stringify({
        cardId: "kept",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-11-30T12:00:00.000Z", queuedBy: COCO_PREDRAFT_BY },
        drafts: {
          "1": {
            subject: keptLetter.subject,
            body: keptLetter.body,
            draftedAt: "2026-11-30T12:00:00.000Z",
            humanizerPass: true,
          },
        },
      }),
    });
    const cleared = await clearUnsourcedSitePredrafts();
    assert.deepEqual(cleared.companies, ["CM Agility"]);
    assert.equal(cleared.count, 1);
    const agilityRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-1204"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; subject?: string; humanizerPass?: boolean } };
      draftSkipped?: { reason?: string };
    };
    assert.equal(agilityRecord.drafts?.["1"]?.body, undefined);
    assert.equal(agilityRecord.drafts?.["1"]?.subject, undefined);
    assert.equal(agilityRecord.drafts?.["1"]?.humanizerPass, undefined);
    assert.equal(agilityRecord.draftSkipped?.reason, "Needs research");
    const keptRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.kept ?? "{}") as {
      drafts?: { "1"?: { body?: string; humanizerPass?: boolean } };
    };
    assert.equal(keptRecord.drafts?.["1"]?.body, keptLetter.body);
    assert.equal(keptRecord.drafts?.["1"]?.humanizerPass, true);
    const again = await clearUnsourcedSitePredrafts();
    assert.equal(again.count, 0);
    assert.deepEqual(again.companies, []);
    const still = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-1204"] ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal(still.drafts?.["1"]?.body, undefined);
    const book = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === "C-1204")?.cocoDraft, "pending");
    assert.equal(book?.companies.find((item) => item.id === "kept")?.cocoDraft, "checked");
    const cron = readFileSync(new URL("../routes/api.cron.leads-hunter.ts", import.meta.url), "utf8");
    const predraft = readFileSync(new URL("./coco-predraft.ts", import.meta.url), "utf8");
    const gate = readFileSync(new URL("./coco-draft.ts", import.meta.url), "utf8");
    assert.equal(cron.includes("clearUnsourcedSitePredrafts()"), true);
    assert.equal(predraft.includes("await clearUnsourcedSitePredrafts()"), true);
    assert.equal(gate.includes('return company.cocoDraft === "checked"'), true);
    assert.equal(leadOnDefaultView({ ...agility, cocoDraft: "checked" }), true);
    assert.equal(leadOnDefaultView({ ...agility, cocoDraft: "pending" }), false);
  });

  test("a card with nothing that fits the letter stays Needs research", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const sentence = "The public page says the firm inspects pipelines for its crews across Alberta.";
    const hook = Array.from({ length: 6 }, () => sentence).join(" ");
    const card = company({
      id: "too-long",
      org: "Affinity Bridge",
      filedOn: today,
      why: "Research card from Hunter.",
      hook: { text: hook, sourceUrl: "https://affinity.example/about", sourceDate: today, kind: "offsite" },
      signals: [],
    });
    await seed(redis, [card]);
    assert.equal(cocoLetter(card), null);
    const result = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(result.drafted, []);
    assert.deepEqual(result.needsResearch, ["too-long"]);
    const view = await readCocoCard("too-long");
    assert.equal(view?.stage, "queued");
    assert.equal(view?.skipNote, "Needs research");
    assert.equal(view?.body ?? "", "");
  });

  test("every why the code can produce stays out of the letter", () => {
    const desk = readFileSync(new URL("./desk-store.ts", import.meta.url), "utf8");
    assert.equal(desk.includes("Research card filed from ${t.city}. No named contact. Concierge must not send."), true);
    const whys = [
      hunterCardWhy(["Distributed or high-performing team", "B Corp, sustainability, or purpose", "Outdoor or adventure-adjacent"]),
      hunterCardWhy([]),
      hunterCardWhy(["Nullable culture"]),
      ingestWhy(undefined),
      ingestWhy(""),
      ingestWhy("Scout batch."),
      "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      "Research card from Hunter. No profile signal was verified on a fetched page.",
      "Nightly ingest. Research card.",
      "Research card filed from Calgary. No named contact. Concierge must not send.",
    ];
    const hook = {
      text: "The about page names a leadership offsite.",
      sourceUrl: "https://northwind.example/about",
      sourceDate: "2026-11-01",
      kind: "offsite",
    };
    for (const why of whys) {
      const bare = cocoLetter(company({ id: "prop", org: "Hunter Engineering", why, hook: undefined, signals: [] }));
      assert.ok(bare, why);
      if (why) assert.equal(bare.body.includes(why), false, why);
      assert.equal(bare.body.includes("Research card"), false, why);
      const letter = cocoLetter(company({ id: "prop", org: "Hunter Engineering", why, hook, signals: [] }));
      assert.ok(letter, why);
      assert.equal(draftLeaksInternal(letter.body, "Hunter Engineering"), false, why);
      assert.equal(letter.body.includes("Research card"), false, why);
      assert.equal(letter.body.includes(hook.text), true, why);
      assert.equal(/Nightly ingest|Public pages show|from Hunter/.test(letter.body), false, why);
    }
    assert.equal(hunterCardWhy(["Distributed or high-performing team"]).includes("Research card"), false);
    assert.equal(hunterCardWhy([]).includes("Hunter"), false);
    assert.equal(ingestWhy(undefined).includes("Nightly"), false);
  });

  test("clearing a leaked draft keeps the card and its research", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const leaked = company({
      id: "C-450",
      org: "Affinity Bridge",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: undefined,
      signals: [],
      draftSubject: "A week in Drumheller for your team",
      draftBody: "I read this about Affinity Bridge: Research card from Hunter.",
    });
    const clean = company({ id: "clean", org: "Hunter Engineering" });
    const cleanLetter = cocoLetter(clean);
    assert.ok(cleanLetter);
    await seed(redis, [leaked, clean]);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      "C-450": JSON.stringify({
        cardId: "C-450",
        touches: 0,
        events: [],
        drafts: { "1": { subject: cocoLetterSubject("Affinity Bridge"), body: leaked.draftBody, draftedAt: "2026-11-26T12:00:00.000Z" } },
      }),
      clean: JSON.stringify({
        cardId: "clean",
        touches: 0,
        events: [],
        drafts: { "1": { subject: cleanLetter.subject, body: cleanLetter.body, draftedAt: "2026-11-26T12:00:00.000Z" } },
      }),
    });
    const cleared = await clearLeakedDrafts();
    assert.deepEqual(cleared.companies, ["Affinity Bridge"]);
    assert.equal(cleared.count, 1);
    const leakedRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-450"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; subject?: string } };
      draftSkipped?: { reason?: string };
    };
    assert.equal(leakedRecord.drafts?.["1"]?.body, undefined);
    assert.equal(leakedRecord.drafts?.["1"]?.subject, undefined);
    assert.equal(leakedRecord.draftSkipped?.reason, "Needs research");
    const cleanRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.clean ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal(cleanRecord.drafts?.["1"]?.body, cleanLetter.body);
    const book = await redis.get<{ companies: Array<Company> }>(LEADS_KEY);
    const kept = book?.companies.find((item) => item.id === "C-450");
    assert.equal(kept?.why, leaked.why);
    assert.equal(kept?.org, "Affinity Bridge");
    assert.equal(kept?.draftBody, "");
    const again = await clearLeakedDrafts();
    assert.equal(again.count, 0);
  });

  test("the GAM Tech letter passes every check", async () => {
    const hook = "I saw that GAM Tech is a Certified B Corporation and an Alberta Living Wage Employer, which tells me staff welfare matters to you. It matters to us too, and it's why I'm writing.";
    const card = company({
      id: "gam-tech",
      org: "GAM Tech",
      buyerName: "",
      why: "Research card from Hunter. Public pages show: B Corp, sustainability, or purpose.",
      hook: {
        text: hook,
        sourceUrl: "https://gamtech.example/about",
        sourceDate: "2026-11-27",
        kind: "purpose",
      },
      signals: [],
    });
    const letter = cocoLetter(card);
    assert.ok(letter);
    assert.equal(letter.subject, "A different room for the GAM Tech team");
    assert.equal(
      letter.body,
      `Hello,

I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.

I read this on gamtech.example: "I saw that GAM Tech is a Certified B Corporation and an Alberta Living Wage Employer, which tells me staff welfare matters to you. It matters to us too, and it's why I'm writing."

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. It makes for good team building, and for knowing yourself a little better. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

Kind regards,
Chris`,
    );
    assert.equal(letter.body.includes("Research card"), false);
    assert.equal(draftMentionsTessAndI(letter.body), false);
    assert.equal(greetingNameCheck(letter.body), false);
    assert.equal(draftLeaksInternal(`${letter.subject}\n${letter.body}`, card.org), false);
    assert.equal(draftRejectionCheck(letter.subject, letter.body, card.org), null);
    const voice = humanizerCheck(letter.subject, letter.body, letterSpecifics(card));
    assert.deepEqual(voice.notes, []);
    assert.equal(voice.pass, true);
    assert.deepEqual(draftProblems(letter.body), []);
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await seed(redis, [card]);
    assert.equal(await storeBackgroundDraft({ company: card, subject: letter.subject, body: letter.body }), "ready");
    const approved = await approveWording({ cardId: card.id, subject: letter.subject, body: letter.body });
    assert.equal(approved.ok, true);

    const fact = "GAM Tech is a Certified B Corporation and an Alberta Living Wage Employer";
    const sourced = company({
      id: "gam-fact",
      org: "GAM Tech",
      buyerName: "",
      hook: { text: `${fact}.`, sourceUrl: "https://gamtech.example/about", sourceDate: "2026-11-27", kind: "purpose" },
      signals: [],
    });
    const draft = cocoLetter(sourced);
    assert.ok(draft);
    assert.equal(draft.body.includes(`${fact}.`), true);
    assert.equal(draft.body.includes("staff welfare"), true);
    assert.equal(draft.body.split("why I'm writing").length - 1, 1);
    assert.equal(draft.body.includes("Mars"), false);
    assert.equal(humanizerCheck(draft.subject, draft.body, letterSpecifics(sourced)).pass, true);
    assert.equal(draftRejectionCheck(draft.subject, draft.body, sourced.org), null);
    assert.equal(
      cocoLetter(
        company({
          id: "gam-empty",
          org: "GAM Tech",
          buyerName: "",
          why: card.why,
          hook: undefined,
          signals: [],
          industry: "other",
          place: "",
          city: "Elsewhere",
          facts: [],
          profileHits: [],
        }),
      ),
      null,
    );
  });

  test("a first window, Spring 2027, or the banned bridge cannot be approved", () => {
    const hook = "I saw that GAM Tech is a Certified B Corporation and an Alberta Living Wage Employer, which tells me staff welfare matters to you. It matters to us too, and it's why I'm writing.";
    const card = company({
      id: "gam-block",
      org: "GAM Tech",
      buyerName: "",
      hook: { text: hook, sourceUrl: "https://gamtech.example/about", sourceDate: "2026-11-27", kind: "purpose" },
      signals: [],
    });
    const letter = cocoLetter(card);
    assert.ok(letter);
    const specifics = letterSpecifics(card);
    const optional = letter.body.replace("We're taking bookings for 2027 now. ", "");
    assert.equal(humanizerCheck(letter.subject, optional, specifics).pass, true);
    const spring = humanizerCheck(
      letter.subject,
      letter.body.replace("We're taking bookings for 2027 now.", "Spring 2027 is open for teams."),
      specifics,
    );
    assert.equal(spring.pass, false);
    assert.equal(spring.notes.some((note) => note.includes("Spring 2027")), true);
    const held = humanizerCheck(
      letter.subject,
      letter.body.replace("We're taking bookings for 2027 now.", "The first window of 2027 is theirs."),
      specifics,
    );
    assert.equal(held.pass, false);
    assert.equal(held.notes.some((note) => /first window/i.test(note)), true);
    const banned = humanizerCheck(
      letter.subject,
      letter.body.replace(
        "It's a much easier place to have a proper conversation.",
        "It's a much easier place to have a proper conversation. That's what made me think your team might enjoy what we do.",
      ),
      specifics,
    );
    assert.equal(banned.pass, false);
    assert.equal(banned.notes.some((note) => note.includes("might enjoy what we do")), true);
    assert.equal(banned.notes.some((note) => note.includes("120 to 180")), false);
    const curly = humanizerCheck(
      letter.subject,
      letter.body.replace(
        "It's a much easier place to have a proper conversation.",
        "It's a much easier place to have a proper conversation. That\u2019s what made me think your team might enjoy what we do.",
      ),
      specifics,
    );
    assert.equal(curly.pass, false);
  });

  test("the concierge bot drafts the GAM Tech letter", () => {
    const lead = (partial: Partial<Lead>): Lead => ({
      id: "lead-gam",
      kind: "bootcamp",
      org: "GAM Tech",
      contact: partial.contact ?? "",
      email: "ada@gam.example",
      owner: "christopher",
      headcount: 12,
      value: 0,
      weight: 0,
      status: "new",
      next: "",
      dates: "",
      note: partial.note ?? "The about page names a leadership offsite.",
      source: "scout",
      nudges: 0,
      lastTouch: "",
      stopped: false,
    });
    const named = draftFor("concierge", lead({ contact: "Ada North" }));
    assert.equal(named.subject, "A different room for the GAM Tech team");
    assert.equal(named.body.startsWith("Hi Ada,"), true);
    assert.equal(named.body.includes(COCO_INTRO), true);
    assert.equal(named.body.includes("We're taking bookings for 2027 now."), true);
    assert.equal(named.body.includes("We are taking bookings for 2027"), false);
    assert.equal(named.body.includes("I am not going to put a price"), false);
    const unnamed = draftFor("concierge", lead({ contact: "" }));
    assert.equal(unnamed.body.startsWith("Hello,"), true);
    const empty = draftFor("concierge", lead({ contact: "Ada North", note: "" }));
    assert.equal(empty.body.includes("research file"), true);
    assert.equal(empty.body.includes("We're taking bookings for 2027 now."), false);
    const leaked = draftFor("concierge", lead({ contact: "Ada North", note: "Research card from Hunter." }));
    assert.equal(leaked.body.includes("Research card"), false);
  });

  test("a later run drafts the cards one burst left behind", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const cards = ["a", "b", "c", "d", "e", "f"].map((id) =>
      company({
        id,
        filedOn: today,
        org: `Org ${id}`,
        domain: `${id}.example`,
        email: `ada@${id}.example`,
        why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      }),
    );
    await seed(redis, cards);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      return { status: 200 };
    };
    const first = await predraftFiledLeads({ today, maxPasses: 1, fetchImpl });
    assert.deepEqual(first.drafted, ["a", "b", "c", "d"]);
    assert.equal(calls.length, 4);
    const second = await predraftFiledLeads({ today, maxPasses: 1, fetchImpl });
    assert.deepEqual(second.drafted, ["e", "f"]);
    assert.equal(calls.length, 6);
    assert.equal(predraftFollowsHunter({ ok: true, skipped: "hours" }), true);
    assert.equal(predraftFollowsHunter({ ok: false, skipped: "cards" }), true);
    assert.equal(predraftFollowsHunter({ ok: true, skipped: "paused" }), true);
    assert.equal(predraftFollowsHunter({ ok: false }), true);
    assert.equal(predraftFollowsHunter({ ok: true, skipped: "killed" }), false);
    assert.equal(predraftFollowsHunter({ ok: true, skipped: "busy" }), false);
  });

  test("the bridge quotes the card and invents nothing else", () => {
    const planted = "Certified penguin sanctuary on Mars";
    const snippet = "GAM Tech builds field software for crews in Edmonton.";
    const hook = {
      text: "The about page describes a week away for the whole team.",
      sourceUrl: "https://gamtech.example/about",
      sourceDate: "2026-11-01",
      kind: "offsite",
    };
    const card = company({
      id: "bridge",
      org: "GAM Tech",
      buyerName: "",
      industry: "other",
      apolloIndustry: "software",
      place: "Edmonton, Alberta",
      city: "Edmonton",
      why: `Research card from Hunter. ${planted}`,
      hook,
      signals: [],
      facts: [{ sourceUrl: "https://gamtech.example/about", fetchedOn: "2026-11-01", snippet }],
    });
    const letter = cocoLetter(card);
    assert.ok(letter);
    assert.equal(isSourcedFact(card), true);
    assert.equal(letter.body.includes(hook.text), true);
    assert.equal(letter.body.includes(snippet), true);
    assert.equal(letter.body.includes("software"), true);
    assert.equal(letter.body.includes("Edmonton, Alberta"), true);
    assert.equal(letter.body.includes(planted), false);
    assert.equal(letter.body.includes("Mars"), false);
    assert.equal(letter.body.includes("penguin"), false);
    assert.equal(letter.body.includes("Research card"), false);
    assert.equal(letter.body.includes("Hunter"), false);
    assert.equal(letter.body.includes("Coco"), false);
    assert.equal(letter.body.includes("\u2014"), false);
    assert.equal(humanizerCheck(letter.subject, letter.body, letterSpecifics(card)).pass, true);
    assert.equal(draftRejectionCheck(letter.subject, letter.body, card.org), null);
    const banned = [
      "That's what made me think your team might enjoy what we do",
      "I came across GAM Tech recently",
      "founder of the Unearth Self team",
      "That is the reason for this letter",
      "building a place for teams",
      "Tess and I",
      "A short reply is enough",
      "Spring 2027",
    ];
    for (const phrase of banned) assert.equal(letter.body.includes(phrase), false, phrase);
    const descriptionOnly = company({
      id: "bridge-bare",
      org: "GAM Tech",
      buyerName: "",
      industry: "other",
      apolloIndustry: "software",
      place: "Edmonton, Alberta",
      city: "Edmonton",
      why: `Research card from Hunter. ${planted}`,
      hook: undefined,
      signals: [],
      facts: [{ sourceUrl: "https://gamtech.example/about", fetchedOn: "2026-11-01", snippet }],
    });
    assert.equal(isSourcedFact(descriptionOnly), false);
    assert.equal(cardHasNothingSourced(descriptionOnly), true);
    const bare = approvableLetter(descriptionOnly);
    assert.ok(bare);
    assert.equal(bare.body.startsWith("Hello,"), true);
    assert.equal(
      bare.body.includes("I came across GAM Tech while looking for teams who might like a few days away from the office."),
      true,
    );
    assert.equal(bare.body.includes(snippet), false);
    assert.equal(bare.body.includes(planted), false);
    assert.equal(cocoLetter(descriptionOnly)?.body.includes(snippet) ?? false, false);
  });

  test("a description-only card gets the no-hook letter and does not quote the description", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const description = "CM Agility builds field software for crews across Alberta.";
    const website = "Website: https://cmagility.com";
    const scrap =
      '})(window,document);var cmagility={init:function(){return document.querySelector("#app");}}; <div class="hero">CM Agility</div>';
    const hook = {
      text: "The about page names a leadership offsite.",
      sourceUrl: "https://northwind.example/about",
      sourceDate: "2026-11-01",
      kind: "offsite",
    };
    const shaped = (id: string, extra: Partial<Company> = {}): Company =>
      company({
        id,
        org: "CM Agility",
        filedOn: today,
        why: "Research card from Hunter.",
        hook: undefined,
        signals: [],
        facts: [],
        profileHits: [],
        industry: "tech",
        place: "Calgary, Alberta",
        domain: `${id}.example`,
        email: `ada@${id}.example`,
        ...extra,
      });
    const descriptionOnly = shaped("desc-only", {
      facts: [{ sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: description }],
      profileHits: [{ id: "site", label: "Website", sourceUrl: "https://cmagility.com/", snippet: website }],
    });
    const websiteOnly = shaped("web-only", {
      profileHits: [{ id: "site", label: "Website", sourceUrl: "https://cmagility.com/", snippet: website }],
    });
    const placeOnly = shaped("place-only");
    const markupOnly = shaped("markup-only", {
      signals: [{ id: "code", kind: "win" as const, date: "2026-11-20", sourceUrl: "https://cmagility.com/", note: scrap }],
      facts: [{ sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: scrap }],
    });
    const composedHook = shaped("composed-hook", {
      hook: {
        text: "CM Agility is a tech company in Calgary, Alberta",
        sourceUrl: "https://cmagility.com/about",
        sourceDate: "2026-11-01",
        kind: "place",
      },
    });
    const websiteHook = shaped("website-hook", {
      hook: { text: website, sourceUrl: "https://cmagility.com/", sourceDate: "2026-11-01", kind: "site" },
    });
    const sourced = shaped("sourced", {
      org: "Northwind Example",
      industry: "energy",
      place: "Calgary, Alberta, Canada",
      hook,
      facts: [{ sourceUrl: "https://northwind.example/about", fetchedOn: today, snippet: description }],
    });
    for (const card of [descriptionOnly, websiteOnly, placeOnly, markupOnly, composedHook, websiteHook]) {
      assert.equal(isSourcedFact(card), false, card.id);
      assert.equal(cardHasNothingSourced(card), !isSourcedFact(card), card.id);
      const letter = approvableLetter(card);
      assert.ok(letter, card.id);
      assert.equal(
        letter.body.includes("I came across CM Agility while looking for teams who might like a few days away from the office."),
        true,
        card.id,
      );
      assert.equal(letter.body.includes(description), false, card.id);
      assert.equal(letter.body.includes(website), false, card.id);
      assert.equal(letter.body.includes(scrap), false, card.id);
      assert.equal(letter.body.includes("querySelector"), false, card.id);
    }
    assert.equal(isSourcedFact(sourced), true);
    assert.equal(cardHasNothingSourced(sourced), false);
    const approved = approvableLetter(sourced);
    assert.ok(approved);
    assert.equal(approved.body.includes(hook.text.replace(/\.$/, "")), true);
    assert.equal(approved.body.includes(description), true);
    const letterSource = readFileSync(new URL("./coco-letter.ts", import.meta.url), "utf8");
    const predraftSource = readFileSync(new URL("./coco-predraft.ts", import.meta.url), "utf8");
    const cleanupSource = readFileSync(new URL("./hunter-outreach.ts", import.meta.url), "utf8");
    const gateSource = readFileSync(new URL("./coco-draft.ts", import.meta.url), "utf8");
    assert.equal(letterSource.includes("export function isSourcedFact"), true);
    assert.ok(predraftSource.split("isSourcedFact(").length - 1 >= 3);
    assert.equal(cleanupSource.includes("isSourcedFact("), true);
    assert.equal(gateSource.includes("isSourcedFact("), true);
    assert.equal(gateSource.includes('return company.cocoDraft === "checked"'), true);
    sourced.cocoDraft = "pending";
    descriptionOnly.cocoDraft = "pending";
    await seed(redis, [descriptionOnly, sourced]);
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    let wakes = 0;
    const result = await predraftFiledLeads({
      today,
      fetchImpl: async () => {
        wakes += 1;
        return { status: 200 };
      },
    });
    assert.deepEqual(result.drafted, ["desc-only", "sourced"]);
    assert.deepEqual(result.needsResearch, []);
    assert.equal(wakes, 2);
    const skipped = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["desc-only"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; noHook?: boolean } };
      draftSkipped?: { reason?: string };
    };
    assert.equal(skipped.drafts?.["1"]?.noHook, true);
    assert.equal(
      (skipped.drafts?.["1"]?.body ?? "").includes(
        "I came across CM Agility while looking for teams who might like a few days away from the office.",
      ),
      true,
    );
    assert.equal((skipped.drafts?.["1"]?.body ?? "").includes(description), false);
    assert.equal(skipped.draftSkipped, undefined);
    const agility = shaped("C-1204", {
      facts: [
        { sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: description },
        { sourceUrl: "https://cmagility.com/", fetchedOn: today, snippet: scrap },
      ],
      profileHits: [{ id: "site", label: "Website", sourceUrl: "https://cmagility.com/", snippet: website }],
    });
    agility.cocoDraft = "pending";
    const book = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    const filed = (book?.companies ?? []).map((item) =>
      item.id === "sourced" ? { ...item, cocoDraft: "checked" as const } : item,
    );
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [...filed, agility] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      "C-1204": JSON.stringify({
        cardId: "C-1204",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-01T18:00:00.000Z", queuedBy: COCO_PREDRAFT_BY },
        drafts: {
          "1": {
            subject: "A different room for the CM Agility team",
            body: `Hello,\n\n${description}\n\n${scrap}\n\nChristopher`,
            draftedAt: "2026-12-01T18:00:00.000Z",
            humanizerPass: true,
            humanizerNotes: [],
          },
        },
      }),
    });
    const cleared = await clearUnsourcedSitePredrafts();
    assert.deepEqual(cleared.companies, ["CM Agility"]);
    const agilityRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["C-1204"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; subject?: string; humanizerPass?: boolean } };
      draftSkipped?: { reason?: string };
      events?: unknown[];
    };
    assert.equal(agilityRecord.drafts?.["1"]?.body, undefined);
    assert.equal(agilityRecord.drafts?.["1"]?.subject, undefined);
    assert.equal(agilityRecord.drafts?.["1"]?.humanizerPass, undefined);
    assert.equal(agilityRecord.draftSkipped?.reason, "Needs research");
    const keptRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.sourced ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal((keptRecord.drafts?.["1"]?.body ?? "").includes(hook.text.replace(/\.$/, "")), true);
    const after = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.equal(after?.companies.find((item) => item.id === "C-1204")?.cocoDraft, "pending");
    assert.equal(after?.companies.find((item) => item.id === "sourced")?.cocoDraft, "checked");
    assert.equal(after?.companies.find((item) => item.id === "desc-only")?.cocoDraft, "checked");
  });

  test("approve to send fails closed while sending is disabled", async () => {
    setBadlandsFooterChoiceForTests("A");
    setOutreachSendEnabledForTests(false);
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "campfire", review: "approved" });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const drafted = await post(letter(card.id, "drafted", { body: `Hello from Drumheller.\n${link}` }));
    assert.equal(drafted.status, 200);
    const previousFetch = globalThis.fetch;
    let woke = 0;
    globalThis.fetch = (async () => {
      woke += 1;
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    try {
      await approveWording({
        cardId: card.id,
        subject: "A note",
        body: `Hello from Drumheller.\n${link}`,
      });
    } finally {
      globalThis.fetch = previousFetch;
    }
    const held = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.notEqual(held?.companies.find((item) => item.id === card.id)?.cocoDraft, "checked");
    assert.equal(SEND_DISABLED, "send-disabled");
    assert.equal(sendingOffDeskLine(SEND_DISABLED), "Sending is off. Nothing was sent.");
    assert.equal(sendingOffDeskLine("sender-identification"), null);
    assert.equal(woke, 0);
    const after = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { sendApproved?: unknown };
    assert.equal(after.sendApproved, undefined);
    const posted = await post(letter(card.id, "send_approved", { body: `Hello from Drumheller.\n${link}` }));
    assert.equal(posted.status, 403);
    assert.deepEqual(await posted.json(), { error: BOT_SEND_RECORD_ERROR });
    const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
    assert.equal(page.includes('toast.error("Could not approve this letter to send.")'), false);
    assert.equal(page.includes("Consent saved, sending held."), false);
    assert.equal(page.includes("consent sending held pending CO-15"), false);
    const consent = readFileSync(new URL("./lead-consent.ts", import.meta.url), "utf8");
    assert.equal(consent.includes("Consent saved. Sending is on hold until the consent rules are signed off."), false);
    assert.equal(consent.includes("Sending is on hold until the consent rules are signed off."), false);
    assert.equal(consent.includes("CONSENT_SENDING_HELD"), false);
    assert.equal(consent.includes("consent sending held pending CO-15"), false);
    assert.equal(consent.includes("Sending held"), false);
    setOutreachSendEnabledForTests(null);
    assert.equal(OUTREACH_SEND_ENABLED, true);
    globalThis.fetch = (async () => {
      woke += 1;
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    let planted: Awaited<ReturnType<typeof approveWording>>;
    try {
      planted = await approveWording({
        cardId: card.id,
        subject: "A note",
        body: `Hello from Drumheller.\n${OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER}\n${link}`,
      });
    } finally {
      globalThis.fetch = previousFetch;
    }
    assert.equal(planted.ok, false);
    if (!planted.ok) assert.equal(planted.error, "sender-identification");
    assert.equal(woke, 0);
    const still = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as { sendApproved?: unknown };
    assert.equal(still.sendApproved, undefined);
    assert.equal(JSON.stringify(redis.hashes).includes(OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER), false);
    assert.equal(JSON.stringify(redis.hashes).includes(BADLANDS_BUSINESS_LINE), false);
  });

  function fitNoHookTemplate(core: string) {
    let body = `Hello,\n\nI'm Christopher.\n\n${core}\n\nChristopher`;
    while (wordCount(letterForWordCount(body)) < 140) body += " calm";
    const words = wordCount(letterForWordCount(body));
    assert.ok(words >= 120 && words <= 180, `fixture is ${words} words`);
    return body;
  }

  function slotTemplate(card: Company, middle: string, withReference: boolean) {
    const reference = letterSpecifics(card).sourcedFact;
    const core = withReference ? `${middle}\n\n${reference}` : middle;
    return fitNoHookTemplate(core);
  }

  function expectedNoHookBody(greeting: string, org: string) {
    return `${greeting}

I'm Chris, one of the founders of Unearth Self. We run team retreats in Drumheller, Alberta, in the Canadian Badlands.

I came across ${org} while looking for teams who might like a few days away from the office.

Instead of another meeting room, your team would spend its days out in the coulees, among the hoodoos. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

Kind regards,
Chris`;
  }

  test("the approved no-hook letter renders Hi, Hello, and the same body without a company reason", () => {
    assert.equal(NO_HOOK_TEMPLATE.includes("Hi {first_name},"), true);
    assert.equal(NO_HOOK_TEMPLATE.includes("{company_reason}"), false);
    assert.equal(NO_HOOK_TEMPLATE.includes("It makes for good team building, and for knowing yourself a little better."), false);
    assert.equal(NO_HOOK_FALLBACK, NO_HOOK_TEMPLATE);
    assert.equal(
      COCO_INTRO,
      "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.",
    );
    assert.equal(cocoLetterSubject("Northwind Example"), "A different room for the Northwind Example team");
    assert.equal(OUTREACH_SEND_ENABLED, true);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    const base = {
      org: "Northwind Example",
      hook: undefined,
      signals: [],
      facts: [],
      profileHits: [],
      place: "Calgary, Alberta, Canada",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    };
    const named = company({
      ...base,
      id: "approved-hi",
      buyerName: "Ada North",
      industry: "energy",
      apolloIndustry: "software",
    });
    const unnamed = company({
      ...base,
      id: "approved-hello",
      buyerName: "NN Srinivas",
      industry: "energy",
      apolloIndustry: "",
    });
    const noReason = company({
      ...base,
      id: "approved-fallback",
      buyerName: "Ada North",
      industry: "other",
      apolloIndustry: "other",
    });
    const blank = company({
      ...base,
      id: "approved-blank",
      org: "   ",
      buyerName: "Ada North",
      industry: "energy",
    });
    const titled = company({
      ...base,
      id: "approved-title",
      buyerName: "Ada North",
      industry: "energy",
      apolloIndustry: "People Lead",
    });
    const longName = company({
      ...base,
      id: "approved-long",
      org: "Acme Holdings International Limited",
      buyerName: "Ada North",
      industry: "other",
      apolloIndustry: "",
    });
    assert.equal(isSourcedFact(named), false);
    const hi = noHookLetter(named);
    const hello = noHookLetter(unnamed);
    const same = noHookLetter(noReason);
    const titledLetter = noHookLetter(titled);
    const longLetter = noHookLetter(longName);
    assert.ok(hi);
    assert.ok(hello);
    assert.ok(same);
    assert.ok(titledLetter);
    assert.ok(longLetter);
    assert.equal(hi.subject, NO_HOOK_SUBJECT);
    assert.equal(hello.subject, NO_HOOK_SUBJECT);
    assert.equal(longLetter.subject, NO_HOOK_SUBJECT);
    assert.equal(hi.body, expectedNoHookBody("Hi Ada,", "Northwind Example"));
    assert.equal(hello.body, expectedNoHookBody("Hello,", "Northwind Example"));
    assert.equal(same.body, hi.body);
    assert.equal(titledLetter.body, hi.body);
    assert.equal(longLetter.body, expectedNoHookBody("Hi Ada,", "Acme Holdings International Limited"));
    assert.equal(hi.body.includes(COCO_INTRO), false);
    assert.equal(hi.body.includes("company_reason"), false);
    assert.equal(hi.body.includes("People Lead"), false);
    assert.equal(hi.body.includes("Research card"), false);
    assert.equal(/\bother\b/i.test(hi.body), false);
    assert.equal(hello.body.includes("NN"), false);
    assert.equal(hello.body.includes("Hi "), false);
    assert.equal(noHookLetter(blank), null);
    assert.equal(approvableLetter(blank), null);
    const hooked = cocoLetter(
      company({
        id: "approved-hooked",
        org: "Northwind Example",
        buyerName: "Ada North",
        hook: {
          text: "The about page names a leadership offsite.",
          sourceUrl: "https://northwind.example/about",
          sourceDate: "2026-11-01",
        kind: "offsite",
      },
      why: "A public team page.",
    }),
    );
    assert.ok(hooked);
    assert.equal(hooked.subject, cocoLetterSubject("Northwind Example"));
    assert.equal(hooked.body.includes(COCO_INTRO), true);
    assert.equal(hooked.body.includes("The about page names a leadership offsite."), true);
    assert.equal(hooked.body.includes("I came across"), false);
    const footer = ensureUnsubscribeLink(hi.body, "https://www.unearthself.xyz/u/sample").body;
    assert.equal(footer, hi.body);
    assert.deepEqual(outreachFooterPlainLines(), [
      "Christopher Mair",
      "Founding Partner",
      "+1 (403) 823 0506",
      "unearthself.xyz",
      BADLANDS_BUSINESS_LINE,
      "356 4th Street West, Drumheller, Alberta T0J 0Y3, Canada",
      "This is a business solicitation from Unearth Self.",
      "Don't want these emails? Unsubscribe here and we won't contact you again.",
    ]);
    for (const line of outreachFooterPlainLines()) assert.equal(footer.includes(line), false, line);
    assert.equal(hi.body.includes(BADLANDS_BUSINESS_LINE), false);
    for (const [card, letter] of [
      [named, hi],
      [unnamed, hello],
      [noReason, same],
      [longName, longLetter],
    ] as const) {
      const words = wordCount(letterForWordCount(letter.body));
      assert.ok(words >= 120 && words <= 180, `${card.id} is ${words} words`);
      const voice = humanizerCheck(letter.subject, letter.body, noHookLetterReference(card));
      assert.equal(voice.pass, true, voice.notes.join(" "));
      assert.equal(approvableLetter(card)?.body, letter.body);
    }
  });

  test("the sign-off, separator, and footer stay in order, and the legal lines stay", () => {
    const link = "https://www.unearthself.xyz/u/example-not-a-live-link";
    const signOff = "Kind regards,\nChris";
    const hooked = renderCocoLetter({
      org: "Northwind Example",
      greeting: "Hello,",
      hookParagraph: "The about page names a leadership offsite.",
    });
    const noHook = NO_HOOK_TEMPLATE.split("{first_name}").join("Ada").split("{company}").join("Northwind Example");
    assert.equal(hooked.body.endsWith(signOff), true);
    assert.equal(noHook.endsWith(signOff), true);
    assert.equal(hooked.body.includes("Founding Partner"), false);
    assert.equal(noHook.includes("Founding Partner"), false);
    assert.equal(hooked.body.includes("\u2014"), false);
    assert.equal(noHook.includes("\u2014"), false);
    const legal = [
      BADLANDS_BUSINESS_LINE,
      OUTREACH_EMAIL_ADDRESS,
      OUTREACH_SOLICITATION_LINE,
      UNSUBSCRIBE_NOTICE,
      link,
    ].join("\n");
    const tail = [
      "Kind regards,",
      "Chris",
      "",
      "Christopher Mair",
      "Founding Partner",
      "+1 (403) 823 0506",
      "unearthself.xyz",
      legal,
    ].join("\n");
    for (const body of [hooked.body, noHook]) {
      const rendered = renderOutreachParts({
        to: "Ada North <ada@northwind.example>",
        subject: "A note",
        letter: body,
        unsubscribeUrl: link,
      });
      assert.ok(rendered);
      assert.equal(rendered.text.endsWith(tail), true);
      assert.equal(rendered.text.includes(legal), true);
      assert.equal(rendered.text.includes("Phone:"), false);
      assert.equal(rendered.text.includes("Website:"), false);
      assert.equal(rendered.text.includes("\u2014"), false);
      assert.equal(rendered.html.includes('<meta charset="utf-8">'), true);
      assert.equal(rendered.html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'), true);
      assert.equal(rendered.html.includes('<div style="max-width:600px">'), true);
      assert.equal(rendered.html.includes("font-family"), false);
      assert.equal(
        rendered.html.includes(
          `<p>Christopher Mair<br>Founding Partner<br><a href="tel:+14038230506">+1 (403) 823 0506</a><br><a href="https://unearthself.xyz">unearthself.xyz</a><br>${BADLANDS_BUSINESS_LINE}<br>${OUTREACH_EMAIL_ADDRESS}<br>${OUTREACH_SOLICITATION_LINE}<br>Don't want these emails? <a href="${link}">Unsubscribe here</a> and we won't contact you again.</p>`,
        ),
        true,
      );
      assert.equal(rendered.html.includes('<a href="https://unearthself.xyz">Unearth Self</a>'), true);
      assert.equal(rendered.text.includes("<a "), false);
      assert.equal(rendered.html.includes(OUTREACH_SOLICITATION_LINE), true);
      assert.equal(rendered.html.includes(OUTREACH_EMAIL_ADDRESS), true);
      assert.equal(rendered.html.includes(`<a href="${link}">Unsubscribe here</a>`), true);
      assert.equal(rendered.html.includes("a trading name of RA Hamilton Limited"), true);
      assert.equal(rendered.html.includes("Phone:"), false);
      assert.equal(rendered.html.includes("Website:"), false);
    }
  });

  test("I came across fails a hooked letter and is allowed only on the no-hook line", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const sourced = company({
      id: "came-across-hooked",
      org: "GAM Tech",
      buyerName: "Ada North",
      hook: {
        text: "The about page names a leadership offsite.",
        sourceUrl: "https://gam.example/about",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
      why: "A public team page.",
    });
    const hooked = cocoLetter(sourced);
    assert.ok(hooked);
    assert.equal(hooked.subject, "A different room for the GAM Tech team");
    assert.equal(hooked.body.includes(COCO_INTRO), true);
    assert.equal(hooked.body.includes("The about page names a leadership offsite."), true);
    assert.equal(hooked.body.includes("I came across"), false);
    const poisoned = hooked.body.replace(
      "It's a much easier place to have a proper conversation.",
      "I came across GAM Tech recently.",
    );
    const voice = humanizerCheck(hooked.subject, poisoned, letterSpecifics(sourced));
    assert.equal(voice.pass, false);
    assert.equal(voice.notes.some((note) => note.includes("I came across")), true);
    const plain = noHookLetter(
      company({
        id: "came-across-plain",
        org: "GAM Tech",
        buyerName: "Ada North",
        hook: undefined,
        signals: [],
        facts: [],
        industry: "energy",
      }),
    );
    assert.ok(plain);
    const allowed = humanizerCheck(plain.subject, plain.body, noHookLetterReference(
      company({ id: "came-across-plain", org: "GAM Tech", buyerName: "Ada North", hook: undefined, signals: [], facts: [] }),
    ));
    assert.equal(allowed.pass, true, allowed.notes.join(" "));
    const wrongLine = plain.body.replace(
      "I came across GAM Tech while looking for teams who might like a few days away from the office.",
      "I came across GAM Tech recently.",
    );
    const wrong = humanizerCheck(plain.subject, wrongLine, noHookLetterReference(
      company({ id: "came-across-plain", org: "GAM Tech", hook: undefined, signals: [], facts: [] }),
    ));
    assert.equal(wrong.pass, false);
    assert.equal(wrong.notes.some((note) => note.includes("I came across")), true);
    const borrowed = humanizerCheck(hooked.subject, plain.body, letterSpecifics(sourced));
    assert.equal(borrowed.pass, false);
    assert.equal(borrowed.notes.some((note) => note.includes("I came across")), true);
    await seed(redis, [sourced]);
    assert.equal(await storeBackgroundDraft({ company: sourced, subject: hooked.subject, body: poisoned }), "ready");
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["came-across-hooked"] ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    const refused = await approveWording({
      cardId: sourced.id,
      subject: hooked.subject,
      body: stored.drafts?.["1"]?.body ?? "",
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.error, "humanizer");
      assert.equal((refused.reasons ?? []).some((note) => note.includes("I came across")), true);
    }
  });

  test("a filled slot fills company and company_reason from the card only", () => {
    const signal = "Opened a new Calgary yard.";
    const base = {
      org: "Northwind Example",
      hook: undefined,
      signals: [{ id: "news", kind: "win" as const, date: "", sourceUrl: "", note: signal }],
      facts: [],
      profileHits: [],
      place: "Calgary, Alberta, Canada",
      buyerName: "Ada North",
    };
    const apollo = company({
      ...base,
      id: "apollo-reason",
      industry: "energy",
      apolloIndustry: "field software",
    });
    const industry = company({
      ...base,
      id: "industry-reason",
      industry: "energy",
      apolloIndustry: "",
    });
    const otherApollo = company({
      ...base,
      id: "other-apollo",
      industry: "energy",
      apolloIndustry: "other",
    });
    const markup = company({
      ...base,
      id: "markup-reason",
      industry: "energy",
      apolloIndustry: "<span>field software</span>",
    });
    const middle = "Org slot: {company}. Reason slot: {company_reason}.";
    setNoHookSlotForTests({ template: slotTemplate(apollo, middle, true), fallback: null });
    const apolloLetter = noHookLetter(apollo);
    assert.ok(apolloLetter);
    assert.equal(apolloLetter.body.includes("Org slot: Northwind Example."), true);
    assert.equal(apolloLetter.body.includes("Reason slot: a field software company."), true);
    assert.equal(apolloLetter.body.includes("Reason slot: an energy company."), false);
    assert.equal(apolloLetter.body.includes("{company}"), false);
    assert.equal(apolloLetter.body.includes(signal), false);
    assert.equal(apolloLetter.body.includes("People Lead"), false);
    assert.equal(humanizerCheck(apolloLetter.subject, apolloLetter.body, letterSpecifics(apollo)).pass, true);
    const words = wordCount(letterForWordCount(apolloLetter.body));
    assert.ok(words >= 120 && words <= 180);

    setNoHookSlotForTests({ template: slotTemplate(industry, middle, true), fallback: null });
    const industryLetter = noHookLetter(industry);
    assert.ok(industryLetter);
    assert.equal(industryLetter.body.includes("Reason slot: an energy company."), true);
    assert.equal(industryLetter.body.includes("field software"), false);
    assert.equal(industryLetter.body.includes(signal), false);
    assert.equal(industryLetter.body.includes("People Lead"), false);

    setNoHookSlotForTests({ template: slotTemplate(otherApollo, middle, true), fallback: "the daily work" });
    const otherLetter = noHookLetter(otherApollo);
    assert.ok(otherLetter);
    assert.equal(otherLetter.body.includes("Reason slot: an energy company."), true);
    assert.equal(otherLetter.body.includes("Reason slot: other."), false);
    assert.equal(otherLetter.body.includes("Reason slot: the daily work."), false);

    setNoHookSlotForTests({ template: slotTemplate(markup, middle, true), fallback: null });
    const markupLetter = noHookLetter(markup);
    assert.ok(markupLetter);
    assert.equal(markupLetter.body.includes("Reason slot: a field software company."), true);
    assert.equal(markupLetter.body.includes("<span"), false);
    assert.equal(markupLetter.body.includes(signal), false);
    assert.equal(markupLetter.body.includes("People Lead"), false);

    const emptyReason = company({
      ...base,
      id: "empty-reason",
      industry: "other",
      apolloIndustry: "",
    });
    setNoHookSlotForTests({ template: slotTemplate(emptyReason, middle, true), fallback: null });
    assert.equal(noHookLetter(emptyReason), null);
    setNoHookSlotForTests({ template: slotTemplate(emptyReason, middle, true), fallback: NO_HOOK_FALLBACK });
    assert.equal(noHookLetter(emptyReason), null);
    setNoHookSlotForTests(null);
    const shipped = noHookLetter(emptyReason);
    assert.ok(shipped);
    assert.equal(
      shipped.body.includes("I came across Northwind Example while looking for teams who might like a few days away from the office."),
      true,
    );
    assert.equal(shipped.body.includes("Reason slot:"), false);
    assert.equal(/\bother\b/i.test(shipped.body), false);
    assert.equal(shipped.body.includes(signal), false);
    assert.equal(shipped.body.includes("People Lead"), false);
    assert.equal(humanizerCheck(shipped.subject, shipped.body, noHookLetterReference(emptyReason)).pass, true);
  });

  test("a filled slot still refuses a letter with no company reference or no company name", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const named = company({
      id: "needs-reference",
      org: "Northwind Example",
      filedOn: today,
      hook: undefined,
      signals: [],
      facts: [],
      profileHits: [],
      industry: "energy",
      place: "Calgary, Alberta, Canada",
    });
    const middle = "Org slot: {company}. Reason slot: {company_reason}.";
    const withoutReference = slotTemplate(named, middle, false);
    assert.ok(wordCount(letterForWordCount(withoutReference)) >= 120);
    setNoHookSlotForTests({ template: withoutReference, fallback: null });
    const unchecked = noHookLetter(named);
    assert.ok(unchecked);
    const voice = humanizerCheck(unchecked.subject, unchecked.body, letterSpecifics(named));
    assert.equal(voice.pass, false);
    assert.equal(voice.notes.some((note) => note.includes("specific reference")), true);
    assert.equal(approvableLetter(named), null);
    await seed(redis, [named]);
    const skipped = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(skipped.drafted, []);
    assert.deepEqual(skipped.needsResearch, ["needs-reference"]);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["needs-reference"] ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
      draftSkipped?: { reason?: string };
    };
    assert.equal(stored.drafts?.["1"]?.body, undefined);
    assert.equal(stored.draftSkipped?.reason, "Needs research");

    const nameless = company({
      id: "no-company",
      org: "   ",
      filedOn: today,
      hook: undefined,
      signals: [],
      facts: [],
      profileHits: [],
      industry: "energy",
      place: "Calgary, Alberta, Canada",
    });
    setNoHookSlotForTests({ template: slotTemplate(named, middle, true), fallback: null });
    assert.equal(noHookLetter(nameless), null);
    await seed(redis, [nameless]);
    const unnamed = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(unnamed.drafted, []);
    assert.deepEqual(unnamed.needsResearch, ["no-company"]);

    const short = `Hello,\n\nI'm Christopher.\n\nOrg slot: {company}.\n\n${letterSpecifics(named).sourcedFact}\n\nChristopher`;
    assert.ok(wordCount(letterForWordCount(short)) < 120);
    setNoHookSlotForTests({ template: short, fallback: null });
    assert.equal(noHookLetter(named), null);
    const shortBody = short.replaceAll("{company}", named.org);
    assert.equal(humanizerCheck(cocoLetterSubject(named.org), shortBody, letterSpecifics(named)).pass, false);
    assert.equal(draftProblems(shortBody).some((note) => note.includes("120")), true);
    const shortCard = company({
      id: "short-card",
      org: "Northwind Example",
      filedOn: today,
      hook: undefined,
      signals: [],
      facts: [],
      profileHits: [],
      industry: "energy",
      place: "Calgary, Alberta, Canada",
    });
    assert.equal(noHookLetter(shortCard), null);
    await seed(redis, [shortCard]);
    const still = await predraftFiledLeads({ today, fetchImpl: async () => ({ status: 200 }) });
    assert.deepEqual(still.drafted, []);
    assert.deepEqual(still.needsResearch, ["short-card"]);
  });

  test("a filled slot drafts a no-hook letter, keeps it, and switches to the hooked letter", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const card = company({
      id: "no-hook-draft",
      org: "Northwind Example",
      filedOn: today,
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: undefined,
      signals: [],
      facts: [],
      profileHits: [],
      industry: "energy",
      place: "Calgary, Alberta, Canada",
    });
    assert.equal(isSourcedFact(card), false);
    const middle =
      "Org slot: {company}. Reason slot: {company_reason}.\n\nI came across {company} while looking for teams who might like a few days away from the office.";
    setNoHookSlotForTests({ template: slotTemplate(card, middle, true), fallback: null });
    const letter = noHookLetter(card);
    assert.ok(letter);
    assert.equal(letter.body.includes("Org slot: Northwind Example."), true);
    assert.equal(letter.body.includes("Reason slot: an energy company."), true);
    assert.equal(letter.body.includes(letterSpecifics(card).sourcedFact), true);
    assert.equal(letter.body.includes("People Lead"), false);
    assert.equal(letter.body.includes("leadership offsite"), false);
    assert.equal(letter.body.includes("Research card"), false);
    assert.equal(humanizerCheck(letter.subject, letter.body, letterSpecifics(card)).pass, true);
    const junk = company({
      id: "junk-predraft",
      org: "CM Agility",
      filedOn: today,
      review: "skipped",
      hook: undefined,
      signals: [],
      industry: "tech",
      place: "Calgary, Alberta",
    });
    await seed(redis, [card, junk]);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      "junk-predraft": JSON.stringify({
        cardId: "junk-predraft",
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-01T18:00:00.000Z", queuedBy: COCO_PREDRAFT_BY },
        drafts: {
          "1": {
            subject: "A different room for the CM Agility team",
            body: "Hello,\n\nCM Agility builds field software.\n\nChristopher",
            draftedAt: "2026-12-01T18:00:00.000Z",
            humanizerPass: false,
            humanizerNotes: [],
          },
        },
      }),
    });
    process.env.COCO_DRAFT_WEBHOOK_URL = "https://hooks.example/coco";
    process.env.COCO_DRAFT_WEBHOOK_KEY = "secret-key";
    process.env.COCO_DRAFT_WEBHOOK_HEADER = "X-Coco-Key";
    let wakes = 0;
    const drafted = await predraftFiledLeads({
      today,
      fetchImpl: async () => {
        wakes += 1;
        return { status: 200 };
      },
    });
    assert.deepEqual(drafted.drafted, ["no-hook-draft"]);
    assert.deepEqual(drafted.needsResearch, []);
    assert.equal(wakes, 1);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    const predraftSource = readFileSync(new URL("./coco-predraft.ts", import.meta.url), "utf8");
    assert.equal(predraftSource.includes("reserveCounter(redis, predraftCounterKey(today), HUNTER_DAILY_CARD_TARGET)"), true);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["no-hook-draft"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; humanizerPass?: boolean; noHook?: boolean; problems?: string[] } };
    };
    assert.equal(stored.drafts?.["1"]?.noHook, true);
    assert.equal(stored.drafts?.["1"]?.humanizerPass, false);
    assert.equal((stored.drafts?.["1"]?.problems ?? []).some((note) => note.includes("120")), false);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes("Org slot: Northwind Example."), true);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes(letterSpecifics(card).sourcedFact), true);
    const junkRecord = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["junk-predraft"] ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal(junkRecord.drafts?.["1"]?.body, undefined);
    const kept = await clearUnsourcedSitePredrafts();
    assert.equal(kept.companies.includes("Northwind Example"), false);
    const still = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["no-hook-draft"] ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal((still.drafts?.["1"]?.body ?? "").includes("Org slot: Northwind Example."), true);
    const book = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    const filed = book?.companies.find((item) => item.id === "no-hook-draft");
    assert.ok(filed);
    assert.equal(filed.cocoDraft, "checked");
    assert.equal(leadOnDefaultView(card), false);
    assert.equal(leadOnDefaultView({ ...card, cocoDraft: "checked" }), true);
    const hook = {
      text: "The about page names a leadership offsite.",
      sourceUrl: "https://northwind.example/about",
      sourceDate: "2026-11-01",
      kind: "offsite",
    };
    const sourced = { ...filed, hook };
    assert.equal(isSourcedFact(sourced), true);
    await redis.set(LEADS_KEY, {
      ...emptyBook(),
      companies: (book?.companies ?? []).map((item) => (item.id === "no-hook-draft" ? sourced : item)),
    });
    const switched = await predraftFiledLeads({
      today,
      fetchImpl: async () => {
        wakes += 1;
        return { status: 200 };
      },
    });
    assert.deepEqual(switched.drafted, []);
    const replaced = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["no-hook-draft"] ?? "{}") as {
      drafts?: { "1"?: { body?: string; noHook?: boolean; humanizerPass?: boolean } };
    };
    assert.equal((replaced.drafts?.["1"]?.body ?? "").includes(hook.text.replace(/\.$/, "")), true);
    assert.equal((replaced.drafts?.["1"]?.body ?? "").includes(COCO_INTRO), true);
    assert.equal((replaced.drafts?.["1"]?.body ?? "").includes("Org slot:"), false);
    assert.equal(replaced.drafts?.["1"]?.noHook, undefined);
    assert.equal(replaced.drafts?.["1"]?.humanizerPass, true);
    assert.equal(wakes, 2);
    const after = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.equal(after?.companies.find((item) => item.id === "no-hook-draft")?.cocoDraft, "checked");
  });

  test("a correct no-hook letter passes approve, the desk edit, and Coco's drafted card", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "no-hook-approve",
      hook: undefined,
      signals: [],
      facts: [],
      buyerName: "Ada North",
      industry: "energy",
      review: "unreviewed",
    });
    assert.equal(isSourcedFact(card), false);
    assert.equal("hookText" in letterVoiceReference(card), false);
    const draft = noHookLetter(card);
    assert.ok(draft);
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const posted = await post(letter(card.id, "drafted", { subject: draft.subject, body: draft.body }));
    assert.equal(posted.status, 200);
    const view = await readCocoCard(card.id);
    assert.ok(view);
    assert.equal(view.humanizerPass, true);
    assert.equal(view.canApproveWording, false);
    assert.equal(
      view.voiceReference?.sourcedFact,
      "I came across Northwind Example while looking for teams who might like a few days away from the office.",
    );
    const html = renderToStaticMarkup(
      createElement(LeadCardActions, { cardId: card.id, coco: view, subject: view.subject, body: view.body }),
    );
    assert.equal(html.includes('data-humanizer="fail"'), false);
    assert.equal(html.includes(">Approve to send<"), false);
    const edited = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: view.subject, body: view.body });
    assert.equal(edited.ok, true);
    const saved = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { humanizerPass?: boolean } };
      touches?: number;
      firstSentAt?: string;
    };
    assert.equal(saved.drafts?.["1"]?.humanizerPass, true);
    const approved = await approveWording({ cardId: card.id, subject: view.subject, body: view.body });
    assert.equal(approved.ok, true);
    const after = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      touches?: number;
      firstSentAt?: string;
      sendApproved?: { subject?: string };
    };
    assert.equal(after.touches ?? 0, 0);
    assert.equal(after.firstSentAt, undefined);
    assert.equal(after.sendApproved, undefined);
    const book = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === card.id)?.cocoDraft, "checked");
  });

  test("a hooked letter with its hook removed still fails the humanizer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "hook-kept",
      buyerName: "Ada North",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: {
        text: "The about page names a leadership offsite.",
        sourceUrl: "https://northwind.example/about",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    assert.equal(isSourcedFact(card), true);
    const reference = letterVoiceReference(card);
    const hookText = "hookText" in reference ? reference.hookText : "";
    assert.equal(hookText, "The about page names a leadership offsite");
    const draft = cocoLetter(card);
    assert.ok(draft);
    assert.equal(draft.body.includes(hookText), true);
    const stripped = draft.body.replace(hookText, "Teams do their best work when they can talk.");
    assert.equal(stripped.includes(hookText), false);
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const posted = await post(letter(card.id, "drafted", { subject: draft.subject, body: stripped }));
    assert.equal(posted.status, 200);
    const view = await readCocoCard(card.id);
    assert.equal(view?.humanizerPass, false);
    assert.equal(view?.canApproveWording, false);
    assert.equal(view?.voiceReference, undefined);
    assert.equal((view?.humanizerNotes ?? []).some((note) => note.includes("specific reference")), true);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const refused = await approveWording({ cardId: card.id, subject: draft.subject, body: `${stripped}\n\n${unsubscribeBlock(link)}` });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.error, "humanizer");
    const edited = await saveCocoDraftEdit({
      cardId: card.id,
      touch: 1,
      subject: draft.subject,
      body: `${stripped}\n\n${unsubscribeBlock(link)}`,
    });
    assert.equal(edited.ok, true);
    const saved = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { humanizerPass?: boolean } };
    };
    assert.equal(saved.drafts?.["1"]?.humanizerPass, false);
    const intact = await approveWording({
      cardId: card.id,
      subject: draft.subject,
      body: draft.body,
    });
    assert.equal(intact.ok, true);
  });

  test("an empty no-hook slot keeps the hooked humanizer check", async () => {
    setNoHookSlotForTests({ template: null, fallback: null });
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const unsourced = company({
      id: "slot-empty",
      hook: undefined,
      signals: [],
      facts: [],
      buyerName: "Ada North",
      industry: "energy",
    });
    const filled = noHookLetter(company({ ...unsourced, id: "slot-filled-preview" }));
    assert.equal(filled, null);
    const body = NO_HOOK_TEMPLATE.replace("Hi {first_name},", "Hi Ada,").replaceAll("{company}", unsourced.org);
    const emptyReference = letterVoiceReference(unsourced);
    assert.equal("hookText" in emptyReference ? emptyReference.hookText : "missing", "");
    assert.equal(emptyReference.sourcedFact.includes("in "), true);
    await seed(redis, [unsourced]);
    assert.equal((await enqueueOutreach({ cardId: unsourced.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const posted = await post(letter(unsourced.id, "drafted", { subject: cocoLetterSubject(unsourced.org), body }));
    assert.equal(posted.status, 200);
    const view = await readCocoCard(unsourced.id);
    assert.equal(view?.humanizerPass, false);
    assert.equal(view?.canApproveWording, false);
    assert.equal(view?.voiceReference, undefined);
    const link = unsubscribeUrl(unsourced.id);
    assert.ok(link);
    const refused = await approveWording({
      cardId: unsourced.id,
      subject: cocoLetterSubject(unsourced.org),
      body: `${body}\n\n${unsubscribeBlock(link)}`,
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.error, "humanizer");
    const hooked = company({
      id: "slot-empty-hook",
      buyerName: "Ada North",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: {
        text: "The about page names a leadership offsite.",
        sourceUrl: "https://northwind.example/about",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    const hookedLetter = cocoLetter(hooked);
    assert.ok(hookedLetter);
    await seed(redis, [hooked]);
    assert.equal(await storeBackgroundDraft({ company: hooked, subject: hookedLetter.subject, body: hookedLetter.body }), "ready");
    const approved = await approveWording({
      cardId: hooked.id,
      subject: hookedLetter.subject,
      body: hookedLetter.body,
    });
    assert.equal(approved.ok, true);
    assert.equal(isSourcedFact(hooked), true);
    const hookedReference = letterVoiceReference(hooked);
    assert.equal("hookText" in hookedReference ? hookedReference.hookText : "", "The about page names a leadership offsite");
  });

  test("an unflagged no-hook draft passes, a replaced one passes, and a hookless letter fails", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const unsourced = company({
      id: "unflagged",
      domain: "unflagged.example",
      email: "ada@unflagged.example",
      hook: undefined,
      signals: [],
      facts: [],
      buyerName: "Ada North",
      industry: "energy",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    });
    const quiet = company({
      id: "replaced",
      domain: "replaced.example",
      email: "ada@replaced.example",
      hook: undefined,
      signals: [],
      facts: [],
      buyerName: "Ada North",
      industry: "energy",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    });
    const sourced = company({
      id: "hook-missing",
      domain: "hook-missing.example",
      email: "ada@hook-missing.example",
      buyerName: "Ada North",
      why: "Research card from Hunter. Public pages show: Distributed or high-performing team.",
      hook: {
        text: "The about page names a leadership offsite.",
        sourceUrl: "https://northwind.example/about",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    const unflagged = noHookLetter(unsourced);
    const quietLetter = noHookLetter(quiet);
    const hookedLetter = cocoLetter(sourced);
    assert.ok(unflagged);
    assert.ok(quietLetter);
    assert.ok(hookedLetter);
    assert.equal(isSourcedFact(unsourced), false);
    assert.equal(isSourcedFact(sourced), true);
    await seed(redis, [unsourced, quiet, sourced]);
    assert.equal(await storeBackgroundDraft({ company: unsourced, subject: unflagged.subject, body: unflagged.body }), "ready");
    const filed = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.unflagged ?? "{}") as {
      drafts?: { "1"?: { noHook?: boolean; humanizerPass?: boolean; humanizerNotes?: string[]; body?: string } };
      touches?: number;
      firstSentAt?: string;
    };
    assert.equal(filed.drafts?.["1"]?.noHook, undefined);
    assert.equal(filed.drafts?.["1"]?.humanizerPass, true);
    assert.deepEqual(filed.drafts?.["1"]?.humanizerNotes ?? [], []);
    const approved = await approveWording({
      cardId: unsourced.id,
      subject: unflagged.subject,
      body: filed.drafts?.["1"]?.body ?? "",
    });
    assert.equal(approved.ok, true);
    const afterApprove = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.unflagged ?? "{}") as {
      touches?: number;
      firstSentAt?: string;
    };
    assert.equal(afterApprove.touches ?? 0, 0);
    assert.equal(afterApprove.firstSentAt, undefined);

    assert.equal(await storeBackgroundDraft({ company: quiet, subject: quietLetter.subject, body: quietLetter.body, noHook: true }), "ready");
    const hook = {
      text: "The about page names a leadership offsite.",
      sourceUrl: "https://northwind.example/about",
      sourceDate: "2026-11-01",
      kind: "offsite" as const,
    };
    const sourcedQuiet = { ...quiet, hook, review: "approved" as const };
    assert.equal(isSourcedFact(sourcedQuiet), true);
    const replacement = cocoLetter(sourcedQuiet);
    assert.ok(replacement);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [unsourced, sourcedQuiet, sourced] });
    assert.equal(
      await replaceUnsentNoHookDraft({ company: sourcedQuiet, subject: replacement.subject, body: replacement.body }),
      true,
    );
    const replaced = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.replaced ?? "{}") as {
      drafts?: { "1"?: { noHook?: boolean; humanizerPass?: boolean; humanizerNotes?: string[]; body?: string; subject?: string } };
    };
    assert.equal(replaced.drafts?.["1"]?.noHook, undefined);
    assert.equal(replaced.drafts?.["1"]?.humanizerPass, true);
    assert.equal((replaced.drafts?.["1"]?.body ?? "").includes(hook.text.replace(/\.$/, "")), true);
    const view = await readCocoCard(quiet.id);
    assert.equal(view?.humanizerPass, true);
    assert.equal(view?.canApproveWording, false);

    const hookText = "The about page names a leadership offsite";
    assert.equal(hookedLetter.body.includes(hookText), true);
    const stripped = hookedLetter.body.replace(hookText, "Teams do their best work when they can talk.");
    assert.equal(stripped.includes(hookText), false);
    assert.equal(await storeBackgroundDraft({ company: sourced, subject: hookedLetter.subject, body: stripped }), "ready");
    const missing = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.["hook-missing"] ?? "{}") as {
      drafts?: { "1"?: { humanizerNotes?: string[] } };
    };
    assert.equal((missing.drafts?.["1"]?.humanizerNotes ?? []).some((note) => note.includes("specific reference")), true);
    const link = unsubscribeUrl(sourced.id);
    assert.ok(link);
    const refused = await approveWording({
      cardId: sourced.id,
      subject: hookedLetter.subject,
      body: `${stripped}\n\n${unsubscribeBlock(link)}`,
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.error, "humanizer");
  });

  test("a body saved and re-saved never gains a footer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "save-footer-twice", cocoDraft: "checked", hook: undefined, signals: [] });
    const letter = noHookLetter(card);
    assert.ok(letter);
    const typed = `${letter.body}\nChristopher is our guide.`;
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    const filed = await storeBackgroundDraft({
      company: card,
      subject: letter.subject,
      body: letter.body,
      noHook: true,
    });
    assert.equal(filed, "ready");
    const first = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: letter.subject, body: letter.body });
    assert.equal(first.ok, true);
    const second = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: letter.subject, body: typed });
    assert.equal(second.ok, true);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { body?: string; editedBody?: string } };
    };
    assert.equal(stored.drafts?.["1"]?.body, letter.body);
    assert.equal(stored.drafts?.["1"]?.editedBody, typed);
    assert.equal(stored.drafts?.["1"]?.body?.includes("Unsubscribe"), false);
    assert.equal(stored.drafts?.["1"]?.editedBody?.includes("Unsubscribe"), false);
    assert.equal(stored.drafts?.["1"]?.editedBody?.includes("Christopher is our guide."), true);
  });

  const attributedHooks = [
    { org: "Topsort", hook: "We recently wrapped up an amazing offsite with the Topsort team…" },
    { org: "saas.group", hook: "I got to see the saas.group team bring a new cohort together." },
    { org: "Client Resources", hook: "The week put our GIG culture at the centre of the offsite." },
  ] as const;

  function hookedCard(org: string, hook: string, id = org) {
    return company({
      id,
      org,
      buyerName: "Ada North",
      hook: {
        text: hook,
        sourceUrl: "https://example.com/post",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
      signals: [],
    });
  }

  test("cocoLetter attributes the Topsort, saas.group, and Client Resources hooks", () => {
    for (const fixture of attributedHooks) {
      const card = hookedCard(fixture.org, fixture.hook);
      const letter = cocoLetter(card);
      assert.ok(letter, fixture.org);
      assert.equal(letter.subject, cocoLetterSubject(fixture.org), fixture.org);
      assert.equal(letter.body.includes(COCO_INTRO), true, fixture.org);
      assert.equal(letter.body.includes("We're taking bookings for 2027 now."), true, fixture.org);
      assert.equal(letter.body.includes("That tells me"), false, fixture.org);
      assert.equal(letter.body.includes("I saw a post from someone at"), false, fixture.org);
      const quoted = letter.body.match(/I read this on example\.com: "([^"]+)"/);
      assert.ok(quoted, fixture.org);
      assert.equal(quoted[1], fixture.hook, fixture.org);
      const outside = letter.body.replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ");
      assert.equal(outside.includes(fixture.hook.replace(/[.!?]+$/g, "")), false, fixture.org);
      const voice = humanizerCheck(letter.subject, letter.body, letterSpecifics(card), card);
      assert.deepEqual(voice.notes, [], fixture.org);
      assert.equal(voice.pass, true, fixture.org);
    }
  });

  test("an unquoted first-person hook fails the humanizer", () => {
    for (const fixture of attributedHooks) {
      const card = hookedCard(fixture.org, fixture.hook);
      const fact = letterParagraph(fixture.hook);
      assert.ok(fact, fixture.org);
      const pasted = renderCocoLetter({ org: fixture.org, greeting: "Hi Ada,", hookParagraph: fact });
      const voice = humanizerCheck(pasted.subject, pasted.body, letterSpecifics(card));
      assert.equal(voice.pass, false, fixture.org);
      assert.equal(voice.notes.some((note) => note.includes("outside quote marks")), true, fixture.org);
      const fromCard = humanizerCheck(pasted.subject, pasted.body, { sourcedFact: "A line that is not this hook." }, card);
      assert.equal(fromCard.notes.some((note) => note.includes("outside quote marks")), true, fixture.org);
    }
  });

  test("That tells me fails the humanizer", () => {
    for (const fixture of attributedHooks) {
      const card = hookedCard(fixture.org, fixture.hook);
      const letter = cocoLetter(card);
      assert.ok(letter, fixture.org);
      const poisoned = letter.body.replace(
        "It matters to us too, and it's why I'm writing.",
        "That tells me it matters. It matters to us too, and it's why I'm writing.",
      );
      assert.notEqual(poisoned, letter.body, fixture.org);
      const voice = humanizerCheck(letter.subject, poisoned, letterSpecifics(card), card);
      assert.equal(voice.pass, false, fixture.org);
      assert.equal(voice.notes.some((note) => note.includes("That tells me")), true, fixture.org);
    }
  });

  test("an old hooked predraft fails approval and the desk humanizer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const hook = "We recently wrapped up an amazing offsite with the Topsort team…";
    const card = hookedCard("Topsort", hook, "topsort-old");
    const fact = letterParagraph(hook);
    assert.ok(fact);
    const old = renderCocoLetter({
      org: card.org,
      greeting: "Hi Ada,",
      hookParagraph: `${fact} That tells me offsite matters to you. It matters to us too, and it's why I'm writing.`,
    });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const posted = await post(letter(card.id, "drafted", { subject: old.subject, body: old.body }));
    assert.equal(posted.status, 200);
    const book = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.equal(book?.companies.find((item) => item.id === card.id)?.cocoDraft, "drafted");
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { body?: string; humanizerPass?: boolean; humanizerNotes?: string[] } };
    };
    assert.equal(stored.drafts?.["1"]?.humanizerPass, false);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes("That tells me"), true);
    assert.equal((stored.drafts?.["1"]?.body ?? "").includes(hook), true);
    assert.equal((stored.drafts?.["1"]?.humanizerNotes ?? []).some((note) => note.includes("outside quote marks")), true);
    assert.equal((stored.drafts?.["1"]?.humanizerNotes ?? []).some((note) => note.includes("That tells me")), true);
    const view = await readCocoCard(card.id);
    assert.ok(view);
    assert.equal(view.humanizerPass, false);
    assert.equal(view.letterHook?.includes("Topsort team"), true);
    const html = renderToStaticMarkup(
      createElement(LeadCardActions, { cardId: card.id, coco: view, subject: view.subject, body: view.body }),
    );
    assert.equal(html.includes('data-humanizer="fail"'), true);
    assert.equal(html.includes("outside quote marks"), true);
    assert.equal(html.includes("That tells me"), true);
    const refused = await approveWording({ cardId: card.id, subject: old.subject, body: old.body });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.error, "humanizer");
    const after = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.notEqual(after?.companies.find((item) => item.id === card.id)?.cocoDraft, "checked");
  });

  test("a company page, including www and a subdomain, is your website", () => {
    const hook = "The team wrapped up an amazing offsite with every lead.";
    const cases = [
      { id: "www-host", domain: "topsort.example", sourceUrl: "https://www.topsort.example/news/offsite" },
      { id: "subdomain-host", domain: "topsort.example", sourceUrl: "https://news.topsort.example/offsite" },
      { id: "www-domain", domain: "https://www.topsort.example", sourceUrl: "https://topsort.example/about" },
    ];
    for (const item of cases) {
      const card = company({
        id: item.id,
        org: "Topsort",
        domain: item.domain,
        buyerName: "Ada North",
        hook: { text: hook, sourceUrl: item.sourceUrl, sourceDate: "2026-11-01", kind: "offsite" },
        signals: [],
      });
      const letter = cocoLetter(card);
      assert.ok(letter, item.id);
      assert.equal(letter.body.includes(`I read this on your website: "${hook}"`), true, item.id);
      assert.equal(letter.body.includes("I saw a post from someone at"), false, item.id);
      const voice = humanizerCheck(letter.subject, letter.body, letterSpecifics(card), card);
      assert.equal(voice.pass, true, `${item.id}: ${voice.notes.join(" | ")}`);
    }
  });

  test("a third-party host is named without www", () => {
    const hook = "The team wrapped up an amazing offsite with every lead.";
    const card = company({
      id: "third-party-host",
      org: "Topsort",
      domain: "topsort.example",
      buyerName: "Ada North",
      hook: { text: hook, sourceUrl: "https://www.techcrunch.com/2026/11/topsort", sourceDate: "2026-11-01", kind: "news" },
      signals: [],
    });
    const letter = cocoLetter(card);
    assert.ok(letter);
    assert.equal(letter.body.includes(`I read this on techcrunch.com: "${hook}"`), true);
    assert.equal(letter.body.includes("www.techcrunch.com"), false);
    assert.equal(letter.body.includes("I read this on your website:"), false);
    assert.equal(letter.body.includes("I saw a post from someone at"), false);
    const voice = humanizerCheck(letter.subject, letter.body, letterSpecifics(card), card);
    assert.equal(voice.pass, true, voice.notes.join(" | "));
  });

  test("a hook with no usable source URL is not given an attribution", () => {
    const hook = "We kept every lead at the offsite for three full days.";
    const skipped = company({
      id: "no-source-url",
      org: "Northwind Example",
      hook: { text: hook, sourceUrl: "", sourceDate: "2026-11-01", kind: "offsite" },
      signals: [],
    });
    const plain = cocoLetter(skipped);
    assert.ok(plain);
    assert.equal(plain.body.includes(hook), false);
    assert.equal(plain.body.includes("I read this on"), false);
    assert.equal(plain.body.includes("I saw a post from someone at"), false);
    assert.equal(plain.body.includes("Northwind Example is an energy company"), true);
    const signal = "The news page names a hiring round for the Calgary office.";
    const withSignal = company({
      id: "hook-without-host",
      org: "Northwind Example",
      hook: { text: hook, sourceUrl: "https://", sourceDate: "2026-11-01", kind: "offsite" },
      signals: [{ id: "news", kind: "win", date: "2026-11-01", sourceUrl: "https://northwind.example/news", note: signal }],
    });
    const letter = cocoLetter(withSignal);
    assert.ok(letter);
    assert.equal(letter.body.includes(signal), true);
    assert.equal(letter.body.includes(hook), false);
    assert.equal(letter.body.includes("I read this on"), false);
    assert.equal(letter.body.includes("I saw a post from someone at"), false);
  });

  test("an em-dash hook is quoted with its exact words", () => {
    const hook = "The leadership offsite \u2014 three days with every lead \u2014 reset how the team plans.";
    const card = company({
      id: "em-dash-hook",
      org: "Northwind Example",
      domain: "northwind.example",
      buyerName: "Ada North",
      hook: { text: hook, sourceUrl: "https://www.northwind.example/news", sourceDate: "2026-11-01", kind: "offsite" },
      signals: [],
    });
    const letter = cocoLetter(card);
    assert.ok(letter);
    assert.equal(letter.body.includes(`I read this on your website: "${hook}"`), true);
    assert.equal(letter.body.includes("offsite, three days"), false);
    const voice = humanizerCheck(letter.subject, letter.body, letterSpecifics(card), card);
    assert.equal(voice.pass, true, voice.notes.join(" | "));
    assert.equal(draftRejectionCheck(letter.subject, letter.body, card.org), null);
  });

  test("a stored predraft that says I saw a post from someone at fails approval and the desk", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const hook = "We recently wrapped up an amazing offsite with the Topsort team…";
    const card = hookedCard("Topsort", hook, "topsort-post-claim");
    const old = renderCocoLetter({
      org: card.org,
      greeting: "Hi Ada,",
      hookParagraph: `I saw a post from someone at Topsort: "${hook}". It sounds like offsite matters to you. It matters to us too, and it's why I'm writing.`,
    });
    await seed(redis, [card]);
    assert.equal((await enqueueOutreach({ cardId: card.id, queuedBy: "chris@unearthself.xyz" })).ok, true);
    const posted = await post(letter(card.id, "drafted", { subject: old.subject, body: old.body }));
    assert.equal(posted.status, 200);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { humanizerPass?: boolean; humanizerNotes?: string[] } };
    };
    assert.equal(stored.drafts?.["1"]?.humanizerPass, false);
    assert.equal(
      (stored.drafts?.["1"]?.humanizerNotes ?? []).some((note) => note.includes("The hook attribution doesn't match its source.")),
      true,
    );
    const view = await readCocoCard(card.id);
    assert.ok(view);
    assert.equal(view.humanizerPass, false);
    const html = renderToStaticMarkup(
      createElement(LeadCardActions, { cardId: card.id, coco: view, subject: view.subject, body: view.body }),
    );
    assert.equal(html.includes('data-humanizer="fail"'), true);
    assert.equal(html.replace(/&#x27;|&#39;|&apos;/g, "'").includes("The hook attribution doesn't match its source."), true);
    const refused = await approveWording({ cardId: card.id, subject: old.subject, body: old.body });
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.error, "humanizer");
      assert.equal((refused.reasons ?? []).some((note) => note.includes("The hook attribution doesn't match its source.")), true);
    }
    const after = await redis.get<{ companies: Array<Company & { cocoDraft?: string }> }>(LEADS_KEY);
    assert.notEqual(after?.companies.find((item) => item.id === card.id)?.cocoDraft, "checked");
  });
});
