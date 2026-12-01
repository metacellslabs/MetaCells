import test from 'node:test';
import assert from 'node:assert/strict';

import { closeDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  RuntimeV2AuthoringCells,
  resetRuntimeV2TestState,
} from '../imports/api/runtime-v2/core.js';
import {
  purgeLegacyRuntimeAfterV2Migration,
  shadowWriteRuntimeV2Workbook,
} from '../imports/api/runtime-v2/compatibility.js';
import { updateRuntimeV2Rollout } from '../imports/api/runtime-v2/rollout.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';

const hasPostgresTestDatabase = Boolean(
  String(process.env.METACELLS_POSTGRES_TEST_DATABASE_URL || '').trim(),
);

test.before(async () => {
  if (!hasPostgresTestDatabase) return;
  await connectToPostgresTestDatabase();
  await resetRuntimeV2TestState();
});

test.after(async () => {
  if (!hasPostgresTestDatabase) return;
  await resetRuntimeV2TestState();
  await closeDatabase();
});

test('v2-only workbook never reads, writes, or computes legacy runtime state', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      cells: {
        A1: {
          source: 'hello',
          value: 'legacy value',
          displayValue: 'legacy value',
          state: 'resolved',
        },
      },
      columnWidths: {},
      rowHeights: {},
      reportContent: '',
    },
  };
  const workbookId = await invokeMethod(
    'sheets.create',
    'Runtime V2 only authority',
  );

  try {
    await invokeMethod('sheets.saveWorkbook', workbookId, workbook);
    await shadowWriteRuntimeV2Workbook({
      workbookId,
      actorId: 'system',
      tenantId: 'system',
      workspaceId: `workbook:${workbookId}`,
    });
    await updateRuntimeV2Rollout({
      workbookId,
      actorId: 'system',
      tenantId: 'system',
      workspaceId: `workbook:${workbookId}`,
      mode: 'v2-only',
      reason: 'test exclusive authority',
    });
    await purgeLegacyRuntimeAfterV2Migration({
      workbookId,
      tenantId: 'system',
      workspaceId: `workbook:${workbookId}`,
    });

    const loaded = await invokeMethod('sheets.one', workbookId);
    const loadedA1 =
      loaded.workbook.sheets['sheet-1'].cells.A1;
    assert.equal(loaded.runtimeAuthority, 'v2');
    assert.equal(loaded.runtimeMode, 'v2-only');
    assert.equal(loaded.runtimeRevision, '');
    assert.equal(loadedA1.source, 'hello');
    assert.notEqual(loadedA1.value, 'legacy value');
    const rawAfterRead = await Sheets.findByIdAsync(workbookId);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawAfterRead, 'runtimeWorkbook'),
      false,
    );

    loaded.workbook.sheets['sheet-1'].cells.B1 = {
      source: '=A1',
      sourceType: 'formula',
    };
    const saved = await invokeMethod(
      'sheets.saveWorkbook',
      workbookId,
      loaded.workbook,
      {
        expectedRevision: loaded.documentRevision,
        runtimeAuthority: 'v2',
      },
    );
    assert.equal(saved.runtimeAuthority, 'v2');
    assert.equal(saved.runtimeMode, 'v2-only');

    const rawDocument = await Sheets.findByIdAsync(workbookId);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rawDocument, 'runtimeWorkbook'),
      false,
    );
    const migratedB1 = await RuntimeV2AuthoringCells.findOneAsync({
      'owner.tenantId': 'system',
      'owner.workspaceId': `workbook:${workbookId}`,
      'owner.workbookId': workbookId,
      'owner.sheetId': 'sheet-1',
      'owner.cellId': 'B1',
    });
    assert.equal(migratedB1.source, '=A1');

    await assert.rejects(
      () =>
        invokeMethod('sheets.computeGrid', workbookId, 'sheet-1', {}),
      (error) =>
        error &&
        error.error === 'runtime-v2-authority' &&
        error.details &&
        error.details.runtimeAuthority === 'v2-only',
    );
  } finally {
    await Sheets.removeAsync({ _id: workbookId });
  }
});
