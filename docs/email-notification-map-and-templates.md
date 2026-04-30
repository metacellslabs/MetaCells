# Email Notification Map And Templates

## Goal

Prepare the `apps/app` email surface for registered users before delivery
credentials are available. This document maps the code places where email should
be emitted, defines the template catalog, and records the integration shape to
use when credentials are provided.

## Delivery Boundary

- Email is for registered app users only, using `AppUsers.email`.
- Credentials must come from environment variables or mounted secrets, never from
  repository files.
- Runtime handlers should enqueue email work and continue; they should not block
  auth, billing, OAuth, workbook, schedule, or action-request flows on provider
  latency.
- Templates must be rendered from structured variables, not string-built inside
  feature handlers.
- User-facing messages should avoid secrets, OAuth tokens, prompts, workbook
  cell contents, raw errors, and provider payloads.

Implemented server files:

- `apps/app/imports/api/email/index.js`
- `apps/app/imports/api/email/templates.js`
- `apps/app/imports/api/email/render.js`
- `apps/app/imports/api/email/sender.js`
- `apps/app/tests/email-notifications.test.mjs`

Implemented persistent models:

- `email_notifications`: durable enqueue/dedupe/status records.
- `email_events`: append-only audit of queue, skip, send, and failure outcomes.

Implemented server API:

```js
import { enqueueEmailNotification } from '../email/index.js';

await enqueueEmailNotification({
  templateId: 'billing.balance.low',
  userId,
  dedupeKey: `billing.balance.low:${accountId}:${day}`,
  variables: {
    balance,
    threshold,
    billingUrl,
  },
});
```

`enqueueEmailNotification()` resolves the registered user from `AppUsers`,
applies safe default variables such as `userName`, `appUrl`, `settingsUrl`,
`billingUrl`, and `supportEmail`, renders the template, writes
`email_notifications`, and enqueues the `email.send` durable job when
`METACELLS_EMAIL_ENABLED=true`.

The only RPC method exposed to clients is `email.listTemplates`; enqueue/send is
server-only so users cannot use the app RPC surface as a mail relay.

Recommended env names:

- `METACELLS_EMAIL_ENABLED=false`
- `METACELLS_EMAIL_PROVIDER=smtp`
- `METACELLS_EMAIL_FROM="MetaCells <notifications@metacells.dev>"`
- `METACELLS_EMAIL_REPLY_TO=support@metacells.dev`
- `METACELLS_EMAIL_PUBLIC_APP_URL=https://app.metacells.dev`
- `METACELLS_EMAIL_SMTP_HOST=`
- `METACELLS_EMAIL_SMTP_PORT=587`
- `METACELLS_EMAIL_SMTP_USER=`
- `METACELLS_EMAIL_SMTP_PASSWORD=`
- `METACELLS_EMAIL_SMTP_SECURE=false`
- `METACELLS_EMAIL_SMTP_STARTTLS=true`

## Primary Send Points

### 1. Welcome After First Registration

- code: `apps/app/imports/api/auth/index.js`
- current event: `upsertGoogleUser()` inserts a new `AppUsers` row when no user
  exists.
- send when: `existing` is false and the Google email is verified.
- recipient: new user.
- template: `user.welcome`.
- dedupe key: `user.welcome:{userId}`.
- why: confirms account creation and gives the user a stable way back to the app.

### 2. First Successful Sign-In Follow-Up

- code: `apps/app/imports/api/auth/server.js`
- current event: Google callback exchanges tokens, fetches profile, upserts user,
  and issues the app session.
- send when: first sign-in has completed successfully. This can use the same
  underlying `user.welcome` notification as registration.
- recipient: signed-in user.
- template: `user.welcome`.
- dedupe key: `user.welcome:{userId}`.
- why: sending after session issuance avoids welcoming users whose OAuth callback
  failed before the app session was created.

### 3. Pending Action Request

- code: `apps/app/imports/api/actions/index.js`
- current event: `ensureActionRequest()` creates `ActionRequests`, deliveries,
  websocket events, and mobile push.
- send when: a request is created with `status=pending` or
  `status=partially-approved`, especially when mobile push is unavailable.
- recipient: target users resolved from `targetUserIds`.
- template: `action.request.pending`.
- dedupe key: `action.request.pending:{requestId}:{userId}`.
- why: approval and interaction requests are time-sensitive and already have a
  durable delivery concept.

### 4. Action Request Resolved

- code: `apps/app/imports/api/actions/index.js`
- current event: action requests are updated to confirmed, cancelled, or failed
  and publish `actions.request.updated`.
- send when: a request reaches a terminal user decision and the requesting owner
  is different from the actor, or when the request belongs to a scheduled or
  automation workflow.
- recipient: request owner.
- template: `action.request.resolved`.
- dedupe key: `action.request.resolved:{requestId}:{status}`.
- why: the owner needs an asynchronous trail when work continues away from the
  active browser session.

### 5. Scheduled Automation Needs Confirmation

- code: `apps/app/imports/api/schedules/index.js`
- current event: scheduled invocation creates or links an action request and
  stores a `ScheduledRuns` record with `status=awaiting_confirmation`.
- send when: a scheduled run is blocked on confirmation.
- recipient: schedule owner.
- template: `schedule.confirmation.required`.
- dedupe key: `schedule.confirmation.required:{scheduledRunId}`.
- why: scheduled jobs can fire while the user is not in the app.

### 6. Scheduled Automation Failed

- code: `apps/app/imports/api/schedules/index.js`
- current event: `ScheduledRuns` moves to `status=failed`.
- send when: a scheduled invocation fails after execution starts or after a
  confirmed action request.
- recipient: schedule owner.
- template: `schedule.failed`.
- dedupe key: `schedule.failed:{scheduledRunId}`.
- why: silent scheduled failures break trust in automations.

### 7. Billing Top-Up Succeeded

- code: `apps/app/imports/api/billing/index.js`
- current event: Stripe checkout or auto top-up credits a user billing account.
- send when: `creditStripeCheckoutSession()` or
  `creditStripeAutoTopUpPaymentIntent()` creates a credit ledger entry.
- recipient: billing account user.
- template: `billing.topup.succeeded`.
- dedupe key: `billing.topup.succeeded:{ledgerEntryId}`.
- why: confirms prepaid balance changes without relying only on Stripe receipts.

### 8. Auto Top-Up Failed

- code: `apps/app/imports/api/billing/index.js`
- current event: auto top-up attempts update account state to failed.
- send when: an auto top-up payment intent fails or provider request fails.
- recipient: billing account user.
- template: `billing.auto_topup.failed`.
- dedupe key: `billing.auto_topup.failed:{attemptId}`.
- why: the user may soon hit billing enforcement and needs to fix payment.

### 9. Balance Too Low / Provider Call Blocked

- code: `apps/app/imports/api/billing/index.js`
- current event: `ensureSufficientBalance()` throws
  `billing-insufficient-balance` when enforcement is enabled.
- send when: a user is blocked and no low-balance email has been sent recently.
- recipient: billing account user.
- template: `billing.balance.low`.
- dedupe key: `billing.balance.low:{accountId}:{yyyy-mm-dd}`.
- why: a blocked AI run is a strong intent signal, but this must be rate-limited.

### 10. Channel OAuth Connected

- code: `apps/app/imports/api/channels/server/oauth-channel-state.js` and
  connector callback handlers under `apps/app/imports/api/channels/server/handlers/`.
- current event: `markOauthChannelConnected()` sets `authState=connected`.
- send when: a user-owned channel transitions from non-connected to connected.
- recipient: channel owner.
- template: `channel.connected`.
- dedupe key: `channel.connected:{channelId}:{oauthGrantId}`.
- why: confirms that outbound/inbound channel automations are now usable.

### 11. Channel OAuth Failed Or Disconnected

- code: `apps/app/imports/api/channels/server/oauth-channel-state.js` and
  connector callback handlers under `apps/app/imports/api/channels/server/handlers/`.
- current event: `markOauthChannelError()` sets `authState=error`.
- send when: OAuth callback, token refresh, or channel validation fails after a
  channel was created or previously connected.
- recipient: channel owner.
- template: `channel.connection_failed`.
- dedupe key: `channel.connection_failed:{channelId}:{errorFingerprint}:{yyyy-mm-dd}`.
- why: channel failures can stop automations that users expect to keep working.

### 12. Marketplace Automation Requires Channel Setup

- code: `apps/app/imports/api/hub/index.js` and mobile automation routes in
  `apps/app/server.js`.
- current event: `hub.resolveInstallRequiredChannels` returns required channel
  readiness, and mobile runs throw `mobile-automation-channel-setup-required`.
- send when: a user imports/runs an automation and required channels are missing
  or need OAuth.
- recipient: current user.
- template: `automation.channel_setup_required`.
- dedupe key: `automation.channel_setup_required:{userId}:{installationId}:{missingHash}`.
- why: mobile users need a recoverable web setup link when a workflow cannot run.

### 13. Hub Publish Submitted Or Failed

- code: `apps/app/imports/api/hub/index.js`
- current event: `hub.publishWorkbook`, `hub.publishVirtualFormula`,
  `hub.publishChannelPackage`, and related methods call Hub submission APIs.
- send when: a publish returns a submission/review record, or fails after the app
  has accepted a publish request.
- recipient: publishing user.
- templates: `hub.publish.submitted`, `hub.publish.failed`.
- dedupe keys:
  - `hub.publish.submitted:{submissionId}`
  - `hub.publish.failed:{userId}:{packageId}:{errorFingerprint}:{yyyy-mm-dd}`
- why: publishing is an asynchronous product workflow with review expectations.

### 14. Cell Debug Ticket Created

- code: `apps/app/imports/api/tickets/index.js`
- current event: `tickets.createCellDebugTicket` writes a ticket file.
- send when: a signed-in user creates a ticket.
- recipient: ticket creator.
- template: `support.ticket.created`.
- dedupe key: `support.ticket.created:{ticketId}`.
- why: confirms that support/debug information was received and provides the
  ticket id.

### 15. Long Automation Or Generated Artifact Completed

- code: `apps/app/imports/api/jobs/`, `apps/app/imports/api/files/`,
  `apps/app/imports/api/virtual-formulas/`, and mobile automation routes in
  `apps/app/server.js`.
- current event: durable jobs and mobile automation runs already persist status.
- send when: a user explicitly opts into completion emails, or a mobile-triggered
  automation finishes while the user is not active.
- recipient: job owner.
- templates: `automation.completed`, `automation.failed`.
- dedupe key: `automation.result:{runId}:{status}`.
- why: useful for long-running media, file, or external-channel workflows, but
  should be opt-in to avoid noisy mail.

## Template Catalog

### `user.welcome`

- subject: `Welcome to MetaCells`
- preheader: `Your account is ready.`
- variables: `userName`, `appUrl`, `settingsUrl`, `billingUrl`, `supportEmail`
- text:

```text
Hi {{userName}},

Welcome to MetaCells. Your account is ready.

Open MetaCells:
{{appUrl}}

Useful next steps:
- Connect an AI provider or use an available MetaCells-managed provider.
- Connect channels you want automations to use.
- Add prepaid balance if billing is enabled for your workspace.

Need help? Reply to this email or contact {{supportEmail}}.
```

### `action.request.pending`

- subject: `MetaCells needs your review: {{requestTitle}}`
- preheader: `Approve, cancel, or reply to continue the workflow.`
- variables: `userName`, `requestTitle`, `requestSummary`, `originLabel`,
  `actionUrl`, `expiresAt`
- text:

```text
Hi {{userName}},

MetaCells is waiting for your review.

Request: {{requestTitle}}
From: {{originLabel}}
Summary: {{requestSummary}}

Review it here:
{{actionUrl}}

{{#expiresAt}}This request is expected to expire at {{expiresAt}}.{{/expiresAt}}
```

### `action.request.resolved`

- subject: `Review {{requestStatus}}: {{requestTitle}}`
- preheader: `A MetaCells review request was updated.`
- variables: `userName`, `requestTitle`, `requestStatus`, `resolvedBy`,
  `resultSummary`, `actionUrl`
- text:

```text
Hi {{userName}},

The review request "{{requestTitle}}" was {{requestStatus}}.

Resolved by: {{resolvedBy}}
Result: {{resultSummary}}

Open the request:
{{actionUrl}}
```

### `schedule.confirmation.required`

- subject: `Scheduled MetaCells run needs confirmation`
- preheader: `A scheduled workflow is paused until you review it.`
- variables: `userName`, `scheduleLabel`, `dueAt`, `requestTitle`, `actionUrl`
- text:

```text
Hi {{userName}},

Your scheduled MetaCells run is paused until you confirm it.

Schedule: {{scheduleLabel}}
Due: {{dueAt}}
Request: {{requestTitle}}

Review it here:
{{actionUrl}}
```

### `schedule.failed`

- subject: `Scheduled MetaCells run failed: {{scheduleLabel}}`
- preheader: `A scheduled workflow could not complete.`
- variables: `userName`, `scheduleLabel`, `dueAt`, `statusText`, `runUrl`
- text:

```text
Hi {{userName}},

A scheduled MetaCells run could not complete.

Schedule: {{scheduleLabel}}
Due: {{dueAt}}
Status: {{statusText}}

Open the run:
{{runUrl}}
```

### `billing.topup.succeeded`

- subject: `MetaCells balance topped up`
- preheader: `{{amount}} was added to your prepaid balance.`
- variables: `userName`, `amount`, `balance`, `billingUrl`, `receiptUrl`
- text:

```text
Hi {{userName}},

Your MetaCells prepaid balance was topped up.

Amount added: {{amount}}
Current balance: {{balance}}

Billing:
{{billingUrl}}

{{#receiptUrl}}Receipt:
{{receiptUrl}}{{/receiptUrl}}
```

### `billing.auto_topup.failed`

- subject: `MetaCells auto top-up failed`
- preheader: `Please update billing to keep managed AI providers available.`
- variables: `userName`, `amount`, `failureSummary`, `billingUrl`
- text:

```text
Hi {{userName}},

MetaCells could not complete your automatic top-up.

Attempted amount: {{amount}}
Status: {{failureSummary}}

Update billing:
{{billingUrl}}
```

### `billing.balance.low`

- subject: `MetaCells balance is low`
- preheader: `Top up to keep managed AI provider calls running.`
- variables: `userName`, `balance`, `threshold`, `billingUrl`
- text:

```text
Hi {{userName}},

Your MetaCells prepaid balance is low.

Current balance: {{balance}}
Recommended minimum: {{threshold}}

Top up here:
{{billingUrl}}
```

### `channel.connected`

- subject: `{{channelLabel}} is connected to MetaCells`
- preheader: `Automations can now use this channel.`
- variables: `userName`, `channelLabel`, `connectorName`, `accountLabel`,
  `settingsUrl`
- text:

```text
Hi {{userName}},

{{channelLabel}} is connected to MetaCells.

Connector: {{connectorName}}
Account: {{accountLabel}}

Manage channels:
{{settingsUrl}}
```

### `channel.connection_failed`

- subject: `MetaCells could not connect {{channelLabel}}`
- preheader: `Reconnect the channel to keep automations working.`
- variables: `userName`, `channelLabel`, `connectorName`, `failureSummary`,
  `settingsUrl`
- text:

```text
Hi {{userName}},

MetaCells could not keep {{channelLabel}} connected.

Connector: {{connectorName}}
Status: {{failureSummary}}

Reconnect the channel:
{{settingsUrl}}
```

### `automation.channel_setup_required`

- subject: `Finish setup to run {{automationName}}`
- preheader: `This automation needs connected channels before it can run.`
- variables: `userName`, `automationName`, `missingChannels`, `setupUrl`
- text:

```text
Hi {{userName}},

{{automationName}} needs channel setup before it can run.

Required channels:
{{missingChannels}}

Finish setup:
{{setupUrl}}
```

### `hub.publish.submitted`

- subject: `Submitted to MetaCells Hub: {{itemTitle}}`
- preheader: `Your Hub submission is ready for review.`
- variables: `userName`, `itemTitle`, `itemType`, `submissionUrl`
- text:

```text
Hi {{userName}},

Your {{itemType}} was submitted to MetaCells Hub.

Title: {{itemTitle}}

Track the submission:
{{submissionUrl}}
```

### `hub.publish.failed`

- subject: `MetaCells Hub publish failed: {{itemTitle}}`
- preheader: `The app could not submit this item to Hub.`
- variables: `userName`, `itemTitle`, `itemType`, `failureSummary`, `retryUrl`
- text:

```text
Hi {{userName}},

MetaCells could not submit your {{itemType}} to Hub.

Title: {{itemTitle}}
Status: {{failureSummary}}

Try again:
{{retryUrl}}
```

### `support.ticket.created`

- subject: `MetaCells support ticket created: {{ticketId}}`
- preheader: `We received your debug report.`
- variables: `userName`, `ticketId`, `createdAt`, `supportEmail`
- text:

```text
Hi {{userName}},

We received your MetaCells debug report.

Ticket: {{ticketId}}
Created: {{createdAt}}

You can reply to this email with extra context. Support contact: {{supportEmail}}
```

### `automation.completed`

- subject: `MetaCells automation completed: {{automationName}}`
- preheader: `Your workflow has finished.`
- variables: `userName`, `automationName`, `resultSummary`, `runUrl`
- text:

```text
Hi {{userName}},

Your MetaCells automation completed.

Automation: {{automationName}}
Result: {{resultSummary}}

Open the result:
{{runUrl}}
```

### `automation.failed`

- subject: `MetaCells automation failed: {{automationName}}`
- preheader: `Your workflow could not complete.`
- variables: `userName`, `automationName`, `failureSummary`, `runUrl`
- text:

```text
Hi {{userName}},

Your MetaCells automation could not complete.

Automation: {{automationName}}
Status: {{failureSummary}}

Open the run:
{{runUrl}}
```

## Suggested Delivery Rules

- `user.welcome`: transactional, always on, no marketing unsubscribe.
- `billing.*`: transactional, always on while billing is enabled.
- `action.*` and `schedule.*`: transactional, user can choose immediate,
  digest, or off except for security/billing-critical messages.
- `channel.*`: transactional, rate-limit failures per channel.
- `automation.*`: opt-in or digest by default.
- `hub.*`: transactional for user-initiated publishes.

## Verification Plan

- Unit-test template rendering with missing optional variables.
- Unit-test dedupe keys per template.
- Unit-test that secrets and raw provider payloads are not included in template
  variables.
- Integration-test that enqueue failures do not break auth callback, action
  request creation, billing webhook handling, OAuth callback handling, or
  scheduled run resolution.
- Manual-test with a sandbox SMTP provider after credentials are configured.
