# Ideal Spreadsheet Runtime Architecture

## Purpose

This document describes the target architecture for a reliable, scalable MetaCells
spreadsheet runtime if the system were designed from current product knowledge. It
is written as a technical specification for a clean implementation, split into
backend and frontend responsibilities.

MetaCells should be built as a calculation platform. Workbook/sheet UI is one client
of that platform, not the owner of calculation truth.

## Core Principle

```text
Workbook = source document
CalcGraph = spreadsheet dependency brain
Formula Compiler = source to dependency and operation plan
Run Store = async and effectful execution truth
Artifact Store = generated/uploaded content truth
Runtime Projection = committed values for UI
Events = system coordination and client updates
```

The UI submits intents and renders committed projections. It must not decide
authoritative compute state, downstream closure, dirty/stale status, or async run
currency.

## System Boundaries

```text
Backend
  Document Service
  Formula Compiler Service
  CalcGraph Service
  Compute Scheduler Service
  Run Service
  Operation Executor Service
  Artifact Service
  Projection Service
  Patch/Event Service
  Channel Registry and Execution Services
  Connector Auth Service
  Schedule Service
  Human Action Service
  AI Provider Service
  Repair and Diagnostics Service

Frontend
  Document Editor
  Runtime Projection Store
  Patch/Event Client
  Transient UI Overlay Store
  Formula Authoring UI
  Artifact Preview UI
  Action/Confirmation UI
  Schedule UI
  Diagnostics UI
```

## Backend Architecture

### Document Service

Owns workbook source truth.

Responsibilities:

- Store workbook, sheets, cells, source text, source versions, formatting, layout,
  metadata, named cells, and tabs.
- Commit user source edits atomically and produce document revisions.
- Emit document change events.

Must not:

- Choose recompute targets.
- Persist authoritative pending/stale state.
- Execute formulas.

Interface:

```ts
interface DocumentService {
  getDocument(documentId: string): Promise<WorkbookDocument>;
  commitCellSource(input: CommitCellSourceInput): Promise<DocumentCommitResult>;
  getCellSource(documentId: string, nodeKey: string): Promise<CellSource>;
  listChangedSourcesSince(documentId: string, revision: string): Promise<CellSourceChange[]>;
}
```

### Formula Compiler Service

Owns parsing, validation, dependency extraction, and operation planning.

Responsibilities:

- Parse formula source into AST.
- Extract typed dependencies without executing side effects.
- Compile formulas into operation plans.
- Validate formulas and return structured diagnostics.

Must not:

- Call AI providers, channels, artifact transforms, or workbook mutations.
- Commit cell values.

Interface:

```ts
interface FormulaCompilerService {
  compileCell(input: CompileCellInput): Promise<CompiledCellPlan>;
  extractDependencies(input: CompileCellInput): Promise<DependencyEdge[]>;
  buildOperationPlan(input: CompileCellInput): Promise<OperationPlan>;
  validateFormula(source: string): Promise<FormulaValidationResult>;
}
```

Formula source must not be executed via dynamic JavaScript `with(context)` as the
core engine. The compiler should produce an explicit AST and plan.

### CalcGraph Service

Owns authoritative dependency graph and dirty closure.

Responsibilities:

- Store nodes and typed edges outside the workbook document.
- Maintain graph revision tied to document revision.
- Answer downstream closure queries using indexes.
- Mark nodes dirty and derive stale/blocked/running/resolved state.
- Rebuild or repair graph when stale/missing.

Interface:

```ts
interface CalcGraphService {
  getGraph(documentId: string): Promise<CalcGraphSnapshot>;
  rebuildGraph(documentId: string, revision: string): Promise<CalcGraphSnapshot>;
  updateNodeDependencies(input: UpdateNodeDepsInput): Promise<CalcGraphUpdateResult>;
  getDownstreamClosure(input: ClosureRequest): Promise<ClosureResult>;
  markDirty(input: DirtyRequest): Promise<DirtyResult>;
  validateGraphRevision(documentId: string, graphRevision: string): Promise<boolean>;
}
```

Logical model:

```ts
type CalcNode = {
  documentId: string;
  nodeKey: string; // sheetId:cellId
  documentRevision: string;
  graphRevision: string;
  sourceVersion: number;
  formulaHash: string;
  dependencyHash: string;
  computedSourceVersion?: number;
  lastCommittedRunId?: string;
};

type CalcEdge = {
  documentId: string;
  from: string;
  to: string;
  type: 'cell' | 'range' | 'namedRef' | 'attachment' | 'artifact' | 'channel' | 'external';
  role?: string;
};
```

Normal path must not scan all workbook cells. Full workbook rebuild is a repair path
with metrics.

### Compute Scheduler Service

Owns recompute planning.

Responsibilities:

- Convert source changes, async completions, schedule fires, channel events, and
  manual requests into compute plans.
- Use CalcGraph for closure.
- Apply explicit policies for different reasons without creating separate compute
  algorithms.

Interface:

```ts
interface ComputeSchedulerService {
  planRecompute(input: RecomputeIntent): Promise<ComputePlan>;
  enqueueComputePlan(plan: ComputePlan): Promise<CellRun[]>;
  handleAsyncCompletion(input: AsyncCompletionSignal): Promise<ComputePlan>;
  handleDocumentChange(input: DocumentChangeSignal): Promise<ComputePlan>;
}
```

Policy shape:

```ts
type RecomputePolicy = {
  reason: 'raw-edit' | 'manual-update' | 'startup' | 'monitor' | 'channel-event' | 'schedule-fire' | 'remote-sync';
  mutationKind?: 'source-edit' | 'bulk-paste' | 'fill' | 'import';
  allowAsyncStart: boolean;
  forceRefreshAI: boolean;
  waitForAsync: boolean;
  expectedRevisionPolicy: 'strict' | 'skip' | 'latest';
  targetPolicy: 'changed-closure' | 'explicit-targets' | 'schedule-definition-only' | 'execute-scheduled-target' | 'repair';
};
```

### Run Service

Owns cell runs and operation runs.

Responsibilities:

- Create and update `CellRun` and `OperationRun`.
- Enforce sourceVersion and graphRevision currency.
- Supersede stale runs.
- Store retry/idempotency metadata.
- Provide run state to Projection Service.

Interface:

```ts
interface RunService {
  createCellRun(input: CreateCellRunInput): Promise<CellRun>;
  getCellRun(runId: string): Promise<CellRun | null>;
  updateOperationRun(input: UpdateOperationRunInput): Promise<OperationRun>;
  completeCellRun(input: CompleteCellRunInput): Promise<CellRunCommitCandidate>;
  supersedeRuns(input: SupersedeRunsInput): Promise<void>;
  findActiveRunsForNode(documentId: string, nodeKey: string): Promise<CellRun[]>;
}
```

State model:

```ts
type CellRunStatus =
  | 'queued'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'superseded';

type OperationRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_for_external'
  | 'waiting_for_user'
  | 'completed'
  | 'failed'
  | 'superseded';
```

Cell `pending` is derived from run state, not stored as an independent durable cell
truth.

### Operation Executor Service

Dispatches typed operations.

Interface:

```ts
interface OperationExecutorService {
  execute(operation: OperationRun, context: ExecutionContext): Promise<OperationResult>;
  resume(operationId: string, signal: ResumeSignal): Promise<OperationResult>;
  cancel(operationId: string, reason: string): Promise<void>;
}
```

Supported operation types:

```ts
type OperationType =
  | 'pure.compute'
  | 'ai.text'
  | 'ai.media'
  | 'artifact.create'
  | 'artifact.transform'
  | 'channel.action'
  | 'channel.read'
  | 'human.interaction'
  | 'schedule.definition'
  | 'virtual.run'
  | 'workbook.mutation';
```

Effectful operations require idempotency keys and cannot run during ordinary
recalculation unless policy explicitly allows it.

### Artifact Service

Owns uploaded/generated files, previews, derivatives, and content refs.

Responsibilities:

- Store artifacts outside workbook values.
- Create thumbnails, previews, conversions, transcripts, and other derivatives.
- Provide scoped access URLs.
- Track reachability and lifecycle for garbage collection.

Interface:

```ts
interface ArtifactService {
  createArtifact(input: CreateArtifactInput): Promise<ArtifactRef>;
  getArtifact(artifactId: string): Promise<Artifact>;
  createDerivative(input: CreateDerivativeInput): Promise<ArtifactRef>;
  getDownloadUrl(input: ArtifactAccessRequest): Promise<string>;
  markCommitted(input: CommitArtifactInput): Promise<void>;
  garbageCollect(input: ArtifactGCRequest): Promise<ArtifactGCResult>;
}
```

Model:

```ts
type Artifact = {
  artifactId: string;
  kind: 'text' | 'image' | 'video' | 'audio' | 'pdf' | 'docx' | 'json' | 'binary';
  contentHash: string;
  mimeType: string;
  sizeBytes: number;
  storageRef: string;
  createdByRunId?: string;
  createdByOpId?: string;
  documentId?: string;
  lifecycle: 'temporary' | 'committed' | 'derived' | 'expired';
  accessPolicy: 'private' | 'scoped' | 'public-temporary' | 'published';
};
```

Workbook runtime projection references artifacts by id. It should not inline blob
content or use serialized attachment strings as the primary protocol.

### Projection Service

Owns UI read model for committed runtime results.

Responsibilities:

- Build runtime patches from run commit candidates.
- Commit value/display/error/computedSourceVersion.
- Publish projection revisions.

Interface:

```ts
interface ProjectionService {
  buildRuntimePatch(input: CellRunCommitCandidate): Promise<RuntimePatch>;
  commitRuntimePatch(input: CommitRuntimePatchInput): Promise<ProjectionCommitResult>;
  getCellProjection(documentId: string, nodeKey: string): Promise<CellRuntimeProjection>;
  getSheetProjection(documentId: string, sheetId: string): Promise<SheetRuntimeProjection>;
}
```

Projection is not compute truth. It is the committed view consumed by UI.

### Patch/Event Service

Owns event distribution.

Interface:

```ts
interface PatchEventService {
  publishRuntimePatch(patch: RuntimePatch): Promise<void>;
  publishRunEvent(event: RunEvent): Promise<void>;
  publishGraphEvent(event: CalcGraphEvent): Promise<void>;
  subscribeDocument(documentId: string, consumer: EventConsumer): Promise<Subscription>;
}
```

Events:

- `cell.source.changed`
- `calcGraph.node.updated`
- `calcGraph.closure.invalidated`
- `cellRun.started`
- `operationRun.completed`
- `cellRun.committed`
- `runtimePatch.published`

### Channel Registry Service

Owns available connectors and channel formula templates.

Interface:

```ts
interface ChannelRegistryService {
  listConnectors(): Promise<ConnectorDefinition[]>;
  getConnector(connectorId: string): Promise<ConnectorDefinition | null>;
  listFormulaTemplates(connectorId?: string): Promise<FormulaTemplate[]>;
  validateChannelPayload(input: ValidateChannelPayloadInput): Promise<ValidationResult>;
}
```

Connectors include Instagram, LinkedIn, voice/call, Google Drive, card providers,
and future channels.

### Channel Execution Service

Runs channel read/action operations.

Interface:

```ts
interface ChannelExecutionService {
  executeAction(input: ChannelActionInput): Promise<ChannelActionResult>;
  executeRead(input: ChannelReadInput): Promise<ChannelReadResult>;
  prepareMedia(input: ChannelMediaPrepareInput): Promise<PreparedChannelMedia>;
  testConnection(connectorId: string, accountId: string): Promise<ConnectionStatus>;
}
```

Channel handlers must not update workbook cells directly. They return operation
results to Run Service and Projection Service.

### Connector Auth Service

Owns OAuth, tokens, and account binding.

Interface:

```ts
interface ConnectorAuthService {
  getConnection(input: ConnectorConnectionRequest): Promise<ConnectorConnection>;
  requireConnection(input: ConnectorConnectionRequest): Promise<ConnectorConnection>;
  refreshTokenIfNeeded(connectionId: string): Promise<ConnectorConnection>;
  listUserConnections(userId: string): Promise<ConnectorConnection[]>;
}
```

### AI Provider Service

Owns provider selection, capability checks, text/media execution, and usage/cost.

Interface:

```ts
interface AIProviderService {
  executeText(input: AITextRequest): Promise<AITextResult>;
  executeMedia(input: AIMediaRequest): Promise<ArtifactRef>;
  executeStructured(input: AIStructuredRequest): Promise<AIStructuredResult>;
  getProviderCapabilities(providerId: string): Promise<ProviderCapabilities>;
  estimateCost(input: AIRequestEstimate): Promise<CostEstimate>;
}
```

AI formulas are operations, not ordinary pure functions.

### Schedule Service

Owns `RUN_AT` and `RUN_ON`.

Interface:

```ts
interface ScheduleService {
  upsertScheduleDefinition(input: ScheduleDefinitionInput): Promise<ScheduleDefinition>;
  supersedeSchedule(input: SupersedeScheduleInput): Promise<void>;
  getDueSchedules(now: Date): Promise<ScheduleDefinition[]>;
  fireSchedule(input: FireScheduleInput): Promise<CellRun>;
  computeNextFire(input: ScheduleSpec): Promise<Date | null>;
}
```

Ordinary recalculation updates schedule definitions only. It does not execute the
scheduled target. Execution happens from schedule fire events.

### Human Action Service

Owns `CONFIRM`, `INTERACT`, approvals, and user-blocked operations.

Interface:

```ts
interface HumanActionService {
  createRequest(input: CreateHumanActionRequestInput): Promise<HumanActionRequest>;
  resolveRequest(input: ResolveHumanActionRequestInput): Promise<HumanActionResolution>;
  listPending(actorId: string): Promise<HumanActionRequest[]>;
  attachResolutionToRun(input: ActionRunResolutionInput): Promise<void>;
}
```

### Repair and Diagnostics Service

Owns watchdog diagnosis and repair.

Interface:

```ts
interface RepairDiagnosticsService {
  diagnoseCell(input: DiagnoseCellInput): Promise<CellDiagnosis>;
  compareGraphClosures(input: CompareClosureInput): Promise<ClosureDiff>;
  repairGraph(documentId: string): Promise<RepairResult>;
  retryStuckRun(input: RetryStuckRunInput): Promise<CellRun>;
}
```

Frontend monitors call diagnostics. They do not mutate authoritative runtime state.

## Deploy And Admin Architecture

Deploy and admin must be treated as a first-class control plane for the runtime,
not as shell scripts and direct database edits around the product. The current
production knowledge to preserve is:

- `web` and `worker` are separate runtime roles.
- Postgres stores app/document/runtime read models.
- NATS JetStream is the durable jobs and cross-process runtime event transport.
- Caddy terminates HTTPS and can serve a static fallback when `web` is unhealthy.
- Binary artifacts use a storage adapter: local file, S3, GCS, or Azure Blob.
- Desktop/local runtime should bundle Postgres and NATS/JetStream instead of
  silently falling back to a weaker execution mode.
- Existing admin data is exposed through a token-protected API and should grow into
  an operator console, not into a parallel backend.

### Deployment Units

Target production roles:

- `edge`: Caddy or managed ingress, TLS, host routing, fallback page.
- `web`: HTTP API, websocket subscriptions, auth, artifact download proxy, channel
  webhooks, frontend serving when the frontend is bundled with the backend.
- `worker`: compute jobs, operation execution, AI calls, artifact transforms,
  channel polling/actions, scheduled invocation execution.
- `scheduler`: due schedule materialization and enqueueing. It may run inside
  `worker` at small scale, but must be a separable role.
- `broker`: NATS JetStream for jobs and runtime event fan-out.
- `database`: Postgres for documents, CalcGraph, runs, projections, artifacts,
  users, billing, connector state, schedules, and admin audit.
- `search`: embedding/vector service used by vector formulas.
- `admin`: operator UI and admin API. It can be deployed with the main app at
  first, but it must call the same backend services rather than editing storage
  directly.

Small deployments can run these roles on one server through Docker Compose. The
architecture must still keep the role boundaries explicit so the same code can
move to managed Postgres, managed object storage, more workers, or a container
orchestrator later.

### Configuration And Secrets

Configuration must be environment-scoped and typed.

- Each deployment has an `environmentId`, public origin, database URL, broker URL,
  artifact storage driver, search URL, auth settings, billing settings, AI provider
  settings, connector callback URLs, and feature flags.
- Secrets live in environment variables or a secret manager. They are never stored
  in workbook documents, frontend bundles, admin local overrides, logs, traces, or
  formula templates.
- Local admin overrides are acceptable only for development. Production must prefer
  real env/secret-manager values unless an explicit break-glass flag is set.
- Provider keys are server-managed capabilities. The browser receives provider
  availability and billing policy, not secret material.

Typed config should be loaded once at process startup, validated before the server
starts accepting traffic, and exposed to admin as redacted config status:

```ts
type EnvironmentConfigStatus = {
  environmentId: string;
  role: 'web' | 'worker' | 'scheduler' | 'admin';
  publicOrigin: string;
  dbBackend: 'postgres';
  jobsBackend: 'jetstream' | 'inline';
  eventsBackend: 'jetstream' | 'memory';
  artifactStorageDriver: 'local-file' | 's3' | 'gcs' | 'azure-blob';
  configuredProviders: ProviderConfigStatus[];
  configuredConnectors: ConnectorConfigStatus[];
  featureFlags: FeatureFlagStatus[];
  warnings: ConfigWarning[];
};
```

`inline` and `memory` backends are test/development backends. Production and
desktop durable runtime must use JetStream for jobs. Production must use JetStream
for runtime events when more than one process can publish updates.

### Admin Console

Admin is an operator console over the same runtime services.

Primary surfaces:

- environment health: `web`, `worker`, `scheduler`, Postgres, JetStream, search,
  artifact storage, provider reachability, connector webhook health
- users, accounts, credits, managed provider costs, Stripe/billing state
- documents/workbooks: owner, size, projection revision, graph revision, active
  runs, latest errors, storage footprint
- CalcGraph: rebuild status, dirty closure size, graph/document revision mismatch,
  cycle diagnostics, missing dependency edges
- runs/jobs: queue depth, active jobs, retries, stale/superseded runs, idempotency
  keys, worker ownership, operation timelines
- schedules: due, skipped, blocked, awaiting confirmation, next fire, last run
- human actions: pending approvals, actor routing, expiration, escalation
- channels/connectors: installed accounts, token health, scopes, rate limits,
  webhook deliveries, polling cursors
- artifacts: storage driver, binary object existence, size, lifecycle, derivatives,
  reachability, garbage collection candidates
- feature flags and migrations: shadow mode, canary rollout, compatibility state,
  backfill progress
- Codex/user review queue and deployment notes, as an operational review surface

Admin must not introduce separate state transitions. Every admin action calls a
domain service with audit, idempotency, validation, dry-run where practical, and
clear blast-radius reporting.

```ts
interface AdminService {
  getEnvironmentStatus(): Promise<EnvironmentStatus>;
  listOperationalEvents(input: AdminEventQuery): Promise<AdminEventPage>;
  getDocumentRuntimeStatus(documentId: string): Promise<DocumentRuntimeStatus>;
  getQueueStatus(input: QueueStatusQuery): Promise<QueueStatus>;
  getArtifactStatus(input: ArtifactStatusQuery): Promise<ArtifactStatus>;
  getConnectorStatus(input: ConnectorStatusQuery): Promise<ConnectorStatus>;
  runRepairAction(input: AdminRepairActionRequest): Promise<AdminActionResult>;
  updateFeatureFlag(input: FeatureFlagUpdateRequest): Promise<AdminActionResult>;
}
```

Allowed repair actions:

- retry a failed or stuck run through Run Service
- supersede active runs for a node/sourceVersion
- rebuild CalcGraph for one document
- replay projection from committed runs
- recheck artifact object existence
- enqueue artifact garbage collection
- refresh connector token status
- replay a channel webhook by event id
- pause/resume a schedule
- disable a provider or connector for an environment

Disallowed admin patterns:

- direct cell value edits in runtime projection
- direct `pending`/`stale` status writes
- direct queue row mutation that bypasses the job backend
- direct artifact URL replacement without Artifact Service
- direct connector token edits outside Connector Auth Service
- ad hoc workbook JSON patches that bypass Document Service

### Release, Migration, And Rollback

Deployments must have explicit release gates:

- app checks: unit/integration/runtime tests for changed surfaces
- build checks: frontend build, server startup validation, type/contracts where
  available
- deploy config check: Compose/orchestrator config renders, required env is present,
  secrets are redacted in logs
- migration check: dry run, estimated rows/documents, expected locks, rollback
  compatibility, backup point
- runtime smoke: auth config, sign-in, representative workbook open, formula
  recompute, artifact access, durable job completion, websocket patch propagation

Migration rules:

- Database migrations are versioned, idempotent, observable, and safe to resume.
- Backfills run as jobs with progress records and admin visibility.
- Schema changes use read-old/write-new or dual-read phases when rollback matters.
- CalcGraph, operation graph, artifact metadata, and projection migrations must have
  per-document progress and repair paths.
- Switching artifact storage drivers requires copy/backfill or dual-read before
  the environment is pointed at the new driver.
- Broker state is not the source of truth for user data. Lost jobs must be
  reconstructable from Postgres run/job projections where possible.

Rollback rules:

- Binary rollback must be compatible with the previous database shape for at least
  one release window.
- Irreversible migrations require a named owner approval, backup verification, and
  a forward-fix plan.
- Feature-flagged rollout is required for CalcGraph authority, operation graph
  reuse, new provider/channel handlers, billing enforcement, and artifact driver
  switches.
- Caddy/fallback should keep the public endpoint clear when `web` is unhealthy,
  but fallback is not a rollback strategy.

### Observability

Every runtime transition must emit structured logs, metrics, and trace context.
Minimum correlation keys:

- `environmentId`
- `processRole`
- `documentId`
- `sheetId`
- `nodeKey`
- `documentRevision`
- `graphRevision`
- `projectionRevision`
- `cellRunId`
- `operationRunId`
- `jobId`
- `artifactId`
- `connectorId`
- `channelId`
- `scheduleId`
- `humanActionId`
- `idempotencyKey`

Minimum metrics:

- compute plan size, dirty closure size, graph rebuild count and duration
- cell run duration, operation duration, retry count, superseded count
- queue depth, ack latency, handler concurrency, dead-letter count
- websocket/event publish latency and dropped subscription count
- artifact create/read/download latency, storage errors, object missing count
- AI provider calls, token/media cost, rate limits, failures, managed balance
- channel action/read success, external rate-limit, token refresh failure
- schedule due lag, skipped runs, blocked-by-human count
- admin repair action count, dry-run count, failed repair count

Admin should show recent events and aggregated health from these signals. It
should not infer correctness from UI state.

### Data Protection And Compliance

Operational access must be role-based and audited.

- Admin roles must distinguish read-only support, billing operator, runtime
  operator, deploy operator, and owner.
- Sensitive values in formulas, artifacts, connector payloads, prompts, and logs
  must be redacted by default.
- Artifact downloads remain authenticated through the app unless a published/public
  artifact policy explicitly allows temporary public access.
- Direct browser uploads use short-lived signed PUT/SAS URLs. Cloud credentials are
  never exposed to the browser.
- Admin actions that can affect user data require actor id, reason, before/after
  summary, and immutable audit record.

### Desktop And Local Runtime

Desktop is not a weaker architecture. It is a single-user packaging of the same
runtime contracts.

- Bundle Postgres and NATS/JetStream, or keep the runtime in a clear degraded state
  if they are unavailable.
- Keep Postgres data, JetStream storage, artifacts, logs, and search model cache in
  separate app-owned directories.
- Start order is database, broker, web runtime, worker runtime.
- On restart, recover durable consumers and republish active jobs when needed.
- Do not silently switch durable jobs to inline execution after broker failure.

### Deploy And Admin Acceptance Criteria

- A production deploy can be recreated from environment config, Docker/orchestrator
  config, persistent volumes, object storage, and database backups.
- Admin can diagnose why a cell is pending/stale without reading browser overlay
  state.
- Admin can repair stuck runs, graph mismatches, missing artifacts, failed
  schedules, and connector token failures through service APIs.
- Every repair action is audited and idempotent.
- Scaling workers does not multiply per-type concurrency beyond configured limits.
- Rollback is planned before migrations that change CalcGraph, runs, projections,
  artifacts, or connector state.
- Single-server Compose remains supported, but no service boundary depends on
  single-process assumptions.

## Formula Template Interfaces

Each formula declares dependencies, effects, execution policy, result shape, and UI
projection.

```ts
type FormulaTemplate = {
  name: string;
  aliases?: string[];
  kind: FormulaKind;
  signature: string;
  compile(input: CompileInput): CompileResult;
};

type CompileResult = {
  dependencies: DependencyEdge[];
  operations: OperationTemplate[];
  projection?: ProjectionHint;
  policy: FormulaPolicy;
};
```

Formula kinds:

- `pure`: `SUM`, `IF`, `TRIM`, `AVERAGE`, `COUNT`, `TODAY`.
- `range`: `FILTER`, `VLOOKUP`, `XLOOKUP`, `INDEX`, `VECLOOKUPS`.
- `ai_text`: `askAI`, `ASK`, `PERSON`, `BRAINSTORM`, list/table AI.
- `ai_media`: `IMAGE`, `VIDEO`, `AUDIO`.
- `document_generation`: `PDF`, `DOCX`, `FILE`, `WEBSITE`.
- `channel_action`: `INSTAGRAM_POST`, `LINKEDIN_POST`, voice/call sends.
- `external_read`: comments, Google Drive reads, cards/feed formulas.
- `human_action`: `CONFIRM`, `INTERACT`.
- `schedule`: `RUN_AT`, `RUN_ON`.
- `virtual_formula`: installed virtual formulas.
- `mutation`: `SET_NAME`, `update`, `append`, explicit workbook mutations.

Effectful formula templates must produce operation templates. They must not perform
side effects during compile or ordinary dependency extraction.

## Nested Effectful Formula Handling

Example:

```js
=INSTAGRAM_POST(IMAGE(@B2), askAI(@A1))
```

Compilation result:

```text
cell node C1
  dependencies:
    B2
    A1
    channel:instagram

  operation plan:
    op1 read_cell B2
    op2 ai.media.image(op1)
    op3 read_cell A1
    op4 ai.text.ask(op3)
    op5 channel.action.instagram_post(op2, op4)
```

Cell-level CalcGraph owns invalidation. Operation graph owns resumability and
partial reuse. If `A1` changes, the image operation can be reused when `B2` and its
operation fingerprint are unchanged.

Operation graph is optional for correctness during migration. Cell-level fallback
must still work.

### Real Workflow Formula Examples

These examples show the intended product-level authoring shape. Some formulas are
native low-level primitives (`PERSON`, `BRAINSTORM`, `CONFIRM`, `INSTAGRAM_POST`,
`CALL`, `NEWFORMULA`). Others are installed virtual formulas that can be created
from reusable workbook patterns and exposed as simpler business functions.

Instagram launch workflow:

```js
A1 = "SME founder who runs a 12-person logistics company and wants fewer manual operations handoffs"
A2 = "Create an Instagram carousel post that earns qualified demo conversations for MetaCells"
A3 = PERSON("Practical B2B growth marketer for Nordic SME founders", [@product_info, @sales_deck])
A4 = PERSON("Skeptical SME founder; reject vague AI claims and ask for concrete operational payoff", [@customer_notes])
A5 = BRAINSTORM(
       @A2,
       [@product_info, @sales_deck, @customer_notes],
       [@A3, @A4],
       "rounds=2; guidanceScale=2; outcome=instagram content brief with hook, proof, CTA"
     )
B1 = IMAGE("Square Instagram carousel cover for MetaCells: spreadsheet cells becoming an operations workflow dashboard")
B2 = askAI("Write a concise Instagram caption from this brief. Include one practical CTA to book a workflow audit.", @A5)
B3 = CONFIRM(
       "Publish this Instagram post?",
       @B1,
       INSTAGRAM_POST(@B1, @B2)
     )
```

Lead qualification and call workflow:

```js
C1 = PERSON("Operations consultant who qualifies logistics SMEs for workflow automation audits", [@sales_deck, @product_info])
C2 = BRAINSTORM(
       "Find concrete call angles for a Finnish logistics SME founder",
       [@lead_profile, @sales_deck, @product_info],
       [@C1, "Founder persona: busy, cost-aware, hates generic software demos"],
       "rounds=2; outcome=call objective, opening, discovery questions, success criteria"
     )
C3 = askAI("Turn this call plan into a short voice agent task. Include stop conditions and desired next step.", @C2)
C4 = CONFIRM(
       "Call this lead and try to book an intro?",
       CALL(@lead_phone, @C3)
     )
```

Product-level virtual formulas can hide the plumbing while keeping dependencies,
human gates, and channel effects explicit in the operation graph:

```js
Z1 = NEWFORMULA(
       "GENERATE_INSTAGRAM_DEMO_PIPELINE",
       [@target_audience, @campaign_goal, @product_info, @sales_deck, @lead_profile, @lead_phone],
       [@instagram_brief, @instagram_caption, @publish_confirmation, @call_plan, @call_confirmation]
     )

Y1 = GENERATE_INSTAGRAM_DEMO_PIPELINE(
       target_audience="SME founders",
       campaign_goal="increase qualified demo calls",
       product_context=@product_info,
       reference_materials=@sales_deck,
       lead=@lead_profile,
       phone=@lead_phone
     )
```

The same pattern can be decomposed into smaller business formulas:

```js
=GENERATE_IDEA(
  target_audience="SME founders",
  goal="increase qualified demo calls",
  product_context=@product_info,
  reference_materials=@sales_deck
)

=CREATE_CONTENT(
  channel="instagram",
  campaign_goal="book workflow automation audits",
  audience="Nordic SME founders",
  tone="practical",
  source_brief=@generated_idea,
  product_context=@product_info
)

=CONFIRM(
  "Publish Instagram post?",
  @instagram_image,
  PUBLISH(
    channel="instagram_business_account",
    content=@instagram_post,
    media=@instagram_image,
    schedule="next Tuesday 09:00",
    approval_mode="manager_review"
  )
)

=GENERATE_LEAD(
  segment="logistics SMEs",
  geography="Finland + Sweden",
  role="Founder or Head of Operations",
  offer="workflow automation audit",
  product_context=@product_info
)

=OUTREACH(
  channel="voice_call",
  lead=@lead,
  personalization_source=@sales_deck,
  company_context=@product_info,
  message_goal="book intro call"
)

=website("Landing page for a workflow automation audit offer. Use the audience, proof points, and CTA from the campaign brief.", @generated_idea)
```

The compiler should lower these virtual formulas into ordinary operation plans:
AI text/media operations, artifact reads, connector actions, scheduled work, and
`CONFIRM` gates. Virtual formulas improve authoring ergonomics; they must not hide
side effects from CalcGraph, Run Service, or Human Action Service.

`website(description, ...context)` returns a typed HTML artifact, not raw executable
DOM state. The artifact can be previewed as rendered HTML in a sandbox that disables
JavaScript and external active content. The formula should expose dependencies on
the description and any referenced context cells, and its operation plan should make
HTML generation, sanitization, artifact storage, and preview rendering explicit.

## Frontend Architecture

The frontend should be designed as a document editor over backend-owned runtime
truth. It may be rebuilt from scratch, but it should preserve the useful product and
testing contracts that already exist in the current app.

### Frontend Product Shape

Primary application areas:

- workbook editor route
- report/document view route
- approvals/interactions inbox
- marketplace/extensions area
- settings/integrations area
- assistant/chat surfaces
- publish/share/schedule dialogs
- diagnostics/debug surfaces

The first screen for a workbook is the editor itself, not a landing page or
marketing shell. Operational screens should be dense, quiet, and optimized for
repeat work: grid, toolbar, panels, status, and previews should be scannable without
large decorative sections.

### Recommended Frontend Stack Boundary

Use React for application shell, routes, panels, dialogs, and state integration. Use
a dedicated workbook runtime/controller layer for high-frequency grid behavior,
selection, editing, pointer handling, and viewport rendering.

Target split:

```text
React app shell
  routes, dialogs, panels, assistant, settings, event subscriptions

Workbook controller
  grid viewport, selection, editing lifecycle, formula bar sync, keyboard/pointer
  behavior, local transient overlays

Projection store
  committed backend runtime projection and document source snapshot

Patch/event client
  ordered server patch stream, reconnect, resync
```

The controller can be implemented in React, canvas/DOM, or a hybrid runtime, but it
must expose a stable integration boundary to the app shell. React component state
must not become the source of compute truth.

### Document Editor

Responsibilities:

- Render workbook source, formatting, layout, selection, formula bar, and editing UI.
- Submit source edit intents to backend.
- Never compute authoritative downstream targets.
- Never persist pending/stale runtime truth.

Core editor elements:

- workbook name input
- named cell input and jump menu
- formula input
- display mode control
- AI mode control
- update/recompute command
- server push/runtime status indicator
- format toolbar
- channel binding controls
- attach file button and hidden file input
- assistant/chat button
- formula tracker button
- region recording controls
- tab bar for sheet/report tabs
- grid row/column headers with resize handles
- active-cell and range-selection overlays
- editor overlay/fullscreen editor for long content
- attachment/artifact preview overlay

Existing useful toolbar decisions to preserve:

- text inputs for workbook name, named cell, and formula source
- icon buttons for undo/redo, attach, assistant, formula tracker, formatting, and
  record/download actions
- segmented/dropdown controls for AI mode, display mode, format, align, borders,
  font family, and channel binding
- small status indicator for sheet/report readiness
- hidden native file input behind the attachment command
- sheet/report tab controls at the workbook edge with add/delete actions

Toolbar UI should remain compact. Avoid marketing-style cards, oversized hero
headers, or decorative panels inside the editor.

### Runtime Projection Store

Responsibilities:

- Hold committed projection from backend patches.
- Provide fast read model for visible cells.
- Track projection revision.

Must not:

- Infer compute truth from display text.
- Use DOM placeholders as runtime state.

Projection model:

```ts
type ClientCellProjection = {
  documentId: string;
  sheetId: string;
  cellId: string;
  source: string;
  sourceVersion: number;
  computedSourceVersion?: number;
  displayValue: string;
  valueRef?: ArtifactRef | PayloadRef;
  error?: string;
  statusForUI: 'clean' | 'running' | 'blocked' | 'error' | 'out_of_date';
  waitingOn?: string[];
  projectionRevision: string;
};
```

`statusForUI` is a projection label from the backend. Frontend components can render
it, but they cannot use it to choose recompute closures.

### Patch/Event Client

Responsibilities:

- Subscribe to document runtime events.
- Apply ordered patches.
- Reconnect and resync by projection revision.
- Clear matching transient overlays when committed patches arrive.

Patch application rules:

- apply patches in server order
- ignore patches older than the local document/source version
- render changed visible cells only
- clear overlays for patched cells and matching request ids
- request projection resync if event ordering or revision continuity is broken

### Transient UI Overlay Store

Presentation-only optimistic state.

Responsibilities:

- Show local pending indication after edit/command submission.
- Key overlays by request id and `sheetId:cellId`.
- Clear overlays by matching patch/event or TTL.

Must not be read by:

- formula engine
- dependency graph
- monitor
- storage serialization
- recompute planning

Overlay examples:

- "saving source edit"
- "request submitted"
- "waiting for server patch"
- local upload picker pending
- local drag/fill preview

Overlay expiry produces diagnostics or a retry affordance. It does not mutate
workbook runtime state.

### Grid And Viewport

The grid is the primary work surface.

Requirements:

- render only visible cells plus overscan
- keep cell dimensions stable during hover, pending overlays, icons, and value
  updates
- expose separate elements for cell container, anchor input, and focus proxy
- use overlays for active cell, range selection, fill handle, and dependency
  highlights
- keep row/column headers independently addressable and resizable
- support sheet and report tabs with stable active state
- support attachment/artifact rendering inside cells without changing grid layout
- support markdown/text wrapping without shifting unrelated cells

Do not use DOM text as compute state. The grid reads document source and runtime
projection, plus presentation-only overlays.

### Selection And Keyboard Interaction

Required interactions:

- click to select cell
- drag to select ranges
- shift-extend range
- keyboard navigation by arrows, tab, enter, shift-enter
- copy/cut/paste for cells and ranges
- fill drag
- row/column resize
- formula reference insertion by clicking/dragging cells while editing
- escape/enter commit or cancel behavior

Selection state should be explicit and serializable for debugging:

```ts
type SelectionState = {
  activeSheetId: string;
  activeCellId: string;
  range?: { startCellId: string; endCellId: string };
  mode: 'idle' | 'editing' | 'selecting-reference' | 'dragging-range' | 'fill-drag';
};
```

Selection UI should be represented by overlays, not by mutating cell content.

### Formula Editing UX

The new frontend should preserve the existing three editing surfaces:

- in-grid cell editor
- formula bar
- editor overlay/fullscreen editor

They must share one editing controller and one formula syntax service.

Required behavior:

- raw source and displayed value stay synchronized across surfaces
- formula autocomplete works from function-token context
- mention autocomplete supports `@`, sheet refs, named refs, and channel-like
  mentions
- formula reference mode lets users click/drag cells to insert references
- drag-to-reference can insert ranges
- formula syntax validation comes from backend/compiler diagnostics, not a separate
  frontend parser
- `CONFIRM`, `INTERACT`, `RUN_AT`, `RUN_ON`, virtual formulas, and channel formulas
  should surface explicit effect warnings or badges while authoring

Shared formula editing services:

```ts
interface FormulaEditingController {
  beginEdit(input: BeginEditInput): void;
  updateDraft(text: string): void;
  commitDraft(): Promise<void>;
  cancelDraft(): void;
  insertReference(ref: FormulaReference): void;
  openAutocomplete(context: AutocompleteContext): void;
}
```

The frontend may keep lightweight tokenization for cursor context and highlighting,
but authoritative parsing and formula semantics belong to Formula Compiler Service.

### Formula Authoring UI

Responsibilities:

- Use Formula Compiler validation results.
- Show function signatures, dependency previews, and effect warnings.
- Distinguish pure formulas from effectful operations.
- Warn when a formula schedules, posts to a channel, requests human action, or
  generates artifacts.

Authoring should distinguish formula categories:

- pure value
- range/spill
- AI text
- AI media
- artifact/file generation
- channel read
- channel action
- human action
- schedule
- mutation

Effectful formulas should display clear execution policy:

- runs on recompute
- runs only on explicit update
- creates schedule
- waits for confirmation
- posts to channel
- creates artifact
- uses AI/provider credits

### Artifact Preview UI

Responsibilities:

- Render artifact refs through Artifact Service URLs.
- Show thumbnails, derivative status, and upload/generation progress.
- Never treat artifact availability as cell compute truth.

Required previews:

- image thumbnail/fullscreen
- video/audio controls
- PDF/document preview
- extracted text preview
- generated artifact status
- derivative status such as thumbnail or JPEG conversion
- download/open actions through scoped URLs

Artifact components receive `ArtifactRef` and projection metadata. They must not
parse serialized attachment strings as their primary protocol in the new app.

### Action and Confirmation UI

Responsibilities:

- List pending human actions from Human Action Service.
- Resolve `CONFIRM` and `INTERACT` requests.
- Display previews from operation run/projection data.

Human-in-the-loop UI should be based on interaction sessions, not formula-specific
popups.

Required session capabilities:

- message thread
- preview panel
- confirm/cancel controls
- rerun/retry controls when allowed
- editable parameter slots when declared by the operation
- status timeline
- artifact/media previews
- request owner/eligible actor metadata

The same UI pattern should work for cell-level `INTERACT`, `CONFIRM`, and
runtime-step interactions.

### Schedule UI

Responsibilities:

- Render schedule definitions, next fire, last fire, and paused/error states.
- Let users pause/resume/supersede schedule definitions.
- Never execute scheduled targets directly.

Schedule UI should show:

- formula source summary
- parsed schedule expression
- timezone
- next fire
- last fire
- catch-up policy
- schedule status: active, paused, superseded, invalid, failed
- target operation summary
- confirmation requirement, if any

Editing a schedule source updates the definition. The frontend does not fire the
scheduled target.

### Diagnostics UI

Responsibilities:

- Ask RepairDiagnosticsService for stuck cell diagnosis.
- Show last state writer, graph closure, active run, operation waiting reason, and
  projection status.
- Trigger server-side repair/retry actions only through backend APIs.

Diagnostics should be available from cell context and from global debug surfaces.

Cell diagnosis should show:

- document revision and sourceVersion
- graph revision and closure source
- derived stale reason, if any
- active or last cell run
- operation runs and waiting reasons
- artifact refs and readiness
- projection revision
- recent patches/events
- retry/repair options gated by backend policy

### Assistant And Panels

The assistant is a panel attached to workbook context, not a replacement for the
grid. It should be able to reference selected cells, ranges, artifacts, channels,
and runtime diagnostics.

Panel guidelines:

- panels are docked or overlayed, not nested cards inside cards
- panels should preserve grid selection context
- panel actions submit intents to backend services
- assistant-generated workbook changes use the same document commit path as user
  edits
- assistant previews should show proposed changes before committing when the action
  is destructive or effectful

### Report View

Reports are document views over workbook/runtime data.

Requirements:

- report mentions use the same source/projection model as cells
- report processing status uses the same surface status contract as sheets
- report editor mention parsing should share syntax helpers with formula editing
- report view must not trigger compute by reading display text

### Visual Design System

Use existing token/theme ownership rules:

- tokens and themes are the source of truth
- base/reset/shared primitives can be global
- route and component styles should be colocated with their owners
- workbook/grid core styles can be shared only when genuinely cross-cutting

CSS placement:

```text
tokens/theme
  global

base primitives
  global

route layout
  route-level CSS

component feature UI
  colocated CSS

workbook/grid primitives
  shared workbook core only when used broadly
```

Design rules:

- compact operational UI
- stable dimensions for toolbar controls, cells, headers, and overlays
- icons for familiar commands such as undo, redo, attach, assistant, bold, italic,
  align, borders, upload, download, retry
- text labels for ambiguous or high-impact commands
- visible status should be concise and specific
- no decorative cards inside cards
- no DOM text overlap in compact panels or buttons
- artifacts and previews should show the actual product/media, not placeholder art,
  when data is available

### Testability Contract

Preserve stable selectors for E2E tests.

Required selectors:

- tabs: `data-testid="workbook-tab"`, `data-sheet-id`, `data-sheet-name`,
  `data-tab-type`, `data-active`
- cells: `data-testid="grid-cell"`, `data-testid="grid-cell-input"`,
  `data-testid="grid-cell-focus-proxy"`, `data-sheet-id`, `data-cell-id`
- active selection: `data-testid="selection-active"`,
  `data-selection-sheet-id`, `data-active-cell-id`
- range selection: `data-testid="selection-range"`,
  `data-selection-start-cell-id`, `data-selection-end-cell-id`
- headers: `data-testid="grid-column-header"`, `data-testid="grid-row-header"`,
  `data-col-index`, `data-col-label`, `data-row-index`
- resize handles: `data-testid="grid-column-resize-handle"`,
  `data-testid="grid-row-resize-handle"`
- formula bar and toolbar controls: stable `data-testid` values for workbook name,
  formula input, named cell, AI mode, display mode, update, attach, assistant,
  formula tracker, format commands, channel binding, tab add/delete
- surface status: `data-testid="surface-status"`, `data-surface-scope`,
  `data-surface-status`, `data-surface-processing`

Tests should prefer stable data attributes over text, icon titles, or DOM structure.

### Frontend Non-Goals

- Do not implement a second formula parser for semantics.
- Do not choose downstream recompute targets on the client.
- Do not persist optimistic pending/stale states.
- Do not use `displayValue === '...'` as runtime truth.
- Do not let panels or assistant actions bypass document commit, run, artifact, or
  projection services.
- Do not couple channel/action/schedule UI to one formula name; use declared
  operation/session capabilities.

### Frontend Acceptance Criteria

- Reloading the app restores document source and committed projection, but loses
  only transient overlays.
- A cell can be diagnosed without inspecting DOM text.
- Patches update visible cells without full sheet rerender in the normal path.
- Formula editing behavior is consistent between cell editor, formula bar, and
  overlay editor.
- Effectful formulas are visibly distinguishable from pure formulas before
  execution.
- Artifact previews render from typed artifact refs.
- Human action and schedule UI operate through backend services, not local formula
  side effects.

## End-to-End Flows

### Source Edit

```text
frontend edit commit
-> DocumentService.commitCellSource
-> FormulaCompilerService.compileCell
-> CalcGraphService.updateNodeDependencies
-> CalcGraphService.getDownstreamClosure
-> ComputeSchedulerService.enqueueComputePlan
-> RunService / OperationExecutorService
-> ProjectionService.commitRuntimePatch
-> PatchEventService.publishRuntimePatch
-> frontend applies patch and clears overlay
```

### AI Media Generation

```text
formula IMAGE(@A1)
-> ai.media operation
-> AIProviderService.executeMedia
-> ArtifactService.createArtifact
-> RunService completes operation
-> ProjectionService commits artifactRef
-> frontend renders artifact preview
```

### Channel Post

```text
formula INSTAGRAM_POST(@media, @caption)
-> channel.action operation
-> ConnectorAuthService.requireConnection
-> ArtifactService derivative if needed
-> ChannelExecutionService.executeAction
-> RunService records result
-> ProjectionService commits post URL/status
```

### RUN_ON

```text
formula RUN_ON("daily 09:00", target)
-> ordinary recompute updates ScheduleDefinition
-> ScheduleService fires due schedule
-> ComputeSchedulerService creates CellRun(trigger=schedule)
-> target operation plan executes
-> projection patch published
```

## Data That Should Not Be Authoritative

Do not use these as compute truth:

- UI display placeholders such as `...`.
- DOM text.
- Client dependency scans.
- Client optimistic overlays.
- Serialized attachment strings as primary artifact protocol.
- Durable `state: stale`.
- Generic boolean `pending` shared across unrelated entities.
- Workbook-level dependency graph once CalcGraph is authoritative.

Compatibility layers may read old formats during migration, but new writes should
move toward typed refs and committed projections.

## Performance Requirements

- Downstream closure lookup must use CalcGraph indexes.
- Full workbook recompute is a repair fallback with explicit reason and metrics.
- Formula compile/dependency extraction should be cacheable by formula hash.
- Operation results should be reusable by input fingerprint and idempotency key.
- Runtime patches should include only changed fields.
- Large text and binary values must use Artifact Service or externalized payloads.
- Frontend must render patched visible cells only, with batched DOM/layout updates.

Metrics:

- `graphLookupMs`
- `graphUpdateMs`
- `closureCellCount`
- `graphFallbackScanCount`
- `formulaCompileMs`
- `operationRunMs`
- `patchCellCount`
- `patchBytes`
- `projectionCommitMs`
- `frontendPatchApplyMs`
- `frontendRenderMs`

## Migration From Current System

Do not migrate by rewriting everything at once.

1. Add diagnostics and derived-status shadow checks.
2. Introduce CalcGraph in shadow mode.
3. Compare CalcGraph closures with current dependency graph/client scans.
4. Move client optimistic compute state into transient overlays.
5. Make server dependency closure authoritative.
6. Move normal recompute execution onto CalcGraph.
7. Introduce RunService as source of async truth.
8. Move new artifact outputs to typed ArtifactRef.
9. Add `website(description, ...context)` as a document-generation formula that
   returns a sanitized HTML ArtifactRef and supports sandboxed rendered preview
   without JavaScript.
10. Add operation graph for nested effectful formulas.
11. Collapse recompute entrypoints behind explicit policies.
12. Migrate persisted runtime projection with read-old/write-new compatibility.
13. Remove old fields and fallback code after compatibility window.

## Required Skills And Ownership

The system needs explicit skill ownership. The architecture is too broad for one
generic "full-stack" owner to safely evolve every layer.

### Runtime Architecture

Required skills:

- spreadsheet calculation models
- dependency graphs and incremental invalidation
- async state machines
- idempotency and run supersession
- event-driven systems
- data-model migration design

Owns:

- CalcGraph invariants
- compute scheduling policies
- run/projection boundaries
- stale/pending derivation rules
- repair and diagnostics model

### Formula Compiler And Formula Semantics

Required skills:

- parser/compiler design
- AST design
- formula language ergonomics
- deterministic vs effectful execution semantics
- dependency extraction
- security around formula evaluation

Owns:

- formula AST
- FormulaTemplate contracts
- dependency and operation-plan compilation
- formula validation diagnostics
- compatibility with existing formula syntax

### Backend Runtime Services

Required skills:

- service boundary design
- transactional data modeling
- queue/job systems
- websocket/event fanout
- API contract versioning
- distributed consistency

Owns:

- DocumentService
- RunService
- ProjectionService
- PatchEventService
- service API contracts
- sourceVersion/graphRevision enforcement

### AI And Provider Runtime

Required skills:

- LLM/provider API integration
- streaming and long-running provider jobs
- media generation workflows
- provider capability modeling
- cost/usage tracking
- retry and timeout policy

Owns:

- AIProviderService
- AI text/media operations
- model/provider selection
- provider result normalization
- AI operation idempotency and caching

### Channels And External Actions

Required skills:

- OAuth and connector lifecycle
- external API reliability
- webhook/event handling
- side-effect idempotency
- media publishing constraints
- human approval policy

Owns:

- ChannelRegistryService
- ChannelExecutionService
- ConnectorAuthService
- channel formula templates
- external action operation contracts
- channel-specific media preparation

### Artifacts And Media Infrastructure

Required skills:

- object storage
- content addressing
- binary/text payload externalization
- media derivatives and thumbnails
- scoped access URLs
- garbage collection and reachability

Owns:

- ArtifactService
- artifact lifecycle
- derivative pipelines
- preview/download URLs
- large payload strategy
- artifact migration from attachment strings

### Scheduling And Automations

Required skills:

- calendar/cron semantics
- timezone correctness
- durable scheduled jobs
- catch-up policy
- schedule idempotency
- automation safety

Owns:

- ScheduleService
- `RUN_AT` / `RUN_ON` semantics
- schedule definition lifecycle
- scheduled run creation
- schedule confirmation/error flows

### Frontend Workbook UX

Required skills:

- complex data-grid UX
- keyboard and pointer interaction design
- virtualized rendering
- selection/range editing
- formula authoring UX
- accessibility and testability

Owns:

- workbook controller
- grid viewport and overlays
- formula bar/cell/editor overlay synchronization
- selection and keyboard state machine
- stable testing selectors

### Frontend Runtime Integration

Required skills:

- client state architecture
- event stream handling
- optimistic UI without state drift
- patch application
- reconnect/resync behavior
- performance profiling

Owns:

- Runtime Projection Store
- Patch/Event Client
- Transient UI Overlay Store
- frontend diagnostics integration
- render batching and visible-cell updates

### Design System And Product UX

Required skills:

- operational SaaS interface design
- dense toolbar and panel ergonomics
- component-level CSS ownership
- icon/control vocabulary
- responsive layout constraints
- interaction copy and status labeling

Owns:

- editor visual language
- toolbar/panel/dialog patterns
- artifact/action/schedule preview UX
- CSS token/theme/component ownership
- UI acceptance standards

### QA And Test Engineering

Required skills:

- deterministic runtime test design
- E2E testing for grids and keyboard flows
- async/job testing
- fixture and migration testing
- performance regression testing
- failure-mode reproduction

Owns:

- workbook spec fixtures
- chained async formula tests
- graph closure tests
- patch/projection tests
- large-workbook benchmarks
- stable selector contract

### Observability And Operations

Required skills:

- production telemetry
- trace/event correlation
- queue and worker operations
- database and object-store operations
- deployment/release safety
- incident debugging

Owns:

- compute trace ids
- graph/run/projection metrics
- stuck-cell diagnostics
- worker queue dashboards
- artifact storage health
- repair tooling

### Security And Governance

Required skills:

- OAuth/token security
- scoped artifact access
- formula execution sandboxing
- permission and actor modeling
- audit logs
- safe defaults for side effects

Owns:

- connector credential handling
- artifact access policy
- channel action safety
- confirmation/approval policy
- scheduled automation safety
- auditability of external side effects

### Migration And Compatibility

Required skills:

- phased migrations
- read-old/write-new compatibility
- data backfills
- feature flags and shadow mode
- rollback planning
- compatibility test fixtures

Owns:

- CalcGraph shadow rollout
- runtime projection migration
- attachment-to-artifact migration
- old workbook compatibility
- deprecation windows
- fallback removal criteria

### Documentation And Developer Experience

Required skills:

- API and architecture documentation
- formula authoring docs
- connector development guides
- local debugging workflows
- test fixture authoring
- onboarding guides

Owns:

- service contracts
- formula template docs
- channel template docs
- frontend controller contracts
- debugging playbooks
- migration notes

### Minimum Team Coverage

A sustainable team should cover these roles, even if one person temporarily owns
more than one:

- calculation/runtime architect
- formula/compiler engineer
- backend runtime engineer
- AI/provider engineer
- channel/integration engineer
- artifacts/media engineer
- frontend workbook UX engineer
- frontend runtime/state engineer
- QA/performance engineer
- ops/observability engineer

The critical ownership rule: each layer has one clear owner, but changes crossing
Document, CalcGraph, Run, Artifact, Projection, and UI contracts require joint
review.

## Codex Session Types

Codex work on this system should be organized as explicit session types. Each
session must have a narrow intent, known ownership boundary, and clear closeout. This
keeps architecture planning, investigation, implementation, verification, and
operations from blending into one unclear change.

### Architecture Session

Purpose:

- refine target architecture
- define service boundaries
- decide ownership rules
- update plans/RFCs
- identify migration risks

Inputs:

- existing docs
- relevant code paths
- known failure reports
- product constraints
- performance and reliability goals

Outputs:

- updated architecture docs or RFCs
- explicit decisions and non-decisions
- migration phases
- open questions
- risk list

Must not:

- make broad production code changes unless the user explicitly asks
- silently change behavior while documenting architecture

Closeout:

- summarize decisions
- list changed docs
- record project news when the session materially changes architecture or plans

### Investigation Session

Purpose:

- diagnose bugs such as stuck `pending/stale` cells
- trace runtime state drift
- compare document, CalcGraph, Run, Artifact, Projection, and UI state
- identify root cause before patching

Inputs:

- reproduction steps
- affected workbook/cell ids
- logs/traces/events
- tests or workbook specs
- current source and runtime snapshots

Outputs:

- root cause
- affected layers
- minimal fix path
- missing diagnostics
- regression test proposal

Must not:

- apply speculative broad refactors
- treat UI state as compute truth
- stop at symptoms such as "monitor did not retry"

Closeout:

- document root cause and fix recommendation
- add or update diagnostics when useful
- record error closeout/news for substantial investigations

### Implementation Session

Purpose:

- implement a scoped feature, bug fix, migration phase, or service boundary

Inputs:

- accepted plan/RFC or user request
- target files/modules
- expected behavior
- test scope

Outputs:

- code changes
- focused tests
- updated docs when contracts change
- verification summary

Must:

- preserve old workbook compatibility unless explicitly removing it
- keep write scope narrow
- avoid reverting unrelated user changes
- follow existing module patterns unless replacing them intentionally
- add guardrails for new authority boundaries

Closeout:

- state changed files and behavior
- state tests run or not run
- mention residual risks
- record project news for meaningful patches/docs/tests

### Migration Session

Purpose:

- move one layer from old behavior to new behavior without destabilizing users

Examples:

- `workbook.dependencyGraph` to CalcGraph shadow mode
- attachment strings to `ArtifactRef`
- top-level runtime fields to runtime projection
- client optimistic state to transient overlays

Inputs:

- compatibility contract
- old/new data shapes
- fixture set
- rollback plan

Outputs:

- read-old/write-new implementation
- migration/backfill scripts when needed
- compatibility tests
- shadow-mode metrics
- removal criteria for old paths

Must not:

- remove old readers before compatibility fixtures pass
- make shadow-mode data authoritative without mismatch reporting
- hide fallback usage

Closeout:

- document migration phase reached
- list fallback paths still active
- list removal blockers

### Frontend UX Session

Purpose:

- build or refine workbook UI, formula editing, panels, overlays, artifact previews,
  interactions, or schedule views

Inputs:

- frontend architecture contract
- target user workflow
- existing visual patterns
- stable selector requirements
- backend projection/patch contracts

Outputs:

- UI implementation
- component-owned CSS
- stable `data-testid` selectors
- interaction tests or screenshots when relevant
- updated frontend spec if behavior changes

Must:

- keep compute truth out of frontend state
- use transient overlays only for presentation
- preserve formula bar/cell/editor overlay synchronization
- avoid feature CSS in global styles unless it is a true primitive
- render actual artifact/media previews when data exists

Closeout:

- note UI paths touched
- note accessibility/testability considerations
- verify no DOM/display text is used as runtime truth

### Formula/Compiler Session

Purpose:

- add or change formula syntax, formula templates, dependency extraction, or
  operation planning

Inputs:

- formula category
- dependency behavior
- execution policy
- result shape
- compatibility examples

Outputs:

- formula template contract
- parser/compiler changes
- dependency extraction tests
- operation plan tests
- authoring/help updates

Must:

- distinguish pure formulas from effectful operations
- avoid side effects during compile/dependency extraction
- provide idempotency inputs for effectful operations
- keep syntax helpers shared between backend and frontend authoring UI

Closeout:

- document formula semantics and examples
- list migration impact for existing formulas/workbooks

### Channel/AI/Artifact Session

Purpose:

- work on provider execution, channel formulas, external actions, generated media,
  uploads, derivatives, or artifact lifecycle

Inputs:

- connector/provider contract
- auth requirements
- artifact input/output shape
- operation idempotency key
- failure and retry policy

Outputs:

- operation executor or channel handler changes
- artifact refs/derivatives
- provider/channel tests
- user-visible status/projection changes

Must:

- keep side effects behind RunService/OperationExecutorService
- require idempotency for external actions
- avoid direct workbook commits from providers/channels
- use ArtifactService for binary/media content
- surface auth/provider failures as structured operation errors

Closeout:

- list external APIs touched
- state artifact lifecycle impact
- state idempotency and retry behavior

### Verification Session

Purpose:

- validate a completed implementation or migration phase

Inputs:

- changed files
- expected behavior
- risk areas
- test commands

Outputs:

- test results
- uncovered gaps
- reproduction status
- performance observations when relevant

Must:

- include chained formula cases for compute changes
- include old workbook compatibility for migrations
- include patch/projection behavior for runtime changes
- avoid declaring correctness based only on UI appearance

Closeout:

- concise pass/fail summary
- commands run
- remaining risks

### Operations/Release Session

Purpose:

- deploy, release, configure, or troubleshoot production/runtime infrastructure

Inputs:

- target environment
- release/deploy plan
- migration status
- rollback path
- credentials/env expectations

Outputs:

- deployment actions
- health checks
- rollout status
- incident notes or release notes

Must:

- follow deployment-specific skills and runbooks
- avoid leaking secrets
- verify workers, event bus, artifact storage, and database health
- confirm runtime migrations before traffic shift

Closeout:

- record what was deployed
- record verification and rollback status
- record project news for releases/ops changes

### Session Closeout Checklist

Before ending any substantial Codex session:

1. Confirm the newest user request was answered.
2. Check worktree changes relevant to the session.
3. Run focused tests or state why they were not run.
4. Update docs when contracts or architecture changed.
5. Record project news for substantial MetaCells architecture, plans, patches, tests,
   ops, or docs work.
6. Leave explicit next steps or blockers.

Codex sessions must prefer small, reviewable changes over multi-layer rewrites. A
session may analyze a broad architecture, but implementation should advance one
authority boundary at a time.

## Non-Goals

- Do not preserve current dynamic formula execution as the long-term engine core.
- Do not make frontend a compute scheduler.
- Do not make channel handlers commit workbook cells directly.
- Do not make artifacts part of workbook source.
- Do not make operation graph mandatory before cell-level CalcGraph is reliable.

## Acceptance Criteria

- A chained async formula cannot remain stuck because a downstream cell was missed
  by a client or server target-map shortcut.
- Every committed runtime patch can be traced to a document revision, graph revision,
  cell run, and operation result.
- `pending` and `stale` are explainable derived states, not orphaned durable flags.
- Recomputing a large workbook does not require full scans in the normal path.
- Channel actions and scheduled actions are idempotent and cannot be duplicated by
  ordinary recalculation.
- Artifacts are reusable, garbage-collectable, access-controlled, and referenced by
  typed ids.
- Frontend reload preserves committed projection and loses only transient overlays.
