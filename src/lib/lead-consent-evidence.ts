/**
 * The consent record copied onto a send.
 * The copy is canonical JSON. Its SHA-256 is taken over that string.
 * A later edit of the card does not rewrite a copy already stored on a send.
 * History is copied in full. A cap would change the snapshot hash of any record whose
 * history is longer than that cap, and a send already stored keeps the hash of the full history.
 */

import { sha256Hex } from "./consent-conflict.ts";
import { consentFieldStamp } from "./lead-consent.ts";
import type { ConsentEvidence, ConsentEvidenceMap, ConsentFieldName, ConsentHistoryEntry, LeadConsent } from "./lead-score.ts";

const FIELDS: ConsentFieldName[] = ["emailSource", "checkedOn", "noUnsolicitedStatement", "roleFit", "state"];

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function fieldValue(record: ConsentHistoryEntry | LeadConsent | undefined, field: ConsentFieldName): string {
  if (!record) return "";
  if (field === "state") return "state" in record ? text(record.state) : "";
  if (field === "emailSource") return "emailSource" in record ? text(record.emailSource) : "";
  if (field === "checkedOn") return "checkedOn" in record ? text(record.checkedOn) : "";
  if (field === "noUnsolicitedStatement") return "noUnsolicitedStatement" in record ? text(record.noUnsolicitedStatement) : "";
  return "roleFit" in record ? text(record.roleFit) : "";
}

/** Present evidence is copied. A missing field is the explicit value `none`, never omitted and never undefined. */
export type SnapshotEvidence = "none" | { pageUrl: string; checkedOn: string; apolloId: string; pulledOn: string };

function canonicalEvidence(evidence: ConsentEvidence | undefined): SnapshotEvidence {
  if (!evidence) return "none";
  const pageUrl = text(evidence.pageUrl);
  const checkedOn = text(evidence.checkedOn);
  const apolloId = text(evidence.apolloId);
  const pulledOn = text(evidence.pulledOn);
  if (!pageUrl && !checkedOn && !apolloId && !pulledOn) return "none";
  return { pageUrl, checkedOn, apolloId, pulledOn };
}

function canonicalEvidenceMap(map: ConsentEvidenceMap | undefined): Record<ConsentFieldName, SnapshotEvidence> {
  const out = {} as Record<ConsentFieldName, SnapshotEvidence>;
  for (const field of FIELDS) out[field] = canonicalEvidence(map?.[field]);
  return out;
}

function snapshotRecord(consent: LeadConsent | undefined) {
  const fields = FIELDS.map((name) => {
    const stamp = consentFieldStamp(consent, name);
    return {
      name,
      value: fieldValue(consent, name),
      writer: stamp?.writer ?? "",
      recordedAt: stamp?.recordedAt ?? "",
      evidence: canonicalEvidence(stamp?.evidence),
    };
  });
  const history = (consent?.history ?? []).map((entry, index) => ({
    index,
    country: entry.country,
    emailSource: text(entry.emailSource),
    publishedEmailUrl: text(entry.publishedEmailUrl),
    checkedOn: text(entry.checkedOn),
    noUnsolicitedStatement: text(entry.noUnsolicitedStatement),
    roleFit: text(entry.roleFit),
    state: text(entry.state),
    recordedAt: text(entry.recordedAt),
    writer: text(entry.writer),
    source: text(entry.source),
    apolloId: text(entry.apolloId),
    pulledOn: text(entry.pulledOn),
    wrote: [...(entry.wrote ?? [])],
    reason: text(entry.reason),
    evidence: canonicalEvidenceMap(entry.evidence),
  }));
  return {
    country: consent?.country ?? "",
    emailSource: consent && "emailSource" in consent ? text(consent.emailSource) : "",
    publishedEmailUrl: consent && "publishedEmailUrl" in consent ? text(consent.publishedEmailUrl) : "",
    checkedOn: consent && "checkedOn" in consent ? text(consent.checkedOn) : "",
    noUnsolicitedStatement: consent && "noUnsolicitedStatement" in consent ? text(consent.noUnsolicitedStatement) : "",
    roleFit: consent && "roleFit" in consent ? text(consent.roleFit) : "",
    state: consent && consent.country === "United States" ? consent.state : "",
    recordedAt: text(consent?.recordedAt),
    writer: text(consent?.writer),
    source: text(consent?.source),
    apolloId: text(consent?.apolloId),
    pulledOn: text(consent?.pulledOn),
    wrote: [...(consent?.wrote ?? [])],
    reason: text(consent?.reason),
    evidence: canonicalEvidenceMap(consent?.evidence),
    fields,
    history,
  };
}

/** Stable JSON of the consent record, including each field's writer, time, and evidence. */
export function consentSendSnapshot(consent: LeadConsent | undefined): string {
  return JSON.stringify(snapshotRecord(consent));
}

/** SHA-256 of the canonical snapshot string. */
export function consentSendSnapshotHash(snapshot: string): string {
  return sha256Hex(snapshot);
}

/**
 * The current stamp is not in history until the next write pushes it.
 * index is history.length, so a later append stores this version at that index.
 * recordedAt is the stamp on the record at send time. -1 means the card had no consent record.
 */
export function consentHistoryPointer(consent: LeadConsent | undefined): { index: number; recordedAt: string } {
  if (!consent) return { index: -1, recordedAt: "" };
  return { index: consent.history?.length ?? 0, recordedAt: text(consent.recordedAt) };
}
