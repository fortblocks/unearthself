/**
 * Lead list stored on the desk. No Redis and no network.
 * The book in Upstash imports these helpers.
 */


import { isTestCompany } from "../data/desk.ts";
import { isSeedCompany } from "../data/leads.ts";
import { asLeadCompany, edmontonToday, timingFromSignals, type Company } from "./lead-score.ts";

export const LEADS_KEY = "unearth:leads:v1";
export const DESK_STORAGE_KEY = "unearthself-desk-v3";
export const MORNING_MIN = 10;
export const MORNING_MAX = 20;
export const MORNING_DEFAULT = 10;

export type MorningBatch = {
  date: string;
  ids: string[];
};

export type LeadsBook = {
  companies: Company[];
  morningCount: number;
  morning: MorningBatch | null;
  /** 2 after unsent drafts dropped the department-label opener. */
  draftRevision: number;
};

export const DRAFT_REVISION = 2;

export function clampMorningCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return MORNING_DEFAULT;
  return Math.max(MORNING_MIN, Math.min(MORNING_MAX, Math.round(n)));
}

export function emptyBook(): LeadsBook {
  return { companies: [], morningCount: MORNING_DEFAULT, morning: null, draftRevision: 0 };
}

export function seedBook(): LeadsBook {
  return emptyBook();
}

export function liveCompanies(companies: Company[]) {
  return companies
    .filter((company) => !isSeedCompany(company) && !isTestCompany(company.org, company.domain))
    .map(asLeadCompany);
}

function isCompany(row: unknown): row is Company {
  if (!row || typeof row !== "object") return false;
  const company = row as Partial<Company>;
  return typeof company.id === "string" && typeof company.domain === "string" && typeof company.org === "string";
}

function parseMorning(raw: unknown): MorningBatch | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Partial<MorningBatch>;
  if (typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return null;
  const ids = Array.isArray(row.ids) ? row.ids.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
  return { date: row.date, ids };
}

export function parseBook(raw: unknown): LeadsBook {
  if (!raw || typeof raw !== "object") return emptyBook();
  const row = raw as Partial<LeadsBook>;
  const revision = (row as { draftRevision?: unknown }).draftRevision;
  const companies = liveCompanies(Array.isArray(row.companies) ? row.companies.filter(isCompany) : []);
  const kept = new Set(companies.map((company) => company.id));
  const morning = parseMorning(row.morning);
  return {
    companies,
    morningCount: clampMorningCount(row.morningCount),
    morning: morning ? { ...morning, ids: morning.ids.filter((id) => kept.has(id)) } : null,
    draftRevision: revision === DRAFT_REVISION ? DRAFT_REVISION : 0,
  };
}

/** zustand persist blob: { state: { companies }, version }. */
export function readLocalCompanies(raw: string | null): Company[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { state?: { companies?: unknown } };
    const companies = parsed?.state?.companies;
    if (!Array.isArray(companies)) return [];
    return liveCompanies(companies.filter(isCompany));
  } catch {
    return [];
  }
}

export function morningCompanies(book: LeadsBook, today = edmontonToday()): Company[] {
  if (!book.morning || book.morning.date !== today) return [];
  const byId = new Map(book.companies.map((company) => [company.id, company]));
  const picked: Company[] = [];
  for (const id of book.morning.ids) {
    const company = byId.get(id);
    if (!company) continue;
    picked.push(company);
    if (picked.length >= book.morningCount) break;
  }
  return picked;
}

export function withTimingCache(company: Company, today = edmontonToday()): Company {
  if (!Array.isArray(company.signals)) return company;
  const timing = timingFromSignals({
    signals: company.signals,
    lastTouch: company.lastTouch,
    today,
  }).timing;
  return { ...company, timingScore: timing };
}

export function upsertCompany(book: LeadsBook, company: Company, today = edmontonToday()): LeadsBook {
  const next = withTimingCache(company, today);
  const exists = book.companies.some((row) => row.id === next.id);
  return {
    ...book,
    companies: exists ? book.companies.map((row) => (row.id === next.id ? next : row)) : [next, ...book.companies],
  };
}
