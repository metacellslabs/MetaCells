# 2026-07-25 V2-Only Normalization Recreated Runtime Snapshot

## Summary

The first V2-only cutover removed the legacy runtime snapshot, but a later
normalization request recreated an empty `runtimeWorkbook`. Runtime V2 remained
authoritative, but storage no longer satisfied the V2-only invariant.

## Trigger

A database check after restarting the local web server and loading the cut-over
workbook found `runtimeWorkbook` present again while `runtimeUpdatedAt` was
absent.

## Impact

No legacy formula or AI compute ran and no V2 output was overwritten. The empty
snapshot nevertheless preserved an unwanted second runtime representation and
could mislead diagnostics or future compatibility code.

## Root Cause

`normalizeSheetDocument` always encoded and wrote a runtime workbook, even when
the workbook had an exclusive V2 rollout. The original rollout transition also
performed migration before storing `v2-only`, leaving a short window in which
a concurrent legacy normalization request could begin before authority changed
and finish after snapshot cleanup.

## Fix

- Store `v2-only` authority before migration and cleanup so new requests cannot
  enter legacy runtime paths during cutover.
- Make normalization return the authoring document unchanged for V2-only
  workbooks.
- Keep cleanup gated by complete V2 authoring coverage.
- Re-run cleanup after the corrected authority was active.

## Verification

- Restarted the local web server with the corrected code.
- Loaded and inspected the workbook through the cell-state verifier.
- Confirmed the workbook remained resolved and that database checks still
  reported both legacy runtime fields absent.
- Confirmed no `sheets.computeGrid` call appeared in the new server log.

## Follow-Ups

- Preserve a regression test whenever another startup migration or
  compatibility normalizer is added.

## Search Terms

Runtime V2, v2-only, normalizeSheetDocument, runtimeWorkbook, rollout race,
legacy snapshot, startup normalization

## Secret Hygiene

The note contains no workbook identifiers, private cell values, credentials,
provider payloads, or raw logs.
