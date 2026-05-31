import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getManualRunControlState,
  collectIncomingManualRunCellIds,
  MANUAL_RUN_ELIGIBILITY_REASONS,
  MANUAL_RUN_ELIGIBILITY_STATES,
  resolveManualRunEligibility,
} from '../imports/ui/metacell/runtime/manual-run-controls-runtime.js';
import { buildCellRenderModel } from '../imports/ui/metacell/runtime/cell-render-model.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import { CELL_ARTIFACT_LIFECYCLES } from '../imports/ui/metacell/runtime/cell-ui-projection-runtime.js';

function createApp({
  mode = 'manual',
  rawByCell = {},
  metaByCell = {},
  stateByCell = {},
  displayByCell = {},
  computedByCell = {},
  versionByCell = {},
  dependenciesByCell = {},
} = {}) {
  return {
    activeSheetId: 'sheet-1',
    aiService: {
      getMode() {
        return mode;
      },
    },
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    isFormulaLikeRawValue(raw) {
      return String(raw || '').trim().charAt(0) === '=';
    },
    getCellMeta(cellId) {
      return metaByCell[`sheet-1:${String(cellId || '').toUpperCase()}`] || null;
    },
    formulaEngine: {
      collectCellDependencies(sheetId, cellId) {
        return dependenciesByCell[`${sheetId}:${cellId}`] || [];
      },
    },
    storage: {
      getCellValue(sheetId, cellId) {
        return rawByCell[`${sheetId}:${cellId}`] || '';
      },
      getCellMeta(sheetId, cellId) {
        return metaByCell[`${sheetId}:${cellId}`] || null;
      },
      getCellState(sheetId, cellId) {
        return stateByCell[`${sheetId}:${cellId}`] || 'resolved';
      },
      getCellDisplayValue(sheetId, cellId) {
        return displayByCell[`${sheetId}:${cellId}`] || '';
      },
      getCellComputedValue(sheetId, cellId) {
        return computedByCell[`${sheetId}:${cellId}`] || '';
      },
      getCellError() {
        return '';
      },
      getCellVersionInfo(sheetId, cellId) {
        return versionByCell[`${sheetId}:${cellId}`] || {};
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
  };
}

test('manual run eligibility state machine hides active artifact generation', () => {
  const eligibility = resolveManualRunEligibility({
    cellState: 'pending',
    runtimeState: { artifactState: CELL_ARTIFACT_LIFECYCLES.PENDING },
    waitingForManualRun: false,
    waitingForGeneratedArtifactRun: false,
    manualRunnableFormula: true,
  });

  assert.equal(eligibility.state, MANUAL_RUN_ELIGIBILITY_STATES.HIDDEN);
  assert.equal(
    eligibility.reason,
    MANUAL_RUN_ELIGIBILITY_REASONS.ACTIVE_ARTIFACT_GENERATION,
  );
});

test('manual run eligibility state machine shows generated artifact intent', () => {
  const eligibility = resolveManualRunEligibility({
    cellState: 'pending',
    runtimeState: { artifactState: CELL_ARTIFACT_LIFECYCLES.INTENT },
    waitingForGeneratedArtifactRun: true,
  });

  assert.equal(eligibility.state, MANUAL_RUN_ELIGIBILITY_STATES.READY);
  assert.equal(
    eligibility.reason,
    MANUAL_RUN_ELIGIBILITY_REASONS.GENERATED_ARTIFACT_INTENT,
  );
});

test('manual run control shows Run for a single stale formula cell', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:F7': '=VIDEO(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:F7': 'stale',
    },
    dependenciesByCell: {
      'sheet-1:F7': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  const state = getManualRunControlState(app, 'sheet-1', 'F7');

  assert.equal(state.visible, true);
  assert.equal(state.action, 'single');
  assert.equal(state.label, 'Run');
  assert.equal(state.intentKind, 'video');
  assert.equal(
    state.title,
    'Run this cell now and start its pending AI or media generation',
  );
  assert.deepEqual(state.targetCellIds, ['F7']);
});

test('manual run control stays hidden for stale deterministic formulas', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:J5': '12/05/26',
      'sheet-1:K5': '=@J5+12',
    },
    stateByCell: {
      'sheet-1:K5': 'stale',
    },
    displayByCell: {
      'sheet-1:K5': '2026-05-24',
    },
    computedByCell: {
      'sheet-1:K5': '2026-05-24',
    },
    dependenciesByCell: {
      'sheet-1:K5': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'J5' }],
    },
  });

  assert.equal(getManualRunControlState(app, 'sheet-1', 'K5'), null);
});

test('manual run control shows Run for stale AI value formula without leading equals', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:K16': 'hello @K14',
      'sheet-1:K14': '123',
    },
    metaByCell: {
      'sheet-1:K16': { ai: { resultMode: 'value' } },
    },
    stateByCell: {
      'sheet-1:K16': 'stale',
    },
    displayByCell: {
      'sheet-1:K16': '(manual: click Update)',
    },
    dependenciesByCell: {
      'sheet-1:K16': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'K14' }],
    },
  });

  const state = getManualRunControlState(app, 'sheet-1', 'K16');

  assert.equal(state.visible, true);
  assert.equal(state.action, 'single');
  assert.equal(state.label, 'Run');
  assert.equal(state.intentKind, 'text');
  assert.deepEqual(state.targetCellIds, ['K16']);
});

test('manual run control marks waiting image formulas with image intent', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:D7': '=IMAGE(@A1)',
      'sheet-1:A1': 'Poster prompt',
    },
    stateByCell: {
      'sheet-1:D7': 'pending',
    },
    computedByCell: {
      'sheet-1:D7':
        '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"generatedAs":"IMAGE","pending":true,"artifactStatus":"manual_wait"}',
    },
    dependenciesByCell: {
      'sheet-1:D7': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  const model = buildCellRenderModel(app, 'sheet-1', 'D7', {});

  assert.equal(model.manualRunControl.visible, true);
  assert.equal(model.manualRunControl.intentKind, 'image');
  assert.equal(model.attachment.manualIntentText, 'Poster prompt');
});

test('manual run control marks waiting video formulas with video intent', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:P5': '=VIDEO(@A1)',
      'sheet-1:A1': 'Camera pan prompt',
    },
    stateByCell: {
      'sheet-1:P5': 'pending',
    },
    computedByCell: {
      'sheet-1:P5':
        '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":true,"artifactStatus":"manual_wait"}',
    },
    dependenciesByCell: {
      'sheet-1:P5': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  const model = buildCellRenderModel(app, 'sheet-1', 'P5', {});

  assert.equal(model.manualRunControl.visible, true);
  assert.equal(model.manualRunControl.intentKind, 'video');
  assert.equal(model.attachment.manualIntentText, 'Camera pan prompt');
});

test('manual run control shows Run when manual wait text is stored as computed value', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:K16': 'hello @K14',
      'sheet-1:K14': '123',
    },
    metaByCell: {
      'sheet-1:K16': { ai: { resultMode: 'value' } },
    },
    stateByCell: {
      'sheet-1:K16': 'pending',
    },
    computedByCell: {
      'sheet-1:K16': '(manual: click Update)',
    },
    dependenciesByCell: {
      'sheet-1:K16': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'K14' }],
    },
  });

  const state = getManualRunControlState(app, 'sheet-1', 'K16');

  assert.equal(state.visible, true);
  assert.equal(state.action, 'single');
  assert.equal(state.label, 'Run');
  assert.deepEqual(state.targetCellIds, ['K16']);
});

test('cell render model shows visible AI prompt when text Run control is visible', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:K16': 'hello @K14',
      'sheet-1:K14': '123',
    },
    metaByCell: {
      'sheet-1:K16': { ai: { resultMode: 'value' } },
    },
    stateByCell: {
      'sheet-1:K16': 'pending',
    },
    displayByCell: {
      'sheet-1:K16': '(manual: click Update)',
    },
    computedByCell: {
      'sheet-1:K16': '(manual: click Update)',
    },
    dependenciesByCell: {
      'sheet-1:K16': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'K14' }],
    },
  });

  const model = buildCellRenderModel(app, 'sheet-1', 'K16', {});

  assert.equal(model.displayValue, 'hello 123');
  assert.equal(model.isSystemMessageDisplay, false);
  assert.equal(model.manualRunControl.visible, true);
  assert.equal(model.manualRunControl.label, 'Run');
  assert.equal(model.manualRunControl.intentKind, 'text');
});

test('cell render model prefers manual prompt over AI running when Run control is visible', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:K16': 'hello @K14',
      'sheet-1:K14': '123',
    },
    metaByCell: {
      'sheet-1:K16': { ai: { resultMode: 'value' } },
    },
    stateByCell: {
      'sheet-1:K16': 'pending',
    },
    displayByCell: {
      'sheet-1:K16': 'AI running',
    },
    computedByCell: {
      'sheet-1:K16': '(manual: click Update)',
    },
    dependenciesByCell: {
      'sheet-1:K16': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'K14' }],
    },
  });

  const model = buildCellRenderModel(app, 'sheet-1', 'K16', {});

  assert.equal(model.displayValue, 'hello 123');
  assert.equal(model.isSystemMessageDisplay, false);
  assert.equal(model.manualRunControl.visible, true);
  assert.equal(model.manualRunControl.intentKind, 'text');
});

test('manual run control shows Run All when upstream formulas also need manual run', () => {
  const app = createApp({
    rawByCell: {
      'sheet-1:D7': '=IMAGE(@A1)',
      'sheet-1:F7': '=VIDEO(@A1, @D7)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:D7': 'pending',
      'sheet-1:F7': 'stale',
    },
    displayByCell: {
      'sheet-1:D7': '(manual: click Update)',
    },
    dependenciesByCell: {
      'sheet-1:D7': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
      'sheet-1:F7': [
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'D7' },
      ],
    },
  });

  const targets = collectIncomingManualRunCellIds(app, 'sheet-1', 'F7');
  const state = getManualRunControlState(app, 'sheet-1', 'F7');

  assert.deepEqual(targets, ['D7', 'F7']);
  assert.equal(state.visible, true);
  assert.equal(state.action, 'all');
  assert.equal(state.label, 'Run All');
  assert.equal(
    state.title,
    'Run this cell now, including upstream cells that are waiting for Run',
  );
  assert.deepEqual(state.targetCellIds, ['D7', 'F7']);
});

test('manual run control shows Run All when upstream artifact generation is waiting on manual start', () => {
  const pendingImage =
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"generatedAs":"IMAGE","pending":true,"artifactStatus":"manual_wait"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:D7': '=IMAGE(@A1)',
      'sheet-1:F7': '=VIDEO(@A1, @D7)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:D7': 'pending',
      'sheet-1:F7': 'stale',
    },
    computedByCell: {
      'sheet-1:D7': pendingImage,
    },
    dependenciesByCell: {
      'sheet-1:D7': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
      'sheet-1:F7': [
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'D7' },
      ],
    },
  });

  const targets = collectIncomingManualRunCellIds(app, 'sheet-1', 'F7');
  const state = getManualRunControlState(app, 'sheet-1', 'F7');

  assert.deepEqual(targets, ['D7', 'F7']);
  assert.equal(state.visible, true);
  assert.equal(state.action, 'all');
  assert.equal(state.label, 'Run All');
  assert.deepEqual(state.targetCellIds, ['D7', 'F7']);
});

test('manual run control is hidden while generated video attachment is pending', () => {
  const pendingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":true,"artifactStatus":"generating"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:P5': '=VIDEO(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:P5': 'pending',
    },
    computedByCell: {
      'sheet-1:P5': pendingVideo,
    },
    dependenciesByCell: {
      'sheet-1:P5': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  assert.equal(getManualRunControlState(app, 'sheet-1', 'P5'), null);
});

test('manual run control is hidden while generated video artifact status is running without pending flag', () => {
  const pendingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:P5': '=VIDEO(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:P5': 'pending',
    },
    computedByCell: {
      'sheet-1:P5': pendingVideo,
    },
    dependenciesByCell: {
      'sheet-1:P5': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  assert.equal(getManualRunControlState(app, 'sheet-1', 'P5'), null);
});

test('manual run control is hidden while generated image attachment is pending', () => {
  const pendingImage =
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"generatedAs":"IMAGE","pending":true,"artifactStatus":"generating"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:D7': '=IMAGE(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:D7': 'pending',
    },
    computedByCell: {
      'sheet-1:D7': pendingImage,
    },
    dependenciesByCell: {
      'sheet-1:D7': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  assert.equal(getManualRunControlState(app, 'sheet-1', 'D7'), null);
});

test('manual run control shows Run for generated video attachment waiting on manual start', () => {
  const pendingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":true,"artifactStatus":"manual_wait"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:P5': '=VIDEO(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:P5': 'pending',
    },
    computedByCell: {
      'sheet-1:P5': pendingVideo,
    },
    dependenciesByCell: {
      'sheet-1:P5': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  const state = getManualRunControlState(app, 'sheet-1', 'P5');

  assert.equal(state.visible, true);
  assert.equal(state.action, 'single');
  assert.equal(state.label, 'Run');
  assert.deepEqual(state.targetCellIds, ['P5']);
});

test('manual run control shows Run for manual generated video intent without pending flag', () => {
  const pendingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"manual_wait"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:P5': '=VIDEO(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:P5': 'pending',
    },
    computedByCell: {
      'sheet-1:P5': pendingVideo,
    },
    dependenciesByCell: {
      'sheet-1:P5': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  const state = getManualRunControlState(app, 'sheet-1', 'P5');

  assert.equal(state.visible, true);
  assert.equal(state.action, 'single');
  assert.equal(state.label, 'Run');
  assert.deepEqual(state.targetCellIds, ['P5']);
});

test('manual run control shows Run for generated image attachment waiting on manual start', () => {
  const pendingImage =
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"generatedAs":"IMAGE","pending":true,"artifactStatus":"manual_wait"}';
  const app = createApp({
    rawByCell: {
      'sheet-1:D7': '=IMAGE(@A1)',
      'sheet-1:A1': 'Prompt',
    },
    stateByCell: {
      'sheet-1:D7': 'pending',
    },
    computedByCell: {
      'sheet-1:D7': pendingImage,
    },
    dependenciesByCell: {
      'sheet-1:D7': [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    },
  });

  const state = getManualRunControlState(app, 'sheet-1', 'D7');

  assert.equal(state.visible, true);
  assert.equal(state.action, 'single');
  assert.equal(state.label, 'Run');
  assert.deepEqual(state.targetCellIds, ['D7']);
});

test('manual run control is hidden outside manual AI mode', () => {
  const app = createApp({
    mode: 'auto',
    rawByCell: {
      'sheet-1:F7': '=VIDEO(@A1)',
    },
    stateByCell: {
      'sheet-1:F7': 'stale',
    },
  });

  assert.equal(getManualRunControlState(app, 'sheet-1', 'F7'), null);
});
