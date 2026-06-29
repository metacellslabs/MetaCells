# 2026-06-20 Caller iOS Prod API Gap

## Summary
The Caller iOS app could show contacts, but actions after contact selection failed because the client was built to call `https://app.metacells.dev/api/caller/...` before those backend routes existed. The fix adds a production-facing Caller API wrapper around the existing MetaCells voice channel flow.

## Trigger
The user launched Caller on the physical Zenta Pro device and reported that contacts could be selected, then an error appeared.

## Impact
The iOS app could not place calls or load call history against the production origin. The risk was adding a public telephony endpoint without authentication while trying to unblock the app.

## Root Cause
The first Caller app implementation documented a backend contract but did not implement the server routes in `imports/api/channels/server/handlers/voice.js`. The app also exposed backend route details in Settings and did not guard empty access-token state.

## Fix
Added authenticated `/api/caller/calls` routes to the voice middleware, backed by `VoiceFormulaState` and the existing `=call(...)` Telnyx/OpenAI SIP path. The iOS app now hardcodes the production origin, hides route details from Settings, and shows a clear error when the Caller access token is missing.

Follow-up live join work added a token-protected `WS /api/caller/calls/:callId/live` sideband connection. The iOS app can connect when `Connect me too` is enabled, stream live transcript/status events, use Speech recognition to send spoken operator instructions into the active OpenAI Realtime session, and play assistant PCM16 audio deltas when OpenAI emits them.

## Verification
- Built and launched Caller on Zenta Pro with Xcode/devicectl.
- Ran `xcodebuild -project Caller.xcodeproj -scheme Caller -destination 'platform=iOS,name=Zenta Pro' -allowProvisioningUpdates DEVELOPMENT_TEAM=8S59M7JQ55 build`.
- Ran `/opt/homebrew/bin/node --check imports/api/channels/server/handlers/voice.js`.
- Attempted `node --test tests/voice-channel.test.mjs`; local Postgres test DB at `127.0.0.1:5433` was unavailable, so DB-backed voice tests did not run.
- Deployed the Caller backend wrapper to `https://app.metacells.dev` by selectively syncing the touched app files to `/opt/MetaCells`, rebuilding/recreating `web` and `worker`, and restarting Caddy after its active health check held a stale upstream state during container recreation.
- Set `METACELLS_CALLER_API_TOKEN` in the production `.env` without printing the secret.
- Verified public `/api/auth/config` returns HTTP 200, unauthenticated public `GET /api/caller/calls` returns `401 caller-unauthorized`, and authorized public `GET /api/caller/calls` returns HTTP 200.
- Fixed a production-only history failure where the document store rejected `$regex` by querying recent `kind: "call"` records and filtering Caller action ids in application code.
- Verified the live join update with JS syntax checks, a no-DB fake WebSocket smoke that sends `operator.instruction` into an active monitor, and a generic iOS build. DB-backed voice tests still require local Postgres on `127.0.0.1:5433`.

## Follow-Ups
Enter the production Caller token into the iOS app Settings on Zenta Pro and place a real E.164 test call with `Connect me too` enabled. Validate live transcript, spoken operator instruction injection, and whether OpenAI emits enough sideband assistant audio for useful monitoring. Add a Telnyx media-stream/conference path if full raw callee audio must be heard live rather than only in the final recording.

## Search Terms
Caller iOS, Zenta Pro, api/caller/calls, METACELLS_CALLER_API_TOKEN, voice_formula_state, Telnyx, OpenAI SIP, app.metacells.dev
