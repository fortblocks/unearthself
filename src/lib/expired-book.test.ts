import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { hasBuyerContact } from "./hunter-cap.ts";
import { edmontonToday } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";
import {
  LEADS_KEY,
  emptyBook,
  useRedisClientForTests,
  type LeadsRedis,
} from "./leads-book.ts";
import { HUNTER_KEY } from "./leads-hunter.ts";
import { handleHunterRead } from "./hunter-read.ts";
import { ExpiredBookCounts as ExpiredBookBlock } from "./expired-book-view.ts";
import {
  EXPIRED_WINDOW_14,
  EXPIRED_WINDOW_30,
  countExpiredBook,
  filedInEdmontonDays,
  type ExpiredBookCard,
  type ExpiredBookCounts,
} from "./expired-book.ts";

const TODAY = "2026-12-01";
const FIXTURE_NAME = "Jordan Blake";
const FIXTURE_EMAIL = "jordan.blake@acme.example";
const FIXTURE_ORG = "Acme Alpine";
const FIXTURE_DOMAIN = "acme.example";
const FIXTURE_TITLE = "Head of People";
const FIXTURE_ID = "person-1";
const PUBLIC_NAME = "Mina Cho";
const PUBLIC_EMAIL = "mina.cho@northwind.example";
const PERSONAL = [
  FIXTURE_NAME,
  FIXTURE_EMAIL,
  FIXTURE_ORG,
  FIXTURE_DOMAIN,
  FIXTURE_TITLE,
  FIXTURE_ID,
  PUBLIC_NAME,
  PUBLIC_EMAIL,
  "Calgary",
  "Seattle",
  "Berlin",
  "northwind.example",
  "Ada North",
  "ada@range.example",
  "Old Mill",
  "oldmill.example",
  "Range Co",
  "range.example",
];

function shift(iso: string, days: number) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year!, (month ?? 1) - 1, (day ?? 1) + days))
    .toISOString()
    .slice(0, 10);
}

function expired(over: Partial<ExpiredBookCard> = {}): ExpiredBookCard {
  return {
    review: "expired-unreviewed",
    buyerName: "",
    buyerTitle: "",
    email: "",
    emailSource: "",
    place: "",
    city: "Elsewhere",
    ...over,
  };
}

function verifiedApollo(over: Partial<ExpiredBookCard> = {}): ExpiredBookCard {
  return expired({
    buyerName: FIXTURE_NAME,
    buyerTitle: FIXTURE_TITLE,
    email: FIXTURE_EMAIL,
    emailSource: "Apollo",
    contactSource: "Apollo",
    apolloPersonId: FIXTURE_ID,
    apolloEmailStatus: "verified",
    place: "Calgary, Canada",
    city: "Calgary",
    ...over,
  });
}

function contactInput(card: ExpiredBookCard) {
  return {
    buyerName: card.buyerName ?? "",
    buyerTitle: card.buyerTitle ?? "",
    email: card.email ?? "",
    emailSource: card.emailSource ?? "",
    contactSource: card.contactSource,
    apolloPersonId: card.apolloPersonId,
    apolloEmailStatus: card.apolloEmailStatus,
  };
}

function assertCountsOnly(value: unknown) {
  assert.equal(Array.isArray(value), false);
  assert.equal(value !== null && typeof value === "object", true);
  const text = JSON.stringify(value);
  assert.equal(/[^\s@]+@[^\s@]+\.[^\s@]+/.test(text), false);
  for (const needle of PERSONAL)
    assert.equal(text.includes(needle), false, needle);
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    assert.equal(/^[A-Za-z0-9]+$/.test(key), true, key);
    if (typeof child === "number") {
      assert.equal(Number.isInteger(child) && child >= 0, true, key);
      continue;
    }
    assertCountsOnly(child);
  }
}

function countIn(html: string, key: string) {
  const match = new RegExp(`data-count="${key}"[^>]*>(\\d+)<`).exec(html);
  assert.ok(match, key);
  return Number(match[1]);
}

test("expired count is every expired-unreviewed card in the book", () => {
  const old = shift(TODAY, -40);
  const cards = [
    expired({ filedOn: old }),
    expired({
      filedOn: shift(TODAY, -8),
      cocoDraft: "checked",
    } as ExpiredBookCard),
    expired({ filedOn: TODAY, review: "unreviewed" }),
    expired({ filedOn: TODAY, review: "approved" }),
    expired({ filedOn: TODAY, review: "skipped" }),
    verifiedApollo({ filedOn: old, review: "approved" }),
    { review: "expired-unreviewed", filedOn: shift(TODAY, -3) },
  ];
  const counts = countExpiredBook(cards, TODAY);
  assert.equal(counts.expired, 3);
  assert.equal(counts.last30Days, 2);
  assert.equal(old < shift(TODAY, -EXPIRED_WINDOW_30), true);
});

test("verified email count uses hasBuyerContact", () => {
  const verified = verifiedApollo({ filedOn: TODAY });
  const guessed = verifiedApollo({
    filedOn: TODAY,
    apolloEmailStatus: "guessed",
  });
  const noPerson = verifiedApollo({ filedOn: TODAY, apolloPersonId: "" });
  const role = verifiedApollo({ filedOn: TODAY, buyerName: "People Team" });
  const oneName = verifiedApollo({ filedOn: TODAY, buyerName: "Jordan" });
  const blankSource = verifiedApollo({ filedOn: TODAY, emailSource: "" });
  const published = expired({
    filedOn: TODAY,
    buyerName: PUBLIC_NAME,
    buyerTitle: "People Lead",
    email: PUBLIC_EMAIL,
    emailSource: "https://northwind.example/team",
    contactSource: "Public page",
    place: "Seattle, WA",
    city: "Elsewhere",
  });
  const noUrl = expired({
    ...published,
    emailSource: "the team page",
  });
  assert.equal(hasBuyerContact(contactInput(verified)), true);
  assert.equal(hasBuyerContact(contactInput(guessed)), false);
  assert.equal(hasBuyerContact(contactInput(noPerson)), false);
  assert.equal(hasBuyerContact(contactInput(role)), false);
  assert.equal(hasBuyerContact(contactInput(oneName)), false);
  assert.equal(hasBuyerContact(contactInput(blankSource)), false);
  assert.equal(hasBuyerContact(contactInput(published)), true);
  assert.equal(hasBuyerContact(contactInput(noUrl)), false);
  const counts = countExpiredBook(
    [
      verified,
      guessed,
      noPerson,
      role,
      oneName,
      blankSource,
      published,
      noUrl,
      expired({ filedOn: TODAY }),
    ],
    TODAY,
  );
  assert.equal(counts.expired, 9);
  assert.equal(counts.verifiedEmail, 2);
  assert.equal(counts.verifiedEmailRegion.ca, 1);
  assert.equal(counts.verifiedEmailRegion.us, 1);
  assert.equal(counts.verifiedEmailRegion.other, 0);
});

test("last 14 Edmonton days include today through 13 days ago and exclude the 14th", () => {
  assert.equal(EXPIRED_WINDOW_14, 14);
  const inside = shift(TODAY, -(EXPIRED_WINDOW_14 - 1));
  const outside = shift(TODAY, -EXPIRED_WINDOW_14);
  assert.equal(inside, "2026-11-18");
  assert.equal(outside, "2026-11-17");
  assert.equal(filedInEdmontonDays(TODAY, TODAY, EXPIRED_WINDOW_14), true);
  assert.equal(filedInEdmontonDays(inside, TODAY, EXPIRED_WINDOW_14), true);
  assert.equal(filedInEdmontonDays(outside, TODAY, EXPIRED_WINDOW_14), false);
  assert.equal(
    filedInEdmontonDays(shift(TODAY, 1), TODAY, EXPIRED_WINDOW_14),
    false,
  );
  const counts = countExpiredBook(
    [
      expired({ filedOn: TODAY }),
      verifiedApollo({ filedOn: inside }),
      expired({ filedOn: outside }),
      verifiedApollo({ filedOn: outside, place: "Seattle, WA" }),
      expired({ filedOn: `${inside}T00:00:00.000Z` }),
      expired({ scoutBatch: inside }),
      expired({ filedOn: outside, scoutBatch: inside }),
    ],
    TODAY,
  );
  assert.equal(counts.expired, 7);
  assert.equal(counts.last14Days, 3);
  assert.equal(counts.verifiedEmailLast14Days, 1);
  assert.equal(counts.last30Days, 6);
  assert.equal(counts.verifiedEmailLast30Days, 2);
});

test("last 30 Edmonton days include today through 29 days ago and exclude the 30th", () => {
  assert.equal(EXPIRED_WINDOW_30, 30);
  const inside = shift(TODAY, -(EXPIRED_WINDOW_30 - 1));
  const outside = shift(TODAY, -EXPIRED_WINDOW_30);
  assert.equal(inside, "2026-11-02");
  assert.equal(outside, "2026-11-01");
  assert.equal(filedInEdmontonDays(inside, TODAY, EXPIRED_WINDOW_30), true);
  assert.equal(filedInEdmontonDays(outside, TODAY, EXPIRED_WINDOW_30), false);
  assert.equal(
    filedInEdmontonDays(shift(TODAY, -13), TODAY, EXPIRED_WINDOW_14),
    true,
  );
  const counts = countExpiredBook(
    [
      expired({ filedOn: inside }),
      verifiedApollo({
        filedOn: inside,
        place: "Berlin, Germany",
        city: "Elsewhere",
      }),
      expired({ filedOn: outside }),
      verifiedApollo({ filedOn: outside }),
      expired({ filedOn: "" }),
      expired({}),
    ],
    TODAY,
  );
  assert.equal(counts.expired, 6);
  assert.equal(counts.last30Days, 2);
  assert.equal(counts.verifiedEmailLast30Days, 1);
  assert.equal(counts.last14Days, 0);
  assert.equal(counts.verifiedEmailLast14Days, 0);
  assert.equal(counts.verifiedEmailRegion.other, 1);
});

function edmontonOffsetMinutes(instant: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Edmonton",
    timeZoneName: "shortOffset",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const name = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
  assert.ok(match, name);
  const sign = match[1] === "-" ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3] ?? 0));
}

/** 00:00 on an America/Edmonton calendar date, as a UTC instant. */
function edmontonMidnight(iso: string) {
  const utcMidnight = new Date(`${iso}T00:00:00.000Z`);
  const adjusted = new Date(
    utcMidnight.getTime() - edmontonOffsetMinutes(utcMidnight) * 60_000,
  );
  const midnight = new Date(
    utcMidnight.getTime() - edmontonOffsetMinutes(adjusted) * 60_000,
  );
  assert.equal(edmontonToday(midnight), iso);
  return midnight;
}

test("the 14-day and 30-day windows follow the America/Edmonton calendar date", () => {
  for (const [boundary, filed] of [
    ["2026-12-01", "2026-11-17"],
    ["2026-07-15", "2026-07-01"],
  ] as const) {
    const midnight = edmontonMidnight(boundary);
    const before = new Date(midnight.getTime() - 1);
    const previous = shift(boundary, -1);
    assert.equal(edmontonToday(before), previous);
    assert.equal(filedInEdmontonDays(filed, previous, EXPIRED_WINDOW_14), true);
    assert.equal(
      filedInEdmontonDays(filed, boundary, EXPIRED_WINDOW_14),
      false,
    );
    assert.equal(filedInEdmontonDays(filed, boundary, EXPIRED_WINDOW_30), true);
    const open = countExpiredBook(
      [verifiedApollo({ filedOn: filed })],
      previous,
    );
    const shut = countExpiredBook(
      [verifiedApollo({ filedOn: filed })],
      boundary,
    );
    assert.equal(open.last14Days, 1);
    assert.equal(open.verifiedEmailLast14Days, 1);
    assert.equal(open.last30Days, 1);
    assert.equal(shut.last14Days, 0);
    assert.equal(shut.verifiedEmailLast14Days, 0);
    assert.equal(shut.last30Days, 1);
    assert.equal(edmontonOffsetMinutes(before) < 0, true);
    assert.equal(before.toISOString().slice(0, 10), boundary);
    assert.notEqual(edmontonToday(before), before.toISOString().slice(0, 10));
  }

  const stillYesterday = new Date(
    edmontonMidnight("2026-12-01").getTime() - 60_000,
  );
  assert.equal(stillYesterday.toISOString().slice(0, 10), "2026-12-01");
  assert.equal(edmontonToday(stillYesterday), "2026-11-30");
  const utcDay = countExpiredBook(
    [
      expired({ filedOn: "2026-12-01" }),
      verifiedApollo({ filedOn: "2026-11-30" }),
    ],
    edmontonToday(stillYesterday),
  );
  assert.equal(utcDay.expired, 2);
  assert.equal(utcDay.last14Days, 1);
  assert.equal(utcDay.verifiedEmailLast14Days, 1);
  assert.equal(utcDay.last30Days, 1);
});

test("archived count is expired cards with archivedOn set", () => {
  const counts = countExpiredBook(
    [
      expired({ filedOn: TODAY, archivedOn: "2026-11-20" }),
      verifiedApollo({ filedOn: TODAY, archivedOn: "2026-11-02" }),
      expired({ filedOn: TODAY, archivedOn: "" }),
      expired({ filedOn: TODAY, archivedOn: "   " }),
      verifiedApollo({ filedOn: TODAY }),
      expired({ filedOn: TODAY, review: "skipped", archivedOn: "2026-11-20" }),
      verifiedApollo({
        filedOn: TODAY,
        review: "approved",
        archivedOn: "2026-11-20",
      }),
    ],
    TODAY,
  );
  assert.equal(counts.expired, 5);
  assert.equal(counts.archived, 2);
  assert.equal(counts.verifiedEmail, 2);
  assert.equal(counts.verifiedEmailArchived, 1);
});

test("region split is Canada, the United States, and other", () => {
  const counts = countExpiredBook(
    [
      expired({ filedOn: TODAY, place: "Halifax, NS" }),
      expired({ filedOn: TODAY, city: "Calgary" }),
      expired({ filedOn: TODAY, place: "Vancouver, British Columbia" }),
      verifiedApollo({
        filedOn: TODAY,
        place: "Seattle, WA",
        city: "Elsewhere",
      }),
      expired({ filedOn: TODAY, place: "Vancouver, Washington" }),
      expired({ filedOn: TODAY, place: "Albuquerque, New Mexico" }),
      verifiedApollo({
        filedOn: TODAY,
        place: "Berlin, Germany",
        city: "Elsewhere",
      }),
      expired({ filedOn: TODAY, place: "Mexico City, Mexico" }),
      expired({ filedOn: TODAY, place: "", city: "Elsewhere" }),
      verifiedApollo({
        filedOn: TODAY,
        review: "unreviewed",
        place: "Seattle, WA",
      }),
    ],
    TODAY,
  );
  assert.equal(counts.expired, 9);
  assert.equal(counts.region.ca, 3);
  assert.equal(counts.region.us, 3);
  assert.equal(counts.region.other, 3);
  assert.equal(
    counts.region.ca + counts.region.us + counts.region.other,
    counts.expired,
  );
  assert.equal(counts.verifiedEmail, 2);
  assert.equal(counts.verifiedEmailRegion.ca, 0);
  assert.equal(counts.verifiedEmailRegion.us, 1);
  assert.equal(counts.verifiedEmailRegion.other, 1);
  assert.equal(
    counts.verifiedEmailRegion.ca +
      counts.verifiedEmailRegion.us +
      counts.verifiedEmailRegion.other,
    counts.verifiedEmail,
  );
});

test("counting does not change the cards", () => {
  const cards = [
    verifiedApollo({
      filedOn: TODAY,
      archivedOn: "2026-11-01",
      buyerName: FIXTURE_NAME,
    }),
  ];
  const before = JSON.stringify(cards);
  countExpiredBook(cards, TODAY);
  assert.equal(JSON.stringify(cards), before);
});

test("the dashboard counts block is numbers only", () => {
  const cards = [
    verifiedApollo({
      filedOn: TODAY,
      archivedOn: "2026-11-20",
      org: FIXTURE_ORG,
      domain: FIXTURE_DOMAIN,
      id: "card-jordan",
    } as ExpiredBookCard),
    expired({
      filedOn: shift(TODAY, -20),
      place: "Berlin, Germany",
      buyerName: PUBLIC_NAME,
      email: PUBLIC_EMAIL,
      org: "Northwind Example",
    } as ExpiredBookCard),
    expired({
      filedOn: shift(TODAY, -40),
      review: "unreviewed",
      buyerName: "Ada North",
      email: "ada@northwind.example",
    }),
  ];
  const counts = countExpiredBook(cards, TODAY);
  assertCountsOnly(counts);
  assert.equal(counts.expired, 2);
  assert.equal(counts.verifiedEmail, 1);
  assert.equal(counts.archived, 1);
  assert.equal(counts.verifiedEmailArchived, 1);
  assert.equal(counts.last14Days, 1);
  assert.equal(counts.last30Days, 2);
  const html = renderToStaticMarkup(
    createElement(ExpiredBookBlock, { counts }),
  );
  assert.equal(html.includes('data-expired-book="counts"'), true);
  assert.equal(html.includes("Expired cards"), true);
  assert.equal(countIn(html, "expired"), counts.expired);
  assert.equal(countIn(html, "verifiedEmail"), counts.verifiedEmail);
  assert.equal(countIn(html, "archived"), counts.archived);
  assert.equal(
    countIn(html, "verifiedEmailArchived"),
    counts.verifiedEmailArchived,
  );
  assert.equal(countIn(html, "last14Days"), counts.last14Days);
  assert.equal(countIn(html, "last30Days"), counts.last30Days);
  assert.equal(
    countIn(html, "verifiedEmailLast14Days"),
    counts.verifiedEmailLast14Days,
  );
  assert.equal(
    countIn(html, "verifiedEmailLast30Days"),
    counts.verifiedEmailLast30Days,
  );
  assert.equal(countIn(html, "region-ca"), counts.region.ca);
  assert.equal(countIn(html, "region-us"), counts.region.us);
  assert.equal(countIn(html, "region-other"), counts.region.other);
  assert.equal(countIn(html, "verified-ca"), counts.verifiedEmailRegion.ca);
  assert.equal(countIn(html, "verified-us"), counts.verifiedEmailRegion.us);
  assert.equal(
    countIn(html, "verified-other"),
    counts.verifiedEmailRegion.other,
  );
  assert.equal(/[^\s@]+@[^\s@]+\.[^\s@]+/.test(html), false);
  for (const needle of PERSONAL)
    assert.equal(html.includes(needle), false, needle);
  assert.equal(html.includes("Ada North"), false);
  assert.equal(html.includes("ada@northwind.example"), false);
  assert.equal(html.includes("card-jordan"), false);
  const page = readFileSync(
    new URL("../routes/admin.leads.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(page.includes("countExpiredBook(rows, today)"), true);
  // CO-10 (§7.3): the Expired cards tile replaces the sentence; it still renders every count.
  assert.equal(page.includes("expired={expiredBook}"), true);
});

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  return {
    writes: 0,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      this.writes += 1;
      values.set(key, value);
      lock.keep(key, opts);
      return "OK";
    },
    async del() {
      this.writes += 1;
      return 1;
    },
    async incr() {
      this.writes += 1;
      return 1;
    },
    async decr() {
      this.writes += 1;
      return 0;
    },
    async incrby() {
      this.writes += 1;
      return 0;
    },
    async expire() {
      return 1;
    },
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      this.writes += 1;
      return lock.release(keys, args);
    },
    async lpush() {
      this.writes += 1;
      return 1;
    },
    async ltrim() {
      this.writes += 1;
      return "OK";
    },
    async lrange() {
      return [];
    },
  };
}

test("GET /api/hunter/read expiredBook is the whole book and counts only", async () => {
  const redis = memoryRedis();
  const today = edmontonToday();
  const cards = [
    {
      ...verifiedApollo({ filedOn: today, archivedOn: "2026-11-20" }),
      id: "C-verified",
      org: FIXTURE_ORG,
      domain: FIXTURE_DOMAIN,
      source: "hunter" as const,
    },
    {
      ...expired({
        filedOn: shift(today, -40),
        place: "Berlin, Germany",
        city: "Elsewhere",
        buyerName: PUBLIC_NAME,
        buyerTitle: "",
        email: PUBLIC_EMAIL,
        emailSource: "",
      }),
      id: "C-old",
      org: "Old Mill",
      domain: "oldmill.example",
      source: "hunter" as const,
    },
    {
      ...expired({
        review: "unreviewed",
        filedOn: today,
        buyerName: "Ada North",
        email: "ada@range.example",
      }),
      id: "C-open",
      org: "Range Co",
      domain: "range.example",
      source: "hunter" as const,
    },
  ];
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: cards });
  await redis.set(HUNTER_KEY, {
    paused: false,
    callsOn: today,
    callsToday: 0,
    filedOn: today,
    filedToday: 0,
  });
  const writesAfterSeed = redis.writes;
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const previous = process.env.HUNTER_READ_TOKEN;
  process.env.HUNTER_READ_TOKEN = "read-token-test";
  try {
    const denied = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read"),
    );
    assert.equal(denied.status, 401);
    assert.equal(
      JSON.stringify(await denied.json()).includes("expiredBook"),
      false,
    );
    const ok = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read", {
        headers: { authorization: "Bearer read-token-test" },
      }),
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    const body = (await ok.json()) as {
      expiredBook: ExpiredBookCounts;
      cards: unknown[];
    };
    const expected = countExpiredBook(cards, today);
    assert.deepEqual(body.expiredBook, expected);
    assert.equal(body.expiredBook.expired, 2);
    assert.equal(body.expiredBook.verifiedEmail, 1);
    assert.equal(body.expiredBook.archived, 1);
    assert.equal(body.expiredBook.last14Days, 1);
    assert.equal(body.expiredBook.last30Days, 1);
    assert.equal(body.expiredBook.region.ca, 1);
    assert.equal(body.expiredBook.region.other, 1);
    assertCountsOnly(body.expiredBook);
    const paged = await handleHunterRead(
      new Request("https://unearthself.example/api/hunter/read?limit=1", {
        headers: { authorization: "Bearer read-token-test" },
      }),
    );
    const page = (await paged.json()) as {
      expiredBook: ExpiredBookCounts;
      cards: unknown[];
      total: number;
    };
    assert.equal(page.cards.length, 1);
    assert.equal(page.total >= 2, true);
    assert.deepEqual(page.expiredBook, expected);
    assert.equal(redis.writes, writesAfterSeed);
  } finally {
    useRedisClientForTests(null);
    if (previous == null) delete process.env.HUNTER_READ_TOKEN;
    else process.env.HUNTER_READ_TOKEN = previous;
  }
});

test("a staff test card is left out of every expired book count", () => {
  const live = verifiedApollo({ filedOn: TODAY });
  const testCard = verifiedApollo({
    filedOn: TODAY,
    archivedOn: TODAY,
    email: "staff-test@example.com",
    isTestCard: true,
  });
  const counts = countExpiredBook([live, testCard], TODAY);
  assert.deepEqual(counts, countExpiredBook([live], TODAY));
  assert.equal(counts.expired, 1);
  assert.equal(counts.verifiedEmail, 1);
  assert.equal(counts.archived, 0);
  assert.equal(countExpiredBook([testCard], TODAY).expired, 0);
  const counted = countExpiredBook([{ ...testCard, isTestCard: false }], TODAY);
  assert.equal(counted.expired, 1);
  assert.equal(counted.verifiedEmail, 1);
  assert.equal(counted.archived, 1);
  assert.equal(counted.region.ca, 1);
});
