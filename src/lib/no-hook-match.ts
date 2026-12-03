/**
 * Exact match for the shipped no-hook letter.
 * {company} and {first_name} must each pass the slot rule. A failing value is not pre-cleared.
 * {company_reason} is filled only when the active template still has it.
 * The comparison removes only the exact footer ensureUnsubscribeLink appends.
 * It does not cut at the retired sender line, collapse blank lines, or trim.
 * The filled template matches on its own. The same text plus that exact footer matches.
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
import { unsubscribeBlock } from "./outreach-desk.ts";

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

/** The bytes ensureUnsubscribeLink appends after a letter. Nothing else is a footer. */
function exactUnsubscribeFooter(link: string) {
  return `\n\n${unsubscribeBlock(link)}`;
}

/**
 * Drops the footer only when the body ends with those exact bytes.
 * A missing or different footer is not removed. The remainder is not trimmed.
 */
function withoutExactUnsubscribeFooter(body: string, link: string | null) {
  if (!link) return body;
  const footer = exactUnsubscribeFooter(link);
  if (!body.endsWith(footer)) return body;
  return body.slice(0, -footer.length);
}

/** True only when the subject and the letter body are the filled v2 template, character for character. */
export function noHookTemplateMatches(
  company: Company,
  subject: string,
  body: string,
  link: string | null,
): boolean {
  const expected = filledNoHookTemplate(company);
  if (!expected) return false;
  if (subject !== expected.subject) return false;
  return withoutExactUnsubscribeFooter(body, link) === expected.body;
}
