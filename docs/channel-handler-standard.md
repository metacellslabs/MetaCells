# Channel Handler Standard

This document describes the server-side contract behind MetaCells channels.

For the full implementation workflow, file map, OAuth flow, naming rules, testing checklist, and channel boilerplates, see [channel-development-guide.md](/Users/zentelechia/projects/MetaCells/app/docs/channel-development-guide.md).

The legacy runtime still uses handler methods such as `testConnection`, `send`, `poll`, `normalizeEvent`, and `search`, but those handlers now sit beneath the universal channel layer documented in [universal-channel-architecture.md](/Users/zentelechia/projects/MetaCells/app/docs/universal-channel-architecture.md).

Status handling for new handlers must follow [channel-provider-status-contract-rfc.md](/Users/zentelechia/projects/MetaCells/app/docs/channel-provider-status-contract-rfc.md): provider-native status strings stay at the boundary or in raw metadata, while app logic branches on normalized status enums.

## Runtime Contract

Current server handlers expose:

- `testConnection({ channel, settings })`
- `send({ channel, settings, payload })`
- `poll({ channel, settings })`
- `normalizeEvent({ channel, eventType, payload })`
- `search({ channel, settings, query, options })`

## Status Contract

Handlers must keep status domains separate:

- provider raw status: exact provider payload values, stored only as raw metadata such as `providerStatusRaw`;
- provider normalized status: provider-specific values mapped into app-owned enums;
- channel auth state: account readiness and OAuth/auth failures;
- channel delivery status: queued/sent/delivered/failed delivery lifecycle;
- channel operation status: app-owned execution lifecycle;
- workbook cell state: only through `CELL_STATUSES` and `getCellStatusName(...)`;
- runtime label text: only through `runtimeStatusText(RUNTIME_STATUS_CODES.KEY, context)`.

Do not branch on provider raw strings outside a boundary normalizer. Do not derive workbook cell state from display text, provider text, or `statusText`.

The universal layer maps those primitives to business-facing operations such as:

- `send()`
- `reply()`
- `comment()`
- `get()`
- `search()`
- `list()`
- `update()`
- `delete()`
- `attach()`
- `download()`
- `members()`
- `permissions()`
- `comments()`
- `stats()`
- `threads()`
- `subscribe()`
- `action()`

## Capability Model

Handlers still declare low-level runtime capabilities:

- `test`
- `send`
- `receive`
- `poll`
- `normalizeEvent`
- `search`
- `attachments`
- `oauth`
- `actions`
- `entities`

The universal channel layer expands those into formula-style business capabilities:

- `=CHANNEL_SEND(...)`
- `=CHANNEL_REPLY(...)`
- `=CHANNEL_COMMENT(...)`
- `=CHANNEL_GET(...)`
- `=CHANNEL_SEARCH(...)`
- `=CHANNEL_LIST(...)`
- `=CHANNEL_UPDATE(...)`
- `=CHANNEL_DELETE(...)`
- `=CHANNEL_ATTACH(...)`
- `=CHANNEL_DOWNLOAD(...)`
- `=CHANNEL_MEMBERS(...)`
- `=CHANNEL_PERMISSIONS(...)`
- `=CHANNEL_COMMENTS(...)`
- `=CHANNEL_STATS(...)`
- `=CHANNEL_THREADS(...)`
- `=CHANNEL_SUBSCRIBE(...)`
- `=CHANNEL_ACTION(...)`

## Standard Search Result

All channel search implementations should return:

```json
{
  "ok": true,
  "query": "invoice",
  "source": "remote|channel_events|none",
  "total": 2,
  "items": [
    {
      "id": "evt-1",
      "title": "Invoice reminder",
      "summary": "Payment due this week",
      "url": "https://example.test/item/1",
      "createdAt": "2026-03-13T10:00:00.000Z",
      "connectorId": "gmail",
      "label": "mail",
      "event": "message.new",
      "raw": {
        "subject": "Invoice reminder",
        "text": "Please pay...",
        "data": {}
      }
    }
  ]
}
```

## Provider Mapping

These are the provider-specific methods the handlers commonly wrap today.

### IMAP Email

Popular methods / operations:

- IMAP `LIST`
- IMAP `SEARCH`
- IMAP `FETCH`
- SMTP `SEND`
- message attachment fetch / parse

### Gmail

Official references:

- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/list

Popular methods:

- `users.messages.list`
- `users.messages.get`
- `users.messages.send`
- `users.threads.list`

### Telegram

Official reference:

- https://core.telegram.org/bots/api

Popular methods:

- `getMe`
- `sendMessage`
- `sendPhoto`
- `sendDocument`
- `getUpdates`

### X / Twitter

Official references:

- https://developer.x.com/en/docs/x-api/tweets/manage-tweets/introduction
- https://developer.x.com/en/docs/x-api/tweets/search/introduction

Popular methods:

- `POST /2/tweets`
- `GET /2/tweets/search/recent`
- `GET /2/users/me`

### LinkedIn

Official reference:

- https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin

Popular methods:

- `ugcPosts`
- `posts`
- `userinfo`

### Reddit

Official reference:

- https://developers.reddit.com/docs/api/

Popular methods:

- `api/v1/me`
- `api/submit`
- listing endpoints such as `new`
- search/listing retrieval

### GitHub

Official references:

- https://docs.github.com/en/rest/activity/events
- https://docs.github.com/en/rest/search

Popular methods:

- `GET /repos/{owner}/{repo}/events`
- `GET /search/issues`
- `GET /search/repositories`
- local `git pull`
- local `git push`

### Facebook

Official reference:

- https://developers.facebook.com/docs/pages-api/posts

Popular methods:

- `GET /{page-id}`
- `POST /{page-id}/feed`

### Instagram

Official reference:

- https://developers.facebook.com/docs/instagram-platform/content-publishing

Popular methods:

- `GET /{ig-user-id}`
- `POST /{ig-user-id}/media`
- `POST /{ig-user-id}/media_publish`

### Hacker News

Official reference:

- https://github.com/HackerNews/API

Popular methods:

- `maxitem`
- `newstories`
- `topstories`
- `item/{id}`

### Shell

Local capability rather than remote API:

- execute command
- capture stdout
- capture stderr
- set working directory

### Google Drive

Official references:

- https://developers.google.com/drive/api/reference/rest/v3/files/list
- https://developers.google.com/drive/api/reference/rest/v3/changes/list

Popular methods:

- `files.list`
- `files.create`
- `changes.list`
- `files.get`

## Shared Channel Families

The common families across current channels are:

- identity / auth validation
- outbound publish or send action
- remote event intake or polling
- event normalization
- search or query
- attachment or binary payload handling
- pagination / lookback
- structured result summaries

These primitives are still encoded by `defineChannelHandler(...)` in the server runtime, then surfaced through the universal channel adapter layer for workbook and business-facing flows.
