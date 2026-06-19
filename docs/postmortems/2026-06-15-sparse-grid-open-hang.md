# Sparse Workbook Open Hang From Far Cell

Date: 2026-06-15

## Summary

Opening workbook `afa8dbfcd42dac811bfcc0c1` on the local app appeared to hang even though backend sheet RPCs completed quickly. The client expanded the mounted spreadsheet grid to include a sparse far cell at `ZZ99`, creating roughly 775k DOM nodes before the user could interact with the sheet.

## Impact

- The affected workbook took about 15 seconds to become usable in an authenticated browser session.
- The backend was healthy; the delay was client-side rendering work caused by oversized initial grid capacity.

## Root Cause

`getStorageGridBounds` treated every stored cell id as part of the initial sheet dimensions. A single sparse cell such as `ZZ99` therefore expanded the initial rendered grid to column `ZZ` and row `99`.

Sparse far cells are valid workbook data, but they should not force all intermediate columns to mount on initial open. Explicit sheet `rows.count` and `cols.count` are the correct persisted dimensions for initial capacity. Explicit navigation/focus can still expand the grid on demand.

## Fix

- Updated `getStorageGridBounds` to respect current/default grid size plus explicit `rows.count` and `cols.count`, while ignoring sparse far cell ids for initial capacity.
- Left `ensureGridCapacityForCellIds` unchanged so direct operations that target a far cell can still expand the grid intentionally.
- Added a regression test covering a workbook snapshot with only sparse `ZZ99` and no explicit large sheet size.

## Verification

- `node --test tests/grid-manager-runtime.test.mjs`
- `npm run build:frontend`
- Authenticated browser load of `http://localhost:3401/metacell/afa8dbfcd42dac811bfcc0c1` after restart:
  - wall time about 1.7 seconds
  - DOM nodes reduced from about 775k to about 32k
  - runtime grid stayed at 100 rows by 26 columns
  - stored `ZZ99` record remained present

## Follow-Up

Consider adding a broader performance guard for initial workbook mount when storage contains very sparse far cells or explicit sheet dimensions above the current virtualization comfort range.
