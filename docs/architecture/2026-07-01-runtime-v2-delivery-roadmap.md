# 2026-07-01 Runtime V2 Delivery Roadmap

Reference document extracted from the Runtime V2 core blueprint. It owns the staged implementation roadmap from Runtime Core MVP to enterprise platform, the compatibility bridge, and follow-up implementation slices.

## Implementation Status (2026-07-24)

The repository implementation for Stages 0-4 is complete behind the isolated
`/api/v2` boundary. The implementation decision and verification evidence are
recorded in
`2026-07-24-runtime-v2-transactional-core-and-durable-delivery.md`.

The unchecked production work is environmental rollout evidence, not another
runtime architecture stage: broker restart, database failover, artifact-store
and provider outage, projection backlog, quota exhaustion, worker crash storm,
and sustained 10k game days must be executed in the target environment before
Runtime V2 becomes production authority. Legacy remains the default authority
until that evidence exists and rollout is explicitly changed to `execution`.

## Runtime Core First Delivery Plan

Runtime V2 should be built as a staged architecture. The first milestone is not
"enterprise microservices"; it is a small runtime core that proves the data
model, mutation path, operations, and projections are correct for real users.
Each later stage splits deployment and adds controls only after the underlying
contracts are stable.

### Stage 0. Runtime Core MVP For 10 Users

Goal: make the new runtime primitive work end-to-end for a small allowlisted
group without carrying legacy authority into the new core.

Deployment shape:

- one web/API process;
- one worker process or the same process in local/dev mode;
- Postgres-backed runtime tables;
- optional in-database `runtime_commands` outbox instead of full broker
  dependency;
- legacy runtime still active for non-allowlisted workbooks.

Build first:

- `runtime_nodes`, `runtime_edges`, `runtime_operations`,
  `runtime_events`, `runtime_read_models`;
- graph mutation transaction with `sourceVersion`, `dependencyFingerprint`,
  `outputVersion`, `state`, `outputRef`;
- shared parser/mention dependency collector;
- pure formula execution;
- AI value cell operation with verified runtime apply;
- generated list/table spill ownership by source output version;
- workbook patch read model for selected cells;
- operation timeline for debugging;
- compatibility bridge that can shadow-write and shadow-compare.

Queues at this stage:

- `runtime.graph` can be synchronous or outbox-backed;
- `runtime.formula` can be synchronous for pure formulas;
- `runtime.ai` must be durable enough to survive restart;
- `runtime.projections` can run inline after committed mutation for the MVP,
  but must use the same projection handler that later becomes queued.

Explicitly defer:

- separate deployable microservices;
- channel connectors;
- mobile installed runs;
- schedules;
- Hub package execution;
- enterprise quota/cost/IAM controls beyond tenant/workbook allowlist;
- public platform APIs.

MVP exit gates:

- source edit -> dependency update -> runtime node mutation -> projection works
  for pure formulas and AI value cells;
- AI job completion never marks a node resolved without verified mutation;
- skipped/control outcomes never become output/cache values;
- stale AI result cannot overwrite newer source;
- list/table spill cells are unavailable when source is stale/pending;
- read/status endpoints do not enqueue or repair;
- one seeded workbook passes shadow compare against legacy for covered cells.

### Stage 1. Small-Team Runtime With Durable Queues

Goal: support a small internal team or beta group where operations survive
restarts and failures are visible without manual DB inspection.

Deployment shape:

- web/API process;
- worker process split by handler modules but still one deployable worker;
- durable broker or durable outbox with leases and `notBeforeAt`;
- projection handler can be queued;
- artifact/payload store used for long text and generated artifacts.

Add components:

- `runtime_jobs` as worker-attempt transport;
- command leases, heartbeat, retry, timeout, DLQ;
- `runtime.artifacts` for `IMAGE`, `PDF`, `DOCX`, `XLS`, `WEBSITE` minimal
  artifact generation;
- manual generated media cache reuse;
- `runtime.conversations` for `CONFIRM` basic approval state;
- projection rebuild command for one workbook/run;
- basic admin/debug view for operation/node timeline.

Queue families active:

- `runtime.graph`;
- `runtime.formula`;
- `runtime.ai`;
- `runtime.artifacts`;
- `runtime.conversations`;
- `runtime.projections`;
- `runtime.maintenance` for explicit one-owner repair/backfill only.

Stage 1 exit gates:

- worker restart during AI/artifact job causes retry without duplicate external
  effect;
- DLQ is visible and reason-coded;
- projection can be rebuilt from source-of-truth stores;
- manual artifact recompute does not flicker or lose resolved output;
- approval request executes deferred action at most once when enabled;
- no queue family depends on `setTimeout` for core progress.

### Stage 2. Product Beta: Virtual, Mobile, Schedules, Channels

Goal: cover the full product model for real workflows while keeping deployment
small enough to operate.

Deployment shape:

- web/API;
- worker deployable with queue-family concurrency controls;
- optional split workers for AI/media if provider load justifies it;
- broker-backed delayed commands for schedules/provider polling;
- projection and notification handlers can remain together.

Add components:

- `virtual-run-service` handlers for package revision-bound runs;
- `mobile-run-service` handlers and projection-only mobile status;
- `scheduler-service` due occurrence materialization;
- initial `channel-service` for allowlisted connectors;
- package export with prompt-mentioned dependencies, resource bindings, and
  capability manifest;
- output projection for multi-output virtual formula runs;
- status language contract for workbook/mobile UI.

Queue families active:

- all Stage 1 queues;
- `runtime.virtual`;
- `runtime.mobile`;
- `runtime.schedules`;
- `runtime.channels`;
- `runtime.notifications` can still be a projection sub-handler unless push
  load requires a split.

Stage 2 exit gates:

- mobile status polling creates zero runtime commands;
- one active advance command per virtual/mobile run;
- package run includes prompt-mentioned dependencies and materializes all
  outputs;
- schedule target does not depend on temporary sheets;
- channel actions use credential refs and idempotency keys;
- package install preview shows capability/resource requirements;
- concurrent source/formula-bar/AI-mode/attachment edits do not lose user input.

### Stage 3. Scale Runtime: 1k To 10k Concurrent Operations

Goal: prove the runtime can scale by queue family without changing product
semantics.

Deployment shape:

- web/API;
- `runtime-coordinator` worker group for graph/planner/formula;
- AI worker pool;
- artifact/media worker pool;
- automation worker pool for virtual/mobile/schedules;
- projection/notification worker pool;
- channel worker pool if connector volume warrants it.

Add components:

- per-tenant/workbook/run/provider/credential active limits;
- retry budgets and jittered backoff;
- circuit breakers per provider/channel/storage/search capability;
- projection coalescing windows and owner-batched patches;
- hot-partition and noisy-neighbor dashboards;
- kill switches by tenant/provider/queue family/workbook/run;
- cost attribution events for AI/media/channel/artifact operations.

Queue families active:

- `runtime.graph`;
- `runtime.formula`;
- `runtime.ai`;
- `runtime.artifacts`;
- `runtime.channels`;
- `runtime.conversations`;
- `runtime.virtual`;
- `runtime.mobile`;
- `runtime.schedules`;
- `runtime.projections`;
- `runtime.notifications`;
- `runtime.maintenance`.

Stage 3 exit gates:

- 10,000 mixed queued operations respect configured active limits;
- provider outage opens circuit breaker and avoids synchronized retry spikes;
- projection backlog increases lag metrics but never enqueues runtime work;
- worker crash storm retries without duplicate external effects;
- large AI list/table spill projects by owner-batched events;
- aggressive polling creates no commands and cannot increase active operations.

### Stage 4. Enterprise-Grade Runtime Platform

Goal: make Runtime V2 safe for enterprise workspaces, public packages, external
integrations, and operational audits.

Deployment shape:

- service groups can split along ownership and load:
  `api-control`, `runtime-coordinator`, `effect-workers`,
  `conversation-service`, `automation-service`, `projection-service`,
  `notification-service`;
- separate worker pools per high-volume provider/media/channel where needed;
- regional/DR posture defined by business tier;
- enterprise admin/control plane for policy, audit, quotas, retention, and
  package governance.

Add components:

- service IAM matrix and least-privilege service identities;
- quota and budget service;
- audit export and retention controls;
- schema registry for commands/events/packages/connectors/webhooks;
- poison-message quarantine;
- restore drills and RPO/RTO targets;
- package lifecycle controls: install pins, release notes, capability diff,
  update preview, rollback, deprecation;
- review policies for high-risk automations and capability escalation;
- connector app model with scopes, installation owner, webhook verification,
  secret rotation, and uninstall cleanup;
- developer sandbox and contract fixtures for formulas, packages, channels.

Enterprise exit gates:

- game days pass for provider outage, broker restart, DB failover, artifact
  outage, projection backlog, tenant quota exhaustion, and 10k surge;
- tenant/provider/workbook kill switches pause new work without global downtime;
- restore drill rebuilds one workbook/run without replaying external effects;
- package capability escalation requires approval;
- enterprise admins can enforce provider/channel/package/public-share policies;
- audit export contains actor, target, action, manifest diff where applicable,
  operation id, source revision, and timestamp.

### Component And Queue Split By Stage

| Component/service | Stage 0 MVP | Stage 1 small-team | Stage 2 product beta | Stage 3 scale | Stage 4 enterprise |
| --- | --- | --- | --- | --- | --- |
| `api-control` | same web process | same web process | same web process | web/API group | deployable service group |
| `runtime-coordinator` | module in web/worker | worker module | worker module | dedicated worker group | deployable service group |
| `formula-service` | coordinator module | worker module | worker module | coordinator worker | coordinator service module |
| `operation-service` | module + DB ledger | worker module | worker module | coordinator/effect boundary | service-owned operation control |
| `ai-service` | durable AI handler | worker handler | AI worker handler | AI worker pool | provider-specific pools if needed |
| `artifact-service` | defer/minimal | worker handler | media handler | artifact/media pool | media service/pools |
| `conversation-service` | defer | basic approval handler | approval/conversation handler | own queue family | deployable service if needed |
| `virtual-run-service` | defer | defer | worker handler | automation pool | automation service |
| `mobile-run-service` | defer | defer | projection/read + run handler | automation pool | automation service |
| `scheduler-service` | defer | defer/minimal | due occurrence handler | automation pool | automation service |
| `channel-service` | defer | defer/minimal | allowlisted connectors | channel worker pool | connector/app platform |
| `projection-service` | inline handler | queued handler | queued handler | projection pool | deployable service group |
| `notification-service` | existing delivery | existing/inline | projection sub-handler | notification pool if needed | deployable if load requires |
| `cache-service` | simple fingerprint lookup | shared module | shared module | cache owner module | policy-governed cache service |
| `quota/cost service` | allowlist only | basic counters | soft limits | enforced budgets | enterprise control plane |
| `schema registry` | static fixtures | static fixtures | manifests for packages | versioned schemas | platform contract surface |

| Queue family | Stage 0 MVP | Stage 1 small-team | Stage 2 product beta | Stage 3 scale | Stage 4 enterprise |
| --- | --- | --- | --- | --- | --- |
| `runtime.graph` | sync/outbox | durable | durable | partitioned worker pool | service-owned |
| `runtime.formula` | sync | durable optional | durable | partitioned worker pool | service-owned |
| `runtime.ai` | durable required | durable | durable | provider-limited pool | provider policy/budget aware |
| `runtime.artifacts` | defer/minimal | durable | durable | media pool | policy/budget aware |
| `runtime.channels` | defer | defer/minimal | durable allowlist | connector pool | app/install governed |
| `runtime.conversations` | defer | durable basic | durable | own queue family | service-owned |
| `runtime.virtual` | defer | defer | durable | automation pool | service-owned |
| `runtime.mobile` | defer | defer | durable/projection-only status | automation pool | service-owned |
| `runtime.schedules` | defer | defer/minimal | durable delayed commands | automation pool | service-owned |
| `runtime.projections` | inline | durable | durable | coalesced projection pool | service-owned |
| `runtime.notifications` | existing | existing | optional | separate if needed | service-owned if load requires |
| `runtime.maintenance` | manual scripts only | explicit one-owner tasks | explicit tasks | sharded maintenance | audited/backed-up operations |

## Compatibility Bridge

Runtime V2 should be introduced behind a bridge rather than by replacing all
legacy paths at once.

### Phase 1. Shadow Write

For selected workbooks and virtual/mobile runs:

- legacy runtime remains active;
- Runtime V2 graph is written in parallel;
- no UI reads from V2 by default;
- every runtime mutation records legacy and V2 fingerprints for comparison.

### Phase 2. Shadow Compare

Compare:

- cell state;
- output value/artifact identity;
- dependency fingerprint;
- generated spill ranges;
- operation/job count;
- websocket patch targets;
- mobile run status;
- action requests;
- schedule records.

Any mismatch should point to the owner, node, source version, dependency
fingerprint, and operation id.

### Phase 3. Read Switch For Safe Surfaces

Switch low-risk read models first:

- operation timeline;
- mobile run status summaries;
- action request projection;
- artifact previews;
- schedule history.

Workbook cell rendering should switch only after AI/list/spill and payload-ref
parity are proven.

### Phase 4. Execution Switch

Enable Runtime V2 operation claiming for selected operation kinds:

1. pure formulas;
2. generated artifacts in manual mode;
3. AI value cells;
4. list/table AI with spill groups;
5. `CONFIRM`/`INTERACT`;
6. virtual formula internal AI;
7. mobile installed automation runs;
8. schedules and channel actions.

### Phase 5. Legacy Read-Only And Compaction

After parity:

- stop writing legacy runtime authority fields;
- keep compatibility projection for old clients if needed;
- backfill V2 graph for active workbooks/runs;
- compact legacy runtime fields and stale payload refs.

## Follow-Up Implementation Slices

Stage 0 Runtime Core MVP:

1. Define Runtime V2 schemas, canonical ids, and minimal storage tables for
   `runtime_nodes`, `runtime_edges`, `runtime_operations`, `runtime_events`, and
   `runtime_read_models`.
2. Implement the shared formula/mention dependency collector as the only runtime
   dependency source.
3. Implement graph mutation transaction, output versioning, and committed
   dependency fingerprints.
4. Add the operation ledger and map AI value-cell jobs onto operations with
   verified runtime apply.
5. Shadow-write workbook cell runtime nodes for pure formulas and AI value
   cells.
6. Add generated spill group ownership and source-output-version freshness
   checks.
7. Project workbook cell patches from Runtime V2 read models for allowlisted
   workbooks.
8. Run shadow compare against one seeded workbook and keep legacy authority for
   uncovered surfaces.

Stage 1 Durable Queue Runtime:

9. Add durable command/outbox or broker delivery, leases, heartbeat, retry,
   timeout, and DLQ.
10. Move AI execution and projection handlers onto durable commands while
    preserving the same mutation/projection contracts.
11. Add artifact operation support for the smallest useful set of generated
    artifacts.
12. Add basic conversation/approval operation handling.
13. Add projection rebuild for one workbook/run from source-of-truth stores.

Stage 2 Product Beta:

14. Move virtual formula output projection onto runtime nodes.
15. Add mobile run projection-only status and virtual/mobile run advancement.
16. Add runtime-step schedule ownership and installed mobile schedule targets.
17. Add allowlisted channel operations with credential refs and idempotency.
18. Add package export capability/resource manifests and multi-output
    materialization.

Stage 3 Scale Runtime:

19. Add per-owner active limits, retry budgets, circuit breakers, projection
    coalescing, kill switches, and hot-partition/noisy-neighbor dashboards.
20. Split workers by queue family after message contracts are stable.
21. Run 10k mixed-operation, provider-outage, worker-restart, polling, and
    projection-backlog stress checks.

Stage 4 Enterprise Platform:

22. Add quota/cost service, service IAM matrix, audit export, schema registry,
    poison-message quarantine, restore drills, package lifecycle controls,
    review policies, connector app model, and developer sandbox fixtures.
23. Gate broad production switch by the verification matrix, CTO gates, and
    stage exit criteria above.
