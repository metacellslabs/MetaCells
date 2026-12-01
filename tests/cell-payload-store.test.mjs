import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  createEmptyWorkbook,
  WorkbookStorageAdapter,
} from '../imports/engine/workbook-storage-adapter.js';
import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../imports/api/artifacts/index.js';
import {
  compactWorkbookCellRecordPayload,
  getWorkbookCellTextFieldHydrated,
  hydrateWorkbookCellRecordPayload,
  getWorkbookCellRecordHydrated,
  setWorkbookCellSourceCompact,
} from '../imports/api/sheets/cell-payload-store.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

test('setWorkbookCellSourceCompact externalizes inline attachment content at cell-write boundary', async () => {
  await connectTestDb();

  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B7: {
          source: '',
          value: '',
          displayValue: '',
          state: '',
        },
      },
    },
  };

  await setWorkbookCellSourceCompact(
    workbook,
    'sheet-1',
    'B7',
    buildAttachmentSourceValue({
      name: 'brief.txt',
      type: 'text/plain',
      content: 'externalize me'.repeat(128),
    }),
    {
      sheetDocumentId: 'sheet-doc-1',
      scope: 'runtime-workbook',
    },
  );

  const storedCell = workbook.sheets['sheet-1'].cells.B7;
  const compactAttachment = parseAttachmentSourceValue(storedCell.source || '');
  assert.ok(compactAttachment);
  assert.equal(String(compactAttachment.content || ''), '');
  assert.match(
    String(compactAttachment.contentArtifactId || ''),
    /^[0-9a-f-]{36}$/i,
  );

  const hydratedCell = await getWorkbookCellRecordHydrated(
    workbook,
    'sheet-1',
    'B7',
  );
  const hydratedAttachment = parseAttachmentSourceValue(
    hydratedCell && hydratedCell.source ? hydratedCell.source : '',
  );
  assert.ok(hydratedAttachment);
  assert.equal(
    String(hydratedAttachment.content || '').includes('externalize me'),
    true,
  );
});

test('compactWorkbookCellRecordPayload keeps displayShort inline and hydrates long text on demand', async () => {
  await connectTestDb();

  const longDisplay = 'Answer '.repeat(20);
  const compactCell = await compactWorkbookCellRecordPayload(
    {
      source: '=ASK("long")',
      value: longDisplay,
      displayValue: longDisplay,
      state: 'resolved',
    },
    {
      sheetDocumentId: 'sheet-doc-display-short',
      sheetId: 'sheet-1',
      cellId: 'C7',
      scope: 'runtime-workbook',
    },
  );

  assert.equal(compactCell.displayTruncated, true);
  assert.equal(compactCell.displayShort.length, 53);
  assert.equal(compactCell.displayValue, compactCell.displayShort);
  assert.ok(compactCell.valuePayloadRef);
  assert.ok(compactCell.displayValuePayloadRef);
  assert.notEqual(compactCell.value, longDisplay);
  assert.notEqual(compactCell.displayValue, longDisplay);

  const hydratedCell = await hydrateWorkbookCellRecordPayload(compactCell);
  assert.equal(hydratedCell.value, longDisplay);
  assert.equal(hydratedCell.displayValue, longDisplay);
});

test('compactWorkbookCellRecordPayload versions long text refs by content', async () => {
  await connectTestDb();

  const firstLong = 'First provider answer '.repeat(8);
  const secondLong = 'Second provider answer '.repeat(8);
  const firstCell = await compactWorkbookCellRecordPayload(
    {
      source: '=ASK("idea")',
      value: firstLong,
      displayValue: firstLong,
      state: 'resolved',
    },
    {
      sheetDocumentId: 'sheet-doc-versioned-text-ref',
      sheetId: 'sheet-1',
      cellId: 'B2',
      scope: 'runtime-workbook',
    },
  );
  const secondCell = await compactWorkbookCellRecordPayload(
    {
      source: '=ASK("idea")',
      value: secondLong,
      displayValue: secondLong,
      state: 'resolved',
    },
    {
      sheetDocumentId: 'sheet-doc-versioned-text-ref',
      sheetId: 'sheet-1',
      cellId: 'B2',
      scope: 'runtime-workbook',
    },
  );

  assert.notEqual(
    firstCell.valuePayloadRef.entryId,
    secondCell.valuePayloadRef.entryId,
  );
  assert.notEqual(
    firstCell.displayValuePayloadRef.entryId,
    secondCell.displayValuePayloadRef.entryId,
  );
  const hydratedSecond = await hydrateWorkbookCellRecordPayload(secondCell);
  assert.equal(hydratedSecond.value, secondLong);
  assert.equal(hydratedSecond.displayValue, secondLong);
});

test('compactWorkbookCellRecordPayload drops stale text refs when short inline value replaces long payload', async () => {
  await connectTestDb();

  const longDisplay = '#AI_ERROR: Superseded by newer AI job for the same cell';
  const compactCell = await compactWorkbookCellRecordPayload(
    {
      source: '=ASK("old")',
      value: longDisplay,
      displayValue: longDisplay,
      state: 'resolved',
    },
    {
      sheetDocumentId: 'sheet-doc-stale-text-ref',
      sheetId: 'sheet-1',
      cellId: 'C3',
      scope: 'runtime-workbook',
    },
  );

  assert.ok(compactCell.valuePayloadRef);
  assert.ok(compactCell.displayValuePayloadRef);

  const replacedCell = await compactWorkbookCellRecordPayload(
    {
      ...compactCell,
      value: '68',
      displayValue: '68',
      state: 'resolved',
    },
    {
      sheetDocumentId: 'sheet-doc-stale-text-ref',
      sheetId: 'sheet-1',
      cellId: 'C3',
      scope: 'runtime-workbook',
    },
  );

  assert.equal(replacedCell.value, '68');
  assert.equal(replacedCell.displayValue, '68');
  assert.equal(replacedCell.displayShort, '68');
  assert.equal(replacedCell.displayTruncated, false);
  assert.equal(Object.prototype.hasOwnProperty.call(replacedCell, 'valuePayloadRef'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(replacedCell, 'displayValuePayloadRef'),
    false,
  );
});

test('setComputedCellValue clears stale long text refs before compacting replacement value', async () => {
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  const newLong = 'New ADHD Chinese learning app answer '.repeat(8);
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
      source: '=ASK("idea")',
      sourceType: 'formula',
          value: 'Old refrigeration answer Old refrigeration answer...',
          valuePayloadRef: { entryId: 'old-value-ref' },
          displayValue: 'Old refrigeration answer Old refrigeration answer...',
          displayValuePayloadRef: { entryId: 'old-display-ref' },
          displayShort: 'Old refrigeration answer Old refrigeration answer...',
      state: 'resolved',
      sourceVersion: 3,
      computedVersion: 7,
      dependencyVersion: 3,
    },
      },
    },
  };

  const storage = new WorkbookStorageAdapter(workbook);
  storage.setComputedCellValue('sheet-1', 'B2', newLong, 'resolved', '', {
    displayValue: newLong,
  });
  const updatedCell = storage.snapshot().sheets['sheet-1'].cells.B2;

  assert.equal(updatedCell.value, newLong);
  assert.equal(updatedCell.displayValue, newLong);
  assert.equal(Object.prototype.hasOwnProperty.call(updatedCell, 'valuePayloadRef'), false);
  assert.equal(
    Object.prototype.hasOwnProperty.call(updatedCell, 'displayValuePayloadRef'),
    false,
  );
});

test('getWorkbookCellTextFieldHydrated hydrates only the requested display field', async () => {
  await connectTestDb();

  const longDisplay = 'Answer '.repeat(20);
  const compactCell = await compactWorkbookCellRecordPayload(
    {
      source: '=ASK("long")',
      value: longDisplay,
      displayValue: longDisplay,
      state: 'resolved',
    },
    {
      sheetDocumentId: 'sheet-doc-field-hydration',
      sheetId: 'sheet-1',
      cellId: 'C9',
      scope: 'runtime-workbook',
    },
  );

  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        C9: compactCell,
      },
    },
  };

  const hydratedDisplayValue = await getWorkbookCellTextFieldHydrated(
    workbook,
    'sheet-1',
    'C9',
    'displayValue',
  );

  assert.equal(hydratedDisplayValue, longDisplay);
});

test('applyServerCellPatch clears stale text refs when patch carries inline value only', () => {
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        C3: {
          source: '66+2',
          value: '#AI_ERROR: Superseded by newer AI job for the same...',
          valuePayloadRef: { entryId: 'old-value-ref' },
          displayValue: '#AI_ERROR: Superseded by newer AI job for the same...',
          displayShort: '#AI_ERROR: Superseded by newer AI job for the same...',
          displayValuePayloadRef: { entryId: 'old-display-ref' },
          displayTruncated: true,
          state: 'resolved',
        },
      },
    },
  };
  const adapter = new WorkbookStorageAdapter(workbook);

  adapter.applyServerCellPatch('sheet-1', 'C3', {
    value: '68',
    displayValue: '68',
    displayShort: '68',
    displayTruncated: false,
    state: 'resolved',
  });

  const cell = adapter.snapshot().sheets['sheet-1'].cells.C3;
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
