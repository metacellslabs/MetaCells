var SHEET_SCROLL_SAVE_DELAY_MS = 180;
var SHEET_SCROLL_RESTORE_FRAME_COUNT = 4;

function normalizeSheetId(sheetId) {
  return String(sheetId || '').trim();
}

function getTimerApi() {
  if (
    typeof window !== 'undefined' &&
    window &&
    typeof window.setTimeout === 'function'
  ) {
    return window;
  }
  return globalThis;
}

function getStorageKey(app) {
  var workbookId = normalizeSheetId(app && app.sheetDocumentId);
  if (!workbookId) return '';
  return 'metacells:sheet-scroll-positions:' + workbookId;
}

function readPersistedScrollPositions(app) {
  var key = getStorageKey(app);
  if (
    !key ||
    typeof window === 'undefined' ||
    !window ||
    !window.sessionStorage
  ) {
    return null;
  }
  try {
    var raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function persistScrollPositions(app) {
  var key = getStorageKey(app);
  if (
    !key ||
    typeof window === 'undefined' ||
    !window ||
    !window.sessionStorage ||
    !app ||
    !app.sheetScrollPositionsById
  ) {
    return false;
  }
  try {
    window.sessionStorage.setItem(
      key,
      JSON.stringify(app.sheetScrollPositionsById),
    );
    return true;
  } catch (_error) {
    return false;
  }
}

function ensureScrollPositionState(app) {
  if (!app) return null;
  if (!app.sheetScrollPositionsById) {
    app.sheetScrollPositionsById =
      readPersistedScrollPositions(app) || Object.create(null);
  }
  return app.sheetScrollPositionsById;
}

function readTableScrollPosition(app) {
  if (!app || !app.tableWrap) return null;
  return {
    left: Math.max(0, Math.round(Number(app.tableWrap.scrollLeft) || 0)),
    top: Math.max(0, Math.round(Number(app.tableWrap.scrollTop) || 0)),
  };
}

function readActiveCellId(app) {
  var raw =
    (app && app.activeInput && app.activeInput.id) ||
    (app && app.activeCellId) ||
    '';
  return String(raw || '').trim().toUpperCase();
}

function writeTableScrollPosition(app, position) {
  if (!app || !app.tableWrap) return false;
  var source = position && typeof position === 'object' ? position : {};
  app.tableWrap.scrollLeft = Math.max(0, Math.round(Number(source.left) || 0));
  app.tableWrap.scrollTop = Math.max(0, Math.round(Number(source.top) || 0));
  return true;
}

function getCellInput(app, cellId) {
  var normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!app || !normalizedCellId) return null;
  if (typeof app.getCellInput === 'function') {
    return app.getCellInput(normalizedCellId);
  }
  return app.inputById && app.inputById[normalizedCellId]
    ? app.inputById[normalizedCellId]
    : null;
}

export function saveSheetScrollPosition(app, sheetId, position) {
  var targetSheetId = normalizeSheetId(sheetId);
  if (!app || !targetSheetId) return false;
  var source = position || readTableScrollPosition(app);
  if (!source) return false;
  var activeCellId = readActiveCellId(app);
  var state = ensureScrollPositionState(app);
  state[targetSheetId] = {
    left: Math.max(0, Math.round(Number(source.left) || 0)),
    top: Math.max(0, Math.round(Number(source.top) || 0)),
  };
  if (activeCellId) {
    state[targetSheetId].activeCellId = activeCellId;
  }
  persistScrollPositions(app);
  return true;
}

export function scheduleSheetScrollPositionSave(app, sheetId, position) {
  if (!app) return false;
  var targetSheetId = normalizeSheetId(sheetId || app.activeSheetId);
  if (!targetSheetId) return false;
  var source = position || readTableScrollPosition(app);
  if (!source) return false;
  var timerApi = getTimerApi();
  if (
    app.sheetScrollPositionSaveTimer &&
    typeof timerApi.clearTimeout === 'function'
  ) {
    timerApi.clearTimeout(app.sheetScrollPositionSaveTimer);
  }
  app.pendingSheetScrollPositionSave = {
    sheetId: targetSheetId,
    left: Math.max(0, Math.round(Number(source.left) || 0)),
    top: Math.max(0, Math.round(Number(source.top) || 0)),
  };
  app.sheetScrollPositionSaveTimer = timerApi.setTimeout(function () {
    var pending = app.pendingSheetScrollPositionSave;
    app.pendingSheetScrollPositionSave = null;
    app.sheetScrollPositionSaveTimer = null;
    if (!pending) return;
    saveSheetScrollPosition(app, pending.sheetId, pending);
  }, SHEET_SCROLL_SAVE_DELAY_MS);
  return true;
}

export function flushSheetScrollPositionSave(app) {
  if (!app) return false;
  var timerApi = getTimerApi();
  if (
    app.sheetScrollPositionSaveTimer &&
    typeof timerApi.clearTimeout === 'function'
  ) {
    timerApi.clearTimeout(app.sheetScrollPositionSaveTimer);
    app.sheetScrollPositionSaveTimer = null;
  }
  var pending = app.pendingSheetScrollPositionSave;
  app.pendingSheetScrollPositionSave = null;
  if (pending) {
    return saveSheetScrollPosition(app, pending.sheetId, pending);
  }
  return saveSheetScrollPosition(app, app.activeSheetId);
}

export function restoreSheetScrollPosition(app, sheetId) {
  var targetSheetId = normalizeSheetId(sheetId || (app && app.activeSheetId));
  if (!app || !app.tableWrap || !targetSheetId) return false;
  var state = ensureScrollPositionState(app);
  var position = state[targetSheetId] || { left: 0, top: 0 };
  writeTableScrollPosition(app, position);
  return true;
}

export function hasSavedSheetScrollPosition(app, sheetId) {
  var targetSheetId = normalizeSheetId(sheetId || (app && app.activeSheetId));
  if (!app || !targetSheetId) return false;
  var state = ensureScrollPositionState(app);
  return !!(
    state &&
    state[targetSheetId] &&
    typeof state[targetSheetId] === 'object'
  );
}

export function hasSavedSheetActiveCell(app, sheetId) {
  var targetSheetId = normalizeSheetId(sheetId || (app && app.activeSheetId));
  if (!app || !targetSheetId) return false;
  var state = ensureScrollPositionState(app);
  return !!String(
    (state && state[targetSheetId] && state[targetSheetId].activeCellId) || '',
  ).trim();
}

export function restoreSheetActiveCell(app, sheetId) {
  var targetSheetId = normalizeSheetId(sheetId || (app && app.activeSheetId));
  if (
    !app ||
    !targetSheetId ||
    normalizeSheetId(app.activeSheetId) !== targetSheetId
  ) {
    return false;
  }
  var state = ensureScrollPositionState(app);
  var activeCellId = String(
    (state && state[targetSheetId] && state[targetSheetId].activeCellId) || '',
  )
    .trim()
    .toUpperCase();
  if (!activeCellId) return false;
  var input = getCellInput(app, activeCellId);
  if (!input || typeof app.setActiveInput !== 'function') return false;
  app.setActiveInput(input);
  return true;
}

export function restoreSheetScrollPositionSoon(app, sheetId) {
  if (!app) return false;
  var targetSheetId = normalizeSheetId(sheetId || app.activeSheetId);
  if (!targetSheetId) return false;
  var remainingFrames = SHEET_SCROLL_RESTORE_FRAME_COUNT;
  var run = function () {
    if (normalizeSheetId(app.activeSheetId) !== targetSheetId) return;
    restoreSheetScrollPosition(app, targetSheetId);
    remainingFrames -= 1;
    if (remainingFrames <= 0) return;
    schedule(run);
  };
  var schedule = function (callback) {
    if (
      typeof window !== 'undefined' &&
      window &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      window.requestAnimationFrame(callback);
    } else {
      getTimerApi().setTimeout(callback, 0);
    }
  };
  run();
  return true;
}

export function resetSheetScrollPosition(app, sheetId) {
  var targetSheetId = normalizeSheetId(sheetId);
  if (!app || !targetSheetId) return false;
  var state = ensureScrollPositionState(app);
  delete state[targetSheetId];
  persistScrollPositions(app);
  return true;
}

export function clearSheetScrollPositionPersistence(app) {
  if (!app) return false;
  var key = getStorageKey(app);
  if (
    key &&
    typeof window !== 'undefined' &&
    window &&
    window.sessionStorage
  ) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (_error) {}
  }
  app.sheetScrollPositionsById = Object.create(null);
  return true;
}

export function setupSheetScrollPositionPersistence(app) {
  if (!app || !app.tableWrap || app.detachSheetScrollPositionPersistence) {
    return false;
  }
  ensureScrollPositionState(app);
  var handleScroll = function () {
    scheduleSheetScrollPositionSave(
      app,
      app.activeSheetId,
      readTableScrollPosition(app),
    );
  };
  var originalSetActiveInput =
    typeof app.setActiveInput === 'function' ? app.setActiveInput : null;
  if (originalSetActiveInput && !app.originalSetActiveInputForSheetViewState) {
    app.originalSetActiveInputForSheetViewState = originalSetActiveInput;
    app.setActiveInput = function (input) {
      var result = app.originalSetActiveInputForSheetViewState.call(app, input);
      saveSheetScrollPosition(app, app.activeSheetId);
      return result;
    };
  }
  app.tableWrap.addEventListener('scroll', handleScroll, { passive: true });
  app.detachSheetScrollPositionPersistence = function () {
    if (app.tableWrap) {
      app.tableWrap.removeEventListener('scroll', handleScroll);
    }
    if (app.originalSetActiveInputForSheetViewState) {
      app.setActiveInput = app.originalSetActiveInputForSheetViewState;
      app.originalSetActiveInputForSheetViewState = null;
    }
    if (app.sheetScrollPositionSaveTimer) {
      getTimerApi().clearTimeout(app.sheetScrollPositionSaveTimer);
      app.sheetScrollPositionSaveTimer = null;
    }
    app.pendingSheetScrollPositionSave = null;
    app.detachSheetScrollPositionPersistence = null;
  };
  return true;
}
