# Workbook Runtime Execution Map

Date: 2026-06-30

Purpose: describe the current MetaCells workbook runtime as it exists in code, so dependency/job/frontend/backend/AI/formula/content-generation problems can be debugged against one shared model.

This is not a target architecture. It is a factual map of the current runtime layers, ownership boundaries, version fields, dependency signatures, dedupe keys, caches, and high-risk places where repeated jobs or stale cells can appear.

## Code Areas Reviewed

Backend runtime and persistence:

- `imports/api/sheets/index.js`
- `imports/api/sheets/server/compute.js`
- `imports/api/sheets/events/events-bus.js`
- `imports/api/sheets/runtime-workbook-merge.js`
- `imports/api/sheets/cell-payload-store.js`
- `imports/api/sheets/cell-run-token.js`
- `imports/api/sheets/workbook-codec.js`
- `imports/api/sheets/storage-codec.js`
- `imports/api/sheets/calc-graph/in-memory-calc-graph.js`

Formula engine and storage:

- `imports/engine/workbook-storage-adapter.js`
- `imports/engine/storage-service.js`
- `imports/engine/formula-engine.js`
- `imports/engine/formula-engine/ai-methods.js`
- `imports/engine/formula-engine/mention-methods.js`
- `imports/engine/formula-engine/parser-methods.js`
- `imports/engine/formula-engine/recalc-methods.js`
- `imports/engine/formula-engine/scheduler-methods.js`
- `imports/engine/formula-engine/virtual-formula-methods.js`
- `imports/engine/formulas/*.js`

AI, jobs, workers, and generated content:

- `imports/ui/metacell/runtime/ai-service.js`
- `imports/api/ai/index.js`
- `imports/api/jobs/index.js`
- `imports/api/jobs/backend/jetstream.js`
- `imports/api/jobs/runtime/*.js`
- `imports/api/artifacts/*`

Frontend runtime and sync:

- `imports/ui/metacell/runtime/spreadsheet-app-core.js`
- `imports/ui/metacell/runtime/compute-runtime.js`
- `imports/ui/metacell/runtime/sheet-events-runtime.js`
- `imports/ui/metacell/runtime/workbook-sync-controller.js`
- `imports/ui/metacell/runtime/workbook-sync-reducer.js`
- `imports/ui/metacell/runtime/recompute-from-edit-facade.js`
- `imports/ui/metacell/runtime/command-recompute-facade.js`
- `imports/ui/metacell/runtime/app-methods-local-compute.js`
- `imports/ui/metacell/runtime/app-methods-cell-update.js`
- `imports/ui/metacell/runtime/source-edit-facade.js`
- `imports/ui/metacell/runtime/runtime-cell-state-facade.js`
- `imports/ui/metacell/runtime/cell-render-model.js`
- `imports/ui/metacell/runtime/manual-run-controls-runtime.js`
- `imports/ui/metacell/runtime/retry-stuck-cells-runtime.js`
- `imports/ui/metacell/runtime/drag-clipboard-runtime.js`
- `imports/ui/metacell/runtime/formula-bar-runtime.js`
- `imports/ui/metacell/runtime/editing-input-runtime.js`

Related existing docs:

- `docs/cell-compute-authority-plan.md`
- `docs/workbook-runtime-patch-contract.md`
- `docs/architecture/2026-06-15-ai-cell-job-dedupe-run-contract.md`
- `docs/architecture/2026-05-29-cell-status-registry.md`
- `docs/architecture/2026-06-30-ai-result-runtime-application-contract.md`

## Runtime Data Model

The workbook runtime is split across several persisted and transient shapes.

`workbook`

The source document workbook. It contains user-authored cell source, source metadata, presentation, tabs, named cells, and a stripped subset of runtime fields needed for compatibility. It is the authority for user edits.

`runtimeWorkbook`

The persisted runtime projection. It contains computed values, display values, state, errors, generated spill cells, dependency graph, dependency signatures, payload refs, channel indices, and calc graph snapshots. `getMergedWorkbookFromSheetDocument` merges `workbook` and `runtimeWorkbook` for compute/read paths.

`runtime` field inside each cell

The nested runtime object mirrors top-level runtime fields:

- `value`
- `displayValue`
- `state`
- `error`
- `generatedBy`
- `computedVersion`
- `dependencyVersion`
- `dependencySignature`
- payload refs and channel metadata

Top-level fields are still duplicated for legacy render/storage compatibility. `WorkbookStorageAdapter` keeps top-level and nested runtime fields in sync. This duplication is a current risk because patches, diffs, and version checks can accidentally read different copies.

`cellPatchBySheet`

The websocket/RPC runtime patch format. It is built from changed runtime cells and includes:

- `value`, `displayValue`, optional payload refs
- `state`, `error`
- `source`, only when source/generated cell identity needs to travel
- `generatedBy`
- `sourceVersion`, `computedVersion`, `dependencyVersion`
- `dependencySignature`

Patches should update render state only. They must not synthesize empty source for formula cells.

`Jobs`

Durable jobs hold async work such as AI chat, attachment generation, image/video/audio/website/content generation, and virtual/action work. AI sheet cells use `ai.request_chat` jobs with `payload.queueMeta`.

`Payload stores`

Large cell values, display values, caches, job payloads, and attachment artifacts can be externalized. Runtime code must preserve payload refs when patching and clear stale refs when inline values replace externalized content.

## Main Actors

Frontend owns:

- user edit intent
- local render model
- selection and editing UX
- applying websocket/RPC patches
- asking backend to save or recompute

Frontend must not be the source of truth for computed formula/AI state.

Backend sheet methods own:

- source persistence
- runtime workbook mutation
- compute RPC orchestration
- websocket event publishing
- self-heal/reconcile flows
- async AI result application

`computeSheetSnapshot` owns:

- dependency invalidation
- target selection
- formula evaluation
- AI enqueue/accepted responses
- spill application
- runtime state and dependency signature writes for the current compute snapshot

`WorkbookStorageAdapter` owns:

- normalized workbook access
- version increments
- computed value/state writes
- dependency graph writes
- generated spill cell writes

`AIService` owns:

- prompt preparation helpers
- in-process AI cache lookup
- enqueue vs inline RPC choice
- accepted-only async behavior during server compute
- parsing list/table/attachment results

Jobs/workers own:

- durable execution
- provider calls
- retries and leases
- stale job checks
- final result/failure continuation into sheet runtime

Events/websocket owns:

- normalized workbook runtime events
- outbound logging
- client subscriptions
- frontend patch application and optional refresh scheduling

## Stage 1: User Source Change

A user edit starts in the frontend edit/input/formula-bar path. The frontend builds a cell source patch and sends it to sheet methods. The backend normalizes the cell through `WorkbookStorageAdapter.normalizeCellRecord`.

On source change:

- `sourceVersion` increments.
- Formula cells reset `computedVersion` to `0`.
- Formula cells reset `dependencyVersion` to `0`.
- Formula cells clear `dependencySignature`.
- Runtime state becomes `stale`.
- Previous computed value/display may remain temporarily for UX unless a later invalidation clears it.
- Raw cells become `resolved`, with `computedVersion = dependencyVersion = sourceVersion`.

This means stale formula cells can still carry old visible values unless the invalidation/compute path explicitly clears them. For AI list/table dependencies, the intended invariant is: when dependencies changed and the source is pending/waiting/computing, old spill values must be cleared.

## Stage 2: Dependency Invalidation

`computeSheetSnapshot` receives:

- `workbookData`
- `changedSignals`
- `explicitTargetCellMap`
- `forceRefreshAI`
- `manualTriggerAI`
- `computeReasonAI`
- `waitForPendingAI`
- optional channel payloads and document revision

It first calls `invalidateWorkbookDependencies(workbookData, changedSignals, options)`.

For regular source changes, dependencies affected by `changedSignals` are marked stale or pending according to formula type and runtime status. For async-result application, `preserveChangedExplicitAsyncCells` prevents the just-applied async source cell from being invalidated back to pending.

Dependency invalidation is currently a shared responsibility:

- edit save normalizes source/runtime
- compute invalidates by changed signals
- async AI result apply invalidates downstream after direct result apply
- self-heal/reconcile flows can mark stale/pending cells
- frontend can render stale/pending state from patches

This fragmentation is a risk. The target architecture should make server compute the only authority for dependency invalidation and runtime state transitions.

## Stage 3: Target Selection

Runtime does not always compute the whole workbook. The target set can come from:

- explicit target map from frontend or backend continuation
- changed-signal closure through workbook dependency graph
- calc graph runtime snapshot shadow/authoritative path
- active-sheet idle policy
- repair targets for broken/stale cells
- full workbook policy

Important functions:

- `buildTargetCellMap`
- `expandTargetCellMapWithPendingDependencies`
- `selectComputeTargetCellMapForPolicy`
- `buildCalcGraphShadowTargetCellMap`
- `buildIncrementalCalcGraphShadowTargetCellMap`
- `collectRepairTargetCellIds`
- `collectRepairTargetCellIdsFromDocumentSources`

`expandTargetCellMapWithPendingDependencies` is important for AI chains. If a target depends on a pending AI cell, the pending dependency may need to be included so it can either enqueue/run or resolve waiting state. If this expansion misses a dependency, downstream cells can stay stuck with an old value or waiting state.

## Stage 4: Formula Evaluation

`evaluateWorkbook` inside `computeSheetSnapshot` iterates sheets and the formula engine evaluation plan.

For each targeted cell:

1. Read raw source from `StorageService`.
2. Collect dependencies through a dependency collector.
3. Try `applyPendingDependencyResult`; if inputs are unresolved, write a waiting/pending result rather than running the formula.
4. Build a dependency signature for the collected dependencies.
5. Call `canReuseComputedCell`; if current runtime is resolved and signature still matches, skip recomputation.
6. Otherwise call `evaluateCellWithSearchEmbeddings`.
7. Handle virtual formula, action formula, channel formula, shortlink formula, and spill runtime metadata.
8. Infer runtime state with `inferFormulaRuntimeState`.
9. Clear generated cells for pending AI list/table sources.
10. Persist runtime fields via `storageService.setComputedCellValue`.
11. Persist dependencies with `storageService.setCellDependencies`.
12. Store processed channel event ids.

The reuse gate is strict:

- formula/AI source must exist
- current state must be resolved
- computed value must be non-empty and not a placeholder/object/promise/error
- force/manual recompute disables reuse
- generated spill cells require their source cell to be resolved
- AI result value must not equal raw prompt/source prompt
- derived runtime status must be resolved against the expected dependency signature

If dependency signatures are unstable, reuse fails and the same cell can enqueue again.

## Stage 5: Dependency Signature

The runtime dependency signature is a JSON string. It is built from collected dependencies and current version info.

Current shape:

```json
{
  "cells": [
    {
      "sheetId": "sheet-id",
      "cellId": "B1",
      "sourceVersion": 1,
      "computedVersion": 2,
      "dependencyVersion": 2
    }
  ],
  "attachments": [
    {
      "sheetId": "sheet-id",
      "cellId": "A1",
      "sourceVersion": 1,
      "computedVersion": 1
    }
  ],
  "namedRefs": [
    {
      "name": "input",
      "target": "{\"sheetId\":\"...\",\"cellId\":\"...\"}"
    }
  ],
  "channelLabels": [
    {
      "label": "gmail",
      "eventId": "latest-event-id"
    }
  ]
}
```

Builders:

- `buildDependencySignature` in `compute.js`
- `buildDependencySignatureCached` in `compute.js`
- `buildDependencySignatureForRuntimeCell` in `sheets/index.js`

Normalization:

- array dependencies are normalized into cells, regions, attachments, named refs, and channels
- regions expand into individual cells
- cell ids are uppercased
- channel labels include latest channel event id in compute path
- async direct AI result apply currently uses a runtime-cell builder where channel event id is empty

Version fields:

- `sourceVersion`: increments only when user/source content changes.
- `computedVersion`: increments when runtime computed value/state/error/display/signature changes.
- `dependencyVersion`: increments when `dependencySignature` changes.
- `dependencySignature`: captures versions of dependencies, not only dependency identities.

`WorkbookStorageAdapter.getCellVersionInfo` resolves versions from nested runtime/top-level fields. Formula cells can therefore depend on the computed/dependency versions of other formula cells, not only source versions.

High-risk detail: during a compute snapshot, `setComputedCellValue` increments `computedVersion` in memory before the snapshot is persisted. If a downstream signature is built against that transient in-memory version, but later `applyRuntimeWorkbookMutation` preserves a committed cell from the latest persisted workbook, the downstream cell can persist a signature that references a dependency version that never actually committed. That makes the downstream cell appear stale forever and can cause repeated AI jobs.

Current mitigation:

- `normalizeDependencySignaturesForStableDependencies` rewrites dependency entries for dependencies outside the target map or explicitly protected stable cells back to latest persisted version info before mutation.

This is a mitigation, not the root model. The cleaner invariant is: dependency signatures should be built from committed dependency versions, or the whole compute transaction should commit all versioned dependencies atomically.

## Stage 6: AI Prompt Dependencies

AI formulas collect dependencies from prompts and mentions:

- direct cell mentions
- ranges
- named refs
- attachment references
- channel labels
- prompt controls and output format

Key functions live in:

- `formula-engine/ai-methods.js`
- `formula-engine/mention-methods.js`
- `imports/lib/ai-formula.js`
- formula definitions under `imports/engine/formulas`

Before enqueueing a durable AI request, prompt dependencies must be resolved. If dependencies are not resolved, the AI task should not call the provider. It should return or record a `waiting_dependencies` control result and wait for dependency invalidation/retry.

Important invariant: `waiting_dependencies`, `skip_superseded`, and other skipped/control envelopes are not provider results and must not be reused as final cache values.

## Stage 7: AI Request Enqueue

During server compute, `AIService` normally uses accepted-only transport:

- `requestChatAccepted`
- `ai.requestChatAccepted`
- durable job accepted response
- formula cell becomes pending/generating
- provider result arrives later through worker continuation

`queueMeta` is the bridge between formula runtime and the job system. It includes fields such as:

- `sheetDocumentId`
- `activeSheetId`
- `sourceCellId`
- `sourceVersion`
- `dependencyVersion`
- `dependencySignature`
- `dependencies`
- `formulaKind`
- `preparedCacheKind`
- `preparedCacheKey`
- `queueIdentity`
- trigger fields such as manual/force/user

`enqueueAIChatRequestJob` builds a payload and dedupe key:

- prepares payload context when needed
- normalizes queue meta
- serializes enqueue per AI cell with `withAIChatEnqueueLock`
- creates `dedupeKey = createTaskKey('chat', payload, normalizedMeta)`
- checks latest active job for same queue meta
- reuses exact active job only when it matches same run semantics
- may reuse completed exact job by dedupe key
- may reuse same-cell completed job if considered compatible
- may reuse recent failed or waiting-dependencies retry jobs
- cancels superseded active jobs for same cell when a genuinely newer/different run appears
- inserts durable job through `enqueueDurableJob`

The global durable job layer also dedupes by exact `type + dedupeKey` for active and completed jobs.

The dedupe contract from `2026-06-15-ai-cell-job-dedupe-run-contract.md` is:

- exact same dedupe key should reuse active/completed job
- a newer/different run can supersede older same-cell active jobs
- same-cell cancellation must not cancel the exact job being reused
- skipped/control envelopes must not become reusable provider results

Any repeated AI calls for one cell with unchanged parameters means at least one of these changed unexpectedly:

- payload hash
- `queueIdentity`
- prompt text/user content
- provider/model override
- source version
- dependency signature/version
- force/manual flags
- stale/waiting result classification

## Stage 8: Durable Job Execution

`enqueueDurableJob` inserts into `Jobs`, externalizes large payloads, publishes a job event, and sends to the configured backend.

Job execution can be local or JetStream-backed. Handler metadata controls:

- concurrency
- attempts
- retry delay
- timeout
- lease timeout
- heartbeat interval

Workers hydrate the job payload, call the registered handler, update job status, and publish job state events.

For AI chat:

- handler calls provider
- result is normalized
- billing/profile events may be recorded
- completion runs sheet continuation when queue meta identifies a sheet AI cell
- stale/superseded checks prevent old jobs from applying to newer cell versions

## Stage 9: AI Result Apply

AI result apply is two-phase.

Phase A: direct source cell apply.

`continueWorkbookCellAsyncSuccess` calls `applyWorkbookAIResultRuntimePatch`.

`applyWorkbookAIResultRuntimePatchOnce`:

1. Loads latest sheet document.
2. Hydrates merged workbook.
3. Checks current run token/version with `checkAsyncCellRunCurrentForWorkbook`.
4. Builds a `WorkbookStorageAdapter` on latest workbook.
5. Parses result according to kind: ask/list/table/attachment.
6. For list/table, clears generated cells and spills presentation matrix.
7. Sets source cell computed value/state.
8. Reconstructs dependency signature from queue meta or formula dependency collector.
9. Ensures computed/dependency versions are at least source version.
10. Calls `applyRuntimeWorkbookMutation` with `mutationPath: ai-result-direct-apply`.
11. Verifies persisted source value when expected.

Phase B: downstream recompute.

`recomputeDownstreamAfterAIResultPatch`:

1. Reloads latest workbook after direct apply.
2. Builds changed signals for the completed AI source.
3. Uses authoritative dependency graph or rebuilds it.
4. Adds repair targets.
5. Removes the AI source cell from downstream target map.
6. Restores document sources for repair target cells.
7. Fetches active channel payloads for targets.
8. Calls `computeSheetSnapshot` with:
   - `computeReasonAI: ai-result-downstream-apply`
   - `manualTriggerAI: false`
   - `waitForPendingAI: false`
   - `flushQueuedAIInvalidationsOnNoWait: true`
   - `explicitTargetCellMap`
   - `appliedAIResultsByCell`
9. During persist:
   - protects just-applied AI result cells
   - preserves cells outside target map
   - normalizes stable dependency signatures
   - applies runtime workbook mutation
   - notifies queued dependencies changed

If Phase A applies correctly but Phase B misses targets, dependent cells keep old values. If Phase B includes targets but signatures refer to non-committed versions, dependent cells can repeatedly become stale and enqueue again.

## Stage 10: Runtime Workbook Mutation

All persisted runtime updates should pass through `applyRuntimeWorkbookMutation`.

It runs serialized per sheet document and:

1. Loads latest persisted document.
2. Merges document and runtime workbook.
3. Preserves unchanged latest runtime cells when the caller started from an older snapshot.
4. Optionally overlays latest applied AI job results.
5. Externalizes attachment artifacts.
6. Logs changed runtime cells with `scope: runtime-cell-change`.
7. Checks expected runtime revision when provided.
8. Separates source-document changes from runtime-only changes.
9. Externalizes cache entries and compact text payloads.
10. Asserts no inline attachment/cache content remains.
11. Builds runtime snapshot.
12. Persists `workbook` and/or `runtimeWorkbook`.
13. Computes changed runtime cell ids for the active sheet.
14. Builds `cellPatchBySheet`.
15. Publishes `workbook.runtime.updated`.

`runtime-cell-change` log records:

- timestamp
- sheet/cell
- mutation path
- debug trace id
- caller stack path
- old state/value/display/version/signature/payload-ref state
- new state/value/display/version/signature/payload-ref state

This log answers “who wrote this cell and what changed in storage”.

## Stage 11: Websocket Event Flow

`publishWorkbookRuntimeUpdatedEvent` sends `workbook.runtime.updated` to `events-bus`.

`events-bus` normalizes:

- revisions
- sequence
- changed cell ids
- pending cell ids
- mutation path
- per-cell patches

It logs `scope: workbook-ws-outbound`.

That log answers “what was sent to the frontend”.

Frontend `sheet-events-runtime.js` receives the event:

1. Verifies document/sheet relevance.
2. Compares runtime revisions.
3. Extracts `cellPatchBySheet`.
4. Applies server cell patches through storage.
5. Merges render targets from `changedCellIds`, patch keys, source cell ids, and visible sheet.
6. May schedule refresh/recompute when patch is incomplete, stale, older, or part of a lifecycle event.

Frontend `compute-runtime.js` applies similar patch logic for direct RPC compute responses.

`workbook-sync-controller` and `workbook-sync-reducer` track document/runtime revision state and help avoid applying older revisions over newer local state.

If a cell looks wrong in UI, compare:

1. `runtime-cell-change`: did backend persist the wrong value?
2. `workbook-ws-outbound`: did backend send the wrong patch?
3. frontend patch logs/state: did client apply or refresh incorrectly?

## Stage 12: Content Generation

Generated content formulas and AI attachment formulas share the runtime pattern but use artifact-specific payloads.

Examples:

- `IMAGE`
- `VIDEO`
- `AUDIO`
- `WEBSITE`
- `CREATE_CONTENT`
- attachment-producing AI/person/formula flows

Common lifecycle:

1. Formula builds prompt and media/context dependencies.
2. Runtime writes pending attachment source with artifact status.
3. Durable job generates or fetches artifact.
4. Artifact content is externalized.
5. Runtime source cell is patched to resolved attachment source or failed attachment source.
6. Downstream cells depending on attachment/source cell recompute.

Attachment dependencies in signatures include source and computed versions of the referenced cell. Pending attachment sources are not reusable resolved values.

## Stage 13: Channels, Events, And Scheduled Formulas

Channel formulas depend on channel labels and latest event payload ids.

`getActiveChannelPayloadMapForWorkbookTargets` loads active payloads for targeted cells. `buildChannelPayloadSignature` caches the current channel event ids. Dependency signatures include `channelLabels[{ label, eventId }]`.

`lastProcessedChannelEventIds` prevents reprocessing the same channel event.

Virtual/action/channel/shortlink formulas can enqueue or resolve additional runtime invocations. Their pending runtime meta participates in normal computed value/state/signature writes.

Scheduled formulas such as `RUN_AT` and `RUN_ON` use job/runtime scheduling helpers and should be treated as async runtime producers: the schedule trigger is not the final formula value; the final runtime mutation must still pass through the same source/version/dependency gates.

## Caches And Dedupe Layers

There are multiple independent caches. They are useful but make repeated-run bugs harder to reason about.

`dependencySignatureCache`

Local to one `computeSheetSnapshot`. Keyed by channel payload signature plus serialized dependencies. Prevents rebuilding identical signatures within one compute call. Unsafe only if dependency versions mutate in storage after a cached signature is created.

`actionFormulaInvocationCache`

Local to one compute call. Keyed by sheet/cell/invocation payload. Prevents duplicate action invocation work in the same snapshot.

`rebuiltWorkbookCache`

Local weak map in compute. Avoids rebuilding dependency graph repeatedly for the same workbook object.

`AIService.cache`

Per AIService instance cache for prompt result cache keys.

`SHARED_AI_PENDING`

Module-level in-process pending promise cache. Shares concurrent AI requests by cache key.

`SHARED_AI_RESULT_CACHE`

Module-level in-process result cache. Allows parallel server compute instances to observe a resolved AI result. Invalid result values are filtered by `isInvalidAIResultCacheValue`.

Workbook `caches`

Persisted workbook cache entries used by AI list/table/ask and generated content. These can be externalized and must not persist invalid placeholder/control values.

Job dedupe cache

`Jobs` collection dedupes active/completed jobs by exact `type + dedupeKey`. `ai.request_chat` adds same-cell and retry/waiting-dependency lookup logic around the generic job dedupe.

Payload stores

Cell payload store, job payload store, and artifact store dedupe large data and keep runtimeWorkbook compact. They are not semantic compute caches; they only store bytes/large values.

Frontend runtime state

Client storage and render model cache applied patches. It should be considered a rendering cache, not compute authority.

## Current Risk Areas

Multiple state owners.

Runtime state can be changed by edit save, compute, async result apply, downstream recompute, self-heal/reconcile, frontend refresh responses, and job overlays. Bugs often happen when two owners write the same cell using different snapshots.

Duplicate cell runtime fields.

Top-level and nested `runtime` fields both carry value/state/version/signature. Any code that reads one and writes the other can create phantom diffs or stale display.

Transient version signatures.

Dependency signatures include dependency `computedVersion` and `dependencyVersion`. If those versions are from an in-memory compute snapshot that is later partially preserved from persisted state, signatures can reference versions that never committed.

AI direct apply vs downstream recompute.

The source AI result may be correct while downstream cells still reuse old values if target closure misses them or stable signature normalization is wrong.

Skipped job result reuse.

`waiting_dependencies`, `skip_superseded`, cancelled, anomaly, and failed placeholder results must never become reusable AI result cache values.

Same-cell completed reuse.

Completed same-cell reuse is valuable but dangerous unless source version, dependency signature, provider/model, prompt, result kind, and queue identity are identical enough. This is a primary suspect for “same parameters” or “old values” issues.

Frontend refresh scheduling.

Websocket patches and compute RPC results can race. Older runtime revisions should not overwrite newer patches, but incomplete patches can trigger refreshes that look like flicker or repeated stale transitions.

Generated spill cells.

List/table source cells own generated cells via `generatedBy`. When source dependencies change and source becomes pending/waiting, generated cells must be cleared or marked stale. Otherwise downstream formulas can read old spill values while the source AI cell is still computing.

## Debugging Checklist For Repeated AI Calls

For one problematic cell, collect:

- source text and `sourceVersion`
- runtime `state`, `computedVersion`, `dependencyVersion`
- current `dependencySignature`
- expected dependency signature from fresh compute
- `queueMeta`
- `queueIdentity`
- `dedupeKey`
- provider/model
- prepared cache key/kind
- job status/history
- `runtime-cell-change` records for source and dependents
- `workbook-ws-outbound` records for source and dependents
- frontend event application records if available

Then answer in order:

1. Did source or dependencies actually change?
2. Did dependency signature change? Which entry changed?
3. Did target selection include the source and all dependents?
4. Did `canReuseComputedCell` reject reuse? Why?
5. Did AI enqueue create a new dedupe key? What field changed?
6. Did a skipped/control job get reused?
7. Did direct AI result apply commit?
8. Did downstream recompute commit dependent cells?
9. Did websocket send the committed patch?
10. Did frontend apply an older patch or schedule another refresh?

## Invariants To Enforce In Future Fixes

- Server runtime compute is the authority for formula/AI state.
- Frontend only sends user intent and applies server patches.
- Source edits increment `sourceVersion`; runtime compute never increments source version.
- Computed value/state changes increment `computedVersion`.
- Dependency signature changes increment `dependencyVersion`.
- Dependency signatures must reference committed dependency versions or commit atomically with those versions.
- AI provider calls happen once per stable `(sourceVersion, dependencySignature, prompt, provider, model, result kind, force/manual nonce)` tuple.
- Waiting/skipped/cancelled job envelopes are control states, not cacheable provider results.
- AI list/table generated cells are cleared when the source is invalidated to pending/waiting/computing.
- Runtime mutation path must be logged for every persisted runtime cell change.
- Every websocket patch must include enough version/signature state for the client to reject stale updates.
- Downstream recompute after async result must be closure-complete before user-visible dependents are considered resolved.
