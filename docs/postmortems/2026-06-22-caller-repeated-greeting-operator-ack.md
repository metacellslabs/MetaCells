# 2026-06-22 Caller Repeated Greeting And Operator Ack

## Summary
NAB/Caller OpenAI phone calls could restart the opening greeting after callee turns, answer filler utterances as if they were task answers, and say an acknowledgement such as "Понял" to the callee after a private push-to-talk operator instruction. The voice handler now makes the greeting one-time-only, keeps private operator instructions silent, suppresses response creation for non-meaningful filler/backchannel transcripts, and uses a 2-second speech-start grace timer before interrupting the assistant.

## Trigger
The user asked to analyze the latest production conversation where the callee reported that the agent said "Привет Денис" before continuing after questions, and where push-to-talk clarifications caused the agent to say "Понял" to the callee.

## Impact
The callee heard repeated greetings instead of a coherent ongoing conversation. Private operator coaching could leak into the spoken call as a generic acknowledgement, making live intervention confusing.

## Root Cause
`imports/api/channels/server/handlers/voice.js` told OpenAI Realtime to execute the call task at startup but did not explicitly forbid repeating the opening greeting or full task introduction after the call was underway. `sendOperatorInstructionToOpenAIMonitor` inserted the operator instruction as a private user message and immediately created a response without a hard rule that the model must not acknowledge that private instruction to the callee. A prompt-only follow-up was still insufficient because `server_vad` had `create_response: true`, so OpenAI created each post-callee answer automatically without backend-supplied continuation context. After switching to backend-controlled `response.create`, every completed callee transcription still created a response, including short filler/backchannels such as "Um", "tak", and "Aha". The interruption policy then needed a middle ground: avoid stopping on every sound, but still stop if the callee keeps speaking long enough to indicate a substantive turn may be underway.

## Fix
The persistent call instructions now say to greet or identify at most once, continue from conversation context, and avoid restating the whole call task before every answer. Startup instructions now mark the opening as one-time-only. Operator instructions now state that they are not spoken content, must be silently incorporated, and must not produce acknowledgements such as "Понял", "understood", or "got it". Realtime turn detection now uses `create_response: false`. `input_audio_buffer.speech_started` starts a backend timer instead of immediately cancelling; if `speech_stopped` arrives before the default 2-second grace window, the assistant keeps speaking. If the callee keeps speaking past the grace window, the backend sends `response.cancel` so the callee can finish. Completed callee transcriptions clear pending interrupt timers before classification. Non-meaningful filler/backchannel transcripts are stored and can explicitly resume the prior assistant thought after a recent speech-start, output-clear, or backend timer cancel. Substantive transcripts trigger `response.cancel` plus `response.create` with the latest callee transcript and continuation rules.

## Verification
- Queried the latest production `voice_formula_state` records and confirmed repeated greeting and "Понял. Продолжаю." appeared in the transcript while the task text did not contain those exact repeated greetings.
- Queried the next production call after the prompt-only fix and confirmed repeated greeting still occurred, which identified provider auto-response creation as the remaining failure mode.
- Queried the next production call after backend-controlled responses and confirmed greeting repetition was mostly resolved, but the agent still responded to filler/backchannels such as "Ja", "Um", "tak", and "Aha" as if they were task answers.
- Queried the next production call after the filler gate and evaluated the desired product mode. The final policy is a 2-second `speech_started` grace timer: short sounds do not stop the assistant, but sustained callee speech cancels the assistant before transcription completes.
- Queried the next production call after the 2-second timer deploy and confirmed short filler transcripts could leave no follow-up assistant transcript. The follow-up patch makes filler after recent speech/output-clear request a resume, clears stale interrupt timers when transcription completes, and schedules a no-transcript resume fallback after a backend timer cancel.
- Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js`.
- Ran `/opt/homebrew/bin/node --check tests/voice-channel.test.mjs`.
- Ran `/opt/homebrew/bin/node --test --test-name-pattern "OpenAI realtime monitor accepts" tests/voice-channel.test.mjs`.
- Ran `PATH="/opt/homebrew/bin:$PATH" npm run check`.
- Ran `PATH="/opt/homebrew/bin:$PATH" npm run typecheck:cell-state`.
- Ran `PATH="/opt/homebrew/bin:$PATH" npm run build:frontend`.
- Synced `imports/api/channels/server/handlers/voice.js` to production, ran a containerized syntax check, rebuilt/recreated `web` and `worker` with `COMPOSE_PROJECT_NAME=metacells ./ops/deploy.sh up`, verified the running container contains `create_response: false`, the backend continuation contract, the filler transcript gate, a default 2000 ms `speech_started` timer, and the filler resume/no-transcript fallback, verified public and container-local auth endpoints return HTTP 200, checked fresh startup logs, and confirmed production cell-state MCP reaches `https://app.metacells.dev`.

## Follow-Ups
Run another live NAB/Caller call to confirm the model no longer repeats the greeting after callee questions, does not answer filler/backchannel transcripts, keeps speaking through sounds shorter than about 2 seconds, stops when the callee keeps speaking longer than the grace window, resumes after long filler, and no longer says "Понял" after push-to-talk instructions. If OpenAI still duplicates assistant transcript rows in stored call history, investigate transcript de-duplication separately; this incident focused on spoken behavior.

## Search Terms
NAB, Caller, OpenAI Realtime, repeated greeting, Привет Денис, operator instruction, push-to-talk, Понял, response.create, private operator instruction, filler, backchannel, parasite words
