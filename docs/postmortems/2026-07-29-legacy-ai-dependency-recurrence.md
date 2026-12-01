# 2026-07-29 Legacy AI Dependency Recurrence

## Summary

A dependency-driven AI cell remained `resolved` with an older output after its upstream raw cell changed. A targeted force recompute restored the current result, and the legacy merge/persistence boundaries now reject dependency-token rollback.

## Trigger

Compared an upstream raw cell with its direct downstream AI translation in a local workbook. The rendered prompt contained the current upstream text while the stored AI output and dependency signature still described an older upstream revision.

## Impact

The workbook displayed a stale AI result as resolved, and downstream cells could consume that stale value.

## Root Cause

The local rollout resolved to default `execution`, which the frontend intentionally treats as legacy unless execution is explicitly stored. The workbook therefore used `sheets.computeGrid` and reproduced the known legacy dependency-token rollback: an in-flight AI result captured the current dependency token, but persisted target metadata fell back to an older dependency version and signature. The worker rejected the correct provider result with `dependency-signature-mismatch`, leaving the older resolved value visible.

## Fix

Added protection at both legacy failure boundaries:

- `mergeRuntimeWorkbookIntoDocumentWorkbook` ignores a candidate runtime cell when it would reduce `dependencyVersion` for the same authored source.
- `applyRuntimeWorkbookMutation` preserves the latest persisted cell before writing when a stale concurrent snapshot carries an older dependency token.
- A different non-empty dependency signature at the same positive dependency version is also rejected because one dependency version identifies one immutable dependency snapshot.
- `AIService` reports accepted durable jobs back to `computeSheetSnapshot`, which writes the accepted dependency version/signature into the source cell's runtime state before the no-wait snapshot is persisted. This covers AI cells reached through nested dependency evaluation, not only explicit compute targets.
- Accepted queue tokens cannot overwrite a different source version, a newer dependency version, or a conflicting signature at the same version.

Ran a targeted authenticated `sheets.computeGrid` request to repair the affected historical cell. No authored formula source was changed.

An attempted local `v2-only` default was deliberately not retained. Live verification showed that the current workbook load path can project missing/stale V2 state without automatically completing the cell compute sequence. The compatible default `execution` rollout therefore remains legacy authority until V2 compute orchestration is explicitly complete and verified.

## Verification

- Added pure merge regressions for lower dependency versions and conflicting signatures at the same version.
- Added a PostgreSQL persistence regression that starts with a newer pending token, submits a stale snapshot, and confirms the newer token is what remains stored.
- Added accepted-job callback and token-write regressions, including rejection of stale source runs.
- `node --test tests/runtime-workbook-merge.test.mjs` passed all 44 tests.
- A live downstream-only compute queued the upstream AI cell through nested dependency evaluation. The pending snapshot stored the exact accepted token, the result applied without `dependency-signature-mismatch`, and the downstream AI cell completed from that new result.
- The affected AI cell resolved from the current upstream value, and its dependency signature contains the current upstream source, computed, and dependency versions.
- The headless cell-state check reported matching client and server values with no cell error.

## Follow-Ups

- Add a single integration test that combines accepted-job token publication with a concurrent workbook save; the callback, merge, and PostgreSQL persistence boundaries are currently covered separately plus by the live nested-dependency scenario.
- Complete and verify browser-owned Runtime V2 compute orchestration before making `v2-only` the effective local launcher default.
- Keep Runtime V2 cutover explicit per workbook until missing projections are guaranteed to progress without a legacy fallback.

## Search Terms

legacy AI, stale resolved value, dependency-token rollback, dependency-signature-mismatch, monotonic dependency token, force recompute, default execution rollout
