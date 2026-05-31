# External Jobs Operator RFC

## Context

MetaCells currently lets the main app and worker runtime participate in AI and provider job lifecycle work. That keeps the first implementation simple, but it couples workbook/front-end serving, internal server jobs, and long-running external provider coordination. Recent production job history also showed that external media generation can create redundant terminal jobs and noisy logs when retries, dedupe, provider configuration failures, and UI refreshes interact badly.

The goal is to split long-running external provider lifecycle tracking into a dedicated service so the web app remains the backend for the front end, regular workers handle internal server work, and provider coordination can scale independently.

## Proposed Services

### Web App

The web app is the backend for the front end.

Responsibilities:

- serve UI, RPC, auth, workbook reads/writes, and websocket updates;
- validate user access and formula/run intent;
- create or read external job intent records;
- expose current job state to the UI;
- publish state changes to connected clients.

Non-responsibilities:

- polling external providers;
- waiting for long-running provider completion;
- owning provider retry/backoff loops;
- processing provider webhooks beyond routing if needed;
- creating repeated jobs from UI refreshes.

### Worker

The worker handles internal server-side work.

Responsibilities:

- file extraction;
- thumbnail, icon, and preview generation;
- media/file conversion;
- channel processing and channel polling where the channel action is not a long-running external provider job;
- cleanup, compaction, internal reconciliation, and scheduled internal tasks.

Non-responsibilities:

- lifecycle ownership for AI image/video/audio/document generation providers;
- provider polling for long-running generation;
- provider webhook processing for long-running generation.

### External Jobs Operator

`external_jobs_operator` owns long-running external provider work.

Responsibilities:

- submit external provider jobs;
- receive and verify provider webhooks;
- poll providers when webhooks are unavailable or missing;
- normalize provider statuses;
- enforce provider-specific retry, timeout, rate-limit, and circuit-breaker policy;
- coordinate cancellation and reconciliation;
- write final result, failure, stale-result, or expired state back into runtime storage;
- emit structured events for web/UI updates;
- monitor provider/service health.

## Lifecycle

1. A formula or action requests an external artifact, for example `IMAGE`, `VIDEO`, `AUDIO`, `WEBSITE`, export, or future provider-backed generation.
2. The web app validates workbook/user context and writes an external job intent.
3. The external jobs operator claims the intent with a lease.
4. The operator runs preflight checks: provider config, capability, billing/budget, input validity, and idempotency.
5. The operator submits the provider request.
6. The operator stores `providerJobId`, `providerStatus`, webhook token, timeout, and next poll time.
7. Provider webhooks go to `external_jobs_operator`.
8. If webhooks are unavailable or delayed, the operator polls according to `nextPollAt`.
9. On success, the operator stores the artifact/result and applies it only if the source token is still current.
10. On terminal failure, the operator stores a normalized terminal failure that can be reused by dedupe.
11. The web app reads state and pushes updates to the UI; it does not re-run provider lifecycle logic.

## Runtime State

Introduce a runtime collection/table such as `external_provider_jobs`.

Required fields:

```text
id
ownerType
ownerId
sheetDocumentId
sheetId
cellId
jobKind
providerId
providerJobId
dedupeKey
sourceVersion
sourceHash
runToken
status
providerStatus
attemptCount
pollAttemptCount
webhookReceivedAt
nextPollAt
timeoutAt
leaseOwner
leaseUntil
leaseHeartbeatAt
leaseGeneration
resultArtifactId
resultPayloadRef
errorCode
errorMessage
createdAt
updatedAt
```

Status values:

```text
queued
submitting
submitted
running
succeeded
failed_retryable_exhausted
failed_non_retryable
cancelled
expired
stale
provider_unknown
```

`jobs` can remain the low-level queue/task substrate, but external provider lifecycle state should be represented explicitly in `external_provider_jobs`.

## Horizontal Scaling Requirements

### Lease-Based Ownership

Each operator instance must be stateless and claim work with an atomic lease.

Claim condition:

```text
status in queued/submitted/running/provider_unknown
AND nextPollAt <= now
AND (leaseUntil is null OR leaseUntil < now)
```

Claim update:

```text
leaseOwner = instanceId
leaseUntil = now + leaseDuration
leaseHeartbeatAt = now
leaseGeneration += 1
```

If an instance dies, another operator can reclaim the job after `leaseUntil`.

### Idempotency

Every external lifecycle transition must tolerate duplicate processing.

Use stable keys:

```text
dedupeKey
providerJobId
webhookEventId
webhookBodyHash
resultArtifactKey
sourceVersion/sourceHash/runToken
```

Provider webhooks and polling results may arrive more than once. Result application must be exactly-once at the workbook state level.

### Source Token Guard

Before applying a provider result to a workbook cell, the operator must verify that the current cell still matches the original source token.

If the source changed:

- do not mutate the cell;
- mark the external job as `stale`;
- optionally keep the produced artifact as detached diagnostic/runtime output;
- emit a stale-result event for observability.

### Provider-Level Rate Limits

Concurrency must be controlled globally and per provider/model/account.

Policy dimensions:

```text
providerId
capability
modelId
maxConcurrentSubmits
maxConcurrentPolls
minPollIntervalMs
dailyBudget
errorBackoffUntil
circuitBreakerState
```

More operator instances must increase reliability and throughput only within configured provider limits.

### Queue Separation

Use separate subjects/queues for different work classes.

Initial split:

```text
external.submit
external.poll.image
external.poll.video
external.poll.audio
external.webhook
external.reconcile
external.cleanup
```

This prevents slow video polling from starving webhook handling or image submission.

### Polling Scheduler

Polling must be driven by `nextPollAt`, not by continuous scans or UI refreshes.

Webhooks should be preferred when providers support them. Polling is a fallback and reconciliation mechanism.

### Webhook Delivery Store

Add webhook delivery tracking such as `external_provider_webhook_deliveries`.

Fields:

```text
providerId
providerJobId
eventId
bodyHash
receivedAt
processedAt
status
error
```

Unique key:

```text
providerId + eventId
```

Fallback when no provider event id exists:

```text
providerId + providerJobId + bodyHash
```

### Reconciliation

Run a low-frequency reconciliation loop for:

- submitted/running jobs with no webhook after expected time;
- expired leases;
- provider jobs with `providerJobId` but no local result;
- results written but cell state not updated;
- webhooks received before local job state was fully recorded;
- provider status `unknown`.

Reconciliation must also be lease-protected and idempotent.

## Routing

Production routing should keep provider webhooks out of the web app request path.

```text
/api/rpc                         -> web
/api/auth/*                      -> web
/api/external-jobs/webhooks/*    -> external_jobs_operator
/api/external-jobs/health        -> external_jobs_operator
```

Provider webhook handlers must verify signatures or signed webhook tokens. They must not rely on user sessions.

## Retry Policy

Separate retry classes:

### Submit Retry

Used when a provider request was not accepted.

Examples:

- network timeout before provider job id;
- provider `5xx`;
- transient rate limit.

### Status Retry

Used after provider accepted a job.

Examples:

- webhook missing;
- poll timeout;
- provider status temporarily unknown.

### Non-Retryable Terminal Failure

Used when retrying would create noise or cost without progress.

Examples:

- missing API key;
- unsupported model;
- invalid provider configuration;
- invalid input rejected by provider;
- insufficient credits when no automatic top-up is available.

Non-retryable terminal failures should be dedupe-reusable so repeated UI refreshes or formula recomputes do not create new provider jobs.

## Observability

Minimum metrics:

```text
external_jobs_active_by_provider_status
external_jobs_submitted_total
external_jobs_completed_total
external_jobs_failed_total
external_jobs_webhook_received_total
external_jobs_poll_total
external_jobs_poll_fallback_after_webhook_timeout_total
external_jobs_lease_acquired_total
external_jobs_lease_expired_total
external_jobs_lease_stolen_total
external_jobs_stale_result_dropped_total
external_jobs_non_retryable_reused_total
provider_circuit_open
```

Logs must be structured and must not include full provider result bodies, secrets, tokens, raw media payloads, or large prompt/result text.

## Backpressure

The web app should expose honest queued states instead of enqueueing duplicates.

Example UI/runtime reasons:

```text
queued_due_to_provider_limit
queued_due_to_budget
queued_due_to_rate_limit
provider_temporarily_unavailable
waiting_for_provider_webhook
polling_provider_status
```

## Migration Plan

### Phase 1: Data Model And Routing

- Add `external_provider_jobs`.
- Add `external_provider_webhook_deliveries`.
- Add `external_jobs_operator` service skeleton.
- Add health endpoint and Caddy/compose routing.
- Keep current job execution paths active.

### Phase 2: Image And Video Operator

- Move `IMAGE` and `VIDEO` provider lifecycle submission, webhook processing, polling, and terminal failure normalization into the operator.
- Keep web responsible only for intent creation and state reads.
- Preserve existing dedupe keys and source-token guards.

### Phase 3: Reconciliation And Observability

- Add reconciler.
- Add metrics/log dashboards.
- Add provider circuit breakers and per-provider concurrency.
- Add operator runbooks.

### Phase 4: Broader External Work

- Move audio, website generation, document/export generation, and other provider-backed long-running jobs into the operator.
- Decide case-by-case whether channel polling remains in `worker` or moves to an external connector operator.

### Phase 5: Cleanup

- Remove provider polling/wait loops from the web app.
- Remove duplicated lifecycle code from worker.
- Add retention policy for `external_provider_jobs`, webhook deliveries, job logs, and dead letters.

## Compatibility Risks

- Existing workbooks may have pending generated attachment placeholders produced by older code.
- Existing `jobs`/`dead_letter_jobs` records must remain readable during migration.
- Desktop and mobile clients may expect current state strings and pending attachment shapes.
- Provider webhooks may arrive at old routes during rollout.
- In-flight provider jobs during deployment need reconciliation rather than cancellation.

## Open Questions

- Should `external_provider_jobs` be stored in the existing runtime document store or a normalized SQL table?
- Should provider health and circuit-breaker state live in runtime storage or dedicated service state?
- Should channel provider polling eventually get a separate `external_connectors_operator`, or stay in `worker`?
- Which providers have reliable webhook signatures versus only bearer/token callback URLs?
- What is the initial retention window for completed external jobs and webhook deliveries?

## Core Invariant

The web app serves the front end and workbook state. The worker performs internal server jobs. `external_jobs_operator` is the only owner of long-running external provider job lifecycle.

A provider job may be observed or processed more than once, but its result is applied to workbook state at most once and only when the source token is still current.
