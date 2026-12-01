# 2026-06-30 Runtime Pending Merge Loss

## Summary

Changing `B1` in production workbook `4621ac924e8e7675733e3b22` left most dependent AI/formula cells unresolved. The immediate code cause was that `mergeRuntimeWorkbookIntoDocumentWorkbook` discarded runtime cells shaped like empty raw pending snapshots, so server read paths could see formula cells as stale even though `runtimeWorkbook` had persisted pending state.

## Trigger

Production observation window after changing `B1` at `2026-06-30T16:05:53.158Z` through `sheets.saveWorkbook` with a `clientWorkbookPatch`.

## Impact

- `B1`, `B2`, and `B3` reached resolved values.
- Downstream cells such as `B6`, `B7`, `B8:B15`, `B18`, `B26:B30`, `C19:E23`, and `H1` did not finish.
- Runtime websocket events sent pending patches, but merged workbook reads reported many of the same cells as stale.
- Two AI jobs were created in the window; `B3` later timed out/retried even though the cell had already been applied as resolved.

## Chronology

All times are UTC.

- `16:05:53.335` - `sheets.saveWorkbook` received the `B1` client patch.
- `16:05:53.429` - websocket `workbook.runtime.updated` published the save revision with no cell patch.
- `16:05:53.748` - AI job `B2` queued.
- `16:05:53.933` - `save-workbook-auto:compute-persist` wrote pending states for the downstream closure. Examples:
  - `B2`: resolved to pending.
  - `B6`, `B7`: stale to pending, waiting for `@B2`.
  - `B8`: stale to pending, waiting for `@B7`.
  - `B18`: stale to pending, waiting for `@B7` and `@B9`.
  - `B26`: stale to pending, waiting for `@B2`, `@B7`, and `@B19:E23`.
- `16:05:54.023` - websocket patch sent 35 changed cells for `save-workbook-auto:compute-persist`.
- `16:06:04.885` - `B2` AI job completed with `provider_fetch`.
- `16:06:04.756` - `ai-result-downstream-compute:persist` rewrote many downstream pending states again after `B2`.
- `16:06:04.804` - websocket patch sent 35 changed cells for `ai-result-downstream-compute:persist`, including `B3` pending.
- `16:06:04.882` - `workbook.ai.completed` for `B2` sent a patch only for `B2`.
- `16:06:12.390` - `B3` was directly applied as resolved.
- `16:06:12.821` - downstream recompute after `B3` rewrote only `B6`, `B7`, `H1`, and `B26` to pending.
- `16:06:12.866` - websocket patch sent those 7 changed cells.
- `16:09:04.973` - `B3` job timed out after 180 seconds and moved to retrying.
- `16:09:10.286` - `B3` retry completed as `skip_resolved`.

## Counts

Runtime cell-change writes in the observation window:

- 73 total `runtime-cell-change` writes.
- 35 cells changed at least once.
- Cells with more than one write:
  - `B2`: 3 writes.
  - `B3`: 2 writes.
  - `B6`: 3 writes.
  - `B7`: 3 writes.
  - `H1`: 3 writes.
  - `B26`: 3 writes.
  - Most downstream formula cells in `B8:B15`, `B18`, `B27:B29`, `C19:E23`: 2 writes.

Websocket events:

- 7 outbound workbook events.
- 4 runtime update patches with changed cells.
- 1 AI completed event for `B2`.

AI jobs created after `B1` change:

- `B2`: 1 job, completed once with `provider_fetch`.
- `B3`: 1 job, but 2 attempts. The first attempt timed out after 180 seconds; retry completed as `skip_resolved`.

Events that should not have happened under the normal-provider assumption:

- `B3` job should not have timed out/retried after `B3` had already been directly applied as resolved.
- `B3` job should not have ended as `skip_resolved` after a separate direct apply had already produced the resolved value.
- Repeated stale-to-pending rewrites for unchanged downstream cells should not be needed more than once per dependency wave.
- Merged workbook reads should not report stale when `runtimeWorkbook` contains pending runtime state for the same source version.

## Root Cause

`imports/api/sheets/runtime-workbook-merge.js` treated explicit empty raw runtime cells as ignorable when the document cell was formula-like and the runtime cell had:

- `source: ""`
- `sourceType: "raw"`
- `state: "pending"`
- `value: "..."`
- `displayValue: "..."`

`buildRuntimeWorkbookSnapshot` persists formula runtime state in exactly this shape because durable source/meta stay in `workbook`, while computed state lives in `runtimeWorkbook`. The merge guard was meant to protect durable formula sources from stale empty raw runtime snapshots, but it also discarded legitimate pending runtime state.

As a result:

- websocket events could send pending state from the mutation snapshot;
- raw `runtimeWorkbook` persisted pending state;
- later merged reads could ignore that pending state and expose document `workbook` stale state instead.

## Fix

Changed `isExplicitEmptyRawRuntimeCell` so it only ignores stale empty raw runtime snapshots, not pending placeholders.

The durable source remains protected because non-generated runtime cells still have `source`, `sourceType`, `meta`, `channelBinding`, and `version` removed before merging into the document cell. Pending runtime state can now merge without replacing formula source or AI metadata.

Updated regression tests:

- pending raw runtime over durable AI formula source is applied as pending;
- pending raw runtime with matching source version is preserved;
- stale empty raw runtime snapshots are still ignored for legacy/source-protection cases.

## Verification

Passed:

- `node --check imports/api/sheets/runtime-workbook-merge.js`
- `node --test --test-name-pattern 'pending runtime|durable AI formula source|versions match|stale empty raw runtime' tests/runtime-workbook-merge.test.mjs`
- `npm run check`
- `npm run typecheck:cell-state`

Partial:

- `node --test tests/runtime-workbook-merge.test.mjs` passed all pure tests but failed the DB-backed test because local Postgres was not listening on `127.0.0.1:5433`.
- `npm run build` built the frontend and macOS desktop bundle, then failed on the existing Windows desktop packaging gate because `METACELLS_WINDOWS_VM_*` variables were not configured.

Production:

- Read-only production DB inspection confirmed `runtimeWorkbook.B6`, `runtimeWorkbook.B7`, and `runtimeWorkbook.H1` were pending while document `workbook.B6/B7` remained stale.
- Production deploy was not performed because the required build gate did not fully pass and no explicit acceptance of the Windows packaging gate was given in this turn.

## Follow-Ups

- Deploy the merge fix to production after accepting or satisfying the Windows desktop packaging gate.
- Re-run the `B1` observation after deploy and expect:
  - no stale/pending mismatch between merged reads and raw `runtimeWorkbook`;
  - no non-terminal jobs after the wait window;
  - at most one provider job per ready AI cell/dependency wave.
- Investigate why `B3` could be directly applied as resolved while its durable job later timed out and retried as `skip_resolved`.

## Search Terms

runtime-workbook-merge, mergeRuntimeWorkbookIntoDocumentWorkbook, pending raw runtime, sourceType raw, state pending, B1, B6, B7, H1, B26, ai-result-downstream-compute:persist, skip_resolved, workbook.runtime.updated
