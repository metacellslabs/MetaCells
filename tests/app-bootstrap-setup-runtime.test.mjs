import test from 'node:test';
import assert from 'node:assert/strict';

import {
  scheduleStartupRecompute,
  setupSpreadsheetAppBootstrap,
  setupSpreadsheetAppInteractive,
} from '../imports/ui/metacell/runtime/app-bootstrap-setup-runtime.js';

const originalWindow = globalThis.window;

function restoreWindow() {
  if (originalWindow === undefined) {
    delete globalThis.window;
    return;
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: originalWindow,
  });
}

test.afterEach(() => {
  restoreWindow();
});

function createStartupApp(overrides = {}) {
  const calls = [];
  const state = {
    uncomputed: true,
  };
  const app = {
    startupRecomputeDelayMs: 800,
    startupRecomputeConnectedDelayMs: 2000,
    startupRecomputeTimerId: null,
    activeSheetId: 'sheet-1',
    sheetDocumentId: 'doc-1',
    serverWorkbookRevision: '',
    serverPushEventsEnabled: false,
    serverPushConnectionState: 'disconnected',
    hasUncomputedCells() {
      return state.uncomputed;
    },
    hasActiveEditSession() {
      return false;
    },
    isReportActive() {
      return false;
    },
    refreshVisibleSheetFromServer(options) {
      calls.push(options);
      return Promise.resolve(null);
    },
    ...overrides,
  };
  return { app, calls, state };
}

test('scheduleStartupRecompute defers startup refresh until timer fires', () => {
  const timers = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      setTimeout(callback, delay) {
        timers.push({ callback, delay });
        return timers.length;
      },
      clearTimeout() {},
    },
  });

  const { app, calls } = createStartupApp();

  const scheduled = scheduleStartupRecompute(app);

  assert.equal(scheduled, true);
  assert.equal(calls.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 800);

  timers[0].callback();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].bypassPendingEdit, true);
  assert.equal(calls[0].forceRefreshAI, false);
  assert.equal(calls[0].skipExpectedRevision, true);
  assert.equal(calls[0].computeReason, 'startup');
  assert.equal(calls[0].computeReasonAI, 'startup');
  assert.equal(
    calls[0].computeDispatchStrategy,
    'refreshVisibleSheetFromServer',
  );
  assert.equal(calls[0].computeLocalMutation, false);
  assert.equal(calls[0].computePreferServerRefresh, true);
});

test('scheduleStartupRecompute skips refresh when runtime is already resolved before timer fires', () => {
  const timers = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      setTimeout(callback, delay) {
        timers.push({ callback, delay });
        return timers.length;
      },
      clearTimeout() {},
    },
  });

  const { app, calls, state } = createStartupApp();

  scheduleStartupRecompute(app);
  state.uncomputed = false;
  timers[0].callback();

  assert.equal(calls.length, 0);
});

test('scheduleStartupRecompute replaces an existing pending timer', () => {
  const timers = [];
  const cleared = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      setTimeout(callback, delay) {
        const id = timers.length + 1;
        timers.push({ id, callback, delay });
        return id;
      },
      clearTimeout(id) {
        cleared.push(id);
      },
    },
  });

  const { app } = createStartupApp();

  scheduleStartupRecompute(app);
  const firstTimerId = app.startupRecomputeTimerId;
  scheduleStartupRecompute(app);

  assert.equal(cleared.includes(firstTimerId), true);
  assert.equal(app.startupRecomputeTimerId, 2);
  assert.equal(timers.length, 2);
});

test('scheduleStartupRecompute uses longer delay when server push is connected', () => {
  const timers = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      setTimeout(callback, delay) {
        timers.push({ callback, delay });
        return timers.length;
      },
      clearTimeout() {},
    },
  });

  const { app } = createStartupApp({
    serverPushEventsEnabled: true,
    serverPushConnectionState: 'connected',
  });

  scheduleStartupRecompute(app);

  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 2000);
});

function createBootstrapApp(overrides = {}) {
  const calls = [];
  const app = {
    grid: {},
    sheetDocumentId: 'doc-1',
    activeSheetId: 'sheet-1',
    tableWrap: {
      scrollLeft: 0,
      scrollTop: 0,
      addEventListener() {},
      removeEventListener() {},
    },
    setupAIModeControls() {
      calls.push('setupAIModeControls');
    },
    setupDisplayModeControls() {
      calls.push('setupDisplayModeControls');
    },
    setupCellFormatControls() {
      calls.push('setupCellFormatControls');
    },
    setupCellPresentationControls() {
      calls.push('setupCellPresentationControls');
    },
    applyViewMode() {
      calls.push('applyViewMode');
    },
    isReportActive() {
      return false;
    },
    applyActiveSheetLayout() {
      calls.push('applyActiveSheetLayout');
    },
    renderCurrentSheetFromStorage() {
      calls.push({
        name: 'renderCurrentSheetFromStorage',
        left: this.tableWrap.scrollLeft,
        top: this.tableWrap.scrollTop,
      });
    },
    publishUiState() {
      calls.push('publishUiState');
    },
    ...overrides,
  };
  return { app, calls };
}

test('setupSpreadsheetAppBootstrap restores saved scroll before first render', () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      sessionStorage: {
        getItem(key) {
          assert.equal(key, 'metacells:sheet-scroll-positions:doc-1');
          return '{"sheet-1":{"left":17,"top":29}}';
        },
      },
    },
  });

  const { app, calls } = createBootstrapApp();

  setupSpreadsheetAppBootstrap(app);

  const renderCall = calls.find(
    (call) => call && call.name === 'renderCurrentSheetFromStorage',
  );
  assert.deepEqual(renderCall, {
    name: 'renderCurrentSheetFromStorage',
    left: 17,
    top: 29,
  });
});

test('setupSpreadsheetAppBootstrap restores saved active cell after first render', () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      sessionStorage: {
        getItem() {
          return '{"sheet-1":{"left":17,"top":29,"activeCellId":"D6"}}';
        },
      },
    },
  });

  const input = { id: 'D6' };
  const { app, calls } = createBootstrapApp({
    getCellInput(cellId) {
      return cellId === 'D6' ? input : null;
    },
    setActiveInput(target) {
      calls.push({
        name: 'setActiveInput',
        id: target && target.id ? target.id : '',
      });
      this.activeInput = target;
      this.activeCellId = target && target.id ? target.id : '';
    },
  });

  setupSpreadsheetAppBootstrap(app);

  assert.deepEqual(calls.find((call) => call.name === 'setActiveInput'), {
    name: 'setActiveInput',
    id: 'D6',
  });
  assert.equal(app.activeInput, input);
  assert.equal(app.activeCellId, 'D6');
});

test('setupSpreadsheetAppInteractive skips initial A1 focus when saved scroll exists', () => {
  const frameCallbacks = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      requestAnimationFrame(fn) {
        frameCallbacks.push(fn);
        return frameCallbacks.length;
      },
      sessionStorage: {
        getItem() {
          return '{"sheet-1":{"left":17,"top":29}}';
        },
      },
    },
  });

  let ensureActiveCellCalls = 0;
  const { app } = createBootstrapApp({
    startupRecomputeDelayMs: 800,
    startupRecomputeConnectedDelayMs: 2000,
    isReportActive() {
      return false;
    },
    setupColumnSort() {},
    setupGridResizing() {},
    setupButtons() {},
    setupRegionRecordingControls() {},
    setupCellNameControls() {},
    setupAttachmentControls() {},
    setupAssistantPanel() {},
    setupFormulaTrackerPanel() {},
    setupScheduleRunsDialog() {},
    setupBrainstormSessionDialog() {},
    setupEditorOverlay() {},
    bindGridInputEvents() {},
    bindHeaderSelectionEvents() {},
    bindFormulaBarEvents() {},
    setupMentionAutocomplete() {},
    setupFormulaAutocomplete() {},
    setupContextMenu() {},
    setupAttachmentLinkPreview() {},
    startUncomputedMonitor() {},
    renderTabs() {},
    ensureActiveCell() {
      ensureActiveCellCalls += 1;
    },
    hasUncomputedCells() {
      return false;
    },
    hasActiveEditSession() {
      return false;
    },
  });

  setupSpreadsheetAppInteractive(app);

  assert.equal(ensureActiveCellCalls, 0);
  assert.equal(app.tableWrap.scrollLeft, 17);
  assert.equal(app.tableWrap.scrollTop, 29);
});

test('setupSpreadsheetAppInteractive restores saved active cell instead of A1 focus', () => {
  const frameCallbacks = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      requestAnimationFrame(fn) {
        frameCallbacks.push(fn);
        return frameCallbacks.length;
      },
      sessionStorage: {
        getItem() {
          return '{"sheet-1":{"left":17,"top":29,"activeCellId":"D6"}}';
        },
        setItem() {},
      },
    },
  });

  const input = { id: 'D6' };
  let ensureActiveCellCalls = 0;
  const { app } = createBootstrapApp({
    startupRecomputeDelayMs: 800,
    startupRecomputeConnectedDelayMs: 2000,
    isReportActive() {
      return false;
    },
    setupColumnSort() {},
    setupGridResizing() {},
    setupButtons() {},
    setupRegionRecordingControls() {},
    setupCellNameControls() {},
    setupAttachmentControls() {},
    setupAssistantPanel() {},
    setupFormulaTrackerPanel() {},
    setupScheduleRunsDialog() {},
    setupBrainstormSessionDialog() {},
    setupEditorOverlay() {},
    bindGridInputEvents() {},
    bindHeaderSelectionEvents() {},
    bindFormulaBarEvents() {},
    setupMentionAutocomplete() {},
    setupFormulaAutocomplete() {},
    setupContextMenu() {},
    setupAttachmentLinkPreview() {},
    startUncomputedMonitor() {},
    renderTabs() {},
    getCellInput(cellId) {
      return cellId === 'D6' ? input : null;
    },
    setActiveInput(target) {
      this.activeInput = target;
      this.activeCellId = target && target.id ? target.id : '';
    },
    ensureActiveCell() {
      ensureActiveCellCalls += 1;
    },
    hasUncomputedCells() {
      return false;
    },
    hasActiveEditSession() {
      return false;
    },
  });

  setupSpreadsheetAppInteractive(app);

  assert.equal(ensureActiveCellCalls, 0);
  assert.equal(app.activeInput, input);
  assert.equal(app.activeCellId, 'D6');
});
