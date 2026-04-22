# Human Action Runtime Plan

Follow-on design for unifying cell interaction and runtime-step interaction lives in:

- `app/docs/runtime-conversation-contract.md`
- `app/docs/runtime-interaction-unification-plan.md`

## Goal

Introduce a universal human-in-the-loop runtime for formulas and workflow steps.

The first consumer is:

- `=CONFIRM(@Text, @mediafile)`
- `=CONFIRM(message, media, channel_action)`
- planned next: `=NOTIFICATION(message, media)`

The runtime must work across:

- desktop app
- mobile app
- future channel-based delivery such as email and Telegram

The runtime must also support future resolution policies such as:

- single-user confirm/cancel
- n-of-m approval
- multi-actor approval chains

This document defines the implementation plan, data model, runtime contract, and rollout order.

## Current Status

Implemented now:

- backend `ActionRequests` and `ActionResponses`
- backend `ActionDeliveries` for transport fanout state
- `=CONFIRM(message, media)` formula
- `=CONFIRM(message, media, channel_action)` deferred execution for supported channel formulas
- request fingerprinting and supersede-on-input-change reset
- aggregation over distinct actor responses with `requiredApprovals`
- targeted recompute after resolution
- desktop approvals inbox
- mobile approvals inbox through the same backend RPC contract
- server-side mobile push delivery for action requests
- shared attachment resolution for workbook/runtime-backed channel media references

Current delivery surface:

- desktop in-app list with confirm/cancel
- mobile in-app list with confirm/cancel
- client-side local notification when a new request appears
- server-side delivery records with `inapp` transport materialized per actor
- server-side mobile push delivery to targeted user devices when configured

Still pending:

- external channel adapters such as email and Telegram
- policy configuration surface for `eligibleActors`, `requiredApprovals`, `rejectionPolicy`
- richer `n-of-m` actor-level UI and admin tooling
- passive notification producer formula built on the same action-request model

## Product Direction

Do not model `CONFIRM()` as "open a local popup from formula evaluation".

Model it as:

- formula evaluation emits an `ActionRequest`
- backend stores it as authoritative state
- available clients receive and present it
- a user response resolves the request
- dependent cells recompute from the resolved request state

This keeps formula semantics stable while allowing many delivery surfaces.

The same model should also support passive delivery producers such as `NOTIFICATION()`:

- formula evaluation emits an owner-targeted request with `kind = notification`
- backend sends mobile push immediately
- the request is archived after push handoff instead of waiting for `Confirm` / `Cancel`
- desktop can still surface it in history/archive as a delivery record

## MVP Formula Contract

Supported formulas:

```text
=CONFIRM(message, media)
```

```text
=CONFIRM(message, media, channel_action)
```

Planned next formula:

```text
=NOTIFICATION(message, media)
```

Arguments:

1. `message`: text shown to the user
2. `media`: attached file, media reference, or artifact reference
3. `channel_action` optional raw channel formula invocation to execute only after `Confirm`

Notes:

- Deferred channel actions are executed once per confirmed request and are not retried automatically from the same confirmed record.
- `INSTAGRAM_POST(@media, ...)` requires a publishable photo/video attachment. Workbook PNG images should be converted to JPEG before the Instagram publish request or normalized by the channel runtime.
- `NOTIFICATION()` should reuse the same request identity and fingerprinting model as `CONFIRM()`, so unchanged recomputes do not emit duplicate mobile pushes.
- `NOTIFICATION()` should target the workbook owner by default, not the currently active workbook actor.
- `NOTIFICATION()` is a passive delivery event, not an approval gate. It should not stay in the pending approvals list after push handoff.

Current deferred-action examples:

```text
=CONFIRM("Publish this post?", @B2, INSTAGRAM_POST(@B2, C2))
```

```text
=CONFIRM("Reply to this post?", @B5, INSTAGRAM_COMMENT(@A5, C5))
```

Planned passive notification example:

```text
=NOTIFICATION("Build finished successfully", @B2)
```

`CONFIRM()` return value:

- `true` after `Confirm` when no deferred action is supplied
- deferred action result after `Confirm` when `channel_action` is supplied
- `false` after `Cancel`
- `false` while waiting for a response

`CONFIRM()` cell state:

- `pending` while request is unresolved
- `resolved` after `true`, `false`, or deferred action result
- `stale` when formula source or effective inputs changed

UI behavior:

- `Confirm` resolves to `true`
- if `channel_action` exists, `Confirm` resolves the request first and then runs the deferred channel formula once
- `Cancel` resolves to `false`
- dismissing or closing the prompt without a choice leaves the request `pending`

Planned `NOTIFICATION()` behavior:

- create an action request with `kind = notification`
- deliver mobile push to the workbook owner
- auto-archive the request after push handoff
- show the record in desktop archive/history instead of the pending approvals list
- if desktop exposes inline controls, they should be dismiss-only rather than `Confirm` / `Cancel`

## Why This Fits The Current Runtime

The current workbook runtime already has the right primitives:

- formula cells become `stale` when source changes
- async work uses `pending`
- virtual formulas already propagate `pendingInvocation`

Relevant files:

- [app/imports/engine/workbook-storage-adapter.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/workbook-storage-adapter.js)
- [app/imports/api/sheets/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/sheets/index.js)
- [app/imports/api/virtual-formulas/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/virtual-formulas/index.js)
- [app/imports/engine/formulas/index.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/index.js)

`CONFIRM()` should reuse this async path instead of adding a one-off side effect.

## Core Runtime Model

### ActionRequest

The central entity is `ActionRequest`.

Suggested fields:

- `_id`
- `kind` (`confirm`, `notification`, later `approve`, `choose`, `review`, `sign`)
- `scope` (`cell-evaluation`, later `workflow-step`)
- `sheetDocumentId`
- `sheetId`
- `cellId`
- `formulaName`
- `requestKey`
- `inputFingerprint`
- `status`
- `payload`
- `resolutionPolicy`
- `deliveryPolicy`
- `createdBy`
- `createdAt`
- `updatedAt`
- `resolvedAt`
- `supersededAt`
- `result`

### ActionResponse

Each user decision should be stored separately.

Suggested fields:

- `_id`
- `requestId`
- `actorId`
- `decision` (`confirm`, `cancel`)
- `channel` (`desktop`, `mobile`, `telegram`, `email`, `api`)
- `deliveryId` optional
- `createdAt`
- `meta`

This is needed for audit, future multisig logic, and debugging.

### ActionDelivery

This can be part of MVP or added in phase 2. The model should be designed for it now.

Suggested fields:

- `_id`
- `requestId`
- `targetType` (`user`, `device`, `channel`)
- `targetId`
- `transport` (`inapp`, `push`, `telegram`, `email`)
- `status` (`pending`, `delivered`, `failed`, `acted`, `expired`)
- `createdAt`
- `updatedAt`
- `lastError`

One request can fan out to many deliveries.

## Request Identity

Two different keys are needed.

### requestKey

Stable identity of the logical request slot.

Recommended shape:

```text
sheetDocumentId + sheetId + cellId + formulaName + actorScope
```

This lets the runtime find the current request that belongs to one cell and one actor scope.

### inputFingerprint

Fingerprint of the effective formula inputs.

Recommended inputs:

- normalized `message`
- media identity
- media content revision, version, or stable content hash when available

If the fingerprint changes:

- old request becomes `superseded`
- result is no longer reused
- a new request is created

This is the correct state reset mechanism.

For `NOTIFICATION()` this fingerprint rule is the dedupe rule:

- no new notification is emitted when the effective inputs are unchanged
- changing the message text or media identity/content creates a fresh notification request

## Actor Scope

`CONFIRM()` must be user-scoped, not globally shared.

For MVP:

- `eligibleActors = [currentUserId]`

This means one user confirming a request does not implicitly confirm it for every user viewing the workbook.

Later, actor scope can support:

- explicit users
- workspace roles
- teams
- service principals

Planned `NOTIFICATION()` targeting:

- default target is the workbook owner user id
- mobile push fanout should use `ownerUserId` / `targetUserIds`, not `eligibleActors`
- this keeps passive delivery stable even when a non-owner collaborator triggers recompute

## Request Status

Recommended statuses:

- `pending`
- `partially-approved`
- `confirmed`
- `cancelled`
- `expired`
- `superseded`

MVP needs only:

- `pending`
- `confirmed`
- `cancelled`
- `superseded`

Planned notification lifecycle:

- create request as `notification`
- send push immediately
- once delivery is handed off, archive it using the resolved/history path rather than leaving it pending
- if delivery cannot be attempted because no mobile target exists, store the request as historical with delivery failure metadata instead of leaving it in approvals

## Resolution Policy

Add policy fields now even if MVP supports only single-user confirmation.

Suggested shape:

```json
{
  "mode": "single",
  "requiredApprovals": 1,
  "eligibleActors": ["user-id"],
  "rejectionPolicy": "single-cancel-fails"
}
```

Future examples:

```json
{
  "mode": "n-of-m",
  "requiredApprovals": 2,
  "eligibleActors": ["u1", "u2", "u3"],
  "rejectionPolicy": "ignore-until-impossible"
}
```

This allows later support for multisig-style flows without reworking the storage model.

## Planned Policy Configuration Surface

Aggregation is implemented on the backend, but policy input is still using defaults.

What is not implemented yet:

- setting `eligibleActors` from formula arguments
- setting `requiredApprovals` from formula arguments
- setting `rejectionPolicy` from formula arguments
- resolving actor ids from workbook/user expressions
- validating policy configuration in the formula authoring UX

The next step should expose policy in a way that keeps `CONFIRM()` readable and backward-compatible without conflicting with the existing third argument used for deferred channel actions.

Recommended rollout order:

1. keep current syntax working:

```text
=CONFIRM(message, media)
```

2. keep deferred action syntax working:

```text
=CONFIRM(message, media, channel_action)
```

3. if policy is added later, add it as an optional fourth argument:

```text
=CONFIRM(message, media, channel_action, policy)
```

4. allow policy to be passed as a structured object or JSON text that normalizes into:

```json
{
  "eligibleActors": ["u1", "u2", "u3"],
  "requiredApprovals": 2,
  "rejectionPolicy": "ignore-until-impossible"
}
```

Recommended semantics:

- missing policy keeps current default single-user behavior
- `eligibleActors` defaults to `[currentUserId]`
- `requiredApprovals` defaults to `1`
- `requiredApprovals` must be clamped to `1..eligibleActors.length`
- invalid policy must fail closed and surface a formula/runtime error instead of silently auto-confirming

Possible future examples:

```text
=CONFIRM(@A1, @B1, INSTAGRAM_POST(@B1, C1), {"eligibleActors":["alice","bob","carol"],"requiredApprovals":2})
```

```text
=CONFIRM(@A1, @B1, INSTAGRAM_POST(@B1, C1), @C1)
```

Where `@C1` could contain a structured policy object or JSON text.

Alternative syntax that should stay optional, not primary:

```text
=APPROVE(message, media, actors, requiredApprovals)
```

This may become a convenience wrapper later, but the core runtime should remain policy-driven so delivery and aggregation are not duplicated across formulas.

### Runtime Integration Plan For Policy

When policy configuration is implemented, the formula/runtime contract should extend in three places:

1. formula execution:
   - parse the optional fourth argument
   - normalize policy
   - attach it to `runtimeMeta.actionFormulaInvocation`
2. server request creation:
   - accept policy in `ensureActionRequest(...)`
   - persist `resolutionPolicy` and derive `deliveryPolicy`
3. client presentation:
   - show actor/progress metadata already returned by the backend
   - no client-side policy calculation

### Validation Rules

When policy configuration is implemented, validation should enforce:

- `eligibleActors` must be a non-empty distinct list
- `requiredApprovals` must be a positive integer
- `requiredApprovals` cannot exceed the number of eligible actors after normalization
- `rejectionPolicy` must be from an allowlist
- unresolved actor references should keep the request from being created

### Compatibility Requirement

Policy configuration must not change the meaning of existing sheets that already use:

```text
=CONFIRM(message, media)
```

Those formulas must continue to behave as single-user confirm/cancel requests without migration.

## Runtime Contract For Formula Evaluation

When `CONFIRM()` is unresolved, evaluation must emit structured async metadata instead of directly touching UI.

Suggested shape:

```json
{
  "pending": true,
  "waitingOn": ["action.confirm"],
  "statusText": "Waiting for confirmation",
  "actionRequestId": "req_123",
  "requestKey": "doc:sheet:cell:user:fingerprint",
  "kind": "confirm"
}
```

This should be attached to the existing `pendingInvocation` path used by virtual formulas and async evaluation.

## Formula Evaluation Lifecycle

When evaluating `CONFIRM(message, media)` or `CONFIRM(message, media, channel_action)`:

1. Normalize inputs.
2. Preserve attachment/media references in the request payload when `media` comes from a cell mention such as `@C10`, so approval inboxes can render image/video/file previews instead of only extracted text.
3. If `channel_action` is provided, preserve its raw formula source without evaluating it during the initial `CONFIRM()` pass.
4. Channel runtimes may normalize deferred media inputs before execution. For example, `INSTAGRAM_POST(@media, ...)` can convert a workbook PNG artifact into a derived JPEG artifact before calling the Instagram publish API.
5. Resolve actor scope for the current session.
6. Compute `requestKey`.
7. Compute `inputFingerprint`.
8. Find current request by `requestKey`.
9. If a matching request exists with the same fingerprint:
   - `confirmed` and no deferred action -> return `true`
   - `confirmed` with deferred action -> execute the deferred channel formula once and return its final result
   - `cancelled` -> return `false`
   - `pending` -> return `false` and `pendingInvocation`
9. If a request exists but the fingerprint changed:
   - mark old request `superseded`
10. Create a new `pending` request.
11. Create one or more deliveries.
12. Return `false` and `pendingInvocation`.

## Response Lifecycle

When a user acts on a request:

1. Validate that the actor is allowed by `resolutionPolicy.eligibleActors`.
2. Record an `ActionResponse`.
3. Recompute aggregate request state.
4. If resolved:
   - store final result
   - set status to `confirmed` or `cancelled`
   - set `resolvedAt`
5. If `confirmed` and the request payload includes `deferredAction`:
   - build the deferred channel invocation from its preserved raw formula source
   - execute the channel handler once
   - store channel output as the request final result
   - store execution error text if the deferred action fails
6. Trigger recompute of dependent cells.

## Headless And Worker Semantics

The runtime must not assume that the executing client can present UI.

If evaluation happens in a server, worker, or otherwise headless context:

- create the `ActionRequest` on the backend
- return `pending`
- deliver to available clients or channels
- never auto-confirm

This is required for mobile approval and channel-based approval.

## Delivery Model

Delivery belongs to policy and transport, not to the formula API.

Correct model:

- `CONFIRM()` creates a request
- delivery layer decides where to deliver it

Wrong model:

- separate formulas for `CONFIRM_EMAIL`, `CONFIRM_TELEGRAM`, and similar

The transport should be selectable through server-side policy and user availability.

## UI Requirements

Every supported client should be able to present the same request model.

For MVP:

- in-app inbox list
- badge or notification
- optional modal when a new request first appears

Request UI must include:

- message text
- media preview or file label
- source location such as workbook, sheet, and cell
- `Confirm`
- `Cancel`

Dismiss without action must leave the request `pending`.

## Mobile Delivery

The mobile app should not need a special formula path.

Required behavior:

- mobile client can query pending requests for the current actor
- mobile receives in-app notification when a request is created
- mobile resolves the request through the same backend action as desktop

The backend remains authoritative. Desktop and mobile only act as request presenters.

Current implementation:

- mobile app calls the shared backend RPC methods `actions.listPending` and `actions.respond`
- mobile UI exposes an `Approvals` tab with request cards and `Confirm` / `Cancel`
- refresh currently uses client polling; push can be layered on later without changing formula semantics

## Future Channel Delivery

Later, delivery adapters can target:

- email
- Telegram
- other channels

These adapters should:

- create `ActionDelivery` records
- send transport-specific notifications
- accept signed or authenticated responses
- map responses back into `ActionResponse`

This must remain a delivery concern, not a formula concern.

## Future Multisig And N-Of-M Approval

The same request model should support:

- one actor approves
- any actor can cancel
- n-of-m approval
- explicit reject rules

Current implementation status:

- backend aggregation over distinct actor responses exists
- request state can become `partially-approved`
- desktop and mobile inboxes show approval progress
- formula-level policy configuration is still pending

Aggregation rules for future `n-of-m`:

- if approvals >= `requiredApprovals`, request becomes `confirmed`
- if success becomes mathematically impossible, request becomes `cancelled`
- otherwise request stays `pending` or `partially-approved`

This can be added later if `ActionResponse` and `resolutionPolicy` are present from the start.

## Persistence Plan

### Phase 1 Collections

Add:

- `ActionRequests`
- `ActionResponses`

Optional in phase 1, but recommended to design for:

- `ActionDeliveries`

### Suggested Server Module Location

Create a dedicated module, for example:

- `app/imports/api/actions/index.js`
- `app/imports/api/actions/server/runtime.js`
- `app/imports/api/actions/server/delivery.js`
- `app/imports/api/actions/server/policy.js`

This avoids burying action logic inside AI-only or virtual-formula-only paths.

## Implementation Plan

### Stage 1. Backend Action Runtime

Goal:

- introduce authoritative request state

Work:

1. Add server collections and helpers for `ActionRequests` and `ActionResponses`.
2. Implement server service functions:
   - `ensureActionRequest(spec)`
   - `resolveActionRequest(requestId, actorId, decision, channel)`
   - `listPendingActionRequestsForActor(actorId)`
   - `recomputeActionRequestState(requestId)`
3. Add indexes for:
   - `requestKey`
   - `status`
   - `createdAt`
   - `eligibleActors`
4. Add supersede logic when `inputFingerprint` changes.

Likely files:

- `app/imports/api/actions/index.js`
- `app/imports/api/actions/server/runtime.js`
- `app/imports/api/actions/server/policy.js`

### Stage 2. Formula Engine Integration

Goal:

- make formulas able to create and observe action requests

Work:

1. Add `CONFIRM.js` under built-in formulas.
2. Extend formula execution context with an action runtime helper.
3. In `CONFIRM.execute(...)`:
   - normalize args
   - call action runtime
   - return `true`, `false`, or `''`
   - attach structured pending invocation when unresolved
4. Register `CONFIRM` in formula index.

Likely files:

- `app/imports/engine/formulas/CONFIRM.js`
- `app/imports/engine/formulas/index.js`
- `app/imports/engine/formula-engine.js`
- `app/imports/engine/formulas/helpers.js`

### Stage 3. Sheet Evaluation And Recompute Wiring

Goal:

- propagate unresolved action requests through the existing async cell pipeline

Work:

1. Extend evaluation output to support `waitingOn: ['action.confirm']`.
2. Teach sheet recompute to treat unresolved `CONFIRM()` like other async dependencies.
3. Trigger targeted recompute when an action request resolves.
4. Preserve stale/pending behavior for dependent cells.

Likely files:

- `app/imports/api/sheets/index.js`
- `app/imports/api/sheets/server/compute.js`
- `app/imports/api/virtual-formulas/index.js`
- `app/imports/ui/metacell/runtime/app-methods-local-compute.js`

### Stage 4. Desktop UI

Goal:

- let desktop users view and resolve requests

Work:

1. Add subscription/API for pending requests assigned to current user.
2. Add in-app inbox UI.
3. Add new request badge or notification.
4. Add resolve actions for `Confirm` and `Cancel`.
5. Optionally show one-shot modal on first delivery.

Likely files:

- `app/imports/ui/app/components/...`
- `app/imports/ui/metacell/runtime/...`
- `app/client/main.css`

The exact component split can be decided after locating the best workbook overlay or app shell insertion point.

### Stage 5. Mobile App Integration

Goal:

- let mobile resolve the same backend requests

Work:

1. Add API for listing pending requests for current user.
2. Add request detail and response action in mobile UI.
3. Add local notifications for newly observed requests.
4. Later replace polling with push delivery without changing the request model.
3. Add push or in-app notification trigger.
4. Resolve requests through the same server endpoint used by desktop.

Likely files:

- `mobile/metacells-mobile-app/src/...`
- backend notification endpoints in `app/imports/api/actions/...`

### Stage 6. Delivery Layer

Goal:

- support multi-surface delivery without changing formula semantics

Work:

1. Add `ActionDeliveries`.
2. Introduce delivery adapter interface:
   - in-app desktop
   - in-app mobile
   - push
   - Telegram
   - email
3. Record delivery attempts and failures.

Likely files:

- `app/imports/api/actions/server/delivery.js`
- channel-specific delivery adapters later

### Stage 7. Multisig And Advanced Policies

Goal:

- support `n-of-m` and more complex approval rules

Work:

1. Expand request aggregation logic to count approvals across responses.
2. Add `partially-approved`.
3. Add policy-driven reject behavior.
4. Add request UI that shows progress such as `2 of 3 approved`.

This should not require schema redesign if the earlier phases are followed.

## API Sketch

Suggested server methods:

- `actions.listPendingForCurrentUser`
- `actions.getRequest`
- `actions.respond`

Suggested internal service calls:

- `ensureActionRequest(spec)`
- `resolveActionRequest(requestId, actorId, decision, channel)`
- `listPendingActionRequestsForActor(actorId)`
- `recomputeActionRequestState(requestId)`

## MVP Scope Recommendation

Ship first:

1. backend `ActionRequests` and `ActionResponses`
2. `CONFIRM()` formula
3. async pending integration
4. desktop inbox and confirm/cancel
5. targeted recompute after resolution

Design now but defer implementation of:

- push
- Telegram
- email
- n-of-m approval
- request expiration
- reminder/escalation

## Open Decisions

These should be explicitly fixed before implementation starts:

1. What stable media identity is available for `inputFingerprint`?
2. Which actor is the default `eligibleActor` for workbook formulas?
3. Should `Cancel` always mean final `false`, or can policy later treat it as a non-final decline?
4. Where is the best desktop insertion point for a global action inbox?
5. Which auth model should channel-based responses use: signed links, authenticated session, or both?

## Recommended First Task Breakdown

If implementation starts now, use this order:

1. Add `ActionRequests` and `ActionResponses`.
2. Build `ensureActionRequest(...)` and `resolveActionRequest(...)`.
3. Add `CONFIRM.js` and register the formula.
4. Thread `pendingInvocation` for `action.confirm`.
5. Add recompute trigger on resolution.
6. Add a minimal desktop inbox UI.
7. Add mobile inbox UI.
8. Add transport adapters later.

This keeps the first slice small while preserving the architecture needed for mobile and multisig expansion.
