# 2026-07-01 Runtime V2 Readiness Gates

Reference document extracted from the Runtime V2 core blueprint. It owns forbidden patterns, acceptance gates, catalog coverage, CTO-level readiness reviews, definition of done, verification matrix, and compatibility risks.

## Forbidden Patterns

These patterns are not allowed in Runtime V2 implementation:

- A read/status endpoint mutates runtime lifecycle or enqueues work.
- A job completion marks a cell/run resolved without a verified runtime
  mutation.
- A formula evaluator directly calls a provider, channel credential, scheduler,
  or artifact store for effectful work.
- A runtime record stores ordinary formula source as if it were authoring source.
- A cache entry stores pending, skipped, cancelled, failed, or display-only data
  as reusable output.
- A generated spill cell decides freshness without its source output version.
- A service reads another service's private tables to perform work instead of
  consuming a command/event/API contract.
- A provider credential value appears in a runtime command, job payload,
  projection, package export, log, or test fixture.
- A schedule depends on a temporary workbook/sheet/mobile invocation context.
- A mobile/virtual run status poll performs repair, reconcile, or advance.
- A timer callback advances runtime progress, retries a node, completes a
  schedule, or hides a missing queue message.
- A new formula or workflow bypasses the core primitive mapping.

Violating one of these patterns is a release blocker unless the exception is
documented with an expiry date and a migration task.

## Architecture Acceptance Gates

Runtime V2 design work is accepted only when these gates are satisfied:

1. **Source-of-truth gate**: every persisted field is classified as authoring,
   runtime graph, operation ledger, artifact/payload, command, event,
   projection, cache, adapter state, or compatibility bridge.
2. **Primitive gate**: every user-facing use case maps to
   `source/input -> dependencies -> node -> operation -> output -> projection`.
3. **Security gate**: every effectful operation has tenant/workspace scope,
   actor, capability, credential ref, idempotency key, and audit category.
4. **Operability gate**: every queue family has owner service, partition key,
   retry policy, timeout/lease policy, dead-letter path, metrics, and logs.
5. **Replay gate**: every projection can be rebuilt from durable events and
   source-of-truth stores without replaying external effects.
6. **Migration gate**: every legacy bridge has shadow compare, opt-in switch,
   rollback, and removal criteria.
7. **Testing gate**: every operation kind has deterministic handler tests,
   contract tests for command/event schemas, queue integration tests, and at
   least one golden workflow regression.

## Coverage Audit Against The Use Case Catalog

The validation catalog is the release contract for Runtime V2. The planned
architecture covers the catalog only if each use-case family has a clear owner,
source of truth, queue/operation model where needed, projection contract, and
regression check.

| Catalog area | Coverage verdict | Architecture requirement before implementation |
| --- | --- | --- |
| Pure spreadsheet, date/time, lookup, search formulas | Covered by `formula-service`, committed dependency fingerprints, runtime nodes, and pure evaluation without jobs. | Keep pure formula evaluation deterministic and side-effect free. Search/embedding formulas must degrade through explicit search-service dependency state, not hidden provider calls. |
| Workbook metadata and package formulas | Mostly covered by `authoring-service` and append-only package revisions. | `SET_NAME` and `NEWFORMULA` must be command handlers with graph invalidation and package revision tests, not ordinary value formulas. |
| Formula syntax, mentions, named refs, prompt mentions | Covered by the shared parser/mention engine. | Runtime-critical syntax must have one parser. UI autocomplete, package export, dependency graph, and virtual-run snapshot creation must call the same engine. |
| AI value/list/table, `PERSON`, `BRAINSTORM` | Covered by operation ledger, canonical AI run key, verified runtime mutation, and spill groups. | Add contract tests for control-envelope handling, same-cell dedupe, scalar stale-result rejection, source-version freshness, and brainstorm transcript/output refs. |
| Provider routing and model capabilities | Partially covered by capability-bound operations. | Add a provider capability registry contract: unavailable/unconfigured provider, unsupported modality, model override, provider fallback, redacted payload logging, and tenant billing/profile attribution must all have canonical error/status codes. |
| File uploads, extraction, generated artifacts, previews | Covered by artifact/payload store, artifact service, immutable refs, and preview projections. | File extraction states need the same operation lifecycle as generated artifacts. Optional preview/thumbnail failures must not fail a completed artifact unless the primary artifact is invalid. |
| Manual generated media | Covered by manual `not_started`, operation ledger, and cache rules. | Manual mode must preserve resolved artifact refs on ordinary recompute and switch to running only on explicit manual run or force refresh. |
| `CONFIRM`, `INTERACT`, approvals, deferred actions | Covered by `conversation-service`, operation ledger, action request read models, and exactly-once deferred operation execution. | Approval decisions and rejected/cancelled states must be audit events. Deferred channel actions must have idempotency keys derived before approval and executed only after approval commits. |
| `RUN_AT`, `RUN_ON`, schedules | Covered by schedule records, schedule owners, and due occurrence commands. | Schedule targets must support workbook cells, virtual steps, installed mobile automations, and operation descriptors without temporary sheets. |
| Channel formulas and connector events | Covered by channel operation/event model and credential refs. | Active and discovered connectors must register capability schemas. Unknown/disabled connectors may exist as catalog entries but cannot execute without capability and credential authorization. |
| Voice/SMS/call workflows | Partially covered by channel model. | Voice must be modeled as a channel-specific state machine over call, audio, operator, classifier, transcript, and result events. Private operator instructions are internal state and must never enter user-facing transcript/output projections. |
| Client-side `SPEAK` | Intentionally outside core effect execution. | Treat `SPEAK` as a client projection/action with deterministic returned cell value. It must not create server runtime operations unless a future product requirement makes speech artifacts durable. |
| Workbook UI actions, formula bar, SELECT controls | Partially outside core but dependent on projection contracts. | Authoring draft commit rules, metadata-only AI cells, SELECT-over-attachment rendering, and status-registry state codes must be explicit app contracts tested against runtime patches. |
| Mobile and operator runs | Covered by mobile runs as virtual formula owners and projection-only status endpoints. | Polling must never enqueue, reconcile, reset, finalize, or repair. Push/mobile notifications are delivery projections over durable operations. |
| Virtual formulas, packages, Hub, export | Covered by revision-bound runs, portable snapshots, resource bindings, and output projections. | Export must include prompt-mentioned dependencies, ranges, artifact bindings, provider/channel capability manifest, internal AI chain, cumulative applied AI results, and all declared outputs. |
| Jobs, queues, leases, retries, DLQ | Covered by command/event model, operation ledger, runtime commands, leases, and operability gates. | Retention/compaction requires operator approval and backup/export before destructive cleanup. Terminal job/dead-letter history must never be treated as active work. |

Blocking hardening items before Runtime V2 implementation starts:

1. Add a provider capability/error taxonomy to the command schema.
2. Add an authoring projection contract for metadata-only AI cells, formula-bar
   draft commits, SELECT controls over attachments, and status-registry codes.
3. Add a voice channel state-machine contract that separates private operator
   instructions from public transcript/output.
4. Add virtual package export rules for cumulative internal AI results and
   multi-output materialization.
5. Add retention/DLQ cleanup rules with operator approval, backup/export, and
   auditable compaction events.

## AWS-Level CTO Readiness Review

This review treats Runtime V2 as a cloud control plane and data plane, not as a
single application server. The current architecture is directionally correct:
it separates sources of truth, makes async work durable, keeps read endpoints
passive, uses operation idempotency, and defines queue/backpressure contracts.
At AWS CTO bar, the remaining work is to make blast radius, quotas, cost,
disaster recovery, and operational ownership explicit enough that failures are
contained before users notice systemic instability.

### CTO Verdict

Runtime V2 is acceptable as a target architecture only if these release blockers
are resolved before broad execution switch:

1. **Blast-radius model**: every service, queue, partition, artifact bucket/path,
   provider profile, cache namespace, and projection shard must declare the
   smallest failure domain it can affect: node, run, workbook, workspace,
   tenant, region, or global.
2. **Quota and cost guardrails**: AI/media/channel/provider execution must have
   enforceable tenant/workspace/provider/model budgets before work is accepted,
   not only after provider calls succeed.
3. **RPO/RTO and restore proof**: runtime graph, operation ledger, command
   outbox, events, artifact payloads, and projections need documented recovery
   point/time objectives and tested restore paths.
4. **Service IAM matrix**: each deployable service needs least-privilege read,
   write, queue, artifact, credential-ref, and event permissions. No service
   should have broad table or artifact access "because it is a worker".
5. **Schema/event evolution**: command, event, operation, node, and projection
   schemas need versioning, compatibility windows, poison-message isolation, and
   expand/contract migration rules.
6. **Operational game days**: before production switch, run planned failure
   drills for provider outage, broker partition, database failover, artifact
   store outage, projection backlog, worker crash storm, and tenant quota
   exhaustion.

### Well-Architected Coverage

| Pillar | Current strength | Missing CTO-level gate |
| --- | --- | --- |
| Operational excellence | Clear services, queues, leases, DLQ, observability, rollout phases. | Add runbooks, game-day scenarios, on-call dashboards, owner per queue family, and deployment freeze/rollback criteria. |
| Security | Tenant scope, credential refs, capability-bound operations, redacted read models. | Add service IAM matrix, encryption/key ownership, break-glass access, audit retention, and private/public payload classification. |
| Reliability | Durable operations, idempotency, replayable projections, read-only status, 10k stress gates. | Add explicit failure domains, RPO/RTO, backup/restore drills, regional dependency stance, and poison-message quarantine. |
| Performance efficiency | Partition keys, concurrency limits, coalescing, circuit breakers. | Add per-queue scaling signals, hot-partition detection, large-workbook graph limits, and projection batch-size caps. |
| Cost optimization | Backpressure and provider limits are present. | Add per-tenant cost attribution, budget stops, degraded low-cost modes, optional-work shedding, and cost anomaly alerts. |
| Sustainability | Not yet explicit. | Add TTL/retention for payloads, cache compaction, projection rebuild limits, and avoidance of repeated provider/media regeneration. |

### Required Control Plane Contracts

- **Quota service contract**: every operation acceptance checks tenant,
  workspace, workbook/run, provider/model, credential/channel, and operation-kind
  quota. The decision is recorded with allow/deny/degrade reason.
- **Cost attribution contract**: every provider call, artifact generation,
  extraction, channel action, and long-running operation records billable unit,
  provider/model, actor, tenant, workbook/run, and operation id.
- **Service identity contract**: each service runs with an identity that permits
  only its owned commands/events/tables/artifact prefixes. Cross-service access
  happens through command/event/API contracts.
- **Schema version contract**: every command and event carries schema version.
  Consumers accept at least the current and previous compatible version during
  migration; incompatible messages go to a typed quarantine/DLQ.
  Stage 0 persists schema version `1` on runtime commands/events and
  dead-letters unsupported command schemas as poison messages before execution.
- **Restore contract**: restoring one tenant/workspace/workbook/run must be a
  first-class operation with dry-run diff, checksum validation, and projection
  rebuild without replaying external effects.
- **Kill-switch contract**: operators can pause by tenant, provider, queue
  family, operation kind, channel credential, workbook/run owner, or projection
  owner without stopping unrelated work.

### AWS Managed-Service Mapping

AWS managed services can replace infrastructure primitives, not Runtime V2
product truth. The runtime graph, operation ledger, dependency freshness, and
verified mutation path remain MetaCells-owned contracts.

| Runtime V2 concern | AWS service candidate | Use it for | Do not use it for |
| --- | --- | --- | --- |
| Transactional runtime DB | Aurora PostgreSQL or RDS PostgreSQL | `runtime_nodes`, `runtime_edges`, `runtime_operations`, `runtime_events`, read models, outbox | Replacing runtime mutation rules with workflow/job status |
| Artifact/payload blobs | S3 | files, media, payload blobs, package bundles, transcripts, previews | Current cell/run state |
| Command queues | SQS + DLQ | queue families, retries, delayed attempts, worker delivery | Source of truth for operation state |
| Event fanout | EventBridge | integration events, projection fanout, provider/channel events | Canonical audit/event store without DB/archive copy |
| Long bounded workflows | Step Functions | selected virtual run, media generation, schedule workflows where visual orchestration helps | Every cell execution or runtime graph state |
| Workers | ECS Fargate or Lambda | provider workers, projection handlers, webhooks, short command handlers | Runtime state authority |
| AI provider | Bedrock | one AI provider adapter for text/media where suitable | Replacing provider abstraction or operation ledger |
| Secrets | Secrets Manager | provider/channel credentials, OAuth tokens, rotation | Credential values in runtime commands/jobs/projections |
| Service identity | IAM + KMS | least-privilege access and encryption boundaries | Product permission model by itself |
| Observability | CloudWatch, X-Ray, OpenTelemetry | metrics, logs, traces, alarms, dashboards | Runtime timeline source of truth |
| Search/vector | OpenSearch, Aurora pgvector, Bedrock Knowledge Bases | search formulas, embeddings, docs search | Dependency graph source of truth |
| Public delivery/CDN | CloudFront + S3 signed URLs | artifact download/share delivery | Permission bypass |
| Audit archive | S3 lifecycle/retention, CloudTrail where applicable | immutable audit export/archive | Active runtime state |

Recommended AWS posture by stage:

- Stage 0: Postgres/Aurora or RDS, S3, current worker process, optional DB
  outbox, CloudWatch logs, Secrets Manager for provider/channel credentials.
- Stage 1: SQS + DLQ for durable queue families, ECS/Fargate workers, S3
  artifact store, CloudWatch alarms.
- Stage 2: EventBridge for integration fanout, SQS delayed messages or
  EventBridge Scheduler for due signals, Step Functions only for selected
  multi-step workflows.
- Stage 3: queue-family worker pools, autoscaling by queue age/depth, provider
  circuit breakers, CloudWatch/X-Ray trace chain dashboards.
- Stage 4: IAM service matrix, KMS boundaries, backup/restore drills, audit
  export, lifecycle/retention policies, enterprise admin controls.

Non-negotiable rule:

```text
AWS service status can trigger or deliver work.
Only Runtime V2 database mutation can make product state current.
```

### CTO Release Gates

Runtime V2 cannot move beyond selected execution switch until these are green:

- one-page architecture runbook exists for each deployable service group;
- service IAM matrix reviewed and enforced in local/prod configs;
- quotas and budgets reject new work before provider/channel calls;
- cost attribution events exist for AI/media/channel/artifact operations;
- RPO/RTO targets are documented and restore drills pass for runtime graph,
  operations, events, artifacts, and projections;
- event/command schemas are versioned and poison messages are isolated without
  blocking a partition forever;
- game days pass for provider outage, broker restart, DB failover, artifact
  outage, projection backlog, and 10k mixed operation surge;
- kill switches pause one tenant/provider/queue family without global downtime;
- hot-partition and noisy-neighbor dashboards identify the offending tenant,
  workbook/run, provider, queue family, and operation kind.

## Notion-Level CTO Product Architecture Review

This review treats Runtime V2 as a collaborative workspace product platform,
not only as an execution engine. At this bar, the runtime must feel like a
natural extension of the user's workbook/page, not like a distributed systems
surface leaking into UI. The user should understand ownership, status,
permissions, history, reuse, and sharing without learning queues or workers.

### Notion-Style Verdict

Runtime V2 is architecturally strong for execution correctness, but broad
product rollout is blocked until these product-platform contracts are explicit:

1. **One user mental model**: workbook cells, virtual formula steps, mobile
   automation runs, scheduled runs, approvals, and artifacts must project as one
   understandable object model: source, dependencies, run, output, history.
2. **Workspace-native permissions**: sharing a workbook/package/artifact/run
   must never bypass workspace/page-level permissions. Package installation and
   mobile execution inherit explicit capability grants, not hidden owner power.
3. **Collaborative editing safety**: source edits, formula-bar drafts, AI mode
   changes, attachment drops, and generated spill projections must have clear
   conflict rules under multi-user editing and websocket lag.
4. **History and undo semantics**: users need source history, runtime result
   history, operation timeline, and artifact lineage separated but navigable.
   Undo should affect authoring source; rerun/retry should affect runtime.
5. **Template/package trust**: exported formulas and Hub packages need
   capability manifests, resource bindings, examples, version notes, and safe
   install prompts. A package cannot silently gain new provider/channel powers
   after revision update.
6. **Graceful pending states**: `pending`, `running`, `waiting_user`,
   `waiting_external`, `blocked`, and `failed` must render as clear product
   states with next actions, not technical queue/job statuses.
7. **Progressive disclosure**: simple spreadsheet and AI-cell usage must stay
   simple. Advanced operation graphs, traces, DLQ, and retry diagnostics belong
   in inspector/operator views.

### Product Platform Coverage

| Product pillar | Current strength | Missing Notion-level gate |
| --- | --- | --- |
| Workspace model | Owner scopes and projections exist. | Add page/workbook/package/run/artifact permission inheritance and share-link rules. |
| Collaboration | Websocket patches and authoring/runtime split exist. | Add conflict policy for concurrent source edits, mode changes, generated spills, and attachment edits. |
| Templates/packages | `NEWFORMULA`, revisions, Hub/export, and portable snapshots exist. | Add capability manifest diff, install preview, version pinning UI, and rollback to previous package revision. |
| History | Operation ledger, runtime events, and projections exist. | Add user-facing history model that separates source edits, runtime runs, approvals, and artifacts. |
| Simplicity | One primitive maps all use cases. | Add projection contract that hides queue/job internals from normal UI while preserving inspector drill-down. |
| Trust | Credential refs and audit events exist. | Add visible capability prompts for external effects, package installs, scheduled actions, and public sharing. |
| Recoverability | Replay/restore is defined. | Add user-level recovery: undo source edit, restore previous result, rerun from this version, duplicate as template. |

### Required Product Contracts

- **Workspace permission contract**: every read model and artifact URL checks
  workspace/workbook/package/run permission at access time. Public links are
  explicit projection/share operations with revocation.
- **Collaboration contract**: authoring updates have source revision, actor,
  timestamp, and conflict policy. Runtime projections never overwrite an
  active editor draft; generated spill writes cannot replace protected authored
  cells.
- **Status language contract**: canonical runtime states map to stable user
  labels, iconography, actions, and inspector detail. UI must not infer state
  from display text or job rows.
- **Package trust contract**: package revision install shows required AI,
  artifact, channel, schedule, approval, storage, and public-share capabilities.
  Capability escalation requires explicit re-approval.
- **Lineage contract**: every output can explain "made from": source version,
  dependency versions, operation id, provider/artifact refs, package revision,
  actor, and timestamp.
- **User recovery contract**: source undo, result restore, rerun, retry,
  duplicate, export, and package rollback are different commands with clear
  effects.

### Notion-Level Release Gates

Runtime V2 should not replace workbook cell rendering broadly until these pass:

- normal users can explain a cell/run state from UI without seeing queue/job
  terminology;
- concurrent edits to source, AI mode, attachments, and formula-bar drafts do
  not lose user input under websocket lag;
- generated spills never overwrite authored cells and expose a clear blocked
  state with user action;
- package install preview shows capability/resource requirements and revision
  pinning before execution;
- package capability escalation requires re-approval;
- artifact/share links enforce workspace permission and revocation;
- every completed output has visible lineage and a safe rerun/restore path;
- inspector/operator diagnostics are available without polluting the default
  workbook/mobile experience.

## GitHub-Level CTO Developer Platform Review

This review treats Runtime V2 as a developer and integration platform. At this
bar, formulas, packages, channels, mobile automations, and external integrations
need the same qualities developers expect from GitHub: stable APIs, explicit
permissions, reviewable changes, reproducible runs, audit logs, webhook
contracts, versioned packages, self-service debugging, and enterprise
administration.

### GitHub-Style Verdict

Runtime V2 has the right execution kernel, but it is not platform-ready until
these developer-platform contracts are explicit:

1. **Stable public contracts**: command, event, package, channel, artifact,
   webhook, and projection APIs must be versioned, documented, and tested as
   compatibility surfaces.
2. **Revision and release semantics**: workbook-authored formulas and Hub
   packages need immutable revisions, release notes, install pins, update
   previews, rollback, and deprecation policy.
3. **Reviewable automation changes**: schedule, channel, provider,
   public-share, and package-capability changes need diffable manifests and
   approval/review workflow for teams.
4. **Actions-like run transparency**: every run needs durable logs, step
   timeline, inputs, outputs, artifacts, retry/cancel/rerun controls, and
   correlation to source revision and actor.
5. **Integration trust model**: channel connectors and future apps need app
   identity, scopes, installation owner, webhook secret rotation, rate limits,
   and uninstall cleanup.
6. **Enterprise governance**: admins need policy controls for allowed
   providers, channel connectors, public sharing, package installs, budgets,
   retention, audit export, and data residency where applicable.
7. **Self-service debugging**: users and operators should diagnose failed
   formulas/packages/channels from run logs and lineage without database access.

### Developer Platform Coverage

| Platform pillar | Current strength | Missing GitHub-level gate |
| --- | --- | --- |
| API contracts | Commands/events and operation kinds are explicit. | Add semver/versioning, schema registry, compatibility tests, and deprecation windows. |
| Package lifecycle | Revisions and portable snapshots exist. | Add release channels, install pins, update PR/preview, rollback, changelog, and capability diff. |
| Automation governance | Schedules, channels, confirmations, and capabilities exist. | Add reviewable manifests and policy checks before enabling high-risk effects. |
| Run observability | Operation ledger/events exist. | Add Actions-like run page/log model with step logs, artifacts, annotations, rerun/cancel, and retention. |
| Integrations | Channel connectors and OAuth exist. | Add app installation model, scopes, webhook verification/rotation, uninstall cleanup, and per-app rate limits. |
| Enterprise controls | Tenant/workspace scope and audits exist. | Add admin policy, audit export, retention controls, provider allowlists, and package/channel allowlists. |
| Developer experience | One primitive and formula catalog exist. | Add SDK/test harness, local run replay, contract fixtures, and examples for formula/channel/package authors. |

### Required Developer Platform Contracts

- **Schema registry contract**: every command, event, operation payload,
  package manifest, connector manifest, and webhook payload has versioned schema,
  compatibility tests, and example fixtures.
- **Run log contract**: every operation/run exposes durable step logs,
  annotations, input refs, output/artifact refs, attempt records, timing, actor,
  source revision, package revision, and safe redaction policy.
- **Package lifecycle contract**: packages have immutable revision ids, release
  notes, install pins, capability/resource diff, update preview, rollback, and
  deprecation metadata.
- **Review policy contract**: workspace admins can require approval for new
  schedules, public links, channel posts, provider changes, package installs,
  and capability escalation.
- **Integration/app contract**: each connector/app has installation owner,
  scopes, credential refs, webhook secrets, secret rotation, uninstall cleanup,
  event cursor ownership, and rate-limit budget.
- **Enterprise audit contract**: audit logs are exportable by tenant/workspace
  with actor, target, action, before/after manifest where applicable,
  operation id, source revision, and IP/device metadata where available.
- **Developer sandbox contract**: formula/package/channel authors can run local
  contract tests and replay sanitized operation fixtures without production
  credentials.

### GitHub-Level Release Gates

Runtime V2 should not become a public platform surface until these pass:

- command/event/package/channel schemas are versioned and compatibility-tested;
- package install/update shows capability/resource diff, release notes, and
  rollback target;
- high-risk automation changes can require review before activation;
- run logs show step timeline, inputs, outputs, artifacts, retries,
  annotations, and source/package revision;
- connector uninstall revokes credentials, stops polling/webhooks, and cleans
  owned cursors without deleting unrelated artifacts;
- enterprise admins can export audit logs and enforce provider/channel/package
  policies;
- local/sandbox contract tests exist for formula, package, and connector
  authors.

## Definition Of Done For Runtime V2 Core

The core is not done when the first workflow runs. It is done when:

- workbook cells, virtual formula steps, mobile runs, schedules, and package
  runs use the same runtime node/operation model;
- service boundaries are enforced by command/event contracts;
- no read endpoint can advance runtime progress;
- no core runtime progress depends on in-process timers;
- AI, channels, artifacts, conversations, schedules, and virtual runs all use
  operation idempotency;
- tenant/workspace isolation is present in every source-of-truth and queue
  record;
- old runtimeWorkbook/job/resultPatch authority is compatibility-only;
- operators can trace any stuck cell/run from source change to provider/job to
  mutation to projection;
- queue backpressure, retry budgets, circuit breakers, projection coalescing,
  and per-owner active limits are enforced before broad execution rollout;
- quota, budget, kill-switch, IAM, schema-version, and restore contracts are
  implemented before selected execution switch expands beyond allowlisted
  tenants/workbooks;
- workspace permission inheritance, collaboration conflict rules, package trust
  prompts, output lineage, and user-level recovery commands are defined before
  Runtime V2 replaces default workbook rendering;
- schema registry, run logs, package lifecycle controls, review policies,
  integration/app contracts, enterprise audit export, and developer sandbox
  fixtures are defined before Runtime V2 becomes a public platform surface;
- projection rebuild and rollback have been exercised in tests;
- new formulas can be added by declaring dependencies, operation kind, output
  contract, and projection, without adding a new runtime execution path.

## Verification Matrix

Runtime V2 is not ready until these flows are green in automated tests and at
least one seeded end-to-end workbook:

- source edit invalidates downstream pure formulas once;
- frontend and backend parser fixtures produce identical canonical mention
  tokens and dependency edges;
- unknown/ambiguous formula mentions block with structured validation errors
  while allowed plain-text unknown mentions remain literal;
- paste/fill/drag shifts formula refs, AI prompt mentions, and plain-text
  mentions through the same shared helper;
- AI source cell creates at most one provider operation per unchanged run key;
- stale/superseded AI jobs cannot overwrite newer source versions;
- skipped/control outcomes never become visible answers or cache hits;
- LIST/TABLE source invalidation clears or blocks old generated spill cells;
- generated spill dependencies wait for the source output version;
- short inline replacement clears old text payload refs;
- generated artifacts resolve to artifact refs and can be opened/downloaded;
- manual generated media reuses resolved cache on ordinary recompute;
- `CONFIRM` waits, records response, and executes deferred channel action once;
- `INTERACT` preserves conversation state across rerun/supersede;
- `BRAINSTORM` exposes progress timeline and final transcript/output;
- channel formulas depend on committed channel event positions;
- `RUN_AT` and `RUN_ON` work from workbook cells and runtime steps;
- mobile installed automation schedules do not depend on temporary sheets;
- virtual formula run binds to a concrete revision and uses invocation overrides;
- mobile status polling does not mutate lifecycle state;
- exported package runs self-contained with resource bindings;
- exported package runs include prompt-mentioned dependencies, cumulative
  internal AI results, and every declared output projection;
- operation timeline reads do not replay effectful steps;
- websocket/runtime patches include all changed and explicitly targeted cells;
- websocket/SSE/mobile push delivers only projection events and never advances,
  repairs, retries, reconciles, or applies runtime state;
- websocket projection version gaps force snapshot refetch instead of backend
  repair or rerun;
- slow realtime clients receive coalesced patches or
  `projection.refetch_required` without unbounded delivery queues;
- metadata-only AI cells, formula-bar draft commits, SELECT-over-attachment
  controls, and status-registry state codes survive authoring/projection
  roundtrips;
- provider capability failures use canonical status/error codes and never leak
  raw provider payloads;
- voice call workflows keep private operator instructions out of public
  transcript/output projections;
- DLQ/retention cleanup is operator-approved, backed up/exported, and audited;
- 10,000 mixed queued operations respect tenant/provider/workbook/run
  concurrency limits without duplicate external effects;
- aggressive status polling creates no runtime commands and cannot increase
  active operation counts;
- provider outage simulation opens circuit breakers, honors retry budgets, and
  avoids synchronized retry spikes;
- projection backlog coalesces owner updates and never causes runtime progress;
- tenant/provider/workbook kill switches pause new work without stopping
  unrelated partitions;
- quota and budget checks reject over-limit operations before provider/channel
  execution;
- command/event schema version tests route incompatible poison messages to DLQ
  without blocking healthy messages;
- restore drill rebuilds one workbook/run projection from source-of-truth stores
  without replaying external effects;
- concurrent source/formula-bar/AI-mode/attachment edits preserve user input
  under websocket lag;
- package install preview shows capability manifest, resource bindings, version
  pinning, and capability escalation approval before execution;
- artifact/share links enforce workspace permissions and revocation;
- completed outputs expose lineage and distinct user commands for undo, rerun,
  retry, restore, duplicate, export, and package rollback;
- default workbook/mobile UI renders runtime states without queue/job
  terminology while inspector/operator views retain trace detail;
- command/event/package/channel schemas have compatibility tests and example
  fixtures;
- run logs expose step timeline, annotations, inputs, outputs, attempts,
  artifacts, and source/package revision;
- package install/update shows capability/resource diff, release notes, pin,
  and rollback target;
- high-risk automation/provider/channel/public-share changes can require review
  before activation;
- connector uninstall revokes credentials, stops webhook/polling, and cleans
  owned cursors without deleting unrelated artifacts;
- enterprise audit export and provider/channel/package policy enforcement are
  available to workspace/tenant admins;
- no read/status endpoint enqueues runtime work;
- no core runtime progress depends on in-process `setTimeout`/`setInterval`;
- every operation kind has an idempotency key, queue family, retry policy,
  timeout policy, and dead-letter path;
- service workers can be restarted mid-run and continue from durable leases,
  cursors, and commands.

## Compatibility Risks

- Existing persisted workbooks contain mixed document/runtime fields and stale
  payload refs. Backfill and compatibility projection are required.
- Old desktop/mobile builds may expect legacy runtime patch shapes.
- Long-running jobs created before the switch may complete after V2 ownership is
  enabled; result application must check current operation ownership.
- Existing virtual formula runs may still have run-level `resultPatch` instead
  of output projections.
- Existing scheduled invocations are cell-owned and need migration before they
  can be treated as runtime-step or installed-automation schedules.
- Existing package exports may lack full resource binding snapshots.
