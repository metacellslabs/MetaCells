import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import { parseAttachmentSourceValue } from '../imports/api/artifacts/index.js';
import { serializeAttachmentSource } from '../imports/ui/metacell/runtime/index.js';
import {
  clearAttachmentToPlaceholder,
  startAttachmentSelectionFromSource,
} from '../imports/ui/metacell/runtime/attachment-selection-facade.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('serializeAttachmentSource preserves pending attachment request metadata', () => {
  const source = serializeAttachmentSource({
    name: 'report.pdf',
    type: 'application/pdf',
    statusText: 'Converting file...',
    startedAt: '2026-04-23T08:00:00.000Z',
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'b2',
    attachmentRequestId: 'req-1',
    pending: true,
    converting: true,
  });
  const attachment = parseAttachmentSourceValue(source);

  assert.equal(attachment?.startedAt, '2026-04-23T08:00:00.000Z');
  assert.equal(attachment?.attachmentRequestId, 'req-1');
  assert.equal(attachment?.cellId, 'B2');
  assert.equal(attachment?.pending, true);
  assert.equal(attachment?.converting, true);
});

test('startAttachmentSelectionFromSource seeds pending attachment metadata before upload', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const fakeInput = {
    value: '',
    files: [],
    clickCalled: false,
    addEventListener() {},
    click() {
      this.clickCalled = true;
    },
  };
  let appliedRawValue = '';

  globalThis.document = {
    querySelector(selector) {
      return selector === '#attach-file-input' ? fakeInput : null;
    },
  };
  globalThis.window = {
    __metacellsAttachmentFocusRestoreBound: false,
    addEventListener() {},
    setTimeout,
  };

  try {
    const app = {
      sheetDocumentId: 'doc-1',
      pendingAttachmentContext: null,
      pendingAttachmentPickerState: null,
      storage: {
        getCellValue() {
          return '';
        },
      },
      buildAttachmentSource: serializeAttachmentSource,
      applyRawCellUpdate(_sheetId, _cellId, rawValue) {
        appliedRawValue = String(rawValue || '');
      },
    };

    const started = startAttachmentSelectionFromSource(app, {
      sheetId: 'sheet-1',
      cellId: 'B2',
      previousValue: '',
      attachmentRequestId: 'req-selection-1',
    });
    const pendingAttachment = parseAttachmentSourceValue(appliedRawValue);

    assert.equal(started, true);
    assert.equal(fakeInput.clickCalled, true);
    assert.equal(app.pendingAttachmentContext?.attachmentRequestId, 'req-selection-1');
    assert.ok(String(app.pendingAttachmentContext?.startedAt || '').trim());
    assert.equal(pendingAttachment?.attachmentRequestId, 'req-selection-1');
    assert.equal(
      pendingAttachment?.startedAt,
      app.pendingAttachmentContext?.startedAt,
    );
    assert.equal(pendingAttachment?.sheetDocumentId, 'doc-1');
    assert.equal(pendingAttachment?.sheetId, 'sheet-1');
    assert.equal(pendingAttachment?.cellId, 'B2');
    assert.equal(pendingAttachment?.pending, true);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('clearAttachmentToPlaceholder recomputes formulas that mention the cleared attachment', () => {
  const rawUpdates = [];
  const computeCalls = [];
  const app = {
    buildAttachmentSource: serializeAttachmentSource,
    applyRawCellUpdate(sheetId, cellId, rawValue) {
      rawUpdates.push({ sheetId, cellId, rawValue });
    },
    computeAll(options) {
      computeCalls.push(options);
    },
    getTransitiveDependentSourceKeysForCell(sheetId, cellId) {
      if (sheetId === 'sheet-1' && cellId === 'E8') return ['sheet-1:F8'];
      return [];
    },
  };

  const cleared = clearAttachmentToPlaceholder(app, {
    sheetId: 'sheet-1',
    cellId: 'E8',
    clearComputed: true,
    renderMode: 'sheet',
  });

  assert.equal(cleared, true);
  assert.equal(rawUpdates.length, 1);
  assert.equal(rawUpdates[0].sheetId, 'sheet-1');
  assert.equal(rawUpdates[0].cellId, 'E8');
  const attachment = parseAttachmentSourceValue(rawUpdates[0].rawValue);
  assert.equal(attachment?.content, '');
  assert.equal(attachment?.contentArtifactId, '');
  assert.equal(attachment?.pending, false);

  assert.equal(computeCalls.length, 1);
  assert.deepEqual(computeCalls[0].targetCellIds, ['E8', 'F8']);
  assert.equal(computeCalls[0].computeReason, 'attachment-clear');
  assert.equal(computeCalls[0].bypassPendingEdit, true);
  assert.equal(computeCalls[0].skipExpectedRevision, true);
});

test('sheets.saveWorkbook preserves pending attachment startedAt and request id in persisted workbook', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Pending attachment metadata persistence',
  );

  try {
    const workbook = createEmptyWorkbook();
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    workbook.activeTabId = 'sheet-1';
    workbook.sheets = {
      'sheet-1': {
        cells: {
          A1: {
            source: serializeAttachmentSource({
              name: 'report.pdf',
              type: 'application/pdf',
              statusText: 'Converting file...',
              startedAt: '2026-04-23T08:00:00.000Z',
              sheetDocumentId,
              sheetId: 'sheet-1',
              cellId: 'A1',
              attachmentRequestId: 'req-persist-1',
              pending: true,
              converting: true,
            }),
          },
        },
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      },
    };

    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

    const rawSheetDocument = await Sheets.findOneAsync({ _id: sheetDocumentId });
    const rawSource =
      rawSheetDocument?.workbook?.sheets?.['sheet-1']?.cells?.A1?.source || '';
    const attachment = parseAttachmentSourceValue(rawSource);

    assert.equal(attachment?.startedAt, '2026-04-23T08:00:00.000Z');
    assert.equal(attachment?.attachmentRequestId, 'req-persist-1');
    assert.equal(attachment?.sheetDocumentId, sheetDocumentId);
    assert.equal(attachment?.sheetId, 'sheet-1');
    assert.equal(attachment?.cellId, 'A1');
    assert.equal(attachment?.pending, true);
    assert.equal(attachment?.converting, true);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('sheets.saveWorkbook drops broken pending attachment without startedAt and request id', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Broken pending attachment cleanup',
  );

  try {
    const workbook = createEmptyWorkbook();
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    workbook.activeTabId = 'sheet-1';
    workbook.sheets = {
      'sheet-1': {
        cells: {
          A1: {
            source: serializeAttachmentSource({
              name: 'report.pdf',
              type: 'application/pdf',
              statusText: 'Converting file...',
              pending: true,
              converting: true,
            }),
          },
        },
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      },
    };

    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

    const rawSheetDocument = await Sheets.findOneAsync({ _id: sheetDocumentId });
    const persistedCell =
      rawSheetDocument?.workbook?.sheets?.['sheet-1']?.cells?.A1 || null;

    assert.equal(persistedCell, null);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});
