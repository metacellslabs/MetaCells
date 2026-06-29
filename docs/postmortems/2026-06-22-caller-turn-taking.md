# 2026-06-22 Caller Turn Taking

## Summary
NAB/Caller OpenAI phone calls could stop speaking for short callee backchannels, while operator hold mode could still create filler speech while the operator was talking. The voice handler now uses explicit Realtime turn detection with delayed interruption and makes operator hold cancel-and-wait.

## Trigger
The user asked for backend behavior where OpenAI does not stop for meaningless callee utterances, but does stop and wait when the user/operator starts speaking.

## Impact
Voice calls could feel choppy when callee filler sounds triggered automatic barge-in. Live operator intervention could also feel like the assistant was lowering volume or talking over the operator instead of stopping cleanly.

## Root Cause
`imports/api/channels/server/handlers/voice.js` accepted OpenAI Realtime calls without an explicit turn-taking contract for phone calls. Operator hold sent `response.cancel`, but then immediately sent a new `response.create` with filler instructions.

## Fix
OpenAI call accept and monitor sessions now set `audio.input.turn_detection` to `server_vad` with `interrupt_response: false`. The monitor handles `input_audio_buffer.speech_started` by waiting through a short grace window before sending `response.cancel`, so brief backchannels can finish without cutting off the assistant while sustained speech pauses it. Operator hold now sends the private hold signal without creating filler speech; the next response is created only after the operator instruction is transcribed.

## Verification
- Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js`.
- Ran `/opt/homebrew/bin/node --check tests/voice-channel.test.mjs`.
- Ran `/opt/homebrew/bin/node --test --test-name-pattern "validates" tests/voice-channel.test.mjs`.
- Attempted `/opt/homebrew/bin/node --test tests/voice-channel.test.mjs`; DB-backed tests could not run because local Postgres at `127.0.0.1:5433` was unavailable and Docker CLI was not installed in the environment.
- Deployed only the production app `web` and `worker` services from `/opt/MetaCells` with `COMPOSE_PROJECT_NAME=metacells ./ops/deploy.sh up`, after syncing `imports/api/channels/server/handlers/voice.js`.
- Verified the running production image contains `OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS`, `interrupt_response: false`, and the cancel-and-wait operator hold instruction.
- Verified `metacells-web-1` is healthy, `metacells-worker-1` is running, container-local `/api/auth/config` returns HTTP 200, public `https://app.metacells.dev/` returns HTTP 200, public `/api/auth/config` returns HTTP 200, Postgres `/dev/shm` is `512M`, and production cell-state MCP status reaches `https://app.metacells.dev`.

## Follow-Ups
Run a real NAB/Caller call and tune `METACELLS_OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS` if sustained caller speech pauses too late or short backchannels still interrupt too often.

## Search Terms
NAB, Caller, OpenAI Realtime, turn_detection, server_vad, interrupt_response, response.cancel, operator hold, backchannel, callee speech
