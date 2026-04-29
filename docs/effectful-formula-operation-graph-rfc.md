# RFC: Effectful Formula Operation Graph

## Status

Draft.

This RFC defines how formulas that contain long-running commands, external side effects, human approvals, file/artifact work, schedules, billing, and spill ranges should execute without repeated side effects or ambiguous cell state.

It builds on:

- `automation-runtime-architecture-direction.md`
- `runtime-interaction-unification-plan.md`
- `virtual-formulas-multi-io-rfc.md`
- `channel-handler-standard.md`
- `workbook-runtime-patch-contract.md`

## Goal

Make every effectful formula expression compile into an explicit operation graph. The workbook remains the authoring and projection layer. The operation runtime becomes the durable source of truth for long-running execution.

## Non-Goals

- Do not replace normal spreadsheet recompute for pure formulas.
- Do not make every cell evaluation durable.
- Do not execute side effects during parser or dependency collection.
- Do not make jobs the source of truth for business lifecycle.

## Problem

MetaCells has many commands that are not normal scalar formulas:

- AI value formulas: `askAI`, `listAI`, `tableAI`
- generated artifacts: `IMAGE`, `VIDEO`, `AUDIO`
- user interaction: `CONFIRM`, `INTERACT`
- channels: `SMS`, `CALL`, Instagram, Drive, Shell, GitHub, cards, etc.
- schedules: `RUN_AT`, `RUN_ON`
- files and extractors: upload, text extraction, thumbnails, conversions
- virtual formulas and multi-step runs
- spill ranges and generated result ranges
- billing and provider usage

Today these subsystems use a mix of `pending`, `queued`, `running`, `waiting`, `completed`, `failed`, `converting`, `statusText`, job status, runtime cell state, channel events, and action requests.

That makes these failures likely:

- recompute repeats real side effects
- a pending cell never reaches a terminal state
- a provider prompt is mistaken for a provider result
- stale job output overwrites a newer source version
- `computeGrid` is used as a sync substitute for operation completion
- channel, schedule, AI, and file code each invent their own idempotency semantics
- chained formulas do not have a single owner for orchestration

## Core Decision

An effectful formula must produce an operation intent or operation plan, not perform the effect directly.

```text
formula source
  -> parse/evaluate pure parts
  -> build operation plan
  -> ensure root operation
  -> orchestrate child operations
  -> materialize workbook/artifact/range/billing results
```

## Current Formula Classification

Formula definitions should be grouped before migration.

### Pure Synchronous

Examples:

- `SUM`, `AVERAGE`, `COUNT`, `COUNTA`
- `IF`, `IFERROR`, `AND`, `OR`
- `FILTER`, `VLOOKUP`, `XLOOKUP`, `INDEX_FORMULA`, `MATCH`
- `TRIM`, `LEN`, `LEFT`, `RIGHT`, `LOWER`, `UPPER`, `ROUND`, `ABS`
- `TODAY`, `DATEDIF`, `STATS`, `SHORT`

These do not create operations unless they contain an effectful child expression in a selected branch.

### Attachment Readers Or Constructors

Examples:

- `FILE`
- `PDF`
- `DOCX`

These may be pure when reading existing durable artifacts, but become artifact operations when they create, convert, extract, or wait on files.

### AI And Generated Media

Examples:

- `askAI`
- `listAI`
- `tableAI`
- `VECSEARCH`
- `VECLOOKUPS`
- `IMAGE`
- `VIDEO`
- `AUDIO`

These require operation contracts when they call a provider, read a vector/search provider, generate artifacts, or materialize spill ranges.

### Human And Client Effects

Examples:

- `CONFIRM`
- `INTERACT`
- `SPEAK`

`CONFIRM` and `INTERACT` are gates/session operations. `SPEAK` is a client-effect operation if it actually invokes speech; if it only returns text, it can remain pure. Auto-speaking must be guarded by idempotency and user policy.

### Schedules And Runs

Examples:

- `RUN_AT`
- `RUN_ON`
- future `RUN` or sequence helpers

These create schedule/run operations and must not execute their targets during formula evaluation.

### Channel Formulas

Examples:

- `SMS`
- `CALL`
- Instagram publish formulas
- Drive upload/download/search formulas
- card-provider formulas
- Shell/GitHub/Claude Code actions

These are external side effects or external reads. They need capability, idempotency, auth, policy, and materializer contracts.

## Sources Of Truth

Use separate sources of truth for separate concerns:

- Operation record: lifecycle truth for long-running execution.
- Workbook cell: materialized visible result truth.
- Artifact record: binary/text payload truth.
- Billing ledger: money truth.
- Job record: queue/worker transport state, not business state.
- Provider/channel event: external evidence, not workbook truth.

## Canonical Operation Record

```js
{
  id: 'op_...',
  kind: 'formula.flow',
  phase: 'waiting_user',
  workbookId: '...',
  sheetId: 'sheet-1',
  cellId: 'C5',
  sourceVersion: 17,
  sourceHash: '...',
  signature: '...',
  rootPlan: {},
  cursor: 'node_confirm_1',
  children: [],
  input: {},
  output: {},
  error: '',
  resultMeta: {},
  provider: {},
  channel: {},
  billing: {},
  artifacts: [],
  range: {},
  jobId: '',
  createdAt: '...',
  updatedAt: '...'
}
```

## Operation Phases

Shared phases:

```text
created
waiting_dependencies
waiting_capability
waiting_budget
waiting_user
queued
running
waiting_external
materializing
patching_workbook
completed
failed
cancelled
superseded
```

Adapters can expose more specific provider state in metadata, but the shared `phase` remains the contract used by compute, UI, websocket, schedules, and billing.

## Cell State Projection

The cell state is a projection of the root operation, not the lifecycle source of truth.

While root operation is active:

```js
{
  state: 'pending',
  displayValue: 'Waiting for confirmation',
  operationId: 'op_...',
  operationPhase: 'waiting_user'
}
```

When root operation completes:

```js
{
  state: 'resolved',
  value: 'ready',
  displayValue: 'ready',
  operationId: 'op_...',
  operationPhase: 'completed'
}
```

When root operation fails:

```js
{
  state: 'error',
  error: 'Instagram post failed: ...',
  operationId: 'op_...',
  operationPhase: 'failed'
}
```

The cell must not become `resolved` only because a pending placeholder was created.

## Plan Nodes

An effectful expression compiles into a graph made from these node kinds:

- `pure.value`
- `pure.expression`
- `cell.ref`
- `range.ref`
- `operation.intent`
- `gate.confirm`
- `gate.interact`
- `control.and`
- `control.or`
- `control.if`
- `control.sequence`
- `control.parallel`
- `schedule.intent`
- `spill.materialize`
- `artifact.materialize`
- `billing.preflight`
- `capability.preflight`

V1 can implement only the nodes needed by current formulas, but every new effectful formula should map to this vocabulary.

## Planner Contract

The formula engine needs a planning mode in addition to normal value evaluation.

Planning mode must:

- parse the selected expression into deterministic plan nodes
- evaluate pure subexpressions needed to choose branches
- avoid calling effectful formula implementations directly
- preserve lazy semantics for `IF`, `&&`, and `||`
- collect cell/range/channel/artifact dependencies
- compute a stable signature for idempotency
- return a root pending projection for the workbook cell

Formula implementations should expose either:

- `execute` for pure synchronous formulas
- `planOperation` for effectful formulas
- both, when a formula can be pure in one mode and effectful in another

The current `collectDependenciesOnly` pattern can remain as a compatibility step, but it should not be the long-term operation planning contract.

## Expression Semantics

### Pure Formulas

Pure formulas continue to run synchronously through the spreadsheet engine.

Examples:

```text
=SUM(A1:A5)
=IF(A1 > 0, B1, C1)
=XLOOKUP(...)
```

No operation is created.

### Single Effectful Formula

```text
=IMAGE(@prompt)
```

Plan:

```text
operation.intent(kind=ai.image)
```

Flow:

```text
created -> waiting_capability -> waiting_budget -> queued -> running
  -> materializing -> patching_workbook -> completed
```

### Effectful Formula With Pending Dependency

```text
=VIDEO(@prompt, @B5)
```

If `B5` is an image operation still running, the root operation enters:

```text
waiting_dependencies
```

It resumes on `operation.completed(B5)` or `cell.patched(B5)`.

### Logical AND

```text
=CONFIRM("Post?", @B5, INSTAGRAM_POST(@B5)) && SMS("ready")
```

`&&` is lazy:

1. run the left branch
2. if left completes truthy, run the right branch
3. if left resolves false/cancelled, skip the right branch
4. root result is the right result or false/cancelled

`SMS("ready")` must not be created before the confirm/post branch succeeds.

If the left branch is an operation that completes with a non-boolean result, the materializer must provide a boolean control result separately from the visible cell value.

### Logical OR

```text
=CACHE_LOOKUP(@A1) || askAI(@A1)
```

`||` is lazy:

1. run/evaluate left
2. if left resolves truthy, skip right
3. otherwise run right

This prevents fallback side effects from firing when the primary result exists.

### IF

```text
=IF(@approved, CALL(@phone, @task), SMS(@phone, "Skipped"))
```

Only the chosen branch is planned for execution. The non-selected branch must not create operations.

If condition depends on pending cells, root phase is `waiting_dependencies`.

If the condition itself contains an effectful expression, that condition becomes a child operation whose control result chooses the branch after completion.

### Nested Gates

```text
=CONFIRM("Send?", @B5, INTERACT(IMAGE(@prompt))) && INSTAGRAM_POST(@result)
```

The graph has nested gates:

```text
confirm
  -> interact
    -> ai.image
  -> instagram.post
```

The root operation owns orchestration. Each child operation owns its own execution lifecycle.

### Sequential Commands

If formula syntax later adds an explicit sequence operator or helper:

```text
=RUN(IMAGE(@A1), VIDEO(@A1, @prev), INSTAGRAM_POST(@prev))
```

This compiles to `control.sequence`. Each node starts only after the prior node completes successfully.

Sequential nodes pass structured outputs by node id, not by hidden global variables. `@prev` above is illustrative; the actual syntax must be explicit before implementation.

### Parallel Commands

If a formula intentionally fans out:

```text
=ALL(SMS(@phone, "ready"), EMAIL(@email, "ready"))
```

This compiles to `control.parallel`. The root is completed when all required children complete. Partial failure policy must be explicit:

- `all`: one failure fails root
- `allSettled`: root returns per-child statuses
- `race`: first terminal child resolves root and cancels remaining cancellable children

### Scheduled Commands

```text
=RUN_AT("2026-04-20T09:00:00+03:00", CONFIRM("Post?", @B5, INSTAGRAM_POST(@B5)))
```

`RUN_AT` does not execute the target during formula evaluation.

It creates or updates a schedule operation:

```text
defined -> scheduled -> due -> awaiting_confirmation -> executing -> completed/rescheduled
```

At due time, a separate scheduled-run operation executes the target plan.

If the scheduled target includes `CONFIRM`, confirmation belongs to the scheduled-run operation, not to the original authoring cell evaluation.

### Channel Events

Channel-triggered formulas and automations use the same graph model, but the trigger is a channel event instead of a cell edit.

The operation must record:

- connector id
- channel label
- external event id
- last processed cursor/event ids
- idempotency key

### File And Extractor Formulas

`FILE`, `PDF`, `DOCX`, upload, thumbnail repair, content extraction, and generated attachment placeholders use artifact operations.

The cell can show pending projection, but completion requires durable artifact state:

- `binaryArtifactId`
- `contentArtifactId`
- thumbnail refs if applicable
- extraction result or terminal failure

### AI List/Table And Spills

`listAI` and `tableAI` can produce scalar, list, or range output.

Range materialization is a separate phase:

```text
provider_completed -> planning_range -> reserving_range -> patching_workbook -> completed
```

Spill range invariants:

- source owns covered cells
- covered cells carry `generatedBy`
- stale source version cannot overwrite range
- manual edits either clear the spill or block materialization
- range patch must be atomic relative to workbook version

### Virtual Formulas

A virtual formula invocation is a root operation with substeps.

Existing `VirtualFormulaRuns` can remain the detailed step/run store, but the invocation should expose operation lifecycle:

```text
queued -> running -> waiting -> running -> completed
```

`waitingOn` should map to structured operation dependencies.

### Recalc, Update, Append, And Mutating Helpers

Any helper that mutates workbook state, requests recompute, appends rows, or updates cells must be modeled as an operation intent.

These helpers require:

- target scope
- source token
- idempotency key
- write policy
- conflict behavior
- materializer or mutation facade

They must use guarded workbook mutation APIs and must not bypass runtime patch contracts.

### Billing

Billing is a phase and a linked ledger effect, not ad hoc provider code.

Before provider execution:

```text
waiting_budget -> queued
```

After successful provider response:

```text
usage_recorded -> debit_recorded -> materializing
```

Invariants:

- no managed provider call starts when budget is blocked
- usage/debit idempotency includes operation id and provider response identity
- retry does not double-charge one successful result
- failed calls without usage do not debit

## Idempotency

Default key:

```text
workbookId:sheetId:cellId:sourceVersion:kind:signature
```

Some operations add external dimensions:

- schedule due time
- channel event id
- virtual formula run id
- manual trigger id
- interaction revision id

Idempotency is required for every side effect.

## Supersession

When source changes:

1. current active root operation becomes `superseded`
2. cancellable child operations are cancelled
3. non-cancellable external work is allowed to finish but cannot patch the workbook
4. new source creates a new operation key

Workers and callbacks must check operation phase and source token before materialization.

## Orchestrator Responsibilities

The operation orchestrator:

- creates root operations
- creates child operations lazily
- advances control-flow nodes
- subscribes to dependency completion
- applies timeout and retry policy
- cancels/supersedes child operations
- asks materializers to patch workbook/artifacts/ranges
- emits websocket events

Formula engine responsibilities end after deterministic plan construction.

## Adapter Responsibilities

Adapters execute a single operation kind.

Examples:

- `ai.value`
- `ai.image`
- `ai.video`
- `ai.audio`
- `file.extract`
- `artifact.thumbnail`
- `channel.call`
- `channel.sms`
- `channel.instagram_post`
- `action.confirm`
- `action.interact`
- `schedule.run`
- `virtual_formula.run`

Adapters must not directly set final cell state. They transition their operation and return structured output.

## Materializer Responsibilities

Materializers convert operation output into durable state:

- text/value cell patch
- attachment source patch
- artifact record
- range/spill patch
- schedule next-run patch
- action/channel status patch

Materializers must validate:

- source version
- workbook version if needed
- target range ownership
- artifact existence
- billing completion if required
- terminal operation phase

## Websocket Events

Operation transitions should publish:

```text
operation.created
operation.phase_changed
operation.waiting
operation.completed
operation.failed
operation.cancelled
operation.superseded
cell.patched
range.patched
artifact.ready
billing.usage_recorded
```

The client should not call `sheets.computeGrid` repeatedly to discover operation progress. `computeGrid` remains fallback/debug/manual recompute.

## Contract Updates

### Formula Definition Contract

Every formula must declare execution behavior.

Pure formula:

```js
defineFormula({
  name: 'SUM',
  purity: 'pure',
  execution: 'sync',
  resultShape: 'scalar'
})
```

Effectful formula:

```js
defineFormula({
  name: 'CALL',
  purity: 'effectful',
  execution: 'operation',
  operationKind: 'channel.call',
  idempotency: 'sourceVersion+signature',
  resultShape: 'channel.status',
  materializer: 'channelResult',
  sideEffect: 'external',
  confirmationPolicy: 'policy'
})
```

Range-producing formula:

```js
defineFormula({
  name: 'tableAI',
  purity: 'effectful',
  execution: 'operation',
  operationKind: 'ai.table',
  resultShape: 'range',
  rangePolicy: 'reserve-then-materialize',
  materializer: 'spillRange'
})
```

Startup validation must reject effectful formulas without operation contract.

### Provider Blueprint Contract

Provider definitions must declare capabilities as operation capabilities.

```js
{
  id: 'openai',
  capabilities: {
    textGeneration: {
      operationKind: 'ai.value',
      billing: 'usage',
      resultShape: 'text'
    },
    imageGeneration: {
      operationKind: 'ai.image',
      billing: 'usage',
      resultShape: 'artifact.image'
    },
    audioGeneration: {
      operationKind: 'ai.audio',
      billing: 'usage',
      resultShape: 'artifact.audio'
    }
  },
  lifecycle: {
    supportsPolling: true,
    supportsWebhook: false,
    timeoutMs: 180000,
    retryPolicy: 'standard-ai'
  },
  usage: {
    reportsTokens: true,
    reportsCost: false
  }
}
```

### Channel Blueprint Contract

Channel methods must declare operation semantics.

```js
{
  id: 'voice',
  methods: {
    call: {
      operationKind: 'channel.call',
      sideEffect: 'external',
      idempotency: 'required',
      confirmationPolicy: 'policy',
      phases: ['queued', 'running', 'waiting_external', 'completed'],
      resultShape: 'call.status',
      externalEvents: ['call.started', 'call.completed', 'call.failed']
    }
  }
}
```

Dangerous side effects need policy:

```js
{
  risk: 'dangerous',
  requiresConfirmation: true,
  allowScheduledExecution: false
}
```

### Materializer Registry Contract

Every operation kind must register a materializer or explicitly declare that it has no workbook projection.

```js
registerOperationKind({
  kind: 'ai.image',
  adapter: 'aiImage',
  materializer: 'attachment',
  resultShape: 'artifact.image',
  billing: 'usage',
  cancellable: false
})
```

## Required Validation

Add checks for:

- effectful formula without `operationKind`
- operation kind without adapter
- operation kind without materializer or explicit no-op projection
- provider capability without lifecycle and billing metadata
- channel method without idempotency and risk policy
- range-producing formula without range policy
- managed billing capability without usage contract
- pending attachment without operation/job/request metadata
- completed AI operation without result provenance

## Rollout Plan

### Phase 1: Contract And Plan Shape

- add operation contract fields to formula definitions
- add operation capability fields to provider/channel blueprints
- add validation in startup checks
- introduce operation plan JSON shape without changing execution

### Phase 2: AI And Media Operations

- route AI value, `IMAGE`, `VIDEO`, `AUDIO` through operation records
- preserve existing jobs as transport
- materialize results through one materializer layer
- add result provenance and source-version guards

### Phase 3: Files And Artifacts

- route file extraction, thumbnails, and generated attachment placeholders through artifact operations
- fail broken pending states instead of polling forever

### Phase 4: Actions And Channels

- make `CONFIRM`, `INTERACT`, `CALL`, `SMS`, Instagram, Drive, Shell/GitHub use operation graph semantics
- enforce lazy `&&`, `||`, and `IF`

### Phase 5: Schedules And Virtual Formulas

- bind `ScheduledRuns` and `VirtualFormulaRuns` to root operations
- let schedules execute operation plans, not raw formula side effects

### Phase 6: Spill Ranges And Billing

- add range reservation/materialization machine
- link AI usage and ledger entries to operation ids

## Open Questions

- Should root operations be stored in a new `operations` collection or mapped onto existing `VirtualFormulaRuns` for some flows?
- Should formula plans be persisted verbatim, or rebuilt from source on resume and checked against `sourceHash`?
- Which operations are cancellable after provider dispatch?
- What is the exact user-visible result of cancelled `CONFIRM(...) && SMS(...)`: `false`, `Cancelled`, or blank?
- Should `SPEAK` be auto-executable or require explicit user/manual trigger by default?
- Should dangerous channel operations be blocked inside scheduled runs unless explicitly approved at schedule creation time?

## Design Rule

Any new formula, provider capability, channel method, extractor, schedule target, or virtual formula step that waits, costs money, writes artifacts/ranges, calls an external system, or asks a human must declare an operation contract before it can run.
