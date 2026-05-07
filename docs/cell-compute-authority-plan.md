# Cell Compute Authority Plan

## Problem

Cell compute state is currently decided by too many layers. The client can mark cells
`pending` or `stale`, client dependency scans can choose downstream targets, server
compute can narrow target maps, async settle loops can re-evaluate a different set of
cells, and the uncomputed monitor can later trigger repair recomputes from UI state.

The result is that `pending` and `stale` are not a single compute-machine truth. They
are sometimes authoritative runtime state, sometimes optimistic UI, sometimes a retry
hint, and sometimes a derived symptom. These meanings drift and chains can remain
stuck.

## Goal

Move MetaCells toward a spreadsheet-engine style model: one calculation runtime owns
the graph, invalidation, scheduling, and committed runtime patches. UI and storage do
not independently decide compute truth.

Make the server-side calculation runtime the single authoritative owner of compute
decisions:

- dependency closure
- recompute target selection
- runtime status transitions
- async run supersession
- persisted value/version/signature updates

The client should submit intents and render server patches/events. It may show
transient optimistic UI, but it must not persist authoritative compute state.

## Engine Invariants

- UI never writes durable compute truth. It submits intents and renders patches.
- Storage persists committed source and runtime snapshots; it does not choose
  recompute targets.
- The calculation runtime owns dependency closure, dirty/stale derivation, async run
  currency, and committed status transitions.
- `stale` is a scheduler/derived fact, not a durable user-facing state to preserve.
- Display placeholders such as `...` are presentation only, never compute signals.
- Client dependency scans can help UI/debugging, but cannot decide authoritative
  recompute targets.
- Watchdogs can diagnose and ask the server for action; they cannot repair compute
  state by writing workbook runtime locally.

## Target Model

This is the eventual shape, not the first migration step. Introduce it only after the
authority and shadow diagnostics agree with old behavior.

Split the model into document, calculation index, and committed runtime projection:

```text
Workbook document
  - sheets, cells.source, sourceVersion, formatting, metadata

CalcGraph
  - dependency nodes and edges
  - observed source versions
  - dependency hashes/signatures
  - dirty/blocked/running/resolved derivation
  - async run currency

Workbook runtime projection
  - committed value/display/error/computedSourceVersion for UI and persistence
```

Persist one runtime shape for formula cells:

```js
cell.source
cell.sourceVersion
cell.runtime = {
  status: 'idle' | 'running' | 'blocked' | 'resolved' | 'error',
  computedSourceVersion,
  dependencySignature,
  value,
  displayValue,
  error,
  runId,
  waitingOn
}
```

Derived UI facts:

- `stale`: derived from source/dependency mismatch, not persisted as a durable state.
- `pending`: derived from `runtime.status` or active run status, not inferred from
  display text.
- `...`: rendering only, never compute truth.

## Avoiding New Complexity

Do not replace several weak owners with one opaque monolith. Implement the server
calculation runtime as a pipeline of small plain-data steps:

1. `buildChangedSignals`
2. `buildDependencyClosure`
3. `deriveRuntimeStatus`
4. `buildComputePlan`
5. `executeComputePlan`
6. `buildRuntimePatch`

Each step should accept plain data and return plain data. Side effects should be
limited to execute/commit steps.

Client transient overlays must stay presentation-only:

- keyed by request id and `sheetId:cellId`
- never read by formula engine, dependency graph, monitor, or storage adapter
- cleared by matching server patch/event
- expired by TTL into diagnostics, not workbook mutation

Derived stale logic must be centralized in one helper and introduced in shadow mode
before removing persisted fields. Avoid ad hoc checks like
`computedVersion < sourceVersion` scattered through runtime code.

CalcGraph must not become another parallel source of truth. During migration:

- the active authority mode must be explicit: `workbookGraph`, `calcGraphShadow`,
  or `calcGraphAuthoritative`
- every recompute decision records which mode produced its target closure
- shadow CalcGraph can compare and report mismatches, but cannot mutate workbook
  runtime
- once CalcGraph is authoritative, old `workbook.dependencyGraph` becomes a
  compatibility/cache field only

## Non-Goals

- Do not rewrite the formula engine parser.
- Do not remove async formula/job infrastructure.
- Do not change user-visible formula syntax.
- Do not block local UI feedback; move it into a transient overlay.

## Phase 0: Observe Current Authority Drift

Add diagnostics before changing the data model.

1. Record who set a cell runtime state, why, and with which target set.
2. Log server target-map decisions: changed signals, graph authoritative flag,
   closure size, explicit target count, skipped target count.
3. Add a shadow helper for derived stale/pending and compare it with persisted
   `state`, without changing behavior.
4. Add mismatch counters for client scan vs server graph closure.

Acceptance:

- For a stuck cell, diagnostics show the last state writer and recompute target set.
- Shadow derived status mismatches are visible in tests/debug logs.
- No persisted workbook shape changes yet.

Primary files:

- `imports/api/sheets/server/compute.js`
- `imports/ui/metacell/runtime/command-recompute-facade.js`
- `imports/ui/metacell/runtime/compute-runtime.js`
- `imports/api/sheets/cell-record-helpers.js`

## Phase 1: Fix The Current Stuck-Chain Root

Patch server settle behavior first.

1. Make `computeSheetSnapshot` evaluate with an explicit target map parameter.
2. After `aiService.waitForPendingRequests()`, re-evaluate full downstream closure
   for completed async sources.
3. Re-evaluate with no target map only when dependency closure is not authoritative
   or diagnostics show an incomplete closure.
4. Add regression tests for chained AI/async formulas where the first async cell
   completes after the initial targeted recompute.
5. Log closure size and settle-loop runtime so correctness fixes do not hide large
   performance regressions.

Acceptance:

- A chain like `A1 async -> B1 -> C1` cannot leave `B1` or `C1` in `stale/pending`
  after `A1` resolves.
- The fix does not rely on the client uncomputed monitor.
- Full-workbook fallback is observable and rare.

Primary files:

- `imports/api/sheets/server/compute.js`
- `tests/runtime-workbook-merge.test.mjs`
- `tests/compute-runtime-target-patch.test.mjs`
- add a focused server compute chain test if needed.

## Phase 2: Separate Runtime Truth From Optimistic UI

Stop writing client-side optimistic `pending/stale` into workbook runtime storage.

1. Introduce a client-only transient compute overlay keyed by `sheetId:cellId`.
2. Replace `markClientRecomputeTargetsPending` storage mutation with overlay writes.
3. Clear overlays when matching server patches/events arrive or when the request
   times out.
4. Keep existing rendering behavior by teaching render model to prefer overlay only
   for presentation.
5. Explicitly block overlay reads from recompute planning, monitor state checks,
   dependency graph logic, and storage serialization.

Acceptance:

- A failed/deferred recompute request cannot leave persisted cells in optimistic
  `pending/stale`.
- Reloading the workbook does not preserve client-only optimistic state.
- Server patches always clear matching overlays.

Primary files:

- `imports/ui/metacell/runtime/app-methods-local-compute.js`
- `imports/ui/metacell/runtime/recompute-from-edit-facade.js`
- `imports/ui/metacell/runtime/cell-render-model.js`
- `imports/ui/metacell/runtime/compute-render-runtime.js`

## Phase 3: Make Server Dependency Closure Authoritative

Remove production dependence on client dependency fallback scans.

1. Treat persisted server dependency graph/signatures as the recompute source of
   truth.
2. If the graph is not authoritative, ask the server to rebuild/repair before
   choosing recompute targets.
3. Restrict `scanDependentSourceKeys` to UI hints, debug, and repair tooling.
4. Add diagnostics when client scan and server graph disagree.
5. Keep client scans enabled for dependency highlight and debugging only.

Acceptance:

- Raw edits use server-derived target cells for authoritative recompute.
- Client scan mismatches are observable but do not decide persisted runtime state.
- Client recompute requests send changed intents, not final downstream target truth.

Primary files:

- `imports/ui/metacell/runtime/app-methods-dependency-graph.js`
- `imports/ui/metacell/runtime/command-recompute-facade.js`
- `imports/api/sheets/server/compute.js`
- `imports/api/sheets/index.js`

## Phase 4: Introduce CalcGraph As A Separate Runtime Index

Create a server-side calculation graph/index outside the workbook document.

Initial logical shape:

```js
{
  documentId,
  documentRevision,
  graphRevision,
  nodes: {
    "sheet-1:A1": {
      sourceVersion,
      formulaHash,
      dependencyHash,
      runtimeStatus,
      computedSourceVersion,
      activeRunId
    }
  },
  edges: [
    { from: "sheet-1:B2", to: "sheet-1:C1", type: "cell", role: "arg:0" },
    { from: "channel:instagram", to: "sheet-1:C1", type: "channel" }
  ]
}
```

Implementation steps:

1. Add a `CalcGraphAdapter` interface with in-memory implementation first.
2. Build CalcGraph from the current workbook dependency data and formula
   dependency collection.
3. Run CalcGraph in shadow mode and compare closures against existing
   `workbook.dependencyGraph` and client scans.
4. Add incremental update for a changed formula source: parse/evaluate
   dependencies for that source cell, replace its outgoing edges, update reverse
   edges.
5. Add graph revision checks against workbook/document revision.
6. Persist a compact graph snapshot or edge tables after shadow mode is stable.

Acceptance:

- CalcGraph can answer downstream closure without scanning workbook cells.
- CalcGraph closure mismatches are logged with changed source, old closure, and new
  closure.
- Graph stale/missing state has an explicit fallback: rebuild affected source deps
  or use server repair path.
- No UI code reads CalcGraph directly for authoritative compute decisions.

Primary files:

- new `imports/api/sheets/calc-graph/*`
- `imports/api/sheets/server/compute.js`
- `imports/api/sheets/index.js`
- `imports/api/sheets/workbook-codec.js`

## Phase 5: Move Recompute Execution Onto CalcGraph

Use CalcGraph as the normal compute scheduler input.

1. On source edit, commit workbook source and sourceVersion first.
2. Update or rebuild the changed node dependencies in CalcGraph.
3. Ask CalcGraph for downstream dirty closure.
4. Compute only the closure unless policy requires broader repair.
5. Commit runtime patch back to workbook runtime projection.
6. Publish patch/event to clients.

Normal path:

```text
cell source changed
-> workbook source commit
-> CalcGraph node/edge update
-> downstream closure
-> compute closure
-> runtime patch
-> UI render
```

Acceptance:

- Raw edits and async completions no longer depend on client target sets.
- Full workbook recompute is repair fallback, not normal path.
- Changed source, closure, compute result, and patch share one trace id.

Primary files:

- `imports/api/sheets/calc-graph/*`
- `imports/api/sheets/server/compute.js`
- `imports/api/jobs/runtime/*`
- `imports/api/ai/index.js`

## Phase 6: Add Operation Graph For Effectful Nested Formulas

After cell-level CalcGraph is authoritative, add optional operation-level planning
for nested effectful formulas such as:

```js
=INSTAGRAM_POST(IMAGE(@B2), askAI(@A1))
```

Cell-level CalcGraph still owns invalidation. Operation graph owns resumability and
partial reuse inside one formula cell.

Implementation steps:

1. Introduce stable operation ids derived from formula source path, function name,
   argument index, and sourceVersion.
2. Record effectful operations during formula evaluation in shadow mode:
   `image`, `askAI`, `channelAction`, `confirm`, `interact`, `virtualFormula`.
3. Store operation dependencies and operation results in runtime run records, not in
   workbook document fields.
4. Reuse resolved operation results when unchanged upstream inputs match.
5. Resume blocked formula runs from completed operation ids instead of re-running
   the whole formula blindly.

Acceptance:

- Changing `A1` in `INSTAGRAM_POST(IMAGE(@B2), askAI(@A1))` can invalidate the
  `askAI` and post operations without regenerating the image when `B2` is unchanged.
- Operation state does not affect workbook source serialization.
- Cell-level fallback still works if operation graph data is missing.

Primary files:

- new `imports/api/sheets/calc-graph/operation-graph.js`
- `imports/engine/formula-engine.js`
- `imports/engine/formulas/IMAGE.js`
- `imports/api/channels/extensions/*/formulas.js`
- `imports/api/actions/formula-runtime.js`

## Phase 7: Collapse Recompute Entrypoints

Keep multiple reasons, but one algorithm.

1. Route `raw-edit`, `edit-commit`, `startup`, `monitor`, `manual-update`,
   `channel-event`, and `remote-sync` through one server recompute request shape.
2. Make `reason` a policy input, not a separate compute path. Use an explicit policy
   object instead of hidden branching on reason strings:

```js
{
  reason,
  mutationKind,
  allowAsyncStart,
  forceRefreshAI,
  waitForAsync,
  expectedRevisionPolicy,
  targetPolicy
}
```

3. Retire the normal-path split between `computeAll` and
   `refreshVisibleSheetFromServer`.

Acceptance:

- Each recompute request emits the same kind of server patch/event.
- Tests can assert recompute behavior without caring which client entrypoint fired.

Primary files:

- `imports/ui/metacell/runtime/command-recompute-facade.js`
- `imports/ui/metacell/runtime/compute-runtime.js`
- `imports/ui/metacell/runtime/sheet-events-runtime.js`
- `imports/api/sheets/index.js`

## Phase 8: Simplify Persisted State

Remove or demote redundant state fields after the authority model is stable.

Candidates:

1. Durable `state: 'stale'`: replace with derived stale.
2. Top-level runtime fields duplicated inside `cell.runtime`.
3. `dependencyVersion`, if `dependencySignature` and `computedSourceVersion`
   cover the same meaning.
4. Display-text compute signals such as `displayValue === '...'`.
5. Generic `pending` booleans across cells, attachments, and invocations; replace
   with typed statuses.

Acceptance:

- There is one persisted location for runtime truth.
- Stuck-cell detection never depends on DOM text or display placeholders.
- Migration handles old workbooks with top-level runtime fields and stale states.
- Old fields are removed only after a read-old/write-new compatibility window.

Primary files:

- `imports/api/sheets/workbook-codec.js`
- `imports/api/sheets/runtime-workbook-merge.js`
- `imports/api/sheets/cell-record-helpers.js`
- `imports/ui/metacell/runtime/workbook-storage-adapter.js`

## Rollout Order

1. Add observability and shadow derived-status checks.
2. Fix server settle-loop closure.
3. Move client optimistic state to presentation-only overlay.
4. Make server graph authoritative for recompute targets.
5. Introduce CalcGraph as a shadow server-side runtime index.
6. Move normal recompute execution onto CalcGraph.
7. Add operation graph for nested effectful formulas.
8. Collapse recompute entrypoints behind an explicit policy object.
9. Migrate persisted runtime shape with read-old/write-new compatibility.
10. Remove old fields and fallback code after compatibility window.

## Guardrails

- Every phase needs a focused regression test for chained formulas.
- Every phase must preserve old workbook loading.
- Do not introduce a large `ComputePlanner` object that owns unrelated concerns.
- Do not remove fallback scans before server repair/rebuild is reliable.
- Do not remove top-level runtime fields until codec migration is covered.
- Do not make monitor responsible for correctness; keep it as watchdog only.
- Do not let overlays influence recompute decisions.
- Do not add a new status enum value without a documented transition and consumer.
- Do not let workbook document, workbook runtime projection, and CalcGraph each
  independently encode dirty/stale truth.
- Do not make operation graph required for correctness until cell-level CalcGraph
  fallback is proven.

## Performance Guardrails

- CalcGraph downstream lookup must be indexed; no normal-path full workbook scans.
- Full workbook recompute requires an explicit repair reason and metric.
- Track `closureCellCount`, `graphLookupMs`, `graphUpdateMs`,
  `graphFallbackScanCount`, `patchCellCount`, and `patchBytes`.
- Batch large closures and large runtime patches.
- Keep graph snapshots compact; large cell values and display text stay outside
  CalcGraph.
- Add a large dependency-graph benchmark before switching CalcGraph to
  authoritative mode.
