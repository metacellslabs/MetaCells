# Workbook Runtime State Compaction Implementation Plan

## Goal

Make persisted workbook runtime state sparse and intentional:

- `workbook` keeps durable workbook state only
- `runtimeWorkbook` keeps sparse runtime deltas only
- runtime DB history keeps compact summaries with retention for heavy terminal payloads

## Non-goals

- no collapse of `pending` and `stale`
- no rewrite of the workbook runtime merge contract in one step
- no removal of version/signature fields for formula cells that still rely on stale-result protection

## Phase 1: Stop writing default runtime noise

### Changes

1. Tighten `buildRuntimeCellSnapshotFromRecord(...)`
   - omit empty/default fields:
     - empty `error`
     - empty `lastProcessedChannelEventIds`
     - null `channelFeedMeta`
     - `displayTruncated: false`
     - `displayShort` when equal to `displayValue`
     - empty `dependencySignature`
2. Tighten `hasRuntimeCellFields(...)`
   - do not treat default/empty runtime fields as enough reason to create a runtime snapshot
3. Keep runtime snapshots sparse for raw cells
   - if raw runtime is identical to source-derived state, emit no runtime entry

### Primary files

- `imports/api/sheets/cell-record-helpers.js`
- `imports/api/sheets/index.js`

### Validation

- unit tests for runtime snapshot omission rules
- regression tests for merge behavior on:
  - formula resolved
  - formula pending/stale/error
  - generated runtime output cells
  - payload-ref cells

## Phase 2: Stop persisting runtime mirrors in document workbook

### Changes

1. Tighten `normalizeDocumentPersistCellRecord(...)`
   - remove persisted nested `runtime`
   - stop persisting top-level runtime mirrors unless they are still required by a compatibility path
2. Normalize document workbook cells toward:
   - `source`
   - `meta`
   - non-default `presentation`
   - `schedule`
   - `channelBinding`
   - source/version fields needed for merge safety
3. Remove duplicated top-level style fields when `presentation` exists
4. Omit default `presentation`

### Primary files

- `imports/api/sheets/cell-record-helpers.js`
- `imports/engine/workbook-storage-adapter.js`
- any read path that still expects top-level runtime mirrors to exist inside document `workbook`

### Validation

- save/load roundtrip tests
- sheet open + compute tests
- merge tests where `runtimeWorkbook` overrides document workbook at read time

## Phase 3: Data migration for existing sheets

### Changes

Add a migration script that rewrites existing `sheets` documents:

1. strip nested `workbook.sheets.*.cells.*.runtime`
2. remove top-level runtime mirrors from document workbook when derivable
3. drop default presentation and duplicated top-level style fields
4. rebuild `runtimeWorkbook` as sparse deltas

### Safety rules

- migrate only after the read/write code from Phases 1-2 is in place
- keep source/version data needed for runtime/source alignment
- take before/after byte metrics
- support dry-run reporting

### Primary files

- new migration script under `scripts/`
- `imports/api/sheets/index.js` helpers if shared compaction logic is extracted

### Validation

- dry-run report on real DB
- migration test fixtures with:
  - old workbook containing nested runtime
  - generated runtime cells
  - raw cells with fully derivable runtime
  - cells with payload refs and long display text

## Phase 4: Runtime retention and garbage collection

### Changes

1. Add retention policy for terminal runtime history:
   - `jobs`
   - `job_logs`
   - `dead_letter_jobs`
   - `job_payload_entries`
   - completed terminal virtual-formula payload history
2. Keep active `running` / `waiting` runtime records intact
3. Keep compact audit summaries inline after payload pruning
4. Add orphan cleanup for payload entry collections

### Primary files

- `imports/api/jobs/payload-store.js`
- `imports/api/virtual-formulas/payload-store.js`
- runtime DB maintenance scripts

### Validation

- GC leaves active jobs/runs readable
- terminal job/run history still exposes compact status summaries
- orphan payload refs are removed only after owners are terminal or gone

## Phase 5: Observability and guard rails

### Changes

1. Add a workbook/runtime size audit script:
   - count cells in `workbook`
   - count cells in `runtimeWorkbook`
   - count sparse vs derivable runtime cells
   - count default/empty persisted fields
2. Add assertions/tests so new code does not reintroduce dense runtime snapshots
3. Optionally add CI checks for:
   - no nested persisted `cell.runtime` in document workbook
   - no duplicated top-level style fields when `presentation` exists

## Rollout order

1. Phase 1 code changes
2. Phase 1 tests
3. Phase 2 code changes
4. Phase 2 tests
5. Phase 3 migration dry run
6. Phase 3 migration execution
7. Phase 4 retention/GC rollout
8. Phase 5 guard rails

## Expected outcome

After rollout:

- workbook documents get smaller and cleaner
- runtime workbook snapshots become sparse
- merge/read paths keep the same user-visible runtime behavior
- runtime DB growth shifts away from default metadata and toward intentional retained history only

## Related document

- [workbook-runtime-state-compaction.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/workbook-runtime-state-compaction.md)
