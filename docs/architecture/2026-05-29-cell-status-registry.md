# 2026-05-29 Cell Status Registry

## Context
Workbook runtime code historically used raw strings such as `pending`, `stale`, `error`, `AI running`, `Generating image...`, and `(manual: click Update)` across storage, formula evaluation, render models, and UI controls. That made status labels easy to mistake for cell values and let frontend logic depend on user-facing text.

## Decision
Cell status and artifact lifecycle must be referenced through central registries:

- `CELL_STATUSES` contains stable numeric status codes for runtime logic.
- `getCellStatusName` is the only public serializer back to persisted storage/API names.
- `normalizeCellStatusCode` is the only public parser for persisted storage/API names.
- `ARTIFACT_STATUSES` contains generated artifact lifecycle states such as manual-wait and generating.
- `ACTION_REQUEST_STATUSES`, `ACTION_DELIVERY_STATUSES`, and `ACTION_DECISIONS` contain action/approval lifecycle states and decisions.
- `VIRTUAL_FORMULA_RUN_STATUSES` contains async/virtual formula run states.
- `SCHEDULE_RUN_STATUSES` contains scheduled run states.
- `SCHEDULE_STATUSES` contains persisted schedule document states such as active, paused, disabled, and skipped.
- `AI_PROVIDER_WEBHOOK_STATUSES`, `AI_PROVIDER_JOB_STATUSES`, and `AI_QUEUE_TASK_STATES` contain local AI provider delivery, provider job, and in-process queue states after boundary normalization.
- `CHANNEL_STATUSES`, `CHANNEL_AUTH_STATES`, `PROVIDER_OAUTH_RESULT_STATUSES`, `PROVIDER_API_RESULT_STATUSES`, and `CHANNEL_DELIVERY_STATUSES` contain channel connection, auth, provider result, and delivery states.
- `VOICE_CALL_STATUSES`, `VOICE_SMS_STATUSES`, `VOICE_TOOL_STATUSES`, and `VOICE_OUTCOMES` contain app-owned voice call/SMS/tool lifecycles after provider boundary normalization.
- `EMAIL_DELIVERY_STATUSES`, `BILLING_SESSION_STATUSES`, and `BILLING_PROVIDER_BALANCE_STATUSES` contain email notification, checkout/top-up, and provider balance states.
- `ATTACHMENT_CONTENT_STATUSES` contains attachment preview content loading states.
- `CONTENT_KINDS` contains app-owned media/content result kinds such as text, html, image, video, pdf, file, and attachment.
- `FORMULA_RESULT_KINDS` contains formula/action result kinds such as ask, table, list, confirm, message, and channel.
- `WORKBOOK_OBJECT_KINDS` contains workbook/runtime object kinds such as cell, region, report, sheet, and formula.
- `PROMPT_DEPENDENCY_KINDS` contains AI prompt dependency kinds such as cell, region, and channel.
- `WORKBOOK_SIGNAL_KINDS` contains workbook dependency/watch signal kinds such as cell, channel, resource, and named-ref.
- `VIRTUAL_FORMULA_STEP_KINDS`, `VIRTUAL_FORMULA_TRIGGER_KINDS`, and `VIRTUAL_FORMULA_RUN_PHASES` contain virtual formula execution graph step ids, trigger sources, and phase labels used by runtime orchestration.
- `CONNECTOR_IDS`, `AI_PROVIDER_IDS`, `AI_PROVIDER_TYPES`, `AI_MESSAGE_PART_TYPES`, and `VOICE_PROVIDER_IDS` contain app-owned connector/provider/message identifiers used for branching after external input is normalized.
- `CELL_RUN_STATUS_STATES` contains non-persisted cell-run UI states derived from workbook status and runtime context.
- `WORKBOOK_SYNC_LIFECYCLES` contains workbook sync controller lifecycle states.
- `CONFIRMATION_LINK_STATUSES` contains confirmation-link UI result states.
- `EDITOR_OPERATION_STATUSES` contains editor-controller operation return statuses.
- `SERVER_PUSH_CONNECTION_STATES` and `SURFACE_STATUS_STATES` contain UI snapshot status contracts.
- `RUNTIME_STATUS_CODES` contains stable keys for runtime UI/status labels.
- `RUNTIME_STATUS_TEXT` owns lifecycle labels such as manual-run, generating-media, calculating, and waiting labels.
- `runtimeStatusText(RUNTIME_STATUS_CODES.KEY, context)` is the public formatter for status labels. It can return a static label or derive text from context such as `cellId`, `cellIds`, `waitingRefs`, `labels`, `approvalsCount`, and `requiredApprovals`.
- `RUNTIME_VALUE_MARKERS` in `imports/lib/runtime-results.js` owns runtime value sentinels such as generic error, reference error, and select-file markers.
- `buildCellRuntimePatch`, `buildFormulaRuntimeResult`, `buildResolvedFormulaResult`, and `buildFailedFormulaResult` in `imports/lib/runtime-results.js` own common runtime patch/result shapes.

Persisted workbook state stores canonical status names, but runtime logic should normalize to codes and compare with constants such as `CELL_STATUSES.FAILED`, not string literals such as `'error'`. There is no `failed` alias for cell state; `error` is canonical.

When reading persisted or snapshot cell state from `getCellState()`, `getCellStateText()`, workbook records, or compute snapshots, normalize it with `normalizeCellStatusCode(..., CELL_STATUSES.EMPTY)` before branching. Separate UI sub-state models such as `runStatus.state` have their own registry (`CELL_RUN_STATUS_STATES`) and must not be treated as persisted cell states.

## Consequences
New formula, generation, artifact, retry, and render code should not introduce ad hoc status strings. Text shown in UI can still be human-readable, but it must be treated as a label derived from structured state, not as the value or source of truth.

Formula, channel, schedule, and runtime mutation code should prefer the runtime result builders over hand-writing `{ state, computedValue, displayValue, error }` object combinations. The builders serialize status codes to canonical cell state names and keep failed cells as structured error results with `#ERROR` value/display.

For new status text, add a key to `RUNTIME_STATUS_CODES` and `RUNTIME_STATUS_TEXT`, then render it through `runtimeStatusText(RUNTIME_STATUS_CODES.KEY, context)`. If the copy needs dynamic details, pass the runtime/action/cell context into `runtimeStatusText` instead of formatting the string at the call site.

For action requests, virtual formula runs, schedule runs, schedule documents, AI provider jobs, channel auth/OAuth, channel delivery, voice call/SMS records, billing sessions, email delivery, attachment preview content, editor operation results, workbook sync lifecycle, and job-backed UI, compare against the matching status registry instead of raw strings. The same rule applies to app-owned kind/type/provider branching: use `CONTENT_KINDS`, `FORMULA_RESULT_KINDS`, `WORKBOOK_OBJECT_KINDS`, `PROMPT_DEPENDENCY_KINDS`, `WORKBOOK_SIGNAL_KINDS`, `VIRTUAL_FORMULA_STEP_KINDS`, `CONNECTOR_IDS`, `AI_PROVIDER_IDS`, `AI_PROVIDER_TYPES`, `AI_MESSAGE_PART_TYPES`, and `VOICE_PROVIDER_IDS`. External provider payloads may keep provider-native statuses at the boundary, but app-owned runtime branching must normalize into the app registries first.

Generated artifact lifecycle is structured. New generated attachment payloads should use `artifactStatus`, not `statusText`, for manual-wait/generating decisions. `statusText` is display copy for non-generated flows and should not be a runtime predicate.

The generated artifact and async formula hot paths are guarded by `scripts/check-no-hardcoded-runtime-status-text.mjs`. `IMAGE`, `VIDEO`, `AUDIO`, `WEBSITE`, formula-engine async methods, virtual formula methods, server compute, API reconciliation, actions/schedules, `ai-service`, and the key workbook render/manual-run modules must reference `runtimeStatusText(RUNTIME_STATUS_CODES.KEY, ...)` instead of hardcoding lifecycle strings.

Domain status branching in guarded action, virtual formula, schedule, AI provider/job, channel/provider, billing, email, voice, attachment preview, editor operation, workbook sync, confirmation-link, and job UI files is checked by `scripts/check-no-hardcoded-domain-statuses.mjs`.

Persisted cell-state branching in guarded workbook/API/runtime modules is checked by `scripts/check-no-hardcoded-cell-state-comparisons.mjs`. Add new files there when they start branching on `getCellState()`, `getCellStateText()`, or workbook snapshot `state` values.

Channel formula handlers and extensions must not hand-write generic `computedValue: '#ERROR'` or `displayValue: '#ERROR'` results. Use `buildFailedFormulaResult(...)` or a local wrapper around it; `scripts/check-no-hardcoded-channel-formula-error-results.mjs` enforces this for channel handlers/extensions.

Runtime code must not compare or write `#ERROR`, `#REF!`, or `#SELECT_FILE` directly. Use `RUNTIME_VALUE_MARKERS`; `scripts/check-no-hardcoded-runtime-value-markers.mjs` guards app/API/engine/runtime code.

Use `scripts/report-string-literals.mjs --candidates --top N` to audit likely remaining enum candidates. Treat the report as a triage tool: convert strings used in `status`, `state`, `kind`, `type`, `mode`, `role`, `provider`, `severity`, and branch comparisons, but leave protocol strings, `typeof` strings, import specifiers, CSS selectors, DOM event names, and test fixture copy alone unless they drive runtime behavior.

Use the boundary helpers from `imports/lib/cell-state.js` when display values need to be classified:

- `isRuntimePendingPlaceholder` for canonical pending placeholders only.
- `isManualRunRequiredText` for the manual start affordance only.
- `isRuntimeWaitingText` for registered waiting labels only.
- `isRuntimeProgressText` for UI progress-label detection.

Tests for new runtime status behavior should assert `statusCode` for logic and canonical storage names only at API/storage boundaries.

## Verification
Added focused coverage:

```bash
node --test tests/cell-state.test.mjs tests/compute-runtime-status.test.mjs
node --test tests/manual-run-controls-runtime.test.mjs tests/attachment-render-runtime.test.mjs
node --test --test-name-pattern "manual video waits" tests/compute-runtime-target-patch.test.mjs
node scripts/check-no-hardcoded-runtime-status-text.mjs
```
