import test from 'node:test';
import assert from 'node:assert/strict';

import { setActiveInput } from '../imports/ui/metacell/runtime/selection-runtime.js';

function createClassList(initialNames = []) {
  const values = new Set(initialNames);
  return {
    add(name) {
      values.add(String(name || ''));
    },
    remove(name) {
      values.delete(String(name || ''));
    },
    contains(name) {
      return values.has(String(name || ''));
    },
  };
}

function createInput(id) {
  return {
    id,
    parentElement: {
      classList: createClassList(),
    },
  };
}

function createTable(rows, cols) {
  const tableRows = [];
  for (let rowIndex = 0; rowIndex <= rows; rowIndex += 1) {
    const row = { cells: [] };
    for (let colIndex = 0; colIndex <= cols; colIndex += 1) {
      row.cells.push({ classList: createClassList() });
    }
    tableRows.push(row);
  }
  return { rows: tableRows };
}

test('setActiveInput hides stale floating cell actions when switching cells', () => {
  const previousInput = createInput('A1');
  const nextInput = createInput('E6');
  const floatingRoot = {
    classList: createClassList(['is-visible']),
    querySelector() {
      return null;
    },
    style: {},
  };
  const app = {
    activeInput: previousInput,
    extendSelectionNav: true,
    inputs: [previousInput, nextInput],
    table: createTable(6, 5),
    floatingCellActionsInput: previousInput,
    floatingCellActionsRoot: floatingRoot,
    storage: {
      getCellDependencies() {
        return {};
      },
      resolveNamedCell() {
        return null;
      },
    },
    getRawCellValue() {
      return '';
    },
    parseAttachmentSource() {
      return null;
    },
    parseCellId(cellId) {
      if (cellId === 'A1') return { col: 1, row: 1 };
      if (cellId === 'E6') return { col: 5, row: 6 };
      return null;
    },
    setSelectionActiveCellId(cellId) {
      this.activeCellId = cellId;
    },
    syncActiveEditorValue() {},
    syncCellNameInput() {},
    syncCellFormatControl() {},
    syncCellPresentationControls() {},
    syncAIDraftLock() {},
    syncAttachButtonState() {},
    syncChannelBindingControl() {},
    syncAISpillMatrixOutline() {},
    publishUiState() {},
    updateAxisHeaderHighlight() {},
    applyDependencyHighlight() {},
  };

  setActiveInput(app, nextInput);

  assert.equal(app.floatingCellActionsInput, null);
  assert.equal(floatingRoot.classList.contains('is-visible'), false);
  assert.equal(app.activeInput, nextInput);
});
