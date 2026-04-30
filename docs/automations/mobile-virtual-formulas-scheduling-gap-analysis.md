# Mobile Virtual Formula Scheduling Gap Analysis

This document captures what is still missing for virtual formulas launched from the mobile flow to use `RUN_AT`, `RUN_ON`, and durable recurring cron-style scheduling.

Related documents:

- [app/docs/automations/explicit-scheduled-invocations-plan.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/explicit-scheduled-invocations-plan.md)
- [app/docs/automations/explicit-scheduled-invocations-work-breakdown.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/explicit-scheduled-invocations-work-breakdown.md)
- [app/docs/automation-runtime-architecture-direction.md](/Users/zentelechia/projects/MetaCells/app/docs/automation-runtime-architecture-direction.md)
- [plans/channels/cloud-runtime-identity-and-channel-oauth-plan.md](/Users/zentelechia/projects/MetaCells/plans/channels/cloud-runtime-identity-and-channel-oauth-plan.md)

## Short Answer

The cron math is mostly already present.

The missing part is that mobile automation runs do not currently own a durable scheduling context.

Today the repository supports:

- explicit schedule records via `scheduled_invocations`
- recurring execution via `scheduled_runs`
- cron schedule specs in [app/imports/lib/cell-schedule.js](/Users/zentelechia/projects/MetaCells/app/imports/lib/cell-schedule.js)
- scheduled inline targets that can resolve to virtual formulas in [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)

What it does not yet support is:

- a mobile-installed automation becoming a stable schedule owner
- a virtual-formula runtime step registering a schedule directly
- recreating a future mobile run from persisted installation/input context

## What Works Today

### 1. Workbook-owned `RUN_AT` / `RUN_ON`

`RUN_AT` and `RUN_ON` already exist as formulas:

- [app/imports/engine/formulas/RUN_AT.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/RUN_AT.js)
- [app/imports/engine/formulas/RUN_ON.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/RUN_ON.js)

On workbook save, the backend scans formula cells, builds `scheduled_invocations`, and enqueues durable jobs:

- [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)

Recurring execution is already implemented there:

- after each completed run, the next occurrence is computed and re-enqueued
- cron schedule specs are accepted by `normalizeCellSchedule(...)`

### 2. Scheduled targets can already reach virtual formulas

The scheduled invocation executor already knows how to resolve an inline target into a pending virtual formula run and call `ensureRuntimeVirtualFormulaRun(...)`:

- [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
- [app/imports/api/virtual-formulas/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/virtual-formulas/index.js)

That means this path is already viable:

- workbook cell owns the schedule
- schedule target resolves to a virtual formula

This is not the same as the mobile-installed automation path.

### 3. Mobile can launch virtual formulas now

The mobile automation flow already creates virtual formula runs through:

- `POST /api/mobile/automations/run`
- `POST /api/automations/installed/run`

implemented in [app/server.js](/Users/zentelechia/projects/MetaCells/app/server.js)

The mobile app itself persists installed automations locally and sends run requests, but it does not persist schedule state:

- [mobile/metacells-mobile-app/src-tauri/src/lib.rs](/Users/zentelechia/projects/MetaCells/mobile/metacells-mobile-app/src-tauri/src/lib.rs)
- [mobile/metacells-mobile-app/README.md](/Users/zentelechia/projects/MetaCells/mobile/metacells-mobile-app/README.md)

## Main Gaps

## 1. `RUN_AT` / `RUN_ON` emitted from virtual-formula runtime steps are not persisted

`RUN_AT` and `RUN_ON` currently write `runtimeMeta.scheduleFormulaInvocation`, but that metadata is not consumed by the virtual-formula runtime.

Relevant files:

- [app/imports/engine/formulas/RUN_AT.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/RUN_AT.js)
- [app/imports/engine/formulas/RUN_ON.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/RUN_ON.js)
- [app/imports/api/virtual-formulas/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/virtual-formulas/index.js)

In practice this means:

- `RUN_AT` / `RUN_ON` work when the backend later scans a saved workbook cell
- they do not yet create an explicit schedule when evaluated inside a virtual-formula execution step

This is the clearest blocker for "virtual formulas launched from mobile can use `RUN_AT` / `RUN_ON`".

## 2. Explicit scheduling is still cell-owned, not runtime-step-owned

The current schedule model and RPCs are built around:

- `sheetDocumentId`
- `sheetId`
- `cellId`
- `scope = cell-evaluation`

The runtime-step version exists only as a planned shape in:

- [app/docs/automations/explicit-scheduled-invocations-plan.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/explicit-scheduled-invocations-plan.md)
- [app/docs/automations/explicit-scheduled-invocations-work-breakdown.md](/Users/zentelechia/projects/MetaCells/app/docs/automations/explicit-scheduled-invocations-work-breakdown.md)

Until Workstream 12 is implemented, a mobile-triggered virtual formula step has no first-class schedule owner.

## 3. Mobile runs use temporary invocation sheets and then clean them up

The mobile execution flow creates a temporary sheet/workbook context and removes it after the run completes:

- [app/server.js](/Users/zentelechia/projects/MetaCells/app/server.js)

That is acceptable for one-off execution.

It is not acceptable for durable schedules, because future runs need a stable owner and a reproducible execution context.

Without that, a scheduled occurrence cannot safely answer:

- which installation should run
- which bindings should be reused
- which input snapshot should be replayed
- which actor/owner should receive confirmations

## 4. Schedule targets do not yet model "run this installed mobile automation again"

The current scheduled target executor supports only:

- `source_cell_ref`
- `inline_source`

in [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)

There is no target kind like:

```json
{
  "kind": "virtual_formula_installation",
  "definitionId": "...",
  "installationId": "...",
  "ownerId": "...",
  "inputSnapshot": {}
}
```

Without that target kind, the scheduler cannot recreate a mobile-installed automation run directly.

## 5. Mobile state and mobile APIs have no scheduling surface

The mobile app's installed automation model contains metadata for display and one-off execution, but no schedule fields:

- [mobile/metacells-mobile-app/src-tauri/src/lib.rs](/Users/zentelechia/projects/MetaCells/mobile/metacells-mobile-app/src-tauri/src/lib.rs)

The mobile client currently calls:

- `/api/mobile/automations/run`
- `/api/mobile/automations/runs/:runId`
- `/api/rpc` for action requests

It does not call any schedule RPCs such as:

- `schedules.getByOwner`
- `schedules.listRunsForCell`
- `schedules.pause`
- `schedules.resume`
- `schedules.runNow`

So even after backend support exists, mobile still needs:

- schedule create/update UI
- run history UI
- pause/resume/delete/run-now controls

## 6. Exact cron input is supported in the backend, but not exposed as a mobile product surface

`normalizeCellSchedule(...)` already supports `kind = "cron"`.

`RUN_ON(...)` can also normalize natural language into cron when needed.

But the current mobile flow does not provide:

- a direct cron editor
- a direct schedule-spec API for mobile-installed automations

So if the requirement is "run this installed mobile automation on this exact cron expression", that needs a deliberate API and UI, not just reuse of the current mobile run form.

## 7. Cloud ownership and actor identity are still hardcoded to local values in key runtime paths

The current repo still relies on `local-runtime` and `local-user` in several mobile, actions, and runtime flows:

- [plans/channels/cloud-runtime-identity-and-channel-oauth-plan.md](/Users/zentelechia/projects/MetaCells/plans/channels/cloud-runtime-identity-and-channel-oauth-plan.md)
- [app/imports/api/schedules/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/schedules/index.js)
- [app/imports/api/actions/index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)

For single-user local testing this is survivable.

For real cloud mobile scheduling it is not enough, because scheduled confirmations and run ownership need to map to:

- the signed-in user
- optionally the device
- shared cloud-owned installations

## Recommended Implementation Order

## Slice 1. Finish runtime-step scheduling

Implement the planned runtime-step execution context:

- allow explicit schedule ownership by `runId` + `stepId`
- let virtual-formula execution consume `runtimeMeta.scheduleFormulaInvocation`
- persist `scheduled_invocations` from runtime steps, not only from workbook-save scans

This is the minimum backend change required for `RUN_AT` / `RUN_ON` inside mobile-launched virtual formulas.

## Slice 2. Add a durable mobile automation schedule target

Extend scheduled invocation targets to support a stable mobile/installation-owned run descriptor, for example:

- installation id
- definition id
- owner id
- binding snapshot
- configurable cell overrides
- optional replayable input snapshot

The scheduled executor should then recreate a virtual formula run from this stored target instead of depending on a temporary invocation sheet.

## Slice 3. Separate one-off mobile invocation context from reusable scheduled context

Do not let recurring schedules depend on the transient "create temp sheet, run once, delete sheet" flow.

Recommended direction:

- keep the temporary-sheet flow for ad hoc one-off mobile runs
- store a separate reusable schedule target for recurring runs

That avoids hidden coupling between scheduled behavior and temp workbook lifecycle.

## Slice 4. Add mobile schedule APIs and UI

Mobile needs a first-class scheduling surface for installed automations:

- create or edit schedule
- choose one-time / recurring / cron
- list run history
- pause / resume / delete
- run now

This should sit on top of explicit schedule records, not on local-device timers.

## Slice 5. Finish cloud ownership and delivery

Before calling this production-ready, the cloud runtime should stop treating mobile scheduling as a local singleton flow.

At minimum:

- replace `local-runtime` with user-scoped ownership in cloud mode
- replace `local-user` with authenticated actor ids
- keep confirmations visible to mobile through the shared action-request backend
- layer push notifications later for pending confirmations or failures

## Recommended Product Shape

For recurring mobile automations, prefer this model:

1. mobile installs a virtual formula package
2. mobile creates an explicit schedule record for that installation
3. scheduler materializes occurrences
4. each occurrence creates a virtual formula run
5. confirmations and history remain attached to that scheduled occurrence

This is a better fit than trying to keep a hidden workbook cell alive just to host `RUN_AT` / `RUN_ON`.

## Acceptance Criteria For The Follow-On Work

The feature should be considered complete only when all of the following are true:

1. a mobile-launched virtual formula step can register `RUN_AT` / `RUN_ON`
2. the resulting schedule survives app restarts and server restarts
3. recurring cron-style schedules re-enqueue themselves after each run
4. the scheduler can recreate a future virtual-formula run without the original temporary mobile sheet
5. confirmation-required runs appear in the existing action-request path
6. mobile can inspect schedule state and run history
7. cloud mode attributes scheduled runs to the authenticated user rather than `local-user`

## Bottom Line

The repository is close on scheduling mechanics, but not yet on execution ownership.

What remains is not cron parsing.

What remains is finishing the runtime-step schedule plane and giving mobile-installed virtual formulas a durable schedule target and owner model.

That direction is consistent with the broader architecture decision to keep spreadsheet authoring/materialization separate from graph-owned automation execution:

- workbook remains the primary authoring surface
- automation runtime becomes the authoritative owner for durable mobile and virtual-formula execution
