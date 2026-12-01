import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import {
  applyClientWorkbookPatch,
  buildClientWorkbookPatch,
  buildClientWorkbookSnapshot,
  decodeWorkbookDocument,
} from '../imports/api/sheets/workbook-codec.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

function buildWorkbookFixture() {
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.namedCells = {
    title: { sheetId: 'sheet-1', cellId: 'A1' },
  };
  workbook.sheets = {
    'sheet-1': {
      cells: {
        A1: {
          source: 'hello',
          value: 'hello',
          displayValue: 'hello',
          state: 'resolved',
        },
        B2: {
          source: '42',
          value: '42',
          displayValue: '42',
          state: 'resolved',
        },
      },
      columnWidths: { 1: '120' },
      rowHeights: { 2: '44' },
      reportContent: '',
    },
  };
  workbook.caches = {
    AI_CACHE_TEST: 'cached-value',
  };
  return workbook;
}

test('client workbook patch roundtrip preserves document edits and deletions', () => {
  const previousWorkbook = buildWorkbookFixture();
  const nextWorkbook = buildWorkbookFixture();

  nextWorkbook.sheets['sheet-1'].cells.A1 = {
    ...nextWorkbook.sheets['sheet-1'].cells.A1,
    meta: { locked: true },
    bold: true,
    format: 'number',
  };
  delete nextWorkbook.sheets['sheet-1'].cells.B2;
  nextWorkbook.sheets['sheet-1'].columnWidths = { 1: '180' };
  nextWorkbook.sheets['sheet-1'].rowHeights = {};
  nextWorkbook.sheets['sheet-1'].reportContent = '<p>patched</p>';
  nextWorkbook.caches = {};

  const result = buildClientWorkbookPatch(nextWorkbook, previousWorkbook);

  assert.equal(result.hasChanges, true);
  assert.equal(
    Object.prototype.hasOwnProperty.call(result.patch || {}, 'caches'),
    false,
  );

  const applied = applyClientWorkbookPatch(previousWorkbook, result.patch);
  assert.deepStrictEqual(applied, buildClientWorkbookSnapshot(nextWorkbook));
  assert.deepStrictEqual(applied.caches || {}, {});
});

test('client workbook patch roundtrip preserves AI mode on empty source cells', () => {
  const previousWorkbook = createEmptyWorkbook();
  previousWorkbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  previousWorkbook.activeTabId = 'sheet-1';
  previousWorkbook.sheets = {
    'sheet-1': {
      cells: {},
      columnWidths: {},
      rowHeights: {},
      reportContent: '',
    },
  };
  const nextWorkbook = createEmptyWorkbook();
  nextWorkbook.tabs = previousWorkbook.tabs;
  nextWorkbook.activeTabId = previousWorkbook.activeTabId;
  nextWorkbook.sheets = {
    'sheet-1': {
      cells: {
        A1: {
          source: '',
          meta: { ai: { resultMode: 'value' } },
        },
      },
      columnWidths: {},
      rowHeights: {},
      reportContent: '',
    },
  };

  const result = buildClientWorkbookPatch(nextWorkbook, previousWorkbook);
  assert.equal(result.hasChanges, true);

  const applied = applyClientWorkbookPatch(previousWorkbook, result.patch);
  const cell = applied.sheets['sheet-1'].cells.A1;
  assert.equal(cell.source, '');
  assert.equal(cell.sourceType, 'formula');
  assert.equal(cell.meta.ai.resultMode, 'value');
  assert.deepStrictEqual(applied, buildClientWorkbookSnapshot(nextWorkbook));
});

test('sheets.saveWorkbook accepts client workbook patches', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Workbook client patch save',
  );

  try {
    const previousWorkbook = buildWorkbookFixture();
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, previousWorkbook);

    const savedBefore = await invokeMethod('sheets.one', sheetDocumentId);
    const nextWorkbook = buildWorkbookFixture();
    nextWorkbook.sheets['sheet-1'].cells.A1 = {
      source: 'world',
      value: 'world',
      displayValue: 'world',
      state: 'resolved',
      meta: { locked: true },
      italic: true,
      fontFamily: 'mono',
    };
    delete nextWorkbook.sheets['sheet-1'].cells.B2;

    const patch = buildClientWorkbookPatch(nextWorkbook, previousWorkbook);
    assert.equal(patch.hasChanges, true);

    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, {}, {
      expectedRevision: String(savedBefore?.documentRevision || ''),
      clientWorkbookPatch: patch.patch,
    });

    const savedAfter = await invokeMethod('sheets.one', sheetDocumentId);
    const decoded = decodeWorkbookDocument(savedAfter?.workbook || {});
    const cellA1 = decoded?.sheets?.['sheet-1']?.cells?.A1 || null;
    const cellB2 = decoded?.sheets?.['sheet-1']?.cells?.B2 || null;

    assert.equal(String(cellA1?.source || ''), 'world');
    assert.equal(cellA1?.meta?.locked, true);
    assert.equal(cellA1?.italic, true);
    assert.equal(cellA1?.fontFamily, 'mono');
    assert.equal(cellB2, null);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('sheets.saveWorkbook strips runtime mirrors from persisted document workbook', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Workbook document compaction',
  );

  try {
    const workbook = createEmptyWorkbook();
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    workbook.activeTabId = 'sheet-1';
    workbook.sheets = {
      'sheet-1': {
        cells: {
          A1: {
            source: 'hello',
            value: 'hello',
            displayValue: 'hello',
            state: 'resolved',
            sourceVersion: 3,
            computedVersion: 3,
            dependencyVersion: 3,
            dependencySignature: '',
          },
          B2: {
            source: '=ASK("demo")',
            value: 'stale answer',
            displayValue: 'stale answer',
            state: 'resolved',
            error: '',
            sourceVersion: 2,
            computedVersion: 7,
            dependencyVersion: 5,
            dependencySignature: '{"cells":[]}',
          },
        },
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      },
    };

    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

    const rawSheetDocument = await Sheets.findOneAsync({ _id: sheetDocumentId });
    const rawA1 = rawSheetDocument?.workbook?.sheets?.['sheet-1']?.cells?.A1 || null;
    const rawB2 = rawSheetDocument?.workbook?.sheets?.['sheet-1']?.cells?.B2 || null;

    assert.equal(Object.prototype.hasOwnProperty.call(rawA1 || {}, 'value'), false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawA1 || {}, 'displayValue'),
      false,
    );
    assert.equal(Object.prototype.hasOwnProperty.call(rawA1 || {}, 'state'), false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawA1 || {}, 'computedVersion'),
      false,
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawA1 || {}, 'dependencyVersion'),
      false,
    );

    assert.equal(Object.prototype.hasOwnProperty.call(rawB2 || {}, 'value'), false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawB2 || {}, 'displayValue'),
      false,
    );
    assert.equal(Object.prototype.hasOwnProperty.call(rawB2 || {}, 'state'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawB2 || {}, 'error'), false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawB2 || {}, 'computedVersion'),
      false,
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawB2 || {}, 'dependencyVersion'),
      false,
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawB2 || {}, 'dependencySignature'),
      false,
    );

    const decodedWorkbook = decodeWorkbookDocument(rawSheetDocument?.workbook || {});
    const decodedA1 = decodedWorkbook?.sheets?.['sheet-1']?.cells?.A1 || null;
    const decodedB2 = decodedWorkbook?.sheets?.['sheet-1']?.cells?.B2 || null;

    assert.equal(decodedA1?.value, 'hello');
    assert.equal(decodedA1?.displayValue, 'hello');
    assert.equal(decodedA1?.state, 'resolved');
    assert.equal(decodedA1?.computedVersion, 3);
    assert.equal(decodedA1?.dependencyVersion, 3);

    assert.equal(decodedB2?.value, '');
    assert.equal(decodedB2?.displayValue, '');
    assert.equal(decodedB2?.state, 'stale');
    assert.equal(decodedB2?.computedVersion, 0);
    assert.equal(decodedB2?.dependencyVersion, 0);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('normalizing legacy document results preserves values in the runtime store across repeated reads', async () => {
  await connectTestDb();
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = { 'sheet-1': { cells: {
    A1: { source: '=6*7', sourceType: 'formula', sourceVersion: 1,
      value: '42', displayValue: '42', state: 'resolved', computedVersion: 1, dependencyVersion: 1 },
  } } };
  const sheetId = await Sheets.insertAsync({ name: 'Legacy normalization regression', workbook, createdAt: new Date(), updatedAt: new Date() });
  try {
    for (let read = 0; read < 2; read += 1) {
      const response = await invokeMethod('sheets.one', sheetId);
      assert.equal(response.workbook.sheets['sheet-1'].cells.A1.value, '42');
      const stored = await Sheets.findOneAsync(sheetId);
      assert.equal(Object.hasOwn(stored.workbook.sheets['sheet-1'].cells.A1, 'value'), false);
      assert.equal(stored.runtimeWorkbook.sheets['sheet-1'].cells.A1.value, '42');
    }
  } finally {
    await Sheets.removeAsync(sheetId);
  }
});
