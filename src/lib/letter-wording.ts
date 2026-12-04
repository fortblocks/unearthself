/**
 * Current letter wording. A stored draft may still say "I'm Christopher" or
 * close with the retired sign-off. Send and the no-hook match use these
 * swaps. The editor and every save store the text as written.
 */

import { LETTER_SIGN_OFF } from "./coco-no-hook.ts";

const FOUNDER_CLOSE = /(?:Kind regards,[ \t\u00a0]*\n)?Christopher[ \t\u00a0]*\nFounding Partner[ \t\u00a0]*(?:[ \t\u00a0]*\n)*$/;
/** #111 letters end with this name. A trailing "---" separator from that template is part of the same close. */
const CHRISTOPHER_CLOSE = /Kind regards,[ \t\u00a0]*\nChristopher[ \t\u00a0]*(?:[ \t\u00a0]*\n[ \t\u00a0]*\n[ \t\u00a0]*---[ \t\u00a0]*)?(?:[ \t\u00a0]*\n)*$/;

const STORED_INTRO =
  /I(?:\u2019m|'m| am)[ \u00a0]+Christopher,[ \u00a0]+one[ \u00a0]+of[ \u00a0]+the[ \u00a0]+founders[ \u00a0]+of[ \u00a0]+Unearth[ \u00a0]+Self/g;
const CURRENT_INTRO = "I'm Chris, one of the founders of Unearth Self";

/** The current close, or the body when it already uses that close. */
export function normalizeSignOff(body: string) {
  if (body.endsWith(LETTER_SIGN_OFF) || /Kind regards,[ \t\u00a0]*\nChris[ \t\u00a0]*$/.test(body)) return body;
  if (FOUNDER_CLOSE.test(body)) return body.replace(FOUNDER_CLOSE, LETTER_SIGN_OFF);
  if (CHRISTOPHER_CLOSE.test(body)) return body.replace(CHRISTOPHER_CLOSE, LETTER_SIGN_OFF);
  return body;
}

/** Only the exact stored opener. "Christopher Mair" elsewhere stays. */
export function normalizeIntro(body: string) {
  return body.replace(STORED_INTRO, CURRENT_INTRO);
}
