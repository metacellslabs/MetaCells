import test from 'node:test';
import assert from 'node:assert/strict';

import { SpreadsheetApp } from '../imports/ui/metacell/runtime/spreadsheet-app-core.js';

function makeShiftHelper() {
  function columnLabelToIndex(label) {
    return String(label || '').split('').reduce((total, char) => {
      return total * 26 + char.toUpperCase().charCodeAt(0) - 64;
    }, 0);
  }
  function columnIndexToLabel(index) {
    var n = Math.max(1, Number(index) || 1);
    var label = '';
    while (n > 0) {
      var rem = (n - 1) % 26;
      label = String.fromCharCode(65 + rem) + label;
      n = Math.floor((n - 1) / 26);
    }
    return label;
  }
  return {
    parseCellId(cellId) {
      var match = /^\$?([A-Za-z]+)\$?([0-9]+)$/.exec(String(cellId || ''));
      if (!match) return null;
      return {
        col: columnLabelToIndex(match[1]),
        row: Number(match[2]),
      };
    },
    columnIndexToLabel: columnIndexToLabel,
    shiftFormulaReferences: SpreadsheetApp.prototype.shiftFormulaReferences,
  };
}

test('shiftFormulaReferences shifts prompt mentions by row and column', () => {
  var helper = makeShiftHelper();

  assert.equal(
    helper.shiftFormulaReferences('Draft using @A4, @@B4, and @D4:E4', 1, 0),
    'Draft using @A5, @@B5, and @D5:E5',
  );
  assert.equal(
    helper.shiftFormulaReferences('Draft using @A4 and @@B4', 0, 2),
    'Draft using @C4 and @@D4',
  );
  assert.equal(
    helper.shiftFormulaReferences('Draft using @C4 and @@D4', -1, -1),
    'Draft using @B3 and @@C3',
  );
});

test('shiftFormulaReferences keeps named AI context mentions unchanged', () => {
  var helper = makeShiftHelper();

  assert.equal(
    helper.shiftFormulaReferences('Draft using @@brief and @idea with @A4', 1, 1),
    'Draft using @@brief and @idea with @B5',
  );
});
