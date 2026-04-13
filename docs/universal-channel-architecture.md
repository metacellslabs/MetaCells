# Universal Channel Architecture

Implementation details for adding a new connector, handler, OAuth flow, formulas, and tests live in [channel-development-guide.md](/Users/zentelechia/projects/MetaCells/app/docs/channel-development-guide.md).

## Goal

MetaCells now has a universal channel abstraction layer that lets business workflows talk to very different external systems through one normalized contract.

The abstraction covers:

- messenger
- email
- cloud storage
- social media
- repository / projects
- support
- payments
- calendar
- documents / knowledge base
- server / execution

## Core Contract

Every adapter implements the same `UniversalChannel` surface:

- `send(target, text, media, params)`
- `reply(target, replyToId, text, media, params)`
- `comment(eventId, text, media, params)`
- `get(id, params)`
- `search(query, filters)`
- `list(container, filters)`
- `update(id, data)`
- `delete(id)`
- `attach(id, file, params)`
- `download(fileId, params)`
- `members(id, params)`
- `permissions(id, user, role, params)`
- `comments(id, filters)`
- `stats(id, metrics, params)`
- `threads(id, filters)`
- `subscribe(eventType, filters, aiFilter, callback)`
- `action(actionName, params)`
- `describe()`
- `getConnectionSchema()`
- `connect(connectionInput)`
- `validateConnection()`
- `disconnect()`

All calls return normalized objects rather than provider-native payloads.

## Normalized Models

The universal layer defines these shared models:

- `ChannelDescription`
- `ChannelCapability`
- `ChannelObject`
- `ChannelUser`
- `ChannelFile`
- `ChannelComment`
- `ChannelThread`
- `ChannelEvent`
- `ChannelConnectionSchema`
- `ChannelConnectionField`
- `ChannelConnectionStatus`

## Event Normalization

Provider-native events map into:

- `CHANNEL_ON_CREATE`
- `CHANNEL_ON_UPDATE`
- `CHANNEL_ON_DELETE`
- `CHANNEL_ON_MESSAGE`
- `CHANNEL_ON_REPLY`
- `CHANNEL_ON_COMMENT`
- `CHANNEL_ON_REACTION`
- `CHANNEL_ON_EVENT`

## Business-Friendly Connection Schemas

Each adapter exposes a `ChannelConnectionSchema` with:

- auth type
- plain-English title and description
- user-facing field labels
- help links
- setup steps
- optional OAuth button metadata

This lets the UI render “Connect Channel” screens without exposing raw config structure.

## Included Adapters

Current universal adapter coverage:

- `telegram` for messenger
- `gmail` for email
- `google-drive` for cloud storage
- `instagram`, `twitter`, `linkedin` for social
- `github` for repository/projects
- `zendesk` for support
- `stripe` for payments
- `google-calendar` for calendar
- `google-meet` for meeting flows
- `notion` for documents/knowledge base
- `ssh` for server execution

The adapters for Telegram, Gmail, Google Drive, Instagram, Twitter, LinkedIn, and GitHub wrap existing channel handlers where they already exist. The remaining adapters use the same normalized contract and business-friendly connection metadata, ready to route into provider-specific execution code without changing business logic.

## Help And Channel Formulas

The in-app Help overlay should list formulas for the channels that are actually connected in the current workspace, not every possible connector.

That means the Channels section should:

- show each connected channel label
- show the connector name and status
- list the real formulas using that label

Examples:

- if Gmail is connected as `sales`, show formulas such as `' /sales summarise each incoming event in one line`
- if Telegram is connected as `ops`, show formulas such as `/ops:send:hello`
- if GitHub is connected as `repo`, show formulas such as `# /repo summarise each new repository event in one line`

## Factory

Use `ChannelFactory` to create a universal adapter:

```js
import { ChannelFactory } from '../imports/api/channels/universal/index.js';

const factory = new ChannelFactory();
const gmail = factory.createChannel('gmail');
const schema = gmail.getConnectionSchema();
const status = await gmail.connect({
  username: 'team@example.com',
  oauthClientId: '...',
  oauthClientSecret: '...',
  oauthRefreshToken: '...',
});
```

## Example Flows

### 1. Telegram lead routing

1. Subscribe to Telegram messages.
2. Apply AI filter: `Only messages about pricing or deals`.
3. Create a GitHub issue with the normalized message body.
4. Send a reply back to Telegram.

### 2. Gmail attachment workflow

1. Subscribe to Gmail events.
2. Read the normalized thread through `threads()`.
3. Save the attachment to Google Drive through `attach()` or `send()`.
4. Reply to the email through `reply()`.

### 3. Stripe payment alert

1. Subscribe to Stripe payment events.
2. Use `stats()` or `get()` on the normalized payment object.
3. Send a Telegram or LinkedIn update.
4. Create a GitHub task or Zendesk ticket if follow-up is required.

### 4. Support escalation

1. Subscribe to Zendesk ticket creation.
2. Apply AI filter: `Only negative feedback in support tickets`.
3. Send an urgent Telegram alert.
4. Add an internal ticket comment and assign the right team.
