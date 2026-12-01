# 2026-09-13 Runtime V2 Browser-Owned Continuation

## Summary

An AI dependency chain could stop when its browser tab closed. Runtime V2 now persists downstream continuation with the result and consumes it through the application worker.

## Trigger

Submit an AI -> reference formula -> AI chain once, then disconnect the initiating client before the first provider response. The pre-fix PostgreSQL regression failed because dependents were marked failed and would not resume autonomously.

## Root Cause

The client owned sequential dispatch. The evaluator removed dependency edges on failure, treated known pending dependencies as failures, and AI result application updated only the completed source. The durable V2 command model existed but the standard worker had no consumer for it.

## Fix

Authored edges survive waiting and failure. Result application atomically creates a versioned continuation command, including dependencies on generated spill outputs. The worker consumes these commands with leases, retry/DLQ policy, and bounded backoff. The browser submits all requested cells before polling. Inline processing renews its lease and respects an existing worker claim.

Provider job replay reads the accepted runtime output before making another provider call. Stale callbacks and late failure delivery cannot overwrite that output. Continuation admission is deferred until consumption so a kill switch cannot erase a completed provider result.

## Verification

Targeted PostgreSQL tests include transaction rollback when outbox persistence fails, two-dependency joins, spill propagation, obsolete callbacks, command replay, provider replay, final failures, kill switches, and an actual killed/restarted child worker. A browser fixture completed the chain after closing the initiating tab with exactly one compute submission and two mock provider calls.

Passed 94 Runtime V2 tests across the changed and existing suites, all 18 reference runtime formula checks, static checks, the frontend build, cell-state typecheck, and documentation build. Provider calls in these regressions and the browser fixture were mocked; production and sustained-load checks were not run.

## Follow-Up

Verify a real provider on a supported V2 workbook before expanding rollout. Run production failure/capacity exercises separately. The subsequent [AI replay fix](./2026-09-13-runtime-v2-ai-replay-before-commit.md) records provider invocations and suppresses automatic resend when the result is unknown; retrieval of an unrecorded response still requires reconciliation. No production deployment or broad V2 migration was performed.

## Search Terms

Runtime V2, waiting dependencies, browser disconnect, continue_dependents, transactional outbox, worker restart, committed AI result replay, runtime-v2-core-6
