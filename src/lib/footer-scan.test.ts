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
  unsubscribeHtml,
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

test("a leftover signatory after the sign-off is refused, and the same words above it are not", () => {
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const text = letter.body;
  assert.equal(text.endsWith("Kind regards,\nChris"), true);
  const close = "\nKind regards,\nChris";

  function ended(tail: string) {
    return `${text}${tail.startsWith("\n") ? "" : "\n"}${tail}`;
  }

  const plain = [
    "Christopher Mair",
    "Founding Partner",
    "+1 (403) 823 0506",
    "unearthself.xyz",
    "chris@badlandsbootcamp.com",
  ].join("\n");
  const alone = [
    "Christopher Mair",
    "Chris Mair",
    "Christopher Mair, Founding Partner",
    "Founding Partner",
    "+1 (403) 823 0506",
    "+1 403 823 0506",
    "403-823-0506",
    "Phone: +1 403 823 0506",
    "phone: +1 (403) 823 0506",
    "tel:+14038230506",
    "unearthself.xyz",
    "https://unearthself.xyz",
    "https://www.unearthself.xyz",
    "WWW.UNEARTHself.XYZ",
    "chris@badlandsbootcamp.com",
    "Email: chris@badlandsbootcamp.com",
  ];
  for (const line of [plain, ...alone]) {
    const body = ended(line);
    assert.equal(storedFooterReason(body), STORED_FOOTER_REASON, line.slice(0, 60));
  }
  const phoneLabel = ended("Phone: +1 403 823 0506");
  assert.equal(footerIsShaped(phoneLabel), true);
  const barePhone = ended("+1 (403) 823 0506");
  assert.equal(footerIsShaped(barePhone), false);
  assert.equal(storedFooterReason(barePhone), STORED_FOOTER_REASON);

  const spaced = ended(
    "\n  CHRISTOPHER   MAIR  \n\tfounding   partner\n  PHONE:  +1  (403)  823-0506  \n  HTTPS://WWW.UNEARTHself.XYZ/ \n  Chris@BadlandsBootcamp.com",
  );
  assert.equal(footerIsShaped(spaced), false);
  assert.equal(storedFooterReason(spaced), STORED_FOOTER_REASON);
  const nbsp = ended("Christopher&nbsp;Mair");
  assert.equal(storedFooterReason(nbsp), STORED_FOOTER_REASON);
  const shouted = ended("kind regards,\nCHRIS\n\nchristopher mair").replace(close, "");
  assert.equal(footerIsShaped(shouted), false);
  assert.equal(storedFooterReason(shouted), STORED_FOOTER_REASON);

  const html = ended("<p>Christopher Mair</p><p>Founding Partner</p><p>+1 (403) 823 0506</p><p>unearthself.xyz</p>");
  assert.equal(footerIsShaped(html), false);
  assert.equal(storedFooterReason(html), STORED_FOOTER_REASON);
  const htmlCase = ended("<DIV>CHRISTOPHER MAIR</DIV><DIV> founding partner </DIV>");
  assert.equal(footerIsShaped(htmlCase), false);
  assert.equal(storedFooterReason(htmlCase), STORED_FOOTER_REASON);
  const htmlBreaks = ended('Christopher Mair<br>Founding Partner<br><a href="https://unearthself.xyz">unearthself.xyz</a>');
  assert.equal(footerIsShaped(htmlBreaks), true);
  assert.equal(storedFooterReason(htmlBreaks), STORED_FOOTER_REASON);

  assert.equal(storedFooterReason(text), null);
  assert.equal(storedFooterReason(`${text}\n`), null);
  assert.equal(storedFooterReason(text.replace(close, "\nKind regards,\nChristopher\n\n---")), null);
  assert.equal(storedFooterReason(text.replace(close, "\nKind regards,\nChristopher\nFounding Partner")), null);
  assert.equal(storedFooterReason(text.replace(close, "\nChristopher\nFounding Partner")), null);
  assert.equal(storedFooterReason(text.replace(close, "\nKind regards,\nChristopher\nFounding  Partner")), STORED_FOOTER_REASON);
  assert.equal(storedFooterReason(`${text}\n\nI can do Tuesday.`), null);
  assert.equal(storedFooterReason(`${text}\n\nThe evenings end at Basecamp.`), null);

  const above = [
    ["phone", "Phone: +1 403 823 0506"],
    ["url", "https://northwind.example/offsite"],
    ["title", "Founding Partner"],
    ["basecamp", "Basecamp"],
    ["site", "https://unearthself.xyz"],
  ] as const;
  for (const [name, line] of above) {
    const body = text.replace(close, `\n${line}${close}`);
    assert.equal(line.length > 0, true, name);
    assert.equal(footerIsShaped(body), false, name);
    assert.equal(storedFooterReason(body), null, name);
  }
});

test("every historical footer and the current footer are still refused", () => {
  const link = unsubscribeUrl("C-1113");
  assert.ok(link);
  const letter = noHookLetter(company("C-1113"));
  assert.ok(letter);
  const formats = historicalFooters(link);
  assert.equal(formats.length, 64);
  for (const format of formats) {
    assert.equal(storedFooterReason(`${letter.body}\n\n${format.text}`), STORED_FOOTER_REASON, format.id);
  }
  for (const current of [unsubscribePlain(link), unsubscribeHtml(link), unsubscribeBlock(link)]) {
    assert.equal(storedFooterReason(`${letter.body}\n\n${current}`), STORED_FOOTER_REASON);
  }
});

test("dry run lists signatory-only card ids, and write mode leaves them and omits the field", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const letter = noHookLetter(company("C-clean"));
  assert.ok(letter);
  const link = unsubscribeUrl("C-old");
  const bothLink = unsubscribeUrl("C-both");
  assert.ok(link);
  assert.ok(bothLink);
  const signatory = `${letter.body}\n\nChristopher Mair\n+1 (403) 823 0506\nunearthself.xyz`;
  const html = `${letter.body}\n<p>Christopher Mair</p><p>chris@badlandsbootcamp.com</p>`;
  const above = letter.body.replace("\nKind regards,\nChris", "\n+1 (403) 823 0506\nhttps://unearthself.xyz\nFounding Partner\nBasecamp\n\nKind regards,\nChris");
  const fields: Record<string, string> = {
    "C-clean": JSON.stringify(record("C-clean", letter.body)),
    "C-above": JSON.stringify(record("C-above", above)),
    "C-sign": JSON.stringify(record("C-sign", signatory)),
    "C-html": JSON.stringify(record("C-html", html)),
    "C-old": JSON.stringify(record("C-old", `${letter.body}\n\n${unsubscribeBlock(link)}`)),
    "C-edit-clean": JSON.stringify(record("C-edit-clean", signatory, letter.body)),
    "C-edit-dirty": JSON.stringify(record("C-edit-dirty", letter.body, signatory)),
    "C-both": JSON.stringify(record("C-both", `${letter.body}\n\n${unsubscribeBlock(bothLink)}`, html)),
  };
  await redis.hset(HUNTER_OUTREACH_KEY, fields);
  const before = await redis.hgetall(HUNTER_OUTREACH_KEY);
  const listed = await runFooterScan({ mode: "dry-run", listSignatoryOnly: true });
  assert.equal(listed.wrote, false);
  assert.deepEqual(await redis.hgetall(HUNTER_OUTREACH_KEY), before);
  assert.deepEqual(listed.signatoryOnly, { count: 4, cardIds: ["C-both", "C-edit-dirty", "C-html", "C-sign"] });
  assert.equal(JSON.stringify(listed.signatoryOnly).includes("Christopher"), false);
  assert.equal(JSON.stringify(listed.signatoryOnly).includes("403"), false);
  assert.equal(listed.matches.some((item) => item.cardId === "C-sign"), false);
  assert.equal(listed.matches.some((item) => item.cardId === "C-old"), true);
  assert.equal(listed.matches.some((item) => item.cardId === "C-both" && item.field === "body"), true);

  const hidden = await runFooterScan({ mode: "dry-run" });
  assert.equal("signatoryOnly" in hidden, false);

  const written = await runFooterScan({ mode: "write", listSignatoryOnly: true });
  assert.equal("signatoryOnly" in written, false);
  assert.deepEqual(Object.keys(written), ["mode", "wrote", "matches", "applied", "skippedChanged"]);
  assert.equal(written.mode, "write");
  const signKept = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-sign")) ?? "{}") as OutreachRecord;
  assert.equal(signKept.drafts?.["1"]?.body, signatory);
  const htmlKept = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-html")) ?? "{}") as OutreachRecord;
  assert.equal(htmlKept.drafts?.["1"]?.body, html);
  const oldSaved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-old")) ?? "{}") as OutreachRecord;
  assert.equal(oldSaved.drafts?.["1"]?.body, letter.body);
  const bothSaved = JSON.parse((await redis.hget(HUNTER_OUTREACH_KEY, "C-both")) ?? "{}") as OutreachRecord;
  assert.equal(bothSaved.drafts?.["1"]?.body, letter.body);
  assert.equal(bothSaved.drafts?.["1"]?.editedBody, html);
});
