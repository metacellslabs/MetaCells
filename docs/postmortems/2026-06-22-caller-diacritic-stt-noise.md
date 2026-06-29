# 2026-06-22 Caller Diacritic STT Noise

## Summary
The Caller turn classifier treated the one-word transcript `Ēvočiča` as substantive speech. The classifier was moved away from hardcoded multilingual filler/meaningful word lists: language-agnostic signal checks handle obvious cases, and a cheap OpenAI text model classifies short ambiguous transcripts.

## Trigger
While reviewing the generated Gantt view for the latest two NAB calls, the user noticed `Ēvočiča` in the callee speech lane. The cleaned log showed it was classified as `substantive`.

## Impact
Future calls could stop the assistant and create a new answer for STT garbage that looked like a foreign word, even when the callee only made a short non-answer sound.

## Root Cause
`imports/api/channels/server/handlers/voice.js` normalized diacritics away before classification. After normalization, `Ēvočiča` became `evocica`, which passed the existing "Latin word length >= 5" guard meant to avoid suppressing real short words. Follow-up inspection showed the broader issue: `fillerTokens`, `meaningfulShortTokens`, `shortRequestTokens`, and hesitation regexes were becoming an unbounded multilingual dictionary.

## Fix
The classifier now returns structured decisions from two layers:

- Fast signal checks classify only obvious cases without language dictionaries: empty/one-character/no-letter fragments as filler, and question marks, digits, three-or-more words, or longer utterances as substantive.
- Short ambiguous transcripts are sent to `METACELLS_OPENAI_CALL_TURN_CLASSIFIER_MODEL`, defaulting to `gpt-4.1-nano`, through a short JSON-schema chat-completions request. The model returns `filler`, `substantive`, or `unclear`.

The model call is disabled with `METACELLS_OPENAI_CALL_TURN_CLASSIFIER_ENABLED=0` and bounded by `METACELLS_OPENAI_CALL_TURN_CLASSIFIER_TIMEOUT_MS`, defaulting to 900 ms. If the model is disabled, unavailable, invalid, or times out, the fallback treats speech lasting at least the backend grace window as substantive and shorter ambiguous speech as filler.

## Verification
Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js` and `/opt/homebrew/bin/node --check tests/voice-channel.test.mjs`.

Updated the monitor regression to stub the classifier model request. It verifies that short ambiguous transcripts such as `Ēvočiča`, `Да`, `Um`, and `так` call the cheap classifier, while longer substantive text stays on the signal path.

Attempted the focused DB-backed monitor test with `PATH="/opt/homebrew/bin:$PATH" node --test --test-name-pattern "OpenAI call monitor stores transcript" tests/voice-channel.test.mjs`; it could not run because local Postgres at `127.0.0.1:5433` was unavailable before the scenario executed.

## Follow-Ups
Run the DB-backed focused `tests/voice-channel.test.mjs` monitor test in an environment with Node and test Postgres available.

## Search Terms
Caller, NAB, OpenAI Realtime, STT noise, diacritics, Ēvočiča, filler classifier, short answers, gpt-4.1-nano, turn classifier
