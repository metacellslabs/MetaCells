# RFC: X / Twitter Channel Completion

| Field | Value |
| --- | --- |
| Status | Proposed, OAuth/posting implemented, webhook receiver partially implemented |
| Owner | MetaCells channels/runtime |
| Last updated | 2026-05-26 |
| Primary code areas | `imports/api/channels/connectors/TWITTER.js`, `imports/api/channels/server/handlers/twitter.js`, `imports/api/channels/extensions/social-provider/` |

## Summary

MetaCells should support X as a first-class social publishing channel:

- users connect their own X account through OAuth
- formulas and workflows publish approved posts through `POST /2/tweets`
- X webhooks ingest replies, quotes, and post activity into `ChannelEvents`
- downstream formulas and automations can react to those normalized channel events

The current code already includes OAuth, token refresh support, text post sending,
and a webhook receiver endpoint. This RFC lists the remaining setup and product
work before the channel is production-ready.

## Current State

Implemented:

- `twitter` connector and server handler are registered.
- Interactive OAuth callback path:
  - `/channels/twitter/oauth/callback`
- Production callback URL:
  - `https://app.metacells.dev/channels/twitter/oauth/callback`
- X post sending through `POST /2/tweets`.
- OAuth scopes default to:
  - `tweet.read`
  - `tweet.write`
  - `users.read`
  - `offline.access`
- Webhook receiver path:
  - `/channels/twitter/webhook`
- Production webhook URL:
  - `https://app.metacells.dev/channels/twitter/webhook`
- Webhook receiver supports:
  - CRC GET challenge response
  - POST signature verification with `x-twitter-webhooks-signature`
  - reply/quote/post normalization into `ChannelEvents`
  - dedupe by X post id
  - best-effort channel matching by rule tag or connected account id

Known local credential file:

- `credentials/x-twitter.env`

That file must remain untracked and must not be copied into docs or source.

## Required X Developer Portal Setup

1. Create or select the MetaCells X app.
2. Enable OAuth 2.0.
3. Set app permissions to `Read and write`.
4. Add callback URI:

   `https://app.metacells.dev/channels/twitter/oauth/callback`

5. Add website URL:

   `https://app.metacells.dev`

6. Request or confirm scopes:

   ```text
   tweet.read tweet.write users.read offline.access
   ```

7. Configure webhook URL:

   `https://app.metacells.dev/channels/twitter/webhook`

8. Confirm which webhook product/tier is available:
   - Account Activity API
   - Filtered Stream webhooks
   - neither, in which case we must fall back to polling/search

## Required Deploy Environment

Deploy runtime must have:

```text
METACELLS_X_CLIENT_ID
METACELLS_X_CLIENT_SECRET
```

Optional, if the X API Secret Key / Consumer Secret differs from the OAuth
client secret:

```text
METACELLS_X_WEBHOOK_CONSUMER_SECRET
```

Local helper credentials may also include:

```text
METACELLS_X_ACCESS_TOKEN
METACELLS_X_REFRESH_TOKEN
```

Those helper tokens are not the long-term per-user storage model. In production,
connected user tokens should live in MetaCells OAuth grant storage after the
browser OAuth connect flow.

## Remaining Work

### 1. Confirm App Credentials And Secrets

- Verify whether X uses the OAuth client secret or a separate API Secret Key for
  webhook CRC/signature HMAC.
- If separate, add `METACELLS_X_WEBHOOK_CONSUMER_SECRET` to production deploy
  secrets.
- Rotate any token or secret that was exposed outside the secret store.

### 2. Complete Production OAuth Smoke Test

- Start the production or staging app with `METACELLS_X_CLIENT_ID` and
  `METACELLS_X_CLIENT_SECRET`.
- Connect a test X account from Settings.
- Confirm the channel stores:
  - `oauthProvider: twitter`
  - `oauthAccountId`
  - `oauthGrantId`
  - `externalAccountId`
  - `accountLabel`
- Run a test connection.
- Publish one controlled test post.
- Confirm post id is returned and stored in formula/action result.

### 3. Register X Webhook

The receiver exists, but X still needs to be configured to send events to it.

Depending on the available X product:

- Account Activity API:
  - create/register the webhook environment
  - subscribe each connected account
  - confirm CRC succeeds
  - confirm reply events arrive
- Filtered Stream webhooks:
  - register webhook endpoint
  - create rules for connected accounts/posts
  - include `channel:<channelId>` in rule tags when possible

If neither product is available, implement polling fallback instead.

### 4. Design Rule Strategy For Many Posts

For many posts, avoid one brittle rule per post unless X tier limits allow it.

Candidate strategies:

- Account-level subscription:
  - best for "all replies/mentions for this connected account"
  - maps events by connected `externalAccountId`
- Conversation rules:
  - `conversation_id:<tweetId>`
  - best for tracking selected published posts
  - may hit rule limits at scale
- Mention/search fallback:
  - periodic search for account mentions and conversation ids
  - lower setup complexity, slower event arrival

Decision needed: choose the default strategy per X tier and expected post volume.

### 5. Persist Published Post Tracking

Today `sendTwitterMessage` returns the post id. For webhook and stats workflows,
we should persist a durable post tracking record with:

- channel id
- owner user id
- X account id
- tweet id
- formula/action id when available
- source cell/workbook when available
- created timestamp
- tracking state
- last stats refresh timestamp

This can live in a provider-specific model or a generic social post tracking
model if Facebook/LinkedIn/TikTok will reuse it.

### 6. Add Stats Refresh

Webhooks are for inbound events. Metrics still need lookup/polling.

Add a worker job that refreshes stats for tracked posts:

- likes
- replies
- reposts
- quotes
- bookmarks where available
- impressions where available for owned posts and approved scopes/tier

The worker should batch requests, respect rate limits, and store the last known
metric snapshot in the post tracking record or `ChannelEvents`.

### 7. Expose Workbook And Workflow Surfaces

Minimum formulas/actions to add or confirm:

```text
=X_POST(text, [channel])
=X_POST_STATS(tweetId, [channel])
=X_REPLIES(tweetId, [channel])
```

Possible later additions:

```text
=X_THREAD(...)
=X_QUOTE(...)
=X_DELETE_POST(...)
```

Media upload is out of scope for the current text-post MVP unless `media.write`
and the upload flow are added.

### 8. Production Safety

- Require explicit user approval before publishing.
- Avoid background bulk posting without a user-owned schedule or action request.
- Rate-limit post creation per user/channel.
- Keep access and refresh tokens out of workbook cells and logs.
- Verify webhook signatures before inserting any `ChannelEvents`.
- Deduplicate by X event/post id.
- Log webhook failures without logging token values.

## Verification Checklist

Code checks already added:

```bash
node --test tests/twitter-webhook.test.mjs tests/instagram-webhook-verify-token.test.mjs
node -e "import('./imports/api/channels/server/handlers/index.js').then(()=>console.log('channel handlers import ok'))"
git diff --check -- .env.server.example imports/api/channels/connectors/TWITTER.js imports/api/channels/server/handlers/twitter.js tests/twitter-webhook.test.mjs
```

Production/staging checks still needed:

1. OAuth connect completes.
2. Token refresh works after access token expiry.
3. Test post publishes.
4. Webhook CRC succeeds from X.
5. Webhook POST signature verification succeeds.
6. A real reply becomes a `ChannelEvents` record with connector id `twitter`.
7. Duplicate webhook deliveries do not create duplicate events.
8. Stats refresh records metrics without rate-limit failures.

## Open Questions

- Which X tier is available for MetaCells production?
- Does the current X app have Account Activity API access?
- If using Filtered Stream webhooks, what is the maximum rule count and event
  volume for the current tier?
- Should post tracking be generic across social providers or X-specific first?
- Should comments/replies trigger automations immediately, or only after user
  review?
- Do we need media posting in the first production release?

## Rollback

If X webhook setup causes bad event ingestion:

1. Disable the X webhook in the X Developer Portal.
2. Remove or unset `METACELLS_X_WEBHOOK_CONSUMER_SECRET` if needed.
3. Disable the affected `twitter` channels in MetaCells settings.
4. Remove bad `ChannelEvents` by connector id and timestamp if necessary.
5. Revert the webhook receiver change if the app route itself is faulty.
