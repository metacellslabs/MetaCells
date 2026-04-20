# Virtual Formulas

## Purpose

This document is the working plan for the next-generation virtual formula system.

Goals:

- run virtual formulas as durable server jobs
- preserve intermediate execution state and resume after restart
- support async dependencies such as AI, channels, and files
- make formulas portable through Hub export/import
- allow users to bind local channels/files when installing formulas
- support bundled files shipped with a formula package
- support configurable internal cells during export/import
- expose user-facing progress with `COMMIT(...)`
- keep the architecture compatible with a later move to RabbitMQ

## Current Direction

We are moving away from ad hoc recompute plus cache-based async behavior toward:

- portable formula definitions
- local binding/config layers
- durable run instances
- explicit watchers/subscriptions
- checkpointed execution graph

Architectural direction:

- virtual formulas should converge toward the automation runtime model described in [docs/automation-runtime-architecture-direction.md](/Users/zentelechia/projects/MetaCells/app/docs/automation-runtime-architecture-direction.md)
- normal workbook recompute remains spreadsheet-native
- durable orchestration ownership should belong to the runtime layer, not only to workbook cells

## Core Concepts

### Virtual Formula Definition

A portable definition exported to Hub.

Contains:

- name, version, description
- declared inputs and outputs
- source roles
- resource roles
- bundled resources
- configurable cells
- dependency/execution metadata

### Local Bindings

A local installation layer that binds portable roles to user resources.

Examples:

- `customer_messages` -> local Gmail/Telegram/support channel
- `tone_rules` -> user-provided markdown file
- configurable prompt cell override values

### Formula Run

A durable execution instance for one root cell invocation, for example:

- `sheetDocumentId = ...`
- `rootCellId = F11`
- formula invocation `=langs(@F10)`

Run state must survive restart.

### Watcher

A durable subscription owned by a root cell / invocation.

It reacts to:

- channel updates
- resource changes
- input invalidation

The watcher triggers new runs. The definition itself does not subscribe directly.

## Dependency Model

Virtual formulas need first-class portable dependencies.

### Inputs

Arguments passed directly in the invocation.

Examples:

- `=langs(@F10)`
- `=myformula(A1, B2)`

### Source Roles

External dynamic sources.

Examples:

- channels
- tables
- event feeds
- connector-backed streams

These are portable roles, not local ids.

### Resource Roles

External non-argument resources required by the formula.

Examples:

- files
- documents
- datasets
- templates

These may require user binding during install.

### Bundled Resources

Files/resources embedded into the formula package and shipped through Hub.

Examples:

- prompt template markdown
- sample lookup CSV
- scoring rubric
- static PDF/MD policy document bundled with the formula

These should install automatically without asking the user to pick a file.

### Configurable Cells

Cells from the dependency graph that the formula author chooses to expose during export/import.

Examples:

- prompt cells
- threshold cells
- instruction text
- style/tone config

These are internal graph cells, not invocation inputs.

## Execution Model

Each invocation becomes a durable run with explicit steps.

Typical steps:

1. resolve invocation inputs
2. resolve local bindings
3. snapshot channel dependencies
4. resolve bundled/user resources
5. evaluate graph nodes
6. await AI or other external work
7. materialize spill/output
8. finalize workbook patch

Important rules:

- async results must live in durable run/checkpoint state, not only in memory
- recompute must be restart-safe
- final materialization should be idempotent
- the system must support run supersession when dependencies change

## Channel Semantics

### Snapshot-First

Runs should execute against a frozen dependency snapshot.

That includes:

- channel event cursor / selected events
- resource versions
- configurable cell values
- relevant source cell versions

This makes runs deterministic and restart-safe.

### Reactive Updates

Reactive behavior should be implemented through watchers:

- watcher sees a relevant channel/resource/input change
- watcher triggers a new run
- old run may be marked `superseded`

## File Semantics

We must support both:

- user-bound files
- bundled files carried by the formula package

Files may appear:

- as explicit inputs
- as internal dependencies in the graph
- as install-time resources

On install/import the system must support:

- auto-restoring bundled resources
- asking the user to bind required resource roles
- applying configurable cell overrides

## Progress and Status

Add `COMMIT(text)`.

Purpose:

- update the durable run's `statusText`
- expose progress to the user in the source/root cell
- preserve progress across restarts

Important semantic requirement:

- `COMMIT(...)` is runtime-evaluated and short-circuit aware

Example:

```text
=@C5 && COMMIT("TEXT IS READY")
```

Expected behavior:

- if `@C5` is falsy, `COMMIT(...)` is not executed
- if `@C5` is truthy, `statusText` is updated

`COMMIT(...)` is a side effect, not a normal spreadsheet value primitive.

## Hub Export / Import

A formula package exported to Hub must be portable.

Portable package should include:

- definition metadata
- source roles
- resource roles
- bundled resources
- configurable cells
- defaults and schemas

Portable package must not include:

- local channel ids
- local attachment ids
- local file paths

Import/install flow should support:

1. install the package
2. restore bundled resources
3. bind required source roles
4. bind required resource roles
5. apply configurable cell overrides
6. validate compatibility

## RabbitMQ Compatibility

We should design the system so RabbitMQ can be added later without changing semantics.

That means:

- DB is the source of truth
- messages are transport only
- handlers are idempotent
- leases/checkpoints live in DB
- outbox/inbox pattern is preferred

RabbitMQ should later help with:

- channel event fan-out
- watcher triggers
- run scheduling
- async step execution

RabbitMQ should not be the primary state store.

## Data Model Targets

We likely need these entities:

- `VirtualFormulaDefinition`
- `VirtualFormulaPackage`
- `LocalBinding`
- `FormulaRun`
- `FormulaStep`
- `RunCheckpoint`
- `Watcher`
- `RunCommitLog`

## Open Design Questions

- exact package schema for Hub export/import
- stable graph/node ids for resumable execution
- invalidation and supersede policy
- exact `COMMIT(...)` runtime semantics and idempotency keying
- uninstall/update semantics for bundled resources
- trust/security limits for imported formulas
- whether finalize-only materialization is sufficient for MVP
- exact watcher model for channel/resource changes

## Implemented Slice

The current implementation is still a bridge, not the final workflow engine.

What exists today:

- portable package normalization and persistence for virtual formula definitions
- package export/import preview APIs for virtual formula packages
- install requirement summaries for source roles, resource roles, bundled resources, and configurable cells
- installation validation for required bindings, MIME compatibility, and required configurable overrides
- one-shot package installation flow that imports a definition and saves a validated installation
- app-side Hub bridge APIs now exist for listing, publishing, downloading, previewing, importing, and optionally installing virtual formula packages through the existing Hub solution model
- Hub frontend now shows formula package details more explicitly and the submission form defaults formula uploads toward `JS_PACKAGE`
- app runtime can now export `=NEWFORMULA(...)` definition cells directly as portable packages and publish them to Hub through formula-tracker actions
- formula tracker can now import formula packages from Hub, automatically installing simple formulas with no required bindings/config overrides and surfacing notices for formulas that still need manual setup
- durable records for runs, steps, checkpoints, commits, and watchers
- generic run planning / claiming / completion APIs
- generic run start API that plans and auto-advances a run to the first waiting/completed state
- `createRun` can now optionally auto-start through the same generic start path
- generic external-resume RPCs now exist for external success/failure without using runtime-specific helper entrypoints
- sheet/queue integration now uses generic queued-external success/failure entrypoints instead of calling runtime-specific resume helpers directly
- queued-external success/failure lookup now also supports generic `runId` metadata, so external workers do not need runtime-shaped queue payloads
- runtime runs now persist stable external selector fields (`externalKey`, `externalQueueIdentity`, `externalDedupeKey`) for generic queue/external worker correlation
- server-side bridge from pending `NEWFORMULA(...)` invocations into runtime durable runs
- new runtime runs now enter the durable graph through processed `capture-inputs`, optional `eval-output-source`, and `await-external` steps instead of only manual step-state mutation
- runtime start, queue success, and queue failure now all use the same internal ready-step auto-advance flow instead of hand-wiring later runtime steps one by one
- runtime queue success/failure now go through shared generic external-resume helpers instead of bespoke step lookup logic
- non-runtime packaged formulas can now also enter execution through the same generic start/auto-advance path
- runtime step plan:
  - `capture-inputs`
  - `eval-output-source` when runtime metadata exposes the internal source cell
  - `await-external`
  - `materialize-output`
  - `finalize`
- generic step processors now exist for:
  - `capture-inputs`
  - `eval-cell`
  - `await-external`
  - `snapshot-channel`
  - `resolve-resource`
  - `fetch-url`
  - `materialize-output`
  - `commit`
  - `finalize`
- queued AI success now resumes runtime runs through the generic durable step pipeline (`eval-output-source -> await-external -> materialize-output -> finalize`)
- queued AI failure now also advances runtime runs through the durable runtime step graph before failing `await-external`
- dependency snapshots from compute are used to upsert runtime watchers with:
  - `channelLabels`
  - `inputRefs`
  - `resourceRefs`
- watchers can be triggered through API to:
  - supersede the previous active run
  - create a fresh run from current workbook invocation context when available
  - otherwise fall back to cloning the previous run
  - refresh watcher dependency bindings from the fresh dependency graph when available
  - auto-advance cloned reruns into the durable step graph up to the first waiting step
  - update `lastTriggeredAt` and `lastRunId`
- invalid installations are rejected before persistence
- watchers can be dispatched in bulk from dependency signals through API:
  - cell/input changes
  - channel label changes
  - resource reference changes
  - one rerun per root cell per dispatch batch
- workbook dependency changes now auto-dispatch watcher signals on save
- incoming channel events now auto-dispatch watcher signals by channel label
- runtime `eval-cell` output now flows into `await-external` waiting state and into derived runtime `resultPatch` materialization for spill outputs

What does not exist yet:

- real graph execution for internal virtual-formula cells/steps
- debounce/coalescing across repeated background watcher dispatches over time
- remote Hub publish/download wiring for virtual formula packages
- `COMMIT(...)` runtime evaluation
- outbox/event model for RabbitMQ migration

## Phased Plan

### Phase 1: Foundations

Scope:

- define terminology and target architecture
- define durable execution model
- define source/resource/bundled/configurable dependency categories

Done:

- [x] document final core concepts
- [x] document durable run lifecycle
- [x] document watcher lifecycle
- [x] document invalidation/supersede rules
- [x] document snapshot policy

### Phase 2: Package Contract

Scope:

- portable formula package schema for Hub
- export/import semantics
- dependency contract for channels/files/configurable cells

Done:

- [x] define `VirtualFormulaPackage` schema
- [x] define `sourceRoles` schema
- [x] define `resourceRoles` schema
- [x] define `bundledResources` schema
- [x] define `configurableCells` schema
- [x] define compatibility/capability validation rules

### Phase 3: Local Install Model

Scope:

- local bindings and local config overlays
- install-time and update-time semantics

Done:

- [x] define local binding schema
- [x] define local configurable-cell override schema
- [x] define bundled resource restore semantics
- [ ] define update/uninstall behavior
- [x] define install validation behavior

### Phase 4: Durable Run Engine MVP

Scope:

- one run per invocation/root cell
- checkpointed execution
- resumable async work

Done:

- [x] define `FormulaRun` schema
- [x] define `FormulaStep` schema
- [x] define `RunCheckpoint` schema
- [x] define explicit step kinds
- [x] define finalize/materialization rules
- [ ] define idempotency strategy for step retries

### Phase 5: Async Steps

Scope:

- AI await
- channel snapshot resolution
- file/resource resolution

Done:

- [x] define AI step contract
- [x] define channel snapshot step contract
- [x] define resource resolution step contract
- [x] define step resume behavior after restart
- [x] define error/retry policy

### Phase 6: Progress UX

Scope:

- support `COMMIT(...)`
- expose `statusText` to the user

Done:

- [x] define `COMMIT(...)` semantics
- [x] define `RunCommitLog` schema
- [x] define `statusText` update rules
- [ ] define UI behavior for running/waiting/failed/completed
- [ ] define idempotency rules for repeated commit execution

### Phase 7: Reactive Watchers

Scope:

- channel/resource/input driven reruns
- watcher ownership and trigger rules

Done:

- [x] define `Watcher` schema
- [x] define watcher trigger sources
- [x] define rerun/coalescing policy
- [x] define run supersede policy
- [x] define dependency-to-watcher mapping rules
- [x] define signal-based watcher dispatch API

### Phase 8: Hub Export / Import UX Contract

Scope:

- exportable formulas
- import/install flow
- configurable cells and bindings

Done:

- [x] define export manifest contents
- [x] define import/install sequence
- [x] define app-side Hub publish/list/import bridge
- [ ] define author-selected configurable cell metadata
- [ ] define bundled file packaging rules
- [ ] define binding requirements presentation rules

### Phase 9: RabbitMQ-Ready Event Model

Scope:

- domain events and outbox-ready architecture
- keep transport separate from state semantics

Done:

- [ ] define domain event types
- [ ] define outbox payload format
- [ ] define routing identity strategy
- [ ] define lease model for distributed workers
- [ ] verify all consumers can be idempotent

## Suggested Implementation Order

Recommended order:

1. finalize package/dependency model
2. finalize durable run model
3. finalize `COMMIT(...)` semantics
4. implement run/checkpoint engine MVP
5. implement source/resource/bundled/configurable binding model
6. implement watchers
7. add Hub export/import support
8. add RabbitMQ transport later if needed

## Done So Far

- [x] identified current ad hoc async behavior as insufficient for durable virtual formulas
- [x] agreed that durable run instances are the target abstraction
- [x] agreed that formulas exported to Hub must use portable dependency contracts
- [x] agreed that channels should be modeled as portable source roles
- [x] agreed that files/resources should be modeled as portable resource roles
- [x] agreed that bundled resources must be supported
- [x] agreed that configurable internal cells must be supported
- [x] agreed that progress/status should be exposed via `COMMIT(...)`
- [x] agreed that the system should remain compatible with later RabbitMQ adoption
- [x] added initial persistence models for definitions, installations, runs, watchers, and commits
- [x] added initial package normalization and validation layer
- [x] added initial RPC entrypoints for definitions, installations, runs, watchers, and commits
- [x] added durable run step and checkpoint models
- [x] added initial run planning, claiming, checkpointing, and step completion RPCs
- [x] added a minimal step processor for `commit` and `finalize` step kinds
- [x] bridged pending `NEWFORMULA` invocations into durable runtime runs on the server
- [x] bridged queued AI result application into runtime run completion
- [x] bridged queued AI failures into runtime run failure state
- [x] replaced generic runtime placeholder steps with a structured runtime plan (`capture-inputs -> eval-output-source -> await-external -> materialize-output -> finalize` when runtime metadata is available)
- [x] runtime runs now create watchers from compute dependency snapshots
- [x] watchers can now be manually/API triggered to supersede active runs and enqueue reruns
- [x] watchers can now be dispatched in bulk from dependency-change signals
- [x] install requirement summaries are now exposed for import/install flows
- [x] installation validation now checks required bindings, MIME compatibility, and required configurable overrides
- [x] invalid virtual formula installations are now rejected before persistence
- [x] package export/import preview APIs now exist for portable virtual formula packages
- [x] one-shot package installation now imports definitions and saves validated installations
- [x] app-side Hub methods now publish virtual formulas as `FORMULA` solutions with packaged zip payloads and can download/import/install them back into local virtual-formula definitions
- [x] Hub frontend now has basic formula-aware UX for marketplace details and admin submission flows
- [x] runtime `NEWFORMULA` cells can now be exported as portable packages without first persisting them as saved virtual-formula definitions
- [x] app runtime now has direct tracker-based export/publish actions for virtual formula definition cells
- [x] app runtime now has a tracker-based Hub import flow for formula packages, including auto-install of simple packages
- [x] workbook dependency changes now auto-dispatch watcher signals on save
- [x] incoming channel events now auto-dispatch watcher signals by channel label
- [x] watcher reruns now attempt to rebuild fresh runtime invocation context before falling back to cloning the previous run
- [x] watcher reruns now refresh watcher dependency bindings and preserve installation linkage when fresh runtime context is available
- [x] durable run processors now execute `snapshot-channel`, `resolve-resource`, `fetch-url`, and `materialize-output` step kinds
- [x] runtime plans can now include `eval-cell` steps backed by fresh workbook evaluation with virtual-formula overrides
- [x] runtime `eval-cell` output now feeds `await-external` state and derived materialization patches for spill results
