/**
 * Exact match for the shipped no-hook letter.
 * {company} and {first_name} must each pass the slot rule. A failing value is not pre-cleared.
 * {company_reason} is filled only when the active template still has it.
 * The comparison normalises a stored close and the opening phrase.
 * "Kind regards,\nChristopher", including a trailing "---", and "Christopher\nFounding Partner" match the current close.
 * "I'm Christopher, one of the founders of Unearth Self" matches the current intro.
 * They are not template drift.
 * It does not cut other suffixes, collapse blank lines inside the letter, or trim a trailing space.
 * The filled template matches on its own. The same text plus a footer does not match.
 * Any other suffix is left in place, so it does not match.
 */

import { isCodeLikeFact, noHookCompanyReason, noHookCompanyText, noHookGreetingName } from "./coco-letter.ts";
import {
  NO_HOOK_SUBJECT,
  OLD_OPENER_CHECK,
  noHookBodyHasRetiredOpener,
  noHookTemplate,
} from "./coco-no-hook.ts";
import type { Company } from "./lead-score.ts";
import { normalizeIntro, normalizeSignOff } from "./letter-wording.ts";

/** The send refusal and the desk sentence. */
export const NO_HOOK_TEMPLATE_DRIFT = "no-hook template drift";

/** Stored on draftRejected. Short enough for the existing check code. */
export const NO_HOOK_DRIFT_CHECK = "no-hook-template-drift";

/** The old opener gets its own check. Every other mismatch stays template drift. */
export function noHookDriftCheck(body: string) {
  return noHookBodyHasRetiredOpener(body) ? OLD_OPENER_CHECK : NO_HOOK_DRIFT_CHECK;
}

const GREETING_SLOT = "Hi {first_name},";

/**
 * A no-hook letter may skip the Humanizer only when both raw slot values pass.
 * Any other value stays unchecked and is judged by the Humanizer, or refused.
 */
export function noHookSlotsAllowPreClear(company: Company) {
  if (!noHookCompanyText(company.org) || isCodeLikeFact(company.org)) return false;
  return noHookGreetingName(company.buyerName ?? "") !== null;
}

export function filledNoHookTemplate(company: Company): { subject: string; body: string } | null {
  const template = noHookTemplate();
  if (!template) return null;
  const companyName = company.org;
  if (!noHookCompanyText(companyName) || isCodeLikeFact(companyName)) return null;
  const name = noHookGreetingName(company.buyerName ?? "");
  if (name === null) return null;
  const greeting = name ? `Hi ${name},` : "Hello,";
  let body = template;
  if (body.startsWith(GREETING_SLOT)) body = greeting + body.slice(GREETING_SLOT.length);
  else if (body.includes("{first_name}")) {
    if (!name) return null;
    body = body.split("{first_name}").join(name);
  }
  if (body.includes("{company_reason}")) {
    const reason = noHookCompanyReason(company);
    if (!reason) return null;
    body = body.split("{company_reason}").join(reason);
  }
  if (body.includes("{company}")) body = body.split("{company}").join(companyName);
  if (body.includes("{first_name}") || body.includes("{company}") || body.includes("{company_reason}")) return null;
  return { subject: NO_HOOK_SUBJECT, body };
}

/** True only when the subject and the letter body are the filled template, character for character. */
export function noHookTemplateMatches(
  company: Company,
  subject: string,
  body: string,
  link: string | null,
): boolean {
  const expected = filledNoHookTemplate(company);
  if (!expected) return false;
  if (subject !== expected.subject) return false;
  void link;
  return normalizeIntro(normalizeSignOff(body)) === expected.body;
}
