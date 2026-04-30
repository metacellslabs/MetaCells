# MetaCells `app/`

This directory contains the standalone MetaCells runtime:

- React client
- Express server
- workbook UI/runtime
- workbook compute engine
- SQLite-backed persistence
- AI queue and job worker
- channels, files, artifacts, schedules
- virtual formulas
- desktop packaging support

## Main Config

Main runtime settings now live in `app/.env`.

Current primary keys:

- `PORT`
- `ROOT_URL`
- `METACELLS_PUBLIC_APP_URL`
- `METACELLS_LOOPBACK_HOST`
- `METACELLS_VITE_API_TARGET`
- `METACELLS_VITE_WS_TARGET`
- `VITE_METACELLS_API_ORIGIN`
- `METACELLS_CORS_ALLOWED_ORIGINS`

Optional service URL defaults:

- `METACELLS_SEARCH_API_URL`
- `METACELLS_TTS_API_URL`
- `METACELLS_OLLAMA_BASE_URL`
- `METACELLS_LM_STUDIO_BASE_URL`
- `METACELLS_IMAGE_GENERATOR_BASE_URL`
- `METACELLS_COMFY_BASE_URL`
- `SHORTENER_API_URL`
- `METACELLS_NATS_URL`
- `METACELLS_HUB_API_URL`

Copy `app/.env.example` when bringing up a new environment and then fill the auth secrets as needed.

For a local-only run on networks where a public tunnel is unavailable, use:

```bash
npm run local
```

This runs the same dev watcher as `npm run dev`, but overrides public app,
debug, Vite API, websocket, CORS, and auth return origins to
`http://localhost:3401` before `.env` values are loaded. To use another local
origin, set `METACELLS_LOCAL_PUBLIC_ORIGIN`. It also starts the cell-state MCP
stdio server after the local runtime is ready; local runtime logs are written
to stderr so stdout remains available for MCP frames.

## App Auth

`app/` now supports optional Google sign-in for browser and mobile clients.

The model is intentionally `JWT only`:

- no server-side auth session store
- no Redis requirement
- no in-memory affinity to one runtime instance
- short-lived signed access token
- signed refresh token
- signed Google OAuth `state`

This means any runtime instance can validate protected requests locally as long as the instances share the same auth configuration:

- `METACELLS_AUTH_SECRET`
- `METACELLS_GOOGLE_CLIENT_ID`
- `METACELLS_GOOGLE_CLIENT_SECRET`

Shared channel OAuth app env:

- `METACELLS_META_APP_ID`
- `METACELLS_META_APP_SECRET`
- `METACELLS_LINKEDIN_CLIENT_ID`
- `METACELLS_LINKEDIN_CLIENT_SECRET`
- `METACELLS_X_CLIENT_ID`
- `METACELLS_X_CLIENT_SECRET`
- `METACELLS_REDDIT_CLIENT_ID`
- `METACELLS_REDDIT_CLIENT_SECRET`

Optional auth env:

- `METACELLS_AUTH_REQUIRED=true`
  - force auth on protected app routes
- `METACELLS_AUTH_ACCESS_TTL_SECONDS`
- `METACELLS_AUTH_REFRESH_TTL_SECONDS`
- `METACELLS_AUTH_ALLOWED_RETURN_ORIGINS`
  - comma-separated extra origins allowed as OAuth return targets

For a static browser deployment such as Cloudflare Pages, build the frontend
with `VITE_METACELLS_API_ORIGIN=https://<api-host>` and configure the backend
with `METACELLS_CORS_ALLOWED_ORIGINS=https://<pages-host>` plus
`METACELLS_AUTH_ALLOWED_RETURN_ORIGINS=https://<pages-host>`.

To create a repo-shaped frontend export:

```bash
npm run export:frontend -- --out /tmp/metacells-frontend --force
```

The export contains only the Vite browser source graph, public assets, a
frontend-focused `package.json`, `.env.example`, and Cloudflare Pages SPA
redirects.

Protected surfaces:

- `POST /api/rpc`
- mobile automation endpoints
- installed automation run endpoints
- assistant workbook creation
- `/ws`

Public surfaces remain public:

- static assets
- `/api/auth/config`
- Google sign-in start and callback routes

Client behavior:

- browser stores the app auth session locally
- each protected request sends `Authorization: Bearer <access-token>`
- websocket connects with the same access token
- refresh uses the signed refresh token and does not require a shared session database

Important limitation:

- this keeps auth stateless and horizontally scalable
- revoke/logout is weak compared with a Redis-backed or DB-backed refresh-token store
- if stronger revoke semantics are needed later, keep access tokens stateless and move refresh-token rotation/revoke into Redis or Postgres

## Mobile Push

Recommended production push setup for the mobile app is documented in:

- `app/docs/mobile-push-notifications.md`

The short version:

- use Firebase Cloud Messaging for Android and iOS
- keep token storage and send logic inside `app/`
- use APNs through Firebase for iOS

## Artifact Binary Storage

Binary artifacts are now written through a storage interface instead of calling the local filesystem directly from artifact code.

Current default implementation:

- local filesystem under `.data/artifacts/binary`

Cloud implementations:

- Amazon S3 with `METACELLS_ARTIFACT_STORAGE_DRIVER=s3`
- Google Cloud Storage with `METACELLS_ARTIFACT_STORAGE_DRIVER=gcs`
- Azure Blob Storage with `METACELLS_ARTIFACT_STORAGE_DRIVER=azure-blob`

Current seam:

- `imports/api/artifacts/storage.js`
  - `writeBinary(...)`
  - `readBinary(...)`
  - `headBinary(...)` for cloud completion checks
  - `createPresignedUpload(...)` for browser-to-cloud upload sessions

This keeps the current local-disk behavior but lets deployed environments move binary artifacts to object storage without changing artifact callers. See `docs/artifact-storage-cloud.md` for capabilities, env, and limits.

## Desktop Packaging

Desktop packaging still follows the same standalone model:

- Tauri shell
- bundled Node runtime
- bundled web server
- bundled worker
- bundled NATS/JetStream
- local writable app-data directories for SQLite and broker state

The new app auth layer does not change that packaging model.

Default standalone behavior stays the same:

- if Google auth env is not configured, app auth is effectively off
- the desktop app still boots as a self-contained local runtime

If you later want desktop sign-in against Google as well, use the same auth env in the bundled runtime and register the desktop callback/return target appropriately.

Important: this runtime is SQLite-backed, not Meteor/Mongo-backed. When tracing workbook state, RPC behavior, jobs, or recompute paths, use the code under `app/`.

## Top-Level Orientation

### Client entry

- `client/main.jsx`
  - browser bundle entry
- `imports/startup/client/index.jsx`
  - mounts `App`
- `imports/ui/app/App.jsx`
  - top-level shell and router host
- `imports/ui/app/router.jsx`
  - lightweight in-app router
- `imports/ui/app/pages/SheetPage.jsx`
  - workbook page
  - loads workbook data
  - lazy-loads spreadsheet runtime
  - wires websocket + sync controller

### Server entry

- `server.js`
  - Express bootstrap
  - API module loading
  - HTTP routes
  - websocket server
  - runtime role setup
  - jobs worker / channel worker startup
  - mobile/workflow endpoints
- `worker.js`
  - worker-only bootstrap
  - jobs worker startup
  - channel polling startup
  - no HTTP or websocket listener

### Main shared runtime

- `imports/engine/formula-engine.js`
  - formula evaluation orchestrator
- `imports/engine/formula-engine/*.js`
  - parser, references, mentions, recalc, AI, scheduling, virtual formulas
- `imports/engine/storage-service.js`
  - workbook cell/runtime access facade used by engine and UI
- `imports/engine/workbook-storage-adapter.js`
  - in-memory workbook document adapter
- `imports/api/sheets/workbook-codec.js`
  - workbook encode/decode/flatten/build helpers

## Main Directories

- `imports/ui/app/`
  - React application shell, routes, workbook page, dialogs, overlays
- `imports/ui/metacell/runtime/`
  - workbook runtime controller and DOM/grid behavior
- `imports/ui/metacell/sheetDocStorage.js`
  - client storage wrapper with document revision tracking and local mutation hooks
- `imports/engine/`
  - compute engine, formulas, workbook storage model
- `imports/api/sheets/`
  - workbook CRUD, persistence, recompute, sync, events
- `imports/api/ai/`
  - provider execution, durable AI queue, job-backed processing
- `imports/api/channels/`
  - channel definitions, event history, mention resolution, polling/subscriptions
- `imports/api/files/`
  - file extraction/conversion and async attachment completion
- `imports/api/artifacts/`
  - binary/text artifact persistence and attachment helpers
- `imports/api/virtual-formulas/`
  - installable/runtime-executed virtual formulas and watcher integration
- `imports/api/jobs/`
  - durable worker queue used by AI/files and other background tasks
  - pluggable execution backends with a named delivery contract
  - desktop operational model: `docs/jobs-backends-desktop-runtime.md`
- `imports/api/schedules/`
  - schedule execution and AI-assisted scheduling flows
- `server/`
  - websocket transport helpers and server-side event fanout

## Client Workbook Runtime

The browser workbook is a React page around a non-React runtime controller.

### React side

- `imports/ui/app/pages/SheetPage.jsx`
  - fetches workbook document over RPC
  - decodes workbook snapshot
  - creates `SheetDocStorage`
  - lazy-loads `mountSpreadsheetApp`
  - subscribes to `/ws`
  - bridges remote events into the workbook sync controller
- `imports/ui/app/components/workbook/`
  - formula bar
  - tab bar
  - overlays
  - assistant panel
  - publish/schedule dialogs
  - viewport shell

### Runtime side

- `imports/ui/metacell/runtime/index.js`
  - `SpreadsheetApp`
  - runtime assembly point
  - installs selection, compute, toolbar, report, attachment, history, panel, fullscreen, and grid methods
- `imports/ui/metacell/runtime/app-bootstrap-init-runtime.js`
  - creates storage/AI/formula runtime services
- `imports/ui/metacell/runtime/app-bootstrap-setup-runtime.js`
  - first render and initial behavior wiring
- `imports/ui/metacell/runtime/compute-runtime.js`
  - compute orchestration and rerender passes
- `imports/ui/metacell/runtime/grid-manager.js`
  - grid/table rendering, focus, resize, markdown/attachment display
- `imports/ui/metacell/runtime/workbook-sync-controller.js`
  - local save scheduling
  - conflict handling
  - deferred remote snapshot apply
- `imports/ui/metacell/runtime/workbook-sync-reducer.js`
  - sync state machine
- `imports/ui/metacell/runtime/ai-service.js`
  - workbook-side AI request orchestration and cache/debounce behavior

## Server Runtime

`server.js` is the canonical startup path.

At startup it:

- connects to the database
- imports API modules so they register RPC methods
- validates discovered formulas, AI providers, and channel connectors
- initializes settings and sheets
- mounts artifact and channel-attachment routes
- starts websocket broadcasting on `/ws`
- in `web` role, serves HTTP/API/WS
- in `worker` role, background execution runs through `worker.js`

Related files:

- `imports/startup/server/runtime-role.js`
  - normalized runtime-role helper for `web` and `worker`
- `server/ws.js`
  - workbook websocket subscriptions, acks, and heartbeat
- `server/ws-events.js`
  - server-scoped event fanout

Local role-specific commands:

- `npm run start:web`
  - starts the web/API runtime
- `npm run start:worker`
  - starts the background worker runtime
- `npm run dev`
  - builds the frontend bundle first
  - starts local NATS with JetStream and Postgres via `docker compose`
  - starts both the web runtime and the worker runtime against the local broker and Postgres document store
  - shuts the local compose stack down when the dev process exits
- `npm run sqlite`
  - builds the frontend bundle first
  - starts the web runtime against local SQLite storage
  - uses the SQLite jobs backend and in-memory runtime event bus
  - does not require Docker

Database implementation notes:

- SQLite guidance for feature work, transaction scope, store placement, and lock-retry rules:
  - [docs/sqlite-database-guidelines.md](docs/sqlite-database-guidelines.md)

## Jobs Backends

The durable jobs layer is split into:

- persisted job state in SQLite
- a backend selector under `imports/api/jobs/backend/`
- delivery semantics exposed to the worker through a named contract:
  - `ack()`
  - `retry(delayMs)`
  - `fail(reason)`
  - `heartbeat()`
- enqueue metadata exposed to backends through a named request shape:
  - `type`
  - `jobId`
  - `payload`
  - `notBeforeAt`

Available backends:

- `sqlite`
  - local fallback backend
  - durable state remains in SQLite
  - wakes the local executor directly through the backend contract
  - fallback DB-driven worker orchestration path
- `inline`
  - in-process contract test backend
  - useful for portability checks and narrow tests
  - not durable across process restarts
- `jetstream`
  - NATS JetStream-backed execution plane
  - delivery/claim/retry/heartbeat semantics come from the broker
  - scheduled jobs project `notBeforeAt` in SQLite and defer execution with backend retry semantics
  - retry timing projects `nextRetryAt` in SQLite for observability only; broker delivery remains the control plane
  - worker startup republishes active SQLite jobs into JetStream by default
  - set `METACELLS_JETSTREAM_REPUBLISH_ON_STARTUP=false` to opt out

Backend selection:

- `METACELLS_JOBS_BACKEND=sqlite`
- `METACELLS_JOBS_BACKEND=inline`
- `METACELLS_JOBS_BACKEND=jetstream`

Compatibility aliases:

- `nats` -> `jetstream`
- `mongo` -> `sqlite`
- `memory` / `in-memory` -> `inline`

## Workbook Persistence Model

The runtime stores workbook data as a workbook document rather than a sparse pile of UI-only state.

Key layers:

- `imports/engine/workbook-storage-adapter.js`
  - tabs, sheets, cells, runtime fields, dependency graph, layout, report content, caches
- `imports/engine/storage-service.js`
  - narrow service API used by engine/UI code
- `imports/api/sheets/workbook-codec.js`
  - converts between persisted document shape, flat storage maps, and client snapshots
- `imports/ui/metacell/sheetDocStorage.js`
  - client wrapper adding revision tracking and local mutation notification

The client edits a local workbook snapshot first, then syncs it back through `sheets.saveWorkbook`.

## Main Execution Flows

### Workbook page load

1. `SheetPage.jsx` loads workbook data through RPC.
2. `decodeWorkbookDocument(...)` reconstructs the workbook snapshot.
3. `createSheetDocStorage(...)` wraps the workbook for local mutations.
4. `mountSpreadsheetApp(...)` creates the runtime controller.
5. The page subscribes to server events over `/ws`.
6. `createWorkbookSyncController(...)` manages local save flushing and remote snapshot application.

### Local cell edit

Main files:

- `imports/ui/metacell/runtime/editing-input-runtime.js`
- `imports/ui/metacell/runtime/editor-controller-runtime.js`
- `imports/ui/metacell/runtime/app-methods-cell-update.js`
- `imports/ui/metacell/runtime/compute-runtime.js`

Flow:

1. The active editor tracks the edit session.
2. Commit writes raw source into storage.
3. Local compute runs through the formula engine.
4. Changed cells, formula bar state, overlays, report state, and selection visuals are rerendered.
5. The sync controller schedules `sheets.saveWorkbook`.

### Remote workbook update

Main files:

- `server/ws.js`
- `imports/ui/metacell/runtime/workbook-sync-controller.js`
- `imports/ui/metacell/runtime/workbook-sync-reducer.js`

Flow:

1. The server publishes workbook events with a sequence number.
2. The client acks and fetches a remote snapshot when needed.
3. The sync reducer decides whether the remote snapshot can be applied immediately.
4. If local edits are still in flight, application is deferred and retried.

## Client E2E DSL

There is a small Puppeteer-backed client test runner for workbook pages:

- `npm run test:client:dsl -- --sheet <sheetId> --script <path>`
- `npm run test:client:dsl -- --url http://127.0.0.1:3400/metacell/<sheetId>/<tabId> --script <path>`

It opens the real workbook page in Chrome, waits for `window.__debugApp` / `window.__debugStorage`, executes a line-based DSL, and exits non-zero on the first failed expectation.

### Example script

```txt
# comments are ignored
activate C2
set "hello world"
expect C2 formula equals "hello world"

attach D8 "./fixtures/report.pdf"
wait 1500
expect D8 formula contains "__ATTACHMENT__:"

remove_file D8
wait 500
expect D8 formula contains "__ATTACHMENT__:"
expect D8 outputText contains "Select file"
```

### Supported commands

- `activate C2`
  Selects a mounted grid cell and makes it active.
- `set C2 "value with spaces"`
- `set "value for active cell"`
- `type "value for active cell"`
  Writes raw source into the cell through the client runtime.
- `clear C2`
- `clear`
  Clears the target cell to `''`.
- `attach D8 "./path/to/file.pdf"`
- `attach "./path/to/file.pdf"`
  Uses the real hidden file input `#attach-file-input` and the client attachment flow.
- `remove_file D8`
- `remove_file`
  Opens the cell action menu and triggers the real `Remove File` action.
- `wait 1500`
  Sleeps on the page for the given milliseconds.
- `expect C2 formula equals "foo"`
- `expect C2 shownOutput contains "bar"`
- `expect active activeCellId equals "C2"`
  Reads current client state through `getClientCellDebugSnapshotAsync(...)` and DOM output.

### Expect fields

For `expect`, the most useful fields are:

- `formula`
- `cellState`
- `displayValue`
- `value`
- `computedValue`
- `shownOutput`
- `shownHtml`
- `outputText`
- `outputHtml`
- `raw`
- `activeCellId`

### Expect operators

- `equals`
- `not_equals`
- `contains`
- `matches`

### Output

The runner prints JSON with:

- `success`
- `steps`
- `finalCell`

Use `--output /tmp/test-result.json` to save the structured result to disk.

### Server recompute and dependency propagation

Main files:

- `imports/api/sheets/index.js`
- `imports/api/sheets/server/compute.js`
- `imports/engine/formula-engine.js`

Responsibilities:

- compute a workbook snapshot on the server
- rebuild or validate dependency graph state
- propagate changes through dependent cells
- apply async AI/file/virtual-formula results back into workbook runtime state
- publish workbook and server events

## Formula Engine

Main entry:

- `imports/engine/formula-engine.js`

Main submodules:

- `imports/engine/formula-engine/parser-methods.js`
  - parses formulas and formula-like sources
- `imports/engine/formula-engine/reference-methods.js`
  - resolves cell/range references
- `imports/engine/formula-engine/mention-methods.js`
  - resolves `@...` references, attachment text, named refs, region refs, sheet refs
- `imports/engine/formula-engine/recalc-methods.js`
  - recalc/update behavior and dependency recording
- `imports/engine/formula-engine/ai-methods.js`
  - AI prompt preparation and async result behavior
- `imports/engine/formula-engine/scheduler-methods.js`
  - scheduled formula behavior
- `imports/engine/formula-engine/virtual-formula-methods.js`
  - virtual formula runtime integration

Formula registry:

- `imports/engine/formulas/index.js`

Representative formulas currently implemented include:

- arithmetic/aggregation: `SUM`, `AVERAGE`, `COUNT`, `COUNTA`, `MIN`, `MAX`, `SUMIF`, `COUNTIF`
- lookup/text/date: `VLOOKUP`, `XLOOKUP`, `MATCH`, `INDEX_FORMULA`, `LEFT`, `RIGHT`, `LOWER`, `UPPER`, `TRIM`, `LEN`, `DATEDIF`, `ROUND`
- logic: `IF`, `IFERROR`, `AND`, `OR`
- human-in-the-loop: `CONFIRM`, `INTERACT`
- AI/file/search helpers: `FILE`, `PDF`, `DOCX`, `VECSEARCH`, `VECLOOKUPS`, `NEWFORMULA`

`CONFIRM` supports both direct approval and deferred channel execution patterns such as:

```text
=CONFIRM("Publish this post?", @B2, INSTAGRAM_POST(@B2, C2))
```

For Instagram publishing, workbook image attachments must be publishable as JPEG or video. PNG workbook images are converted to JPEG automatically before the publish request. Confirmed deferred actions are not retried automatically; changing the formula source or its effective inputs creates a fresh approval request.

## AI Runtime

AI behavior spans both client orchestration and server execution.

Settings expose capability-specific defaults for:

- `Text`
- `Vision`
- `Image`
- `Video`
- `Speak`

`Vision` is the provider/model used to describe image-based file cells. When an image is attached to a workbook cell, MetaCells can route that attachment through the configured visual model and store a concise text description for downstream formulas and prompts.

### Client-side AI orchestration

- `imports/ui/metacell/runtime/ai-service.js`
  - auto/manual AI mode
  - debounce
  - queue metadata
  - workbook-local caching
  - RPC calls to `ai.requestChat`

### Server-side AI execution

- `imports/api/ai/index.js`
  - provider resolution
  - durable queue
  - retries/timeouts
  - provider request formatting
  - queued workbook result application hooks

### AI-related entry points in workbook code

- `imports/engine/formula-engine/ai-methods.js`
- `imports/api/sheets/index.js`
- `imports/api/schedules/index.js`
- `server.js`

The system supports workbook-native async formulas, queued background execution, and server-side application of returned results.

## Channels

Channels are workbook-visible communication connectors with event history and polling/subscription support.

Main files:

- `imports/api/channels/connectors/`
  - connector definitions shown in settings/UI
- `imports/api/channels/server/index.js`
  - polling/subscription runtime
  - event ingestion
  - search over recent event history
- `imports/api/channels/events.js`
  - channel event persistence
- `imports/api/channels/events-server.js`
  - attachment route middleware
- `imports/api/channels/mentioning.js`
  - channel mention parsing and prompt helpers
- `imports/api/channels/runtime-state.js`
  - active channel payload map used by formulas and assistant flows

## Files And Artifacts

File and artifact handling is split on purpose:

- `imports/api/artifacts/index.js`
  - binary/text artifact persistence
  - attachment source helpers
  - artifact URL/path generation
- `imports/api/artifacts/server.js`
  - HTTP middleware for artifact delivery
- `imports/api/files/index.js`
  - local file extraction/conversion
  - converter integration
  - async attachment result hooks back into workbook runtime

This is the main path for workbook attachments, generated files, extracted text, and downloadable outputs.

## Virtual Formulas

Virtual formulas are installable/runtime-defined formula packages with execution and watcher support.

Main files:

- `imports/api/virtual-formulas/index.js`
  - package normalization
  - installation records
  - run records
  - watcher dispatch
  - runtime hooks
- `imports/engine/formula-engine/virtual-formula-methods.js`
  - engine integration point

Important collections/models include:

- `VirtualFormulaDefinitions`
- `VirtualFormulaInstallations`
- `VirtualFormulaRuns`
- `VirtualFormulaRunSteps`
- `VirtualFormulaWatchers`

When changing persistence or execution-state writes, read:

- [docs/sqlite-database-guidelines.md](docs/sqlite-database-guidelines.md)

## Jobs, Background Work, And Async Continuations

Main files:

- `imports/api/jobs/index.js`
  - durable queue and worker
- `imports/api/async-continuations/index.js`
  - callback/continuation registry for async operations
- `imports/api/ai/index.js`
  - AI queue hooks
- `imports/api/files/index.js`
  - file queue hooks

These layers are what let workbook formulas complete asynchronously without blocking the entire request path.

## AI And Debug Toolkit

When debugging workbook state, async AI behavior, sync races, or client/server diffs, use these entry points first.

### Local commands

- `npm run dev`
  - starts the app in local development mode with Postgres persistence
- `npm run sqlite`
  - starts the app in local development mode with SQLite persistence and no Docker dependency
- `npm run check`
  - runs repo-specific static guards for unsafe workbook/runtime patterns
- `npm run start:server`
  - runs checks, then starts the server
- `npm run start:client`
  - starts the Vite client only
- `npm run debug:workbook:client -- --sheet <sheetId> --cells E8,E11`
  - runs a headless Puppeteer capture against a workbook page and prints client/server/debug state as JSON
  - if Puppeteer is not installed yet: `npm install --save-dev puppeteer`

### Browser globals

On workbook pages, `SheetPage.jsx` exposes these globals in dev:

- `window.__debugApp`
  - current `SpreadsheetApp` runtime instance
- `window.__debugStorage`
  - current `SheetDocStorage` wrapper
- `window.__debugSyncController`
  - central workbook sync controller

Useful calls:

- `window.__debugSyncController.getState()`
  - returns current sync-machine state
- `window.__debugSyncController.getDebugLog()`
  - returns the recent transition/effect log for the sync machine
- `window.__debugSyncController.clearDebugLog()`
  - clears the in-memory sync transition log
- `await window.__debugApp.getClientCellDebugSnapshotAsync(["D1", "D7"])`
  - returns client-side cell/runtime state for selected cells
- `window.__debugApp.getWebSocketDebugSnapshot()`
  - returns current websocket state, subscriptions, reconnect flags, and last seen sequences

### Runtime debug flags

- `window.__METACELLS_DEBUG_RECOMPUTE__ = true`
  - enables recompute diagnostics logging in the browser console

When enabled, recompute paths record recent payloads and log `[recompute]` entries from `imports/ui/metacell/runtime/command-recompute-facade.js`.

### Server-side debug RPCs

Use these when the rendered client state is suspicious and you need the raw persisted/runtime view from the server:

- `rpc("sheets.debugCellState", sheetDocumentId, activeSheetId, ["D1", "D7"])`
  - returns raw server runtime cell records, effective cell state, and runtime snapshot details

This is the fastest way to compare:

- client storage/runtime view
- server runtime view
- current UI rendering

### Headless browser capture

`scripts/debug-workbook-client.mjs` opens a real workbook page in headless Chrome and captures:

- workbook/runtime summary
- sync-controller state and transition log
- websocket debug snapshot
- DOM state for requested cells
- client cell debug snapshot
- server `sheets.debugCellState(...)` snapshot for the same cells

Examples:

- `npm run debug:workbook:client -- --sheet <sheetId> --cells E8,E11`
- `npm run debug:workbook:client -- --sheet <sheetId> --tab <tabId> --cells H8 --output /tmp/h8-debug.json`
- `npm run debug:workbook:client -- --url http://127.0.0.1:3400/metacell/<sheetId> --cells E8,E11 --full-workbook`

### Built-in workbook debug UI

- the workbook debug console can be enabled from Settings
- `Cmd/Ctrl+C` on a selection still copies the combined `CLIENT / SERVER / DIFF` debug bundle for quick comparison

### Recommended debug workflow for sync issues

1. Reproduce the issue with DevTools open.
2. Inspect `window.__debugSyncController.getState()`.
3. Dump `window.__debugSyncController.getDebugLog()` and look for:
   - `REMOTE_SNAPSHOT_RECEIVED`
   - `RETRY_DEFERRED_SNAPSHOT`
   - `SAVE_SUCCEEDED`
   - `SAVE_CONFLICT`
   - `REMOTE_SNAPSHOT_APPLIED`
4. Compare client and server cell state:
   - `await window.__debugApp.getClientCellDebugSnapshotAsync([...])`
   - `rpc("sheets.debugCellState", ...)`
5. If recompute timing looks suspicious, enable `window.__METACELLS_DEBUG_RECOMPUTE__ = true` and reproduce again.

## Current Architectural Boundaries

The codebase already has a partial split between UI/runtime and engine, but the boundary is not fully clean yet.

What is already separated:

- `imports/engine/**` holds most workbook compute logic
- `imports/ui/metacell/runtime/**` holds DOM/grid/runtime behavior

What is still coupled:

- server modules still import `AIService` from `imports/ui/metacell/runtime/ai-service.js`
- UI runtime re-exports some engine modules instead of consuming a package boundary
- parts of engine mention handling still contain browser-aware behavior

If you are trying to split this into separate npm packages later, these are the main seams to clean up first.

## Canonical Files To Start From

If you need to trace behavior quickly, start here:

- `server.js`
- `imports/ui/app/pages/SheetPage.jsx`
- `imports/ui/metacell/runtime/index.js`
- `imports/ui/metacell/sheetDocStorage.js`
- `imports/ui/metacell/runtime/workbook-sync-controller.js`
- `imports/api/sheets/index.js`
- `imports/api/sheets/server/compute.js`
- `imports/engine/formula-engine.js`
- `imports/engine/workbook-storage-adapter.js`
- `imports/api/ai/index.js`
