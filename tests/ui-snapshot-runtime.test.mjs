import test from 'node:test';
import assert from 'node:assert/strict';

import { collectAppUiStateSnapshot } from '../imports/ui/metacell/runtime/ui-snapshot-runtime.js';

function makeRect(left, top, width, height) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

test('selection UI is anchored to the table surface instead of the wrap origin', () => {
  const wrapRect = makeRect(20, 40, 800, 600);
  const tableRect = makeRect(32, 88, 640, 480);
  const activeCellRect = makeRect(112, 160, 96, 24);
  const headerRect = makeRect(112, 88, 96, 24);
  const rowHeaderRect = makeRect(32, 160, 28, 24);

  const activeCell = {
    dataset: {},
    getBoundingClientRect() {
      return activeCellRect;
    },
  };
  const headerCell = {
    getBoundingClientRect() {
      return headerRect;
    },
  };
  const rowHeaderCell = {
    getBoundingClientRect() {
      return rowHeaderRect;
    },
  };

  const app = {
    getRawCellValue() { return ''; },
    activeSheetId: 'sheet-1',
    tableWrap: {
      scrollLeft: 14,
      scrollTop: 22,
      getBoundingClientRect() {
        return wrapRect;
      },
    },
    table: {
      rows: [
        { cells: [{ getBoundingClientRect: () => makeRect(32, 88, 28, 24) }, headerCell] },
        { cells: [rowHeaderCell, activeCell] },
      ],
      getBoundingClientRect() {
        return tableRect;
      },
    },
    inputById: {
      A1: { id: 'A1', parentElement: activeCell },
    },
    getSelectionActiveCellId() {
      return 'A1';
    },
    getSelectionAnchorCellId() {
      return 'A1';
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '';
    },
    parseAttachmentSource() {
      return null;
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    parseCellId(cellId) {
      if (cellId === 'A1') return { col: 1, row: 1 };
      return null;
    },
    columnIndexToLabel(index) {
      return index === 1 ? 'A' : '';
    },
    storage: {
      getCellDependencies() {
        return {};
      },
      resolveNamedCell() {
        return null;
      },
    },
  };

  const snapshot = collectAppUiStateSnapshot(app);

  assert.deepEqual(snapshot.selectionUi.surfaceRect, {
    left: 26,
    top: 70,
    width: 640,
    height: 480,
  });
  assert.deepEqual(snapshot.selectionUi.activeRect, {
    left: 80,
    top: 72,
    width: 96,
    height: 24,
  });
  assert.deepEqual(snapshot.selectionUi.headerRects.activeCols, [
    {
      left: 80,
      top: 0,
      width: 96,
      height: 24,
    },
  ]);
  assert.deepEqual(snapshot.selectionUi.headerRects.activeRows, [
    {
      left: 0,
      top: 72,
      width: 28,
      height: 24,
    },
  ]);
});

test('selection UI exposes fill drag preview relative to the table surface', () => {
  const wrapRect = makeRect(20, 40, 800, 600);
  const tableRect = makeRect(32, 88, 640, 480);
  const a1Rect = makeRect(112, 160, 96, 24);
  const b2Rect = makeRect(208, 184, 96, 24);

  const app = {
    getRawCellValue() { return ''; },
    activeSheetId: 'sheet-1',
    fillRange: {
      startCol: 1,
      endCol: 2,
      startRow: 1,
      endRow: 2,
      sourceId: 'A1',
      targetId: 'B2',
    },
    tableWrap: {
      scrollLeft: 14,
      scrollTop: 22,
      getBoundingClientRect() {
        return wrapRect;
      },
    },
    table: {
      rows: [
        {
          cells: [
            { getBoundingClientRect: () => makeRect(32, 88, 28, 24) },
            { getBoundingClientRect: () => makeRect(112, 88, 96, 24) },
            { getBoundingClientRect: () => makeRect(208, 88, 96, 24) },
          ],
        },
        {
          cells: [
            { getBoundingClientRect: () => makeRect(32, 160, 28, 24) },
            { getBoundingClientRect: () => a1Rect },
            { getBoundingClientRect: () => makeRect(208, 160, 96, 24) },
          ],
        },
        {
          cells: [
            { getBoundingClientRect: () => makeRect(32, 184, 28, 24) },
            { getBoundingClientRect: () => makeRect(112, 184, 96, 24) },
            { getBoundingClientRect: () => b2Rect },
          ],
        },
      ],
      getBoundingClientRect() {
        return tableRect;
      },
    },
    inputById: {
      A1: { id: 'A1', parentElement: { dataset: {}, getBoundingClientRect: () => a1Rect } },
    },
    getSelectionActiveCellId() {
      return 'A1';
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '';
    },
    parseAttachmentSource() {
      return null;
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    parseCellId(cellId) {
      if (cellId === 'A1') return { col: 1, row: 1 };
      return null;
    },
    columnIndexToLabel(index) {
      return index === 1 ? 'A' : index === 2 ? 'B' : '';
    },
    storage: {
      getCellDependencies() {
        return {};
      },
      resolveNamedCell() {
        return null;
      },
    },
  };

  const snapshot = collectAppUiStateSnapshot(app);

  assert.deepEqual(snapshot.selectionUi.fillRangeRect, {
    left: 80,
    top: 72,
    width: 192,
    height: 48,
  });
});

test('calculation issues UI summarizes unresolved cell run statuses', () => {
  const makeInput = (id, dataset) => ({
    id,
    parentElement: { dataset: {},
      dataset,
    },
  });
  const inputs = [
    makeInput('a1', {
      runTitle: 'Waiting for B2',
      runDetail: 'This cell will continue after B2 finishes.',
      runState: 'waiting',
      runReason: 'waiting_dependency',
      runOwnership: 'unknown',
      runRecoverable: 'false',
      runAffectedCells: 'b2, c3',
    }),
    makeInput('B2', {
      runTitle: 'No result returned',
      runDetail: 'The AI provider returned an empty response.',
      runState: 'error',
      runReason: 'empty_response',
      runOwnership: 'provider',
      runRecoverable: 'true',
    }),
    makeInput('C3', {
      runTitle: 'Resolved',
      runState: 'resolved',
    }),
    makeInput('D4', {
      runTitle: 'Idle',
      runState: 'idle',
    }),
    makeInput('A1', {
      runTitle: 'Duplicate should be ignored',
      runState: 'error',
    }),
  ];
  const app = {
    getRawCellValue() { return ''; },
    activeSheetId: 'sheet-1',
    inputs,
    getSelectionActiveCellId() {
      return '';
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getMountedInputs() {
      return inputs;
    },
  };

  const snapshot = collectAppUiStateSnapshot(app);

  assert.equal(snapshot.calculationIssuesUi.count, 2);
  assert.equal(snapshot.calculationIssuesUi.firstCellId, 'A1');
  assert.deepEqual(snapshot.calculationIssuesUi.issues, [
    {
      cellId: 'A1',
      title: 'Waiting for B2',
      detail: 'This cell will continue after B2 finishes.',
      state: 'waiting',
      reason: 'waiting_dependency',
      ownership: 'unknown',
      recoverable: false,
      affectedCells: ['B2', 'C3'],
    },
    {
      cellId: 'B2',
      title: 'No result returned',
      detail: 'The AI provider returned an empty response.',
      state: 'error',
      reason: 'empty_response',
      ownership: 'provider',
      recoverable: true,
      affectedCells: [],
    },
  ]);
});
