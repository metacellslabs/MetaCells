# Voice Channel Setup

This document covers the current Twilio and Zadarma MVP for the `voice` channel.

## Capabilities

- `=sms(phone, text, [channelLabel])`
- `=call(phone, task, [channelLabel])`
- Twilio status callback ingestion at `/channels/voice/twilio/status`
- Zadarma PBX notification ingestion at `/channels/voice/zadarma/status`

The current call MVP places an outbound provider call. Twilio can either speak the task text with TwiML or bridge the call to OpenAI Realtime SIP.
Zadarma starts outbound calls through the callback API and uses PBX notifications for status updates. To use Zadarma with OpenAI Realtime SIP, configure the callback `from` side to reach the OpenAI SIP URI or a PBX/SIP scenario that routes to it.

## Required Server Environment

Set these on the web/runtime process:

```text
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_WEBHOOK_AUTH_TOKEN=...
TWILIO_FROM_NUMBER=...
ZADARMA_API_KEY=...
ZADARMA_API_SECRET=...
ZADARMA_SIP_ID=...
ZADARMA_FROM_NUMBER=...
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

The Twilio account SID can be supplied by `TWILIO_ACCOUNT_SID` or by the channel setting.

For Zadarma, create a configured channel with:

- connector id: `voice`
- label: `voice`
- provider: `zadarma`
- from number: an E.164 Zadarma caller ID, for example `+358414988735`
- Zadarma API key env: `ZADARMA_API_KEY`
- Zadarma API secret env: `ZADARMA_API_SECRET`
- Zadarma SIP ID: for example `997105`
- Zadarma callback from: blank to use OpenAI SIP URI, then SIP ID, then from number
- public base URL: blank to use `METACELLS_PUBLIC_BASE_URL`
- OpenAI SIP URI: `sip:proj_...@sip.api.openai.com;transport=tls`
- OpenAI API key env: `OPENAI_API_KEY`
- OpenAI webhook secret env: `OPENAI_WEBHOOK_SECRET`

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

## Zadarma PBX Notification URL

In Zadarma, open `Settings -> Integrations and API`, add the notification URL under PBX call notifications and event notifications, and enable the outbound call events:

```text
https://your-public-app.example.com/channels/voice/zadarma/status
```

Zadarma validates the URL by calling it with `zd_echo`; MetaCells echoes that value.
For call status updates, MetaCells validates the `Signature` header with `ZADARMA_API_SECRET` and records `NOTIFY_OUT_START`, `NOTIFY_ANSWER`, and `NOTIFY_OUT_END` events.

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
