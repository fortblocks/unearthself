# Chris's Gmail sign-in

**Code:** TECH  
**Status:** Setup checklist for Christopher  
**Steward:** Christopher

The desk sends a letter through Chris's own Gmail after he signs in. Until the required environment variables are set, the feature reports `not configured` and sends nothing. `HUMAN_SEND_MODE` is `live`. `OUTREACH_SEND_ENABLED` stays false and does not govern these human sends.

## Human send

`HUMAN_SEND_MODE` in `src/lib/outreach-send.ts` is `live`. Chris presses Send himself on `/admin`. A letter can go to the address on the card when the other gates pass. `test-only` and `off` stay in the code.

`OUTREACH_SEND_ENABLED` stays false. It is not the switch for a human send.

To switch the code back, set `HUMAN_SEND_MODE` to `test-only` or `off`. `test-only` delivers only to `chris@unearthself.xyz`. `off` sends nothing. That is a one-line change in `src/lib/outreach-send.ts`.

To stop sends without a code change, set the Redis key `unearth:hunter:send-halt:v1` to `1`. There is no button on the desk. Chris or an operator sets that key in the Redis store the desk already uses (Upstash, or Vercel KV when that is the store). Any value other than empty, `0`, `false`, or `off` halts. Delete the key, or set it to `0`, `false`, or `off`, to allow sends again. The halt is checked on every send, including Send now.

The Google account is `chris@unearthself.xyz`. The letter's From address is the alias `chris@badlandsbootcamp.com`. This sign-in does not store a refresh token. An access token is kept encrypted for at most 60 minutes, and sending requires a sign-in from the last 30 minutes.

## Consent before Send

A consent record can still be stored on the card, beside the do-not-contact check. Archer writes it with `POST /api/hunter/archer` and `Authorization: Bearer`, the same token as a fact pack (`ARCHER_WRITE_TOKEN`). No new setting is added. Send no longer requires that record on a Canadian card.

The shape follows the card's country (`companyCountry` on place and city). A Canadian card holds `emailSource`, `checkedOn` (a real `YYYY-MM-DD`), `noUnsolicitedStatement` (`yes` or `no`), and `roleFit` (one line: the role and why the letter fits). `emailSource` is either the literal `Apollo` or an https page URL, the same https rules as before. The page URL is no longer required when the source is Apollo. `yes` means that source has no "no unsolicited email" statement. A United States card holds `state`.

A record already written with `publishedEmailUrl` is still read. That field is the email source. New writes use `emailSource` and do not send `publishedEmailUrl`.

A Canadian record is optional. Send, Send All, and desk selection do not refuse a Canadian card when the email source, the date, the statement, or the role line is missing, when `noUnsolicitedStatement` is not `yes`, or when the record has no staff stamp. Chris accepted the CASL risk on Apollo-sourced emails on 8 December 2026. The desk still shows each gap above Send now, in red, for example `Missing: email source` or `Missing: date checked`. An Apollo source is the line `Email source: Apollo (risk accepted by Chris, 1 Dec)`. A page source is still the link. Send All says every card has a complete consent record only when that is true. Otherwise it says the letters can send.

A card whose country is unknown is not refused for lack of a consent record. A United States card is still refused when the state is missing, and when the record has no staff stamp (`consent needs a staff re-check`). A card in any other country is still refused by this check with `This card is outside Canada and the United States.` Send also still refuses a blank, unknown, or other country as `country-unconfirmed` before this consent check. That hold is unchanged, including on Hunter's feed.

The consent record stays on the card when the card expires into the archive. `mergeArchive` and `applyReviewExpiry` copy the whole card, so `checkedOn` and the rest of `consent` stay on the archived card and on the archive backup. A person opt-out copies that card's record onto the do-not-contact entry. A company-wide opt-out, from a reply or from `recordOptOut` with source `link`, copies every consented card on the domain. That is the same list the desk Stop button stores, from `consentsBesideDoNotContact` in `src/lib/hunter-phase.ts`, called by `appendDoNotContact`. The card keeps its own copy. A later do-not-contact write does not drop a consent copy the entry already has. If the copy fails, the do-not-contact entry is still written to `unearth:hunter:dnc:v1`.

## Environment variable names

These are the names. Values stay in Vercel. Do not commit them.

| Name | Required | What it is |
|---|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` | Yes | Web client id from the `unearth-self` Google Cloud project |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Yes | Web client secret from that same client |
| `GOOGLE_OAUTH_REDIRECT_URI` | No | If set, it must be exactly `https://www.unearthself.xyz/api/oauth/google/callback`. If unset, the server uses that same address. Any other value is `misconfigured` and the server does not redirect. |
| `GOOGLE_TOKEN_ENC_KEY` | Yes | Set separately. It is not part of the OAuth client. Generate it with `openssl rand -base64 32` and enter it in Vercel as Sensitive. |

Chris has already created the OAuth client in his existing Google Cloud project `unearth-self`, and has saved the client id, the client secret, and the redirect URL as Production environment variables. `GOOGLE_TOKEN_ENC_KEY` still has to be added on its own.

On your own machine:

```bash
openssl rand -base64 32
```

Paste that output into `GOOGLE_TOKEN_ENC_KEY` as Sensitive. It is 32 bytes when base64-decoded. Do not put it in the repo, a chat, or a log.

## Google Cloud

The client lives in the existing project `unearth-self`, in the `unearthself.xyz` Workspace. Confirm the following rather than creating a second project.

1. The Gmail API is enabled on `unearth-self`.
2. The OAuth consent screen is Internal.
3. The OAuth client is a Web application.
4. The authorised redirect URI is exactly `https://www.unearthself.xyz/api/oauth/google/callback`.
5. The scopes the app requests are only `openid`, `email`, and `https://www.googleapis.com/auth/gmail.send`. Do not add Gmail read, Gmail modify, or any other scope.

## Gmail send-as

Sign in to Gmail as `chris@unearthself.xyz`. In Settings → Accounts → Send mail as, confirm `chris@badlandsbootcamp.com` is a send-as address. The sign-in above grants the Workspace account. The alias is what the letter is From.

## Vercel

The client id, client secret, and redirect URL are already Production variables. Add `GOOGLE_TOKEN_ENC_KEY` for Production as Sensitive. Do not change any other Vercel setting.

Redeploy so the server can read the variables. Then, from the desk, open `/api/oauth/google/start` and choose `chris@unearthself.xyz`. The first successful connect pins that Google account. A later sign-in from a different Google account is refused.

Disconnect deletes the stored grant and revokes the access token. The pinned account id stays.

## Workspace AI Tools Addendum (from 1 Feb 2027)

This path is a human-initiated send. Chris clicks Send in the dashboard, through his own OAuth client in his own GCP project, using Gmail REST `users.messages.send`, and no AI agent holds or uses the token. We believe it is outside the addendum's "AI agents must use MCP" requirement. That belief is not confirmed against the addendum text. Legal should confirm before 1 Feb 2027.

## Changelog

- 8 December 2026 — Chris accepted the CASL risk on Apollo-sourced emails. Send, Send All, and desk selection no longer refuse a Canadian card for a missing or unstamped consent record, and they no longer refuse an unknown country for lack of a consent shape. A United States card still needs a stamped state. Opt-out, do-not-contact, suppression, bounce, reply, the no-unsolicited card flag, a checked letter, the 48-a-day cap, and the country hold are unchanged. The consent fields stay on the card.
- 2 December 2026 — A company-wide opt-out copies every consented card on the domain, the same list as the desk Stop button. A failed consent copy still writes the do-not-contact entry. A missing consent line is red. Send All confirms a complete consent record on each card.
- 2 December 2026 — A Canadian consent record takes `emailSource` instead of a required page URL. The source is `Apollo` or an https page. A record that already has `publishedEmailUrl` is still read as the email source. The date checked, a yes on no unsolicited statement, and the role line stay required. The desk line for Apollo is `Email source: Apollo (risk accepted by Chris, 1 Dec)`. The consent record stays on an archived card and is copied onto the do-not-contact entry.
- 2 December 2026 — Send refuses a card until its consent record is complete. Canada needs the published email page, the date checked, a yes on no unsolicited statement, and a role line. The United States needs a state. An unknown country is refused. Archer writes the record on `POST /api/hunter/archer`.
- 2 December 2026 — Human send mode is live. Chris presses Send on the desk. Switch back by setting `HUMAN_SEND_MODE` to `test-only` or `off`, or by setting Redis key `unearth:hunter:send-halt:v1`. `OUTREACH_SEND_ENABLED` stays false and does not govern human sends.
- 1 December 2026 — Checklist added for Chris's Gmail send sign-in. The feature is inert until it is configured.
- 1 December 2026 — Optional `GOOGLE_OAUTH_REDIRECT_URI` must match the production callback or the feature reports `misconfigured`. `GOOGLE_TOKEN_ENC_KEY` is set separately. Noted the Workspace AI Tools Addendum for Legal to confirm.
