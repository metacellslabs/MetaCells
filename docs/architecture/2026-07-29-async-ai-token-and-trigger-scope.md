# 2026-07-29 Async AI Token And Trigger Scope

## Status

Accepted.

## Context

Async formula execution had two forms of dependency data: compact direct prompt dependencies used by durable jobs and the full dependency collector snapshot persisted on the runtime cell. Treating them as interchangeable produced different run-token signatures. Explicit downstream refreshes also propagated manual/force intent into recursive upstream evaluation.

## Decision

Async AI execution preserves these invariants:

1. The run token is built from the same full dependency snapshot used for the source cell's runtime fingerprint.
2. Durable job payloads retain compact direct prompt dependencies; token-only dependency snapshots are consumed before queue metadata is returned.
3. Applying a provider result preserves the accepted dependency fingerprint and never decreases a compatible current dependency version.
4. When compute has explicit target cells, manual and force-refresh intent applies only to those cells. Recursive upstream evaluation uses normal reuse and freshness rules.

## Consequences

No persisted schema migration is required. Existing jobs keep their direct dependency payload shape. Formula enqueue paths must continue to pass the collector snapshot separately for token construction, and new async formula kinds must follow the same boundary.

Targeted refresh no longer means “refresh the complete recursive AI chain.” Workflows that intentionally need a full chain refresh must explicitly target the required cells or use the full-workbook policy.

## Verification

- Unit coverage verifies compact payload versus transitive token dependencies, monotonic result-apply tokens, and explicit trigger scoping.
- All 48 runtime workbook merge tests and all 18 reference runtime formula regressions pass.
- Live authenticated value and list formulas resolve with matching client/server runtime state.

## Follow-Up

Add a server integration regression for an explicit downstream target with a resolved AI upstream dependency.
