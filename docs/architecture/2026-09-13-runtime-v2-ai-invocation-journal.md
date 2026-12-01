# 2026-09-13 Runtime V2 AI Invocation Journal

## Status

Accepted in the current checkout for workbook Runtime V2 text, list and table AI operations. No production rollout was performed.

## Context

Checking only a completed runtime result cannot prevent another paid provider request when a worker dies after the provider executes but before the runtime transaction commits. The deterministic regression reproduced two provider calls after a failed outbox write. The existing provider adapters have no verified provider-side idempotent replay contract.

## Decision

- Keep a durable `providerInvocation` journal on the existing, tenant-owned `runtime_v2_operations` document. Validate source version, dependency fingerprint and current operation before claiming and immediately before dispatch. Do not change operation identity to bypass the journal.
- Atomically claim `prepared` with a unique worker token and a 210-second deadline. Commit `started` before the generation HTTP request. No network work runs inside the database transaction.
- A concurrent delivery defers through the existing durable job queue for at most 15 seconds per delivery. An expired `prepared` claim can be replaced, fencing its old worker before dispatch. An expired `started` claim cannot authorize another request.
- Store the normalized reply in a separate transaction as `received`, before applying it to the workbook. Store content and provider/model identifiers only; credentials, headers and raw provider payloads do not enter the journal. Preserve the existing usage-accounting-before-result order.
- Replay a `received` reply through the existing version-guarded runtime result application. Result and downstream continuation still commit together. A lost receipt commit acknowledgement is checked against persisted truth.
- Retry only failures before dispatch or an explicit HTTP rejection. HTTP 429 remains retryable within the existing job budget; other definite 4xx rejections are terminal. HTTP 408, 5xx, connection loss, invalid response bodies and expired dispatched attempts are ambiguous.
- An ambiguous invocation becomes `unknown`. Its cell ends with `failed`, code `runtime_v2_ai_outcome_unknown`, and `retryable: false`, so the UI displays a diagnostic and client observation terminates. Dependent cells receive the normal failure continuation. This describes failed automatic execution, not proof that the provider failed.
- Unchanged recomputation and job requeue cannot clear this fence. A late response from the original invocation may still be recorded and applied if its source and dependencies remain current; downstream cells then resume. An explicitly edited input creates a new operation.
- New jobs carry `providerInvocationVersion: 1`. A redelivered older job without a journal is treated as uncertain because its previous dispatch cannot be reconstructed.

## Consequences

This guarantees that automatic recovery does not resend an ambiguous generation request through this adapter. It does not guarantee that every provider result can be recovered. A provider that cannot retrieve or deduplicate an accepted request requires human reconciliation after an unrecorded reply. Even a crash immediately after committing `started` but before sending may conservatively require review.

The journal uses the existing runtime store and operation retention/ownership boundary; no table migration is needed. Deploy compatible workers together: stop or drain older AI workers before enabling the new handler. During rollback, stop AI execution and retain journal records; older code does not honor these fences. This change does not alter legacy AI/media/channel job semantics or add a provider retrieval API.

For a recorded reply whose automatic application exhausted retries, an operator can requeue the existing durable job through `requeueDurableJob`; the reply is reused. For `unknown`, inspect the exact operation and provider history first. Apply an independently recovered response only through the guarded result-application path. Requeue alone intentionally does not resend. A deliberate new input may incur another provider charge and should follow reconciliation.

## Alternatives Considered

An arbitrary idempotency header without a documented provider guarantee cannot close the failure window. Holding a database transaction across the HTTP request cannot atomically commit an external provider effect. Blindly retrying after lease expiry recreates the duplicate request.

## Verification

Passed 19 focused PostgreSQL regressions and 94 existing Runtime V2 tests, plus 18 reference formula regressions. Tests cover runtime/outbox rollback, journal persistence failure, lost receipt acknowledgement, concurrent deliveries, preflight fencing, tenant boundaries, legacy delivery, explicit rejection, ambiguous HTTP outcomes, late responses and downstream recovery. Two child-process tests issue one local HTTP provider request and use `SIGKILL` before or after receipt persistence; restart never sends a second request. The production HTTP adapter is also exercised against a local fixture.

Static checks, frontend build and cell-state typecheck passed. Real-provider recovery capabilities, production deployment and sustained-load behavior were not exercised.
