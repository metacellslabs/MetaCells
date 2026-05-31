import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveOverlayFormulaDraft,
  resolveOverlayValueDraft,
} from '../imports/ui/metacell/runtime/editor-overlay-draft-runtime.js';

const videoAttachment =
  '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","binaryArtifactId":"bin-1"}';

function createApp() {
  const cell = {
    source: '=video("jumping cat")',
    displayValue: 'VIDEO',
    value: videoAttachment,
  };
  return {
    activeSheetId: 'sheet-1',
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue(cellId) {
      return String(cellId || '').toUpperCase() === 'P5' ? cell.source : '';
    },
    getCellInput(cellId) {
      if (String(cellId || '').toUpperCase() !== 'P5') return null;
      return {
        parentElement: {
          dataset: {
            computedValue: cell.value,
          },
        },
      };
    },
    storage: {
      getCellDisplayValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'P5'
          ? cell.displayValue
          : '';
      },
      getCellComputedValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'P5'
          ? cell.value
          : '';
      },
    },
  };
}

test('editor overlay formula draft recovers source when overlay value is an artifact payload', () => {
  assert.equal(resolveOverlayFormulaDraft(createApp(), 'P5', videoAttachment), '=video("jumping cat")');
});

test('editor overlay value draft never exposes serialized artifact payload for formula results', () => {
  assert.equal(resolveOverlayValueDraft(createApp(), 'P5', '=video("jumping cat")'), 'VIDEO');
});

test('editor overlay formula draft labels direct attachment sources instead of exposing payload JSON', () => {
  assert.equal(resolveOverlayFormulaDraft(createApp(), 'P5', videoAttachment), '=video("jumping cat")');
  assert.equal(resolveOverlayFormulaDraft({}, 'F8', videoAttachment), 'jumping-cat.mp4');
});

test('editor overlay value draft can resolve a non-visible sheet without rendered input bleed', () => {
  const app = createApp();
  assert.equal(
    resolveOverlayValueDraft(app, 'P5', '=video("jumping cat")', {
      sheetId: 'sheet-2',
      preferDisplay: true,
    }),
    '=video("jumping cat")',
  );
});
