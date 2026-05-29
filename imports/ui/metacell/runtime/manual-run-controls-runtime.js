import { AI_MODE } from './constants.js';
import { parseAttachmentSourceValue } from '../../../engine/attachment-source.js';
import { isOutdatedComputedRuntimeVersion } from '../../../lib/compute-runtime-status.js';

function normalizeCellId(cellId) {
  return String(cellId || '').trim().toUpperCase();
}

function normalizeSheetId(sheetId) {
  return String(sheetId || '').trim();
}

function getStorage(app) {
  return app && app.storage ? app.storage : null;
}

function getRawCellValue(app, sheetId, cellId) {
  const storage = getStorage(app);
  if (storage && typeof storage.getCellValue === 'function') {
    return String(storage.getCellValue(sheetId, cellId) || '');
  }
  if (
    String(sheetId || '') === String(app && app.activeSheetId || '') &&
    app &&
    typeof app.getRawCellValue === 'function'
  ) {
    return String(app.getRawCellValue(cellId) || '');
  }
  return '';
}

function getCellMeta(app, sheetId, cellId) {
  const storage = getStorage(app);
  if (storage && typeof storage.getCellMeta === 'function') {
    return storage.getCellMeta(sheetId, cellId);
  }
  if (
    String(sheetId || '') === String(app && app.activeSheetId || '') &&
    app &&
    typeof app.getCellMeta === 'function'
  ) {
    return app.getCellMeta(cellId);
  }
  return null;
}

function getCellState(app, sheetId, cellId) {
  const storage = getStorage(app);
  return storage && typeof storage.getCellState === 'function'
    ? String(storage.getCellState(sheetId, cellId) || '').trim().toLowerCase()
    : '';
}

function getCellDisplayValue(app, sheetId, cellId) {
  const storage = getStorage(app);
  return storage && typeof storage.getCellDisplayValue === 'function'
    ? String(storage.getCellDisplayValue(sheetId, cellId) || '')
    : '';
}

function getCellComputedValue(app, sheetId, cellId) {
  const storage = getStorage(app);
  return storage && typeof storage.getCellComputedValue === 'function'
    ? String(storage.getCellComputedValue(sheetId, cellId) || '')
    : '';
}

function getCellError(app, sheetId, cellId) {
  const storage = getStorage(app);
  return storage && typeof storage.getCellError === 'function'
    ? String(storage.getCellError(sheetId, cellId) || '')
    : '';
}

function getCellVersionInfo(app, sheetId, cellId) {
  const storage = getStorage(app);
  return storage && typeof storage.getCellVersionInfo === 'function'
    ? storage.getCellVersionInfo(sheetId, cellId) || {}
    : {};
}

function isManualMode(app) {
  return !!(
    app &&
    app.aiService &&
    typeof app.aiService.getMode === 'function' &&
    String(app.aiService.getMode() || '') === AI_MODE.manual
  );
}

function isFormulaLike(app, raw, meta) {
  const text = String(raw || '').trim();
  if (!text) return false;
  if (app && typeof app.isFormulaLikeRawValue === 'function') {
    try {
      return !!app.isFormulaLikeRawValue(text, meta);
    } catch (_error) {}
  }
  return text.charAt(0) === '=';
}

function hasOutdatedRuntime(app, sheetId, cellId) {
  const versionInfo = getCellVersionInfo(app, sheetId, cellId);
  return isOutdatedComputedRuntimeVersion(versionInfo);
}

function hasManualRunMessage(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return (
    text === '(manual: click update)' ||
    text.includes('click update to generate') ||
    text.includes('waiting for manual update')
  );
}

function hasGeneratedPendingAttachment(value) {
  const attachment = parseAttachmentSourceValue(value);
  return !!(
    attachment &&
    attachment.generated === true &&
    (attachment.pending === true || attachment.converting === true)
  );
}

function hasManualRunAttachment(value) {
  const attachment = parseAttachmentSourceValue(value);
  if (
    !attachment ||
    attachment.generated !== true ||
    (attachment.pending !== true && attachment.converting !== true)
  ) {
    return false;
  }
  return hasManualRunMessage(attachment.statusText);
}

export function isManualRunNeededCell(app, sheetId, cellId, options = {}) {
  if (!isManualMode(app)) return false;
  const normalizedSheetId = normalizeSheetId(sheetId);
  const normalizedCellId = normalizeCellId(cellId);
  if (!normalizedSheetId || !normalizedCellId) return false;
  const raw = Object.prototype.hasOwnProperty.call(options, 'raw')
    ? String(options.raw || '')
    : getRawCellValue(app, normalizedSheetId, normalizedCellId);
  const meta = getCellMeta(app, normalizedSheetId, normalizedCellId);
  if (!isFormulaLike(app, raw, meta)) return false;
  const state = Object.prototype.hasOwnProperty.call(options, 'cellState')
    ? String(options.cellState || '').trim().toLowerCase()
    : getCellState(app, normalizedSheetId, normalizedCellId);
  const displayValue = Object.prototype.hasOwnProperty.call(options, 'displayValue')
    ? String(options.displayValue || '')
    : getCellDisplayValue(app, normalizedSheetId, normalizedCellId);
  const computedValue = Object.prototype.hasOwnProperty.call(options, 'computedValue')
    ? String(options.computedValue || '')
    : getCellComputedValue(app, normalizedSheetId, normalizedCellId);
  const errorHint = Object.prototype.hasOwnProperty.call(options, 'errorHint')
    ? String(options.errorHint || '')
    : getCellError(app, normalizedSheetId, normalizedCellId);
  const waitingForManualRun =
    hasManualRunMessage(displayValue) ||
    hasManualRunMessage(errorHint) ||
    hasManualRunAttachment(displayValue) ||
    hasManualRunAttachment(computedValue);
  if (state === 'pending') {
    if (waitingForManualRun) return true;
    if (
      hasGeneratedPendingAttachment(displayValue) ||
      hasGeneratedPendingAttachment(computedValue)
    ) {
      return false;
    }
    return false;
  }
  if (state === 'stale') return true;
  return (
    waitingForManualRun ||
    hasOutdatedRuntime(app, normalizedSheetId, normalizedCellId)
  );
}

function collectFormulaDependencyRefs(app, sheetId, cellId, raw) {
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.collectCellDependencies !== 'function'
  ) {
    return [];
  }
  let dependencies = [];
  try {
    dependencies = app.formulaEngine.collectCellDependencies(sheetId, cellId, raw);
  } catch (_error) {
    dependencies = [];
  }
  const refs = [];
  const seen = Object.create(null);
  dependencies.forEach((dependency) => {
    if (!dependency || dependency.kind !== 'cell') return;
    const dependencySheetId = normalizeSheetId(dependency.sheetId || sheetId);
    const dependencyCellId = normalizeCellId(dependency.cellId);
    if (!dependencySheetId || !dependencyCellId) return;
    const key = dependencySheetId + ':' + dependencyCellId;
    if (seen[key]) return;
    seen[key] = true;
    refs.push({ sheetId: dependencySheetId, cellId: dependencyCellId });
  });
  return refs;
}

export function collectIncomingManualRunCellIds(app, sheetId, cellId) {
  const targetSheetId = normalizeSheetId(sheetId);
  const targetCellId = normalizeCellId(cellId);
  if (!targetSheetId || !targetCellId) return [];
  const result = [];
  const seen = Object.create(null);
  const visit = (currentSheetId, currentCellId) => {
    const key = normalizeSheetId(currentSheetId) + ':' + normalizeCellId(currentCellId);
    if (seen[key]) return;
    seen[key] = true;
    const raw = getRawCellValue(app, currentSheetId, currentCellId);
    const refs = collectFormulaDependencyRefs(app, currentSheetId, currentCellId, raw);
    refs.forEach((ref) => {
      if (isManualRunNeededCell(app, ref.sheetId, ref.cellId)) {
        visit(ref.sheetId, ref.cellId);
      }
    });
    if (
      String(currentSheetId || '') === targetSheetId &&
      isManualRunNeededCell(app, currentSheetId, currentCellId)
    ) {
      result.push(normalizeCellId(currentCellId));
    }
  };
  visit(targetSheetId, targetCellId);
  return result.filter((id, index, list) => id && list.indexOf(id) === index);
}

export function getManualRunControlState(app, sheetId, cellId, options = {}) {
  if (!isManualRunNeededCell(app, sheetId, cellId, options)) return null;
  const targets = collectIncomingManualRunCellIds(app, sheetId, cellId);
  if (targets.length > 1) {
    return {
      visible: true,
      action: 'all',
      label: 'Run All',
      title: 'Run this cell and its incoming dependencies',
      targetCellIds: targets,
    };
  }
  return {
    visible: true,
    action: 'single',
    label: 'Run',
    title: 'Run this cell',
    targetCellIds: [normalizeCellId(cellId)],
  };
}

export function installManualRunControlMethods(SpreadsheetApp) {
  if (!SpreadsheetApp || !SpreadsheetApp.prototype) return;
  SpreadsheetApp.prototype.collectIncomingManualRunCellIds =
    function collectIncomingManualRunCellIdsForApp(sheetId, cellId) {
      return collectIncomingManualRunCellIds(this, sheetId, cellId);
    };
}

export function setupManualRunControls(app) {
  if (!app || typeof document === 'undefined') return;
  if (typeof app.detachManualRunControls === 'function') {
    app.detachManualRunControls();
  }
  const handleClick = (event) => {
    const target =
      event && event.target && event.target.closest
        ? event.target.closest('.cell-manual-run-button')
        : null;
    if (!target || !target.dataset) return;
    event.preventDefault();
    event.stopPropagation();
    const sheetId = normalizeSheetId(target.dataset.sheetId || app.activeSheetId);
    const cellId = normalizeCellId(target.dataset.cellId);
    const action = String(target.dataset.action || 'single');
    if (!sheetId || !cellId || typeof app.runManualAIUpdate !== 'function') return;
    app.runManualAIUpdate({
      sheetId,
      cellId,
      runIncomingChain: action === 'all',
      forceRefreshAI: true,
    });
  };
  document.addEventListener('click', handleClick, true);
  app.detachManualRunControls = function detachManualRunControls() {
    document.removeEventListener('click', handleClick, true);
    app.detachManualRunControls = null;
  };
}
