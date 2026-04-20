# Error Catalog Contract

This document describes the target error model for MetaCells. It is a planning
contract for the upcoming implementation pass; it does not require every current
`throw new Error(...)` call to be migrated immediately.

## Current State

Errors are currently mixed across several shapes:

- `lib/app-error.js` exposes `AppError(type, message, details)`.
- Channel runtime methods often throw raw `Error` instances from handlers.
- `settings.testCommunicationChannel` catches handler errors, stores the raw
  message in `communicationChannels.$.authError`, and rethrows
  `AppError('channel-test-failed', message)`.
- Settings UI generally displays `error.reason || error.message` directly.
- OAuth handlers store provider callback or token-exchange errors directly in
  `authError`, `lastTestMessage`, or redirect query messages.

The result is useful for debugging, but unstable for UI and support:

- no stable public code to search or track
- duplicate text for the same failure class
- provider/internal messages can leak into user-facing UI
- messages often explain what the program failed to do, not what the user can do

## Goal

Move error constants into one catalog file and make every known error carry:

- a stable code
- a group/type
- a technical description for developers
- a user-facing title/message/action that helps the user fix the problem
- sanitized metadata for UI and support
- raw technical details only in logs or developer diagnostics

Recommended implementation file:

- `lib/error-catalog.js`

Optional channel convenience file:

- `imports/api/channels/errors.js` re-exporting channel-related catalog entries
  or helpers, if that keeps handler imports shorter.

## Code Ranges

Codes are grouped by hundreds. These are product error ranges, not HTTP status
codes.

| Range | Group | Use For |
| --- | --- | --- |
| `E100-E199` | Configuration | Missing or invalid local app/channel/provider setup. |
| `E200-E299` | Authentication | Sign-in, OAuth session, token exchange, refresh token, expired session. |
| `E300-E399` | Authorization | Missing provider scopes, disabled account, forbidden resource, permission denied. |
| `E400-E499` | User Input | Invalid formula args, missing recipients/body, bad URLs, invalid payloads. |
| `E500-E599` | Provider/Network | Provider API errors, network failures, timeouts, rate limits, temporary outages. |
| `E600-E699` | Files/Artifacts | File size, file type, missing artifact, attachment download/conversion. |
| `E700-E799` | Workbook/Formula Runtime | Workbook not found, cell/range issues, stale runtime state, unsupported formula kind. |
| `E800-E899` | Internal Runtime | Invariants, package/module missing, storage/job/queue failures. |
| `E900-E999` | Fallback/Legacy | Unknown or not-yet-classified errors during migration. |

Rules:

- Never reuse a code for a different meaning.
- Leave gaps for future related errors.
- Prefer a precise existing code over creating a near-duplicate.
- Provider-specific errors should still map to a product-level group.
- Raw provider codes can be stored in `details.providerCode`, not used as the
  primary product code.

## Catalog Shape

Proposed structure:

```js
export const ERROR_CODES = Object.freeze({
  CHANNEL_REQUIRED_SETTING_MISSING: 'E101',
  CHANNEL_OAUTH_CLIENT_NOT_CONFIGURED: 'E201',
  CHANNEL_OAUTH_SESSION_EXPIRED: 'E202',
  CHANNEL_PROVIDER_SCOPE_MISSING: 'E301',
  CHANNEL_SEND_RECIPIENT_MISSING: 'E401',
  CHANNEL_SEND_BODY_MISSING: 'E402',
  CHANNEL_PROVIDER_RATE_LIMITED: 'E502',
  FILE_TOO_LARGE: 'E601',
  WORKBOOK_NOT_FOUND: 'E701',
  INTERNAL_PACKAGE_MISSING: 'E801',
  UNKNOWN: 'E901',
});

export const ERROR_DEFINITIONS = Object.freeze({
  [ERROR_CODES.CHANNEL_REQUIRED_SETTING_MISSING]: {
    group: 'configuration',
    owner: 'channels',
    technicalDescription:
      'A channel handler required a setting that is empty after connector defaults were applied.',
    userTitle: 'Channel setup is incomplete',
    userMessage:
      'Add the missing channel setting, then test the connection again.',
    userAction: 'Open channel settings',
    retryable: false,
  },
});
```

The implementation should expose a small helper instead of requiring every call
site to assemble the shape manually:

```js
throw createCatalogError(ERROR_CODES.CHANNEL_SEND_BODY_MISSING, {
  details: { connectorId: 'twitter', action: 'send' },
});
```

`createCatalogError(...)` should return an `AppError`-compatible object so
existing RPC handling can continue to read `error`, `reason`, and `details`.

## Runtime Error Shape

Transported errors should use this shape:

```js
{
  error: 'E402',
  reason: 'Message text is required',
  details: {
    group: 'user-input',
    userTitle: 'Add a message',
    userMessage: 'Write the post text, then send it again.',
    userAction: 'Edit message',
    retryable: false,
    developerMessage: 'Twitter/X send requires a message body',
    connectorId: 'twitter'
  }
}
```

Compatibility:

- `error` should become the stable code.
- `reason` should be user-facing by default, not raw developer text.
- `details.developerMessage` may hold the old message.
- `details.causeMessage` may hold sanitized nested error text.
- raw stack traces and secrets must never be placed in UI-visible fields.

## UI Copy Rules

User-facing text should answer: "What should I do next?"

Good UI messages:

- "Add a recipient email address, then send the message again."
- "Reconnect this channel. The saved authorization has expired."
- "Reduce the file size below 20 MB and upload it again."
- "Wait a few minutes and try again. The provider is rate-limiting requests."

Avoid UI messages like:

- "OAuth token response did not include access_token."
- "Channel handler definition requires an id."
- "Twitter/X API request failed."
- "Virtual formula run completed without a materialized user result."

Those belong in `technicalDescription`, logs, or developer diagnostics.

## Initial Channel Mapping

These are the first channel errors to migrate because they already appear in
Settings UI, OAuth redirects, formulas, or alerts.

| Code | Current Examples | Developer Meaning | User-Facing UI |
| --- | --- | --- | --- |
| `E101` | `IMAP host is required`, `SMTP from address is required`, `Twitter/X API base URL is required` | Required connector setting is empty. | "Complete the highlighted channel settings, then test the connection again." |
| `E201` | `X OAuth credentials are not configured...`, `OAuth client ID is required` | App or provider OAuth client config is missing. | "This workspace is missing OAuth setup. Ask an admin to finish the provider configuration." |
| `E202` | missing/expired OAuth state in callbacks | OAuth session could not be consumed. | "Start the connection again. The previous sign-in session expired." |
| `E203` | `OAuth refresh token is required`, refresh exchange failed | Channel has no usable refresh token. | "Reconnect this channel so MetaCells can get a fresh access token." |
| `E301` | provider denied scope, insufficient permissions | Connected account lacks required provider permission. | "Reconnect and approve the requested permissions, or choose an account with access." |
| `E401` | `Email send requires at least one recipient` | Send payload has no recipient. | "Add at least one recipient, then send the email again." |
| `E402` | `Twitter/X send requires a message body`, `Telegram send requires a message body` | Send payload has no body/text. | "Add message text, then send it again." |
| `E403` | `send does not support attachments yet` | User requested an unsupported attachment path. | "Remove attachments for this channel, then send again." |
| `E501` | provider request failed, network failure, timeout | Provider call failed and retry may help. | "The provider did not respond. Try again in a moment." |
| `E502` | provider rate limit response | Provider is rate-limiting. | "Wait a few minutes and try again. The provider is limiting requests." |
| `E601` | file exceeds size limit | Uploaded or fetched file is too large. | "Use a smaller file and try again." |
| `E602` | missing binary artifact, attachment download failed | Referenced attachment artifact is unavailable. | "Re-upload or choose the attachment again." |
| `E701` | `Workbook not found` | Workbook id cannot be resolved. | "Open an existing workbook and try again." |
| `E702` | unsupported channel/formula invocation kind | Formula requested an unsupported operation. | "Use a supported formula action for this channel." |
| `E801` | package/module missing, connector definition invalid | Runtime/package invariant failed. | "This feature is not available in this build. Ask an admin to install or update it." |
| `E901` | any unmapped error during migration | Legacy fallback. | "Something went wrong. Try again, or share the error code with support." |

## Developer Diagnostics

Every catalog error should be loggable with technical context:

```js
logChannelServerMessage('channels.twitter', 'send.failed', {
  code: 'E402',
  developerMessage: 'Twitter/X send requires a message body',
  connectorId: 'twitter',
  channelId,
});
```

Diagnostics can include:

- `connectorId`
- `channelId`
- `action`
- `providerStatus`
- `providerCode`
- sanitized `providerMessage`
- `requestId` or `jobId`

Diagnostics must not include:

- access tokens
- refresh tokens
- passwords
- OAuth authorization codes
- full provider response bodies that may contain private data
- file contents

## Migration Plan

1. Add `lib/error-catalog.js` with ranges, constants, definitions, lookup
   helper, and `createCatalogError`.
2. Update `lib/app-error.js` to accept catalog codes without breaking existing
   `AppError(type, message, details)` callers.
3. Update server/RPC serialization so UI receives `details.userTitle`,
   `details.userMessage`, and `details.userAction` when present.
4. Migrate channel validation errors first: settings, send payloads, OAuth
   session errors, provider rate limits.
5. Update Settings UI alerts and channel status rendering to prefer catalog UI
   fields over raw `reason/message`.
6. Migrate workbook/formula visible failures next so cell error hints become
   actionable.
7. Keep `E901` as a temporary fallback and track unmapped errors in logs until
   the fallback volume is low.

## Acceptance Criteria

- New errors are declared in one catalog file before use.
- Each error has both a technical description and a user-facing action.
- UI never displays raw stack traces, token-exchange internals, package import
  errors, or provider response dumps.
- Channel Settings and OAuth flows display actionable text.
- Logs still contain enough sanitized detail for developers to debug.
- Tests cover catalog lookup, fallback behavior, and at least one migrated
  channel validation error.

