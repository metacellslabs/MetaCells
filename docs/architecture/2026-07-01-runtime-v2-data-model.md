# 2026-07-01 Runtime V2 Data Model And Storage Contract

Reference document extracted from the Runtime V2 core blueprint. It owns the persistent data model, database transaction contract, field ownership rules, storage tables, and metadata that must be removed from the core.

## Core Data Boundaries

### 1. Authoring Document

The authoring document stores user-controlled workbook state:

- sheets, tabs, cell coordinates, presentation, formats, names, and selections;
- source text and source metadata;
- AI mode and formula mode settings authored by the user;
- channel bindings and resource bindings chosen by the user;
- durable formula package definitions authored from workbooks.

The authoring document does not store canonical computed value, canonical
runtime state, dependency freshness, job status, or payload-cache identity.

Compatibility note: legacy document fields such as `value`, `displayValue`,
payload refs, and state may be projected for old clients during migration, but
Runtime V2 must not read them as authority.

### 2. Runtime Graph

The runtime graph is the canonical committed execution state for workbook cells,
virtual formula steps, mobile runs, scheduled occurrences, and generated spill
cells.

Each runtime node has:

- `nodeId`: stable identity within its owner scope;
- `owner`: workbook cell, virtual formula run step, mobile run step, scheduled
  occurrence, or generated spill group;
- `sourceRef`: pointer to authoring source or runtime step source;
- `sourceVersion`: version of the authored source/input binding;
- `dependencyFingerprint`: hash of committed dependency outputs and external
  event positions;
- `outputVersion`: monotonic version assigned only when the runtime mutation
  commits;
- `state`: one of the canonical runtime states;
- `outputRef`: pointer to inline scalar, structured value, artifact, spill
  group, or externalized payload;
- `operationRef`: current or last operation that owns effectful execution;
- `errorRef`: structured error if terminal failure is the current output.

Runtime nodes do not store duplicate source text for ordinary workbook formula
cells. Generated cells may store generated source/display because their source
is materialized by another runtime node.

### 3. Dependency Graph

Dependencies are first-class graph edges:

- cell-to-cell and cell-to-range dependencies;
- named refs resolved to concrete targets;
- generated spill dependencies;
- artifact/resource dependencies;
- channel label dependencies, including latest processed event position;
- virtual formula input/output dependencies;
- schedule target dependencies;
- action-request dependencies;
- external runtime resources, such as installed automation bindings.

Dependency fingerprints are built from committed dependency outputs only. They
must never include in-memory versions created during a compute wave before the
mutation commits.

Regions and generated spill ranges are expanded into explicit graph edges for
execution, but can be compressed in storage as long as the fingerprint is stable
and explainable.

### 4. Operation Ledger

Every effectful or asynchronous action is represented by an operation before it
is executed:

- AI chat/completion;
- AI list/table generation;
- image, video, audio, website, and document generation;
- `BRAINSTORM` session;
- channel send/reply/comment/update/delete;
- `CONFIRM` and `INTERACT` human requests;
- `RUN_AT`/`RUN_ON` schedule registration;
- virtual formula step execution;
- artifact materialization;
- export/package publishing;
- shortlink creation;
- any future provider or network action.

An operation has:

- `operationId`;
- `owner`;
- `kind`;
- `inputFingerprint`;
- `idempotencyKey`;
- `requiredDependencyFingerprint`;
- `state`;
- `attemptPolicy`;
- `jobRef`;
- `resultRef`;
- `controlOutcomeRef`;
- `createdBy` and actor/runtime identity;
- timestamps and diagnostic trace ids.

The operation ledger is the durable timeline and idempotency surface. It is not
allowed to re-run effects from read endpoints. Effectful replay is allowed only
through explicit executors that claim an operation under the idempotency key.

### 5. Jobs

Jobs are worker transport, not product truth.

Jobs may be queued, leased, retried, timed out, completed, failed, or cancelled.
Those states describe execution attempts. A job completion does not mean a cell,
step, or run is resolved until the runtime mutation applies and verifies the
operation result.

Jobs store:

- worker payload refs;
- backend routing and lease data;
- attempt history;
- provider response refs;
- failure/control reason;
- pointer to the operation they are executing.

Jobs do not store reusable final cell values directly. Reuse is decided by the
operation/runtime graph using `inputFingerprint` and committed output refs.

### 6. Artifacts And Payloads

Artifacts and payloads are content-addressed or versioned stores:

- binary artifacts: generated/uploaded files, media, thumbnails;
- text payloads: long computed values, display text, transcripts, package
  payloads;
- provider payloads and normalized results;
- generated website/app bundles;
- exported virtual formula packages.

Runtime output points to artifacts and payloads by immutable id/hash/version.
Display projections can carry short previews, but previews are never freshness
or reuse signals.

If an output changes from long externalized content to short inline content, the
old payload ref stops being part of the output. There is no "stale ref plus new
inline value" state in Runtime V2.

### 7. Cache

Cache is an optimization over runtime/operation fingerprints.

Cache entries store:

- `cacheKey`;
- `operationKind`;
- `inputFingerprint`;
- `provider/model/options fingerprint` when relevant;
- `resultRef`;
- validity window and invalidation reason.

Cache entries cannot contain:

- `waiting_dependencies`;
- `skip_superseded`;
- `skip_resolved`;
- `cancelled`;
- pending placeholders;
- provider errors masquerading as text;
- display-only previews;
- stale generated spill values.

### 8. Read Models

Read models serve UI and API surfaces:

- cell render projections;
- websocket patches;
- mobile run summaries;
- operation timelines;
- action request lists;
- schedule history;
- artifact previews;
- formula/package export summaries.

Read models are rebuildable from runtime graph, operation ledger, artifacts, and
authoring documents. A read-model write must not be required to make runtime
execution correct.

## Database Role And Transaction Contract

Runtime V2 treats the database as the transactional state machine for product
truth. Queues, workers, projections, caches, WebSocket delivery, and provider
jobs are secondary. They may be retried, rebuilt, or replaced without changing
the committed runtime answer.

Core database responsibilities:

- persist authoring source and package definitions;
- commit runtime node state and output identity;
- commit dependency edges and dependency fingerprints;
- own operation identity, lifecycle, idempotency, and current result/control
  refs;
- record append-only events for audit, replay, and projections;
- store rebuildable read models;
- optionally store command outbox/delivery observability when the broker does
  not provide enough durable visibility.

Canonical transaction rules:

1. Source edit transaction writes authoring change and emits/records the
   dependency update command/event.
2. Runtime mutation transaction verifies `sourceVersion`,
   `dependencyFingerprint`, current `operationId`, and output/artifact ref
   validity before changing node state.
3. Operation apply transaction writes operation result/control refs and runtime
   node output together or in a strictly ordered pair that can be resumed.
4. Projection writes happen after committed runtime mutation and can be rebuilt.
5. Queue/job completion without the runtime mutation is not product completion.
6. Cache hit without committed runtime/operation fingerprint match is ignored.
7. Artifact blobs can live outside the database, but database refs must be
   immutable and integrity-checkable.

MVP database tables:

- `runtime_nodes`;
- `runtime_edges`;
- `runtime_operations`;
- `runtime_events`;
- `runtime_read_models`;
- optional `runtime_commands` outbox;
- existing Jobs table mapped or wrapped as `runtime_jobs` during migration.

Database anti-patterns:

- computed value stored as authority in both authoring and runtime records;
- job row used as current cell/run state;
- read model required for execution correctness;
- raw provider payload stored in runtime node output;
- inline value plus stale payload ref;
- command/outbox row treated as proof that work completed;
- schedule due state represented only as broker/timer message.

## Data Model Normalization Review

The data structure must stay smaller than the architecture. A field is allowed
only when it has one clear owner and one clear reason to exist:

- source-of-truth field: required to decide runtime behavior;
- derived index: rebuildable acceleration over a source-of-truth store;
- projection field: user/API view, never execution authority;
- compatibility field: temporary legacy bridge with removal criteria;
- diagnostic field: trace/debug only, never freshness or reuse authority.

If a field can fit more than one category, it is a design smell. Rename it or
move it until the owner is obvious.

### Canonical Field Ownership

| Concept | Canonical owner | Allowed copies | Forbidden duplicates |
| --- | --- | --- | --- |
| Authored source text, formula text, metadata-only AI mode, presentation | Authoring document | Compatibility projection for old clients | Runtime node `source`/`sourceType` for ordinary authored cells |
| Current runtime state and output identity | `runtime_nodes` | Read-model projection, websocket patch | Job row, cache row, UI status text, legacy `runtimeWorkbook` field as authority |
| Dependency edges | `runtime_edges` | Compressed range index, explain/debug projection | Ad hoc parser output stored separately by formula type |
| Dependency freshness | `runtime_nodes.dependencyFingerprint` built from committed edges/outputs | Diagnostic compare fingerprints | `dependencyVersion`, transient compute-wave versions, display preview flags |
| Effect identity and idempotency | `runtime_operations` | Command payload carries `operationId` and idempotency key | Job row deciding product idempotency without operation |
| Worker attempt lifecycle | `runtime_jobs` | Operation timeline projection | Operation row storing mutable attempt history or current lease state |
| Command delivery | Broker plus optional `runtime_commands` outbox/observability row | Service cursor, command log projection | Runtime state transitions inferred from command presence alone |
| Provider/channel credential | Settings/credential store referenced by id | Capability envelope stores credential ref only | Credential values in operation, command, job, projection, package export, logs, or tests |
| Provider request/response payload | Artifact/payload store by immutable ref | Redacted diagnostic summary | Raw provider payload copied into jobs, projections, cache, or runtime node output |
| Artifact/file/media output | Artifact/payload store by immutable artifact id/version | `runtime_nodes.outputRef`, preview read model, optional rebuildable artifact-output index | Inline artifact blobs in runtime nodes, jobs, channel events, or workbook source |
| Cache reuse | Cache store keyed by canonical fingerprint | Diagnostic cache hit/miss event | Cache entry storing pending/control/failed/display-only values as reusable output |
| Audit/timeline event | Append-only `runtime_events` or domain audit log | Operation timeline read model | Mutable status fields used as audit history |
| Mobile/run/status projection | `runtime_read_models` rebuilt from graph/operations/events | Client cache | Status row that can advance/reconcile/reset lifecycle |

### Minimal Store Shape

Runtime V2 should prefer these concrete stores and avoid adding side tables until
one of the categories above requires them:

1. `authoring_documents`
   - owns source, user metadata, presentation, named refs, package definitions,
     settings refs, and resource bindings;
   - never owns computed output, current runtime state, operation lifecycle, job
     status, cache identity, or provider payload.
2. `runtime_nodes`
   - one row per committed executable node;
   - owns `owner`, `sourceRef`, `sourceVersion`, `dependencyFingerprint`,
     `outputVersion`, `state`, `outputRef`, `activeOperationId`, `lastErrorRef`;
   - does not store ordinary source text, duplicated display values, job state,
     cache ids, or provider payloads.
3. `runtime_edges`
   - one logical dependency relation per node/resource/event edge;
   - may compress ranges for storage, but expansion/fingerprint must be
     deterministic and explainable;
   - stale edge cleanup is part of the same committed graph mutation as source
     change handling.
4. `runtime_operations`
   - owns effect intent, idempotency, required dependency fingerprint, operation
     state, result/control refs, actor/capability envelope, audit ids, and
     timestamps;
   - does not own worker lease details or mutable attempt history.
5. `runtime_jobs`
   - owns worker attempts only: operation id, queue family, lease, heartbeat,
     attempt number, timeout, provider attempt ref, failure/control reason;
   - does not own final reusable output or product lifecycle state.
6. `artifact_payload_store`
   - owns immutable artifacts, payloads, provider payload refs, transcripts,
     package blobs, thumbnails, and integrity metadata;
   - runtime nodes and operations refer to it by immutable refs only.
7. `runtime_events`
   - append-only mutation/audit/timeline events with tenant/workspace scope,
     actor/service, correlation id, operation id, node id where applicable, and
     redacted payload refs;
   - projections and debugging read from events, but events do not replace the
     current state in `runtime_nodes`/`runtime_operations`.
8. `runtime_commands`
   - optional durable outbox/command observability table when broker visibility
     is insufficient;
   - stores command kind, operation id, owner, idempotency key, not-before time,
     payload ref, lease/delivery metadata, and dead-letter reason;
   - command presence never means work is complete.
9. `runtime_service_cursors`
   - service/partition cursor only;
   - no product state.
10. `runtime_read_models`
   - concrete projection tables for workbook patches, mobile status, action
     requests, schedule history, operation timeline, and artifact previews;
   - all rows are rebuildable and cannot be used for execution decisions.

The previously proposed `runtime_artifact_refs` table is not a source of truth.
Keep it only if query performance requires a rebuildable index from runtime
outputs to artifact ids. It must be derivable from `runtime_nodes.outputRef`,
`runtime_operations.resultRef`, and artifact metadata. If it cannot be rebuilt
losslessly, the model is wrong.

### Duplication Rules

- Store `operationId` on a job; do not store a mutable `jobRef` as operation
  authority. An operation can have multiple attempts.
- Store `activeOperationId` on a runtime node only as the current owner of an
  effectful pending/running state. Historical operations are read from the
  operation ledger/events.
- Store `dependencyFingerprint` on the node as a compact committed summary of
  `runtime_edges` plus dependency output versions. Do not add separate
  dependency version counters.
- Store short display previews only in read models or payload metadata. They are
  never freshness, cache, or equality inputs.
- Store output identity as exactly one `outputRef` shape per node version:
  inline scalar, structured payload ref, artifact ref, spill group ref, or empty
  null. Do not allow inline value plus stale payload ref.
- Store control outcomes separately from provider outputs. A control outcome may
  explain why an operation waited, skipped, superseded, or cancelled; it cannot
  be a `resultRef` for downstream dependency resolution.
- Store schedule definitions as operations/authoring descriptors and due
  occurrences as commands/events. Do not copy temporary invocation sheet state
  into schedules.
- Store voice call private operator state under the channel operation payload or
  private event refs, never in public transcript/output projections.

### Data Model Rejection Tests

Reject a proposed table or field if any answer is "yes":

1. Can it disagree with an existing source-of-truth field and there is no clear
   winner?
2. Is it needed only because a read endpoint wants to repair or advance state?
3. Does it duplicate source text, output value, job state, or credential
   material already owned elsewhere?
4. Is it impossible to rebuild from source-of-truth stores, events, and artifact
   refs?
5. Would a worker or UI make a runtime decision from this field instead of the
   graph/operation ledger?
6. Does it store provider/channel raw payload where a redacted immutable payload
   ref would be enough?
7. Does it mix product state and delivery mechanics in the same row?

## Minimal Storage Model

Runtime V2 can be implemented with these logical stores:

### `runtime_nodes`

Canonical node state and output pointers.

Suggested key:

```text
ownerKind + ownerId + nodeId
```

### `runtime_edges`

Committed dependencies between nodes/resources/events.

### `runtime_operations`

Effectful operation ledger and idempotency surface.

### `runtime_jobs`

Worker attempts, leases, backend routing, and attempt history. This can wrap the
existing Jobs table during migration.

### `runtime_artifact_refs` Optional Index

Optional rebuildable index from runtime outputs/operation results to
artifacts/payloads. The actual artifact store remains separate, and the
canonical output identity stays on `runtime_nodes.outputRef` or
`runtime_operations.resultRef`.

### `runtime_events`

Append-only mutation and timeline events for debugging, websocket projection,
and audit.

### `runtime_read_models`

Projection tables for:

- workbook cell patches;
- mobile run status;
- operation timeline;
- action requests;
- schedules;
- package export summaries.

Read models may be split into concrete tables where needed. They are not
runtime authority.

### `runtime_commands` Optional Outbox

Durable command outbox/read model when the broker is not the only source of
command observability. Stores command kind, operation id, owner, idempotency
key, `notBeforeAt`, delivery attempts, lease state, payload ref, and
dead-letter reason. Command presence is transport state, not product
completion.

### `runtime_service_cursors`

Durable event consumer cursors by service and partition. Projection and follow-up
services use these cursors to resume after restart without scanning unbounded
history or relying on in-process timers.

## Metadata To Drop From The Core

Runtime V2 should avoid these legacy authority patterns:

- duplicated top-level cell runtime fields plus nested `cell.runtime`;
- `source` and `sourceType` in runtime records for ordinary formula/AI cells;
- separate `dependencyVersion` when a committed `dependencyFingerprint` is the
  actual freshness input;
- per-cell `computedVersion` in dependency signatures when it can reference
  uncommitted compute-wave state;
- display previews and truncation flags as freshness inputs;
- stale payload refs surviving beside new inline values;
- skipped/control job envelopes stored as completed AI answers;
- job history as the source of current cell/run state;
- repair logic inside read/status endpoints;
- `setTimeout` or `setInterval` as runtime progress mechanisms;
- read-side enqueue/reconcile paths that create jobs while answering status;
- provider polling loops that are not tied to a durable operation lease or
  follow-up command;
- hidden temporary invocation sheets as durable mobile or scheduled owners;
- separate fallback parsers for runtime-critical formula syntax.
