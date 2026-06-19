import { AI_MODE } from './constants.js';
import {
  isAIFormula,
  isExplicitAsyncAIFormula,
} from '../../../lib/ai-formula.js';
import { isOutdatedComputedRuntimeVersion } from '../../../lib/compute-runtime-status.js';
import {
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../../lib/cell-state.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  CELL_EXECUTION_STATES,
  resolveCellRuntimeState,
} from './cell-ui-projection-runtime.js';

export const MANUAL_RUN_ELIGIBILITY_STATES = Object.freeze({
  HIDDEN: 'hidden',
  READY: 'ready',
});

export const MANUAL_RUN_ELIGIBILITY_REASONS = Object.freeze({
  MANUAL_MESSAGE: 'manual_message',
  GENERATED_ARTIFACT_INTENT: 'generated_artifact_intent',
  MANUAL_RUNNABLE_STALE_FORMULA: 'manual_runnable_stale_formula',
  OUTDATED_MANUAL_RUNNABLE_FORMULA: 'outdated_manual_runnable_formula',
  ACTIVE_ARTIFACT_GENERATION: 'active_artifact_generation',
  NOT_ELIGIBLE: 'not_eligible',
});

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
  return normalizeCellStatusCode(
    storage && typeof storage.getCellState === 'function'
      ? storage.getCellState(sheetId, cellId)
      : '',
    CELL_STATUSES.EMPTY,
  );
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
  if (isAIFormula(text, meta) || isExplicitAsyncAIFormula(text, meta)) {
    return true;
  }
  if (app && typeof app.isFormulaLikeRawValue === 'function') {
    try {
      return !!app.isFormulaLikeRawValue(text, meta);
    } catch (_error) {}
  }
  return text.charAt(0) === '=';
}

function isManualRunnableFormula(app, raw, meta) {
  const text = String(raw || '').trim();
  if (!text) return false;
  if (app && typeof app.isExplicitAsyncFormulaRaw === 'function') {
    try {
      if (app.isExplicitAsyncFormulaRaw(text)) return true;
    } catch (_error) {}
  }
  if (isAIFormula(text, meta) || isExplicitAsyncAIFormula(text, meta)) {
    return true;
  }
  return /(^|[^A-Za-z0-9_])(BRAINSTORM|PERSON|CONFIRM|INTERACT|RUN_AT|RUN_ON|IMAGE|VIDEO|AUDIO|MUSIC|SAY|CREATE_CONTENT|WEBSITE|DOCX|PDF|XLS|FILE|SHORT)\s*\(/i.test(
    text.charAt(0) === '=' ? text.substring(1) : text,
  );
}

function getManualRunIntentKind(raw, meta) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^\s*=\s*IMAGE\s*\(/i.test(text)) return 'image';
  if (/^\s*=\s*VIDEO\s*\(/i.test(text)) return 'video';
  if (/^\s*=\s*(AUDIO|MUSIC|SAY)\s*\(/i.test(text)) return 'audio';
  return isAIFormula(text, meta) ? 'text' : '';
}

function hasOutdatedRuntime(app, sheetId, cellId) {
  const versionInfo = getCellVersionInfo(app, sheetId, cellId);
  return isOutdatedComputedRuntimeVersion(versionInfo);
}

function hasManualRunMessage(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return text === runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED).toLowerCase();
}

function getCellRuntimeState(app, sheetId, cellId, raw, state, displayValue, computedValue, errorHint) {
  return resolveCellRuntimeState(app, sheetId, cellId, {
    rawValue: raw,
    cellState: state,
    displayValue,
    computedValue,
    errorHint,
  });
}

export function resolveManualRunEligibility(input) {
  const source = input && typeof input === 'object' ? input : {};
  const state = normalizeCellStatusCode(source.cellState, CELL_STATUSES.EMPTY);
  const runtimeState =
    source.runtimeState && typeof source.runtimeState === 'object'
      ? source.runtimeState
      : {};
  const waitingForManualRun = source.waitingForManualRun === true;
  const waitingForGeneratedArtifactRun =
    source.waitingForGeneratedArtifactRun === true;
  const manualRunnableFormula = source.manualRunnableFormula === true;
  const outdatedRuntime = source.outdatedRuntime === true;

  if (state === CELL_STATUSES.PENDING) {
    if (waitingForManualRun) {
      return {
        state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
        reason: MANUAL_RUN_ELIGIBILITY_REASONS.MANUAL_MESSAGE,
      };
    }
    if (waitingForGeneratedArtifactRun) {
      return {
        state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
        reason: MANUAL_RUN_ELIGIBILITY_REASONS.GENERATED_ARTIFACT_INTENT,
      };
    }
    if (runtimeState.artifactState === CELL_ARTIFACT_LIFECYCLES.PENDING) {
      return {
        state: MANUAL_RUN_ELIGIBILITY_STATES.HIDDEN,
        reason: MANUAL_RUN_ELIGIBILITY_REASONS.ACTIVE_ARTIFACT_GENERATION,
      };
    }
    return {
      state: MANUAL_RUN_ELIGIBILITY_STATES.HIDDEN,
      reason: MANUAL_RUN_ELIGIBILITY_REASONS.NOT_ELIGIBLE,
    };
  }

  if (state === CELL_STATUSES.STALE) {
    if (waitingForManualRun) {
      return {
        state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
        reason: MANUAL_RUN_ELIGIBILITY_REASONS.MANUAL_MESSAGE,
      };
    }
    if (waitingForGeneratedArtifactRun) {
      return {
        state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
        reason: MANUAL_RUN_ELIGIBILITY_REASONS.GENERATED_ARTIFACT_INTENT,
      };
    }
    if (manualRunnableFormula) {
      return {
        state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
        reason: MANUAL_RUN_ELIGIBILITY_REASONS.MANUAL_RUNNABLE_STALE_FORMULA,
      };
    }
    return {
      state: MANUAL_RUN_ELIGIBILITY_STATES.HIDDEN,
      reason: MANUAL_RUN_ELIGIBILITY_REASONS.NOT_ELIGIBLE,
    };
  }

  if (waitingForManualRun) {
    return {
      state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
      reason: MANUAL_RUN_ELIGIBILITY_REASONS.MANUAL_MESSAGE,
    };
  }
  if (waitingForGeneratedArtifactRun) {
    return {
      state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
      reason: MANUAL_RUN_ELIGIBILITY_REASONS.GENERATED_ARTIFACT_INTENT,
    };
  }
  if (manualRunnableFormula && outdatedRuntime) {
    return {
      state: MANUAL_RUN_ELIGIBILITY_STATES.READY,
      reason: MANUAL_RUN_ELIGIBILITY_REASONS.OUTDATED_MANUAL_RUNNABLE_FORMULA,
    };
  }
  return {
    state: MANUAL_RUN_ELIGIBILITY_STATES.HIDDEN,
    reason: MANUAL_RUN_ELIGIBILITY_REASONS.NOT_ELIGIBLE,
  };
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
    ? normalizeCellStatusCode(options.cellState, CELL_STATUSES.EMPTY)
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
    hasManualRunMessage(computedValue) ||
    hasManualRunMessage(errorHint);
  const runtimeState = getCellRuntimeState(
    app,
    normalizedSheetId,
    normalizedCellId,
    raw,
    state,
    displayValue,
    computedValue,
    errorHint,
  );
  const waitingForGeneratedArtifactRun =
    runtimeState.artifactState === CELL_ARTIFACT_LIFECYCLES.INTENT &&
    runtimeState.executionState === CELL_EXECUTION_STATES.READY_TO_RUN;
  const manualRunnableFormula = isManualRunnableFormula(app, raw, meta);
  const eligibility = resolveManualRunEligibility({
    cellState: state,
    runtimeState,
    waitingForManualRun,
    waitingForGeneratedArtifactRun,
    manualRunnableFormula,
    outdatedRuntime: hasOutdatedRuntime(app, normalizedSheetId, normalizedCellId),
  });
  return eligibility.state === MANUAL_RUN_ELIGIBILITY_STATES.READY;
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
  const normalizedSheetId = normalizeSheetId(sheetId);
  const normalizedCellId = normalizeCellId(cellId);
  const raw = Object.prototype.hasOwnProperty.call(options, 'raw')
    ? String(options.raw || '')
    : getRawCellValue(app, normalizedSheetId, normalizedCellId);
  const meta = getCellMeta(app, normalizedSheetId, normalizedCellId);
  const intentKind = getManualRunIntentKind(raw, meta);
  const targets = collectIncomingManualRunCellIds(app, sheetId, cellId);
  if (targets.length > 1) {
    return {
      visible: true,
      action: 'all',
      label: 'Run All',
      title: 'Run this cell now, including upstream cells that are waiting for Run',
      intentKind,
      targetCellIds: targets,
    };
  }
  return {
    visible: true,
    action: 'single',
    label: 'Run',
    title: 'Run this cell now and start its pending AI or media generation',
    intentKind,
    targetCellIds: [normalizedCellId],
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
