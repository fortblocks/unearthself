import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cocoLetter, letterParagraph, noHookLetter, renderCocoLetter } from "./coco-letter.ts";
import { fillApprovedVariant } from "./coco-variants.ts";
import { RETIRED_NO_HOOK_OPENER } from "./coco-no-hook.ts";
import { runFooterScan, STORED_FOOTER_REASON } from "./footer-scan.ts";
import { mainStoredFooterBlock } from "./historical-footers.ts";
import { noHookSlotsAllowPreClear } from "./no-hook-match.ts";
import { COUNTRY_HOLD_REASON, HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import type { GmailSender } from "./gmail-sender.ts";
import {
  HUMAN_SEND_CAP_PREFIX,
  HUMAN_SEND_DAILY_CAP,
  HUMAN_SEND_HALT_KEY,
  HUMAN_SEND_LOG_KEY,
} from "./hunter-config.ts";
import { HUNTER_DNC_KEY } from "./hunter-config.ts";
import {
  HUNTER_OUTREACH_KEY,
  CURRENT_SIGN_OFF,
  OUTREACH_SEND_ENABLED,
  OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER,
  OUTREACH_SOLICITATION_LINE,
  RETIRED_SENDER_LINE,
  OUTREACH_EMAIL_ADDRESS,
  RETIRED_SIGN_OFF,
  outreachFooterError,
  saveCocoDraftEdit,
  unsubscribeBlock,
  unsubscribePlain,
  unsubscribeUrl,
} from "./hunter-outreach.ts";
import { dncField, makeDncEntry, reserveCounter, resetMayTouch } from "./hunter-phase.ts";
import { CONSENT_CONFLICT_OPEN, CONSENT_LEGACY_UNSTAMPED, consentFacts, consentRecordHash, useConsentConflictReadForTests } from "./consent-conflict.ts";
import { consentHistoryPointer, consentSendSnapshot, consentSendSnapshotHash } from "./lead-consent-evidence.ts";
import { LeadCardActions, emptyCoco } from "./lead-card-view.ts";
import { readConsentWrite, EVIDENCE_NOT_RECORDED, consentDesk, consentSendRefusal } from "./lead-consent.ts";
import { resolveConsentConflictRecord, writeStampedCardConsent } from "./lead-consent-write.ts";
import { wordCount } from "./lead-copy.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { emptyBook, LEADS_KEY, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { HUMAN_SEND_FROM, buildOutreachRfc822, outreachMessageId, renderOutreachParts } from "./outreach-rfc822.ts";
import {
  HUMAN_SEND_ACCOUNT,
  HUMAN_SEND_MODE,
  DefiniteSendFailure,
  humanSendCapKey,
  humanSendClaimKey,
  assessOutreachSend,
  previewOutreach,
  sendOutreachCurrent,
  sendOutreachNow,
  setHumanSendModeForTests,
  useBeforeOutreachSendRawForTests,
  type GateSnapshot,
} from "./outreach-send.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);
const root = fileURLToPath(new URL("../..", import.meta.url));

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
  const deleted: string[] = [];
  let trimmed = false;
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
    async eval(script: string, keys: string[] = [], args: string[] = []) {
      return evalBookScript(script, keys, args, lock);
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
    async lpush() {
      trimmed = true;
      return 1;
    },
    async ltrim() {
      trimmed = true;
      return "OK";
    },
    async lrange(key: string, start: number, stop: number) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop : stop;
      return list.slice(start, end + 1);
    },
    async rpush(key: string, value: string) {
      const list = lists.get(key) ?? [];
      list.push(String(value));
      lists.set(key, list);
      return list.length;
    },
    deleted,
    hashes,
    values,
    wasTrimmed() {
      return trimmed;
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
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "The about page names a leadership offsite.",
    whySources: partial.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People Lead",
    email: partial.email ?? "ada@northwind.example",
    emailSource: partial.emailSource ?? "https://northwind.example/contact",
    timingNote: "",
    timingScore: partial.timingScore ?? 0,
    status: partial.status ?? "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "approved",
    hunterScore: partial.hunterScore ?? 70,
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    apolloPersonId: partial.apolloPersonId,
    apolloEmailStatus: partial.apolloEmailStatus,
    place: partial.place ?? "Calgary, Alberta, Canada",
    emailMx: partial.emailMx ?? true,
    cardFlags: partial.cardFlags ?? [],
    pipeline: partial.pipeline ?? "",
    pipelineOn: partial.pipelineOn ?? "",
    cocoDraft: partial.cocoDraft ?? "checked",
    hook: partial.hook,
    signals: partial.signals,
    consent:
      "consent" in partial
        ? partial.consent
        : {
            country: "Canada",
            publishedEmailUrl: "https://northwind.example/team",
            checkedOn: "2026-12-01",
            noUnsolicitedStatement: "yes",
            roleFit: "People Lead books team offsites.",
            recordedAt: "2026-12-02T15:00:00.000Z",
            writer: "desk@unearthself.xyz",
          },
  };
}

function passingLetter(card: Company) {
  const letter = noHookLetter(card) ?? cocoLetter(card);
  if (!letter) throw new Error(`expected a letter for ${card.id}`);
  return letter;
}

async function seed(redis: ReturnType<typeof memoryRedis>, card: Company, body: string, subject: string, touch = 1) {
  await redis.set("unearth:leads:v1", { ...emptyBook(), companies: [card] });
  const key = String(touch) as "1" | "2" | "3";
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [card.id]: JSON.stringify({
      cardId: card.id,
      touches: 0,
      events: [],
      drafts: { [key]: { subject, body, experimentId: "exp-1", variantId: "var-a" } },
    }),
  });
}

function sender(overrides: Partial<GmailSender> = {}, behavior?: (raw: string) => Promise<{ id: string; threadId: string }>): GmailSender & { sent: string[] } {
  const sent: string[] = [];
  return {
    accountEmail: HUMAN_SEND_ACCOUNT,
    googleSub: "google-sub-1",
    sent,
    ...overrides,
    async sendRaw(raw: string) {
      const text = Buffer.from(raw, "base64url").toString("utf8");
      sent.push(text);
      if (behavior) return behavior(text);
      const thread = /^X-Gmail-Thread-Id:\s*(\S+)/m.exec(text)?.[1];
      return { id: `m-${sent.length}`, threadId: thread ?? `thread-${sent.length}` };
    },
  };
}

function capture() {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    restore() {
      console.log = original;
    },
  };
}

function logged(lines: string[], cardId: string) {
  return lines
    .map((line) => {
      try {
        return JSON.parse(line) as { card?: string; reason?: string; result?: string };
      } catch {
        return null;
      }
    })
    .filter((item): item is { card?: string; reason?: string; result?: string } => item?.card === cardId);
}

function decodePart(raw: string, mime: "text/plain" | "text/html") {
  const at = raw.indexOf(`Content-Type: ${mime}; charset=UTF-8`);
  assert.ok(at >= 0, mime);
  const body = raw.slice(at).split(/\r\n\r\n/)[1]?.split(/\r\n--/)[0] ?? "";
  return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
}

async function sendReady(
  redis: ReturnType<typeof memoryRedis>,
  card: Company,
  mail: GmailSender,
  touch = 1,
) {
  const preview = await previewOutreach(card.id, touch);
  return {
    preview,
    result: await sendOutreachNow({
      cardId: card.id,
      touch,
      contentHash: preview.contentHash,
      sender: mail,
      actor: "chris@unearthself.xyz",
    }),
  };
}

describe("human outreach send", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    previous.HUNTER_WRITE_TOKEN = process.env.HUNTER_WRITE_TOKEN;
    previous.VERCEL_GIT_COMMIT_SHA = process.env.VERCEL_GIT_COMMIT_SHA;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
    process.env.VERCEL_GIT_COMMIT_SHA = "abc123deadbeef";
    setHumanSendModeForTests("live");
  });

  afterEach(() => {
    setHumanSendModeForTests(null);
    useConsentConflictReadForTests(null);
    useBeforeOutreachSendRawForTests(null);
    useRedisClientForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("the human send mode is live, sending is on, and the card target stays", () => {
    assert.equal(HUMAN_SEND_MODE, "live");
    assert.equal(OUTREACH_SEND_ENABLED, true);
    assert.equal(HUNTER_DAILY_CARD_TARGET, 48);
    assert.equal(HUMAN_SEND_DAILY_CAP, 48);
    assert.equal(resetMayTouch(HUMAN_SEND_LOG_KEY), false);
    assert.equal(HUMAN_SEND_FROM, "Christopher Mair <chris@badlandsbootcamp.com>");
  });

  test("the footer is stored when sending is on, a sender placeholder still refuses, and a sentence in the letter is kept", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "footer-card" });
    const letter = passingLetter(card);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    assert.equal(OUTREACH_SEND_ENABLED, true);
    const planted = `${letter.body}\n${OUTREACH_SENDER_IDENTIFICATION_PLACEHOLDER}`;
    assert.equal(outreachFooterError(planted), "sender-identification");
    const rendered = renderOutreachParts({
      to: "Ada North <ada@northwind.example>",
      subject: letter.subject,
      letter: letter.body,
      unsubscribeUrl: link,
    });
    assert.ok(rendered);
    assert.equal(rendered.text.includes(OUTREACH_SOLICITATION_LINE), true);
    const dirty = `${letter.body}\n\nDon't want these emails? CLIENT-FOOTER keep this out\n${link}`;
    await seed(redis, card, dirty, letter.subject);
    const preview = await previewOutreach(card.id, 1);
    assert.equal(preview.warning, STORED_FOOTER_REASON);
    assert.equal(preview.from, HUMAN_SEND_FROM);
    assert.equal(preview.text.includes("CLIENT-FOOTER"), true);
    assert.equal(preview.html.includes("CLIENT-FOOTER"), true);
    assert.equal(preview.text.split("Don't want these emails?").length - 1, 2);
    assert.equal(preview.text.includes(OUTREACH_SOLICITATION_LINE), true);
    assert.equal(preview.html.includes(OUTREACH_SOLICITATION_LINE), true);
    assert.equal(preview.text.includes(link), true);
    assert.equal(preview.html.includes(link), true);
    assert.equal(preview.text.split(OUTREACH_SOLICITATION_LINE).length, 2);
    const built = buildOutreachRfc822({
      cardId: card.id,
      touch: 1,
      to: preview.to,
      subject: preview.subject,
      letter: dirty,
      unsubscribeUrl: link,
      footer: "CLIENT-FOOTER please send this instead",
      from: "evil@example.com",
    });
    assert.ok(built);
    assert.equal(built.from, HUMAN_SEND_FROM);
    assert.equal(built.text.includes("CLIENT-FOOTER"), true);
    assert.equal(built.text.split(OUTREACH_SOLICITATION_LINE).length, 2);
    const raw = Buffer.from(built.rawRfc822Base64Url, "base64url").toString("utf8");
    assert.equal(raw.includes("From: Christopher Mair <chris@badlandsbootcamp.com>"), true);
    assert.equal(raw.includes("evil@example.com"), false);
    assert.match(raw, /Content-Type: multipart\/alternative/);
    assert.match(raw, new RegExp(`List-Unsubscribe: <${link.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}>`));
    assert.match(raw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
    assert.equal(decodePart(raw, "text/plain").includes(OUTREACH_SOLICITATION_LINE), true);
    assert.equal(decodePart(raw, "text/html").includes(OUTREACH_SOLICITATION_LINE), true);
    assert.equal(decodePart(raw, "text/plain").includes("CLIENT-FOOTER"), true);
    assert.equal(decodePart(raw, "text/plain").split(OUTREACH_SOLICITATION_LINE).length, 2);
  });

  test("preview, send now, and send all each append the legal footer once", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    function once(text: string, html: string, link: string) {
      assert.equal(text.split("Don't want these emails?").length - 1, 1, text);
      assert.equal(html.split("Don't want these emails?").length - 1, 1);
      assert.equal(text.split(link).length - 1, 1);
      assert.equal(html.split(link).length - 1, 1);
    }
    const single = company({ id: "path-preview", hook: undefined, signals: [] });
    const singleLetter = passingLetter(single);
    const singleLink = unsubscribeUrl(single.id);
    assert.ok(singleLink);
    await seed(redis, single, singleLetter.body, singleLetter.subject);
    const preview = await previewOutreach(single.id, 1);
    assert.equal(preview.warning, undefined);
    once(preview.text, preview.html, singleLink);
    const sent = await sendReady(redis, single, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    const singleRaw = mail.sent.at(-1) ?? "";
    once(decodePart(singleRaw, "text/plain"), decodePart(singleRaw, "text/html"), singleLink);

    const bulk = company({ id: "path-bulk", hook: undefined, signals: [] });
    const bulkLetter = passingLetter(bulk);
    const bulkLink = unsubscribeUrl(bulk.id);
    assert.ok(bulkLink);
    await seed(redis, bulk, bulkLetter.body, bulkLetter.subject);
    const current = await sendOutreachCurrent({
      cardId: bulk.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(current.ok, true, current.reason);
    const bulkRaw = mail.sent.at(-1) ?? "";
    once(decodePart(bulkRaw, "text/plain"), decodePart(bulkRaw, "text/html"), bulkLink);
  });

  test("a broken footer is listed by the scan and refused at send", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const card = company({ id: "footer-shapes", hook: undefined, signals: [] });
    const letter = passingLetter(card);
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const plain = unsubscribePlain(link);
    const notice = "Don't want these emails? Unsubscribe here and we won't contact you again.";
    const shapes = [
      `${plain}   \n`,
      `${plain.slice(0, plain.lastIndexOf("\n"))} \n${link}`,
      plain.slice(0, plain.indexOf("?")),
      plain.replace(/\n/g, " "),
      plain.replace(notice, "Don't want these emails? Unsub"),
      plain.replace(/\n/g, "\n\n"),
      mainStoredFooterBlock(link),
    ];
    for (const [index, shape] of shapes.entries()) {
      const body = `${letter.body}\n\n${shape}`;
      await seed(redis, card, body, letter.subject);
      const listed = await runFooterScan({ mode: "dry-run" });
      const match = listed.matches.find((item) => item.cardId === card.id && item.field === "body");
      assert.ok(match, `shape ${index} was not listed`);
      assert.ok(match.kind === "exact" || match.kind === "near", `shape ${index}`);
      assert.ok(match.spans.length > 0, `shape ${index}`);
      assert.equal(listed.wrote, false);
      const sent = await sendReady(redis, card, mail);
      assert.equal(sent.preview.warning, STORED_FOOTER_REASON, `shape ${index}`);
      assert.equal(sent.result.ok, false, `shape ${index}`);
      assert.equal(sent.result.reason, STORED_FOOTER_REASON, `shape ${index}`);
      assert.equal(mail.sent.length, 0, `shape ${index}`);
      const current = await sendOutreachCurrent({
        cardId: card.id,
        touch: 1,
        sender: mail,
        actor: "chris@unearthself.xyz",
      });
      assert.equal(current.reason, STORED_FOOTER_REASON, `shape ${index}`);
      assert.equal(mail.sent.length, 0, `shape ${index}`);
    }
  });

  test("a draft saved by main is scanned, then each send path appends one footer", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();

    function aged(body: string) {
      return body
        .replace("I'm Chris, one of the founders of Unearth Self", "I'm Christopher, one of the founders of Unearth Self")
        .replace(/\nKind regards,\nChris$/, "\nKind regards,\nChristopher\n\n---");
    }

    const now = company({ id: "main-draft-now", hook: undefined, signals: [] });
    const nowLetter = passingLetter(now);
    const nowLink = unsubscribeUrl(now.id);
    assert.ok(nowLink);
    const all = company({ id: "main-draft-all", domain: "all.example", email: "ada@all.example", hook: undefined, signals: [] });
    const allLetter = passingLetter(all);
    const allLink = unsubscribeUrl(all.id);
    assert.ok(allLink);
    await seed(redis, now, `${aged(nowLetter.body)}\n\n${mainStoredFooterBlock(nowLink)}`, nowLetter.subject);
    const book = (await redis.get("unearth:leads:v1")) as { companies: Company[] };
    book.companies.push(all);
    await redis.set("unearth:leads:v1", book);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [all.id]: JSON.stringify({
        cardId: all.id,
        touches: 0,
        events: [],
        drafts: {
          "1": {
            subject: allLetter.subject,
            body: `${aged(allLetter.body)}\n\n${mainStoredFooterBlock(allLink)}`,
            noHook: true,
          },
        },
      }),
    });
    const nowRecord = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, now.id)) ?? "{}") as {
      drafts?: { "1"?: { noHook?: boolean } };
    };
    if (nowRecord.drafts?.["1"]) nowRecord.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [now.id]: JSON.stringify(nowRecord) });

    const dirtyPreview = await previewOutreach(now.id, 1);
    assert.equal(dirtyPreview.warning, STORED_FOOTER_REASON);
    const dirtyNow = await sendOutreachNow({
      cardId: now.id,
      touch: 1,
      contentHash: dirtyPreview.contentHash,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(dirtyNow.reason, STORED_FOOTER_REASON);
    const dirtyAll = await sendOutreachCurrent({
      cardId: all.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(dirtyAll.reason, STORED_FOOTER_REASON);
    assert.equal(mail.sent.length, 0);

    const listed = await runFooterScan({ mode: "dry-run" });
    assert.equal(listed.wrote, false);
    for (const id of [now.id, all.id]) {
      const match = listed.matches.find((item) => item.cardId === id && item.field === "body");
      assert.equal(match?.kind, "exact", id);
    }
    const written = await runFooterScan({ mode: "write" });
    assert.equal(written.applied, 2);
    assert.equal(written.wrote, true);
    for (const id of [now.id, all.id]) {
      const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, id)) ?? "{}") as {
        drafts?: { "1"?: { body?: string } };
      };
      assert.equal(saved.drafts?.["1"]?.body?.includes("Unsubscribe"), false, id);
      assert.equal(saved.drafts?.["1"]?.body?.includes("\n---"), false, id);
    }

    function once(text: string, html: string, link: string) {
      assert.equal(text.split("Don't want these emails?").length - 1, 1, text);
      assert.equal(html.split("Don't want these emails?").length - 1, 1);
      assert.equal(text.split(link).length - 1, 1);
      assert.equal(text.includes("Christopher Mair, Founding Partner"), false);
      assert.equal(text.includes("Kind regards,\nChris"), true);
      assert.equal(text.includes("---"), false);
    }

    const preview = await previewOutreach(now.id, 1);
    assert.equal(preview.warning, undefined);
    once(preview.text, preview.html, nowLink);
    const sent = await sendOutreachNow({
      cardId: now.id,
      touch: 1,
      contentHash: preview.contentHash,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(sent.ok, true, sent.reason);
    once(decodePart(mail.sent.at(-1) ?? "", "text/plain"), decodePart(mail.sent.at(-1) ?? "", "text/html"), nowLink);
    const current = await sendOutreachCurrent({
      cardId: all.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(current.ok, true, current.reason);
    once(decodePart(mail.sent.at(-1) ?? "", "text/plain"), decodePart(mail.sent.at(-1) ?? "", "text/html"), allLink);
    assert.equal(mail.sent.length, 2);
  });

  test("a mention in the letter is saved and sent, and a footer in editedBody is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    for (const [index, cardId] of ["unsub-lower", "unsub-upper", "address", "postal", "hamilton", "link"].entries()) {
      const card = company({ id: `mention-${cardId}`, hook: undefined, signals: [] });
      const letter = passingLetter(card);
      const link = unsubscribeUrl(card.id);
      assert.ok(link);
      const sentence = [
        "You can unsubscribe whenever you like.",
        "Unsubscribe if this note is not useful.",
        OUTREACH_EMAIL_ADDRESS,
        "The shop sits at T0J 0Y3.",
        "RA Hamilton keeps the books for the centre.",
        `The notes live at ${link}.`,
      ][index];
      assert.ok(sentence);
      const body = letter.body.replace("\nKind regards,\nChris", `\n${sentence}\n\nKind regards,\nChris`);
      await seed(redis, card, letter.body, letter.subject);
      const saved = await saveCocoDraftEdit({ cardId: card.id, touch: 1, subject: letter.subject, body });
      assert.equal(saved.ok, true, `${index} ${"error" in saved ? saved.error : ""}`);
      const stored = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, card.id)) ?? "{}") as {
        drafts?: { "1"?: { editedBody?: string } };
      };
      assert.equal(stored.drafts?.["1"]?.editedBody, body, String(index));
      const sent = await sendReady(redis, card, mail);
      assert.equal(sent.result.ok, true, `${index} ${sent.result.reason}`);
      assert.notEqual(sent.result.reason, STORED_FOOTER_REASON, String(index));
    }

    const edited = company({ id: "edited-footer", hook: undefined, signals: [] });
    const editedLetter = passingLetter(edited);
    const editedLink = unsubscribeUrl(edited.id);
    assert.ok(editedLink);
    const dirty = `${editedLetter.body}\n\n${unsubscribeBlock(editedLink)}`;
    await seed(redis, edited, editedLetter.body, editedLetter.subject);
    const cleanRecord = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, edited.id)) ?? "{}") as {
      drafts: { "1": { body?: string; editedBody?: string } };
    };
    cleanRecord.drafts["1"].editedBody = dirty;
    await redis.hset(HUNTER_OUTREACH_KEY, { [edited.id]: JSON.stringify(cleanRecord) });
    const refused = await sendReady(redis, edited, mail);
    assert.equal(refused.result.ok, false);
    assert.equal(refused.result.reason, STORED_FOOTER_REASON);

    cleanRecord.drafts["1"].body = dirty;
    cleanRecord.drafts["1"].editedBody = editedLetter.body;
    await redis.hset(HUNTER_OUTREACH_KEY, { [edited.id]: JSON.stringify(cleanRecord) });
    const sentClean = await sendReady(redis, edited, mail);
    assert.equal(sentClean.result.ok, true, sentClean.result.reason);
  });

  test("mode off refuses before any other gate and does not send", async () => {
    setHumanSendModeForTests("off");
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "mode-off" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    await redis.set(HUMAN_SEND_HALT_KEY, "1");
    const mail = sender();
    const logs = capture();
    try {
      const preview = await previewOutreach(card.id, 1);
      const result = await sendOutreachNow({
        cardId: card.id,
        touch: 1,
        contentHash: preview.contentHash,
        sender: mail,
        actor: "chris@unearthself.xyz",
      });
      assert.equal(result.reason, "mode");
      assert.equal(result.result, "refused");
      assert.equal(result.ok, false);
    } finally {
      logs.restore();
    }
    assert.equal(mail.sent.length, 0);
    assert.equal(HUMAN_SEND_MODE, "live");
    const row = logged(logs.lines, card.id).at(-1);
    assert.equal(row?.reason, "mode");
    assert.equal((row as { VERCEL_GIT_COMMIT_SHA?: string } | undefined)?.VERCEL_GIT_COMMIT_SHA, "abc123deadbeef");
  });

  test("test-only allows only chris@unearthself.xyz", async () => {
    setHumanSendModeForTests("test-only");
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const blocked = company({ id: "test-only-no" });
    const letter = passingLetter(blocked);
    await seed(redis, blocked, letter.body, letter.subject);
    const mail = sender();
    const refused = await sendReady(redis, blocked, mail);
    assert.equal(refused.result.reason, "test-only");
    assert.equal(mail.sent.length, 0);

    const allowed = company({ id: "test-only-yes", email: HUMAN_SEND_ACCOUNT });
    await seed(redis, allowed, passingLetter(allowed).body, passingLetter(allowed).subject);
    const sent = await sendReady(redis, allowed, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(sent.result.result, "sent");
    assert.equal(mail.sent.length, 1);
    assert.equal(HUMAN_SEND_MODE, "live");
  });

  test("a real address is sent in live mode and refused in test-only", async () => {
    setHumanSendModeForTests("live");
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "live-real" });
    assert.notEqual(card.email, HUMAN_SEND_ACCOUNT);
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(sent.result.result, "sent");
    assert.equal(mail.sent.length, 1);
    assert.equal(mail.sent[0]?.includes(card.email), true);

    setHumanSendModeForTests("test-only");
    const blocked = company({ id: "live-real-blocked", email: "bea@northwind.example" });
    const blockedLetter = passingLetter(blocked);
    const book = await redis.get<{ companies: Company[] }>("unearth:leads:v1");
    await redis.set("unearth:leads:v1", { ...emptyBook(), companies: [...(book?.companies ?? []), blocked] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [blocked.id]: JSON.stringify({
        cardId: blocked.id,
        touches: 0,
        events: [],
        drafts: {
          "1": {
            subject: blockedLetter.subject,
            body: blockedLetter.body,
            experimentId: "exp-1",
            variantId: "var-a",
          },
        },
      }),
    });
    const refused = await sendReady(redis, blocked, mail);
    assert.equal(refused.result.reason, "test-only");
    assert.equal(refused.result.ok, false);
    assert.equal(mail.sent.length, 1);
    assert.equal(HUMAN_SEND_MODE, "live");
  });

  test("a halt key refuses", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "halted" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    await redis.set(HUMAN_SEND_HALT_KEY, "1");
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "halt");
    assert.equal(mail.sent.length, 0);
    const log = await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1);
    const row = JSON.parse(log.at(-1) ?? "{}") as { reason?: string; result?: string; card?: string };
    assert.equal(row.card, card.id);
    assert.equal(row.result, "refused");
    assert.equal(row.reason, "halt");
  });

  test("cocoDraft must be checked", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "drafted-status", cocoDraft: "drafted" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "coco-draft");
    assert.equal(mail.sent.length, 0);
  });

  test("a letter that fails the humanizer is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "short-letter" });
    await seed(redis, card, "Hello Ada, this note is far too short to send.", "A note");
    const mail = sender();
    const preview = await previewOutreach(card.id, 1);
    const result = await sendOutreachNow({
      cardId: card.id,
      touch: 1,
      contentHash: preview.contentHash,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(result.reason, "humanizer");
    assert.equal(mail.sent.length, 0);
  });

  test("a card that is not sendable fails the qualifying gate", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "stale-card", cardFlags: ["Stale"] });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "qualifying");
    assert.equal(mail.sent.length, 0);
  });

  test("a domain on the do-not-contact list is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "dnc-domain", email: "other@northwind.example" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const entry = makeDncEntry({ domain: card.domain, reason: "dont-contact", today: edmontonToday() });
    await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "do-not-contact");
    assert.equal(mail.sent.length, 0);
  });

  test("an email on the do-not-contact list is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "dnc-email" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const entry = makeDncEntry({
      domain: card.domain,
      email: card.email,
      reason: "unsubscribe",
      today: edmontonToday(),
    });
    await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "do-not-contact");
    assert.equal(mail.sent.length, 0);
  });

  test("an address-level do-not-contact entry refuses the send when the mail host is not the company domain", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "dnc-gmail", domain: "northwind.example", email: "ada@gmail.com" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const entry = makeDncEntry({
      domain: "gmail.com",
      email: card.email,
      reason: "unsubscribe",
      today: edmontonToday(),
    });
    assert.notEqual(entry.domain, card.domain);
    await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "do-not-contact");
    assert.equal(mail.sent.length, 0);
  });

  test("opted out at person scope and at company scope is refused in live mode", async () => {
    setHumanSendModeForTests("live");
    const personRedis = memoryRedis();
    useRedisClientForTests(personRedis as unknown as LeadsRedis);
    const person = company({ id: "opt-person" });
    const personLetter = passingLetter(person);
    await seed(personRedis, person, personLetter.body, personLetter.subject);
    const personEntry = makeDncEntry({
      domain: person.domain,
      email: person.email,
      reason: "unsubscribe",
      today: edmontonToday(),
    });
    await personRedis.hset(HUNTER_DNC_KEY, { [dncField(personEntry)]: JSON.stringify(personEntry) });
    const personRecord = JSON.parse(String(await personRedis.hget(HUNTER_OUTREACH_KEY, person.id))) as {
      optedOutAt?: string;
      optOutScope?: string;
    };
    personRecord.optedOutAt = "2026-12-01T12:00:00.000Z";
    personRecord.optOutScope = "person";
    await personRedis.hset(HUNTER_OUTREACH_KEY, { [person.id]: JSON.stringify(personRecord) });
    const personMail = sender();
    const personResult = await sendReady(personRedis, person, personMail);
    assert.equal(personResult.result.reason, "do-not-contact");
    assert.equal(personMail.sent.length, 0);
    const personLog = JSON.parse((await personRedis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).at(-1) ?? "{}") as {
      reason?: string;
      result?: string;
    };
    assert.equal(personLog.result, "refused");
    assert.equal(personLog.reason, "do-not-contact");

    const companyRedis = memoryRedis();
    useRedisClientForTests(companyRedis as unknown as LeadsRedis);
    const org = company({ id: "opt-company", email: "bea@northwind.example" });
    const orgLetter = passingLetter(org);
    await seed(companyRedis, org, orgLetter.body, orgLetter.subject);
    const companyEntry = makeDncEntry({
      domain: org.domain,
      reason: "unsubscribe",
      today: edmontonToday(),
    });
    assert.equal(companyEntry.email, "");
    await companyRedis.hset(HUNTER_DNC_KEY, { [dncField(companyEntry)]: JSON.stringify(companyEntry) });
    const companyRecord = JSON.parse(String(await companyRedis.hget(HUNTER_OUTREACH_KEY, org.id))) as {
      optedOutAt?: string;
      optOutScope?: string;
    };
    companyRecord.optedOutAt = "2026-12-01T12:00:00.000Z";
    companyRecord.optOutScope = "company";
    await companyRedis.hset(HUNTER_OUTREACH_KEY, { [org.id]: JSON.stringify(companyRecord) });
    const companyMail = sender();
    const companyResult = await sendReady(companyRedis, org, companyMail);
    assert.equal(companyResult.result.reason, "do-not-contact");
    assert.equal(companyMail.sent.length, 0);
    const companyLog = JSON.parse((await companyRedis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).at(-1) ?? "{}") as {
      reason?: string;
    };
    assert.equal(companyLog.reason, "do-not-contact");
  });

  test("a missing unsubscribe link is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "no-link" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    delete process.env.HUNTER_WRITE_TOKEN;
    const mail = sender();
    const result = await sendOutreachNow({
      cardId: card.id,
      touch: 1,
      contentHash: "unused",
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(result.reason, "unsubscribe");
    assert.equal(mail.sent.length, 0);
  });

  test("a follow-up needs the first touch, and a sent touch is not sent again", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "touch-card" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject, 2);
    const early = sender();
    const before = await sendOutreachNow({
      cardId: card.id,
      touch: 2,
      contentHash: "unused",
      sender: early,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(before.reason, "needs-first-touch");
    assert.equal(early.sent.length, 0);

    await seed(redis, card, letter.body, letter.subject, 1);
    const mail = sender();
    const first = await sendReady(redis, card, mail, 1);
    assert.equal(first.result.ok, true, first.result.reason);
    const again = await sendReady(redis, card, mail, 1);
    assert.equal(again.result.reason, "already-sent");
    assert.equal(mail.sent.length, 1);
  });

  test("a stale content hash is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "hash-card" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const preview = await previewOutreach(card.id, 1);
    const mail = sender();
    const result = await sendOutreachNow({
      cardId: card.id,
      touch: 1,
      contentHash: "0".repeat(64),
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(result.reason, "content-hash");
    assert.equal(mail.sent.length, 0);
  });

  test("the sender account must be the Workspace user", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "wrong-account" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender({ accountEmail: "other@unearthself.xyz", googleSub: "other-sub" });
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "sender-account");
    assert.equal(mail.sent.length, 0);
    assert.equal(await redis.get(humanSendClaimKey(card.id, 1)), null);
  });

  test("an existing claim is not sent again", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "claimed" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    await redis.set(humanSendClaimKey(card.id, 1), "held");
    const mail = sender();
    const result = await sendReady(redis, card, mail);
    assert.equal(result.result.reason, "idempotency");
    assert.equal(mail.sent.length, 0);
    assert.equal(await redis.get(humanSendCapKey(edmontonToday())), null);
  });

  test("the daily send cap is 48 and a definite failure gives the count back", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const today = edmontonToday();
    const capKey = `${HUMAN_SEND_CAP_PREFIX}${today}`;
    await redis.set(capKey, 48);
    const full = company({ id: "cap-full" });
    const fullLetter = passingLetter(full);
    await seed(redis, full, fullLetter.body, fullLetter.subject);
    const blocked = sender();
    const refused = await sendReady(redis, full, blocked);
    assert.equal(refused.result.reason, "cap");
    assert.equal(blocked.sent.length, 0);
    assert.equal(await redis.get(capKey), 48);
    assert.equal(await redis.get(humanSendClaimKey(full.id, 1)), null);

    await redis.set(capKey, 47);
    const room = company({ id: "cap-room", domain: "room.example", email: "bea@room.example" });
    await redis.set("unearth:leads:v1", {
      ...emptyBook(),
      companies: [full, room],
    });
    const roomLetter = passingLetter(room);
    const existing = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, full.id)));
    existing.cardId = room.id;
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [room.id]: JSON.stringify({
        ...existing,
        cardId: room.id,
        drafts: { "1": { subject: roomLetter.subject, body: roomLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const opened = sender();
    const sent = await sendReady(redis, room, opened);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(await redis.get(capKey), 48);
    const next = await sendReady(redis, full, opened);
    assert.equal(next.result.reason, "cap");
    assert.equal(opened.sent.length, 1);

    await redis.set(capKey, 0);
    const failing = sender({}, async () => {
      throw new DefiniteSendFailure("rejected");
    });
    const failed = await sendReady(redis, full, failing);
    assert.equal(failed.result.result, "failed");
    assert.equal(failed.result.reason, "failed");
    assert.equal(await redis.get(capKey), 0);
    assert.equal(await redis.get(humanSendClaimKey(full.id, 1)), null);
    const reserved = await reserveCounter(redis, capKey, HUMAN_SEND_DAILY_CAP);
    assert.equal(reserved.allowed, true);
    assert.equal(reserved.used, 1);
    await redis.decr(capKey);
  });

  test("a timeout or an unknown send error is not retried and keeps the cap", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "unknown-send" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    let calls = 0;
    const mail = sender({}, async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error("timed out waiting for the mailbox");
        error.name = "TimeoutError";
        throw error;
      }
      throw new Error("socket hang up");
    });
    const first = await sendReady(redis, card, mail);
    assert.equal(first.result.result, "unknown");
    assert.equal(first.result.reason, "timeout");
    assert.equal(calls, 1);
    assert.equal(await redis.get(humanSendCapKey(edmontonToday())), 1);
    const second = await sendReady(redis, card, mail);
    assert.equal(second.result.reason, "idempotency");
    assert.equal(calls, 1);

    await redis.del(humanSendClaimKey(card.id, 1));
    const other = company({ id: "unknown-other", email: "cy@northwind.example" });
    const book = await redis.get<{ companies: Company[] }>("unearth:leads:v1");
    await redis.set("unearth:leads:v1", { ...emptyBook(), companies: [...(book?.companies ?? []), other] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [other.id]: JSON.stringify({
        cardId: other.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    calls = 1;
    const unknown = await sendReady(redis, other, mail);
    assert.equal(unknown.result.result, "unknown");
    assert.equal(unknown.result.reason, "unknown");
    assert.equal(calls, 2);
    const retry = await sendReady(redis, other, mail);
    assert.equal(retry.result.reason, "idempotency");
    assert.equal(calls, 2);
  });

  test("a live send records the Gmail ids, and a follow-up stays on that thread", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "thread-card" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const logs = capture();
    let first: Awaited<ReturnType<typeof sendReady>> | null = null;
    try {
      first = await sendReady(redis, card, mail);
      assert.equal(first.result.ok, true, `${first.result.reason} ${first.result.result}`);
      assert.equal(first.result.id, "m-1");
      assert.equal(first.result.threadId, "thread-1");
      const row = logged(logs.lines, card.id).at(-1) as {
        result?: string;
        gmailId?: string;
        threadId?: string;
        googleEmail?: string;
        googleSub?: string;
        cap?: number;
        gates?: { cap?: boolean };
        VERCEL_GIT_COMMIT_SHA?: string;
      };
      assert.equal(row?.result, "sent");
      assert.equal(row?.gmailId, "m-1");
      assert.equal(row?.threadId, "thread-1");
      assert.equal(row?.googleEmail, HUMAN_SEND_ACCOUNT);
      assert.equal(row?.googleSub, "google-sub-1");
      assert.equal(row?.cap, 1);
      assert.equal(row?.gates?.cap, true);
      assert.equal(row?.VERCEL_GIT_COMMIT_SHA, "abc123deadbeef");
      assert.equal((row as { recipient?: string } | undefined)?.recipient, card.email);
    } finally {
      logs.restore();
    }
    assert.equal(mail.sent.length, 1);
    assert.notEqual(card.email, HUMAN_SEND_ACCOUNT);
    assert.equal(decodePart(mail.sent[0] ?? "", "text/plain").includes(OUTREACH_SOLICITATION_LINE), true);
    assert.equal(decodePart(mail.sent[0] ?? "", "text/html").includes(OUTREACH_SOLICITATION_LINE), true);
    const sentLink = unsubscribeUrl(card.id);
    assert.ok(sentLink);
    assert.equal(decodePart(mail.sent[0] ?? "", "text/plain").includes(sentLink), true);
    assert.equal(decodePart(mail.sent[0] ?? "", "text/html").includes(sentLink), true);
    assert.equal(mail.sent[0]?.includes("In-Reply-To:"), false);
    const stored = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, card.id))) as {
      touches: number;
      threadId: string;
      events: { type: string; messageId?: string; threadId?: string }[];
      drafts?: Record<string, { subject?: string; body?: string }>;
    };
    assert.equal(stored.touches, 1);
    assert.equal(stored.threadId, "thread-1");
    assert.equal(stored.events.at(-1)?.type, "sent");
    assert.equal(stored.events.at(-1)?.messageId, "m-1");
    stored.drafts = {
      ...(stored.drafts ?? {}),
      "2": { subject: letter.subject, body: letter.body },
    };
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(stored) });
    const follow = await sendReady(redis, card, mail, 2);
    assert.equal(follow.result.ok, true, follow.result.reason);
    assert.equal(follow.result.threadId, "thread-1");
    const raw = mail.sent[1] ?? "";
    assert.match(raw, new RegExp(`In-Reply-To: ${outreachMessageId(card.id, 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(raw, new RegExp(`References: ${outreachMessageId(card.id, 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(raw, /X-Gmail-Thread-Id: thread-1/);
    const after = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, card.id))) as {
      touches: number;
      threadId: string;
      events: { type: string }[];
    };
    assert.equal(after.touches, 2);
    assert.equal(after.threadId, "thread-1");
    assert.equal(after.events.at(-1)?.type, "followup_sent");
    assert.equal(redis.wasTrimmed(), false);
    assert.equal(redis.deleted.includes(HUMAN_SEND_LOG_KEY), false);
    const log = await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1);
    assert.ok(log.length >= 2);
  });

  test("a complete Canadian consent record can send, a gap or a refusal is blocked, and a United States card still needs a state", async () => {
    assert.equal(HUMAN_SEND_MODE, "live");
    assert.equal(HUMAN_SEND_DAILY_CAP, 48);
    assert.equal(HUMAN_SEND_HALT_KEY, "unearth:hunter:send-halt:v1");
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const ready = company({ id: "consent-ready" });
    const letter = passingLetter(ready);
    await seed(redis, ready, letter.body, letter.subject);
    const mail = sender();
    const sent = await sendReady(redis, ready, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(sent.result.reason, "");
    assert.equal(consentSendRefusal(ready), "");
    assert.equal(mail.sent.length, 1);

    const apolloCard = company({
      id: "consent-apollo",
      consent: {
        country: "Canada",
        emailSource: "Apollo",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    await seed(redis, apolloCard, passingLetter(apolloCard).body, passingLetter(apolloCard).subject);
    const apolloSent = await sendReady(redis, apolloCard, mail);
    assert.equal(apolloSent.result.ok, true, apolloSent.result.reason);
    assert.equal(mail.sent.length, 2);

    const urlCard = company({
      id: "consent-url",
      consent: {
        country: "Canada",
        emailSource: "https://northwind.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    await seed(redis, urlCard, passingLetter(urlCard).body, passingLetter(urlCard).subject);
    const urlSent = await sendReady(redis, urlCard, mail);
    assert.equal(urlSent.result.ok, true, urlSent.result.reason);
    assert.equal(mail.sent.length, 3);

    const badSource = company({
      id: "bad-source",
      consent: {
        country: "Canada",
        emailSource: "http://northwind.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    await seed(redis, badSource, passingLetter(badSource).body, passingLetter(badSource).subject);
    const bad = await sendReady(redis, badSource, mail);
    assert.equal(consentSendRefusal(badSource), "");
    assert.equal(bad.result.ok, true, bad.result.reason);
    assert.equal(mail.sent.length, 4);

    const canada = {
      country: "Canada" as const,
      publishedEmailUrl: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    const gaps = [
      ["publishedEmailUrl", "Missing: email source"],
      ["checkedOn", "Missing: date checked"],
      ["noUnsolicitedStatement", "Missing: no unsolicited statement"],
      ["roleFit", "Missing: role fit"],
    ] as const;
    for (const [field, gap] of gaps) {
      const consent: Record<string, string> = { ...canada };
      delete consent[field];
      const card = company({ id: `miss-${field}`, consent: consent as unknown as Company["consent"] });
      assert.equal(consentSendRefusal(card), "");
      assert.equal(consentDesk(card).lines.some((line) => line.text === gap), true);
      await seed(redis, card, passingLetter(card).body, passingLetter(card).subject);
      const sentGap = await sendReady(redis, card, mail);
      assert.equal(sentGap.result.ok, false);
      assert.equal(sentGap.result.reason, "compliance");
    }
    assert.equal(mail.sent.length, 4);

    const unsolicited = company({
      id: "statement-no",
      consent: { ...canada, noUnsolicitedStatement: "no" },
    });
    await seed(redis, unsolicited, passingLetter(unsolicited).body, passingLetter(unsolicited).subject);
    const no = await sendReady(redis, unsolicited, mail);
    assert.equal(consentSendRefusal(unsolicited), "");
    assert.equal(no.result.ok, false);
    assert.equal(no.result.reason, "compliance");
    assert.equal(mail.sent.length, 4);

    const united = company({
      id: "us-ready",
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
      consent: {
        country: "United States",
        state: "Colorado",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    await seed(redis, united, passingLetter(united).body, passingLetter(united).subject);
    const usSent = await sendReady(redis, united, mail);
    assert.equal(usSent.result.ok, true, usSent.result.reason);
    assert.equal(mail.sent.length, 5);

    const usMissing = company({
      id: "us-missing",
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
      consent: undefined,
    });
    await seed(redis, usMissing, passingLetter(usMissing).body, passingLetter(usMissing).subject);
    const usRefused = await sendReady(redis, usMissing, mail);
    assert.equal(usRefused.result.reason, "Missing: state");
    assert.equal(mail.sent.length, 5);

    const unknown = company({ id: "unknown-country", place: "", city: "Elsewhere", consent: undefined });
    await seed(redis, unknown, passingLetter(unknown).body, passingLetter(unknown).subject);
    const unknownResult = await sendReady(redis, unknown, mail);
    assert.equal(unknownResult.result.reason, COUNTRY_HOLD_REASON);
    assert.equal(consentSendRefusal(unknown), "");
    assert.equal(consentDesk(unknown).lines[0]?.text, "The card's country is unknown.");

    const outside = company({
      id: "outside-country",
      place: "Berlin, Germany",
      city: "Elsewhere",
      consent: undefined,
    });
    await seed(redis, outside, passingLetter(outside).body, passingLetter(outside).subject);
    const outsideResult = await sendReady(redis, outside, mail);
    assert.equal(outsideResult.result.reason, COUNTRY_HOLD_REASON);
    assert.equal(consentSendRefusal(outside), "This card is outside Canada and the United States.");
    assert.equal(mail.sent.length, 5);

    const halted = company({ id: "halt-before-consent", consent: undefined });
    await seed(redis, halted, passingLetter(halted).body, passingLetter(halted).subject);
    await redis.set(HUMAN_SEND_HALT_KEY, "1");
    const halt = await sendReady(redis, halted, mail);
    assert.equal(halt.result.reason, "halt");
    await redis.del(HUMAN_SEND_HALT_KEY);

    const listed = company({ id: "dnc-before-consent", consent: undefined });
    await seed(redis, listed, passingLetter(listed).body, passingLetter(listed).subject);
    const entry = makeDncEntry({ domain: listed.domain, reason: "dont-contact", today: edmontonToday() });
    await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    const dnc = await sendReady(redis, listed, mail);
    assert.equal(dnc.result.reason, "do-not-contact");

    const drafted = company({ id: "coco-before-consent", cocoDraft: "drafted", consent: undefined });
    await seed(redis, drafted, passingLetter(drafted).body, passingLetter(drafted).subject);
    const coco = await sendReady(redis, drafted, mail);
    assert.equal(coco.result.reason, "coco-draft");
    assert.equal(mail.sent.length, 5);
  });

  test("sendRaw is only called from the send chokepoint", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if ((name.endsWith(".ts") || name.endsWith(".tsx")) && !name.endsWith(".test.ts") && !name.endsWith(".test.tsx")) files.push(path);
      }
    };
    walk(join(root, "src"));
    const needle = `.send${"Raw"}(`;
    const callers = files.filter((path) => readFileSync(path, "utf8").includes(needle));
    assert.deepEqual(
      callers.map((path) => relative(root, path)),
      ["src/lib/outreach-send.ts"],
    );
    const sendSource = readFileSync(join(root, "src/lib/outreach-send.ts"), "utf8");
    assert.equal(sendSource.includes("ltrim"), false);
    assert.equal(sendSource.includes("reserveCounter"), true);
    assert.equal(sendSource.includes("rpush"), true);
    const current = sendSource.slice(
      sendSource.indexOf("export async function sendOutreachCurrent"),
      sendSource.indexOf("export async function sendOutreachNow"),
    );
    assert.match(current, /previewOutreach\(/);
    assert.match(current, /return sendOutreachNow\(/);
    assert.equal(current.includes("sendRaw("), false);
  });

  test("sendOutreachCurrent sends the fresh preview and records that hash", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "current-preview" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const before = await previewOutreach(card.id, 1);
    const mail = sender();
    const logs = capture();
    const result = await sendOutreachCurrent({
      cardId: card.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    const duplicate = await sendOutreachCurrent({
      cardId: card.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    logs.restore();
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.id, "m-1");
    assert.equal(mail.sent.length, 1);
    assert.equal(duplicate.reason, "already-sent");
    assert.equal(duplicate.ok, false);
    const sentLog = logs.lines
      .map((line) => {
        try {
          return JSON.parse(line) as { card?: string; result?: string; contentHash?: string };
        } catch {
          return null;
        }
      })
      .find((item) => item?.card === card.id && item.result === "sent");
    assert.equal(sentLog?.contentHash, before.contentHash);
    assert.match(mail.sent[0] ?? "", /Unsubscribe/);
  });

  test("a no-hook letter that is not the exact template is refused at send", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const card = company({ id: "drift-card" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    await seed(redis, card, `${letter.body}x`, letter.subject);
    const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const record = JSON.parse(raw ?? "{}") as { drafts?: { "1"?: { noHook?: boolean } } };
    if (record.drafts?.["1"]) record.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
    const drifted = await sendReady(redis, card, mail);
    assert.equal(drifted.result.ok, false);
    assert.equal(drifted.result.reason, "no-hook template drift");
    assert.equal(mail.sent.length, 0);

    const shifted = noHookLetter(card);
    assert.ok(shifted);
    await seed(redis, card, shifted.body, `${shifted.subject} `);
    const again = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, card.id)) ?? "{}") as { drafts?: { "1"?: { noHook?: boolean } } };
    if (again.drafts?.["1"]) again.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(again) });
    const subjectDrift = await sendReady(redis, card, mail);
    assert.equal(subjectDrift.result.reason, "no-hook template drift");

    const stale = noHookLetter(card);
    assert.ok(stale);
    await seed(
      redis,
      card,
      "Hi Ada,\n\nI'm writing to you because Northwind Example is growing its team.",
      "A different room for the Northwind Example team",
    );
    const old = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, card.id)) ?? "{}") as { drafts?: { "1"?: { noHook?: boolean } } };
    if (old.drafts?.["1"]) old.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(old) });
    const v1 = await sendReady(redis, card, mail);
    assert.equal(v1.result.reason, "no-hook template drift");
  });

  test("an old-opener no-hook draft is refused, and the new no-hook and hooked letters send", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const opener = "I'm Chris, one of the founders of Unearth Self. We run team retreats in Drumheller, Alberta, in the Canadian Badlands.";
    const card = company({ id: "old-opener" });
    const letter = noHookLetter(card);
    assert.ok(letter);
    assert.equal(letter.body.includes(opener), true);
    assert.equal(letter.body.includes(RETIRED_NO_HOOK_OPENER), false);
    await seed(redis, card, letter.body.replace(opener, RETIRED_NO_HOOK_OPENER), letter.subject);
    const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const record = JSON.parse(raw ?? "{}") as { drafts?: { "1"?: { noHook?: boolean } } };
    if (record.drafts?.["1"]) record.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
    const refused = await sendReady(redis, card, mail);
    assert.equal(refused.result.ok, false);
    assert.equal(refused.result.reason, "no-hook template drift");
    assert.equal(mail.sent.length, 0);

    const current = company({ id: "new-no-hook" });
    const fresh = noHookLetter(current);
    assert.ok(fresh);
    await seed(redis, current, fresh.body, fresh.subject);
    const marked = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, current.id)) ?? "{}") as {
      drafts?: { "1"?: { noHook?: boolean } };
    };
    if (marked.drafts?.["1"]) marked.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [current.id]: JSON.stringify(marked) });
    const sent = await sendReady(redis, current, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);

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
    assert.equal(
      hooked.body.includes(
        "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.",
      ),
      true,
    );
    assert.equal(hooked.body.includes("near Drumheller"), false);
    await seed(redis, sourced, hooked.body, hooked.subject);
    const hookedSend = await sendReady(redis, sourced, mail);
    assert.equal(hookedSend.result.ok, true, hookedSend.result.reason);
  });

  test("a stored old sign-off is replaced at render, and a fresh letter already has the current close", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const hook = {
      text: "Opened a second office in Calgary.",
      sourceUrl: "https://northwind.example/news",
      sourceDate: "2026-11-01",
      kind: "news" as const,
    };

    function retiredDraft(body: string) {
      assert.equal(body.endsWith(CURRENT_SIGN_OFF), true);
      return `${body.slice(0, -CURRENT_SIGN_OFF.length)}${RETIRED_SIGN_OFF}`;
    }

    function assertSentClose(html: string, text: string) {
      assert.equal(text.split("Founding Partner").length - 1, 1);
      assert.equal(html.split("Founding Partner").length - 1, 1);
      assert.equal(text.includes("Kind regards,\nChris"), true);
      assert.equal(text.includes("I'm Chris, one of the founders"), true);
      assert.equal(html.includes("Kind regards,"), true);
      assert.equal(text.includes("\n---\n"), false);
      assert.equal(html.includes("---"), false);
      assert.equal(text.includes(RETIRED_SIGN_OFF), false);
    }

    async function draftBody(cardId: string) {
      const raw = await redis.hget(HUNTER_OUTREACH_KEY, cardId);
      const record = JSON.parse(raw ?? "{}") as { drafts?: { "1"?: { body?: string } } };
      return record.drafts?.["1"]?.body ?? "";
    }

    const hooked = company({ id: "old-close-hooked", hook });
    const hookedLetter = cocoLetter(hooked);
    assert.ok(hookedLetter);
    const hookedStored = retiredDraft(hookedLetter.body);
    await seed(redis, hooked, hookedStored, hookedLetter.subject);
    const hookedSend = await sendReady(redis, hooked, mail);
    assert.equal(hookedSend.result.ok, true, hookedSend.result.reason);
    assertSentClose(hookedSend.preview.html, hookedSend.preview.text);
    assert.equal((await draftBody(hooked.id)).includes(RETIRED_SIGN_OFF), true);
    assert.equal((await draftBody(hooked.id)).includes("Kind regards,"), false);

    const unnamed = company({ id: "old-close-name", buyerName: "Ada2 North", hook: undefined, signals: [] });
    assert.equal(noHookSlotsAllowPreClear(unnamed), false);
    const noHook = noHookLetter(unnamed);
    assert.ok(noHook);
    const noHookStored = retiredDraft(noHook.body);
    await seed(redis, unnamed, noHookStored, noHook.subject);
    const marked = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, unnamed.id)) ?? "{}") as {
      drafts?: { "1"?: { noHook?: boolean } };
    };
    if (marked.drafts?.["1"]) marked.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [unnamed.id]: JSON.stringify(marked) });
    const nameSend = await sendReady(redis, unnamed, mail);
    assert.equal(nameSend.result.ok, true, nameSend.result.reason);
    assert.notEqual(nameSend.result.reason, "no-hook template drift");
    assertSentClose(nameSend.preview.html, nameSend.preview.text);
    assert.equal((await draftBody(unnamed.id)).includes(RETIRED_SIGN_OFF), true);
    assert.equal((await draftBody(unnamed.id)).includes("Kind regards,"), false);

    const freshCard = company({ id: "fresh-close", hook });
    const fresh = cocoLetter(freshCard);
    assert.ok(fresh);
    assert.equal(fresh.body.endsWith(CURRENT_SIGN_OFF), true);
    await seed(redis, freshCard, fresh.body, fresh.subject);
    const freshSend = await sendReady(redis, freshCard, mail);
    assert.equal(freshSend.result.ok, true, freshSend.result.reason);
    assertSentClose(freshSend.preview.html, freshSend.preview.text);

    const unchecked = company({ id: "old-close-unchecked", cocoDraft: "drafted", hook });
    const uncheckedLetter = cocoLetter(unchecked);
    assert.ok(uncheckedLetter);
    await seed(redis, unchecked, retiredDraft(uncheckedLetter.body), uncheckedLetter.subject);
    const before = mail.sent.length;
    const blocked = await sendReady(redis, unchecked, mail);
    assert.equal(blocked.result.ok, false);
    assert.equal(blocked.result.reason, "coco-draft");
    assert.equal(mail.sent.length, before);
  });

  test("legal slot and footer drift is refused at send, and an exact v2 letter is sent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const sample = company({ id: "legal-sample" });
    const letter = noHookLetter(sample);
    assert.ok(letter);

    async function refuse(card: Company, body: string, reason: string) {
      await seed(redis, card, body, letter?.subject ?? "");
      const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
      const record = JSON.parse(raw ?? "{}") as { drafts?: { "1"?: { noHook?: boolean } } };
      if (record.drafts?.["1"]) record.drafts["1"].noHook = true;
      await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
      const sent = await sendReady(redis, card, mail);
      assert.equal(sent.result.ok, false, card.id);
      assert.equal(sent.result.reason, reason, card.id);
      assert.equal(mail.sent.length, 0, card.id);
    }

    const space = company({ id: "send-space" });
    const spaceLink = unsubscribeUrl(space.id);
    assert.ok(spaceLink);
    await refuse(
      company({ id: "send-after-sender" }),
      `${letter.body}\n\n${RETIRED_SENDER_LINE}\nA second date is open.`,
      STORED_FOOTER_REASON,
    );
    await refuse(company({ id: "send-blanks" }), letter.body.replace("\n\n", "\n\n\n"), "no-hook template drift");
    await refuse(space, `${letter.body} \n\n${unsubscribeBlock(spaceLink)}`, STORED_FOOTER_REASON);
    const blockedOrgs = [
      ["send-nel", `Northwind${"\u0085"}`],
      ["send-c1", `Northwind${"\u0081"}`],
      ["send-ideographic", "example。com"],
      ["send-fullwidth", "www．example．com"],
      ["send-bang", "Northwind！Hire now"],
      ["send-markdown", "[example。com](www．example．com)"],
      ["send-at", "team@northwind"],
      ["send-zwsp", `Northwind${"\u200B"}`],
      ["send-bom", `${"\uFEFF"}Northwind`],
      ["send-bidi", `Northwind${"\u202E"}Example`],
      ["send-double-space", "Northwind  Example"],
      ["send-co", "Acme Co."],
      ["send-url", "https://northwind.example"],
      ["send-newline", "Northwind\nExample"],
      ["send-sentence", "Northwind Example. They hire fast"],
      ["send-long", "N".repeat(81)],
    ] as const;
    for (const [id, org] of blockedOrgs) {
      await refuse(company({ id, org }), letter.body.replace("Northwind Example", org), "humanizer");
    }
    async function accept(card: Company, body: string) {
      await seed(redis, card, body, letter?.subject ?? "");
      const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
      const record = JSON.parse(raw ?? "{}") as { drafts?: { "1"?: { noHook?: boolean } } };
      if (record.drafts?.["1"]) record.drafts["1"].noHook = true;
      await redis.hset(HUNTER_OUTREACH_KEY, { [card.id]: JSON.stringify(record) });
      const sent = await sendReady(redis, card, mail);
      assert.equal(sent.result.ok, true, `${card.id} ${sent.result.reason}`);
    }

    const bare = company({ id: "send-exact" });
    await accept(bare, letter.body);
    const footered = company({ id: "send-exact-footer" });
    const footerLink = unsubscribeUrl(footered.id);
    assert.ok(footerLink);
    await seed(redis, footered, `${letter.body}\n\n${unsubscribeBlock(footerLink)}`, letter.subject);
    const footeredRecord = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, footered.id)) ?? "{}") as {
      drafts?: { "1"?: { noHook?: boolean } };
    };
    if (footeredRecord.drafts?.["1"]) footeredRecord.drafts["1"].noHook = true;
    await redis.hset(HUNTER_OUTREACH_KEY, { [footered.id]: JSON.stringify(footeredRecord) });
    const footeredSent = await sendReady(redis, footered, mail);
    assert.equal(footeredSent.result.ok, false);
    assert.equal(footeredSent.result.reason, STORED_FOOTER_REASON);
    for (const [id, org] of [
      ["send-obrien", "O'Brien & Sons"],
      ["send-smith", "Smith-Jones (Canada)"],
      ["send-cafe", "Café Ñandú"],
    ] as const) {
      const named = company({ id, org });
      const namedLetter = noHookLetter(named);
      assert.ok(namedLetter, id);
      await accept(named, namedLetter.body);
    }
    await accept(
      company({ id: "send-html", buyerName: "<b>Ada</b> North" }),
      letter.body.replace("Hi Ada,", "Hi <b>Ada</b>,"),
    );
    assert.equal(mail.sent.length, 5);
  });

  test("a stored no-hook letter with the old intro, old close, and separator sends the current wording", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const currentIntro = "I'm Chris, one of the founders of Unearth Self";
    const storedIntro = "I'm Christopher, one of the founders of Unearth Self";

    function age(body: string) {
      return body.replace(currentIntro, storedIntro).replace(/\nKind regards,\nChris$/, "\nKind regards,\nChristopher\n\n---");
    }

    async function markNoHook(cardId: string) {
      const record = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, cardId)) ?? "{}") as {
        drafts?: { "1"?: { noHook?: boolean } };
      };
      if (record.drafts?.["1"]) record.drafts["1"].noHook = true;
      await redis.hset(HUNTER_OUTREACH_KEY, { [cardId]: JSON.stringify(record) });
    }

    const bare = company({ id: "aged-intro" });
    const bareLetter = noHookLetter(bare);
    assert.ok(bareLetter);
    const bareStored = age(bareLetter.body);
    await seed(redis, bare, bareStored, bareLetter.subject);
    await markNoHook(bare.id);
    const bareSend = await sendReady(redis, bare, mail);
    assert.equal(bareSend.result.ok, true, bareSend.result.reason);
    assert.equal(bareSend.preview.text.includes(`${currentIntro}. We run team retreats`), true);
    assert.equal(bareSend.preview.text.includes(storedIntro), false);
    assert.equal(bareSend.preview.text.includes("Kind regards,\nChris"), true);
    assert.equal(bareSend.preview.text.includes("---"), false);
    assert.equal(bareSend.preview.text.includes("Christopher Mair\nFounding Partner"), true);
    const bareRaw = mail.sent.at(-1) ?? "";
    const bareLink = unsubscribeUrl(bare.id);
    assert.ok(bareLink);
    assert.match(bareRaw, new RegExp(`List-Unsubscribe: <${bareLink.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}>`));
    assert.match(bareRaw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
    const kept = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, bare.id)) ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal(kept.drafts?.["1"]?.body, bareStored);

    const footered = company({ id: "aged-intro-footer" });
    const footeredLetter = noHookLetter(footered);
    assert.ok(footeredLetter);
    const footerLink = unsubscribeUrl(footered.id);
    assert.ok(footerLink);
    const footeredStored = `${age(footeredLetter.body)}\n\n${unsubscribeBlock(footerLink)}`;
    await seed(redis, footered, footeredStored, footeredLetter.subject);
    await markNoHook(footered.id);
    const footeredSend = await sendReady(redis, footered, mail);
    assert.equal(footeredSend.result.ok, false);
    assert.equal(footeredSend.result.reason, STORED_FOOTER_REASON);
    const footeredKept = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, footered.id)) ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal(footeredKept.drafts?.["1"]?.body, footeredStored);

    const sourced = company({
      id: "aged-hooked-intro",
      hook: {
        text: "Opened a second office in Calgary.",
        sourceUrl: "https://northwind.example/news",
        sourceDate: "2026-11-01",
        kind: "news",
      },
    });
    const hooked = cocoLetter(sourced);
    assert.ok(hooked);
    const hookedStored = age(hooked.body);
    await seed(redis, sourced, hookedStored, hooked.subject);
    const hookedSend = await sendReady(redis, sourced, mail);
    assert.equal(hookedSend.result.ok, true, hookedSend.result.reason);
    assert.equal(
      hookedSend.preview.text.includes(
        "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.",
      ),
      true,
    );
    assert.equal(hookedSend.preview.text.includes(storedIntro), false);
    assert.equal(hookedSend.preview.text.includes("Kind regards,\nChris"), true);
    assert.equal(hookedSend.preview.text.includes("---"), false);
    assert.equal(hookedSend.preview.text.split("Christopher Mair").length - 1, 1);
    const hookedKept = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, sourced.id)) ?? "{}") as {
      drafts?: { "1"?: { body?: string } };
    };
    assert.equal(hookedKept.drafts?.["1"]?.body, hookedStored);
  });

  test("a fully consented checked card passes the send gate", async () => {
    assert.equal(OUTREACH_SEND_ENABLED, true);
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const nowCard = company({ id: "consented-now" });
    const currentCard = company({
      id: "consented-current",
      domain: "current.example",
      email: "ada@current.example",
    });
    assert.equal(nowCard.cocoDraft, "checked");
    assert.equal(currentCard.cocoDraft, "checked");
    assert.equal(consentSendRefusal(nowCard), "");
    assert.equal(consentSendRefusal(currentCard), "");
    const nowLetter = passingLetter(nowCard);
    const currentLetter = passingLetter(currentCard);
    await seed(redis, nowCard, nowLetter.body, nowLetter.subject);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [...(book?.companies ?? []), currentCard] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [currentCard.id]: JSON.stringify({
        cardId: currentCard.id,
        touches: 0,
        events: [],
        drafts: {
          "1": { subject: currentLetter.subject, body: currentLetter.body, experimentId: "exp-1", variantId: "var-a" },
        },
      }),
    });
    const mail = sender();
    const now = await sendReady(redis, nowCard, mail);
    assert.equal(now.result.ok, true, now.result.reason);
    const current = await sendOutreachCurrent({
      cardId: currentCard.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(current.ok, true, current.reason);
    assert.equal(mail.sent.length, 2);
    const log = (await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).map(
      (line) => JSON.parse(line) as { result?: string; gates?: { consent?: boolean | null } },
    );
    assert.equal(log.length, 2);
    assert.equal(log.every((row) => row.result === "sent" && row.gates?.consent === true), true);
  });

  test("an open conflict, a legacy unstamped record, an unchecked draft, and the daily cap still refuse", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const conflicted = company({
      id: "open-conflict",
      domain: "conflict.example",
      email: "ada@conflict.example",
    });
    conflicted.consentConflicts = [
      {
        id: "c1",
        cardId: "open-conflict",
        openedAt: "2026-12-04T18:00:00.000Z",
        findingId: "f1",
        humanRecordedAt: "2026-12-04T18:00:00.000Z",
        humanHash: "abc",
        fields: ["state"],
        narrows: false,
        events: [],
      },
    ];
    const conflictLetter = passingLetter(conflicted);
    await seed(redis, conflicted, conflictLetter.body, conflictLetter.subject);
    const mail = sender();
    const blocked = await sendReady(redis, conflicted, mail);
    assert.equal(blocked.result.reason, CONSENT_CONFLICT_OPEN);
    const malformed = company({
      id: "malformed-conflict",
      domain: "malformed.example",
      email: "ada@malformed.example",
    });
    malformed.consentConflicts = [
      {
        id: "c-bad",
        cardId: "malformed-conflict",
        openedAt: "2026-12-04T18:00:00.000Z",
        findingId: "f-bad",
        humanRecordedAt: "",
        humanHash: "abc",
        fields: ["state"],
        narrows: false,
        events: "x" as unknown as [],
      },
    ];
    const malformedLetter = passingLetter(malformed);
    await seed(redis, malformed, malformedLetter.body, malformedLetter.subject);
    const badList = await sendReady(redis, malformed, mail);
    assert.equal(badList.result.reason, CONSENT_CONFLICT_OPEN);
    malformed.consentConflicts = [
      {
        ...(malformed.consentConflicts?.[0] as object),
        id: "c-empty",
        events: [{}],
      } as (typeof malformed.consentConflicts)[number],
    ];
    await seed(redis, malformed, malformedLetter.body, malformedLetter.subject);
    const emptyEvent = await sendReady(redis, malformed, mail);
    assert.equal(emptyEvent.result.reason, CONSENT_CONFLICT_OPEN);
    const legacy = company({
      id: "legacy-consent",
      domain: "legacy.example",
      email: "ada@legacy.example",
      consent: {
        country: "Canada",
        emailSource: "Apollo",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
      },
    });
    const legacyLetter = passingLetter(legacy);
    await seed(redis, legacy, legacyLetter.body, legacyLetter.subject);
    const unstamped = await sendReady(redis, legacy, mail);
    assert.equal(consentSendRefusal(legacy), "");
    assert.equal(unstamped.result.ok, true, unstamped.result.reason);
    useConsentConflictReadForTests(() => {
      throw new Error("unreadable");
    });
    const unread = await sendReady(redis, legacy, mail);
    assert.equal(unread.result.reason, CONSENT_CONFLICT_OPEN);
    useConsentConflictReadForTests(null);
    const unchecked = company({
      id: "unchecked-draft",
      domain: "unchecked.example",
      email: "ada@unchecked.example",
      cocoDraft: "drafted",
    });
    assert.equal(unchecked.cocoDraft, "drafted");
    const uncheckedLetter = passingLetter(unchecked);
    await seed(redis, unchecked, uncheckedLetter.body, uncheckedLetter.subject);
    const uncheckedMail = sender();
    const uncheckedSend = await sendReady(redis, unchecked, uncheckedMail);
    assert.equal(uncheckedSend.result.ok, false);
    assert.equal(uncheckedSend.result.reason, "coco-draft");
    assert.equal(uncheckedMail.sent.length, 0);
    await redis.set(humanSendCapKey(edmontonToday()), HUMAN_SEND_DAILY_CAP);
    const capped = company({ id: "cap-still", domain: "cap.example", email: "ada@cap.example" });
    assert.equal(capped.cocoDraft, "checked");
    assert.equal(consentSendRefusal(capped), "");
    const capLetter = passingLetter(capped);
    await seed(redis, capped, capLetter.body, capLetter.subject);
    const capMail = sender();
    const capSend = await sendReady(redis, capped, capMail);
    assert.equal(capSend.result.ok, false);
    assert.equal(capSend.result.reason, "cap");
    assert.equal(capMail.sent.length, 0);
    assert.equal(mail.sent.length, 1);
  });

  test("a sent event stores the consent record version", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "versioned-send",
      consent: {
        country: "Canada",
        emailSource: "https://northwind.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-04T18:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const record = JSON.parse(raw ?? "{}") as {
      events?: Array<{ type?: string; consentRecordedAt?: string; consentHash?: string; conflictOpen?: boolean }>;
    };
    const event = record.events?.find((item) => item.type === "sent");
    assert.equal(event?.consentRecordedAt, "2026-12-04T18:00:00.000Z");
    assert.equal(event?.consentHash, consentRecordHash(card.consent));
    assert.equal(event?.conflictOpen, false);
  });

  test("a send stores the consent copy, and a later edit does not change it", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const consent = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-04T18:00:00.000Z",
      writer: "desk@unearthself.xyz",
      wrote: ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit"],
      evidence: {
        emailSource: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
        checkedOn: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
        noUnsolicitedStatement: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
        roleFit: { pageUrl: "https://northwind.example/team", checkedOn: "2026-12-01" },
      },
      history: [
        {
          country: "Canada" as const,
          emailSource: "Apollo",
          recordedAt: "2026-12-01T15:00:00.000Z",
          writer: "hunter",
          apolloId: "person-9",
          pulledOn: "2026-12-01",
          wrote: ["emailSource"],
          evidence: { emailSource: { apolloId: "person-9", pulledOn: "2026-12-01" } },
        },
      ],
    };
    const card = company({ id: "copy-send", consent });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    const snapshot = consentSendSnapshot(card.consent);
    const hash = consentSendSnapshotHash(snapshot);
    assert.equal(hash, createHash("sha256").update(snapshot).digest("hex"));
    const pointer = consentHistoryPointer(card.consent);
    assert.equal(pointer.index, 1);
    assert.equal(pointer.recordedAt, consent.recordedAt);
    const readEvent = () => {
      const raw = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "";
      const record = JSON.parse(raw || "{}") as {
        events?: Array<{
          type?: string;
          consentCopy?: string;
          consentCopyHash?: string;
          consentHistoryIndex?: number;
          consentHistoryRecordedAt?: string;
        }>;
      };
      return record.events?.find((item) => item.type === "sent");
    };
    const event = readEvent();
    assert.equal(event?.consentCopy, snapshot);
    assert.equal(event?.consentCopyHash, hash);
    const storedCopy = JSON.parse(event?.consentCopy ?? "{}") as {
      fields?: Array<{ name?: string; evidence?: { pageUrl?: string } }>;
      history?: Array<{ evidence?: { emailSource?: { apolloId?: string } } }>;
    };
    assert.equal(storedCopy.fields?.find((field) => field.name === "emailSource")?.evidence?.pageUrl, "https://northwind.example/team");
    assert.equal(storedCopy.history?.[0]?.evidence?.emailSource?.apolloId, "person-9");
    assert.equal(event?.consentHistoryIndex, 1);
    assert.equal(event?.consentHistoryRecordedAt, consent.recordedAt);

    const currentCard = company({ id: "copy-current", domain: "copy-current.example", email: "bea@copy-current.example", consent });
    const currentLetter = passingLetter(currentCard);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [...(book?.companies ?? []), currentCard] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [currentCard.id]: JSON.stringify({
        cardId: currentCard.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: currentLetter.subject, body: currentLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const preview = await previewOutreach(currentCard.id, 1);
    const current = await sendOutreachCurrent({
      cardId: currentCard.id,
      touch: 1,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(current.ok, true, current.reason);
    const currentRaw = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[currentCard.id] ?? "";
    const currentEvent = (JSON.parse(currentRaw || "{}") as { events?: Array<{ type?: string; consentCopy?: string; consentCopyHash?: string }> }).events?.find(
      (item) => item.type === "sent",
    );
    assert.equal(currentEvent?.consentCopy, consentSendSnapshot(currentCard.consent));
    assert.equal(currentEvent?.consentCopyHash, consentSendSnapshotHash(currentEvent?.consentCopy ?? ""));
    assert.equal(preview.contentHash.length > 0, true);

    const refused = company({
      id: "copy-refused",
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
      consent: undefined,
    });
    const refusedLetter = passingLetter(refused);
    const withRefused = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [...(withRefused?.companies ?? []), refused] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [refused.id]: JSON.stringify({
        cardId: refused.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: refusedLetter.subject, body: refusedLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const refusedPreview = await previewOutreach(refused.id, 1);
    const refusedSend = await sendOutreachNow({
      cardId: refused.id,
      touch: 1,
      contentHash: refusedPreview.contentHash,
      sender: mail,
      actor: "chris@unearthself.xyz",
    });
    assert.equal(refusedSend.ok, false);
    assert.equal(refusedSend.reason, "Missing: state");
    const refusedRaw = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[refused.id] ?? "";
    const refusedRecord = JSON.parse(refusedRaw || "{}") as { events?: Array<{ consentCopy?: string }> };
    assert.equal(refusedRecord.events?.some((item) => item.consentCopy), false);

    const edited = await writeStampedCardConsent({
      cardId: card.id,
      writer: "desk@unearthself.xyz",
      expectedRecordedAt: consent.recordedAt ?? "",
      consentFor: (stored) =>
        readConsentWrite(stored, {
          country: "Canada",
          emailSource: "https://northwind.example/legal",
          checkedOn: "2026-12-03",
          noUnsolicitedStatement: "yes",
          roleFit: "People Lead books the next offsite.",
        }),
    });
    assert.equal(edited.ok, true);
    if (edited.ok && edited.consent.country === "Canada") {
      assert.notEqual(edited.consent.roleFit, consent.roleFit);
      assert.equal(edited.consent.evidence?.emailSource?.pageUrl, "https://northwind.example/legal");
    }
    const after = readEvent();
    assert.equal(after?.consentCopy, snapshot);
    assert.equal(after?.consentCopyHash, hash);
    assert.equal(after?.consentHistoryIndex, 1);
    assert.equal(after?.consentHistoryRecordedAt, consent.recordedAt);
  });

  test("a card with consent and no evidence still passes the consent check and the send", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "no-evidence-send",
      consent: {
        country: "Canada",
        emailSource: "https://northwind.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    assert.equal(card.consent != null && !("evidence" in card.consent), true);
    assert.equal(consentSendRefusal(card), "");
    const united = company({
      id: "no-evidence-us",
      place: "Austin, Texas, United States",
      city: "Elsewhere",
      consent: {
        country: "United States",
        state: "Texas",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    assert.equal(consentSendRefusal(united), "");
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(sent.result.reason.includes("evidence"), false);
    assert.equal(mail.sent.length, 1);
    const log = (await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).map(
      (line) => JSON.parse(line) as { result?: string; reason?: string; gates?: { consent?: boolean | null } },
    );
    assert.equal(log.at(-1)?.result, "sent");
    assert.equal(log.at(-1)?.gates?.consent, true);
    assert.equal(log.at(-1)?.reason?.includes("evidence"), false);
  });

  test("a send snapshot copies recorded evidence and writes none for each missing field", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const page = { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-04" };
    const fullConsent = {
      country: "Canada" as const,
      emailSource: "https://unearthself.xyz/privacy",
      checkedOn: "2026-12-04",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-04T18:00:00.000Z",
      writer: "archer",
      wrote: ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit", "state"],
      evidence: {
        emailSource: page,
        checkedOn: page,
        noUnsolicitedStatement: page,
        roleFit: page,
        state: page,
      },
    };
    const partialConsent = {
      country: "Canada" as const,
      emailSource: "Apollo",
      checkedOn: "2026-12-04",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-04T18:00:00.000Z",
      writer: "archer",
      wrote: ["checkedOn", "noUnsolicitedStatement", "roleFit"],
      evidence: { checkedOn: page },
      history: [
        {
          country: "Canada" as const,
          emailSource: "Apollo",
          recordedAt: "2026-12-01T15:00:00.000Z",
          writer: "hunter",
          apolloId: "person-9",
          pulledOn: "2026-12-01",
          wrote: ["emailSource"],
          evidence: { emailSource: { apolloId: "person-9", pulledOn: "2026-12-01" } },
        },
      ],
    };
    const bareConsent = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    type SnapField = { name?: string; evidence?: { pageUrl?: string; checkedOn?: string; apolloId?: string } | "none" };
    type Snap = {
      fields?: SnapField[];
      evidence?: Record<string, { pageUrl?: string; apolloId?: string } | "none">;
      history?: Array<{ evidence?: Record<string, { apolloId?: string } | "none"> }>;
    };
    const names = ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit", "state"];
    function readCopy(cardId: string) {
      const raw = redis.hashes.get(HUNTER_OUTREACH_KEY)?.[cardId] ?? "";
      const event = (JSON.parse(raw || "{}") as { events?: Array<{ type?: string; consentCopy?: string }> }).events?.find(
        (item) => item.type === "sent",
      );
      return { copy: event?.consentCopy ?? "", parsed: JSON.parse(event?.consentCopy ?? "{}") as Snap };
    }
    const mail = sender();
    const full = company({ id: "evidence-full", consent: fullConsent });
    const fullLetter = passingLetter(full);
    await seed(redis, full, fullLetter.body, fullLetter.subject);
    const fullSent = await sendReady(redis, full, mail);
    assert.equal(fullSent.result.ok, true, fullSent.result.reason);
    const fullCopy = readCopy(full.id);
    assert.equal(fullCopy.copy, consentSendSnapshot(full.consent));
    assert.deepEqual(fullCopy.parsed.fields?.map((field) => field.name), names);
    for (const field of fullCopy.parsed.fields ?? []) {
      assert.equal(field.evidence === "none", false);
      if (field.evidence === "none" || !field.evidence) continue;
      assert.equal(field.evidence.pageUrl, page.pageUrl);
      assert.equal(field.evidence.checkedOn, page.checkedOn);
    }
    assert.equal(fullCopy.copy.includes("undefined"), false);

    const partial = company({ id: "evidence-partial", domain: "partial.example", email: "bea@partial.example", consent: partialConsent });
    const partialLetter = passingLetter(partial);
    const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [...(book?.companies ?? []), partial] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [partial.id]: JSON.stringify({
        cardId: partial.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: partialLetter.subject, body: partialLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const partialSent = await sendReady(redis, partial, mail);
    assert.equal(partialSent.result.ok, true, partialSent.result.reason);
    const partialCopy = readCopy(partial.id);
    assert.equal(partialCopy.copy, consentSendSnapshot(partial.consent));
    const byName = new Map((partialCopy.parsed.fields ?? []).map((field) => [field.name, field.evidence]));
    assert.deepEqual([...byName.keys()], names);
    const checked = byName.get("checkedOn");
    const source = byName.get("emailSource");
    assert.equal(checked === "none", false);
    if (checked && checked !== "none") assert.equal(checked.pageUrl, page.pageUrl);
    assert.equal(source === "none", false);
    if (source && source !== "none") assert.equal(source.apolloId, "person-9");
    assert.equal(byName.get("noUnsolicitedStatement"), "none");
    assert.equal(byName.get("roleFit"), "none");
    assert.equal(byName.get("state"), "none");
    const historySource = partialCopy.parsed.history?.[0]?.evidence?.emailSource;
    assert.equal(historySource === "none", false);
    if (historySource && historySource !== "none") assert.equal(historySource.apolloId, "person-9");
    assert.equal(partialCopy.parsed.history?.[0]?.evidence?.checkedOn, "none");
    assert.equal(partialCopy.parsed.evidence?.checkedOn === "none", false);
    assert.equal(partialCopy.parsed.evidence?.roleFit, "none");
    assert.equal(partialCopy.copy.includes("undefined"), false);

    const bare = company({ id: "evidence-none", domain: "bare.example", email: "cy@bare.example", consent: bareConsent });
    const bareLetter = passingLetter(bare);
    const withBare = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [...(withBare?.companies ?? []), bare] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [bare.id]: JSON.stringify({
        cardId: bare.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: bareLetter.subject, body: bareLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const bareSent = await sendReady(redis, bare, mail);
    assert.equal(bareSent.result.ok, true, bareSent.result.reason);
    const bareCopy = readCopy(bare.id);
    assert.equal(bareCopy.copy, consentSendSnapshot(bare.consent));
    assert.equal((bareCopy.parsed.fields ?? []).every((field) => field.evidence === "none"), true);
    assert.equal(Object.values(bareCopy.parsed.evidence ?? {}).every((item) => item === "none"), true);
    assert.equal(bareCopy.copy.includes("undefined"), false);
  });

  test("a desk line with no recorded evidence says Evidence not recorded and the send still goes through", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "evidence-label",
      consent: {
        country: "Canada",
        emailSource: "Apollo",
        checkedOn: "2026-12-04",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-04T18:00:00.000Z",
        writer: "archer",
        wrote: ["checkedOn"],
        evidence: {
          checkedOn: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: "2026-12-04" },
        },
        history: [
          {
            country: "Canada",
            emailSource: "Apollo",
            recordedAt: "2026-12-01T15:00:00.000Z",
            writer: "hunter",
            apolloId: "person-9",
            pulledOn: "2026-12-01",
            wrote: ["emailSource"],
            evidence: { emailSource: { apolloId: "person-9", pulledOn: "2026-12-01" } },
          },
        ],
      },
    });
    const html = renderToStaticMarkup(
      createElement(LeadCardActions, {
        cardId: card.id,
        coco: emptyCoco({ stage: "draft-ready", touch: 1, subject: "A note", body: "Hello from Drumheller." }),
        subject: "A note",
        body: "Hello from Drumheller.",
        consent: consentDesk(card),
      }),
    );
    const page = html.match(/<p\b[^>]*data-consent-evidence="page"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
    const apollo = html.match(/<p\b[^>]*data-consent-evidence="apollo"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
    const missing = html.match(/<p\b[^>]*data-consent-evidence="none"[^>]*>[\s\S]*?<\/p>/g) ?? [];
    assert.match(page, /unearthself\.xyz\/privacy/);
    assert.equal(page.includes(EVIDENCE_NOT_RECORDED), false);
    assert.match(apollo, /person-9/);
    assert.equal(apollo.includes(EVIDENCE_NOT_RECORDED), false);
    assert.equal(missing.length, 2);
    assert.equal(missing.every((line) => line.includes(EVIDENCE_NOT_RECORDED)), true);
    assert.equal(consentSendRefusal(card), "");
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const sent = await sendReady(redis, card, sender());
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(sent.result.reason.includes("evidence"), false);
  });

  test("a legacy unstamped United States record is still refused on send", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "legacy-still-refused",
      domain: "legacy-still.example",
      email: "ada@legacy-still.example",
      place: "Denver, Colorado, United States",
      city: "Elsewhere",
      consent: {
        country: "United States",
        state: "Colorado",
      },
    });
    assert.equal(consentSendRefusal(card), CONSENT_LEGACY_UNSTAMPED);
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, false);
    assert.equal(sent.result.reason, CONSENT_LEGACY_UNSTAMPED);
    assert.equal(mail.sent.length, 0);
  });

  test("a Canadian Apollo card with no consent stamp is not sent, and opt-out, DNC, suppression, bounce, reply, and rule 7 still block", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const open = company({
      id: "apollo-open",
      domain: "apollo-open.example",
      email: "ada@apollo-open.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
    });
    assert.equal(open.consent?.recordedAt, undefined);
    assert.equal(open.consent?.writer, undefined);
    assert.equal(consentSendRefusal(open), "");
    const openLetter = passingLetter(open);
    await seed(redis, open, openLetter.body, openLetter.subject);
    const mail = sender();
    const sent = await sendReady(redis, open, mail);
    assert.equal(sent.result.ok, false);
    assert.equal(sent.result.reason, "compliance");
    assert.equal(mail.sent.length, 0);

    const blank = company({
      id: "apollo-blank",
      domain: "apollo-blank.example",
      email: "ada@apollo-blank.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: undefined,
    });
    assert.equal(blank.consent, undefined);
    assert.equal(consentSendRefusal(blank), "");
    const blankLetter = passingLetter(blank);
    await seed(redis, blank, blankLetter.body, blankLetter.subject);
    const blankSent = await sendReady(redis, blank, mail);
    assert.equal(blankSent.result.ok, false);
    assert.equal(blankSent.result.reason, "compliance");
    assert.equal(mail.sent.length, 0);

    async function refuse(card: Company, prepare: () => Promise<void>) {
      const letter = passingLetter(card);
      await seed(redis, card, letter.body, letter.subject);
      await prepare();
      const held = sender();
      const result = await sendReady(redis, card, held);
      assert.equal(result.result.ok, false, card.id);
      assert.equal(held.sent.length, 0, card.id);
      const row = JSON.parse((await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).at(-1) ?? "{}") as {
        reason?: string;
        rules?: string[];
      };
      return { reason: result.result.reason, rules: row.rules ?? [] };
    }

    const opted = company({
      id: "apollo-opt-out",
      domain: "apollo-opt-out.example",
      email: "ada@apollo-opt-out.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
    });
    const optOut = await refuse(opted, async () => {
      const entry = makeDncEntry({
        domain: opted.domain,
        email: opted.email,
        reason: "unsubscribe",
        today: edmontonToday(),
      });
      await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
      const record = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, opted.id))) as { optedOutAt?: string };
      record.optedOutAt = "2026-12-01T12:00:00.000Z";
      await redis.hset(HUNTER_OUTREACH_KEY, { [opted.id]: JSON.stringify(record) });
    });
    assert.equal(optOut.reason, "do-not-contact");

    const listed = company({
      id: "apollo-dnc",
      domain: "apollo-dnc.example",
      email: "ada@apollo-dnc.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
    });
    const dnc = await refuse(listed, async () => {
      const entry = makeDncEntry({ domain: listed.domain, reason: "dont-contact", today: edmontonToday() });
      await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    });
    assert.equal(dnc.reason, "do-not-contact");

    const suppressed = company({
      id: "apollo-suppressed",
      domain: "apollo-suppressed.example",
      email: "ada@apollo-suppressed.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
    });
    const suppression = await refuse(suppressed, async () => {
      const entry = makeDncEntry({
        domain: suppressed.domain,
        email: suppressed.email,
        reason: "dont-contact",
        today: edmontonToday(),
      });
      await redis.hset(HUNTER_DNC_KEY, { [dncField(entry)]: JSON.stringify(entry) });
    });
    assert.equal(suppression.reason, "do-not-contact");

    const bounced = company({
      id: "apollo-bounce",
      domain: "apollo-bounce.example",
      email: "ada@apollo-bounce.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
    });
    const bounce = await refuse(bounced, async () => {
      const record = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, bounced.id))) as {
        bouncedAt?: string;
        bouncedEmail?: string;
      };
      record.bouncedAt = "2026-12-01T12:00:00.000Z";
      record.bouncedEmail = bounced.email;
      await redis.hset(HUNTER_OUTREACH_KEY, { [bounced.id]: JSON.stringify(record) });
    });
    assert.equal(bounce.reason, "qualifying");
    assert.equal(bounce.rules.includes("bounced-email"), true);

    const replied = company({
      id: "apollo-reply",
      domain: "apollo-reply.example",
      email: "ada@apollo-reply.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
    });
    const reply = await refuse(replied, async () => {
      const record = JSON.parse(String(await redis.hget(HUNTER_OUTREACH_KEY, replied.id))) as { repliedAt?: string };
      record.repliedAt = "2026-12-01T12:00:00.000Z";
      await redis.hset(HUNTER_OUTREACH_KEY, { [replied.id]: JSON.stringify(record) });
    });
    assert.equal(reply.reason, "qualifying");
    assert.equal(reply.rules.includes("pipeline"), true);

    const quiet = company({
      id: "apollo-quiet",
      domain: "apollo-quiet.example",
      email: "ada@apollo-quiet.example",
      emailSource: "Apollo",
      contactSource: "Apollo",
      apolloPersonId: "person-9",
      apolloEmailStatus: "verified",
      consent: { country: "Canada", emailSource: "Apollo" },
      cardFlags: ["No unsolicited email"],
    });
    const rule7 = await refuse(quiet, async () => undefined);
    assert.equal(rule7.reason, "qualifying");
    assert.equal(rule7.rules.includes("no-unsolicited"), true);
    assert.equal(mail.sent.length, 0);
  });

  test("a differing finding refuses Send, and a resolve then allows it", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "resolve-then-send",
      domain: "resolve.example",
      email: "ada@resolve.example",
      consent: {
        country: "Canada",
        emailSource: "https://resolve.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-02T15:00:00.000Z",
        writer: "desk@unearthself.xyz",
        history: [{ country: "Canada", roleFit: "Earlier line." }],
      },
    });
    card.consentConflicts = [
      {
        id: "c-resolve",
        cardId: card.id,
        openedAt: "2026-12-04T18:00:00.000Z",
        findingId: "f-resolve",
        humanRecordedAt: "2026-12-02T15:00:00.000Z",
        humanHash: consentRecordHash(card.consent),
        fields: ["emailSource"],
        narrows: true,
        events: [],
      },
    ];
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    const refused = await sendReady(redis, card, mail);
    assert.equal(refused.result.reason, CONSENT_CONFLICT_OPEN);
    const resolved = await resolveConsentConflictRecord({
      cardId: card.id,
      conflictId: "c-resolve",
      resolution: "keep human record",
      reason: "The published page still matches the human record.",
      writer: "desk@unearthself.xyz",
    });
    assert.equal(resolved.ok, true, resolved.ok ? "" : resolved.error);
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    const saved = stored?.companies.find((item) => item.id === card.id);
    assert.equal(saved?.consent?.history?.length, 1);
    assert.equal(saved?.consentConflicts?.length, 1);
    assert.equal(saved?.consentConflicts?.[0]?.events.length, 1);
  });

  test("a conflict written after the first check and before sendRaw is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({
      id: "late-conflict",
      domain: "late.example",
      email: "ada@late.example",
      consent: {
        country: "Canada",
        emailSource: "https://late.example/team",
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        recordedAt: "2026-12-04T18:00:00.000Z",
        writer: "desk@unearthself.xyz",
      },
    });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    useBeforeOutreachSendRawForTests(async () => {
      const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      const companies = (book?.companies ?? []).map((item) =>
        item.id === card.id
          ? {
              ...item,
              consentConflicts: [
                {
                  id: "late",
                  cardId: card.id,
                  openedAt: "2026-12-04T18:00:00.000Z",
                  findingId: "late-finding",
                  humanRecordedAt: item.consent?.recordedAt ?? "",
                  humanHash: "late",
                  fields: ["emailSource"],
                  narrows: false,
                  events: [],
                },
              ],
            }
          : item,
      );
      await redis.set(LEADS_KEY, { ...(book ?? {}), companies });
    });
    const refused = await sendReady(redis, card, mail);
    assert.equal(refused.result.reason, CONSENT_CONFLICT_OPEN);
    assert.equal(mail.sent.length, 0);
  });

  test("a missing card at the re-read before sendRaw is refused", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "missing-reread" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender();
    useBeforeOutreachSendRawForTests(async () => {
      const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      await redis.set(LEADS_KEY, {
        ...(book ?? {}),
        companies: (book?.companies ?? []).filter((item) => item.id !== card.id),
      });
    });
    const refused = await sendReady(redis, card, mail);
    assert.equal(refused.result.reason, CONSENT_CONFLICT_OPEN);
    assert.equal(mail.sent.length, 0);
  });

  test("a conflict written during sendRaw is recorded open and the message is not unsent", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "during-send" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender({}, async () => {
      const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      await redis.set(LEADS_KEY, {
        ...(book ?? {}),
        companies: (book?.companies ?? []).map((item) =>
          item.id === card.id
            ? {
                ...item,
                consentConflicts: [
                  {
                    id: "during",
                    cardId: card.id,
                    openedAt: "2026-12-04T18:00:00.000Z",
                    findingId: "during-finding",
                    humanRecordedAt: item.consent?.recordedAt ?? "",
                    humanHash: "during",
                    fields: ["emailSource"],
                    narrows: false,
                    events: [],
                  },
                ],
              }
            : item,
        ),
      });
      return { id: "m-during", threadId: "thread-during" };
    });
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(mail.sent.length, 1);
    const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const record = JSON.parse(raw ?? "{}") as { events?: Array<{ type?: string; conflictOpen?: boolean }> };
    assert.equal(record.events?.find((item) => item.type === "sent")?.conflictOpen, true);
  });

  test("a card removed during sendRaw is logged as removed and not as conflictOpen false", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "removed-during-send" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender({}, async () => {
      const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
      await redis.set(LEADS_KEY, {
        ...(book ?? {}),
        companies: (book?.companies ?? []).filter((item) => item.id !== card.id),
      });
      return { id: "m-removed", threadId: "thread-removed" };
    });
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(mail.sent.length, 1);
    const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const record = JSON.parse(raw ?? "{}") as {
      events?: Array<{ type?: string; conflictOpen?: boolean; consentCard?: string }>;
    };
    const event = record.events?.find((item) => item.type === "sent");
    assert.equal(event?.consentCard, "removed");
    assert.equal(event?.conflictOpen, undefined);
    assert.notEqual(event?.conflictOpen, false);
  });

  test("an after-send re-read error records the conflict open and not conflictOpen false", async () => {
    const redis = memoryRedis();
    const read = redis.get.bind(redis);
    let failBookRead = false;
    redis.get = async <T>(key: string): Promise<T | null> => {
      if (failBookRead && key === LEADS_KEY) throw new Error("book unreadable");
      return read<T>(key);
    };
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const card = company({ id: "reread-error" });
    const letter = passingLetter(card);
    await seed(redis, card, letter.body, letter.subject);
    const mail = sender({}, async () => {
      failBookRead = true;
      return { id: "m-reread-error", threadId: "thread-reread-error" };
    });
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, true, sent.result.reason);
    assert.equal(mail.sent.length, 1);
    const raw = await redis.hget(HUNTER_OUTREACH_KEY, card.id);
    const record = JSON.parse(raw ?? "{}") as { events?: Array<{ type?: string; conflictOpen?: boolean }> };
    const event = record.events?.find((item) => item.type === "sent");
    assert.equal(event?.conflictOpen, true);
    assert.notEqual(event?.conflictOpen, false);
  });

  test("a DNC card with an Archer opt-out conflict stays refused by DNC after either resolution", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const consent = {
      country: "Canada" as const,
      emailSource: "https://northwind.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes" as const,
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "desk@unearthself.xyz",
    };
    function optedOut(id: string, email: string, recordedAt: string) {
      const row = company({
        id,
        email,
        domain: "northwind.example",
        consent: { ...consent, recordedAt },
      });
      row.consentConflicts = [
        {
          id: `c-${id}`,
          cardId: id,
          openedAt: "2026-12-04T18:00:00.000Z",
          findingId: `p-${id}`,
          humanRecordedAt: consent.recordedAt,
          humanHash: consentRecordHash(consent),
          fields: ["optOut"],
          human: consentFacts(consent, true),
          finding: consentFacts(consent, false),
          narrows: false,
          events: [],
        },
      ];
      return row;
    }
    const keep = optedOut("dnc-keep", "ada@northwind.example", consent.recordedAt);
    const checked = optedOut("dnc-check", "bea@northwind.example", "2026-12-05T18:00:00.000Z");
    const keepLetter = passingLetter(keep);
    const checkLetter = passingLetter(checked);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [keep, checked] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [keep.id]: JSON.stringify({
        cardId: keep.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: keepLetter.subject, body: keepLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
      [checked.id]: JSON.stringify({
        cardId: checked.id,
        touches: 0,
        events: [],
        drafts: { "1": { subject: checkLetter.subject, body: checkLetter.body, experimentId: "exp-1", variantId: "var-a" } },
      }),
    });
    const keepEntry = makeDncEntry({ domain: keep.domain, email: keep.email, reason: "unsubscribe", today: edmontonToday() });
    const checkEntry = makeDncEntry({
      domain: checked.domain,
      email: checked.email,
      reason: "unsubscribe",
      today: edmontonToday(),
    });
    await redis.hset(HUNTER_DNC_KEY, {
      [dncField(keepEntry)]: JSON.stringify(keepEntry),
      [dncField(checkEntry)]: JSON.stringify(checkEntry),
    });
    const beforeKeep = await redis.hget(HUNTER_DNC_KEY, dncField(keepEntry));
    const beforeCheck = await redis.hget(HUNTER_DNC_KEY, dncField(checkEntry));
    const kept = await resolveConsentConflictRecord({
      cardId: keep.id,
      conflictId: `c-${keep.id}`,
      resolution: "keep human record",
      reason: "The do-not-contact entry stays.",
      writer: "desk@unearthself.xyz",
    });
    assert.equal(kept.ok, true, kept.ok ? "" : kept.error);
    const fresh = await resolveConsentConflictRecord({
      cardId: checked.id,
      conflictId: `c-${checked.id}`,
      resolution: "new staff check",
      reason: "A new staff check is on the card.",
      writer: "desk@unearthself.xyz",
    });
    assert.equal(fresh.ok, true, fresh.ok ? "" : fresh.error);
    const mail = sender();
    const keepSent = await sendReady(redis, keep, mail);
    const checkSent = await sendReady(redis, checked, mail);
    assert.equal(keepSent.result.reason, "do-not-contact");
    assert.equal(checkSent.result.reason, "do-not-contact");
    assert.equal(mail.sent.length, 0);
    assert.equal(await redis.hget(HUNTER_DNC_KEY, dncField(keepEntry)), beforeKeep);
    assert.equal(await redis.hget(HUNTER_DNC_KEY, dncField(checkEntry)), beforeCheck);
    const facts = readFileSync(new URL("./archer-facts.ts", import.meta.url), "utf8");
    assert.match(facts, /findingOptedOut:\s*false/);
  });

  test("an old-style stored predraft fails the send gate", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const hook = "We recently wrapped up an amazing offsite with the Topsort team…";
    const card = company({
      id: "old-predraft",
      org: "Topsort",
      domain: "topsort.example",
      email: "ada@topsort.example",
      hook: {
        text: hook,
        sourceUrl: "https://topsort.example/news",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    assert.equal(card.cocoDraft, "checked");
    const fact = letterParagraph(hook);
    assert.ok(fact);
    const old = renderCocoLetter({
      org: card.org,
      greeting: "Hi Ada,",
      hookParagraph: `${fact} That tells me offsite matters to you. It matters to us too, and it's why I'm writing.`,
    });
    await seed(redis, card, old.body, old.subject);
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, false);
    assert.equal(sent.result.reason, "humanizer");
    assert.equal(mail.sent.length, 0);
    const log = (await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).map(
      (line) => JSON.parse(line) as { reason?: string; rules?: string[]; result?: string },
    );
    const row = log.find((item) => item.reason === "humanizer");
    assert.ok(row);
    assert.equal(row.result, "refused");
    assert.equal((row.rules ?? []).some((rule) => rule.includes("outside quote marks")), true);
    assert.equal((row.rules ?? []).some((rule) => rule.includes("That tells me")), true);
  });

  test("a stored predraft that says I saw a post from someone at fails the send gate", async () => {
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    const mail = sender();
    const hook = "We recently wrapped up an amazing offsite with the Topsort team…";
    const card = company({
      id: "old-post-claim",
      org: "Topsort",
      domain: "topsort.example",
      email: "ada@topsort.example",
      hook: {
        text: hook,
        sourceUrl: "https://topsort.example/news",
        sourceDate: "2026-11-01",
        kind: "offsite",
      },
    });
    assert.equal(card.cocoDraft, "checked");
    const old = renderCocoLetter({
      org: card.org,
      greeting: "Hi Ada,",
      hookParagraph: `I saw a post from someone at Topsort: "${hook}". It sounds like offsite matters to you. It matters to us too, and it's why I'm writing.`,
    });
    await seed(redis, card, old.body, old.subject);
    const sent = await sendReady(redis, card, mail);
    assert.equal(sent.result.ok, false);
    assert.equal(sent.result.reason, "humanizer");
    assert.equal(mail.sent.length, 0);
    const log = (await redis.lrange(HUMAN_SEND_LOG_KEY, 0, -1)).map(
      (line) => JSON.parse(line) as { reason?: string; rules?: string[]; result?: string },
    );
    const row = log.find((item) => item.reason === "humanizer");
    assert.ok(row);
    assert.equal(row.result, "refused");
    assert.equal((row.rules ?? []).some((rule) => rule.includes("The hook attribution doesn't match its source.")), true);
  });

  test("a shortened Maplesoft name is ready to send, and a generic letter is not", async () => {
    const org = "Maplesoft Group, an SEB Company";
    const rewrite = "I saw Maplesoft Group celebrated its 30th anniversary.";
    const source = "Maplesoft Group marked 30 years with its team.";
    const gates = (): GateSnapshot => ({
      mode: null,
      halt: null,
      cocoDraft: null,
      humanizer: null,
      qualifying: null,
      dnc: null,
      consent: null,
      unsubscribe: null,
      touch: null,
      contentHash: null,
      account: null,
      idempotency: null,
      cap: null,
    });
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    for (const companyName of [org, "Maplesoft Group", "Maplesoft"]) {
      const letter = fillApprovedVariant("us-v3-question", { company: companyName, firstName: "Ada", hook: rewrite });
      assert.ok(letter, companyName);
      const card = company({
        id: `maplesoft-${companyName.length}`,
        org,
        domain: "maplesoft.example",
        email: "ada@maplesoft.example",
        buyerName: "Ada North",
        hook: { text: source, sourceUrl: "https://maplesoft.example/news", sourceDate: "2026-06-01", kind: "news" },
      });
      await redis.set("unearth:leads:v1", { ...emptyBook(), companies: [card] });
      await redis.hset(HUNTER_OUTREACH_KEY, {
        [card.id]: JSON.stringify({
          cardId: card.id,
          touches: 0,
          events: [],
          drafts: {
            "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "us-v3-question" },
          },
        }),
      });
      const preview = await previewOutreach(card.id, 1);
      const snapshot = gates();
      const assessed = await assessOutreachSend({
        redis: redis as unknown as LeadsRedis,
        cardId: card.id,
        touch: 1,
        contentHash: preview.contentHash,
        accountEmail: HUMAN_SEND_ACCOUNT,
        gates: snapshot,
      });
      assert.equal(assessed.ok, true, `${companyName}: ${assessed.reason} ${assessed.rules.join("; ")}`);
      assert.equal(snapshot.humanizer, true, companyName);
    }

    let generic = [
      "Hi Ada,",
      "",
      "I'm Chris, one of the founders of Unearth Self, and we run team retreats in Drumheller, Alberta, in the Canadian Badlands.",
      "",
      "I am writing because a few days away from the office can help people talk. This note names no workplace.",
      "",
      "The coulees and hoodoos make that easier than a meeting room does. We build our days around PACE, a retreat concept based on Play, Adaptability, Connection and Experience, skills that matter at work and in life, and ones we all forget now and then. Each evening ends at Basecamp, our retreat centre in downtown Drumheller.",
      "",
      "We're taking bookings for 2027 now. If you'd like to hear more, just reply.",
      "",
      "Kind regards,",
      "Chris",
    ].join("\n");
    while (wordCount(generic) < 120) {
      generic = generic.replace("\n\nKind regards,", " A quiet day outside is enough time to talk.\n\nKind regards,");
    }
    const card = company({
      id: "generic-letter",
      org,
      domain: "maplesoft.example",
      email: "ada@maplesoft.example",
      buyerName: "Ada North",
      hook: { text: source, sourceUrl: "https://maplesoft.example/news", sourceDate: "2026-06-01", kind: "news" },
    });
    await redis.set("unearth:leads:v1", { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        drafts: {
          "1": { subject: "A note for the team", body: generic, experimentId: "exp-1", variantId: "us-v3-question" },
        },
      }),
    });
    const preview = await previewOutreach(card.id, 1);
    const snapshot = gates();
    const assessed = await assessOutreachSend({
      redis: redis as unknown as LeadsRedis,
      cardId: card.id,
      touch: 1,
      contentHash: preview.contentHash,
      accountEmail: HUMAN_SEND_ACCOUNT,
      gates: snapshot,
    });
    assert.equal(assessed.ok, false);
    assert.equal(assessed.reason, "humanizer");
    assert.equal(snapshot.humanizer, false);
    assert.equal(assessed.rules.some((rule) => rule.includes("specific reference")), true, assessed.rules.join("; "));
  });
});
