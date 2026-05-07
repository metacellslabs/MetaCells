import { rpc } from '../../../../lib/rpc-client.js';
import { buildFormulaBarRawValue } from './formula-bar-display-runtime.js';
import {
  createCellUpdateTrace,
  shouldProfileCellUpdatesClient,
  traceCellUpdateClient,
} from '../../../lib/cell-update-profile.js';
import { notifyRuntimeMessage } from './app-notification-runtime.js';

export function installCellUpdateMethods(SpreadsheetApp) {
  if (!SpreadsheetApp || !SpreadsheetApp.prototype) return;

  SpreadsheetApp.prototype.showLockedCellsNotice =
    function showLockedCellsNotice(cellIds) {
      var ids = Array.isArray(cellIds) ? cellIds.filter(Boolean) : [];
      var label = ids.slice(0, 3).join(', ');
      var suffix = ids.length > 3 ? ' +' + String(ids.length - 3) : '';
      notifyRuntimeMessage({
        tone: 'info',
        title: 'Locked cells',
        body: ids.length
          ? 'Locked cells cannot be changed: ' + label + suffix
          : 'Locked cells cannot be changed.',
      });
    };

  SpreadsheetApp.prototype.getLockedSourceCellIds =
    function getLockedSourceCellIds(cellIds, sheetId) {
      var ids = Array.isArray(cellIds) ? cellIds : [];
      var targetSheetId =
        sheetId != null ? String(sheetId || '') : String(this.activeSheetId || '');
      var locked = [];
      for (var i = 0; i < ids.length; i++) {
        var cellId = String(ids[i] || '').toUpperCase();
        if (!cellId) continue;
        if (typeof this.isCellLocked === 'function' && this.isCellLocked(cellId, targetSheetId)) {
          locked.push(cellId);
        }
      }
      return locked;
    };

  SpreadsheetApp.prototype.ensureEditableSourceCells =
    function ensureEditableSourceCells(cellIds, options) {
      var locked = this.getLockedSourceCellIds(
        cellIds,
        options && options.sheetId,
      );
      if (!locked.length) return true;
      if (!options || options.alert !== false) {
        this.showLockedCellsNotice(locked);
      }
      return false;
    };

  SpreadsheetApp.prototype.hasPendingPersistence =
    function hasPendingPersistence() {
      if (
        this.syncController &&
        typeof this.syncController.hasPendingPersistence === 'function'
      ) {
        return this.syncController.hasPendingPersistence();
      }
      return !!(
        this.storage &&
        this.storage.storage &&
        typeof this.storage.storage.hasPendingPersistence === 'function' &&
        this.storage.storage.hasPendingPersistence()
      );
    };

  SpreadsheetApp.prototype.hasActiveEditSession =
    function hasActiveEditSession() {
      if (
        this.syncController &&
        typeof this.syncController.getState === 'function'
      ) {
        var syncState = this.syncController.getState();
        if (syncState && syncState.localEditActive === true) return true;
      }
      return !!(
        this.activeInput &&
        typeof this.isEditingCell === 'function' &&
        this.isEditingCell(this.activeInput)
      );
    };

  SpreadsheetApp.prototype.hasUnsavedFormulaBarEdit =
    function hasUnsavedFormulaBarEdit() {
    if (!this.activeInput || !this.formulaInput) return false;
    if (document.activeElement !== this.formulaInput) return false;

    var currentFormulaValue = String(
      this.formulaInput.value == null ? '' : this.formulaInput.value,
    );
    currentFormulaValue = buildFormulaBarRawValue(this, currentFormulaValue, {
      cellId: this.activeInput.id,
    });
    var storedRawValue = String(this.getRawCellValue(this.activeInput.id) || '');
    return currentFormulaValue !== storedRawValue;
  };

  SpreadsheetApp.prototype.hasPendingLocalEdit = function hasPendingLocalEdit() {
    return this.hasActiveEditSession() || this.hasUnsavedFormulaBarEdit();
  };

  SpreadsheetApp.prototype.syncAIDraftLock = function syncAIDraftLock() {
    if (!this.aiService || typeof this.aiService.setEditDraftLock !== 'function')
      return;
    var aiDraftLocked = this.hasPendingLocalEdit();
    var serverEditLocked =
      typeof this.hasActiveEditSession === 'function' &&
      this.hasActiveEditSession();
    this.aiService.setEditDraftLock(aiDraftLocked);
    this.syncServerEditLock(serverEditLocked);
  };

  SpreadsheetApp.prototype.syncServerEditLock = function syncServerEditLock(locked) {
    var nextKey = '';
    if (
      locked &&
      this.sheetDocumentId &&
      this.activeSheetId &&
      this.activeInput &&
      this.activeInput.id
    ) {
      nextKey = [
        String(this.sheetDocumentId || ''),
        String(this.activeSheetId || ''),
        String(this.activeInput.id || '').toUpperCase(),
      ].join(':');
    }

    if (nextKey === this.currentServerEditLockKey) return;

    var releaseKey = this.currentServerEditLockKey;
    this.currentServerEditLockKey = nextKey;

    if (releaseKey) {
      var releaseParts = releaseKey.split(':');
      this.editLockSequence += 1;
      rpc(
        'ai.setSourceEditLock',
        releaseParts[0],
        releaseParts[1],
        releaseParts.slice(2).join(':'),
        false,
        String(this.editLockOwnerId || ''),
        this.editLockSequence,
      ).catch(function () {});
    }

    if (nextKey) {
      var acquireParts = nextKey.split(':');
      this.editLockSequence += 1;
      rpc(
        'ai.setSourceEditLock',
        acquireParts[0],
        acquireParts[1],
        acquireParts.slice(2).join(':'),
        true,
        String(this.editLockOwnerId || ''),
        this.editLockSequence,
      ).catch(function () {});
    }
  };

  SpreadsheetApp.prototype.setRawCellValue = function setRawCellValue(cellId, value, meta) {
    var normalizedCellId = String(cellId || '').toUpperCase();
    if (
      typeof this.ensureEditableSourceCells === 'function' &&
      !this.ensureEditableSourceCells([normalizedCellId])
    ) {
      return false;
    }
    var nextRaw = String(value == null ? '' : value);
    var previousRaw = String(
      this.storage.getCellValue(this.activeSheetId, normalizedCellId) || '',
    );

    if (
      previousRaw !== nextRaw &&
      typeof this.clearGeneratedResultCellsForSource === 'function'
    ) {
      this.clearGeneratedResultCellsForSource(
        this.activeSheetId,
        normalizedCellId,
        previousRaw,
      );
    }

    this.storage.setCellValue(this.activeSheetId, normalizedCellId, nextRaw, meta);
    return true;
  };

  SpreadsheetApp.prototype.hasRawCellChanged = function hasRawCellChanged(
    cellId,
    nextRawValue,
  ) {
    var next = String(nextRawValue == null ? '' : nextRawValue);
    var start = Object.prototype.hasOwnProperty.call(this.editStartRawByCell, cellId)
      ? this.editStartRawByCell[cellId]
      : this.getRawCellValue(cellId);
    return start !== next;
  };

  SpreadsheetApp.prototype.isFormulaLikeRawValue = function isFormulaLikeRawValue(rawValue) {
    var raw = String(rawValue == null ? '' : rawValue);
    return !!raw && (raw.charAt(0) === '=' || isAIFormula(raw, null));
  };

  SpreadsheetApp.prototype.beginCellUpdateTrace = function beginCellUpdateTrace(
    cellId,
    rawValue,
  ) {
    if (!shouldProfileCellUpdatesClient()) return null;
    var trace = createCellUpdateTrace({
      sheetId: this.activeSheetId,
      cellId: String(cellId || '').toUpperCase(),
      rawKind: this.isFormulaLikeRawValue(rawValue) ? 'formula' : 'value',
    });
    traceCellUpdateClient(trace, 'edit.commit.start');
    return trace;
  };
}
import { isAIFormula } from '../../../lib/ai-formula.js';
