# Workbook Runtime State Compaction

## Purpose

This document defines what workbook cell state must remain durable, what is derivable and should stop being persisted, and how `workbook`, `runtimeWorkbook`, and runtime DB history should be compacted.

This is adjacent to payload externalization, but it is a different problem:

- payload externalization removes large bodies from workbook-shaped documents
- runtime state compaction removes duplicated or default runtime metadata from workbook-shaped documents

## Current shape

Today the app persists runtime-like cell data in three forms:

1. document workbook
   - durable user-facing workbook state
   - should primarily hold source, presentation, metadata, schedules, bindings, and dependency graph
2. runtime workbook
   - persisted runtime snapshot used for merge-back into the document workbook on reads
3. merged in-memory workbook
   - produced by merging `runtimeWorkbook` into `workbook`
   - may contain nested `cell.runtime` for runtime-aware getters and render paths

That layering is valid, but the persisted shapes are too dense:

- `workbook` still contains runtime mirrors and old nested `runtime` payloads
- `runtimeWorkbook` stores many cells whose runtime is fully derivable from `workbook`
- cell snapshots keep empty/default fields that add bytes without changing behavior

## State semantics to keep

The cell state enum remains:

- `resolved`
- `pending`
- `stale`
- `error`

`pending` and `stale` must not be collapsed.

They are rendered similarly in some UI paths, but they represent different execution states:

- `pending`: async work is already in flight or waiting for durable completion
- `stale`: the source/dependencies changed and recompute is required

`error` also stays explicit. Empty error strings do not need to be persisted, but the error state itself still matters.

## What is redundant

### 1. Raw-cell runtime entries in `runtimeWorkbook`

For ordinary raw cells, runtime is derivable from source:

- `value = source`
- `displayValue = source`
- `state = resolved` unless attachment materialization is genuinely pending or failed
- `error = ''`

If a raw cell has no generated output, no payload refs, no non-empty error, no channel runtime markers, and no pending attachment work, it should not exist in `runtimeWorkbook`.

Target rule:

- `runtimeWorkbook` is sparse
- it stores only cells whose runtime differs from document state

Examples that should remain in `runtimeWorkbook`:

- formula outputs
- pending/stale/error formula states
- generated spill/output cells with `generatedBy`
- cells with runtime attachment/media output
- cells with text payload refs
- cells with meaningful channel runtime state

### 2. Empty/default runtime fields

The following fields are currently persisted too often even when they do not carry information:

- `error: ""`
- `lastProcessedChannelEventIds: {}`
- `channelFeedMeta: null`
- `displayTruncated: false`
- `displayShort` when it equals `displayValue`
- `dependencySignature: ""`

These should be omitted from persisted snapshots. Read paths already have sensible fallbacks.

### 3. Runtime mirrors inside document `workbook`

The document workbook should not persist runtime truth. The following are runtime fields and should not be stored in durable workbook cells except where a compact compatibility shim is still temporarily required:

- `value`
- `displayValue`
- `state`
- `error`
- `computedVersion`
- `dependencyVersion`
- `dependencySignature`
- `lastProcessedChannelEventIds`
- `channelFeedMeta`
- nested `runtime`

The durable workbook should keep:

- `source`
- `sourceType` if still needed for compatibility
- `meta`
- `presentation`
- `schedule`
- `channelBinding`
- source/version fields needed for stale-result rejection and merge safety

### 4. Duplicated presentation fields

Cells currently duplicate presentation in two places:

- `presentation`
- top-level style fields such as `format`, `align`, `wrapText`, `bold`, `italic`, `decimalPlaces`, `backgroundColor`, `fontFamily`, `fontSize`, `borders`

Persisted form should use one representation only. Prefer `presentation`.

Target rule:

- omit default presentation entirely
- when presentation is non-default, store it only under `presentation`

### 5. Preview cache fields persisted as source-of-truth

`displayShort` and `displayTruncated` are preview/cache fields, not runtime truth.

Target rule:

- persist them only when a long display payload was externalized
- otherwise derive them from hydrated `displayValue`

## Runtime DB bloat outside workbook documents

The largest runtime DB growth now comes from historical payloads and logs, not workbook JSON.

Observed local snapshot on 2026-04-20:

- `job_payload_entries`: about 326 MB
- `virtual_formula_payload_entries`: about 314 MB
- `jobs`: about 50 MB
- `job_logs`: about 10 MB
- `dead_letter_jobs`: about 4.3 MB

This is not workbook-state correctness data. It is execution history.

Target rule:

- active jobs/runs keep the payloads they need
- terminal jobs/runs keep compact summaries
- large historical payloads/logs are pruned by retention policy

## Target storage contract

### Document workbook

Persist only durable workbook state:

- tabs / sheet structure
- source cells
- meta
- non-default presentation
- schedules
- channel bindings
- source-version data required for merge safety
- dependency graph and cache/global refs

Do not persist nested `cell.runtime`.

### Runtime workbook

Persist only sparse runtime deltas:

- runtime-only cell values
- formula state when not derivable from source
- generated outputs
- payload refs
- meaningful non-empty error text
- meaningful channel runtime state
- dependency freshness data needed for runtime reuse

Do not persist default or empty runtime fields.

### Merged workbook

The merged workbook may still materialize nested `cell.runtime` in memory for convenience, but that is a read-time shape, not a persisted shape.

## Local observations that motivated this plan

Observed local state DB sample:

- about 745 runtime-workbook cells
- about 734 runtime cells with empty `error`
- about 745 runtime cells with empty `lastProcessedChannelEventIds`
- about 717 runtime cells where `displayShort === displayValue`
- about 665 runtime cells where `displayTruncated === false`
- about 338 persisted document-workbook cells still containing nested `runtime`
- about 338 persisted cells with fully default `presentation` plus duplicated top-level style fields

Observed local raw runtime cells:

- about 408 raw cells existed in `runtimeWorkbook`
- about 313 of them looked fully derivable from document state and should not need a runtime snapshot at all

These numbers are not a product contract. They are a practical sign that the persisted shapes are still too dense.

## Non-goals

This plan does not change:

- the user-facing meaning of the cell states
- runtime merge semantics for active/generated cells
- payload externalization rules for large text, attachments, or cache entries

## Related documents

- [workbook-payload-externalization-plan.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/workbook-payload-externalization-plan.md)
- [workbook-runtime-patch-contract.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/workbook-runtime-patch-contract.md)
- [sqlite-database-guidelines.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/sqlite-database-guidelines.md)
- [workbook-runtime-state-compaction-implementation-plan.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/workbook-runtime-state-compaction-implementation-plan.md)
