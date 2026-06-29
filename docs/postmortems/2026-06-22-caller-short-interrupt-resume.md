# 2026-06-22 Caller Short Interrupt Resume

## Summary
After the 2-second speech grace timer was deployed, a short filler/backchannel could still make the OpenAI Caller agent stop and then not continue. Follow-up resume patches then became too aggressive and made ordinary short filler advance the call to the next question. The voice handler now resumes after filler only when the backend's own 2-second timer cancel happened recently, classifies more short multilingual filler/greetings as low-content, and logs/persists Realtime turn events for future chronology checks.

## Trigger
The user reported that after an interruption the agent did not continue, and that short interruptions could still stop the agent immediately.

## Impact
Production NAB/Caller calls could enter silence after short callee sounds such as filler or backchannels. The aggressive follow-ups made calls worse by treating short confirmations such as "tak", "Okay", "D'accord", "Алло", "Toi", and "Tá" as resume triggers that moved the agent to a fresh question. A later traced call showed the remaining failure mode was classifier misses: short non-answers such as "Dobrý", "Эх, ма.", and "こんにちは" were treated as substantive and produced new assistant questions. A pending interrupt timer could also cancel a fresh backend-created answer if the transcription arrived before `speech_stopped`.

## Root Cause
`imports/api/channels/server/handlers/voice.js` treated filler transcripts as "ignore and return" unless the backend itself had recently sent `response.cancel`. In practice, OpenAI Realtime SIP emits `output_audio_buffer.cleared` around `speech_started` even when the backend does not cancel. The first follow-up allowed resume after any recent `speech_started`; the second allowed resume after `output_audio_buffer.cleared`. Both were too broad: normal short filler after a completed assistant question caused a new `response.create`, and the prompt allowed moving to the next question. A separate bug reused `lastSpeechInterruptAt` for substantive transcript cancels, so the next filler could be mistaken for a timer-cancel resume case.

## Fix
The backend now records recent `speech_started` and `output_audio_buffer.cleared` events for diagnostics, but filler transcripts request a resume only after a recent backend 2-second timer cancel. Auto `output_audio_buffer.cleared` and substantive transcript cancels are not enough to trigger filler resume. The filler resume prompt no longer says to ask the next question when the prior thought was complete; it may only continue cut-off assistant audio. The no-transcript resume fallback is disabled by default. Completed transcriptions clear both the speech interrupt timer and no-transcript fallback before filler/substantive classification, so a stale timer cannot cancel the next response. The filler classifier now strips diacritics, preserves explicit meaningful short answers such as `yes`, `no`, `never`, `нет`, and `никогда`, and treats short multilingual greetings/hesitations/non-Latin one-word fragments as low-content when they are not questions or numeric answers.

Realtime turn chronology is now logged to Docker structured logs under `scope=voice.openai.realtime event=turn_trace` and persisted to `channel_events` as `voice.openai.trace.<eventType>` for selected non-audio-delta events and backend decisions. The trace includes event type, decision, item/response ids, response status, bounded transcript excerpt, timer presence, and recent speech/cancel/clear ages.

## Verification
- Queried the latest production call state and confirmed it ended with short callee transcripts after the assistant question and no subsequent assistant transcript.
- Queried the next production call after the aggressive resume patch and confirmed ordinary filler/short confirmations triggered new assistant questions, making the conversation worse.
- Queried the first traced production call and confirmed `output_audio_buffer.cleared` arrived immediately after ordinary `speech_started` events without backend cancel, causing `filler_resume:output_cleared`. The follow-up deploy removed `output_audio_buffer.cleared` and substantive transcript cancels as filler-resume reasons.
- Queried the next traced production call and confirmed the remaining bad responses came from `backend.transcript_classified=substantive` for short low-content multilingual utterances. The follow-up deploy expanded Unicode-aware filler classification for those cases while preserving explicit meaningful short answers.
- Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js`.
- Ran `/opt/homebrew/bin/node --check tests/voice-channel.test.mjs`.
- Attempted the exact DB-backed focused test with `/opt/homebrew/bin/node --test --test-name-pattern "OpenAI call monitor stores transcript" tests/voice-channel.test.mjs`; it could not run because local Postgres at `127.0.0.1:5433` was unavailable. An earlier non-matching test-name pattern was discarded as non-validating.
- Ran `PATH="/opt/homebrew/bin:$PATH" npm run check`.
- Synced the voice handler to production, ran a containerized syntax check, rebuilt/recreated `web` and `worker` with `COMPOSE_PROJECT_NAME=metacells ./ops/deploy.sh up`, verified the running container contains timer-only filler resume, disabled no-transcript fallback by default, interrupt reason tracing, and Realtime turn trace logging, verified auth endpoints return HTTP 200, and checked fresh startup logs.

## Follow-Ups
Run a new live NAB/Caller call after the production deploy and verify short filler no longer leaves silence, while substantive speech still interrupts and receives an answer.

## Search Terms
Caller, NAB, OpenAI Realtime, speech_started, speech_stopped, response.cancel, filler resume, output_audio_buffer.cleared, stale interrupt timer, short interruption
