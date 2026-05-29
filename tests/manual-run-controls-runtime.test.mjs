import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getManualRunControlState,
  collectIncomingManualRunCellIds,
} from '../imports/ui/metacell/runtime/manual-run-controls-runtime.js';

function createApp({
  mode = 'manual',
  rawByCell = {},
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
    isFormulaLikeRawValue(raw) {
      return String(raw || '').trim().charAt(0) === '=';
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
      getCellMeta() {
        return null;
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
    },
  };
}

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
  assert.deepEqual(state.targetCellIds, ['F7']);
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
  assert.deepEqual(state.targetCellIds, ['D7', 'F7']);
});

test('manual run control shows Run All when upstream artifact generation is waiting on manual start', () => {
  const pendingImage =
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"pending":true,"statusText":"(manual: click Update)"}';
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
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"pending":true,"statusText":"Generating video..."}';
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
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"pending":true,"statusText":"Generating image..."}';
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
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"pending":true,"statusText":"(manual: click Update)"}';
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
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"pending":true,"statusText":"(manual: click Update)"}';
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
