# 2026-06-19 Mobile Run Advance Job Storm

## Summary

Mobile virtual formula polling could create many `virtual_formulas.advance_run`
jobs for one static run. The fix makes run progress idempotent, removes the
mobile status-side restart path, and resumes attachment waits without resetting
completed output evaluations.

## Trigger

A production `ASSETS_TEST` mobile run stayed in `Working` while status polling
continued. Inspection showed many `virtual_formulas.advance_run` jobs for the
same run, most later cancelled.

## Impact

Mobile users could see long-running automations even after text/image/website
outputs had completed. The worker and Postgres also handled unnecessary runtime
advance jobs and repeated AI/media evaluation risk.

## Root Cause

Two runtime contracts were not strict enough:

- `server.js` had a mobile-specific status recovery path that reset
  `eval-output-source*`, `await-external`, `materialize-output`, and `finalize`
  steps, then called `virtualFormulas.startRun` from a GET status flow.
- `imports/api/virtual-formulas/index.js` built `advance_run` dedupe keys from
  run recency, so each status/recovery update could become a distinct job key.

When a completed output still carried an old `pendingInvocation`, `await-external`
could also keep treating the output as unresolved.

## Fix

- Enqueueing an advance job now returns an existing active advance job for the
  run instead of creating another.
- The active-job check and enqueue are serialized with a short run lease to avoid
  concurrent duplicate queued jobs.
- Active advance job lookup no longer depends on the latest job-history page, so
  old active jobs are not missed after many cancelled/completed jobs.
- Completed advance jobs do not dedupe future progress attempts while a run is
  still non-terminal.
- External success completes `await-external` and preserves completed upstream
  outputs instead of resetting output evaluation steps.
- Materialization prefers resolved `appliedAIResultsByCell` over stale pending
  computed values.
- The mobile status-side restart/retry path was removed; status may reconcile,
  but it no longer restarts run execution.

## Verification

Ran JavaScript syntax checks for `imports/api/virtual-formulas/index.js`,
`server.js`, `tests/main.js`, and `lib/db.js`. Ran `scripts/run-checks.mjs` with
the repo-local Node binary in `PATH`. Ran the reference runtime formula
regression wrapper. Added regression tests for materialized attachment outputs
and attachment resume without resetting completed output evaluations.

## Follow-Ups

After deploy, launch a fresh mobile `ASSETS_TEST` run and verify it creates at
most one active `advance_run` job per execution cursor and completes to
multi-output results.

## Search Terms

mobile automation, ASSETS_TEST, virtual_formulas.advance_run, job storm,
await-external, attachment.processing, appliedAIResultsByCell,
materialize-output, mobile run status polling
