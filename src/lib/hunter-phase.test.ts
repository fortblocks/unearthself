import assert from "node:assert/strict";
import test from "node:test";
import { classifyApolloReveal, classifyApolloSearch } from "./apollo.ts";
import { dryRunFixtures } from "./hunter-dry-run.ts";
import {
  HUNTER_CALLS_PER_RUN_DEFAULT,
  HUNTER_FUNCTION_MAX_SECONDS,
  HUNTER_LOCK_TTL_SECONDS,
  HUNTER_MODEL_ID,
  HUNTER_QUALITY_FLOOR_DEFAULT,
  HUNTER_RESET_KEYS,
  callsAvailablePerDay,
  hunterDailyFiledCap,
  hunterKilled,
  hunterMonthlyDollarCap,
  runsPerWorkingDay,
} from "./hunter-config.ts";
import { acquireHunterLock, lockCanOverlap, releaseHunterLock } from "./hunter-lock.ts";
import {
  HUNTER_KNOWN_BAD,
  HUNTER_KNOWN_GOOD,
  HUNTER_LIVE_LIST,
  addDays,
  addDrop,
  alarmAuthorizationHeader,
  alarmWebhookBody,
  alarmWebhookTargets,
  applyReviewExpiry,
  belowMedianAlarm,
  bookedThisMonth,
  cardDedupeKey,
  caslBasis,
  clearEmailWhenUnsolicited,
  classifyPageResponse,
  dailyFileRoom,
  deliverAlarmWebhooks,
  dncBlocks,
  alignMailUnit,
  checkEmailMx,
  mxDohHost,
  doNotContactKey,
  emailDomainHasMx,
  mailboxAlreadySettled,
  mergeHunterCompanies,
  mxDohRequest,
  mxExchangeDelivers,
  mxFailureStatus,
  readDohMx,
  resolveMxOverDoh,
  storedEmailMx,
  emptyFunnel,
  heartbeatLate,
  hookFreshness,
  isDuplicateCard,
  capSpend,
  dollarsToTicks,
  dncUpsertPlan,
  makeDncEntry,
  makeRunClock,
  monthSpendFromCounts,
  noteModelSpend,
  pageShowsMovedOn,
  successorOnPage,
  methodStats,
  monthlyCapLabel,
  monthlyCapState,
  quoteSnippet,
  readModelUsage,
  reserveCounter,
  resetMayTouch,
  retryDelayMs,
  shouldAbandon,
  zeroCandidateAlarm,
} from "./hunter-phase.ts";
import { isContactReady } from "./hunter-cap.ts";
import { draftDropReason, fileHunterCards, verifyHunterDrafts } from "./leads-hunter.ts";
import { edmontonClock, nightlyDue, nightlySkip, withinWorkingHours } from "./hunter-time.ts";
import { HUNTER_SEARCH_MODEL, parseXaiSearchResponse, searchWithRetries, xaiDeprecationSignal } from "./xai-search.ts";

test("the old lock can overlap a slow run and the new lock cannot", () => {
  assert.equal(lockCanOverlap(120), true);
  assert.equal(lockCanOverlap(HUNTER_LOCK_TTL_SECONDS), false);
  assert.ok(HUNTER_LOCK_TTL_SECONDS > 300);
});

test("the lock is taken only when absent and released only by the holder", async () => {
  let stored: string | null = null;
  const client = {
    set: async (_key: string, value: string, opts: { nx: true; ex: number }) => {
      assert.equal(opts.nx, true);
      assert.ok(opts.ex > 300);
      if (stored) return null;
      stored = value;
      return "OK";
    },
    eval: async (_script: string, _keys: string[], args: string[]) => {
      if (stored !== args[0]) return 0;
      stored = null;
      return 1;
    },
  };
  assert.equal(await acquireHunterLock(client, "holder"), true);
  assert.equal(await acquireHunterLock(client, "other"), false);
  assert.equal(await releaseHunterLock(client, "other"), false);
  assert.equal(stored, "holder");
  assert.equal(await releaseHunterLock(client, "holder"), true);
  assert.equal(stored, null);
});

test("working hours stay on the Edmonton clock through daylight saving", () => {
  const winterOpen = new Date("2026-01-15T14:00:00.000Z");
  const winterBefore = new Date("2026-01-15T13:59:00.000Z");
  const summerOpen = new Date("2026-07-15T13:00:00.000Z");
  const summerBefore = new Date("2026-07-15T12:59:00.000Z");
  assert.equal(edmontonClock(winterOpen).hour, 7);
  assert.equal(edmontonClock(winterBefore).hour, 6);
  assert.equal(edmontonClock(summerOpen).hour, 7);
  assert.equal(edmontonClock(summerBefore).hour, 6);
  assert.equal(withinWorkingHours(winterOpen, 7, 19), true);
  assert.equal(withinWorkingHours(winterBefore, 7, 19), false);
  assert.equal(withinWorkingHours(summerOpen, 7, 19), true);
  assert.equal(withinWorkingHours(summerBefore, 7, 19), false);
  assert.equal(withinWorkingHours(new Date("2026-01-15T02:00:00.000Z"), 7, 19), false);
});

test("the nightly sweep runs at 4am Edmonton once, in both standard time and daylight time", () => {
  const winterDue = new Date("2026-01-15T11:00:00.000Z");
  const winterEarly = new Date("2026-01-15T10:00:00.000Z");
  const summerDue = new Date("2026-07-15T10:00:00.000Z");
  const summerLate = new Date("2026-07-15T11:00:00.000Z");
  assert.equal(edmontonClock(winterDue).hour, 4);
  assert.equal(edmontonClock(summerDue).hour, 4);
  assert.equal(nightlyDue(winterDue, ""), true);
  assert.equal(nightlyDue(summerDue, ""), true);
  assert.equal(nightlySkip(winterEarly, ""), "not-4am");
  assert.equal(nightlySkip(summerLate, ""), "not-4am");
  assert.equal(nightlySkip(winterDue, "2026-01-15"), "already-swept");
  assert.equal(nightlyDue(winterDue, "2026-01-15"), false);
});

test("a working day is 24 runs and 72 always-on calls, with no daily call cap", () => {
  assert.equal(runsPerWorkingDay(7, 19), 24);
  assert.equal(HUNTER_CALLS_PER_RUN_DEFAULT, 3);
  assert.equal(callsAvailablePerDay(HUNTER_CALLS_PER_RUN_DEFAULT, 7, 19), 72);
  assert.equal(HUNTER_FUNCTION_MAX_SECONDS, 300);
});

test("an xAI error, a deprecation, or a missing search is not zero results", () => {
  assert.equal(xaiDeprecationSignal(410, new Headers(), ""), true);
  assert.equal(xaiDeprecationSignal(200, new Headers({ deprecation: "true" }), ""), true);
  assert.equal(xaiDeprecationSignal(200, new Headers(), "this company is not deprecated"), false);
  const emptySearch = parseXaiSearchResponse({
    output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", content: [{ type: "output_text", text: '{ "companies": [] }' }] },
    ],
  });
  assert.equal("error" in emptySearch, false);
  if (!("error" in emptySearch)) assert.equal(emptySearch.companies && Array.isArray(emptySearch.companies) ? emptySearch.companies.length : -1, 0);
  const noSearch = parseXaiSearchResponse({
    output: [{ type: "message", content: [{ type: "output_text", text: '{ "companies": [] }' }] }],
  });
  assert.equal("error" in noSearch, true);
  const badShape = parseXaiSearchResponse({ output: [] });
  assert.equal("error" in badShape, true);
});

test("dollars are recorded only when the response names them", () => {
  const ticks = readModelUsage({ usage: { input_tokens: 10, output_tokens: 4, cost_in_usd: 0.02, cost_in_usd_ticks: 37756000 } });
  assert.equal(ticks.dollars, 37756000 / 10_000_000_000);
  assert.equal(ticks.inputTokens, 10);
  assert.equal(ticks.outputTokens, 4);
  const named = readModelUsage({ usage: { cost_in_usd: 0.02 } });
  assert.equal(named.dollars, 0.02);
  const unnamed = readModelUsage({ usage: { prompt_tokens: 3, completion_tokens: 1 } });
  assert.equal(unnamed.dollars, null);
  assert.equal(unnamed.inputTokens, 3);
  assert.equal(monthlyCapLabel(monthlyCapState(null, null)), "no cap set");
  assert.equal(hunterMonthlyDollarCap(""), 60);
  assert.equal(monthlyCapState(60), "stop");
  assert.equal(monthlyCapState(47), "ok");
  assert.equal(monthlyCapState(48), "warn");
  assert.equal(monthlyCapState(8, 10), "warn");
  assert.equal(monthlyCapState(10, 10), "stop");
  assert.equal(monthlyCapState(null, 10), "unknown");
  assert.equal(hunterKilled(""), false);
  assert.equal(hunterKilled("on"), true);
  assert.equal(HUNTER_MODEL_ID, HUNTER_SEARCH_MODEL);
  assert.equal(HUNTER_MODEL_ID, "grok-4.20-0309-non-reasoning");
});

test("retries back off and then abandon the run", async () => {
  assert.equal(retryDelayMs(1, () => 0), 400);
  assert.equal(retryDelayMs(2, () => 0), 800);
  assert.equal(shouldAbandon(2, 2), false);
  assert.equal(shouldAbandon(3, 2), true);
  const original = globalThis.fetch;
  const previousKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-test-key";
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("down", { status: 503 });
  };
  try {
    const slept: number[] = [];
    const failed = await searchWithRetries({
      system: "s",
      prompt: "p",
      timeoutMs: 1000,
      maxRetries: 2,
      beforeAttempt: async () => ({ allowed: true }),
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    assert.equal("error" in failed, true);
    if ("error" in failed) assert.equal(failed.abandoned, true);
    assert.equal(calls, 3);
    assert.equal(slept.length, 2);
    calls = 0;
    const blocked = await searchWithRetries({
      system: "s",
      prompt: "p",
      timeoutMs: 1000,
      maxRetries: 2,
      beforeAttempt: async () => ({ allowed: false }),
      sleep: async () => {
        throw new Error("should not sleep");
      },
    });
    assert.equal(calls, 0);
    if ("error" in blocked) assert.match(blocked.error, /Stopped for time/);
    calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response("no", { status: 401 });
    };
    const denied = await searchWithRetries({
      system: "s",
      prompt: "p",
      timeoutMs: 1000,
      maxRetries: 2,
      beforeAttempt: async () => ({ allowed: true }),
      sleep: async () => {
        throw new Error("should not sleep");
      },
    });
    assert.equal(calls, 1);
    if ("error" in denied) assert.equal(denied.abandoned, true);
  } finally {
    globalThis.fetch = original;
    if (previousKey == null) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousKey;
  }
});

test("Apollo treats an error shape as a failure and an empty people list as zero results", () => {
  assert.deepEqual(classifyApolloSearch(200, { people: [] }, new Headers()), { empty: true });
  const bad = classifyApolloSearch(200, { error: "no" }, new Headers());
  assert.equal("failure" in bad, true);
  const gone = classifyApolloSearch(410, { people: [] }, new Headers());
  assert.equal("failure" in gone, true);
  const warned = classifyApolloReveal(200, { person: null }, new Headers({ warning: "299 - deprecated endpoint" }));
  assert.equal("failure" in warned, true);
  assert.deepEqual(classifyApolloReveal(200, { person: { id: "p" } }, new Headers()), { empty: false });
});

test("counters stop at the cap and give the count back", async () => {
  let value = 48;
  const client = {
    incr: async () => {
      value += 1;
      return value;
    },
    decr: async () => {
      value -= 1;
      return value;
    },
  };
  const reserved = await reserveCounter(client, "unearth:hunter:calls:v1:2026-11-19", 48);
  assert.equal(reserved.allowed, false);
  assert.equal(value, 48);
});

test("alarms separate a broken run from a quiet one, and a late heartbeat", () => {
  assert.equal(zeroCandidateAlarm(0, false), true);
  assert.equal(zeroCandidateAlarm(0, true), false);
  assert.equal(zeroCandidateAlarm(2, false), false);
  assert.equal(belowMedianAlarm(1, [4, 4, 4, 4]), true);
  assert.equal(belowMedianAlarm(3, [4, 4, 4, 4]), false);
  assert.equal(belowMedianAlarm(0, []), false);
  assert.equal(belowMedianAlarm(0, [0, 0]), false);
  const late = heartbeatLate("2026-11-19T15:00:00.000Z", new Date("2026-11-19T16:00:00.000Z"), true);
  assert.equal(late.late, true);
  const fresh = heartbeatLate("2026-11-19T15:50:00.000Z", new Date("2026-11-19T16:00:00.000Z"), true);
  assert.equal(fresh.late, false);
});

test("hook freshness is fresh through 90 days, older through 365, and no hook after that", () => {
  const today = "2026-11-20";
  assert.equal(hookFreshness(addDays(today, -90), today), "fresh");
  assert.equal(hookFreshness(addDays(today, -91), today), "older");
  assert.equal(hookFreshness(addDays(today, -365), today), "older");
  assert.equal(hookFreshness(addDays(today, -366), today), "none");
  assert.equal(hookFreshness("", today), "none");
  assert.equal(hookFreshness("not-a-date", today), "none");
});

test("dedupe, do-not-contact, and a book reset stay apart", () => {
  assert.equal(cardDedupeKey("WWW.Northwind.Example", "Ada@Northwind.Example"), "northwind.example|ada@northwind.example");
  assert.equal(
    isDuplicateCard([{ domain: "WWW.Northwind.Example", email: "Ada@Northwind.Example" }], "northwind.example", "ada@northwind.example"),
    true,
  );
  const entry = makeDncEntry({ domain: "lost.example", reason: "lost", today: "2026-11-19", cooldownDays: 90 });
  assert.equal(dncBlocks([entry], "lost.example", "a@lost.example", "2026-11-19"), true);
  assert.equal(dncBlocks([entry], "lost.example", "a@lost.example", "2027-03-01"), false);
  const unsub = makeDncEntry({ domain: "stop.example", email: "a@stop.example", reason: "unsubscribe", today: "2026-11-19" });
  assert.equal(unsub.until, "never");
  assert.equal(dncBlocks([unsub], "stop.example", "a@stop.example", "2099-01-01"), true);
  const gmail = makeDncEntry({ domain: "gmail.com", email: "ada@gmail.com", reason: "unsubscribe", today: "2026-11-19" });
  assert.equal(dncBlocks([gmail], "northwind.example", "ada@gmail.com", "2099-01-01"), true);
  assert.equal(dncBlocks([gmail], "northwind.example", "bea@northwind.example", "2099-01-01"), false);
  assert.equal(dncBlocks([gmail], "gmail.com", "other@gmail.com", "2099-01-01"), false);
  const asked = makeDncEntry({ domain: "stop.example", reason: "dont-contact", today: "2026-11-19" });
  assert.equal(dncBlocks([asked], "stop.example", "", "2099-01-01"), true);
  assert.equal(dncBlocks([entry], "other.example", "", "2026-11-19"), false);
  assert.equal(resetMayTouch(doNotContactKey()), false);
  assert.equal(HUNTER_RESET_KEYS.includes("unearth:hunter:dnc:v1" as "unearth:leads:v1"), false);
  assert.equal(resetMayTouch("unearth:leads:v1"), true);
});

test("drop reasons, the quality floor, and the fixture dry run", () => {
  const draft = {
    domain: "empty.example",
    org: "Empty Example",
    place: "Berlin",
    industry: "other",
    sizeBand: "",
    sourceUrl: "https://other.example/about",
    signals: [],
    profileSignals: [],
    buyer: { name: "", title: "", email: "", emailSource: "" },
  };
  assert.equal(draftDropReason(draft, "", "anywhere", "timed-out"), "timed-out");
  assert.equal(draftDropReason(draft, "", "anywhere", "ok"), "page-empty");
  assert.equal(draftDropReason(draft, "Someone else", "anywhere", "ok"), "name-missing");
  assert.equal(draftDropReason({ ...draft, sourceUrl: "https://other.example" }, "Empty Example", "anywhere", "ok"), "domain-mismatch");
  assert.equal(classifyPageResponse(403, "no", false).reason, "blocked");
  assert.equal(classifyPageResponse(200, "  ", false).reason, "page-empty");
  assert.equal(classifyPageResponse(200, "hello", true).reason, "timed-out");

  const source = "https://weak.example/about";
  const cards = verifyHunterDrafts(
    [
      {
        ...draft,
        domain: "weak.example",
        org: "Weak Example",
        place: "",
        sourceUrl: source,
      },
    ],
    { [source]: "Weak Example sells paper. Headquarters in Calgary, Canada." },
    { regionId: "anywhere", today: "2026-11-19" },
  );
  assert.equal(cards.length, 1);
  assert.ok((cards[0]?.hunterScore ?? 100) < HUNTER_QUALITY_FLOOR_DEFAULT);
  const dropped = fileHunterCards([], cards, { today: "2026-11-19", pages: { [source]: "Weak Example sells paper. Headquarters in Calgary, Canada." } });
  assert.equal(dropped.filed, 0);
  assert.equal(dropped.drops["below-quality-floor"], 1);
  const kept = fileHunterCards([], cards, { today: "2026-11-19", floor: 0, pages: { [source]: "Weak Example sells paper. Headquarters in Calgary, Canada." } });
  assert.equal(kept.filed, 0);
  const withHit = cards.map((card) => ({
    ...card,
    place: "Calgary, Canada",
    city: "Calgary" as const,
    profileHits: [{ id: "outdoor", label: "Outdoor", sourceUrl: card.sourceUrl }],
  }));
  const filedThin = fileHunterCards([], withHit, { today: "2026-11-19", floor: 0 });
  assert.equal(filedThin.filed, 1);

  const blocked = fileHunterCards(kept.companies, cards, {
    today: "2026-11-19",
    floor: 0,
    dnc: [makeDncEntry({ domain: "weak.example", reason: "skipped", today: "2026-11-19", cooldownDays: 90 })],
  });
  assert.equal(blocked.drops["do-not-contact"], 1);
  assert.equal(blocked.filed, 0);

  const funnel = dryRunFixtures(HUNTER_QUALITY_FLOOR_DEFAULT);
  assert.equal(HUNTER_LIVE_LIST.length, 0);
  assert.equal(HUNTER_KNOWN_GOOD[0]?.expect, "file");
  assert.equal(HUNTER_KNOWN_BAD.length, 2);
  assert.equal(funnel.filed, 1);
  assert.equal(funnel.drops["page-empty"], 1);
  assert.equal(funnel.drops["below-quality-floor"], 1);
  assert.deepEqual(funnel.held, ["empty.example"]);
  const counted = emptyFunnel();
  addDrop(counted, "no-mx");
  assert.equal(counted.drops["no-mx"], 1);
});

test("facts, CASL, and MX stay on the card without probing a mailbox", async () => {
  const page = "Northwind Example. Ada North, Head of People, ada@northwind.example.";
  const basis = caslBasis(page, "ada@northwind.example", "Head of People", "https://northwind.example/about");
  assert.equal(basis?.roleFit, true);
  assert.equal(basis?.noUnsolicitedNotice, true);
  assert.equal(basis?.publishedOn, "https://northwind.example/about");
  const refused = caslBasis(`${page} Please do not email us.`, "ada@northwind.example", "Head of People", "https://northwind.example/about");
  assert.equal(refused?.noUnsolicitedNotice, false);
  const company = { org: "Northwind", email: "ada@northwind.example", cardFlags: [] as string[] };
  const held = clearEmailWhenUnsolicited(company, `${page} Please do not email us.`);
  assert.equal(held.org, "Northwind");
  assert.equal(held.email, "");
  assert.deepEqual(held.cardFlags, ["No unsolicited email"]);
  assert.equal(clearEmailWhenUnsolicited(company, page).email, "ada@northwind.example");
  assert.match(quoteSnippet(page, "Ada North"), /Ada North/);
  const markedUp = `<style>.hero{color:#fff;}</style><div class="hero">Northwind Example. Ada North, Head of People.</div>`;
  const cleaned = quoteSnippet(markedUp, "Ada North");
  assert.match(cleaned, /Ada North/);
  assert.equal(cleaned.includes("<"), false);
  assert.equal(cleaned.includes("color"), false);
  assert.equal(quoteSnippet(`<div class="x">{ color: #fff; }</div>`, "color"), "");
  let looked = 0;
  const fixture = await emailDomainHasMx("ada@northwind.example", async () => {
    looked += 1;
    return [{ exchange: "mail.northwind.example" }];
  });
  assert.equal(fixture, false);
  assert.equal(looked, 0);
  const live = await emailDomainHasMx("ada@northwind.test", async () => [{ exchange: "mail.northwind.test" }]);
  assert.equal(live, true);
  const unknown = await checkEmailMx("ada@northwind.test", async () => {
    const error = new Error("timed out");
    (error as { code?: string }).code = "ETIMEOUT";
    throw error;
  });
  assert.equal(unknown, "unknown");
  const enodata = Object.assign(new Error("queryMx ENODATA"), { code: "ENODATA" });
  const enotfound = Object.assign(new Error("queryMx ENOTFOUND"), { code: "ENOTFOUND" });
  assert.equal(mxFailureStatus(enodata), "unknown");
  assert.equal(mxFailureStatus(enotfound), "unknown");
  assert.equal(mxFailureStatus(new Error("socket hang up")), "unknown");
  assert.equal(await checkEmailMx("ada@loopio.com", async () => {
    throw enodata;
  }), "unknown");
  assert.equal(await checkEmailMx("ada@pathpoint.com", async () => {
    throw enotfound;
  }), "unknown");
  assert.equal(storedEmailMx("unknown"), undefined);
  assert.equal(storedEmailMx("unknown") === false, false);
  assert.equal(storedEmailMx("yes"), true);
  assert.equal(storedEmailMx("no"), false);
  assert.equal(await checkEmailMx("ada@loopio.com", async () => [{ exchange: "." }]), "no");
  assert.equal(await checkEmailMx("ada@loopio.com", async () => [{ exchange: "mail.loopio.com" }]), "yes");
  assert.equal(mxExchangeDelivers("."), false);
  assert.equal(mxExchangeDelivers("mail.loopio.com."), true);
});

test("DNS-over-HTTPS counts only a clean no, and every other result stays unknown", async () => {
  const mx = { Status: 0, Answer: [{ type: 15, data: "10 mail.loopio.com." }] };
  assert.equal(readDohMx(mx).status, "yes");
  assert.equal(readDohMx({ Status: 0 }).status, "no");
  assert.equal(readDohMx({ Status: 0, Answer: [] }).status, "no");
  assert.equal(readDohMx({ Status: 0, Answer: [{ type: 5, data: "loopio.com." }] }).status, "no");
  assert.equal(readDohMx({ Status: 3 }).status, "no");
  assert.equal(readDohMx({ Status: 0, Answer: [{ type: 15, data: "0 ." }] }).status, "no");
  assert.equal(readDohMx({ Status: 2 }).status, "unusable");
  assert.equal(readDohMx({ Status: 5 }).status, "unusable");
  assert.equal(readDohMx({ Status: "0" }).status, "unusable");
  assert.deepEqual(mxDohRequest("loopio.com", "google"), {
    url: "https://dns.google/resolve?name=loopio.com&type=MX",
    headers: { accept: "application/dns-json" },
  });
  assert.equal(mxDohRequest("pathpoint.com", "cloudflare").url, "https://cloudflare-dns.com/dns-query?name=pathpoint.com&type=MX");

  async function lookup(fetchImpl: (url: string) => Promise<Response> | Response) {
    const urls: string[] = [];
    try {
      const records = await resolveMxOverDoh("loopio.com", async (url) => {
        urls.push(url);
        return fetchImpl(url);
      });
      return { urls, records, failed: false as const };
    } catch (error) {
      return { urls, records: [], failed: true as const, code: (error as { code?: string }).code };
    }
  }

  const found = await lookup(async () => Response.json(mx));
  assert.equal(found.failed, false);
  assert.deepEqual(found.records, [{ exchange: "mail.loopio.com" }]);
  assert.equal(found.urls.length, 1);
  assert.match(found.urls[0] ?? "", /^https:\/\/dns\.google\/resolve\?/);

  const empty = await lookup(async () => Response.json({ Status: 0 }));
  assert.deepEqual(empty.records, []);
  assert.equal(empty.urls.length, 1);

  const nx = await lookup(async () => Response.json({ Status: 3 }));
  assert.deepEqual(nx.records, []);
  assert.equal(nx.urls.length, 1);

  const nullMx = await lookup(async () => Response.json({ Status: 0, Answer: [{ type: 15, data: "0 ." }] }));
  assert.deepEqual(nullMx.records, []);
  assert.equal(nullMx.urls.length, 1);

  const servfail = await lookup(async () => Response.json({ Status: 2 }));
  assert.equal(servfail.failed, true);
  assert.equal(servfail.code, "EMXUNKNOWN");
  assert.equal(servfail.urls.length, 2);
  assert.match(servfail.urls[1] ?? "", /^https:\/\/cloudflare-dns\.com\/dns-query\?/);
  assert.equal(await checkEmailMx("ada@loopio.com", async () => {
    await resolveMxOverDoh("loopio.com", async () => Response.json({ Status: 2 }));
    return [];
  }), "unknown");

  const http = await lookup(async () => new Response("nope", { status: 500 }));
  assert.equal(http.failed, true);
  assert.equal(http.urls.length, 2);

  const badJson = await lookup(async () => new Response("not-json", { status: 200 }));
  assert.equal(badJson.failed, true);
  assert.equal(badJson.urls.length, 2);

  const timedOut = await lookup(async () => {
    throw Object.assign(new Error("timed out"), { name: "TimeoutError", code: "ETIMEOUT" });
  });
  assert.equal(timedOut.failed, true);
  assert.equal(timedOut.urls.length, 2);
  assert.equal(storedEmailMx(await checkEmailMx("ada@loopio.com", async () => {
    throw Object.assign(new Error("timed out"), { code: "ETIMEOUT" });
  })), undefined);

  const fallback = await lookup(async (url) => {
    if (url.includes("dns.google")) return new Response("down", { status: 503 });
    return Response.json({ Status: 0, Answer: [{ type: 15, data: "5 mx.pathpoint.com." }] });
  });
  assert.equal(fallback.failed, false);
  assert.deepEqual(fallback.records, [{ exchange: "mx.pathpoint.com" }]);
  assert.equal(fallback.urls.length, 2);
});

test("a host that does not convert to ASCII stays unknown and is not queried", async () => {
  assert.equal(mxDohHost("loopio.com"), "loopio.com");
  assert.equal(mxDohHost("bücher.de"), "xn--bcher-kva.de");
  assert.equal(mxDohHost("exa mple.com"), null);
  assert.equal(mxDohHost(""), null);
  for (const host of ["a/b.com", "a?b.com", "a#b.com", "a\\b.com", "a%b.com", "a.com/x"]) {
    assert.equal(mxDohHost(host), null);
  }
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return Response.json({ Status: 0, Answer: [{ type: 15, data: "10 mail.loopio.com." }] });
  };
  await assert.rejects(resolveMxOverDoh("exa mple.com", fetchImpl), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "EMXUNKNOWN");
    return true;
  });
  assert.equal(calls, 0);
  assert.equal(await checkEmailMx("ada@exa mple.com", (host) => resolveMxOverDoh(host, fetchImpl)), "unknown");
  assert.equal(await checkEmailMx("a@a/b.com", (host) => resolveMxOverDoh(host, fetchImpl)), "unknown");
  assert.equal(storedEmailMx("unknown"), undefined);
  assert.equal(storedEmailMx(await checkEmailMx("ada@exa mple.com", (host) => resolveMxOverDoh(host, fetchImpl))), undefined);
  assert.equal(calls, 0);
  const urls: string[] = [];
  const found = await resolveMxOverDoh("bücher.de", async (url) => {
    urls.push(url);
    return Response.json({ Status: 0, Answer: [{ type: 15, data: "10 mail.example." }] });
  });
  assert.deepEqual(found, [{ exchange: "mail.example" }]);
  assert.match(urls[0] ?? "", /name=xn--bcher-kva\.de/);
});

test("email, its source, and its mailbox mark stay one unit", () => {
  type MailRow = { id: string; email: string; emailSource: string; review: string; emailMx?: boolean };
  const start: MailRow[] = [{ id: "c", email: "ada@loopio.com", emailSource: "Apollo", review: "unreviewed" }];
  const hunterFalse: MailRow[] = [{ id: "c", email: "", emailSource: "", emailMx: false, review: "unreviewed" }];
  const fresh: MailRow[] = [{ id: "c", email: "ada@loopio.com", emailSource: "Apollo", review: "unreviewed" }];
  const kept = mergeHunterCompanies(start, hunterFalse, fresh);
  assert.equal(kept[0]?.email, "ada@loopio.com");
  assert.equal(kept[0]?.emailSource, "Apollo");
  assert.equal(kept[0]?.emailMx, undefined);
  assert.equal(Object.hasOwn(kept[0] ?? {}, "emailMx"), false);

  const manual = mergeHunterCompanies(
    [{ id: "c", email: "ada@loopio.com", emailSource: "Apollo", emailMx: true }],
    [{ id: "c", email: "ada@loopio.com", emailSource: "Apollo", emailMx: false }],
    [{ id: "c", email: "ada@loopio.com", emailSource: "Apollo", emailMx: true }],
  );
  assert.equal(manual[0]?.email, "ada@loopio.com");
  assert.equal(manual[0]?.emailMx, true);

  const filled = mergeHunterCompanies(
    [{ id: "c", email: "", emailSource: "" }],
    [{ id: "c", email: "ada@pathpoint.com", emailSource: "Apollo", emailMx: true }],
    [{ id: "c", email: "", emailSource: "" }],
  );
  assert.equal(filled[0]?.email, "ada@pathpoint.com");
  assert.equal(filled[0]?.emailSource, "Apollo");
  assert.equal(filled[0]?.emailMx, true);

  const sameAddressNo = mergeHunterCompanies(
    [{ id: "c", email: "", emailSource: "" }],
    [{ id: "c", email: "", emailSource: "", emailMx: false }],
    [{ id: "c", email: "", emailSource: "" }],
  );
  assert.equal(sameAddressNo[0]?.email, "");
  assert.equal(sameAddressNo[0]?.emailMx, false);

  const recorded = alignMailUnit(
    { email: "ada@loopio.com", emailSource: "Apollo", emailMx: true },
    { email: "ada@loopio.com", emailSource: "Apollo" },
    { email: "ada@loopio.com", emailSource: "Apollo" },
  );
  assert.equal(recorded.emailMx, true);
  assert.equal(mailboxAlreadySettled(
    { email: "ada@loopio.com", domain: "loopio.com", emailMx: true },
    { email: "ada@loopio.com", domain: "loopio.com", emailMx: true },
  ), true);
  assert.equal(mailboxAlreadySettled(
    { email: "ada@other.com", domain: "loopio.com", emailMx: true },
    { email: "ada@loopio.com", domain: "loopio.com", emailMx: true },
  ), false);
  assert.equal(mailboxAlreadySettled(
    { email: "ada@loopio.com", domain: "other.com", emailMx: true },
    { email: "ada@loopio.com", domain: "loopio.com", emailMx: true },
  ), false);
  assert.equal(mailboxAlreadySettled(
    { email: "ada@loopio.com", domain: "loopio.com", emailMx: false },
    { email: "ada@loopio.com", domain: "loopio.com", emailMx: false },
  ), false);
});

test("unreviewed cards expire, and method rates wait for enough reviews", () => {
  const rows = applyReviewExpiry(
    [
      { review: "unreviewed" as const, filedOn: "2026-11-14" },
      { review: "unreviewed" as const, filedOn: "2026-11-16" },
      { review: "approved" as const, filedOn: "2026-11-01" },
    ],
    "2026-11-19",
    5,
  );
  assert.equal(rows.expired, 1);
  assert.equal(rows.companies[0]?.review, "expired-unreviewed");
  assert.equal(rows.companies[1]?.review, "unreviewed");
  assert.equal(rows.companies[2]?.review, "approved");
  const migrated = applyReviewExpiry(
    [{ review: "unreviewed" as const, filedOn: "2026-11-01", scoutBatch: "2026-11-01" }],
    "2026-11-19",
    5,
    "2026-11-19",
  );
  assert.equal(migrated.expired, 0);
  assert.equal(migrated.companies[0]?.review, "unreviewed");
  const stats = methodStats(
    [{ lineage: { method: "xai-web-search" }, review: "approved", pipeline: "booked", source: "hunter" }],
    10,
  );
  assert.equal(stats[0]?.enough, false);
  assert.equal(stats[0]?.approvalRate, null);
  assert.equal(bookedThisMonth([{ pipeline: "booked", pipelineOn: "2026-11-02" }], "2026-11"), 1);
  assert.equal(bookedThisMonth([{ pipeline: "sent", pipelineOn: "2026-11-02" }], "2026-11"), 0);
});

test("an expiry list stores expired-unreviewed only while the stored review is still unreviewed", () => {
  type Row = { id: string; review?: string; why: string };
  const start: Row[] = [
    { id: "old", review: "unreviewed", why: "old" },
    { id: "blank", why: "old" },
    { id: "approve", review: "unreviewed", why: "old" },
    { id: "skip", review: "unreviewed", why: "old" },
    { id: "held", review: "held", why: "old" },
    { id: "waiting", review: "unreviewed", why: "old" },
  ];
  const hunter = start.map((row) => ({ ...row, why: "from the run" }));
  const fresh = start.map((row) => {
    if (row.id === "approve") return { ...row, review: "approved" };
    if (row.id === "skip") return { ...row, review: "skipped" };
    return row;
  });
  const merged = mergeHunterCompanies(start, hunter, fresh, ["old", "blank", "approve", "skip", "held"]);
  const byId = new Map(merged.map((row) => [row.id, row]));
  assert.equal(byId.get("old")?.review, "expired-unreviewed");
  assert.equal(byId.get("old")?.why, "from the run");
  assert.equal(byId.get("blank")?.review, "expired-unreviewed");
  assert.equal(byId.get("approve")?.review, "approved");
  assert.equal(byId.get("skip")?.review, "skipped");
  assert.equal(byId.get("held")?.review, "held");
  assert.equal(byId.get("waiting")?.review, "unreviewed");

  const ignored = mergeHunterCompanies(
    start,
    start.map((row) => ({ ...row, review: "expired-unreviewed", why: "from the run" })),
    start,
  );
  assert.equal(ignored.find((row) => row.id === "old")?.review, "unreviewed");
  assert.equal(ignored.find((row) => row.id === "old")?.why, "from the run");
});

test("a 25-point card with no fit signal is rejected, and the daily file cap stays 48", () => {
  const source = "https://paper.example/about";
  const cards = verifyHunterDrafts(
    [
      {
        domain: "paper.example",
        org: "Paper Example",
        place: "Calgary, Canada",
        industry: "other",
        sizeBand: "",
        sourceUrl: source,
        signals: [],
        profileSignals: [],
        buyer: {
          name: "Ada North",
          title: "Head of People",
          email: "ada@paper.example",
          emailSource: source,
        },
      },
    ],
    { [source]: "Paper Example in Calgary, Canada. Ada North, Head of People, ada@paper.example." },
    { regionId: "anywhere", today: "2026-11-19" },
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.profileHits.length, 0);
  const accessOnly = cards.map((card) => ({ ...card, hunterScore: 25, profileHits: [] }));
  const dropped = fileHunterCards([], accessOnly, { today: "2026-11-19", floor: 20 });
  assert.equal(dropped.filed, 0);
  assert.equal(dropped.drops["below-quality-floor"], 1);
  assert.equal(hunterDailyFiledCap(""), 48);
  assert.equal(dailyFileRoom(48, 48), 0);
  assert.equal(dailyFileRoom(47, 48), 1);
});

test("a public page that shows a new employer is not filed as contact-ready", () => {
  assert.equal(pageShowsMovedOn("Ada North is now at Other Co.", "Ada North", "Northwind Example"), true);
  assert.equal(pageShowsMovedOn("The team is now at a new stage of growth.", "Ada North", "Northwind Example"), false);
  assert.equal(pageShowsMovedOn("Ada North is now at the offsite.", "Ada North", "Northwind Example"), false);
  assert.equal(pageShowsMovedOn("We moved to a larger office this year.", "Ada North", "Northwind Example"), false);
  assert.equal(pageShowsMovedOn("Ada North is now at Northwind Example too.", "Ada North", "Northwind Example"), false);
  const about = "https://northwind.example/about";
  const team = "https://northwind.example/team";
  const cards = verifyHunterDrafts(
    [
      {
        domain: "northwind.example",
        org: "Northwind Example",
        place: "Calgary, Canada",
        industry: "other",
        sizeBand: "",
        sourceUrl: about,
        signals: [],
        profileSignals: [{ id: "distributed", sourceUrl: about }],
        buyer: {
          name: "Ada North",
          title: "Head of People",
          email: "ada@northwind.test",
          emailSource: team,
        },
      },
    ],
    {
      [about]: "Northwind Example in Calgary, Canada runs a distributed team.",
      [team]: "Ada North, formerly Head of People, now at Other Co. ada@northwind.test",
    },
    { regionId: "canada", today: "2026-11-19" },
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.email, "");
  assert.equal(cards[0]?.buyerName, "");
  assert.equal(
    successorOnPage(
      "Ada North is now at Other Co. Alex Reid, Head of People, alex@northwind.example.",
      "Ada North",
      "Head of People",
      "Northwind Example",
      "ada@northwind.example",
    )?.name,
    "Alex Reid",
  );
  assert.equal(successorOnPage("Ada North is now at Other Co.", "Ada North", "Head of People", "Northwind Example", "ada@northwind.example"), null);
  const filed = fileHunterCards([], cards, { today: "2026-11-19", floor: 0 });
  assert.equal(filed.companies[0]?.email ?? "", "");
  assert.equal(isContactReady(filed.companies[0] ?? { buyerName: "", buyerTitle: "", email: "", emailSource: "" }), false);
});

test("alarms go to Rex first, then Bo and Derek, and a failed webhook does not stop the rest", async () => {
  const targets = alarmWebhookTargets({
    HUNTER_ALARM_WEBHOOK_URL: "https://rex.example/hook",
    HUNTER_ALARM_CC_WEBHOOK_URLS: "https://bo.example/hook, https://derek.example/hook",
  });
  assert.deepEqual(targets.map((target) => target.name), ["Rex", "Bo", "Derek"]);
  const calls: string[] = [];
  const sent = await deliverAlarmWebhooks({
    targets,
    body: JSON.stringify({ alarms: ["Zero candidates this run."] }),
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("bo.example")) throw new Error("webhook down");
      return new Response("ok");
    },
  });
  assert.deepEqual(sent.map((post) => post.name), ["Rex", "Bo", "Derek"]);
  assert.equal(sent[0]?.ok, true);
  assert.equal(sent[1]?.ok, false);
  assert.equal(sent[2]?.ok, true);
  assert.deepEqual(calls, ["https://rex.example/hook", "https://bo.example/hook", "https://derek.example/hook"]);
});

test("a non-200 alarm post is recorded as failed, and a short timeout is used", async () => {
  const posts = await deliverAlarmWebhooks({
    targets: alarmWebhookTargets({ HUNTER_ALARM_WEBHOOK_URL: "https://rex.example/hook" }),
    body: "{}",
    timeoutMs: 1000,
    fetchImpl: async (_url, init) => {
      assert.ok(init.signal);
      return new Response("no", { status: 503 });
    },
  });
  assert.equal(posts[0]?.ok, false);
  const skipped = await deliverAlarmWebhooks({
    targets: alarmWebhookTargets({ HUNTER_ALARM_WEBHOOK_URL: "https://rex.example/hook" }),
    body: "{}",
    timeoutFor: () => 0,
    fetchImpl: async () => {
      throw new Error("should not post");
    },
  });
  assert.equal(skipped[0]?.ok, false);
});

test("an alarm post carries text and prompt as well as the existing fields", () => {
  const body = alarmWebhookBody({
    what: ["Zero candidates this run."],
    when: "2026-11-19 16:14 America/Edmonton",
    run: "always-on",
    state: { paused: false, killed: false, callsToday: 1, contactReadyToday: 0, lastResult: "" },
  });
  const parsed = JSON.parse(body) as { text: string; prompt: string; what: string[]; when: string; run: string };
  assert.equal(parsed.text, "Zero candidates this run.");
  assert.equal(parsed.prompt, parsed.text);
  assert.deepEqual(parsed.what, ["Zero candidates this run."]);
  assert.equal(parsed.when, "2026-11-19 16:14 America/Edmonton");
  assert.equal(parsed.run, "always-on");
  assert.equal(body.includes("HUNTER_ALARM_WEBHOOK"), false);
});

test("the alarm key has three forms, and only the primary request is authorized", async () => {
  assert.equal(alarmAuthorizationHeader("  alarm-key-plain  "), "Bearer alarm-key-plain");
  assert.equal(alarmAuthorizationHeader("Bearer alarm-key-scheme"), "Bearer alarm-key-scheme");
  assert.equal(alarmAuthorizationHeader("Authorization: Bearer alarm-key-prefixed"), "Bearer alarm-key-prefixed");
  assert.equal(alarmAuthorizationHeader("  "), null);
  const secret = "alarm-key-plain";
  const targets = alarmWebhookTargets({
    HUNTER_ALARM_WEBHOOK_URL: "https://rex.example/hook",
    HUNTER_ALARM_CC_WEBHOOK_URLS: "https://bo.example/hook, https://derek.example/hook",
  });
  const seen: { url: string; authorization: string }[] = [];
  const logged: string[] = [];
  const previous = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const capture = (...args: unknown[]) => {
    logged.push(args.map((item) => String(item)).join(" "));
  };
  console.log = capture;
  console.info = capture;
  console.warn = capture;
  console.error = capture;
  try {
    const sent = await deliverAlarmWebhooks({
      targets,
      authorization: secret,
      body: JSON.stringify({
        what: ["Zero candidates this run."],
        when: "2026-11-19 16:14 America/Edmonton",
        run: "always-on",
        state: { paused: false, killed: false, callsToday: 1, contactReadyToday: 0, lastResult: "" },
      }),
      fetchImpl: async (url, init) => {
        seen.push({ url, authorization: init.headers.Authorization ?? "" });
        if (url.includes("bo.example")) throw new Error(`webhook down ${secret} ${url}`);
        return new Response("ok");
      },
    });
    assert.deepEqual(sent.map((post) => post.name), ["Rex", "Bo", "Derek"]);
    assert.equal(seen[0]?.authorization, "Bearer alarm-key-plain");
    assert.equal(seen[1]?.authorization, "");
    assert.equal(seen[2]?.authorization, "");
    const record = `${logged.join("\n")}\n${JSON.stringify(sent)}`;
    assert.equal(record.includes(secret), false);
    assert.equal(record.includes("rex.example"), false);
  } finally {
    console.log = previous.log;
    console.info = previous.info;
    console.warn = previous.warn;
    console.error = previous.error;
  }
});

const ALARM_URL = "https://rex.example/hook?token=hook-query-9f3c";
const ALARM_CC_1 = "https://bo.example/hook?cc=hook-query-cc1";
const ALARM_CC_2 = "https://derek.example/hook?cc=hook-query-cc2";
const ALARM_KEY = "alarm-key-7c2e";
const ALARM_BODY = "request-body-canary-91";
const ALARM_RESPONSE_BODY = "response-body-canary-44aa";

function captureConsole() {
  const lines: string[] = [];
  const previous = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const capture = (...args: unknown[]) => {
    lines.push(args.map((item) => String(item)).join(" "));
  };
  console.log = capture;
  console.info = capture;
  console.warn = capture;
  console.error = capture;
  return {
    lines,
    restore() {
      console.log = previous.log;
      console.info = previous.info;
      console.warn = previous.warn;
      console.error = previous.error;
    },
  };
}

function assertAlarmLogSafe(lines: string[]) {
  const record = lines.join("\n");
  const forbidden = [
    ALARM_URL,
    ALARM_CC_1,
    ALARM_CC_2,
    ALARM_KEY,
    "hook-query-9f3c",
    "hook-query-cc1",
    "hook-query-cc2",
    "rex.example",
    "bo.example",
    "derek.example",
    "https://",
    "http://",
    ALARM_BODY,
    ALARM_RESPONSE_BODY,
    "Bearer",
    "authorization",
    "content-type",
    "HUNTER_ALARM_WEBHOOK_KEY",
  ];
  for (const secret of forbidden) assert.equal(record.toLowerCase().includes(secret.toLowerCase()), false);
  assert.equal(/\?/.test(record), false);
}

function alarmLogEntries(lines: string[]) {
  return lines.map((line) => JSON.parse(line) as { hunter: string; target: string; outcome: string; status?: number; ms: number });
}

test("a 2xx alarm post is logged as ok with a positional label and no url or key", async () => {
  const seen = captureConsole();
  try {
    const posts = await deliverAlarmWebhooks({
      targets: alarmWebhookTargets({
        HUNTER_ALARM_WEBHOOK_URL: ALARM_URL,
        HUNTER_ALARM_CC_WEBHOOK_URLS: `${ALARM_CC_1}, ${ALARM_CC_2}`,
      }),
      authorization: ALARM_KEY,
      body: JSON.stringify({ what: [ALARM_BODY] }),
      fetchImpl: async () => new Response(ALARM_RESPONSE_BODY, { status: 200 }),
    });
    assert.deepEqual(
      posts.map((post) => post.ok),
      [true, true, true],
    );
    assert.deepEqual(
      posts.map((post) => post.name),
      ["Rex", "Bo", "Derek"],
    );
    const entries = alarmLogEntries(seen.lines);
    assert.deepEqual(
      entries.map((entry) => entry.target),
      ["primary", "cc-1", "cc-2"],
    );
    assert.deepEqual(
      entries.map((entry) => entry.outcome),
      ["ok", "ok", "ok"],
    );
    for (const entry of entries) {
      assert.equal(entry.hunter, "alarm-webhook");
      assert.equal(entry.status, 200);
      assert.equal(Number.isInteger(entry.ms) && entry.ms >= 0, true);
      assert.deepEqual(Object.keys(entry).sort(), ["hunter", "ms", "outcome", "status", "target"]);
    }
    assertAlarmLogSafe(seen.lines);
  } finally {
    seen.restore();
  }
});

test("a non-2xx alarm post is logged as http-error with the status and no url or key", async () => {
  const seen = captureConsole();
  try {
    const posts = await deliverAlarmWebhooks({
      targets: alarmWebhookTargets({ HUNTER_ALARM_WEBHOOK_URL: ALARM_URL }),
      authorization: ALARM_KEY,
      body: ALARM_BODY,
      fetchImpl: async () => new Response(ALARM_RESPONSE_BODY, { status: 503 }),
    });
    assert.equal(posts[0]?.ok, false);
    assert.equal(posts[0]?.name, "Rex");
    const entries = alarmLogEntries(seen.lines);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.hunter, "alarm-webhook");
    assert.equal(entries[0]?.target, "primary");
    assert.equal(entries[0]?.outcome, "http-error");
    assert.equal(entries[0]?.status, 503);
    assert.equal(Number.isInteger(entries[0]?.ms) && (entries[0]?.ms ?? -1) >= 0, true);
    assertAlarmLogSafe(seen.lines);
  } finally {
    seen.restore();
  }
});

test("an alarm post that hits the timeout is logged as timeout and no url or key", async () => {
  const seen = captureConsole();
  try {
    const posts = await deliverAlarmWebhooks({
      targets: alarmWebhookTargets({ HUNTER_ALARM_WEBHOOK_URL: ALARM_URL }),
      authorization: ALARM_KEY,
      body: ALARM_BODY,
      timeoutMs: 8_000,
      fetchImpl: async () => {
        throw new DOMException(`The operation was aborted due to timeout ${ALARM_URL} ${ALARM_KEY}`, "TimeoutError");
      },
    });
    assert.equal(posts[0]?.ok, false);
    const wrapped = await deliverAlarmWebhooks({
      targets: alarmWebhookTargets({ HUNTER_ALARM_WEBHOOK_URL: ALARM_URL }),
      authorization: ALARM_KEY,
      body: ALARM_BODY,
      fetchImpl: async () => {
        throw new TypeError(`fetch failed ${ALARM_URL}`, { cause: new DOMException(`timeout ${ALARM_KEY}`, "TimeoutError") });
      },
    });
    assert.equal(wrapped[0]?.ok, false);
    const entries = alarmLogEntries(seen.lines);
    assert.equal(entries.length, 2);
    assert.deepEqual(
      entries.map((entry) => entry.outcome),
      ["timeout", "timeout"],
    );
    for (const entry of entries) {
      assert.equal(entry.target, "primary");
      assert.equal(entry.status, undefined);
      assert.equal(Number.isInteger(entry.ms) && entry.ms >= 0, true);
      assert.deepEqual(Object.keys(entry).sort(), ["hunter", "ms", "outcome", "target"]);
    }
    assertAlarmLogSafe(seen.lines);
  } finally {
    seen.restore();
  }
});

test("a thrown alarm post error is logged as network-error and no url or key", async () => {
  const seen = captureConsole();
  try {
    const posts = await deliverAlarmWebhooks({
      targets: alarmWebhookTargets({ HUNTER_ALARM_CC_WEBHOOK_URLS: ALARM_CC_1 }),
      authorization: ALARM_KEY,
      body: ALARM_BODY,
      fetchImpl: async (url, init) => {
        throw new TypeError(`fetch failed ${url} ${init.headers.Authorization ?? ""} ${ALARM_KEY} ${ALARM_RESPONSE_BODY}`);
      },
    });
    assert.equal(posts[0]?.ok, false);
    assert.equal(posts[0]?.name, "Bo");
    const entries = alarmLogEntries(seen.lines);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.target, "cc-1");
    assert.equal(entries[0]?.outcome, "network-error");
    assert.equal(entries[0]?.status, undefined);
    assert.equal(Number.isInteger(entries[0]?.ms) && (entries[0]?.ms ?? -1) >= 0, true);
    assert.deepEqual(Object.keys(entries[0] ?? {}).sort(), ["hunter", "ms", "outcome", "target"]);
    assertAlarmLogSafe(seen.lines);
  } finally {
    seen.restore();
  }
});

test("an alarm post skipped for time is logged as skipped-time and does not call the webhook", async () => {
  const seen = captureConsole();
  try {
    const posts = await deliverAlarmWebhooks({
      targets: alarmWebhookTargets({
        HUNTER_ALARM_WEBHOOK_URL: ALARM_URL,
        HUNTER_ALARM_CC_WEBHOOK_URLS: ALARM_CC_2,
      }),
      authorization: ALARM_KEY,
      body: ALARM_BODY,
      timeoutFor: () => 499,
      fetchImpl: async (url) => {
        throw new Error(`should not post ${url} ${ALARM_KEY}`);
      },
    });
    assert.deepEqual(
      posts.map((post) => [post.name, post.ok]),
      [
        ["Rex", false],
        ["Bo", false],
      ],
    );
    const entries = alarmLogEntries(seen.lines);
    assert.deepEqual(
      entries.map((entry) => [entry.target, entry.outcome, entry.status]),
      [
        ["primary", "skipped-time", undefined],
        ["cc-1", "skipped-time", undefined],
      ],
    );
    for (const entry of entries) assert.equal(Number.isInteger(entry.ms) && entry.ms >= 0, true);
    assertAlarmLogSafe(seen.lines);
  } finally {
    seen.restore();
  }
});

test("a permanent do-not-contact replaces a temporary entry for the same domain or email", () => {
  const skip = makeDncEntry({ domain: "acme.example", reason: "skipped", today: "2026-11-01" });
  const dont = makeDncEntry({ domain: "acme.example", reason: "dont-contact", today: "2026-11-19" });
  const upgraded = dncUpsertPlan([skip], dont, "2026-11-19");
  assert.equal(upgraded.length, 1);
  assert.equal(upgraded[0]?.reason, "dont-contact");
  assert.equal(upgraded[0]?.until, "never");
  const lost = makeDncEntry({ domain: "acme.example", email: "ada@acme.example", reason: "lost", today: "2026-11-01" });
  const unsub = makeDncEntry({ domain: "acme.example", email: "ada@acme.example", reason: "unsubscribe", today: "2026-11-19" });
  const replaced = dncUpsertPlan([lost], unsub, "2026-11-19");
  assert.equal(replaced[0]?.reason, "unsubscribe");
  assert.equal(replaced[0]?.until, "never");
  const noEmail = makeDncEntry({ domain: "acme.example", reason: "dont-contact", today: "2026-11-19" });
  const domainWide = dncUpsertPlan([lost], noEmail, "2026-11-19");
  assert.equal(domainWide.some((entry) => entry.email === "" && entry.until === "never"), true);
  assert.equal(domainWide.some((entry) => entry.email === "ada@acme.example" && entry.until === "never"), true);
  const consent = {
    country: "Canada" as const,
    emailSource: "Apollo",
    checkedOn: "2026-12-01",
    noUnsolicitedStatement: "yes" as const,
    roleFit: "People Lead books team offsites.",
  };
  const recorded = makeDncEntry({
    domain: "acme.example",
    email: "ada@acme.example",
    reason: "unsubscribe",
    today: "2026-12-01",
    consent,
  });
  const later = makeDncEntry({ domain: "acme.example", email: "ada@acme.example", reason: "dont-contact", today: "2026-12-02" });
  const kept = dncUpsertPlan([recorded], later, "2026-12-02");
  assert.equal(kept[0]?.reason, "dont-contact");
  assert.deepEqual(kept[0]?.consent, consent);
  assert.equal(Array.isArray(kept[0]?.consent) ? "" : kept[0]?.consent?.checkedOn, "2026-12-01");
});

test("a missing model cost still moves the monthly cap, and ticks are not whole cents", async () => {
  assert.equal(dollarsToTicks(0.019), Math.round(0.019 * 10_000_000_000));
  assert.notEqual(dollarsToTicks(0.019), Math.round(0.019 * 100));
  const keys = new Map<string, number>();
  const client = {
    async incr() {
      return 0;
    },
    async decr() {
      return 0;
    },
    async incrby(key: string, amount: number) {
      const next = (keys.get(key) ?? 0) + amount;
      keys.set(key, next);
      return next;
    },
  };
  await noteModelSpend(client, "2026-11", null);
  await noteModelSpend(client, "2026-11", 59.8);
  const spend = monthSpendFromCounts(0, keys.get("unearth:hunter:spend-ticks:v1:2026-11") ?? 0, keys.get("unearth:hunter:spend-estimate-ticks:v1:2026-11") ?? 0);
  assert.ok(Math.abs(spend.actual - 59.8) < 1e-6);
  assert.ok(spend.estimated > 0);
  assert.equal(monthlyCapState(capSpend(spend)), "stop");
});

test("the run clock stops work before the function limit and clips a call", () => {
  let now = 1_000;
  const clock = makeRunClock(() => now);
  now = 1_000 + 200_000;
  assert.equal(clock.clip(90_000), 60_000);
  now = 1_000 + 259_500;
  assert.equal(clock.clip(90_000), 0);
  assert.equal(clock.out(), true);
});

test("a search does not start when the run clock is already out", async () => {
  const previous = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "xai-test-key";
  let called = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    called += 1;
    return new Response("no", { status: 500 });
  };
  try {
    const stopped = await searchWithRetries({
      system: "s",
      prompt: "p",
      timeoutMs: 90_000,
      maxRetries: 2,
      beforeAttempt: async () => ({ allowed: false, reason: "time" }),
    });
    assert.equal("error" in stopped, true);
    if ("error" in stopped) assert.equal(stopped.timedOut, true);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = original;
    if (previous == null) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previous;
  }
});
