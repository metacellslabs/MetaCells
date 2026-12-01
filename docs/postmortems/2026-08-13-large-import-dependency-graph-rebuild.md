# 2026-08-13 Large Import Dependency Graph And DOM Rebuild

## Summary

Opening a 16,801-cell imported workbook kept the local web process near 100% CPU and initially produced about 158,000 DOM nodes. The server hot paths were made linear and the grid now materializes only the row/column viewport while preserving workbook data and formula discovery outside the DOM.

## Trigger

Open a large imported Excel workbook whose active sheet has 500 persisted grid rows, then allow the client to read and compute the workbook and scroll through the sheet.

## Impact

- Cold workbook reads took about 47–48 seconds.
- No-op save merge took about 21.6 seconds.
- The browser mounted 13,000 cell inputs and about 158,000 DOM nodes.
- Repeated scrolling could retain previously visited row ranges and grow the DOM.

## Root Cause

Three independent quadratic or unbounded paths compounded:

1. `rebuildWorkbookDependencyGraph(...)` cleared every non-formula cell separately, and each clear rebuilt the reverse graph by scanning the workbook.
2. `setWorkbookCellRecord(...)` cloned the full sheet cell map on every inserted cell.
3. The initial grid created all 500 × 26 data cells before row virtualization. Early viewport attempts still accumulated rows because the activation threshold depended on the already-mounted input count, detached DOM rows were retained, and render/layout helpers could materialize rows after the first cleanup sweep.

## Fix

- Dependency repair now replaces `graph.byCell` in one batch and rebuilds reverse indexes once. Clearing a cell with no graph entry is a constant-time no-op.
- Cell snapshot mutation reuses the workbook-owned sheet cell map instead of cloning it for every cell.
- Grid construction and capacity expansion create full DOM only for the initial row window; other logical rows are one-cell `colspan` placeholders.
- Viewport rendering applies on both row and column axes, destroys offscreen row DOM, uses a stable snapshot while replacing rows, and performs a final cleanup sweep after computed rendering/layout.
- Formula counts and uncomputed-cell monitoring read logical workbook storage, so formulas in unmounted rows remain discoverable.

## Verification

- Same workbook `sheets.one`: about 47–48 seconds before, 3.5–3.9 seconds after.
- Same no-op merge: about 21.6 seconds before, about 185 ms after.
- Browser at row 1: 31 mounted rows, 806 inputs, 469 placeholders, about 11,336 elements.
- Browser near rows 338–381: 45 mounted rows, 1,170 inputs, 455 placeholders, about 12,077 elements.
- Returning to row 1 restored 31 mounted rows and 806 inputs; visited ranges were released.
- Passed focused dependency, snapshot, grid, viewport, and unmounted-formula tests; `npm run check`; `npm run build:frontend`; and all 18 reference runtime-formula regressions.
- PostgreSQL-dependent tests that target port 5433 could not run because that test database was unavailable; their non-database tests passed.

## Follow-Ups

- The workbook read response is still about 11.9 MB and compute refresh about 5.4 MB; payload normalization and projection paging remain separate optimization work.
- Add CI browser performance budgets for mounted row count, DOM nodes, cold read, and no-op save on a fixed large-workbook fixture.

## Search Terms

Excel import, large workbook, dependency graph, viewport, virtual DOM, rebuildWorkbookDependencyGraph, setWorkbookCellRecord, grid-row-placeholder, sheets.one, 158000 DOM nodes

## Secret Hygiene

Only aggregate counts and timings are recorded. Workbook contents, identifiers, credentials, database URLs, and raw logs are excluded.
