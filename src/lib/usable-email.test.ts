import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import { countryHoldReason } from "../data/hunter-profile.ts";
import { selectNeedsResearchCompanies, selectPredraftCompanies } from "./coco-predraft.ts";
import { handleHunterRead } from "./hunter-read.ts";
import { companiesOnDesk } from "./lead-card-view.ts";
import { companiesForLeadCounts } from "./lead-list.ts";
import { edmontonToday, type Company } from "./lead-score.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { countHeldNoEmail, hasUsableEmail, HELD_NO_EMAIL_LABEL, leadsForCounts } from "./usable-email.ts";

const CARDS = "c".repeat(32);
const today = edmontonToday();

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? `${partial.id}.example`,
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "Research card from Hunter. Public pages show: Distributed or high-performing team.",
    whySources: partial.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
    hook:
      partial.hook === undefined
        ? {
            text: "The about page names a leadership offsite.",
            sourceUrl: "https://northwind.example/about",
            sourceDate: "2026-11-01",
            kind: "offsite",
          }
        : partial.hook,
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "People Lead",
    email: partial.email ?? `ada@${partial.id}.example`,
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
    hunterScore: partial.hunterScore ?? 80,
    filedOn: partial.filedOn ?? today,
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    cocoDraft: partial.cocoDraft ?? "pending",
    cardFlags: partial.cardFlags,
    isTestCard: partial.isTestCard,
    emailMx: partial.emailMx,
  };
}

function fixture() {
  return [
    company({ id: "mailed" }),
    company({ id: "blank", email: "" }),
    company({ id: "spaces", email: "   " }),
    company({ id: "flagged-blank", email: "", cardFlags: ["Apollo email not verified"] }),
    company({ id: "flagged-mail", email: "ada@flagged-mail.example", cardFlags: ["Apollo email not verified"] }),
    company({ id: "staff-blank", email: "", isTestCard: true }),
    company({ id: "both", email: "", place: "Berlin, Germany", city: "Elsewhere" }),
    company({ id: "abroad", email: "ada@abroad.example", place: "Berlin, Germany", city: "Elsewhere" }),
  ];
}

function memoryRedis() {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, Record<string, string>>();
  return {
    async get<T>(key: string): Promise<T | null> {
      return values.has(key) ? (values.get(key) as T) : null;
    },
    async set(key: string, value: unknown) {
      values.set(key, value);
      return "OK";
    },
    async hgetall(key: string) {
      return hashes.get(key) ?? {};
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
  };
}

test("hasUsableEmail is blank and whitespace only", () => {
  assert.equal(hasUsableEmail({ email: "ada@northwind.example" }), true);
  assert.equal(hasUsableEmail({ email: "" }), false);
  assert.equal(hasUsableEmail({ email: "   " }), false);
  assert.equal(hasUsableEmail({ email: null }), false);
  assert.equal(hasUsableEmail({}), false);
});

test("blank emails stay stored and leave the desk list, the counts, and predraft", () => {
  const previous = process.env.HUNTER_WRITE_TOKEN;
  process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
  try {
    const book = fixture();
    const listed = companiesOnDesk(book);
    const counted = leadsForCounts(book);
    const predraft = selectPredraftCompanies(book, new Map(), [], today);
    const research = selectNeedsResearchCompanies(book, new Map(), [], today);
    const both = book.find((card) => card.id === "both");

    assert.equal(countryHoldReason(both ?? {}), "country-unconfirmed");
    assert.equal(hasUsableEmail(both ?? {}), false);
    assert.deepEqual(
      listed.map((card) => card.id),
      ["mailed"],
    );
    assert.equal(listed.some((card) => card.id === "both" || card.id === "abroad"), false);
    assert.deepEqual(
      counted.map((card) => card.id),
      ["mailed", "flagged-mail"],
    );
    assert.deepEqual(
      companiesForLeadCounts(book).map((card) => card.id),
      ["mailed", "flagged-mail"],
    );
    assert.equal(countHeldNoEmail(book), 4);
    assert.deepEqual(
      predraft.map((card) => card.id),
      ["mailed"],
    );
    assert.equal(research.some((card) => card.email.trim() === ""), false);
    assert.equal(predraft.some((card) => card.id === "both" || card.id === "abroad"), false);
    assert.equal(book.length, 8);
    assert.equal(both?.email, "");
    assert.equal(both?.place, "Berlin, Germany");
    assert.equal(book.find((card) => card.id === "blank")?.email, "");
    assert.equal(book.find((card) => card.id === "flagged-blank")?.email, "");
    assert.equal(book.find((card) => card.id === "flagged-mail")?.email, "ada@flagged-mail.example");
    assert.equal(hasUsableEmail(book.find((card) => card.id === "flagged-mail") ?? {}), true);
  } finally {
    if (previous == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previous;
  }
});

test("the leads desk shows one Held: no email count", () => {
  const page = readFileSync(new URL("../routes/admin.leads.tsx", import.meta.url), "utf8");
  const counts = readFileSync(new URL("./desk-store.ts", import.meta.url), "utf8");
  const list = readFileSync(new URL("./lead-list.ts", import.meta.url), "utf8");
  assert.equal(HELD_NO_EMAIL_LABEL, "Held: no email");
  // CO-10 (§7.3): the count is the "Held, no email" tile, still wrapped in data-held-no-email.
  const tiles = readFileSync(new URL("../components/desk/DeskTiles.tsx", import.meta.url), "utf8");
  assert.equal(page.includes("heldNoEmail={rows ? heldNoEmail : null}"), true);
  assert.equal(page.includes("countHeldNoEmail"), true);
  assert.equal(tiles.includes('data-held-no-email="count"'), true);
  assert.equal(counts.includes("companiesForLeadCounts(companies)"), true);
  assert.equal(list.includes("leadsForCounts(companies)"), true);
});

describe("Coco qualifying route", () => {
  const previousWrite = process.env.HUNTER_WRITE_TOKEN;
  const previousCards = process.env.HUNTER_CARDS_TOKEN;

  afterEach(() => {
    useRedisClientForTests(null);
    if (previousWrite == null) delete process.env.HUNTER_WRITE_TOKEN;
    else process.env.HUNTER_WRITE_TOKEN = previousWrite;
    if (previousCards == null) delete process.env.HUNTER_CARDS_TOKEN;
    else process.env.HUNTER_CARDS_TOKEN = previousCards;
  });

  test("blank emails are absent from the draft list, stay stored, and are counted once", async () => {
    process.env.HUNTER_WRITE_TOKEN = "w".repeat(32);
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    const book = fixture();
    const redis = memoryRedis();
    useRedisClientForTests(redis as unknown as LeadsRedis);
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: book });

    const response = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read?view=qualifying&limit=50", {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      total: number;
      heldNoEmail: number;
      cards: { id: string; email: string }[];
      skipped: Record<string, number>;
    };
    assert.deepEqual(
      body.cards.map((card) => card.id),
      ["mailed"],
    );
    assert.equal(body.total, 1);
    assert.equal(body.cards[0]?.email, "ada@mailed.example");
    assert.equal(body.cards.some((card) => card.id === "both" || card.id === "abroad"), false);
    assert.equal(body.heldNoEmail, 4);
    assert.equal(body.skipped["email-blank"], 0);
    assert.equal(body.skipped["apollo-unverified"], 1);
    assert.equal(body.skipped["country-unconfirmed"], 1);
    assert.equal(body.cards.some((card) => !card.email.trim()), false);

    const stored = await redis.get<{ companies: Company[] }>(LEADS_KEY);
    assert.equal(stored?.companies.length, 8);
    assert.equal(stored?.companies.find((card) => card.id === "both")?.email, "");
    assert.equal(stored?.companies.find((card) => card.id === "both")?.place, "Berlin, Germany");
    assert.equal(stored?.companies.find((card) => card.id === "abroad")?.email, "ada@abroad.example");
    assert.equal(stored?.companies.find((card) => card.id === "blank")?.email, "");
    assert.equal(stored?.companies.find((card) => card.id === "spaces")?.email, "   ");
    assert.equal(stored?.companies.find((card) => card.id === "flagged-mail")?.email, "ada@flagged-mail.example");

    const one = await handleHunterRead(
      new Request("https://www.unearthself.xyz/api/hunter/read?view=card&id=blank", {
        headers: { authorization: `Bearer ${CARDS}` },
      }),
    );
    assert.equal(one.status, 200);
    const card = (await one.json()) as { card: { id: string; email: string } };
    assert.equal(card.card.id, "blank");
    assert.equal(card.card.email, "");
  });
});
