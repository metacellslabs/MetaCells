import assert from 'node:assert/strict';
import test from 'node:test';

import {
  highlightSelectionRange,
  startEditingCell,
} from '../imports/ui/metacell/runtime/selection-runtime.js';
import { setSelectionRangeModel } from '../imports/ui/metacell/runtime/selection-model.js';

function createClassList() {
  var classes = new Set();
  return {
    add(className) {
      classes.add(className);
    },
    remove(className) {
      classes.delete(className);
    },
    contains(className) {
      return classes.has(className);
    },
  };
}

function createCell() {
  return { classList: createClassList() };
}

function createInput(id) {
  return {
    id,
    parentElement: createCell(),
  };
}

function createTable(rowCount, colCount) {
  var rows = [];
  for (var row = 0; row <= rowCount; row++) {
    var cells = [];
    for (var col = 0; col <= colCount; col++) {
      cells.push(createCell());
    }
    rows.push({ cells });
  }
  return { rows };
}

test('highlightSelectionRange puts fill handle on range bottom-right cell', () => {
  var inputs = ['A1', 'B1', 'C1', 'A2', 'B2', 'C2'].map(createInput);
  var inputById = Object.fromEntries(inputs.map((input) => [input.id, input]));
  var app = {
    inputs,
    inputById,
    activeInput: inputById.A1,
    table: createTable(2, 3),
    parseCellId(cellId) {
      var match = /^([A-Z]+)([0-9]+)$/.exec(String(cellId || '').toUpperCase());
      if (!match) return null;
      return {
        col: match[1].charCodeAt(0) - 64,
        row: Number(match[2]),
      };
    },
  };
  setSelectionRangeModel(app, {
    startCol: 1,
    endCol: 3,
    startRow: 1,
    endRow: 2,
  });

  highlightSelectionRange(app);

  assert.equal(inputById.A1.parentElement.classList.contains('selected-range'), true);
  assert.equal(
    inputById.A1.parentElement.classList.contains('selection-fill-handle-cell'),
    false,
  );
  assert.equal(inputById.C2.parentElement.classList.contains('selected-range'), true);
  assert.equal(
    inputById.C2.parentElement.classList.contains('selection-fill-handle-cell'),
    true,
  );
});

test('startEditingCell can force the editor overlay for short or empty cells', () => {
  const input = createInput('B2');
  const calls = [];
  const app = {
    editorOverlayDismissedCellId: 'B2',
    editorOverlayForceOpenCellId: '',
    enterCellEditing(target, options) {
      calls.push({ target, options });
    },
  };

  startEditingCell(app, input, { forceOverlay: true });

  assert.equal(app.editorOverlayDismissedCellId, '');
  assert.equal(app.editorOverlayForceOpenCellId, 'B2');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, input);
  assert.deepEqual(calls[0].options, { origin: 'cell' });
});
