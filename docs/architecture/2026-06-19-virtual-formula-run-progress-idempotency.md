# 2026-06-19 Virtual Formula Run Progress Idempotency

## Context

Mobile virtual formula runs are static execution graphs, but a production `ASSETS_TEST`
run created many `virtual_formulas.advance_run` jobs while the mobile client polled
status. The failed assumption was that `startRun` could safely be reused as a
read-side recovery action. Because the advance job dedupe key included run
recency, every status/recovery update could create a new job identity.

The same path also reset completed `eval-output-source*` steps after an external
attachment result became available, which could force AI/media cells to recompute
instead of continuing the existing graph.

## Decision

Virtual formula run progress is monotonic and idempotent:

- `startRun` schedules progress for a run, but enqueueing must reuse any active
  `virtual_formulas.advance_run` job for that run.
- Advance job enqueue uses a short run lease to serialize `check active job ->
  enqueue`. The active job lookup is independent of the recent-history window,
  so old active jobs are not missed after a storm. Completed advance jobs do not
  dedupe future progress attempts.
- Status/read endpoints must stay cheap and side-effect-light. Mobile status
  polling must not call full `reconcileRun`, terminal repair, scan advance-job
  history, reset runtime steps, or call `startRun`. If a stale run row has
  terminal steps, status may project a terminal response from durable step/output
  rows without writing the run lifecycle.
- External success completes the waiting step and preserves completed upstream
  outputs; it does not reset `eval-output-source*` steps.
- Materialization prefers resolved `appliedAIResultsByCell` over stale pending
  computed values.

## Consequences

Polling a mobile run cannot create a job storm because polling does not call
`startRun`, full `reconcileRun`, or terminal repair, and `startRun` serializes
advance enqueue while reusing any active advance job for the run. A static
formula graph should be evaluated once per run unless a user explicitly starts a
new run. Recovery now continues from explicit repair/reconcile APIs or from
read-only projection over the durable step graph instead of replaying AI/media
work.

Future code that fixes stuck runs should route through `reconcileRun` or explicit
external success/failure APIs. It should not add mobile-specific status-side
restart paths.

## Verification

Ran JavaScript syntax checks for `imports/api/virtual-formulas/index.js`,
`server.js`, `tests/main.js`, and `lib/db.js`. Ran `scripts/run-checks.mjs` with
the repo-local Node binary in `PATH`. Ran the reference runtime formula
regression wrapper. Added regression coverage for materialized attachment
outputs and external resume without resetting completed output evaluations.
