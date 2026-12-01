# 2026-09-13 Runtime V2 AI Replay Before Commit

## Summary

A successful AI request could be sent again if its workbook result failed to commit or the worker crashed before saving it. Runtime V2 now journals dispatch and normalized responses, reuses recorded replies, and blocks automatic retries when the external outcome is unknown.

## Trigger And Root Cause

The user requested a fix for the remaining pre-commit replay risk after the downstream continuation change. A deterministic test made the runtime outbox write fail after a provider response, then redelivered the same job. Before the fix, the provider was called twice: the only replay guard checked completed workbook output.

## Fix

`runtime-v2/core.js` owns a tenant-scoped invocation journal inside the existing operation record. `ai-transport.js` claims it, fences dispatch, distinguishes safe rejection from unknown outcome, and reapplies stored responses. `ai/index.js` commits the dispatch marker before generation and records the normalized reply after existing usage accounting and before workbook application. Non-retryable errors update the cell immediately, even on the first job attempt.

Unknown outcomes produce a visible non-retryable cell error, preserving the original invocation for reconciliation. Recompute does not reset the journal. A late original response can resolve the error and continue dependents; stale results cannot overwrite a newer input.

See [the architecture decision](../architecture/2026-09-13-runtime-v2-ai-invocation-journal.md) for lifecycle, compatibility and recovery rules.

## Verification

- Reproduced two provider calls before the patch; the same rollback case now reuses one recorded answer.
- Passed all 113 Runtime V2 tests, including 19 new failure/recovery tests, and 18 reference runtime formula tests.
- Killed child workers with `SIGKILL` both before receipt persistence and during runtime application after the receipt committed; each scenario made exactly one local HTTP provider request.
- Exercised the production HTTP adapter against a local provider fixture, including a lost receipt commit acknowledgement, preflight rejection, HTTP 429, 408 and 503.
- Passed static checks, frontend build and cell-state typecheck. Documentation verification is recorded in the changelog.

## Follow-Up

Verify normal execution and provider-history reconciliation with the configured real provider before rollout. Stop older AI workers before introducing this handler; never roll back by deleting invocation journals or running an older retry implementation against unresolved operations. The guarantee is suppression of automatic duplicates, not automatic recovery of an unrecorded provider reply. Production and sustained-load checks were not run.

## Search Terms

Runtime V2, runtime_v2_ai_outcome_unknown, providerInvocation, providerInvocationVersion, duplicate AI request, SIGKILL, response journal, lost commit acknowledgement, pre-commit replay, 429, 408, 503
