# Voice Channel Setup

This document covers the current Twilio MVP for the `voice` channel.

## Capabilities

- `=sms(phone, text, [channelLabel])`
- `=call(phone, task, [channelLabel])`
- Twilio status callback ingestion at `/channels/voice/twilio/status`

The current call MVP places an outbound Twilio call and speaks the task text with TwiML.
When an OpenAI SIP URI is configured, `call()` instead asks Twilio to bridge the call to OpenAI Realtime SIP and monitors the Realtime event stream for transcript and report events.

## Required Server Environment

Set these on the web/runtime process:

```text
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_WEBHOOK_AUTH_TOKEN=...
TWILIO_FROM_NUMBER=...
METACELLS_PUBLIC_BASE_URL=https://your-public-app.example.com
OPENAI_API_KEY=...
OPENAI_WEBHOOK_SECRET=...
```

`TWILIO_WEBHOOK_AUTH_TOKEN` may be the same secret used for Twilio webhook signature validation. Do not store these values in workbook cells.

## Channel Settings

Create a configured channel with:

- connector id: `voice`
- label: `voice`
- provider: `twilio`
- from number: an E.164 Twilio number, for example `+15551234567`
- auth token env: `TWILIO_AUTH_TOKEN`
- webhook token env: `TWILIO_WEBHOOK_AUTH_TOKEN`
- public base URL: blank to use `METACELLS_PUBLIC_BASE_URL`
- OpenAI SIP URI: `sip:proj_...@sip.api.openai.com;transport=tls`
- OpenAI API key env: `OPENAI_API_KEY`
- OpenAI webhook secret env: `OPENAI_WEBHOOK_SECRET`
- realtime model and voice, for example `gpt-realtime` and `marin`

The account SID can be supplied by `TWILIO_ACCOUNT_SID` or by the channel setting.

## Workbook Formulas

```text
=sms(A2, "Thanks. Confirming Tuesday at 14:00.")
=call(A2, "Read this message and ask for confirmation.")
```

Both formulas are external actions. Recomputing the same formula in the same cell with the same normalized inputs reuses the recorded result instead of sending another SMS or placing another call.

## Twilio Callback URL

Expose:

```text
https://your-public-app.example.com/channels/voice/twilio/status
```

Twilio callbacks update channel events and the formula state when the callback includes the action id generated for the formula run.

## OpenAI SIP Webhook URL

In the OpenAI project webhook settings, subscribe to `realtime.call.incoming` and point it at:

```text
https://your-public-app.example.com/channels/voice/openai/webhook
```

The Twilio SIP bridge passes the formula action id as an `x-metacells-action-id` SIP header. The OpenAI webhook handler uses that id to recover the formula task and accepts the incoming Realtime call with the configured model, voice, instructions, and report tool.

## Call Reports

OpenAI SIP calls are accepted with a `submit_call_report` tool. The assistant is instructed to call it before ending the conversation.

The stored call result can include:

```json
{
  "outcome": "confirmed",
  "summary": "The callee confirmed they can hear us.",
  "answered": true,
  "needsFollowup": false,
  "notes": "",
  "result": {},
  "transcript": [
    { "role": "callee", "text": "Yes, I can hear you.", "at": "..." },
    { "role": "assistant", "text": "Thanks, that is all I needed.", "at": "..." }
  ],
  "usage": {}
}
```

If the call closes before the assistant submits the tool result, MetaCells writes a fallback report from the transcript and marks the result as requiring follow-up.
