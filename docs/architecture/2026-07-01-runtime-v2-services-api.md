# 2026-07-01 Runtime V2 Services And API Surface

Reference document extracted from the Runtime V2 core blueprint. It owns service boundaries, deployable shape, public API endpoints, internal command/event handlers, operator endpoints, and realtime delivery contracts.

## Service-Oriented Core

Runtime V2 should be implemented as a set of small internal services with clear
ownership boundaries. These can start as modules in one deployable worker
process, but their contracts must be message-oriented so they can later be split
into separate workers or services without changing runtime semantics.

### Service Rules

- A service owns one bounded concern and one set of queues.
- A service receives commands/events, claims work, writes through the runtime
  mutation path, and emits follow-up events.
- A service never reads UI state to decide execution.
- A service never calls another service by reaching into its tables and running
  private code. It sends a command or emits an event.
- A service can be restarted without losing progress because its cursor,
  leases, and idempotency keys are durable.
- A service has deterministic unit tests for command handling and integration
  tests for queue/message behavior.

### Core Services

`authoring-service`

- Owns workbook source changes, source versions, names, presentation metadata,
  and package authoring input.
- Emits `source.changed` and `authoring.snapshot.updated`.
- Does not compute runtime output.

`dependency-service`

- Owns parsing source with the shared formula/mention engine, expanding ranges,
  resolving named refs, and writing graph edges.
- Emits `dependencies.updated` and `nodes.stale`.
- Does not call providers or write final outputs.

`scheduler-service`

- Owns schedule records, recurrence expansion, due-occurrence claiming, and
  schedule target commands.
- Emits `schedule.due`, `schedule.paused`, `schedule.completed`, and
  `schedule.failed`.
- Replaces timer-based schedule execution with durable due-time queues or broker
  delayed delivery.

`planner-service`

- Owns deciding what operation should exist for a stale/blocked node.
- Creates or reuses operations using canonical fingerprints.
- Emits `operation.created`, `operation.reused`, or `node.blocked`.
- Does not execute provider calls.

`operation-service`

- Owns operation state transitions, idempotency, leases, retries, cancellation,
  supersede, and terminal control outcomes.
- Emits operation lifecycle events.
- Does not know provider-specific APIs.

`formula-service`

- Owns pure formula evaluation and local deterministic transforms.
- Consumes `node.evaluate.pure`.
- Writes resolved/failed runtime node outputs through the mutation service.

`ai-service`

- Owns AI provider execution for text, list/table, `BRAINSTORM`, and AI-backed
  artifact planning.
- Consumes AI operation commands.
- Writes provider result refs, never cell state directly.

`artifact-service`

- Owns image/video/audio/website/document/file generation, artifact storage,
  thumbnails, and artifact metadata.
- Consumes artifact operation commands.
- Emits `artifact.materialized` with immutable artifact refs.

`channel-service`

- Owns provider-normalized channel actions and channel event ingestion.
- Consumes channel action operations and provider webhook/poll events.
- Emits normalized channel events and action result refs.

`conversation-service`

- Owns `CONFIRM`, `INTERACT`, action requests, runtime conversations, message
  threads, and user responses.
- Emits `conversation.waiting`, `conversation.responded`, and
  `operation.approved`/`operation.rejected`.

`virtual-run-service`

- Owns virtual formula run graphs, package revision binding, portable snapshot
  execution, internal step advancement, and output projection.
- Consumes run start/advance commands.
- Never advances from mobile status polling.

`mobile-run-service`

- Owns mobile-installed automation run creation, actor/device context,
  schedule-owned run descriptors, and mobile read-model projection.
- Sends virtual run commands instead of executing workbook logic directly.

`cache-service`

- Owns cache lookup/write/invalidation over operation fingerprints and immutable
  result refs.
- Cannot store control outcomes or pending placeholders as reusable results.

`projection-service`

- Owns rebuildable read models: workbook patches, mobile status, operation
  timeline, action requests, schedule history, and artifact previews.
- Consumes committed runtime events.
- Never repairs runtime state.

`notification-service`

- Owns websocket delivery, mobile push, and external notifications.
- Consumes projection/runtime events.
- Delivery failure does not roll back runtime state.

### Service Deployment Shape

The initial deployment can remain one web process plus one worker process, but
the code should be organized as if each service is independently deployable:

- each service has a command handler module;
- each service has explicit input/output message schemas;
- each service has a queue/consumer name;
- each service has metrics for claimed, completed, failed, retried, and
  dead-lettered messages;
- each service can be disabled or scaled without changing other services'
  private code.

For production scale, workers can split by queue family:

- graph/planner workers;
- AI provider workers;
- artifact/media workers;
- channel workers;
- virtual/mobile run workers;
- projection/notification workers.

### Service API Surface By Stage

Runtime V2 should expose a small public API and a larger internal command/event
surface. Stage 0 must not create public endpoints for every internal service.
External clients call `api-control` endpoints. Internal services consume
commands/events and may expose admin/debug endpoints only behind operator
authorization.

Endpoint conventions:

- Public API: `POST/GET /api/v2/...`
- Internal worker command kind: `runtime.*`, `operation.*`, `projection.*`
- Operator/admin API: `GET/POST /api/admin/runtime/v2/...`
- Webhook ingress: `POST /api/v2/webhooks/...`

`api-control`

Public endpoints:

- `POST /api/v2/workbooks/:workbookId/source-changes`
  - Commit authored source/mode/metadata/resource-binding changes.
- `POST /api/v2/workbooks/:workbookId/compute`
  - Request compute for explicit cells/ranges under the V2 bridge.
- `POST /api/v2/workbooks/:workbookId/run`
  - Run selected cells or a workbook-scoped command such as Run All.
- `GET /api/v2/workbooks/:workbookId/cells/:cellId`
  - Read authorized cell projection and runtime summary.
- `GET /api/v2/workbooks/:workbookId/operations`
  - Read operation timeline filtered by cell/run/kind/state.
- `POST /api/v2/workbooks/:workbookId/shadow-compare`
  - Start/inspect V2 contract comparison for allowlisted workbooks.
- `GET /api/v2/realtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/events`
  - Read owner-scoped projection event envelopes with cursor-based gap
    recovery. This endpoint is read-only and cannot advance runtime state.
- `GET /api/v2/runtime/commands/:commandId`
  - Read a durable command row for worker/operator diagnostics.
- `POST /api/v2/runtime/commands/claim-next`
  - Lease the next due queued command for worker execution.
- `POST /api/v2/runtime/commands/process-next`
  - Lease and process the next due queued command in one worker call.
- `POST /api/v2/runtime/commands/:commandId/process`
  - Process a specific command idempotently; completed commands return their
    stored result.
- `POST /api/v2/runtime/commands/:commandId/retry`
  - Requeue a failed, canceled, or dead-lettered command with durable
    `notBeforeAt` timing.
- `POST /api/v2/runtime/commands/:commandId/cancel`
  - Cancel a queued, running, or failed command without treating command
    transport state as product truth.
- `POST /api/v2/runtime/commands/:commandId/dead-letter`
  - Mark a poisoned or exhausted command as dead-lettered for diagnostics and
    explicit operator recovery.

Internal commands/events:

- emits `source.changed`, `authoring.snapshot.updated`;
- emits `runtime.graph.rebuild_owner` or `runtime.node.evaluate` when an
  accepted source change needs runtime work.
- every persisted Stage 0 command/event row carries `schemaVersion: 1`;
- unsupported command schema versions are poison messages and must move to
  dead-letter/quarantine with typed error details, not ordinary failed/retry.

Stage:

- Stage 0 required: source changes, explicit compute/run, cell projection,
  operation timeline, shadow compare.
- Stage 2+: package install/update, mobile automation run, schedule endpoints.
- Stage 4+: enterprise policy, audit, quota, schema registry endpoints.

`runtime-coordinator`

Public endpoints:

- none in Stage 0. It is an internal service/module.

Internal commands:

- `runtime.graph.apply_source_change`
- `runtime.graph.rebuild_owner`
- `runtime.node.evaluate`
- `runtime.node.apply_result`
- `runtime.node.mark_stale`
- `runtime.node.block`

Internal events:

- `dependencies.updated`
- `nodes.stale`
- `runtime.node.pending`
- `runtime.node.running`
- `runtime.node.resolved`
- `runtime.node.failed`
- `runtime.node.superseded`

Operator endpoints:

- `GET /api/admin/runtime/v2/owners/:ownerId/graph`
- `POST /api/admin/runtime/v2/owners/:ownerId/rebuild-graph`
- `POST /api/admin/runtime/v2/nodes/:nodeId/retry`

Stage:

- Stage 0 required as module.
- Stage 3 can split into graph/planner/formula worker group.

`dependency-service`

Public endpoints:

- none for execution. UI autocomplete can use existing formula-help APIs or a
  read-only parser helper through `api-control`.

Internal commands:

- `runtime.dependencies.collect`
- `runtime.dependencies.expand_range`
- `runtime.dependencies.rebuild_owner`

Internal events:

- `dependencies.updated`
- `dependencies.invalid`

Operator endpoints:

- `GET /api/admin/runtime/v2/nodes/:nodeId/dependencies`
- `GET /api/admin/runtime/v2/owners/:ownerId/dependency-explain`

Stage:

- Stage 0 required as shared parser/dependency module.

`planner-service`

Public endpoints:

- none.

Internal commands:

- `runtime.planner.plan_node`
- `runtime.planner.plan_owner`
- `runtime.planner.supersede_operation`

Internal events:

- `operation.created`
- `operation.reused`
- `node.blocked`
- `node.noop_reused`

Operator endpoints:

- `POST /api/admin/runtime/v2/nodes/:nodeId/plan`
- `GET /api/admin/runtime/v2/nodes/:nodeId/plan-explain`

Stage:

- Stage 0 required for AI value cells and spill freshness.

`operation-service`

Public endpoints:

- `GET /api/v2/operations/:operationId`
  - Read authorized operation summary and timeline.
- `POST /api/v2/operations/:operationId/cancel`
  - Request cancellation when actor is authorized.
- `POST /api/v2/operations/:operationId/retry`
  - Request retry when operation kind/state allows it.

Internal commands:

- `operation.create_or_reuse`
- `operation.claim`
- `operation.complete`
- `operation.fail`
- `operation.cancel`
- `operation.supersede`
- `operation.apply_result`

Internal events:

- `operation.created`
- `operation.claimed`
- `operation.completed`
- `operation.failed`
- `operation.cancelled`
- `operation.superseded`

Operator endpoints:

- `GET /api/admin/runtime/v2/operations/:operationId`
- `POST /api/admin/runtime/v2/operations/:operationId/force-dlq`
- `POST /api/admin/runtime/v2/operations/:operationId/replay-apply`

Stage:

- Stage 0 required for AI value cells.
- Stage 1 gains durable leases/retry/DLQ.

`formula-service`

Public endpoints:

- none.

Internal commands:

- `runtime.formula.evaluate`
- `runtime.formula.evaluate_batch`

Internal events:

- `formula.evaluated`
- `formula.failed`

Operator endpoints:

- `POST /api/admin/runtime/v2/formula/evaluate-dry-run`
  - Evaluate against a snapshot without committing output.

Stage:

- Stage 0 required for pure formulas.

`ai-service`

Public endpoints:

- none for provider execution. User-triggered runs enter through
  `api-control` or operation endpoints.

Internal commands:

- `operation.execute.ai`
- `operation.poll.ai`
- `operation.apply.ai_result`

Internal events:

- `ai.requested`
- `ai.provider_call_started`
- `ai.provider_call_completed`
- `ai.provider_call_failed`
- `ai.result_ready`

Operator endpoints:

- `GET /api/admin/runtime/v2/ai/operations/:operationId`
- `POST /api/admin/runtime/v2/ai/providers/:providerId/pause`
- `POST /api/admin/runtime/v2/ai/providers/:providerId/resume`

Stage:

- Stage 0 required for AI value cells.
- Stage 3 gains provider limits, retry budgets, and circuit breakers.

`artifact-service`

Public endpoints:

- `GET /api/v2/artifacts/:artifactId`
  - Authorized artifact metadata.
- `GET /api/v2/artifacts/:artifactId/download`
  - Authorized download or signed redirect.
- `POST /api/v2/uploads`
  - Create direct upload intent when needed.
- `POST /api/v2/uploads/:uploadId/complete`
  - Complete and verify direct upload.
- `POST /api/v2/artifacts/:artifactId/share`
  - Create explicit share projection when authorized.
- `DELETE /api/v2/artifacts/:artifactId/share/:shareId`
  - Revoke share projection.

Internal commands:

- `operation.execute.artifact`
- `artifact.extract`
- `artifact.generate_preview`
- `artifact.materialize`
- `artifact.cleanup`

Internal events:

- `artifact.uploaded`
- `artifact.extracted`
- `artifact.materialized`
- `artifact.preview_ready`
- `artifact.share_created`
- `artifact.share_revoked`

Operator endpoints:

- `POST /api/admin/runtime/v2/artifacts/:artifactId/rebuild-preview`
- `POST /api/admin/runtime/v2/artifacts/:artifactId/quarantine`

Stage:

- Stage 1 minimal for generated artifacts and payloads.
- Stage 2+ for uploads/share revocation/public reports.

`channel-service`

Public endpoints:

- `GET /api/v2/channels`
  - List authorized installed channels/connectors.
- `POST /api/v2/channels/:connectorId/connect`
  - Start OAuth/API-key connection flow.
- `POST /api/v2/channels/:channelId/test`
  - Test credential/capability.
- `DELETE /api/v2/channels/:channelId`
  - Disconnect/uninstall connector.
- `POST /api/v2/webhooks/channels/:connectorId`
  - Provider webhook ingress with verification.

Internal commands:

- `operation.execute.channel_action`
- `channel.poll`
- `channel.normalize_event`
- `channel.disconnect_cleanup`

Internal events:

- `channel.connected`
- `channel.disconnected`
- `channel.event.received`
- `channel.action_completed`
- `channel.action_failed`

Operator endpoints:

- `POST /api/admin/runtime/v2/channels/:channelId/pause`
- `POST /api/admin/runtime/v2/channels/:channelId/resume`
- `GET /api/admin/runtime/v2/channels/:channelId/cursors`

Stage:

- Stage 2 allowlisted connectors.
- Stage 4 connector app model, scopes, uninstall cleanup, policies.

`conversation-service`

Public endpoints:

- `GET /api/v2/action-requests`
  - List pending authorized approvals/interactions.
- `GET /api/v2/action-requests/:requestId`
  - Read request detail.
- `POST /api/v2/action-requests/:requestId/respond`
  - Approve/reject/respond.
- `GET /api/v2/conversations/:conversationId`
  - Read authorized conversation thread/projection.
- `POST /api/v2/conversations/:conversationId/messages`
  - Add user message for `INTERACT`.

Internal commands:

- `conversation.create_request`
- `conversation.apply_response`
- `conversation.continue`
- `conversation.expire_request`

Internal events:

- `conversation.waiting`
- `conversation.responded`
- `operation.approved`
- `operation.rejected`

Operator endpoints:

- `GET /api/admin/runtime/v2/action-requests/:requestId`
- `POST /api/admin/runtime/v2/action-requests/:requestId/cancel`

Stage:

- Stage 1 basic `CONFIRM`.
- Stage 2 `INTERACT` and mobile approvals.

`virtual-run-service`

Public endpoints:

- `POST /api/v2/packages/:packageId/runs`
  - Start revision-bound package run.
- `GET /api/v2/runs/:runId`
  - Read run summary.
- `GET /api/v2/runs/:runId/outputs`
  - Read output projections.
- `POST /api/v2/runs/:runId/cancel`
  - Cancel run when allowed.
- `POST /api/v2/runs/:runId/rerun`
  - Create rerun from same revision/input snapshot where allowed.

Internal commands:

- `virtual_run.start`
- `virtual_run.advance`
- `virtual_run.apply_step_result`
- `virtual_run.materialize_outputs`
- `virtual_run.cancel`

Internal events:

- `virtual_run.started`
- `virtual_run.step_waiting`
- `virtual_run.step_resolved`
- `virtual_run.completed`
- `virtual_run.failed`

Operator endpoints:

- `GET /api/admin/runtime/v2/runs/:runId/graph`
- `POST /api/admin/runtime/v2/runs/:runId/advance`
- `POST /api/admin/runtime/v2/runs/:runId/rebuild-projection`

Stage:

- Stage 2 required.

`mobile-run-service`

Public endpoints:

- `GET /api/v2/mobile/automations`
  - List installed automations.
- `POST /api/v2/mobile/automations/:installationId/runs`
  - Start mobile run.
- `GET /api/v2/mobile/runs/:runId/status`
  - Projection-only status read.
- `GET /api/v2/mobile/runs/:runId/outputs`
  - Read completed/pending output projections.
- `GET /api/v2/mobile/runs`
  - Run history.

Internal commands:

- `mobile_run.create`
- `mobile_run.bind_inputs`
- `mobile_run.project_status`
- `mobile_run.schedule`

Internal events:

- `mobile_run.created`
- `mobile_run.status_projected`
- `mobile_run.completed`
- `mobile_run.failed`

Operator endpoints:

- `GET /api/admin/runtime/v2/mobile/runs/:runId`
- `POST /api/admin/runtime/v2/mobile/runs/:runId/rebuild-status`

Stage:

- Stage 2 required.
- Status endpoint remains read-only in every stage.

`scheduler-service`

Public endpoints:

- `GET /api/v2/schedules`
  - List authorized schedules.
- `POST /api/v2/schedules`
  - Create `RUN_AT`/`RUN_ON` schedule descriptor.
- `GET /api/v2/schedules/:scheduleId`
  - Read schedule and occurrence history.
- `PATCH /api/v2/schedules/:scheduleId`
  - Pause/resume/update allowed fields.
- `DELETE /api/v2/schedules/:scheduleId`
  - Cancel schedule.

Internal commands:

- `schedule.create`
- `schedule.materialize_due_occurrence`
- `schedule.execute_occurrence`
- `schedule.pause`
- `schedule.cancel`

Internal events:

- `schedule.created`
- `schedule.occurrence.due`
- `schedule.occurrence.created`
- `schedule.paused`
- `schedule.cancelled`

Operator endpoints:

- `POST /api/admin/runtime/v2/schedules/:scheduleId/materialize-now`
- `GET /api/admin/runtime/v2/schedules/due`

Stage:

- Stage 2 required for runtime-owned schedules.

`projection-service`

Public endpoints:

- `GET /api/v2/projections/workbooks/:workbookId`
  - Workbook projection snapshot for V2-enabled clients.
- `GET /api/v2/projections/runs/:runId`
  - Run projection snapshot.
- `GET /api/v2/projections/operations/:operationId/timeline`
  - Operation timeline projection.

Internal commands:

- `projection.rebuild_owner`
- `projection.apply_event`
- `projection.coalesce_owner`
- `projection.emit_patch`

Internal events:

- `projection.updated`
- `projection.rebuild_completed`
- `projection.lag_detected`

Operator endpoints:

- `POST /api/admin/runtime/v2/projections/:ownerId/rebuild`
- `GET /api/admin/runtime/v2/projections/:ownerId/diff`

Stage:

- Stage 0 inline handler for workbook patches.
- Stage 1+ durable queue.

`notification-service`

Public endpoints:

- existing websocket/SSE subscription endpoints can be reused;
- `POST /api/v2/notifications/test` for authorized push/email test when
  supported.

Internal commands:

- `notification.deliver.websocket`
- `notification.deliver.push`
- `notification.deliver.email`
- `notification.retry_delivery`

Internal events:

- `notification.delivered`
- `notification.failed`

Operator endpoints:

- `GET /api/admin/runtime/v2/notifications/:ownerId`
- `POST /api/admin/runtime/v2/notifications/:notificationId/retry`

Stage:

- Existing delivery in Stage 0/1.
- Split only when projection/notification load requires it.

### WebSocket, SSE, And Mobile Push Contract

Realtime delivery is a projection channel only. WebSocket, SSE, and mobile push
must never own runtime state, advance runs, repair stale nodes, apply provider
results, or enqueue jobs. They deliver committed projection events produced by
`projection-service` and `notification-service`.

Canonical flow:

```text
runtime mutation -> runtime_events -> projection-service
-> runtime_read_models -> notification-service -> websocket/SSE/mobile push
```

Allowed event types for workbook/web clients:

- `workbook.patch`
  - changed cells, canonical state codes, output refs, display previews,
    explicit target cells, and projection version.
- `operation.timeline.updated`
  - operation id, state, progress summary, annotations, and latest attempt
    summary.
- `action_request.created` / `action_request.updated`
  - `CONFIRM`, `INTERACT`, and approval state.
- `artifact.preview.ready`
  - preview metadata and authorized artifact refs.
- `schedule.updated`
- `channel.event.received`
- `run.status.updated`

Allowed event types for mobile clients:

- `mobile_run.status.updated`
- `mobile_run.output.updated`
- `action_request.created`
- `action_request.updated`
- `artifact.preview.ready`
- `notification.summary`

Mobile push/WebSocket is a fast hint, not authority. The authoritative mobile
state remains the projection read endpoint:

```text
push/websocket event -> client GET status/output projection -> render
```

Message envelope:

```json
{
  "eventId": "evt_...",
  "schemaVersion": 1,
  "tenantId": "tenant_...",
  "workspaceId": "workspace_...",
  "ownerKind": "workbook",
  "ownerId": "workbook_...",
  "projectionVersion": 42,
  "type": "workbook.patch",
  "createdAt": "2026-07-01T00:00:00.000Z",
  "payload": {}
}
```

Client idempotency key:

```text
ownerId + projectionVersion + eventId
```

Subscription scopes:

- `/workspaces/:workspaceId`
- `/workbooks/:workbookId`
- `/runs/:runId`
- `/operations/:operationId`
- `/action-requests`
- `/mobile/user/:userId`
- `/mobile/runs/:runId`

Subscribing to a scope is not authorization by itself. Every subscription and
payload must be authorized against the same workspace/workbook/run/artifact
permission model used by read endpoints. Payloads are projections, not raw
provider payloads.

Gap recovery:

- each owner projection has a monotonic `projectionVersion`;
- `projectionVersion`/`projectionSequence` are per-owner numeric versions, while
  `projectionFingerprint` is the content hash used for dedupe/debugging;
- `runtime_v2_projection_sequences` allocates the owner sequence independently
  from the projection snapshot so replay ordering is not inferred from stale
  read-model state;
- clients apply only newer versions for an owner;
- if a client observes a gap, stale connection, or dropped patch, it must fetch
  the projection snapshot;
- backend recovery for delivery gaps is snapshot/refetch, not runtime repair.

Delivery state is not runtime state. It may track:

- connection id;
- subscription scopes;
- last sent event id;
- optional client ack for delivery optimization;
- last seen time;
- backpressure/drop reason.

Delivery ack does not change runtime nodes, operations, jobs, or schedules.

Backpressure behavior:

- slow clients receive coalesced owner patches where possible;
- if the server cannot deliver a complete patch stream, it sends
  `projection.refetch_required`;
- delivery queues have bounded memory and age limits;
- projection lag never creates runtime commands.

Forbidden realtime patterns:

- WebSocket message starts `virtual_run.advance`.
- Status subscription calls reconcile/repair.
- Delivery ack marks operation/job/cell as resolved.
- Missing client ack causes provider retry or backend rerun.
- WebSocket reconnect scans job history and enqueues work.
- Client-local state is treated as runtime authority.

Stage behavior:

- Stage 0: expose an owner-scoped `/api/v2/realtime/.../events` cursor feed for
  committed projection events. WebSocket/SSE/mobile push can use the same
  envelope later; gap recovery is full projection snapshot fetch.
- Stage 1: add operation timeline, artifact preview, and action request updates.
- Stage 2: add mobile run status/output events, mobile push, schedules, and
  channel/action events.
- Stage 3: add projection coalescing, slow-client backpressure, and
  `projection.refetch_required`.
- Stage 4: add enterprise audit/retention policy for subscription and delivery
  metadata where required.

`cache-service`

Public endpoints:

- none.

Internal commands:

- `cache.lookup`
- `cache.write`
- `cache.invalidate`
- `cache.compact`

Internal events:

- `cache.hit`
- `cache.miss`
- `cache.invalidated`

Operator endpoints:

- `GET /api/admin/runtime/v2/cache/:cacheKey`
- `POST /api/admin/runtime/v2/cache/invalidate-owner`

Stage:

- Stage 0 shared module for fingerprint lookup.
- Stage 3+ policy-governed owner if needed.

`quota-cost-service`

Public endpoints:

- `GET /api/v2/usage`
  - User/workspace-visible usage summary where product exposes it.

Internal commands:

- `quota.check_operation`
- `quota.reserve`
- `quota.commit`
- `quota.release`
- `cost.record_usage`

Internal events:

- `quota.allowed`
- `quota.denied`
- `quota.degraded`
- `cost.usage_recorded`

Operator/admin endpoints:

- `GET /api/admin/runtime/v2/quotas`
- `PUT /api/admin/runtime/v2/quotas/:scopeId`
- `GET /api/admin/runtime/v2/costs`
- `POST /api/admin/runtime/v2/kill-switches`
- `DELETE /api/admin/runtime/v2/kill-switches/:switchId`

Stage:

- Stage 0 allowlist only.
- Stage 3 enforced budgets.
- Stage 4 enterprise control plane.

`schema-registry`

Public endpoints:

- `GET /api/v2/schemas/:schemaName`
  - Published schema for SDK/platform users when public platform is enabled.

Internal commands:

- `schema.validate_message`
- `schema.publish_version`
- `schema.deprecate_version`

Internal events:

- `schema.version_published`
- `schema.version_deprecated`
- `schema.validation_failed`

Operator/admin endpoints:

- `POST /api/admin/runtime/v2/schemas`
- `GET /api/admin/runtime/v2/schemas/:schemaName/compatibility`

Stage:

- Stage 0 static fixtures only.
- Stage 4 public platform contract surface.
