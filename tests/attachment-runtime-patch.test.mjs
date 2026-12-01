import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { invokeMethod } from '../lib/rpc.js';
import {
  createBinaryArtifact,
  createTextArtifact,
  buildAttachmentSourceValue,
  hydrateWorkbookAttachmentArtifacts,
  parseAttachmentSourceValue,
} from '../imports/api/artifacts/index.js';
import {
  applyRuntimeWorkbookMutation,
  Sheets,
} from '../imports/api/sheets/index.js';
import { Jobs, JOB_STATUS } from '../imports/api/jobs/index.js';
import { subscribeWorkbookEvents } from '../imports/api/sheets/events/events-bus.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../imports/api/sheets/runtime-workbook-merge.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

async function readPersistedWorkbook(sheetDocumentId) {
  const document = await Sheets.findOneAsync(sheetDocumentId);
  return mergeRuntimeWorkbookIntoDocumentWorkbook(document.workbook, document.runtimeWorkbook);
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
  // Compute replies may include unchanged cells to acknowledge their run token.
  // Hydration must not become an authored/runtime content change in that patch.
  const patch = result.runtimePatchBySheet?.['sheet-1']?.B7;
  if (patch) {
    assert.equal(patch.source, workbook.sheets['sheet-1'].cells.B7.source);
    const attachment = parseAttachmentSourceValue(patch.value);
    assert.equal(attachment.content, '');
    assert.equal(attachment.contentArtifactId, artifact._id);
  }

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
  Object.assign(workbook, await readPersistedWorkbook(sheetDocumentId));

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
  nextWorkbook.sheets['sheet-1'].cells.F18.runtime = {
    ...nextWorkbook.sheets['sheet-1'].cells.F18.runtime,
    value: inlineAttachment, displayValue: 'Copy of VentureFusion v27.pptx', state: 'resolved',
  };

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

test('sheets.one recovers errored attachment cells from workbook-owned binary artifacts', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Errored attachment artifact recovery',
  );
  const fileName = `IMG_0280-${sheetDocumentId}.png`;
  const brokenAttachmentSource = buildAttachmentSourceValue({
    name: fileName,
    type: 'image/png',
    content: '',
    contentArtifactId: '',
    binaryArtifactId: '',
    downloadUrl: '',
    previewUrl: '',
    error: 'File conversion job was not found. Try attaching the file again.',
    sheetDocumentId,
    sheetId: 'sheet-1',
    cellId: 'F15',
    pending: false,
    converting: false,
  });
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        F15: {
          source: brokenAttachmentSource,
          value: brokenAttachmentSource,
          displayValue: fileName,
          state: 'error',
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
  const binaryArtifact = await createBinaryArtifact({
    base64Data: Buffer.from(`png-bytes-${sheetDocumentId}`).toString('base64'),
    mimeType: 'image/png',
    fileName,
    owner: {
      ownerType: 'workbook-cell',
      ownerId: `${sheetDocumentId}:sheet-1:F15`,
    },
  });

  const recoveredSheet = await invokeMethod('sheets.one', sheetDocumentId);
  const recoveredCell =
    recoveredSheet?.workbook?.sheets?.['sheet-1']?.cells?.F15 || null;
  const recoveredAttachment = parseAttachmentSourceValue(
    recoveredCell?.source || '',
  );

  assert.ok(recoveredAttachment);
  assert.equal(recoveredAttachment.name, fileName);
  assert.equal(recoveredAttachment.type, 'image/png');
  assert.equal(recoveredAttachment.binaryArtifactId, binaryArtifact._id);
  assert.equal(recoveredAttachment.previewUrl, `/artifacts/${binaryArtifact._id}`);
  assert.equal(recoveredAttachment.error, '');
  assert.equal(recoveredCell.state, 'resolved');

  const persistedSheet = await Sheets.findOneAsync({ _id: sheetDocumentId });
  const persistedAttachment = parseAttachmentSourceValue(
    persistedSheet?.workbook?.sheets?.['sheet-1']?.cells?.F15?.source || '',
  );
  assert.equal(persistedAttachment?.binaryArtifactId, binaryArtifact._id);

  await Sheets.removeAsync({ _id: sheetDocumentId });
});

test('sheets.one recovers pending generated video value from completed AI job', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Generated video pending value recovery',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        G15: {
          source: '=video("hello",@F15)',
          value: '',
          displayValue: '',
          state: 'stale',
          sourceType: 'formula',
          sourceVersion: 1,
          version: 1,
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
  Object.assign(workbook, await readPersistedWorkbook(sheetDocumentId));

  const pendingAttachment = buildAttachmentSourceValue({
    name: 'hello.mp4',
    type: 'video/mp4',
    content: '',
    generated: true,
    pending: true,
    statusText: 'Generating video...',
    contentArtifactId: '',
  });
  const pendingWorkbook = structuredClone(workbook);
  pendingWorkbook.sheets['sheet-1'].cells.G15.value = pendingAttachment;
  pendingWorkbook.sheets['sheet-1'].cells.G15.displayValue = 'hello.mp4';
  pendingWorkbook.sheets['sheet-1'].cells.G15.state = 'pending';
  pendingWorkbook.sheets['sheet-1'].cells.G15.computedVersion = 1;
  pendingWorkbook.sheets['sheet-1'].cells.G15.runtime = {
    ...pendingWorkbook.sheets['sheet-1'].cells.G15.runtime,
    value: pendingAttachment, displayValue: pendingWorkbook.sheets['sheet-1'].cells.G15.displayValue,
    state: 'pending', error: '', computedVersion: 1,
  };

  await applyRuntimeWorkbookMutation({
    sheetDocumentId,
    activeSheetId: 'sheet-1',
    previousWorkbook: workbook,
    nextWorkbook: pendingWorkbook,
  });

  const binaryArtifact = await createBinaryArtifact({
    base64Data: Buffer.from('video-bytes').toString('base64'),
    mimeType: 'video/mp4',
    fileName: 'hello.mp4',
    owner: {
      ownerType: 'workbook-cell',
      ownerId: `${sheetDocumentId}:sheet-1:G15:value`,
    },
  });
  const contentArtifact = await createTextArtifact({
    text: 'hello',
    fileName: 'hello.mp4.txt',
    owner: {
      ownerType: 'workbook-cell',
      ownerId: `${sheetDocumentId}:sheet-1:G15:value`,
    },
  });
  const completedAttachment = buildAttachmentSourceValue({
    name: 'hello.mp4',
    type: 'video/mp4',
    content: 'hello',
    contentArtifactId: contentArtifact._id,
    binaryArtifactId: binaryArtifact._id,
    downloadUrl: `/artifacts/${binaryArtifact._id}`,
    previewUrl: `/artifacts/${binaryArtifact._id}`,
    generated: true,
  });
  const jobId = `${sheetDocumentId}-generated-video-recovery-job`;

  await Jobs.insertAsync({
    _id: jobId,
    type: 'ai.generate_video',
    status: JOB_STATUS.COMPLETED,
    payload: {
      queueMeta: {
        sheetDocumentId,
        activeSheetId: 'sheet-1',
        sourceCellId: 'G15',
        formulaKind: 'video',
        sourceVersion: 1,
      },
    },
    result: completedAttachment,
    createdAt: new Date(),
    updatedAt: new Date(),
    completedAt: new Date(),
  });

  const recoveredSheet = await invokeMethod('sheets.one', sheetDocumentId);
  const recoveredCell =
    recoveredSheet?.workbook?.sheets?.['sheet-1']?.cells?.G15 || null;
  const recoveredAttachment = parseAttachmentSourceValue(recoveredCell?.value || '');

  assert.equal(recoveredCell?.source, '=video("hello",@F15)');
  assert.equal(recoveredCell?.state, 'resolved');
  assert.ok(recoveredAttachment);
  assert.equal(recoveredAttachment.pending, false);
  assert.equal(recoveredAttachment.binaryArtifactId, binaryArtifact._id);
  assert.equal(recoveredAttachment.contentArtifactId, contentArtifact._id);

  const persistedSheet = await Sheets.findOneAsync({ _id: sheetDocumentId });
  const persistedAttachment = parseAttachmentSourceValue(
    persistedSheet?.runtimeWorkbook?.sheets?.['sheet-1']?.cells?.G15?.value || '',
  );
  assert.equal(persistedAttachment?.binaryArtifactId, binaryArtifact._id);

  await Sheets.removeAsync({ _id: sheetDocumentId });
  await Jobs.removeAsync({ _id: jobId });
});

test('sheets.one explains missing generated video job as manual update action', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Generated video missing job recovery message',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        F7: {
          source: '=video(@A1,@D7)',
          value: '',
          displayValue: '',
          state: 'stale',
          sourceType: 'formula',
          sourceVersion: 1,
          version: 1,
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
  Object.assign(workbook, await readPersistedWorkbook(sheetDocumentId));

  const pendingAttachment = buildAttachmentSourceValue({
    name: 'creating-content-used-to-feel-simple-now.mp4',
    type: 'video/mp4',
    content: '',
    generated: true,
    pending: true,
    statusText: 'Generating video...',
    startedAt: new Date(Date.now() - 30_000).toISOString(),
    sheetDocumentId,
    sheetId: 'sheet-1',
    cellId: 'F7',
  });
  const pendingWorkbook = structuredClone(workbook);
  pendingWorkbook.sheets['sheet-1'].cells.F7.value = pendingAttachment;
  pendingWorkbook.sheets['sheet-1'].cells.F7.displayValue =
    'creating-content-used-to-feel-simple-now.mp4';
  pendingWorkbook.sheets['sheet-1'].cells.F7.state = 'pending';
  pendingWorkbook.sheets['sheet-1'].cells.F7.computedVersion = 1;
  pendingWorkbook.sheets['sheet-1'].cells.F7.runtime = {
    ...pendingWorkbook.sheets['sheet-1'].cells.F7.runtime,
    value: pendingAttachment, displayValue: pendingWorkbook.sheets['sheet-1'].cells.F7.displayValue,
    state: 'pending', error: '', computedVersion: 1,
  };

  await applyRuntimeWorkbookMutation({
    sheetDocumentId,
    activeSheetId: 'sheet-1',
    previousWorkbook: workbook,
    nextWorkbook: pendingWorkbook,
  });

  const recoveredSheet = await invokeMethod('sheets.one', sheetDocumentId);
  const recoveredCell =
    recoveredSheet?.workbook?.sheets?.['sheet-1']?.cells?.F7 || null;
  const recoveredAttachment = parseAttachmentSourceValue(recoveredCell?.value || '');

  assert.equal(recoveredCell?.source, '=video(@A1,@D7)');
  assert.equal(recoveredCell?.state, 'error');
  assert.equal(
    recoveredCell?.error,
    'Video generation has not started yet. Click Update to generate it.',
  );
  assert.ok(recoveredAttachment);
  assert.equal(recoveredAttachment.pending, false);
  assert.equal(
    recoveredAttachment.error,
    'Video generation has not started yet. Click Update to generate it.',
  );

  await Sheets.removeAsync({ _id: sheetDocumentId });
});
