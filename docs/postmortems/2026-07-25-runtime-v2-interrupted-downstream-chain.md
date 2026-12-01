# 2026-07-25 Runtime V2 Interrupted Downstream Chain

## Summary

A local Runtime V2-only workbook had a completed upstream AI result while three
dependent cells remained `waiting`. The chain converged after the dependent
cells were submitted through the normal V2 compute API; no legacy runtime path
was used.

## Trigger

Reopened the local cutover workbook after an upstream raw-cell edit and
inspected the dependency chain with the headless cell-state probe.

## Impact

- The raw input, direct reference, and first AI cell were resolved.
- A downstream AI value cell, AI list/spill cell, and image cell remained
  unavailable until their V2 compute commands were submitted.
- No stale output was exposed, because V2 stale propagation had cleared the
  dependent output refs.

## Root Cause

The browser-side sequential compute run did not remain active long enough to
submit the rest of the downstream cells after the first asynchronous AI result
completed. Reopening the workbook loaded projections only. Projection reads are
intentionally side-effect-free, so they did not resume or repair the incomplete
chain.

## Fix

No code change was made during this verification. The remaining dependent
cells were submitted in dependency order through their Runtime V2 compute
endpoints. Operation identity and dependency fingerprints produced current
results without falling back to legacy state.

## Verification

- Reopened the workbook with the cell-state probe and confirmed all six authored
  cells were `resolved`.
- Confirmed the AI list produced ten generated rows and the image formula
  produced a Runtime V2 artifact.
- Confirmed Runtime V2 health was `ready` in `v2-only` mode.
- Confirmed the stored sheet contained neither `runtimeWorkbook` nor
  `runtimeUpdatedAt`.
- Confirmed the local web log contained V2 compute calls and no
  `sheets.computeGrid` call.

## Follow-Ups

Decide whether interrupted browser-owned workbook compute should be resumed by
an explicit user action, a background bootstrap command, or durable
server-owned downstream scheduling. Keep projection reads side-effect-free.

## Search Terms

Runtime V2, v2-only, downstream waiting, interrupted compute, projection-only
read, AI chain, spill, artifact, sheets.computeGrid
