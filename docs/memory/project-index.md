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
- Formula bar blur draft loss: `docs/postmortems/2026-05-30-formula-bar-blur-dropped-draft.md`
  - Formula bar blur must commit the current draft unless Escape/cross-editor focus explicitly suppresses commit.
- Mobile virtual formula AI wait: `docs/postmortems/2026-06-19-mobile-virtual-formula-ai-wait.md`
  - Mobile runs waiting on `ai.request_chat` need a matching AI job; orphaned waits must become terminal and should fall back during initial mobile execution when possible.
  - Production deploys from `/opt/MetaCells-release` must pin `COMPOSE_PROJECT_NAME=metacells`; otherwise Compose can start duplicate `metacells-release-*` containers that do not serve the live app.

## Architecture Decisions

- New architecture decision notes live in `docs/architecture/`.
- For incident-driven architecture corrections, also create or link a postmortem.
- Virtual formula revisions: `docs/architecture/2026-06-19-virtual-formula-revisions.md`
  - Re-export creates append-only revision metadata; installations default to pinned revisions, and runs bind to a concrete `packageRevisionId`.
  - Self-contained portable execution must use the run's revision binding instead of resolving the latest formula definition by name after execution starts.
- Reference runtime formula regression: `docs/architecture/2026-06-19-reference-runtime-formula-regression.md`
  - Exported formula changes should run the opt-in reference package regression before deploy when touching formula architecture, Hub import/export, mobile runs, AI/media queues, or resource bindings.
  - The reference package covers text input, file resource binding, internal `AI`, `LISTAI`, `PDF`, `IMAGE`, `VIDEO`, and final `WEBSITE` output.

## Memory Workflow

- Use `metacells-postmortem` for incident learning.
- Use `metacells-architecture-decision` for new invariants and boundaries.
- Use `metacells-debug-loop` before speculative fixes.
- Use Qdrant as semantic discovery over curated repo notes, not as the source of truth.
