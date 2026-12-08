import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, test } from "node:test";
import { apolloOrganizationConsentLocation, applyApolloContact, readApolloOrganization } from "./apollo.ts";
import { APOLLO_ONLY_FLAG, applyHunterApolloEmail, applyHunterOrgState, commitHunterConsent } from "./hunter-consent.ts";
import { LeadCardActions, emptyCoco } from "./lead-card-view.ts";
import {
  APOLLO_STATE_UNKNOWN,
  HUNTER_BOT_LINE,
  consentDesk,
  consentFieldOwner,
  consentSendRefusal,
  formatConsentPulledDate,
  hunterApolloStateLine,
  readConsentWrite,
} from "./lead-consent.ts";
import { useConsentClockForTests, writeStampedCardConsent } from "./lead-consent-write.ts";
import { mergeSavedCompanies, LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { fileHunterCards, persistCompanies, type HunterCard } from "./leads-hunter.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";
import { type Company, type LeadConsent } from "./lead-score.ts";

const PULLED = "2026-12-04";
const NOW = "2026-12-04T18:00:00.000Z";
const ORG = "org-tx";

afterEach(() => {
  useRedisClientForTests(null);
  useConsentClockForTests(null);
});

function memoryRedis() {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  return {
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
    async eval(script: string, keys: string[] = [], args: string[] = []) {
      return evalBookScript(script, keys, args, lock);
    },
    async hgetall() {
      return null;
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
  } as LeadsRedis;
}

function company(over: Partial<Company> = {}): Company {
  return {
    id: "C-100",
    org: "Range Co",
    domain: "range.example",
    city: "Elsewhere",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://range.example",
    why: "Research card.",
    buyerName: "",
    buyerTitle: "",
    email: "",
    emailSource: "",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    source: "hunter",
    place: "Austin, Texas, United States",
    ...over,
  };
}

function hunterCard(over: Partial<HunterCard> = {}): HunterCard {
  return {
    domain: "range.example",
    org: "Range Co",
    city: "Elsewhere",
    place: "Austin, Texas, United States",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://range.example",
    why: "Research card.",
    whySources: [],
    signals: [],
    buyerName: "",
    buyerTitle: "",
    email: "",
    emailSource: "",
    profileHits: [],
    hunterRegion: "us",
    apolloBacked: true,
    hunterBreak: { profile: 0, access: 0, timing: 0, travel: 0, total: 1 },
    hunterScore: 1,
    ...over,
  };
}

function filedUs(over: Partial<HunterCard> = {}) {
  return fileHunterCards([], [hunterCard(over)], { today: PULLED }).companies[0]!;
}

function renderConsent(card: Company) {
  return renderToStaticMarkup(
    createElement(LeadCardActions, {
      cardId: card.id,
      coco: emptyCoco({
        stage: "draft-ready",
        touch: 1,
        subject: "A note",
        body: "Hello from Drumheller.",
        canWithdraw: true,
      }),
      subject: "A note",
      body: "Hello from Drumheller.",
      consent: consentDesk(card),
    }),
  );
}

function contrast(foreground: string, background: string) {
  const channel = (hex: string, start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

test("a US Apollo organization state is filed as the full state name", () => {
  const org = readApolloOrganization({
    id: ORG,
    name: "Range Co",
    primary_domain: "range.example",
    city: "Austin",
    state: "TX",
    country: "United States",
  });
  assert.ok(org);
  assert.equal(org.state, "TX");
  assert.equal(org.orgCountry, "United States");
  const card = filedUs({ apolloOrgId: org.id, apolloState: org.state, apolloCountry: org.orgCountry });
  assert.equal(card.apolloPulledOn, PULLED);
  assert.equal(card.consent?.country, "United States");
  if (card.consent?.country !== "United States") return;
  assert.equal(card.consent.state, "Texas");
  assert.equal(card.consent.writer, "hunter");
  assert.equal(card.consent.source, ORG);
  assert.equal(card.consent.apolloId, ORG);
  assert.equal(card.consent.pulledOn, PULLED);
  assert.equal(card.consent.wrote?.join(), "state");
  assert.equal(card.cardFlags?.includes(APOLLO_STATE_UNKNOWN) === true, false);
  assert.equal(consentSendRefusal(card), "");
  assert.equal(formatConsentPulledDate(PULLED), "4 Dec 2026");
  assert.equal(hunterApolloStateLine("Texas", ORG, PULLED), `Company state per Apollo: Texas (${ORG}, 4 Dec 2026)`);

  const html = renderConsent(card);
  const line = `Company state per Apollo: Texas (${ORG}, 4 Dec 2026)`;
  assert.equal(html.includes(line), true);
  assert.equal(html.includes("TX"), false);
  assert.equal(html.includes(PULLED), false);
  assert.equal(html.includes(HUNTER_BOT_LINE), true);
  const tags = html.match(/<p\b[^>]*>/g) ?? [];
  const stateTag = tags.find((item) => item.includes('data-consent-line="state"')) ?? "";
  const detailTag = tags.find((item) => item.includes('data-consent-detail="state"')) ?? "";
  assert.match(stateTag, /data-consent-missing="false"/);
  assert.equal(stateTag.includes("text-red-600"), false);
  assert.equal(stateTag.includes("whitespace-nowrap"), false);
  assert.equal(stateTag.includes("max-w-full"), true);
  assert.equal(stateTag.includes("text-pretty"), true);
  assert.equal(stateTag.includes("break-words"), true);
  assert.equal(detailTag.includes("text-muted"), true);
  assert.equal(detailTag.includes("text-sm"), true);
  assert.equal(detailTag.includes("text-pretty"), true);
  assert.equal(detailTag.includes("data-status-chip"), false);
  assert.equal(html.includes('data-status-chip="warn"'), false);
  assert.ok(line.length > 48);
  assert.equal(html.includes('data-consent="record"'), true);
});

test("a blank Apollo organization state flags the card and Send stays refused", () => {
  const card = filedUs({ apolloOrgId: ORG, apolloState: "", apolloCountry: "United States" });
  assert.equal(card.consent, undefined);
  assert.equal(card.cardFlags?.includes(APOLLO_STATE_UNKNOWN), true);
  assert.equal(consentSendRefusal(card), "Missing: state");
  const html = renderConsent(card);
  assert.equal(html.includes(APOLLO_STATE_UNKNOWN), true);
  assert.equal(html.includes('data-status-chip="warn"'), true);
  assert.equal(html.includes("text-warn"), true);
  assert.equal(html.includes("bg-paper"), true);
  const stateTag = (html.match(/<p\b[^>]*>/g) ?? []).find((item) => item.includes('data-consent-line="state"')) ?? "";
  assert.match(stateTag, /data-consent-missing="true"/);
  assert.equal(stateTag.includes("text-red-600"), false);
  assert.equal(stateTag.includes("break-words"), true);
  const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const warn = styles.match(/--color-warn:\s*(#[0-9a-fA-F]{6})/)?.[1] ?? "";
  const paper = styles.match(/--color-paper:\s*(#[0-9a-fA-F]{6})/)?.[1] ?? "";
  assert.equal(warn.toLowerCase(), "#9a6b2f");
  assert.equal(paper.toLowerCase(), "#fffdfa");
  assert.ok(contrast(warn, paper) >= 4.5);
});

test("a person-row state is not the organization state", () => {
  const located = apolloOrganizationConsentLocation({
    state: "TX",
    country: "United States",
    organization: { city: "Austin", country: "United States" },
  });
  assert.deepEqual(located, { state: "", country: "United States" });
  const org = readApolloOrganization({
    id: "person-row",
    name: "Range Co",
    primary_domain: "range.example",
    state: "TX",
    country: "United States",
    city: "Austin",
    organization: { city: "Austin", country: "United States" },
  });
  assert.equal(org?.state, "");
  const card = filedUs({
    apolloOrgId: org?.id,
    apolloState: org?.state,
    apolloCountry: org?.orgCountry,
  });
  assert.equal(card.consent, undefined);
  assert.equal(card.cardFlags?.includes(APOLLO_STATE_UNKNOWN), true);
  const nested = apolloOrganizationConsentLocation({
    state: "CA",
    country: "Canada",
    organization: { state: "TX", country: "United States" },
  });
  assert.deepEqual(nested, { state: "TX", country: "United States" });
  const blankCountry = filedUs({ apolloOrgId: "org-blank", apolloState: "TX", apolloCountry: "" });
  assert.equal(blankCountry.consent, undefined);
  assert.equal(blankCountry.cardFlags?.includes(APOLLO_STATE_UNKNOWN), true);
});

test("a Canadian Apollo email records the source, the id, and the pull date apart from the three Archer lines", () => {
  useConsentClockForTests(() => NOW);
  const card = applyHunterApolloEmail(applyApolloContact(
    company({ id: "C-200", city: "Calgary", place: "Calgary, Alberta, Canada", org: "Acme Alpine", domain: "acme.example" }),
    {
      id: "person-9",
      name: "Jordan Blake",
      title: "Head of People",
      email: "jordan.blake@acme.example",
      emailStatus: "verified",
      updatedOn: "2026-06-01",
      organizationName: "Acme Alpine",
      organizationDomain: "acme.example",
    },
    PULLED,
  ));
  assert.equal(card.emailSource, "Apollo");
  assert.equal(card.cardFlags?.includes(APOLLO_ONLY_FLAG), true);
  assert.equal(card.consent?.country, "Canada");
  if (card.consent?.country !== "Canada") return;
  assert.equal(card.consent.emailSource, "Apollo");
  assert.equal(card.consent.apolloId, "person-9");
  assert.equal(card.consent.source, "person-9");
  assert.equal(card.consent.pulledOn, PULLED);
  assert.equal(card.consent.writer, "hunter");
  assert.equal(card.consent.checkedOn, undefined);
  assert.equal(card.consent.noUnsolicitedStatement, undefined);
  assert.equal(card.consent.roleFit, undefined);
  assert.equal(card.consent.wrote?.join(), "emailSource");
  assert.equal(JSON.stringify(card.consent).includes("noUnsolicitedNotice"), false);
  assert.equal(card.casl?.noUnsolicitedNotice, true);
  assert.equal(
    consentSendRefusal(card),
    "Missing: date checked, no unsolicited statement, role fit",
  );
  const html = renderConsent(card);
  assert.equal(html.includes("Email source: Apollo (risk accepted by Chris, 1 Dec)"), true);
  for (const line of ["Missing: date checked", "Missing: no unsolicited statement", "Missing: role fit"]) {
    assert.equal(html.includes(line), true);
  }
  const tags = html.match(/<p\b[^>]*>/g) ?? [];
  for (const label of ["checkedOn", "noUnsolicitedStatement", "roleFit"]) {
    const tag = tags.find((item) => item.includes(`data-consent-line="${label}"`)) ?? "";
    assert.match(tag, /data-consent-missing="true"/);
    assert.equal(html.includes('data-consent="record"'), true);
  }
  assert.equal(consentDesk(card).lines.filter((line) => line.missing).map((line) => line.label).join(), "checkedOn,noUnsolicitedStatement,roleFit");
});

test("Archer can add the three Canadian fields when Hunter already stored the email source", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const hunter = applyHunterApolloEmail(applyApolloContact(
    company({ id: "C-200", city: "Calgary", place: "Calgary, Alberta, Canada", org: "Acme Alpine", domain: "acme.example" }),
    {
      id: "person-9",
      name: "Jordan Blake",
      title: "Head of People",
      email: "jordan.blake@acme.example",
      emailStatus: "verified",
      updatedOn: "2026-06-01",
      organizationName: "Acme Alpine",
      organizationDomain: "acme.example",
    },
    PULLED,
  ));
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [hunter] });
  const written = await writeStampedCardConsent({
    cardId: hunter.id,
    writer: "archer",
    expectedRecordedAt: null,
    consentFor: (stored) =>
      readConsentWrite(stored, {
        country: "Canada",
        checkedOn: PULLED,
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
      }),
  });
  assert.equal(written.ok, true);
  if (!written.ok) return;
  const consent = written.consent;
  assert.equal(consent.country, "Canada");
  if (consent.country !== "Canada") return;
  assert.equal(consent.emailSource, "Apollo");
  assert.equal(consent.apolloId, "person-9");
  assert.equal(consent.pulledOn, PULLED);
  assert.equal(consent.checkedOn, PULLED);
  assert.equal(consent.noUnsolicitedStatement, "yes");
  assert.equal(consent.roleFit, "People Lead books team offsites.");
  assert.equal(consentFieldOwner(consent, "emailSource"), "hunter");
  assert.equal(consentFieldOwner(consent, "checkedOn"), "archer");
  assert.equal(consentFieldOwner(consent, "roleFit"), "archer");
  const saved = written.book.companies.find((item) => item.id === hunter.id);
  assert.equal(consentSendRefusal(saved ?? hunter), "");
});

test("a Hunter re-run does not overwrite a person or Archer, and a different value is a conflict", () => {
  useConsentClockForTests(() => NOW);
  const staff: LeadConsent = {
    country: "United States",
    state: "Texas",
    writer: "ada@example.com",
    recordedAt: "2026-12-01T00:00:00.000Z",
  };
  const stored = company({ consent: staff, apolloOrgId: ORG, apolloCountry: "United States", apolloPulledOn: PULLED });
  const differed = applyHunterOrgState({ ...stored, apolloState: "CA" });
  assert.equal(differed.consent?.country === "United States" && differed.consent.state, "Texas");
  assert.equal(differed.consent?.writer, "ada@example.com");
  assert.equal(differed.consentConflicts?.length, 1);
  assert.deepEqual(differed.consentConflicts?.[0]?.fields, ["state"]);
  assert.equal(differed.consentConflicts?.[0]?.finding?.state, "California");
  const again = applyHunterOrgState(differed);
  assert.equal(again.consentConflicts?.length, 1);
  const same = applyHunterOrgState({ ...stored, apolloState: "TX" });
  assert.equal(same.consentConflicts, undefined);
  assert.deepEqual(same.consent, staff);
  const kept = mergeSavedCompanies([stored], [differed], []).companies[0];
  assert.deepEqual(kept?.consent, staff);
  assert.equal(kept?.consentConflicts, undefined);

  const hunter = filedUs({ apolloOrgId: ORG, apolloState: "TX", apolloCountry: "United States" });
  const rerun = applyHunterOrgState(hunter);
  assert.equal(rerun.consent?.recordedAt, hunter.consent?.recordedAt);
  assert.equal(rerun.consentConflicts, undefined);
});

test("an Archer write with an extra field or the wrong country is refused", async () => {
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const card = company({ id: "C-200", city: "Calgary", place: "Calgary, Alberta, Canada" });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [card] });
  const extra = readConsentWrite(card, {
    country: "Canada",
    emailSource: "Apollo",
    checkedOn: PULLED,
    noUnsolicitedStatement: "yes",
    roleFit: "People Lead books team offsites.",
    note: "no",
  });
  assert.deepEqual(extra, { ok: false, field: "note" });
  const wrong = readConsentWrite(card, { country: "United States", state: "Texas" });
  assert.deepEqual(wrong, { ok: false, field: "country" });
  const saved = await writeStampedCardConsent({
    cardId: card.id,
    writer: "archer",
    expectedRecordedAt: null,
    consentFor: () => extra,
  });
  assert.deepEqual(saved, { ok: false, field: "note" });
  const book = await redis.get<{ companies: Company[] }>(LEADS_KEY);
  assert.equal(book?.companies[0]?.consent, undefined);
});

test("persist stores a new Hunter stamp and leaves a stored staff record in place", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  await redis.set(LEADS_KEY, emptyBook());
  const filed = filedUs({ apolloOrgId: ORG, apolloState: "TX", apolloCountry: "United States" });
  const stored = await persistCompanies([], [filed]);
  const hunter = stored.find((item) => item.domain === "range.example");
  assert.equal(hunter?.consent?.writer, "hunter");
  assert.equal(hunter?.consent?.country === "United States" && hunter.consent.state, "Texas");
  assert.equal(hunter?.consent?.pulledOn, PULLED);

  const staff = company({
    id: "C-300",
    domain: "kept.example",
    consent: {
      country: "United States",
      state: "Colorado",
      writer: "ada@example.com",
      recordedAt: "2026-12-01T00:00:00.000Z",
    },
  });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [staff] });
  const challenged = applyHunterOrgState({
    ...staff,
    apolloOrgId: "org-co",
    apolloState: "TX",
    apolloCountry: "United States",
    apolloPulledOn: PULLED,
  });
  const after = await persistCompanies([staff], [challenged]);
  const kept = after.find((item) => item.id === "C-300");
  assert.equal(kept?.consent?.writer, "ada@example.com");
  assert.equal(kept?.consent?.country === "United States" && kept.consent.state, "Colorado");
  assert.deepEqual(kept?.consentConflicts?.[0]?.fields, ["state"]);
  const quiet = await commitHunterConsent([staff.id]);
  assert.equal(quiet?.find((item) => item.id === "C-300")?.consentConflicts?.length, 1);
});
