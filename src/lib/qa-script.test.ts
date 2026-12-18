import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, test } from "node:test";
import { approvedVariantCheck, fillApprovedVariant, NO_HOOK_VARIANT_IDS, STYLE_VARIANT_IDS } from "./coco-variants.ts";
import { humanizerCheck } from "./humanizer.ts";
import { handleHunterRead } from "./hunter-read.ts";
import { HUNTER_OUTREACH_KEY, cocoJoin, handleOutreach, unsubscribeUrl, type OutreachRecord } from "./hunter-outreach.ts";
import { QA_LOG_KEY } from "./hunter-config.ts";
import { wordCount } from "./lead-copy.ts";
import { emptyCoco, LeadCardActions, qaBadgeLabel } from "./lead-card-view.ts";
import { LEADS_KEY, emptyBook, useRedisClientForTests as setTestRedis, type LeadsRedis } from "./leads-book.ts";
import type { Company, LeadConsent } from "./lead-score.ts";
import { APPROVED_SEGMENTS, CONFIRMED_OUTBOUND_RULES } from "./outbound-rules.ts";
import { UNSUBSCRIBE_NOTICE, unsubscribePlain } from "./outreach-desk.ts";
import { redisLockStore } from "./redis-fake.ts";
import {
  qaLogLine,
  qaWordCountReason,
  readStoredQa,
  runQaScript,
  type QaCheckInput,
  type QaResult,
} from "./qa-script.ts";

const WRITE = "w".repeat(32);
const TODAY = "2026-12-18";
const COMPANY = "Northwind";
const FIRST = "Ada";
const LINK = "https://www.unearthself.xyz/u/card-token";
const CARDS = "c".repeat(32);
const ATOMIC_HOOK = "I saw your team got together with a couple of the other Vancouver studios for a charity softball game.";
const SOURCE_HOOK = "We had a blast at our charity softball game with the other studios.";

function rivers(count: number) {
  return Array.from({ length: count }, () => "river").join(" ");
}

function filled(variantId: string, hook?: string) {
  const letter = fillApprovedVariant(variantId, { company: COMPANY, firstName: FIRST, hook });
  assert.ok(letter, variantId);
  return letter;
}

function voicedLetter(variantId: string, lead: string, org = COMPANY, firstName = FIRST) {
  for (let count = 0; count < 80; count += 1) {
    const hook = count === 0 ? `${lead}.` : `${lead} ${rivers(count)}.`;
    const letter = fillApprovedVariant(variantId, { company: org, firstName, hook });
    if (!letter) continue;
    const words = wordCount(letter.body);
    if (words >= 120 && words <= 180) return { ...letter, hook, words };
  }
  throw new Error(`no ${variantId} letter in house voice for ${org}`);
}

function firstPersonLetter(variantId: string, org = COMPANY, firstName = FIRST) {
  return voicedLetter(variantId, "We kept our offsite short", org, firstName);
}

function lineage(query: string): NonNullable<Company["lineage"]> {
  return {
    method: "apollo-campaign",
    query,
    promptVersion: "v1",
    model: "",
    scoreVersion: "v1",
    signals: [],
    sourceUrl: "https://northwind.example/about",
    experimentId: "exp-1",
    axis: "",
    sampleFloor: 0,
  };
}

function segmentTags(segment: string): NonNullable<Company["segmentTags"]> {
  return { segment, titleClass: "people", sizeBand: "51-200", country: "Canada", fitBand: "strong" };
}

function direct(words: number) {
  for (let count = 1; count < 90; count += 1) {
    const hook = rivers(count);
    const letter = filled("us-v2-direct", hook);
    if (wordCount(letter.body) === words) return { ...letter, hook };
  }
  throw new Error(`no us-v2-direct letter of ${words} words`);
}

function consent(partial: Partial<Extract<LeadConsent, { country: "Canada" }>> = {}): LeadConsent {
  return {
    country: "Canada",
    emailSource: "https://northwind.example/team",
    checkedOn: "2026-12-01",
    noUnsolicitedStatement: "yes",
    roleFit: "Director of People for a team retreat",
    recordedAt: "2026-12-01T15:00:00.000Z",
    ...partial,
  };
}

function passInput(over: Partial<QaCheckInput> = {}): QaCheckInput {
  const letter = direct(120);
  return {
    today: TODAY,
    checkedAt: "2026-12-18T18:00:00.000Z",
    eventType: "drafted",
    sender: "chris@badlandsbootcamp.com",
    subject: letter.subject,
    body: letter.body,
    variantId: "us-v2-direct",
    experimentId: "exp-1",
    segment: "energy",
    companyName: COMPANY,
    domain: "northwind.example",
    email: "ada@northwind.example",
    cardId: "card-1",
    firstName: FIRST,
    hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01" },
    noFact: false,
    unsubscribeLink: LINK,
    consent: consent(),
    touches: 0,
    pipeline: "",
    cardEventTypes: [],
    draftWasSent: false,
    dnc: [],
    optOuts: [],
    hardBounces: [],
    sent: [],
    ...over,
  };
}

function rules(result: QaResult) {
  return result.failedRules;
}

function memoryRedis(options?: { rpush?: boolean }) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  const hashes = new Map<string, Record<string, string>>();
  const lists = new Map<string, string[]>();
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
    async lrange(key: string, start: number, stop: number) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop : stop;
      return list.slice(start, end + 1);
    },
    ...(options?.rpush === false
      ? {}
      : {
          async rpush(key: string, value: string) {
            const list = lists.get(key) ?? [];
            list.push(value);
            lists.set(key, list);
            return list.length;
          },
        }),
    hashes,
    lists,
  };
  return redis;
}

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? COMPANY,
    domain: partial.domain ?? "northwind.example",
    city: partial.city ?? "Calgary",
    industry: partial.industry ?? "energy",
    apolloIndustry: partial.apolloIndustry,
    sizeBand: partial.sizeBand ?? "80-800",
    sourceUrl: partial.sourceUrl ?? "https://northwind.example/about",
    why: partial.why ?? "The about page names a leadership offsite.",
    whySources: partial.whySources ?? [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: partial.buyerName ?? "Ada North",
    buyerTitle: partial.buyerTitle ?? "Director of People",
    email: partial.email ?? "ada@northwind.example",
    emailSource: partial.emailSource ?? "https://northwind.example/team",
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
    fitRating: partial.fitRating,
    hook: partial.hook,
    fieldSources: partial.fieldSources,
    filedOn: partial.filedOn ?? "2026-11-01",
    enrichment: partial.enrichment ?? "enriched",
    contactSource: partial.contactSource ?? "Public page",
    place: partial.place ?? "Calgary, Alberta, Canada",
    emailMx: partial.emailMx,
    cardFlags: partial.cardFlags,
    pipeline: partial.pipeline ?? "",
    pipelineOn: partial.pipelineOn ?? "",
    casl: partial.casl,
    caslStatus: partial.caslStatus,
    lineage: partial.lineage,
    signals: partial.signals,
    profileHits: partial.profileHits,
    hunterRegion: partial.hunterRegion,
    reviewedOn: partial.reviewedOn,
    consent: partial.consent ?? consent(),
    segmentTags:
      "segmentTags" in partial
        ? partial.segmentTags
        : {
            segment: "energy",
            titleClass: "people",
            sizeBand: "80-800",
            country: "Canada",
            fitBand: "strong",
          },
    replyWatch: partial.replyWatch,
  };
}

async function post(body: unknown, token = WRITE) {
  return handleOutreach(
    new Request("https://www.unearthself.xyz/api/hunter/outreach", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

type DraftPayload = {
  checked?: boolean;
  cocoDraft?: string | null;
  qa?: QaResult & { passed?: boolean };
};

function naturalLetter(variantId: string, hook: string, org = "Atomic Cartoons", firstName = FIRST) {
  const letter = fillApprovedVariant(variantId, { company: org, firstName, hook });
  assert.ok(letter, `${variantId} ${org}`);
  return letter;
}

async function postDraft(options: {
  id: string;
  variantId: string;
  subject: string;
  body: string;
  org?: string;
  hook?: Company["hook"] | null;
  noFact?: boolean;
}) {
  const redis = memoryRedis();
  setTestRedis(redis as unknown as LeadsRedis);
  const card = company({
    id: options.id,
    org: options.org ?? COMPANY,
    domain: `${options.id}.example`,
    email: `ada@${options.id}.example`,
    hook: options.hook ?? undefined,
  });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
  await redis.hset(HUNTER_OUTREACH_KEY, {
    [card.id]: JSON.stringify({
      cardId: card.id,
      touches: 0,
      events: [],
      queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      ...(options.noFact
        ? { researchedNoFact: { reason: "No usable fact.", checkedOn: "2026-12-01", at: "2026-12-01T00:00:00.000Z" } }
        : {}),
    }),
  });
  const response = await post({
    eventId: randomUUID(),
    cardId: card.id,
    type: "drafted",
    at: new Date().toISOString(),
    touch: 1,
    subject: options.subject,
    body: options.body,
    experimentId: "exp-1",
    variantId: options.variantId,
    checked: true,
  });
  return { response, redis, card };
}

async function readCard(id: string) {
  const response = await handleHunterRead(
    new Request(`https://www.unearthself.xyz/api/hunter/read?view=card&id=${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${CARDS}` },
    }),
  );
  assert.equal(response.status, 200, id);
  const payload = (await response.json()) as {
    view?: string;
    card?: { checked?: boolean; cocoDraft?: string | null; qa?: (QaResult & { passed?: boolean }) | null };
  };
  assert.equal(payload.view, "card");
  assert.ok(payload.card);
  return payload.card;
}

describe("deterministic QA script", { concurrency: 1 }, () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    previous.HUNTER_WRITE_TOKEN = process.env.HUNTER_WRITE_TOKEN;
    process.env.HUNTER_WRITE_TOKEN = WRITE;
  });

  afterEach(() => {
    setTestRedis(null);
    CONFIRMED_OUTBOUND_RULES.length = 0;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("a complete hooked draft passes all nine rules", () => {
    const result = runQaScript(passInput());
    assert.equal(result.status, "PASS");
    assert.deepEqual(result.failedRules, []);
    assert.deepEqual(result.reasons, []);
    assert.equal(result.checkedAt, "2026-12-18T18:00:00.000Z");
  });

  test("word-count bounds are 120 and 180", () => {
    assert.equal(qaWordCountReason(119), "House voice is 120 to 180 words. This is 119.");
    assert.equal(qaWordCountReason(120), null);
    assert.equal(qaWordCountReason(180), null);
    assert.equal(qaWordCountReason(181), "House voice is 120 to 180 words. This is 181.");
    for (const words of [120, 180] as const) {
      const letter = direct(words);
      const result = runQaScript(
        passInput({
          subject: letter.subject,
          body: letter.body,
          hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01" },
        }),
      );
      assert.equal(result.status, "PASS", String(words));
    }
    for (const words of [119, 181] as const) {
      const letter = direct(words);
      const result = runQaScript(
        passInput({
          subject: letter.subject,
          body: letter.body,
          hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01" },
        }),
      );
      assert.equal(result.status, "HOLD", String(words));
      assert.deepEqual(rules(result), ["Q8"]);
      assert.match(result.reasons[0]?.reason ?? "", new RegExp(`This is ${words}`));
    }
  });

  test("Q1 holds a recorded send and a bot send attempt", () => {
    const sent = runQaScript(passInput({ touches: 1 }));
    assert.deepEqual(rules(sent), ["Q1", "Q3"]);
    assert.match(sent.reasons.find((item) => item.rule === "Q1")?.reason ?? "", /was sent/);
    const bot = runQaScript(passInput({ cardEventTypes: ["send_approved"] }));
    assert.deepEqual(rules(bot), ["Q1"]);
    assert.match(bot.reasons[0]?.reason ?? "", /bot send was attempted/);
    for (const type of ["sent", "followup_sent", "send_withdrawn"] as const) {
      const result = runQaScript(passInput({ cardEventTypes: [type] }));
      assert.equal(result.status, "HOLD", type);
      assert.equal(result.failedRules.includes("Q1"), true, type);
    }
    const pipeline = runQaScript(passInput({ pipeline: "sent" }));
    assert.equal(pipeline.failedRules.includes("Q1"), true);
    const flagged = runQaScript(passInput({ draftWasSent: true }));
    assert.equal(flagged.failedRules.includes("Q1"), true);
  });

  test("Q2 accepts only the Badlands sender", () => {
    assert.equal(runQaScript(passInput({ sender: "Chris@BadlandsBootcamp.com" })).status, "PASS");
    const wrong = runQaScript(passInput({ sender: "chris@unearthself.xyz" }));
    assert.deepEqual(rules(wrong), ["Q2"]);
    assert.match(wrong.reasons[0]?.reason ?? "", /chris@badlandsbootcamp.com/);
    const gmail = runQaScript(passInput({ sender: "chris@gmail.com" }));
    assert.deepEqual(rules(gmail), ["Q2"]);
    assert.match(gmail.reasons[0]?.reason ?? "", /Gmail/);
    const missing = runQaScript(passInput({ sender: null }));
    assert.deepEqual(rules(missing), ["Q2"]);
    assert.match(missing.reasons[0]?.reason ?? "", /missing/);
  });

  test("Q3 holds suppression, a prior contact, a second contact, and Centric Software", () => {
    const dnc = runQaScript(
      passInput({
        dnc: [
          {
            domain: "northwind.example",
            email: "ada@northwind.example",
            reason: "dont-contact",
            addedOn: "2026-01-01",
            until: "never",
          },
        ],
      }),
    );
    assert.deepEqual(rules(dnc), ["Q3"]);
    assert.match(dnc.reasons[0]?.reason ?? "", /do-not-contact/);
    const opted = runQaScript(
      passInput({
        dnc: [
          {
            domain: "northwind.example",
            email: "ada@northwind.example",
            reason: "unsubscribe",
            addedOn: "2026-01-01",
            until: "never",
          },
        ],
      }),
    );
    assert.match(opted.reasons.map((item) => item.reason).join(" "), /opt-out/);
    const optOut = runQaScript(passInput({ optOuts: [{ cardId: "other", domain: "northwind.example", email: "" }] }));
    assert.deepEqual(rules(optOut), ["Q3"]);
    const bounce = runQaScript(
      passInput({ hardBounces: [{ cardId: "card-1", domain: "northwind.example", email: "ada@northwind.example" }] }),
    );
    assert.match(bounce.reasons[0]?.reason ?? "", /hard-bounce/);
    const again = runQaScript(passInput({ sent: [{ cardId: "card-1", domain: "northwind.example", email: "ada@northwind.example" }] }));
    assert.match(again.reasons.map((item) => item.reason).join(" "), /already contacted/);
    const second = runQaScript(
      passInput({ sent: [{ cardId: "other-card", domain: "northwind.example", email: "bea@northwind.example" }] }),
    );
    assert.match(second.reasons.map((item) => item.reason).join(" "), /Another contact/);
    const byName = runQaScript(passInput({ companyName: "Centric Software", domain: "example.com" }));
    assert.match(byName.reasons.map((item) => item.reason).join(" "), /Centric Software/);
    const byDomain = runQaScript(passInput({ domain: "news.centricsoftware.com" }));
    assert.equal(byDomain.failedRules.includes("Q3"), true);
    const unread = runQaScript(passInput({ listsUnreadable: true, sentHistoryUnreadable: true }));
    assert.match(unread.reasons.map((item) => item.reason).join(" "), /Suppression lists could not be read/);
    assert.match(unread.reasons.map((item) => item.reason).join(" "), /Sent history could not be read/);
  });

  test("Q4 requires a fresh hook, and a no-hook variant only with no usable fact", () => {
    const empty = runQaScript(passInput({ hook: { text: "", sourceUrl: "", sourceDate: "" } }));
    assert.equal(empty.failedRules.includes("Q4"), true);
    assert.match(empty.reasons.map((item) => item.reason).join(" "), /empty/);
    const noUrl = runQaScript(passInput({ hook: { text: direct(120).hook, sourceUrl: "northwind.example/news", sourceDate: "2026-06-01" } }));
    assert.match(noUrl.reasons.map((item) => item.reason).join(" "), /source URL/);
    const year = runQaScript(passInput({ hook: { text: direct(120).hook, sourceUrl: "https://northwind.example/news", sourceDate: "2025-12-18" } }));
    assert.equal(year.status, "PASS");
    const older = runQaScript(passInput({ hook: { text: direct(120).hook, sourceUrl: "https://northwind.example/news", sourceDate: "2025-12-17" } }));
    assert.deepEqual(rules(older), ["Q4"]);
    assert.match(older.reasons[0]?.reason ?? "", /older than one year/);
    const future = runQaScript(passInput({ hook: { text: direct(120).hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-12-19" } }));
    assert.match(future.reasons[0]?.reason ?? "", /future/);
    const letter = filled("us-v2-direct-nh");
    const bare = runQaScript(
      passInput({
        variantId: "us-v2-direct-nh",
        subject: letter.subject,
        body: letter.body,
        hook: null,
        noFact: false,
      }),
    );
    assert.deepEqual(rules(bare), ["Q4"]);
    assert.match(bare.reasons[0]?.reason ?? "", /no usable fact/);
    const marked = runQaScript(
      passInput({
        variantId: "us-v2-direct-nh",
        subject: letter.subject,
        body: letter.body,
        hook: null,
        noFact: true,
      }),
    );
    assert.equal(marked.status, "PASS");
  });

  test("Q5 requires an approved segment, experiment, and variant", () => {
    assert.equal(runQaScript(passInput({ segment: "" })).failedRules.includes("Q5"), true);
    assert.equal(runQaScript(passInput({ experimentId: "" })).failedRules.includes("Q5"), true);
    assert.equal(runQaScript(passInput({ variantId: "" })).failedRules.includes("Q5"), true);
    const badSegment = runQaScript(passInput({ segment: "retail" }));
    assert.match(badSegment.reasons.map((item) => item.reason).join(" "), /not an approved/);
    const badVariant = runQaScript(passInput({ variantId: "var-a" }));
    assert.match(badVariant.reasons.map((item) => item.reason).join(" "), /not an approved/);
    for (const segment of APPROVED_SEGMENTS) {
      assert.equal(runQaScript(passInput({ segment })).status, "PASS", segment);
    }
    assert.equal(runQaScript(passInput({ segment: "Technology" })).status, "PASS");
    assert.equal(
      runQaScript(passInput({ segment: "Technology companies, Canada and the United States, 11 to 500 staff" })).status,
      "PASS",
    );
    assert.equal(runQaScript(passInput({ segment: "ab-drive" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "", briefSegment: "ca-bcorp" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "", lineageQuery: "campaign:energy|queue:canada" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "", lineageQuery: "campaign:tech|queue:cities|brief:energy-ab" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "unassigned", industry: "tech" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "", industry: "information technology & services" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "", apolloIndustry: "oil & energy" })).status, "PASS");
    assert.equal(runQaScript(passInput({ segment: "ab-drive", briefSegment: "ca-bcorp" })).status, "PASS");
    const retail = runQaScript(passInput({ segment: "retail", industry: "tech", apolloIndustry: "computer software" }));
    assert.match(retail.reasons.map((item) => item.reason).join(" "), /not an approved/);
    assert.equal(runQaScript(passInput({ segment: "", industry: "civic" })).failedRules.includes("Q5"), true);
    assert.match(runQaScript(passInput({ segment: "", briefSegment: "q1-fintech" })).reasons.map((item) => item.reason).join(" "), /not an approved/);
    assert.match(runQaScript(passInput({ segment: "" })).reasons.map((item) => item.reason).join(" "), /Segment is missing/);
    for (const variantId of ["us-v1-values", "us-v2-direct", "us-v3-question"] as const) {
      const hook = variantId === "us-v2-direct" ? direct(120).hook : "river";
      const letter = filled(variantId, hook);
      const result = runQaScript(
        passInput({
          variantId,
          subject: letter.subject,
          body: letter.body,
          hook: { text: hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01" },
        }),
      );
      assert.equal(result.status, "PASS", variantId);
    }
    for (const variantId of ["us-v1-values-nh", "us-v2-direct-nh", "us-v3-question-nh"] as const) {
      const letter = filled(variantId);
      const result = runQaScript(
        passInput({ variantId, subject: letter.subject, body: letter.body, hook: null, noFact: true }),
      );
      assert.equal(result.status, "PASS", variantId);
    }
  });

  test("Q6 holds banned phrases, prices, and figures outside the approved copy", () => {
    const base = passInput();
    const cases: Array<[string, string]> = [
      ["Tess and I will host.", "Tess and I"],
      ["PACE is Existence.", "Existence"],
      ["Meet at Base Camp.", "Base Camp"],
      ["Ask Lisa Hamilton.", "first names only"],
      ["Ask Christopher Mair.", "first names only"],
      ["The fee is $9.", "price"],
      ["The fee is 500 CAD.", "price"],
      ["The fee is USD 12.", "price"],
    ];
    for (const [extra, expected] of cases) {
      const result = runQaScript(passInput({ body: `${base.body}\n${extra}` }));
      assert.equal(result.status, "HOLD", extra);
      assert.match(result.reasons.map((item) => item.reason).join(" "), new RegExp(expected, "i"));
      assert.equal(result.failedRules.includes("Q6"), true, extra);
    }
    const named = runQaScript(passInput({ body: `${base.body}\nLisa, Tess, Norah, and Christopher host.` }));
    assert.equal(named.reasons.some((item) => item.rule === "Q6"), false);
    const dated = runQaScript(passInput({ body: base.body.replace("2027", "2028") }));
    assert.match(dated.reasons.map((item) => item.reason).join(" "), /figure that is not in the approved copy/);
    const sourced = direct(120);
    const withFigure = sourced.hook.replace("river", "3");
    const letter = filled("us-v2-direct", withFigure);
    const allowed = runQaScript(
      passInput({
        subject: letter.subject,
        body: letter.body,
        hook: { text: withFigure, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01" },
      }),
    );
    assert.equal(allowed.reasons.some((item) => item.reason.includes("figure")), false);
  });

  test("Q7 holds a missing link, a foreign footer, and an incomplete consent record", () => {
    const missingLink = runQaScript(passInput({ unsubscribeLink: null }));
    assert.deepEqual(rules(missingLink), ["Q7"]);
    assert.match(missingLink.reasons[0]?.reason ?? "", /no unsubscribe link/);
    const foreign = runQaScript(passInput({ body: `${passInput().body}\n\n${UNSUBSCRIBE_NOTICE}\nhttps://www.unearthself.xyz/u/other` }));
    assert.match(foreign.reasons.map((item) => item.reason).join(" "), /not the approved footer/);
    const exact = `${passInput().body}\n\n${unsubscribePlain(LINK)}`;
    assert.equal(runQaScript(passInput({ body: exact })).status, "PASS");
    assert.equal(runQaScript(passInput({ consent: null })).failedRules.includes("Q7"), true);
    const dropped = runQaScript(passInput({ consent: consent({ emailSource: "Apollo", publishedEmailUrl: "" }) }));
    assert.match(dropped.reasons.map((item) => item.reason).join(" "), /publicationUrl/);
    const undated = runQaScript(passInput({ consent: consent({ checkedOn: "" }) }));
    assert.match(undated.reasons.map((item) => item.reason).join(" "), /checkedOn/);
    const unstated = runQaScript(passInput({ consent: consent({ noUnsolicitedStatement: undefined }) }));
    assert.match(unstated.reasons.map((item) => item.reason).join(" "), /noUnsolicitedStatement/);
    const unfit = runQaScript(passInput({ consent: consent({ roleFit: "" }) }));
    assert.match(unfit.reasons.map((item) => item.reason).join(" "), /roleFit/);
    const noStamp = runQaScript(passInput({ consent: consent({ recordedAt: "" }) }));
    assert.match(noStamp.reasons.map((item) => item.reason).join(" "), /snapshot/);
  });

  test("Q8 holds an em dash, a wrong close, and a letter that is not the template", () => {
    const dashed = runQaScript(passInput({ body: passInput().body.replace("Drumheller.", "Drumheller \u2014 Alberta.") }));
    assert.match(dashed.reasons.map((item) => item.reason).join(" "), /em dash/);
    const close = runQaScript(passInput({ body: passInput().body.replace("Kind regards,\nChris", "Thanks,\nChris") }));
    assert.match(close.reasons.map((item) => item.reason).join(" "), /Kind regards/);
    const edited = runQaScript(passInput({ body: passInput().body.replace("hoodoos", "hills") }));
    assert.match(edited.reasons.map((item) => item.reason).join(" "), /approved template/);
  });

  test("Q9 applies a confirmed rule and holds an unreadable config", () => {
    const custom = runQaScript(
      passInput({
        confirmedRules: [{ id: "no-coulees", reason: "Coulees are on hold this week.", target: "body", pattern: "\\bcoulees\\b" }],
      }),
    );
    assert.deepEqual(rules(custom), ["Q9"]);
    assert.equal(custom.reasons[0]?.reason, "Coulees are on hold this week.");
    const subjectRule = runQaScript(
      passInput({
        confirmedRules: [{ id: "no-retreat", reason: "Subject retreat is on hold.", target: "subject", pattern: "\\bretreat\\b" }],
      }),
    );
    assert.deepEqual(rules(subjectRule), ["Q9"]);
    const broken = runQaScript(
      passInput({
        confirmedRules: [{ id: "bad", reason: "Broken.", target: "body", pattern: "(" }],
      }),
    );
    assert.deepEqual(rules(broken), ["Q9"]);
    assert.match(broken.reasons[0]?.reason ?? "", /cannot be read/);
    assert.equal(runQaScript(passInput({ confirmedRules: [] })).status, "PASS");
  });

  test("stored QA rejects a result that does not match the shape", () => {
    assert.equal(readStoredQa(null), undefined);
    assert.equal(readStoredQa({ status: "PASS", failedRules: ["Q4"], reasons: [{ rule: "Q4", reason: "No." }], checkedAt: "2026-12-18T00:00:00.000Z" }), undefined);
    assert.equal(readStoredQa({ status: "HOLD", failedRules: [], reasons: [], checkedAt: "2026-12-18T00:00:00.000Z" }), undefined);
    const held = readStoredQa({
      status: "HOLD",
      failedRules: ["Q4", "nope"],
      reasons: [{ rule: "Q4", reason: "The hook is older than one year." }],
      checkedAt: "2026-12-18T00:00:00.000Z",
    });
    assert.deepEqual(held?.failedRules, ["Q4"]);
  });

  test("the QA log line records the result and not the letter", () => {
    const line = qaLogLine({
      cardId: "card-1",
      eventId: "event-1",
      touch: 1,
      status: "HOLD",
      failedRules: ["Q4", "Q8"],
      reasons: [{ rule: "Q4", reason: "The hook is older than one year." }],
      checkedAt: "2026-12-18T18:00:00.000Z",
    });
    const parsed = JSON.parse(line) as { body?: string; subject?: string; failedRules: string[] };
    assert.deepEqual(parsed.failedRules, ["Q4", "Q8"]);
    assert.equal("body" in parsed, false);
    assert.equal("subject" in parsed, false);
    assert.equal(line.includes("river"), false);
  });

  test("admin shows QA pass and QA hold with the failing rules", () => {
    assert.equal(qaBadgeLabel(undefined), "");
    const pass = emptyCoco({
      stage: "draft-ready",
      stageLabel: "Draft ready",
      qa: { status: "PASS", failedRules: [], reasons: [], checkedAt: "2026-12-18T18:00:00.000Z" },
    });
    assert.equal(qaBadgeLabel(pass.qa), "QA pass");
    const passHtml = renderToStaticMarkup(createElement(LeadCardActions, { cardId: "card-1", coco: pass, subject: "", body: "" }));
    assert.equal(passHtml.includes("QA pass"), true);
    assert.equal(passHtml.includes('data-qa-badge="pass"'), true);
    assert.equal(passHtml.includes("QA hold"), false);
    const hold = emptyCoco({
      stage: "draft-ready",
      stageLabel: "Draft ready",
      qa: {
        status: "HOLD",
        failedRules: ["Q4", "Q8"],
        reasons: [
          { rule: "Q4", reason: "The hook is older than one year." },
          { rule: "Q8", reason: "House voice is 120 to 180 words. This is 119." },
        ],
        checkedAt: "2026-12-18T18:00:00.000Z",
      },
    });
    assert.equal(qaBadgeLabel(hold.qa), "QA hold (Q4, Q8)");
    const holdHtml = renderToStaticMarkup(createElement(LeadCardActions, { cardId: "card-1", coco: hold, subject: "", body: "" }));
    assert.equal(holdHtml.includes("QA hold (Q4, Q8)"), true);
    assert.equal(holdHtml.includes('data-qa-badge="hold"'), true);
    assert.equal(holdHtml.includes("Q4: The hook is older than one year."), true);
    assert.equal(holdHtml.includes("Q8: House voice is 120 to 180 words. This is 119."), true);
    const plain = renderToStaticMarkup(
      createElement(LeadCardActions, { cardId: "card-1", coco: emptyCoco({ stage: "queued", stageLabel: "Queued" }), subject: "", body: "" }),
    );
    assert.equal(plain.includes("QA pass"), false);
    assert.equal(plain.includes("QA hold"), false);
  });

  test("checked true runs QA, stores it on the card, and appends the log", async () => {
    const redis = memoryRedis();
    setTestRedis(redis as unknown as LeadsRedis);
    const letter = direct(120);
    const card = company({
      id: "card-1",
      hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const response = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: letter.body,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok: boolean; qa: QaResult; outreach: { drafts?: { "1"?: { qa?: QaResult; body?: string } } } };
    assert.equal(payload.ok, true);
    assert.equal(payload.qa.status, "PASS");
    assert.deepEqual(payload.qa.failedRules, []);
    assert.equal(payload.outreach.drafts?.["1"]?.qa?.status, "PASS");
    assert.equal(payload.outreach.drafts?.["1"]?.body, letter.body);
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { qa?: QaResult } };
    };
    assert.equal(stored.drafts?.["1"]?.qa?.status, "PASS");
    const log = redis.lists.get(QA_LOG_KEY) ?? [];
    assert.equal(log.length, 1);
    const entry = JSON.parse(log[0] ?? "{}") as { status?: string; cardId?: string; body?: string };
    assert.equal(entry.status, "PASS");
    assert.equal(entry.cardId, card.id);
    assert.equal(entry.body, undefined);
    assert.equal((log[0] ?? "").includes(letter.hook), false);
  });

  test("checked false or omitted does not run QA", async () => {
    for (const checked of [false, undefined] as const) {
      const redis = memoryRedis();
      setTestRedis(redis as unknown as LeadsRedis);
      const letter = direct(120);
      const card = company({
        id: `card-${String(checked)}`,
        hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
      await redis.hset(HUNTER_OUTREACH_KEY, {
        [card.id]: JSON.stringify({
          cardId: card.id,
          touches: 0,
          events: [],
          queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
        }),
      });
      const body: Record<string, unknown> = {
        eventId: randomUUID(),
        cardId: card.id,
        type: "drafted",
        at: new Date().toISOString(),
        touch: 1,
        subject: letter.subject,
        body: letter.body,
        experimentId: "exp-1",
        variantId: "us-v2-direct",
      };
      if (checked === false) body.checked = false;
      const response = await post(body);
      assert.equal(response.status, 200, String(checked));
      const payload = (await response.json()) as { qa?: QaResult };
      assert.equal("qa" in payload, false, String(checked));
      assert.equal((redis.lists.get(QA_LOG_KEY) ?? []).length, 0, String(checked));
      const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
        drafts?: { "1"?: { qa?: QaResult } };
      };
      assert.equal(stored.drafts?.["1"]?.qa, undefined, String(checked));
    }
  });

  test("a checked draft with an old hook, Centric, a hard bounce, or no fact is held on the card", async () => {
    const letter = direct(120);
    const cases: Array<{ name: string; card: Partial<Company> & { id: string }; record?: Record<string, unknown>; variantId?: string; subject?: string; body?: string; rules: string[] }> = [];
    cases.push({
      name: "old hook",
      card: {
        id: "old-hook",
        hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2020-01-01", kind: "news" },
      },
      rules: ["Q4"],
    });
    const centric = fillApprovedVariant("us-v2-direct", { company: "Centric Software", firstName: FIRST, hook: letter.hook });
    assert.ok(centric);
    cases.push({
      name: "centric",
      card: { id: "centric", org: "Centric Software", domain: "centricsoftware.com", email: "ada@centricsoftware.com" },
      subject: centric.subject,
      body: centric.body,
      rules: ["Q3"],
    });
    cases.push({
      name: "bounce",
      card: { id: "bounce", hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" } },
      record: { bouncedAt: "2026-12-01T00:00:00.000Z", bouncedEmail: "ada@northwind.example" },
      rules: ["Q3"],
    });
    const noHook = filled("us-v2-direct-nh");
    cases.push({
      name: "no fact",
      card: { id: "no-fact", hook: undefined },
      variantId: "us-v2-direct-nh",
      subject: noHook.subject,
      body: noHook.body,
      rules: ["Q4"],
    });
    for (const item of cases) {
      const redis = memoryRedis();
      setTestRedis(redis as unknown as LeadsRedis);
      const card = company({
        ...item.card,
        hook: item.card.hook === undefined ? undefined : item.card.hook ?? { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
      await redis.hset(HUNTER_OUTREACH_KEY, {
        [card.id]: JSON.stringify({
          cardId: card.id,
          touches: 0,
          events: [],
          queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
          ...item.record,
        }),
      });
      const response = await post({
        eventId: randomUUID(),
        cardId: card.id,
        type: "drafted",
        at: new Date().toISOString(),
        touch: 1,
        subject: item.subject ?? letter.subject,
        body: item.body ?? letter.body,
        experimentId: "exp-1",
        variantId: item.variantId ?? "us-v2-direct",
        checked: true,
      });
      assert.equal(response.status, 200, item.name);
      const payload = (await response.json()) as { qa?: QaResult };
      assert.equal(payload.qa?.status, "HOLD", item.name);
      for (const rule of item.rules) assert.equal(payload.qa?.failedRules.includes(rule as "Q3"), true, `${item.name} ${rule}`);
      const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
        drafts?: { "1"?: { qa?: QaResult } };
      };
      assert.equal(stored.drafts?.["1"]?.qa?.status, "HOLD", item.name);
      assert.equal((redis.lists.get(QA_LOG_KEY) ?? []).length, 1, item.name);
    }
  });

  test("a no-hook card marked no usable fact passes when checked", async () => {
    const redis = memoryRedis();
    setTestRedis(redis as unknown as LeadsRedis);
    const letter = filled("us-v2-direct-nh");
    const card = company({ id: "marked", hook: undefined });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
        researchedNoFact: { reason: "No usable fact.", checkedOn: "2026-12-01", at: "2026-12-01T00:00:00.000Z" },
      }),
    });
    const response = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: letter.body,
      experimentId: "exp-1",
      variantId: "us-v2-direct-nh",
      checked: true,
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { qa?: QaResult };
    assert.equal(payload.qa?.status, "PASS");
    assert.deepEqual(payload.qa?.failedRules, []);
  });

  test("word-count bounds on a checked draft hold 119 and 181 and pass 180", async () => {
    for (const words of [119, 180, 181] as const) {
      const redis = memoryRedis();
      setTestRedis(redis as unknown as LeadsRedis);
      const letter = direct(words);
      const card = company({
        id: `words-${words}`,
        hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
      await redis.hset(HUNTER_OUTREACH_KEY, {
        [card.id]: JSON.stringify({
          cardId: card.id,
          touches: 0,
          events: [],
          queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
        }),
      });
      const response = await post({
        eventId: randomUUID(),
        cardId: card.id,
        type: "drafted",
        at: new Date().toISOString(),
        touch: 1,
        subject: letter.subject,
        body: letter.body,
        experimentId: "exp-1",
        variantId: "us-v2-direct",
        checked: true,
      });
      assert.equal(response.status, 200, String(words));
      const payload = (await response.json()) as { qa?: QaResult };
      if (words === 180) {
        assert.equal(payload.qa?.status, "PASS", String(words));
      } else {
        assert.equal(payload.qa?.status, "HOLD", String(words));
        assert.deepEqual(payload.qa?.failedRules, ["Q8"], String(words));
      }
    }
  });

  test("the exact site footer passes, a foreign footer holds, and a quoted em dash holds", async () => {
    const redis = memoryRedis();
    setTestRedis(redis as unknown as LeadsRedis);
    const letter = direct(120);
    const card = company({
      id: "footer",
      hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const link = unsubscribeUrl(card.id);
    assert.ok(link);
    const withFooter = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: `${letter.body}\n\n${unsubscribePlain(link)}`,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(withFooter.status, 200);
    assert.equal(((await withFooter.json()) as { qa?: QaResult }).qa?.status, "PASS");

    const foreign = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: `${letter.body}\n\n${UNSUBSCRIBE_NOTICE}\nhttps://www.unearthself.xyz/u/someone-else`,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(foreign.status, 200);
    const foreignQa = ((await foreign.json()) as { qa?: QaResult }).qa;
    assert.equal(foreignQa?.status, "HOLD");
    assert.equal(foreignQa?.failedRules.includes("Q7"), true);

    const quoted = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: letter.body.replace("hoodoos", "hoodoos \"a pause \u2014 then\""),
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(quoted.status, 200);
    const quotedQa = ((await quoted.json()) as { qa?: QaResult }).qa;
    assert.equal(quotedQa?.failedRules.includes("Q8"), true);
    assert.match(quotedQa?.reasons.map((item) => item.reason).join(" ") ?? "", /em dash/);
  });

  test("a price or Tess and I is rejected before QA, and a missing queue does not log a check", async () => {
    const redis = memoryRedis();
    setTestRedis(redis as unknown as LeadsRedis);
    const letter = direct(120);
    const card = company({
      id: "rejected",
      hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const price = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: `${letter.body}\nThe fee is $9.`,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(price.status, 400);
    assert.equal(JSON.stringify(await price.json()).includes("qa"), false);
    const names = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: `${letter.body}\nTess and I host.`,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(names.status, 400);
    const bare = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: `${letter.body} a pause \u2014 then`,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(bare.status, 400);
    assert.equal((redis.lists.get(QA_LOG_KEY) ?? []).length, 0);

    const unqueued = company({ id: "unqueued" });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [unqueued] });
    const refused = await post({
      eventId: randomUUID(),
      cardId: unqueued.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: letter.body,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(refused.status, 409);
    assert.equal((redis.lists.get(QA_LOG_KEY) ?? []).length, 0);
  });

  test("a missing log command still stores the card result", async () => {
    const redis = memoryRedis({ rpush: false });
    setTestRedis(redis as unknown as LeadsRedis);
    const letter = direct(120);
    const card = company({
      id: "no-log",
      hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const response = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: letter.body,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { qa?: QaResult };
    assert.equal(payload.qa?.status, "PASS");
    const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      drafts?: { "1"?: { qa?: QaResult } };
    };
    assert.equal(stored.drafts?.["1"]?.qa?.status, "PASS");
  });

  test("a confirmed rule on the mirrored config holds the checked draft", async () => {
    CONFIRMED_OUTBOUND_RULES.push({
      id: "no-coulees",
      reason: "Coulees are on hold this week.",
      target: "body",
      pattern: "\\bcoulees\\b",
    });
    const redis = memoryRedis();
    setTestRedis(redis as unknown as LeadsRedis);
    const letter = direct(120);
    const card = company({
      id: "rule",
      hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const response = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: letter.subject,
      body: letter.body,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { qa?: QaResult };
    assert.equal(payload.qa?.status, "HOLD");
    assert.deepEqual(payload.qa?.failedRules, ["Q9"]);
    assert.equal(payload.qa?.reasons[0]?.reason, "Coulees are on hold this week.");
  });

  test("a first-person hook in each approved variant passes Q8 and the humanizer", async () => {
    const arms = ["us-v1-values", "us-v2-direct", "us-v3-question"] as const;
    for (const variantId of arms) {
      const letter = firstPersonLetter(variantId);
      const cardVoice = { org: COMPANY, buyerName: "Ada North", hook: { text: letter.hook } };
      const voice = humanizerCheck(letter.subject, letter.body, { hookText: letter.hook }, cardVoice, variantId);
      assert.equal(voice.pass, true, `${variantId}: ${voice.notes.join("; ")}`);
      const quoted = letter.body.replace(letter.hook, `"${letter.hook}"`);
      const quotedVoice = humanizerCheck(letter.subject, quoted, { hookText: letter.hook }, cardVoice, variantId);
      assert.equal(quotedVoice.pass, true, `${variantId} quoted: ${quotedVoice.notes.join("; ")}`);
      const loose = letter.body.replace(letter.hook, "The team kept its offsite short.");
      const looseVoice = humanizerCheck(letter.subject, loose, { hookText: letter.hook }, cardVoice, variantId);
      assert.equal(looseVoice.notes.some((note) => note.includes("outside quote marks")), false, variantId);

      const redis = memoryRedis();
      setTestRedis(redis as unknown as LeadsRedis);
      const card = company({
        id: `hook-${variantId}`,
        hook: { text: letter.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "offsite" },
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
      await redis.hset(HUNTER_OUTREACH_KEY, {
        [card.id]: JSON.stringify({
          cardId: card.id,
          touches: 0,
          events: [],
          queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
        }),
      });
      const response = await post({
        eventId: randomUUID(),
        cardId: card.id,
        type: "drafted",
        at: new Date().toISOString(),
        touch: 1,
        subject: letter.subject,
        body: letter.body,
        experimentId: "exp-1",
        variantId,
        checked: true,
      });
      assert.equal(response.status, 200, variantId);
      const payload = (await response.json()) as { qa?: QaResult };
      assert.equal(payload.qa?.status, "PASS", `${variantId}: ${payload.qa?.reasons.map((item) => item.reason).join("; ")}`);
      assert.equal(payload.qa?.failedRules.includes("Q8"), false, variantId);
      const stored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
        draftRejected?: { check?: string };
        drafts?: { "1"?: { humanizerPass?: boolean; humanizerNotes?: string[] } };
      };
      assert.equal(stored.drafts?.["1"]?.humanizerPass, true, `${variantId}: ${(stored.drafts?.["1"]?.humanizerNotes ?? []).join("; ")}`);
      assert.equal(stored.draftRejected, undefined, variantId);
      const book = await redis.get<{ companies: Array<{ id: string; cocoDraft?: string }> }>(LEADS_KEY);
      assert.equal(book?.companies.find((item) => item.id === card.id)?.cocoDraft, "checked", variantId);
    }

    const values = firstPersonLetter("us-v1-values");
    const unquoted = humanizerCheck(
      "A note",
      `Hi Ada,\n\nI'm Chris.\n\n${values.hook}\n\nThis is not the approved letter.`,
      { hookText: values.hook },
      { org: COMPANY, buyerName: "Ada North", hook: { text: values.hook } },
      "us-v1-values",
    );
    assert.equal(unquoted.notes.some((note) => note.includes("outside quote marks")), true);
  });

  test("an unfaithful template fails Q8, and a banned word in an exact template still fails the humanizer", async () => {
    const values = firstPersonLetter("us-v1-values");
    const redis = memoryRedis();
    setTestRedis(redis as unknown as LeadsRedis);
    const card = company({
      id: "unfaithful",
      hook: { text: values.hook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "offsite" },
    });
    await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
    await redis.hset(HUNTER_OUTREACH_KEY, {
      [card.id]: JSON.stringify({
        cardId: card.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const edited = await post({
      eventId: randomUUID(),
      cardId: card.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: values.subject,
      body: values.body.replace("hoodoos", "hills"),
      experimentId: "exp-1",
      variantId: "us-v1-values",
      checked: true,
    });
    assert.equal(edited.status, 200);
    const editedQa = ((await edited.json()) as { qa?: QaResult }).qa;
    assert.equal(editedQa?.failedRules.includes("Q8"), true);
    assert.match(editedQa?.reasons.map((item) => item.reason).join(" ") ?? "", /approved template/);
    const editedStored = JSON.parse(redis.hashes.get(HUNTER_OUTREACH_KEY)?.[card.id] ?? "{}") as {
      draftRejected?: { check?: string };
    };
    assert.equal(editedStored.draftRejected?.check, "variant-template");

    const poisoned = voicedLetter("us-v2-direct", "We kept our synergy offsite short");
    const poisonedRedis = memoryRedis();
    setTestRedis(poisonedRedis as unknown as LeadsRedis);
    const poisonedCard = company({
      id: "synergy",
      domain: "synergy.example",
      email: "ada@synergy.example",
      hook: { text: poisoned.hook, sourceUrl: "https://synergy.example/news", sourceDate: "2026-06-01", kind: "offsite" },
    });
    await poisonedRedis.set(LEADS_KEY, { ...emptyBook(), companies: [poisonedCard] });
    await poisonedRedis.hset(HUNTER_OUTREACH_KEY, {
      [poisonedCard.id]: JSON.stringify({
        cardId: poisonedCard.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const held = await post({
      eventId: randomUUID(),
      cardId: poisonedCard.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: poisoned.subject,
      body: poisoned.body,
      experimentId: "exp-1",
      variantId: "us-v2-direct",
      checked: true,
    });
    assert.equal(held.status, 200);
    const heldQa = ((await held.json()) as { qa?: QaResult }).qa;
    assert.equal(heldQa?.status, "PASS", heldQa?.reasons.map((item) => item.reason).join("; "));
    assert.equal(heldQa?.failedRules.includes("Q8"), false);
    const heldStored = JSON.parse(poisonedRedis.hashes.get(HUNTER_OUTREACH_KEY)?.[poisonedCard.id] ?? "{}") as {
      draftRejected?: { check?: string };
      drafts?: { "1"?: { humanizerPass?: boolean; humanizerNotes?: string[] } };
    };
    assert.equal(heldStored.drafts?.["1"]?.humanizerPass, false);
    assert.equal((heldStored.drafts?.["1"]?.humanizerNotes ?? []).some((note) => note.includes("synergy")), true);
    assert.equal((heldStored.drafts?.["1"]?.humanizerNotes ?? []).some((note) => note.includes("outside quote marks")), false);
    assert.equal(heldStored.draftRejected?.check, "humanizer");

    const quoteRedis = memoryRedis();
    setTestRedis(quoteRedis as unknown as LeadsRedis);
    const quoteCard = company({
      id: "quoted-hook",
      domain: "quoted.example",
      email: "ada@quoted.example",
      hook: { text: values.hook, sourceUrl: "https://quoted.example/news", sourceDate: "2026-06-01", kind: "offsite" },
    });
    await quoteRedis.set(LEADS_KEY, { ...emptyBook(), companies: [quoteCard] });
    await quoteRedis.hset(HUNTER_OUTREACH_KEY, {
      [quoteCard.id]: JSON.stringify({
        cardId: quoteCard.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const quoted = await post({
      eventId: randomUUID(),
      cardId: quoteCard.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: values.subject,
      body: values.body.replace(values.hook, `"${values.hook}"`),
      experimentId: "exp-1",
      variantId: "us-v1-values",
      checked: true,
    });
    assert.equal(quoted.status, 200);
    const quotedQa = ((await quoted.json()) as { qa?: QaResult & { passed?: boolean } }).qa;
    assert.equal(quotedQa?.status, "PASS", quotedQa?.reasons.map((item) => item.reason).join("; "));
    assert.equal(quotedQa?.failedRules.includes("Q8"), false);
    assert.equal(quotedQa?.passed, true);
    const quotedStored = JSON.parse(quoteRedis.hashes.get(HUNTER_OUTREACH_KEY)?.[quoteCard.id] ?? "{}") as {
      drafts?: { "1"?: { humanizerPass?: boolean; humanizerNotes?: string[] } };
    };
    assert.equal(quotedStored.drafts?.["1"]?.humanizerPass, true, (quotedStored.drafts?.["1"]?.humanizerNotes ?? []).join("; "));
  });

  test("Q5 passes approved segment shapes on a checked draft and holds a segment that is not approved", async () => {
    const letter = direct(120);
    async function send(id: string, extra: Partial<Company>, variantHook = letter.hook) {
      const redis = memoryRedis();
      setTestRedis(redis as unknown as LeadsRedis);
      const card = company({
        id,
        hook: { text: variantHook, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01", kind: "news" },
        ...extra,
      });
      await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
      await redis.hset(HUNTER_OUTREACH_KEY, {
        [card.id]: JSON.stringify({
          cardId: card.id,
          touches: 0,
          events: [],
          queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
        }),
      });
      const response = await post({
        eventId: randomUUID(),
        cardId: card.id,
        type: "drafted",
        at: new Date().toISOString(),
        touch: 1,
        subject: letter.subject,
        body: letter.body,
        experimentId: "exp-1",
        variantId: "us-v2-direct",
        checked: true,
      });
      assert.equal(response.status, 200, id);
      return (await response.json()) as { qa?: QaResult };
    }

    const mind = firstPersonLetter("us-v1-values", "Electric Mind", "Stephanie");
    const mindRedis = memoryRedis();
    setTestRedis(mindRedis as unknown as LeadsRedis);
    const mindCard = company({
      id: "C-91944463836935334",
      org: "Electric Mind",
      buyerName: "Stephanie Clarkson",
      city: "Calgary",
      place: "Calgary, Alberta, Canada",
      industry: "tech",
      apolloIndustry: "information technology & services",
      segmentTags: segmentTags("ab-drive"),
      lineage: lineage("campaign:tech|queue:cities|brief:ca-bcorp"),
      hook: { text: mind.hook, sourceUrl: "https://electricmind.example/news", sourceDate: "2026-06-01", kind: "offsite" },
    });
    await mindRedis.set(LEADS_KEY, { ...emptyBook(), companies: [mindCard] });
    await mindRedis.hset(HUNTER_OUTREACH_KEY, {
      [mindCard.id]: JSON.stringify({
        cardId: mindCard.id,
        touches: 0,
        events: [],
        queue: { queuedAt: "2026-12-18T12:00:00.000Z", queuedBy: "chris@unearthself.xyz" },
      }),
    });
    const mindResponse = await post({
      eventId: randomUUID(),
      cardId: mindCard.id,
      type: "drafted",
      at: new Date().toISOString(),
      touch: 1,
      subject: mind.subject,
      body: mind.body,
      experimentId: "exp-1",
      variantId: "us-v1-values",
      checked: true,
    });
    assert.equal(mindResponse.status, 200);
    const mindQa = ((await mindResponse.json()) as { qa?: QaResult }).qa;
    assert.equal(mindQa?.status, "PASS", mindQa?.reasons.map((item) => item.reason).join("; "));
    assert.equal(mindQa?.failedRules.includes("Q5"), false);
    assert.equal(mindQa?.failedRules.includes("Q8"), false);
    const mindStored = JSON.parse(mindRedis.hashes.get(HUNTER_OUTREACH_KEY)?.[mindCard.id] ?? "{}") as {
      drafts?: { "1"?: { humanizerPass?: boolean; humanizerNotes?: string[] } };
    };
    assert.equal(mindStored.drafts?.["1"]?.humanizerPass, true, (mindStored.drafts?.["1"]?.humanizerNotes ?? []).join("; "));

    for (const segment of APPROVED_SEGMENTS) {
      const payload = await send(`seg-${segment}`, { segmentTags: segmentTags(segment) });
      assert.equal(payload.qa?.status, "PASS", `${segment}: ${payload.qa?.reasons.map((item) => item.reason).join("; ")}`);
    }

    const legacy = await send("legacy-label", { segmentTags: segmentTags("Technology"), lineage: undefined });
    assert.equal(legacy.qa?.status, "PASS", legacy.qa?.reasons.map((item) => item.reason).join("; "));

    const preBrief = await send("pre-171", {
      segmentTags: undefined,
      lineage: lineage("campaign:energy|queue:canada"),
      industry: "energy",
    });
    assert.equal(preBrief.qa?.status, "PASS", preBrief.qa?.reasons.map((item) => item.reason).join("; "));

    const industryOnly = await send("industry-only", { segmentTags: undefined, lineage: undefined, industry: "tech" });
    assert.equal(industryOnly.qa?.status, "PASS", industryOnly.qa?.reasons.map((item) => item.reason).join("; "));

    const apolloOnly = await send("apollo-industry", {
      segmentTags: segmentTags("unassigned"),
      lineage: undefined,
      industry: "other",
      apolloIndustry: "oil & energy",
    });
    assert.equal(apolloOnly.qa?.status, "PASS", apolloOnly.qa?.reasons.map((item) => item.reason).join("; "));

    const stagedBrief = await send("staged-brief", {
      segmentTags: segmentTags("unassigned"),
      lineage: lineage("campaign:tech|queue:canada|brief:ab-drive"),
    });
    assert.equal(stagedBrief.qa?.status, "PASS", stagedBrief.qa?.reasons.map((item) => item.reason).join("; "));

    const retail = await send("retail", {
      segmentTags: segmentTags("retail"),
      lineage: undefined,
      industry: "tech",
      apolloIndustry: "computer software",
    });
    assert.equal(retail.qa?.status, "HOLD");
    assert.deepEqual(retail.qa?.failedRules, ["Q5"]);
    assert.match(retail.qa?.reasons.map((item) => item.reason).join(" ") ?? "", /not an approved/);

    const invented = await send("invented-brief", {
      segmentTags: undefined,
      lineage: lineage("brief:q1-fintech"),
      industry: "other",
    });
    assert.equal(invented.qa?.failedRules.includes("Q5"), true);
    assert.match(invented.qa?.reasons.map((item) => item.reason).join(" ") ?? "", /not an approved/);
  });

  test("a natural hook passes Q8 and the humanizer on every hooked variant", async () => {
    const priorCards = process.env.HUNTER_CARDS_TOKEN;
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    try {
      const cardVoice = { org: "Atomic Cartoons", buyerName: "Ada North", hook: { text: SOURCE_HOOK } };
      for (const variantId of STYLE_VARIANT_IDS) {
        const letter = naturalLetter(variantId, ATOMIC_HOOK);
        assert.equal(letter.body.includes(SOURCE_HOOK), false, variantId);
        assert.equal(letter.body.includes(ATOMIC_HOOK), true, variantId);
        assert.equal(letter.body.includes("Unearth Self"), true, variantId);
        assert.equal(letter.body.includes("<"), false, variantId);
        const voice = humanizerCheck(letter.subject, letter.body, { hookText: SOURCE_HOOK }, cardVoice, variantId);
        assert.equal(voice.pass, true, `${variantId}: ${voice.notes.join("; ")}`);
        const posted = await postDraft({
          id: `atomic-${variantId}`,
          variantId,
          subject: letter.subject,
          body: letter.body,
          org: "Atomic Cartoons",
          hook: { text: SOURCE_HOOK, sourceUrl: "https://atomic.example/news", sourceDate: "2026-06-01", kind: "news" },
        });
        assert.equal(posted.response.status, 200, variantId);
        const payload = (await posted.response.json()) as DraftPayload;
        assert.equal(payload.qa?.status, "PASS", `${variantId}: ${payload.qa?.reasons.map((item) => item.reason).join("; ")}`);
        assert.equal(payload.qa?.passed, true, variantId);
        assert.equal(payload.qa?.failedRules.includes("Q8"), false, variantId);
        assert.equal(typeof payload.qa?.checkedAt, "string", variantId);
        assert.equal(payload.checked, true, variantId);
        assert.equal(payload.cocoDraft, "checked", variantId);
        const card = await readCard(posted.card.id);
        assert.equal(card.checked, true, variantId);
        assert.equal(card.cocoDraft, "checked", variantId);
        assert.equal(card.qa?.passed, true, variantId);
        assert.equal(card.qa?.status, "PASS", variantId);
        assert.deepEqual(card.qa?.reasons, [], variantId);
      }

      const exact = naturalLetter("us-v2-direct", SOURCE_HOOK);
      const exactVoice = humanizerCheck(exact.subject, exact.body, { hookText: SOURCE_HOOK }, cardVoice, "us-v2-direct");
      assert.equal(exactVoice.pass, true, exactVoice.notes.join("; "));
      const freeform = humanizerCheck(
        "A note",
        `Hi Ada,\n\nI'm Chris.\n\n${SOURCE_HOOK}\n\nThis is not the approved letter.`,
        { hookText: SOURCE_HOOK },
        cardVoice,
        "us-v2-direct",
      );
      assert.equal(freeform.pass, false);
      assert.equal(freeform.notes.some((note) => note.includes("outside quote marks")), true);
    } finally {
      if (priorCards == null) delete process.env.HUNTER_CARDS_TOKEN;
      else process.env.HUNTER_CARDS_TOKEN = priorCards;
    }
  });

  test("rewritten hooks still fail QA outside the slot, and no-hook variants stay exact", async () => {
    const priorCards = process.env.HUNTER_CARDS_TOKEN;
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    try {
      const base = naturalLetter("us-v2-direct", ATOMIC_HOOK, COMPANY);
      const source = { text: SOURCE_HOOK, sourceUrl: "https://northwind.example/news", sourceDate: "2026-06-01" };
      const cases: Array<{ name: string; subject?: string; body: string; reason: RegExp; rule?: "Q6" | "Q8" }> = [
        { name: "surrounding copy", body: base.body.replace("hoodoos", "hills"), reason: /approved template/ },
        { name: "subject", subject: "A different subject", body: base.body, reason: /approved template/ },
        { name: "empty hook", body: base.body.replace(ATOMIC_HOOK, ""), reason: /hook slot is empty/ },
        {
          name: "unfilled hook",
          body: base.body.replace(ATOMIC_HOOK, "I saw the {hook} from the charity softball game with the other Vancouver studios."),
          reason: /still \{hook\}/,
        },
        {
          name: "internal notes",
          body: base.body.replace(
            ATOMIC_HOOK,
            "The TODO on the research card is that the studio played a charity softball game with other Vancouver teams.",
          ),
          reason: /internal notes/,
        },
        {
          name: "banned phrase",
          body: base.body.replace(ATOMIC_HOOK, "I saw Lisa Hamilton with the other Vancouver studios at the charity softball game."),
          reason: /first names only/,
          rule: "Q6",
        },
        {
          name: "short letter",
          body: naturalLetter("us-v2-direct", "Hi.", COMPANY).body,
          reason: /This is 115/,
        },
        {
          name: "long letter",
          body: naturalLetter("us-v2-direct", rivers(80), COMPANY).body,
          reason: /This is 194/,
        },
        {
          name: "missing brand",
          body: base.body.replace("Unearth Self", "our studio"),
          reason: /approved template/,
        },
        {
          name: "linked brand",
          body: base.body.replace("Unearth Self", "Unearth Self (https://www.unearthself.xyz)"),
          reason: /approved template/,
        },
        {
          name: "em dash",
          body: base.body.replace(ATOMIC_HOOK, ATOMIC_HOOK.replace("game.", "game \u2014 a good one.")),
          reason: /em dash/,
        },
      ];
      for (const item of cases) {
        const result = runQaScript(
          passInput({
            variantId: "us-v2-direct",
            subject: item.subject ?? base.subject,
            body: item.body,
            hook: source,
          }),
        );
        assert.equal(result.status, "HOLD", item.name);
        assert.match(result.reasons.map((reason) => reason.reason).join(" "), item.reason, item.name);
        if (item.rule !== "Q6") assert.equal(result.failedRules.includes("Q8"), true, item.name);
        if (item.name === "banned phrase") {
          assert.equal(result.failedRules.includes("Q6"), true);
          assert.equal(result.reasons.some((reason) => reason.reason.includes("approved template")), false);
        }
        if (item.name === "short letter" || item.name === "long letter") {
          assert.equal(result.reasons.some((reason) => reason.reason.includes("approved template")), false, item.name);
        }
      }
      assert.equal(base.body.replace("Unearth Self", "our studio").includes("Unearth Self"), false);

      const dashed = base.body.replace(ATOMIC_HOOK, ATOMIC_HOOK.replace("game.", "game \u2014 a good one."));
      const dashedVoice = humanizerCheck(base.subject, dashed, { hookText: SOURCE_HOOK }, { org: COMPANY, buyerName: "Ada North", hook: { text: SOURCE_HOOK } }, "us-v2-direct");
      assert.equal(dashedVoice.pass, false);
      assert.equal(dashedVoice.notes.some((note) => note.includes("em dash")), true);
      assert.equal(dashedVoice.notes.some((note) => note.includes("outside quote marks")), false);

      const synergyHook = "I saw your team get together with the other Vancouver studios and call the outing synergy.";
      const synergy = naturalLetter("us-v2-direct", synergyHook);
      const synergyVoice = humanizerCheck(
        synergy.subject,
        synergy.body,
        { hookText: SOURCE_HOOK },
        { org: "Atomic Cartoons", buyerName: "Ada North", hook: { text: SOURCE_HOOK } },
        "us-v2-direct",
      );
      assert.equal(synergyVoice.pass, false);
      assert.equal(synergyVoice.notes.some((note) => note.includes("synergy")), true);
      assert.equal(synergyVoice.notes.some((note) => note.includes("specific reference")), false);
      assert.equal(synergyVoice.notes.some((note) => note.includes("outside quote marks")), false);
      const synergyQa = runQaScript(
        passInput({
          companyName: "Atomic Cartoons",
          domain: "atomic.example",
          email: "ada@atomic.example",
          subject: synergy.subject,
          body: synergy.body,
          hook: source,
        }),
      );
      assert.equal(synergyQa.status, "PASS", synergyQa.reasons.map((item) => item.reason).join("; "));

      const placeholder = humanizerCheck(
        base.subject,
        base.body.replace(ATOMIC_HOOK, "I saw the {hook} from the charity softball game with the other Vancouver studios."),
        { hookText: SOURCE_HOOK },
        { org: COMPANY, buyerName: "Ada North", hook: { text: SOURCE_HOOK } },
        "us-v2-direct",
      );
      assert.equal(placeholder.notes.some((note) => note.includes("unfilled slot")), true);

      for (const variantId of NO_HOOK_VARIANT_IDS) {
        const letter = fillApprovedVariant(variantId, { company: COMPANY, firstName: FIRST });
        assert.ok(letter, variantId);
        const pass = runQaScript(
          passInput({ variantId, subject: letter.subject, body: letter.body, hook: null, noFact: true }),
        );
        assert.equal(pass.status, "PASS", `${variantId}: ${pass.reasons.map((item) => item.reason).join("; ")}`);
        const held = runQaScript(
          passInput({
            variantId,
            subject: letter.subject,
            body: letter.body.replace("hoodoos", "hills"),
            hook: null,
            noFact: true,
          }),
        );
        assert.equal(held.status, "HOLD", variantId);
        assert.match(held.reasons.map((item) => item.reason).join(" "), /approved template/);
      }

      const tampered = await postDraft({
        id: "tampered-template",
        variantId: "us-v2-direct",
        subject: base.subject,
        body: base.body.replace("hoodoos", "hills"),
        hook: { ...source, kind: "news" },
      });
      assert.equal(tampered.response.status, 200);
      const tamperedPayload = (await tampered.response.json()) as DraftPayload;
      assert.equal(tamperedPayload.qa?.passed, false);
      assert.equal(tamperedPayload.qa?.status, "HOLD");
      assert.equal(tamperedPayload.qa?.failedRules.includes("Q8"), true);
      assert.equal(tamperedPayload.checked, false);
      assert.equal(tamperedPayload.cocoDraft, "drafted");
      const tamperedCard = await readCard(tampered.card.id);
      assert.equal(tamperedCard.qa?.passed, false);
      assert.equal(tamperedCard.checked, false);
      assert.equal(tamperedCard.cocoDraft, "drafted");

      const poisoned = await postDraft({
        id: "synergy-hook",
        variantId: "us-v2-direct",
        subject: synergy.subject,
        body: synergy.body,
        org: "Atomic Cartoons",
        hook: { text: SOURCE_HOOK, sourceUrl: "https://atomic.example/news", sourceDate: "2026-06-01", kind: "news" },
      });
      assert.equal(poisoned.response.status, 200);
      const poisonedPayload = (await poisoned.response.json()) as DraftPayload;
      assert.equal(poisonedPayload.qa?.passed, true, poisonedPayload.qa?.reasons.map((item) => item.reason).join("; "));
      assert.equal(poisonedPayload.checked, false);
      assert.equal(poisonedPayload.cocoDraft, "drafted");
      const poisonedCard = await readCard(poisoned.card.id);
      assert.equal(poisonedCard.qa?.passed, true);
      assert.equal(poisonedCard.checked, false);
      assert.equal(poisonedCard.cocoDraft, "drafted");

      const nh = fillApprovedVariant("us-v2-direct-nh", { company: COMPANY, firstName: FIRST });
      assert.ok(nh);
      const exactNh = await postDraft({
        id: "exact-nh",
        variantId: "us-v2-direct-nh",
        subject: nh.subject,
        body: nh.body,
        hook: null,
        noFact: true,
      });
      assert.equal(exactNh.response.status, 200);
      const exactPayload = (await exactNh.response.json()) as DraftPayload;
      assert.equal(exactPayload.qa?.passed, true, exactPayload.qa?.reasons.map((item) => item.reason).join("; "));
      assert.equal(exactPayload.checked, true);
      assert.equal(exactPayload.cocoDraft, "checked");
      const exactCard = await readCard(exactNh.card.id);
      assert.equal(exactCard.qa?.status, "PASS");
      assert.equal(exactCard.checked, true);
      assert.equal(exactCard.cocoDraft, "checked");

      const editedNh = await postDraft({
        id: "edited-nh",
        variantId: "us-v2-direct-nh",
        subject: nh.subject,
        body: nh.body.replace("hoodoos", "hills"),
        hook: null,
        noFact: true,
      });
      const editedPayload = (await editedNh.response.json()) as DraftPayload;
      assert.equal(editedPayload.qa?.passed, false);
      assert.equal(editedPayload.qa?.failedRules.includes("Q8"), true);
      assert.equal(editedPayload.checked, false);
      assert.equal(editedPayload.cocoDraft, "drafted");
    } finally {
      if (priorCards == null) delete process.env.HUNTER_CARDS_TOKEN;
      else process.env.HUNTER_CARDS_TOKEN = priorCards;
    }
  });

  test("a shortened Maplesoft name passes Q8, the humanizer, the live banner, and the outreach check", async () => {
    const org = "Maplesoft Group, an SEB Company";
    const rewrite = "I saw Maplesoft Group celebrated its 30th anniversary.";
    const source = "Maplesoft Group marked 30 years with its team.";
    const hook = { text: source, sourceUrl: "https://maplesoft.example/news", sourceDate: "2026-06-01", kind: "news" as const };
    const priorCards = process.env.HUNTER_CARDS_TOKEN;
    process.env.HUNTER_CARDS_TOKEN = CARDS;
    try {
      for (const companyName of [org, "Maplesoft Group", "Maplesoft"]) {
        const letter = fillApprovedVariant("us-v3-question", { company: companyName, firstName: FIRST, hook: rewrite });
        assert.ok(letter, companyName);
        const voice = humanizerCheck(
          letter.subject,
          letter.body,
          { hookText: source },
          { org, buyerName: "Ada North", hook: { text: source } },
          "us-v3-question",
        );
        assert.equal(voice.pass, true, `${companyName}: ${voice.notes.join("; ")}`);
        const qa = runQaScript(
          passInput({
            variantId: "us-v3-question",
            companyName: org,
            subject: letter.subject,
            body: letter.body,
            firstName: FIRST,
            hook,
          }),
        );
        assert.equal(qa.status, "PASS", `${companyName}: ${qa.reasons.map((item) => item.reason).join("; ")}`);
        assert.equal(qa.failedRules.includes("Q8"), false, companyName);

        const posted = await postDraft({
          id: `maplesoft-${companyName.length}`,
          variantId: "us-v3-question",
          subject: letter.subject,
          body: letter.body,
          org,
          hook,
        });
        assert.equal(posted.response.status, 200, companyName);
        const payload = (await posted.response.json()) as DraftPayload;
        assert.equal(payload.checked, true, `${companyName}: ${payload.qa?.reasons.map((item) => item.reason).join("; ")}`);
        assert.equal(payload.qa?.passed, true, companyName);
        assert.equal(payload.cocoDraft, "checked", companyName);
        const record = JSON.parse(posted.redis.hashes.get(HUNTER_OUTREACH_KEY)?.[posted.card.id] ?? "null") as OutreachRecord;
        const view = cocoJoin(posted.card, record, [], TODAY);
        assert.equal(view.org, org, companyName);
        assert.equal(view.buyerName, "Ada North", companyName);
        assert.equal(view.variantId, "us-v3-question", companyName);
        assert.equal(view.humanizerPass, true, `${companyName}: ${view.humanizerNotes.join("; ")}`);
        const html = renderToStaticMarkup(
          createElement(LeadCardActions, {
            cardId: posted.card.id,
            coco: view,
            subject: letter.subject,
            body: letter.body,
          }),
        );
        assert.equal(html.includes("This letter is not ready to send."), false, companyName);
        assert.equal(html.includes("The letter needs one specific reference to this company or role."), false, companyName);
      }

      const other = fillApprovedVariant("us-v3-question", { company: "OtherCo", firstName: FIRST, hook: rewrite });
      assert.ok(other);
      const unrelated = approvedVariantCheck({
        variantId: "us-v3-question",
        subject: other.subject,
        body: other.body,
        company: org,
        firstName: FIRST,
        hook: source,
      });
      assert.equal(unrelated.ok, false);
      const unrelatedQa = runQaScript(
        passInput({
          variantId: "us-v3-question",
          companyName: org,
          subject: other.subject,
          body: other.body,
          hook,
        }),
      );
      assert.equal(unrelatedQa.failedRules.includes("Q8"), true);
      assert.match(unrelatedQa.reasons.map((item) => item.reason).join(" "), /approved template/);

      const short = fillApprovedVariant("us-v3-question", { company: "Maplesoft", firstName: FIRST, hook: rewrite });
      const mid = fillApprovedVariant("us-v3-question", { company: "Maplesoft Group", firstName: FIRST, hook: rewrite });
      assert.ok(short && mid);
      const mixed = runQaScript(
        passInput({
          variantId: "us-v3-question",
          companyName: org,
          subject: short.subject,
          body: mid.body,
          hook,
        }),
      );
      assert.equal(mixed.failedRules.includes("Q8"), true);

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
      assert.ok(wordCount(generic) <= 180, String(wordCount(generic)));
      const genericVoice = humanizerCheck(
        "A note for the team",
        generic,
        { hookText: source },
        { org, buyerName: "Ada North", hook: { text: source } },
        "us-v3-question",
      );
      assert.equal(genericVoice.pass, false);
      assert.equal(genericVoice.notes.some((note) => note.includes("specific reference")), true, genericVoice.notes.join("; "));
      const genericHtml = renderToStaticMarkup(
        createElement(LeadCardActions, {
          cardId: "generic",
          coco: emptyCoco({
            stage: "draft-ready",
            stageLabel: "Draft ready",
            touch: 1,
            variantId: "us-v3-question",
            org,
            buyerName: "Ada North",
            letterHook: source,
            cardHook: source,
            subject: "A note for the team",
            body: generic,
          }),
          subject: "A note for the team",
          body: generic,
        }),
      );
      assert.equal(genericHtml.includes("This letter is not ready to send."), true);
      assert.equal(genericHtml.includes("The letter needs one specific reference to this company or role."), true);

      const legalHook = "I saw the team celebrated its 30th anniversary.";
      const legalSource = { text: "The team marked 30 years together.", sourceUrl: "https://example.com/news", sourceDate: "2026-06-01" };
      const legalNames: Array<[string, string]> = [
        ["Acme Widgets, Inc.", "Acme Widgets"],
        ["North Line Ltd.", "North Line"],
        ["Harbor Corp.", "Harbor"],
        ["Bright Path LLC", "Bright Path"],
        ["Summit LLP", "Summit"],
        ["Prairie ULC", "Prairie"],
        ["Field Co.", "Field"],
        ["Alpine PLC", "Alpine"],
        ["Keller GmbH", "Keller"],
        ["Foo Labs, a division of Bar Holdings", "Foo Labs"],
      ];
      for (const [full, shortName] of legalNames) {
        for (const variantId of ["us-v2-direct", "us-v2-direct-nh"] as const) {
          const hooked = variantId === "us-v2-direct";
          const letter = fillApprovedVariant(variantId, {
            company: shortName,
            firstName: FIRST,
            hook: hooked ? legalHook : undefined,
          });
          assert.ok(letter, `${variantId} ${full}`);
          const result = runQaScript(
            passInput({
              variantId,
              companyName: full,
              domain: "example.com",
              email: "ada@example.com",
              subject: letter.subject,
              body: letter.body,
              firstName: FIRST,
              hook: hooked ? legalSource : null,
              noFact: !hooked,
            }),
          );
          assert.equal(result.status, "PASS", `${variantId} ${full}: ${result.reasons.map((item) => item.reason).join("; ")}`);
          assert.equal(result.failedRules.includes("Q8"), false, `${variantId} ${full}`);
        }
      }
    } finally {
      if (priorCards == null) delete process.env.HUNTER_CARDS_TOKEN;
      else process.env.HUNTER_CARDS_TOKEN = priorCards;
    }
  });
});
