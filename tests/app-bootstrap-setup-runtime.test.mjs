import test from 'node:test';
import assert from 'node:assert/strict';

import { scheduleStartupRecompute } from '../imports/ui/metacell/runtime/app-bootstrap-setup-runtime.js';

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
  assert.deepEqual(calls[0], {
    bypassPendingEdit: true,
    forceRefreshAI: false,
    skipExpectedRevision: true,
    computeReason: 'startup',
    computeReasonAI: 'startup',
    computeDispatchStrategy: 'refreshVisibleSheetFromServer',
    computeLocalMutation: false,
    computePreferServerRefresh: true,
  });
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
