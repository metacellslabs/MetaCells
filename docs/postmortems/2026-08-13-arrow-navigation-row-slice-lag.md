# 2026-08-13 Arrow Navigation Row-Slice Lag

## Summary

After viewport reconciliation was deferred for faster arrow navigation, moving down beyond the initially rendered rows showed only the active-column value. Visible neighboring cells remained blank until key repeat stopped. A long navigation burst also accumulated mounted rows until the deferred sweep ran.

## Timeline

- Detection: sustained Arrow Down navigation exposed blank neighboring cells on newly materialized rows.
- Investigation: the navigation fast path rendered only `nextInput`, while row-slice rendering and row reclamation both waited for the debounced viewport pass.
- Fix: add a storage-backed row preview for visible columns, trim distant mounted rows incrementally, and stabilize the active row with full rendering after the burst.
- Verification: exercised 60 continuous downward moves in the 500-row local workbook and inspected the active row before and after reconciliation.

## Root Cause

The first keyboard optimization made active-cell focus synchronous but treated all neighboring cell rendering as heavy work. Newly materialized rows therefore had content only in the focused column until the 120 ms reconciliation debounce expired. The same debounce delayed destructive row cleanup, so mounted DOM grew for the whole key-repeat burst. Wrapped-row layout during the settling pass could also rematerialize the active row after its initial render unless active-cell identity and final row stabilization were explicit.

## Fix

- Vertical navigation synchronously previews only the actually visible columns in the target row, reading literal or computed display values directly from workbook storage.
- Full formatting, statuses, attachments, event rebinding, wrapped heights, and overflow layout remain in the debounced reconciliation pass.
- Navigation records the authoritative active input and keeps the cursor on that cell after settling layout changes.
- Newly mounted rows are tracked and the farthest rows are destroyed as soon as the navigation window exceeds its configured bound.
- The settling pass fully renders the active row's visible slice after row synchronization, preventing a rematerialized row from becoming blank.

## Verification

- `node --test tests/viewport-render-runtime.test.mjs tests/grid-cell-focus-runtime.test.mjs` — 12 tests passed.
- `npm run check` — passed.
- `npm run build:frontend` — passed.
- Browser verification at `http://127.0.0.1:3401/metacell/<workbook-id>` completed 60 uninterrupted Arrow Down moves. The active row and six visible neighbors contained values immediately; the burst held 32 mounted rows and about 11,300 DOM nodes. Observed automation round trips averaged 42.7 ms with p50 37 ms, p95 60 ms, and max 69 ms.
- After a 500 ms pause, focus remained on the same cell, all seven inspected cells had full render signatures and retained their values, and reconciliation settled at 52 mounted rows and about 15,600 DOM nodes.

## Follow-Up

Add an automated browser performance fixture that asserts immediate visible-row content, post-burst full rendering, active-cell continuity, and a mounted-row budget during long key-repeat runs.

## Secret Hygiene

The document contains no credentials, private payloads, or workbook cell contents.
