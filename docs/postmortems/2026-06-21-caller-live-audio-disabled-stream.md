# 2026-06-21 Caller Live Audio Disabled Stream

## Summary
Caller iOS showed a live call view but the latest production call had no Telnyx media stream enabled, so there was no conversation audio to play. The app now defaults `Bring me in if needed` on for new calls and shows whether live audio frames are arriving.

## Trigger
The user reported that a Nab/Caller call on Zenta Pro had no conversation audio at all, while Push to talk still recognized operator speech and influenced the agent.

## Impact
The operator could believe they were monitoring a live call, but the backend never requested Telnyx live media for that specific call. This made the iOS live audio path silent even though the app-side WebSocket and operator instruction path could still work.

## Root Cause
The latest production call record `voice:caller:caller:6B32B488075BD2F62C1F814F:call` had `record.callerMediaStreamEnabled=false` and no stream track/codec. Earlier calls with audio had `callerMediaStreamEnabled=true`, `callerMediaStreamTrack=both_tracks`, and `callerMediaStreamCodec=PCMU`.

## Fix
`Caller/ContactDetailView.swift` now defaults the live mode toggle on for new calls. `Caller/LiveCallCoordinator.swift` counts received audio frames, and `Caller/ActiveCallView.swift` surfaces that as `Audio waiting` versus `Audio live`. The production voice handler logs non-sensitive Telnyx media lifecycle events: socket connected, stream start, first frame, and socket close with frame count.

## Verification
- Queried production Postgres and confirmed the latest silent call had `callerMediaStreamEnabled=false`; older audible calls had `both_tracks`/`PCMU`.
- Ran `git diff --check` for the touched Caller files and `imports/api/channels/server/handlers/voice.js`.
- Built Caller for Zenta Pro with `xcodebuild -project Caller.xcodeproj -scheme Caller -destination 'platform=iOS,name=Zenta Pro' -derivedDataPath build/DerivedData-ZentaPro ... build`.
- Installed and launched `com.nab.app` on Zenta Pro with `xcrun devicectl`.
- Deployed `imports/api/channels/server/handlers/voice.js` to production and rebuilt `web`/`worker`.
- Ran `node --check /app/imports/api/channels/server/handlers/voice.js` inside `metacells-web-1`.
- Confirmed `metacells-web-1` is healthy and the public app shell responds at `https://app.metacells.dev/`.

## Follow-Ups
Run a new real call from the updated iOS build. If the screen stays on `Audio waiting`, inspect production logs for missing `telnyx.media.socket_connected`/`telnyx.media.first_frame`. If it shows `Audio live` but remains silent, the next suspect is the iOS playback route or Telnyx media format handling.

## Search Terms
Caller iOS, Zenta Pro, Bring me in, Telnyx media stream, callerMediaStreamEnabled, audio waiting, audio live, PCMU, both_tracks
