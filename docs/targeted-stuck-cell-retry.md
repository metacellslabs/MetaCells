# Targeted Stuck Cell Retry

## Purpose

The workbook toolbar `Retry` action is a manual recovery path for cells that are
visibly not in a final state. It is intentionally targeted: the client collects
only locally visible/loaded cells that look non-final and sends those cell ids to
the existing `sheets.computeGrid` targeted refresh path.

This is not a full workbook recompute button and it should not bypass runtime
patch invariants.

## What Counts As Non-Final

The client-side collector treats a visible cell as retryable when at least one
of these is true:

- stored state is `pending`
- stored state is `stale`
- raw/computed/display value is an attachment payload with `pending` or
  `converting`
- the cell is formula-like and display/computed output is empty while the state
  is not `resolved`
- the formula-like cell shows `...` in stored or rendered output

Resolved cells are not included, even if they are formula cells.

## Dispatch Contract

The default toolbar action calls:

```js
requestRecompute(app, {
  reason: 'manual-retry',
  preferServerRefresh: true,
  computeOptions: {
    bypassPendingEdit: true,
    skipExpectedRevision: true,
    forceRefreshAI: false,
    targetCellIds: stuckCellIds,
  },
});
```

Important details:

- `targetCellIds` contains only the collected non-final cells.
- `preferServerRefresh: true` routes through the server-owned runtime state when
  there is no pending local persistence.
- `forceRefreshAI: false` is deliberate. The first retry should recover already
  completed server/runtime/cache/job state, not start a fresh provider call.
- `skipExpectedRevision: true` matches other recovery refreshes where the goal is
  to catch up local UI with current server/runtime state.

If a future hard-retry action is added, it should be visibly distinct because
`forceRefreshAI: true` may create new provider calls and billing events.

## Progress And Follow-Up Checks

After the first targeted retry dispatch, the toolbar keeps the `Retry` button in
a loading state and checks every 3 seconds whether visible cells still look
non-final.

The check loop is bounded:

- it reuses the same client-side non-final collector
- each pass retries only the currently remaining non-final cells
- it stops when no visible non-final cells remain
- it also stops after 20 checks to avoid an unbounded poller

The button displays `Retrying N`, where `N` is the current count of visible cells
that still look non-final. The progress bar is a recovery indicator, not proof
that an external AI/file provider has completed successfully.

## Server Expectations

`sheets.computeGrid` already accepts `targetCellIds` and must return
`runtimePatchBySheet` entries for explicit target cells when a patch can be
built, even if those cells are not diff-changed. This is required by
`workbook-runtime-patch-contract.md`.

The server path may also reconcile:

- pending AI results from cache/runtime state
- pending attachment job state
- current runtime patch data for cells that already resolved server-side

## Related Failure History

Before changing this mechanism or debugging similar symptoms, read:

- `apps/app/docs/workbook-runtime-patch-contract.md`
- `apps/app/docs/workbook-compute-performance-findings-2026-04.md`
- `plan/NATS_rpc_ws_refactor.md`
- `codex/project-memory/20-decision-log.md`
- `codex/project-memory/30-patterns-to-reuse.md`
- `codex/project-memory/40-anti-patterns-and-removals.md`

The repeated historical failure class is not formula evaluation itself. It is
usually disagreement between document workbook, runtime workbook, job/cache
state, websocket/compute patches, and client rendering.

## Regression Tests

Focused coverage lives in:

- `tests/retry-stuck-cells-runtime.test.mjs`

Related patch/render tests:

- `tests/compute-runtime-target-patch.test.mjs`
- `tests/sheet-events-runtime.test.mjs`
- `tests/runtime-workbook-merge.test.mjs`
