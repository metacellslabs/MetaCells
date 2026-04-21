import test from 'node:test';
import assert from 'node:assert/strict';

import { getAIModeUiState } from '../imports/ui/metacell/runtime/toolbar-sync-runtime.js';

function createApp({
  rawValue,
  state = 'resolved',
  displayValue = '',
} = {}) {
  return {
    activeCellId: 'C1',
    aiService: {
      getMode() {
        return 'manual';
      },
    },
    isManualAIUpdating: false,
    isReportActive() {
      return false;
    },
    hasUnsavedFormulaBarEdit() {
      return false;
    },
    hasSingleSelectedCell() {
      return true;
    },
    getMountedInputs() {
      return [{ id: 'C1' }];
    },
    getRawCellValue(cellId) {
      assert.equal(cellId, 'C1');
      return rawValue;
    },
    getCellMeta() {
      return null;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    storage: {
      getCellState(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'C1');
        return state;
      },
      getCellDisplayValue(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'C1');
        return displayValue;
      },
    },
  };
}

test('manual AI Update button enables for VIDEO formulas waiting on explicit update', () => {
  const uiState = getAIModeUiState(
    createApp({
      rawValue: '=VIDEO(@B1)',
      state: 'resolved',
      displayValue: '(manual: click Update)',
    }),
  );

  assert.equal(uiState.mode, 'manual');
  assert.equal(uiState.showUpdateButton, true);
  assert.equal(uiState.updateButtonDisabled, false);
  assert.equal(uiState.updateButtonLoading, false);
});
