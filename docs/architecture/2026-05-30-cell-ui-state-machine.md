# 2026-05-30 Cell UI State Machine

## Context
Cell UI had several independent predicates for the same domain: raw source, computed values, attachment placeholders, run status, and generated artifact lifecycle. That made it easy for a runtime artifact payload or status text to leak into editor-like surfaces as if it were the user-authored value.

## Decision
Workbook UI must derive cell decisions through a small state machine at the projection boundary. `resolveCellUiProjection(...)` and `resolveCellRuntimeState(...)` expose three axes:

- `sourceState`: empty, value, formula, attachment source, or generated source.
- `executionState`: idle, ready to run, waiting dependencies, running, resolved, failed, stale, or blocked.
- `artifactState`: none, intent, pending, materialized, or failed.

UI affordances should use the derived capability flags from that projection, such as `canEditSource`, `canRun`, `canRunAll`, `canOpenArtifact`, and `canShowFileActions`. Components should not infer those behaviors from serialized `__ATTACHMENT__:` payloads, status display text, or file-like field presence alone.

Manual run controls are part of this boundary. `Run` and `Run All` must distinguish manual artifact intent from active generation through `artifactState`/`executionState`, not by checking placeholder `pending`, `converting`, `artifactStatus`, or legacy text fields locally.

Floating cell actions are part of the same boundary. File action menus must use `materializedAttachment` and `canShowFileActions` from the projection. They must not show remove/open/download behavior from raw attachment-like payload fields alone.

Interact/approval previews must use the shared interact preview descriptor helper. A preview descriptor may use materialized attachment URLs for open/fullscreen behavior only when the attachment lifecycle is materialized; generated intent and pending payloads remain pending even if old payloads already contain artifact ids or URLs.

Interact/approval card thumbnails and slot media follow the same rule: preview media URLs are exposed only through materialized descriptors or materialized slot attachments. Stale URLs on pending/generated intent payloads must not render media thumbnails.

Action request media cards follow the same lifecycle gate. A direct action request media payload may render image/video/link affordances only when the attachment lifecycle is materialized; pending/generated intent payloads render as labels.

Report-linked file controls must resolve file UI through the same projection boundary. Inline report image previews and generated-file open/download behavior require `materializedAttachment`; pending/generated intent payloads should remain selectable placeholders even when they carry preview or download URLs.

Report mentions should only classify a cell mention as `attachment` when the projection exposes a materialized attachment. Pending/generated intent cells should resolve as ordinary values so reports do not embed a file-like object before it exists.

File mention autocomplete should list only materialized attachments. Pending/generated intent cells are not offered as `File:` tokens, even when a stale payload still contains artifact ids or URLs.

Render signatures should track normalized lifecycle (`attachmentLifecycle`) instead of legacy attachment booleans such as `pending` and `converting`; equivalent legacy payload shapes for the same lifecycle should not force extra renders.

Attachment chips and inline previews should derive pending/intent behavior from the shared lifecycle helper. Renderer-local checks of `pending`, `converting`, or `artifactStatus` may exist only as upload/status label fallbacks, not as independent file-affordance gates.

Retry and raw-edit recompute decisions should use runtime/artifact state, not legacy attachment flags. Targeted retry may retry running/stale/waiting dependency cells and pending artifact processing, but not manual generated intent cells that are waiting for `Run`. Raw edit recompute should defer pending or intent attachment source payloads and allow materialized attachment edits to propagate normally.

Runtime state writes must preserve canonical status names even while the system accepts numeric status codes internally. Helpers such as `applyPendingRuntimeState(...)`, `applyResolvedRuntimeState(...)`, local recompute dependency checks, and AI spill move/render paths should normalize through `CELL_STATUSES` and `getCellStatusName(...)` rather than relying on string literals or truthy fallbacks.

Attachment source parsing is also a boundary. UI, runtime, engine formulas, formula engine methods, and workbook merge helpers should use `parseAttachmentSourceValue(...)` instead of local `__ATTACHMENT__:` JSON parsing. That keeps legacy `ATTACHMENT:` markers, generated intent payloads, and materialized artifact payloads on one normalization path.

Attachment source serialization is the same boundary. Formula builders, AI service attachment builders, workbook serialization, API artifact helpers, and assistant metadata should use `buildAttachmentSourceValue(...)`, `parseAttachmentSourceValue(...)`, `isAttachmentSourceValue(...)`, and `ATTACHMENT_SOURCE_PREFIX` from `imports/engine/attachment-source.js`; production code should not hand-concatenate the attachment marker outside that file.

Attachment completeness comparisons must use the shared lifecycle-aware score. Merge/restore code should not rank raw file fields above lifecycle, because pending generated artifacts may contain stale artifact ids or URLs before a usable file exists.

Attachment lifecycle classification is shared runtime infrastructure, not a UI-only rule. Server compute, virtual formula reconciliation, action previews, AI queue skip checks, workbook persistence/cleanup, and engine dependency checks should use `getAttachmentLifecycle(...)` with `ARTIFACT_LIFECYCLES` instead of direct `pending`, `converting`, `artifactStatus`, or URL/id checks. A generated payload with `artifactStatus: generating` remains pending even if it already has old artifact ids or URLs; only `artifactState === materialized` can be treated as a usable artifact.

Runtime invocation and preview readiness are separate state-machine boundaries. Consumers should use `isRuntimeInvocationPending(...)` / `normalizeRuntimeInvocationState(...)` for action, channel, shortlink, schedule, and virtual formula invocations, and `isRuntimePreviewPending(...)` / `normalizeRuntimePreviewState(...)` for interact preview decisions. Legacy `pending: true` remains part of persisted/job payload compatibility, but new decision logic should not compare `pending` or `converting` fields directly.

Cell display status is part of the projection boundary. Render code should use `resolveCellDisplayState(...)` with `CELL_DISPLAY_STATES` to decide when a progress placeholder or error marker becomes a visible status label. Components should not reimplement local checks for waiting/running/stale/error display text.

Manual-run eligibility is also a state-machine decision. `resolveManualRunEligibility(...)` owns the distinction between manual wait messages, generated artifact intent, stale manual formulas, outdated manual formulas, and active artifact generation. `Run` and `Run All` code should consume `MANUAL_RUN_ELIGIBILITY_STATES` and `MANUAL_RUN_ELIGIBILITY_REASONS` instead of branching directly on cell state plus artifact flags.

## Consequences
This is a runtime/UI boundary layer, not a storage migration. Old workbook data remains readable because the state machine classifies existing raw, display, computed, cell status, error, and attachment fields.

Future formula, channel, provider, and blueprint code can add structured metadata, but UI must keep source editing separate from computed/runtime output. File affordances require `artifactState === materialized`; generated intent and pending placeholders are not usable files.

The state machine currently reads existing run status and artifact lifecycle data. If spill blocking, locks, permissions, or queued provider jobs need richer behavior, they should extend this projection contract with new enum values or structured fields instead of adding local string checks in UI components.

## Verification
Focused coverage was added for:

- formula source plus materialized generated artifact;
- generating artifact payload with URLs that is still not materialized;
- manual generated artifact intent ready to run without file actions;
- direct generated attachment source classification;
- direct `resolveCellRuntimeState(...)` access.
- manual `Run`/`Run All` behavior for generated artifact intent and active generated artifact running states, including legacy placeholders with mismatched `pending` flags.
- floating cell action menus hide file actions for generated artifact intent/pending states and keep file actions for materialized attachments.
- interact preview descriptors keep generated pending/manual artifact payloads pending and only open materialized artifact previews.
- interact request thumbnails and slot media ignore pending/generated intent artifact URLs.
- action request media cards show pending/generated intent media as labels, not openable media.
- report-linked file controls avoid inline previews for pending generated artifact payloads and use materialized attachments for file actions.
- report mentions classify only materialized attachment cells as attachment mentions.
- file mention autocomplete lists only materialized attachments.
- render signatures include normalized attachment lifecycle instead of raw pending/converting flags.
- attachment chip rendering uses shared lifecycle classification for pending/intent affordances.
- targeted retry and raw-edit recompute use runtime/artifact state instead of raw pending/converting checks.
- interact request thread and workbook panel previews suppress pending preview URLs through the shared descriptor helper.
- runtime state facade defaults write canonical pending/resolved states instead of empty state.
- local sync recompute recognizes numeric pending/stale dependency status codes.
- AI list/spill display logic accepts numeric resolved/pending status codes and writes canonical names when moving spill ranges.
- cell render model uses numeric status codes internally and returns canonical status names to render surfaces.
- formula engine, generated media formulas, sheet event/runtime helpers, TestPage, and workbook merge helpers use the shared attachment parser.
- formula builders, AI service generated-attachment builders, spreadsheet serialization, API artifact helpers, AI trace detection, and assistant metadata use shared attachment source constants/builders.
- generated media formulas pass their pending attachment source into the AI service so the service and formula boundary share the same lifecycle payload.
- bound channel auto-send skips numeric pending state codes before dispatching.
- workbook merge/restore attachment preservation uses lifecycle-aware completeness scoring.
- server compute, sheets API recovery/cleanup, virtual formula reconciliation, action preview hydration, AI queue skip checks, and dependency readiness checks use shared attachment lifecycle helpers instead of direct attachment flag checks.
- action/channel/shortlink/schedule/virtual-formula invocation consumers use shared invocation-state helpers instead of direct `pending` checks.
- interact preview consumers use shared preview-state helpers instead of direct preview `pending`/`loading` checks.
- cell render model uses `resolveCellDisplayState(...)` to derive system/error display labels from run status.
- manual run controls use `resolveManualRunEligibility(...)` to distinguish runnable generated intent from active artifact generation.

Commands:

```bash
node --test tests/cell-state.test.mjs tests/cell-ui-projection-runtime.test.mjs tests/cell-run-status.test.mjs tests/manual-run-controls-runtime.test.mjs tests/compute-runtime-target-patch.test.mjs
npm run check
npm run build:frontend
node --test tests/cell-ui-projection-runtime.test.mjs tests/attachment-render-runtime.test.mjs tests/attachment-preview-ui-state.test.mjs tests/cell-actions-runtime.test.mjs tests/fullscreen-runtime.test.mjs tests/cell-text-payload-runtime.test.mjs
node --test tests/manual-run-controls-runtime.test.mjs tests/cell-ui-projection-runtime.test.mjs tests/attachment-render-runtime.test.mjs tests/compute-runtime-target-patch.test.mjs
node --test tests/cell-state.test.mjs tests/cell-ui-projection-runtime.test.mjs tests/interact-preview-helpers.test.mjs tests/formula-engine-errors.test.mjs tests/compute-runtime-target-patch.test.mjs tests/runtime-cell-state-facade.test.mjs
node --test tests/cell-state.test.mjs tests/cell-ui-projection-runtime.test.mjs tests/interact-preview-helpers.test.mjs tests/formula-engine-errors.test.mjs tests/compute-runtime-target-patch.test.mjs tests/runtime-cell-state-facade.test.mjs tests/video-formula-prompt.test.mjs tests/website-formula.test.mjs
```
