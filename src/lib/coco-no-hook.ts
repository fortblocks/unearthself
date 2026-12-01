/**
 * Chris's approved no-hook letter.
 * {company} is the card org. {company_reason} is a plain industry phrase with its article.
 * {first_name} is the sourced given name. A card without one is greeted with Hello.
 * The fallback body is used when no clean company-level phrase can be formed.
 */

export const NO_HOOK_TEMPLATE = `Hi {first_name},

I'm Christopher, one of the founders of Unearth Self, and we run team retreats in the Canadian Badlands near Drumheller, Alberta.

I'm writing to you because {company} is {company_reason}.

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. It makes for good team building, and for knowing yourself a little better. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

Christopher
Founding Partner`;

/** Same letter, with paragraph 2 replaced, when {company_reason} cannot be formed. */
export const NO_HOOK_FALLBACK = `Hi {first_name},

I'm Christopher, one of the founders of Unearth Self, and we run team retreats in the Canadian Badlands near Drumheller, Alberta.

I'm writing to you and the {company} team.

Your team would be out in the coulees, among the hoodoos, instead of sitting in a meeting room. It's a much easier place to have a proper conversation.

The days follow PACE, a retreat concept we built around Play, Adaptability, Connection and Experience. They're skills that matter at work and in life, and ones we all forget now and then. It makes for good team building, and for knowing yourself a little better. The evenings end at Basecamp, our retreat centre in downtown Drumheller.

We're taking bookings for 2027 now. If you're curious, reply and I'll tell you more.

Christopher
Founding Partner`;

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
