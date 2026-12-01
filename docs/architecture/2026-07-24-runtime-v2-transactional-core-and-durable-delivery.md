# 2026-07-24 Runtime V2 Transactional Core And Durable Delivery

## Context

Runtime V2 is being introduced beside the existing workbook runtime. The legacy
workbook remains production authority while covered workbook cells are
shadow-written and compared against an isolated V2 graph.

The first implementation slice needs to prove four boundaries before expanding
to artifacts, conversations, virtual/mobile runs, schedules, and channels:

- authored source and runtime output have different owners;
- runtime mutation applies only against current source and dependency versions;
- delivery and worker attempts are durable but never become product truth;
- projections are passive and rebuildable.

## Decision

Runtime V2 uses the database as a transactional state machine and keeps the
following canonical ownership:

- `runtime_v2_authoring_cells` owns authored source and `sourceVersion`;
- `runtime_v2_nodes`, `runtime_v2_edges`, and `runtime_v2_operations` own
  execution state, dependency fingerprints, output identity, and effect
  identity;
- `runtime_v2_jobs` owns worker attempt, lease, heartbeat, timeout, and attempt
  result diagnostics only;
- `runtime_v2_commands` plus `runtime_v2_outbox` own durable command delivery;
- `runtime_v2_events` is append-only timeline/audit input;
- `runtime_v2_read_models` is projection-only and can be rebuilt from runtime
  nodes and operations.

Workbook-scoped mutations run in a database transaction under a workbook-sheet
advisory lock. Nested model operations join the active transaction. A queued
compute command captures the full planned source-version snapshot; a worker
cancels the command as superseded if any captured source changed before
execution.

Command claiming is an atomic compare-and-update. A current lease owner may
heartbeat or complete the attempt. Expired leases move through explicit
recovery into delayed retry with deterministic jitter, or into reason-coded
dead-letter state after the retry budget is exhausted. Projection rebuild is a
normal durable command and never replays provider or external effects.

The compatibility bridge is one-directional:

- legacy source may be shadow-written into V2;
- shadow compare and patch reads never enqueue, repair, or advance runtime;
- V2 projection patches never contain authored source;
- legacy remains default authority until an explicit later rollout gate.

AI value/list/table execution uses the existing durable Jobs transport as the
provider-attempt runner, but provider job completion is not product completion.
The result is accepted only by the verified V2 operation mutation. Generated
spill cells are owned by the source output version and are invalidated when that
version is no longer current.

The same ownership model now extends through delivery Stages 1-4:

- execution permits, retry budgets, provider-scoped circuit breakers, worker
  drain controls, and durable service cursors govern scale without changing
  product state;
- quota reservations are created before command acceptance, committed on
  completion, and released on terminal cancellation or dead letter;
- tenant, workspace, workbook, run, provider, credential-ref, and queue-family
  active limits are enforced at claim time;
- artifact content hashes include a private tenant dedupe scope, so equal
  private content in different tenants cannot resolve to the same artifact;
- package revisions and connector app versions are immutable; installations
  contain revision pins, scopes, credential refs, and webhook-secret refs but
  never credential values;
- package capability escalation can require an enterprise review before an
  installation pin advances;
- enterprise review policy can hold schedules and channel actions in
  `pending_approval`; only operator-scoped review endpoints can activate the
  schedule or enqueue the external effect;
- audit events are append-only and export to a tenant-scoped redacted NDJSON
  artifact;
- retention is a preview, immutable backup, short-lived approval, then
  terminal-only deletion workflow;
- restore drills rebuild projections from V2 truth and assert that external
  effect operations were not replayed;
- the schema registry owns versioned command, event, operation, package,
  connector, and webhook contracts;
- the developer sandbox runs formula, package, and mock-channel fixtures with
  credential-bearing fields rejected.

Production rollout remains explicit. A production allowlist does not grant
execution: the effective workbook/tenant rollout policy must also be
`execution`, the relevant queue family must be enabled, quota must be
available, enterprise capability policy must allow the action, and all active
limits and circuit breakers must admit the command.

## Consequences

- Worker or API restart cannot erase an accepted command.
- Duplicate delivery is safe because commands and operations use deterministic
  idempotency identities and mutation-time version verification.
- A stale provider result or stale queued command cannot overwrite newer
  authoring state.
- Reads can lag without causing execution and projections can be deleted and
  rebuilt.
- The outbox can later publish to JetStream, RabbitMQ, SQS, or another broker
  without changing runtime product truth.
- Legacy rollback is immediate: stop calling `/api/v2`; no legacy runtime data
  has been replaced.
- Canonical cell, projection, rollout, operation, run, schedule, package,
  connector, artifact-cache, quota, and audit identities include tenant and
  workspace ownership. Request body fields cannot override trusted auth tenant
  or workspace claims.
- Legacy remains the default authority. Runtime V2 can be disabled globally,
  by queue family, or per workbook without deleting V2 state or changing legacy
  routes.

## Verification

- Shared dependency-parser fixtures cover explicit mentions, quoted text, and
  ranges.
- Runtime V2 access tests cover actor/tenant/workbook scoping, operator paths,
  and production allowlisting.
- PostgreSQL integration tests cover transactional source mutation, pure
  formulas, AI verified apply, stale-result rejection, control outcomes,
  list/table spill ownership, and authored-cell spill conflicts.
- A seeded legacy workbook passes passive shadow compare after V2 compute, and
  its persisted legacy workbook/runtimeWorkbook remain unchanged.
- Durable transport tests cover transactional outbox creation, atomic claim,
  heartbeat ownership, persisted attempts, expired-lease retry, retry-budget
  DLQ, source-snapshot supersession, idempotent completion, and projection
  rebuild from runtime truth.
- Scale tests model 10,000 mixed operations and assert tenant, workbook, run,
  provider, credential, and queue-family maxima.
- Enterprise tests cover quota rejection before execution, cost commit,
  service IAM denial, schema compatibility, audit redaction/export,
  backed-up terminal retention, effect-safe restore, package approval and
  rollback, schedule/channel effect approval gates, connector secret-ref
  rotation/webhook verification/uninstall cleanup, and credential-free
  sandbox execution.
- The opt-in reference runtime formula regression covers the portable
  text/file/AI/LISTAI/PDF/IMAGE/VIDEO/WEBSITE package and continues to pass.

## Production Evidence Still Required

Repository implementation is not evidence of a real infrastructure failover.
Before broad production authority moves to Runtime V2, operators must record
environment-specific game-day evidence for broker restart, database failover,
artifact-store outage, provider outage, projection backlog, quota exhaustion,
and a sustained 10k surge. The target posture is RPO 15 minutes and RTO 60
minutes unless a stricter business tier overrides it. Each drill must preserve
the invariant that projection rebuild and delivery replay do not replay
external effects.
