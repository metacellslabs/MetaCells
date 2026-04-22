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
      A1: { id: 'A1', parentElement: { getBoundingClientRect: () => a1Rect } },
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
