import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectTargetedRetryCellIds,
  isCellNonFinalForTargetedRetry,
  runTargetedStuckCellRetry,
} from '../imports/ui/metacell/runtime/retry-stuck-cells-runtime.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';

function createInput(cellId, outputText = '') {
  return {
    id: cellId,
    parentElement: {
      querySelector(selector) {
        if (selector !== '.cell-output') return null;
        return { textContent: outputText };
      },
    },
  };
}

function createRetryTestApp(cells) {
  var refreshCalls = [];
  var app = {
    activeSheetId: 'sheet-1',
    sheetDocumentId: 'doc-1',
    inputs: Object.keys(cells).map((cellId) => createInput(cellId)),
    storage: {
      getCellValue(_sheetId, cellId) {
        return (cells[cellId] && cells[cellId].raw) || '';
      },
      getCellComputedValue(_sheetId, cellId) {
        return (cells[cellId] && cells[cellId].computed) || '';
      },
      getCellDisplayValue(_sheetId, cellId) {
        return (cells[cellId] && cells[cellId].display) || '';
      },
      getCellState(_sheetId, cellId) {
        return (cells[cellId] && cells[cellId].state) || '';
      },
      getCellError(_sheetId, cellId) {
        return (cells[cellId] && cells[cellId].error) || '';
      },
      getCellMeta(_sheetId, cellId) {
        return (cells[cellId] && cells[cellId].meta) || null;
      },
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    isFormulaLikeRawValue(raw) {
      return String(raw || '').charAt(0) === '=';
    },
    isExplicitAsyncFormulaRaw(raw) {
      return /^=?(ASK|IMAGE|VIDEO|AUDIO|BRAINSTORM)\b/i.test(String(raw || ''));
    },
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    getRawCellValue(cellId) {
      return (cells[cellId] && cells[cellId].raw) || '';
    },
    hasPendingPersistence() {
      return false;
    },
    refreshVisibleSheetFromServer(options) {
      refreshCalls.push(options);
      return Promise.resolve({ ok: true });
    },
    getRefreshCalls() {
      return refreshCalls;
    },
  };
  return app;
}

test('targeted retry collector includes only non-final visible cells', () => {
  const pendingAttachment =
    '__ATTACHMENT__:' +
    JSON.stringify({
      name: 'image.png',
      pending: true,
      converting: false,
    });
  const generatingAttachment =
    '__ATTACHMENT__:' +
    JSON.stringify({
      name: 'video.mp4',
      type: 'video/mp4',
      generated: true,
      generatedAs: 'VIDEO',
      pending: false,
      artifactStatus: 'generating',
      downloadUrl: '/artifacts/stale-video',
    });
  const manualWaitAttachment =
    '__ATTACHMENT__:' +
    JSON.stringify({
      name: 'poster.png',
      type: 'image/png',
      generated: true,
      generatedAs: 'IMAGE',
      pending: false,
      artifactStatus: 'manual_wait',
    });
  const app = createRetryTestApp({
    A1: { raw: '=ASK("x")', display: 'Done', computed: 'Done', state: 'resolved' },
    B1: { raw: '=ASK("y")', display: '...', computed: '...', state: 'pending' },
    C1: { raw: '=A1', display: '', computed: '', state: '' },
    D1: { raw: pendingAttachment, display: '', computed: '', state: '' },
    E1: { raw: 'plain text', display: 'plain text', computed: 'plain text', state: '' },
    F1: { raw: '=ASK("z")', display: 'Loading', computed: 'Loading', state: '' },
    G1: { raw: generatingAttachment, display: '', computed: '', state: '' },
    H1: { raw: manualWaitAttachment, display: '', computed: '', state: '' },
  });
  app.inputs = app.inputs.map((input) =>
    input.id === 'F1' ? createInput('F1', '...') : input,
  );

  assert.deepStrictEqual(collectTargetedRetryCellIds(app), ['B1', 'C1', 'D1', 'F1', 'G1']);
  assert.equal(isCellNonFinalForTargetedRetry(app, 'sheet-1', 'A1'), false);
  assert.equal(isCellNonFinalForTargetedRetry(app, 'sheet-1', 'B1'), true);
});

test('targeted retry dispatches a server refresh for collected cell ids only', () => {
  const app = createRetryTestApp({
    A1: { raw: '=ASK("x")', display: '...', computed: '...', state: 'stale' },
    B1: { raw: '=1+1', display: '2', computed: '2', state: 'resolved' },
  });

  const result = runTargetedStuckCellRetry(app);
  assert.equal(result.dispatched, true);
  assert.equal(typeof result.request.then, 'function');
  assert.deepStrictEqual(result.targetCellIds, ['A1']);
  assert.equal(app.getRefreshCalls().length, 1);
  assert.deepStrictEqual(app.getRefreshCalls()[0].targetCellIds, ['A1']);
  assert.equal(app.getRefreshCalls()[0].forceRefreshAI, false);
  assert.equal(app.getRefreshCalls()[0].bypassPendingEdit, true);
  assert.equal(app.getRefreshCalls()[0].skipExpectedRevision, true);
});

test('targeted retry repairs stuck cells on the server before recompute when available', async () => {
  const app = createRetryTestApp({
    A1: { raw: '=ASK("x")', display: '...', computed: '...', state: 'pending' },
  });
  const repairCalls = [];
  app.repairStuckCellsOnServer = function repairStuckCellsOnServer(
    activeSheetId,
    targetCellIds,
    options,
  ) {
    repairCalls.push({ activeSheetId, targetCellIds, options });
    return Promise.resolve({ ok: true });
  };

  const result = runTargetedStuckCellRetry(app, {
    cancelActiveJobs: true,
    staleAfterMs: 1234,
  });
  await result.request;

  assert.equal(result.dispatched, true);
  assert.deepStrictEqual(repairCalls, [
    {
      activeSheetId: 'sheet-1',
      targetCellIds: ['A1'],
      options: { cancelActiveJobs: true, staleAfterMs: 1234 },
    },
  ]);
  assert.equal(app.getRefreshCalls().length, 1);
  assert.deepStrictEqual(app.getRefreshCalls()[0].targetCellIds, ['A1']);
});

test('targeted retry includes recoverable provider errors and skips user-owned formula errors', () => {
  const app = createRetryTestApp({
    A1: {
      raw: '=ASK("x")',
      display: '',
      computed: '',
      state: 'error',
      error: 'AI provider returned an empty response',
    },
    B1: {
      raw: '=Missing!A1',
      display: '#REF!',
      computed: '#REF!',
      state: 'error',
      error: 'Unknown sheet: Missing',
    },
  });

  assert.deepStrictEqual(collectTargetedRetryCellIds(app), ['A1']);
  assert.equal(isCellNonFinalForTargetedRetry(app, 'sheet-1', 'A1'), true);
  assert.equal(isCellNonFinalForTargetedRetry(app, 'sheet-1', 'B1'), false);
});
