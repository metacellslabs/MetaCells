export const RUNTIME_V2_API_PREFIX = '/api/v2';
export const RUNTIME_V2_CONTRACT_VERSION = '2026-07-24.runtime-v2.enterprise';
export const RUNTIME_V2_COMMAND_SCHEMA_VERSION = 1;
export const RUNTIME_V2_EVENT_SCHEMA_VERSION = 1;

export const RUNTIME_V2_SURFACES = Object.freeze([
  'web-workbook',
  'mobile-automation',
  'package-runtime',
  'schedule-runtime',
  'channel-runtime',
  'artifact-runtime',
  'operator-runtime',
]);

export const RUNTIME_V2_STATE_MODEL = Object.freeze([
  'accepted',
  'planned',
  'queued',
  'running',
  'waiting',
  'completed',
  'failed',
  'canceled',
  'dead_lettered',
  'expired',
]);

export const RUNTIME_V2_CONTRACT_GROUPS = Object.freeze([
  {
    id: 'authoring',
    purpose: 'Workbook/package source, settings, resources, and permissions.',
  },
  {
    id: 'commands',
    purpose: 'Compute, run, approve/reject, cancel, retry, schedule, export, install, and channel action commands.',
  },
  {
    id: 'projections',
    purpose: 'Workbook cells, runtime status, operation timeline, artifacts, run output, schedule history, and mobile status.',
  },
  {
    id: 'realtime',
    purpose: 'Authorized projection events with versioning and gap recovery.',
  },
  {
    id: 'errors',
    purpose: 'Typed validation, blocked, waiting, failed, expired, canceled, permission, provider, quota, and conflict errors.',
  },
  {
    id: 'identity',
    purpose: 'Tenant, workspace, actor, device, package installation, credential refs, and capability checks.',
  },
  {
    id: 'artifacts',
    purpose: 'Authenticated file/artifact routes or signed URLs with consistent metadata and lifecycle state.',
  },
]);

export const RUNTIME_V2_BOOTSTRAP_ENDPOINTS = Object.freeze([
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/health`,
    auth: 'public',
    purpose: 'Readiness probe for the parallel Runtime V2 API namespace.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/capabilities`,
    auth: 'public',
    purpose: 'Discovery endpoint for supported surfaces, contract groups, and rollout mode.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/contracts`,
    auth: 'public',
    purpose: 'Machine-readable contract summary for web/mobile integration planning.',
  },
]);

export const RUNTIME_V2_STAGE0_ENDPOINTS = Object.freeze([
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/authoring/workbooks/:workbookId/sheets/:sheetId/cells/:cellId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Write Runtime V2 workbook-cell source, then mark downstream V2 projections waiting when the source changes.',
  },
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/authoring/workbooks/:workbookId/sheets/:sheetId/cells`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Batch-write Runtime V2 workbook-cell sources for grid editing with downstream stale propagation.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/shadow-write`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Copy covered legacy workbook sources into the isolated Runtime V2 authoring model without changing legacy authority or legacy runtime state.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/shadow-compare`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Passively compare covered legacy workbook cells with Runtime V2 projections without enqueueing, repairing, or mutating either runtime.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/rollout`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read the effective per-workbook Runtime V2 mode, queue-family gates, and kill-switch state.',
  },
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/rollout`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Set explicit shadow/read/execution/v2-only mode and queue-family kill switches. v2-only verifies authoring migration before removing the legacy runtime snapshot.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/compute`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Submit a durable compute command for one cell and its dependencies. Inline processing may return completed dispatch state; HTTP 202 indicates an accepted command owned by a worker. Async downstream continuation is server-owned.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/sheets/:sheetId/compute`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Submit a durable batch compute command with V2-owned dependency planning. Completed AI, artifact, and formula operations continue dependents through persisted commands without a connected browser.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/sheets/:sheetId/patch`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Build a source-free compatibility cellPatchBySheet payload from Runtime V2 read models for allowlisted workbook clients.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/:commandId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read a Runtime V2 command row for worker/operator diagnostics without mutating runtime state.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/claim-next`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Claim the next due queued Runtime V2 command with a short lease for worker execution.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/process-next`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Claim and process the next due Runtime V2 command through the same durable command path used by inline Stage 0 compute.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/:commandId/process`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Process a specific Runtime V2 command idempotently; completed commands return their stored result.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/:commandId/heartbeat`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Renew the current worker-owned command lease and persist the worker-attempt heartbeat.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/:commandId/retry`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Move a failed, canceled, or dead-lettered Runtime V2 command back to queued with durable not-before retry timing.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/:commandId/cancel`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Cancel a queued, running, or failed Runtime V2 command without mutating product state.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/commands/:commandId/dead-letter`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Move a poisoned or exhausted Runtime V2 command to dead-letter state for diagnostics and explicit recovery.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/outbox/dispatch-next`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Atomically claim and acknowledge one durable Runtime V2 outbox delivery without treating transport delivery as product truth.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/maintenance/recover`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Recover expired command leases into delayed retry or reason-coded dead-letter state.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/queue/status`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Read queue-family depth, state counts, oldest pending age, and outbox delivery state without mutating runtime progress.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/dead-letters`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Read reason-coded Runtime V2 command dead letters with trace and owner context.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/governor/status`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Read active execution permits, provider circuit state, and retry budget consumption.',
  },
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/governor/policies/:tenantId`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Configure per-tenant/workbook/queue active limits, retry budget, and circuit-breaker thresholds.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workers/:workerId/control`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Read durable worker drain control for queue-family-aware shutdown.',
  },
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workers/:workerId/control`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Enable or clear durable global/queue-family drain mode without claiming new work.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/events/pull`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Pull an ordered owner-filtered event batch after a durable service cursor.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/events/ack`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Advance a service/partition cursor monotonically after successful idempotent event handling.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/events/coalesced-workbook-patches`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Coalesce projection events by latest runtime node without creating execution work.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/projections/rebuild`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Enqueue an owner-scoped projection rebuild command from Runtime V2 source-of-truth nodes and operations.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/artifacts`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Create an idempotent artifact materialization operation backed by immutable artifact input and output refs.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/artifacts/:operationId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read one workbook-scoped artifact operation without polling-driven repair or execution.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/conversations`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Create an idempotent human approval request that stores a deferred command descriptor.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/conversations/:conversationId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read conversation product state without applying or advancing a response.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/conversations/:conversationId/respond`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Accept an idempotent approve/reject response and enqueue durable response application.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/action-requests`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read the rebuildable action-request projection without creating runtime commands.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/runs`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Create a revision-bound virtual or mobile run from an immutable portable snapshot and capability manifest.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/runs/:runId/advance`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Enqueue the single idempotent advance command for a virtual/mobile run cursor.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/runs/:runId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read a passive virtual/mobile run projection without advancing the run.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/mobile/runs/:runId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read passive mobile run status; polling this endpoint creates zero commands.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/schedules`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Create a durable one-time or fixed-interval schedule with a replayable target descriptor and source fingerprint.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/schedules/materialize-due`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Enqueue explicit due-occurrence materialization; no local timer owns schedule progress.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/schedules/:scheduleId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read passive schedule status and next occurrence projection.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/schedules/:scheduleId/occurrences`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read durable schedule occurrence history without materializing or advancing occurrences.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/channels/actions`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Create an allowlisted channel operation with a credential ref, immutable input ref, and provider idempotency key.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/channels/operations/:operationId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read workbook-scoped channel operation state without retrying or repairing it.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/channels/events`,
    auth: 'bearer-runtime-v2-worker',
    purpose: 'Ingest a deduplicated normalized provider event cursor without credential material or raw payload duplication.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/sheets/:sheetId/cells/:cellId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read the Runtime V2 workbook-cell projection. This endpoint is projection-only.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/projections/workbooks/:workbookId/sheets/:sheetId/cells`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Batch-read Runtime V2 workbook-cell projections by explicit cell ids or range.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/timeline`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read Runtime V2 operations and events for one workbook cell owner.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/realtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/events`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read authorized Runtime V2 projection event envelopes for one workbook cell owner with cursor-based gap recovery.',
  },
]);

export const RUNTIME_V2_STAGE4_ENDPOINTS = Object.freeze([
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/usage`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Read tenant/workbook operation and cost usage without reserving quota.',
  },
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/quota`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Set enforced or monitor-only operation/cost budgets for the authenticated enterprise scope.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/audit/export`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Export redacted tenant/workspace audit events into an immutable NDJSON artifact.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/retention/preview`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Create a backed-up retention preview and short-lived approval token without deleting active work.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/retention/execute`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Compact only previewed terminal command history after immutable backup.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/restore-drill`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Rebuild one workbook projection and prove that external effects are not replayed.',
  },
  {
    method: 'GET',
    path: `${RUNTIME_V2_API_PREFIX}/schemas/:schemaName`,
    auth: 'public',
    purpose: 'Read a published Runtime V2 platform schema and example fixtures.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/schemas`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Publish an immutable versioned command, event, package, connector, operation, or webhook schema.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/packages/:packageId/revisions`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Publish an immutable package revision with snapshot, manifest, and release notes.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/packages/:packageId/install-preview`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Preview package capability/resource changes and approval requirements.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/packages/:packageId/install`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Install or update a package at an immutable pinned revision.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/packages/:packageId/rollback`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Roll a package installation pin back to a prior immutable revision.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/package-reviews/:reviewId`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Approve or reject a package installation or capability escalation review.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/enterprise/connectors`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Publish an immutable connector app manifest and version.',
  },
  {
    method: 'PUT',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/connectors/:connectorId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Install a scoped connector app using credential and webhook secret references only.',
  },
  {
    method: 'DELETE',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/workbooks/:workbookId/connectors/:connectorId`,
    auth: 'bearer-workbook-owner-allowlist',
    purpose: 'Revoke connector refs and remove only installation-owned cursors.',
  },
  {
    method: 'POST',
    path: `${RUNTIME_V2_API_PREFIX}/runtime/sandbox/fixtures/:kind/run`,
    auth: 'bearer-runtime-v2-operator',
    purpose: 'Run sanitized formula, package, or mock-channel contract fixtures without production credentials.',
  },
]);

export function buildRuntimeV2Error({
  code = 'runtime_v2_error',
  message = 'Runtime V2 request failed.',
  status = 500,
  details = {},
} = {}) {
  return {
    ok: false,
    error: {
      code: String(code || 'runtime_v2_error'),
      message: String(message || 'Runtime V2 request failed.'),
      status: Number.isFinite(status) ? status : 500,
      details: details && typeof details === 'object' ? details : {},
    },
  };
}

export function buildRuntimeV2Capabilities() {
  const v2OnlyDefault =
    String(process.env.NODE_ENV || '').trim().toLowerCase() === 'development';
  return {
    ok: true,
    runtime: 'v2',
    prefix: RUNTIME_V2_API_PREFIX,
    contractVersion: RUNTIME_V2_CONTRACT_VERSION,
    rolloutMode: v2OnlyDefault ? 'v2-only' : 'parallel',
    oldBackendDefault: !v2OnlyDefault,
    v2Switching: {
      level: RUNTIME_V2_API_PREFIX,
      rule: v2OnlyDefault
        ? 'Workbook runtime clients use Runtime V2 as the only authority.'
        : 'Production workbooks use Runtime V2 only after an explicit rollout.',
      fallback: v2OnlyDefault
        ? 'Legacy workbook runtime fallback is disabled.'
        : 'Existing non-v2 API routes remain available until explicit cutover.',
    },
    surfaces: [...RUNTIME_V2_SURFACES],
    stateModel: [...RUNTIME_V2_STATE_MODEL],
    contractGroups: RUNTIME_V2_CONTRACT_GROUPS.map((group) => ({ ...group })),
    endpoints: [
      ...RUNTIME_V2_BOOTSTRAP_ENDPOINTS.map((endpoint) => ({ ...endpoint })),
      ...RUNTIME_V2_STAGE0_ENDPOINTS.map((endpoint) => ({ ...endpoint })),
      ...RUNTIME_V2_STAGE4_ENDPOINTS.map((endpoint) => ({ ...endpoint })),
    ],
    schemas: {
      commandSchemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
      eventSchemaVersion: RUNTIME_V2_EVENT_SCHEMA_VERSION,
      poisonMessageRule:
        'Unsupported command/event schema versions must be isolated in dead-letter/quarantine state instead of being retried as ordinary failures.',
    },
  };
}

export function buildRuntimeV2Contracts() {
  const v2OnlyDefault =
    String(process.env.NODE_ENV || '').trim().toLowerCase() === 'development';
  return {
    ok: true,
    runtime: 'v2',
    prefix: RUNTIME_V2_API_PREFIX,
    contractVersion: RUNTIME_V2_CONTRACT_VERSION,
    invariant: 'A backend implemented behind /api/v2 must expose explicit authoring, command, projection, realtime, error, identity, and artifact contracts before web or mobile screens depend on it.',
    switching: {
      oldBackend: v2OnlyDefault
        ? 'Legacy workbook runtime routes are rejected and never used as fallback.'
        : 'Legacy workbook runtime remains available only for workbooks without an exclusive V2 rollout.',
      v2Backend: 'Only /api/v2 routes are allowed to execute Runtime V2 behavior.',
      clientRule: v2OnlyDefault
        ? 'Workbook clients must use Runtime V2 authoring, command, and projection contracts.'
        : 'Production clients switch through an explicit workbook rollout.',
    },
    requiredContracts: RUNTIME_V2_CONTRACT_GROUPS.map((group) => ({ ...group })),
    supportedSurfaces: [...RUNTIME_V2_SURFACES],
    states: [...RUNTIME_V2_STATE_MODEL],
    errorEnvelope: buildRuntimeV2Error({
      code: 'example_error_code',
      message: 'Human-readable error message.',
      status: 400,
      details: { field: 'optional structured details' },
    }).error,
    schemas: {
      commandSchemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
      eventSchemaVersion: RUNTIME_V2_EVENT_SCHEMA_VERSION,
      commandKinds: [
        'compute_cells',
        'rebuild_workbook_projection',
        'materialize_artifact',
        'apply_conversation_response',
        'advance_run',
        'materialize_due_schedules',
        'execute_channel_action',
      ],
      eventEnvelopeFields: [
        'schemaVersion',
        'eventId',
        'cursor',
        'ownerKind',
        'ownerId',
        'projectionVersion',
        'projectionSequence',
        'type',
        'payload',
      ],
      poisonMessageRule:
        'Unsupported command/event schema versions must be dead-lettered or quarantined with typed error details and without product-state mutation.',
    },
    bootstrapEndpoints: RUNTIME_V2_BOOTSTRAP_ENDPOINTS.map((endpoint) => ({ ...endpoint })),
    stage0Endpoints: RUNTIME_V2_STAGE0_ENDPOINTS.map((endpoint) => ({ ...endpoint })),
    stage4Endpoints: RUNTIME_V2_STAGE4_ENDPOINTS.map((endpoint) => ({
      ...endpoint,
    })),
    forbiddenClientDependencies: [
      'jobs as product truth',
      'provider payloads as UI state',
      'local timers as runtime progress',
      'hidden repair paths from reads',
      'ad hoc fields outside documented projections',
    ],
  };
}
