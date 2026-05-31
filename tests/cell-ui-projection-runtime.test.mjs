import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CELL_ARTIFACT_LIFECYCLES,
  CELL_DISPLAY_STATES,
  CELL_EXECUTION_STATES,
  CELL_SOURCE_STATES,
  getAttachmentCompletenessScore,
  resolveCellDisplayState,
  resolveCellRuntimeState,
  resolveCellUiProjection,
} from '../imports/ui/metacell/runtime/cell-ui-projection-runtime.js';
import { CELL_RUN_STATUS_STATES } from '../imports/lib/cell-state.js';
import { getFormulaBarDisplayValue } from '../imports/ui/metacell/runtime/formula-bar-display-runtime.js';
import {
  resolveCellAttachment,
  resolveMaterializedCellAttachment,
} from '../imports/ui/metacell/runtime/attachment-cell-facade.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';

const materializedVideo =
  '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}';

const generatingVideo =
  '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}';

const manualWaitVideo =
  '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"manual_wait"}';

function createApp(cell) {
  return {
    activeSheetId: 'sheet-1',
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue(cellId) {
      return String(cellId || '').toUpperCase() === 'P5'
        ? String(cell.source || '')
        : '';
    },
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    storage: {
      getCellValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'P5'
          ? String(cell.source || '')
          : '';
      },
      getCellDisplayValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'P5'
          ? String(cell.displayValue || '')
          : '';
      },
      getCellComputedValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'P5'
          ? String(cell.value || '')
          : '';
      },
    },
  };
}

test('cell UI projection separates formula source from computed attachment payload', () => {
  const app = createApp({
    source: '=video("jumping cat")',
    displayValue: 'VIDEO',
    value: materializedVideo,
  });

  const projection = resolveCellUiProjection(app, 'sheet-1', 'P5');

  assert.equal(projection.sourceDraft, '=video("jumping cat")');
  assert.equal(projection.valueLabel, 'VIDEO');
  assert.equal(projection.sourceState, CELL_SOURCE_STATES.FORMULA);
  assert.equal(projection.executionState, CELL_EXECUTION_STATES.RESOLVED);
  assert.equal(projection.attachmentLifecycle, CELL_ARTIFACT_LIFECYCLES.MATERIALIZED);
  assert.equal(projection.canOpenArtifact, true);
  assert.equal(projection.canShowFileActions, true);
});

test('formula bar recovers editable source when handed a runtime attachment payload', () => {
  const app = createApp({
    source: '=video("jumping cat")',
    displayValue: 'VIDEO',
    value: materializedVideo,
  });

  assert.equal(getFormulaBarDisplayValue(app, materializedVideo, 'P5'), '=video("jumping cat")');
});

test('generated attachment with generating status is not materialized for UI actions', () => {
  const app = createApp({
    source: '=video("jumping cat")',
    displayValue: 'Generating video...',
    value: generatingVideo,
  });

  const projection = resolveCellUiProjection(app, 'sheet-1', 'P5');

  assert.equal(projection.attachmentLifecycle, CELL_ARTIFACT_LIFECYCLES.PENDING);
  assert.equal(projection.executionState, CELL_EXECUTION_STATES.RUNNING);
  assert.equal(projection.canOpenArtifact, false);
  assert.equal(projection.canShowFileActions, false);
  assert.equal(resolveCellAttachment(app, 'sheet-1', 'P5').name, 'jumping-cat.mp4');
  assert.equal(resolveMaterializedCellAttachment(app, 'sheet-1', 'P5'), null);
});

test('generated attachment intent is ready to run without file actions', () => {
  const app = createApp({
    source: '=video("jumping cat")',
    displayValue: 'VIDEO',
    value: manualWaitVideo,
  });

  const projection = resolveCellUiProjection(app, 'sheet-1', 'P5');

  assert.equal(projection.sourceState, CELL_SOURCE_STATES.FORMULA);
  assert.equal(projection.artifactState, CELL_ARTIFACT_LIFECYCLES.INTENT);
  assert.equal(projection.executionState, CELL_EXECUTION_STATES.READY_TO_RUN);
  assert.equal(projection.canRun, true);
  assert.equal(projection.canOpenArtifact, false);
  assert.equal(projection.canShowFileActions, false);
});

test('direct generated attachment source is classified separately from materialized artifact', () => {
  const app = createApp({
    source: manualWaitVideo,
    displayValue: 'VIDEO',
    value: '',
  });

  const projection = resolveCellUiProjection(app, 'sheet-1', 'P5');

  assert.equal(projection.sourceState, CELL_SOURCE_STATES.GENERATED_SOURCE);
  assert.equal(projection.artifactState, CELL_ARTIFACT_LIFECYCLES.INTENT);
  assert.equal(projection.executionState, CELL_EXECUTION_STATES.READY_TO_RUN);
  assert.equal(projection.sourceDraft, 'jumping-cat.mp4');
  assert.equal(projection.canShowFileActions, false);
});

test('cell runtime state can be resolved without exposing display projection fields', () => {
  const app = createApp({
    source: '=video("jumping cat")',
    displayValue: 'VIDEO',
    value: manualWaitVideo,
  });

  const runtimeState = resolveCellRuntimeState(app, 'sheet-1', 'P5');

  assert.equal(runtimeState.sourceState, CELL_SOURCE_STATES.FORMULA);
  assert.equal(runtimeState.executionState, CELL_EXECUTION_STATES.READY_TO_RUN);
  assert.equal(runtimeState.artifactState, CELL_ARTIFACT_LIFECYCLES.INTENT);
  assert.equal(runtimeState.canRun, true);
});

test('cell display state machine replaces progress placeholders with run status title', () => {
  const displayState = resolveCellDisplayState({
    showFormulas: false,
    attachment: null,
    errorHint: '',
    displayValue: '...',
    runStatus: {
      state: CELL_RUN_STATUS_STATES.RUNNING,
      reason: 'ai_running',
      title: 'AI running',
    },
  });

  assert.equal(displayState.displayState, CELL_DISPLAY_STATES.SYSTEM_STATUS);
  assert.equal(displayState.displayValue, 'AI running');
  assert.equal(displayState.isSystemMessageDisplay, true);
});

test('cell display state machine replaces error markers with run status title', () => {
  const displayState = resolveCellDisplayState({
    showFormulas: false,
    attachment: null,
    errorHint: 'Unknown sheet: Missing',
    displayValue: '#REF!',
    runStatus: {
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'missing_reference',
      title: 'Missing reference',
    },
  });

  assert.equal(displayState.displayState, CELL_DISPLAY_STATES.ERROR_STATUS);
  assert.equal(displayState.displayValue, 'Missing reference');
  assert.equal(displayState.isSystemMessageDisplay, false);
});

test('attachment completeness score ranks lifecycle above stale artifact URLs', () => {
  const materialized = parseAttachmentSourceValue(materializedVideo);
  const generating = parseAttachmentSourceValue(generatingVideo);
  const manualWait = parseAttachmentSourceValue(manualWaitVideo);

  assert.ok(
    getAttachmentCompletenessScore(materialized) >
      getAttachmentCompletenessScore(generating),
  );
  assert.ok(
    getAttachmentCompletenessScore(generating) >
      getAttachmentCompletenessScore(manualWait),
  );
});

test('shared attachment parser accepts legacy attachment marker', () => {
  const attachment = parseAttachmentSourceValue(
    'ATTACHMENT:{"name":"legacy.pdf","type":"application/pdf","contentArtifactId":"content-1"}',
  );

  assert.equal(attachment.name, 'legacy.pdf');
  assert.equal(getAttachmentCompletenessScore(attachment) > 0, true);
});
