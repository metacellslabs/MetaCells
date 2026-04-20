# Explicit Scheduled Invocations Work Breakdown

This document turns the explicit scheduling RFC into concrete implementation work.

Primary design document:

- [app/docs/automations/explicit-scheduled-invocations-plan.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/explicit-scheduled-invocations-plan.md)

Related follow-on analysis:

- [app/docs/automations/mobile-virtual-formulas-scheduling-gap-analysis.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/mobile-virtual-formulas-scheduling-gap-analysis.md)

## Delivery Strategy

Implement this in narrow vertical slices.

Do not:

- keep the implicit detection path alive while building the explicit path
- ship `RUN_ON` and `RUN_AT` on top of the old `cell.schedule` detection model
- make user-facing history depend directly on low-level `job_logs`

Recommended order:

1. remove implicit schedule detection
2. add new persistence model and APIs
3. add formula/runtime support for explicit registration
4. add dispatcher and executor
5. add confirmation bridge
6. add history and UI affordances

## Implementation Status

Implemented in the current slice:

- implicit schedule detection was removed from [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
- legacy `origin: detected` schedules are ignored in [app/imports/lib/cell-schedule.js](/Users/zentelechia/projects/MetaCells/app/imports/lib/cell-schedule.js)
- `scheduled_invocations` and `scheduled_runs` were added in [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
- `RUN_AT` was added in [app/imports/engine/formulas/RUN_AT.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/RUN_AT.js)
- `RUN_ON` was added in [app/imports/engine/formulas/RUN_ON.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/RUN_ON.js)
- `RUN_AT(..., @A1)` now preserves the target by reference through [app/imports/engine/formula-engine/parser-methods.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formula-engine/parser-methods.js)
- `RUN_ON(..., @A1)` now preserves the target by reference through [app/imports/engine/formula-engine/parser-methods.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formula-engine/parser-methods.js)
- `RUN_ON` now normalizes natural-language descriptions through the existing AI queue and patches runtime display to `Next run on ...`
- formula-driven scheduled runs now create `scheduled_runs` history rows and support `awaiting_confirmation`
- scheduled confirmation now goes through the shared action-request path in [app/imports/api/actions/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)
- cell context menu now exposes `View logs` and opens run history from `scheduled_runs`
- inline scheduled targets now execute when they resolve to supported channel formulas, shortlink formulas, or virtual formulas
- schedule owner and target labels now prefer sheet names over internal sheet ids
- explicit schedule controls were added via `schedules.pause`, `schedules.resume`, `schedules.delete`, and `schedules.runNow`
- schedule control mutations use RPC methods, while history/status invalidation is pushed through `schedules` websocket events
- legacy manual cell schedules were removed from backend sync, assistant tools, and workbook UI
- paused/removed schedule states now use explicit user-facing copy instead of silent status codes
- backend log APIs were added via:
  - [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
  - `schedules.getByOwner`
  - `schedules.listRunsForCell`
  - `schedules.getRun`

Still pending after this slice:

- nested interactive inline targets such as `CONFIRM(...)` and `INTERACT(...)`

## Workstream 1: Remove Implicit Detection

Goal:

- make schedule creation explicit-only before building new product behavior

Scope:

- [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
- [app/imports/lib/cell-schedule.js](/Users/zentelechia/projects/MetaCells/app/imports/lib/cell-schedule.js)

Tasks:

1. remove `schedules.detect_cell` job registration
2. remove `shouldConsiderScheduleText`
3. remove `detectScheduleFromText`
4. remove detection enqueue from workbook save flow
5. remove any product logic that depends on `origin: detected`
6. remove the remaining explicit manual `cell.schedule` path instead of preserving it as a compatibility layer

Acceptance criteria:

- changing arbitrary cell text never creates or mutates a schedule
- no schedule-detection job is enqueued on workbook save
- there is only one schedule-creation path from the product perspective

Dependencies:

- none

Risk:

- legacy behavior may disappear for workbooks that accidentally relied on implicit schedule detection

Mitigation:

- note the removal in changelog or migration notes when rollout happens

## Workstream 2: Add New Persistence Model

Goal:

- introduce the explicit schedule read model and run history model

Scope:

- new backend models under scheduling API
- migration helpers if needed

Tasks:

1. add `scheduled_invocations`
2. add `scheduled_runs`
3. define normalized indexes and ownership keys
4. define serialization helpers for:
   - schedule input
   - normalized schedule spec
   - deferred target descriptor
5. add helpers to load schedules by owner context:
   - sheet cell
   - runtime step

Suggested schema slice for `scheduled_invocations`:

```json
{
  "_id": "schedule-1",
  "scope": "cell-evaluation",
  "sheetDocumentId": "doc-1",
  "sheetId": "sheet-1",
  "cellId": "B3",
  "runId": "",
  "stepId": "",
  "formulaName": "RUN_AT",
  "scheduleInput": {
    "kind": "datetime",
    "raw": "2026-04-20 09:00"
  },
  "scheduleSpec": {
    "kind": "once",
    "datetime": "2026-04-20T09:00:00+03:00"
  },
  "target": {
    "kind": "source_cell_ref",
    "sheetId": "sheet-1",
    "cellId": "A1"
  },
  "withConfirmation": true,
  "timezone": "Europe/Helsinki",
  "status": "active",
  "nextRunAt": "2026-04-20T09:00:00+03:00"
}
```

Acceptance criteria:

- explicit schedules can be persisted without depending on legacy `cell.schedule`
- schedule history can be represented independently from job logs
- one schedule record is uniquely addressable by owner context

Dependencies:

- Workstream 1 preferred first, but not strictly required

## Workstream 3: Explicit Schedule API

Goal:

- expose stable backend methods for creating, reading, mutating, and listing schedules and runs

Tasks:

1. add `schedules.upsertExplicit(input)`
2. add `schedules.getByOwner(input)`
3. add `schedules.pause(scheduleId)`
4. add `schedules.resume(scheduleId)`
5. add `schedules.delete(scheduleId)`
6. add `schedules.listRuns(input)`
7. add `schedules.getRun(runId)`
8. optional for first slice: add `schedules.runNow(scheduleId)`

Acceptance criteria:

- sheet UI and formula runtime can use the same API contract
- schedule ownership resolution does not require reading raw job state
- run history can be queried by schedule or owner

Dependencies:

- Workstream 2

## Workstream 4: Formula Runtime Support For Deferred Targets

Goal:

- allow `RUN_ON` and `RUN_AT` to preserve a target invocation by reference

Scope:

- formula engine argument handling
- mention/reference resolution

Tasks:

1. define how a formula receives a by-reference target argument
2. extend formula runtime helpers so the second argument can preserve:
   - mentioned sheet id
   - mentioned cell id
   - target kind
3. make inline source targets explicit and distinguishable from scalar values
4. validate that referenced target cells contain executable source, not just literal text

Acceptance criteria:

- `RUN_AT(..., @A1)` resolves to a stored source-cell reference, not the computed value of `A1`
- inline target and mention target are distinguishable in persisted data
- deferred execution target can be reconstructed later without reparsing display values

Dependencies:

- Workstream 2

Risk:

- formula engine helpers may currently assume scalar evaluation too early

Mitigation:

- add one narrow helper for deferred target extraction rather than changing every formula path

## Workstream 5: Implement `RUN_ON`

Goal:

- explicit natural-language schedule registration formula

Tasks:

1. add formula definition for `RUN_ON`
2. parse arguments:
   - description
   - target
   - optional confirmation boolean
3. call AI provider only to normalize the schedule description
4. persist explicit schedule through `schedules.upsertExplicit`
5. return display text `Next run on ...`

Acceptance criteria:

- `RUN_ON` does not execute the target immediately
- identical inputs update the same schedule record instead of duplicating it
- malformed or ambiguous schedule descriptions fail clearly

Dependencies:

- Workstream 3
- Workstream 4

## Workstream 6: Implement `RUN_AT`

Goal:

- explicit deterministic schedule registration formula with mention support

Tasks:

1. add formula definition for `RUN_AT`
2. parse deterministic `when` input without AI when possible
3. support target as:
   - inline source
   - `@mention`
4. persist explicit schedule through `schedules.upsertExplicit`
5. return display text `Next run on ...`

Acceptance criteria:

- `RUN_AT(datetime, @A1)` registers a schedule referencing `A1`
- `RUN_AT` works without AI for explicit date/time inputs
- formula output stays declarative and stable across recomputation

Dependencies:

- Workstream 3
- Workstream 4

## Workstream 7: Dispatcher

Goal:

- materialize due schedules into concrete occurrences

Tasks:

1. add a dispatcher loop or job that scans `scheduled_invocations`
2. select active schedules where `nextRunAt <= now`
3. create one `scheduled_runs` record per occurrence
4. compute and persist the next `nextRunAt` before execution starts
5. enqueue execution job for the new occurrence
6. dedupe occurrence materialization so the same due slot is not created twice

Acceptance criteria:

- slow or failed executions do not block future occurrences from being scheduled
- each due occurrence produces one durable `scheduled_runs` row
- restarts do not duplicate the same occurrence

Dependencies:

- Workstream 2
- Workstream 3

## Workstream 8: Executor

Goal:

- execute one concrete scheduled occurrence

Tasks:

1. add job handler for scheduled run execution
2. resolve the target source from:
   - inline source
   - source cell ref
3. capture a `targetSnapshot` on the run record
4. execute through the appropriate workbook or runtime execution path
5. persist:
   - running
   - completed
   - failed
   - skipped
6. preserve links to backing job ids

Acceptance criteria:

- execution history remains on one `scheduled_runs` row
- target source resolution is reproducible and inspectable
- stale or invalid runs are marked clearly rather than silently disappearing

Dependencies:

- Workstream 2
- Workstream 4
- Workstream 7

## Workstream 9: Confirmation Bridge

Goal:

- reuse the existing action-request system for scheduled runs that require approval

Scope:

- [app/imports/api/actions/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)

Tasks:

1. define a schedule-run-specific `ActionRequest` payload shape
2. when `withConfirmation=true`, create an `ActionRequest` from the executor
3. persist `actionRequestId` on `scheduled_runs`
4. on confirm:
   - resume scheduled execution
5. on cancel:
   - mark the run cancelled
6. keep request messaging and resolution in the existing actions runtime

Acceptance criteria:

- no second confirmation system is introduced
- one confirmation request maps cleanly back to one scheduled occurrence
- cancelled scheduled runs show as cancelled in schedule history

Dependencies:

- Workstream 8

## Workstream 10: Cell Display And Metadata

Goal:

- make explicit schedules visible and understandable in the grid

Tasks:

1. render `Next run on ...` as the formula cell output
2. update schedule indicator tooltip to include:
   - next run
   - confirmation mode
3. stop relying on the old local-only `cell.schedule` summary as the main source of truth
4. fetch server-backed explicit schedule state where needed

Acceptance criteria:

- users can tell from the grid when the next run is due
- tooltip data reflects the explicit schedule record, not stale local metadata

Dependencies:

- Workstream 3
- Workstream 5 or 6

## Workstream 11: Context Menu And History UI

Goal:

- expose schedule operations and run history to users

Tasks:

1. add context menu action `View logs`
2. route that action to schedule run history, not raw `jobs.logs`
3. add a schedule history page or panel showing:
   - due time
   - run status
   - confirmation status
   - final result or error
4. add optional drill-down into underlying job logs
5. add `Edit schedule` against the explicit schedule model

Acceptance criteria:

- a user can open history for a schedule directly from the cell
- run history is readable without opening low-level jobs tooling

Dependencies:

- Workstream 3
- Workstream 8
- Workstream 9

## Workstream 12: Runtime-Step Support

Goal:

- support the same scheduling plane for `RUN`-scoped execution

Tasks:

1. define runtime-step owner keys
2. allow `schedules.upsertExplicit` to accept `scope=runtime-step`
3. make dispatcher and executor resolve runtime-step execution context
4. ensure confirmation and history still map back to the correct run and step

Acceptance criteria:

- a runtime-controlled step can register a schedule without inventing a separate backend model
- history and confirmation still point to the owning runtime step

Dependencies:

- Workstream 2 through 9

## Recommended Milestones

### Milestone A: Kill Implicit Behavior

Includes:

- Workstream 1

Outcome:

- no more hidden schedule creation from arbitrary text

### Milestone B: Explicit Persistence And APIs

Includes:

- Workstream 2
- Workstream 3

Outcome:

- explicit schedule records and history records exist

### Milestone C: Formula Registration

Includes:

- Workstream 4
- Workstream 5
- Workstream 6

Outcome:

- `RUN_ON` and `RUN_AT` can register schedules

### Milestone D: Real Execution

Includes:

- Workstream 7
- Workstream 8
- Workstream 9

Outcome:

- due schedules materialize, ask for confirmation when needed, and execute

### Milestone E: Product Surface

Includes:

- Workstream 10
- Workstream 11

Outcome:

- schedules are understandable and debuggable in the workbook UI

### Milestone F: Runtime Unification

Includes:

- Workstream 12

Outcome:

- sheet and runtime-step scheduling share the same execution plane

## Test Matrix

Minimum test coverage should include:

1. no schedule created from plain schedule-like text
2. `RUN_ON` creates or updates one explicit schedule
3. `RUN_AT(..., @A1)` stores source-cell reference, not computed value
4. due schedule materializes exactly one scheduled run
5. next occurrence is computed before execution completion
6. confirmation-required run creates one `ActionRequest`
7. confirm continues execution
8. cancel marks run cancelled
9. schedule history shows completed and failed runs
10. workbook reload preserves explicit schedule display
11. runtime-step schedule ownership resolves correctly

## First Slice Recommendation

If implementation needs to start with the smallest useful slice, do this:

1. Workstream 1
2. Workstream 2
3. Workstream 3
4. Workstream 4
5. Workstream 6
6. Workstream 7
7. Workstream 8
8. Workstream 9

This yields:

- no implicit behavior
- one explicit formula, `RUN_AT`
- mention-based target support
- durable execution
- confirmation integration

Then add:

- `RUN_ON`
- history UI
- runtime-step support

That reduces risk while proving the core architecture.
