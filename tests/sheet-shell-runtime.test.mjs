import test from 'node:test';
import assert from 'node:assert/strict';

import { switchToSheet } from '../imports/ui/metacell/runtime/sheet-shell-runtime.js';
import {
  flushSheetScrollPositionSave,
  restoreSheetActiveCell,
  restoreSheetScrollPosition,
  restoreSheetScrollPositionSoon,
  scheduleSheetScrollPositionSave,
  setupSheetScrollPositionPersistence,
} from '../imports/ui/metacell/runtime/sheet-scroll-position-runtime.js';

test('switchToSheet clears attachment previews and pending hover timer', () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const clearedTimers = [];

  globalThis.setTimeout = function () {
    return 12345;
  };
  globalThis.clearTimeout = function (timerId) {
    clearedTimers.push(timerId);
  };

  try {
    let floatingPreviewHideCount = 0;
    let contentOverlayHideCount = 0;

    const app = {
      activeSheetId: 'sheet-1',
      tabs: [
        { id: 'sheet-1', type: 'sheet' },
        { id: 'sheet-2', type: 'sheet' },
      ],
      attachmentPreviewTimer: 99,
      attachmentPreviewHideTimer: 77,
      findTabById(tabId) {
        return this.tabs.find((tab) => String(tab.id || '') === String(tabId || ''));
      },
      isReportActive() {
        return false;
      },
      isReportTab() {
        return false;
      },
      clearActiveInput() {},
      hideFloatingAttachmentPreview() {
        floatingPreviewHideCount += 1;
      },
      hideAttachmentContentOverlay() {
        contentOverlayHideCount += 1;
      },
      storage: {
        readTabs() {
          return app.tabs;
        },
        setActiveSheetId(sheetId) {
          app.savedActiveSheetId = sheetId;
        },
      },
      renderTabs() {},
      applyViewMode() {},
      publishUiState() {},
      applyActiveSheetLayout() {},
      updateSortIcons() {},
      syncCellNameInput() {},
      renderCurrentSheetFromStorage() {},
      ensureActiveCell() {},
    };

    switchToSheet(app, 'sheet-2');

    assert.deepEqual(clearedTimers, [99, 77]);
    assert.equal(app.attachmentPreviewTimer, null);
    assert.equal(app.attachmentPreviewHideTimer, null);
    assert.equal(floatingPreviewHideCount, 1);
    assert.equal(contentOverlayHideCount, 1);
    assert.equal(app.activeSheetId, 'sheet-2');
    assert.equal(app.savedActiveSheetId, 'sheet-2');
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test('sheet scroll position saves after scroll settles', () => {
  const originalWindow = globalThis.window;
  const timers = [];
  const clearedTimers = [];
  const stored = {};
  globalThis.window = {
    setTimeout(fn, delay) {
      const timer = { fn, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      clearedTimers.push(timer);
    },
    sessionStorage: {
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(stored, key)
          ? stored[key]
          : null;
      },
      setItem(key, value) {
        stored[key] = String(value);
      },
    },
  };

  try {
    const app = {
      sheetDocumentId: 'doc-1',
      activeSheetId: 'sheet-1',
      activeCellId: 'B2',
      tableWrap: {
        scrollLeft: 12,
        scrollTop: 34,
      },
    };

    assert.equal(scheduleSheetScrollPositionSave(app), true);
    app.tableWrap.scrollLeft = 56;
    app.tableWrap.scrollTop = 78;
    assert.equal(scheduleSheetScrollPositionSave(app), true);

    assert.equal(timers.length, 2);
    assert.equal(timers[0].delay, 180);
    assert.deepEqual(clearedTimers, [timers[0]]);
    assert.equal(app.sheetScrollPositionsById, undefined);

    timers[1].fn();

    assert.deepEqual(app.sheetScrollPositionsById['sheet-1'], {
      activeCellId: 'B2',
      left: 56,
      top: 78,
    });
    assert.match(
      stored['metacells:sheet-scroll-positions:doc-1'],
      /"sheet-1":\{"left":56,"top":78,"activeCellId":"B2"\}/,
    );
  } finally {
    globalThis.window = originalWindow;
  }
});

test('sheet scroll position restores from session storage after remount', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    sessionStorage: {
      getItem(key) {
        assert.equal(key, 'metacells:sheet-scroll-positions:doc-1');
        return '{"sheet-2":{"left":123,"top":456}}';
      },
    },
  };

  try {
    const app = {
      sheetDocumentId: 'doc-1',
      tableWrap: {
        scrollLeft: 0,
        scrollTop: 0,
      },
    };

    assert.equal(restoreSheetScrollPosition(app, 'sheet-2'), true);
    assert.equal(app.tableWrap.scrollLeft, 123);
    assert.equal(app.tableWrap.scrollTop, 456);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('sheet active cell restores from session storage after first render', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    sessionStorage: {
      getItem(key) {
        assert.equal(key, 'metacells:sheet-scroll-positions:doc-1');
        return '{"sheet-2":{"left":123,"top":456,"activeCellId":"C7"}}';
      },
    },
  };

  try {
    const input = { id: 'C7' };
    const app = {
      sheetDocumentId: 'doc-1',
      activeSheetId: 'sheet-2',
      getCellInput(cellId) {
        return cellId === 'C7' ? input : null;
      },
      setActiveInput(target) {
        this.activeInput = target;
        this.activeCellId = target && target.id ? target.id : '';
      },
    };

    assert.equal(restoreSheetActiveCell(app, 'sheet-2'), true);
    assert.equal(app.activeInput, input);
    assert.equal(app.activeCellId, 'C7');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('sheet scroll position flushes pending save before tab switch', () => {
  const originalWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(fn, delay) {
      const timer = { fn, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout() {},
  };

  try {
    const app = {
      activeSheetId: 'sheet-1',
      tableWrap: {
        scrollLeft: 42,
        scrollTop: 99,
      },
    };

    scheduleSheetScrollPositionSave(app);
    app.tableWrap.scrollLeft = 0;
    app.tableWrap.scrollTop = 0;

    assert.equal(flushSheetScrollPositionSave(app), true);
    assert.deepEqual(app.sheetScrollPositionsById['sheet-1'], {
      left: 42,
      top: 99,
    });
    assert.equal(app.pendingSheetScrollPositionSave, null);
    assert.equal(app.sheetScrollPositionSaveTimer, null);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('sheet scroll position restore repeats across frames after sheet switch', () => {
  const originalWindow = globalThis.window;
  const frameCallbacks = [];
  globalThis.window = {
    requestAnimationFrame(fn) {
      frameCallbacks.push(fn);
      return frameCallbacks.length;
    },
  };

  try {
    const app = {
      activeSheetId: 'sheet-2',
      tableWrap: {
        scrollLeft: 0,
        scrollTop: 0,
      },
      sheetScrollPositionsById: {
        'sheet-2': { left: 10, top: 20 },
      },
    };

    assert.equal(restoreSheetScrollPositionSoon(app, 'sheet-2'), true);
    assert.equal(app.tableWrap.scrollLeft, 10);
    assert.equal(app.tableWrap.scrollTop, 20);
    assert.equal(frameCallbacks.length, 1);

    app.tableWrap.scrollLeft = 0;
    app.tableWrap.scrollTop = 0;
    frameCallbacks.shift()();
    assert.equal(app.tableWrap.scrollLeft, 10);
    assert.equal(app.tableWrap.scrollTop, 20);
    assert.equal(frameCallbacks.length, 1);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('sheet scroll position restores saved position or resets unseen sheets', () => {
  const app = {
    tableWrap: {
      scrollLeft: 120,
      scrollTop: 240,
    },
    sheetScrollPositionsById: {
      'sheet-2': { left: 14, top: 28 },
    },
  };

  assert.equal(restoreSheetScrollPosition(app, 'sheet-2'), true);
  assert.equal(app.tableWrap.scrollLeft, 14);
  assert.equal(app.tableWrap.scrollTop, 28);

  assert.equal(restoreSheetScrollPosition(app, 'sheet-3'), true);
  assert.equal(app.tableWrap.scrollLeft, 0);
  assert.equal(app.tableWrap.scrollTop, 0);
});

test('switchToSheet saves current sheet scroll and restores target sheet scroll', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    requestAnimationFrame(fn) {
      fn();
      return 1;
    },
    setTimeout(fn) {
      fn();
      return 1;
    },
    clearTimeout() {},
  };

  try {
    const app = {
      activeSheetId: 'sheet-1',
      activeCellId: 'D4',
      tableWrap: {
        scrollLeft: 33,
        scrollTop: 44,
      },
      sheetScrollPositionsById: {
        'sheet-2': { left: 88, top: 99, activeCellId: 'C3' },
      },
      inputsById: {
        C3: { id: 'C3' },
      },
      tabs: [
        { id: 'sheet-1', type: 'sheet' },
        { id: 'sheet-2', type: 'sheet' },
      ],
      findTabById(tabId) {
        return this.tabs.find((tab) => String(tab.id || '') === String(tabId || ''));
      },
      isReportActive() {
        return false;
      },
      isReportTab() {
        return false;
      },
      clearActiveInput() {},
      storage: {
        readTabs() {
          return app.tabs;
        },
        setActiveSheetId(sheetId) {
          app.savedActiveSheetId = sheetId;
        },
      },
      renderTabs() {},
      applyViewMode() {},
      publishUiState() {},
      applyActiveSheetLayout() {},
      updateSortIcons() {},
      syncCellNameInput() {},
      renderCurrentSheetFromStorage() {},
      getCellInput(cellId) {
        return this.inputsById[cellId] || null;
      },
      setActiveInput(input) {
        this.activeInput = input;
        this.activeCellId = input && input.id ? input.id : '';
      },
      ensureActiveCell() {
        this.ensureActiveCellCalled = true;
      },
    };

    switchToSheet(app, 'sheet-2');

    assert.deepEqual(app.sheetScrollPositionsById['sheet-1'], {
      activeCellId: 'D4',
      left: 33,
      top: 44,
    });
    assert.equal(app.tableWrap.scrollLeft, 88);
    assert.equal(app.tableWrap.scrollTop, 99);
    assert.equal(app.activeCellId, 'C3');
    assert.equal(app.ensureActiveCellCalled, undefined);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('setupSheetScrollPositionPersistence records table scroll with debounce', () => {
  const originalWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(fn, delay) {
      const timer = { fn, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout() {},
  };

  try {
    let scrollHandler = null;
    let removedHandler = null;
    const app = {
      activeSheetId: 'sheet-1',
      activeCellId: 'B2',
      tableWrap: {
        scrollLeft: 7,
        scrollTop: 9,
        addEventListener(type, handler, options) {
          assert.equal(type, 'scroll');
          assert.deepEqual(options, { passive: true });
          scrollHandler = handler;
        },
        removeEventListener(type, handler) {
          assert.equal(type, 'scroll');
          removedHandler = handler;
        },
      },
    };

    assert.equal(setupSheetScrollPositionPersistence(app), true);
    assert.equal(typeof scrollHandler, 'function');
    scrollHandler();
    timers[0].fn();

    assert.deepEqual(app.sheetScrollPositionsById['sheet-1'], {
      activeCellId: 'B2',
      left: 7,
      top: 9,
    });

    app.detachSheetScrollPositionPersistence();
    assert.equal(removedHandler, scrollHandler);
    assert.equal(app.detachSheetScrollPositionPersistence, null);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('setupSheetScrollPositionPersistence saves active cell changes', () => {
  const originalWindow = globalThis.window;
  const stored = {};
  globalThis.window = {
    sessionStorage: {
      getItem() {
        return null;
      },
      setItem(key, value) {
        stored[key] = String(value);
      },
    },
  };

  try {
    const input = { id: 'E5' };
    const app = {
      sheetDocumentId: 'doc-1',
      activeSheetId: 'sheet-1',
      tableWrap: {
        scrollLeft: 11,
        scrollTop: 22,
        addEventListener() {},
        removeEventListener() {},
      },
      setActiveInput(target) {
        this.activeInput = target;
        this.activeCellId = target && target.id ? target.id : '';
      },
    };

    assert.equal(setupSheetScrollPositionPersistence(app), true);
    app.setActiveInput(input);

    assert.deepEqual(app.sheetScrollPositionsById['sheet-1'], {
      activeCellId: 'E5',
      left: 11,
      top: 22,
    });
    assert.match(
      stored['metacells:sheet-scroll-positions:doc-1'],
      /"activeCellId":"E5"/,
    );

    app.detachSheetScrollPositionPersistence();
    assert.equal(app.originalSetActiveInputForSheetViewState, null);
  } finally {
    globalThis.window = originalWindow;
  }
});
