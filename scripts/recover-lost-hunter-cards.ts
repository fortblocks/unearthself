/**
 * Requeue Hunter campaign rows that were marked worked but have no card in the book.
 *
 * Dry run (default, writes nothing):
 *   npm run leads:recover-lost
 *   node --experimental-strip-types scripts/recover-lost-hunter-cards.ts
 *
 * Real run (writes the campaign key only, after you have read the dry-run list):
 *   npm run leads:recover-lost -- --commit
 *   node --experimental-strip-types scripts/recover-lost-hunter-cards.ts --commit
 *
 * The Upstash variables must already be in the environment, the same names the app uses.
 * Do not paste a token into the command. This does not send mail and does not change the lead book.
 * Deploy, the build, and the Hunter cron do not run this.
 */

import { recoverLostCampaignCards } from "../src/lib/leads-recover.ts";

const commit = process.argv.includes("--commit");
const dryRun = process.argv.includes("--dry-run");
if (commit && dryRun) {
  console.error("Pass --dry-run or --commit, not both. With neither, this is a dry run.");
  process.exit(1);
}

const result = await recoverLostCampaignCards({ commit: commit && !dryRun });
console.log(JSON.stringify(result, null, 2));
