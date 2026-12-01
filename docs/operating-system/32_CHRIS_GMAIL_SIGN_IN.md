# Chris's Gmail sign-in

**Code:** TECH  
**Status:** Setup checklist for Christopher  
**Steward:** Christopher

The desk sends a letter through Chris's own Gmail after he signs in. Until the three environment variables below are set, the feature reports `not configured` and sends nothing. `OUTREACH_SEND_ENABLED` stays false.

The Google account is `chris@unearthself.xyz`. The letter's From address is the alias `chris@badlandsbootcamp.com`. This sign-in does not store a refresh token. An access token is kept encrypted for at most 60 minutes, and sending requires a sign-in from the last 30 minutes.

## Google Cloud

Do this in the `unearthself.xyz` Google Workspace, signed in as a Workspace admin.

1. Create a Google Cloud project in the `unearthself.xyz` organisation.
2. Enable the Gmail API on that project.
3. Set the OAuth consent screen to Internal.
4. Create an OAuth client of type Web application.
5. Add this authorised redirect URI, exactly:

   `https://www.unearthself.xyz/api/oauth/google/callback`

6. Leave the scopes at what the app requests. Those are only `openid`, `email`, and `https://www.googleapis.com/auth/gmail.send`. Do not add Gmail read, Gmail modify, or any other scope.

## Gmail send-as

Sign in to Gmail as `chris@unearthself.xyz`. In Settings → Accounts → Send mail as, confirm `chris@badlandsbootcamp.com` is a send-as address. The sign-in above grants the Workspace account. The alias is what the letter is From.

## Vercel

In the Vercel project for `www.unearthself.xyz`, add these three environment variables for Production. Enter each value as Sensitive. Do not commit the values, and do not change any other Vercel setting.

| Name | What to enter |
|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` | The Web client id |
| `GOOGLE_OAUTH_CLIENT_SECRET` | The Web client secret |
| `GOOGLE_TOKEN_ENC_KEY` | The output of the command below |

On your own machine:

```bash
openssl rand -base64 32
```

Paste that output into `GOOGLE_TOKEN_ENC_KEY` as Sensitive. It is 32 bytes when base64-decoded. Do not put it in the repo, a chat, or a log.

Redeploy so the server can read the variables. Then, from the desk, open `/api/oauth/google/start` and choose `chris@unearthself.xyz`. The first successful connect pins that Google account. A later sign-in from a different Google account is refused.

Disconnect deletes the stored grant and revokes the access token. The pinned account id stays.

## Changelog

- 1 December 2026 — Checklist added for Chris's Gmail send sign-in. The feature is inert until the three variables are set.
