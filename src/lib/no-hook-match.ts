/**
 * Exact match for the shipped no-hook letter.
 * {first_name} (or Hello,), {company}, and {company_reason} when the active template has it.
 * Any other difference is drift.
 * The unsubscribe footer the desk appends is not part of the template.
 */

import { noHookCompanyReason, usableFirstName } from "./coco-letter.ts";
import { NO_HOOK_SUBJECT, noHookTemplate } from "./coco-no-hook.ts";
import type { Company } from "./lead-score.ts";
import { letterWithoutUnsubscribe } from "./outreach-desk.ts";

/** The send refusal and the desk sentence. */
export const NO_HOOK_TEMPLATE_DRIFT = "no-hook template drift";

/** Stored on draftRejected. Short enough for the existing check code. */
export const NO_HOOK_DRIFT_CHECK = "no-hook-template-drift";

const GREETING_SLOT = "Hi {first_name},";

export function filledNoHookTemplate(company: Company): { subject: string; body: string } | null {
  const template = noHookTemplate();
  if (!template) return null;
  const companyName = company.org.trim();
  if (!companyName) return null;
  const name = usableFirstName(company.buyerName ?? "");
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
  return letterWithoutUnsubscribe(body, link) === expected.body;
}
