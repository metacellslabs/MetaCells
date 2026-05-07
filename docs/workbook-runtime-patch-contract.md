# Workbook Runtime Patch Contract

## Status

Implemented runtime contract notes for workbook cells, async formula completion, and compact payload refs.

This document captures the rules added while fixing cells that stayed in `asking` or visually toggled between a fresh result and stale content after async AI completion.

## Problem Class

The same cell can be represented in several layers:

- document workbook: source, presentation, schedule/channel metadata, and compact authoring state
- runtime workbook: computed values, async states, generated cells, dependency signatures, and compact payload refs
- websocket event patch: a small runtime delta sent after async completion or runtime mutation
- computeGrid response patch: a small runtime delta returned to client refresh/manual compute paths
- UI storage: client-side workbook state used for direct cell rendering

Bugs appear when those layers disagree about:

- whether a patch carries an authoritative `source`
- which cells should be rerendered
- whether `valuePayloadRef` / `displayValuePayloadRef` still point to the current inline value
- whether an explicit target cell should receive a patch even if it did not change during diffing

## Invariants

1. Runtime-only patches must not synthesize `source: ""`.
   - Empty `source` is not equivalent to "same source".
   - The client compares `source` only when the patch explicitly carries a meaningful source.

2. Runtime patches must be guarded by `sourceVersion`.
   - A patch with an older `sourceVersion` than the client cell must be ignored.
   - Long-running jobs should also use runtime cell run tokens before provider calls and before applying results.

3. Websocket render targets are the union of:
   - `event.changedCellIds`
   - visible `event.cellPatchBySheet[visibleSheetId]` keys
   - `event.sourceCellId` for terminal AI events

4. Compute refresh render targets are the union of:
   - `result.changedCellIds`
   - `result.runtimePatchBySheet[activeSheetId]` keys
   - explicit `options.targetCellIds`

5. `sheets.computeGrid` must include explicit `targetCellIds` in `runtimePatchBySheet` when a runtime patch can be built, even if the target cell is not in `changedCellIds`.

6. Text payload refs are valid only while they match the current compact inline value.
   - If a long value is replaced by a short inline result, stale `valuePayloadRef` and `displayValuePayloadRef` must be removed.
   - Patch builders must not send stale refs or stale `displayShort`.
   - Client patch application must clear existing refs when a server patch carries inline values without refs.

7. Attachment-backed cells use attachment/artifact refs as their canonical payload mechanism.
   - Text payload refs must not be emitted for attachment-backed runtime patch/diff records.
   - Hydrating attachment content must not look like a runtime cell change.

## Server Rules

### Event Normalization

`imports/api/sheets/events/events-bus.js` normalizes runtime event patches.

Rules:

- include `source` only when the patch has a non-empty source or belongs to a generated cell
- keep `valuePayloadRef`, `displayValuePayloadRef`, `displayShort`, and `displayTruncated` optional
- never synthesize optional display fields with empty default values

### Runtime Patch Building

`imports/api/sheets/cell-record-helpers.js` builds runtime patch and diff records.

Rules:

- omit text refs when the inline value has diverged from the compact payload short value
- emit `displayShort` from the current inline display value when stale refs are omitted
- ignore text refs for attachment-backed cells
- keep generated cell sources, but hide runtime sources for ordinary non-generated formula cells

### ComputeGrid Responses

`imports/api/sheets/index.js` builds `changedCellIds` and `runtimePatchBySheet`.

Rules:

- `changedCellIds` remains the diff-derived list
- `runtimePatchBySheet` is built from `changedCellIds + targetCellIds`
- explicit target patches are response/render hints and do not imply the cell changed

This lets a targeted refresh recover cells that already resolved on the server but were not rerendered locally.

### Runtime Merge

`imports/api/sheets/runtime-workbook-merge.js` overlays runtime workbook data onto document workbook data.

Rules:

- document-level runtime fields are removed before overlaying runtime cell data
- this includes `value`, `displayValue`, `displayShort`, `displayTruncated`, `valuePayloadRef`, and `displayValuePayloadRef`
- stale document payload refs must not survive over a current runtime inline value

### Payload Compaction

`imports/api/sheets/cell-payload-store.js` externalizes long cell text.

Rules:

- long current values are externalized and replaced by short display text plus payload refs
- short current values remove existing text refs
- an existing ref is reused only when the inline value matches the hydrated payload or its display short form

## Client Rules

### Websocket Runtime Events

`imports/ui/metacell/runtime/sheet-events-runtime.js` applies workbook event patches.

Rules:

- compare patch source only when `source` exists on the patch
- reject patches with stale `sourceVersion`
- apply patch keys to client storage before scheduling fallback refresh
- rerender all merged event render targets, not only `changedCellIds`

### Compute Refresh

`imports/ui/metacell/runtime/compute-runtime.js` applies `sheets.computeGrid` responses.

Rules:

- compare patch source only when `source` exists on the patch
- reject patches with stale `sourceVersion`
- after a successful patch apply, render `changedCellIds + patch keys + hinted targetCellIds`
- when no patch applies, explicit target cells still participate in local render targets

### Client Storage Patch Application

`imports/engine/workbook-storage-adapter.js` applies server cell patches.

Rules:

- if a patch carries inline `value` without `valuePayloadRef`, remove the old `valuePayloadRef`
- if a patch carries inline `displayValue` without `displayValuePayloadRef`, remove the old `displayValuePayloadRef`
- preserve payload refs only when the patch explicitly carries them

## Example Failure Modes

### Cell stays in `asking`

Observed pattern:

- server runtime has `state: "resolved"` and a correct `displayValue`
- UI remains in `asking`
- editing any unrelated cell refreshes the view and reveals the value

Likely causes:

- websocket event had a runtime patch, but client rejected it due to synthetic `source: ""`
- event patch applied to storage, but UI rendered only `changedCellIds` and not the patched cell
- targeted refresh did not receive a patch for the explicit target cell because it was not diff-changed

### Cell jumps between two answers

Observed pattern:

- inline runtime value is current
- stale payload refs still point to an older long value
- one UI path reads inline value, another hydrates payload/display short

Likely causes:

- short result replaced a long result but old `valuePayloadRef` / `displayValuePayloadRef` survived
- runtime merge kept document-level stale refs while overlaying current runtime value
- patch builder emitted stale refs in the same compute cycle

## Regression Coverage

Relevant tests:

- `tests/workbook-event-patch-normalization.test.mjs`
  - runtime-only events do not synthesize empty source
  - generated patches preserve source
  - optional display fields are not synthesized

- `tests/sheet-events-runtime.test.mjs`
  - websocket render targets include visible patch cells
  - AI terminal events render the source cell even without patch keys

- `tests/compute-runtime-target-patch.test.mjs`
  - `computeGrid` returns runtime patches for explicit target cells even when unchanged
  - compute refresh render targets include patch keys and hinted targets

- `tests/cell-payload-store.test.mjs`
  - short inline replacement drops stale text refs
  - client server-patch application clears stale text refs

- `tests/runtime-workbook-merge.test.mjs`
  - runtime merge removes stale document text refs
  - patch builder drops stale refs when inline value changes
  - attachment-backed cells do not emit text refs
  - stale async answers cannot overwrite newer source versions

- `tests/attachment-runtime-patch.test.mjs`
  - attachment hydration does not count as a runtime cell change
  - runtime mutation ignores hydration-only source differences

## Debug Checklist

When a cell is stuck or toggling:

1. Compare document and runtime cell records in the sheet document.
2. Check `source`, `sourceVersion`, `state`, `displayValue`, `displayShort`, and payload refs.
3. Run targeted `sheets.computeGrid` with `targetCellIds: [cellId]`.
4. Confirm `runtimePatchBySheet[activeSheetId][cellId]` is present for explicit target refresh.
5. Confirm the patch does not carry stale payload refs or stale `displayShort`.
6. Check websocket logs for:
   - `source_mismatch`
   - `source_version_older_than_local`
   - `runtime_revision_older_than_known`
   - `patch_already_applied`
7. If server output is correct but UI is stale, verify client render targets include the patched cell.
8. For visible cells that are not in a final state, use the toolbar `Retry`
   action or `retryStuckCells()` runtime method before full-workbook recompute.
   It collects only non-final visible cells and calls targeted compute with
   `forceRefreshAI: false`.

## Related Docs

- `docs/workbook-payload-externalization-plan.md`
- `docs/workbook-compute-performance-findings-2026-04.md`
- `docs/targeted-stuck-cell-retry.md`
- `docs/runtime-queue-formulas-topic.md`
- `docs/runtime-conversation-contract.md`
