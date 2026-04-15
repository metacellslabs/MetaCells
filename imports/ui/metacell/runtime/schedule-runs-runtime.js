import { resolveSelectionSourceCellId } from './selection-source-runtime.js';

function updateScheduleRunsUiState(app, nextState) {
  app.scheduleRunsUiState = {
    ...(app.scheduleRunsUiState && typeof app.scheduleRunsUiState === 'object'
      ? app.scheduleRunsUiState
      : null),
    ...(nextState && typeof nextState === 'object' ? nextState : null),
  };
  if (typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

export function getScheduleRunsUiState(app) {
  var state =
    app && app.scheduleRunsUiState && typeof app.scheduleRunsUiState === 'object'
      ? app.scheduleRunsUiState
      : null;
  return {
    open: state ? state.open === true : false,
    sheetId: state ? String(state.sheetId || '') : '',
    cellId: state ? String(state.cellId || '').toUpperCase() : '',
  };
}

export function setupScheduleRunsDialog(app) {
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') hideScheduleRunsDialog(app);
  });
}

export function showScheduleRunsForCell(app, cellId) {
  var targetCellId = resolveSelectionSourceCellId(app, cellId);
  if (!targetCellId) return;
  updateScheduleRunsUiState(app, {
    open: true,
    sheetId:
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || app.activeSheetId || '')
        : String(app.activeSheetId || ''),
    cellId: targetCellId,
  });
}

export function showScheduleRunsForContextCell(app) {
  if (!app.contextMenuState || app.contextMenuState.type !== 'cell') return;
  var cellId = app.cellIdFrom(app.contextMenuState.col, app.contextMenuState.row);
  showScheduleRunsForCell(app, cellId);
}

export function hideScheduleRunsDialog(app) {
  updateScheduleRunsUiState(app, {
    open: false,
    sheetId: '',
    cellId: '',
  });
}
