import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, test } from "node:test";
import { apolloOrganizationConsentLocation, applyApolloContact, readApolloOrganization } from "./apollo.ts";
import { CONSENT_CONFLICT_OPEN, conflictFromFinding } from "./consent-conflict.ts";
import { cocoLetter, noHookLetter } from "./coco-letter.ts";
import { HUNTER_OUTREACH_KEY } from "./hunter-outreach.ts";
import { assessOutreachSend, type GateSnapshot } from "./outreach-send.ts";
import { ConsentConflictPanel } from "./consent-conflict-view.ts";
import {
  APOLLO_ONLY_FLAG,
  HUNTER_MAILBOX_CLEARED,
  applyHunterApolloEmail,
  applyHunterOrgState,
  clearHunterEmailConsent,
  commitHunterConsent,
} from "./hunter-consent.ts";
import { LeadCardActions, emptyCoco } from "./lead-card-view.ts";
import {
  APOLLO_STATE_UNKNOWN,
  HUNTER_BOT_LINE,
  CONSENT_LEGACY_UNSTAMPED,
  EVIDENCE_NOT_RECORDED,
  applyFieldEvidence,
  consentDesk,
  consentFieldOwner,
  consentFieldStamp,
  consentSendRefusal,
  creditArcherWrote,
  formatConsentPulledDate,
  hunterApolloStateLine,
  readArcherEvidence,
  readConsentWrite,
} from "./lead-consent.ts";
import { useConsentClockForTests, writeStampedCardConsent } from "./lead-consent-write.ts";
import { mergeSavedCompanies, LEADS_KEY, emptyBook, useRedisClientForTests, type LeadsRedis } from "./leads-book.ts";
import { fileHunterCards, persistCompanies, type HunterCard } from "./leads-hunter.ts";
import { evalBookScript, redisLockStore } from "./redis-fake.ts";
import { type Company, type ConsentHistoryEntry, type LeadConsent } from "./lead-score.ts";

const PULLED = "2026-12-04";
const NOW = "2026-12-04T18:00:00.000Z";
const ORG = "org-tx";

afterEach(() => {
  useRedisClientForTests(null);
  useConsentClockForTests(null);
});

function memoryRedis(fenceFails = 0) {
  const values = new Map<string, unknown>();
  const lock = redisLockStore(values);
  let fencesLeft = fenceFails;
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
      if (script.includes("consent-fence") && fencesLeft > 0) {
        fencesLeft -= 1;
        return 0;
      }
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
    state: "CA",
    country: "Canada",
    organization_state: "TX",
    organization_country: "United States",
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

test("a Canadian Apollo email records the source, the id, the pull date, and the three legal lines", () => {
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
  assert.equal(card.consent.checkedOn, PULLED);
  assert.equal(card.consent.noUnsolicitedStatement, "yes");
  assert.equal(card.consent.roleFit, "Head of People is a people, HR, culture, events, or workplace role.");
  assert.equal(card.consent.wrote?.join(), "emailSource,checkedOn,noUnsolicitedStatement,roleFit");
  assert.equal(card.consent.evidence?.checkedOn?.apolloId, "person-9");
  assert.equal(card.consent.evidence?.checkedOn?.pulledOn, PULLED);
  assert.equal(JSON.stringify(card.consent).includes("noUnsolicitedNotice"), false);
  assert.equal(card.casl?.noUnsolicitedNotice, true);
  assert.equal(card.casl?.roleFit, true);
  assert.equal(consentSendRefusal(card), "");
  const html = renderConsent(card);
  assert.equal(html.includes("Email source: Apollo (risk accepted by Chris, 1 Dec)"), true);
  for (const line of ["Missing: date checked", "Missing: no unsolicited statement", "Missing: role fit"]) {
    assert.equal(html.includes(line), false);
  }
  assert.equal(html.includes(`Date checked: ${PULLED}`), true);
  assert.equal(html.includes("No unsolicited statement: yes"), true);
  const tags = html.match(/<p\b[^>]*>/g) ?? [];
  for (const label of ["checkedOn", "noUnsolicitedStatement", "roleFit"]) {
    const tag = tags.find((item) => item.includes(`data-consent-line="${label}"`)) ?? "";
    assert.equal(tag.includes('data-consent-missing="true"'), false);
    assert.equal(html.includes('data-consent="record"'), true);
  }
  assert.equal(consentDesk(card).lines.filter((line) => line.missing).map((line) => line.label).join(), "");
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
    evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: PULLED },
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
  assert.equal(consentFieldOwner(consent, "checkedOn"), "hunter");
  assert.equal(consentFieldOwner(consent, "roleFit"), "archer");
  assert.equal(consent.evidence?.checkedOn, undefined);
  assert.equal(consent.evidence?.roleFit?.pageUrl, "https://unearthself.xyz/privacy");
  assert.equal(consent.evidence?.emailSource, undefined);
  assert.equal(consent.history?.[0]?.evidence?.emailSource?.apolloId, "person-9");
  assert.equal(consent.history?.[0]?.evidence?.emailSource?.pulledOn, PULLED);
  const saved = written.book.companies.find((item) => item.id === hunter.id);
  assert.equal(consentSendRefusal(saved ?? hunter), "");
});

test("an Archer re-send of an unchanged Apollo emailSource keeps Hunter's Apollo evidence", async () => {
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
        emailSource: "Apollo",
        checkedOn: PULLED,
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
      }),
    evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: PULLED },
  });
  assert.equal(written.ok, true);
  if (!written.ok) return;
  const consent = written.consent;
  assert.equal(consent.country, "Canada");
  if (consent.country !== "Canada") return;
  assert.equal(consent.emailSource, "Apollo");
  assert.equal(consent.wrote?.includes("emailSource"), false);
  assert.equal(consentFieldOwner(consent, "emailSource"), "hunter");
  assert.equal(consentFieldStamp(consent, "emailSource")?.evidence?.apolloId, "person-9");
  assert.equal(consentFieldStamp(consent, "emailSource")?.evidence?.pageUrl, undefined);
  assert.equal(consent.evidence?.emailSource, undefined);
  assert.equal(consent.evidence?.checkedOn, undefined);
  assert.equal(consent.evidence?.roleFit?.pageUrl, "https://unearthself.xyz/privacy");
  assert.equal(consent.history?.[0]?.evidence?.emailSource?.apolloId, "person-9");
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
  const open = differed.consentConflicts?.[0];
  const pending = differed.consentPendingReview ?? [];
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.id, open?.findingId);
  assert.equal(pending[0]?.writer, "hunter");
  assert.equal(pending[0]?.sourceUrl, differed.sourceUrl);
  assert.equal(pending[0]?.quote, "");
  const repeat = conflictFromFinding(
    differed,
    {
      findingId: "hunter:again",
      finding: { country: "United States", state: "California" },
      findingOptedOut: false,
      humanOptedOut: false,
      narrows: false,
      sourceUrl: differed.sourceUrl,
      quote: "",
    },
    NOW,
  );
  assert.equal(repeat.duplicateOpen, true);
  assert.equal(repeat.conflict, undefined);
  const again = applyHunterOrgState(differed);
  assert.equal(again.consentConflicts?.length, 1);
  const panel = renderToStaticMarkup(createElement(ConsentConflictPanel, { company: again, onResolved: () => undefined }));
  assert.equal(panel.includes("Send blocked"), true);
  assert.equal(panel.includes("The Archer finding is not on this card."), false);
  assert.equal(panel.includes("Apollo company data (Hunter, bot)"), true);
  assert.equal(panel.includes("Apollo company data"), true);
  assert.equal(panel.includes("Apollo data (Hunter, bot)"), false);
  assert.equal(
    panel.includes(
      "Sending is blocked because the human record and the Apollo company data disagree. Compare the rows, choose a resolution, and enter a reason.",
    ),
    true,
  );
  assert.equal(panel.includes("Apollo source"), true);
  assert.equal(panel.includes("org-tx, 4 Dec 2026"), true);
  assert.equal(panel.includes("Hunter (bot)"), true);
  assert.equal(panel.includes("Archer finding"), false);
  assert.equal(panel.includes("Quote"), false);
  assert.equal(panel.includes("Source URL"), false);
  assert.equal(panel.includes("https://range.example"), false);
  assert.equal(panel.includes(">hunter<"), false);
  assert.equal(again.consentConflicts?.[0]?.id, open?.id);
  assert.equal(again.consentPendingReview?.length, 1);
  const other = applyHunterOrgState({ ...differed, apolloState: "NY" });
  assert.equal(other.consentConflicts?.length, 2);
  assert.equal(other.consent?.country === "United States" && other.consent.state, "Texas");
  const legacy = { ...differed };
  delete legacy.consentPendingReview;
  const repaired = applyHunterOrgState(legacy);
  assert.equal(repaired.consentConflicts?.length, 1);
  assert.equal(repaired.consentConflicts?.[0]?.id, open?.id);
  assert.equal(repaired.consentPendingReview?.length, 1);
  assert.equal(repaired.consentPendingReview?.[0]?.id, open?.findingId);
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

test("a legacy unstamped US state stays when Apollo differs, and the staff re-check stays", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const legacy = company({
    id: "C-legacy-us",
    domain: "legacy-us.example",
    consent: { country: "United States", state: "Texas" },
  });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [legacy] });
  const challenged = applyHunterOrgState({
    ...legacy,
    apolloOrgId: ORG,
    apolloState: "CA",
    apolloCountry: "United States",
    apolloPulledOn: PULLED,
  });
  const after = await persistCompanies([legacy], [challenged]);
  const saved = after.find((item) => item.id === legacy.id);
  assert.equal(saved?.consent?.country === "United States" && saved.consent.state, "Texas");
  assert.equal(saved?.consent?.writer, undefined);
  assert.equal(saved?.consent?.recordedAt, undefined);
  assert.equal(saved?.consent?.history, undefined);
  assert.equal(saved?.consentConflicts?.length, 1);
  assert.deepEqual(saved?.consentConflicts?.[0]?.fields, ["state"]);
  assert.equal(saved?.consentConflicts?.[0]?.finding?.state, "California");
  assert.equal(consentSendRefusal(saved ?? legacy), CONSENT_LEGACY_UNSTAMPED);
  const again = applyHunterOrgState(saved ?? challenged);
  assert.equal(again.consentConflicts?.length, 1);
  assert.equal(again.consent?.country === "United States" && again.consent.state, "Texas");
  assert.equal(consentSendRefusal(again), CONSENT_LEGACY_UNSTAMPED);
});

test("a legacy unstamped Canadian email source stays when Apollo is present, and the staff re-check stays", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const url = "https://acme.example/team";
  const legacy = company({
    id: "C-legacy-ca",
    domain: "acme.example",
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    email: "jordan@acme.example",
    emailSource: "Apollo",
    consent: {
      country: "Canada",
      emailSource: url,
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
    },
  });
  assert.equal(consentSendRefusal(legacy), "");
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [legacy] });
  const challenged = applyHunterApolloEmail(legacy);
  const after = await persistCompanies([legacy], [challenged]);
  const saved = after.find((item) => item.id === legacy.id);
  assert.equal(saved?.consent?.country === "Canada" && saved.consent.emailSource, url);
  assert.equal(saved?.consent?.writer, undefined);
  assert.equal(saved?.consent?.recordedAt, undefined);
  assert.equal(saved?.consent?.history, undefined);
  assert.equal(saved?.consentConflicts?.length, 1);
  assert.deepEqual(saved?.consentConflicts?.[0]?.fields, ["basis", "emailSource", "addressPublished"]);
  assert.equal(saved?.consentConflicts?.[0]?.human?.emailSource, url);
  assert.equal(saved?.consentConflicts?.[0]?.finding?.emailSource, "Apollo");
  assert.equal(consentSendRefusal(saved ?? legacy), "");
});

test("a cleared mailbox appends a hunter history event and keeps the earlier entry", () => {
  const earlier: ConsentHistoryEntry = {
    country: "Canada",
    emailSource: "https://acme.example/team",
    recordedAt: "2026-11-01T00:00:00.000Z",
    writer: "ada@example.com",
    wrote: ["emailSource"],
  };
  const filedAt = "2026-12-02T00:00:00.000Z";
  const card = company({
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    email: "jordan@acme.example",
    emailSource: "Apollo",
    cardFlags: [APOLLO_ONLY_FLAG, "Held"],
    consent: {
      country: "Canada",
      emailSource: "Apollo",
      apolloId: "person-9",
      source: "person-9",
      pulledOn: PULLED,
      recordedAt: filedAt,
      writer: "hunter",
      wrote: ["emailSource"],
      history: [earlier],
    },
  });
  const before = structuredClone(card.consent);
  const clearedAt = "2026-12-04T12:00:00.000Z";
  const cleared = clearHunterEmailConsent({ ...card, email: "", emailSource: "" }, clearedAt);
  assert.equal(cleared.consent?.country, "Canada");
  if (cleared.consent?.country !== "Canada" || before?.country !== "Canada") return;
  const history = cleared.consent.history ?? [];
  assert.equal(history.length, 2);
  assert.deepEqual(history[0], before.history?.[0]);
  assert.equal(history[0]?.recordedAt, "2026-11-01T00:00:00.000Z");
  assert.equal(history[0]?.writer, "ada@example.com");
  assert.equal(history[0]?.emailSource, "https://acme.example/team");
  assert.deepEqual(history[1]?.wrote, ["emailSource"]);
  assert.equal(history[1]?.emailSource, "Apollo");
  assert.equal(history[1]?.apolloId, "person-9");
  assert.equal(history[1]?.writer, "hunter");
  assert.equal(history[1]?.recordedAt, filedAt);
  assert.equal(history[1]?.reason, undefined);
  assert.equal(cleared.consent.writer, "hunter");
  assert.equal(cleared.consent.recordedAt, clearedAt);
  assert.equal(cleared.consent.reason, HUNTER_MAILBOX_CLEARED);
  assert.equal(HUNTER_MAILBOX_CLEARED, "Apollo mailbox missing");
  assert.equal(cleared.consent.emailSource, undefined);
  assert.deepEqual(cleared.cardFlags, ["Held"]);
  const twice = clearHunterEmailConsent(cleared, "2026-12-05T00:00:00.000Z");
  assert.equal(twice.consent?.history?.length, 2);
  assert.deepEqual(twice.consent?.history?.[0], before.history?.[0]);
  assert.equal(twice.consent && "reason" in twice.consent ? twice.consent.reason : "", HUNTER_MAILBOX_CLEARED);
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
  assert.equal(quiet.companies?.find((item) => item.id === "C-300")?.consentConflicts?.length, 1);
  assert.equal(quiet.skippedStamps, 0);
});

test("a flat person row with only a person state writes no consent and shows State unknown", () => {
  const row = {
    id: "person-only",
    name: "Ada North",
    email: "ada@range.example",
    primary_domain: "range.example",
    state: "CA",
    country: "Canada",
  };
  assert.deepEqual(apolloOrganizationConsentLocation(row), { state: "", country: "" });
  const org = readApolloOrganization(row);
  assert.equal(org?.state, "");
  assert.equal(org?.orgCountry, "");
  const card = filedUs({ apolloOrgId: org?.id, apolloState: org?.state, apolloCountry: org?.orgCountry });
  assert.equal(card.consent, undefined);
  assert.equal(card.cardFlags?.includes(APOLLO_STATE_UNKNOWN), true);
  const html = renderConsent(card);
  assert.equal(html.includes(APOLLO_STATE_UNKNOWN), true);
  assert.equal(html.includes("Company state per Apollo"), false);
});

test("a protected Canadian page URL does not take the Apollo only flag", () => {
  useConsentClockForTests(() => NOW);
  const url = "https://acme.example/team";
  const card = company({
    id: "C-flag",
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    email: "jordan@acme.example",
    emailSource: "Apollo",
    cardFlags: [APOLLO_ONLY_FLAG],
    consent: {
      country: "Canada",
      emailSource: url,
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      writer: "ada@example.com",
      recordedAt: "2026-12-01T00:00:00.000Z",
    },
  });
  const next = applyHunterApolloEmail(card);
  assert.equal(next.consent?.country === "Canada" && next.consent.emailSource, url);
  assert.equal(next.consent?.writer, "ada@example.com");
  assert.equal(next.consentConflicts?.length, 1);
  assert.equal((next.cardFlags ?? []).includes(APOLLO_ONLY_FLAG), false);
});

test("a Canadian Hunter email conflict says Apollo data, and a US state conflict says Apollo company data", () => {
  useConsentClockForTests(() => NOW);
  const url = "https://acme.example/team";
  const canada = applyHunterApolloEmail(
    company({
      id: "C-ca-copy",
      city: "Calgary",
      place: "Calgary, Alberta, Canada",
      email: "jordan@acme.example",
      emailSource: "Apollo",
      apolloPersonId: "person-9",
      contactRetrievedOn: PULLED,
      consent: {
        country: "Canada",
        emailSource: url,
        checkedOn: "2026-12-01",
        noUnsolicitedStatement: "yes",
        roleFit: "People Lead books team offsites.",
        writer: "ada@example.com",
        recordedAt: "2026-12-01T00:00:00.000Z",
      },
    }),
  );
  const canadaPanel = renderToStaticMarkup(createElement(ConsentConflictPanel, { company: canada, onResolved: () => undefined }));
  assert.equal(canadaPanel.includes("Apollo data (Hunter, bot)"), true);
  assert.equal(canadaPanel.includes("Apollo data"), true);
  assert.equal(
    canadaPanel.includes(
      "Sending is blocked because the human record and the Apollo data disagree. Compare the rows, choose a resolution, and enter a reason.",
    ),
    true,
  );
  assert.equal(canadaPanel.includes("Apollo company data"), false);
  assert.equal(canadaPanel.includes("Company state per Apollo"), false);
  const missing = { ...canada, consentPendingReview: undefined };
  const missingPanel = renderToStaticMarkup(createElement(ConsentConflictPanel, { company: missing, onResolved: () => undefined }));
  assert.equal(missingPanel.includes("The Apollo data is not on this card."), true);
  assert.equal(missingPanel.includes("The Apollo company data is not on this card."), false);

  const staff: LeadConsent = {
    country: "United States",
    state: "Texas",
    writer: "ada@example.com",
    recordedAt: "2026-12-01T00:00:00.000Z",
  };
  const united = applyHunterOrgState(
    company({ consent: staff, apolloOrgId: ORG, apolloState: "CA", apolloCountry: "United States", apolloPulledOn: PULLED }),
  );
  const statePanel = renderToStaticMarkup(createElement(ConsentConflictPanel, { company: united, onResolved: () => undefined }));
  assert.equal(statePanel.includes("Apollo company data (Hunter, bot)"), true);
  assert.equal(statePanel.includes("Apollo company data"), true);
  assert.equal(
    statePanel.includes(
      "Sending is blocked because the human record and the Apollo company data disagree. Compare the rows, choose a resolution, and enter a reason.",
    ),
    true,
  );
  assert.equal(statePanel.includes("Apollo data (Hunter, bot)"), false);
  const desk = renderConsent(united);
  assert.equal(desk.includes("Company state per Apollo"), false);
  assert.equal(desk.includes("State: Texas"), true);
});

test("a card with a Hunter conflict and an Archer conflict shows each intro", () => {
  useConsentClockForTests(() => NOW);
  const staff: LeadConsent = {
    country: "United States",
    state: "Texas",
    writer: "ada@example.com",
    recordedAt: "2026-12-01T00:00:00.000Z",
  };
  const hunter = applyHunterOrgState(
    company({ consent: staff, apolloOrgId: ORG, apolloState: "CA", apolloCountry: "United States", apolloPulledOn: PULLED }),
  );
  const archerFindingId = "archer:mixed";
  const mixed = {
    ...hunter,
    consentPendingReview: [
      ...(hunter.consentPendingReview ?? []),
      {
        id: archerFindingId,
        sourceUrl: "https://range.example/about",
        quote: "The about page names a leadership offsite.",
        checkedOn: "2026-12-04",
        recordedAt: NOW,
        writer: "archer" as const,
        narrows: false,
      },
    ],
    consentConflicts: [
      ...(hunter.consentConflicts ?? []),
      {
        id: "conflict-archer",
        cardId: hunter.id,
        openedAt: NOW,
        findingId: archerFindingId,
        humanRecordedAt: "2026-12-01T00:00:00.000Z",
        humanHash: "hash",
        fields: ["state"],
        narrows: false,
        events: [],
      },
    ],
  };
  const panel = renderToStaticMarkup(createElement(ConsentConflictPanel, { company: mixed, onResolved: () => undefined }));
  assert.equal(
    panel.includes(
      "Sending is blocked because the human record and the Apollo company data disagree. Compare the rows, choose a resolution, and enter a reason.",
    ),
    true,
  );
  assert.equal(
    panel.includes(
      "Sending is blocked because the human record and the Archer finding disagree. Compare the rows, choose a resolution, and enter a reason.",
    ),
    true,
  );
  assert.equal(panel.includes("Apollo company data (Hunter, bot)"), true);
  assert.equal(panel.includes("Archer finding"), true);
});

test("a flat person row files the organization state, not the person's state", () => {
  const flat = apolloOrganizationConsentLocation({
    id: "person-flat",
    name: "Ada North",
    email: "ada@range.example",
    state: "CA",
    country: "Canada",
    organization_state: "TX",
    organization_country: "United States",
  });
  assert.deepEqual(flat, { state: "TX", country: "United States" });
  const org = readApolloOrganization({
    id: "org-flat-person",
    name: "Range Co",
    primary_domain: "range.example",
    state: "CA",
    country: "Canada",
    organization_state: "TX",
    organization_country: "United States",
  });
  assert.equal(org?.state, "TX");
  assert.equal(org?.orgCountry, "United States");
  assert.deepEqual(apolloOrganizationConsentLocation({ country: "Canada" }), { state: "", country: "Canada" });
  const countryOnly = readApolloOrganization({
    id: "org-country-only",
    name: "Range Co",
    primary_domain: "range.ca",
    country: "Canada",
  });
  assert.equal(countryOnly?.orgCountry, "Canada");
  const domainOnly = readApolloOrganization({
    id: "org-domain-only",
    name: "Range Co",
    primary_domain: "range.ca",
  });
  assert.equal(domainOnly?.orgCountry, "");
  assert.equal(domainOnly?.place, "");
});

test("a blank Apollo org id or pull date is left off the desk line", () => {
  assert.equal(hunterApolloStateLine("Texas", ORG, PULLED), "Company state per Apollo: Texas (org-tx, 4 Dec 2026)");
  assert.equal(hunterApolloStateLine("Texas", ORG, ""), "Company state per Apollo: Texas (org-tx)");
  assert.equal(hunterApolloStateLine("Texas", "  ", PULLED), "Company state per Apollo: Texas (4 Dec 2026)");
  assert.equal(hunterApolloStateLine("Texas", "", ""), "Company state per Apollo: Texas");
  for (const line of [
    hunterApolloStateLine("Texas", ORG, ""),
    hunterApolloStateLine("Texas", "", PULLED),
    hunterApolloStateLine("Texas", "", ""),
  ]) {
    assert.equal(line.includes("(, )"), false);
    assert.equal(line.includes(", )"), false);
    assert.equal(line.includes("(,") , false);
  }
  const orgOnly = applyHunterOrgState(
    company({ apolloOrgId: ORG, apolloState: "TX", apolloCountry: "United States", place: "Austin, Texas, United States" }),
  );
  const orgHtml = renderConsent(orgOnly);
  assert.equal(orgHtml.includes("Company state per Apollo: Texas (org-tx)"), true);
  assert.equal(orgHtml.includes("(, )"), false);
  const dateOnly = company({
    place: "Austin, Texas, United States",
    consent: {
      country: "United States",
      state: "Texas",
      writer: "hunter",
      recordedAt: NOW,
      pulledOn: PULLED,
    },
  });
  const dateHtml = renderConsent(dateOnly);
  assert.equal(dateHtml.includes("Company state per Apollo: Texas (4 Dec 2026)"), true);
  assert.equal(dateHtml.includes("(, )"), false);
  const bare = company({
    place: "Austin, Texas, United States",
    consent: { country: "United States", state: "Texas", writer: "hunter", recordedAt: NOW },
  });
  const bareHtml = renderConsent(bare);
  assert.equal(bareHtml.includes("Company state per Apollo: Texas<"), true);
  assert.equal(bareHtml.includes("Company state per Apollo: Texas ("), false);
});

test("a pending-only Hunter repair and a confirmation-only Hunter note are saved", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const staff = company({
    id: "C-pending",
    domain: "kept.example",
    consent: {
      country: "United States",
      state: "Texas",
      writer: "ada@example.com",
      recordedAt: "2026-12-01T00:00:00.000Z",
    },
  });
  const challenged = applyHunterOrgState({
    ...staff,
    apolloOrgId: ORG,
    apolloState: "CA",
    apolloCountry: "United States",
    apolloPulledOn: PULLED,
  });
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [staff] });
  const filed = await persistCompanies([staff], [challenged]);
  const open = filed.find((item) => item.id === staff.id);
  assert.equal(open?.consentPendingReview?.length, 1);
  const stripped = { ...open!, consentPendingReview: undefined };
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [stripped] });
  const repaired = applyHunterOrgState(stripped);
  assert.equal(repaired.consent?.country === "United States" && repaired.consent.state, "Texas");
  assert.equal(repaired.consentConflicts?.length, 1);
  assert.equal(repaired.consentPendingReview?.length, 1);
  const savedPending = await persistCompanies([stripped], [repaired]);
  const pendingCard = savedPending.find((item) => item.id === staff.id);
  assert.equal(pendingCard?.consentPendingReview?.length, 1);
  assert.equal(pendingCard?.consent?.country === "United States" && pendingCard.consent.state, "Texas");
  assert.equal(pendingCard?.consent?.writer, "ada@example.com");
  assert.equal(savedPending.consentStampsSkipped, 0);

  const resolved = {
    ...pendingCard!,
    consentConflicts: [
      {
        ...pendingCard!.consentConflicts![0]!,
        events: [
          {
            resolution: "keep human record" as const,
            reason: "Kept the staff state.",
            resolvedBy: "Sam",
            resolvedAt: NOW,
          },
        ],
      },
    ],
  };
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [resolved] });
  const confirmed = applyHunterOrgState(resolved);
  assert.equal(confirmed.consentConflicts?.length, 1);
  assert.equal(confirmed.consentConfirmations?.length, 1);
  assert.equal(confirmed.consent?.country === "United States" && confirmed.consent.state, "Texas");
  const savedNote = await persistCompanies([resolved], [confirmed]);
  const noted = savedNote.find((item) => item.id === staff.id);
  assert.equal(noted?.consentConfirmations?.length, 1);
  assert.equal(noted?.consentConflicts?.length, 1);
  assert.equal(noted?.consent?.country === "United States" && noted.consent.state, "Texas");
  assert.equal(noted?.consent?.writer, "ada@example.com");
  assert.equal(savedNote.consentStampsSkipped, 0);
});

test("a failed consent stamp is retried once under the lock, then logged", async () => {
  useConsentClockForTests(() => NOW);
  const errors: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    errors.push(String(line));
  };
  const card = () =>
    filedUs({
      apolloOrgId: ORG,
      apolloState: "TX",
      apolloCountry: "United States",
    });
  try {
    useRedisClientForTests(memoryRedis(1));
    const retried = await persistCompanies([], [card()]);
    assert.equal(retried.consentStampsSkipped, 0);
    const stamped = retried.find((item) => item.domain === "range.example")?.consent;
    assert.equal(stamped?.writer, "hunter");
    assert.equal(stamped?.country, "United States");
    assert.equal(stamped?.country === "United States" ? stamped.state : "", "Texas");
    assert.equal(errors.length, 0);

    useRedisClientForTests(memoryRedis(2));
    const dropped = await persistCompanies([], [card()]);
    assert.equal(dropped.consentStampsSkipped, 1);
    assert.equal(dropped.find((item) => item.domain === "range.example")?.consent?.writer, undefined);
    assert.equal(errors.some((line) => line.includes('"consent":"hunter-stamp-skipped"') && line.includes('"skipped":1')), true);
  } finally {
    console.error = original;
  }
});

test("a Hunter email write without an Apollo person id is refused", () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    errors.push(String(line));
  };
  try {
    const card = company({
      id: "no-person",
      city: "Calgary",
      place: "Calgary, Alberta, Canada",
      email: "ada@acme.example",
      emailSource: "Apollo",
      apolloPersonId: "",
      contactRetrievedOn: PULLED,
    });
    const next = applyHunterApolloEmail(card);
    assert.equal(next.consent, undefined);
    assert.equal(next.cardFlags?.includes(APOLLO_ONLY_FLAG), true);
    const weird = applyHunterApolloEmail({ ...card, id: "bad-person", apolloPersonId: "ada@acme.example" });
    assert.equal(weird.consent, undefined);
    const org = applyHunterOrgState({
      ...company({ id: "bad-org", place: "Austin, Texas, United States", city: "Elsewhere" }),
      apolloOrgId: "bad id",
      apolloState: "TX",
      apolloCountry: "United States",
    });
    assert.equal(org.consent, undefined);
    assert.equal(errors.some((line) => line.includes('"cardId":"no-person"') && line.includes('"reason":"no-apollo-id"')), true);
    assert.equal(errors.some((line) => line.includes('"cardId":"bad-person"') && line.includes('"reason":"unusable-apollo-id"')), true);
    assert.equal(errors.some((line) => line.includes('"cardId":"bad-org"') && line.includes('"reason":"unusable-apollo-id"')), true);
    assert.equal(errors.some((line) => line.includes("ada@")), false);
    assert.equal(errors.some((line) => line.includes("bad id")), false);
  } finally {
    console.error = original;
  }
});

test("a stored consent record without evidence still reads", () => {
  const canada = company({
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    consent: {
      country: "Canada",
      emailSource: "https://acme.example/team",
      checkedOn: "2026-12-01",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "ada@example.com",
    },
  });
  const desk = consentDesk(canada);
  assert.equal(desk.lines.length, 4);
  assert.equal(desk.lines.some((line) => line.detailLink || line.evidenceKind), false);
  assert.equal(desk.lines.every((line) => line.evidenceNote === EVIDENCE_NOT_RECORDED), true);
  assert.equal(consentSendRefusal(canada), "");
  const united = company({
    consent: {
      country: "United States",
      state: "TX",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "ada@example.com",
    },
  });
  const html = renderConsent(united);
  assert.equal(html.includes("State: Texas"), true);
  assert.equal(html.includes(">TX<"), false);
  assert.equal(html.includes(EVIDENCE_NOT_RECORDED), true);
  assert.equal(html.includes('data-consent-evidence="none"'), true);
  assert.equal(html.includes('data-consent-evidence="page"'), false);
});

test("Evidence not recorded is shown on a filled line and not on a missing line", () => {
  const card = company({
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    consent: {
      country: "Canada",
      emailSource: "https://acme.example/team",
      noUnsolicitedStatement: "yes",
      roleFit: "People Lead books team offsites.",
      recordedAt: "2026-12-02T15:00:00.000Z",
      writer: "ada@example.com",
    },
  });
  const lines = consentDesk(card).lines;
  const missing = lines.filter((line) => line.missing);
  const filled = lines.filter((line) => !line.missing);
  assert.equal(missing.map((line) => line.label).join(), "checkedOn");
  assert.equal(missing.every((line) => line.evidenceNote == null), true);
  assert.equal(filled.every((line) => line.evidenceNote === EVIDENCE_NOT_RECORDED), true);
  const html = renderConsent(card);
  const missingParas = html.match(/<p\b[^>]*data-consent-missing="true"[^>]*>[\s\S]*?<\/p>/g) ?? [];
  assert.equal(missingParas.length, 1);
  assert.equal(missingParas.some((line) => line.includes(EVIDENCE_NOT_RECORDED)), false);
  assert.equal(html.includes(EVIDENCE_NOT_RECORDED), true);
});

test("a changed Apollo contact updates the person id and the pull date", () => {
  useConsentClockForTests(() => NOW);
  const first = applyHunterApolloEmail(
    company({
      id: "C-contact",
      city: "Calgary",
      place: "Calgary, Alberta, Canada",
      email: "ada@acme.example",
      emailSource: "Apollo",
      apolloPersonId: "person-9",
      contactRetrievedOn: PULLED,
    }),
  );
  assert.equal(first.consent?.country === "Canada" ? first.consent.apolloId : "", "person-9");
  const next = applyHunterApolloEmail({
    ...first,
    apolloPersonId: "person-10",
    contactRetrievedOn: "2026-12-05",
  });
  assert.equal(next.consent?.country, "Canada");
  if (next.consent?.country !== "Canada") return;
  assert.equal(next.consent.emailSource, "Apollo");
  assert.equal(next.consent.apolloId, "person-10");
  assert.equal(next.consent.pulledOn, "2026-12-05");
  assert.equal(next.consent.source, "person-10");
  assert.equal(next.consent.evidence?.emailSource?.apolloId, "person-10");
  assert.equal(next.consent.evidence?.emailSource?.pulledOn, "2026-12-05");
  assert.equal(next.consent.history?.[0]?.apolloId, "person-9");
  assert.equal(next.consent.history?.[0]?.evidence?.emailSource?.apolloId, "person-9");
  const same = applyHunterApolloEmail(next);
  assert.equal(same.consent?.recordedAt, next.consent.recordedAt);
  assert.equal(same.consent?.history?.length, next.consent.history?.length);
});

test("a changed Apollo contact on a staff-held card opens a conflict and refuses Send", async () => {
  useConsentClockForTests(() => NOW);
  const staff: LeadConsent = {
    country: "Canada",
    emailSource: "Apollo",
    checkedOn: "2026-12-01",
    noUnsolicitedStatement: "yes",
    roleFit: "People Lead books team offsites.",
    recordedAt: "2026-12-02T15:00:00.000Z",
    writer: "ada@example.com",
    apolloId: "person-9",
    source: "person-9",
    pulledOn: "2026-12-01",
    wrote: ["emailSource"],
  };
  const card = company({
    id: "C-staff-apollo",
    org: "Northwind Example",
    domain: "northwind.example",
    city: "Calgary",
    place: "Calgary, Alberta, Canada",
    buyerName: "Ada North",
    buyerTitle: "People Lead",
    email: "ada@northwind.example",
    emailSource: "Apollo",
    apolloPersonId: "person-9",
    contactRetrievedOn: "2026-12-01",
    sourceUrl: "https://northwind.example/about",
    why: "The about page names a leadership offsite.",
    whySources: [{ url: "https://northwind.example/about", label: "About" }],
    review: "approved",
    hunterScore: 70,
    filedOn: "2026-11-01",
    enrichment: "enriched",
    contactSource: "Apollo",
    apolloEmailStatus: "verified",
    emailMx: true,
    cocoDraft: "checked",
    cardFlags: [APOLLO_ONLY_FLAG],
    consent: staff,
  });
  const next = applyHunterApolloEmail({
    ...card,
    apolloPersonId: "person-10",
    contactRetrievedOn: "2026-12-05",
  });
  assert.deepEqual(next.consent, staff);
  assert.equal(next.consentConflicts?.length, 1);
  const conflict = next.consentConflicts?.[0];
  const pending = next.consentPendingReview?.find((item) => item.id === conflict?.findingId);
  assert.equal(pending?.apolloId, "person-10");
  assert.equal(pending?.pulledOn, "2026-12-05");
  assert.equal(conflict?.fields.includes("apolloId"), true);
  assert.equal(conflict?.fields.includes("pulledOn"), true);
  assert.equal(next.cardFlags?.includes(APOLLO_ONLY_FLAG), true);
  const redis = memoryRedis();
  const hashes = new Map<string, Record<string, string>>();
  const client = Object.assign(redis, {
    async rpush() {
      return 1;
    },
    async hset(key: string, field: Record<string, string>) {
      hashes.set(key, { ...(hashes.get(key) ?? {}), ...field });
      return 1;
    },
    async hget(key: string, field: string) {
      return hashes.get(key)?.[field] ?? null;
    },
  });
  useRedisClientForTests(client);
  const letter = noHookLetter(next) ?? cocoLetter(next);
  assert.ok(letter);
  await client.set(LEADS_KEY, { ...emptyBook(), companies: [next] });
  await client.hset(HUNTER_OUTREACH_KEY, {
    [next.id]: JSON.stringify({
      cardId: next.id,
      touches: 0,
      events: [],
      drafts: { "1": { subject: letter.subject, body: letter.body, experimentId: "exp-1", variantId: "var-a" } },
    }),
  });
  const gates: GateSnapshot = {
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
  };
  const assessed = await assessOutreachSend({
    redis: client,
    cardId: next.id,
    touch: 1,
    contentHash: "hash",
    accountEmail: "chris@unearthself.xyz",
    gates,
  });
  assert.equal(assessed.ok, false);
  assert.equal(assessed.reason, CONSENT_CONFLICT_OPEN);
});

test("a US filing with a blank organization id logs the skip and stores no stamp", () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    errors.push(String(line));
  };
  try {
    const card = company({
      id: "us-blank-org",
      place: "Austin, Texas, United States",
      city: "Elsewhere",
      email: "ada@range.example",
      apolloState: "TX",
      apolloCountry: "United States",
      apolloOrgId: "",
    });
    const next = applyHunterOrgState(card);
    assert.equal(next.consent, undefined);
    assert.equal(errors.length, 1);
    const logged = JSON.parse(errors[0] ?? "{}") as { consent?: string; cardId?: string; reason?: string };
    assert.equal(logged.consent, "hunter-stamp-skipped");
    assert.equal(logged.cardId, "us-blank-org");
    assert.equal(logged.reason, "no-org-id");
    assert.equal(JSON.stringify(logged).includes("ada@"), false);
    assert.equal(JSON.stringify(logged).includes("range.example"), false);
    assert.equal(JSON.stringify(logged).includes("Austin"), false);
  } finally {
    console.error = original;
  }
});

test("a protected record for the other country is not replaced", () => {
  useConsentClockForTests(() => NOW);
  const canada: LeadConsent = {
    country: "Canada",
    emailSource: "https://range.example/team",
    checkedOn: PULLED,
    noUnsolicitedStatement: "yes",
    roleFit: "People Lead books team offsites.",
    writer: "ada@example.com",
    recordedAt: "2026-12-01T00:00:00.000Z",
  };
  const usCard = applyHunterOrgState({
    ...company({ consent: canada, apolloOrgId: ORG, apolloCountry: "United States", apolloPulledOn: PULLED, apolloState: "TX" }),
    place: "Austin, Texas, United States",
    city: "Elsewhere",
  });
  assert.equal(usCard.consent?.country, "Canada");
  assert.equal(usCard.consent?.writer, "ada@example.com");
  assert.equal(usCard.consentConflicts?.length, 1);
  const united: LeadConsent = {
    country: "United States",
    state: "Texas",
    writer: "ada@example.com",
    recordedAt: "2026-12-01T00:00:00.000Z",
  };
  const caCard = applyHunterApolloEmail(
    company({
      id: "C-other",
      city: "Calgary",
      place: "Calgary, Alberta, Canada",
      email: "ada@acme.example",
      emailSource: "Apollo",
      apolloPersonId: "person-9",
      contactRetrievedOn: PULLED,
      consent: united,
    }),
  );
  assert.equal(caCard.consent?.country, "United States");
  assert.equal(caCard.consent?.writer, "ada@example.com");
  assert.equal(caCard.consent?.country === "United States" ? caCard.consent.state : "", "Texas");
  assert.ok((caCard.consentConflicts?.length ?? 0) >= 1);
});

test("an unchanged US state keeps Hunter's writer and evidence", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const hunter = applyHunterOrgState(
    company({
      apolloOrgId: ORG,
      apolloState: "TX",
      apolloCountry: "United States",
      apolloPulledOn: PULLED,
    }),
  );
  await redis.set(LEADS_KEY, { ...emptyBook(), companies: [hunter] });
  const same = await writeStampedCardConsent({
    cardId: hunter.id,
    writer: "archer",
    expectedRecordedAt: null,
    consentFor: (stored) => readConsentWrite(stored, { country: "United States", state: "Texas" }),
    evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: PULLED },
  });
  assert.equal(same.ok, true);
  if (!same.ok) return;
  assert.equal(same.consent.country, "United States");
  assert.equal(consentFieldOwner(same.consent, "state"), "hunter");
  assert.equal(consentFieldStamp(same.consent, "state")?.evidence?.apolloId, ORG);
  assert.equal(consentFieldStamp(same.consent, "state")?.evidence?.pageUrl, undefined);
  assert.equal(same.consent.wrote?.includes("state"), false);
  assert.equal(same.consent.apolloId, ORG);
  const changed = await writeStampedCardConsent({
    cardId: hunter.id,
    writer: "archer",
    expectedRecordedAt: null,
    consentFor: (stored) => readConsentWrite(stored, { country: "United States", state: "Colorado" }),
    evidence: { pageUrl: "https://unearthself.xyz/privacy", checkedOn: PULLED },
  });
  assert.equal(changed.ok, true);
  if (!changed.ok) return;
  assert.equal(consentFieldOwner(changed.consent, "state"), "archer");
  assert.equal(changed.consent.country === "United States" ? changed.consent.state : "", "Colorado");
  assert.equal(consentFieldStamp(changed.consent, "state")?.evidence?.pageUrl, "https://unearthself.xyz/privacy");
});

test("a changed role, date, or statement is credited and needs evidence", async () => {
  useConsentClockForTests(() => NOW);
  const redis = memoryRedis();
  useRedisClientForTests(redis);
  const base: LeadConsent = {
    country: "Canada",
    emailSource: "https://acme.example/team",
    checkedOn: PULLED,
    noUnsolicitedStatement: "yes",
    roleFit: "People Lead books team offsites.",
    writer: "hunter",
    recordedAt: "2026-12-01T00:00:00.000Z",
    wrote: ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit"],
    evidence: {
      emailSource: { pageUrl: "https://acme.example/team", checkedOn: PULLED },
      checkedOn: { pageUrl: "https://acme.example/team", checkedOn: PULLED },
      noUnsolicitedStatement: { pageUrl: "https://acme.example/team", checkedOn: PULLED },
      roleFit: { pageUrl: "https://acme.example/team", checkedOn: PULLED },
    },
  };
  const cases = [
    {
      id: "role",
      patch: { roleFit: "People Lead books the Calgary offsite." },
      field: "roleFit" as const,
    },
    {
      id: "date",
      patch: { checkedOn: "2026-12-03" },
      field: "checkedOn" as const,
    },
    {
      id: "statement",
      patch: { noUnsolicitedStatement: "no" as const },
      field: "noUnsolicitedStatement" as const,
    },
  ];
  await redis.set(LEADS_KEY, {
    ...emptyBook(),
    companies: cases.map((item) =>
      company({
        id: item.id,
        city: "Calgary",
        place: "Calgary, Alberta, Canada",
        consent: { ...base, evidence: { ...base.evidence } },
      }),
    ),
  });
  for (const item of cases) {
    const missing = await writeStampedCardConsent({
      cardId: item.id,
      writer: "archer",
      expectedRecordedAt: null,
      consentFor: (stored) =>
        readConsentWrite(stored, {
          country: "Canada",
          emailSource: "https://acme.example/team",
          checkedOn: PULLED,
          noUnsolicitedStatement: "yes",
          roleFit: "People Lead books team offsites.",
          ...item.patch,
        }),
    });
    assert.equal(missing.ok, false);
    if (missing.ok) return;
    assert.equal("field" in missing ? missing.field : "", "evidence");
    const written = await writeStampedCardConsent({
      cardId: item.id,
      writer: "archer",
      expectedRecordedAt: null,
      consentFor: (stored) =>
        readConsentWrite(stored, {
          country: "Canada",
          emailSource: "https://acme.example/team",
          checkedOn: PULLED,
          noUnsolicitedStatement: "yes",
          roleFit: "People Lead books team offsites.",
          ...item.patch,
        }),
      evidence: { pageUrl: "https://acme.example/team", checkedOn: item.field === "checkedOn" ? "2026-12-03" : PULLED },
    });
    assert.equal(written.ok, true);
    if (!written.ok) return;
    assert.deepEqual(written.consent.wrote, [item.field]);
    assert.equal(consentFieldOwner(written.consent, item.field), "archer");
    assert.equal(consentFieldStamp(written.consent, item.field)?.evidence?.pageUrl, "https://acme.example/team");
    assert.equal(consentFieldOwner(written.consent, "emailSource"), "hunter");
    assert.equal(written.consent.evidence?.emailSource, undefined);
  }
});

test("a stamp that writes nothing does not require or store evidence", () => {
  const existing: LeadConsent = {
    country: "Canada",
    emailSource: "Apollo",
    checkedOn: PULLED,
    noUnsolicitedStatement: "yes",
    roleFit: "People Lead books team offsites.",
    writer: "hunter",
    wrote: ["emailSource"],
    apolloId: "person-9",
    pulledOn: PULLED,
  };
  const resent: LeadConsent = {
    ...existing,
    writer: "archer",
    wrote: ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit"],
  };
  const credited = creditArcherWrote(resent, existing);
  assert.deepEqual(credited.wrote, []);
  const evidence = readArcherEvidence(undefined, credited);
  assert.equal(evidence.ok, true);
  if (!evidence.ok) return;
  assert.equal(evidence.pageUrl, "");
  const applied = applyFieldEvidence(credited, { pageUrl: "https://unearthself.xyz/privacy", checkedOn: PULLED });
  assert.equal(applied.evidence, undefined);
  assert.equal(JSON.stringify(applied).includes("unearthself.xyz"), false);
});

test("Hunter email consent stays on Canada and a US state stays off Canada", () => {
  const canada = applyHunterApolloEmail(
    company({
      id: "C-ca",
      city: "Calgary",
      place: "Calgary, Alberta, Canada",
      email: "ada@acme.example",
      emailSource: "Apollo",
      apolloPersonId: "person-9",
      contactRetrievedOn: PULLED,
      apolloOrgId: ORG,
      apolloState: "TX",
      apolloCountry: "United States",
    }),
  );
  assert.equal(canada.consent?.country, "Canada");
  assert.equal(canada.consent?.country === "Canada" ? canada.consent.emailSource : "", "Apollo");
  assert.equal("state" in (canada.consent ?? {}), false);
  const united = applyHunterOrgState(
    company({
      id: "C-us",
      place: "Austin, Texas, United States",
      city: "Elsewhere",
      email: "ada@range.example",
      emailSource: "Apollo",
      apolloPersonId: "person-9",
      apolloOrgId: ORG,
      apolloState: "TX",
      apolloCountry: "United States",
      apolloPulledOn: PULLED,
    }),
  );
  assert.equal(united.consent?.country, "United States");
  assert.equal(united.consent && "emailSource" in united.consent, false);
  const usEmail = applyHunterApolloEmail(united);
  assert.equal(usEmail.consent?.country, "United States");
  assert.equal(usEmail.consent && "emailSource" in usEmail.consent, false);
  const caState = applyHunterOrgState(canada);
  assert.equal(caState.consent?.country, "Canada");
  assert.equal("state" in (caState.consent ?? {}), false);
});
