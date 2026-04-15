# Explicit Scheduled Invocations Plan

Implementation task breakdown for this plan lives in:

- [app/docs/automations/explicit-scheduled-invocations-work-breakdown.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/explicit-scheduled-invocations-work-breakdown.md)

## Goal

Replace the current implicit schedule detection behavior with an explicit scheduling model built around:

- `RUN_ON(description, target, with_confirmation=true)`
- `RUN_AT(when, target, with_confirmation=true)`

The new model must work:

- for direct sheet cells
- for runtime-controlled execution inside `RUN`
- with the existing durable jobs backend
- with the existing confirmation flow
- with scalable run history and observability

This document defines the product contract, data model, execution model, RPC surface, migration plan, and rollout order.

## Product Direction

Do not infer schedules from arbitrary cell text or computed values.

Do not keep two parallel product behaviors where:

- some schedules are created explicitly
- some schedules appear implicitly because text "looks like" a schedule

That behavior is not obvious to users and makes ownership, editing, and debugging harder.

The new product rule is simple:

- schedules exist only when the user creates them explicitly
- `RUN_ON(...)` uses AI only to normalize a user-provided scheduling description
- `RUN_AT(...)` uses deterministic time/date input
- schedule creation, editing, history, and confirmation all resolve through one explicit backend model

Transport note:

- command/query methods such as pause, resume, remove, and run-now can stay on the existing RPC surface
- live schedule/run updates should be broadcast on the websocket event stream so open history panels and workbook UI do not need polling

## Current Behavior To Remove

The current backend scheduling path in:

- [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
- [app/imports/lib/cell-schedule.js](/Users/zentelechia/projects/MetaCells/app/imports/lib/cell-schedule.js)

includes implicit detection behavior that should be removed.

That includes:

- schedule detection jobs such as `schedules.detect_cell`
- text heuristics such as `shouldConsiderScheduleText`
- AI extraction from arbitrary cell text such as `detectScheduleFromText`
- workbook-save hooks that enqueue schedule detection from changed `cell.source` or `cell.value`
- `origin: detected` as a supported product path

After this change, the runtime must not create or mutate schedules just because a cell contains schedule-like text.

## Formula Contract

### `RUN_ON`

```text
=RUN_ON(description, target, with_confirmation=true)
```

Arguments:

1. `description`
   - natural-language schedule description
   - example: `"every weekday at 09:00"`
2. `target`
   - deferred invocation target
   - may be inline invocation source
   - may be a source-cell reference via `@mention`
3. `with_confirmation`
   - optional boolean
   - defaults to `true`

Behavior:

- parses `description` into a normalized schedule spec using the configured AI provider
- persists or updates the schedule registration for the current execution context
- returns a user-facing display like `Next run on Apr 20, 2026, 09:00`

### `RUN_AT`

```text
=RUN_AT(when, target, with_confirmation=true)
```

Arguments:

1. `when`
   - deterministic time/date input
   - may later support structured specs, but MVP should prioritize one-shot datetime and explicit recurring specs
2. `target`
   - deferred invocation target
   - may be inline invocation source
   - must support `@mention` so the user can pick a cell instead of rewriting the formula
3. `with_confirmation`
   - optional boolean
   - defaults to `true`

Behavior:

- normalizes the explicit time/date input without AI when parsing is unambiguous
- persists or updates the schedule registration for the current execution context
- returns a user-facing display like `Next run on Apr 20, 2026, 09:00`

## Target Contract

The scheduled target must not be stored as a computed scalar value.

It must be stored as a deferred invocation descriptor.

Suggested canonical shape:

```json
{
  "kind": "inline_source | source_cell_ref",
  "sheetId": "sheet-1",
  "cellId": "A1",
  "source": "EMAIL_SEND(@B1, @C1)"
}
```

Rules:

- `inline_source`
  - stores the raw invocation source directly
  - may execute directly when it resolves to a supported runtime formula
- `source_cell_ref`
  - stores workbook ownership and the referenced source cell
  - execution reads the current `cell.source` at run time
- nested interactive formulas such as `CONFIRM(...)` and `INTERACT(...)` should stay out of the inline scheduler path because scheduled invocations already own confirmation/review state
- computed display value is never a valid source of truth for deferred execution

This is required so `RUN_AT(..., @A1)` behaves as "run the formula/action defined in `A1`", not "run the current displayed value from `A1`".

## Mention Semantics

`RUN_AT` and `RUN_ON` need first-class by-reference handling for the `target` argument.

The existing scalar argument helpers are not enough because:

- `helpers.firstScalar(args[index])` collapses the target into a value
- the scheduling layer needs a source reference, not a computed value

Required behavior:

- the formula runtime must expose when the second argument is a source-cell mention
- that mention must preserve:
  - referenced `sheetId`
  - referenced `cellId`
  - by-reference semantics

This may require a formula-runtime extension for deferred-invocation arguments rather than only scalar arguments.

## Canonical Schedule Model

Do not use cron as the only stored representation.

AI may produce cron as one output form, but the canonical persisted model should be an explicit normalized schedule spec.

Suggested shape:

```json
{
  "kind": "once | daily | weekly | monthly | interval | cron",
  "timezone": "Europe/Helsinki",
  "originalDescription": "every weekday at 9",
  "resolvedSpec": {
    "kind": "weekly",
    "time": "09:00",
    "daysOfWeek": [1, 2, 3, 4, 5]
  },
  "nextRunAt": "2026-04-20T09:00:00+03:00"
}
```

Why:

- `RUN_AT` does not naturally map to cron in all cases
- explicit schedule editing is easier against structured fields
- timezone handling and DST behavior are clearer with a structured model
- user-visible summaries should come from normalized schedule fields, not from reverse-parsed cron strings

## Persistence Model

Add two new durable entities.

### `scheduled_invocations`

This is the authoritative schedule registration.

Suggested fields:

- `_id`
- `scope`
  - `cell-evaluation`
  - `runtime-step`
- `sheetDocumentId`
- `sheetId`
- `cellId`
- `runId`
- `stepId`
- `formulaName`
  - `RUN_ON` or `RUN_AT`
- `scheduleInput`
  - original user input
- `scheduleSpec`
  - normalized structured schedule
- `target`
  - deferred invocation descriptor
- `withConfirmation`
- `timezone`
- `status`
  - `active`
  - `paused`
  - `disabled`
- `nextRunAt`
- `lastRunAt`
- `lastRunId`
- `createdAt`
- `updatedAt`

Suggested identity:

```text
scope + owner context + formula slot
```

For sheet cells:

```text
sheetDocumentId + sheetId + cellId
```

For runtime-scoped schedules:

```text
sheetDocumentId + runId + stepId + schedule slot key
```

### `scheduled_runs`

This is the user-facing execution history.

Suggested fields:

- `_id`
- `scheduleId`
- `scope`
- `sheetDocumentId`
- `sheetId`
- `cellId`
- `runId`
- `stepId`
- `dueAt`
- `targetSnapshot`
- `status`
  - `queued`
  - `awaiting_confirmation`
  - `running`
  - `completed`
  - `failed`
  - `cancelled`
  - `skipped`
- `statusText`
- `actionRequestId`
- `jobId`
- `startedAt`
- `completedAt`
- `result`
- `error`
- `createdAt`
- `updatedAt`

This record should represent one concrete occurrence of one schedule.

`job_logs` remain infrastructure logs. They are not the primary user-facing history model.

## Why `scheduled_runs` Must Be Separate From `job_logs`

The jobs layer already provides:

- durable execution
- retries
- backend portability
- infra-level logs

But the product needs a higher-level execution history:

- one row per scheduled occurrence
- stable status across confirmations and reruns
- a place to link confirmation requests
- a place to store final business result instead of raw executor details

`View logs` in the UI should therefore open `scheduled_runs` history first, with an optional drill-down into raw job logs.

## Execution Context Unification

This feature must use one backend model for both:

- sheet-level scheduling
- runtime-step scheduling inside `RUN`

Suggested execution context shape:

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

This follows the same direction already established in:

- [app/docs/runtime-interaction-unification-plan.md](/Users/zentelechia/projects/MetaCells/app/docs/runtime-interaction-unification-plan.md)

The scheduler should care about:

- ownership
- target resolution
- due-time materialization
- confirmation bridging
- execution and history

It should not care whether the owner originated in a normal sheet cell or in a runtime-controlled step.

## Execution Flow

### 1. Registration During Formula Evaluation

When `RUN_ON` or `RUN_AT` evaluates:

1. resolve owner execution context
2. normalize the schedule input
3. normalize the deferred `target`
4. upsert one `scheduled_invocations` record
5. compute `nextRunAt`
6. return a display value like `Next run on ...`

The formula should behave like a declarative schedule registration, not like immediate execution.

### 2. Dispatcher Materialization

A dispatcher process scans active schedules where:

- `status = active`
- `nextRunAt <= now`

For each due schedule:

1. create one `scheduled_runs` record
2. immediately compute and persist the next `nextRunAt`
3. enqueue the execution job

This order matters.

The next occurrence must be computed at materialization time, not after completion, so one slow or stuck run does not block future occurrences.

### 3. Executor

The execution job:

1. loads the `scheduled_runs` record
2. resolves the target source
3. if `withConfirmation = true`:
   - create an `ActionRequest`
   - set `scheduled_runs.status = awaiting_confirmation`
4. on confirmation:
   - execute the target
   - set `scheduled_runs.status = running`
5. on success:
   - set `scheduled_runs.status = completed`
6. on failure:
   - set `scheduled_runs.status = failed`

### 4. Confirmation Bridge

Do not create a new confirmation mechanism.

Reuse the existing human-action runtime in:

- [app/imports/api/actions/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)
- [app/imports/engine/formulas/CONFIRM.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/CONFIRM.js)

The main addition is ownership and linkage:

- the `ActionRequest` payload should point back to `scheduleId` and `scheduledRunId`
- resolving the request should resume the scheduled occurrence, not a normal cell wait state

## UI Contract

### Cell Display

After normalization, the formula cell should show:

- `Next run on ...`

The actual formatted text may vary by locale, but it should communicate:

- the next due time
- optionally whether confirmation is required

### Schedule Indicator

The cell indicator tooltip should expand beyond a generic schedule summary and include:

- next run
- confirmation mode

That likely means the current local-only schedule tooltip path in:

- [app/imports/ui/metacell/runtime/cell-render-model.js](/Users/zentelechia/projects/MetaCells/app/imports/ui/metacell/runtime/cell-render-model.js)

will need a server-backed enrichment path for explicit scheduled invocations.

### Context Menu

The cell context menu should support:

- `Edit schedule`
- `View logs`

Later additions can include:

- `Pause schedule`
- `Run now`

### Logs Navigation

`View logs` should open schedule history for the owning schedule or cell context.

It should not jump directly to raw `jobs.logs`.

The user should see:

- due time
- confirmation status
- execution outcome
- retry/failure state

with drill-down into infra logs only when needed.

## RPC / API Contract

Suggested initial RPC surface:

- `schedules.upsertExplicit(input)`
- `schedules.getByOwner(input)`
- `schedules.pause(scheduleId)`
- `schedules.resume(scheduleId)`
- `schedules.delete(scheduleId)`
- `schedules.listRuns(input)`
- `schedules.getRun(runId)`
- `schedules.runNow(scheduleId)`

Suggested input shape for upsert:

```json
{
  "scope": "cell-evaluation",
  "sheetDocumentId": "doc-1",
  "sheetId": "sheet-1",
  "cellId": "B3",
  "formulaName": "RUN_AT",
  "scheduleInput": {
    "kind": "explicit-datetime",
    "raw": "2026-04-20 09:00"
  },
  "target": {
    "kind": "source_cell_ref",
    "sheetId": "sheet-1",
    "cellId": "A1"
  },
  "withConfirmation": true,
  "timezone": "Europe/Helsinki"
}
```

Suggested list-runs selector shape:

```json
{
  "scheduleId": "schedule-1",
  "sheetDocumentId": "doc-1",
  "sheetId": "sheet-1",
  "cellId": "B3",
  "limit": 100
}
```

## Formula Runtime Requirements

The formula engine needs one new capability:

- preserve deferred invocation references for target arguments

The formula layer must be able to distinguish:

- a scalar datetime argument
- a target mention argument
- inline invocation source

This likely means adding a helper or invocation metadata path rather than reusing only scalar extraction helpers.

## Interaction With Existing Jobs Layer

The existing durable jobs layer remains the execution backbone.

Use it for:

- dispatch wakeups
- executor jobs
- retries
- heartbeat
- cancellation

But keep the schedule read model separate from low-level job state.

Good separation:

- `scheduled_invocations`
  - schedule registration read model
- `scheduled_runs`
  - business-level execution history
- `jobs`
  - infra execution control plane
- `job_logs`
  - infra debug trace

## Migration Plan

### Phase 1: Disable Implicit Detection

Remove:

- `schedules.detect_cell`
- all detection enqueue paths
- all detection heuristics

After this phase, saving a workbook must not produce new schedules from arbitrary text.

### Phase 2: Introduce Explicit Schedule Records

Add:

- `scheduled_invocations`
- `scheduled_runs`
- explicit upsert and listing RPCs

### Phase 3: Formula Registration

Implement:

- `RUN_ON`
- `RUN_AT`
- by-reference mention support for `target`

### Phase 4: Dispatcher and Executor

Implement:

- due schedule materialization
- occurrence history
- confirmation bridge
- execution result persistence

### Phase 5: UI

Implement:

- `Next run on ...` display
- context-menu `View logs`
- history page/panel

### Legacy Data

If legacy schedule rows exist from the implicit system:

- detected schedules should not continue as a hidden product behavior

Preferred policy:

- drop legacy manual `cell.schedule` rows instead of migrating them into the explicit model
- disable or drop implicit detected schedules unless they can be cleanly re-expressed as explicit registrations

This is safer than preserving surprising hidden behavior forever.

## State Machine

### `scheduled_invocations`

```text
active -> paused
active -> disabled
paused -> active
disabled -> active
```

### `scheduled_runs`

```text
queued -> awaiting_confirmation
queued -> running
awaiting_confirmation -> running
awaiting_confirmation -> cancelled
running -> completed
running -> failed
queued -> skipped
```

Notes:

- `skipped` is for stale, superseded, or invalidated occurrences
- retries should remain visible under the same `scheduled_runs` record where possible, instead of creating unrelated duplicate history items

## Rollout Checklist

1. remove implicit schedule detection
2. add explicit schedule persistence model
3. add formula target by-reference support
4. implement `RUN_ON` and `RUN_AT`
5. bridge scheduled occurrences into the existing confirmation runtime
6. add schedule run history surface
7. add context-menu `View logs`

## Immediate Task Breakdown

### Backend

- add `scheduled_invocations`
- add `scheduled_runs`
- add explicit schedule RPC methods
- add dispatcher and executor handlers
- bridge `scheduled_runs` to `ActionRequest`
- remove implicit detection path from [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)

### Formula Runtime

- add by-reference target handling for mention arguments
- implement `RUN_ON`
- implement `RUN_AT`

### Frontend

- render `Next run on ...`
- expose `View logs`
- add schedule history UI

## Non-Goals For This Slice

- general-purpose cron editor UX beyond what is needed for explicit registration
- preserving implicit text-detection as a fallback
- inventing a second confirmation system
- treating raw job logs as the primary user-facing history model
