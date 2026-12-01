import test from 'node:test';
import assert from 'node:assert/strict';

import { rebuildWorkbookDependencyGraph } from '../imports/api/sheets/server/compute.js';
import { WorkbookStorageAdapter } from '../imports/engine/workbook-storage-adapter.js';

function createWorkbook(cellCount = 2000) {
  const cells = {};
  for (let rowIndex = 1; rowIndex <= cellCount; rowIndex += 1) {
    cells[`A${rowIndex}`] = {
      source: String(rowIndex),
      value: String(rowIndex),
      displayValue: String(rowIndex),
      state: 'resolved',
    };
  }
  cells.B1 = { source: '=A1' };
  cells.B2 = { source: '=A2+A3' };
  return {
    version: 1,
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    activeTabId: 'sheet-1',
    namedCells: {},
    sheets: {
      'sheet-1': {
        cells,
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      },
    },
    dependencyGraph: {
      byCell: {
        'sheet-1:Z99': {
          cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      meta: { authoritative: false },
    },
    caches: {},
    globals: {},
  };
}

test('clearing a cell without dependencies is a constant-time no-op', () => {
  const storage = new WorkbookStorageAdapter(createWorkbook(1));
  let reverseRebuildCount = 0;
  storage.rebuildReverseDependencyGraph = () => {
    reverseRebuildCount += 1;
  };

  assert.equal(storage.clearCellDependencies('sheet-1', 'A1'), false);
  assert.equal(reverseRebuildCount, 0);
});

test('workbook graph repair replaces the graph and rebuilds reverse indexes once', () => {
  const originalRebuild =
    WorkbookStorageAdapter.prototype.rebuildReverseDependencyGraph;
  let reverseRebuildCount = 0;
  WorkbookStorageAdapter.prototype.rebuildReverseDependencyGraph = function () {
    reverseRebuildCount += 1;
    return originalRebuild.call(this);
  };

  try {
    const rebuilt = rebuildWorkbookDependencyGraph(createWorkbook());
    const graph = rebuilt.dependencyGraph;

    assert.equal(reverseRebuildCount, 1);
    assert.equal(graph.byCell['sheet-1:Z99'], undefined);
    assert.deepEqual(graph.byCell['sheet-1:B1'].cells, [
      { sheetId: 'sheet-1', cellId: 'A1' },
    ]);
    assert.deepEqual(graph.byCell['sheet-1:B2'].cells, [
      { sheetId: 'sheet-1', cellId: 'A2' },
      { sheetId: 'sheet-1', cellId: 'A3' },
    ]);
    assert.deepEqual(graph.dependentsByCell['sheet-1:A1'], ['sheet-1:B1']);
    assert.deepEqual(graph.dependentsByCell['sheet-1:A2'], ['sheet-1:B2']);
    assert.equal(graph.meta.authoritative, true);
  } finally {
    WorkbookStorageAdapter.prototype.rebuildReverseDependencyGraph =
      originalRebuild;
  }
});
