# 2026-06-21 Caller Recording Live Audio

## Summary
Nab/Caller history recordings looked available in the iOS app but playback was silent because the production recording redirect preferred an expired stored Telnyx/S3 URL over a refreshed URL. The iOS app also used a sprite-sheet image in compact badges/tabs and decoded live PCM16 audio into an unreliable interleaved buffer.

## Trigger
The user reported that Nab on the physical Zenta Pro device showed cropped name/person imagery in tabs, could not play History recordings, and did not produce audible call audio while "Bring me in if needed" was enabled.

## Impact
Caller iOS users could see history entries with recording links but could not hear recordings. The live session could show transcript/status events while sideband assistant audio might still fail locally. The first live join path also did not include raw callee audio because it only listened to the OpenAI sideband monitor, not the Telnyx PSTN media stream.

## Root Cause
`resolveVoiceRecordingRedirect()` in `imports/api/channels/server/handlers/voice.js` refreshed Telnyx recording metadata but still selected `nextRecord.recordingUrl` before `nextRecord.recording.downloadUrl`, so the public route redirected to a stale signed S3 URL. In Caller iOS, `nab-personality.png` was a sprite sheet being cropped by `NabMascotBadge`, and `LiveAudioPlayer` built an interleaved PCM16 buffer path that could fail to provide channel data for playback.

## Fix
The production recording route now prefers refreshed `recording.downloadUrl`, then `recordingDownloadUrl`, then the legacy `recordingUrl`. Caller iOS now uses a dedicated square `nab-person` asset for compact mascot badges, keeps normal SF Symbol tab icons, avoids blocking recording playback on `AVAudioSession` setup failures, and converts live PCM16 deltas to mono Float32 buffers before scheduling them.

For `joinLive: true` Telnyx Caller calls, MetaCells now adds `stream_url`, `stream_track=both_tracks`, `stream_codec=PCMU`, and a per-call `stream_auth_token` to the outbound Telnyx Dial request. Telnyx connects to `WS /api/caller/calls/:callId/media`; the server authenticates that socket against the stored per-call token and relays PCMU 8 kHz audio frames only to active Caller live clients. Caller iOS decodes G.711 μ-law frames to Float32 audio before playback.

Follow-up live testing showed two iOS-side issues: repeated taps with the same
contact/task reused the same idempotency key and returned an old `callId`
instead of starting a new Telnyx dial, and live audio scheduled each tiny Telnyx
frame directly into `AVAudioPlayerNode`. Caller iOS now generates a fresh UUID
idempotency key for each call attempt, queues operator instructions until the
live WebSocket receives its first server event, suppresses alerts for best-effort
service messages such as ping/mute/leave, and buffers live audio into roughly
120 ms chunks before playback.

Additional live testing showed the remaining voice distortion came from mixing
Telnyx `inbound` and `outbound` frames by concatenating them into one playback
queue. Those tracks are separate time-aligned media streams and must not be
serialized into one stream. Caller iOS now decodes the Telnyx `track` field and
plays each track through its own `AVAudioPlayerNode`, letting `AVAudioEngine`
mix the two tracks. Spoken operator prompts now also send throttled partial
speech recognition results because continuous recognition may not emit `isFinal`
while the live sheet is open.

## Verification
- Built Caller for Zenta Pro with `xcodebuild -project Caller.xcodeproj -scheme Caller -destination 'platform=iOS,name=Zenta Pro' -derivedDataPath build/DerivedData-ZentaPro ... build`.
- Installed and launched `com.nab.app` on Zenta Pro with `xcrun devicectl`.
- Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js`.
- Attempted `/opt/homebrew/bin/node --test tests/voice-channel.test.mjs`; DB-backed tests could not run because local Postgres at `127.0.0.1:5433` was unavailable, while non-DB signature tests passed.
- Deployed the one-line recording redirect fix to production `web` and `worker`, verified `metacells-web-1` is healthy, and verified public `/api/auth/config` returns HTTP 200.
- Verified a public Caller recording route returns MP3 bytes via GET range (`206`, `ID3`) after redirect.
- Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js` after adding Telnyx media streaming.
- Built Caller for Zenta Pro after adding PCMU decode and installed `com.nab.app`; launch through `devicectl` was blocked because the physical device was locked.
- Ran `PATH=/opt/homebrew/bin:$PATH npm run docs:build`.
- Deployed the media-stream server patch to production `web` and `worker`, verified the running container contains `stream_url`, `parseCallerMediaStreamCallId`, and `callerMediaStreamToken`, verified `metacells-web-1` is healthy, verified container-local and public `/api/auth/config` return HTTP 200, and verified production env presence for the public base URL, Caller token, Telnyx keys, and OpenAI keys without printing secret values.
- Built and installed a follow-up Caller iOS build on Zenta Pro after fixing per-call idempotency, operator-instruction queueing, and the audio jitter buffer; launched `com.nab.app` successfully.
- Built and installed a second follow-up Caller iOS build on Zenta Pro after separating Telnyx playback by track and enabling partial spoken-instruction dispatch; launched `com.nab.app` successfully.

## Follow-Ups
Run a real `Bring me in if needed` call from an unlocked Zenta Pro device and confirm the Caller live sheet plays both sides of the call. If Telnyx rejects the Dial request with a streaming-related error, confirm Media Streaming availability on the Telnyx account/connection. No OpenAI configuration change is required for the raw audio monitor.

## Search Terms
Caller iOS, Nab, Zenta Pro, recordingURL, resolveVoiceRecordingRedirect, Telnyx recording, S3 signed URL, LiveAudioPlayer, PCM16, Bring me in if needed
