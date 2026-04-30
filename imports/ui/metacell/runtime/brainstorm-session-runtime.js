import { rpc } from '../../../../lib/rpc-client.js';
import { resolveSelectionSourceCellId } from './selection-source-runtime.js';

function publish(app) {
  if (app && typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || app.activeSheetId || '')
    : String(app.activeSheetId || '');
}

function updateBrainstormSessionUiState(app, nextState) {
  app.brainstormSessionUiState = {
    ...(app.brainstormSessionUiState &&
    typeof app.brainstormSessionUiState === 'object'
      ? app.brainstormSessionUiState
      : null),
    ...(nextState && typeof nextState === 'object' ? nextState : null),
  };
  publish(app);
}

export function getBrainstormSessionUiState(app) {
  const state =
    app && app.brainstormSessionUiState && typeof app.brainstormSessionUiState === 'object'
      ? app.brainstormSessionUiState
      : null;
  return {
    open: state ? state.open === true : false,
    loading: state ? state.loading === true : false,
    sheetId: state ? String(state.sheetId || '') : '',
    cellId: state ? String(state.cellId || '').toUpperCase() : '',
    session: state && state.session && typeof state.session === 'object'
      ? state.session
      : null,
    errorText: state ? String(state.errorText || '') : '',
  };
}

export function setupBrainstormSessionDialog(app) {
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') hideBrainstormSessionDialog(app);
  });
}

export function showBrainstormSessionForCell(app, cellId) {
  const targetCellId = resolveSelectionSourceCellId(app, cellId);
  const sheetId = getVisibleSheetId(app);
  const sheetDocumentId = String(app && app.sheetDocumentId ? app.sheetDocumentId : '');
  if (!targetCellId || !sheetId || !sheetDocumentId) return Promise.resolve(null);

  updateBrainstormSessionUiState(app, {
    open: true,
    loading: true,
    sheetId,
    cellId: targetCellId,
    session: null,
    errorText: '',
  });

  return rpc('ai.getBrainstormSession', sheetDocumentId, sheetId, targetCellId)
    .then((session) => {
      updateBrainstormSessionUiState(app, {
        loading: false,
        session: session || null,
        errorText: '',
      });
      return session || null;
    })
    .catch((error) => {
      updateBrainstormSessionUiState(app, {
        loading: false,
        session: null,
        errorText: String(
          (error && (error.reason || error.message)) ||
            'Failed to load BRAINSTORM session',
        ),
      });
      return null;
    });
}

export function showBrainstormSessionForContextCell(app) {
  if (!app.contextMenuState || app.contextMenuState.type !== 'cell') {
    return Promise.resolve(null);
  }
  const cellId = app.cellIdFrom(app.contextMenuState.col, app.contextMenuState.row);
  return showBrainstormSessionForCell(app, cellId);
}

export function hideBrainstormSessionDialog(app) {
  updateBrainstormSessionUiState(app, {
    open: false,
    loading: false,
    sheetId: '',
    cellId: '',
    session: null,
    errorText: '',
  });
}
