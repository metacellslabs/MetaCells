# 2026-07-24 Portable AI Payload Database Coupling

## Summary

The reference runtime-formula regression failed because portable AI queue
payload construction attempted an active-job lookup while no PostgreSQL
connection existed. The builder now treats only the explicit
database-not-connected state as an offline contract-test condition and
continues to surface all real query and database errors.

## Trigger

The opt-in reference runtime-formula regression failed in
`virtual-formula-ai-queue-snapshot.test.mjs` with `Postgres database not
connected. Call connectToDatabase() first.`

## Impact

Self-contained virtual formula/package payload construction could not run in an
offline SDK/test context even though the portable snapshot contained everything
needed to build the provider request. Connected app and worker runtimes were not
observed failing.

## Root Cause

`findActiveAIJobForPromptDependencies` in `imports/api/ai/index.js` acquired the
Jobs model unconditionally. The active dependency-job guard is runtime
diagnostic state, but the portable payload builder is also a pure developer
contract used without a database.

## Fix

The active-job lookup now catches only the exact
`Postgres database not connected` initialization error and returns no active
job for the offline builder. Any connected-database query failure, timeout, or
outage is still rethrown.

## Verification

- Reference runtime-formula regression: 18/18 passed.
- Runtime V2/parser/spill regression: 70/70 passed.
- `npm run check` passed.

## Follow-Ups

Keep database-backed job visibility out of pure portable snapshot construction
unless the contract explicitly supplies a connected runtime/job-store adapter.

## Search Terms

portable snapshot, virtual formula, AI queue payload, active dependency job,
Postgres database not connected, `findActiveAIJobForPromptDependencies`
