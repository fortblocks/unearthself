/**
 * The no-hook slot. Both fields stay null until a follow-up sets the approved wording.
 * While the template is null or blank, no-hook cards stay on the Needs research path.
 */

export const NO_HOOK_TEMPLATE: string | null = null;

/** Inserted for {company_reason} when the card has no usable company-level phrase. */
export const NO_HOOK_FALLBACK: string | null = null;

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
