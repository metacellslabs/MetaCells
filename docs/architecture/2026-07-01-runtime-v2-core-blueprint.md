# 2026-07-01 Runtime V2 Core Blueprint

## Status

Proposed.

## Purpose And Goals

### What This Architecture Is For

This architecture defines the runtime foundation that lets MetaCells behave as
a dependable AI work execution system. It is the contract for turning authored
spreadsheet-like intent into durable computation that can run now, later, on a
schedule, from a package, from mobile, or through a channel integration.

It exists to answer practical operating questions before implementation starts:

- what is the source of truth for authored intent, runtime state, operations,
  jobs, artifacts, cache, and UI/mobile projections;
- which service owns each state transition;
- how async provider work is queued, claimed, retried, canceled, expired, and
  audited;
- how formulas, mentions, AI providers, channels, files, schedules, virtual
  formulas, mobile runs, exports, and approvals share one execution model;
- how the system prevents duplicate effects, stale outputs, retry storms,
  projection drift, permission leaks, and hidden state repair;
- how the first MVP can stay small while preserving the same invariants needed
  for enterprise-grade scale, security, observability, and operations.

### Backend Replacement Goal

The practical test for this architecture is direct: if a new backend is built
from this blueprint, the existing web frontend and mobile app must be able to
connect to it through explicit contracts and run the supported MetaCells
workflows.

The target is not only a cleaner backend. The target is a backend that can
power the product surfaces users already depend on:

- workbook editing and formula execution;
- AI value/list/table formulas;
- generated files and media artifacts;
- mentions, ranges, named refs, and attachment refs;
- channel actions and inbound channel events;
- `CONFIRM`, `INTERACT`, and other human-in-the-loop flows;
- virtual formula/package runs;
- installed mobile automation runs;
- `RUN_AT`/`RUN_ON` schedules;
- websocket/SSE/mobile push updates;
- operation timeline, run history, artifact preview, and export views.

For frontend and mobile to work, the backend must expose stable contracts for:

- authoring reads/writes: workbook/package source, settings, resources, and
  permissions;
- command creation: compute, run, approve/reject, cancel, retry, schedule,
  export, install, and channel action commands;
- projections: workbook cells, runtime status, operation timeline, artifacts,
  run output, schedule history, and mobile run status;
- realtime delivery: authorized projection events with versioning and gap
  recovery;
- error shape: typed validation, blocked, waiting, failed, expired, canceled,
  permission, provider, and quota errors;
- identity and auth: tenant, workspace, actor, device, package installation,
  credential refs, and capability checks;
- file/artifact access: authenticated routes or signed URLs with consistent
  metadata and lifecycle state.

This blueprint is incomplete if a required web or mobile screen must infer
runtime truth from jobs, provider payloads, local timers, hidden repair paths, or
ad hoc fields outside these contracts.

### `/api/v2` Switching Model

Runtime V2 is introduced as a parallel backend namespace:

```text
existing backend: existing /api/* routes and RPC methods
runtime v2:       /api/v2/*
```

The old backend remains the default for every existing client path until a web
or mobile feature explicitly switches to a documented `/api/v2` contract. This
allows feature-by-feature rollout without changing unrelated workbook,
automation, billing, auth, file, or channel behavior.

The first `/api/v2` layer must expose only safe bootstrap/discovery endpoints:

- `GET /api/v2/runtime/health`;
- `GET /api/v2/runtime/capabilities`;
- `GET /api/v2/runtime/contracts`.

Execution endpoints are added only when their contract is ready:

- authoring APIs for workbook/package source and resources;
- command APIs for compute/run/cancel/retry/approve/schedule/export/install;
- projection APIs for workbook status, operation timeline, artifacts, run
  output, schedule history, and mobile status;
- realtime subscriptions for projection events and gap recovery;
- artifact/file access APIs with authorization and lifecycle metadata.

Frontend and mobile may switch one feature at a time by changing that feature's
backend base path to `/api/v2`. They must not mix old and v2 state for the same
runtime owner unless a documented adapter explicitly owns the projection.

Rollback is simple: route the feature back to the existing backend path. Since
Runtime V2 owns only `/api/v2/*`, the old backend remains available during the
whole rollout.

The first implemented Stage 0 vertical slice is workbook-cell local execution:

- `PUT /api/v2/authoring/workbooks/:workbookId/sheets/:sheetId/cells/:cellId`
  writes V2-only authored source into `runtime_v2_authoring_cells`;
- `PUT /api/v2/authoring/workbooks/:workbookId/sheets/:sheetId/cells`
  batch-writes V2-only authored sources for grid editing;
- `POST /api/v2/runtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/compute`
  creates a V2 operation and runs the local Stage 0 executor;
- `POST /api/v2/runtime/workbooks/:workbookId/sheets/:sheetId/compute`
  batch-computes explicit cell ids or rectangular ranges;
- `GET /api/v2/projections/workbooks/:workbookId/sheets/:sheetId/cells/:cellId`
  reads the rebuildable V2 projection only;
- `GET /api/v2/projections/workbooks/:workbookId/sheets/:sheetId/cells`
  batch-reads V2 projections by `cellIds` or `range`;
- `GET /api/v2/runtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/timeline`
  reads V2 operations/events for one workbook-cell owner.
- `GET /api/v2/realtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/events`
  reads authorized projection event envelopes with cursor-based gap recovery;
  this is a read-only delivery feed and never advances runtime state.
- `GET /api/v2/runtime/commands/:commandId`
  reads a durable command row for worker/operator diagnostics;
- `POST /api/v2/runtime/commands/claim-next`
  leases the next due queued command for a worker;
- `POST /api/v2/runtime/commands/process-next`
  leases and executes the next due command through the same executor used by
  inline Stage 0 compute;
- `POST /api/v2/runtime/commands/:commandId/process`
  processes a specific command idempotently; completed commands return their
  stored result.
- `POST /api/v2/runtime/commands/:commandId/retry`
  requeues a failed, canceled, or dead-lettered command with durable
  `notBeforeAt` retry timing;
- `POST /api/v2/runtime/commands/:commandId/cancel`
  cancels a queued, running, or failed command without mutating product state;
- `POST /api/v2/runtime/commands/:commandId/dead-letter`
  moves a poisoned or exhausted command to explicit dead-letter state for
  diagnostics and operator-controlled recovery.

This slice intentionally supports only raw scalar values and safe numeric
arithmetic formulas with cell references. It proves the V2 ownership path:

```text
authoring source -> runtime node -> compute operation -> runtime event -> read projection
```

It does not read or mutate existing workbook runtime state.

Batch compute owns dependency planning in Runtime V2. A client may submit cells
in any order, or submit only a dependent cell, and the Stage 0 planner expands
same-sheet authored dependencies that exist in V2 authoring state, then executes
them in topological order. Cycles are rejected before execution. This keeps
frontend/mobile clients from becoming hidden owners of calculation order.

Compute endpoints are command-backed even in Stage 0. A compute request writes a
`runtime_v2_commands` row with an idempotency key, then the Stage 0 API process
claims and processes that command inline. Later stages can move the same command
handler to a worker or broker without changing the frontend/mobile API contract.
The command row carries `queued/running/completed/failed/canceled/dead_lettered`
state, `attemptCount`, `leaseOwner`, `leaseUntil`, the original payload, a
compact `resultSummary`, and the stored result needed for idempotent repeat
processing.
Stage 0 also exposes explicit command lifecycle controls: `canceled` and
`dead_lettered` are terminal for automatic processing, and `retry` is the only
way to move those commands back to `queued`.
Commands and events carry explicit `schemaVersion` values. Stage 0 supports
schema version `1`; unsupported command schemas are treated as poison messages
and moved to `dead_lettered` with typed error details instead of being retried
as ordinary runtime failures.

Source writes also own stale propagation. When a V2-authored cell source
changes, downstream nodes connected through V2 dependency edges are moved to
`waiting`, their old `outputRef` is cleared from the projection, and a
`runtime_v2.node_waiting_dependency` event is recorded. This prevents UI/mobile
clients from treating an old completed value as current after an upstream edit.

Realtime in Stage 0 is implemented as an owner-scoped event feed, not as a
stateful runtime worker. The feed wraps committed runtime events in stable
projection envelopes with `schemaVersion`, owner identity, event cursor, event
type, and a monotonic per-owner `projectionVersion`/`projectionSequence`.
`projectionFingerprint` remains the content hash for dedupe/debugging. The
sequence is allocated by a separate `runtime_v2_projection_sequences` row for
the owner so replay/gap detection is not coupled to the read model's previous
snapshot. If a client misses events, it refetches the projection snapshot;
reconnects, acknowledgements, and polling do not repair, retry, or compute
anything.

Runtime V2 exists to make MetaCells a reliable execution platform for
spreadsheet-shaped AI work. Users should be able to describe work as cells,
formulas, automations, packages, schedules, channel actions, and mobile runs,
then trust the system to execute that work with predictable state, permissions,
outputs, retries, and history.

The architecture answers one central question:

```text
How does MetaCells turn authored intent into durable, observable, secure, and
replay-safe computation across workbook, automation, channel, mobile, and
package surfaces?
```

### Product Goals

- Keep the workbook as the familiar authoring interface while allowing the same
  logic to run from packages, schedules, mobile automations, and channel events.
- Give every user-visible computation an understandable lifecycle: accepted,
  planned, queued, running, waiting, completed, failed, canceled, or expired.
- Make results explainable: the user or operator can see what ran, which inputs
  were used, which provider/action was called, what is waiting, and why a result
  can or cannot be reused.
- Support AI-native work: value formulas, list/table generation, media and file
  artifacts, approvals, brainstorm/interaction flows, channel actions, and
  portable formulas.
- Let teams package, install, schedule, share, export, audit, and revoke
  automations without changing the execution model.

### Engineering Goals

- Make async and effectful work queue-first, idempotent, retryable, auditable,
  and safe to scale horizontally.
- Ensure a cell, run, schedule occurrence, or channel action has one clear
  owner, one committed state, one output identity, and one observable lifecycle.
- Separate authored source, runtime graph state, operation ledger, jobs,
  provider payloads, artifacts, caches, projections, and events so each fact has
  one owner.
- Keep read paths read-only: UI refreshes, mobile polling, websocket reconnects,
  export previews, and operator dashboards may observe projections but must not
  repair or advance runtime state.
- Make worker restarts, provider retries, duplicate messages, cache hits,
  websocket gaps, and partial failures unable to change the meaning of a
  computation.
- Enforce tenant isolation, capability checks, credential references, approval
  gates, audit trails, retention, and deletion from the core model.
- Support incremental delivery from a 10-user MVP to enterprise-grade operation
  without changing the core invariants.

### Problems This Architecture Solves

- Ambiguous ownership: product state must not be split across cells, jobs,
  payloads, projections, and UI state.
- Async instability: provider calls, media generation, channel sends, approvals,
  and scheduled work need durable lifecycle control instead of local timing
  assumptions.
- Retry storms: failed or slow work needs leases, idempotency keys, backoff,
  retry budgets, circuit breakers, and dead-letter handling.
- Hidden side effects: formulas can request effects, but execution must pass
  through capability-bound operations with audit and approval rules.
- Projection drift: UI/mobile/API views need rebuildable projections with gap
  recovery, not custom state mutation paths.
- Scaling uncertainty: queues, partitions, ownership, and service contracts must
  make it clear which component scales, which component owns state, and which
  failures are isolated.
- Enterprise readiness: security, observability, disaster recovery, schema
  evolution, deletion, cost attribution, and operator controls must be part of
  the runtime design rather than later patches.

### Non-Goals

- This blueprint is not a UI redesign specification.
- It does not choose a single cloud vendor or broker implementation as product
  truth.
- It does not require every internal handler to become a separately deployed
  service on day one.
- It does not optimize for the fewest tables; it optimizes for unambiguous
  ownership, replay safety, operability, and debuggability.
- It does not define feature-specific execution paths. Every supported use case
  must compile to the shared runtime primitive described below.

## Context

Runtime V2 defines the target MetaCells execution kernel from a clean slate. It
describes the product behavior, service boundaries, data ownership, queue model,
and runtime contracts that a new implementation must satisfy with explicit
storage, job, timer, mutation, repair, and projection ownership.

The architecture starts from first principles:

- workbook/package authoring is source;
- the runtime graph is execution state;
- the operation ledger owns async and effectful work;
- artifacts and payloads are immutable content refs;
- queues deliver commands but never own product truth;
- projections serve UI, mobile, and API reads and can be rebuilt.

The validation catalog defines product and regression cases the new kernel must
pass; those cases are acceptance inputs, not implementation templates.

## Decision

Runtime V2 has one authoritative execution graph and one authoritative runtime
mutation path. Workbooks are the authoring surface. Jobs are an execution
log and worker transport. Artifacts and caches are content stores. Read
models serve UI and API polling. None of those secondary surfaces decide whether
a cell, step, or run is fresh, resolved, reusable, or applied.

Runtime V2 is also queue-first and service-oriented inside the core. Runtime
progress must move through durable messages, claimed operations, and committed
events. Ad hoc async chains, `setTimeout` progress loops, read-side recovery,
and in-process state machines are not allowed to own core execution. Timers may
exist for edge concerns such as UI debounce, network request aborts, worker
heartbeats, broker lease timeouts, and provider rate-limit backoff, but they do
not decide runtime state transitions.

The new core is organized around these invariants:

1. Source is separate from runtime output.
2. Runtime freshness is a committed graph property, not a frontend or job-table
   inference.
3. Effectful work is represented by an operation before it is executed.
4. A provider/job result is not applied until a runtime mutation verifies it.
5. Control outcomes are not provider outputs and are never reusable as answers.
6. Read endpoints are projection-only and never repair or replay effects.
7. Portable, mobile, scheduled, and workbook executions use the same operation
   model with different owners.
8. Every core state transition is caused by a command or event handled by an
   explicit service, not by a local timer callback.
9. Every effectful service can be scaled horizontally because work is claimed
   from queues with idempotency keys and leases.

## Five-Cycle Hardening Summary

This document was refined through five review cycles:

1. Enterprise architect review: reduce the runtime to the smallest set of
   sources of truth and deployable services that cover MetaCells use
   cases.
2. Security review: add tenant, actor, credential, artifact, approval, and data
   lifecycle boundaries.
3. DevOps review: add production topology, queue partitions, SLOs,
   observability, disaster recovery, and rollback expectations.
4. Use-case stress review: test the architecture against formulas, mentions,
   channels, artifacts, schedules, virtual formulas, mobile runs, exports, and
   workbook behavior described in the validation catalog.
5. Final architecture review: turn recommendations into non-negotiable
   invariants, rollout gates, and forbidden patterns.

The result is intentionally not a maximal microservice design. Runtime V2 starts
as a modular service-oriented core with durable queues and clear contracts, then
splits deployables only where ownership, scale, security, or failure isolation
requires it.

## Minimal Enterprise Architecture

Runtime V2 has four sources of truth:

1. `authoring`: workbook/package/source definitions and user-authored settings.
2. `runtime_graph`: committed nodes, edges, states, output refs, and versions.
3. `operation_ledger`: effectful operation identity, lifecycle, idempotency, and
   audit.
4. `artifact_payload_store`: immutable outputs, provider payload refs, generated
   files, transcripts, and package blobs.

Everything else is one of:

- command queue;
- event log;
- projection/read model;
- cache;
- external provider adapter;
- diagnostic/audit surface.

If a new table or service cannot be classified into one of those categories, it
does not belong in Runtime V2 until its ownership is clarified.

### Deployable Service Set

The ideal first production topology uses seven deployable service groups:

1. `api-control`: authoring APIs, settings, package definitions, permissions,
   and user-facing command creation.
2. `runtime-coordinator`: dependency parsing, stale propagation, planning,
   graph mutation, operation creation, and pure formula execution.
3. `effect-workers`: AI, artifact, channel, shortlink, and provider execution
   handlers grouped by queue family and scalable independently.
4. `conversation-service`: `CONFIRM`, `INTERACT`, action requests, approvals,
   and runtime conversation threads.
5. `automation-service`: virtual formula runs, mobile runs, schedules, due
   occurrence materialization, and run advancement.
6. `projection-service`: workbook patches, operation timeline, mobile status,
   run history, schedule history, and artifact previews.
7. `notification-service`: websocket delivery, mobile push, email/webhook
   notification delivery, and delivery retry.

The finer-grained services listed later in this document are internal handlers
inside these deployables until traffic, risk, or ownership justifies splitting
them. This keeps the system understandable while enforcing clean service
contracts.

## Security And Isolation Model

Runtime V2 is multi-tenant by construction, even when running in local or
desktop mode. Every authoring document, runtime node, operation, job, artifact,
payload, schedule, cache entry, projection, and event carries an owner scope:

```text
tenantId + workspaceId + actorId + runtimeMode
```

For local desktop mode, these ids may be stable local ids. They must still exist
so local shortcuts do not leak into cloud architecture.

### Trust Boundaries

Runtime V2 has these hard trust boundaries:

- browser/mobile client to API;
- API/control plane to data-plane workers;
- service to queue/broker;
- worker to provider/channel;
- runtime graph to artifact/payload store;
- tenant/workspace to tenant/workspace;
- package/export boundary to installed runtime;
- read model to source-of-truth store.

Crossing a boundary requires a command, event, signed URL, credential reference,
or explicit API contract. Direct table peeking across service ownership is a
design violation.

### Capability-Bound Operations

Every effectful operation carries a capability envelope:

- tenant/workspace scope;
- actor that requested the operation;
- service allowed to execute it;
- credential ref or provider profile ref, never credential material;
- allowed action name and normalized provider capability;
- idempotency key;
- approval requirement;
- audit category.

Channel actions, scheduled runs, package-installed automations, mobile runs, and
provider calls all use this envelope. A formula may request an effect, but the
planner decides whether the actor and runtime context have the required
capability.

### Data Isolation Rules

- Cache entries are tenant-scoped by default.
- Provider results, artifacts, package outputs, and generated media are never
  reused across tenants unless explicitly published as sanitized public content.
- Read models expose authorized projections, not raw provider payloads.
- Runtime commands store payload refs and credential refs, not secret values.
- Artifact access uses authenticated app routes or short-lived signed URLs after
  authorization.
- Package exports must list required capabilities and resource bindings without
  embedding private credentials or unsanitized private outputs.

### Audit And Deletion

External effects and user decisions must produce audit events:

- provider call requested/completed/failed;
- channel action sent/failed;
- schedule occurrence created/executed/skipped;
- approval requested/approved/rejected;
- artifact published/shared/deleted;
- package exported/installed/run.

Account, workspace, and tenant deletion must cover:

- authoring documents;
- runtime graph nodes and edges;
- operation ledger;
- jobs and provider payload refs;
- artifacts and payloads;
- schedules and occurrences;
- caches;
- projections;
- mobile/device bindings;
- channel event payloads and credential refs.

Deletion can be asynchronous, but it must be represented as durable commands
with audit status and dead-letter handling.

## Product Behaviors

Runtime V2 must support these user-visible capabilities:

- normal spreadsheet formulas and date arithmetic;
- formula references and mentions: `A1`, `@A1`, ranges, sheet-qualified refs,
  named refs, `_@A1`, ref arrays, and mentions inside strings/prompts;
- AI value formulas and explicit async AI formulas;
- list/table AI formulas with generated spill cells;
- generated artifact formulas such as `IMAGE`, `VIDEO`, `AUDIO`, `WEBSITE`,
  `PDF`, `DOCX`, `XLS`, and `FILE`;
- structured operator formulas such as `PERSON`, `BRAINSTORM`, `CONFIRM`, and
  `INTERACT`;
- channel formulas, channel events, channel labels, deferred channel actions,
  and provider-normalized channel objects;
- `RUN_AT` and `RUN_ON` one-time and recurring scheduled invocations;
- `NEWFORMULA` export, revisions, installations, nested virtual formulas, and
  portable self-contained formula runs;
- mobile automation runs, installed automation runs, run status polling,
  action requests, output projection, and run history;
- job backends, local and JetStream execution, retries, leases, and timeouts;
- cache reuse for pure and effectful work when the input fingerprint matches;
- artifact storage and authenticated artifact URLs;
- workbook/runtime websocket patches and targeted compute refresh;
- exports/packages that include enough source, dependencies, resources, and
  formula definitions to run without a hidden workbook sheet.

## Use-Case Mapping To The Core Primitive

Every MetaCells use case must compile to the same primitive:

```text
source/input -> dependency edges -> runtime node -> optional operation -> output ref -> projection
```

If a feature cannot be represented this way, it is either not a Runtime V2
feature or the primitive is incomplete.

| Use case | Runtime V2 representation |
| --- | --- |
| Pure spreadsheet formula | runtime node with source ref, dependency edges, local formula evaluation, scalar/structured output ref |
| Date/time formulas | pure formula node with typed value normalization in the evaluator, not UI date parsing |
| `@A1`, ranges, named refs, `_@A1` | dependency edges emitted by the shared parser/mention engine |
| AI value cell | runtime node plus AI operation with canonical run key and provider result ref |
| LIST/TABLE AI | source runtime node plus spill-group output owned by source output version |
| Generated spill cell | generated runtime node that is valid only through matching source output version |
| `IMAGE`/`VIDEO`/`AUDIO`/`WEBSITE` | artifact operation with immutable artifact output ref and preview projection |
| `PDF`/`DOCX`/`XLS`/`FILE` | document artifact operation or pure materialization operation, depending on inputs |
| `PERSON` | pure or AI-assisted profile output that can be referenced as prompt context |
| `BRAINSTORM` | structured AI operation with progress events, transcript payload, and final output ref |
| `CONFIRM` | conversation operation in `waiting_user`, with optional deferred operation descriptor |
| `INTERACT` | conversation operation that produces a final approved output ref |
| Channel formula/action | capability-bound channel operation with credential ref and provider-normalized result |
| Channel event trigger | external event edge with committed event cursor and normalized payload ref |
| `RUN_AT`/`RUN_ON` | schedule operation that creates durable schedule target descriptors and due occurrence commands |
| `NEWFORMULA` definition | authoring/package definition with revisioned source and dependency manifest |
| Virtual formula run | graph owner with revision binding, input/resource bindings, internal nodes, and output projection |
| Mobile installed automation | virtual run owner with mobile actor/device context and installation binding snapshot |
| Export/package run | portable graph owner with resource manifest and capability requirements |
| Public/share artifact | artifact output plus authorized projection/share operation |
| Manual mode generated cell | runtime node with intent in `not_started` until explicit run command |
| Auto mode generated cell | planner may create operations when dependencies are ready |

This mapping is the product architecture contract. Runtime V2 code must not
create feature-specific execution paths outside this table.

## Reference Documents

The core blueprint is intentionally kept as the architectural entry point. Detailed contracts live in focused reference files:

- [Runtime V2 Data Model And Storage Contract](./2026-07-01-runtime-v2-data-model.md)
  - Persistent data boundaries, database transaction rules, canonical field ownership, storage tables, and metadata to drop.
- [Runtime V2 Services And API Surface](./2026-07-01-runtime-v2-services-api.md)
  - Service boundaries, deployable shape, public API endpoints, internal commands/events, operator endpoints, and WebSocket/SSE/mobile push delivery.
- [Runtime V2 Queues And Operability](./2026-07-01-runtime-v2-queues-operability.md)
  - Command/event model, queue families, durable delays, MicroMQ/RabbitMQ applicability, production operability, 10k stress gates, observability, DR, and rollout mechanics.
- [Runtime V2 Execution Contracts](./2026-07-01-runtime-v2-execution-contracts.md)
  - Canonical runtime states and execution behavior for formulas, AI, mentions, channels, HITL, artifacts, virtual/mobile runs, schedules, and exports.
- [Runtime V2 Readiness Gates](./2026-07-01-runtime-v2-readiness-gates.md)
  - Forbidden patterns, acceptance gates, catalog coverage, AWS/Notion/GitHub CTO reviews, definition of done, verification matrix, and readiness risks.
- [Runtime V2 Delivery Roadmap](./2026-07-01-runtime-v2-delivery-roadmap.md)
  - Stage 0 Runtime Core MVP through Stage 4 enterprise platform, rollout phases, and implementation slices.
- [Runtime V2 Use Case Validation Catalog](./2026-07-01-runtime-v2-usecase-validation-catalog.md)
  - Formula, provider, channel, attachment, UI, mobile, package, job, and postmortem-derived regression workflows used to validate the architecture.
