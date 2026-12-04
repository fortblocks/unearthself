/**
 * One-off recheck of cards stored with emailMx false.
 *
 * Dry run (default). Reads the lead book and writes nothing:
 *   npm run leads:recheck-email-mx
 *   node --experimental-strip-types scripts/recheck-false-email-mx.ts
 *
 * Write. Sets emailMx true only where a mail server was found. Does not clear emails:
 *   npm run leads:recheck-email-mx -- --write
 *   node --experimental-strip-types scripts/recheck-false-email-mx.ts --write
 *
 * The Upstash variables must already be in the environment, the same names the app uses.
 * Do not paste a token into the command. Read a dry run before --write.
 * Deploy, the build, and the Hunter cron do not run this.
 *
 * Staff can also call GET /api/hunter/staff/email-mx-recheck while logged in.
 * That is a dry run. POST the same path with JSON { "mode": "write" } to write.
 * A staff session is required. Nothing calls that route on its own.
 */

import { recheckCliMode, runFalseEmailMxRecheck } from "../src/lib/email-mx-recheck.ts";

const mode = recheckCliMode(process.argv.slice(2));
if (mode === "conflict") {
  console.error("Pass --dry-run or --write, not both. With neither, this is a dry run.");
  process.exit(1);
}

const result = await runFalseEmailMxRecheck({ mode });
console.log(JSON.stringify(result, null, 2));
