# Changelog

## 2026-12-01

- Fixed formula-autocomplete draft updates and preserved legacy results while stripping runtime mirrors from authoring documents.

- Fixed circular waiting in legacy AI completion, dependency-closure target precedence, explicit stuck-cell recovery, and compact IMAGE-result verification.
- Restored the JetStream acknowledgement limit to handler concurrency by default.
- Prepared the accumulated Runtime V2, AI persistence, Excel transfer, and grid changes for release in an isolated branch. Resolved baseline release checks and documented their causes in `docs/postmortems/2026-12-01-runtime-release-validation.md`.

## 2026-09-13

### Fixed

- Added a durable V2 AI invocation journal: replay recorded replies after runtime rollback or worker crashes, and block automatic resend of ambiguous provider requests. Non-retryable failures now reach the cell on the first attempt.
- Runtime V2 workbook calculations now continue dependent AI, formula, artifact, and generated-spill cells through durable server commands after the initiating browser tab closes.
- Preserved dependency edges while inputs are pending, added application-worker consumption and lease recovery, and prevented duplicate HTTP execution of an already claimed command.
- Reused committed AI outputs before provider-job redelivery, rejected stale callbacks, and kept results and downstream continuation atomic when persistence fails.

### Documentation

- Documented uncertain AI outcomes, safe job recovery and the requirement to replace older workers together.
- Documented the V2 continuation boundary, worker recovery, rollout scope, and isolated regression workflow.

### Verification

- Passed 113 Runtime V2 tests, including 19 invocation-recovery regressions and two `SIGKILL` scenarios with exactly one HTTP provider request; the production adapter also passed local HTTP rejection and lost-acknowledgement checks.
- Passed 94 Runtime V2 tests across continuation, client, API contracts, authority, access, and spill coverage, plus all 18 reference runtime formula regressions.
- Passed static checks, the frontend build, cell-state typecheck, and documentation build. A browser fixture completed the AI chain after its initiating tab closed, using one compute submission and two mock provider calls.
- Production rollout, live-provider behavior, and sustained load were not exercised.

## 2026-08-13

### Added

- Added `.xls` and `.xlsx` workbook import from the Create page. Imports create a separate editable MetaCells workbook with supported sheets, cells, formulas, cached results, formats, and basic presentation.
- Added whole-workbook `.xlsx` download from the workbook footer Export menu, using the current committed local snapshot.

### Security

- Added atomic server-side normalization and limits for imported workbook authoring; macros, external links, and untrusted runtime/provider metadata are not executed or persisted.

### Documentation

- Documented the Excel transfer boundary, large-workbook performance root cause, and the viewport-backed grid materialization contract.

### Performance

- Rebuilt workbook dependency indexes once per scan and stopped cloning an entire sheet cell map for every inserted cell; on the profiled workbook, reads fell from about 48 seconds to 3.5–3.9 seconds and no-op merge from 21.6 seconds to about 185 ms.
- Added row-and-column viewport rendering with lazy row materialization and destructive offscreen cleanup. The 500 × 26 sheet now keeps about 31–45 rows and 806–1,170 inputs mounted instead of 13,000 inputs.
- Fixed keyboard-navigation stalls at viewport boundaries by preserving the logical cell registry, updating mounted inputs incrementally, coalescing scroll reconciliation across key-repeat runs, and preventing browser focus from centering each target row. The profiled 500 × 26 sheet no longer pauses for 0.6–0.7 seconds while moving with arrow keys.
- Fixed blank neighboring cells during sustained vertical navigation with a lightweight visible-row preview, bounded navigation-time row reclamation, and post-burst active-row stabilization. A 60-step browser run kept 32 rows mounted during movement and measured 37 ms p50 / 60 ms p95 / 69 ms max control round trips.
- Fixed the active-cell selection frame lagging behind sustained arrow navigation by synchronizing active identity, the single DOM active marker, and overlay geometry in the navigation fast path. A 100-step browser run had no frame/cell mismatches and kept 34 rows mounted.
- Reduced horizontal key-repeat latency by skipping redundant full active-cell UI synchronization on navigation-generated focus events and reconciling the final cell once after the burst. The profiled rightward average improved from 26.8 ms to 15.9 ms, while leftward navigation averaged 18.1 ms.

### Verification

- Passed XLS/XLSX conversion and server-boundary tests, `npm run check`, `npm run build:frontend`, all 18 reference runtime-formula regressions, and a local browser import/edit/recalculate/export flow at desktop and 390 px widths.
- Passed focused dependency, snapshot, grid, viewport, and unmounted-formula tests; profiled the affected workbook through browser DOM counts, PostgreSQL statistics, structured server timings, and a V8 CPU sample.
- Passed 23 focused navigation/selection/viewport tests, static checks, the frontend build, and mixed browser navigation through `A1 → Z1 → A1 → A46 → A1` while keeping 31–48 rows mounted.
- Passed 12 focused navigation/viewport tests, static checks, the frontend build, and browser verification that visible row values remain present both during and after uninterrupted Arrow Down movement.
- Passed 13 focused navigation/viewport tests, the frontend build, and 100 sampled Arrow Down transitions with the active frame aligned on every step through `A102`.
- Passed 22 focused keyboard/navigation/viewport tests, the frontend build, horizontal browser runs through `A1 → Z1 → A1`, and a 60-step downward regression run with the frame and active cell aligned.

## 2026-07-29

### Fixed

- Authenticated Runtime V2 workbook requests now use the shared app auth transport, preventing HTTP 401 during rollout and projection loading while preserving access-token refresh and retry behavior.
- Prevented stale legacy workbook snapshots from reducing an AI cell's dependency version or replacing its current dependency signature during runtime merge and serialized persistence.
- Persisted accepted durable AI queue tokens before no-wait snapshots, so nested dependency jobs and their provider results use the same dependency identity.
- Aligned async AI run-token signatures with the full persisted dependency snapshot while keeping durable job payloads compact.
- Scoped explicit manual and force AI refreshes to requested cells so downstream refreshes no longer restart resolved upstream AI formulas.
- Preserved accepted and newer compatible dependency tokens when provider results are applied to source cells.
- Fixed mention-bearing AI and media formulas failing with `EXPLICIT_MENTION_PATTERN is not defined` by routing mention replacement through the shared dependency parser.

### Documentation

- Documented the Runtime V2 client auth-header regression, root cause, fix, and local verification.
- Documented the recurring legacy AI dependency-token rollback, the monotonic merge invariant, targeted workbook recovery, and the requirement to verify V2 compute progression before explicit cutover.
- Documented the async AI dependency-scope contract and the explicit-target refresh boundary.
- Documented the shared mention-expansion contract and live IMAGE recovery.

### Verification

- Passed the Runtime V2 client and app-auth client tests, dependency entrypoint checks, all 48 runtime-workbook merge tests including PostgreSQL persistence coverage, accepted-job/token regressions, all 18 reference runtime-formula regression tests, the docs build, and authenticated local nested-dependency workbook checks.

## 2026-07-25

### Changed

- Added exclusive `v2-only` workbook authority: development defaults to V2, legacy compute/repair is rejected, kill switches do not fall back, and workbook saves synchronize authoring directly into Runtime V2.
- Added guarded one-way cutover that imports and verifies all authoring before removing `runtimeWorkbook` and `runtimeUpdatedAt`; unsupported formulas now remain visible V2 failures instead of falling back.

### Fixed

- Made unchanged Runtime V2 authoring synchronization idempotent and prevented startup/document normalization from recreating an empty legacy runtime snapshot after V2-only cutover.

### Verification

- Passed focused client and PostgreSQL authority/migration tests, the frontend build, static checks, and local browser cell-state verification for raw, formula, AI value, AI list/spill, and image artifact cells.
- Replayed an interrupted downstream chain exclusively through V2 compute commands and confirmed all cells resolved after reopen, with no legacy snapshot fields or `sheets.computeGrid` calls.

## 2026-07-24

### Added

- Added the complete isolated Runtime V2 backend architecture under `/api/v2`, including transactional graph/projections, durable command delivery, AI/spill verified apply, artifacts, approvals, virtual/mobile runs, schedules, channels, rollout/governor controls, quotas, enterprise audit/retention/restore, schema registry, package governance, connector apps, and sandbox fixtures.
- Added tenant/workspace-scoped identities, private artifact dedupe, least-privilege service IAM, provider/channel/package policies, package capability-escalation review, operator approval gates for schedules and channel effects, connector secret-ref rotation, and effect-safe restore contracts.
- Added workbook UI cutover to Runtime V2 behind an explicit stored execution rollout, including V2 projection loading, authoring sync, compute dispatch, and immutable image artifact rendering.

### Fixed

- Kept portable virtual-formula AI payload construction usable without a connected database while preserving active dependency-job checks whenever the runtime database is connected.
- Registered Runtime V2 AI jobs in the dedicated worker, prevented dependency changes from reusing older AI operations, and versioned compute command identity across evaluator revisions.
- Added typed passthrough for direct-reference formulas such as `=@B1`.
- Moved Runtime V2 artifact provider execution outside the sheet transaction, preventing a nested advisory-lock deadlock while preserving verified artifact apply.
- Enforced stored Runtime V2 authority on workbook saves and rejected legacy `sheets.computeGrid` calls for cut-over workbooks.

### Documentation

- Documented the local workbook failure where mention expansion references an unavailable `EXPLICIT_MENTION_PATTERN`, leaving mention-bearing AI and media cells in error or pending state; no behavior change was applied.
- Documented the local AI-result apply failure where a pending cell's dependency token rolled back during snapshot persistence, causing a correct provider result to be rejected as `sheet_result_not_applied`; no behavior change was applied.
- Documented the first workbook UI cutover contract, rollback boundary, dependency-aware operation identity, and artifact execution boundary.

### Verification

- Passed `npm run check`, 70 focused Runtime V2/parser/spill tests, the 10,000 mixed-operation admission gate, and all 18 reference runtime-formula regression tests.
- Verified the local cutover workbook in the browser on port 3401: the direct reference, two AI translations, and image formula all resolved from Runtime V2 projections; the loaded frontend made no legacy compute calls.
- Passed targeted PostgreSQL Runtime V2 assertions for string-reference formulas, dependency-sensitive AI operation identity, and image artifact projection.

## 2026-06-29

### Fixed

- Fixed merged workbook reads dropping pending runtime state for formula/AI cells when `runtimeWorkbook` stored the runtime projection as an empty raw pending snapshot, preserving formula source while allowing pending status to remain visible to server/client reads.
- Fixed generated AI list/table spill rows being reused while their source cell was still pending or stale, and clear old spill rows while the source waits or computes so downstream cells wait for fresh output instead of consuming old values.
- Fixed repeated AI chat provider calls for the same failed cell parameters by reusing a recent failed dedupe entry during a short cooldown instead of immediately enqueueing another identical job on every compute tick.
- Fixed legacy runtime snapshots that could replace durable AI formula sources with empty raw cells, and stopped treating canceled retry jobs as reusable work so cells can enqueue a replacement retry and settle visibly.
- Fixed production AI runtime churn where skipped/canceled jobs could be cached as empty responses, pending placeholders could block new AI jobs, runtime snapshots lost auto `aiMode`, and same-cell prompt-hash drift could enqueue duplicate provider calls for the same source version.
- Fixed legacy completed AI jobs with missing prompt context being reused as valid results when they only contained scalar artifacts such as `1000` or timestamp-like values, so descriptive AI cells recompute instead of showing stale scalar answers.
- Fixed empty cells set to AI value mode with `Cmd/Ctrl+2` reverting to plain text after commit/save by preserving metadata-only AI cells.

### Documentation

- Expanded the Runtime V2 blueprint with a queue-first internal service architecture, service-owned command/event queues, durable retry/delay semantics, and explicit rules against using timers or read endpoints for core runtime progress.
- Hardened the Runtime V2 blueprint through five architecture review cycles, adding a minimal enterprise service topology, security/isolation model, production operability model, use-case mapping to one runtime primitive, forbidden patterns, acceptance gates, and a Runtime V2 definition of done.
- Added a Runtime V2 use case validation catalog covering formulas, channel formulas/connectors, AI providers, attachments/artifacts, workbook UI actions, mobile/operator actions, virtual formula/package flows, jobs/queues, and golden workflows for architecture applicability checks.
- Expanded the Runtime V2 use case validation catalog with postmortem-derived high-risk regression cases for AI job apply/dedupe, pending runtime merge, spill freshness, mobile polling, virtual formula portability, manual media artifacts, scheduled/HITL actions, UI projection, channels, and operations retention.
- Added a Runtime V2 blueprint coverage audit against the validation catalog, identifying hardening requirements for provider capability errors, authoring/UI projection contracts, voice call state, portable multi-output packages, and retention/DLQ cleanup.
- Added a Runtime V2 data model normalization review that assigns canonical ownership for source, runtime state, dependencies, operations, jobs, commands, artifacts, cache, events, and read models while marking artifact refs and command rows as rebuildable/transport-only indexes instead of extra sources of truth.
- Added Runtime V2 10k concurrent work stress gates covering status/projection fanout, provider throttling, mutation contention, spill fanout, artifact pressure, retry/DLQ amplification, per-owner limits, retry budgets, circuit breakers, projection coalescing, and polling-is-read-only guarantees.
- Added an AWS-level CTO readiness review to the Runtime V2 blueprint covering blast-radius modeling, quota/cost guardrails, RPO/RTO restore proof, service IAM, schema/event evolution, game days, kill switches, hot-partition detection, and cost attribution gates.
- Added a Notion-level product architecture review to the Runtime V2 blueprint covering workspace-native permissions, collaborative editing safety, package trust, user-facing history/lineage, graceful runtime states, share-link revocation, and recovery commands.
- Added a GitHub-level developer platform review to the Runtime V2 blueprint covering schema registries, versioned APIs, package lifecycle controls, reviewable automation changes, Actions-like run logs, connector app trust, enterprise audit/policies, and sandbox contract fixtures.
- Added a staged Runtime Core first delivery plan from a 10-user MVP through durable queues, product beta, 10k-operation scale runtime, and enterprise platform, including component/service and queue-family split tables by stage.
- Added Runtime V2 service API surface definitions for each core service, separating public `api-control` endpoints, internal command/event handlers, operator/admin endpoints, and stage availability.
- Added a Runtime V2 WebSocket/SSE/mobile push contract that limits realtime delivery to authorized projection events, defines event envelopes, subscription scopes, gap recovery, slow-client backpressure, and forbids runtime progress from delivery channels.
- Consolidated remaining Runtime V2 architecture notes into the blueprint, including database transaction/state-machine rules, AWS managed-service mapping, MicroMQ/RabbitMQ applicability, and detailed durable `RUN_AT`/`RUN_ON` schedule records and occurrence execution.
- Added Runtime V2 mention error protection rules requiring one shared frontend/backend parser output, canonical mention tokens, structured validation for unknown/ambiguous formula mentions, shared paste/fill shifting, and package export coverage for prompt-mentioned dependencies.
- Restructured the Runtime V2 blueprint into a short architecture entry point plus focused reference documents for data model/storage, services/API surface, queues/operability, execution contracts, readiness gates, and delivery roadmap.
- Reframed the Runtime V2 core blueprint as a clean-slate target architecture around an authoritative graph, operation ledger, jobs-as-transport, artifacts/cache/read models, mobile/virtual/scheduled owners, and rollout phases.
- Expanded the Runtime V2 purpose/goals section to explain the platform mission, product goals, engineering goals, solved architecture problems, and non-goals across workbook/package/schedule/channel/mobile work.
- Added a direct "What This Architecture Is For" summary to the Runtime V2 core blueprint, covering source-of-truth ownership, service-owned state transitions, async queue handling, shared execution model, failure prevention, and MVP-to-enterprise continuity.
- Added a Runtime V2 backend replacement goal stating that a backend built from the blueprint must connect to the web frontend and mobile app through explicit authoring, command, projection, realtime, error, auth, and artifact contracts.
- Added a parallel Runtime V2 API bootstrap under `/api/v2` with health, capabilities, and contracts discovery endpoints so the new backend can be introduced without removing the existing backend.
- Documented the `/api/v2` switching model for feature-by-feature web/mobile rollout, rollback to existing backend paths, and the rule that old and v2 state must not be mixed for the same runtime owner without an explicit adapter.
- Started the Runtime V2 Stage 0 backend slice under `/api/v2` with V2-only authoring cell writes, local compute commands for raw values and safe numeric formulas, read-model projections, owner timelines, runtime events, and tests for the contract/router layer.
- Added Runtime V2 Stage 0 batch workbook-grid contracts for batch authoring writes, batch compute by explicit cell ids or ranges, and batch projection reads while keeping all state isolated in `runtime_v2_*` collections.
- Added Runtime V2 Stage 0 dependency planning for batch compute so `/api/v2` expands same-sheet authored dependencies, executes cells in topological order, and rejects dependency cycles before execution.
- Added Runtime V2 Stage 0 stale propagation so source edits mark downstream V2 nodes `waiting`, clear stale output refs from projections, and record `runtime_v2.node_waiting_dependency` events.
- Added Runtime V2 Stage 0 command/outbox rows so compute endpoints create durable `runtime_v2_commands` with idempotency keys before inline processing, preparing the same API contract for later worker/broker execution.
- Added Runtime V2 Stage 0 worker command APIs for reading commands, claiming the next due command with a lease, processing the next command, and idempotently processing a specific command while preserving stored results for repeat calls.
- Added Runtime V2 Stage 0 command lifecycle controls for retry, cancel, and dead-letter recovery, including terminal `canceled`/`dead_lettered` states and durable `notBeforeAt` retry timing.
- Added a Runtime V2 Stage 0 realtime event feed under `/api/v2/realtime/.../events` that returns owner-scoped projection event envelopes with cursors and snapshot-refetch recovery without allowing delivery reads to advance runtime state.
- Added monotonic Runtime V2 projection sequencing so workbook-cell projections expose numeric per-owner `projectionVersion`/`projectionSequence`, while `projectionFingerprint` remains the content hash for dedupe and diagnostics.
- Added a Runtime V2 projection sequence allocator collection so owner replay versions are allocated through `runtime_v2_projection_sequences` instead of being inferred from stale read-model state.
- Added Runtime V2 Stage 0 command/event schema versioning with persisted `schemaVersion: 1`, contract discovery, and poison-message handling that dead-letters unsupported command schemas before execution.
- Documented the workbook runtime execution map across source edits, dependency signatures, compute targets, AI job dedupe, async result application, runtime mutation, websocket patches, caches, and repeated-call debugging.
- Documented the production B1 observation showing pending runtime merge loss, repeated downstream pending writes, and the extra B3 timeout/retry.
- Documented the AI list/table spill source-freshness fix for workbook `4621ac924e8e7675733e3b22`.
- Documented the production AI queue/cache root causes and final bounded recompute verification for workbook `4621ac924e8e7675733e3b22`.
- Documented the production AI supersede spill-propagation investigation for workbook `4621ac924e8e7675733e3b22`, including the stale `B18/B19` error chain and `B27/B28` empty-input pending pattern.

## 2026-06-28

### Documentation

- Added virtual-formula roadmap notes for optional paid outputs, public result galleries, and type-compatible follow-on formula chips.

## 2026-06-25

### Added

- Added a standalone `corporates.html` public landing page describing MetaCells for enterprise AI adoption.

### Fixed

- Fixed production mobile `ASSETS_TEST` runs failing with `asPlainObject is not defined` during portable virtual-formula evaluation.
- Fixed completed self-contained mobile runs showing `Generating attachment...` when image or website producer jobs had already completed under the run-scoped `virtual-formula-run:<runId>` identity.
- Fixed generated WEBSITE HTML retaining unresolved `WEBSITE_ASSET/<file>` image links when no matching website artifact context exists.

### Verification

- `node --check imports/api/sheets/index.js`
- `node --check server.js`
- `node --check imports/api/ai/index.js`
- `node --check imports/ui/metacell/runtime/ai-service.js`
- `node --test tests/reference-runtime-formula-benchmarks.test.mjs`
- `node --test tests/website-formula.test.mjs`
- `npm run check`
- Production fresh `ASSETS_TEST` run completed and mobile run status returned completed outputs.

## 2026-04-20

### Changed

- Workbook-owned AI and channel runtime resolution now uses user-scoped settings documents (`user:{userId}`) instead of falling back to the shared `app_settings/default` document for workbook execution paths.
- Workbook AI formulas, assistant provider resolution, and channel-backed formula invocations now resolve settings from the workbook owner's `ownerUserId`, which prevents one user's workbook from using another user's configured AI provider or outbound channel.
- Channel runtime polling, subscription reconciliation, and channel event payload loading now enumerate settings across user-scoped documents instead of assuming a single global channel list.
- Hub publishing/import, automation trigger channel selection, and generic OAuth channel state/token persistence were updated to operate against the current user's settings document or the concrete `channel.id` document that owns the channel.
- A shared configured-channel helper layer was added under `imports/api/channels/configured-channels.js` so new connector implementations can resolve channels by workbook owner context or exact channel id without reintroducing `default`-document assumptions.
- The Home page now exposes a visible `Settings` entry next to `Approvals` and `Marketplace`.

### Documentation

- Updated channel development guidance to document the new channel/settings ownership rules and the shared configured-channel helper APIs that future connectors should use.
- Updated architecture notes to document that settings and configured channels are now isolated per user and that workbook execution resolves settings from workbook ownership rather than from a single global settings record.

### Verification

- `node --check imports/api/settings/index.js`
- `node --check imports/api/assistant/index.js`
- `node --check imports/api/sheets/index.js`
- `node --check imports/api/hub/index.js`
- `node --check imports/api/channels/configured-channels.js`
- `node --check imports/api/channels/server/oauth-connect-helpers.js`
- `node --check imports/api/channels/server/oauth-channel-state.js`
- `node --check imports/api/channels/server/oauth-bearer-store.js`
- `node --check imports/api/channels/server/handlers/googledrive.js`
- `node --check imports/api/channels/server/handlers/imap.js`
- `node --check imports/api/channels/extensions/cards/server.js`
- `node --check imports/api/channels/extensions/wise-cards/server.js`
- `node --check imports/api/channels/extensions/revolut-cards/server.js`
- `npm run build`

## 2026-04-14

### Changed

- Settings now include a dedicated `Vision` capability default for image understanding, separate from the general text provider default.
- Image-based file cells now use the configured `Vision` provider/model when generating attachment descriptions, so file-cell image recognition can be tuned independently from text chat.

### Documentation

- Updated the README AI runtime section to document the new `Vision` capability and how image file-cell descriptions are resolved.

## 2026-04-13

### Changed

- `CONFIRM` now supports deferred channel actions in the form `=CONFIRM(message, media, channel_action)`, so channel formulas such as `INSTAGRAM_POST(...)` are preserved as raw action descriptors and executed only after approval.
- Confirm request payload fingerprinting now includes deferred action descriptors, so approval requests reset correctly when the deferred channel formula changes.
- Confirmed requests with deferred channel actions now materialize and persist the final channel result in the action request instead of returning only a boolean.
- Channel attachment resolution now uses shared workbook/runtime-aware helpers, which fixes channel formulas that depend on attachments generated into `runtimeWorkbook`.

### Documentation

- Added markdown documentation for deferred `CONFIRM(...)` channel actions and updated the human action runtime plan to reflect the current argument contract.

## 2026-04-05

### Changed

- Guard/check output now reports richer violation context, including the failing check command and `file:line [function: ...]` details for line-based violations.
- Guard scripts were aligned so file-level violations also resolve to a relevant line/function where possible instead of printing only a bare file path.
- AI queue, dependency-version, and attachment guard allowlists were updated to reflect legitimate runtime boundaries introduced in current workbook/virtual-formula flows.
- Workbook codec normalization now keeps `displayValue` synchronized when building and persisting runtime cell records that carry `value` and `state`.
- Test hub publish fixtures no longer use inline credential-like token literals, so repository sensitive-data checks pass cleanly.

### Improved

- `npm run check` now passes end-to-end for the current guard suite.
- Guard failure output is more actionable when tracking policy regressions in sheet/runtime codepaths.
- Local startup is easier to reason about because `start:server` already starts the jobs worker in web mode; a separate `start:worker` is mainly useful for process isolation and scaling.

### Verification

- `npm run check`

## 2026-03-14

### Added

- Tauri desktop packaging flow with local desktop preparation and per-OS distribution scripts.
- Self-contained desktop runtime support for bundling the backend and local services into the packaged desktop app.
- Cell scheduling system:
  - backend schedule persistence and execution
  - schedule detection jobs
  - schedule dialog in the cell context menu
  - schedule indicators in the grid
- Workbook-aware AI assistant:
  - topbar entry point
  - floating chat panel
  - provider selection
  - persisted conversation history in default database
  - workbook/tool-aware server orchestration
- Assistant file uploads with extracted-content context and tools to place uploaded files into workbook cells.
- Assistant mutation tools for:
  - cell content
  - formatting and presentation
  - schedules
  - reports
  - tabs
  - batch workbook patching
- Automatic assistant tool exposure for configured channel send/search capabilities.
- AI fallback path for unsupported formulas that now evaluates unknown function-style formulas using workbook context instead of failing immediately.
- Dedicated automation/tracker toolbar panel for navigating to cells that use schedules or channel-linked formulas/commands.
- New channel connectors:
  - Gmail
  - LinkedIn
  - Reddit
  - WhatsApp Web (Baileys)
  - GitHub
  - Facebook
  - Instagram
  - Hacker News
  - Shell
  - Google Drive
- Gmail OAuth credential support.
- Unified channel handler abstraction and registry under:
  - `imports/api/channels/server/handler-definition.js`
  - `imports/api/channels/server/handlers/index.js`
- Unified channel event/message model with normalized attachments and native/view links.
- Standardized channel search contract and assistant search tools.
- Channel/event standard documentation:
  - `docs/channel-handler-standard.md`
  - `docs/channel-event-standard.md`

### Changed

- Desktop packaging and runtime startup flow now supports real backend embedding in the Tauri shell.
- Schedule execution now runs safely in the main server path, with stronger dedupe, stale-job guards, queued-job cleanup, and schedule/workbook lifecycle cleanup.
- Editing, deleting, sorting, and row/column structure mutations now preserve or clear schedule metadata correctly.
- Channel feed formulas can now use AI-based per-event filtering/classification and persist decision metadata and extracted attributes.
- Channel feed prompts now describe expected returned fields/columns based on the inferred filter intent.
- Assistant system instructions were expanded to cover:
  - shortcut AI syntax (`'`, `>`, `#`)
  - mentions and examples
  - channels and receive/send behavior
  - file-cell context
  - workbook capabilities and tool usage
- Assistant UI/UX was refined across:
  - header layout
  - compact provider dropdown
  - attachment chips
  - message bubbles
  - inline composer hints
  - thinking indicator
  - auto-scroll
  - draft preservation between reloads
- Assistant now injects hydrated file-cell context and stronger channel context into chat turns.
- Channel connectors now publish standardized capability metadata in their descriptions and assistant manifest output.
- Receive-capable channels can use live subscription-style event handling where available, with polling preserved as fallback.
- `/sh ...` now writes command output back into the source cell, and `>/sh ...` spills line output into generated cells below.
- Global `Delete` / `Backspace` handling was hardened so selected cells clear reliably even when focus is not inside the active cell input.
- Rspack configuration now aliases `simple-yenc` to its ESM entry to avoid the server build failure caused by `@wasm-audio-decoders/common`.

### Verification

- `node --check imports/engine/formula-engine/fallback-methods.js`
- `node --check imports/engine/formula-engine.js`
- `node --check imports/api/ai/index.js`
- `node --check imports/ui/metacell/runtime/assistant-runtime.js`
- `node --check imports/ui/metacell/runtime/formula-tracker-runtime.js`
- `node --check imports/ui/metacell/runtime/index.js`
- `node --check imports/ui/metacell/runtime/keyboard-runtime.js`
- `node --check rspack.config.js`

## 2026-03-10

### Added

- Canonical pure execution engine layer under:
  - `imports/engine/constants.js`
  - `imports/engine/storage-service.js`
  - `imports/engine/workbook-storage-adapter.js`
  - `imports/engine/formula-engine.js`
  - `imports/engine/formula-engine/*`
  - `imports/engine/formulas/*`
- Separate durable job collections:
  - `jobs`
  - `job_logs`
  - `dead_letter_jobs`
- Dedicated `artifacts` collection for binary and text payloads.
- Artifact serving route:
  - `/artifacts/:artifactId`
- Persisted workbook dependency graph storage under `workbook.dependencyGraph.byCell`.
- Dependency edges for:
  - referenced cells
  - named refs
  - channel labels
  - attachment-backed cells
- Reverse-graph based targeted recompute for changed cells and downstream dependents.
- Regression tests for dependency graph persistence and affected-cell traversal.
- Incremental invalidation that marks downstream formulas stale on dependency changes.
- Regression test for downstream stale-state propagation.
- Explicit server runtime roles:
  - `web`
  - `worker`
- Dedicated startup scripts for web and worker processes.
- Persisted per-cell version metadata:
  - `sourceVersion`
  - `computedVersion`
  - `dependencyVersion`
  - `dependencySignature`
- Persisted reverse dependency indexes:
  - `dependentsByCell`
  - `dependentsByNamedRef`
  - `dependentsByChannel`
  - `dependentsByAttachment`
- Explicit dependency graph repair methods:
  - `sheets.rebuildDependencyGraph`
  - `sheets.rebuildAllDependencyGraphs`
- Dedicated runtime modules:
  - `history-runtime.js`
  - `report-runtime.js`
  - `selection-runtime.js`
  - `attachment-runtime.js`
  - `compute-runtime.js`
  - `keyboard-runtime.js`
  - `drag-clipboard-runtime.js`
  - `tab-mention-runtime.js`
  - `fullscreen-runtime.js`
  - `grid-dom-runtime.js`
  - `mention-runtime.js`
  - `browser-runtime.js`
  - `structure-runtime.js`
  - `editor-controls-runtime.js`
  - `sheet-shell-runtime.js`
- Durable job worker states:
  - `queued`
  - `leased`
  - `running`
  - `retrying`
  - `completed`
  - `failed`
  - `cancelled`
- Job lease and heartbeat fields:
  - `leasedAt`
  - `heartbeatAt`
  - `lockToken`
  - `lockUntil`
- Dead-letter snapshots for permanently failed jobs.
- Job-log history entries for queue, claim, running, heartbeat, retry, completion, and failure transitions.
- End-to-end cell update profiling with a shared `traceId` across client commit, client compute RPC, server compute stages, and client render.

### Changed

- Server compute, server AI orchestration, workbook migration helpers, and tests now import shared execution primitives from `imports/engine` instead of `imports/ui/metacell/runtime`.
- Runtime-side execution entry files now act as compatibility re-exports for the canonical engine layer where needed.
- Runtime-side formula registry, formula modules, and formula-engine method modules now re-export `imports/engine` instead of carrying duplicate execution implementations.
- Workbook file attachments now persist artifact references instead of inline blob/text payloads.
- Channel-event attachments now persist binary/content artifact ids instead of embedded `data:` URLs and extracted text.
- Server compute now hydrates attachment text from artifact refs only during evaluation and strips inline attachment content before workbook persistence and compute responses.
- Channel-event attachment delivery now serves binary artifact content via attachment routes, with legacy embedded-URL fallback for older events.
- Durable jobs now use lease ownership and periodic heartbeats instead of a bare running flag.
- Worker startup now recovers interrupted leased/running jobs and periodically requeues expired leases.
- AI and file extraction handlers now declare payload schema, idempotency strategy, timeout, lease timeout, and heartbeat policy.
- Job settings now persist timeout, lease timeout, and heartbeat interval per job type.
- Server compute now collects dependencies during actual formula evaluation instead of relying only on runtime-derived scans.
- Channel-triggered recompute now passes explicit channel dependency signals into server compute.
- Named-cell mapping changes now emit per-name dependency signals instead of only broad invalidation.
- Workbook saves now clear outdated per-cell dependency edges when a source changes.
- Server compute now invalidates only the affected dependency subgraph before recompute.
- Async AI completion invalidation now uses source-cell dependency signals to avoid broad recompute.
- Durable jobs now start only in the worker runtime.
- Channel polling now starts only in the worker runtime.
- The default app startup now runs in `web` mode.
- Server compute can now reuse already-resolved cells when the stored dependency signature still matches current upstream state.
- Workbook dependency graph updates now rebuild and persist reverse dependent indexes when cell dependencies change.
- Server compute now reads persisted reverse dependent indexes directly and only rebuilds them for older workbook documents.
- Workbook dependency graphs now carry authority metadata in `dependencyGraph.meta`.
- Source changes now mark the graph non-authoritative until it is explicitly rebuilt.
- Server compute now relies on persisted dependency indexes and explicit graph repair instead of live fallback scans of workbook formulas during evaluation.
- Spreadsheet runtime history orchestration and report-mode orchestration have been extracted out of the monolithic controller into focused runtime modules.
- Spreadsheet runtime selection/navigation, attachment UI, compute/render orchestration, and keyboard/context orchestration have been extracted behind dedicated runtime modules, leaving `index.js` as the coordinator.
- Spreadsheet runtime fill/clipboard flows, tab-and-mention navigation, fullscreen/report publishing helpers, and grid DOM coordination have also been extracted behind dedicated runtime modules, further shrinking the controller surface in `index.js`.
- Spreadsheet runtime mention autocomplete/editor-proxy handling and browser-global report/fullscreen helpers have also been extracted behind dedicated runtime modules.
- Spreadsheet runtime sort orchestration, row/column structure mutations, formula-bar controls, named-cell controls, AI/display mode controls, and report-shell setup have also been extracted behind dedicated runtime modules.
- Spreadsheet runtime tab-shell rendering, tab drag/reorder handling, and sheet switching have also been extracted behind a dedicated runtime module.
- Spreadsheet runtime report mention replacement, report tab/preamble decoration, linked report controls, and leftover uncomputed-monitor helpers have also been extracted behind dedicated runtime modules.
- Plain value edits now use a split recompute path:
  - pure sync downstream formulas are recomputed locally and rendered immediately
  - async or non-local-safe descendants still continue through server compute in the background
- Local dependent discovery for the sync fast path now falls back to live formula scans when client-side dependency graph indexes are stale or incomplete.

### Verification

- `node --check` passed for:
  - [imports/engine/formula-engine.js](/Users/zentelechia/playground/thinker/imports/engine/formula-engine.js)
  - [imports/engine/storage-service.js](/Users/zentelechia/playground/thinker/imports/engine/storage-service.js)
  - [imports/engine/workbook-storage-adapter.js](/Users/zentelechia/playground/thinker/imports/engine/workbook-storage-adapter.js)
  - [imports/engine/formula-engine/ai-methods.js](/Users/zentelechia/playground/thinker/imports/engine/formula-engine/ai-methods.js)
  - [imports/api/sheets/server/compute.js](/Users/zentelechia/playground/thinker/imports/api/sheets/server/compute.js)
  - [imports/api/sheets/index.js](/Users/zentelechia/playground/thinker/imports/api/sheets/index.js)
  - [imports/api/jobs/index.js](/Users/zentelechia/playground/thinker/imports/api/jobs/index.js)
  - [imports/api/settings/index.js](/Users/zentelechia/playground/thinker/imports/api/settings/index.js)
  - [imports/api/ai/index.js](/Users/zentelechia/playground/thinker/imports/api/ai/index.js)
  - [imports/api/files/index.js](/Users/zentelechia/playground/thinker/imports/api/files/index.js)
  - [imports/api/sheets/workbook-codec.js](/Users/zentelechia/playground/thinker/imports/api/sheets/workbook-codec.js)
  - [imports/ui/metacell/runtime/formula-engine.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/formula-engine.js)
  - [imports/ui/metacell/runtime/formula-engine/ai-methods.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/formula-engine/ai-methods.js)
  - [imports/ui/metacell/runtime/formula-engine/mention-methods.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/formula-engine/mention-methods.js)
  - [imports/ui/metacell/runtime/workbook-storage-adapter.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/workbook-storage-adapter.js)
  - [imports/ui/metacell/runtime/index.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/index.js)
  - [imports/ui/metacell/runtime/drag-clipboard-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/drag-clipboard-runtime.js)
  - [imports/ui/metacell/runtime/tab-mention-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/tab-mention-runtime.js)
  - [imports/ui/metacell/runtime/fullscreen-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/fullscreen-runtime.js)
  - [imports/ui/metacell/runtime/grid-dom-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/grid-dom-runtime.js)
  - [imports/ui/metacell/runtime/mention-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/mention-runtime.js)
  - [imports/ui/metacell/runtime/browser-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/browser-runtime.js)
  - [imports/ui/metacell/runtime/structure-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/structure-runtime.js)
  - [imports/ui/metacell/runtime/editor-controls-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/editor-controls-runtime.js)
  - [imports/ui/metacell/runtime/sheet-shell-runtime.js](/Users/zentelechia/playground/thinker/imports/ui/metacell/runtime/sheet-shell-runtime.js)
- `test run on port 3188`
  - passed: `24 passing`
- `test run on port 3189`
  - passed: `24 passing`
- `test run on port 3191`
  - passed: `24 passing`
- `test run on port 3192`
  - passed: `24 passing`
- `test run on port 3193`
  - passed: `24 passing`
- `test run on port 3197`
  - passed: `24 passing`
- `test run on port 3198`
  - passed: `24 passing`

### 2026-12-01 production rollout follow-up

- Allow workbook owners to discover Runtime V2 rollout mode before execution is
  allowlisted, so production shadow workbooks remain accessible in the UI.
- Keep execution allowlists and workbook ownership checks intact; add production
  HTTP access regression coverage and architecture-aware image deployment checks.
