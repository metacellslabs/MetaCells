# 2026-06-19 Mobile Status Reconcile Load

## Summary

A stale mobile virtual formula run could make production Postgres spike even with
almost no users. The run had reached `finalize`, but the run record stayed
`running` at `await-external` with no `waitingOn` entries, so mobile clients kept
polling it as active.

## Impact

One old run could create many concurrent status reads when a mobile screen kept
refreshing results. Because the status endpoint called full virtual-formula
reconciliation on every poll, those reads also inspected advance-job history and
could amplify into repeated `jobs.payload.runId` queries.

## Root Cause

The runtime allowed an impossible mixed state: `materialize-output` and
`finalize` steps were completed and `resultPatch` existed, while the run itself
remained non-terminal and an older `await-external` step remained `waiting`.

The mobile status endpoint then treated every poll as a recovery opportunity by
calling `virtualFormulas.reconcileRun`. That made a foreground/mobile polling
loop perform runtime reconciliation work instead of a cheap read-only status
lookup.

## Fix

- Added terminal-step repair for virtual formula runs. If a run has a completed
  `finalize` step plus a materialized result patch, the run is repaired to
  `completed`; failed steps repair the run to `failed`.
- Full `reconcileRun` now runs terminal-step repair before checking advance-job
  history.
- Mobile status polling no longer calls terminal repair or full reconciliation.
  For stale mixed-state runs, status projects terminal responses from durable
  step/output rows without writing the run lifecycle.
- Mobile status responses are protected by short in-process cache and
  single-flight dedupe per user/run.
- Mobile foreground result refresh now avoids overlapping refresh loops, and
  native mobile polling was relaxed from 2 seconds to 5 seconds.

## Verification

Ran app syntax checks, `scripts/run-checks.mjs`, Vite production build,
`tsc -p tsconfig.cell-state.json`, mobile Vite production build, mobile
`cargo check`, and the reference runtime formula regression wrapper.

## Search Terms

mobile automation, status polling, virtual formula reconcile, Postgres CPU,
advance_run, await-external, finalize, run terminal repair
