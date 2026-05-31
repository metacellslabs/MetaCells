# 2026-05-29 CalcGraph Runtime Snapshot Revision

## Summary
`calcGraphAuthoritative` recompute was rebuilding the CalcGraph index instead of reusing the persisted runtime snapshot after a runtime compute that also changed the source workbook. The fix keeps the snapshot `documentRevision` aligned with the document revision written by the same runtime mutation.

## Trigger
`node --test --test-name-pattern "calcGraphAuthoritative reuses persisted runtime CalcGraph snapshot" tests/compute-runtime-target-patch.test.mjs`

## Impact
The app still computed correct values, but `calcGraphAuthoritative` fell back to workbook graph rebuilds with `documentRevisionMismatch`. That made the runtime slower and made the regression test fail.

## Root Cause
`computeSheetSnapshot` built and persisted a runtime CalcGraph snapshot before `applyRuntimeWorkbookMutation` wrote a document-changing mutation. `applyRuntimeWorkbookMutation` then advanced `updatedAt`, so the next compute used a newer `documentRevision` than the snapshot metadata and rejected the cached graph.

## Fix
`applyRuntimeWorkbookMutation` now updates the runtime CalcGraph snapshot metadata to the same `documentRevision` derived from its `persistedAt` timestamp when the mutation changes the document workbook. Validation remains strict; stale snapshots are still rejected.

## Verification
```bash
node --test --test-name-pattern "calcGraphAuthoritative reuses persisted runtime CalcGraph snapshot" tests/compute-runtime-target-patch.test.mjs
node --test tests/ai-service-queue-meta.test.mjs tests/compute-runtime-target-patch.test.mjs tests/sheet-shell-runtime.test.mjs
npm run check
git diff --check
```

## Follow-Ups
None.

## Search Terms
calcGraphAuthoritative, runtimeSnapshot, documentRevisionMismatch, applyRuntimeWorkbookMutation, computeSheetSnapshot, runtimeWorkbook, CalcGraph
