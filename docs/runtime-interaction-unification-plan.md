# Runtime Interaction Unification Plan

## Goal

Unify human-in-the-loop execution so the same mechanism can work:

- for one cell outside a run
- for a paused step inside `RUN`
- for preview/review loops
- for clarification before proceeding
- for retry / rerun / parameter changes
- for future runtime chat logging such as `=LOG(@media, @text)`

This plan treats `INTERACT()` and `CONFIRM()` as producers of one shared runtime interaction model instead of separate product surfaces.

## Product Decision

Do not model interaction as "a special formula UI".

Model it as a generic `interaction session` attached to an execution context.

Execution context can be:

- `cell-evaluation`
- `runtime-step`

The same transport, storage, and UI contract should support both.

## Why The Current Model Is Not Enough

Current state in the repo:

- `CONFIRM()` and `INTERACT()` emit `runtimeMeta.actionFormulaInvocation`
- backend materializes that into `ActionRequest`
- `INTERACT` keeps preview/chat state in `payload.interaction`
- workbook UI renders a dedicated interact panel for pending requests
- waiting runtime steps can materialize `pendingInvocation.interaction` into `runtime-interaction` requests
- runtime interaction message amendments can rerun the paused run with updated `invocationArgs`
- `confirm` can resume the paused run and `cancel` can fail it
- interaction chat is mirrored into typed `ActionRequestMessages` keyed by `requestKey`
- `RUN` still has status text, commits, and checkpoints, but not yet a fully generalized producer-side message/log API

This already covers the first useful runtime slice, but it still does not fully cover runtime-scoped interaction because:

1. preview rerun for `INTERACT` is rebuilt from workbook/cell context while runtime rerun is run-controlled
2. runtime rerun currently maps only `arg:n` slots back into `invocationArgs`
3. run progress, user chat, confirmations, and future logs are still stored in different shapes
4. request identity is still primarily cell-centric even though runtime control metadata is attached
5. typed message persistence exists, but producer-side logging and richer runtime event types still are not first-class

## Core Direction

Introduce one shared concept:

```text
Interaction Session
```

An interaction session is a persistent human-in-the-loop thread attached to a specific execution context.

It must support:

- messages from runtime
- messages from user
- progress updates
- preview updates
- structured parameter overrides
- confirm / cancel
- rerun / retry
- pause / resume

`ActionRequest` can remain the main persisted record for now, but it must become scope-aware and execution-aware.

## Canonical Model

### 1. Execution Context

Each session must attach to exactly one execution context.

Suggested shape:

```json
{
  "scope": "cell-evaluation",
  "sheetDocumentId": "...",
  "sheetId": "sheet-1",
  "cellId": "C3",
  "runId": "",
  "stepId": ""
}
```

or:

```json
{
  "scope": "runtime-step",
  "sheetDocumentId": "...",
  "sheetId": "sheet-1",
  "cellId": "C3",
  "runId": "run-123",
  "stepId": "await-human"
}
```

For runtime interaction, `runId` and `stepId` are mandatory.

### 2. Session Kind

Suggested normalized kinds:

- `confirm`
- `interact`
- `runtime-interaction`
- `review`
- `conversation`

UI and backend should not key off one formula name. They should key off:

- presence of structured interaction payload
- declared capabilities

### 3. Interaction Payload

Keep `payload.interaction` as the canonical structured contract.

Suggested shape:

```json
{
  "title": "Review generated result",
  "sourceKind": "ai-value|image|video|runtime-step|channel-action",
  "wrappedFormulaSource": "IMAGE(@A1)",
  "effectiveFormulaSource": "IMAGE(\"storm over harbor\")",
  "systemPromptSource": "",
  "systemPrompt": "",
  "slots": [],
  "revisions": [],
  "preview": {},
  "controls": {
    "canMessage": true,
    "canConfirm": true,
    "canCancel": true,
    "canRerun": true,
    "canRetry": false,
    "canRestartFromStep": false,
    "canEditParameters": true
  },
  "rewriteStrategy": "self_contained_formula"
}
```

Important rule:

- `chat` should stop being the only place where the conversation exists
- the source of truth should be a typed message thread

Practical current status:

- `payload.interaction.chat` remains the compatibility payload carried with the request
- the backend mirrors chat events into typed `ActionRequestMessages`
- thread continuity now follows `requestKey`, so rerun-created requests can share one conversation

### 4. Session Thread

Add a unified message stream for runtime and cell interaction.

Suggested shape:

```json
{
  "_id": "...",
  "sessionId": "...",
  "runId": "run-123",
  "stepId": "await-human",
  "requestId": "request-123",
  "role": "system|assistant|user",
  "kind": "message|progress|preview|confirm_request|resolution|artifact|log",
  "text": "Preview updated",
  "media": null,
  "payload": {},
  "createdAt": "..."
}
```

This thread should carry:

- assistant guidance
- user clarifications
- preview updates
- confirm/cancel events
- runtime progress
- future `LOG` output

## What Gets Unified

### `CONFIRM`

`CONFIRM` becomes:

- a small interaction session
- no parameter editing required
- usually `canConfirm=true`, `canCancel=true`, `canMessage=false`

### `INTERACT`

`INTERACT` becomes:

- an interaction session with preview and rerun
- structured slot/revision state
- `canMessage=true`, `canConfirm=true`, `canCancel=true`, `canRerun=true`

### Runtime Step Clarification

A step inside `RUN` can pause and emit:

- request for missing parameter
- request for result review
- request for branch decision
- request for retry or restart

without inventing a different protocol.

### Future `LOG`

`LOG` should append messages into the same thread.

## Implemented So Far

Already implemented in code:

- shared `payload.interaction` contract for formula-driven and runtime-driven interaction
- execution-aware `ActionRequest` identity via `scope`, `runId`, `stepId`
- runtime wait-step materialization into `runtime-interaction`
- runtime amend -> rerun -> rematerialize loop
- runtime confirm/cancel -> resume/fail waiting run
- typed message mirror in `ActionRequestMessages`
- thread read API via `actions.listMessages`

## Next Useful Generalization

The next layer for better universality is to standardize producer-side structured controls beyond positional `arg:n`.

That means runtime producers should be able to declare slots like:

- `branch:publish`
- `retry:mode`
- `target:channel`
- `scope:audience`
- `restart:step`

with deterministic mapping back into run state, instead of per-producer parsing.

### Why `arg:n` Is Not Enough

Current runtime amend/rerun behavior only understands positional slot ids like:

- `arg:0`
- `arg:1`

These map cleanly back into `run.invocationArgs[n]`, which is enough for prompt-like input editing, but not enough for execution control.

Many runtime producers need user input that changes how execution proceeds rather than only what the positional arguments are.

Examples:

- branch choice: `publish` vs `save_draft`
- retry mode: `regenerate_media` vs `edit_caption_only`
- target channel: `instagram` vs `tiktok`
- restart point: `generate-preview` vs `publish-step`

Those are not naturally representable as `invocationArgs[n]`.

### Proposed Slot Namespaces

Standardize slot ids into namespaces:

- `arg:n`
- `control:*`
- `config:*`
- `resource:*`

Meaning:

- `arg:n` updates positional invocation args
- `control:*` updates run-scoped execution controls
- `config:*` updates producer or step configuration overrides
- `resource:*` updates bound resources / selected assets / destinations

### Proposed Control Binding Contract

Runtime-controlled interaction should be able to declare deterministic bindings for named slots.

Suggested shape:

```json
{
  "control": {
    "kind": "virtual-formula-run",
    "runId": "run-123",
    "stepId": "await-external",
    "slotBindings": {
      "control:branch": "state.branch",
      "control:retryMode": "state.retryMode",
      "control:targetChannel": "state.targetChannel",
      "control:restartStep": "resume.restartStep"
    }
  }
}
```

The important idea is not the exact path syntax. The important idea is that the producer explicitly declares where each named slot should be applied, so backend logic does not need custom `if formulaName === ...` branching.

### Backend Apply Layer

The backend should eventually have one generic apply layer:

- `arg:n` -> `run.invocationArgs[n]`
- `control:*` -> run control state
- `config:*` -> step config override
- `resource:*` -> bound resource override

Then the same runtime conversation engine can handle:

- clarification
- parameter amendments
- execution-mode changes
- rerun
- resume from a selected point

without creating a new protocol for every producer.

### Recommended Sequencing

Do not implement this immediately.

When returning to this area, the next sequence should be:

1. define schema for named slot namespaces, starting with `control:*`
2. define `slotBindings` contract for runtime-controlled interactions
3. implement generic backend apply logic for `control:*`
4. add one runtime producer that uses `control:branch` instead of `arg:n`
5. only after that, expand to `config:*` and `resource:*`

That gives one place where the user sees:

- what the runtime is doing
- what it needs
- what was changed
- why it resumed or failed

## Backend Changes

### Implemented Now

- `payload.interaction` is treated as the canonical carrier in UI and backend
- interaction-like request kinds now include `runtime-interaction | review | conversation`
- waiting virtual runs with `pendingInvocation.interaction` are materialized into `ActionRequest`
- runtime interaction requests carry `interaction.control = { kind, runId, stepId }`
- runtime interaction `message` can:
  - patch slot values
  - persist interaction state back to the waiting step
  - rerun the paused run
  - reopen `await-external` when review is still required
- runtime interaction `confirm` resumes the waiting run
- runtime interaction `cancel` fails the waiting run

### Still Needed

### 1. Make `ActionRequest` Execution-Aware

Extend the current request model with:

- `scope`
- `runId`
- `stepId`
- `threadId` or equivalent
- optional `parentRequestId`

`requestKey` and dedupe must include execution context.

Current identity is still not fully execution-aware. Runtime control metadata is present, but dedupe still deserves a proper execution-context-aware key so a later run cannot collide with an older paused session for the same cell.

Recommended request identity:

```text
sheetDocumentId + sheetId + cellId + formulaName + actorId + scope + runId + stepId
```

For pure cell interaction, `runId` and `stepId` can remain empty.

### 2. Add Typed Session Messages

Current run checkpoints and commits are close, but they are not a typed chat/log stream.

Add either:

- a new collection such as `InteractionSessionMessages`
- or a broader `VirtualFormulaRunMessages`

Preferred direction:

- one message collection that can serve both runtime and cell sessions
- runtime sessions link to `runId`
- cell-only sessions link only to cell context

### 3. Split Preview Refresh Into Two Modes

This split now exists in a basic form:

- formula-driven interaction refreshes from workbook state
- runtime-controlled interaction reruns through paused run control

It still needs to be formalized as an explicit runtime contract rather than behavior inferred from `interaction.control`.

### 4. Add Pause/Resume Semantics To Runtime Interaction

When a runtime step asks for input:

1. run moves to waiting state
2. session is created
3. thread receives a request message
4. user responds
5. session state updates
6. runtime either reruns preview or resumes execution

This is implemented for the current waiting virtual-run flow.

### 5. Normalize Controls Into One API

Suggested actions:

- `message`
- `confirm`
- `cancel`
- `rerun`
- `retry`
- `restart_from_step`
- later: `apply_to_source`

For MVP, only some controls must be implemented per producer.

## Required Runtime Changes

### Runtime Producers Must Emit Structured Interaction

Any producer should be able to emit:

- pending status
- structured interaction payload
- declared controls
- enough execution identity to resume correctly

Suggested producer contract:

```json
{
  "pending": true,
  "kind": "runtime-interaction",
  "statusText": "Waiting for review",
  "executionContext": {
    "scope": "runtime-step",
    "runId": "run-123",
    "stepId": "await-human"
  },
  "interaction": {
    "preview": {},
    "slots": [],
    "revisions": [],
    "controls": {}
  }
}
```

### Runtime Must Support Rerun Without Losing Context

For runtime-scoped interaction, rerun must preserve:

- run snapshot
- invocation arguments
- completed step outputs when needed
- temporary interaction overrides

This is now partially implemented for paused virtual runs by preserving the same run and reopening `await-external`, but it is still not a generalized deterministic snapshot contract for every producer.

## UI Direction

## One Interaction Surface

The UI should render one generic interaction panel/thread.

It can be opened from:

- a pending cell
- a run details page
- a global inbox

What changes per session:

- title
- origin label
- available controls
- preview widget
- parameter editor summary

### Thread First, Preview As A Message Type

Do not keep preview outside the conversation model forever.

Preferred direction:

- preview updates appear in the thread as typed messages
- the latest preview can still be pinned at the top for convenience

That lets runtime, interact, and log output share the same visual language.

## Migration Strategy

### Stage 1. Formalize The Contract

1. Keep current `ActionRequest` transport.
2. Add `scope`, `runId`, and `stepId`.
3. Document that `payload.interaction` is generic and not tied only to `INTERACT()`.

### Stage 2. Add Unified Message Thread

1. Introduce typed session/run messages.
2. Mirror new `INTERACT` chat/progress events into that thread.
3. Mirror `confirm` creation/resolution into that thread.
4. Mirror `commitRun` and runtime progress into that thread.

### Stage 3. Split Cell And Runtime Rerun Paths

1. Keep workbook-based preview refresh for cell evaluation.
2. Add paused-run-aware preview refresh for runtime steps.
3. Route by `scope`.

### Stage 4. Runtime Producer Adoption

1. Allow runtime steps to create interaction sessions directly.
2. Add resume-on-resolution for runtime-scoped sessions.
3. Add rerun/retry controls where supported.

### Stage 5. Add `LOG`

1. Implement `LOG` as append-to-thread.
2. Support text and media payloads.
3. Reuse the same websocket/event channel as interaction updates.

## Immediate Implementation Recommendation

Given the current codebase state, the next order should be:

1. make request identity and dedupe explicitly execution-aware
2. add a typed session/run message store
3. standardize named runtime slot semantics beyond `arg:n`
4. document what runtime state must be snapshotted for deterministic rerun
5. add `LOG` on top of the same interaction thread model

## Non-Goals

Not required in the first slice:

- multi-user collaborative editing of one interaction thread
- arbitrary free-form mutation of workbook source cells from chat
- full assistant replacement for all workbook UX
- complex workflow branching UI

## Open Decisions

These are still open after the current implementation:

1. Should session messages live in a new generic collection or inside virtual-formula run storage?
2. Should `ActionRequest` remain the top-level record, or should it become one subtype of a broader interaction session model?
3. For runtime-scoped interaction, what exact state must be snapshotted to guarantee deterministic rerun?
4. Should the workbook panel and run-details panel render the same component with different shells, or two thin wrappers over one session view?
5. Should `confirm` remain a distinct kind, or become a capability profile on top of a generic interaction session?

## Relationship To Existing Docs

This document extends:

- `app/docs/human-action-runtime-plan.md`
- `app/docs/runtime-conversation-contract.md`

Recommended reading order:

1. human action runtime
2. runtime conversation contract
3. this unification plan
