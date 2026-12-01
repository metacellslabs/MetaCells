---
sidebar_position: 4
---

# App Runtime Operations

## Local Development

Install dependencies:

```bash
npm install
```

Run the local app:

```bash
npm run local
```

Run the standard development watcher:

```bash
npm run dev
```

Run the server directly:

```bash
npm start
```

Run split production-style roles:

```bash
npm run start:web
npm run start:worker
```

## Documentation Site

Generate the local docs search index:

```bash
npm run docs:search-index
```

Run Docusaurus locally:

```bash
npm run docs:start
```

Build static docs:

```bash
npm run docs:build
```

Serve the built docs:

```bash
npm run docs:serve
```

`docs:start`, `docs:build`, and `docs:serve` run from `apps/app`, regenerate `../../docs-site/static/search-index.json`, and start the Docusaurus site stored at the MetaCells workspace root. The navbar search button and `Cmd+K` / `Ctrl+K` palette are implemented by `../../docs-site/src/js/global-search.js` and styled in `../../docs-site/src/css/custom.css`.

The root `../../docs-site` directory is the Docusaurus site shell. It reads Markdown from `apps/app/docs` and uses the app dependency install through `../../docs-site/node_modules -> ../apps/app/node_modules`, so do not run a second Docusaurus install inside the site directory unless the dependency ownership model changes.

## Checks And Tests

General check entry point:

```bash
npm run check
```

Frontend build:

```bash
npm run build:frontend
```

Workbook client DSL tests:

```bash
npm run test:client:dsl
```

Many focused tests are executable with Node, for example:

```bash
node --test tests/select-formula-runtime.test.mjs
```

## Runtime V2 Workbook Authority

Runtime V2 is mounted under `/api/v2`. The rollout module selects `v2-only`
when the runtime process explicitly has `NODE_ENV=development`; otherwise an
unstored non-production rollout resolves to `execution`. The current
`npm run local` launcher preserves the caller's environment, so a normal shell
with no `NODE_ENV` remains on compatible legacy authority. Production remains
staged: a workbook must be allowlisted and explicitly switched before Runtime
V2 commands execute.

Do not set `NODE_ENV=development` only to force a V2 cutover. Use an explicit
stored workbook rollout after verifying that the workbook's formulas are
supported and that its UI compute sequence completes from V2 projections.
Missing V2 projections are intentionally not filled from legacy values.

`v2-only` means there is no legacy runtime fallback:

- cutover imports and verifies every authored non-generated cell;
- runtime values come only from V2 projections;
- `sheets.saveWorkbook` persists the authoring document and synchronizes its
  sources to V2 without creating `runtimeWorkbook`;
- `sheets.computeGrid` and legacy stuck-cell repair are rejected;
- startup normalization skips the workbook;
- a kill switch blocks V2 execution instead of enabling legacy execution.

Missing V2 projections render as missing/stale. Unsupported formulas produce a
typed V2 failure and must be implemented or corrected; they never execute in
legacy.

`v2-only` has no implicit rollback because its legacy runtime snapshot is
removed. Recovery uses V2 retry, projection rebuild, or a deliberate
operator-managed restore from a backup. Production workbooks still using
`execution`, `shadow`, `read`, or `off` retain their documented staged-rollout
behavior.

### Durable Workbook Continuation

Runtime V2 workbook compute now submits a whole target set once. The enabled
application worker consumes `runtime.formula` commands from PostgreSQL and
continues dependent cells after committed AI, scalar, artifact, and spill
results. Both `worker.js` and the worker role of `server.js` start this consumer.
The web role does not start a background consumer. Closing the browser does
not cancel accepted work; the database and application worker must remain running.

HTTP 202 from a compute route means the command is accepted and still queued or
owned by a worker. Projection/status reads never start or repair computation.
Use the existing command retry/DLQ controls for failed continuation commands.
Do not recover a stalled V2 chain by enabling legacy evaluation. A kill switch
or quota rejection can block continuation while preserving its upstream result.

The continuation regression requires an explicitly isolated PostgreSQL database:

```bash
METACELLS_POSTGRES_TEST_DATABASE_URL=<isolated-test-database-url> \
METACELLS_JOBS_BACKEND=inline \
node --test --test-concurrency=1 tests/runtime-v2-continuation.test.mjs tests/runtime-v2-ai-replay.test.mjs tests/runtime-v2-client.test.mjs
```

These tests reset V2 data in their test database. They include a killed worker
process and mock providers; never point them at development user data or production.

### AI Request Recovery

V2 AI operations persist `providerInvocation` on their existing runtime operation.
`prepared` means no generation request has been dispatched; `started` means it
may have executed; `received` contains a normalized reply. Concurrent deliveries
defer through the durable queue while the 210-second claim is active. Lease
expiry permits retry only before dispatch.

For `received`, normal job redelivery reapplies the reply without another provider
call. If application retries were exhausted, an operator can requeue the same
job using the existing `requeueDurableJob` service helper after resolving the
application failure.

For `unknown`, the cell exposes `runtime_v2_ai_outcome_unknown` as a non-retryable
error. Inspect the operation and provider history; neither unchanged recompute
nor job requeue will resend it. A recovered original response must use the
existing guarded result-application path. A deliberate new input creates a new
operation and may incur a new charge. Do not delete the journal to recover a job.

Stop or drain older AI workers before introducing this handler. Keep unresolved
journals intact during rollback and do not resume them with older code that
ignores the fence. Legacy redeliveries with no journal fail conservatively.
The repository decision is documented in
`docs/architecture/2026-09-13-runtime-v2-ai-invocation-journal.md`.

Primary operator environment controls:

- `METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST`
- `METACELLS_RUNTIME_V2_OPERATOR_USER_IDS`
- `METACELLS_RUNTIME_V2_OPERATOR_EMAILS`
- `METACELLS_RUNTIME_V2_KILL_SWITCH`
- `METACELLS_RUNTIME_V2_DISABLED_QUEUE_FAMILIES`
- `METACELLS_RUNTIME_V2_CONNECTOR_ALLOWLIST`
- `METACELLS_RUNTIME_V2_TENANT_ACTIVE_LIMIT`
- `METACELLS_RUNTIME_V2_WORKBOOK_ACTIVE_LIMIT`
- `METACELLS_RUNTIME_V2_RUN_ACTIVE_LIMIT`
- `METACELLS_RUNTIME_V2_PROVIDER_ACTIVE_LIMIT`
- `METACELLS_RUNTIME_V2_CREDENTIAL_ACTIVE_LIMIT`
- `METACELLS_RUNTIME_V2_QUEUE_FAMILY_ACTIVE_LIMIT`
- `METACELLS_RUNTIME_V2_RETRY_BUDGET_PER_MINUTE`
- `METACELLS_RUNTIME_V2_CIRCUIT_FAILURE_THRESHOLD`
- `METACELLS_RUNTIME_V2_CIRCUIT_OPEN_MS`

Do not put credential values in Runtime V2 commands, manifests, connector
installations, audit records, or docs. Connector installations store
`credentialRef` and `webhookSecretRef` only.

Local contract verification with a disposable PostgreSQL database:

```bash
METACELLS_JOBS_BACKEND=inline \
METACELLS_POSTGRES_TEST_DATABASE_URL=<database-url> \
node --test \
  tests/runtime-v2-access.test.mjs \
  tests/runtime-v2-api-contract.test.mjs \
  tests/runtime-v2-spill.test.mjs
```

Reference portable-formula verification:

```bash
npm run test:runtime-formulas:reference
```

Operational invariants:

- legacy runtime merges must never reduce `dependencyVersion` or replace a
  non-empty dependency signature at the same version for an unchanged authored
  source;
- accepted durable AI jobs must publish their dependency token into runtime
  state before a no-wait compute snapshot is persisted, including jobs queued
  while evaluating a downstream target;
- projection/status reads never enqueue, retry, repair, or advance work;
- quota is reserved before command acceptance;
- enterprise-reviewed schedules remain inactive and reviewed channel actions
  remain unenqueued until an operator approves them through the corresponding
  `/api/v2/runtime/enterprise/*-reviews/:id` endpoint;
- completed external effects are protected by deterministic idempotency;
- repeated unchanged authoring synchronization is projection/event idempotent;
- retention requires preview plus backup before terminal history deletion;
- restore drills rebuild projections without replaying provider/channel effects;
- production rollback is stopping `/api/v2` traffic or activating the global,
  workbook, or queue-family kill switch.

Broad production rollout still requires environment-specific game-day evidence
for provider outage, broker restart, database failover, artifact outage,
projection backlog, quota exhaustion, and sustained surge. Default planning
targets are RPO 15 minutes and RTO 60 minutes unless the business tier defines
stricter objectives.

## Desktop Packaging

Prepare Tauri assets and runtime:

```bash
npm run desktop:prepare:tauri
```

Run desktop development shell:

```bash
npm run desktop:dev:tauri
```

Build desktop packages:

```bash
npm run desktop:dist:tauri
```

## Database And Migrations

Migration scripts in `scripts/` cover workbook payloads, attachment artifact migration, cache migration, runtime workbook compaction, and DB history compaction. Review the target script before running it against shared or production data.

## Configuration Safety

Configuration docs may list variable names, expected shape, defaults, and ownership. They must not include real secret values, OAuth tokens, private keys, passwords, database URLs with credentials, provider API keys, signed webhook secrets, or local credential file contents.

### Release validation databases

Run the full test suite against a newly created isolated PostgreSQL database for each release gate. Failed voice tests can leave active-call records that correctly block later evaluations if the same database is reused. Build `server/tools/file-converter-npm` with its TypeScript config before executing its tests. The production Dockerfile performs this build as well.

Document normalization preserves legacy computed values in the runtime store before stripping authoring mirrors; normalization helpers must not reintroduce runtime fields in the final authoring write.
