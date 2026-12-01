# 2026-12-01 Runtime release validation

## Summary
Production and the local working tree use different runtime implementations. The production web and worker images inspected before release preparation matched each other and lacked Runtime V2. The current local changes were copied from main into `codex/runtime-v2-release` based on staging, preserving the original working tree.

## Trigger and impact
The owner reported production calculations hanging and requested committing and deploying the local changes. No specific production cell failure was reproduced. Release validation exposed local runtime regressions and existing baseline failures; production has not been changed.

## Root causes and fixes
- The legacy AI completion callback waited for pending requests, including the request awaiting that callback. Removed this circular wait; the outer bounded settle loop owns request completion.
- Explicit targets overrode authoritative dependency closure. Restored changed-closure and calculation-graph target precedence while retaining explicit forced-refresh scope.
- Recovery writes were treated as ordinary stale-result downgrades. Marked explicitly repaired cells as protected mutations while retaining dependency-token fencing.
- AI image persistence verification compared hydrated content with a compact artifact reference. Compare the same compact representation, preserving artifact identity and metadata checks.
- JetStream default acknowledgement capacity exceeded the documented handler concurrency. Restored the concurrency-based default; explicit capacity remains supported.
- Updated UI fixtures and attachment fixtures to reflect the actual grid and current persisted runtime tokens. Response compaction now tests a valid completed runtime record rather than a stale empty raw placeholder deliberately ignored by merge guards.

## Verification
Static checks, web build (desktop packaging disabled for this web release), cell-state typecheck, all 113 isolated PostgreSQL Runtime V2 tests, all 18 reference formula regressions, and focused legacy compute/image/queue tests passed. The full run completed with 1,027 passes, 14 failures, and two skips; one missing-build failure subsequently passed after building the PDF converter. A release-worktree server opened in Chromium without JavaScript errors. The full baseline at `8078d3c` had 14 failures; a missing generated PDF converter was resolved by running its TypeScript build and an obsolete stylesheet test path was corrected. Remaining baseline failures are listed below and block promotion/deployment unless explicitly accepted by the owner.

## Remaining baseline failures
- Attachment hydration-only compute emits a runtime patch (1).
- Stripe tests assume no initial trial credit while the default grants credit (2).
- Pending IMAGE dependency in CONFIRM does not throw the expected exception (1).
- Formula autocomplete editing expectations (2).
- Selection UI fixtures omit `getRawCellValue` (2).
- Voice monitor test expects an older prompt string (1).
- Synchronous cache backend expectations against PostgreSQL (2).
- Persisted workbook document runtime-mirror stripping (1).

These are observed test failures, not twelve confirmed production defects. The twelve listed failures reproduce on the unchanged baseline. The final broad run also hit an intermittent silent-callee voice-monitor failure in unchanged code; this needs a focused rerun. No failures were disabled to enable a deployment.

## Release and rollback constraints
Production defaults Runtime V2 to shadow mode. Deploying the module does not automatically migrate existing workbooks or activate V2-only authority. Do not promise that deployment alone fixes every stalled workbook. Preserve production database and artifacts, stop older workers before enabling the invocation journal, and build the production artifact from a verified clean main commit. A production backup and rollback image must be recorded before changing containers; neither is claimed complete here.

## Search terms
AI completion deadlock, pending requests, runtime result hydration, JetStream concurrency, runtime-v2 release, baseline failures, shadow rollout.

## Follow-up resolution

The owner chose to continue. Baseline failures were addressed before promotion:

- Formula autocomplete now dispatches cell drafts and only marks grid inputs as editing, not the formula-bar control.
- Document normalization transfers legacy computed values to runtime storage before stripping mirrors from authoring data. The final document write must strip runtime fields after normalizing helpers, since those helpers may reconstruct defaults. Repeated-read regression coverage preserves a legacy formula result.
- Stripe tests explicitly disable initial trial credit when measuring Stripe-only ledger effects; production billing defaults are unchanged.
- Synchronous cache contract tests inject a synchronous backend; separate PostgreSQL tests continue exercising async persistence.
- CONFIRM fixtures distinguish unevaluated formulas from resolved values. Selection fixtures provide the DOM dataset and source accessor used by real cells.
- Attachment tests distinguish a semantic change from an unchanged computed-cell acknowledgement; acknowledgements must remain compact and preserve artifact identity.
- Voice tests match the current no-greeting instruction and await persisted completion with a bounded deadline rather than a fixed 20 ms delay.
- The PDF converter is built before testing, as it is in the production Dockerfile.
- Full reruns use a fresh isolated database: failed voice tests can leave active-call fixtures that intentionally block later calls if the same database is reused.

No assertions were removed to bypass a failing release gate. The original owner data and original dirty checkout remain preserved. Release verification and source provenance are recorded in the release report when promotion completes.

## Completed release gate

After the follow-up fixes, the full suite passed: 1,044 tests, zero failures, zero skips, with isolated PostgreSQL and NATS integration enabled. Static checks, web build, cell-state typecheck, and 18 reference runtime formula regressions passed. The legacy-result normalization regression also passed. Desktop packaging is outside this web deployment.

## Deployment architecture mismatch and recovery

The first image was built for linux/amd64 without checking the remote host. The
production host is aarch64. Both new containers failed immediately with
`Exec format error`; the retained previous image was restored and web became
healthy again. The database and named volumes were preserved. Rebuild uses
linux/arm64. The deploy runbook and skill now require remote architecture and
image checks, plus an on-host container smoke check before activation.

## Production shadow rollout discovery

The first successful container startup exposed a second release blocker: the UI
unconditionally reads workbook rollout metadata, but the production allowlist
also denied that metadata read. Default shadow workbooks could not open (403).
Production was restored to the previous image. The fix exempts only GET rollout
discovery from the execution allowlist, retaining authenticated ownership checks.
Compute/projection requests remain gated and V2-only errors do not fall back to
legacy. An HTTP integration regression covers owner discovery, compute denial,
cross-owner denial and anonymous denial under NODE_ENV=production. Local
production-mode browser validation displays the workbook and dependent values
42/43 with no page errors. Earlier development-mode UI verification was not a
sufficient deployment gate; production-mode workbook loading is now required.
