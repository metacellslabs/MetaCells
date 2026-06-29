# Voice Channel Setup

This document covers the current Twilio, Zadarma, and Telnyx MVP for the `voice` channel.

## Capabilities

- `=sms(phone, text, [channelLabel])`
- `=call(phone, task, [channelLabel])`
- Twilio status callback ingestion at `/channels/voice/twilio/status`
- Zadarma PBX notification ingestion at `/channels/voice/zadarma/status`
- Telnyx Call Control event ingestion at `/channels/voice/telnyx/status`

The current call MVP places an outbound provider call. Twilio can either speak the task text with TwiML or bridge the call to OpenAI Realtime SIP.
Zadarma starts outbound calls through the callback API and uses PBX notifications for status updates. To use Zadarma with OpenAI Realtime SIP, configure the callback `from` side to reach the OpenAI SIP URI or a PBX/SIP scenario that routes to it.
Telnyx starts the outbound PSTN leg first. When Telnyx reports `call.answered`,
MetaCells starts the OpenAI Realtime SIP leg and bridges it to the answered
phone leg with `link_to`.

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
TELNYX_API_KEY=...
TELNYX_CONNECTION_ID=...
TELNYX_FROM_NUMBER=...
TELNYX_SMS_FROM_NUMBER=...
TELNYX_PUBLIC_KEY=...
METACELLS_PUBLIC_BASE_URL=https://your-public-app.example.com
OPENAI_API_KEY=...
OPENAI_WEBHOOK_SECRET=...
```

`TWILIO_WEBHOOK_AUTH_TOKEN` may be the same secret used for Twilio webhook signature validation. Do not store these values in workbook cells.
Outbound `=call(...)`, OpenAI SIP webhooks, Telnyx call events, and user handoff
phone verification are disabled unless `METACELLS_VOICE_CALLS_ENABLED=1` is set
in the production runtime environment.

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
- Zadarma callback from: a PBX extension, for example `100`, when the extension
  forwards to OpenAI SIP; otherwise blank falls back to SIP ID and then from number
- public base URL: blank to use `METACELLS_PUBLIC_BASE_URL`
- OpenAI SIP URI: `sip:proj_...@sip.api.openai.com;transport=tls`
- OpenAI API key env: `OPENAI_API_KEY`
- OpenAI webhook secret env: `OPENAI_WEBHOOK_SECRET`

For Telnyx, create a configured channel with:

- connector id: `voice`
- label: `voice`
- provider: `telnyx`
- from number: an E.164 Telnyx number, for example `+358942721719`
- Telnyx API key env: `TELNYX_API_KEY`
- Telnyx connection ID: your Call Control App `connection_id`
- Telnyx webhook public key env: `TELNYX_PUBLIC_KEY`
- public base URL: blank to use `METACELLS_PUBLIC_BASE_URL`
- OpenAI SIP URI: `sip:proj_...@sip.api.openai.com;transport=tls`
- OpenAI API key env: `OPENAI_API_KEY`
- OpenAI webhook secret env: `OPENAI_WEBHOOK_SECRET`

## Telnyx + OpenAI Quick Setup

Use this setup when production `=call(...)` should use the Telnyx number
`+358942721719` and OpenAI Realtime SIP.

### 1. Create or Open a Telnyx Call Control App

In Telnyx Mission Control:

1. Open `Voice -> Programmable Voice -> Call Control Apps`.
2. Create a Call Control App or open an existing one.
3. Copy its `connection_id`. MetaCells needs this as `TELNYX_CONNECTION_ID`.
4. Set the primary webhook URL to:

```text
https://app.metacells.dev/channels/voice/telnyx/status
```

5. Assign the Telnyx number `+358942721719` to this Call Control App.
6. Open `Keys & Credentials -> Public Key` and copy the webhook public key.
   MetaCells needs this as `TELNYX_PUBLIC_KEY`.

### 2. Configure OpenAI Realtime SIP

In the OpenAI project used by production:

1. Create or reuse the Realtime SIP endpoint.
2. Copy the SIP URI in this format:

```text
sip:proj_...@sip.api.openai.com;transport=tls
```

3. Add a webhook subscription for `realtime.call.incoming`.
4. Set the OpenAI webhook URL to:

```text
https://app.metacells.dev/channels/voice/openai/webhook
```

5. Copy the OpenAI webhook secret. MetaCells needs this as
   `OPENAI_WEBHOOK_SECRET`.

### 3. Set Production Environment

Set these values on the web and worker runtime:

```text
METACELLS_SYSTEM_VOICE_PROVIDER=telnyx
METACELLS_VOICE_CALLS_ENABLED=1
METACELLS_PUBLIC_BASE_URL=https://app.metacells.dev
METACELLS_PUBLIC_APP_URL=https://app.metacells.dev

TELNYX_API_KEY=<Telnyx API key>
TELNYX_CONNECTION_ID=<Call Control App connection_id>
TELNYX_FROM_NUMBER=+358942721719
TELNYX_SMS_FROM_NUMBER=+358942721719
TELNYX_PUBLIC_KEY=<Telnyx webhook public key>

METACELLS_VOICE_SIP_DESTINATION_URI=sip:proj_...@sip.api.openai.com;transport=tls
OPENAI_API_KEY=<OpenAI API key>
OPENAI_WEBHOOK_SECRET=<OpenAI webhook secret>
OPENAI_REALTIME_MODEL=gpt-realtime
OPENAI_REALTIME_VOICE=marin
METACELLS_VOICE_DEFAULT_INSTRUCTIONS=You are a concise voice agent for this workbook.
METACELLS_CALLER_API_TOKEN=<random bearer token for the Caller iOS app>
METACELLS_OPENAI_CALL_TURN_CLASSIFIER_MODEL=gpt-4.1-nano
METACELLS_OPENAI_CALL_TURN_CLASSIFIER_TIMEOUT_MS=900
METACELLS_OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS=2000
```

Do not commit real API keys or webhook secrets. Store them only in the server
environment.

### Caller iOS API

The standalone Caller iOS app uses the production origin
`https://app.metacells.dev` and calls a small server wrapper around the same
Telnyx/OpenAI voice flow used by `=call(...)`. Set
`METACELLS_CALLER_API_TOKEN` on the production web process and enter the same
bearer token in the app settings. Without this token the Caller endpoints return
`caller-auth-not-configured` or `caller-unauthorized` and will not place calls.

The wrapper routes are:

- `POST /api/caller/calls` starts an idempotent voice call from a contact phone
  number and task. When `joinLive` is true, the response includes a
  `liveWebSocketURL`.
- `POST /api/caller/task-transcriptions` accepts short PCM16 24 kHz operator
  audio from the Caller app before a call, transcribes it with OpenAI on the
  server, and returns recognized task text without exposing the OpenAI API key
  to iOS.
- `GET /api/caller/calls` returns recent Caller-launched call history, including
  summary, result, and recording link when available.
- `GET /api/caller/calls/:callId` returns one Caller-launched call record.
- `POST /api/caller/calls/:callId/hangup` hangs up the active Telnyx phone leg
  and OpenAI SIP leg for a Caller-launched call.
- `WS /api/caller/calls/:callId/live` lets the Caller app join the active
  OpenAI Realtime sideband monitor with the same bearer token. The socket emits
  live transcript/status events, plays live Telnyx call audio when `joinLive`
  enabled media streaming, and accepts `operator.instruction` messages, which
  are inserted into the active Realtime session as private guidance for the
  agent.

The live join path captures push-to-talk operator audio in the iOS app, sends it
to the live socket as PCM16, transcribes it with OpenAI, and inserts the
recognized text into the active Realtime session as `operator.instruction`
guidance. Telnyx `inbound` and `outbound` media are the primary monitor tracks;
the iOS client uses OpenAI assistant `audio.delta` sideband audio only as a
fallback until Telnyx `outbound` audio arrives, so the assistant voice is not
played twice with different timing. For Telnyx Caller calls with
`joinLive: true`, MetaCells now adds `stream_url`,
`stream_track=both_tracks`, `stream_codec=PCMU`, and a per-call
`stream_auth_token` to the outbound Dial request. Telnyx connects to
`WS /api/caller/calls/:callId/media`, sends G.711 PCMU 8 kHz media frames, and
MetaCells relays those frames only to currently connected Caller live clients.
The durable full conversation is still available from the final call
recording/result in `voice_formula_state`.

Caller turn-taking uses OpenAI Realtime VAD only for speech start/stop timing;
the backend decides whether a transcript is substantive before it cancels or
creates assistant responses. Obvious cases are classified locally from
language-agnostic signals such as empty text, question marks, digits, word
count, and transcript length. Short ambiguous transcripts are classified with
the cheap text model in `METACELLS_OPENAI_CALL_TURN_CLASSIFIER_MODEL`
(`gpt-4.1-nano` by default) and bounded by
`METACELLS_OPENAI_CALL_TURN_CLASSIFIER_TIMEOUT_MS`. Set
`METACELLS_OPENAI_CALL_TURN_CLASSIFIER_ENABLED=0` to disable the model fallback;
then short ambiguous speech falls back to the backend speech-duration policy.
The sustained-speech interrupt grace defaults to 2000 ms and can be overridden
with `METACELLS_OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS`.

The iOS live call screen shows `Audio waiting` until it receives at least one
live audio frame and `Audio live` afterward. If a production call is silent and
stays on `Audio waiting`, inspect the call record for
`record.callerMediaStreamEnabled=true` and the web logs for
`telnyx.media.socket_connected`, `telnyx.media.start`, and
`telnyx.media.first_frame`. The close log also includes `trackCounts`, which
should show whether Telnyx delivered `inbound`, `outbound`, or both tracks. If
the UI shows `Audio live` but no sound is audible, the Telnyx stream reached
the app and the next likely issue is the iOS playback route or media format
handling.

Caller live clients can optionally send `translation.start` with a target
language, for example `ru`, after the live socket connects. MetaCells then opens
a separate OpenAI Realtime Translation sidecar using `gpt-realtime-translate`.
Only the Telnyx `inbound` caller track is forwarded into that sidecar: MetaCells
decodes the G.711 PCMU 8 kHz frames to 24 kHz PCM16 and relays translated
`translation.audio.delta` events back to the live client. The iOS app can mute
the original inbound caller audio locally while still playing the translated
voice, leaving the normal OpenAI SIP agent and operator push-to-talk path
unchanged.

No OpenAI setting is required for this raw audio monitor. Telnyx only needs the
existing Call Control App/API setup plus a public WSS path at the configured
`METACELLS_PUBLIC_BASE_URL` or channel public base URL. If Telnyx rejects the
Dial request with a streaming-related error, confirm that Programmable Voice
Media Streaming is available on the Telnyx account/connection.

### 4. Restart and Verify

Restart the app containers or processes after changing env values. Then verify:

```bash
docker compose -f docker-compose.server.yml logs --since=10m web worker | grep -E 'voice.call|telnyx|openai|realtime.call|webhook'
```

Create a workbook cell with:

```text
=call("+358XXXXXXXXX", "Say hello, ask if they can hear you, then summarize the answer.")
```

Expected behavior:

1. The formula result first becomes `calling`.
2. MetaCells sends one Telnyx `/v2/calls` request to dial the callee.
3. Telnyx sends call events to `/channels/voice/telnyx/status`.
4. When the callee answers, MetaCells sends a second Telnyx `/v2/calls` request
   to dial the OpenAI SIP URI and bridge it to the answered phone leg.
5. OpenAI sends `realtime.call.incoming` to `/channels/voice/openai/webhook`.
6. During the conversation, the OpenAI Realtime agent can call `transfer_to_user`
   or `end_call`. MetaCells writes those operational events to the `=call`
   result record under `systemEvents`.
7. The final formula record stores the call summary and transcript when OpenAI
   submits the call report or the monitor creates a fallback report.

### 5. Common Failure Checks

- `Telnyx connection ID is required`: `TELNYX_CONNECTION_ID` is missing or the
  configured channel has an empty Telnyx connection ID.
- `OpenAI SIP URI is required for Telnyx calls`: set
  `METACELLS_VOICE_SIP_DESTINATION_URI`.
- Telnyx API returns authorization errors: verify `TELNYX_API_KEY` and that the
  number is assigned to the same Call Control App.
- Telnyx webhooks fail with `Invalid Telnyx webhook signature`: verify
  `TELNYX_PUBLIC_KEY` from Mission Control, not the API key.
- OpenAI webhook receives events but no formula updates: verify the OpenAI SIP
  URI is the same one configured in `METACELLS_VOICE_SIP_DESTINATION_URI` and
  that Telnyx passes the `User-to-User` SIP header.

For direct Zadarma to OpenAI SIP testing on 2026-04-30, extension `100` can be
configured in Zadarma with call forwarding to:

```text
proj_...@sip.api.openai.com;transport=tls
```

MetaCells configures the extension forwarding through `/v1/pbx/redirection/`
before starting the callback. For the MetaCells SIP proxy path, keep the voice
channel setting stable:

```text
metacells@sip.metacells.dev:5060
```

At call time MetaCells rewrites the PBX forwarding destination to a per-run
tokenized URI:

```text
mca-<base64url voice-job-id>@sip.metacells.dev:5060
```

Each `=call(...)` run creates a server-side `voice-job-...` id stored in
`voice_formula_state.record.jobId`, so changing the formula text later does not
change how the OpenAI call is correlated. The SIP proxy forwards that token as
`x-metacells-action-token`/`X-SessionId`; the OpenAI webhook decodes it and maps
the incoming call back to the `voice-job-...` record.

The callback request is then sent as:

```text
GET /v1/request/callback/?from=100&to=<callee>&predicted=1
```

`predicted=1` makes Zadarma call the formula callee first. Only after the
callee answers does Zadarma connect the PBX/SIP side, which then reaches
MetaCells SIP and OpenAI. This is the production mode for real phone-leg tests.
Set `METACELLS_ZADARMA_CALLBACK_PREDICTED=0` only for low-level SIP debugging
where OpenAI should be called even if the human phone leg is not answered.

Do not append query parameters such as `?x-metacells-action-id=...` to the
OpenAI SIP URI in Zadarma settings. Zadarma rejects that URI in the UI. For the
direct OpenAI path, OpenAI call correlation comes from the OpenAI webhook event
and the current formula state.

## Workbook Formulas

```text
=sms(A2, "Thanks. Confirming Tuesday at 14:00.")
=call(A2, "Read this message and ask for confirmation.")
```

Both formulas are external actions. Recomputing the same formula in the same cell with the same normalized inputs reuses the recorded result instead of sending another SMS or placing another call.

For Zadarma calls, the immediate API response only means the callback was
accepted by Zadarma. MetaCells stores that initial state as `calling`, not as a
final success. It then polls `/v1/statistics/` on a bounded schedule and also
refreshes the state when the formula is recomputed. Final states such as
`no_answer`, `completed`, `failed`, or `status_unknown` come from Zadarma
statistics or PBX notifications.

Zadarma statistics can report `callstart` a few minutes ahead of the production
server UTC clock/account window. The statistics lookup intentionally includes a
small forward buffer so rows like `disposition=no answer`, `hangupcause=19`,
and `billseconds=0` are matched back to the formula call.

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

## Zadarma To OpenAI SIP Bridge

Production can run a small Kamailio SIP proxy in front of OpenAI Realtime SIP.
This is useful when Zadarma cannot call OpenAI directly or when SIP setup needs
to be inspected before the OpenAI webhook receives `realtime.call.incoming`.

Current production reference:

- public SIP host: `sip.metacells.dev`
- DNS: `A` record to the app production server, `DNS only`; do not proxy through
  Cloudflare and do not leave a Cloudflare `AAAA` record for this host
- inbound SIP listener: UDP/TCP `5060`
- SIP proxy compose: `docker-compose.sip.yml`
- SIP proxy container: `metacells-sip-proxy`
- Kamailio config: `ops/sip/kamailio.cfg`
- OpenAI SIP target format:
  `sip:proj_...@sip.api.openai.com;transport=tls`

Start or update the SIP proxy from the production deploy directory:

```bash
docker compose -f docker-compose.sip.yml up -d --build
```

Check the listener and logs:

```bash
docker ps --filter name=metacells-sip-proxy --format "{{.Names}} {{.Status}}"
ss -lntu | grep -E ':5060'
docker logs --tail 100 metacells-sip-proxy
```

Useful log lines:

```text
metacells-sip inbound REGISTER ...
metacells-sip accepted REGISTER ...
metacells-sip inbound INVITE ...
metacells-sip relaying INVITE to OpenAI ...
```

`REGISTER` only means Zadarma can reach and register with the proxy. A real
call still needs an `INVITE`. If `=call(...)` returns `success` but the proxy
logs only `REGISTER`, Zadarma accepted the callback API request but did not
route the callback leg to the SIP proxy.

Known production troubleshooting notes from 2026-04-30:

- `sip.metacells.dev` must be DNS-only. When it resolved to Cloudflare edge IPs,
  Zadarma/browser checks produced Cloudflare `525` errors and SIP did not reach
  Kamailio.
- The proxy saw regular Zadarma PBX `REGISTER` from `185.45.152.184`.
- A live `INVITE` was observed from `172.110.223.159` to `sip:100@178.104.211.23`
  and was initially rejected by the source whitelist; that source is now
  temporarily allowlisted in `ops/sip/kamailio.cfg`.
- With `ZADARMA_CALLBACK_FROM=997105`, Zadarma returned API `success` but did
  not send an `INVITE` to the proxy.
- With `ZADARMA_CALLBACK_FROM=100` and `predicted=1`, Zadarma returned API
  `success` but did not send an `INVITE` to the SIP proxy until the callee leg
  answered. That made OpenAI unreachable for no-answer tests.
- The working SIP-debug path is non-predicted callback plus per-call PBX
  forwarding. Production phone-leg tests use `predicted=1` with the same
  forwarding:
  `mca-<voice-job-token>@sip.metacells.dev:5060`. In this mode Zadarma sends an
  `INVITE` after the callee answers, Kamailio forwards it to OpenAI, and OpenAI
  replies `200 OK`.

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
