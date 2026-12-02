# Recover Hunter cards missing from the book

Hunter can mark a company worked, and remember its Apollo id, before the lead book actually keeps the card. If that card is missing, Hunter will not pick the company again. This command puts those rows back on the queue. It does not empty `seenIds`. It does not create cards. The next Hunter run files them.

It does not run on deploy, on build, or on the Hunter cron. Run it by hand.

Use a checkout where the app's Upstash variables are already in the environment. Do not paste a token into the command. Do not print those variables.

## Dry run

Writes nothing. Prints the count and every company it would put back (`orgId`, `domain`, `name`, `queue`, and whether that id is in `seenIds`). Companies that were deleted on purpose are listed under `skippedDeleted` and are not touched.

```bash
npm run leads:recover-lost
```

Same thing:

```bash
node --experimental-strip-types scripts/recover-lost-hunter-cards.ts
```

Read `count` and `rows` before you run the real command.

## Real run

Writes one key, `unearth:hunter:campaign:v1`. For each row in the dry-run list it sets status back to `queued` and removes that org id from `seenIds`. The lead book is not written. No email is sent. Hunter settings and the schedule stay as they are.

```bash
npm run leads:recover-lost -- --commit
```

Same thing:

```bash
node --experimental-strip-types scripts/recover-lost-hunter-cards.ts --commit
```

Run the dry run again after the real run. `count` should be 0. The next Hunter run, on its normal schedule, is what files the cards.
