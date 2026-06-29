# RFC: Formula Operation Runtime Contract

## Status

Draft.

This RFC defines one runtime contract for named formula calls, virtual formula runs,
AI formulas, channel formulas, human-action formulas, schedules, artifact formulas,
and mobile automation runs.

It extends:

- `docs/effectful-formula-operation-graph-rfc.md`
- `docs/ideal-spreadsheet-runtime-architecture.md`
- `docs/virtual-formulas-multi-io-rfc.md`
- `docs/automations/mobile-virtual-formulas-scheduling-gap-analysis.md`
- `plans/formulas/newformula-mobile-range-multi-value-rfc.md`

## Goal

Make `=formula_name(...)` behave like the same logical run whether it is invoked
from a workbook cell, from a `=NEWFORMULA(...)` package, from a virtual formula
step, from mobile, or from a scheduled occurrence.

For effectful formulas, evaluation should plan work and project pending state.
Execution should happen through a durable operation runtime with explicit ownership,
idempotency, dependencies, permissions, billing, artifacts, and materialization.

## Non-Goals

- Do not rewrite the full formula engine in one step.
- Do not change the public `NEWFORMULA(name, inputs, outputs)` authoring syntax as
  part of the first implementation slice.
- Do not make pure spreadsheet formulas durable operation runs.
- Do not move provider-specific logic into the formula parser.
- Do not make mobile parse workbook formula syntax locally.

## Memory Check

### Relevant decisions

- `DEC-2026-04-11-jobs-use-backend-contract-with-jetstream-option`
- `DEC-2026-04-11-spreadsheet-authoring-automation-runtime-execution-boundary`
- `DEC-2026-04-13-confirm-and-interact-are-runtime-protocols-not-ui-features`
- `DEC-2026-04-22-user-scoped-settings-resolve-from-workbook-owner`
- `DEC-2026-04-23-main-runtime-in-app`
- `DEC-2026-04-23-runtime-patches-are-version-guarded-and-source-sparse`
- `DEC-2026-04-28-app-core-uses-extension-availability-profile`

### Patterns to reuse

- `PAT-2026-04-13-runtime-interaction-over-ui-coupling`
- `PAT-2026-04-22-owner-scoped-settings-resolution`
- `PAT-2026-04-23-contract-doc-after-state-sync-bugs`
- `PAT-2026-04-23-mixed-test-shapes-by-risk`
- `PAT-2026-04-25-server-authoritative-ai-usage-accounting`
- `PAT-2026-04-28-extension-profile-before-physical-move`

### Anti-patterns to avoid

- `ANTI-2026-04-22-duplicate-formula-parsers-and-helper-drift`
- `ANTI-2026-04-22-global-settings-as-source-of-truth`
- `ANTI-2026-04-23-bypassing-guarded-runtime-mutations`
- `ANTI-2026-04-23-synthesizing-empty-runtime-source-or-ignoring-sourceversion`
- `ANTI-2026-04-23-optimizing-formula-engine-without-profiling`

## Current State

The runtime currently has several partially overlapping formula execution models.

### Registered formula handlers

Formula definitions in `imports/engine/formulas/index.js` describe many built-in,
AI, artifact, channel, action, and schedule formulas. Some handlers expose
`effectPolicy`, but effect contracts are not yet the only way to start, track, and
materialize formula work.

### AI formula paths

AI value/list/table behavior is split across:

- `imports/engine/formula-engine.js`
- `imports/engine/formula-engine/ai-methods.js`
- `imports/api/sheets/index.js`
- `imports/api/sheets/server/compute.js`

AI calls can enter queued, pending, completed, or applied states through async cell
runs and queued hooks. Range/list materialization and scalar completion still depend
on cell-shaped assumptions.

### Virtual formula invocation

Named and installed virtual formulas use:

- `imports/engine/formula-engine/virtual-formula-methods.js`
- `imports/api/virtual-formulas/index.js`
- `imports/api/sheets/index.js`
- `server.js`

Virtual formula invocation already needs an isolated dependency graph instance and
an invocation stack. It should not reuse the caller cell's dependency collector as
if the named formula were a flat scalar expression.

### Runtime metadata side channels

Several formulas signal special behavior by writing runtime metadata:

- `runtimeMeta.channelFormulaInvocation`
- `runtimeMeta.actionFormulaInvocation`
- `runtimeMeta.scheduleFormulaInvocation`
- virtual formula invocation metadata
- AI pending or queued metadata

Those shapes are useful evidence, but they are not yet a single durable operation
contract. Each consumer can interpret pending, asking, queued, and completed state
differently.

### Mobile and scheduled runs

Mobile one-off runs use API paths such as:

- `POST /api/mobile/automations/run`
- `POST /api/automations/installed/run`

Workbook-owned `RUN_AT` and `RUN_ON` can create durable scheduled invocations, but
`RUN_AT` and `RUN_ON` emitted inside a virtual formula step or mobile-launched run
do not yet have the same durable owner model.

## Problem

`=formula_name(...)` is no longer just a syntactic shortcut. A named formula can
contain:

- AI calls that wait on providers and bill usage.
- List/table outputs that spill into ranges.
- artifact creators such as PDF, DOCX, FILE, IMAGE, VIDEO, or AUDIO.
- channel operations such as Instagram, Drive, voice, SMS, calls, or future
  connector actions.
- human gates such as `CONFIRM` and `INTERACT`.
- schedules such as `RUN_AT` and `RUN_ON`.
- nested virtual formula calls.
- mobile-only runtime inputs, attachments, and installed automation state.

If these are evaluated as ordinary formula calls, the runtime can fail in several
ways:

- Recompute can restart external work or duplicate a channel action.
- A formula can show a PDF or artifact placeholder while the inner generated
  fields are still empty.
- A cell can appear resolved even though a nested AI or channel step is still
  running, asking, or waiting.
- Async completion can be applied to a stale source version or shadowed by runtime
  overlay state.
- Cell-owned idempotency does not fit virtual formula steps, mobile one-off runs,
  or scheduled occurrences.
- `runtimeMeta` side channels can be produced without a common consumer.
- Raw argument parsing can drift across formula handlers and mobile export paths.
- `RUN_AT` and `RUN_ON` inside mobile-launched formulas cannot reliably recreate a
  future run from a durable installation/input snapshot.

## Core Decision

Formula evaluation must be split into two phases:

```text
formula source
  -> parse and resolve dependencies
  -> compile pure value or operation intent
  -> ensure operation run under an invocation owner
  -> project pending/asking/running/completed state
  -> materialize scalar, range, artifact, schedule, or action result
```

`=formula_name(...)`, workbook cell execution, virtual formula execution, mobile
execution, and scheduled execution should differ only by `InvocationOwner`, not by
separate execution semantics.

## Target Runtime Contract

### Formula runtime definition

Every formula should be registered through a single normalized definition. Existing
formula handlers can be adapted incrementally.

```ts
type FormulaRuntimeDefinition = {
  name: string;
  aliases?: string[];
  namespace: 'core' | 'ai' | 'artifact' | 'channel' | 'action' | 'schedule' | 'user';
  purity: 'pure' | 'effectful' | 'contextual';
  resultShape: 'scalar' | 'range' | 'artifact' | 'action' | 'schedule' | 'run';
  availabilityProfile?: string;
  parse?: FormulaArgumentParser;
  collectDependencies(input: DependencyInput): DependencyEdge[];
  plan(input: FormulaPlanInput): FormulaEvaluationResult;
  materializer?: FormulaMaterializer;
  operationContract?: OperationContract;
};
```

Rules:

- Pure formulas may return values directly.
- Effectful formulas must declare `operationContract`.
- Contextual formulas may be pure or effectful depending on arguments and runtime
  context, but must still expose a contract for the effectful branch.
- Formula definitions own structured parsing and dependency collection. Handler
  code must not invent independent raw-argument parsers.

### Evaluation result

Formula evaluation returns either a value or an operation intent.

```ts
type FormulaEvaluationResult =
  | {
      kind: 'value';
      value: unknown;
      dependencies: DependencyEdge[];
      display?: CellDisplayProjection;
    }
  | {
      kind: 'operation';
      intent: OperationIntent;
      dependencies: DependencyEdge[];
      projection: PendingProjection;
    };
```

`PendingProjection` is what the workbook/mobile UI shows while work is not
terminal. It is not the durable lifecycle source of truth.

### Invocation owner

Idempotency, permissions, source currency, billing, and result materialization must
be scoped to an invocation owner.

```ts
type InvocationOwner =
  | {
      kind: 'cell';
      workbookId: string;
      sheetId: string;
      cellId: string;
      sourceVersion: number;
      sourceHash: string;
    }
  | {
      kind: 'virtualStep';
      runId: string;
      stepId: string;
      parentOwner?: InvocationOwnerRef;
      definitionId?: string;
    }
  | {
      kind: 'mobileRun';
      runId: string;
      installationId?: string;
      actorId: string;
      inputSnapshotHash: string;
    }
  | {
      kind: 'scheduleOccurrence';
      scheduleId: string;
      occurrenceId: string;
      targetSnapshotHash: string;
    };
```

Rules:

- Cell invocation currency is based on `sourceVersion` and `sourceHash`.
- Virtual formula steps use `runId + stepId` as the primary operation owner.
- Mobile one-off runs use a durable run owner even when backed by a temporary
  invocation sheet.
- Scheduled runs use a schedule occurrence owner that can replay the target snapshot.
- Nested named formulas receive child owners, not accidental reuse of the caller's
  root cell id.

### Operation contract

```ts
type OperationContract = {
  kind:
    | 'ai.value'
    | 'ai.list'
    | 'ai.table'
    | 'artifact.create'
    | 'channel.invoke'
    | 'human.confirm'
    | 'human.interact'
    | 'schedule.create'
    | 'virtual_formula.run';
  ownerKinds: InvocationOwner['kind'][];
  idempotency: 'source-version' | 'argument-hash' | 'explicit-key' | 'always-new';
  currency: 'source-version' | 'run-step' | 'schedule-occurrence' | 'snapshot';
  resultShape: 'scalar' | 'range' | 'artifact' | 'action' | 'schedule' | 'run';
  materializer: string;
  billing?: 'none' | 'ai-usage' | 'channel-usage';
  confirmationPolicy?: 'never' | 'before-execute' | 'provider-required';
  retryPolicy?: {
    maxAttempts: number;
    retryableErrors: string[];
  };
  timeoutMs?: number;
};
```

Rules:

- If a formula waits, costs money, writes externally, writes an artifact, asks a
  human, creates a schedule, or materializes a range, it needs an operation contract.
- Jobs and provider events are transport details. Operation runs are the lifecycle
  source of truth.
- Workbook cells, mobile results, and virtual formula outputs are projections of
  operation state.

### Operation intent

```ts
type OperationIntent = {
  contractKind: OperationContract['kind'];
  owner: InvocationOwner;
  formulaName: string;
  arguments: unknown[];
  argumentHash: string;
  dependencies: DependencyEdge[];
  idempotencyKey: string;
  requiredCapabilities?: string[];
  settingsScope?: {
    actorId?: string;
    workbookOwnerId?: string;
    installationId?: string;
  };
  resultTarget: ResultTarget;
};
```

`ResultTarget` describes where the final result is materialized:

```ts
type ResultTarget =
  | { kind: 'cell'; workbookId: string; sheetId: string; cellId: string }
  | { kind: 'range'; workbookId: string; sheetId: string; anchorCellId: string; width: number; height?: number }
  | { kind: 'artifact'; ownerId: string; role: string }
  | { kind: 'actionRequest'; ownerId: string }
  | { kind: 'schedule'; ownerId: string }
  | { kind: 'virtualOutput'; runId: string; outputId: string };
```

## Required Architecture Changes

### 1. Named formulas invoke isolated dependency graph instances

Calling `=formula_name(...)` should create a named invocation frame with its own
dependency collector, operation owner, and materialization target. This matches the
mobile virtual formula run model instead of flattening the named formula into the
caller cell's dependency graph.

The caller cell should depend on the named invocation result. It should not inherit
every internal side effect as if it owned it directly.

### 2. `runtimeMeta` becomes an adapter into operation intents

Existing metadata producers can stay during migration, but the runtime should
normalize them immediately:

- `channelFormulaInvocation` -> `channel.invoke`
- `actionFormulaInvocation` -> `human.confirm` or `human.interact`
- `scheduleFormulaInvocation` -> `schedule.create`
- AI queued/pending metadata -> `ai.value`, `ai.list`, or `ai.table`
- virtual formula invocation metadata -> `virtual_formula.run`

Downstream code should consume `OperationIntent`, not provider-specific metadata
fields.

### 3. Pending, asking, and running display is derived from operation state

Cells inside a named formula, and the cell that invokes it, should show `pending`,
`asking`, or `running` while child operations are active. A formula output must not
be marked complete just because a wrapper artifact object exists.

For example, a PDF result whose inner fields are still being generated should
project an in-progress state until the operation graph reaches a terminal state and
the materializer has written complete content.

### 4. Async completion commits through materializers

Provider completions, channel callbacks, action confirmations, and schedule fires
should update the operation run first. A materializer then commits workbook/runtime
patches through guarded APIs.

Materializers must enforce:

- expected owner
- expected source version or snapshot hash
- result shape
- range reservation
- artifact ownership
- source-sparse runtime patch rules
- downstream recompute signaling

### 5. Spill ranges and multi-output formulas reserve result targets

`ai.list`, `ai.table`, named formula range outputs, and multi-output mobile runs
need explicit result target reservation. The runtime should know which cells are
owned by the operation before writing generated values.

This avoids collisions with template/source cells and makes cleanup or supersede
behavior deterministic.

### 6. Schedules target durable invocation snapshots

`RUN_AT` and `RUN_ON` should create schedule operations whose target can be:

- source cell reference
- inline formula source
- virtual formula definition plus bindings
- installed mobile automation plus input snapshot
- previous run step plus replayable snapshot

Mobile-launched formulas cannot rely on temporary invocation sheets for future
scheduled occurrences.

### 7. Name resolution uses explicit namespaces and collision policy

Formula names should resolve through a registry with deterministic precedence:

1. core built-ins
2. extension/channel formulas in enabled availability profile
3. workbook-local named formulas
4. installed user formulas

Ambiguous collisions should produce a structured diagnostic unless a namespace is
specified. User-defined formulas should not silently shadow dangerous built-ins or
channel operations.

### 8. Parser ownership is centralized

Formula handlers, mobile export, schedule scanners, and virtual formula packaging
should use the same parse result and argument model. Regex extraction of raw
arguments should be treated as a migration bridge only.

This is especially important for nested formulas, ranges, quoted formulas,
attachments, and channel formulas that accept prompt-like strings.

## Implementation Plan

### Phase 1. Add contract schema and inventory

- Add the `FormulaRuntimeDefinition`, `OperationContract`, `InvocationOwner`, and
  `OperationIntent` shapes in a runtime-neutral module.
- Add validation that every effectful formula definition declares an operation
  contract or a temporary legacy adapter.
- Generate an inventory of formulas grouped by pure, AI, artifact, channel, action,
  schedule, and virtual formula.
- Update tests that currently validate effect policies to also validate operation
  contract coverage.

### Phase 2. Adapt metadata producers to operation intents

- Convert AI pending metadata, channel metadata, action metadata, schedule metadata,
  and virtual formula invocation metadata into `OperationIntent`.
- Keep legacy metadata fields as compatibility output during the migration.
- Add assertions that consumers prefer the normalized operation intent when present.

### Phase 3. Move AI completion to operation materializers

- Route `askAI`, `listAI`, and `tableAI` through `ai.value`, `ai.list`, and
  `ai.table` operation contracts.
- Ensure scalar and range completions materialize via guarded runtime patches.
- Ensure wrapper cells and internal named-formula cells stay pending until
  operation output is complete.
- Add regression coverage for stale source versions and placeholder shadowing.

### Phase 4. Normalize channel, human action, and schedule formulas

- Convert channel formulas to `channel.invoke` contracts.
- Convert `CONFIRM` and `INTERACT` to human-action contracts.
- Convert `RUN_AT` and `RUN_ON` to `schedule.create` contracts.
- Persist schedules emitted from virtual formula steps and mobile-launched runs.

### Phase 5. Add durable mobile invocation owners

- Persist mobile run owners and input snapshots independently of temporary sheets.
- Add schedule targets for installed automations and virtual formula definitions.
- Ensure mobile run results read from operation output state instead of scraping
  temporary workbook state only.

Status: mobile invocation host creation is no longer part of marketplace,
installed mobile automation, or `/api/runtime-formulas/run` execution.
`runVirtualFormulaForMobile` no longer creates a temporary sheet as a hidden
fallback: mobile/API virtual formula runtime execution is limited to
self-contained portable workbook snapshots, while non-portable definitions fall
back to portable prompt execution or fail explicitly. Resource attachment
bindings are stored in `VirtualFormulaRuns.snapshot.resources`; `resolve-resource`
and portable workbook `eval-cell` execution read that run snapshot before falling
back to installation/workbook side channels.

Output materialization now also writes a projection row in
`virtual_formula_run_output_projections`. `VirtualFormulaRuns.resultPatch` remains
as a compatibility field, but mobile result/status summarization, materialization
fallbacks, and terminal repair read the output projection first and only fall
back to `resultPatch` for older runs. Terminal compaction also backfills the
projection from any legacy run-level patch and stores large projection payloads
through the shared virtual-formula payload store, with projection readers
hydrating those payload references before returning them. New terminal write
paths clear `VirtualFormulaRuns.resultPatch` after projecting output; hydrated
run read-models overlay the projected patch for compatibility with existing
status/result responses. Workbook compute and scheduled inline invocation paths
also resolve completed virtual formula cell values through the projection
accessor instead of reading `run.resultPatch` directly.

Workbook `runtimePatchBySheet` construction now includes cells that were actually
computed in `values` / `valuesBySheet`, in addition to changed cells and explicit
bulk targets. This keeps implicit downstream and nested formula outputs visible
in the runtime patch response even when the request target list was narrower
than the server-side execution closure.

Terminal run repair now includes a bounded safe graph executor before final
state repair. It advances only ready local/idempotent steps (`capture-inputs`,
`await-external`, `materialize-output`, `finalize`) and refuses to replay
effectful steps such as `eval-cell` or `fetch-url`. This lets stuck runs finish
local materialization/finalization without duplicating AI, channel, or network
side effects.

Virtual formula planning now projects each graph step into
`virtual_formula_run_operations` with a stable `operationId`, dependencies,
operation kind, and `run-step-config` idempotency key. Step claim and completion
paths keep those operation rows in sync with step status. The rows are currently
a durable timeline/read model, not yet a source of effectful replay or reuse.
Account deletion removes both operation rows and output projection rows by run
ownership prefix.

Workbook effectful formulas now expose a compact deterministic operation
descriptor in cell runtime state when the existing once-per-input guard claims,
caches, or releases an effect. The descriptor contains `operationId`,
operation name, source/target cell coordinates, payload hash, idempotency key,
and idempotency strategy (`source-version-payload`) without storing raw
arguments. This gives nested/effectful formulas an operation identity surface
without changing current execution or replay behavior. The formula engine also
keeps a per-evaluation in-memory operation trace that can be consumed by
workbook compute, virtual formula planning, or tests as projection metadata; the
trace is not an executor and must not be used to replay side effects. Workbook
compute consumes this trace through the shared evaluation wrapper and stores it
in computed cell runtime metadata as `effectfulFormulaOperations`, keeping nested
effect identities visible to read models without introducing effect replay.
Compute also projects those descriptors into
`workbook_cell_operation_projections` with workbook-cell ownership, stable
operation ids, source operation ids, status, and idempotency metadata. These rows
are the workbook-side read model equivalent of virtual formula operation rows;
they are not an operation executor.

The `operationRuntime.listTimeline` RPC is the unified read surface for operation
timelines. It accepts virtual formula run/mobile run owners or workbook-cell
owners and reads only projection rows from `virtual_formula_run_operations` and
`workbook_cell_operation_projections`. It must stay polling-safe: no reconcile,
no step reset, no run start, and no side-effect replay.
The older `virtualFormulas.listRunOperations` method is only a compatibility
wrapper over `operationRuntime.listTimeline` and must not own a separate query
path.
Mobile run status responses include an `operationTimeline` field populated from
the same unified read API with a bounded limit. This keeps mobile polling on
projection rows only and avoids reintroducing status-time reconcile or execution
work. If an older run has terminal steps but a stale non-terminal run row,
mobile status may project a terminal response from durable step/output rows, but
must not call `repairTerminalRunState` or write the run lifecycle while polling.
Likewise, mobile status may project orphaned AI waits as failed responses when no
matching `ai.request_chat` job exists, but it must not persist that failure from
the polling path.
Mobile status must also avoid cleanup/delete side effects; legacy mobile
invocation sheet cleanup belongs in startup or explicit execution/maintenance
paths, not terminal status reads.
Virtual formula run status responses expose the same bounded `operationTimeline`
read model. The monitor cache key must include the calling user context when
operation rows are returned, and the status payload must treat timeline loading
as best-effort so projection read failures do not block run status polling.
`virtualFormulas.getRunStatus` is also a read-side monitor endpoint: it must not
call `reconcileVirtualFormulaRunState`, `startRun`, or other progress/recovery
executors while polling.
`virtualFormulas.listRecentRuns` follows the same rule: listing monitor rows must
not advance, repair, reconcile, reset, or enqueue work for active runs.

### Phase 6. Enforce registry and parser rules

- Add deterministic formula name resolution and namespace diagnostics.
- Remove duplicate raw-argument parsing from handlers that have migrated.
- Add guard tests against introducing new parser shortcuts in formula handlers.

## Verification

Required tests:

- Unit tests for contract validation and formula inventory classification.
- Regression tests for `=NEWFORMULA(...)` packages invoked by name from workbook
  cells and from mobile.
- Tests where named formulas contain `askAI`, `listAI`, `tableAI`, PDF/DOCX/FILE,
  channel calls, `CONFIRM`, `INTERACT`, `RUN_AT`, and `RUN_ON`.
- Tests that pending, asking, and running projections remain visible until nested
  operations are terminal.
- Tests that async completion does not overwrite newer source versions.
- Tests that list/table materializers reserve and write the expected range.
- Tests that mobile-installed automation schedules can replay a durable input
  snapshot without relying on a cleaned-up temporary sheet.
- Guard tests for no new duplicate raw formula parsers.

Manual verification:

- Create a workbook named formula that calls AI and returns a PDF.
- Invoke it from `=formula_name(...)` in a cell and verify the wrapper cell remains
  in progress until inner generated fields are complete.
- Install the same formula on mobile, run it once, then schedule it with `RUN_ON`.
- Verify workbook, mobile, and scheduled runs expose the same operation phases and
  result payload shapes.

## Open Questions

- Should operation runs be a new collection/table, or should they initially wrap
  current cell runs, virtual formula runs, jobs, action requests, and schedule
  records?
- Should a scheduled occurrence persist a compiled operation plan or rebuild the
  plan from source plus snapshot at fire time?
- What is the exact namespace syntax for explicitly selecting a user formula versus
  a built-in or channel formula?
- How should cancellation propagate from a wrapper named formula to active child
  operations?
- Which legacy formulas are allowed to remain effectful without full operation
  contracts during the migration window?

## References

- `imports/engine/formulas/index.js`
- `imports/engine/formula-engine.js`
- `imports/engine/formula-engine/ai-methods.js`
- `imports/engine/formula-engine/virtual-formula-methods.js`
- `imports/api/sheets/index.js`
- `imports/api/sheets/server/compute.js`
- `imports/api/virtual-formulas/index.js`
- `imports/api/schedules/index.js`
- `server.js`
- `docs/effectful-formula-operation-graph-rfc.md`
- `docs/ideal-spreadsheet-runtime-architecture.md`
- `docs/automations/mobile-virtual-formulas-scheduling-gap-analysis.md`
- `plans/formulas/newformula-mobile-range-multi-value-rfc.md`
