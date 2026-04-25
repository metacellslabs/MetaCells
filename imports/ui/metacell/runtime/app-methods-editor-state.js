import {
  clearEditingSession as clearEditingSessionRuntime,
  getEditingSessionDraft as getEditingSessionDraftRuntime,
  isEditingCell as isEditingCellRuntime,
} from './editing-session-runtime.js';

export function installEditorStateMethods(SpreadsheetApp) {
  if (!SpreadsheetApp || !SpreadsheetApp.prototype) return;

  SpreadsheetApp.prototype.getActiveCellInput = function () {
    return this.activeInput || null;
  };

  SpreadsheetApp.prototype.getVisibleSheetId = function () {
    return String(this.activeSheetId || '');
  };

  SpreadsheetApp.prototype.getEditingOwnerSheetId = function () {
    return this.getVisibleSheetId();
  };

  SpreadsheetApp.prototype.getEditingSessionDraft = function (cellId) {
    return getEditingSessionDraftRuntime(this, cellId);
  };

  SpreadsheetApp.prototype.clearEditingSession = function (options) {
    clearEditingSessionRuntime(this, options);
    if (typeof this.publishUiState === 'function') this.publishUiState();
  };

  SpreadsheetApp.prototype.isEditingCell = function (input) {
    return isEditingCellRuntime(this, input);
  };
}
