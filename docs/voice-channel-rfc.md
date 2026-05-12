# RFC: Voice Channel

| Field | Value |
| --- | --- |
| Status | Proposed, Twilio/Telnyx/Zadarma MVP partially implemented |
| Owner | MetaCells channels/runtime |
| Last updated | 2026-05-11 |
| Related setup doc | `docs/voice-channel-setup.md` |
| Primary code areas | `imports/api/channels/connectors/VOICE.js`, `imports/api/channels/server/handlers/voice.js`, `imports/api/channels/extensions/voice/formulas.js` |

## Summary

This RFC defines the MetaCells `voice` channel: a workbook-owned telephony
channel for SMS, outbound AI-assisted calls, inbound call handling, call
recordings, and human handoff.

The first workbook-facing formulas are:

```text
=new_phone(@country=optional) => @phone_number
=call(@phone, @task) => @call_result
=sms(@phone, @text) => @sms_result
=recording(@call) => @recording_url
```

The goal is to let a workbook provision or select a phone number, place an
AI-assisted phone call, send SMS, receive structured call/SMS results, and use
those results in downstream cells, automations, and human review flows.

This document defines the product/runtime contract. Implementation details that
are already operational are called out explicitly; everything else is a target
contract.

## Current State

The first MVP exists for:

- `=sms(...)`
- `=call(...)`
- Twilio status callback ingestion
- Zadarma PBX notification ingestion
- Telnyx Call Control event ingestion
- Telnyx outbound PSTN leg plus OpenAI Realtime SIP leg bridging
- OpenAI `realtime.call.incoming` webhook handling
- transcript/result collection through the voice handler

The implementation can either speak task text directly through provider TTS
where supported, or bridge the call to OpenAI Realtime SIP and collect a
structured report from `submit_call_report`.

## Goals

- Provide durable workbook formulas for SMS and voice calls.
- Prevent duplicate external side effects on recompute.
- Keep provider credentials and runtime state scoped to configured channel
  instances.
- Normalize call, transcript, SMS, recording, and transfer events through
  `ChannelEvents`.
- Support provider-neutral workbook formulas with provider-specific channel
  settings.
- Support phone-number based human handoff before any embedded softphone work.
- Add billing preflight and usage ledger coverage before broad production use.

## Non-Goals

- Building a full SIP stack inside MetaCells.
- Replacing provider telephony APIs with local PBX ownership in v1.
- Making `call` a synchronous pure formula.
- Storing provider secrets in workbooks or workbook cells.
- Implementing direct Gemini SIP routing. Google telephony should be a separate
  provider mode through Conversational Agents if needed.
- Building native mobile softphone support in v1.

## Existing Architecture Fit

The owner should be the existing channel subsystem:

- connector definition: `apps/app/imports/api/channels/connectors/VOICE.js`
- server handler: `apps/app/imports/api/channels/server/handlers/voice.js`
- formula definitions: `apps/app/imports/api/channels/extensions/voice/formulas.js`
- webhook middleware: handler `createMiddleware()`, mounted through
  `createChannelExtensionMiddleware()`
- event persistence: `ChannelEvents` using the normalized channel event envelope

The implementation must follow the channel ownership rules in `apps/app/docs/channel-development-guide.md`:

- resolve workbook-driven behavior from the workbook owner's settings context
- store provider credentials and runtime state per configured channel instance
- do not use global `app_settings/default` as the source of truth for new behavior
- keep each account/phone-number configuration separated by concrete `channel.id`

## Design Principles

- Formulas describe intent; handlers own provider side effects.
- Channel settings are the source of truth for credentials, provider mode,
  default numbers, default voice/model, and compliance policy.
- Every external side effect needs an idempotency key and durable state record.
- Webhooks are accepted only after provider-specific signature verification.
- Workbook cells should display concise results; detailed transcripts,
  recordings, and provider payloads belong in channel events or artifacts.
- Provider adapters may differ internally, but workbook-facing result payloads
  should remain stable.

## Provider Model

The `voice` connector is provider-neutral at the formula level and
provider-specific in channel settings.

Supported and planned provider modes:

- `openai-sip`
  - inbound SIP calls are routed to OpenAI Realtime SIP
  - MetaCells receives OpenAI realtime webhooks and accepts/rejects calls
  - MetaCells monitors calls over Realtime WebSocket
- `twilio-media-streams`
  - MetaCells owns a bidirectional media bridge
  - useful when the telephony provider cannot route directly to OpenAI SIP
- `twilio-voice`
  - MetaCells uses Twilio APIs for number provisioning, SMS, and call setup
  - call media can still route to OpenAI SIP or a MetaCells media bridge
- `telnyx-call-control`
  - MetaCells starts the PSTN leg through Telnyx
  - after answer, MetaCells starts the OpenAI SIP leg and bridges legs with
    Telnyx Call Control
  - preferred MVP path for production phone-leg tests
- `zadarma-callback`
  - MetaCells starts outbound calls through Zadarma callback API
  - PBX/SIP routing can forward the answered leg to MetaCells SIP/OpenAI SIP
- `google-conversational-agents`
  - future option for Google Cloud Dialogflow/Conversational Agents telephony
  - not equivalent to a direct Gemini SIP endpoint

Provider settings should include:

```json
{
  "provider": "openai-sip",
  "defaultCountry": "US",
  "defaultModel": "gpt-realtime",
  "defaultVoice": "marin",
  "defaultInstructions": "You are a concise voice agent for this workbook.",
  "openaiProjectId": "proj_...",
  "openaiWebhookSecret": "...",
  "openaiApiKeyRef": "server-env-or-secret-ref",
  "sipDestinationUri": "sip:proj_...@sip.api.openai.com;transport=tls",
  "smsProvider": "twilio",
  "twilioAccountSid": "...",
  "twilioAuthTokenRef": "server-env-or-secret-ref",
  "allowedCountries": ["US", "GB", "FI"],
  "maxCallDurationSeconds": 600,
  "recordTranscripts": true
}
```

Secrets must not be stored directly in workbook cells. Use channel settings or server-side secret references.

## Decision Record

| Decision | Current direction |
| --- | --- |
| Formula names | Lower-case user-facing aliases, upper-case canonical engine names acceptable |
| Named args | Engine-level support preferred; MVP may use positional args/options object |
| Provider routing | Provider-neutral formulas, provider-specific channel settings |
| Handoff V1 | Transfer to verified user phone, not embedded softphone |
| Recording storage | Copy provider recording into MetaCells artifact storage |
| Public result detail | Cell shows concise status; channel events/artifacts hold full detail |
| Billing | Preflight minimum balance before provider side effects |

## Formula Naming

The user-facing proposal uses lower-case formulas because they read like actions:

```text
=new_phone(...)
=call(...)
=sms(...)
```

The engine may register canonical upper-case names as aliases:

```text
=NEW_PHONE(...)
=CALL(...)
=SMS(...)
```

Autocomplete and docs should show the lower-case spellings if this product direction is accepted. The formula engine must remain the authoritative parser; do not add an independent argument parser for this channel.

## Named Argument Notation

The signatures use `@name` as RFC notation for named arguments. Current workbook `@name` syntax also means named cell or cell mention, so implementation has two acceptable paths:

1. add engine-level named argument support once, then use:

```text
=new_phone(@country="US")
=call(@phone=A2, @task=B2)
=sms(@phone=A2, @text=B2)
```

2. ship an MVP using positional args or an options object:

```text
=new_phone("US")
=call(A2, B2)
=sms(A2, B2)
=new_phone({"country":"US"})
=call({"phone":A2,"task":B2})
```

The final implementation should not create a voice-specific syntax parser.

## Formula: `new_phone`

### Signature

```text
=new_phone(@country=optional) => @phone_number
```

### Purpose

Provision a new phone number or return an available configured phone number for the workbook owner.

### Inputs

- `country`
  Optional ISO 3166-1 alpha-2 country code. If omitted, use the voice channel `defaultCountry`.

Future optional inputs:

- `area_code`
- `capabilities`: `["voice", "sms"]`
- `label`
- `reuse`: `true|false`

### Return Value

The cell should display the E.164 phone number, for example:

```text
+14155550123
```

The structured payload should include:

```json
{
  "type": "voice.phone_number",
  "phoneNumber": "+14155550123",
  "country": "US",
  "provider": "twilio",
  "channelId": "voice-main",
  "externalNumberId": "PN...",
  "capabilities": ["voice", "sms"],
  "status": "active",
  "createdAt": "2026-04-24T00:00:00.000Z"
}
```

### Semantics

- Idempotency should be explicit. Recompute must not accidentally buy a new phone number.
- MVP behavior should default to reusing the first active configured number for the owner and country.
- Number purchase should require either:
  - a channel setting that permits auto-provisioning, or
  - a human confirmation through the existing action request flow.
- Regulatory requirements, address verification, and country-specific compliance belong to the provider adapter and setup docs.

## Formula: `call`

### Signature

```text
=call(@phone, @task) => @call_result
```

### Purpose

Place an outbound voice call to `phone`, have an AI voice agent complete `task`, and return a structured result extracted from the conversation.

### Inputs

- `phone`
  E.164 number or a `voice.phone_number` payload.
- `task`
  Natural-language instruction for the agent. This is not the whole system prompt; it is the call-specific objective.

Future optional inputs:

- `from`
  Specific owned phone number to call from.
- `schema`
  JSON schema for the result the agent should collect.
- `voice`
  Provider voice id.
- `model`
  Realtime model id.
- `timeout`
  Max call duration.
- `language`
  Preferred spoken language.
- `consent_message`
  Required notice for recording/transcription if configured.

### Return Value

The displayed value should be a concise status/result summary.

The structured payload should include:

```json
{
  "type": "voice.call_result",
  "callId": "call_...",
  "status": "completed",
  "outcome": "qualified|not_qualified|no_answer|busy|failed|needs_followup",
  "summary": "The recipient confirmed availability next Tuesday after 14:00.",
  "result": {
    "available": true,
    "preferredTime": "2026-04-28T14:00:00+03:00",
    "notes": "Asked to receive SMS confirmation."
  },
  "transcript": [
    {
      "role": "assistant",
      "text": "Hi, I am calling about...",
      "at": "2026-04-24T12:00:01.000Z"
    },
    {
      "role": "callee",
      "text": "Tuesday afternoon works.",
      "at": "2026-04-24T12:00:09.000Z"
    }
  ],
  "startedAt": "2026-04-24T12:00:00.000Z",
  "endedAt": "2026-04-24T12:02:17.000Z",
  "durationSeconds": 137,
  "provider": "openai-sip",
  "channelId": "voice-main",
  "eventsViewUrl": "/channel-events/..."
}
```

### Execution Semantics

`call` is a durable external action and should not be treated as a synchronous pure formula.

Expected lifecycle:

1. formula evaluation validates inputs and resolves the owner-scoped voice channel
2. backend runs call safety preflight before any provider side effect
3. backend creates a durable call action/run with an idempotency key derived from source version and normalized args
4. cell enters pending state with status such as `Calling...`
5. provider adapter initiates the call
6. realtime events, transcripts, and tool calls are written as channel events
7. agent produces a final structured result
8. cell receives an async completion patch with the result payload

Recompute must not place another call unless the formula source or explicit invocation identity changes. This should follow the existing async formula and runtime patch discipline.

### Call Safety Preflight

Before placing any outbound phone call, MetaCells must review the call task,
resolved context, and destination metadata for abuse and policy risk. The call
must not reach Telnyx/Twilio/Zadarma/OpenAI until this gate returns `allow`.

This follows the common pattern used by communications and AI platforms:

- classify the user-provided task and any prompt/context that will be sent to
  the agent
- apply deterministic blocks for clearly disallowed categories
- use a safety classifier or moderation model for ambiguous language
- return one of `allow`, `block`, or `needs_review`
- persist the decision and reason for audit/debugging
- avoid logging raw sensitive content beyond the retention policy

The preflight should block or require review for at least:

- harassment, threats, hate, or insulting/abusive call tasks
- scams, phishing, impersonation, social engineering, or credential collection
- fraud, debt-collection pressure, extortion, or deceptive commercial claims
- illegal goods/services or instructions to evade law or platform policy
- unsolicited sensitive-data collection, including passwords, payment card data,
  one-time codes, government IDs, or health/legal/financial details without an
  approved workflow
- spam-like bulk outreach, robocalling, or calls lacking an allowed business
  purpose/consent basis
- sexual content, self-harm escalation, or other categories that require a
  specialized safety flow instead of an autonomous call

The normalized result should look like:

```json
{
  "type": "voice.call_safety_review",
  "decision": "allow|block|needs_review",
  "categories": ["fraud", "harassment"],
  "reason": "Task asks the agent to pressure the recipient for a one-time code.",
  "reviewer": "policy-classifier:v1",
  "createdAt": "2026-05-11T12:00:00.000Z"
}
```

If blocked, `=call` should fail before provider calls with a stable status such
as `blocked_by_safety_policy`, and the cell should show a concise explanation.
If `needs_review`, the action should either create a human approval request or
return `needs_safety_review`, depending on workspace policy.

Implementation notes:

- run this after resolving formula args and `@@` knowledgebase allowlists, but
  before creating any telephony provider call
- include the call-specific task, channel default instructions, resolved
  knowledge keys/labels, campaign metadata, caller id, destination country, and
  workspace compliance settings in the review input
- keep policy rules versioned so decisions can be audited later
- add tenant/workspace allowlists only for reviewed business workflows, not for
  arbitrary bypasses
- rate-limit repeated blocked attempts and emit an operational/audit event

### Prompt Contract

The call-specific `task` should be composed with channel-level instructions:

```text
System: channel defaultInstructions
Task: formula @task
Context: workbook/cell context allowed by the runtime
Output: return JSON matching the result schema when provided
```

The agent must be instructed to:

- identify itself according to configured policy
- stay within the task
- ask clarifying questions only if needed
- summarize final result in structured form
- stop or transfer when safety or consent policy requires it

### Completion Transcript Contract

When a call ends, MetaCells must retrieve and persist the full conversation
transcript from OpenAI, not only the final structured `submit_call_report`
payload.

The completed call result should include:

- the concise summary/result for cell display
- the structured report returned by the agent
- the full turn-by-turn transcript as text
- transcript metadata such as speaker role, timestamp/order, and source event id
- a channel-event or artifact link for reviewing the complete conversation

For OpenAI Realtime SIP mode, the backend should collect transcript deltas during
the call and reconcile them at call close with the final OpenAI session/call
state where available. The final persisted transcript should be stable enough
for downstream formulas and review workflows, even if partial realtime transcript
events arrived out of order or the call ended before the agent submitted a final
report.

If the provider/OpenAI call closes before a complete transcript can be fetched,
the call result should explicitly mark transcript status:

```json
{
  "transcriptStatus": "complete|partial|unavailable",
  "transcript": [
    {
      "role": "assistant",
      "text": "Hi, I am calling about...",
      "at": "2026-05-11T12:00:01.000Z",
      "sourceEventId": "evt_..."
    }
  ]
}
```

Transcript retention must follow the channel retention policy and recording
consent settings.

### Call Knowledgebase Tool

OpenAI Realtime calls should support a MetaCells-owned tool that lets the agent
read approved workbook context during the conversation. This is needed for calls
where many recipients share live facts such as appointment slots, product stock,
pricing, delivery windows, policy text, or per-campaign instructions.

The task text can opt into this context by mentioning workbook cells with a
knowledgebase marker, for example:

```text
=call(A2, "Call this customer about booking. Use @@B4 for available times and @@C8 for current stock.")
```

`@@cell` means: expose the current value of that workbook cell to the call
knowledgebase, but do not inline all data into the initial prompt unless the
prompt builder decides it is small and safe. During the call, the agent can ask
for the current value through a tool.

Add an OpenAI Realtime tool similar to:

```json
{
  "name": "get_call_knowledge",
  "description": "Read approved live workbook context for this call, such as values referenced by @@cell mentions in the call task.",
  "parameters": {
    "type": "object",
    "properties": {
      "key": {
        "type": "string",
        "description": "The approved knowledge key, for example @@B4 or an alias exposed in the call setup."
      },
      "reason": {
        "type": "string",
        "description": "Why the agent needs this value for the current conversation."
      }
    },
    "required": ["key", "reason"],
    "additionalProperties": false
  }
}
```

Backend behavior:

1. parse `@@cell` / `@@range` mentions from the call task using the workbook
   parser layer, not a voice-specific parser
2. resolve them against the active workbook, sheet, named cells, and permissions
3. create an allowlist of knowledge keys for that call action
4. expose only allowlisted keys to `get_call_knowledge`
5. return the current runtime value, display value, and basic metadata for the
   requested cell or range
6. record tool calls and responses as channel events for auditability

Example tool response:

```json
{
  "key": "@@B4",
  "kind": "cell",
  "sheetId": "sheet-1",
  "cellId": "B4",
  "displayValue": "Tuesday 14:00, Tuesday 16:00, Wednesday 10:00",
  "value": "Tuesday 14:00, Tuesday 16:00, Wednesday 10:00",
  "updatedAt": "2026-05-11T12:00:00.000Z"
}
```

Security and reliability rules:

- the model cannot request arbitrary cells; it can only request keys allowlisted
  from the call task or explicit formula options
- secrets, credentials, hidden/system cells, and disallowed sheets must not be
  exposed
- range responses need size limits and truncation metadata
- every tool call should be bounded by timeout and return a safe unavailable
  response instead of blocking the conversation
- values should be read from the server-side source/runtime state, not from an
  untrusted browser snapshot

### Events

The voice channel should normalize events such as:

- `voice.call.started`
- `voice.call.ringing`
- `voice.call.answered`
- `voice.transcript.delta`
- `voice.transcript.final`
- `voice.knowledge.requested`
- `voice.knowledge.returned`
- `voice.agent.result`
- `voice.call.completed`
- `voice.call.failed`
- `voice.call.hangup`
- `voice.call.transferred`

These should use the existing `ChannelEvents` model, with call-specific data under `data`.

## Formula: `sms`

### Signature

```text
=sms(@phone, @text) => @sms_result
```

### Purpose

Send an SMS to a phone number from the configured voice/SMS channel.

### Inputs

- `phone`
  E.164 phone number.
- `text`
  SMS body.

Future optional inputs:

- `from`
- `media`
- `schedule_at`
- `allow_unicode`
- `max_segments`

### Return Value

The displayed value should be delivery status, for example:

```text
sent
```

The structured payload should include:

```json
{
  "type": "voice.sms_result",
  "messageId": "sms_...",
  "status": "queued|sent|delivered|failed",
  "to": "+14155550123",
  "from": "+14155550100",
  "text": "Thanks, confirming Tuesday at 14:00.",
  "provider": "twilio",
  "channelId": "voice-main",
  "createdAt": "2026-04-24T12:04:00.000Z",
  "deliveredAt": ""
}
```

### Execution Semantics

`sms` is also a durable external action. It must use idempotency protection so recompute does not send duplicate messages.

Delivery callbacks should update channel events and, when possible, update the original formula result status.

## Inbound Calls

This RFC focuses on workbook formulas, but the channel must also support inbound calls.

For `openai-sip`, the expected flow is:

1. external SIP provider routes the owned phone number to OpenAI SIP
2. OpenAI sends `realtime.call.incoming` webhook to MetaCells
3. voice handler verifies the webhook signature
4. handler resolves the concrete voice channel and routing policy
5. handler accepts or rejects the call with provider instructions
6. handler monitors the call over Realtime WebSocket
7. transcripts and final summaries are stored as channel events

Inbound routing settings should include:

```json
{
  "inboundPolicy": "answer|reject|business_hours|forward",
  "defaultInboundInstructions": "Ask what the caller needs and produce a structured summary.",
  "routeToWorkbookId": "",
  "routeToAutomationId": "",
  "fallbackTransferUri": "tel:+14155550199"
}
```

## User Phone For Human Handoff

MetaCells should support a verified user phone number that can receive human handoff calls from AI voice flows.

### Product Flow

In application settings, the user can add a personal handoff phone number:

1. user enters an E.164 phone number
2. backend sends an SMS verification code through the configured voice/SMS provider
3. user enters the code
4. backend stores the number as verified for that user
5. voice calls may transfer to that verified number when policy and agent instructions allow it

### Data Model

Store verified handoff numbers outside workbook cells. A minimal record should include:

```json
{
  "userId": "user_...",
  "phoneNumber": "+358...",
  "verified": true,
  "verifiedAt": "2026-05-11T00:00:00.000Z",
  "verificationProvider": "telnyx",
  "label": "Mobile",
  "handoffEnabled": true,
  "createdAt": "2026-05-11T00:00:00.000Z",
  "updatedAt": "2026-05-11T00:00:00.000Z"
}
```

Verification codes must be hashed, short-lived, rate-limited, and scoped to a single phone number and user. SMS verification attempts should be logged as channel events or operational audit events without storing the plain code.

### Policy

- Only verified numbers can receive automatic AI handoff.
- Team workbooks need an explicit owner/assignee rule for selecting the handoff user.
- If no verified user phone is available, the agent should return a structured `handoff_unavailable` result instead of pretending to transfer.
- The first version should avoid arbitrary transfer destinations supplied by workbook cells.

## Human Handoff V1

The first handoff version should transfer to the verified phone number of the workbook owner or selected user. It should not require an embedded softphone.

### Agent Tool

Add an OpenAI Realtime tool:

```json
{
  "name": "transfer_to_user",
  "description": "Request transfer to a verified human user when the caller asks for a person or the task requires human approval.",
  "parameters": {
    "type": "object",
    "properties": {
      "reason": { "type": "string" },
      "priority": { "type": "string", "enum": ["normal", "urgent"] }
    },
    "required": ["reason"],
    "additionalProperties": false
  }
}
```

Add a second OpenAI Realtime tool for prompt-driven call completion:

```json
{
  "name": "end_call",
  "description": "End the live phone call after the task is complete, the callee asks to stop, or the prompt-specific end condition is satisfied.",
  "parameters": {
    "type": "object",
    "properties": {
      "reason": { "type": "string" },
      "outcome": { "type": "string" }
    },
    "required": ["reason"],
    "additionalProperties": false
  }
}
```

The call instructions should tell the agent:

```text
If the caller asks for a human, asks for a manager, becomes frustrated, asks about pricing/legal/approval-sensitive details, or the task cannot be completed autonomously, call transfer_to_user. Do not promise that transfer happened unless the tool succeeds.
If the task is complete or the caller asks to stop, call submit_call_report, then call end_call.
```

### Backend Behavior

When the model calls `transfer_to_user`:

1. backend checks call state and handoff policy
2. backend resolves the verified user phone number
3. backend transfers the live call to `tel:<verified-number>`
4. backend records `voice.call.transfer_requested`, `voice.call.transferred`, or `voice.call.transfer_failed`
5. formula result includes transfer metadata

For Telnyx Call Control, the preferred implementation is provider-side transfer or bridge using the stored `telnyxCallControlId`. OpenAI SIP also supports REFER-style redirect, but the Telnyx path keeps carrier state, billing, and events under the same provider adapter.

When the model calls `end_call`, backend should hang up the Telnyx live phone leg
and, when available, the OpenAI SIP leg. The formula record should include
`systemEvents` entries for `transfer_to_user`, `end_call`, and failed tool actions
so a cell can show operational call log items alongside the final report.

### Result Shape

```json
{
  "type": "voice.call_result",
  "status": "transferred",
  "outcome": "transferred_to_user",
  "handoff": {
    "requested": true,
    "reason": "Caller requested a human.",
    "targetUserId": "user_...",
    "targetPhoneLast4": "1719",
    "transferredAt": "2026-05-11T00:00:00.000Z"
  }
}
```

## Formula: `recording`

### Signature

```text
=recording(@call) => @recording_url
```

### Purpose

Return a durable MetaCells link to the MP3 recording for a completed or in-progress `call` result.

### Recording Policy

The Telnyx provider should start recording by default for voice calls when recording is enabled in channel settings:

- format: `mp3`
- channels: `dual`
- retention: configured by workspace/account policy
- storage: copy from provider URL into MetaCells artifact storage

Provider URLs should not be treated as permanent. Telnyx recording URLs may be temporary, so MetaCells should download the file after the `call.recording.saved` webhook and store it as an artifact.

### Return Value

If the recording is ready, display and return a MetaCells artifact URL:

```text
/artifacts/voice-recordings/...
```

The structured payload should include:

```json
{
  "type": "voice.recording",
  "status": "ready",
  "callActionId": "voice:doc:sheet:G6:call",
  "recordingId": "rec_...",
  "artifactId": "artifact_...",
  "format": "mp3",
  "channels": "dual",
  "durationMillis": 60000,
  "downloadUrl": "/artifacts/...",
  "createdAt": "2026-05-11T00:00:00.000Z"
}
```

If the file is not ready, the formula should return `recording_pending`. If recording was disabled or the call did not reach an answerable state, return `no_recording`.

### Implementation Notes

- Start recording after the PSTN leg is answered, using the provider call control id.
- Handle `call.recording.saved` and `call.recording.error` webhooks.
- Download the provider file server-side with provider credentials.
- Store artifact metadata on the original `voice_formula_state.record.recording`.
- `recording(call_cell)` should accept either a call result object or a reference to the cell containing one.
- Recompute must not restart recording or redownload the same provider recording unless explicitly expired or missing.

## Billing

Voice calls must participate in MetaCells billing the same way generated media does: the user needs a minimum available balance before the side effect starts, and completed usage should create ledger entries.

### Preflight Gate

Before placing an outbound `=call`, the backend must check:

- user is authenticated and billable
- billing enforcement policy
- available prepaid balance plus allowed overdraft
- estimated minimum cost for the call scenario

If the account does not satisfy the threshold, `=call` should fail before any Telnyx/OpenAI API call with `billing-insufficient-balance` and a top-up path.

The initial threshold can be conservative, for example:

```text
VOICE_CALL_MIN_BALANCE_CENTS=100
```

This avoids starting calls that can immediately run out of balance. The threshold should be configurable separately from text/image/video thresholds because calls have unpredictable duration and multiple providers.

### Usage Ledger

The call usage record should include:

- Telnyx PSTN duration and provider cost when known
- OpenAI Realtime model/session usage when known
- recording storage/download cost if billable
- transfer leg duration if handoff creates a second billable leg
- formula action id and provider call ids for idempotency

Ledger entries should use stable idempotency keys:

```text
voice-call:<billingAccountId>:<actionId>:<providerEventId>
voice-recording:<billingAccountId>:<recordingId>
```

### Billing Open Questions

- Whether to reserve balance at call start and release unused hold at hangup, or only enforce a minimum threshold and debit final usage.
- Whether Telnyx costs should be debited from MetaCells prepaid balance when Telnyx already bills the platform account postpaid.
- Whether handoff-to-user minutes should be billed differently from AI-agent minutes.

## Embedded Softphone

Embedded softphone is not required for handoff v1. It is a later phase that lets a user receive calls inside the MetaCells web, desktop, or mobile app.

### Telnyx SDK Surface

Telnyx provides WebRTC SDKs for:

- web JavaScript / React
- iOS
- Android
- React Native / Flutter

These SDKs cover browser/mobile calling, mute/hold, DTMF, audio device handling, push notifications, and mobile OS integrations such as iOS CallKit and Android audio focus/background handling.

### Architecture

The softphone path needs additional backend services:

1. create/manage Telnyx SIP credential connections or client credentials per user/device
2. issue short-lived WebRTC tokens without exposing provider API keys
3. track user/device availability
4. ring available devices on handoff
5. accept/decline from client
6. bridge the WebRTC leg to the existing PSTN call
7. handle missed call, timeout, fallback to phone transfer
8. manage mobile push notifications for app-background ringing

### Complexity By Platform

- Web: medium. A web softphone MVP is realistic first because the JavaScript SDK can live in the app UI and does not require push/CallKit for foreground tests.
- Desktop: medium-high. If Tauri WebView WebRTC behavior is stable for target OS versions, it can reuse the web SDK. Native audio device permissions, background behavior, and packaging need verification.
- iOS: high. Production quality requires PushKit/CallKit style incoming-call UX, APNS integration, background constraints, and careful App Store review behavior.
- Android: high. Requires foreground/background service handling, FCM push, audio focus, Bluetooth/headset handling, and OEM-specific lifecycle testing.

### Recommended Phasing

1. V1: transfer to verified user phone number.
2. V2: web-only softphone behind a feature flag for foreground browser sessions.
3. V3: desktop softphone if Tauri WebRTC is stable enough in verification.
4. V4: native mobile softphone with push and OS call UI.

## Security And Compliance

The voice channel touches sensitive surfaces:

- phone numbers
- call transcripts
- SMS content
- provider credentials
- webhook signatures
- potentially regulated recording/consent flows

Required rules:

- verify all provider webhooks before processing
- run call safety preflight before every outbound call side effect
- store secrets in server-side configuration or secret references, not cells
- redact phone numbers in operational logs where practical
- make transcript recording configurable per channel
- expose retention controls for transcripts and SMS bodies
- require confirmation for phone number purchase unless explicitly enabled
- document country-specific limitations before enabling provisioning

## Required Environment Variables

Exact names may change during implementation, but the runtime needs explicit server-side configuration for each provider.

OpenAI Realtime SIP mode:

```text
OPENAI_API_KEY
OPENAI_WEBHOOK_SECRET
OPENAI_PROJECT_ID
METACELLS_PUBLIC_BASE_URL
```

Twilio number/SMS/call mode:

```text
TWILIO_ACCOUNT_SID
TWILIO_AUTH_TOKEN
TWILIO_WEBHOOK_AUTH_TOKEN
TWILIO_FROM_NUMBER
METACELLS_PUBLIC_BASE_URL
```

Telnyx Call Control mode:

```text
METACELLS_VOICE_CALLS_ENABLED=1
TELNYX_API_KEY
TELNYX_CONNECTION_ID
TELNYX_FROM_NUMBER
TELNYX_SMS_FROM_NUMBER
TELNYX_PUBLIC_KEY
METACELLS_VOICE_SIP_DESTINATION_URI
METACELLS_PUBLIC_BASE_URL
```

Zadarma callback/PBX mode:

```text
ZADARMA_API_KEY
ZADARMA_API_SECRET
ZADARMA_SIP_ID
ZADARMA_FROM_NUMBER
METACELLS_PUBLIC_BASE_URL
```

## User-Facing Examples

Provision or reuse a number:

```text
=new_phone()
=new_phone(@country="US")
```

Call a customer and collect a structured answer:

```text
=call(@phone=A2, @task="Call this lead, confirm whether they want a demo this week, and return available times.")
```

Send an SMS follow-up:

```text
=sms(@phone=A2, @text="Thanks. Confirming our demo for Tuesday at 14:00.")
```

Use the call result downstream:

```text
=IF(B2.outcome="qualified", sms(A2, "Thanks, sending the invite now."), "")
```

The exact object-field access syntax is outside this RFC and should follow the workbook result/payload conventions already used by other async formulas.

## Implementation Outline

1. Add `voice` connector definition with capabilities:
   - `test`
   - `send`
   - `receive`
   - `normalizeEvent`
   - `actions: ["provision_phone", "call", "sms", "hangup", "transfer"]`
2. Add `voice` server handler with provider adapters.
3. Add `createMiddleware()` routes for webhooks:
   - `/channels/voice/openai/webhook`
   - `/channels/voice/twilio/status`
   - `/channels/voice/twilio/sms`
   - `/channels/voice/telnyx/status`
   - `/channels/voice/zadarma/status`
4. Add formula definitions under `channels/extensions/voice/formulas.js`.
5. Add durable call and SMS execution records, either through the existing jobs/runtime layer or a voice-specific table behind the handler contract.
6. Store call/SMS lifecycle events in `ChannelEvents`.
7. Publish websocket updates for pending formula completions using existing async runtime patch contracts.
8. Add call safety preflight for outbound call tasks before provider side effects.
9. Add Settings UI fields for provider, phone numbers, default prompt, model, voice, and retention policy.
10. Add setup docs for OpenAI SIP and Twilio/SIP provider routing.
11. Add verified user phone settings with SMS code confirmation for human handoff.
12. Add Telnyx recording start/saved/error handling and artifact download.
13. Add `recording(call_cell)` formula materialization.
14. Add voice billing preflight, usage metering, and ledger debits.
15. Add `transfer_to_user` agent tool and Telnyx phone-transfer flow.
16. Evaluate Telnyx WebRTC softphone as a separate feature flag after phone-transfer v1.

## Tests

Minimum test coverage:

- connector definition validation
- formula argument normalization
- idempotency key generation for `call` and `sms`
- no duplicate call/SMS on recompute with same source version
- call safety preflight blocks abusive, scam, phishing, credential-collection,
  and spam-like tasks before any provider API call
- call safety preflight can return `needs_review` without starting the call
- webhook signature verification failures
- OpenAI `realtime.call.incoming` normalization
- call result payload conversion to cell result
- SMS status callback updates
- owner-scoped channel resolution
- SMS verification code send/confirm/rate-limit behavior
- billing preflight blocks provider calls when balance is insufficient
- recording webhook downloads an MP3 artifact once and `recording(call_cell)` returns it
- transfer tool resolves only verified user phones
- transfer failure is persisted without losing the original call result

Integration tests should use mocked provider adapters. Real SIP/provider tests should stay as opt-in operational checks.

## Open Questions

- Should phone number provisioning be a formula at all, or should `new_phone` only select from pre-provisioned numbers unless confirmed?
- Should the public names be lower-case action formulas or upper-case formula names with lower-case aliases?
- Should `call` return the full transcript by default, or only a summary plus a link to channel events?
- What is the default retention policy for transcripts and SMS bodies?
- Should outbound calls always require human confirmation in shared/team workbooks?
- Which object-field access syntax should downstream formulas use for structured call results?
- Should call result schemas be explicit JSON schemas, inferred from task text, or both?
- Which user should receive handoff in shared workbooks: owner, active editor, assigned operator, or explicit formula option?
- Should voice calls reserve balance upfront, or only require a minimum balance and debit final usage?
- Should recordings be enabled by default for all calls, or require channel-level consent configuration first?
- Should mobile softphone be native Telnyx SDKs or a React Native/Flutter wrapper if the mobile app stack changes?
