import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../imports/api/sheets/runtime-workbook-merge.js';
import {
  assertRuntimeRevisionUnchangedForCompute,
  applyRuntimeWorkbookMutation,
  buildAppliedAIResultRuntimeToken,
  buildRuntimeWorkbookSnapshot,
  checkAsyncCellRunCurrentForWorkbook,
  isValidPendingAIReconcileValue,
  mergeWorkbookDocument,
  shouldAllowAIResultApplyWithMissingCurrentDependencyToken,
  Sheets,
} from '../imports/api/sheets/index.js';
import {
  buildRuntimeCellSnapshotFromRecord,
  buildWorkbookCellPatchRecordFromCell,
  hasRuntimeCellFields,
} from '../imports/api/sheets/cell-record-helpers.js';
import { buildAttachmentSourceValue, parseAttachmentSourceValue } from '../imports/api/artifacts/index.js';
import {
  decodeWorkbookDocument,
  encodeWorkbookForDocument,
} from '../imports/api/sheets/workbook-codec.js';
import { subscribeWorkbookEvents } from '../imports/api/sheets/events/events-bus.js';
import {
  attachCalcGraphRuntimeSnapshot,
  buildCalcGraphRuntimeSnapshot,
  readCalcGraphRuntimeSnapshot,
} from '../imports/api/sheets/calc-graph/in-memory-calc-graph.js';
import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { WorkbookStorageAdapter } from '../imports/engine/workbook-storage-adapter.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

test('buildRuntimeWorkbookSnapshot preserves named cells for runtime dependency checks', () => {
  const runtime = buildRuntimeWorkbookSnapshot({
    version: 1,
    namedCells: {
      metacells: { sheetId: 'sheet-1', cellId: 'A2' },
    },
    sheets: {
      'sheet-1': {
        cells: {
          A2: {
            source: 'project context',
            sourceVersion: 2,
            value: 'MetaCells project context',
            displayValue: 'MetaCells project context',
            state: 'resolved',
            computedVersion: 3,
            dependencyVersion: 2,
          },
        },
      },
    },
  });

  assert.deepEqual(runtime.namedCells, {
    metacells: { sheetId: 'sheet-1', cellId: 'A2' },
  });
  assert.equal(runtime.sheets['sheet-1'].cells.A2.value, 'MetaCells project context');
});

test('buildRuntimeWorkbookSnapshot preserves runtime CalcGraph cache only', () => {
  const workbook = {
    version: 1,
    sheets: {},
    caches: {
      calcGraph: JSON.stringify({
        documentId: 'doc-1',
        documentRevision: 'rev-1',
        graphRevision: '3',
        nodes: {},
        edges: [],
        dependenciesByNode: {},
        indexes: {},
      }),
      volatileSearch: 'must-not-persist',
    },
  };

  const runtime = buildRuntimeWorkbookSnapshot(workbook);
  assert.equal(typeof runtime.caches.calcGraph, 'string');
  assert.equal(Object.prototype.hasOwnProperty.call(runtime.caches, 'volatileSearch'), false);
  assert.equal(
    readCalcGraphRuntimeSnapshot(runtime, {
      documentId: 'doc-1',
      documentRevision: 'rev-1',
    }).graphRevision,
    '3',
  );
});

test('buildRuntimeWorkbookSnapshot preserves AI auto mode for runtime persistence', () => {
  const runtime = buildRuntimeWorkbookSnapshot({
    version: 1,
    aiMode: 'auto',
    sheets: {},
  });

  const encoded = encodeWorkbookForDocument(runtime);
  const decoded = decodeWorkbookDocument(encoded);

  assert.equal(runtime.aiMode, 'auto');
  assert.equal(decoded.aiMode, 'auto');
});

test('compute runtime revision guard rejects stale runtime persists', () => {
  assert.doesNotThrow(() =>
    assertRuntimeRevisionUnchangedForCompute(
      { runtimeUpdatedAt: new Date('2026-06-30T06:00:00.000Z') },
      '2026-06-30T06:00:00.000Z',
    ),
  );

  assert.throws(
    () =>
      assertRuntimeRevisionUnchangedForCompute(
        {
          updatedAt: new Date('2026-06-30T06:00:00.000Z'),
          runtimeUpdatedAt: new Date('2026-06-30T06:00:05.000Z'),
        },
        '2026-06-30T06:00:00.000Z',
      ),
    (error) => {
      assert.equal(error.error, 'conflict');
      assert.equal(error.details.runtimeRevision, '2026-06-30T06:00:05.000Z');
      return true;
    },
  );
});

test('pending AI cache reconcile rejects technical and prompt fallback values', () => {
  assert.equal(isValidPendingAIReconcileValue('[object Object]'), false);
  assert.equal(
    isValidPendingAIReconcileValue({
      skipped: true,
      reason: 'runtime-cell-token-superseded',
    }),
    false,
  );
  assert.equal(
    isValidPendingAIReconcileValue(
      '@@notion_pr_viral prompt echo',
      '@@notion_pr_viral prompt echo',
    ),
    false,
  );
  assert.equal(isValidPendingAIReconcileValue('(empty response)'), false);
  assert.equal(
    isValidPendingAIReconcileValue('Readable provider answer'),
    true,
  );
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook keeps runtime state but hides runtime source for non-generated cells', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              source: '=ASK("prompt")',
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
      caches: {
        DOC_CACHE: 'doc-cache',
      },
      globals: {
        DOC_GLOBAL: 'doc-global',
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              source: 'runtime-source-that-should-not-leak',
              value: 'runtime value',
              displayValue: 'runtime display',
              state: 'resolved',
              error: '',
            },
          },
        },
      },
      caches: {
        RUNTIME_CACHE: 'runtime-cache',
      },
      globals: {
        RUNTIME_GLOBAL: 'runtime-global',
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.B7;
  assert.ok(cell);
  assert.equal(cell.source, '=ASK("prompt")');
  assert.equal(cell.value, 'runtime value');
  assert.equal(cell.displayValue, 'runtime display');
  assert.equal(cell.state, 'resolved');
  assert.equal(cell.runtime?.value, 'runtime value');
  assert.equal(cell.runtime?.displayValue, 'runtime display');
  assert.equal(cell.runtime?.state, 'resolved');
  assert.equal(cell.runtime?.error, '');
  assert.equal(Object.prototype.hasOwnProperty.call(cell.runtime || {}, 'source'), false);
  assert.equal(merged.caches.DOC_CACHE, 'doc-cache');
  assert.equal(merged.caches.RUNTIME_CACHE, 'runtime-cache');
  assert.equal(merged.globals.DOC_GLOBAL, 'doc-global');
  assert.equal(merged.globals.RUNTIME_GLOBAL, 'runtime-global');
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook preserves durable formula metadata when runtime source is hidden', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            D6: {
              source: 'hello',
              sourceType: 'formula',
              meta: {
                ai: {
                  resultMode: 'value',
                },
              },
              sourceVersion: 1,
              version: 1,
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            D6: {
              value: '',
              displayValue: '',
              state: 'stale',
              sourceVersion: 1,
              computedVersion: 1,
              dependencyVersion: 1,
              sourceType: 'raw',
              meta: null,
              version: 1,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.D6;
  assert.equal(cell?.source, 'hello');
  assert.equal(cell?.sourceType, 'formula');
  assert.equal(cell?.meta?.ai?.resultMode, 'value');
  assert.equal(cell?.runtime?.state, 'stale');
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook merges runtime voice metadata without replacing durable formula metadata', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            D5: {
              source: '=call(@A6,"say hello")',
              sourceType: 'formula',
              meta: {
                ai: {
                  resultMode: 'value',
                },
              },
              sourceVersion: 2,
              version: 2,
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            D5: {
              value: 'Алло. Sekoubo. Сей хело.\n\n[Audio recording](https:...',
              displayValue: 'Алло. Sekoubo. Сей хело.\n\n[Audio recording](https:...',
              state: 'resolved',
              sourceVersion: 2,
              computedVersion: 3,
              dependencyVersion: 1,
              sourceType: 'raw',
              meta: {
                voice: {
                  callRecordingUrl: 'https://app.metacells.dev/channels/voice/recording/token',
                },
              },
              version: 1,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.D5;
  assert.equal(cell?.meta?.ai?.resultMode, 'value');
  assert.equal(
    cell?.meta?.voice?.callRecordingUrl,
    'https://app.metacells.dev/channels/voice/recording/token',
  );
  assert.equal(
    cell?.runtime?.meta?.voice?.callRecordingUrl,
    'https://app.metacells.dev/channels/voice/recording/token',
  );
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook drops stale document text refs when runtime has inline value', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: {
              source: '=ASK("old")',
              value: '',
              valuePayloadRef: { entryId: 'old-value-ref' },
              displayValue: '',
              displayValuePayloadRef: { entryId: 'old-display-ref' },
              displayShort: '#AI_ERROR: Superseded by newer AI job for the same...',
              displayTruncated: true,
              state: 'stale',
              sourceVersion: 3,
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: {
              value: '68',
              displayValue: '68',
              displayShort: '68',
              displayTruncated: false,
              state: 'resolved',
              sourceVersion: 3,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.C3;
  assert.equal(cell.value, '68');
  assert.equal(cell.displayValue, '68');
  assert.equal(cell.displayShort, '68');
  assert.equal(cell.displayTruncated, false);
  assert.equal(Object.prototype.hasOwnProperty.call(cell, 'valuePayloadRef'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(cell, 'displayValuePayloadRef'),
    false,
  );
});

test('cell patch builder drops stale text refs when inline runtime value has changed', () => {
  const patch = buildWorkbookCellPatchRecordFromCell({
    source: '=ASK("old")',
    value: '68',
    valuePayloadRef: { entryId: 'old-value-ref' },
    displayValue: '68',
    displayValuePayloadRef: { entryId: 'old-display-ref' },
    displayShort: '#AI_ERROR: Superseded by newer AI job for the same...',
    displayTruncated: true,
    state: 'resolved',
  });

  assert.equal(patch.value, '68');
  assert.equal(patch.displayValue, '68');
  assert.equal(patch.displayShort, '68');
  assert.equal(patch.displayTruncated, false);
  assert.equal(Object.prototype.hasOwnProperty.call(patch, 'valuePayloadRef'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(patch, 'displayValuePayloadRef'),
    false,
  );
});

test('cell patch builder ignores text refs for attachment-backed cells', () => {
  const attachmentSource =
    '__ATTACHMENT__:{"name":"brief.txt","content":"","contentArtifactId":"art-1"}';
  const patch = buildWorkbookCellPatchRecordFromCell({
    source: attachmentSource,
    value: 'hydrated attachment content',
    valuePayloadRef: { entryId: 'attachment-content-ref' },
    displayValue: 'hydrated attachment content',
    displayValuePayloadRef: { entryId: 'attachment-display-ref' },
    displayShort: 'hydrated attachment content',
    displayTruncated: true,
    state: 'resolved',
  });

  assert.equal(patch.value, attachmentSource);
  assert.equal(patch.displayValue, 'brief.txt');
  assert.equal(patch.displayShort, 'brief.txt');
  assert.equal(Object.prototype.hasOwnProperty.call(patch, 'valuePayloadRef'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(patch, 'displayValuePayloadRef'),
    false,
  );
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook preserves source for generated runtime cells', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: {
              source: '=IMAGE(@B7)',
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: {
              source: '__ATTACHMENT__:{"name":"generated.png","contentArtifactId":"art-1","content":"","generated":true}',
              value: '__ATTACHMENT__:{"name":"generated.png","contentArtifactId":"art-1","content":"","generated":true}',
              displayValue: 'generated.png',
              state: 'resolved',
              generatedBy: 'B7',
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.C3;
  assert.ok(cell);
  assert.match(String(cell.source || ''), /^__ATTACHMENT__:/);
  assert.equal(cell.generatedBy, 'B7');
  assert.match(String(cell.runtime?.source || ''), /^__ATTACHMENT__:/);
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook ignores stale runtime for newer sourceVersion', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: {
              source: 'new prompt',
              sourceVersion: 2,
              version: 2,
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: {
              value: 'old result',
              displayValue: 'old result',
              state: 'resolved',
              sourceVersion: 1,
              computedVersion: 4,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.C3;
  assert.equal(cell.source, 'new prompt');
  assert.equal(cell.state, 'stale');
  assert.equal(cell.value, '');
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook applies pending runtime over durable AI formula source without replacing source', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            B3: {
              source: 'industry that serves startup: @B2',
              sourceType: 'formula',
              meta: {
                ai: {
                  resultMode: 'value',
                },
              },
              sourceVersion: 2,
              version: 2,
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            B3: {
              source: '',
              sourceType: 'raw',
              meta: null,
              version: 1,
              value: '...',
              displayValue: '...',
              state: 'pending',
              sourceVersion: 2,
              computedVersion: 24,
              dependencyVersion: 14,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.B3;
  assert.equal(cell.source, 'industry that serves startup: @B2');
  assert.equal(cell.sourceType, 'formula');
  assert.deepEqual(cell.meta, { ai: { resultMode: 'value' } });
  assert.equal(cell.state, 'pending');
  assert.equal(cell.value, '...');
  assert.equal(cell.displayValue, '...');
  assert.equal(cell.computedVersion, 24);
  assert.equal(cell.dependencyVersion, 14);
  assert.equal(cell.runtime?.state, 'pending');
  assert.equal(cell.runtime?.value, '...');
  assert.equal(cell.runtime?.displayValue, '...');
  assert.equal(cell.runtime?.computedVersion, 24);
  assert.equal(cell.runtime?.dependencyVersion, 14);
  assert.equal(Object.prototype.hasOwnProperty.call(cell.runtime || {}, 'source'), false);
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook preserves empty raw pending runtime when versions match', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            B11: {
              source: 'ICP for @B1 as @marketer',
              sourceType: 'formula',
              meta: {
                ai: {
                  resultMode: 'value',
                },
              },
              sourceVersion: 1,
              version: 1,
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            B11: {
              source: '',
              sourceType: 'raw',
              meta: null,
              version: 1,
              value: '...',
              displayValue: '...',
              state: 'pending',
              sourceVersion: 1,
              computedVersion: 26,
              dependencyVersion: 17,
              dependencySignature: '{"cells":[]}',
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.B11;
  assert.equal(cell.source, 'ICP for @B1 as @marketer');
  assert.equal(cell.sourceType, 'formula');
  assert.deepEqual(cell.meta, { ai: { resultMode: 'value' } });
  assert.equal(cell.state, 'pending');
  assert.equal(cell.value, '...');
  assert.equal(cell.displayValue, '...');
  assert.equal(cell.computedVersion, 26);
  assert.equal(cell.dependencyVersion, 17);
  assert.equal(cell.dependencySignature, '{"cells":[]}');
  assert.equal(cell.runtime?.state, 'pending');
  assert.equal(cell.runtime?.value, '...');
  assert.equal(cell.runtime?.displayValue, '...');
  assert.equal(cell.runtime?.dependencySignature, '{"cells":[]}');
  assert.equal(Object.prototype.hasOwnProperty.call(cell.runtime || {}, 'source'), false);
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook ignores stale empty raw runtime over durable AI list source', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            B18: {
              source: 'list top 5 largest competitors that help @B7',
              sourceType: 'formula',
              meta: {
                ai: {
                  resultMode: 'list',
                },
              },
              sourceVersion: 4,
              version: 4,
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            B18: {
              source: '',
              sourceType: 'raw',
              meta: null,
              version: 1,
              value: '',
              displayValue: '',
              state: 'stale',
              sourceVersion: 4,
              computedVersion: 4,
              dependencyVersion: 4,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.B18;
  assert.equal(cell.source, 'list top 5 largest competitors that help @B7');
  assert.equal(cell.sourceType, 'formula');
  assert.deepEqual(cell.meta, { ai: { resultMode: 'list' } });
  assert.equal(cell.state, 'stale');
  assert.equal(cell.value, '');
  assert.equal(cell.runtime, undefined);
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook ignores stale empty raw runtime over durable formula with matching version', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            B30: {
              source: '=website(@B29)',
              sourceType: 'formula',
              sourceVersion: 1,
              version: 1,
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            B30: {
              source: '',
              sourceType: 'raw',
              meta: null,
              version: 1,
              value: '',
              displayValue: '',
              state: 'stale',
              sourceVersion: 1,
              computedVersion: 1,
              dependencyVersion: 1,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.B30;
  assert.equal(cell.source, '=website(@B29)');
  assert.equal(cell.sourceType, 'formula');
  assert.equal(cell.state, 'stale');
  assert.equal(cell.value, '');
  assert.equal(cell.runtime, undefined);
});

test('mergeRuntimeWorkbookIntoDocumentWorkbook heals legacy stale runtime snapshots with resolved output', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              source: '=@C$7',
              sourceVersion: 2,
              version: 2,
              value: '',
              displayValue: '',
              state: 'stale',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              value: '',
              displayValue: '4',
              state: 'stale',
              sourceVersion: 2,
              computedVersion: 2,
              dependencyVersion: 2,
            },
          },
        },
      },
    },
  );

  const cell = merged?.sheets?.['sheet-1']?.cells?.B7;
  assert.equal(cell?.displayValue, '4');
  assert.equal(cell?.state, 'resolved');
  assert.equal(cell?.runtime?.state, 'resolved');
});

test('buildRuntimeCellSnapshotFromRecord carries sourceVersion for runtime/source alignment', () => {
  const snapshot = buildRuntimeCellSnapshotFromRecord({
    source: 'prompt',
    sourceVersion: 7,
    value: 'answer',
    displayValue: 'answer',
    state: 'resolved',
    computedVersion: 3,
  });

  assert.equal(snapshot.sourceVersion, 7);
});

test('buildRuntimeCellSnapshotFromRecord heals legacy stale result snapshots', () => {
  const snapshot = buildRuntimeCellSnapshotFromRecord({
    source: '=@C$7',
    sourceVersion: 2,
    value: '',
    displayValue: '4',
    state: 'stale',
    computedVersion: 2,
    dependencyVersion: 2,
    dependencySignature: '',
  });

  assert.equal(snapshot.state, 'resolved');
  assert.equal(snapshot.displayValue, '4');
});

test('applyRuntimeWorkbookMutation does not publish stale patches for unchanged legacy runtime formulas', async () => {
  await connectTestDb();

  const sheetDocumentId = `runtime-mutation-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const workbook = {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    activeTabId: 'sheet-1',
    sheets: {
      'sheet-1': {
        cells: {
          A1: {
            source: '111',
            value: '111',
            displayValue: '111',
            state: 'resolved',
            sourceVersion: 1,
            computedVersion: 1,
            dependencyVersion: 1,
          },
          D5: {
            source: '=video("red dragon flying over the forest.")',
            value: '',
            displayValue: '',
            state: 'stale',
            sourceVersion: 3,
            computedVersion: 0,
            dependencyVersion: 0,
            dependencySignature: '',
          },
        },
      },
    },
  };
  const runtimeWorkbook = {
    tabs: workbook.tabs,
    activeTabId: workbook.activeTabId,
    sheets: {
      'sheet-1': {
        cells: {
          D5: {
            value:
              '__ATTACHMENT__:{"name":"d5.mp4","type":"video/mp4","content":"","contentArtifactId":"art-1","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1","previewUrl":"/artifacts/bin-1","generated":true}',
            displayValue: 'd5.mp4',
            state: 'resolved',
            sourceVersion: 3,
            computedVersion: 4,
            dependencyVersion: 4,
            dependencySignature: '{"cells":[],"namedRefs":[],"channelLabels":[],"attachments":[]}',
          },
        },
      },
    },
  };

  await Sheets.insertAsync({
    _id: sheetDocumentId,
    name: 'Runtime mutation legacy stale patch regression',
    workbook: encodeWorkbookForDocument(workbook),
    runtimeWorkbook: encodeWorkbookForDocument(runtimeWorkbook),
    createdAt: new Date('2026-04-23T00:00:00.000Z'),
    updatedAt: new Date('2026-04-23T00:00:00.000Z'),
    runtimeUpdatedAt: new Date('2026-04-23T00:00:00.000Z'),
  });

  const previousWorkbook = mergeRuntimeWorkbookIntoDocumentWorkbook(
    workbook,
    runtimeWorkbook,
  );
  const nextWorkbook = JSON.parse(JSON.stringify(previousWorkbook));
  nextWorkbook.sheets['sheet-1'].cells.A1 = {
    ...nextWorkbook.sheets['sheet-1'].cells.A1,
    source: '333',
    value: '333',
    displayValue: '333',
    state: 'resolved',
    sourceVersion: 2,
    computedVersion: 2,
    dependencyVersion: 2,
  };
  nextWorkbook.sheets['sheet-1'].cells.D5 = {
    ...nextWorkbook.sheets['sheet-1'].cells.D5,
    value: '',
    displayValue: '',
    state: 'stale',
  };
  const nextWorkbookWithCalcGraph = attachCalcGraphRuntimeSnapshot(
    nextWorkbook,
    buildCalcGraphRuntimeSnapshot(nextWorkbook, {
      documentId: sheetDocumentId,
      documentRevision: 'rev-runtime-cache',
      graphRevision: '5',
    }),
  );

  const events = [];
  const unsubscribe = subscribeWorkbookEvents((event) => {
    events.push(event);
  });

  try {
    const mutation = await applyRuntimeWorkbookMutation({
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      previousWorkbook,
      nextWorkbook: nextWorkbookWithCalcGraph,
    });

    assert.deepStrictEqual(mutation.changedCellIds, ['A1']);
    assert.equal(
      mutation.workbook?.sheets?.['sheet-1']?.cells?.D5?.state,
      'resolved',
    );
    assert.equal(
      mutation.workbook?.sheets?.['sheet-1']?.cells?.D5?.displayValue,
      'd5.mp4',
    );
    assert.equal(typeof mutation.workbook?.caches?.calcGraph, 'string');
    const persisted = await Sheets.findOneAsync(
      { _id: sheetDocumentId },
      { fields: { runtimeWorkbook: 1 } },
    );
    const persistedRuntime = decodeWorkbookDocument(persisted.runtimeWorkbook || {});
    assert.equal(typeof persistedRuntime.caches.calcGraph, 'string');

    const runtimeEvent = events.find((event) => event.type === 'workbook.runtime.updated');
    assert.ok(runtimeEvent);
    assert.deepStrictEqual(runtimeEvent.changedCellIds, ['A1']);
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        runtimeEvent.cellPatchBySheet?.['sheet-1'] || {},
        'D5',
      ),
      false,
    );
  } finally {
    unsubscribe();
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('applyRuntimeWorkbookMutation cannot persist an older dependency token', async () => {
  await connectTestDb();

  const sheetDocumentId =
    `runtime-token-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const documentWorkbook = {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    activeTabId: 'sheet-1',
    sheets: {
      'sheet-1': {
        cells: {
          D4: {
            source: 'small cat',
            sourceType: 'raw',
            sourceVersion: 4,
          },
          D7: {
            source: 'in russian: @D4',
            sourceType: 'formula',
            sourceVersion: 1,
            meta: { ai: { resultMode: 'value' } },
          },
        },
      },
    },
  };
  const latestRuntimeWorkbook = {
    tabs: documentWorkbook.tabs,
    activeTabId: documentWorkbook.activeTabId,
    sheets: {
      'sheet-1': {
        cells: {
          D7: {
            value: '...',
            displayValue: '...',
            state: 'pending',
            sourceVersion: 1,
            computedVersion: 4,
            dependencyVersion: 2,
            dependencySignature: 'D4@source:4;computed:4;dependency:4',
          },
        },
      },
    },
  };

  await Sheets.insertAsync({
    _id: sheetDocumentId,
    name: 'Runtime dependency token persistence regression',
    workbook: encodeWorkbookForDocument(documentWorkbook),
    runtimeWorkbook: encodeWorkbookForDocument(latestRuntimeWorkbook),
    createdAt: new Date('2026-07-29T00:00:00.000Z'),
    updatedAt: new Date('2026-07-29T00:00:00.000Z'),
    runtimeUpdatedAt: new Date('2026-07-29T00:00:00.000Z'),
  });

  const previousWorkbook = mergeRuntimeWorkbookIntoDocumentWorkbook(
    documentWorkbook,
    {
      ...latestRuntimeWorkbook,
      sheets: {
        'sheet-1': {
          cells: {
            D7: {
              value: 'привет',
              displayValue: 'привет',
              state: 'resolved',
              sourceVersion: 1,
              computedVersion: 3,
              dependencyVersion: 1,
              dependencySignature: 'D4@source:1;computed:2;dependency:2',
            },
          },
        },
      },
    },
  );
  const staleNextWorkbook = JSON.parse(JSON.stringify(previousWorkbook));

  try {
    await applyRuntimeWorkbookMutation({
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      previousWorkbook,
      nextWorkbook: staleNextWorkbook,
    });

    const persisted = await Sheets.findOneAsync(
      { _id: sheetDocumentId },
      { fields: { workbook: 1, runtimeWorkbook: 1 } },
    );
    const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
      persisted.workbook,
      persisted.runtimeWorkbook,
    );
    const cell = merged.sheets['sheet-1'].cells.D7;
    assert.equal(cell.state, 'pending');
    assert.equal(cell.dependencyVersion, 2);
    assert.equal(
      cell.dependencySignature,
      'D4@source:4;computed:4;dependency:4',
    );
    assert.equal(cell.displayValue, '...');
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('buildRuntimeCellSnapshotFromRecord omits default runtime noise', () => {
  const snapshot = buildRuntimeCellSnapshotFromRecord({
    source: '=ASK("prompt")',
    sourceVersion: 2,
    value: 'answer',
    displayValue: 'answer',
    displayShort: 'answer',
    displayTruncated: false,
    state: 'resolved',
    error: '',
    lastProcessedChannelEventIds: {},
    channelFeedMeta: null,
    computedVersion: 3,
    dependencyVersion: 2,
    dependencySignature: '',
  });

  assert.equal(snapshot.value, 'answer');
  assert.equal(snapshot.displayValue, 'answer');
  assert.equal(snapshot.state, 'resolved');
  assert.equal(snapshot.sourceVersion, 2);
  assert.equal(snapshot.computedVersion, 3);
  assert.equal(snapshot.dependencyVersion, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, 'displayShort'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot, 'displayTruncated'),
    false,
  );
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, 'error'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot, 'lastProcessedChannelEventIds'),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot, 'channelFeedMeta'),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot, 'dependencySignature'),
    false,
  );
});

test('buildRuntimeCellSnapshotFromRecord drops derivable empty raw runtime cells', () => {
  const cell = {
    source: '',
    sourceType: 'raw',
    value: '',
    displayValue: '',
    state: 'resolved',
    error: '',
    sourceVersion: 1,
    computedVersion: 1,
    dependencyVersion: 1,
    dependencySignature: '',
    lastProcessedChannelEventIds: {},
  };

  assert.equal(buildRuntimeCellSnapshotFromRecord(cell), null);
  assert.equal(hasRuntimeCellFields(cell), false);
});

test('buildRuntimeCellSnapshotFromRecord drops source-version-only raw attachment runtime cells', () => {
  const cell = {
    source:
      '__ATTACHMENT__:{"name":"image.jpg","type":"image/jpeg","content":"","contentArtifactId":"art-1","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1","previewUrl":"/artifacts/bin-1","pending":false,"converting":false}',
    sourceType: 'raw',
    sourceVersion: 1,
    version: 1,
  };

  assert.equal(buildRuntimeCellSnapshotFromRecord(cell), null);
  assert.equal(hasRuntimeCellFields(cell), false);
});

test('buildRuntimeCellSnapshotFromRecord keeps pending raw attachment runtime', () => {
  const snapshot = buildRuntimeCellSnapshotFromRecord({
    source:
      '__ATTACHMENT__:{"name":"brief.txt","content":"","pending":true}',
    value:
      '__ATTACHMENT__:{"name":"brief.txt","content":"","pending":true}',
    displayValue: 'brief.txt',
    state: 'pending',
    sourceVersion: 1,
    computedVersion: 1,
    dependencyVersion: 1,
  });

  assert.equal(snapshot.state, 'pending');
  assert.equal(snapshot.displayValue, 'brief.txt');
  assert.equal(hasRuntimeCellFields(snapshot), true);
});

test('checkAsyncCellRunCurrentForWorkbook rejects stale sourceVersion results', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          C3: {
            source: '=ASK("new")',
            sourceVersion: 2,
            version: 2,
          },
        },
      },
    },
  };

  const stale = checkAsyncCellRunCurrentForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'C3',
    sourceVersion: 1,
  });
  assert.equal(stale.current, false);
  assert.equal(stale.reason, 'source-version-mismatch');
  assert.equal(stale.currentSourceVersion, 2);

  const missing = checkAsyncCellRunCurrentForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'D4',
    sourceVersion: 1,
  });
  assert.equal(missing.current, false);
  assert.equal(missing.currentSourceVersion, 0);

  const current = checkAsyncCellRunCurrentForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'C3',
    sourceVersion: 2,
  });
  assert.equal(current.current, true);
});

test('checkAsyncCellRunCurrentForWorkbook accepts version drift when source text is unchanged', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          D7: {
            source: '=VIDEO("green dragon flying through the forest")',
            sourceVersion: 2,
            version: 2,
          },
        },
      },
    },
  };

  const current = checkAsyncCellRunCurrentForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'D7',
    sourceVersion: 1,
    sourceText: '=VIDEO("green dragon flying through the forest")',
  });

  assert.equal(current.current, true);
  assert.equal(current.reason, 'source-hash-match-after-version-mismatch');
  assert.equal(current.currentSourceVersion, 2);
});

test('AI result apply allows stale raw runtime with missing dependency signature', () => {
  const runCheck = {
    current: false,
    reason: 'dependency-signature-mismatch',
    expectedSourceVersion: 1,
    currentSourceVersion: 1,
    expectedSourceHash: 'same-source',
    currentSourceHash: 'same-source',
    expectedDependencyVersion: 2,
    currentDependencyVersion: 1,
    expectedDependencySignature: '{"cells":[{"cellId":"B2"}]}',
    currentDependencySignature: '',
  };

  assert.equal(
    shouldAllowAIResultApplyWithMissingCurrentDependencyToken(runCheck),
    true,
  );
});

test('AI result apply preserves the accepted dependency token after provider completion', () => {
  const acceptedSignature =
    '{"cells":[{"sheetId":"sheet-1","cellId":"D7","sourceVersion":1,"computedVersion":6,"dependencyVersion":6}]}';

  assert.deepEqual(
    buildAppliedAIResultRuntimeToken(
      {
        sourceVersion: 1,
        dependencyVersion: 9,
        dependencySignature: acceptedSignature,
      },
      {
        sourceVersion: 1,
        computedVersion: 6,
        dependencyVersion: 9,
        dependencySignature: acceptedSignature,
      },
      '',
    ),
    {
      computedVersion: 6,
      dependencyVersion: 9,
      dependencySignature: acceptedSignature,
    },
  );
});

test('AI result apply keeps a newer local dependency version for the same fingerprint', () => {
  const dependencySignature =
    '{"cells":[{"sheetId":"sheet-1","cellId":"D7","sourceVersion":1,"computedVersion":6,"dependencyVersion":6}]}';

  assert.deepEqual(
    buildAppliedAIResultRuntimeToken(
      {
        sourceVersion: 1,
        dependencyVersion: 11,
        dependencySignature,
      },
      {
        sourceVersion: 1,
        computedVersion: 5,
        dependencyVersion: 12,
        dependencySignature,
      },
    ),
    {
      computedVersion: 5,
      dependencyVersion: 12,
      dependencySignature,
    },
  );
});

test('runtime merge cannot roll a dependency token back for the same source', () => {
  const documentWorkbook = {
    sheets: {
      'sheet-1': {
        cells: {
          D7: {
            source: 'in russian: @D4',
            sourceVersion: 1,
            value: '...',
            displayValue: '...',
            state: 'pending',
            computedVersion: 4,
            dependencyVersion: 2,
            dependencySignature: 'D4@source:3;computed:4;dependency:4',
          },
        },
      },
    },
  };
  const staleRuntimeWorkbook = {
    sheets: {
      'sheet-1': {
        cells: {
          D7: {
            sourceVersion: 1,
            value: 'привет',
            displayValue: 'привет',
            state: 'resolved',
            computedVersion: 3,
            dependencyVersion: 1,
            dependencySignature: 'D4@source:1;computed:2;dependency:2',
          },
        },
      },
    },
  };

  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    documentWorkbook,
    staleRuntimeWorkbook,
  );
  const cell = merged.sheets['sheet-1'].cells.D7;

  assert.equal(cell.state, 'pending');
  assert.equal(cell.dependencyVersion, 2);
  assert.equal(
    cell.dependencySignature,
    'D4@source:3;computed:4;dependency:4',
  );
  assert.equal(cell.displayValue, '...');
});

test('runtime merge rejects a different signature at the same dependency version', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      sheets: {
        'sheet-1': {
          cells: {
            D7: {
              source: 'in russian: @D4',
              sourceVersion: 1,
              dependencyVersion: 2,
              dependencySignature: 'current-dependency',
              displayValue: 'current',
              state: 'pending',
            },
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            D7: {
              sourceVersion: 1,
              dependencyVersion: 2,
              dependencySignature: 'conflicting-dependency',
              displayValue: 'stale',
              state: 'resolved',
            },
          },
        },
      },
    },
  );

  assert.equal(
    merged.sheets['sheet-1'].cells.D7.dependencySignature,
    'current-dependency',
  );
  assert.equal(merged.sheets['sheet-1'].cells.D7.displayValue, 'current');
});

test('stale async answer for prompt A cannot overwrite prompt B', () => {
  const documentWorkbook = {
    sheets: {
      'sheet-1': {
        cells: {
          C3: {
            source: 'prompt B',
            sourceVersion: 2,
            version: 2,
            value: '',
            displayValue: '',
            state: 'stale',
          },
        },
      },
    },
  };
  const oldPromptRun = {
    sheetDocumentId: 'doc-1',
    activeSheetId: 'sheet-1',
    sourceCellId: 'C3',
    sourceVersion: 1,
  };

  const staleCheck = checkAsyncCellRunCurrentForWorkbook(
    documentWorkbook,
    oldPromptRun,
  );
  assert.equal(staleCheck.current, false);
  assert.equal(staleCheck.reason, 'source-version-mismatch');

  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(documentWorkbook, {
    sheets: {
      'sheet-1': {
        cells: {
          C3: {
            value: 'answer for prompt A',
            displayValue: 'answer for prompt A',
            state: 'resolved',
            sourceVersion: 1,
            computedVersion: 3,
          },
        },
      },
    },
  });

  const cell = merged.sheets['sheet-1'].cells.C3;
  assert.equal(cell.source, 'prompt B');
  assert.equal(cell.state, 'stale');
  assert.equal(cell.value, '');
  assert.equal(cell.displayValue, '');
});

test('FormulaEngine async queue meta carries the source cell version', () => {
  const engine = new FormulaEngine(
    {
      getCellVersionInfo(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'C5');
        return { sourceVersion: 6 };
      },
    },
    null,
    () => [],
    [],
  );

  const queueMeta = engine.buildAsyncCellQueueMeta('sheet-1', 'c5', {
    formulaKind: 'ask',
  });

  assert.equal(queueMeta.sourceCellId, 'C5');
  assert.equal(queueMeta.sourceVersion, 6);
  assert.equal(queueMeta.formulaKind, 'ask');
});

test('FormulaEngine async queue meta uses injected current run token', () => {
  const engine = new FormulaEngine(
    {
      getCellVersionInfo(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'B2');
        return {
          sourceVersion: 3,
          computedVersion: 3,
          dependencyVersion: 3,
          dependencySignature: 'old-deps',
        };
      },
    },
    null,
    () => [],
    [],
  );
  engine.buildAsyncCellRunToken = (sheetId, cellId, context) => {
    assert.equal(sheetId, 'sheet-1');
    assert.equal(cellId, 'B2');
    assert.deepEqual(context.dependencies, [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'B1' }]);
    return {
      sourceVersion: 3,
      computedVersion: 4,
      dependencyVersion: 4,
      dependencySignature: 'new-deps',
    };
  };

  const queueMeta = engine.buildAsyncCellQueueMeta('sheet-1', 'b2', {
    formulaKind: 'ask',
    dependencies: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'B1' }],
  });

  assert.equal(queueMeta.sourceCellId, 'B2');
  assert.equal(queueMeta.sourceVersion, 3);
  assert.equal(queueMeta.computedVersion, 4);
  assert.equal(queueMeta.dependencyVersion, 4);
  assert.equal(queueMeta.dependencySignature, 'new-deps');
});

test('FormulaEngine async queue meta signs transitive dependencies without expanding the job payload', () => {
  const directDependencies = [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'D7' },
  ];
  const tokenDependencies = {
    cells: [
      { sheetId: 'sheet-1', cellId: 'D7' },
      { sheetId: 'sheet-1', cellId: 'D4' },
    ],
    namedRefs: [],
    channelLabels: [],
    attachments: [],
  };
  const engine = new FormulaEngine(
    {
      getCellVersionInfo() {
        return { sourceVersion: 1 };
      },
    },
    null,
    () => [],
    [],
  );
  engine.buildAsyncCellRunToken = (_sheetId, _cellId, context) => {
    assert.deepEqual(context.dependencies, tokenDependencies);
    return {
      sourceVersion: 1,
      computedVersion: 2,
      dependencyVersion: 2,
      dependencySignature: 'full-transitive-signature',
    };
  };

  const queueMeta = engine.buildAsyncCellQueueMeta('sheet-1', 'd10', {
    formulaKind: 'list',
    dependencies: directDependencies,
    dependencyTokenDependencies: tokenDependencies,
  });

  assert.deepEqual(queueMeta.dependencies, directDependencies);
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      queueMeta,
      'dependencyTokenDependencies',
    ),
    false,
  );
  assert.equal(queueMeta.dependencySignature, 'full-transitive-signature');
});

test('FormulaEngine scopes explicit AI triggers to the requested cell', () => {
  const engine = new FormulaEngine(null, null, () => [], []);
  const triggerOptions = {
    forceRefreshAI: true,
    manualTriggerAI: true,
    aiTriggerTargetCellMap: {
      'sheet-1': {
        E7: true,
      },
    },
  };

  assert.equal(
    engine.scopeAsyncCellTriggerOptions(
      'sheet-1',
      'E7',
      triggerOptions,
    ),
    triggerOptions,
  );
  assert.deepEqual(
    engine.scopeAsyncCellTriggerOptions(
      'sheet-1',
      'D7',
      triggerOptions,
    ),
    {
      ...triggerOptions,
      forceRefreshAI: false,
      manualTriggerAI: false,
    },
  );
});

test('WorkbookStorageAdapter keeps generated runtime cells dependency-stable without persisted sourceVersion', () => {
  const merged = mergeRuntimeWorkbookIntoDocumentWorkbook(
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            D20: {
              source: '=DRIVE_SEARCH("venture")',
              state: 'resolved',
              value: 'file-id',
              computedVersion: 4,
              dependencyVersion: 2,
            },
            F18: {
              source: '=DRIVE_FILE(@D24)',
              state: 'stale',
            },
          },
        },
      },
      dependencyGraph: {
        byCell: {
          'sheet-1:F18': {
            cells: [{ sheetId: 'sheet-1', cellId: 'D24' }],
            namedRefs: [],
            channelLabels: ['google-drive'],
            attachments: [],
          },
        },
      },
    },
    {
      sheets: {
        'sheet-1': {
          cells: {
            D24: {
              source: 'generated-file-id',
              value: 'generated-file-id',
              displayValue: 'generated-file-id',
              state: 'resolved',
              generatedBy: 'D20',
              computedVersion: 1,
              dependencyVersion: 1,
            },
            F18: {
              value: '__ATTACHMENT__:{"name":"deck.pptx","contentArtifactId":"art-1","content":""}',
              displayValue: 'deck.pptx',
              state: 'resolved',
              computedVersion: 7,
              dependencyVersion: 3,
              dependencySignature:
                '{"cells":[{"sheetId":"sheet-1","cellId":"D24","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[{"label":"google-drive","eventId":""}],"attachments":[]}',
            },
          },
        },
      },
    },
  );
  const adapter = new WorkbookStorageAdapter(merged);

  assert.equal(adapter.getCellVersionInfo('sheet-1', 'D24').sourceVersion, 1);
});

test('mergeWorkbookDocument preserves generated cells omitted by client snapshots', () => {
  const merged = mergeWorkbookDocument(
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            D20: {
              source: '=DRIVE_SEARCH("venture")',
              sourceType: 'formula',
              state: 'resolved',
              value: 'file-id',
              displayValue: 'Found 1 Google Drive file',
              sourceVersion: 1,
              computedVersion: 2,
              dependencyVersion: 1,
            },
            D21: {
              source: 'file-id',
              value: 'file-id',
              displayValue: 'file-id',
              state: 'resolved',
              generatedBy: 'D20',
              sourceVersion: 1,
              computedVersion: 1,
              dependencyVersion: 1,
            },
          },
        },
      },
    },
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            D20: {
              source: '=DRIVE_SEARCH("venture")',
              sourceType: 'formula',
              state: 'resolved',
              value: 'file-id',
              displayValue: 'Found 1 Google Drive file',
              sourceVersion: 1,
              computedVersion: 2,
              dependencyVersion: 1,
            },
          },
        },
      },
    },
  );

  assert.equal(merged.sheets['sheet-1'].cells.D21.generatedBy, 'D20');
  assert.equal(merged.sheets['sheet-1'].cells.D21.value, 'file-id');
});

test('mergeWorkbookDocument ignores client cache mutations', () => {
  const merged = mergeWorkbookDocument(
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {},
        },
      },
      caches: {
        SERVER_CACHE: 'server-cache',
      },
    },
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {},
        },
      },
      caches: {
        CLIENT_CACHE: 'client-cache',
      },
    },
  );

  assert.deepStrictEqual(merged.caches, {
    SERVER_CACHE: 'server-cache',
  });
});

test('mergeWorkbookDocument ignores broken pending attachment cells from client snapshots', () => {
  const persistedSource = buildAttachmentSourceValue({
    name: 'brief.txt',
    type: 'text/plain',
    contentArtifactId: 'artifact-1',
    pending: false,
    converting: false,
  });
  const brokenPendingSource = buildAttachmentSourceValue({
    name: 'brief.txt',
    type: 'text/plain',
    statusText: 'Converting file...',
    pending: true,
    converting: true,
  });

  const mergedWithPersistedAttachment = mergeWorkbookDocument(
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              source: persistedSource,
            },
          },
        },
      },
    },
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              source: brokenPendingSource,
            },
          },
        },
      },
    },
  );

  assert.equal(
    mergedWithPersistedAttachment.sheets['sheet-1'].cells.B7.source,
    persistedSource,
  );
  assert.equal(
    parseAttachmentSourceValue(
      mergedWithPersistedAttachment.sheets['sheet-1'].cells.B7.source,
    )?.pending,
    false,
  );

  const mergedWithoutPersistedAttachment = mergeWorkbookDocument(
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {},
        },
      },
    },
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            B7: {
              source: brokenPendingSource,
            },
          },
        },
      },
    },
  );

  assert.equal(mergedWithoutPersistedAttachment.sheets['sheet-1'].cells.B7, undefined);
});

test('mergeWorkbookDocument can preserve server runtime over stale pending client attachment', () => {
  const persistedSource = buildAttachmentSourceValue({
    name: 'website.html',
    type: 'text/html; charset=utf-8',
    contentArtifactId: 'artifact-website-1',
    generated: true,
    generatedAs: 'WEBSITE',
  });
  const stalePendingSource = buildAttachmentSourceValue({
    name: 'website.html',
    type: 'text/html; charset=utf-8',
    generated: true,
    generatedAs: 'WEBSITE',
    pending: true,
    statusText: 'Generating website...',
    startedAt: '2026-05-20T16:00:00.000Z',
  });

  const merged = mergeWorkbookDocument(
    {
      aiMode: 'manual',
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            D13: {
              source: '=web("ai consultancy agency")',
              value: persistedSource,
              displayValue: 'WEBSITE',
              state: 'resolved',
            },
          },
        },
      },
    },
    {
      aiMode: 'auto',
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            D13: {
              source: '=web("ai consultancy agency")',
              value: stalePendingSource,
              displayValue: 'WEBSITE',
              state: 'pending',
            },
          },
        },
      },
    },
    {
      preservePersistedAiMode: true,
      preserveResolvedRuntimeCells: true,
    },
  );

  const mergedCell = merged.sheets['sheet-1'].cells.D13;
  assert.equal(merged.aiMode, 'manual');
  assert.equal(mergedCell.state, 'resolved');
  assert.equal(mergedCell.value, persistedSource);
});

test('mergeWorkbookDocument drops generated AI spill cells after source mode changes to value', () => {
  const persistedWorkbook = {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {
          B4: {
            source: 'invoices to pay',
            sourceType: 'formula',
            state: 'resolved',
            value: 'invoices to pay',
            displayValue: 'invoices to pay',
            sourceVersion: 1,
            computedVersion: 1,
            dependencyVersion: 1,
            meta: { ai: { resultMode: 'table' } },
          },
          B5: {
            source: 'Invoice A',
            value: 'Invoice A',
            displayValue: 'Invoice A',
            state: 'resolved',
            generatedBy: 'B4',
            sourceVersion: 1,
            computedVersion: 1,
            dependencyVersion: 1,
          },
        },
      },
    },
  };
  const merged = mergeWorkbookDocument(persistedWorkbook, {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {
          B4: {
            ...persistedWorkbook.sheets['sheet-1'].cells.B4,
            meta: { ai: { resultMode: 'value' } },
          },
          B5: {
            ...persistedWorkbook.sheets['sheet-1'].cells.B5,
          },
        },
      },
    },
  });

  assert.equal(merged.sheets['sheet-1'].cells.B4.meta.ai.resultMode, 'value');
  assert.equal(merged.sheets['sheet-1'].cells.B5, undefined);
});

test('WorkbookStorageAdapter clears generated AI spill cells when source mode changes to value', () => {
  const adapter = new WorkbookStorageAdapter({
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {},
      },
    },
  });

  adapter.setCellSource('sheet-1', 'B4', 'invoices to pay', {
    ai: { resultMode: 'table' },
  });
  adapter.setCellSource('sheet-1', 'B5', 'Invoice A', { generatedBy: 'B4' });
  adapter.setCellSource('sheet-1', 'C5', 'Invoice B', { generatedBy: 'B5' });

  assert.deepEqual(adapter.listGeneratedCellsBySource('sheet-1', 'B4'), ['B5']);
  adapter.setCellMeta('sheet-1', 'B4', { ai: { resultMode: 'value' } });

  assert.deepEqual(adapter.listGeneratedCellsBySource('sheet-1', 'B4'), []);
  assert.equal(adapter.getCellRecord('sheet-1', 'B5'), null);
  assert.equal(adapter.getCellRecord('sheet-1', 'C5'), null);
  assert.equal(adapter.getCellMeta('sheet-1', 'B4').ai.resultMode, 'value');
});

test('WorkbookStorageAdapter preserves AI result mode on empty source cells', () => {
  const adapter = new WorkbookStorageAdapter({
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {},
      },
    },
  });

  adapter.setCellSource('sheet-1', 'B4', '', {
    ai: { resultMode: 'value' },
  });

  const cell = adapter.getCellRecord('sheet-1', 'B4');
  assert.equal(cell?.source, '');
  assert.equal(cell?.sourceType, 'formula');
  assert.equal(cell?.meta?.ai?.resultMode, 'value');
});

test('WorkbookStorageAdapter preserves graph cell title metadata', () => {
  const adapter = new WorkbookStorageAdapter({
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {},
      },
    },
  });

  adapter.setCellSource('sheet-1', 'B4', 'Summarize @A1', {
    ai: { resultMode: 'value' },
  });
  adapter.setCellMeta('sheet-1', 'B4', {
    graph: {
      title: 'Customer Summary',
      titleSource: 'manual',
      titleUpdatedAt: '2026-06-15T12:00:00.000Z',
    },
  });

  assert.deepEqual(adapter.getCellMeta('sheet-1', 'B4'), {
    ai: { resultMode: 'value' },
    graph: {
      title: 'Customer Summary',
      titleSource: 'manual',
      titleUpdatedAt: '2026-06-15T12:00:00.000Z',
    },
  });
});

test('WorkbookStorageAdapter prunes old generated AI spill cells on load', () => {
  const adapter = new WorkbookStorageAdapter(
    {
      tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      sheets: {
        'sheet-1': {
          cells: {
            B4: {
              source: 'invoices to pay',
              sourceType: 'formula',
              state: 'resolved',
              value: 'single answer',
              displayValue: 'single answer',
              meta: { ai: { resultMode: 'value' } },
            },
            B5: {
              source: 'Invoice A',
              value: 'Invoice A',
              displayValue: 'Invoice A',
              state: 'resolved',
              generatedBy: 'B4',
            },
          },
        },
      },
    },
    { pruneStaleGeneratedCells: true },
  );

  assert.equal(adapter.getCellRecord('sheet-1', 'B5'), null);
  assert.equal(adapter.getCellMeta('sheet-1', 'B4').ai.resultMode, 'value');
});
