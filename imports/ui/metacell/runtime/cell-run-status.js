import { getAIResultMode } from '../../../lib/ai-formula.js';
import {
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  ATTACHMENT_PENDING_STATES,
  CELL_STATUSES,
  CELL_RUN_STATUS_STATES,
  RUNTIME_STATUS_CODES,
  getAttachmentLifecycle,
  isRuntimePendingPlaceholder,
  isRuntimeWaitingText,
  normalizeArtifactStatus,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../../lib/cell-state.js';
import { RUNTIME_VALUE_MARKERS } from '../../../lib/runtime-results.js';

function normalizeCellId(value) {
  return String(value || '').trim().toUpperCase();
}

function isFormulaLike(rawValue, metaValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  return !!(raw && (raw.charAt(0) === '=' || getAIResultMode(raw, metaValue)));
}

function isProgressText(value) {
  var text = String(value == null ? '' : value).trim().toLowerCase();
  return (
    isRuntimePendingPlaceholder(text) ||
    text === '...asking' ||
    text === '...asking ai' ||
    isRuntimeWaitingText(text) ||
    text === runtimeStatusText(RUNTIME_STATUS_CODES.AI_RUNNING).toLowerCase() ||
    text === runtimeStatusText(RUNTIME_STATUS_CODES.CALCULATING).toLowerCase()
  );
}

function hasPreviousResult(value, rawValue) {
  var text = String(value == null ? '' : value).trim();
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!text || text === raw || isProgressText(text)) return false;
  if (
    text === RUNTIME_VALUE_MARKERS.ERROR ||
    text === RUNTIME_VALUE_MARKERS.REF ||
    text === RUNTIME_VALUE_MARKERS.SELECT_FILE
  ) return false;
  return true;
}

function makeStatus(overrides) {
  var source = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    state: String(source.state || CELL_RUN_STATUS_STATES.IDLE),
    reason: String(source.reason || ''),
    ownership: String(source.ownership || 'unknown'),
    severity: String(source.severity || 'info'),
    title: String(source.title || ''),
    detail: String(source.detail || ''),
    affectedCells: Array.isArray(source.affectedCells)
      ? source.affectedCells.map(normalizeCellId).filter(Boolean)
      : [],
    recoverable: source.recoverable === true,
    showPreviousResult: source.showPreviousResult === true,
    primaryAction: source.primaryAction || null,
    secondaryAction: source.secondaryAction || null,
    debug: source.debug && typeof source.debug === 'object' ? source.debug : {},
  };
}

function getAttachmentPendingState(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return '';
  var artifactStatus = normalizeArtifactStatus(meta.artifactStatus);
  var lifecycle = getAttachmentLifecycle(meta);
  if (
    lifecycle === ARTIFACT_LIFECYCLES.PENDING &&
    artifactStatus === ARTIFACT_STATUSES.CONVERTING
  ) {
    return ATTACHMENT_PENDING_STATES.CONVERTING;
  }
  if (lifecycle === ARTIFACT_LIFECYCLES.PENDING) {
    return ATTACHMENT_PENDING_STATES.PENDING;
  }
  return ATTACHMENT_PENDING_STATES.NONE;
}

function classifyError(message, rawValue) {
  var text = String(message || '').trim();
  var lower = text.toLowerCase();
  var raw = String(rawValue || '').trim();
  if (/^#?ref!?$/i.test(text) || /^unknown (sheet|cell name):/i.test(text)) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'missing_reference',
      ownership: 'user',
      severity: 'error',
      title: 'Missing reference',
      detail: 'This formula points to a sheet or cell that cannot be found.',
      recoverable: false,
      primaryAction: { label: 'Edit formula', action: 'edit_formula' },
    });
  }
  if (
    lower.indexOf('provider setup') !== -1 ||
    lower.indexOf('api key') !== -1 ||
    lower.indexOf('configure') !== -1 ||
    lower.indexOf('not configured') !== -1
  ) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'provider_setup',
      ownership: 'provider',
      severity: 'error',
      title: 'AI provider setup needed',
      detail: 'The cell needs an AI provider before it can run.',
      recoverable: false,
      primaryAction: { label: 'Setup AI provider', action: 'setup_ai_provider' },
    });
  }
  if (lower.indexOf('balance low') !== -1 || lower.indexOf('top up') !== -1) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'provider_balance',
      ownership: 'provider',
      severity: 'error',
      title: 'Balance low',
      detail: 'The AI provider needs more balance before this cell can run.',
      recoverable: false,
      primaryAction: { label: 'Top up', action: 'top_up' },
    });
  }
  if (lower.indexOf('empty response') !== -1 || lower === '(empty response)') {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'empty_response',
      ownership: 'provider',
      severity: 'warning',
      title: 'No result returned',
      detail: 'The AI provider responded without usable content. Your input is saved.',
      recoverable: true,
      primaryAction: { label: 'Retry', action: 'retry' },
    });
  }
  if (
    lower.indexOf('timeout') !== -1 ||
    lower.indexOf('timed out') !== -1 ||
    lower.indexOf('network') !== -1 ||
    lower.indexOf('rate limit') !== -1 ||
    lower.indexOf('unavailable') !== -1
  ) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'provider_unavailable',
      ownership: 'provider',
      severity: 'warning',
      title: 'AI provider did not respond',
      detail: 'This looks temporary. Your input is saved and the cell can be retried.',
      recoverable: true,
      primaryAction: { label: 'Retry', action: 'retry' },
    });
  }
  if (lower.indexOf('syntax') !== -1 || lower.indexOf('unexpected token') !== -1) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.ERROR,
      reason: 'formula_syntax',
      ownership: 'user',
      severity: 'error',
      title: 'Formula needs attention',
      detail: 'The formula could not be parsed.',
      recoverable: false,
      primaryAction: { label: 'Edit formula', action: 'edit_formula' },
    });
  }
  return makeStatus({
    state: CELL_RUN_STATUS_STATES.ERROR,
    reason: raw.charAt(0) === '=' ? 'formula_error' : 'calculation_error',
    ownership: raw.charAt(0) === '=' ? 'unknown' : 'system',
    severity: 'error',
    title: raw.charAt(0) === '=' ? 'Formula needs attention' : 'Calculation needs attention',
    detail: 'The cell did not finish cleanly. Your input is saved.',
    recoverable: raw.charAt(0) !== '=',
    primaryAction: raw.charAt(0) === '='
      ? { label: 'Edit formula', action: 'edit_formula' }
      : { label: 'Retry', action: 'retry' },
  });
}

export function deriveCellRunStatus(app, sheetId, cellId, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var normalizedCellId = normalizeCellId(cellId);
  var raw = String(opts.raw == null ? '' : opts.raw);
  var cellMeta = opts.cellMeta || null;
  var state = normalizeCellStatusCode(opts.cellState, CELL_STATUSES.EMPTY);
  var error = String(opts.errorHint || '').trim();
  var displayValue = String(opts.displayValue == null ? '' : opts.displayValue);
  var computedValue = String(opts.computedValue == null ? '' : opts.computedValue);
  var waitingRefs = Array.isArray(opts.waitingDependencyRefs)
    ? opts.waitingDependencyRefs.map(normalizeCellId).filter(Boolean)
    : [];
  var attachment = opts.attachment && typeof opts.attachment === 'object'
    ? opts.attachment
    : null;
  var appFormulaLike = false;
  if (app && typeof app.isFormulaLikeRawValue === 'function') {
    try {
      appFormulaLike = !!app.isFormulaLikeRawValue(raw);
    } catch (_error) {
      appFormulaLike = false;
    }
  }
  var formulaLike = opts.isFormula === true || isFormulaLike(raw, cellMeta) || appFormulaLike;
  var aiFormula = !!(getAIResultMode(raw, cellMeta) || opts.aiResultMode || opts.aiFormula);

  if (!formulaLike && !attachment && !state && !error) {
    return makeStatus({
      state: raw ? CELL_RUN_STATUS_STATES.RESOLVED : CELL_RUN_STATUS_STATES.IDLE,
      reason: raw ? 'raw_value' : 'empty',
      ownership: 'user',
      severity: 'info',
      title: '',
      recoverable: false,
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  var attachmentPendingState = getAttachmentPendingState(attachment);
  if (attachmentPendingState) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.WAITING,
      reason:
        attachmentPendingState === ATTACHMENT_PENDING_STATES.CONVERTING
          ? 'attachment_converting'
          : 'attachment_pending',
      ownership: 'user',
      severity: 'info',
      title:
        attachmentPendingState === ATTACHMENT_PENDING_STATES.CONVERTING
          ? 'File processing'
          : runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FILE),
      detail: 'This cell will continue after the file is ready.',
      recoverable: false,
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  if (error || state === CELL_STATUSES.FAILED) {
    var status = classifyError(
      error || displayValue || computedValue || RUNTIME_VALUE_MARKERS.ERROR,
      raw,
    );
    status.debug = { ...status.debug, sheetId: String(sheetId || ''), cellId: normalizedCellId };
    return status;
  }

  if (waitingRefs.length) {
    return makeStatus({
      state: CELL_RUN_STATUS_STATES.WAITING,
      reason: 'waiting_dependency',
      ownership: 'unknown',
      severity: 'info',
      title: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FOR, { waitingRefs }),
      detail: 'This cell will continue after its dependency finishes.',
      affectedCells: waitingRefs,
      recoverable: false,
      secondaryAction: { label: 'Open dependency', action: 'open_dependency' },
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  if (state === CELL_STATUSES.PENDING || state === CELL_STATUSES.STALE) {
    var previousValue = opts.suppressPreviousResult === true
      ? ''
      : hasPreviousResult(computedValue, raw)
        ? computedValue
        : hasPreviousResult(displayValue, raw)
          ? displayValue
          : '';
    if (previousValue) {
      return makeStatus({
        state: state === CELL_STATUSES.STALE
          ? CELL_RUN_STATUS_STATES.STALE
          : CELL_RUN_STATUS_STATES.RUNNING,
        reason: 'showing_previous_result',
        ownership: 'system',
        severity: 'info',
        title: 'Showing previous result',
        detail: 'The latest calculation is still running. Your input is saved.',
        recoverable: true,
        showPreviousResult: true,
        primaryAction: { label: 'Retry', action: 'retry' },
        debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
      });
    }
    return makeStatus({
      state: state === CELL_STATUSES.STALE
        ? CELL_RUN_STATUS_STATES.STALE
        : CELL_RUN_STATUS_STATES.RUNNING,
      reason: aiFormula ? 'ai_running' : 'calculating',
      ownership: state === CELL_STATUSES.STALE ? 'system' : 'unknown',
      severity: 'info',
      title: aiFormula
        ? runtimeStatusText(RUNTIME_STATUS_CODES.AI_RUNNING)
        : runtimeStatusText(RUNTIME_STATUS_CODES.CALCULATING),
      detail: 'The cell is still working. Your input is saved.',
      recoverable: true,
      primaryAction: { label: 'Retry', action: 'retry' },
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  return makeStatus({
    state: CELL_RUN_STATUS_STATES.RESOLVED,
    reason: 'resolved',
    ownership: 'user',
    severity: 'info',
    title: '',
    recoverable: false,
    debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
  });
}
