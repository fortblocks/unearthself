# CO-28 acceptance map

Conditions for this run: evidence on each new consent write, a 400 when that evidence is missing, a full consent copy with its SHA-256 and history pointer on every send, a test that the stored hash matches the stored copy, one copy per card Send All actually sends and none for a refused card, and the desk link labelled with the page name, underlined, with the desk focus ring and hidden new-tab text.

Legal's later note replaces the earlier evidence wording. The send snapshot copies whatever evidence exists. A missing evidence field is the explicit value `none`, never omitted and never left undefined. On the desk, a line whose snapshot evidence is `none` shows "Evidence not recorded". That label is visible only. Missing evidence never refuses or skips a send. There is no "evidence missing" send gate. The existing consent hold still refuses, as before. A legacy unstamped record is still refused by the existing consent check.

No consent or compliance register, and no consent decision log, exists under `docs/`. `docs/operating-system/17_OPEN_DECISIONS.md` is the product open-decisions list. It was not changed. The decision is recorded here instead: Chris Mair, 8 Dec 2026, 6:43 PM MT: "No, leave the evidence block out of CO-28" and "no, leave it out, we're gonna leave it out 'cause I just want to be able to send." Effect: missing consent evidence is recorded as `none` and labelled on the desk, and never refuses a send. Legal flagged this as LAWYER NEEDED, a warning, not a block.

The change-order file named for this work is not in this repository.

## Evidence per field, and a 400 on a new write without it

A stamp stores evidence only for the fields it wrote. Archer needs an https page and a check date. Hunter needs an Apollo id. Staff evidence is taken only from an https email source the stamp already wrote. An Archer write with no fitting page returns 400 field `evidence` and stores nothing.

| What | Where |
| --- | --- |
| Evidence shape on the Canada record, the US record, and each history entry | `src/lib/lead-score.ts:74-84`, `src/lib/lead-score.ts:112-113`, `src/lib/lead-score.ts:150-151`, `src/lib/lead-score.ts:173-174` |
| Archer page and date checked before the write, including the 400 | `src/lib/archer-facts.ts:287-293` |
| The same refusal inside the stamped writer, then the page copied onto each field in `wrote` | `src/lib/lead-consent-write.ts:128-134`, `src/lib/lead-consent.ts:610-621` |
| Hunter refuses a stamp with no usable Apollo id, and stores the id on the field it writes | `src/lib/hunter-consent.ts:161-168`, `src/lib/hunter-consent.ts:201-211`, `src/lib/hunter-consent.ts:245-260` |
| Staff evidence only for an https email source | `src/lib/lead-consent.ts:624-631` |

Tests:

- `an Archer consent write without an https page is a 400` — `src/lib/archer-research.test.ts:1236-1273`. Apollo email source, an http page, and a US state with no page are each 400 field `evidence`, and no consent is stored.
- `a Hunter email write without an Apollo person id is refused` — `src/lib/hunter-consent.test.ts:1011-1026`. No consent stamp.
- `Archer can add the three Canadian fields when Hunter already stored the email source` — `src/lib/hunter-consent.test.ts:342-393`. Archer's page is on the fields Archer wrote. Hunter's Apollo id stays on the history entry for email source.

## Full consent copy, SHA-256, and history pointer on every send

`recordHumanOutreachSend` is the only production recorder for a send that left the mailbox. It stores the canonical JSON, the SHA-256 of that string, the history index, and the stamp's `recordedAt`. A refusal returns before this call, so it stores no copy.

| What | Where |
| --- | --- |
| Canonical JSON, SHA-256, and the pointer (`history.length`, or `-1` when there is no record) | `src/lib/lead-consent-evidence.ts:96-113` |
| Those four fields written onto the send event | `src/lib/hunter-outreach.ts:1379-1397` |

Test: `a send stores the consent copy, and a later edit does not change it` — `src/lib/outreach-send.test.ts:1908-2060`.

- The stored copy equals the snapshot taken at send.
- Send current stores its own copy.
- A refused send stores no copy.
- A later consent edit leaves the stored copy, hash, index, and recordedAt unchanged.

## The stored hash matches the stored copy

Same test: `a send stores the consent copy, and a later edit does not change it`.

- `src/lib/outreach-send.test.ts:1947` compares `consentSendSnapshotHash` with `sha256` from `node:crypto` over the same string.
- The stored `consentCopyHash` must equal that hash of the stored `consentCopy`.

## Send All: one copy per card sent, none for a refused card

Test: `Send All stores one consent copy per card sent and none for a refused card` — `src/lib/desk-outreach.test.ts:585-639`.

- Two complete cards each have a `sent` event whose copy and hash match that card.
- The incomplete card is refused and has no `sent` or `followup_sent` event and no `consentCopy`.

## Desk link: page name, underline, focus ring, new-tab text

There is no Legal page list in this repo. The visible name is the hostname and path, with `www` and a trailing slash removed. The href stays the full https URL. The link is underlined, uses the desk focus ring, opens in a new tab, and includes visually hidden `(opens in new tab)` text.

| What | Where |
| --- | --- |
| Page name | `src/lib/lead-consent.ts:521-533` |
| Sentence `Checked <name> on <human date>` | `src/lib/lead-consent.ts:546-561` |
| Underline and focus ring | `src/lib/lead-card-view.ts:62-63` |
| New tab and the screen-reader text | `src/lib/lead-card-view.ts:254-276` |

Test: `consent evidence names the page, underlines the link, and keeps the focus ring` — `src/lib/lead-card-view.test.ts:936-1023`.

- Label `unearthself.xyz/privacy`, not the bare URL, and the date `4 Dec 2026`.
- Underline, `focus-visible:outline-2`, and `focus-visible:outline-ember`.
- `target="_blank"` and `(opens in new tab)` inside `sr-only`.
- Hunter's line stays the muted Apollo id and human date.

## Snapshot evidence is copied, or the explicit value `none`

A field that has evidence is copied onto the send. A field that does not is written `evidence: "none"`. The key is always present. It is never omitted and never left undefined. A send with missing evidence still goes out.

| What | Where |
| --- | --- |
| `none` or the copied evidence object, on every field and on the evidence map | `src/lib/lead-consent-evidence.ts:26-43` |

Test: `a send snapshot copies recorded evidence and writes none for each missing field` — `src/lib/outreach-send.test.ts:2112-2250`.

- A send whose five legal fields all have evidence copies each one (`src/lib/outreach-send.test.ts:2184-2194`) and still sends.
- A send with some evidence copies those fields and writes `none` for the others, including history fields that were not recorded (`src/lib/outreach-send.test.ts:2208-2230`).
- A send with no evidence writes `none` on every field and still sends (`src/lib/outreach-send.test.ts:2243-2249`). The stored JSON does not contain `undefined`.

## Desk label "Evidence not recorded"

Any desk line whose snapshot evidence is `none` shows the label. A line that has evidence does not. The label does not refuse a send.

| What | Where |
| --- | --- |
| The label | `src/lib/lead-consent.ts:408`, `src/lib/lead-consent.ts:540-543` |
| Rendered as its own muted line | `src/lib/lead-card-view.ts:294-306` |
| The consent check does not read evidence | `src/lib/lead-consent.ts:376-394`, `src/lib/outreach-send.ts:472-478` |

Test: `a desk line with no recorded evidence says Evidence not recorded and the send still goes through` — `src/lib/outreach-send.test.ts:2252-2307`.

- The page link and the Apollo line do not include the label (`src/lib/outreach-send.test.ts:2295-2298`).
- The two lines with no evidence do (`src/lib/outreach-send.test.ts:2299-2300`).
- That card still sends, and the reason is not an evidence refusal (`src/lib/outreach-send.test.ts:2301-2306`).

`a card with consent and no evidence still passes the consent check, and the hold still refuses` — `src/lib/outreach-send.test.ts:2062-2110`. With the hold on, Send now refuses with `CONSENT_SENDING_HELD_REASON`. With the hold off, the consent gate is true and the send is recorded.

`a stored consent record without evidence still reads` — `src/lib/hunter-consent.test.ts:1028-1061`. The desk shows the label and `consentSendRefusal` is empty.

## Legacy unstamped records are still refused

The existing consent check still refuses a complete record that has no writer or no `recordedAt`. That check is unchanged, and it runs before the hold.

| What | Where |
| --- | --- |
| The refusal | `src/lib/lead-consent.ts:376-386` |
| The send gate | `src/lib/outreach-send.ts:462-465` |

Test: `a legacy unstamped record is still refused on send` — `src/lib/outreach-send.test.ts:2309-2333`. The hold is off. The reason is `CONSENT_LEGACY_UNSTAMPED` and nothing is sent.

## Read route

`src/lib/hunter-read.ts` is unchanged. The snapshot keys do not include `email` or `emailSource`.

Test: `GET /api/hunter/read keeps the 40-card snapshot when no page params are sent` — `src/lib/hunter-read.test.ts:820-866`. The card keys are the fixed list, and the body does not contain `email`, `emailSource`, or `ada@`.
