# Channel Development Guide

This guide describes how to add a new MetaCells channel end to end.

Use it together with:

- [channel-handler-standard.md](/Users/zentelechia/projects/MetaCells/app/docs/channel-handler-standard.md)
- [channel-provider-status-contract-rfc.md](/Users/zentelechia/projects/MetaCells/app/docs/channel-provider-status-contract-rfc.md)
- [universal-channel-architecture.md](/Users/zentelechia/projects/MetaCells/app/docs/universal-channel-architecture.md)
- [channel-event-standard.md](/Users/zentelechia/projects/MetaCells/app/docs/channel-event-standard.md)
- [workbook-test-framework.md](/Users/zentelechia/projects/MetaCells/app/docs/workbook-test-framework.md)
- [google-drive-channel-setup.md](/Users/zentelechia/projects/MetaCells/app/docs/google-drive-channel-setup.md)

## What A New Channel Usually Includes

In the current app runtime, a complete channel usually means:

1. A connector definition for Settings UI and capabilities.
2. A server handler for test, send, poll, search, normalize, and OAuth hooks.
3. Optional formulas for workbook usage.
4. Optional OAuth callback middleware.
5. Status boundary normalizers for provider/channel/formula lifecycle values.
6. Tests or workbook scenarios for the risky behavior.
7. Registration in the static connector and handler indexes.

## File Map

These are the main files you will touch.

### Contract And Architecture

- [app/docs/channel-handler-standard.md](../docs/channel-handler-standard.md)
- [app/docs/universal-channel-architecture.md](../docs/universal-channel-architecture.md)
- [app/docs/channel-event-standard.md](../docs/channel-event-standard.md)
- [app/docs/workbook-test-framework.md](../docs/workbook-test-framework.md)

### Core Runtime Helpers

- [app/imports/api/channels/connectors/definition.js](../imports/api/channels/connectors/definition.js)
- [app/imports/api/channels/configured-channels.js](../imports/api/channels/configured-channels.js)
- [app/imports/api/channels/server/handler-definition.js](../imports/api/channels/server/handler-definition.js)
- [app/imports/api/channels/server/oauth-sessions.js](../imports/api/channels/server/oauth-sessions.js)
- [app/imports/api/channels/server/oauth-channel-state.js](../imports/api/channels/server/oauth-channel-state.js)
- [app/imports/api/channels/formula-runtime.js](../imports/api/channels/formula-runtime.js)
- [app/imports/api/channels/extensions/formulas.js](../imports/api/channels/extensions/formulas.js)

### Static Registration Points

- [app/imports/api/channels/connectors/index.js](../imports/api/channels/connectors/index.js)
- [app/imports/api/channels/server/handlers/index.js](../imports/api/channels/server/handlers/index.js)

### Good Reference Implementations

- [app/imports/api/channels/connectors/GOOGLEDRIVE.js](../imports/api/channels/connectors/GOOGLEDRIVE.js)
- [app/imports/api/channels/server/handlers/googledrive.js](../imports/api/channels/server/handlers/googledrive.js)
- [app/imports/api/channels/extensions/googledrive/formulas.js](../imports/api/channels/extensions/googledrive/formulas.js)
- [app/imports/api/channels/server/handlers/instagram.js](../imports/api/channels/server/handlers/instagram.js)
- [app/imports/api/channels/server/handlers/imap.js](../imports/api/channels/server/handlers/imap.js)

## Settings Ownership And Channel Resolution

Channel settings are no longer treated as one global runtime document.

MetaCells now persists:

- legacy/global settings in `app_settings/default`
- user-scoped settings in `app_settings/user:{userId}`

For new channel work, treat `default` as compatibility fallback only.

### Required Rules

- never read configured channels by calling `AppSettings.findOne(DEFAULT_SETTINGS_ID)` in new channel code
- workbook-driven channel behavior must resolve settings from the workbook owner's `ownerUserId`
- webhook, OAuth callback, polling, and runtime state updates must resolve the owning settings document from the concrete `channel.id`
- multi-account behavior must separate channels by `channel.id`, not only by connector id or label

### Shared Helper APIs

Use [app/imports/api/channels/configured-channels.js](../imports/api/channels/configured-channels.js) instead of ad hoc queries.

Recommended entry points:

- `getChannelSettingsContextFromSource(input)`
  - resolves `{ userId }` from workbook-like input such as `sheetDocumentId`
- `findConfiguredChannelByConnectorId(connectorId, { preferredLabel, contextOrOptions })`
  - resolves the effective configured channel for a connector within the current workbook/user scope
- `findConfiguredChannelById(channelId)`
  - resolves a concrete configured channel by instance id
- `updateConfiguredChannelRecord(channelId, metaPatch, settingsPatch)`
  - updates OAuth/runtime/settings fields in the owning settings document for that channel

### Practical Pattern

For formula invocation code:

1. call `getChannelSettingsContextFromSource(input)`
2. pass that context into `findConfiguredChannelByConnectorId(...)` or a connector-specific wrapper
3. use the returned `channel.settings`

For OAuth/webhook/runtime updates:

1. trust the concrete `channel.id`
2. update through `updateConfiguredChannelRecord(...)`
3. avoid rewriting whole `communicationChannels` arrays unless absolutely necessary

## Naming Rules

Use one stable provider id everywhere.

Example for Google Drive:

- connector id: `google-drive`
- connector file: `app/imports/api/channels/connectors/GOOGLEDRIVE.js`
- handler id: `google-drive`
- handler file: `app/imports/api/channels/server/handlers/googledrive.js`
- formulas folder: `app/imports/api/channels/extensions/googledrive/`
- callback path: `/channels/googledrive/oauth/callback`

Recommended conventions:

- `id`: provider-level stable id such as `google-drive`, `gmail`, `instagram`.
- connector `type`: usually same as provider id unless there is a reason to group aliases.
- channel instance `label`: user-facing instance name such as `drive_finance`, `gmail_sales`, `imap_founder`.
- formulas: provider-specific uppercase names such as `DRIVE_SEARCH`, `GMAIL_THREAD`, `IMAP_SEARCH`.
- handler helper names: prefix them with the provider name where ambiguity is possible.

For multi-account support, the connector id stays shared and each account becomes its own channel instance with its own `channel.id`, label, settings, OAuth tokens, and state.

## Minimal Delivery Checklist

### 0. Status Model

Before writing handler logic, define the status domains the channel will touch.

Required rules:

- provider-native status strings stay in boundary normalizers or raw metadata only;
- app-owned branching uses enums from `imports/lib/cell-state.js` or an approved domain registry;
- channel auth state, delivery status, operation status, workbook cell state, artifact lifecycle, and runtime display text are separate domains;
- formulas return structured lifecycle state, not status text as a computed value;
- workbook cell-state writes use `getCellStatusName(CELL_STATUSES.*)`;
- generated artifacts use `artifactStatus`, not `statusText`, for lifecycle predicates.

Add focused normalizer tests and expand `scripts/check-no-hardcoded-domain-statuses.mjs` after the domain is migrated.

### 1. Connector Definition

Add a connector under `app/imports/api/channels/connectors/`.

It should define:

- `id`
- `type`
- `name`
- `description`
- `providerFeatures`
- `capabilities`
- `settingsFields`
- `mentioningFormulas`
- `help`

The connector drives Settings UI, capability visibility, and user-facing connection fields.

### 2. Server Handler

Add a handler under `app/imports/api/channels/server/handlers/`.

At minimum, implement what the provider actually supports:

- `testConnection({ channel, settings })`
- `send({ channel, settings, payload })`
- `poll({ channel, settings })`
- `normalizeEvent({ channel, eventType, payload })`
- `search({ channel, settings, query, options })`

Optional hooks:

- `resolveFormulaInvocation(...)`
- `getConnectUrl(...)`
- `createMiddleware()`

Do not declare capabilities that the handler does not implement in practice.

### 3. Registration

Add the connector and handler into:

- `app/imports/api/channels/connectors/index.js`
- `app/imports/api/channels/server/handlers/index.js`

Those indexes are currently static.

### 4. Optional Workbook Formulas

If the channel must be used directly from sheets, add provider formulas under:

- `app/imports/api/channels/extensions/<provider>/formulas.js`

And register them in:

- `app/imports/api/channels/extensions/formulas.js`

### 5. Documentation

For channels with non-trivial setup, add a dedicated setup doc under `app/docs/`.

That doc should usually include:

- cloud/app registration steps
- redirect URI
- required scopes
- instance-per-account behavior
- formulas
- known limitations

## OAuth Implementation Pattern

Use the shared OAuth session flow instead of custom ad hoc state handling.

### Required Pieces

1. Connector capability `oauth: true`.
2. Settings fields for:
   - `oauthClientId`
   - `oauthClientSecret`
   - `oauthRefreshToken`
   - `oauthAccessToken` or legacy access token if needed
   - `publicBaseUrl`
   - provider-specific scopes
3. Handler `getConnectUrl(...)`.
4. Handler `createMiddleware()` with callback route.
5. Generic OAuth state updates through:
   - `createChannelOauthSession(...)`
   - `consumeChannelOauthSession(...)`
   - `resolveChannelOauthResultRedirect(...)`
   - `markOauthChannelInProgress(...)`
   - `markOauthChannelConnected(...)`
   - `markOauthChannelError(...)`

### OAuth Flow

The expected flow is:

1. User clicks Connect in Settings.
2. Runtime asks the handler for `getConnectUrl(...)`.
3. Handler creates a short-lived session in `channel_oauth_sessions`.
4. Handler redirects user to the provider authorization URL with `state=<session-id>`.
5. Provider redirects back into `createMiddleware()` callback route.
6. Callback consumes the session, exchanges the code for tokens, fetches account identity, and writes channel settings.
7. Callback marks the channel as connected or error.
8. Callback redirects user back to Settings or mobile target using `resolveChannelOauthResultRedirect(...)`.

### What Must Be Stored Per Channel Instance

OAuth data belongs to one configured channel instance, not to the connector globally.

Store per-channel:

- refresh token
- access token if needed
- access token expiry
- external account id
- account label
- granted scopes
- auth state
- provider-specific folder/root/container ids

This is what makes several accounts of the same provider work safely in parallel.

### Multi-Account Rules

To support several accounts of the same provider:

- do not key tokens by connector id only
- always resolve credentials from the concrete `channel.id`
- do not assume the first channel in `app_settings/default` is the active one
- do not reuse temporary OAuth state across channel instances
- persist provider container ids such as Drive folder ids per channel instance
- make formulas resolve by `channelLabel` when more than one instance can exist

## Download, Upload, And Post Semantics

Providers interpret "post" differently.

- message channel: send a message
- storage channel: upload a file or create a folder/document
- repository/project channel: create issue, comment, PR, artifact, or file

For document and storage channels, define explicit payloads and formulas instead of hiding behavior behind a vague "post".

For example, Google Drive treats send/upload as:

- create file in workspace folder
- optionally create folder if provider action supports it
- return normalized file metadata and URL

## Testing Expectations

Pick the smallest useful layer, but cover the risky path.

### For Every New Channel

- validate connector definition shape
- validate handler registration
- test connection success/failure
- test search result shape if search exists
- test normalized event mapping if poll/webhook exists

### For OAuth Channels

- success callback
- denied callback
- expired or invalid state
- refresh-token based reconnection
- multi-account separation between two channel instances

### For Workbook-Visible Channels

Add workbook specs when formulas, attachments, async runtime, or mentions are involved.

Typical scenarios:

- `=CHANNEL_SEARCH(...)` spills rows
- `=CHANNEL_FILE(...)` produces attachment value
- `@cell` resolves downloaded content
- same workbook uses two labels for the same connector type

## Boilerplates

Base templates live here:

- [app/docs/channel-boilerplates/nodejs/README.md](./channel-boilerplates/nodejs/README.md)
- [app/docs/channel-boilerplates/python/README.md](./channel-boilerplates/python/README.md)

Use the Node.js boilerplate when you are adding a native MetaCells channel inside this repo.

Use the Python boilerplate when provider logic is easier to keep in a sidecar service, worker, or webhook bridge. The MetaCells in-app handler is still JavaScript, but it can call a Python service if the provider SDK quality or existing team assets justify it.

## Recommended Implementation Order

1. Copy the Node.js boilerplate files.
2. Implement connector fields and capabilities.
3. Implement `testConnection`.
4. Implement search or send, whichever is the main value path.
5. Add OAuth if the provider requires interactive auth.
6. Add formulas only after the runtime path is stable.
7. Add workbook scenarios for attachment and async behavior.
8. Add setup docs.

## Example Copilot Prompt

Use this as a starting prompt for Copilot or another code assistant.

```text
Implement a new MetaCells channel for PROVIDER_NAME in the current repository.

Read and follow these documents first:
- app/docs/channel-development-guide.md
- app/docs/channel-handler-standard.md
- app/docs/universal-channel-architecture.md
- app/docs/channel-event-standard.md
- app/docs/workbook-test-framework.md
- app/docs/google-drive-channel-setup.md (as the best OAuth + storage reference)

Use these implementation references:
- app/imports/api/channels/connectors/definition.js
- app/imports/api/channels/server/handler-definition.js
- app/imports/api/channels/server/oauth-sessions.js
- app/imports/api/channels/server/oauth-channel-state.js
- app/imports/api/channels/connectors/GOOGLEDRIVE.js
- app/imports/api/channels/server/handlers/googledrive.js
- app/imports/api/channels/extensions/googledrive/formulas.js
- app/imports/api/channels/server/handlers/instagram.js
- app/imports/api/channels/server/handlers/imap.js

Requirements:
- Add connector definition, server handler, and static registration.
- Keep connector id stable and use consistent naming across files, formulas, and OAuth callback route.
- Support multiple accounts of the same provider by keeping all credentials and provider state per channel instance, not globally.
- If OAuth is required, use the shared oauth-sessions and oauth-channel-state helpers instead of custom state handling.
- If the provider supports search, return the standard search result shape from channel-handler-standard.md.
- If the provider supports events, normalize them using channel-event-standard.md.
- If workbook formulas are needed, register them in app/imports/api/channels/extensions/formulas.js and make them resolve by channel label.
- Add or update docs for setup, scopes, redirect URI, and formulas.
- Add focused tests or workbook specs for the risky paths, especially OAuth, multi-account separation, downloads, attachments, and formula runtime.

Deliverables:
- list of changed files
- any required cloud/oauth setup
- remaining limitations
```

## Final Review Checklist

Before calling the channel done, confirm:

- connector and handler ids match
- connector and handler are registered
- OAuth callback URL is documented
- per-channel settings hold all auth state
- two channels of the same provider can coexist
- formulas work with explicit `channelLabel`
- search returns normalized items
- downloads or uploads return stable metadata for workbook usage
- docs explain setup and scopes
