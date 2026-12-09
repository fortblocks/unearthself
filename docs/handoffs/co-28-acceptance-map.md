# CO-28 acceptance map

Conditions for this run: evidence on each new consent write, a 400 when that evidence is missing, a full consent copy with its SHA-256 and history pointer on every send, a test that the stored hash matches the stored copy, one copy per card Send All actually sends and none for a refused card, and the desk link labelled with the page name, underlined, with the desk focus ring and hidden new-tab text.

Legal's later note replaces the earlier evidence wording. The send snapshot copies whatever evidence exists. A missing evidence field is the explicit value `none`, never omitted and never left undefined. On the desk, a line whose snapshot evidence is `none` shows "Evidence not recorded". That label is visible only. Missing evidence never refuses or skips a send. There is no "evidence missing" send gate. The interim consent send hold is lifted. A legacy unstamped record is still refused by the existing consent check.

No consent or compliance register, and no consent decision log, exists under `docs/`. `docs/operating-system/17_OPEN_DECISIONS.md` is the product open-decisions list. It was not changed. The decision is recorded here instead: Chris Mair, 8 Dec 2026, 6:43 PM MT: "No, leave the evidence block out of CO-28" and "no, leave it out, we're gonna leave it out 'cause I just want to be able to send." Effect: missing consent evidence is recorded as `none` and labelled on the desk, and never refuses a send. Legal flagged this as LAWYER NEEDED, a warning, not a block.

The change-order file named for this work is not in this repository.

## Evidence per field, and a 400 on a new write without it

A stamp stores evidence only for the fields it wrote. A new Canadian Archer write that changes a field must supply `pageUrl` and `checkedOn`. `pageUrl` must equal the write's https email source, and `checkedOn` must equal `consent.checkedOn`. Missing evidence, partial evidence, and mismatched evidence return 400 and store nothing. Hunter still needs an Apollo id. Staff evidence is still taken only from an https email source the stamp already wrote. An existing record with no evidence still sends.

| What | Where |
| --- | --- |
| Evidence shape on the Canada record, the US record, and each history entry | `src/lib/lead-score.ts:74-84`, `src/lib/lead-score.ts:112-113`, `src/lib/lead-score.ts:150-151`, `src/lib/lead-score.ts:173-174` |
| Archer page and date checked before the write, including the 400 | `src/lib/archer-facts.ts:287-298` |
| The same check again under the book lock, and the route returns that message | `src/lib/lead-consent-write.ts:128-136`, `src/lib/archer-facts.ts:340-346` |
| Credit only the fields whose value changed. An unchanged US state keeps the writer and evidence | `src/lib/lead-consent.ts:560-612` |
| The page copied onto each changed field in `wrote`. An empty `wrote` stores nothing | `src/lib/lead-consent.ts:671-678` |
| Hunter writes no stamp when the person id or the US organization id is missing or unusable, and logs the card id | `src/lib/hunter-consent.ts:176-180`, `src/lib/hunter-consent.ts:259-266`, `src/lib/hunter-consent.ts:315-316` |
| A changed Apollo contact updates `apolloId` and `pulledOn`. A record for the other country is protected | `src/lib/hunter-consent.ts:238-256` |
| Staff evidence only for an https email source. A desk save drops any other client evidence | `src/lib/lead-consent.ts:685-692`, `src/lib/leads-book.ts:397` |
| A no-change staff write keeps the existing https source URL on the pending review | `src/lib/archer-facts.ts:314`, `src/lib/archer-facts.ts:421-428` |

Tests:

- `an Archer consent write without an https page is a 400` — `src/lib/archer-research.test.ts:1249`. Apollo email source, an http page, and a US state with no page are each 400 field `evidence`, and no consent is stored.
- `an Archer write with no evidence returns 400 and saves nothing` — `src/lib/archer-research.test.ts:1288`.
- `an Archer write with only part of the evidence returns 400` — `src/lib/archer-research.test.ts:1316`. A page without a date, and a date without a page, each store nothing.
- `an Archer write with matching evidence saves` — `src/lib/archer-research.test.ts:1346`. The page and the date are the https email source and `checkedOn`.
- `an Archer evidence page on a different site returns 400` — `src/lib/archer-research.test.ts:1376`.
- `an Archer evidence date that differs returns 400` — `src/lib/archer-research.test.ts:1405`.
- `a non-https email source with evidence returns 400` — `src/lib/archer-research.test.ts:1433`.
- `an Apollo email source with a page is not accepted as evidence` — `src/lib/archer-research.test.ts:1459`. A new Apollo email source with a page is 400 and stores nothing.
- `a Hunter email write without an Apollo person id is refused` — `src/lib/hunter-consent.test.ts:1063`. No consent stamp.
- `Archer can add the three Canadian fields when Hunter already stored the email source` — `src/lib/hunter-consent.test.ts:347`. Archer's page is on the fields Archer wrote. Hunter's Apollo id stays on the history entry for email source.

## Full consent copy, SHA-256, and history pointer on every send

`recordHumanOutreachSend` is the only production recorder for a send that left the mailbox. It stores the canonical JSON, the SHA-256 of that string, the history index, and the stamp's `recordedAt`. A refusal returns before this call, so it stores no copy.

| What | Where |
| --- | --- |
| Canonical JSON, SHA-256, and the pointer (`history.length`, or `-1` when there is no record). History is copied in full | `src/lib/lead-consent-evidence.ts:98-115` |
| Those four fields written onto the send event | `src/lib/hunter-outreach.ts:1383-1401` |

Test: `a send stores the consent copy, and a later edit does not change it` — `src/lib/outreach-send.test.ts:1955`.

- The stored copy equals the snapshot taken at send.
- Send current stores its own copy.
- A refused send stores no copy.
- A later consent edit leaves the stored copy, hash, index, and recordedAt unchanged.

## The stored hash matches the stored copy

Same test: `a send stores the consent copy, and a later edit does not change it`.

- `src/lib/outreach-send.test.ts:1994` compares `consentSendSnapshotHash` with `sha256` from `node:crypto` over the same string.
- The stored `consentCopyHash` must equal that hash of the stored `consentCopy`.

## Send All: one copy per card sent, none for a refused card

Test: `Send All stores one consent copy per card sent and none for a refused card` — `src/lib/desk-outreach.test.ts:583`.

- Two complete cards each have a `sent` event whose copy and hash match that card.
- The incomplete card is refused and has no `sent` or `followup_sent` event and no `consentCopy`.

## Desk link: page name, underline, focus ring, new-tab text

There is no Legal page list in this repo. The visible name is the hostname and path, with `www` and a trailing slash removed. The href stays the full https URL. The link is underlined, uses the desk focus ring, opens in a new tab, and includes visually hidden `(opens in new tab)` text.

| What | Where |
| --- | --- |
| Page name | `src/lib/lead-consent.ts:493-504` |
| Sentence `Checked <name> on <human date>` | `src/lib/lead-consent.ts:522-532` |
| Underline and focus ring | `src/lib/lead-card-view.ts:54-55` |
| An evidence href is rendered only when it is https | `src/lib/lead-card-view.ts:205-208`, `src/lib/lead-card-view.ts:252-277` |
| New tab and the screen-reader text | `src/lib/lead-card-view.ts:266-276` |

Test: `consent evidence names the page, underlines the link, and keeps the focus ring` — `src/lib/lead-card-view.test.ts:921`.

- Label `unearthself.xyz/privacy`, not the bare URL, and the date `4 Dec 2026`.
- Underline, `focus-visible:outline-2`, and `focus-visible:outline-ember`.
- `target="_blank"` and `(opens in new tab)` inside `sr-only`.
- Hunter's line stays the muted Apollo id and human date.

## Snapshot evidence is copied, or the explicit value `none`

A field that has evidence is copied onto the send. A field that does not is written `evidence: "none"`. The key is always present. It is never omitted and never left undefined. A send with missing evidence still goes out.

| What | Where |
| --- | --- |
| `none` or the copied evidence object, on every field and on the evidence map | `src/lib/lead-consent-evidence.ts:28-45` |

Test: `a send snapshot copies recorded evidence and writes none for each missing field` — `src/lib/outreach-send.test.ts:2153`.

- A send whose five legal fields all have evidence copies each one and still sends.
- A send with some evidence copies those fields and writes `none` for the others, including history fields that were not recorded.
- A send with no evidence writes `none` on every field and still sends. The stored JSON does not contain `undefined`.

## Desk label "Evidence not recorded"

Any desk line whose snapshot evidence is `none` shows the label. A line that has evidence does not. The label does not refuse a send.

| What | Where |
| --- | --- |
| The label | `src/lib/lead-consent.ts:397`, `src/lib/lead-consent.ts:512-515` |
| Rendered as its own muted line | `src/lib/lead-card-view.ts:295-306` |
| The consent check does not read evidence | `src/lib/lead-consent.ts:376-394`, `src/lib/outreach-send.ts:468-473` |

Test: `a desk line with no recorded evidence says Evidence not recorded and the send still goes through` — `src/lib/outreach-send.test.ts:2293`.

- The page link and the Apollo line do not include the label.
- The lines with no evidence do.
- That card still sends, and the reason is not an evidence refusal.

`a card with consent and no evidence still passes the consent check and the send` — `src/lib/outreach-send.test.ts:2109`. The consent gate is true and the send is recorded. Missing evidence is not a refusal.

`a stored consent record without evidence still reads` — `src/lib/hunter-consent.test.ts:1101`. The desk shows the label and `consentSendRefusal` is empty.

The label is on a filled line only. A `Missing:` line does not show it (`src/lib/lead-consent.ts:512-515`).

Test: `Evidence not recorded is shown on a filled line and not on a missing line` — `src/lib/hunter-consent.test.ts:1136`.

## Legacy unstamped records are still refused

The existing consent check still refuses a complete record that has no writer or no `recordedAt`. That check is unchanged.

| What | Where |
| --- | --- |
| The refusal | `src/lib/lead-consent.ts:376-386` |
| The send gate | `src/lib/outreach-send.ts:462-465` |

Test: `a legacy unstamped record is still refused on send` — `src/lib/outreach-send.test.ts:2350`. The reason is `CONSENT_LEGACY_UNSTAMPED` and nothing is sent.

## Read route

`src/lib/hunter-read.ts` is unchanged. The snapshot keys do not include `email` or `emailSource`.

Test: `GET /api/hunter/read keeps the 40-card snapshot when no page params are sent` — `src/lib/hunter-read.test.ts:840`. The card keys are the fixed list, and the body does not contain `email`, `emailSource`, or `ada@`.

## The card views leave consentCopy off the outreach summary

`view=card`, `view=qualifying`, `view=in-sequence`, `view=queued`, and `view=outreach` build the outreach summary in `summaryOf`. Each event keeps `consentCopyHash`, `consentHistoryIndex`, and `consentHistoryRecordedAt`. `consentCopy` is left off, so the email-source URL, Apollo ids, and history are not on the read response.

| What | Where |
| --- | --- |
| The copy is dropped, and the hash and pointer stay | `src/lib/hunter-outreach.ts:1685-1714` |
| The card, qualifying, in-sequence, and queued views use that summary | `src/lib/hunter-outreach.ts` `cocoCard` |
| The outreach view uses the same summary | `src/lib/hunter-outreach.ts` outreach branch of `handleCardRead` |

Test: `card views omit consentCopy and keep the hash and history pointer` — `src/lib/hunter-outreach.test.ts:1190`. All five views return the hash and both pointer fields, and the stored copy's URL and Apollo id are absent.

## An unchanged Apollo email source stays Hunter's

Archer is credited only for fields whose value changed. Re-sending email source `Apollo` does not put Archer's page on that field, and Hunter's Apollo id stays the field's evidence. Evidence is required and matched only for the fields that did change.

Test: `an Archer re-send of an unchanged Apollo emailSource keeps Hunter's Apollo evidence` — `src/lib/hunter-consent.test.ts:403`.

## A missing Apollo id is logged

When Hunter has no usable Apollo id, the filing still writes no stamp. A US filing with a blank organization id does the same. The log is `{ consent: "hunter-stamp-skipped", cardId, reason }` with `no-apollo-id`, `unusable-apollo-id`, or `no-org-id`. The id, the email, and the place are not in the log.

Tests: `a Hunter email write without an Apollo person id is refused` — `src/lib/hunter-consent.test.ts:1063`. `a US filing with a blank organization id logs the skip and stores no stamp` — `src/lib/hunter-consent.test.ts:1196`.

## Current tree

`#129`, `#130`, `#131`, and `#132` are on `main` at `748ca6888a9cc4cc2fe77975d2ee12693f61c03f`.

A changed `roleFit`, `checkedOn`, or `noUnsolicitedStatement` is credited and needs matching evidence. An unchanged US state keeps Hunter's writer and Apollo evidence and needs no page. A changed US state needs an https page and the date. A stamp whose `wrote` list is empty does not require or store a page. A desk save strips client evidence that is not an https email source. The in-lock evidence refusal returns the message and saves nothing. A changed Apollo contact updates the person id and the pull date. Hunter does not replace a consent record for the other country. `runHunterBatch` stores the Canadian stamp on the book and does not stamp the US card as Canada. `enrichUnderApolloCap` does the same in memory. A locked delete refusal keeps every refused card and says nothing was saved. A delete error that is not a consent-log refusal is rethrown. Evidence links render an href only for https. The send snapshot still copies the full history, because a cap would change the hash of a record that is already stored.
