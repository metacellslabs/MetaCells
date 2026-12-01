# 2026-07-01 Runtime V2 Queues And Operability

Reference document extracted from the Runtime V2 core blueprint. It owns command/event concepts, queue families, durable delays, MicroMQ/RabbitMQ applicability, production operability, stress model, observability, health, disaster recovery, and rollout mechanics.

## Queue And Event Model

Runtime V2 has two durable message concepts:

`command`

An intent to do work. Commands are claimed by one service and are idempotent.
Examples:

- `runtime.node.evaluate`;
- `operation.execute.ai`;
- `operation.execute.artifact`;
- `virtual_run.advance`;
- `schedule.materialize_due_occurrence`;
- `conversation.apply_response`;
- `projection.rebuild_owner`.

`event`

A committed fact. Events are append-only and can fan out to projections or
follow-up planners. Examples:

- `source.changed`;
- `runtime.node.resolved`;
- `runtime.node.failed`;
- `operation.completed`;
- `artifact.materialized`;
- `channel.event.received`;
- `conversation.responded`;
- `schedule.occurrence.due`.

Commands may be retried. Events are facts and should not be mutated. Consumers
track durable cursors so event handling is idempotent.

### Queue Families

Runtime V2 should use explicit queue families instead of one generic background
bucket:

- `runtime.graph`: dependency updates, stale propagation, planning;
- `runtime.formula`: pure/local evaluation;
- `runtime.ai`: AI text/list/table/brainstorm provider calls;
- `runtime.artifacts`: media/document/website/file generation;
- `runtime.channels`: channel actions and event ingestion;
- `runtime.conversations`: human response application;
- `runtime.virtual`: virtual formula run advancement;
- `runtime.mobile`: mobile-installed run orchestration;
- `runtime.schedules`: due occurrence materialization;
- `runtime.projections`: read-model rebuilds and websocket patch projection;
- `runtime.maintenance`: explicit repair/backfill/compaction tasks.

Each family should have dead-letter handling, retry policy, concurrency limits,
and idempotency key rules. Provider queues should also have provider-specific
rate limits and circuit breakers.

### Delays, Timeouts, And Backoff

Core runtime delays must be represented as durable queue metadata:

- `notBeforeAt` for delayed commands;
- broker delayed delivery where available;
- lease expiration for worker failure;
- retry policy with persisted attempt count and next attempt time;
- schedule occurrence rows for cron/one-time schedules.

Stage 0 implements this for compute commands with command rows that can be
`queued`, `running`, `completed`, `failed`, `canceled`, or `dead_lettered`.
Workers claim only due queued commands or expired running leases. Canceled and
dead-lettered commands are terminal for automatic processing; an explicit retry
command is required to move them back to `queued`.

`setTimeout`, `setInterval`, in-memory sleeps, and local polling loops are not
valid mechanisms for core progress because they disappear on restart and cannot
be observed or scaled.

Allowed timer uses:

- UI debounce and animation;
- request timeout/abort controllers;
- websocket heartbeat;
- broker/worker heartbeat implementation;
- local development mock delays;
- short provider polling inside a single claimed operation when the provider has
  no webhook and the operation lease/timeout remains durable.

Disallowed timer uses:

- advancing a virtual formula run;
- retrying a failed node;
- completing a schedule occurrence;
- polling mobile status to repair state;
- waiting for an upstream AI/media result outside the operation graph;
- recomputing a stale workbook cell after a local delay;
- hiding missing queue messages with a fallback `setTimeout`.

When a provider requires polling, the preferred model is one of:

1. a provider callback/webhook emits an event;
2. a durable follow-up command with `notBeforeAt` checks provider status;
3. a single worker claim performs bounded polling while heartbeating the durable
   operation lease.

### MicroMQ/RabbitMQ Applicability

Frameworks such as `micromq/micromq` are applicable as inspiration for gateway
and AMQP-based service routing, but not as the Runtime V2 architecture itself.

Useful concepts:

- gateway entry point that routes external HTTP requests to service commands;
- AMQP/RabbitMQ transport for internal service messages;
- service handlers with middleware-like validation and observability;
- Prometheus-style service metrics.

Where it fits:

- Stage 0: do not adopt a microservice framework. Use the idea only: one
  `api-control` gateway and internal handler modules.
- Stage 1: RabbitMQ/AMQP can be one durable transport option for queue families,
  equivalent in role to SQS/NATS/JetStream.
- Stage 2+: service routing can follow the gateway + message-handler pattern
  after command/event schemas are stable.

Where it does not fit:

- RPC-first service calls cannot own runtime progress.
- Broker delivery cannot be product state.
- Framework-level retries cannot replace operation idempotency and runtime
  mutation verification.
- Service-to-service request/response chains cannot replace durable
  command/event flow for AI, artifacts, virtual runs, schedules, or channels.

Runtime V2 may use a MicroMQ-like transport layer only under this constraint:

```text
gateway/routing framework = delivery and handler ergonomics
runtime graph + operation ledger + events = product truth
```

## Production Operability Model

Runtime V2 must be operable before it is fully decomposed. Each service and
queue family has a production contract from the first implementation slice.

### Partitioning And Ordering

Use stable partition keys to avoid global locks:

- authoring and workbook graph commands: `tenantId + sheetDocumentId`;
- runtime node commands: `tenantId + ownerId + nodeId`;
- virtual/mobile run commands: `tenantId + runId`;
- schedule materialization: `tenantId + scheduleId`;
- channel events: `tenantId + channelId + providerEventCursor`;
- projections: `tenantId + projectionOwnerId`;
- maintenance/backfill: explicit shard id.

Ordering is guaranteed only within the partition that owns the invariant. The
system should not require total ordering across a tenant.

### SLOs And Backpressure

Define SLOs per surface:

- source edit to visible pure formula projection;
- AI operation accepted latency;
- provider result apply latency after provider completion;
- scheduled occurrence materialization latency;
- mobile status freshness;
- action request visibility latency;
- projection rebuild latency.

Backpressure controls:

- max active operations per tenant/workbook/run;
- max provider calls per tenant/provider/model;
- max artifact/media generations per tenant;
- queue depth and age thresholds;
- pause/shed policy for non-critical projection rebuilds;
- explicit degraded mode when providers, broker, search, or artifact storage are
  unhealthy.

### 10k Concurrent Work Stress Model

Runtime V2 must assume that 10,000 operations can be accepted at once across
AI, artifacts, channels, mobile runs, schedules, and projections. Under that
load, the system should degrade by delaying and shedding non-critical work, not
by multiplying commands.

The first failure surfaces to protect are:

1. **Status/projection fanout**: mobile polling, workbook patches, operation
   timelines, run history, and websocket delivery can create more load than the
   operations themselves if reads repair, reconcile, enqueue, or write one row
   per tiny state change.
2. **Provider throttling**: AI, video, image, music, channel, and search
   providers will return rate limits, timeouts, and partial failures before the
   database should fail.
3. **Runtime mutation contention**: many workers can attempt to apply results
   to the same workbook/run/graph owner, causing optimistic lock conflicts,
   stale source versions, and repeated invalidation waves.
4. **List/table spill fanout**: one resolved AI list/table source can create
   many generated nodes and downstream recompute/projection events.
5. **Artifact storage pressure**: generated media, websites, thumbnails,
   previews, and signed URLs can saturate storage and CPU-heavy conversion.
6. **Retry/DLQ/log amplification**: every failed attempt can multiply
   operation events, job rows, logs, metrics, and dead-letter entries.

Mandatory concurrency controls:

- **Per-owner active limits**: cap active operations by tenant, workspace,
  workbook, run, node, provider, credential, and operation kind.
- **Partition-local ordering**: commands for a single workbook/run/node use the
  owning partition key, while unrelated owners can proceed in parallel.
- **Single active execution owner**: a runtime node or run step may have one
  current active operation for a given canonical fingerprint. A virtual/mobile
  run may have one active `advance` command under lease.
- **Retry budgets**: retries consume tenant/provider/operation-kind budget.
  Exhaustion moves the operation to delayed/degraded/DLQ instead of immediate
  requeue.
- **Exponential backoff with jitter**: retry schedules must not align across
  thousands of operations. Provider `Retry-After` and circuit-breaker state
  override local retry timing.
- **Circuit breakers**: provider/channel/storage/search failures pause new
  execution for that capability and leave operations in explicit delayed or
  degraded states.
- **Projection coalescing**: multiple runtime mutations for one owner are
  batched into bounded projection windows. Projection lag never triggers
  execution.
- **Priority classes**: foreground/manual user actions outrank background
  projection rebuilds, optional thumbnails, maintenance, and retries that have
  already consumed budget.
- **Payload/log sampling**: high-volume failures store structured reason codes
  and redacted payload refs, not repeated raw payload/log blobs.

Storm patterns that must be impossible by design:

- Status/read polling creates `advance`, repair, reconcile, or provider
  commands.
- Projection lag creates runtime work.
- A completed job is treated as active work or as final product state.
- A provider rate-limit response creates immediate synchronized retries.
- Optional thumbnail/preview failure retries the whole artifact generation.
- A stale operation result retries forever after source/dependency mismatch.
- DLQ cleanup runs without operator approval and backup/export.

Stress-readiness gates:

- 10,000 accepted mixed operations produce bounded active provider calls under
  configured tenant/provider limits.
- Aggressive polling of 10,000 mobile/status reads creates zero runtime
  commands.
- Restarting all workers during 10,000 leased jobs causes retries without
  duplicate external effects.
- A provider-wide outage opens the circuit breaker, delays new work, and avoids
  synchronized retry spikes.
- Projection workers falling behind increase projection lag metrics and batch
  output, but never enqueue runtime progress.
- A large AI list/table spill invalidates and projects by owner-batched events,
  not one unbounded cascade per generated cell.

### Observability Contract

Every command, event, operation, job, provider call, mutation, and projection
uses one trace chain:

```text
traceId -> tenantId -> ownerId -> nodeId -> operationId -> jobId -> providerRequestId -> mutationId -> projectionId
```

Required observability:

- structured logs with the trace chain;
- metrics per service and queue family;
- queue depth, oldest message age, attempts, retries, dead letters;
- operation duration by kind/provider;
- mutation conflicts and supersede counts;
- projection lag by owner;
- provider rate-limit and circuit-breaker metrics;
- audit event search by tenant/workbook/run/cell.

User/operator tooling should answer one question quickly: "why is this cell or
run not done yet?"

### Health, Readiness, And Shutdown

Each deployable service exposes:

- liveness: process is alive;
- readiness: can reach required stores/broker and claim work;
- drain mode: stop claiming new work, finish or release leases;
- startup recovery: resume from durable cursors and broker leases;
- graceful shutdown: heartbeat stops only after claim release or completion.

Workers must be restart-safe while executing any operation. A crash may cause a
retry, but it must not create duplicate external effects when the provider
supports idempotency.

### Disaster Recovery And Replay

Runtime V2 keeps enough durable history to rebuild projections and explain
execution:

- append-only runtime events retained by policy;
- operation ledger retained by policy;
- artifact/payload refs with integrity checks;
- projection rebuild commands;
- owner-scoped replay for one workbook/run/schedule;
- tenant-scoped backfill for migrations;
- checksum/parity checks between runtime graph and projections.

Replay re-emits projections and deterministic planning where safe. It does not
replay external effects unless an explicit compensated operation supports it.

### Deployment And Rollback

Rollout gates:

1. schema deployed but unused;
2. shadow commands/events written;
3. shadow compare dashboard clean for selected workbooks/runs;
4. read models switched for low-risk surfaces;
5. execution switched per queue family and tenant allowlist;
6. legacy writes disabled only after rollback path is proven.

Rollback must be possible per tenant/workbook/run while legacy compatibility is
enabled. Long-running operations created before rollback must finish through the
runtime owner that claimed them, or be explicitly cancelled/superseded.
