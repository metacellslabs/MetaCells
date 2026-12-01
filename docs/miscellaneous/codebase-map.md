---
sidebar_position: 3
---

# App Codebase Map

This map covers the main contents of `apps/app` as of May 26, 2026.

## Runtime Entry Points

- `server.js` starts the Express HTTP server, API routes, auth routes, artifact and channel middleware, startup validation, websocket server, static frontend serving, and app role handling.
- `worker.js` starts the worker runtime for queued jobs.
- `client/main.jsx` mounts the React browser app.
- `index.html` and `vite.config.js` define the Vite frontend shell.
- `package.json` owns app, worker, docs, test, build, desktop, and migration scripts.

Vite browser code can use aliases from `vite.config.js` and `jsconfig.json`: `@/*` points to `imports/*`, with folder shortcuts `@api/*`, `@engine/*`, `@lib/*`, `@ui/*`, and `@root/*` for the app root. Keep direct Node entrypoints, tests, scripts, and server modules on relative imports unless the Node runtime is given an equivalent resolver.

## Top-Level Directories

- `client/`: Vite browser entry files, global CSS, page CSS, workbook CSS, theme tokens, and app shell styling.
- `imports/api/`: server/client API modules registered through the local RPC layer.
- `imports/engine/`: workbook formula engine, formula definitions, storage adapters, parser/recalc/reference logic, and vector/search helpers.
- `imports/ui/app/`: React app shell, route map, pages, reusable app components, settings views, workbook page container, and marketplace/media/action pages.
- `imports/ui/i18n/`: frontend UI text catalogs. `index.js` exposes `t(key, params, language)` and `en.js` currently owns the English strings plus function-valued strings for text that needs parameter injection.
- `imports/ui/metacell/runtime/`: workbook runtime modules for grid rendering, selection, editing, formula bar, attachments, compute, reports, keyboard behavior, sync, panels, and runtime state facades.
- `imports/lib/`: shared runtime helpers such as debug logging, attachment helpers, service defaults, and cross-layer utilities.
- `imports/startup/`: runtime-role handling and server startup validation for formulas, AI providers, and channel connectors.
- `lib/`: Node-side infrastructure for environment loading, database connection, document-store abstraction, RPC registration/invocation, operational logs, startup hooks, and transports.
- `server/`: websocket and server-local helpers.
- `services/search/`: local search service with Python API, Dockerfile, tests, and compose file.
- `scripts/`: development runners, checks, migrations, desktop packaging, release helpers, debug tools, and hygiene guards.
- `src-tauri/`: Tauri desktop app shell, Rust source, icons, generated mobile/desktop integration files, and desktop runtime wrapper assets.
- `tests/`: unit and integration tests for formulas, APIs, runtime modules, jobs, desktop update behavior, channels, and workbook behavior.
- `docs/`: app-local product, architecture, RFC, setup, operations, memory, postmortem, and Docusaurus source docs.
- `jobs/`: local workflow generation and Hub package publishing scripts plus generated package exports.
- `ops/`: deployment, fallback, SIP, rollout, Caddy, and Docker operational files.
- `public/`: static browser assets, provider logos, and standalone public pages such as `corporates.html`.
- `templates/`: media generation templates.
- `testing/`: profiles and local test input data.
- `tickets/`: local issue/ticket staging.

## API Modules

- `actions`: approval and interaction request persistence.
- `ai`: AI request enqueueing, provider execution, local image/video webhooks, and AI-related formula support.
- `artifacts`: binary/text artifact storage, materialization, URL middleware, and cell attachment integration.
- `assistant`: assistant-driven workbook creation and actions.
- `auth`: Google sign-in, JWT access/refresh handling, protected request middleware, and app users.
- `automations`: installed automation entry points and mobile-triggered runs.
- `billing`: usage events, provider pricing normalization, balances, Stripe top-up/webhook path, and ledger entries.
- `channels`: connector definitions, OAuth/session helpers, universal channel models, handlers, channel event persistence, extension formulas, and polling workers.
- `email`: server-side email event/template/sender foundations.
- `files`: upload, thumbnail, repair, and file-processing pipelines.
- `hub`: marketplace and package publishing client/server logic.
- `jobs`: backend selector, queue contract, job stores, local executor, worker hooks, and durable execution support.
- `oauth`: shared OAuth helpers.
- `provider-packages`: provider package registration and install metadata.
- `publish-security`: package moderation rules for secret exposure and unsafe content.
- `push`: mobile push route registration.
- `runtime-events`: workbook/runtime event persistence.
- `runtime-v2`: isolated `/api/v2` authoring, transactional graph,
  command/outbox transport, projections, rollout, governor, quota/cost,
  virtual/mobile runs, schedules, approvals, artifacts, channels, enterprise
  policies/audit/retention/restore, schema registry, package governance,
  connector installations, developer sandbox contracts, and workbook-scoped
  UI execution rollout.
- `schedules`: scheduled formula and automation execution.
- `search`: search API integration and indexing helpers.
- `settings`: app, provider, channel, and runtime setting models.
- `sheets`: workbook/sheet/cell persistence, events, calc graph, payload compaction, and public report helpers.
- `tickets`: local support/debug ticket APIs.
- `virtual-formulas`: reusable formula definitions, installations, runs, checkpoints, and package requirements.
- `workbook-cache`: cached workbook payload support.

## Frontend Pages And Components

The route table lives in `imports/ui/app/routes.jsx`. Page components live in `imports/ui/app/pages`, shared shell components in `imports/ui/app/components`, and workbook-specific React components in `imports/ui/app/components/workbook`.

Static React UI copy must be read through `imports/ui/i18n/index.js` instead of hardcoded in JSX, props, page shells, toolbar labels, dialogs, notifications, or accessibility attributes. Add new English strings to `imports/ui/i18n/en.js` with short semantic keys such as `action.close`, `nav.settings`, `billing.overviewSubtitle`, or `workflow.noMatches`; avoid generated component-path keys, numeric suffixes, and duplicate values. When copy needs injected values, define that catalog entry as a function and call `t(key, params)` from the component.

The low-level workbook behavior is intentionally split into smaller runtime modules under `imports/ui/metacell/runtime`. Prefer adding new workbook behavior through the relevant runtime facade/module instead of directly mutating DOM, cell records, selection state, or server patches.

`imports/ui/metacell/runtime/runtime-v2-client.js` is the workbook cutover
adapter. It maps authored cells to `/api/v2/authoring`, dispatches V2 compute,
and applies projection-only workbook patches. It must not read legacy runtime
values when a V2 projection is missing. In `v2-only`, it also synchronizes the
complete authored sheet before reading projections.

`imports/api/runtime-v2/rollout.js` owns `v2-only` authority and queue gating.
`imports/api/runtime-v2/compatibility.js` owns the guarded one-way authoring
migration and removes legacy runtime fields only after coverage verification.
`imports/api/sheets/index.js` must keep document reads/saves authoring-only and
reject legacy compute/repair for V2-only workbooks.

`imports/api/sheets/runtime-workbook-merge.js` owns the legacy runtime overlay
boundary. Dependency tokens are monotonic for an unchanged authored source:
an older `dependencyVersion`, or a conflicting non-empty signature at the same
version, must not overwrite the latest runtime cell. The serialized mutation
path in `imports/api/sheets/index.js` applies the same guard before persistence.
`imports/ui/metacell/runtime/ai-service.js` publishes accepted durable queue
metadata back to `imports/api/sheets/server/compute.js`, which stores the
accepted dependency token before persisting no-wait snapshots.

`FormulaEngine.buildAsyncCellQueueMeta` keeps direct prompt dependencies in the
durable job payload but builds the run token from the dependency collector's
full snapshot. `computeSheetSnapshot` passes explicit target scope into formula
evaluation so manual and force-refresh intent applies only to requested cells,
not recursively evaluated upstream AI formulas.

`imports/lib/formula-dependency-parser.js` owns explicit-mention tokenization
and replacement. Formula evaluation in
`imports/engine/formula-engine/mention-methods.js` must use exported parser
operations rather than importing or recreating parser-private regex state.

## Generated And Local-Only Data

Do not treat local runtime databases, `.data`, `.desktop-runtime`, `.desktop-cache`, `.desktop-tools`, `tmp`, generated media, or local `.env` files as documentation sources. They may contain private user data, transient state, or environment-specific paths.
