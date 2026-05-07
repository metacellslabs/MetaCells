import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import {
  hasUncomputedCells,
  isComputeConflictRpcError,
  mergeComputeResultRenderCellIds,
  startUncomputedMonitor,
} from '../imports/ui/metacell/runtime/compute-runtime.js';
import {
  repairSkippedEditingProgressInput,
} from '../imports/ui/metacell/runtime/compute-render-runtime.js';
import {
  buildCellRenderModel,
} from '../imports/ui/metacell/runtime/cell-render-model.js';
import {
  GridManager,
  shouldReplaceEditingProgressInput,
} from '../imports/ui/metacell/runtime/grid-manager.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

function createClassList(initialNames = []) {
  const set = new Set(initialNames);
  return {
    add(name) {
      set.add(String(name || ''));
    },
    remove(name) {
      set.delete(String(name || ''));
    },
    contains(name) {
      return set.has(String(name || ''));
    },
    toggle(name, force) {
      const normalized = String(name || '');
      if (!normalized) return false;
      const nextValue =
        typeof force === 'boolean' ? force : !set.has(normalized);
      if (nextValue) set.add(normalized);
      else set.delete(normalized);
      return nextValue;
    },
  };
}

function createStyle() {
  return {
    setProperty(name, value) {
      this[name] = value;
    },
  };
}

function createMockNode(className) {
  const attributes = {};
  return {
    className,
    classList: createClassList(String(className || '').split(/\s+/).filter(Boolean)),
    style: createStyle(),
    innerHTML: '',
    attributes,
    setAttribute(name, value) {
      attributes[String(name || '')] = String(value || '');
    },
    removeAttribute(name) {
      delete attributes[String(name || '')];
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null;
    },
  };
}

test('computeGrid returns runtime patch for explicit target cells even when unchanged', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch computeGrid',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: 'hello',
          sourceType: 'raw',
          value: 'hello',
          displayValue: 'hello',
          displayShort: 'hello',
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'] },
    );

    assert.deepStrictEqual(result.changedCellIds, []);
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.displayValue, 'hello');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.state, 'resolved');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.sourceVersion, 1);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('compute conflict RPC errors are classified as recoverable refresh races', () => {
  assert.equal(
    isComputeConflictRpcError({
      error: 'conflict',
      statusCode: 400,
      reason: 'Workbook changed on the server',
    }),
    true,
  );
  assert.equal(
    isComputeConflictRpcError({
      statusCode: 400,
      message:
        'RPC sheets.computeGrid failed [400] conflict: Workbook changed on the server',
    }),
    true,
  );
  assert.equal(
    isComputeConflictRpcError({
      statusCode: 500,
      error: 'server-error',
      reason: 'Something else failed',
    }),
    false,
  );
});

test('computeGrid runtime patch externalizes long text payloads for explicit target cells', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch payload refs',
  );
  const longDisplay = 'Large file content '.repeat(24);
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: longDisplay,
          sourceType: 'raw',
          value: longDisplay,
          displayValue: longDisplay,
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'] },
    );

    const patch = result.runtimePatchBySheet?.['sheet-1']?.B2;
    assert.ok(patch);
    assert.equal(patch.displayTruncated, true);
    assert.ok(patch.valuePayloadRef);
    assert.ok(patch.displayValuePayloadRef);
    assert.equal(patch.displayValue, patch.displayShort);
    assert.notEqual(patch.value, longDisplay);
    assert.notEqual(patch.displayValue, longDisplay);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('computeGrid can omit values while keeping runtime patch response hints', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch compact response',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: 'hello',
          sourceType: 'raw',
          value: 'hello',
          displayValue: 'hello',
          displayShort: 'hello',
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'], includeValues: false },
    );

    assert.equal(Object.prototype.hasOwnProperty.call(result, 'values'), false);
    assert.deepStrictEqual(result.changedCellIds, []);
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.displayValue, 'hello');
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('compute refresh render targets include patch keys and hinted targets', () => {
  assert.deepStrictEqual(
    mergeComputeResultRenderCellIds(['C3'], { F22: { value: '132' } }, ['F22']),
    ['C3', 'F22'],
  );
  assert.deepStrictEqual(
    mergeComputeResultRenderCellIds([], null, ['F22']),
    ['F22'],
  );
});

test('uncomputed monitor reschedules while a local edit is active', () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: true,
    bulkRecomputeActive: false,
    serverPushEventsEnabled: false,
    isReportActive() {
      return false;
    },
    hasActiveEditSession() {
      return true;
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(timers.length, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('uncomputed monitor keeps polling until background compute is enabled', () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: false,
    bulkRecomputeActive: false,
    isReportActive() {
      return false;
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(timers.length, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('uncomputed monitor backs off after unauthorized refresh failures', async () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback, delay) {
      timers.push({
        callback,
        delay: Number(delay) || 0,
      });
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorUnauthorizedBackoffMs: 5000,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: true,
    bulkRecomputeActive: false,
    serverPushEventsEnabled: false,
    activeSheetId: 'sheet-1',
    inputs: [{ id: 'E8' }],
    storage: {
      getCellState() {
        return 'stale';
      },
    },
    aiService: {
      hasInFlightWork() {
        return false;
      },
    },
    isReportActive() {
      return false;
    },
    hasActiveEditSession() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '=IMAGE("poster")';
    },
    getCellMeta() {
      return null;
    },
    isExplicitAsyncFormulaRaw() {
      return true;
    },
    refreshVisibleSheetFromServer() {
      return Promise.reject({
        statusCode: 401,
        error: 'unauthorized',
        message: 'Unauthorized',
      });
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 250);

    timers.shift().callback();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(timers.length, 1);
    assert.ok(timers[0].delay >= 4900 && timers[0].delay <= 5000);
    assert.ok(Number(app.uncomputedMonitorBlockedUntil || 0) > Date.now());
  } finally {
    globalThis.window = previousWindow;
  }
});

test('resolved formulas with empty display are not treated as uncomputed', () => {
  const app = {
    serverPushEventsEnabled: true,
    activeSheetId: 'sheet-1',
    inputs: [{ id: 'E8' }],
    storage: {
      getCellState() {
        return 'resolved';
      },
      getCellDisplayValue() {
        return '';
      },
    },
    isReportActive() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '=INSTAGRAM_POST()';
    },
    getCellMeta() {
      return null;
    },
    isExplicitAsyncFormulaRaw() {
      return true;
    },
  };

  assert.equal(hasUncomputedCells(app), false);
});

test('websocket-connected AI value cells wait for push instead of monitor recompute', () => {
  const app = {
    serverPushEventsEnabled: true,
    activeSheetId: 'sheet-1',
    inputs: [{ id: 'B5' }],
    storage: {
      getCellState() {
        return 'stale';
      },
      getCellDisplayValue() {
        return '...';
      },
    },
    isReportActive() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return 'in russian: @F20';
    },
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    isExplicitAsyncFormulaRaw() {
      return false;
    },
  };

  assert.equal(hasUncomputedCells(app), false);
});

test('editing render may replace stale progress placeholder with resolved value', () => {
  assert.equal(shouldReplaceEditingProgressInput('...asking', '782'), true);
  assert.equal(shouldReplaceEditingProgressInput('...asking ai', 'done'), true);
  assert.equal(shouldReplaceEditingProgressInput('user typing', '782'), false);
  assert.equal(shouldReplaceEditingProgressInput('...asking', '...waiting'), false);
});

test('render signature skip still repairs editing progress input', () => {
  const input = { value: '...asking' };
  assert.equal(
    repairSkippedEditingProgressInput(input, {
      isEditing: true,
      displayValue: '782',
    }),
    true,
  );
  assert.equal(input.value, '782');
  assert.equal(
    repairSkippedEditingProgressInput(
      { value: 'user typing' },
      { isEditing: true, displayValue: '782' },
    ),
    false,
  );
});

test('AI render model prefers stored result over stale asking placeholder', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    storage: {
      getCellValue() {
        return '777+5';
      },
      getCellDisplayValue() {
        return '782';
      },
      getCellComputedValue() {
        return '782';
      },
      getCellState() {
        return 'stale';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'C2', {});
  assert.equal(model.displayValue, '782');
  assert.equal(model.showAISkeleton, false);
});

test('empty named cell render model shows its name as muted placeholder', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return null;
    },
    storage: {
      getCellValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellState() {
        return '';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
      getCellNameFor(sheetId, cellId) {
        return sheetId === 'sheet-1' && cellId === 'B4' ? 'campaignBrief' : '';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'B4', {});
  assert.equal(model.displayValue, 'campaignBrief');
  assert.equal(model.isEmptyNamedCellPlaceholder, true);
  assert.equal(model.formatMeta.fontSize, 12);
});

test('IMAGE formula render model shows raw formula in formula view after attachment result', () => {
  const app = {
    displayMode: 'formulas',
    parseAttachmentSource(value) {
      const text = String(value || '');
      if (!text.startsWith('__ATTACHMENT__:')) return null;
      return JSON.parse(text.slice('__ATTACHMENT__:'.length));
    },
    getCellMeta() {
      return null;
    },
    storage: {
      getCellValue() {
        return '=IMAGE(@D4)';
      },
      getCellDisplayValue() {
        return 'f8.png';
      },
      getCellComputedValue() {
        return '__ATTACHMENT__:{"name":"f8.png","type":"image/png","content":"","generated":true}';
      },
      getCellState() {
        return 'resolved';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'F8', {
    showFormulas: true,
  });
  assert.equal(model.displayValue, '=IMAGE(@D4)');
  assert.equal(model.attachment, null);
});

test('grid error render exposes full error message on output and status hover', () => {
  const output = createMockNode('cell-output');
  const lockNode = createMockNode('cell-lock-indicator');
  const statusNode = createMockNode('cell-status');
  const scheduleNode = createMockNode('cell-schedule-indicator');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output, lockNode, statusNode, scheduleNode];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };
  const errorMessage = 'Formula syntax error: Unexpected token ;';

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    '#ERROR',
    false,
    true,
    {
      error: true,
      errorTitle: errorMessage,
      state: 'error',
    },
  );

  assert.equal(output.getAttribute('title'), errorMessage);
  assert.equal(statusNode.getAttribute('title'), errorMessage);
  assert.equal(cell.getAttribute('title'), errorMessage);
});

test('grid billing error render shows top-up link', () => {
  const output = createMockNode('cell-output');
  const lockNode = createMockNode('cell-lock-indicator');
  const statusNode = createMockNode('cell-status');
  const scheduleNode = createMockNode('cell-schedule-indicator');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output, lockNode, statusNode, scheduleNode];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };
  const errorMessage = 'Balance low. Top up: /billing/top-up';

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    errorMessage,
    false,
    true,
    {
      error: true,
      errorTitle: errorMessage,
      state: 'error',
    },
  );

  assert.match(output.innerHTML, /cell-billing-top-up-link/);
  assert.match(output.innerHTML, /href='\/billing\/top-up'/);
  assert.match(output.innerHTML, /Balance low/);
  assert.match(output.innerHTML, />Top up</);
});
