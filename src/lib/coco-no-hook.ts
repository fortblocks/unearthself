/**
 * Chris's approved no-hook letter.
 * {company} is the card org. {first_name} is the sourced given name.
 * A card without one is greeted with Hello.
 * Paragraph 2 does not use a company reason. The fallback is this same letter.
 * The subject is for this letter only. Hooked letters keep cocoLetterSubject.
 */

export const NO_HOOK_SUBJECT = "A team retreat in the Canadian Badlands";

/** The one sentence that may say "I came across". The company name is the only slot. */
export const NO_HOOK_CAME_ACROSS_LINE =
  "I came across {company} while looking for teams who might like a few days away from the office.";

/** The opener this letter used before the town-first sentence. The template check does not accept it. */
export const RETIRED_NO_HOOK_OPENER =
  "I'm Christopher, one of the founders of Unearth Self. We run team retreats in the Canadian Badlands, near Drumheller, Alberta.";

/** Stored on draftRejected when a no-hook letter still uses the retired opener. */
export const OLD_OPENER_CHECK = "old-opener";

/** The sentence the card shows for that check. */
export const OLD_OPENER_REASON = "Old opener: re-draft needed";

export function noHookBodyHasRetiredOpener(body: string) {
  return body.includes(RETIRED_NO_HOOK_OPENER);
}

/** The letter close. The footer carries the full name, the title, the phone, and the site. */
export const LETTER_SIGN_OFF = "Kind regards,\nChris";

export const NO_HOOK_TEMPLATE = `Hi {first_name},

I'm Chris, one of the founders of Unearth Self. We run team retreats in Drumheller, Alberta, in the Canadian Badlands.

${NO_HOOK_CAME_ACROSS_LINE}

Instead of another meeting room, your team would spend its days out in the coulees, among the hoodoos. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

${LETTER_SIGN_OFF}`;

/** Same letter. A missing company reason does not change paragraph 2. */
export const NO_HOOK_FALLBACK = NO_HOOK_TEMPLATE;

const CAME_ACROSS = /\bI came across\b/gi;
const ALLOWED_CAME_ACROSS =
  /^I came across \S(?:.*\S)? while looking for teams who might like a few days away from the office\.$/;

/**
 * True when "I came across" appears outside this template's one line.
 * A hooked subject fails. Any other wording of the phrase fails.
 * The shared banned list is not involved.
 */
export function cameAcrossOutsideNoHookTemplate(subject: string, body: string) {
  const text = `${subject}\n${body}`;
  if (!/\bI came across\b/i.test(text)) return false;
  if (subject.trim() !== NO_HOOK_SUBJECT) return true;
  if (/\bI came across\b/i.test(subject)) return true;
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\bI came across\b/i.test(line));
  if (lines.length !== 1) return true;
  const line = lines[0] ?? "";
  const hits = line.match(CAME_ACROSS);
  if (!hits || hits.length !== 1) return true;
  return !ALLOWED_CAME_ACROSS.test(line);
}

const UNSET = Symbol("no-hook-slot-unset");

let templateOverride: string | null | typeof UNSET = UNSET;
let fallbackOverride: string | null | typeof UNSET = UNSET;

/** Tests only. Null reads NO_HOOK_TEMPLATE and NO_HOOK_FALLBACK. */
export function setNoHookSlotForTests(slot: { template: string | null; fallback: string | null } | null) {
  if (!slot) {
    templateOverride = UNSET;
    fallbackOverride = UNSET;
    return;
  }
  templateOverride = slot.template;
  fallbackOverride = slot.fallback;
}

function filled(value: string | null | typeof UNSET, shipped: string | null) {
  const raw = value === UNSET ? shipped : value;
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  return text ? text : null;
}

export function noHookTemplate() {
  return filled(templateOverride, NO_HOOK_TEMPLATE);
}

export function noHookFallback() {
  return filled(fallbackOverride, NO_HOOK_FALLBACK);
}

/** True only when the template itself is set. A fallback alone does not open the path. */
export function noHookSlotFilled() {
  return noHookTemplate() !== null;
}
