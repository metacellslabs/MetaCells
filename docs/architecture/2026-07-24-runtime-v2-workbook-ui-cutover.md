# Runtime V2 Workbook UI Cutover

## Status

Superseded for exclusive local authority by
`docs/architecture/2026-07-25-runtime-v2-only-workbook-authority.md`. Broad
production authority remains subject to the Runtime V2 readiness gates.

## Context

Runtime V2 previously exposed isolated `/api/v2` authoring, command, and
projection contracts, but the workbook UI still loaded and computed through
legacy `sheets.*` RPC methods. That left Runtime V2 testable without making it
authoritative for a real workbook.

The first local cutover workbook demonstrated why one owner cannot mix runtime
authorities: the legacy snapshot contained stale AI results while Runtime V2
had current dependency outputs.

## Decision

- A workbook switches only when its tenant/workspace-scoped rollout is
  explicitly stored with `mode: execution` and the kill switch is inactive.
- The workbook UI reads authoring from the normal workbook document, reads
  values only from Runtime V2 projections, writes source through the Runtime V2
  authoring batch contract, and computes through Runtime V2 commands.
- Missing Runtime V2 projections are shown as missing/stale. They never fall
  back to legacy runtime values.
- Workbook document saves remain supported, but a V2-authoritative save does
  not replace `runtimeWorkbook`, start legacy formula/AI compute, notify legacy
  dependency jobs, or synchronize legacy schedules.
- The server derives V2 authority from the stored rollout as well as the new
  client option. An old frontend calling `sheets.computeGrid` for a
  V2-authoritative workbook is rejected.
- Runtime V2 command identity includes an execution revision. AI operation
  identity includes source version, operation kind, and dependency fingerprint,
  so a dependency output change cannot reuse an older provider job.
- Direct reference formulas such as `=@B1` preserve the dependency's value
  type. Numeric arithmetic remains guarded separately.
- `image(...)` is an `artifact_image` operation. Provider execution happens
  outside the sheet transaction, then the immutable artifact ref is applied
  under a fresh sheet lock after source/operation/dependency validation.
- A dedicated worker imports the Runtime V2 registry so
  `runtime_v2.ai_value` jobs have a registered consumer.

## Consequences

- Authoring remains compatible with the existing workbook document while
  runtime values have one V2 authority.
- Legacy snapshots remain available for diagnostics and rollback, but are not
  rendered or advanced while the stored execution rollout is active.
- Existing tabs with an old bundle cannot create duplicate legacy provider
  effects after cutover.
- Runtime evaluator changes must bump `RUNTIME_V2_EXECUTION_REVISION` when
  previously completed command results are no longer semantically reusable.
- Artifact providers may take longer than scalar formulas, but they do not hold
  the workbook sheet lock while waiting on the provider.

## Rollback

Set the workbook rollout to `shadow`, `read`, or `off`, or activate its kill
switch. The next document load returns to legacy authority. Do not delete V2
state during rollback; it remains isolated and available for comparison.

## Alternatives Considered

- Reading V2 when available and falling back to legacy per cell was rejected
  because it gives one dependency graph two runtime authorities.
- Letting old clients continue legacy compute during V2 execution was rejected
  because it can duplicate provider effects even when the V2 UI ignores the
  legacy result.
- Running the artifact provider under the sheet transaction was rejected after
  it reproduced a nested advisory-lock deadlock.

## Verification

- Stored rollout for the cutover workbook reports `execution`, `source:
  stored`, and `killSwitch: false`.
- The browser issued `/api/v2` rollout/projection requests and no
  `sheets.computeGrid` requests after the V2 frontend bundle loaded.
- A direct legacy `sheets.computeGrid` attempt was rejected with
  `runtimeAuthority: v2`.
- Browser cell-state verification resolved the raw-input, direct-reference,
  two-step AI translation, and image-formula chain, including a rendered
  Runtime V2 PNG attachment.
- Targeted PostgreSQL integration tests passed for string-reference formulas,
  dependency-sensitive AI operation identity, and image artifact projection.
- `npm run check` and all 18 reference runtime-formula regression tests passed.

## Follow-Up

- Fix the known test-process open handle after Runtime V2 AI transport tests.
- Repair the documented legacy dependency-token rollback before rolling any
  affected workbook back to legacy execution.
- Complete production game-day and capacity evidence before expanding the
  execution rollout beyond explicit workbook scopes.
