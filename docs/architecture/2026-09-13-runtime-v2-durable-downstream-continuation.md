# 2026-09-13 Runtime V2 Durable Downstream Continuation

## Status

Accepted in the current checkout. Existing workbook rollout and production readiness gates remain in force.

## Context

The workbook client previously submitted cells sequentially and waited for each AI result before submitting the next cell. Closing the client could leave the rest of the chain unsubmitted. The server also discarded dependency edges on unsuccessful evaluation, and the application worker did not consume the V2 command queue.

## Decision

- Dependency edges describe authored references, including dependencies whose outputs are still pending. Source writes synchronize edges through the shared parser; waiting and failed evaluation preserve them.
- A known unfinished dependency produces `waiting`. A missing dependency or a failed dependency produces an explicit failure. Generated spill outputs can subsequently wake their authored dependents.
- A terminal node mutation and its `continue_dependents` command/outbox entry commit in the same PostgreSQL transaction. This covers scalar results, AI results and failures, artifact results and failures, and generated list/table outputs.
- Continuations are identified by scoped source identity, committed completion fingerprint, actor, and execution revision. They evaluate direct dependents only; they never recursively restart an upstream provider. Obsolete source completions cancel without applying stale results.
- Continuation admission runs when the command is consumed. A kill switch or exhausted quota can stop subsequent work without losing an already accepted provider result. Blocked commands remain available for explicit operator recovery.
- `runtime-v2/worker.js` consumes the persisted `runtime.formula` queue with leases and bounded idle/error backoff. It starts with enabled application workers, including the worker role in `server.js`. Queue polling claims durable commands; it does not inspect cells to invent repair work.
- Command processing renews leases for both inline HTTP execution and background workers. A second HTTP request cannot execute a command already owned by a worker. Compute routes return HTTP 202 for an accepted command without a dispatch result yet.
- The client submits the complete requested cell set once. Subsequent polling only reads projections and updates the display.
- AI job redelivery checks runtime truth before contacting the provider. A result already committed before a worker crash is reused; a stale operation is skipped. Duplicate result delivery and late failure delivery cannot replace a committed AI output.

## Consequences

No new database tables, external broker, service deployment, or production rollout is required. The execution revision advances to `runtime-v2-core-6` so older cached dispatch results do not replace new compute semantics.

Work continues after closing a browser only while the server/worker infrastructure remains available. Restarted workers recover expired leases. Stopping an entire local desktop runtime pauses execution until it starts again.

The current same-sheet formula support and 500-cell planning bound remain. A continuation limits fanout to 500 dependency edges; excess fanout is an explicit non-retryable command failure. Cross-sheet coverage, very large graphs, provider outage/capacity game days, and live-provider verification are separate work.

Pre-commit provider replay is now covered by the [AI invocation journal](./2026-09-13-runtime-v2-ai-invocation-journal.md): recorded replies are reused, and ambiguous requests are blocked from automatic resend. An unrecorded reply still requires provider retrieval or human reconciliation; this does not promise automatic recovery of every external result.

Recovery uses existing command retry/DLQ and projection rebuild controls. A code rollback should stop the new consumer first and preserve queued commands for a compatible worker; it must not silently switch V2-only workbooks to legacy authority.

## Verification

- Regression reproduced before the fix: a single submitted AI chain left dependent cells failed instead of waiting and had no autonomous continuation.
- PostgreSQL regressions cover a complete AI/pure/AI chain, two-input joins, generated spill dependencies, final failures, stale results/commands, duplicate delivery, outbox rollback, kill switches, and inline lease renewal.
- A child worker process was killed after claiming a continuation. A new process recovered its expired lease and advanced the dependent AI cell without client compute requests.
- A browser fixture used the real client adapter, API, PostgreSQL and worker with a gated mock provider. The originating tab was closed before provider completion; reopening and reading status showed all four cells completed, one compute request, and two provider calls.
- Existing Runtime V2 contract/access/authority tests, static checks, frontend build, cell-state typecheck, and reference runtime formula regressions were run. See the session postmortem for final verification status.
