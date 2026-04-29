import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import {
  createTextArtifact,
  buildAttachmentSourceValue,
  hydrateWorkbookAttachmentArtifacts,
  parseAttachmentSourceValue,
} from '../imports/api/artifacts/index.js';
import {
  applyRuntimeWorkbookMutation,
  Sheets,
} from '../imports/api/sheets/index.js';
import { subscribeWorkbookEvents } from '../imports/api/sheets/events/events-bus.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

function buildWorkbookWithArtifact(artifactId) {
  const source = buildAttachmentSourceValue({
    name: 'brief.txt',
    type: 'text/plain',
    content: '',
    contentArtifactId: String(artifactId || ''),
  });
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B7: {
          source,
          value: source,
          displayValue: 'brief.txt',
          state: 'resolved',
        },
      },
    },
  };
  return workbook;
}

test('computeGrid does not report hydrated attachment content as a runtime change', async () => {
  await connectTestDb();

  const artifact = await createTextArtifact({
    text: 'Luxury reel brief '.repeat(256),
    fileName: 'brief.txt',
  });
  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Attachment runtime patch computeGrid',
  );
  const workbook = buildWorkbookWithArtifact(artifact && artifact._id);

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
  const result = await invokeMethod(
    'sheets.computeGrid',
    sheetDocumentId,
    'sheet-1',
    {},
  );

  assert.ok(Array.isArray(result.changedCellIds));
  assert.equal(result.changedCellIds.includes('B7'), false);
  assert.equal(
    !!(
      result.runtimePatchBySheet &&
      result.runtimePatchBySheet['sheet-1'] &&
      result.runtimePatchBySheet['sheet-1'].B7
    ),
    false,
  );

  await Sheets.removeAsync({ _id: sheetDocumentId });
});

test('runtime mutation ignores attachment hydration-only source differences', async () => {
  await connectTestDb();

  const artifact = await createTextArtifact({
    text: 'Hydrated attachment payload '.repeat(256),
    fileName: 'brief.txt',
  });
  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Attachment runtime patch mutation',
  );
  const previousWorkbook = buildWorkbookWithArtifact(artifact && artifact._id);
  const nextWorkbook = await hydrateWorkbookAttachmentArtifacts(previousWorkbook);
  const events = [];
  let captureEvents = false;
  const unsubscribe = subscribeWorkbookEvents((event) => {
    if (
      captureEvents &&
      String((event && event.sheetDocumentId) || '') === sheetDocumentId
    ) {
      events.push(event);
    }
  });

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, previousWorkbook);
    captureEvents = true;
    const mutationResult = await applyRuntimeWorkbookMutation({
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      previousWorkbook,
      nextWorkbook,
    });

    assert.deepStrictEqual(mutationResult.changedCellIds, []);
    assert.deepStrictEqual(events, []);
  } finally {
    unsubscribe();
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('runtime mutation externalizes attachment content and sheets.one stays compact by default', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Attachment externalization and hydration',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        F18: {
          source: '=DRIVE_FILE("demo")',
          value: '',
          displayValue: '',
          state: 'stale',
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

  const inlineAttachment = buildAttachmentSourceValue({
    name: 'Copy of VentureFusion v27.pptx',
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    content: 'PK' + 'demo-payload-'.repeat(512),
  });
  const nextWorkbook = structuredClone(workbook);
  nextWorkbook.sheets['sheet-1'].cells.F18.value = inlineAttachment;
  nextWorkbook.sheets['sheet-1'].cells.F18.displayValue =
    'Copy of VentureFusion v27.pptx';
  nextWorkbook.sheets['sheet-1'].cells.F18.state = 'resolved';

  await applyRuntimeWorkbookMutation({
    sheetDocumentId,
    activeSheetId: 'sheet-1',
    previousWorkbook: workbook,
    nextWorkbook,
  });

  const rawSheetDocument = await Sheets.findOneAsync({ _id: sheetDocumentId });
  const persistedRuntimeAttachment = parseAttachmentSourceValue(
    rawSheetDocument?.runtimeWorkbook?.sheets?.['sheet-1']?.cells?.F18?.value || '',
  );

  assert.ok(persistedRuntimeAttachment);
  assert.equal(String(persistedRuntimeAttachment.content || ''), '');
  assert.match(
    String(persistedRuntimeAttachment.contentArtifactId || ''),
    /^[0-9a-f-]{36}$/i,
  );

  const compactSheet = await invokeMethod('sheets.one', sheetDocumentId);
  const compactValue =
    compactSheet?.workbook?.sheets?.['sheet-1']?.cells?.F18?.value || '';
  const compactAttachment = parseAttachmentSourceValue(compactValue);

  assert.ok(compactAttachment);
  assert.equal(String(compactAttachment.content || ''), '');
  assert.match(
    String(compactAttachment.contentArtifactId || ''),
    /^[0-9a-f-]{36}$/i,
  );

  const hydratedSheet = await invokeMethod('sheets.one', sheetDocumentId, {
    hydrateAttachments: true,
  });
  const hydratedValue =
    hydratedSheet?.workbook?.sheets?.['sheet-1']?.cells?.F18?.value || '';
  const hydratedAttachment = parseAttachmentSourceValue(hydratedValue);

  assert.ok(hydratedAttachment);
  assert.equal(
    String(hydratedAttachment.content || '').includes('demo-payload-'),
    true,
  );

  await Sheets.removeAsync({ _id: sheetDocumentId });
});

test('sheets.one hydrateAttachments replaces inline attachment placeholders with artifact text', async () => {
  await connectTestDb();

  const artifact = await createTextArtifact({
    text: 'Hydrated PDF body for dependent formulas',
    fileName: 'test.txt',
  });
  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Attachment placeholder hydration',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        D14: {
          source: buildAttachmentSourceValue({
            name: 'test.pdf',
            type: 'application/pdf',
            content: '[Attached file: test.pdf]',
            contentArtifactId: String(artifact && artifact._id),
          }),
          value: buildAttachmentSourceValue({
            name: 'test.pdf',
            type: 'application/pdf',
            content: '- [Attached file: test.pdf]',
            contentArtifactId: String(artifact && artifact._id),
          }),
          displayValue: 'test.pdf',
          state: 'resolved',
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

  const hydratedSheet = await invokeMethod('sheets.one', sheetDocumentId, {
    hydrateAttachments: true,
  });
  const hydratedCell =
    hydratedSheet?.workbook?.sheets?.['sheet-1']?.cells?.D14 || null;
  const hydratedSource = parseAttachmentSourceValue(hydratedCell?.source || '');
  const hydratedValue = parseAttachmentSourceValue(hydratedCell?.value || '');

  assert.ok(hydratedSource);
  assert.ok(hydratedValue);
  assert.equal(
    String(hydratedSource.content || ''),
    'Hydrated PDF body for dependent formulas',
  );
  assert.equal(
    String(hydratedValue.content || ''),
    'Hydrated PDF body for dependent formulas',
  );

  await Sheets.removeAsync({ _id: sheetDocumentId });
});

test('sheets.one recovers attachment cells from workbook-owned artifacts after missed client save', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Attachment artifact recovery',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {},
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
  const artifact = await createTextArtifact({
    text: `Recovered attachment text ${sheetDocumentId}`,
    fileName: `missed-save-${sheetDocumentId}.png.txt`,
    owner: {
      ownerType: 'workbook-cell',
      ownerId: `${sheetDocumentId}:sheet-1:B11`,
    },
  });

  const recoveredSheet = await invokeMethod('sheets.one', sheetDocumentId);
  const recoveredCell =
    recoveredSheet?.workbook?.sheets?.['sheet-1']?.cells?.B11 || null;
  const recoveredAttachment = parseAttachmentSourceValue(
    recoveredCell?.source || '',
  );

  assert.ok(recoveredAttachment);
  assert.equal(recoveredAttachment.name, `missed-save-${sheetDocumentId}.png`);
  assert.equal(recoveredAttachment.contentArtifactId, artifact._id);
  assert.equal(recoveredCell.displayValue, `missed-save-${sheetDocumentId}.png`);
  assert.equal(recoveredCell.state, 'resolved');

  const persistedSheet = await Sheets.findOneAsync({ _id: sheetDocumentId });
  const persistedAttachment = parseAttachmentSourceValue(
    persistedSheet?.workbook?.sheets?.['sheet-1']?.cells?.B11?.source || '',
  );
  assert.equal(persistedAttachment?.contentArtifactId, artifact._id);

  await Sheets.removeAsync({ _id: sheetDocumentId });
});
