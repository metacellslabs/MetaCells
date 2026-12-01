# 2026-07-24 AI Result Dependency Token Rollback

## Summary

A dependency-driven AI formula produced the correct provider result, but the
legacy worker rejected it as stale with `dependency-signature-mismatch`. The
legacy merge defect remains documented; the affected local workbook is now
cut over to Runtime V2, whose verified-apply contract does not use the rolled
back legacy token.

## Trigger

Edited an upstream cell in a local workbook, then inspected the downstream AI
translation chain and its queued jobs after the cells failed to converge.

## Impact

- The first AI formula continued to display an older resolved value.
- The next AI formula correctly translated that older value, so the stale
  result propagated downstream.
- A media formula remained pending because its stored dependency signature no
  longer matched the current upstream runtime versions.
- The provider call succeeded; the failure was in authoritative result
  application.

## Root Cause

The queued AI payload captured the current dependency token: dependency version
`2` and a signature containing the latest upstream cell versions. Before the
result was applied, a workbook snapshot persisted the target cell with
dependency version `1` and an older dependency signature.

`checkCellRunTokenForWorkbook` therefore returned
`dependency-signature-mismatch`. `applyWorkbookAIResultRuntimePatchOnce` treated
the result as a stale run and returned `null`, which was recorded on the job as
`sheet_result_not_applied`.

The affected boundary is the legacy workbook snapshot/runtime merge path:
pending target-cell version metadata can be reset or replaced while an
otherwise-current AI job is in flight.

## Fix

The affected workbook was switched to an explicit stored Runtime V2 execution
rollout. The UI now reads V2 projections, writes V2 authoring cells, and sends
compute requests through `/api/v2`. V2 saves do not overwrite the legacy
runtime snapshot, and the server rejects legacy `sheets.computeGrid` calls for
the V2-authoritative workbook.

Runtime V2 operation identity now includes the dependency fingerprint, so the
same AI source with a changed upstream output creates a new durable provider
operation. Completed current dependencies are reused without another provider
call. The dedicated worker now registers Runtime V2 AI handlers.

The workbook's `image(...)` formula was implemented as a V2 artifact operation.
Provider execution runs outside the sheet advisory lock and applies the
immutable artifact only after revalidating source, operation, and dependency
identity.

## Verification

- Inspected authoring and runtime cell records in the isolated local Postgres
  database.
- Inspected the externalized durable job payload and confirmed that its prompt
  used the latest upstream value and its dependency signature used the latest
  upstream versions.
- Confirmed that the provider returned the expected translation.
- Confirmed three worker log entries rejecting successive results with
  `dependency-signature-mismatch`, expected dependency version `2`, and current
  dependency version `1`.
- Re-opened the chain with the headless cell-state probe and confirmed that the
  direct reference, both current AI translations, and generated PNG attachment
  all resolve from Runtime V2 projections.
- Passed 69 focused AI job-token and runtime-workbook merge tests.
- Confirmed the new frontend issued Runtime V2 rollout/projection requests and
  no legacy `sheets.computeGrid` requests.
- Confirmed a direct legacy compute attempt is rejected after cutover.
- Passed `npm run check`, three new PostgreSQL Runtime V2 integration
  assertions, and all 18 reference runtime-formula regression tests.

## Follow-Ups

- Fix the legacy snapshot/runtime merge invariant before any workbook is rolled
  back to legacy authority.
- Add a regression in which an upstream edit queues an AI result while another
  workbook snapshot is persisted, then assert that the current result applies
  exactly once and downstream cells recompute from it.
- Fix the known Runtime V2 AI integration-test runner open handle; test
  assertions pass, but the file-level process does not terminate by itself
  after AI transport tests.

## Search Terms

`sheet_result_not_applied`, `dependency-signature-mismatch`,
`applyWorkbookAIResultRuntimePatchOnce`, `checkCellRunTokenForWorkbook`,
pending runtime snapshot, AI result apply, dependency token rollback
