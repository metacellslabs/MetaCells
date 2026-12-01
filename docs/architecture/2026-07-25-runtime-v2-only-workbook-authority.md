# 2026-07-25 Runtime V2-Only Workbook Authority

## Status

Accepted for local development and explicit workbook rollout. Production-wide
default authority remains gated.

## Context

The first workbook cutover used stored `execution` rollout mode. Runtime values
were read and computed only through Runtime V2, but the legacy
`runtimeWorkbook` snapshot remained available for rollback. That left a second
runtime representation in storage and allowed normalization paths to recreate
an empty legacy snapshot after it had been removed.

## Decision

- Add an explicit `v2-only` rollout mode.
- Development uses `v2-only` as the default workbook runtime authority.
  Production still requires an explicit workbook rollout.
- A `v2-only` transition first blocks new legacy runtime work, imports every
  authored non-generated cell into Runtime V2, verifies source coverage, and
  only then removes `runtimeWorkbook` and `runtimeUpdatedAt`.
- Unsupported formulas are imported and fail explicitly in Runtime V2. They
  never fall back to legacy evaluation.
- `sheets.one` returns the authoring document without merging legacy runtime.
  `sheets.saveWorkbook` persists authoring, synchronizes it to Runtime V2, and
  keeps legacy runtime fields absent.
- `sheets.computeGrid` and legacy stuck-cell repair reject `v2-only`
  workbooks. A V2 kill switch makes the workbook runtime unavailable; it does
  not reactivate legacy execution.
- Runtime V2 authoring writes are idempotent. Repeated workbook synchronization
  does not advance projection sequence or append source-written events when
  source and AI metadata are unchanged.

## Consequences

- Workbook source remains in the existing authoring document, while runtime
  nodes, operations, artifacts, spills, and rendered values have one V2
  authority.
- A `v2-only` workbook has no implicit rollback to a legacy runtime snapshot.
  Recovery uses V2 retry/rebuild commands or restores a separately backed-up
  document before an operator deliberately changes authority.
- Startup and compatibility normalization must skip `v2-only` workbooks so
  they cannot recreate an empty `runtimeWorkbook`.
- Production-wide default authority is unchanged until production readiness
  gates are satisfied.

## Alternatives Considered

- Keeping `execution` plus an empty legacy snapshot was rejected because it
  preserves a second runtime representation and an implicit fallback path.
- Deleting legacy runtime before authoring verification was rejected because a
  partial migration could strand authored cells.
- Falling back per cell for unsupported formulas was rejected because one
  dependency graph cannot safely have two runtime authorities.

## Verification

- Targeted PostgreSQL tests covered idempotent authoring sync, migration
  coverage refusal, successful snapshot removal, rollout queue gating, V2-only
  document reads/saves, and rejection of legacy compute.
- The local workbook imported all authored cells with zero skips, completed
  its raw, formula, AI value, AI list, spill, and image artifact operations,
  and rendered resolved values after the legacy snapshot was removed.
- Database checks after server restart and workbook reload confirmed that
  neither `runtimeWorkbook` nor `runtimeUpdatedAt` was recreated.
- The frontend build and static checks passed.

## Follow-Up

- Keep production-wide default cutover behind the existing readiness and
  game-day gates.
- Add V2 implementations for any formula kind that currently returns an
  explicit unsupported error.
