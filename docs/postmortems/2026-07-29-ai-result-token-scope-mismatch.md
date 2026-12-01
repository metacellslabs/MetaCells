# 2026-07-29 AI Result Token Scope Mismatch

## Summary

AI value and list cells completed their provider calls but remained pending because the queued run token and the persisted runtime cell described different dependency snapshots. Direct result apply, dependency-token construction, and explicit-target refresh scoping now share stable invariants.

## Trigger

A local dependency chain was recomputed through explicit AI value and list targets. The provider returned valid outputs, but the worker reported that the result did not persist to the source cell.

## Impact

- Current provider results could be rejected as stale with `dependency-signature-mismatch`.
- AI value cells could return to pending after briefly resolving.
- AI list source cells could remain pending even when their generated spill rows had been written.
- Refreshing one downstream AI cell could unnecessarily rerun an already-resolved upstream AI cell and create a completion race.

## Root Cause

Three boundaries disagreed about the current run:

1. The queued run token was built from direct prompt dependencies, while compute persisted the dependency collector's full transitive snapshot.
2. Direct AI result application could reduce the dependency token to the source version instead of preserving the accepted or newer current token.
3. `forceRefreshAI` and `manualTriggerAI` propagated through recursive evaluation, so an explicit downstream target also refreshed upstream AI formulas.

The provider was healthy; authoritative result application rejected or immediately invalidated its correct output.

## Fix

- `FormulaEngine.buildAsyncCellQueueMeta` now signs the dependency collector snapshot while retaining direct prompt dependencies in the durable job payload.
- ASK, list, and table enqueue paths provide the token-only dependency snapshot without expanding the transport payload.
- AI result application preserves the accepted dependency fingerprint and the highest compatible current dependency version.
- Explicit AI trigger flags are scoped to the requested cell; recursive upstream evaluation reuses normal resolved behavior.
- Runtime writes use revision guards so a concurrent runtime mutation cannot be silently overwritten.

## Verification

- `node --test tests/runtime-workbook-merge.test.mjs` passed all 48 tests.
- `node --test tests/ai-formula-async-detection.test.mjs tests/ai-service-queue-meta.test.mjs` passed all 12 tests.
- The reference runtime formula regression passed all 18 tests.
- Authenticated local browser checks confirmed matching client/server resolved state for an AI value cell and an AI list source with all 10 generated rows.

## Follow-Ups

- Add an integration test that explicitly refreshes a downstream AI target while its upstream AI dependency is resolved, then asserts the upstream job is not restarted.
- Keep direct job payload dependencies and token-only dependency snapshots as separate contracts.

## Search Terms

AI result did not persist to source cell, dependency-signature-mismatch, transitive dependency snapshot, direct prompt dependencies, explicit AI target, forceRefreshAI, manualTriggerAI, AI list spill
