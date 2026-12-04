/**
 * Dry run. Reads the lead book and prints consent migration counts.
 * It never writes. There is no write mode.
 *
 *   node --experimental-strip-types scripts/consent-migration-dry-run.ts
 *
 * The Upstash variables must already be in the environment. Do not paste a token into the command.
 * Deploy, the build, and the Hunter cron do not run this.
 */

import { scanConsentMigration } from "../src/lib/consent-conflict.ts";
import { loadBook } from "../src/lib/leads-book.ts";

const loaded = await loadBook();
if (loaded.storage !== "redis") {
  console.error(JSON.stringify({ error: "Redis is not configured", write: false }));
  process.exit(1);
}
console.log(JSON.stringify(scanConsentMigration(loaded.book.companies)));
