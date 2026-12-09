import assert from "node:assert/strict";
import test from "node:test";
import type { Company } from "./lead-score.ts";
import {
  LEADS_KEY,
  LEADS_LOCK_KEY,
  LEADS_REMOVED_KEY,
  acquireBookLock,
  emptyBook,
  mergeSavedCompanies,
  releaseBookLock,
  replaceLeadsCompaniesBook,
  importLeadsCompaniesBook,
  saveBook,
  saveLeadsCompanyBook,
  useRedisClientForTests,
  type LeadsBook,
  type LeadsRedis,
} from "./leads-book.ts";
import { CONSENT_LOG_REMOVAL_REFUSED } from "./consent-conflict.ts";
import { useConsentClockForTests } from "./lead-consent-clock.ts";
import { redisLockStore } from "./redis-fake.ts";

function card(id: string, domain: string, extra: Partial<Company> = {}): Company {
  return {
    id,
    org: extra.org ?? id,
    domain,
    source: "hunter",
    review: extra.review ?? "unreviewed",
    archivedOn: extra.archivedOn,
    status: "watch",
    ...extra,
  } as Company;
}

function book(companies: Company[], extra: Partial<LeadsBook> = {}): LeadsBook {
  return { ...emptyBook(), ...extra, companies };
}

function memoryRedis(now: () => number = () => 0, onLock?: (values: Map<string, unknown>) => void) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values, now);
  return {
    values,
    async get<T>(key: string): Promise<T | null> {
      if (!lock.unexpired(key)) return null;
      return values.get(key) as T;
    },
    async set(key: string, value: unknown, opts?: { nx?: true; ex?: number }) {
      if (opts?.nx && lock.unexpired(key)) return null;
      if (opts?.nx && key === LEADS_LOCK_KEY && onLock) onLock(values);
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

function canadaConsent() {
  return {
    country: "Canada" as const,
    emailSource: "Apollo",
    checkedOn: "2026-12-01",
    noUnsolicitedStatement: "yes" as const,
    roleFit: "People Lead books the offsite.",
  };
}

function coloradoConsent() {
  return { country: "United States" as const, state: "Colorado" };
}

function stampedCanada() {
  return {
    ...canadaConsent(),
    recordedAt: "2026-12-02T15:00:00.000Z",
    writer: "desk@unearthself.xyz",
    history: [
      {
        country: "United States" as const,
        state: "Texas",
        recordedAt: "2026-12-01T15:00:00.000Z",
        writer: "archer",
      },
    ],
  };
}

function staleIncoming() {
  return {
    ...coloradoConsent(),
    recordedAt: "2026-11-01T00:00:00.000Z",
    writer: "stale-tab",
    history: [] as [],
  };
}

async function storedCard(redis: ReturnType<typeof memoryRedis>, id: string) {
  const saved = await redis.get<LeadsBook>(LEADS_KEY);
  return saved?.companies.find((company) => company.id === id);
}

function ids(value: unknown) {
  const companies = (value as LeadsBook | null)?.companies ?? [];
  return companies.map((company) => company.id).sort();
}

test("replacing the key with a stale snapshot drops a card; the union keeps both", () => {
  const base = [card("base", "base.example")];
  const afterHunter = [...base, card("filed", "filed.example")];
  const staleWriter = [...base, card("archer", "archer.example")];
  const replaced = staleWriter;
  assert.equal(replaced.some((company) => company.id === "filed"), false);
  const kept = mergeSavedCompanies(afterHunter, staleWriter, []);
  assert.deepEqual(kept.companies.map((company) => company.id).sort(), ["archer", "base", "filed"]);
});

test("two saves that each read the old book both keep their new cards", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, book([card("base", "base.example")]));
    await Promise.all([
      saveBook(book([card("base", "base.example"), card("filed-a", "a.example")])),
      saveBook(book([card("base", "base.example"), card("filed-b", "b.example")])),
    ]);
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["base", "filed-a", "filed-b"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a staff delete stays deleted when a stale book still contains the card", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await saveBook(book([card("keep", "keep.example"), card("gone", "gone.example"), card("other", "other.example")]));
    await saveBook(book([card("keep", "keep.example"), card("other", "other.example")]), { removeIds: ["gone"] });
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["keep", "other"]);
    await saveBook(book([card("keep", "keep.example"), card("gone", "gone.example"), card("other", "other.example")]));
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["keep", "other"]);
    const removed = await redis.get<{ id: string; domain: string }[]>(LEADS_REMOVED_KEY);
    assert.equal(removed?.some((row) => row.id === "gone" && row.domain === "gone.example"), true);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a delete and a concurrent add both stick, and the deleted card does not come back", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await saveBook(book([card("keep", "keep.example"), card("gone", "gone.example")]));
    await Promise.all([
      saveBook(book([card("keep", "keep.example")]), { removeIds: ["gone"] }),
      saveBook(book([card("keep", "keep.example"), card("gone", "gone.example"), card("filed", "filed.example")])),
    ]);
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["filed", "keep"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a stale snapshot does not clear an archive stamp, and a release does", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    const archived = card("old", "old.example", { review: "expired-unreviewed", archivedOn: "2026-12-01" });
    await saveBook(book([archived]));
    await saveBook(book([
      card("old", "old.example", { review: "unreviewed" }),
      card("filed", "filed.example"),
    ]));
    const kept = (await redis.get<LeadsBook>(LEADS_KEY))?.companies ?? [];
    const old = kept.find((company) => company.id === "old");
    assert.equal(old?.archivedOn, "2026-12-01");
    assert.equal(old?.review, "expired-unreviewed");
    assert.equal(kept.some((company) => company.id === "filed"), true);
    await saveBook(
      book([card("old", "old.example", { review: "unreviewed" }), card("filed", "filed.example")]),
      { releaseArchiveIds: ["old"] },
    );
    const released = (await redis.get<LeadsBook>(LEADS_KEY))?.companies.find((company) => company.id === "old");
    assert.equal(released?.archivedOn, undefined);
    assert.equal(released?.review, "unreviewed");
    assert.equal(ids(await redis.get(LEADS_KEY)).includes("filed"), true);
  } finally {
    useRedisClientForTests(null);
  }
});

test("the read-back logs a filed id that is missing after the write", async () => {
  const redis = memoryRedis();
  const realSet = redis.set.bind(redis);
  redis.set = async (key, value, opts) => {
    if (key === LEADS_KEY && value && typeof value === "object") {
      const next = value as LeadsBook;
      return realSet(key, { ...next, companies: next.companies.filter((company) => company.id !== "filed") }, opts);
    }
    return realSet(key, value, opts);
  };
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const lines: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    lines.push(String(line ?? ""));
  };
  try {
    const saved = await saveBook(book([card("base", "base.example"), card("filed", "filed.example")]), {
      filed: [{ id: "filed", domain: "filed.example" }],
    });
    assert.equal(saved.missingFiled.length, 1);
    assert.equal(saved.missingFiled[0]?.domain, "filed.example");
    const logged = JSON.parse(lines.find((line) => line.includes("save-book-missing")) ?? "{}") as {
      missing?: { id: string; domain: string }[];
    };
    assert.deepEqual(logged.missing, [{ id: "filed", domain: "filed.example" }]);
    assert.equal(lines.some((line) => line.includes("@")), false);
    assert.deepEqual(ids(await redis.get(LEADS_KEY)), ["base"]);
  } finally {
    console.error = original;
    useRedisClientForTests(null);
  }
});

test("two concurrent acquirers, only one holds the lock", async () => {
  const redis = memoryRedis();
  const [first, second] = await Promise.all([
    acquireBookLock(redis as unknown as LeadsRedis, "owner-a"),
    acquireBookLock(redis as unknown as LeadsRedis, "owner-b"),
  ]);
  assert.equal(Number(first) + Number(second), 1);
  assert.equal(await redis.get(LEADS_LOCK_KEY), first ? "owner-a" : "owner-b");
});

test("a release by a non-owner does not free the lock", async () => {
  const redis = memoryRedis();
  assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "owner"), true);
  await releaseBookLock(redis as unknown as LeadsRedis, "other");
  assert.equal(await redis.get(LEADS_LOCK_KEY), "owner");
  await releaseBookLock(redis as unknown as LeadsRedis, "owner");
  assert.equal(await redis.get(LEADS_LOCK_KEY), null);
});

test("an expired lock can be taken again, and the old token cannot clear the new one", async () => {
  const clock = { now: 1_000 };
  const redis = memoryRedis(() => clock.now);
  assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "old"), true);
  clock.now += 15_000;
  assert.equal(await acquireBookLock(redis as unknown as LeadsRedis, "new"), true);
  assert.equal(await redis.get(LEADS_LOCK_KEY), "new");
  await releaseBookLock(redis as unknown as LeadsRedis, "old");
  assert.equal(await redis.get(LEADS_LOCK_KEY), "new");
  await releaseBookLock(redis as unknown as LeadsRedis, "new");
  assert.equal(await redis.get(LEADS_LOCK_KEY), null);
});

test("a stale admin tab saving a card keeps the stored consent record and does not shorten its history", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const stored = stampedCanada();
  const incoming = staleIncoming();
  try {
    await redis.set(LEADS_KEY, book([card("ada", "ada.example", { buyerTitle: "Director", consent: stored })]));
    // persistCard reads the desk card and saveLeadsCompany writes it through saveLeadsCompanyBook.
    const stale = card("ada", "ada.example", { buyerTitle: "People Lead" });
    assert.equal(stale.consent, undefined);
    const returned = await saveLeadsCompanyBook(stale);
    const kept = await storedCard(redis, "ada");
    assert.equal(kept?.buyerTitle, "People Lead");
    assert.deepEqual(kept?.consent, stored);
    assert.deepEqual(returned.companies.find((company) => company.id === "ada")?.consent, stored);
    await saveLeadsCompanyBook(card("ada", "ada.example", { buyerTitle: "Chief People Officer", consent: incoming }));
    const replaced = await storedCard(redis, "ada");
    assert.equal(replaced?.buyerTitle, "Chief People Officer");
    assert.deepEqual(replaced?.consent, stored);
    assert.equal(replaced?.consent?.history?.length, 1);
  } finally {
    useRedisClientForTests(null);
  }
});

test("replaceLeadsCompanies keeps a stored consent record and does not shorten its history", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const stored = stampedCanada();
  const incoming = staleIncoming();
  try {
    await redis.set(LEADS_KEY, book([card("ada", "ada.example", { buyerTitle: "Director", consent: stored })]));
    const stale = card("ada", "ada.example", { buyerTitle: "People Lead" });
    assert.equal(stale.consent, undefined);
    const returned = await replaceLeadsCompaniesBook([stale]);
    const kept = await storedCard(redis, "ada");
    assert.equal(kept?.buyerTitle, "People Lead");
    assert.deepEqual(kept?.consent, stored);
    assert.deepEqual(returned.companies.find((company) => company.id === "ada")?.consent, stored);
    await replaceLeadsCompaniesBook([card("ada", "ada.example", { buyerTitle: "Chief People Officer", consent: incoming })]);
    const replaced = await storedCard(redis, "ada");
    assert.equal(replaced?.buyerTitle, "Chief People Officer");
    assert.deepEqual(replaced?.consent, stored);
    assert.equal(replaced?.consent?.history?.length, 1);
  } finally {
    useRedisClientForTests(null);
  }
});

test("replace refuses the whole book when a dropped card has a consent log, and an empty log can go", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const logged = card("logged", "logged.example", {
    org: "Logged Co",
    consentConflicts: [
      {
        id: "c1",
        cardId: "logged",
        openedAt: "2026-12-04T18:00:00.000Z",
        findingId: "f",
        humanRecordedAt: "",
        humanHash: "h",
        fields: ["emailSource"],
        narrows: false,
        events: [],
      },
    ],
  });
  const clean = card("clean", "clean.example", { org: "Clean Co", consentConflicts: [], consentConfirmations: [], consentPendingReview: [] });
  const stay = card("stay", "stay.example", { org: "Stay Co" });
  try {
    await redis.set(LEADS_KEY, book([logged, clean, stay]));
    await assert.rejects(() => replaceLeadsCompaniesBook([stay]), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        `${CONSENT_LOG_REMOVAL_REFUSED} Nothing was saved. Logged Co.`,
      );
      assert.equal(
        error.message,
        "This card was not removed. Its consent conflict, confirmation, or pending-review log is still on file or could not be read. Nothing was saved. Logged Co.",
      );
      return true;
    });
    const kept = await redis.get<LeadsBook>(LEADS_KEY);
    assert.deepEqual(kept?.companies.map((company) => company.id).sort(), ["clean", "logged", "stay"]);
    assert.equal(kept?.companies.find((company) => company.id === "logged")?.consentConflicts?.length, 1);
    await replaceLeadsCompaniesBook([stay, logged]);
    const after = await redis.get<LeadsBook>(LEADS_KEY);
    assert.deepEqual(after?.companies.map((company) => company.id).sort(), ["logged", "stay"]);
  } finally {
    useRedisClientForTests(null);
  }
});

test("a conflict written between the replace check and the book lock is kept and nothing is saved", async () => {
  const raced = card("raced", "raced.example", { org: "Race Co" });
  const stay = card("stay", "stay.example", { org: "Stay Co" });
  const redis = memoryRedis(() => 0, (values) => {
    const stored = values.get(LEADS_KEY) as LeadsBook | undefined;
    values.set(
      LEADS_KEY,
      book((stored?.companies ?? []).map((company) =>
        company.id === raced.id
          ? {
              ...company,
              consentConflicts: [
                {
                  id: "race-conflict",
                  cardId: raced.id,
                  openedAt: "2026-12-04T18:00:00.000Z",
                  findingId: "f",
                  humanRecordedAt: "",
                  humanHash: "h",
                  fields: ["emailSource"],
                  narrows: false,
                  events: [],
                },
              ],
            }
          : company,
      )),
    );
  });
  useRedisClientForTests(redis as unknown as LeadsRedis);
  try {
    await redis.set(LEADS_KEY, book([raced, stay]));
    await assert.rejects(() => replaceLeadsCompaniesBook([stay]), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "This card was not removed. Its consent conflict, confirmation, or pending-review log is still on file or could not be read. Nothing was saved. Race Co.",
      );
      return true;
    });
    const kept = await redis.get<LeadsBook>(LEADS_KEY);
    assert.deepEqual(kept?.companies.map((company) => company.id).sort(), ["raced", "stay"]);
    assert.equal(kept?.companies.find((company) => company.id === "raced")?.consentConflicts?.[0]?.id, "race-conflict");
    assert.equal(kept?.companies.find((company) => company.id === "stay")?.org, "Stay Co");
  } finally {
    useRedisClientForTests(null);
  }
});

test("a desk save drops client evidence that is not an https email source", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
  const forged = {
    ...canadaConsent(),
    evidence: {
      emailSource: { pageUrl: "https://evil.example/team", apolloId: "forged-person" },
      roleFit: { pageUrl: "https://evil.example/role" },
    },
  };
  try {
    const imported = await importLeadsCompaniesBook(
      [card("ada", "ada.example", { org: "Ada Co", place: "Calgary, Alberta, Canada", city: "Calgary", consent: forged })],
      "desk@unearthself.xyz",
    );
    const stored = imported.companies.find((company) => company.id === "ada")?.consent;
    assert.equal(stored?.country, "Canada");
    assert.equal(stored?.evidence, undefined);
    assert.equal(JSON.stringify(stored).includes("forged-person"), false);
    assert.equal(JSON.stringify(stored).includes("evil.example"), false);
  } finally {
    useConsentClockForTests(null);
    useRedisClientForTests(null);
  }
});

test("a stale save keeps a stored consent record on an archived card and does not shorten its history", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const stored = stampedCanada();
  const incoming = staleIncoming();
  try {
    await redis.set(LEADS_KEY, book([card("old", "old.example", { review: "expired-unreviewed", archivedOn: "2026-12-01", consent: stored })]));
    await saveBook(book([card("old", "old.example", { review: "unreviewed", buyerTitle: "People Lead" })]));
    const kept = await storedCard(redis, "old");
    assert.equal(kept?.archivedOn, "2026-12-01");
    assert.equal(kept?.review, "expired-unreviewed");
    assert.equal(kept?.buyerTitle, "People Lead");
    assert.deepEqual(kept?.consent, stored);
    await saveBook(book([card("old", "old.example", { review: "unreviewed", consent: incoming })]));
    const replaced = await storedCard(redis, "old");
    assert.equal(replaced?.archivedOn, "2026-12-01");
    assert.equal(replaced?.review, "expired-unreviewed");
    assert.deepEqual(replaced?.consent, stored);
    assert.equal(replaced?.consent?.history?.length, 1);
  } finally {
    useRedisClientForTests(null);
  }
});

test("import into an empty book stamps server time and ignores a client or future stamp", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
  const forged = {
    ...canadaConsent(),
    recordedAt: "1999-01-01T00:00:00.000Z",
    writer: "client",
    history: [{ country: "United States" as const, state: "Ohio" }],
  };
  const placed = { place: "Calgary, Alberta, Canada", city: "Calgary" as const };
  try {
    const imported = await importLeadsCompaniesBook(
      [card("ada", "ada.example", { ...placed, consent: forged })],
      "desk@unearthself.xyz",
    );
    const stored = imported.companies.find((company) => company.id === "ada")?.consent;
    assert.equal(stored?.country, "Canada");
    assert.equal(stored && "recordedAt" in stored ? stored.recordedAt : undefined, "2026-12-04T18:00:00.000Z");
    assert.equal(stored && "writer" in stored ? stored.writer : undefined, "desk@unearthself.xyz");
    assert.equal(stored?.history, undefined);
    const future = {
      ...forged,
      recordedAt: "2999-01-01T00:00:00.000Z",
      writer: "chris@forged",
    };
    await redis.del(LEADS_KEY);
    const againEmpty = await importLeadsCompaniesBook(
      [card("future", "future.example", { ...placed, consent: future })],
      "desk@unearthself.xyz",
    );
    const futureStored = againEmpty.companies.find((company) => company.id === "future")?.consent;
    assert.equal(futureStored?.recordedAt, "2026-12-04T18:00:00.000Z");
    assert.notEqual(futureStored?.recordedAt, "2999-01-01T00:00:00.000Z");
    assert.equal(futureStored?.writer, "desk@unearthself.xyz");
    assert.notEqual(futureStored?.writer, "chris@forged");
    assert.equal(futureStored?.history, undefined);
    const kept = stampedCanada();
    await redis.set(LEADS_KEY, book([card("ada", "ada.example", { consent: kept })]));
    const again = await importLeadsCompaniesBook([card("ada", "ada.example", { consent: forged, buyerTitle: "Replaced" })]);
    assert.deepEqual(again.companies.find((company) => company.id === "ada")?.consent, kept);
    assert.equal((await storedCard(redis, "ada"))?.consent?.history?.length, 1);
    assert.notEqual((await storedCard(redis, "ada"))?.buyerTitle, "Replaced");
  } finally {
    useConsentClockForTests(null);
    useRedisClientForTests(null);
  }
});

test("a new card saved from the desk validates consent and stamps the server clock", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis as unknown as LeadsRedis);
  const forged = staleIncoming();
  try {
    await saveLeadsCompanyBook(
      card("ada", "ada.example", {
        place: "Denver, Colorado, United States",
        city: "Elsewhere",
        consent: forged,
      }),
      undefined,
      "desk@unearthself.xyz",
    );
    const stored = await storedCard(redis, "ada");
    assert.equal(stored?.consent?.country, "United States");
    assert.equal(stored?.consent && "state" in stored.consent ? stored.consent.state : "", "Colorado");
    assert.equal(typeof stored?.consent?.recordedAt, "string");
    assert.notEqual(stored?.consent?.recordedAt, forged.recordedAt);
    assert.equal(stored?.consent?.writer, "desk@unearthself.xyz");
    assert.equal(stored?.consent?.history, undefined);
  } finally {
    useRedisClientForTests(null);
  }
});

test("N9 N13 and N19 empty and unreadable consent logs stay stored and client entries are ignored", () => {
  const clientConflict = { id: "client" } as NonNullable<Company["consentConflicts"]>[number];
  const clientPending = { id: "pending" } as NonNullable<Company["consentPendingReview"]>[number];
  const clientConfirmation = { id: "confirm" } as NonNullable<Company["consentConfirmations"]>[number];
  const incoming = card("ada", "ada.example", {
    consentConflicts: [clientConflict],
    consentConfirmations: [clientConfirmation],
    consentPendingReview: [clientPending],
  });
  const empty = card("ada", "ada.example", { consentConflicts: [], consentConfirmations: [], consentPendingReview: [] });
  const kept = mergeSavedCompanies([empty], [incoming], []).companies[0];
  assert.deepEqual(kept?.consentConflicts, []);
  assert.deepEqual(kept?.consentConfirmations, []);
  assert.deepEqual(kept?.consentPendingReview, []);

  const unreadable = card("ada", "ada.example");
  (unreadable as { consentConflicts: unknown }).consentConflicts = "x";
  (unreadable as { consentConfirmations: unknown }).consentConfirmations = { length: 1 };
  const preserved = mergeSavedCompanies([unreadable], [incoming], []).companies[0];
  assert.equal((preserved as { consentConflicts?: unknown }).consentConflicts, "x");
  assert.deepEqual((preserved as { consentConfirmations?: unknown }).consentConfirmations, { length: 1 });
  assert.equal(preserved?.consentPendingReview, undefined);

  const stripped = mergeSavedCompanies([card("ada", "ada.example")], [incoming], []).companies[0];
  assert.equal(stripped?.consentConflicts, undefined);
  assert.equal(stripped?.consentConfirmations, undefined);
  assert.equal(stripped?.consentPendingReview, undefined);
});

const canadaLegal = {
  country: "Canada" as const,
  emailSource: "Apollo",
  checkedOn: "2026-12-01",
  noUnsolicitedStatement: "yes" as const,
  roleFit: "People Lead books team offsites.",
};
const placed = { place: "Calgary, Alberta, Canada", city: "Calgary" as const };

function pending(id: string, quote: string) {
  return {
    id,
    sourceUrl: "https://northwind.example/team",
    quote,
    checkedOn: "2026-12-01",
    recordedAt: "2026-12-02T15:00:00.000Z",
    writer: "archer" as const,
    narrows: false,
  };
}

test("M1b a new card drops client history, a client stamp, and a client pending list", () => {
  useConsentClockForTests(() => "2026-12-04T18:00:00.000Z");
  try {
    const forged = {
      ...canadaLegal,
      recordedAt: "1999-01-01T00:00:00.000Z",
      writer: "client",
      history: [{ country: "United States" as const, state: "Ohio" }],
    };
    const merged = mergeSavedCompanies(
      [],
      [card("ada", "ada.example", { ...placed, consent: forged, consentPendingReview: [pending("forged", "client quote")] })],
      [],
      { consentWriter: "desk@unearthself.xyz" },
    );
    const stored = merged.companies[0];
    assert.equal(stored?.consent?.recordedAt, "2026-12-04T18:00:00.000Z");
    assert.equal(stored?.consent?.writer, "desk@unearthself.xyz");
    assert.equal(stored?.consent?.history, undefined);
    assert.equal(stored?.consentPendingReview, undefined);
    const bare = mergeSavedCompanies(
      [],
      [card("bare", "bare.example", { consentPendingReview: [pending("forged", "client quote")] })],
      [],
    );
    assert.equal(bare.companies[0]?.consent, undefined);
    assert.equal(bare.companies[0]?.consentPendingReview, undefined);
  } finally {
    useConsentClockForTests(null);
  }
});

test("M3c an existing card with no consent does not take an incoming consent record", () => {
  const current = card("ada", "ada.example", { ...placed, buyerTitle: "Director" });
  const incoming = card("ada", "ada.example", { ...placed, buyerTitle: "People Lead", consent: { ...canadaLegal } });
  const merged = mergeSavedCompanies([current], [incoming], []);
  const stored = merged.companies[0];
  assert.equal(stored?.buyerTitle, "People Lead");
  assert.equal(stored?.consent, undefined);
});

test("M8 an existing card keeps its consent and its pending list when the incoming card replaces both", () => {
  const storedPending = [pending("real", "the page"), pending("second", "another page")];
  const storedConsent = { ...canadaLegal, recordedAt: "2026-12-02T15:00:00.000Z", writer: "desk@unearthself.xyz" };
  const current = card("ada", "ada.example", { ...placed, consent: storedConsent, consentPendingReview: storedPending });
  const incoming = card("ada", "ada.example", {
    ...placed,
    buyerTitle: "People Lead",
    consent: { ...canadaLegal, roleFit: "A different line.", recordedAt: "2099-01-01T00:00:00.000Z", writer: "client" },
    consentPendingReview: [pending("forged", "not the page")],
  });
  const merged = mergeSavedCompanies([current], [incoming], []);
  const stored = merged.companies[0];
  assert.equal(stored?.buyerTitle, "People Lead");
  assert.deepEqual(stored?.consent, storedConsent);
  assert.deepEqual(stored?.consentPendingReview, storedPending);
});

test("M11 an empty stored pending list drops an incoming one, and a stored list is not shortened", () => {
  const incomingPending = [pending("forged", "client quote")];
  const emptyStored = mergeSavedCompanies(
    [card("ada", "ada.example", placed)],
    [card("ada", "ada.example", { ...placed, consentPendingReview: incomingPending })],
    [],
  );
  assert.equal(emptyStored.companies[0]?.consentPendingReview, undefined);
  const storedPending = [pending("real", "the page"), pending("second", "another page")];
  const kept = mergeSavedCompanies(
    [card("ada", "ada.example", { ...placed, consentPendingReview: storedPending })],
    [card("ada", "ada.example", { ...placed, consentPendingReview: [] })],
    [],
  );
  assert.equal(kept.companies[0]?.consentPendingReview?.length, 2);
  assert.equal(kept.companies[0]?.consentPendingReview?.[0]?.id, "real");
});
