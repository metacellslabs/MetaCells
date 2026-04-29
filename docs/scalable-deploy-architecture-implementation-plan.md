# Scalable Deploy Architecture Implementation Plan

This document describes how `apps/app` should transition from the current single-server Docker deployment to a scalable production deployment architecture.

It is intentionally implementation-oriented:

- what is already scalable
- what blocks horizontal scale today
- what must change in code and operations
- what order the work should happen in
- what rollout and rollback should look like

It does not replace:

- [architecture.md](./architecture.md)
- [runtime-event-bus.md](./runtime-event-bus.md)
- [sqlite-database-guidelines.md](./sqlite-database-guidelines.md)
- [../ops/DEPLOY.md](../ops/DEPLOY.md)

## Goals

The target deployment should support:

- multiple `web` instances behind a load balancer
- multiple `worker` instances processing the same durable job streams
- shared durable state that is not tied to one machine
- shared artifact storage that is not tied to one machine
- broker-backed inter-process realtime fanout
- rolling deploys without single-node downtime
- predictable recovery after process, host, or broker restarts

## Non-Goals

This plan does not attempt to solve:

- multi-region active-active consistency
- offline-first desktop packaging changes
- changing the workbook runtime contract between browser and server
- replacing JetStream for jobs/runtime events in the near term

## Current State

The current production shape is effectively:

- one `web` process
- one `worker` process
- one single-node `nats` with JetStream
- local SQLite files under `.data/sqlite`
- local artifact files under `.data/artifacts`

What is already in good shape:

- app auth is stateless and horizontally compatible
- jobs already support a broker-backed execution backend
- runtime events already support a broker-backed transport
- artifact storage already has an adapter seam

What is not horizontally safe yet:

- workbook and app persistence are SQLite-local
- artifacts are local-disk
- the current deploy runbook assumes one host owns the writable state
- the current Docker deployment exposes one `web` directly instead of a web fleet behind a load balancer

## Existing Scalability Seams

### 1. Auth is already stateless

`README.md` explicitly documents that app auth uses signed tokens and does not require a shared server-side session store.

Implication:

- multiple `web` instances can validate bearer tokens locally as long as they share the same auth config

This is a strong foundation and should be preserved.

### 2. Jobs already have a backend selector

The jobs layer already separates:

- durable job projection/state
- delivery semantics

Current backends:

- `sqlite`
- `inline`
- `jetstream`

Implication:

- `worker` horizontal scale should continue to build around `jetstream`
- the main persistence migration does not need to redesign the worker API

### 3. Runtime events already have an inter-process transport seam

`runtime-event-bus.md` already formalizes:

- `memory` backend
- `jetstream` backend

Implication:

- multi-web realtime fanout should continue to use JetStream
- callers should keep using the domain event APIs, not a broker-specific API

### 4. Artifact storage already has an adapter seam

`README.md` documents the artifact storage interface under:

- `imports/api/artifacts/storage.js`

Implication:

- local artifact files can be replaced with cloud object storage without changing artifact callers
- supported app artifact drivers are `s3`, `gcs`, and `azure-blob`

## Main Blockers To Horizontal Scale

## 1. SQLite is the primary persistence layer

Today the core persistence model is implemented in:

- `lib/db.js`
- `lib/collections.js`
- `lib/orm.js`

The implementation is strongly SQLite-specific:

- `node:sqlite`
- `json_extract(...)`
- `json_type(...)`
- SQLite transaction semantics
- SQLite busy retry logic
- split `state` and `runtime` stores as local files

This is the main blocker.

### 2. Artifact files are local to one machine

Current binary artifact storage defaults to local disk.

That prevents:

- safe multi-web serving
- safe multi-worker processing across hosts
- clean replacement of nodes

### 3. Broker is still single-node in the current runbook

The runtime already uses JetStream productively, but the current deploy is still one local `nats` service.

That is acceptable for the first server.
It is not the final scalable production shape.

### 4. Operational topology is still single-node

Current deploy assumptions still center on:

- local ports
- local volumes
- local SQLite ownership
- no external load balancer

## Target Architecture

The target architecture should be:

1. edge / load balancer
2. `web` fleet
3. `worker` fleet
4. external Postgres
5. shared object storage for artifacts
6. external NATS JetStream

### Logical Topology

```text
Users
  ->
Load balancer / reverse proxy
  ->
Web instances (2..N)
  ->
Postgres
  ->
Object storage

Workers (1..N)
  ->
JetStream
  ->
Postgres
  ->
Object storage

Web instances <-> JetStream
Workers      <-> JetStream
```

### Runtime Responsibilities

`web` instances:

- HTTP APIs
- websocket termination
- auth validation
- workbook reads/writes
- publish runtime/server events
- lightweight local orchestration

`worker` instances:

- durable job execution
- channel polling
- file extraction jobs
- AI/media jobs
- background scheduled work

Shared services:

- Postgres for durable state
- cloud object storage for artifacts, using the provider-native app driver
- NATS JetStream for jobs and runtime events

## Architectural Principles

The transition should preserve these principles:

1. Keep domain APIs stable.
2. Push transport/storage changes behind adapters.
3. Do not couple workbook logic to one broker or one database engine.
4. Keep `web` stateless except for process-local caches.
5. Keep workers horizontally fungible.
6. Keep rollout incremental and reversible.

## Recommended Migration Sequence

The work should happen in this order:

1. harden the current single-node production deployment
2. introduce Postgres behind an adapter boundary
3. migrate artifacts to object storage
4. externalize JetStream from the app host
5. add load balancer and multiple `web` instances
6. add multiple `worker` instances
7. add observability, autoscaling rules, and controlled rollout policies

This order matters.

Do not start by scaling `web` replicas while SQLite and local artifacts remain the source of truth.

## Workstream A: Persistence Migration To Postgres

This is the largest code change.

### Objective

Replace SQLite-local durable state with Postgres-backed durable state while preserving:

- current model/collection ergonomics where reasonable
- current job/runtime semantics
- current workbook document model

### Current Coupling Points

The following areas are SQLite-specific and need abstraction or rewrite:

- `lib/db.js`
- `lib/collections.js`
- `lib/orm.js`
- raw SQL readers in feature code
- retry/transaction helpers tied to SQLite lock semantics

There are also direct raw-query call sites in domain modules, especially:

- jobs
- settings
- sheets
- virtual formulas
- workbook cache
- payload stores

### Target Database Shape

Keep the existing logical separation:

- `state`
- `runtime`

But move it to Postgres schemas or tablespaces, not separate local files.

Recommended first-step physical model:

- one Postgres database
- one shared `documents` table with `collection_name`, `id`, `doc JSONB`
- optional `store_kind` column if needed for visibility

This keeps migration smaller because it matches the current document-centric storage model.

### Why JSONB First

A JSONB-first migration is the lowest-risk bridge because:

- the workbook model is already document-shaped
- collection queries already assume document extraction semantics
- the app already indexes and filters by extracted document fields

A deeper normalized relational redesign can happen later if needed.

### Implementation Tasks

1. Add a database backend interface under `lib/db.js` instead of hard-coding `node:sqlite`.
2. Introduce backend selection with explicit values:
   - `sqlite`
   - `postgres`
3. Refactor `lib/collections.js` query generation to use backend-specific adapters.
4. Replace SQLite-specific JSON expressions with Postgres `JSONB` expressions.
5. Replace SQLite busy retry helpers with transaction retry only where Postgres serialization conflicts justify it.
6. Port indexes from `json_extract(...)` to Postgres expression indexes or generated columns.
7. Replace direct SQLite raw SQL call sites with:
   - collection APIs
   - backend-aware query helpers
   - or explicit Postgres SQL where necessary

### Acceptance Criteria

- all current model CRUD paths run against Postgres
- job projections and views run against Postgres
- sheets/workbook persistence runs against Postgres
- virtual formula runtime state runs against Postgres
- no production-critical path still imports `node:sqlite`

### Rollout Strategy

Do not do a flag day cutover.

Use this sequence:

1. land Postgres backend support in code behind config
2. run tests against both backends where possible
3. create one-time SQLite -> Postgres migration tool
4. run shadow validation in staging
5. cut production traffic to Postgres-backed environment
6. keep SQLite rollback path only until production confidence is established

## Workstream B: Artifact Storage Migration To Object Storage

### Objective

Replace local binary artifact files with shared object storage.

Recommended targets:

- AWS S3
- Cloudflare R2
- MinIO
- Hetzner-compatible S3 storage if used in your environment

### Existing Advantage

Artifact persistence is already behind a storage interface.

That should remain the only storage entrypoint for artifact callers.

### Implementation Tasks

1. Add an S3-compatible implementation in `imports/api/artifacts/storage.js`.
2. Support environment-based storage backend selection:
   - `local`
   - `s3`
3. Add object-key naming rules that are deterministic and collision-safe.
4. Preserve artifact metadata ownership checks in app state.
5. Add migration tooling for existing local artifacts.
6. Decide whether downloads are:
   - streamed through app auth middleware
   - or presigned and redirected

### Recommended Default

For now:

- keep authenticated artifact delivery through the app
- store binary bodies in object storage
- keep metadata and authorization in app persistence

This minimizes security drift during migration.

### Acceptance Criteria

- any `web` instance can serve/download an artifact
- any `worker` instance can read/write an artifact
- replacing a node does not lose artifacts

## Workstream C: Broker Topology

### Objective

Keep JetStream as the current broker abstraction, but stop treating it as an app-local sidecar only.

### Near-Term Target

- one dedicated NATS/JetStream service outside the app containers

### Later Target

- clustered NATS/JetStream if scale or availability requires it

### Implementation Tasks

1. Move broker configuration out of single-node local compose assumptions.
2. Store JetStream state on durable disks outside the app container lifecycle.
3. Ensure `web` and `worker` both point to the same broker endpoints.
4. Add explicit monitoring for stream health, consumer lag, and reconnect behavior.

### Important Invariant

Keep these semantics unchanged:

- runtime events are broadcast-style transport
- jobs are durable work-queue delivery

Do not merge these into one stream model.

## Workstream D: Load Balancer And Web Fleet

### Objective

Run multiple `web` instances behind one public endpoint.

### Preconditions

Do not scale `web` replicas before:

- Postgres is the shared durable store
- artifacts are shared
- JetStream is shared

### Web Fleet Design

Requirements:

- TLS termination
- websocket support
- health-based routing
- rolling deployment support
- no sticky sessions required for auth correctness

Sticky sessions should not be required because auth is stateless.
They may still be used temporarily for operational simplicity, but the architecture should not depend on them.

### Implementation Tasks

1. Add an edge proxy/load balancer in front of `web`.
2. Expose a stable readiness endpoint for web health.
3. Separate liveness and readiness semantics if needed.
4. Deploy at least two `web` replicas.
5. Verify websocket subscriptions and event fanout across instances.

### Acceptance Criteria

- a client can connect to any `web` instance and receive correct websocket events
- taking down one `web` instance does not drop total service availability
- rolling restart of `web` instances succeeds without global downtime

## Workstream E: Worker Fleet Scaling

### Objective

Scale workers independently of the web tier.

### Existing Foundation

The jobs runtime already defines concurrency per handler and uses broker-backed delivery.

### Implementation Tasks

1. Keep `worker` as a dedicated role.
2. Add worker health/readiness signals.
3. Scale workers by count and by handler concurrency intentionally.
4. Add queue-depth and oldest-job-age metrics per job type.
5. Separate CPU-heavy and IO-heavy job classes if needed later.

### Important Semantics

Worker scaling is not just `N replicas`.

It must preserve:

- job idempotency
- job timeout semantics
- lease/heartbeat semantics
- retry behavior
- per-type concurrency expectations

### Acceptance Criteria

- multiple workers can consume the same durable job streams safely
- scale-out increases throughput predictably
- no duplicate user-visible execution occurs for normal broker and process failures

## Workstream F: Operational Observability

A scalable architecture is not complete without visibility.

Required operational signals:

- request rate
- request latency
- websocket connection count
- active worker count
- queue depth by job type
- oldest queued job age
- job success/failure/retry counts
- Postgres connection count and slow queries
- artifact storage read/write errors
- broker reconnects and consumer lag
- per-container memory and CPU

Recommended minimum implementation:

- structured JSON logs
- metrics endpoint or sidecar-exported metrics
- uptime checks from outside the cluster
- alerting on:
  - web unhealthy
  - worker unhealthy
  - broker unavailable
  - queue backlog growing
  - Postgres unavailable

## Workstream G: Deployment Orchestration

The current single-server compose flow is appropriate for the first server.

The scalable target should move toward:

- one deploy artifact/image per app version
- environment-specific config outside the image
- rolling deploys
- health-gated promotion
- clear rollback path

Candidate orchestrators later:

- Docker Swarm
- Nomad
- Kubernetes
- a managed container platform

This document is intentionally orchestrator-agnostic.
The important part is the runtime contract, not the scheduler branding.

## Proposed Delivery Phases

## Phase 0: Harden Current Single-Server Deployment

Keep:

- SQLite
- local artifacts
- single-node JetStream

Add:

- external uptime checks
- backups
- log rotation
- worker health checks
- resource dashboards

Outcome:

- stable first server
- good baseline metrics

## Phase 1: Database Abstraction And Postgres Support

Add:

- database backend interface
- Postgres implementation
- migration tooling

Keep:

- single `web`
- single `worker`
- local artifacts if needed temporarily

Outcome:

- durable shared state no longer bound to one local file system

## Phase 2: Shared Artifact Storage

Add:

- S3-compatible artifact backend
- artifact migration tool

Outcome:

- nodes become replaceable
- artifact access works from any host

## Phase 3: External Broker

Move JetStream out of app-local compose ownership.

Outcome:

- `web` and `worker` fleets can run on different hosts

## Phase 4: Multi-Web Deployment

Add:

- load balancer
- `web` replicas >= 2

Outcome:

- no longer tied to one web process

## Phase 5: Multi-Worker Deployment

Add:

- worker autoscaling or controlled manual scaling
- queue-driven operational rules

Outcome:

- compute throughput scales independently of HTTP traffic

## Phase 6: Advanced Reliability

Optional later work:

- Postgres HA
- NATS cluster
- blue/green deploys
- canary deploys
- regional DR plan

## Rollout Risks

Main migration risks:

- hidden SQLite-specific assumptions in raw queries
- document query semantics changing subtly under Postgres JSONB
- artifact authorization regressions during object-storage migration
- websocket fanout regressions under multi-web deploys
- worker concurrency shifts causing duplicate or reordered work

## Rollback Strategy

Each major phase needs an explicit rollback.

### Postgres rollback

- preserve export/import path from Postgres back to last-known-good SQLite snapshot during the transition window
- do not delete SQLite migration tooling until production confidence is established

### Artifact storage rollback

- keep local artifact reader support during cutover
- allow dual-read migration mode if needed

### Multi-web rollback

- reduce web replica count back to `1`
- keep load balancer able to point to one instance

### Worker rollback

- reduce worker replica count
- keep handler concurrency configurable by env/settings

## Testing Matrix

Before declaring the architecture migration complete, validate:

1. single-web + single-worker on Postgres
2. two-web + one-worker on Postgres
3. two-web + two-worker on Postgres
4. artifact upload/download across different web instances
5. worker-produced artifacts readable from another node
6. websocket event delivery across different web instances
7. rolling restart of one web instance
8. rolling restart of one worker instance
9. broker reconnect after temporary outage
10. database fail/retry behavior under load

## Suggested Documentation Follow-Ups

After implementation starts, add or update:

- `docs/postgres-backend-plan.md`
- `docs/artifact-object-storage-plan.md`
- `docs/worker-health-and-autoscaling-plan.md`
- `ops/DEPLOY.md` for the new production topology
- staging and migration runbooks

## Decision Summary

The shortest safe path to scalable deployment is:

1. keep stateless auth
2. keep JetStream for jobs and runtime events
3. move durable app state from SQLite to Postgres
4. move artifacts from local disk to object storage
5. then scale `web`
6. then scale `worker`

Trying to scale `web` first, while SQLite and local artifacts remain host-local, would create operational complexity without creating a sound scalable architecture.
