import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { noHookLetter } from "./coco-letter.ts";
import {
  cleanExactFooter,
  exactFooterSpans,
  footerIsShaped,
  footerMarkerSpans,
  runFooterScan,
  staffFooterScanMode,
  STORED_FOOTER_REASON,
  storedFooterReason,
} from "./footer-scan.ts";
import {
  COMMIT_STORED_FOOTERS,
  HISTORICAL_FOOTER_FORMATS,
  commitStoredFooter,
  historicalFooters,
  mainStoredFooterBlock,
} from "./historical-footers.ts";
import {
  HUNTER_OUTREACH_KEY,
  OUTREACH_SOLICITATION_LINE,
  setBadlandsFooterChoiceForTests,
  unsubscribeBlock,
  unsubscribePlain,
  unsubscribeUrl,
  type OutreachRecord,
} from "./hunter-outreach.ts";
import { useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";

const WRITE = "w".repeat(32);

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const redis = {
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
    hashes,
  };
  return redis;
}

function company(id: string): Company {
  return {
    id,
    org: "Northwind Example",
    domain: "northwind.example",
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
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
  };
}

function record(cardId: string, body: string, editedBody?: string): OutreachRecord {
  return {
    cardId,
    touches: 0,
    events: [],
    drafts: {
      "1": {
        subject: "A short note",
        body,
        ...(editedBody != null ? { editedBody } : {}),
        noHook: true,
      },
    },
  };
}

beforeEach(() => {
  process.env.HUNTER_WRITE_TOKEN = WRITE;
  setBadlandsFooterChoiceForTests("A");
});

afterEach(() => {
  setBadlandsFooterChoiceForTests(null);
  delete process.env.HUNTER_WRITE_TOKEN;
  useRedisClientForTests(null);
});

test("GET is a dry run, and POST writes only when confirm is true", () => {
  assert.equal(staffFooterScanMode("GET", { confirm: true }), "dry-run");
  assert.equal(staffFooterScanMode("POST", null), "dry-run");
  assert.equal(staffFooterScanMode("POST", {}), "dry-run");
  assert.equal(staffFooterScanMode("POST", { confirm: false }), "dry-run");
  assert.equal(staffFooterScanMode("POST", { confirm: "true" }), "dry-run");
  assert.equal(staffFooterScanMode("POST", { mode: "write" }), "dry-run");
  assert.equal(staffFooterScanMode("POST", { confirm: true }), "write");
});

test("an exact legal footer is a span, and a similar sentence is not", () => {
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const plain = unsubscribePlain(link);
  const stored = `${letter.body}\n\n${plain}`;
  const found = exactFooterSpans(stored, link);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.text, plain);
  assert.equal(stored.slice(found[0]?.start, found[0]?.end), plain);
  const cleaned = cleanExactFooter(stored, link);
  assert.equal(cleaned.cleaned, letter.body);
  assert.equal(cleaned.cleaned.includes("Don't want these emails?"), false);

  const block = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  const whole = cleanExactFooter(block, link);
  assert.equal(whole.spans.length, 1);
  assert.equal(whole.spans[0]?.text, unsubscribeBlock(link));
  assert.equal(whole.cleaned, letter.body);

  assert.equal(exactFooterSpans(`${letter.body}\n\nChristopher Mair is our guide.`, link).length, 0);
  assert.equal(
    exactFooterSpans(
      `${letter.body}\n\nDon't want these emails? Unsubscribe here and we won't contact you again. Then the letter continues.`,
      link,
    ).length,
    0,
  );
  assert.equal(exactFooterSpans(`${letter.body}\n\n${plain.slice(0, plain.length - 8)}`, link).length, 0);
  const other = unsubscribeUrl("C-1257");
  assert.ok(other);
  assert.equal(exactFooterSpans(`${letter.body}\n\n${unsubscribePlain(other)}`, link).length, 0);
});

test("dry run lists the exact span and writes nothing", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const stored = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  const clean = record("C-1258", letter.body);
  const hit = record("C-1113", stored, `${letter.body}\n\nChristopher Mair is our guide.`);
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify(hit),
    "C-1258": JSON.stringify(clean),
  });
  const before = await redis.hgetall(HUNTER_OUTREACH_KEY);
  const report = await runFooterScan({ mode: staffFooterScanMode("GET", { confirm: true }) });
  assert.equal(report.mode, "dry-run");
  assert.equal(report.wrote, false);
  assert.equal(report.applied, 0);
  assert.deepEqual(await redis.hgetall(HUNTER_OUTREACH_KEY), before);
  assert.equal(report.matches.length, 1);
  const match = report.matches[0];
  assert.equal(match?.cardId, "C-1113");
  assert.equal(match?.touch, "1");
  assert.equal(match?.field, "body");
  assert.equal(match?.spans.length, 1);
  assert.equal(match?.spans[0]?.text, unsubscribeBlock(link));
  assert.equal(stored.slice(match?.spans[0]?.start, match?.spans[0]?.end), unsubscribeBlock(link));
  assert.equal(match?.kind, "exact");
  assert.equal(match?.cleaned, letter.body);
  assert.equal(report.matches.some((item) => item.cardId === "C-1258"), false);
});

test("write mode removes only the exact footer, and a dry run never does", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1257");
  assert.ok(link);
  const letter = noHookLetter(company("C-1257"));
  assert.ok(letter);
  const plain = unsubscribePlain(link);
  const body = `${letter.body}\n\n${plain}`;
  const edited = `${letter.body}\n\n${plain}\n\n${plain}`;
  const note = "Christopher Mair is our guide.";
  await redis.hset(HUNTER_OUTREACH_KEY, {
    "C-1257": JSON.stringify({
      ...record("C-1257", body, edited),
      touches: 0,
      events: [{ eventId: "kept", cardId: "C-1257", type: "drafted", at: "2026-12-01T00:00:00.000Z", touch: 1 }],
    }),
    "C-note": JSON.stringify(record("C-note", `${letter.body}\n\n${note}`)),
  });

  const held = await runFooterScan({ mode: staffFooterScanMode("POST", { confirm: false }) });
  assert.equal(held.wrote, false);
  assert.equal(await redis.hget(HUNTER_OUTREACH_KEY, "C-1257"), JSON.stringify({
    ...record("C-1257", body, edited),
    touches: 0,
    events: [{ eventId: "kept", cardId: "C-1257", type: "drafted", at: "2026-12-01T00:00:00.000Z", touch: 1 }],
  }));

  const report = await runFooterScan({ mode: staffFooterScanMode("POST", { confirm: true }) });
  assert.equal(report.mode, "write");
  assert.equal(report.wrote, true);
  assert.equal(report.applied, 2);
  const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-1257")) ?? "{}") as OutreachRecord;
  assert.equal(saved.drafts?.["1"]?.body, letter.body);
  assert.equal(saved.drafts?.["1"]?.editedBody, letter.body);
  assert.equal(saved.drafts?.["1"]?.body?.includes(plain), false);
  assert.equal(saved.drafts?.["1"]?.subject, "A short note");
  assert.equal(saved.drafts?.["1"]?.noHook, true);
  assert.equal(saved.events.length, 1);
  const untouched = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-note")) ?? "{}") as OutreachRecord;
  assert.equal(untouched.drafts?.["1"]?.body, `${letter.body}\n\n${note}`);
  assert.equal(footerMarkerSpans(`${letter.body}\n\n${note}`).length, 0);
});

test("every footer main stored is an exact span, including the rule above it", () => {
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const formats = historicalFooters(link);
  for (const format of HISTORICAL_FOOTER_FORMATS) {
    assert.equal(
      formats.some((item) => item.id.startsWith(`${format.id}-`)),
      true,
      format.id,
    );
  }
  for (const format of formats) {
    const stored = `${letter.body}\n\n${format.text}`;
    const found = exactFooterSpans(stored, link);
    assert.equal(found.length, 1, format.id);
    assert.equal(found[0]?.text, format.text, format.id);
    const cleaned = cleanExactFooter(stored, link);
    assert.equal(cleaned.cleaned, letter.body, format.id);
    assert.equal(cleaned.cleaned.includes("Don't want these emails?"), false, format.id);
  }
  const kept = `Thanks for the walk. Chris \n\n${unsubscribePlain(link)}`;
  assert.equal(cleanExactFooter(kept, link).cleaned, "Thanks for the walk. Chris ");
});

test("a near-match is listed with its span and write mode leaves it stored", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const plain = unsubscribePlain(link);
  const cut = plain.slice(0, plain.indexOf("?"));
  const oneLine = plain.replace(/\n/g, " ");
  const inside = plain.replace(
    "Don't want these emails? Unsubscribe here and we won't contact you again.",
    "Don't want these emails? Unsub",
  );
  const doubled = plain.replace(/\n/g, "\n\n");
  const spaced = `${plain.slice(0, plain.lastIndexOf("\n"))} \n${link}`;
  const shapes = [cut, oneLine, inside, doubled, spaced];
  for (const shape of shapes) {
    assert.equal(exactFooterSpans(`${letter.body}\n\n${shape}`, link).length, 0, shape.slice(0, 40));
    const spans = footerMarkerSpans(`${letter.body}\n\n${shape}`);
    assert.ok(spans.length > 0, shape.slice(0, 40));
    assert.ok(spans.every((span) => span.end > span.start && span.text.length > 0));
  }
  const stored = `${letter.body}\n\n${doubled}`;
  await redis.hset(HUNTER_OUTREACH_KEY, { "C-1113": JSON.stringify(record("C-1113", stored)) });
  const report = await runFooterScan({ mode: "write" });
  assert.equal(report.matches[0]?.kind, "near");
  assert.equal(report.wrote, false);
  assert.equal(report.applied, 0);
  const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-1113")) ?? "{}") as OutreachRecord;
  assert.equal(saved.drafts?.["1"]?.body, stored);
  assert.equal(STORED_FOOTER_REASON.includes("old footer"), true);
});

test("a draft main saved is an exact match and the blank lines beside it go", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const aged = letter.body
    .replace("I'm Chris, one of the founders of Unearth Self", "I'm Christopher, one of the founders of Unearth Self")
    .replace(/\nKind regards,\nChris$/, "\nKind regards,\nChristopher\n\n---");
  const block = mainStoredFooterBlock(link);
  assert.match(block, /Christopher Mair, Founding Partner/);
  assert.match(block, /\+1 403 823 0506/);
  assert.match(block, /href="https:\/\/www\.unearthself\.xyz"/);
  assert.match(block, /unearthself\.xyz\n\nBadlands Bootcamp is a programme of/);
  const stored = `${aged}\n\n${block}`;
  const trailing = `${letter.body}\n\n${block}   \n`;
  assert.equal(exactFooterSpans(stored, link).length, 1);
  assert.equal(exactFooterSpans(trailing, link)[0]?.text, block);
  assert.equal(cleanExactFooter(trailing, link).cleaned, letter.body);
  await redis.hset(HUNTER_OUTREACH_KEY, { "C-1113": JSON.stringify(record("C-1113", stored)) });
  const listed = await runFooterScan({ mode: "dry-run" });
  assert.equal(listed.matches[0]?.kind, "exact");
  assert.equal(listed.wrote, false);
  const written = await runFooterScan({ mode: "write" });
  assert.equal(written.applied, 1);
  const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-1113")) ?? "{}") as OutreachRecord;
  assert.equal(
    saved.drafts?.["1"]?.body,
    aged.replace(/\n\n---$/, ""),
  );
  assert.equal(saved.drafts?.["1"]?.body?.includes("Unsubscribe"), false);
  assert.equal(saved.drafts?.["1"]?.body?.includes("---"), false);
});

test("each Phone-era commit stores a full footer, and a fragment is not exact", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  for (const row of COMMIT_STORED_FOOTERS) {
    const cardId = `c-${row.sha}`;
    const link = unsubscribeUrl(cardId);
    assert.ok(link, row.sha);
    const block = commitStoredFooter(row.sha, link);
    assert.ok(block.includes("Phone: +1 403 823 0506"), row.sha);
    assert.ok(block.includes("programme by Unearth Self"), row.sha);
    assert.ok(block.includes("<br>"), row.sha);
    assert.ok(block.includes("<a href="), row.sha);
    assert.ok(block.length > 189, row.sha);
    if (row.sha === "650af14") assert.ok(block.startsWith("Sent by Christopher Mair"), row.sha);
    const stored = `${letter.body}\n\n${block}`;
    const found = exactFooterSpans(stored, link);
    assert.equal(found.length, 1, row.sha);
    assert.equal(found[0]?.text, block, row.sha);
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [cardId]: JSON.stringify(record(cardId, stored)),
    });
  }
  const report = await runFooterScan({ mode: "write" });
  assert.equal(report.applied, COMMIT_STORED_FOOTERS.length);
  for (const row of COMMIT_STORED_FOOTERS) {
    const cardId = `c-${row.sha}`;
    const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, cardId)) ?? "{}") as OutreachRecord;
    const body = saved.drafts?.["1"]?.body ?? "";
    assert.equal(body, letter.body, row.sha);
    assert.equal(footerIsShaped(body), false, row.sha);
    assert.equal(body.includes("<br>"), false, row.sha);
    assert.equal(body.includes("<a href"), false, row.sha);
    assert.equal(body.includes("Phone:"), false, row.sha);
    assert.equal(body.includes("programme by"), false, row.sha);
    assert.equal(report.matches.find((item) => item.cardId === cardId)?.kind, "exact", row.sha);
  }

  const link = unsubscribeUrl("C-fragment");
  assert.ok(link);
  const notice = historicalFooters(link).find((item) => item.id === "notice-here-html");
  assert.ok(notice);
  const fragment = `${letter.body}\n\nChristopher Mair<br>Founding Partner<br>Phone: +1 403 823 0506<br>not a stored line<br>${notice.text}`;
  assert.ok(exactFooterSpans(fragment, link).length > 0);
  assert.equal(exactFooterSpans(fragment, link).some((span) => span.text === fragment.slice(letter.body.length)), false);
  await redis.hset(HUNTER_OUTREACH_KEY, { "C-fragment": JSON.stringify(record("C-fragment", fragment)) });
  const listed = await runFooterScan({ mode: "dry-run" });
  const partial = listed.matches.find((item) => item.cardId === "C-fragment");
  assert.equal(partial?.kind, "near");
  const written = await runFooterScan({ mode: "write" });
  assert.equal(written.matches.find((item) => item.cardId === "C-fragment")?.kind, "near");
  const kept = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-fragment")) ?? "{}") as OutreachRecord;
  assert.equal(kept.drafts?.["1"]?.body, fragment);
});

test("the bare anchor footer is an exact span and write removes it", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const link = unsubscribeUrl("C-bare");
  assert.ok(link);
  const letter = noHookLetter(company("C-bare"));
  assert.ok(letter);
  const block = historicalFooters(link).find((item) => item.id === "bare-anchor-block");
  assert.ok(block);
  assert.match(block.text, /<a href="[^"]+">unsubscribe<\/a>\nunsubscribe: /);
  const stored = `${letter.body}\n\n${block.text}`;
  await redis.hset(HUNTER_OUTREACH_KEY, { "C-bare": JSON.stringify(record("C-bare", stored)) });
  const report = await runFooterScan({ mode: "write" });
  assert.equal(report.matches[0]?.kind, "exact");
  assert.equal(report.matches[0]?.spans[0]?.text, block.text);
  const saved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-bare")) ?? "{}") as OutreachRecord;
  assert.equal(saved.drafts?.["1"]?.body, letter.body);
  assert.equal(footerIsShaped(saved.drafts?.["1"]?.body ?? ""), false);
});

test("Unsubscribe and the solicitation line each make a closing block, and one mention does not", () => {
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const close = "\nKind regards,\nChris";
  assert.equal(letter.body.endsWith("Kind regards,\nChris"), true);
  const unsubscribeOnly = `${letter.body}${close.replace("Kind regards,\nChris", "")}Unsubscribe`;
  assert.equal(footerIsShaped(`${letter.body}\n\nUnsubscribe`), true);
  assert.equal(footerIsShaped(`${letter.body}\n\n${OUTREACH_SOLICITATION_LINE}`), true);
  assert.equal(storedFooterReason(`${letter.body}\n\nUnsubscribe`), STORED_FOOTER_REASON);
  assert.equal(
    storedFooterReason(`${letter.body}\n\n${OUTREACH_SOLICITATION_LINE}`),
    STORED_FOOTER_REASON,
  );
  const prose = letter.body.replace(
    "\nKind regards,\nChris",
    "\nYou can unsubscribe whenever you like.\n\nKind regards,\nChris",
  );
  assert.equal(footerIsShaped(prose), false);
  assert.equal(footerMarkerSpans(prose).some((span) => span.text.toLowerCase() === "unsubscribe"), true);
  assert.equal(footerIsShaped(unsubscribeOnly), true);
});

test("a save that lands after the scan read is kept", async () => {
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const stored = `${letter.body}\n\n${unsubscribeBlock(link)}`;
  const savedLetter = `${letter.body}\n\nAda saved a new closing paragraph.`;
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  hashes.set(HUNTER_OUTREACH_KEY, {
    "C-1113": JSON.stringify(record("C-1113", stored)),
  });
  const redis = {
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
      const snap = { ...(hashes.get(key) ?? {}) };
      const raw = snap["C-1113"];
      if (key === HUNTER_OUTREACH_KEY && raw) {
        const parsed = JSON.parse(raw) as OutreachRecord;
        if (parsed.drafts?.["1"]?.body?.includes(unsubscribeBlock(link))) {
          hashes.set(key, { ...snap, "C-1113": JSON.stringify(record("C-1113", savedLetter)) });
        }
      }
      return snap;
    },
  };
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const report = await runFooterScan({ mode: "write" });
  assert.equal(report.applied, 0);
  assert.equal(report.skippedChanged, 1);
  const kept = JSON.parse(hashes.get(HUNTER_OUTREACH_KEY)?.["C-1113"] ?? "{}") as OutreachRecord;
  assert.equal(kept.drafts?.["1"]?.body, savedLetter);
});
