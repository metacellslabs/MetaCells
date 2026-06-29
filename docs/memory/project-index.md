# MetaCells Project Memory Index

Use this index as the starting point for durable project knowledge. Keep entries short and point to canonical documents.

## Core Architecture

- General architecture overview: `docs/architecture.md`
- Runtime event bus: `docs/runtime-event-bus.md`
- Runtime conversation contract: `docs/runtime-conversation-contract.md`
- Workbook runtime patch contract: `docs/workbook-runtime-patch-contract.md`
- Jobs backends and desktop runtime: `docs/jobs-backends-desktop-runtime.md`
- Cell status registry: `docs/architecture/2026-05-29-cell-status-registry.md`
  - Runtime logic should compare `CELL_STATUSES.*` codes, not ad hoc status strings.
  - Generated artifact lifecycle should use `ARTIFACT_STATUSES`/`artifactStatus`; `statusText` is display copy, not a predicate.
  - UI/status labels should come from `RUNTIME_STATUS_TEXT`, not be treated as cell values.
  - App-owned domain statuses should use the matching registry for actions, virtual formulas, schedules, AI provider jobs, attachment previews, cell-run UI, workbook sync, confirmation links, editor operation results, and surface/server-push UI state.
- Artifact generation UI lifecycle: `docs/architecture/2026-05-29-artifact-generation-ui-lifecycle.md`
  - Future artifact-generating formulas and runtime flows must separate pre-run intent from materialized files.
  - Manual not-started state shows artifact intent icon + `Run`, without paperclip, predicted file name, preview, or open/download behavior.
  - Dependency chains with upstream manual not-started artifact generation show `Run All` and include upstream targets.
  - Editor, inspector, fullscreen, formula bar, report file controls, and floating cell actions must project runtime artifacts into labels without feeding serialized `__ATTACHMENT__:` payloads back into editable source; open/download affordances require materialized attachments.
  - Generated list/table spills must stop before protected user-authored cells and expose structured blocked-cell metadata when blocked.
  - Running state shows progress and no `Run`; materialized state is the first state that can show file-like attachment affordances.
- Cell UI state machine: `docs/architecture/2026-05-30-cell-ui-state-machine.md`
  - `resolveCellUiProjection(...)` and `resolveCellRuntimeState(...)` are the UI boundary for source, execution, and artifact states.
  - UI affordances should use projected flags like `canRun`, `canRunAll`, `canEditSource`, `canOpenArtifact`, and `canShowFileActions`.
  - Components should not infer source/edit/file behavior from serialized attachment payloads, status display text, or file-like fields alone.
- Spreadsheet date arithmetic: `docs/architecture/2026-05-29-spreadsheet-date-arithmetic.md`
  - Date-formatted cell references carry typed date semantics for simple `+N`, `N+date`, `date-N`, and `date-date` formulas.
  - Plain text cells that look like dates remain text; ISO dates are canonical, and slash dates in date-formatted cells are day-first until workbook locale settings exist.

## Debugging And Incidents

- Postmortems live in `docs/postmortems/`.
- New error investigations should search postmortems before editing.
- New application-error sessions should add a postmortem at closeout.
- AI supersede spill propagation: `docs/postmortems/2026-06-29-ai-supersede-spill-propagation.md`
  - If a list/table AI source cell persists `#AI_ERROR: Superseded by newer AI job...`, generated spill cells can carry that message as resolved raw input and poison downstream prompts. Treat this as stale runtime/spill state: recompute or clear the source and generated range, preserve the AI job dedupe invariant, and do not treat `skip_superseded` or `waiting_dependencies` as provider results.
- Empty AI mode cell revert: `docs/postmortems/2026-06-29-empty-ai-mode-cell-reverts.md`
  - Empty source cells with `meta.ai.resultMode` are meaningful workbook cells. `WorkbookStorageAdapter.setCellSource(...)` must not prune them as default empty cells; otherwise `Cmd/Ctrl+2` appears to set AI value mode and then reverts after commit/save/render.
- Formula bar blur draft loss: `docs/postmortems/2026-05-30-formula-bar-blur-dropped-draft.md`
  - Formula bar blur must commit the current draft unless Escape/cross-editor focus explicitly suppresses commit.
- Mobile virtual formula AI wait: `docs/postmortems/2026-06-19-mobile-virtual-formula-ai-wait.md`
  - Mobile runs waiting on `ai.request_chat` need a matching AI job. Orphaned waits may be marked failed during initial mobile execution so prompt fallback can run, but mobile status polling must only project a failed response without writing lifecycle state.
  - Production deploys from `/opt/MetaCells-release` must pin `COMPOSE_PROJECT_NAME=metacells`; otherwise Compose can start duplicate `metacells-release-*` containers that do not serve the live app.
- Mobile status reconcile load: `docs/postmortems/2026-06-19-mobile-status-reconcile-load.md`
  - Mobile `GET run status` must not call virtual-formula `reconcileRun`, terminal repair, `startRun`, scan advance-job history, persist lifecycle changes, or clean up/delete legacy invocation sheets. It may project terminal responses from durable step/output rows without writing run lifecycle state, and should use short single-flight status caching.
- Mobile ASSETS_TEST production rerun: `docs/postmortems/2026-06-25-mobile-assets-test-prod-rerun.md`
  - Portable sheet runtime helpers must be defined locally before use. Mobile output enrichment for self-contained runs must recover pending generated attachment cells from completed producer jobs scoped to `virtual-formula-run:<runId>`, including website/chat jobs, not only source-workbook image jobs.
- Caller recording/live audio: `docs/postmortems/2026-06-21-caller-recording-live-audio.md`
  - Telnyx recording download URLs are short-lived; tokenized recording redirects should prefer freshly fetched `recording.downloadUrl` over legacy stored `recordingUrl`.
  - Caller `joinLive` Telnyx calls use a per-call authenticated Telnyx media stream to `WS /api/caller/calls/:callId/media`, relay PCMU 8 kHz frames only to active live clients, and decode G.711 μ-law in Caller iOS. OpenAI needs no raw-audio monitor config.
- Caller turn taking: `docs/postmortems/2026-06-22-caller-turn-taking.md`
  - OpenAI call accept and monitor sessions use explicit `server_vad` with `interrupt_response: false`; the monitor sends delayed `response.cancel` for sustained callee speech, while operator hold cancels and waits without filler speech.
- Caller repeated greeting/operator ack: `docs/postmortems/2026-06-22-caller-repeated-greeting-operator-ack.md`
  - Realtime call instructions must make the opening greeting one-time-only and keep private push-to-talk operator instructions silent; do not let operator guidance produce spoken acknowledgements such as "Понял". Keep post-callee answers backend-controlled with `turn_detection.create_response: false`; `speech_started` starts a default 2-second backend timer rather than immediate cancel. Completed transcriptions must clear stale interrupt timers before response creation. Gate filler/backchannel transcripts before normal `response.create`, but request resume after recent speech-start/output-clear/timer cancel so short filler cannot leave the call silent.
- Caller short interrupt resume: `docs/postmortems/2026-06-22-caller-short-interrupt-resume.md`
  - OpenAI Realtime SIP may emit `output_audio_buffer.cleared` around ordinary `speech_started` even when backend does not send cancel. Do not resume filler merely because `speech_started` or `output_audio_buffer.cleared` happened; that advances the call on ordinary filler such as "tak", "Okay", "Алло", or "Toi". For Caller, filler resume is allowed only after backend 2-second timer cancel, and substantive transcript cancels must not reuse the timer-cancel resume reason. The resume prompt must only continue cut-off audio, not ask the next question. Turn chronology is logged as `scope=voice.openai.realtime event=turn_trace` and persisted as `voice.openai.trace.<eventType>` channel events.
- Caller turn classifier model fallback: `docs/postmortems/2026-06-22-caller-diacritic-stt-noise.md`
  - Do not grow hardcoded multilingual `fillerTokens`/short-answer dictionaries in Caller. The backend uses language-agnostic fast signals for obvious transcripts and calls the cheap text classifier (`METACELLS_OPENAI_CALL_TURN_CLASSIFIER_MODEL`, default `gpt-4.1-nano`) for short ambiguous transcripts. The model call is timeout-bounded and can be disabled with `METACELLS_OPENAI_CALL_TURN_CLASSIFIER_ENABLED=0`.
- Mobile invocation host boundary:
  - Marketplace and installed mobile automation runs, plus `/api/runtime-formulas/run`, must not allocate temporary invocation sheets. `runVirtualFormulaForMobile` must not create sheets implicitly; mobile/API virtual formula runtime execution is limited to self-contained portable workbook snapshots, while non-portable definitions use portable prompt execution or fail explicitly. Resource attachment bindings are copied into `VirtualFormulaRuns.snapshot.resources`; `resolve-resource` and portable workbook `eval-cell` execution read that snapshot before falling back to workbook/installation side channels.
- Virtual formula output projection:
  - Completed virtual formula output writes to `virtual_formula_run_output_projections`. Mobile result/status summaries, materialization fallbacks, workbook compute, scheduled inline invocations, and terminal repair should read the output projection first and use `VirtualFormulaRuns.resultPatch` only as an older-run fallback. Terminal write paths clear run-level `resultPatch` after projection; hydrated run read-models overlay the projected patch for compatibility with existing status/result responses. Terminal compaction backfills missing projection rows from legacy run-level patches and projection readers hydrate payload-store references before returning output.
- Workbook runtime patch projection:
  - `runtimePatchBySheet` must include cells actually computed in `values` / `valuesBySheet` in addition to changed cells and explicit bulk targets, so implicit downstream and nested formula outputs remain visible when the request target list is narrower than the server execution closure.
- Virtual formula safe repair:
  - Terminal repair may advance only ready local/idempotent graph steps (`capture-inputs`, `await-external`, `materialize-output`, `finalize`). It must not replay effectful steps such as `eval-cell`, `fetch-url`, AI, channel, action, or network operations.
- Virtual formula operation rows:
  - Planned virtual formula steps project to `virtual_formula_run_operations` with stable `operationId`, dependencies, operation kind, and `run-step-config` idempotency key. Step claim/completion paths sync operation status. These rows are a durable timeline/read model for now; do not use them for effectful replay until operation executors own explicit idempotency/reuse contracts. Account deletion must remove operation rows and output projection rows by run ownership prefix.
- Workbook effectful operation descriptors:
  - Effectful workbook formulas write compact `lastEffectfulFormulaOperation` descriptors into cell runtime state when the existing once-per-input guard claims, caches, or releases an effect. Descriptors include operation id/name, source/target coordinates, payload hash, idempotency key, and `source-version-payload` strategy, but no raw arguments. The formula engine also exposes a consumable in-memory operation trace for workbook/nested formula projection, workbook compute persists consumed descriptors in computed cell runtime metadata as `effectfulFormulaOperations`, and `workbook_cell_operation_projections` stores them as workbook-cell-owned read-model rows. This is identity/projection metadata only; current execution/replay behavior must not change until explicit operation executors own reuse.
- Operation timeline API:
  - `operationRuntime.listTimeline` is the unified projection-only read API for virtual formula run/mobile run owners and workbook-cell owners. It reads `virtual_formula_run_operations` plus `workbook_cell_operation_projections` and must stay polling-safe: no reconcile, no step reset, no startRun, and no side-effect replay. `virtualFormulas.listRunOperations` is only a compatibility wrapper over this API, not a separate query path. Mobile run status responses expose bounded `operationTimeline` data through this API and project stale terminal step graphs read-only.

## Architecture Decisions

- New architecture decision notes live in `docs/architecture/`.
- For incident-driven architecture corrections, also create or link a postmortem.
- Virtual formula revisions: `docs/architecture/2026-06-19-virtual-formula-revisions.md`
  - Re-export creates append-only revision metadata; installations default to pinned revisions, and runs bind to a concrete `packageRevisionId`.
  - Self-contained portable execution must use the run's revision binding instead of resolving the latest formula definition by name after execution starts.
- Reference runtime formula regression: `docs/architecture/2026-06-19-reference-runtime-formula-regression.md`
  - Exported formula changes should run the opt-in reference package regression before deploy when touching formula architecture, Hub import/export, mobile runs, AI/media queues, or resource bindings.
  - The reference package covers text input, file resource binding, internal `AI`, `LISTAI`, `PDF`, `IMAGE`, `VIDEO`, and final `WEBSITE` output.
- Virtual formula run progress idempotency: `docs/architecture/2026-06-19-virtual-formula-run-progress-idempotency.md`
  - Status/read endpoints stay cheap: no full reconcile, no step reset, no startRun, and no advance-job history scan from polling paths.

## Memory Workflow

- Use `metacells-postmortem` for incident learning.
- Use `metacells-architecture-decision` for new invariants and boundaries.
- Use `metacells-debug-loop` before speculative fixes.
- Use Qdrant as semantic discovery over curated repo notes, not as the source of truth.
