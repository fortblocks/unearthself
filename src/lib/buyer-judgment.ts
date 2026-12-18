/**
 * Buyer fit is a judgement, not a title list.
 * Hunter asks the same Grok model it already uses whether this contact
 * would buy a hotel spa team retreat in Drumheller. The model sees the
 * company and the role. It does not see a checklist of job titles.
 */

import { statedCountry } from "../data/hunter-profile.ts";
import { edmontonToday } from "./lead-score.ts";
import { HUNTER_SEARCH_MODEL, type XaiUsage } from "./xai-search.ts";

export const BUYER_JUDGMENT_MODEL = HUNTER_SEARCH_MODEL;

export const BUYER_JUDGMENT_SYSTEM = [
  "You decide whether this contact is a plausible buyer of a corporate retreat for their team.",
  "The retreat is a hotel spa team retreat in Drumheller, Alberta.",
  "The question is whether a booking is plausible, not whether a purchase is already proven.",
  "Reason from the company and from the person's role.",
  "Use the company's size, industry, location, keywords, how the team is set up, and any signals or page text you are given.",
  "There is no fixed list of job titles. A title is one clue, not a rule.",
  "The Country line is the company's real country. The fit reason must name that country. Do not describe a United States company as Canadian. Do not describe a Canadian company as American. If Country is not stated, say the country was not stated. Do not guess Canada.",
  "Alberta is the strongest fit when the company is in Alberta. A company of about 30 to 1,000 people with a people, HR, office, founder, or operations lead is a plausible buyer.",
  "A large company, including a company of several thousand people or a global enterprise, is still a plausible buyer when the contact leads a team that could book the retreat: people, HR, learning and development, culture, events, office, or workplace.",
  "Do not say no only because the company is large, or only because headcount was not stated.",
  "A staffing firm, a recruiter, a job board, an outsourcing shop, or a business process outsourcer is not a buyer.",
  "An information technology or software company is not excluded for its industry.",
  "A missing homepage is not, by itself, a reason for confidence low when place, industry, or headcount is stated.",
  "When headcount is not stated, a company in the country on the Country line can still be a plausible buyer at medium confidence if it is not one of those excluded company types.",
  "A company in the United States can still be a plausible buyer when the contact leads people, HR, learning, culture, events, office, or workplace.",
  "Use confidence low when the company type or the role is a poor fit. Low confidence is not a yes.",
  "Set buyer to true when the contact is a plausible buyer and your confidence is medium or high.",
  "The reason must not include a person's name, an email address, or a phone number.",
  "Do not invent facts that were not given.",
  'Return JSON only: {"buyer": true or false, "confidence": "low" or "medium" or "high", "reason": "one or two sentences", "fit": {"band": "strong" or "maybe" or "weak", "reason": "one line"}}.',
  "Rate how well the company fits the Drumheller team-retreat customer against the profile signals you are given.",
].join(" ");

export type BuyerConfidence = "low" | "medium" | "high";

export type BuyerJudgment = {
  buyer: boolean;
  confidence: BuyerConfidence;
  reason: string;
  model: string;
};

export type FitBand = "strong" | "maybe" | "weak";

/** Shadow rating. It does not decide filing, the desk, or Coco's qualifying order. */
export type FitRating = {
  band: FitBand;
  reason: string;
  ratedOn: string;
  model: string;
};

export type BuyerJudgmentInput = {
  org: string;
  domain: string;
  place: string;
  city: string;
  /** Canada, United States, or the Apollo country. Blank when the card has none. */
  country?: string;
  apolloCountry?: string;
  state?: string;
  apolloState?: string;
  industry: string;
  /** Apollo headcount when the company row includes one. Blank stays unstated. */
  headcount?: string;
  /** Employee range, such as 1-49. The stored size band is this value. */
  sizeBand: string;
  /** Apollo keyword tags, or the search tags when the row has none. */
  keywords?: string;
  signals: string;
  role: string;
  /** Short excerpt already fetched. Blank when the homepage was not read. */
  pageText?: string;
};

export type BuyerJudgmentResult =
  | { ok: true; judgment: BuyerJudgment; fit?: FitRating | null; usage: XaiUsage }
  | { ok: false; usage: XaiUsage };

function stated(value: string | undefined) {
  const text = (value ?? "").trim();
  return text || "not stated";
}

export function buyerJudgmentPrompt(input: BuyerJudgmentInput) {
  return [
    `Company: ${stated(input.org)}`,
    `Domain: ${stated(input.domain)}`,
    `Place: ${stated(input.place)}`,
    `City: ${stated(input.city)}`,
    `Country: ${stated(input.country)}`,
    "Name the Country line in the fit reason. Do not call the company Canadian unless Country is Canada.",
    `Industry: ${stated(input.industry)}`,
    `Headcount: ${stated(input.headcount)}`,
    `Employee range: ${stated(input.sizeBand)}`,
    "When a headcount is stated, a founder or owner can be a yes only up to 200 staff. From 201 to 500, only a people or operations chief. Above 500, a founder or chief executive is not a yes; a people, learning, or events lead of one team can be. Prefer that lead when a founder is also present.",
    `Keywords: ${stated(input.keywords)}`,
    `Signals: ${(input.signals ?? "").trim() || "none"}`,
    `Role: ${stated(input.role)}`,
    `Page text: ${stated(input.pageText)}`,
    "",
    "Is this contact a plausible buyer of a corporate retreat for their team in Drumheller, Alberta?",
    "Judge whether a booking is plausible. Do not require proof that they have already bought a retreat.",
    "For a large company, a people, HR, learning, culture, events, office, or workplace lead can be a yes. Company size alone is not a no.",
    "Do not use a fixed title list.",
  ].join("\n");
}

/** People-search facts fill gaps. A stored Apollo or search-filter value is kept when the people row is thin. */
export function buyerCheckInput(input: {
  org: string;
  domain: string;
  place?: string;
  city: string;
  country?: string;
  apolloCountry?: string;
  state?: string;
  apolloState?: string;
  industry?: string;
  apolloIndustry?: string;
  headcount?: string;
  apolloHeadcount?: string;
  sizeBand?: string;
  keywords?: string[] | string;
  signals?: string;
  role: string;
  pageText?: string;
  people?: { industry?: string; headcount?: string; employeeRange?: string };
}): BuyerJudgmentInput {
  const peopleIndustry = input.people?.industry?.trim() ?? "";
  const storedIndustry = (input.apolloIndustry ?? "").trim() || ((input.industry ?? "").trim() && input.industry !== "other" ? input.industry!.trim() : "");
  const peopleHead = input.people?.headcount?.trim() ?? "";
  const storedHead = (input.apolloHeadcount ?? "").trim() || ((input.sizeBand ?? "").trim() && input.sizeBand !== "unknown" ? input.sizeBand!.trim() : "");
  const peopleRange = input.people?.employeeRange?.trim() ?? "";
  const keywords = Array.isArray(input.keywords) ? input.keywords.map((item) => item.trim()).filter(Boolean).join(", ") : (input.keywords ?? "").trim();
  return {
    org: input.org,
    domain: input.domain,
    place: input.place ?? "",
    city: input.city,
    country: statedCountry({
      place: input.place,
      city: input.city,
      country: input.country,
      apolloCountry: input.apolloCountry,
      state: input.state,
      apolloState: input.apolloState,
    }),
    industry: peopleIndustry || storedIndustry,
    headcount: peopleHead || storedHead,
    sizeBand: peopleRange || ((input.sizeBand ?? "").trim() && input.sizeBand !== "unknown" ? input.sizeBand!.trim() : "") || peopleHead || storedHead,
    keywords,
    signals: input.signals ?? "",
    role: input.role,
    pageText: input.pageText,
  };
}

/** Drop an email address or a phone number if the model put one in the reason. Keep two sentences. */
export function publicJudgmentReason(reason: string) {
  const cleaned = reason
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const sentences = cleaned.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
  return sentences.slice(0, 320);
}

export function parseBuyerJudgment(payload: unknown): BuyerJudgment | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.buyer !== "boolean") return null;
  const confidence = record.confidence;
  if (confidence !== "low" && confidence !== "medium" && confidence !== "high") return null;
  if (typeof record.reason !== "string") return null;
  const reason = publicJudgmentReason(record.reason);
  if (!reason) return null;
  return { buyer: record.buyer, confidence, reason, model: BUYER_JUDGMENT_MODEL };
}

/** A missing or malformed band is ignored. The buyer judgement still stands. */
export function parseFitRating(payload: unknown, ratedOn: string): FitRating | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ratedOn)) return null;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const fit = (payload as { fit?: unknown }).fit;
  if (!fit || typeof fit !== "object" || Array.isArray(fit)) return null;
  const band = (fit as { band?: unknown }).band;
  if (band !== "strong" && band !== "maybe" && band !== "weak") return null;
  const raw = (fit as { reason?: unknown }).reason;
  if (typeof raw !== "string") return null;
  const reason = publicJudgmentReason(raw);
  if (!reason) return null;
  return { band, reason, ratedOn, model: BUYER_JUDGMENT_MODEL };
}

/** A clear buyer is a yes the model is not unsure about. Low confidence is not filed. */
export function isClearBuyer(judgment: { buyer: boolean; confidence: string }) {
  return judgment.buyer === true && (judgment.confidence === "medium" || judgment.confidence === "high");
}

export function isStoredJudgment(value: unknown): value is BuyerJudgment {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<BuyerJudgment>;
  return (
    typeof record.buyer === "boolean" &&
    (record.confidence === "low" || record.confidence === "medium" || record.confidence === "high") &&
    typeof record.reason === "string" &&
    record.reason.trim().length > 0
  );
}

