# 2026-05-29 Artifact Generation UI Lifecycle

## Context
Artifact-generating formulas can create images, videos, audio, documents, websites, files, exports, or future artifact types. In manual mode, a formula may know the intended artifact kind before any provider job has started, but that is not the same as having a file. Showing a paperclip, file name, download affordance, preview chip, or pending file status before materialization makes the workbook claim more than exists.

## Decision
Artifact-generating cells must represent the lifecycle honestly:

1. **Not started, manual mode**
   - The cell may show a compact artifact intent icon for the expected kind, such as image, video, audio, document, or file.
   - The cell shows the manual `Run` action when the formula is ready to start.
   - The cell must not show a paperclip, predicted file name, download/open affordance, attachment tooltip, preview, or generated-file status.
   - Persisted/generated placeholder metadata may carry `statusText: "(manual: click Update)"`, but renderers must treat it as intent, not as a real artifact.

2. **Running**
   - Once a job or provider request has actually started, the cell may show a pending generated artifact state such as `Generating image...` or `Generating video...`.
   - The cell must not show manual `Run` at the same time.
   - Pending UI can communicate progress, but it still must not expose open/download controls until a durable artifact exists.

3. **Materialized**
   - After the artifact exists, the cell can render the normal attachment/artifact chip with file name, preview, open/download controls, thumbnails, and downstream reference behavior.
   - Names, thumbnails, artifact ids, and URLs should come from the produced artifact payload, not from a pre-run guess.

4. **Failed**
   - Failed generation should render as an error or failed generated artifact state with retry/recovery controls.
   - A failed placeholder is not a materialized artifact and must not be presented as a usable file.

This lifecycle applies to all current and future formulas, operators, runtime actions, and channel/assistant flows that generate or materialize artifacts, including `IMAGE`, `VIDEO`, `AUDIO`, `WEBSITE`, `PDF`, `DOCX`, `XLS`, generated files, and future media/document formulas.

## User Journey
The expected user journey is:

1. The user writes or receives an artifact-generating formula.
2. In manual mode, the workbook shows what kind of artifact will be generated and a clear `Run` action. It does not imply a file already exists.
3. The user clicks `Run`.
4. The cell transitions to a running/pending generation state. Manual `Run` disappears because the request is already in flight.
5. The artifact materializes into durable workbook/artifact state.
6. Only then does the UI show the artifact as a file-like object with name, preview, open/download behavior, and downstream attachment semantics.

For dependency chains, the same rule applies transitively. If a target formula depends on one or more upstream artifact-generating cells that are still in manual not-started state, the target cell should offer `Run All` and include those upstream cells in execution order. `Run All` is still an intent action, not evidence that any upstream artifact file exists yet.

## Consequences
Future formula implementations must keep pre-run intent separate from materialized artifacts. If a formula uses `__ATTACHMENT__:` as a temporary placeholder, UI/runtime code must inspect lifecycle markers such as manual-waiting `statusText` and avoid rendering that placeholder as a real file.

Editors, inspectors, fullscreen dialogs, formula bars, report file controls, and floating cell actions must use the same UI projection boundary. They may display a human label for a runtime artifact payload, but they must not feed serialized runtime artifacts back into editable formula/source fields. File/open/download affordances require a materialized attachment projection; formula intent and pending/generated placeholders are not enough.

Generated list/table spills must never overwrite user-authored cells. When a spill stops at a protected target, the formula runtime should expose structured block metadata such as the blocked cell id instead of relying on status text or silently pretending the full result spilled.

Renderers should prefer structured lifecycle state over raw attachment-like strings when deciding what affordances to show. Tests for new artifact generators should cover at least:

- manual not-started state shows intent + `Run`, without file name or paperclip;
- dependency chains with upstream manual not-started artifact generation show `Run All` and include the upstream target ids;
- generated list/table spills stop before protected cells and report the blocked cell id through runtime metadata;
- editor/inspector/fullscreen paths display artifact labels without exposing serialized `__ATTACHMENT__:` payloads as editable source;
- active pending state shows progress and no `Run`;
- materialized state shows the normal artifact/attachment affordances;
- failed state does not masquerade as a usable artifact.

Compatibility risk is mostly visual and behavioral. Existing workbooks may contain old generated pending placeholders, so renderers need to be tolerant of legacy `__ATTACHMENT__:` payloads and classify them by lifecycle rather than by payload prefix alone.

## Verification
Current coverage includes focused tests for manual image and video waits:

```bash
node --test tests/manual-run-controls-runtime.test.mjs tests/attachment-render-runtime.test.mjs
node --test --test-name-pattern "manual video waits" tests/compute-runtime-target-patch.test.mjs
node --test tests/ai-list-spill-runtime.test.mjs tests/editor-overlay-draft-runtime.test.mjs tests/fullscreen-runtime.test.mjs
```

Related incident note: `docs/postmortems/2026-05-29-manual-run-pending-video.md`.
