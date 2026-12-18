import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, describe, test } from "node:test";
import { SEED_COMPANIES } from "../data/leads.ts";
import {
  COUNTRY_HOLD_REASON,
  companyCountry,
  countryHoldReason,
} from "../data/hunter-profile.ts";
import { readApolloOrganization } from "./apollo.ts";
import { predraftBlock } from "./coco-predraft.ts";
import { contactReadyFiledToday, countContactReadyGain } from "./hunter-cap.ts";
import { CAMPAIGN_SPLIT, ownCountryDecision, phaseOneCountry } from "./hunter-campaign.ts";
import { handleCardRead, qualifyingFailures } from "./hunter-outreach.ts";
import { companiesOnDesk, leadOnDesk } from "./lead-card-view.ts";
import { companiesForLeadCounts } from "./lead-list.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import type { Company } from "./lead-score.ts";
import { redisLockStore } from "./redis-fake.ts";
import type { GmailSender } from "./gmail-sender.ts";
import { outreachSendRefusal, sendOutreachCurrent, sendOutreachNow } from "./outreach-send.ts";

const TODAY = "2026-12-02";

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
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
    async eval(_script: string, keys: string[] = [], args: string[] = []) {
      return lock.release(keys, args);
    },
    async del(key: string) {
      values.delete(key);
      return 1;
    },
    async hset(key: string, field: string, value: string) {
      const hash = hashes.get(key) ?? {};
      hash[field] = value;
      hashes.set(key, hash);
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async rpush() {
      return 1;
    },
  };
  return redis;
}

function card(partial: Partial<Company> & { id: string }): Company {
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
    timingScore: 0,
    status: partial.status ?? "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    review: partial.review ?? "approved",
    hunterScore: partial.hunterScore ?? 70,
    filedOn: partial.filedOn ?? TODAY,
    enrichment: partial.enrichment ?? "enriched",
    contactSource: "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    pipeline: "",
    pipelineOn: "",
    isTestCard: partial.isTestCard,
    holdReason: partial.holdReason,
  };
}

function sender(): GmailSender & { calls: number } {
  return {
    accountEmail: "chris@badlandsbootcamp.com",
    googleSub: "google-sub-1",
    calls: 0,
    async sendRaw() {
      this.calls += 1;
      throw new Error("sendRaw must not run");
    },
  };
}

describe("country hold", { concurrency: 1 }, () => {
  const previousWrite = process.env.HUNTER_WRITE_TOKEN;
  before(() => {
    process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
  });
  after(() => {
    if (previousWrite == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previousWrite;
    useRedisClientForTests(null);
  });
  afterEach(() => {
    useRedisClientForTests(null);
  });

  test("a blank Apollo country is not backfilled from the search", () => {
    for (const searched of ["Canada", "United States"] as const) {
      const org = readApolloOrganization(
        { id: `blank-${searched}`, name: "Blank Place", primary_domain: "blank.example" },
        searched,
      );
      assert.equal(org?.country, "");
      assert.equal(org?.place, "");
      assert.equal(ownCountryDecision(org ?? {}), "hold");
    }
    const printed = readApolloOrganization(
      { id: "org-de", name: "Berlin Co", primary_domain: "berlin.example", country: "Germany", city: "Berlin" },
      "Canada",
    );
    assert.equal(printed?.country, "Germany");
    assert.equal(ownCountryDecision(printed ?? {}), "outside");
    const own = readApolloOrganization(
      { id: "org-ca", name: "Own Co", primary_domain: "own.example", country: "Canada", city: "Halifax", state: "Nova Scotia" },
      "United States",
    );
    assert.equal(own?.country, "Canada");
    assert.equal(ownCountryDecision(own ?? {}), "keep");
  });

  test("blank, unknown, and other countries are held, and Canada and the United States are not", () => {
    assert.equal(phaseOneCountry("", "", "canada"), false);
    assert.equal(phaseOneCountry("", "", "us"), false);
    assert.equal(phaseOneCountry("unknown", "", "canada"), false);
    assert.equal(phaseOneCountry("elsewhere", "", "us"), false);
    assert.equal(phaseOneCountry("Germany", "Berlin", "canada"), false);
    assert.equal(phaseOneCountry("Canada", "Halifax", "canada"), true);
    assert.equal(phaseOneCountry("United States", "Denver", "us"), true);

    const blank = card({ id: "blank", place: "", city: "Elsewhere", domain: "blank.example", email: "ada@blank.example" });
    const unknown = card({ id: "unknown", place: "unknown", city: "Elsewhere", domain: "unknown.example", email: "ada@unknown.example" });
    const germany = card({ id: "de", place: "Berlin, Germany", city: "Elsewhere", domain: "berlin.example", email: "ada@berlin.example" });
    const canada = card({ id: "ca", place: "Calgary, Alberta, Canada" });
    const states = card({ id: "us", place: "Denver, United States", city: "Elsewhere", domain: "denver.example", email: "ada@denver.example" });

    for (const held of [blank, unknown, germany]) {
      assert.equal(countryHoldReason(held), COUNTRY_HOLD_REASON);
      assert.equal(leadOnDesk(held), false);
      assert.equal(predraftBlock(held, new Map(), [], TODAY), "notOnDesk");
      assert.equal(qualifyingFailures(held, null, [], TODAY).includes(COUNTRY_HOLD_REASON), true);
    }
    for (const kept of [canada, states]) {
      assert.equal(countryHoldReason(kept), null);
      assert.equal(leadOnDesk(kept), true);
      assert.equal(predraftBlock(kept, new Map(), [], TODAY), "");
      assert.equal(qualifyingFailures(kept, null, [], TODAY).includes(COUNTRY_HOLD_REASON), false);
    }

    const listed = companiesOnDesk([blank, unknown, germany, canada, states]);
    assert.deepEqual(listed.map((item) => item.id), ["ca", "us"]);
    const counted = companiesForLeadCounts([
      blank,
      unknown,
      germany,
      canada,
      states,
      card({ id: "test", isTestCard: true }),
    ]);
    assert.deepEqual(counted.map((item) => item.id), ["ca", "us"]);
    assert.match(readFileSync(new URL("./desk-store.ts", import.meta.url), "utf8"), /companiesForLeadCounts\(companies\)/);

    const ready = [blank, canada];
    assert.equal(contactReadyFiledToday(ready, TODAY), 1);
    assert.equal(countContactReadyGain([], ready), 1);
  });

  test("spellings that already resolve to Canada or the United States still pass", () => {
    const passing = [
      "Canada",
      "canadian",
      "Halifax, NS",
      "Calgary, Alberta",
      "United States",
      "USA",
      "U.S.",
      "San Jose, CA",
      "Denver, CO",
    ];
    for (const place of passing) {
      const named = companyCountry({ place });
      assert.ok(named === "Canada" || named === "United States", place);
      assert.equal(countryHoldReason({ place }), null, place);
      assert.equal(ownCountryDecision({ country: "", place }), "keep", place);
    }
    for (const place of ["Canada", "United States", "USA", "U.S."]) {
      assert.equal(phaseOneCountry(place, "", "canada"), true, place);
    }
    assert.equal(companyCountry({ city: "Calgary" }), "Canada");
    assert.equal(companyCountry({ city: "Edmonton" }), "Canada");
    assert.equal(companyCountry({ city: "Red Deer" }), "Canada");
    assert.equal(countryHoldReason({ place: "CA" }), COUNTRY_HOLD_REASON);
    assert.equal(phaseOneCountry("CA", "", "canada"), true);
    assert.equal(companyCountry({ country: "CA" }), "Canada");
    assert.equal(companyCountry({ state: "CA" }), "United States");
    assert.deepEqual(CAMPAIGN_SPLIT, { canada: 38, us: 10 });
  });

  test("fixture cards keep the country the city already gives them", () => {
    const held = SEED_COMPANIES.filter((company) => countryHoldReason(company));
    assert.equal(held.length, 0);
    assert.equal(SEED_COMPANIES.length, 30);
  });

  test("the qualifying route, predraft, and Send leave a held card out and leave a Canada card in", async () => {
    const canada = card({ id: "card-ca" });
    const held = card({
      id: "card-held",
      org: "Quiet Co",
      domain: "quiet.example",
      email: "ada@quiet.example",
      emailSource: "https://quiet.example/contact",
      sourceUrl: "https://quiet.example/about",
      place: "",
      city: "Elsewhere",
    });
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [canada, held] });

    const response = await handleCardRead(new URL("https://www.unearthself.xyz/api/hunter/read?view=qualifying"));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { cards: { id: string }[]; skipped: Record<string, number> };
    assert.deepEqual(body.cards.map((item) => item.id), ["card-ca"]);
    assert.equal(body.skipped[COUNTRY_HOLD_REASON], 1);
    assert.equal(predraftBlock(held, new Map(), [], TODAY), "notOnDesk");
    assert.equal(predraftBlock(canada, new Map(), [], TODAY), "");

    const heldRefusal = await outreachSendRefusal({ cardId: held.id, touch: 1, contentHash: "unused" });
    assert.equal(heldRefusal.reason, COUNTRY_HOLD_REASON);
    const canadaRefusal = await outreachSendRefusal({ cardId: canada.id, touch: 1, contentHash: "unused" });
    assert.notEqual(canadaRefusal.reason, COUNTRY_HOLD_REASON);

    const mailbox = sender();
    const single = await sendOutreachNow({
      cardId: held.id,
      touch: 1,
      contentHash: "unused",
      sender: mailbox,
      actor: "test",
    });
    const all = await sendOutreachCurrent({ cardId: held.id, touch: 1, sender: mailbox, actor: "test" });
    assert.equal(single.ok, false);
    assert.equal(single.reason, COUNTRY_HOLD_REASON);
    assert.equal(all.ok, false);
    assert.equal(all.reason, COUNTRY_HOLD_REASON);
    assert.equal(mailbox.calls, 0);
    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(stored?.companies.length, 2);
  });
});
