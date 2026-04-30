# Mobile Required Channel OAuth Install Implementation Plan

## Status

Draft implementation plan for this product behavior:

- a user installs a formula from mobile
- the install flow checks whether all required channels are configured for that user
- if a required channel is missing and supports OAuth, mobile starts OAuth immediately
- the resulting channel connection is stored on the server
- the install flow can continue without waiting for the first formula execution to fail

Related documents:

- [Mobile Virtual Formula Scheduling Gap Analysis](/Users/zentelechia/projects/MetaCells/apps/app/docs/automations/mobile-virtual-formulas-scheduling-gap-analysis.md)
- [Cloud Runtime, Identity, and Channel OAuth Plan](/Users/zentelechia/projects/MetaCells/plans/channels/cloud-runtime-identity-and-channel-oauth-plan.md)
- [Channel Development Guide](/Users/zentelechia/projects/MetaCells/apps/app/docs/channel-development-guide.md)

## Short Answer

Most of the server-side primitives already exist.

What is missing is the mobile orchestration layer:

- mobile install currently does not inspect required channel dependencies
- mobile does not yet create or reconcile missing channel records during install
- mobile does not yet start channel OAuth during install
- mobile does not yet consume channel OAuth callback results

Because of that, mobile install succeeds locally, but the first execution can still fail later with "channel is not connected".

## Goal

Make mobile install dependency-aware for formulas that declare `definition.requiredChannels`, with the following behavior:

1. mobile reads required channel requirements during install
2. mobile checks server-side user settings for matching configured channels
3. if a required channel package is missing, the server activates it for that user
4. if a required channel exists but is not connected, mobile starts OAuth immediately
5. OAuth result is stored in the user-scoped server settings document
6. mobile install returns with a clear ready/not-ready state for each required channel

## Non-Goals

This plan does not attempt to solve:

- generic non-OAuth channel setup flows that require manual secrets entry
- channel label rebinding UI for multiple installed accounts
- workbook-time channel remapping for imported formulas
- full migration of mobile installs from local-device state to cloud-owned installation state
- desktop UX changes beyond sharing the same server APIs

## Current Repository State

### 1. Virtual formula packages already declare required channels

The package definition model already supports `requiredChannels`, and install requirements already derive `requiredChannelPackages` from that metadata.

Relevant code:

- `apps/app/imports/api/virtual-formulas/index.js`
- `apps/app/imports/api/hub/index.js`

This means the dependency signal already exists in package metadata and does not need to be inferred from formula source for the first implementation.

### 2. Server can already create executable channel records

The server already supports creating a channel instance from an installed channel package:

- `settings.addCommunicationChannelPackage`

Relevant code:

- `apps/app/imports/api/settings/index.js`

This is the right primitive to use when install-time requirements say "this connector must exist for the user".

### 3. Server already supports interactive channel OAuth

The server already exposes:

- `channels.oauth.getConnectUrl`

and Instagram already supports mobile return targets such as:

- `metacells-mobile-app://oauth?provider=instagram`

Relevant code:

- `apps/app/imports/api/channels/server/index.js`
- `apps/app/imports/api/channels/server/handlers/instagram.js`
- `apps/app/imports/api/channels/server/oauth-sessions.js`

### 4. Workbook execution already uses user-scoped settings

Workbook-owned channel formula invocations already resolve settings from workbook ownership rather than from a shared singleton fallback.

That is important because the install-time channel connection must be created for the same user scope that runtime execution will later read.

Relevant code:

- `apps/app/imports/api/channels/server/handlers/instagram.js`
- `apps/app/imports/api/settings/index.js`

### 5. Mobile install is still local-first and dependency-blind

Mobile `install_automation` currently:

- downloads the marketplace package
- derives input schema
- stores the installed automation in local Tauri state

It does not currently:

- read required channels from the package
- ask the backend to activate missing channels
- ask the backend whether those channels are connected
- start channel OAuth

Relevant code:

- `apps/mobile/src-tauri/src/lib.rs`
- `apps/mobile/src/App.jsx`

### 6. Mobile callback handling exists for sign-in, not for channel OAuth

The mobile app already knows how to:

- open a browser for sign-in
- consume a sign-in callback

It does not yet have the same round-trip for channel OAuth callback payloads.

Relevant code:

- `apps/mobile/src-tauri/src/lib.rs`

## Product Behavior Target

When a mobile user taps Install on a formula that requires `instagram`:

1. the app installs the automation metadata locally as it does today
2. the app inspects the package's `requiredChannels`
3. the app asks the server to ensure the required channel package/record exists for the signed-in user
4. if the required channel is already connected, install completes normally
5. if the required channel exists but is not connected, the app starts OAuth immediately
6. after OAuth callback, the server stores the connected account in the user's channel settings
7. mobile shows the install as ready to run

If the required channel cannot be connected automatically, mobile should show a structured blocking state instead of silently deferring failure to first run.

## Proposed Implementation

## Phase 1. Add a server-side install dependency resolution RPC

Add a new authenticated RPC or REST endpoint dedicated to mobile install-time dependency reconciliation.

Suggested shape:

```json
POST /api/v1/runtime/installations/resolve-dependencies
{
  "slug": "formula-slug"
}
```

Suggested response:

```json
{
  "ok": true,
  "requiredChannels": [
    {
      "connectorId": "instagram",
      "label": "Instagram",
      "oauth": true,
      "channelId": "channel-123",
      "status": "needs-oauth",
      "authState": "pending-config",
      "connectUrl": "metacells-mobile-app://..."
    }
  ]
}
```

Server responsibilities:

1. load package metadata for the target formula
2. read `definition.requiredChannels`
3. ensure the corresponding channel package is available for the runtime
4. ensure a channel instance record exists for the current user
5. inspect existing user-scoped `communicationChannels`
6. classify each requirement into:
   - `ready`
   - `needs-oauth`
   - `needs-manual-config`
   - `unsupported-on-mobile`

This should live on the server because the server already owns:

- package metadata normalization
- channel package activation
- user-scoped settings
- OAuth session creation

### Why add a dedicated endpoint instead of reusing existing pieces from mobile

Reconstructing this flow in the mobile client from multiple low-level calls would be fragile.

The client should not need to know:

- how to map package metadata into channel package activation
- when to call `settings.addCommunicationChannelPackage`
- how to choose an existing channel instance
- when a channel should be considered ready enough to skip OAuth

That policy should remain server-side.

## Phase 2. Reuse existing channel activation logic on the server

For each required channel dependency:

1. resolve `requiredChannelPackages`
2. ensure the channel package is installed if needed
3. call existing activation logic similar to `settings.addCommunicationChannelPackage`
4. return the resulting `channelId`

The initial implementation should prefer:

- one channel instance per required connector per user, unless one already exists

Do not introduce install-time multi-account channel selection in the MVP.

Selection rule for MVP:

1. prefer an existing enabled channel for the same `connectorId`
2. otherwise activate one channel from the required package

## Phase 3. Extend the server response with OAuth readiness

For OAuth-capable connectors:

1. inspect the activated or existing channel record
2. determine whether it is already connected
3. if not connected, call existing `channels.oauth.getConnectUrl` logic server-side
4. return `connectUrl` in the dependency resolution response

This keeps the mobile client simple:

- it only needs to open the returned URL
- it does not need to build connect requests itself

Suggested readiness heuristic for MVP:

- `ready` when `authState === "connected"` or an equivalent OAuth grant/account state exists
- `needs-oauth` when the connector supports OAuth and no connected grant is present
- `needs-manual-config` when the connector does not support OAuth and still lacks required config

## Phase 4. Add mobile channel OAuth start flow

Mobile already has the pattern for auth sign-in:

- request start URL
- open browser
- return via app callback

Mirror that for channel OAuth.

Suggested new Tauri command:

- `start_mobile_channel_oauth`

Suggested inputs:

```json
{
  "url": "https://provider.example/authorize?...",
  "connectorId": "instagram",
  "channelId": "channel-123"
}
```

Behavior:

1. on iOS, open via the same in-app browser helper used for sign-in
2. on non-iOS, return the URL to the web layer for opening
3. store pending mobile OAuth context if needed for UI continuity

## Phase 5. Add mobile channel OAuth callback consumption

Add a second callback parser in `apps/mobile/src-tauri/src/lib.rs` for channel OAuth results.

It should be parallel to, but distinct from, MetaCells sign-in callback parsing.

Suggested callback contract:

- `metacells-mobile-app://oauth?...`

Expected query parameters:

- provider
- connector id or channel id when available
- oauth status
- oauth message

The mobile client should:

1. persist the pending callback payload
2. surface it to the React layer through bootstrap or an explicit command
3. refresh dependency status from the server after callback
4. clear the pending callback payload after consumption

Important: mobile should not store external provider tokens locally. The callback is only a completion signal; the server remains the token owner.

## Phase 6. Extend mobile install UX with a blocking dependency step

Today install flows directly into open/run.

The new mobile install UX should insert a dependency reconciliation stage:

1. user taps Install
2. install metadata is downloaded as today
3. mobile requests dependency resolution from server
4. if all requirements are `ready`, proceed normally
5. if any requirement is `needs-oauth`, present a connect step and start OAuth
6. if any requirement is `needs-manual-config`, stop install completion and show why

Suggested lightweight UX copy:

- `Connect Instagram to finish setup`
- `This formula needs Instagram before the first run`
- `Connected`
- `Needs sign-in`
- `Needs manual setup on web`

The initial UI can be a simple blocking card rather than a full settings surface.

## Phase 7. Preserve install result separately from readiness state

Do not overload "installed" to mean "fully runnable".

The mobile model should distinguish:

- installed locally
- dependencies ready
- dependencies blocked

Suggested local state additions:

- `dependency_status`
- `required_channels`
- `setup_blocking_reason`
- `last_dependency_check_at`

This allows the app to:

- show the automation in "My automations"
- mark it as needing setup
- retry setup later without reinstalling

## Phase 8. Add server-side recheck endpoints for later recovery

After install, the user may reconnect channels elsewhere.

Mobile needs a way to re-evaluate readiness without reinstalling the formula.

Suggested endpoint:

```json
POST /api/v1/runtime/installations/:installId/check-dependencies
```

This should return the same normalized requirement state used during install.

## Data Model Changes

## Mobile local state

Extend installed automation state in `apps/mobile/src-tauri/src/lib.rs` with optional dependency metadata:

- `required_channels`
- `dependencies_ready`
- `dependencies_status`
- `setup_state`
- `setup_error`

This is UI/cache state only.

The source of truth for actual channel connection state remains server-side.

## Server response model

Introduce a normalized required-channel result shape:

```json
{
  "connectorId": "instagram",
  "label": "Instagram",
  "oauth": true,
  "channelId": "abc",
  "packageId": "pkg-123",
  "status": "needs-oauth",
  "authState": "pending-config",
  "accountLabel": "",
  "connectUrl": "https://...",
  "message": "Connect Instagram to continue"
}
```

Use this same shape for:

- install-time dependency resolution
- post-callback recheck
- later troubleshooting UI

## Recommended Delivery Order

## Slice 1. Server dependency resolution endpoint

Deliver first:

- load required channel requirements from package metadata
- activate missing channel package/record
- classify channel readiness

No mobile callback work yet.

Success criterion:

- mobile can ask one server endpoint whether a just-installed formula is runnable

## Slice 2. Server-generated OAuth start URL in dependency response

Deliver next:

- for OAuth-capable channels, include `connectUrl`

Success criterion:

- mobile can detect exactly when it should start OAuth

## Slice 3. Mobile start OAuth flow

Deliver next:

- add Tauri command and React flow to open channel OAuth URL

Success criterion:

- from the dependency screen, user can launch provider auth

## Slice 4. Mobile callback parsing and refresh

Deliver next:

- parse `metacells-mobile-app://oauth`
- refresh dependency readiness after callback

Success criterion:

- returning from Instagram OAuth marks the dependency as connected without manual refresh

## Slice 5. Install/setup UX polish

Deliver last:

- "installed but needs setup" badges
- retry connect
- retry dependency check

Success criterion:

- user understands whether the formula is runnable before first execution

## Testing Plan

## Server tests

Add tests for:

1. package with no `requiredChannels` returns `ready`
2. package with required OAuth channel and existing connected record returns `ready`
3. package with required OAuth channel and no channel record activates the package and returns `needs-oauth`
4. package with required OAuth channel and disconnected channel record returns `needs-oauth`
5. package with required non-OAuth channel returns `needs-manual-config`

Relevant test areas:

- `apps/app/tests/main.js`
- targeted server tests near channel handler and settings flows

## Mobile tests

Add tests for:

1. install flow enters dependency step when required channels exist
2. dependency step opens OAuth URL
3. callback payload is consumed and dependency check reruns
4. automation remains installed but marked blocked when setup is incomplete

## Manual QA scenarios

1. Fresh mobile user installs Instagram-dependent formula, connects Instagram, then runs formula successfully.
2. Existing connected user installs the same formula and sees no dependency blocker.
3. User cancels provider auth and the app keeps the formula installed but blocked.
4. User completes OAuth on another device and mobile recheck marks the automation ready.

## Open Questions

1. Should install be blocked entirely until dependencies are connected, or should the formula appear installed with a `Needs setup` state?
   Recommended: installed with `Needs setup`, because install and readiness are separate concerns.

2. When multiple channels of the same connector exist, should mobile choose automatically or ask the user?
   Recommended MVP: choose the first enabled connected record; defer explicit selection UI.

3. Should dependency resolution run before local install persistence or after?
   Recommended: persist local install first, then run dependency reconciliation, so interrupted setup does not force reinstallation.

4. Should mobile support non-OAuth channel setup directly?
   Recommended MVP: no. Show `Finish setup on web` for non-OAuth connectors.

## Recommended MVP Boundary

The smallest end-to-end useful slice is:

1. mobile install reads `requiredChannels`
2. server ensures required executable channel record exists
3. server returns readiness and `connectUrl` for OAuth connectors
4. mobile opens OAuth
5. mobile consumes channel OAuth callback
6. mobile refreshes readiness and marks the automation ready

This delivers the user-visible win without requiring:

- full cloud install migration
- full mobile channel settings UI
- multi-account selection
- support for every channel type on day one

Instagram is the best first connector because:

- its mobile return target is already modeled in the server code
- its runtime failure mode is already clear
- it is a concrete example of a formula that should not wait until first execution to discover missing auth
