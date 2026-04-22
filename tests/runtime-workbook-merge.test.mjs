import test from 'node:test';
import assert from 'node:assert/strict';

import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../imports/api/sheets/runtime-workbook-merge.js';
import {
  checkAsyncCellRunCurrentForWorkbook,
  mergeWorkbookDocument,
} from '../imports/api/sheets/index.js';
import {
  buildRuntimeCellSnapshotFromRecord,
  buildWorkbookCellPatchRecordFromCell,
} from '../imports/api/sheets/cell-record-helpers.js';
import { WorkbookStorageAdapter } from '../imports/engine/workbook-storage-adapter.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';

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
  assert.deepEqual(cell.runtime, {
    value: 'runtime value',
    displayValue: 'runtime display',
    state: 'resolved',
    error: '',
  });
  assert.equal(merged.caches.DOC_CACHE, 'doc-cache');
  assert.equal(merged.caches.RUNTIME_CACHE, 'runtime-cache');
  assert.equal(merged.globals.DOC_GLOBAL, 'doc-global');
  assert.equal(merged.globals.RUNTIME_GLOBAL, 'runtime-global');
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
