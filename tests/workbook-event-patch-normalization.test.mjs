import test from 'node:test';
import assert from 'node:assert/strict';

import {
  publishWorkbookEvent,
  subscribeWorkbookEvents,
} from '../imports/api/sheets/events/events-bus.js';
import {
  buildWorkbookCellPatchRecordFromCell,
} from '../imports/api/sheets/cell-record-helpers.js';

test('runtime-only workbook event patch does not synthesize an empty source', () => {
  const events = [];
  const unsubscribe = subscribeWorkbookEvents((event) => {
    events.push(event);
  });

  try {
    const normalized = publishWorkbookEvent({
      type: 'workbook.ai.completed',
      sheetDocumentId: 'doc-runtime-only-source',
      activeSheetId: 'sheet-1',
      cellPatchBySheet: {
        'sheet-1': {
          F22: {
            source: '',
            value: '355',
            displayValue: '355',
            displayShort: '355',
            state: 'resolved',
            sourceVersion: 3,
          },
        },
      },
    });

    assert.equal(events.length, 1);
    const patch = normalized.cellPatchBySheet['sheet-1'].F22;
    assert.equal(Object.prototype.hasOwnProperty.call(patch, 'source'), false);
    assert.equal(patch.value, '355');
    assert.equal(patch.displayValue, '355');
    assert.equal(patch.displayShort, '355');
    assert.equal(patch.state, 'resolved');
    assert.equal(patch.sourceVersion, 3);
  } finally {
    unsubscribe();
  }
});

test('generated workbook event patch keeps its source field', () => {
  const normalized = publishWorkbookEvent({
    type: 'workbook.attachment.completed',
    sheetDocumentId: 'doc-generated-source',
    activeSheetId: 'sheet-1',
    cellPatchBySheet: {
      'sheet-1': {
        B2: {
          source: '__ATTACHMENT__:{"name":"demo.txt","content":""}',
          generatedBy: 'A1',
          value: '__ATTACHMENT__:{"name":"demo.txt","content":""}',
          displayValue: 'demo.txt',
          state: 'resolved',
        },
      },
    },
  });

  const patch = normalized.cellPatchBySheet['sheet-1'].B2;
  assert.equal(patch.source, '__ATTACHMENT__:{"name":"demo.txt","content":""}');
  assert.equal(patch.generatedBy, 'A1');
});

test('workbook event patch does not synthesize optional display fields', () => {
  const normalized = publishWorkbookEvent({
    type: 'workbook.ai.completed',
    sheetDocumentId: 'doc-display-fields',
    activeSheetId: 'sheet-1',
    cellPatchBySheet: {
      'sheet-1': {
        C3: {
          value: 'short answer',
          displayValue: 'short answer',
          state: 'resolved',
        },
      },
    },
  });

  const patch = normalized.cellPatchBySheet['sheet-1'].C3;
  assert.equal(
    Object.prototype.hasOwnProperty.call(patch, 'displayShort'),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(patch, 'displayTruncated'),
    false,
  );
});

test('workbook cell patch records include runtime version metadata', () => {
  const patch = buildWorkbookCellPatchRecordFromCell({
    source: '44+22',
    sourceType: 'formula',
    value: '...',
    displayValue: '...',
    displayShort: '...',
    state: 'pending',
    sourceVersion: 9,
    computedVersion: 4,
    dependencyVersion: 3,
    dependencySignature: '{"cells":[]}',
    runtime: {
      value: '...',
      displayValue: '...',
      state: 'pending',
      computedVersion: 4,
      dependencyVersion: 3,
      dependencySignature: '{"cells":[]}',
    },
  });

  assert.equal(patch.sourceVersion, 9);
  assert.equal(patch.computedVersion, 4);
  assert.equal(patch.dependencyVersion, 3);
  assert.equal(patch.dependencySignature, '{"cells":[]}');
});
