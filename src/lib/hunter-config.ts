/**
 * Named settings for Hunter. A value Chris has not set stays unset or uses the labelled default.
 * Nothing here is a price. Dollar amounts come from the model response, or they stay unknown.
 */

import { HUNTER_DAILY_CARD_TARGET } from "../data/hunter-profile.ts";
import { HUNTER_SEARCH_MODEL } from "./xai-search.ts";

/** Pinned model for Hunter web search. Minutes keep their own model id. */
export const HUNTER_MODEL_ID = HUNTER_SEARCH_MODEL;

export const HUNTER_PROMPT_VERSION = "2026-11-19.2";
export const HUNTER_SCORE_VERSION = "hunter-profile-v2";
export const HUNTER_METHOD_ID = "xai-web-search";
/** Public LinkedIn posts found by the same web search. Not a separate paid source. */
export const HUNTER_LINKEDIN_METHOD_ID = "public-linkedin-post";

/** 48 is a ceiling. Hunter does not pad the day up to this number. */
export const HUNTER_CARD_CEILING = HUNTER_DAILY_CARD_TARGET;

/**
 * Contact-ready cards in an Edmonton day. A row with no named person does not count.
 * The count is isContactReady: a real name, a title, an email, and an Enriched mark with a sourced fact.
 * 48 matches the contact-ready ceiling.
 * Env HUNTER_DAILY_FILED_CAP.
 */
export const HUNTER_DAILY_FILED_CAP_DEFAULT = 48;

/**
 * Do not start another pass once this much of the 300 second function limit is gone.
 * The whole-run deadline below is the hard stop. This one still skips a later pass.
 */
export const HUNTER_PASS_BUDGET_MS = 200_000;

/**
 * Time kept at the end of the 300 second function limit for the book save, the run log, and alarms.
 * Work (search, pages, MX, Apollo) stops when this reserve is all that is left.
 */
export const HUNTER_RUN_RESERVE_MS = 40_000;

/** Alarm posts use a short timeout so a hung receiver cannot use the rest of the run. */
export const HUNTER_ALARM_TIMEOUT_MS = 8_000;

/**
 * Stand-in US dollars for one model call whose response has no cost field.
 * This is not an xAI price and is never stored as an actual cost.
 * It is counted toward the monthly cap so one missing cost cannot leave the cap open.
 * The run log marks these dollars as estimated.
 */
export const HUNTER_ESTIMATED_CALL_DOLLARS = 0.25;

/** Skip-list in the prompt. Domains past this are still filtered after the search. */
export const HUNTER_PROMPT_DOMAIN_CHARS = 12_000;

/**
 * Working window in America/Edmonton, inclusive start, exclusive end.
 * 7 and 19 means 7:00am through 6:59pm. Env HUNTER_WORK_START_HOUR and HUNTER_WORK_END_HOUR.
 */
export const HUNTER_WORK_START_HOUR_DEFAULT = 7;
export const HUNTER_WORK_END_HOUR_DEFAULT = 19;

/**
 * Calls inside one always-on run.
 * 12 hours, every 30 minutes, is 24 runs. 3 calls a run is 72, plus one nightly search.
 * There is no daily call cap. A run still stops at the function limit, and the monthly dollar cap still stops both runs.
 * Env HUNTER_CALLS_PER_RUN.
 */
export const HUNTER_CALLS_PER_RUN_DEFAULT = 3;

/** Longer than the 300 second function limit, so a slow run cannot overlap the next one. */
export const HUNTER_LOCK_TTL_SECONDS = 360;
export const HUNTER_FUNCTION_MAX_SECONDS = 300;

/** Work stops here. The function limit minus the reserve kept for the save, the log, and alarms. */
export const HUNTER_RUN_DEADLINE_MS = HUNTER_FUNCTION_MAX_SECONDS * 1000 - HUNTER_RUN_RESERVE_MS;

/** Last moment for an alarm post, still inside the function limit. */
export const HUNTER_RUN_WALL_MS = HUNTER_FUNCTION_MAX_SECONDS * 1000 - 5_000;

/** Extra attempts after the first. 2 means 3 tries, then the run stops. Env HUNTER_MAX_RETRIES. */
export const HUNTER_MAX_RETRIES_DEFAULT = 2;

/** Do-not-contact cooldown. Env HUNTER_DNC_COOLDOWN_DAYS. */
export const HUNTER_DNC_COOLDOWN_DAYS_DEFAULT = 90;

/** Unreviewed cards become expired unreviewed after this many Edmonton days. Env HUNTER_REVIEW_DAYS. */
export const HUNTER_REVIEW_DAYS_DEFAULT = 5;

/**
 * Share of effort reserved for a trial method, once one exists.
 * Only the existing web search method exists, and it is on, so this share is unassigned.
 * Env HUNTER_TRIAL_SHARE, clamped to 0.20 through 0.30.
 */
export const HUNTER_TRIAL_SHARE_DEFAULT = 0.2;

/**
 * Hunter score floor. Profile is up to 50, access up to 25, timing up to 15, travel 1 to 10.
 * A card with no verified profile signal lands near travel plus a bare source, about 5.
 * 20 asks for real profile evidence (about two signals, or one signal plus a named contact)
 * so the ceiling is not filled with empty research cards.
 * Env HUNTER_QUALITY_FLOOR.
 */
export const HUNTER_QUALITY_FLOOR_DEFAULT = 20;

/** Rates stay "not enough data" until a method has this many reviewed cards. */
export const HUNTER_SAMPLE_FLOOR = 30;

/** During working hours, a missing run line older than this is a late heartbeat. */
export const HUNTER_HEARTBEAT_GAP_MS = 45 * 60 * 1000;

/** Overnight plus one missed slot. Outside working hours the heartbeat uses this gap. */
export const HUNTER_HEARTBEAT_OFF_HOURS_MS = 13 * 60 * 60 * 1000;

export const HUNTER_DNC_KEY = "unearth:hunter:dnc:v1";
export const HUNTER_LOCK_KEY = "unearth:hunter:lock:v1";
export const HUNTER_CALLS_KEY_PREFIX = "unearth:hunter:calls:v1:";
export const HUNTER_APOLLO_KEY_PREFIX = "unearth:hunter:apollo:v1:";
/** Older runs stored whole cents here. New runs add ticks in the key below. Both are read. */
export const HUNTER_SPEND_KEY_PREFIX = "unearth:hunter:spend-cents:v1:";
/** xAI cost ticks. 10^10 ticks is one US dollar. Sub-cent costs stay intact. */
export const HUNTER_SPEND_TICKS_PREFIX = "unearth:hunter:spend-ticks:v1:";
/** Ticks added only because a response had no cost field. Not actual spend. */
export const HUNTER_SPEND_ESTIMATE_PREFIX = "unearth:hunter:spend-estimate-ticks:v1:";
export const HUNTER_SPEND_UNKNOWN_PREFIX = "unearth:hunter:spend-unknown:v1:";
export const HUNTER_ALARM_KEY = "unearth:hunter:alarms:v1";
/** A run writes this when it starts and removes it when it finishes. A kill leaves it behind. */
export const HUNTER_RUN_OPEN_KEY = "unearth:hunter:run-open:v1";

/**
 * Human sends in one America/Edmonton day.
 * 48 matches the contact-ready card ceiling. A send reserves this with reserveCounter.
 */
export const HUMAN_SEND_DAILY_CAP = HUNTER_DAILY_CARD_TARGET;

/** Append-only send log. Writers use RPUSH. Nothing in the app trims or deletes this list. */
export const HUMAN_SEND_LOG_KEY = "unearth:hunter:send-log:v1";

/** Append-only QA script log. Writers use RPUSH. Nothing in the app trims or deletes this list. */
export const QA_LOG_KEY = "unearth:hunter:qa-log:v1";

/** When this key is set to anything other than an explicit off, human sends stop. */
export const HUMAN_SEND_HALT_KEY = "unearth:hunter:send-halt:v1";

/** Idempotency claim. One key per card and touch, taken with SET NX. */
export const HUMAN_SEND_CLAIM_PREFIX = "unearth:hunter:send-idem:v1:";

/** Daily send counter. The suffix is the America/Edmonton date. */
export const HUMAN_SEND_CAP_PREFIX = "unearth:hunter:send:v1:";

/** Alarm delivery order. Webhook URLs stay unset until deploy. */
export const HUNTER_ALARM_PRIMARY = "Rex";
export const HUNTER_ALARM_COPIES = ["Bo", "Derek"] as const;

/** Known xAI dollars in a calendar month. Apollo credits are not included. Env HUNTER_MONTHLY_DOLLAR_CAP. */
export const HUNTER_MONTHLY_DOLLAR_CAP_DEFAULT = 60;

/**
 * Apollo email reveals in one Edmonton day, after the buyer judge.
 * Env HUNTER_DAILY_REVEAL_CAP. Through 19 Dec 2026 the steady cap is the lower of this and 80.
 * From 20 Dec this is not the default. It applies only when the env is set, and then only as a lower cap.
 * APOLLO_DAILY_CREDIT_CAP, when set, can only lower the cap. Neither env can raise it.
 */
export const HUNTER_DAILY_REVEAL_CAP_DEFAULT = 80;

/** Highest reveal cap the cycle-end pace may use, through 19 Dec 2026. Env HUNTER_REVEAL_CAP_CEILING. */
export const HUNTER_REVEAL_CAP_CEILING_DEFAULT = 190;

/**
 * Highest reveal cap on a weekday after the push. Env HUNTER_WEEKDAY_CAP_CEILING.
 * The weekday formula is min(this, floor(credits left / weekdays left)).
 */
export const HUNTER_WEEKDAY_CAP_CEILING_DEFAULT = 125;

/** Held cards fed to Archer in one Edmonton night. Env HUNTER_FEED_NIGHTLY. */
export const HUNTER_FEED_NIGHTLY_DEFAULT = 48;

/** Held cards one Archer run may take. Two runs share the nightly total. Env HUNTER_FEED_PER_RUN. */
export const HUNTER_FEED_PER_RUN_DEFAULT = 24;

/** A reveal older than this is checked again before a card can be fed. Env HUNTER_REVEAL_STALE_DAYS. */
export const HUNTER_REVEAL_STALE_DAYS_DEFAULT = 90;

/** Apollo billing cycle resets on this day of the month. Env HUNTER_CYCLE_RESET_DAY. */
export const HUNTER_CYCLE_RESET_DAY_DEFAULT = 19;

/** Credits in one cycle. Env HUNTER_CYCLE_ALLOWANCE. */
export const HUNTER_CYCLE_ALLOWANCE_DEFAULT = 2500;

/**
 * Last day of the push. On this date the steady cap still applies.
 * The weekday cap starts the next day. Env HUNTER_CYCLE_PUSH_END, YYYY-MM-DD.
 */
export const HUNTER_CYCLE_PUSH_END_DEFAULT = "2026-12-19";

/**
 * People taken from one Apollo people-search page in one pass.
 * 4 companies times 3 passes is 12 candidates a run. Many fail the buyer judge,
 * and a run can stop on the time budget after one pass, so 12 cannot fill an 80-reveal
 * day or the 190 ceiling. 40 lets one pass offer enough judged buyers for the remaining
 * daily cap. The reveal cap and the function time limit still stop the spend.
 * Env HUNTER_PEOPLE_PER_PASS.
 */
export const HUNTER_PEOPLE_PER_PASS_DEFAULT = 40;

/** Apollo employee buckets that cover 11 to 500. Size outside this band is weighted, not dropped. */
export const HUNTER_PEOPLE_EMPLOYEE_RANGES = ["11,20", "21,50", "51,100", "101,200", "201,500"] as const;

/** Ranking weights. Not a filter. Env is not used; the table is the config. */
export const HUNTER_SIZE_WEIGHTS = {
  "1-10": 0.4,
  "11-50": 1,
  "51-200": 1,
  "201-500": 0.7,
  "501+": 0.3,
  unknown: 0.25,
} as const;

export type HunterSizeWeightBand = keyof typeof HUNTER_SIZE_WEIGHTS;

/** Segment order when the brief-derivation key has no order. Purpose and outdoor boost the score. */
export const HUNTER_SEGMENT_ORDER = ["ab-drive", "tech", "growth", "distributed", "energy"] as const;
export const HUNTER_SEGMENT_BOOSTERS = ["purpose", "outdoor"] as const;
export const HUNTER_SEGMENT_BOOST_POINTS = 4;

/**
 * Keys a book reset is allowed to replace.
 * The do-not-contact list, the outreach hash (unearth:hunter:outreach:v1),
 * and the human send log (unearth:hunter:send-log:v1) are not among them.
 */
export const HUNTER_RESET_KEYS = ["unearth:leads:v1", "unearth:hunter:v1"] as const;

function intEnv(name: string, fallback: number, min: number, max: number) {
  const text = (process.env[name] ?? "").trim();
  if (!text) return fallback;
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function hunterWorkHours(rawStart?: string | null, rawEnd?: string | null) {
  const start = rawStart == null ? intEnv("HUNTER_WORK_START_HOUR", HUNTER_WORK_START_HOUR_DEFAULT, 0, 23) : bounded(rawStart, HUNTER_WORK_START_HOUR_DEFAULT, 0, 23);
  const end = rawEnd == null ? intEnv("HUNTER_WORK_END_HOUR", HUNTER_WORK_END_HOUR_DEFAULT, 1, 24) : bounded(rawEnd, HUNTER_WORK_END_HOUR_DEFAULT, 1, 24);
  if (start >= end) return { start: HUNTER_WORK_START_HOUR_DEFAULT, end: HUNTER_WORK_END_HOUR_DEFAULT };
  return { start, end };
}

function bounded(raw: string, fallback: number, min: number, max: number) {
  const text = raw.trim();
  if (!text) return fallback;
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function hunterCallsPerRun(raw?: string | null) {
  return raw == null ? intEnv("HUNTER_CALLS_PER_RUN", HUNTER_CALLS_PER_RUN_DEFAULT, 1, 8) : bounded(raw, HUNTER_CALLS_PER_RUN_DEFAULT, 1, 8);
}

export function hunterMaxRetries(raw?: string | null) {
  return raw == null ? intEnv("HUNTER_MAX_RETRIES", HUNTER_MAX_RETRIES_DEFAULT, 0, 3) : bounded(raw, HUNTER_MAX_RETRIES_DEFAULT, 0, 3);
}

export function hunterDncCooldownDays(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_DNC_COOLDOWN_DAYS", HUNTER_DNC_COOLDOWN_DAYS_DEFAULT, 1, 3650)
    : bounded(raw, HUNTER_DNC_COOLDOWN_DAYS_DEFAULT, 1, 3650);
}

export function hunterReviewDays(raw?: string | null) {
  return raw == null ? intEnv("HUNTER_REVIEW_DAYS", HUNTER_REVIEW_DAYS_DEFAULT, 1, 90) : bounded(raw, HUNTER_REVIEW_DAYS_DEFAULT, 1, 90);
}

export function hunterDailyFiledCap(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_DAILY_FILED_CAP", HUNTER_DAILY_FILED_CAP_DEFAULT, 1, 500)
    : bounded(raw, HUNTER_DAILY_FILED_CAP_DEFAULT, 1, 500);
}

export function hunterQualityFloor(raw?: string | null) {
  return raw == null ? intEnv("HUNTER_QUALITY_FLOOR", HUNTER_QUALITY_FLOOR_DEFAULT, 0, 100) : bounded(raw, HUNTER_QUALITY_FLOOR_DEFAULT, 0, 100);
}

/** Trial share stays inside 20% to 30%. An empty or bad value uses 20%. */
export function hunterTrialShare(raw?: string | null) {
  const text = (raw ?? process.env.HUNTER_TRIAL_SHARE ?? "").trim();
  if (!text) return HUNTER_TRIAL_SHARE_DEFAULT;
  const n = Number(text);
  if (!Number.isFinite(n)) return HUNTER_TRIAL_SHARE_DEFAULT;
  return Math.min(0.3, Math.max(0.2, n));
}

export function hunterDailyRevealCap(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_DAILY_REVEAL_CAP", HUNTER_DAILY_REVEAL_CAP_DEFAULT, 0, 500)
    : bounded(raw, HUNTER_DAILY_REVEAL_CAP_DEFAULT, 0, 500);
}

export function hunterRevealCapCeiling(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_REVEAL_CAP_CEILING", HUNTER_REVEAL_CAP_CEILING_DEFAULT, 1, 500)
    : bounded(raw, HUNTER_REVEAL_CAP_CEILING_DEFAULT, 1, 500);
}

export function hunterCycleResetDay(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_CYCLE_RESET_DAY", HUNTER_CYCLE_RESET_DAY_DEFAULT, 1, 28)
    : bounded(raw, HUNTER_CYCLE_RESET_DAY_DEFAULT, 1, 28);
}

export function hunterCycleAllowance(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_CYCLE_ALLOWANCE", HUNTER_CYCLE_ALLOWANCE_DEFAULT, 1, 100_000)
    : bounded(raw, HUNTER_CYCLE_ALLOWANCE_DEFAULT, 1, 100_000);
}

export function hunterCyclePushEnd(raw?: string | null) {
  const text = (raw ?? process.env.HUNTER_CYCLE_PUSH_END ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : HUNTER_CYCLE_PUSH_END_DEFAULT;
}

export function hunterPeoplePerPass(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_PEOPLE_PER_PASS", HUNTER_PEOPLE_PER_PASS_DEFAULT, 1, 500)
    : bounded(raw, HUNTER_PEOPLE_PER_PASS_DEFAULT, 1, 500);
}

export function hunterWeekdayCapCeiling(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_WEEKDAY_CAP_CEILING", HUNTER_WEEKDAY_CAP_CEILING_DEFAULT, 1, 500)
    : bounded(raw, HUNTER_WEEKDAY_CAP_CEILING_DEFAULT, 1, 500);
}

export function hunterFeedNightly(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_FEED_NIGHTLY", HUNTER_FEED_NIGHTLY_DEFAULT, 0, 500)
    : bounded(raw, HUNTER_FEED_NIGHTLY_DEFAULT, 0, 500);
}

export function hunterFeedPerRun(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_FEED_PER_RUN", HUNTER_FEED_PER_RUN_DEFAULT, 0, 500)
    : bounded(raw, HUNTER_FEED_PER_RUN_DEFAULT, 0, 500);
}

export function hunterRevealStaleDays(raw?: string | null) {
  return raw == null
    ? intEnv("HUNTER_REVEAL_STALE_DAYS", HUNTER_REVEAL_STALE_DAYS_DEFAULT, 1, 3650)
    : bounded(raw, HUNTER_REVEAL_STALE_DAYS_DEFAULT, 1, 3650);
}

/**
 * Caps that may only lower the post-push weekday cap.
 * An unset env is omitted. A set value is included even when it is higher than the formula,
 * and the formula keeps the minimum, so the env cannot raise the cap.
 */
export function explicitDailyRevealLowers(): number[] {
  const lowers: number[] = [];
  const hunter = (process.env.HUNTER_DAILY_REVEAL_CAP ?? "").trim();
  if (hunter) {
    const parsed = Number(hunter);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 500) lowers.push(parsed);
  }
  const apollo = (process.env.APOLLO_DAILY_CREDIT_CAP ?? "").trim();
  if (apollo) {
    const parsed = Number(apollo);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 100_000) lowers.push(parsed);
  }
  return lowers;
}

/** Unset is company search. company, off, false, or 0 stays on company search. Any other value uses people search. */
export function hunterPeopleSearchEnabled(raw?: string | null) {
  const text = (raw ?? process.env.HUNTER_PEOPLE_SEARCH ?? "").trim().toLowerCase();
  if (!text) return false;
  return text !== "0" && text !== "false" && text !== "off" && text !== "company";
}

/** US dollars. Chris set 60 on 19th November 2026. An env value replaces the default. */
export function hunterMonthlyDollarCap(raw?: string | null): number | null {
  const text = (raw ?? process.env.HUNTER_MONTHLY_DOLLAR_CAP ?? "").trim();
  if (!text) return HUNTER_MONTHLY_DOLLAR_CAP_DEFAULT;
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) return HUNTER_MONTHLY_DOLLAR_CAP_DEFAULT;
  return n;
}

/** Stops both runs. Unset means the kill switch is off. The paused flag is separate. */
export function hunterKilled(raw?: string | null) {
  const text = (raw ?? process.env.HUNTER_KILL_SWITCH ?? "").trim().toLowerCase();
  return text === "1" || text === "true" || text === "on";
}

export function runsPerWorkingDay(start = HUNTER_WORK_START_HOUR_DEFAULT, end = HUNTER_WORK_END_HOUR_DEFAULT) {
  const hours = Math.max(0, end - start);
  return hours * 2;
}

export function callsAvailablePerDay(callsPerRun = HUNTER_CALLS_PER_RUN_DEFAULT, start?: number, end?: number) {
  return runsPerWorkingDay(start, end) * callsPerRun;
}
