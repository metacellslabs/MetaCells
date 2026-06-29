# 2026-06-21 Caller Translation Live Audio Fallback

## Summary
Caller iOS could lose live call audio when the optional translation mode was enabled but no translated audio had arrived yet. The app now keeps playing the original caller track until the first translated audio frame is received, and falls back to original audio if translation is rejected, errors, or closes.

## Trigger
The user placed a live Caller/Nab call on Zenta Pro, heard no conversation audio, but Push to talk speech was recognized correctly and the OpenAI agent used the extra instruction.

## Impact
The live monitor could appear connected and accept operator instructions while the operator heard silence from the call. Recording playback also lacked a visible pause state after tapping Recording.

## Root Cause
`Caller/LiveCallCoordinator.swift` muted the original Telnyx inbound caller audio immediately when `isTranslationEnabled` was true. If the OpenAI Realtime Translation sidecar had not produced `translation.audio.delta` yet, or failed silently from the user's perspective, the iOS app had no caller audio to play.

## Fix
Caller iOS now tracks `hasReceivedTranslationAudio`. It only suppresses original inbound caller audio after the first `translation.audio.delta`; on `translation.start.rejected`, `translation.error`, or `translation.closed`, it disables translation playback state and keeps original audio audible. `AudioPlayerView` now toggles play/pause, shows `pause.fill` while recording playback is active, and resets after playback ends.

## Verification
- Ran `git diff --check` for `Caller/HistoryView.swift` and `Caller/LiveCallCoordinator.swift`.
- Built Caller for Zenta Pro with `xcodebuild -project Caller.xcodeproj -scheme Caller -destination 'platform=iOS,name=Zenta Pro' -derivedDataPath build/DerivedData-ZentaPro ... build`.
- Installed and launched `com.nab.app` on Zenta Pro with `xcrun devicectl`.
- Inspected recent production web/worker logs for translation/realtime/caller errors; no explicit translation error was present in the sampled logs.

## Follow-Ups
Run a real Zenta Pro call with translation enabled and confirm original audio is audible until translated audio begins. If translated audio never starts, inspect OpenAI Realtime Translation events and add a visible UI error state.

## Search Terms
Caller iOS, Zenta Pro, Bring me in, live translation, translation.audio.delta, hasReceivedTranslationAudio, Recording pause, Push to talk
