# 2026-06-29 Empty AI Mode Cell Reverts

## Summary
`Cmd/Ctrl+2` could appear to set an empty workbook cell to AI value mode, then later revert to plain text after commit/save/render. Empty cells with AI result metadata were being pruned as default empty cells.

## Trigger
User reported that converting cells to AI value mode with `Cmd+2` showed the mode change briefly, but after some time the cell became normal text again.

## Impact
Workbook users could not reliably prepare an empty cell as an AI value prompt target before typing or saving. The issue affected metadata-only cells where the source text was empty and the only meaningful state was `meta.ai.resultMode`.

## Root Cause
`WorkbookStorageAdapter.setCellSource(...)` deleted a cell when source, generated output, schedule, channel binding, and presentation were empty/default. The deletion guard did not check `next.meta`, so an empty source cell with `meta.ai.resultMode = "value"` was treated as disposable. `applyAIResultMode(...)` correctly passed the AI metadata into `commitRawCellEdit(...)`, but the commit path normalized the empty source and then pruned the cell.

## Fix
`imports/engine/workbook-storage-adapter.js` now includes `!next.meta` in the empty-cell deletion guard. Empty cells with AI value/list/table metadata remain persisted and are included in client workbook patches.

## Verification
- `node --check imports/engine/workbook-storage-adapter.js`
- `node --check imports/api/sheets/workbook-codec.js`
- `node --test --test-name-pattern "WorkbookStorageAdapter preserves AI result mode on empty source cells|WorkbookStorageAdapter clears generated AI spill cells when source mode changes to value" tests/runtime-workbook-merge.test.mjs`
- `node --test --test-name-pattern "client workbook patch roundtrip preserves AI mode on empty source cells|client workbook patch roundtrip preserves document edits and deletions" tests/workbook-client-patch.test.mjs`
- A direct `createSheetDocStorage` script confirmed empty `A1` with AI value metadata remains in the pending client patch.

Local browser verification was not run because Docker was not running, so dev Postgres/NATS could not be started: Docker daemon unavailable at `unix:///Users/zentelechia/.docker/run/docker.sock`.

## Follow-Ups
None.

## Search Terms
Cmd+2, Ctrl+2, AI value mode, empty source cell, meta.ai.resultMode, WorkbookStorageAdapter.setCellSource, clientWorkbookPatch, plain text revert
