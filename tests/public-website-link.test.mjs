import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethodWithContext, SYSTEM_METHOD_CONTEXT } from '../lib/rpc.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import { updateSheetRuntimeFields } from '../imports/api/sheets/sheet-update-helpers.js';

await import('../imports/api/artifacts/index.js');
const { readPublicWebsiteLinkHtml } = await import('../imports/api/sheets/index.js');

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('public website links accept WEBSITE aliases such as WEBPAGE', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.create',
    'Public WEBSITE alias link',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        C11: {
          source: '=WEBPAGE("pet shop")',
          value: '',
          displayValue: '',
          state: 'stale',
          version: 1,
          sourceVersion: 1,
        },
      },
    },
  };

  await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.saveWorkbook',
    sheetDocumentId,
    workbook,
  );
  await updateSheetRuntimeFields(sheetDocumentId, {
    set: {
      runtimeWorkbook: {
        tabs: workbook.tabs,
        activeTabId: 'sheet-1',
        sheets: {
          'sheet-1': {
            name: 'Sheet 1',
            cells: {
              C11: {
                sourceVersion: 1,
                value:
                  '__ATTACHMENT__:' +
                  JSON.stringify({
                    name: 'pet-shop.html',
                    type: 'text/html; charset=utf-8',
                    content:
                      '<!doctype html><html><body><main>Pet shop page</main></body></html>',
                    generated: true,
                    generatedAs: 'WEBSITE',
                  }),
                displayValue: 'WEBSITE',
                state: 'resolved',
              },
            },
          },
        },
      },
      runtimeUpdatedAt: new Date(),
    },
  });

  const link = await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.createPublicWebsiteCellLink',
    sheetDocumentId,
    'sheet-1',
    'C11',
  );

  assert.equal(link.sheetId, sheetDocumentId);
  assert.equal(link.activeSheetId, 'sheet-1');
  assert.equal(link.cellId, 'C11');
  assert.match(link.publicPath, /^\/w\/[A-Z0-9]{8}$/);

  const html = await readPublicWebsiteLinkHtml(link.shortCode);
  assert.match(html, /Created with MetaCells/);
  assert.match(html, /Sign up and try MetaCells/);
  assert.match(html, /sandbox="allow-scripts allow-forms allow-popups"/);
});

test('public preview links support image attachments', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.create',
    'Public image preview link',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B4: {
          source: '=IMAGE("poster")',
          value:
            '__ATTACHMENT__:' +
            JSON.stringify({
              name: 'poster.png',
              type: 'image/png',
              binaryArtifactId: 'image-artifact-1',
              previewUrl: '/artifacts/image-artifact-1',
              downloadUrl: '/artifacts/image-artifact-1',
              generated: true,
            }),
          displayValue: 'poster.png',
          state: 'resolved',
          version: 1,
          sourceVersion: 1,
        },
      },
    },
  };

  await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.saveWorkbook',
    sheetDocumentId,
    workbook,
  );
  await updateSheetRuntimeFields(sheetDocumentId, {
    set: {
      runtimeWorkbook: workbook,
      runtimeUpdatedAt: new Date(),
    },
  });

  const link = await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.createPublicWebsiteCellLink',
    sheetDocumentId,
    'sheet-1',
    'B4',
  );

  assert.match(link.publicPath, /^\/w\/[A-Z0-9]{8}$/);
  const html = await readPublicWebsiteLinkHtml(link.shortCode);
  assert.match(html, /Created with MetaCells/);
  assert.match(html, /<img class="mc-preview-image"/);
  assert.match(html, /\/public\/website-asset\/.+image-artifact-1/);
});
