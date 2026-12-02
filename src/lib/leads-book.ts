/**
 * Lead book in Upstash Redis.
 * Env names match the unearth-actions store already used by this project:
 * UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN, or KV_REST_API_URL + KV_REST_API_TOKEN.
 * Secrets stay in the environment. Nothing here is a credential.
 */

import { edmontonToday, type Company } from "./lead-score.ts";
import {
  DRAFT_REVISION,
  LEADS_KEY,
  clampMorningCount,
  emptyBook,
  liveCompanies,
  parseBook,
  seedBook,
  withTimingCache,
  type LeadsBook,
} from "./leads-desk.ts";

export {
  DESK_STORAGE_KEY,
  DRAFT_REVISION,
  LEADS_KEY,
  MORNING_DEFAULT,
  MORNING_MAX,
  MORNING_MIN,
  clampMorningCount,
  emptyBook,
  liveCompanies,
  morningCompanies,
  parseBook,
  readLocalCompanies,
  seedBook,
  upsertCompany,
  withTimingCache,
  type LeadsBook,
  type MorningBatch,
} from "./leads-desk.ts";


export type LeadsRedis = {
  get: <T>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, opts?: { nx?: true; ex?: number }) => Promise<string | null>;
  del?: (key: string) => Promise<unknown>;
  incr: (key: string) => Promise<number>;
  decr: (key: string) => Promise<number>;
  incrby: (key: string, amount: number) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<unknown>;
  eval: (script: string, keys: string[], args: string[]) => Promise<unknown>;
  hset?: (key: string, field: string | Record<string, string>, value?: string) => Promise<unknown>;
  hget?: (key: string, field: string) => Promise<unknown>;
  hgetall?: (key: string) => Promise<Record<string, unknown> | null>;
  lpush: (key: string, value: unknown) => Promise<unknown>;
  ltrim: (key: string, start: number, stop: number) => Promise<unknown>;
  lrange: (key: string, start: number, stop: number) => Promise<unknown[]>;
  /** Append-only send log. Callers pass one string. */
  rpush?: (key: string, value: string) => Promise<unknown>;
};

let testRedis: LeadsRedis | null = null;

/** Tests pass a fake client. Production never sets this. */
export function useRedisClientForTests(client: LeadsRedis | null) {
  testRedis = client;
}

export async function getRedisClient(): Promise<LeadsRedis | null> {
  if (testRedis) return testRedis;
  const hasKv = process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN;
  const hasUpstash = process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!hasKv && !hasUpstash) return null;
  try {
    const { Redis } = await import("@upstash/redis");
    return Redis.fromEnv() as unknown as LeadsRedis;
  } catch (error) {
    console.error("[leads] Redis client failed:", error);
    return null;
  }
}

export async function loadBook(): Promise<{ book: LeadsBook; storage: "redis" | "browser" }> {
  const redis = await getRedisClient();
  if (!redis) return { book: seedBook(), storage: "browser" };
  const raw = await redis.get<unknown>(LEADS_KEY);
  if (!raw) return { book: emptyBook(), storage: "redis" };
  return { book: parseBook(raw), storage: "redis" };
}

let outreachHealLogged = false;

/** Lift marks from the outreach hash. A failed read must not stop the save. */
async function withOutreachMarks(redis: LeadsRedis, companies: Company[]): Promise<Company[]> {
  try {
    if (!redis.hgetall) return companies;
    const { applyOutreachMarks, readOutreachMap } = await import("./hunter-outreach.ts");
    const records = await readOutreachMap(redis);
    return applyOutreachMarks(companies, records);
  } catch {
    if (!outreachHealLogged) {
      outreachHealLogged = true;
      console.error("[leads] outreach marks were not applied on this save");
    }
    return companies;
  }
}

export async function saveBook(book: LeadsBook): Promise<void> {
  const redis = await getRedisClient();
  if (!redis) throw new Error("Redis is not configured");
  const today = edmontonToday();
  const companies = await withOutreachMarks(redis, liveCompanies(book.companies));
  const kept = new Set(companies.map((company) => company.id));
  const next: LeadsBook = {
    companies: companies.map((company) => withTimingCache(company, today)),
    morningCount: clampMorningCount(book.morningCount),
    morning: book.morning
      ? { ...book.morning, ids: book.morning.ids.filter((id) => kept.has(id)) }
      : null,
    draftRevision: book.draftRevision === DRAFT_REVISION ? DRAFT_REVISION : 0,
  };
  await redis.set(LEADS_KEY, next);
}
