# Voice Channel RFC

## Scope And Purpose

This RFC defines a proposed `voice` channel for MetaCells and the first workbook-facing formulas:

```text
=new_phone(@country=optional) => @phone_number
=call(@phone, @task) => @call_result
=sms(@phone, @text) => @sms_result
```

The goal is to let a workbook provision or select a phone number, place an AI-assisted phone call, send SMS, and receive a structured result that can be used by downstream cells, automations, and human review flows.

This document defines the contract. It does not implement the formulas.

## Status

Proposed.

Implementation note, 2026-04-25: a Twilio MVP now exists for `sms` and `call`.
The `call` path can either speak the task text with TwiML or bridge Twilio to a
configured OpenAI Realtime SIP URI, accept the `realtime.call.incoming` webhook
with formula-specific instructions, monitor the Realtime event stream, collect
transcript events, and store a structured report from `submit_call_report`.

## Existing Architecture Fit

The owner should be the existing channel subsystem:

- connector definition: `apps/app/imports/api/channels/connectors/VOICE.js`
- server handler: `apps/app/imports/api/channels/server/handlers/voice.js`
- optional formulas: `apps/app/imports/api/channels/extensions/voice/formulas.js`
- webhook middleware: handler `createMiddleware()`, mounted through `createChannelExtensionMiddleware()`
- event persistence: `ChannelEvents` using the normalized channel event envelope

The implementation must follow the channel ownership rules in `apps/app/docs/channel-development-guide.md`:

- resolve workbook-driven behavior from the workbook owner's settings context
- store provider credentials and runtime state per configured channel instance
- do not use global `app_settings/default` as the source of truth for new behavior
- keep each account/phone-number configuration separated by concrete `channel.id`

## Provider Model

The `voice` connector should be provider-neutral at the formula level and provider-specific in channel settings.

Initial provider modes:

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
2. backend creates a durable call action/run with an idempotency key derived from source version and normalized args
3. cell enters pending state with status such as `Calling...`
4. provider adapter initiates the call
5. realtime events, transcripts, and tool calls are written as channel events
6. agent produces a final structured result
7. cell receives an async completion patch with the result payload

Recompute must not place another call unless the formula source or explicit invocation identity changes. This should follow the existing async formula and runtime patch discipline.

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

### Events

The voice channel should normalize events such as:

- `voice.call.started`
- `voice.call.ringing`
- `voice.call.answered`
- `voice.transcript.delta`
- `voice.transcript.final`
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
- store secrets in server-side configuration or secret references, not cells
- redact phone numbers in operational logs where practical
- make transcript recording configurable per channel
- expose retention controls for transcripts and SMS bodies
- require confirmation for phone number purchase unless explicitly enabled
- document country-specific limitations before enabling provisioning

## Required Environment Variables

Exact names may change during implementation, but the runtime needs explicit server-side configuration for each provider.

Initial OpenAI SIP mode:

```text
OPENAI_API_KEY
OPENAI_WEBHOOK_SECRET
OPENAI_PROJECT_ID
METACELLS_PUBLIC_BASE_URL
```

Initial Twilio number/SMS mode:

```text
TWILIO_ACCOUNT_SID
TWILIO_AUTH_TOKEN
TWILIO_WEBHOOK_AUTH_TOKEN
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
4. Add formula definitions under `channels/extensions/voice/formulas.js`.
5. Add durable call and SMS execution records, either through the existing jobs/runtime layer or a voice-specific table behind the handler contract.
6. Store call/SMS lifecycle events in `ChannelEvents`.
7. Publish websocket updates for pending formula completions using existing async runtime patch contracts.
8. Add Settings UI fields for provider, phone numbers, default prompt, model, voice, and retention policy.
9. Add setup docs for OpenAI SIP and Twilio/SIP provider routing.

## Tests

Minimum test coverage:

- connector definition validation
- formula argument normalization
- idempotency key generation for `call` and `sms`
- no duplicate call/SMS on recompute with same source version
- webhook signature verification failures
- OpenAI `realtime.call.incoming` normalization
- call result payload conversion to cell result
- SMS status callback updates
- owner-scoped channel resolution

Integration tests should use mocked provider adapters. Real SIP/provider tests should stay as opt-in operational checks.

## Non-Goals

- building a full SIP stack inside MetaCells
- replacing provider telephony APIs with local PBX ownership in v1
- making `call` a synchronous formula
- storing provider secrets in workbooks
- implementing direct Gemini SIP routing; Google telephony should be a separate provider mode through Conversational Agents if needed

## Open Questions

- Should phone number provisioning be a formula at all, or should `new_phone` only select from pre-provisioned numbers unless confirmed?
- Should the public names be lower-case action formulas or upper-case formula names with lower-case aliases?
- Should `call` return the full transcript by default, or only a summary plus a link to channel events?
- What is the default retention policy for transcripts and SMS bodies?
- Should outbound calls always require human confirmation in shared/team workbooks?
- Which object-field access syntax should downstream formulas use for structured call results?
- Should call result schemas be explicit JSON schemas, inferred from task text, or both?
