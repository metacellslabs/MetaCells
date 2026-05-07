import test from 'node:test';
import assert from 'node:assert/strict';

import {
  attachCalcGraphRuntimeSnapshot,
  buildCalcGraphFromWorkbook,
  buildCalcGraphRuntimeSnapshot,
  calcGraphClosureToTargetCellMap,
  diffTargetCellMaps,
  getCalcGraphDownstreamClosure,
  InMemoryCalcGraphAdapter,
  readCalcGraphRuntimeSnapshot,
  resolveCalcGraphRuntimeIndex,
} from '../imports/api/sheets/calc-graph/in-memory-calc-graph.js';

test('calc graph shadow builds downstream closure from workbook dependencies', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          B1: { source: '=A1', sourceVersion: 5 },
          C1: { source: '=B1', sourceVersion: 7 },
        },
      },
    },
    dependencyGraph: {
      byCell: {
        'sheet-1:B1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
        'sheet-1:C1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      meta: { authoritative: true },
    },
  };

  const graph = buildCalcGraphFromWorkbook(workbook);
  const closure = getCalcGraphDownstreamClosure(graph, [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
  ]);

  assert.deepEqual(Object.keys(closure).sort(), [
    'sheet-1:A1',
    'sheet-1:B1',
    'sheet-1:C1',
  ]);
  assert.deepEqual(calcGraphClosureToTargetCellMap(closure), {
    'sheet-1': { A1: true, B1: true, C1: true },
  });
  assert.equal(graph.nodes['sheet-1:B1'].sourceVersion, 5);
  assert.match(graph.nodes['sheet-1:B1'].formulaHash, /^fnv1a32:/);
  assert.match(graph.nodes['sheet-1:B1'].dependencyHash, /^fnv1a32:/);
});

test('calc graph shadow indexes named refs, channels, attachments, and generated cells', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          A2: { source: '', generatedBy: 'A1' },
        },
      },
    },
    dependencyGraph: {
      byCell: {
        'sheet-1:B1': {
          cells: [],
          namedRefs: ['price'],
          channelLabels: ['instagram'],
          attachments: [{ sheetId: 'sheet-1', cellId: 'D1' }],
        },
      },
      meta: { authoritative: true },
    },
  };

  const graph = buildCalcGraphFromWorkbook(workbook);

  assert.deepEqual(
    getCalcGraphDownstreamClosure(graph, [{ kind: 'named-ref', name: 'price' }]),
    { 'sheet-1:B1': true },
  );
  assert.deepEqual(
    getCalcGraphDownstreamClosure(graph, [{ kind: 'channel', label: 'instagram' }]),
    { 'sheet-1:B1': true },
  );
  assert.deepEqual(
    getCalcGraphDownstreamClosure(graph, [
      { kind: 'cell', sheetId: 'sheet-1', cellId: 'D1' },
    ]),
    { 'sheet-1:D1': true, 'sheet-1:B1': true },
  );
  assert.deepEqual(
    getCalcGraphDownstreamClosure(graph, [
      { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
    ]),
    { 'sheet-1:A1': true, 'sheet-1:A2': true },
  );
});

test('diffTargetCellMaps reports shadow closure mismatches', () => {
  const diff = diffTargetCellMaps(
    { 'sheet-1': { A1: true, B1: true } },
    { 'sheet-1': { A1: true, C1: true } },
  );

  assert.equal(diff.equal, false);
  assert.deepEqual(diff.onlyLeft, ['sheet-1:B1']);
  assert.deepEqual(diff.onlyRight, ['sheet-1:C1']);
});

test('InMemoryCalcGraphAdapter updates one node dependencies and replaces old edges', () => {
  const adapter = new InMemoryCalcGraphAdapter();
  adapter.rebuildGraph({
    documentId: 'doc-1',
    documentRevision: 'rev-1',
    graphRevision: '7',
    workbookData: {
      dependencyGraph: {
        byCell: {
          'sheet-1:B1': {
            cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
            namedRefs: [],
            channelLabels: [],
            attachments: [],
          },
          'sheet-1:C1': {
            cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
            namedRefs: [],
            channelLabels: [],
            attachments: [],
          },
        },
      },
    },
  });

  assert.equal(adapter.validateGraphRevision('doc-1', '7'), true);
  assert.deepEqual(
    adapter.getDownstreamClosure({
      changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    }),
    { 'sheet-1:A1': true, 'sheet-1:B1': true, 'sheet-1:C1': true },
  );

  const update = adapter.updateNodeDependencies({
    nodeKey: 'sheet-1:B1',
    sourceVersion: 2,
    formulaHash: 'formula-v2',
    dependencyHash: 'deps-v2',
    dependencies: {
      cells: [{ sheetId: 'sheet-1', cellId: 'D1' }],
      namedRefs: [],
      channelLabels: [],
      attachments: [],
    },
  });

  assert.equal(update.nodeKey, 'sheet-1:B1');
  assert.equal(adapter.validateGraphRevision('doc-1', '8'), true);
  assert.deepEqual(
    adapter.getDownstreamClosure({
      changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    }),
    { 'sheet-1:A1': true },
  );
  assert.deepEqual(
    adapter.getDownstreamClosure({
      changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'D1' }],
    }),
    { 'sheet-1:D1': true, 'sheet-1:B1': true, 'sheet-1:C1': true },
  );
  assert.equal(adapter.getGraph().nodes['sheet-1:B1'].sourceVersion, 2);
  assert.equal(adapter.getGraph().nodes['sheet-1:B1'].formulaHash, 'formula-v2');
  assert.equal(adapter.getGraph().nodes['sheet-1:C1'].dependencyCount, 1);
  assert.match(adapter.getGraph().nodes['sheet-1:C1'].dependencyHash, /^fnv1a32:/);
});

test('InMemoryCalcGraphAdapter rejects stale graph revisions', () => {
  const adapter = new InMemoryCalcGraphAdapter();
  adapter.rebuildGraph({
    documentId: 'doc-1',
    graphRevision: '3',
    workbookData: {},
  });

  assert.equal(adapter.validateGraphRevision('doc-1', '2'), false);
  assert.equal(adapter.validateGraphRevision('doc-2', '3'), false);
});

test('calc graph runtime snapshot round-trips through workbook caches', () => {
  const workbook = {
    dependencyGraph: {
      byCell: {
        'sheet-1:B1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      meta: { authoritative: true },
    },
  };
  const snapshot = buildCalcGraphRuntimeSnapshot(workbook, {
    documentId: 'doc-1',
    documentRevision: 'rev-1',
    graphRevision: '4',
  });
  const withSnapshot = attachCalcGraphRuntimeSnapshot(workbook, snapshot);

  const restored = readCalcGraphRuntimeSnapshot(withSnapshot, {
    documentId: 'doc-1',
    documentRevision: 'rev-1',
  });
  assert.equal(restored.graphRevision, '4');
  assert.deepEqual(
    calcGraphClosureToTargetCellMap(
      getCalcGraphDownstreamClosure(restored, [
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
      ]),
    ),
    { 'sheet-1': { A1: true, B1: true } },
  );
  assert.equal(
    readCalcGraphRuntimeSnapshot(withSnapshot, {
      documentId: 'doc-1',
      documentRevision: 'rev-2',
    }),
    null,
  );
});

test('calc graph runtime resolver reports stale snapshot fallback reasons', () => {
  const workbook = {
    dependencyGraph: {
      byCell: {
        'sheet-1:B1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      meta: { authoritative: true },
    },
  };
  const withSnapshot = attachCalcGraphRuntimeSnapshot(
    workbook,
    buildCalcGraphRuntimeSnapshot(workbook, {
      documentId: 'doc-1',
      documentRevision: 'rev-1',
      graphRevision: '4',
    }),
  );

  assert.equal(
    resolveCalcGraphRuntimeIndex(withSnapshot, {
      documentId: 'doc-1',
      documentRevision: 'rev-1',
    }).source,
    'runtimeSnapshot',
  );
  const stale = resolveCalcGraphRuntimeIndex(withSnapshot, {
    documentId: 'doc-1',
    documentRevision: 'rev-2',
  });
  assert.equal(stale.source, 'workbookGraphRebuild');
  assert.equal(stale.fallbackReason, 'documentRevisionMismatch');
  assert.deepEqual(
    calcGraphClosureToTargetCellMap(
      getCalcGraphDownstreamClosure(stale.graph, [
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
      ]),
    ),
    { 'sheet-1': { A1: true, B1: true } },
  );
});

test('calc graph runtime resolver rebuilds when node metadata is stale', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          B1: { source: '=A1', sourceVersion: 1 },
        },
      },
    },
    dependencyGraph: {
      byCell: {
        'sheet-1:B1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      meta: { authoritative: true },
    },
  };
  const withSnapshot = attachCalcGraphRuntimeSnapshot(
    workbook,
    buildCalcGraphRuntimeSnapshot(workbook, {
      documentId: 'doc-1',
      documentRevision: 'rev-1',
      graphRevision: '4',
    }),
  );
  const changedWorkbook = {
    ...withSnapshot,
    sheets: {
      'sheet-1': {
        cells: {
          B1: { source: '=A1+1', sourceVersion: 2 },
        },
      },
    },
  };

  const stale = resolveCalcGraphRuntimeIndex(changedWorkbook, {
    documentId: 'doc-1',
    documentRevision: 'rev-1',
  });
  assert.equal(stale.source, 'workbookGraphRebuild');
  assert.equal(stale.fallbackReason, 'nodeSourceVersionMismatch');
  assert.equal(stale.graph.nodes['sheet-1:B1'].sourceVersion, 2);
});
