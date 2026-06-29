# 2026-06-21 Caller Live Audio Glitch Tracks

## Summary
Caller live audio could sound glitchy because the iOS monitor was allowed to play OpenAI assistant sideband audio in addition to Telnyx `outbound` media. The app now treats Telnyx `inbound`/`outbound` as the primary monitor tracks and uses assistant sideband audio only as a fallback until Telnyx `outbound` arrives.

## Trigger
The user reported small audio glitches and asked to re-check that the app plays the correct tracks for each live call mode.

## Impact
The operator could hear the assistant with duplicate timing if both Telnyx `outbound` and OpenAI sideband `audio.delta` were present. Short network or scheduling jitter could also produce small playback underflows.

## Root Cause
The live client selected audio mostly by event type. `audio.delta` events from Telnyx and assistant sideband events could both enter `LiveAudioPlayer`, while Telnyx already carries the assistant voice in its `outbound` track. The player also started playback as soon as the first mixed chunk was scheduled, leaving little initial jitter buffer.

## Fix
`Caller/LiveCallCoordinator.swift` now distinguishes Telnyx media from sideband audio. Normal mode plays Telnyx `inbound` and `outbound`; translation mode replaces original Telnyx `inbound` with `translation.audio.delta` only after translated audio has arrived, while keeping Telnyx `outbound` audible. Assistant sideband audio is ignored once Telnyx `outbound` has been received. `Caller/LiveAudioPlayer.swift` now uses a small startup buffer and smaller mix chunks before starting playback.

The production voice handler also includes `trackCounts` in the Telnyx media close log so future tests can confirm whether Telnyx delivered `inbound`, `outbound`, or both tracks.

## Verification
- Production logs from the previous test call showed Telnyx media socket connected, stream started, first frame arrived, and the socket closed with frame count.
- Production DB showed the latest test call had `callerMediaStreamEnabled=true`, `callerMediaStreamTrack=both_tracks`, and `callerMediaStreamCodec=PCMU`.
- Built Caller for Zenta Pro with `xcodebuild -project Caller.xcodeproj -scheme Caller -destination 'platform=iOS,name=Zenta Pro' -derivedDataPath build/DerivedData-ZentaPro ... build`.
- Installed and launched `com.nab.app` on Zenta Pro.
- Deployed `imports/api/channels/server/handlers/voice.js` to production and rebuilt `web`/`worker`.
- Ran `node --check /app/imports/api/channels/server/handlers/voice.js` inside `metacells-web-1`.

## Follow-Ups
Run one new call in normal mode and one in translation mode. In normal mode, expect Telnyx `inbound` plus `outbound` only. In translation mode, expect translated caller audio plus Telnyx `outbound`; original Telnyx `inbound` should remain audible only until the first translation audio frame arrives.

## Search Terms
Caller iOS, live audio glitch, Telnyx inbound, Telnyx outbound, OpenAI sideband audio, translation.audio.delta, trackCounts, jitter buffer
