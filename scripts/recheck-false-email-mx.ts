/**
 * One-off recheck of cards stored with emailMx false.
 *
 * Dry run (default). Reads the lead book and writes nothing.
 * Looks up at most 64 cards that have an email. Blank emails are skipped.
 *   npm run leads:recheck-email-mx
 *   node --experimental-strip-types scripts/recheck-false-email-mx.ts
 *   npm run leads:recheck-email-mx -- --limit 10
 *
 * The JSON report includes processed, remaining, skipped, applied, and skippedChanged
 * counts, plus id and domain lists for confirmed false negatives, possibles, and true negatives.
 * --limit must be an integer from 0 through 64. Any other value exits 1. Omitting it uses 64.
 *
 * Write. Sets emailMx true only where a mail server was found, and only when
 * the current card still has that same email and emailMx false. Does not clear emails:
 *   npm run leads:recheck-email-mx -- --write
 *   npm run leads:recheck-email-mx -- --write --limit 10
 *   node --experimental-strip-types scripts/recheck-false-email-mx.ts --write
 *
 * The Upstash variables must already be in the environment, the same names the app uses.
 * Do not paste a token into the command. Read a dry run before --write.
 * Deploy, the build, and the Hunter cron do not run this.
 *
 * Staff can also call GET /api/hunter/staff/email-mx-recheck while logged in.
 * That is a dry run. Add ?limit=10 to look up fewer cards.
 * POST the same path with JSON { "mode": "write" } to write.
 * A staff session is required. Nothing calls that route on its own.
 */

import { RecheckLimitError, recheckCliLimit, recheckCliMode, runFalseEmailMxRecheck } from "../src/lib/email-mx-recheck.ts";

const argv = process.argv.slice(2);
const mode = recheckCliMode(argv);
if (mode === "conflict") {
  console.error("Pass --dry-run or --write, not both. With neither, this is a dry run.");
  process.exit(1);
}

let limit: number;
try {
  limit = recheckCliLimit(argv);
} catch (error) {
  console.error(error instanceof RecheckLimitError ? error.message : "Invalid limit");
  process.exit(1);
}

const result = await runFalseEmailMxRecheck({ mode, limit });
console.log(JSON.stringify(result, null, 2));
