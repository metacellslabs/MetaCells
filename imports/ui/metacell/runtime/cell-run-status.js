import { getAIResultMode } from '../../../lib/ai-formula.js';

function normalizeState(value) {
  return String(value || '').trim().toLowerCase();
}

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
    text === '...' ||
    text === '...asking' ||
    text === '...asking ai' ||
    text === '...waiting' ||
    text === 'ai running' ||
    text === 'calculating' ||
    text === 'waiting'
  );
}

function hasPreviousResult(value, rawValue) {
  var text = String(value == null ? '' : value).trim();
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!text || text === raw || isProgressText(text)) return false;
  if (text === '#ERROR' || text === '#REF!' || text === '#SELECT_FILE') return false;
  return true;
}

function makeStatus(overrides) {
  var source = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    state: String(source.state || 'idle'),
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

function classifyError(message, rawValue) {
  var text = String(message || '').trim();
  var lower = text.toLowerCase();
  var raw = String(rawValue || '').trim();
  if (/^#?ref!?$/i.test(text) || /^unknown (sheet|cell name):/i.test(text)) {
    return makeStatus({
      state: 'error',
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
      state: 'error',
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
      state: 'error',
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
      state: 'error',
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
      state: 'error',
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
      state: 'error',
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
    state: 'error',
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
  var state = normalizeState(opts.cellState);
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
      state: raw ? 'resolved' : 'idle',
      reason: raw ? 'raw_value' : 'empty',
      ownership: 'user',
      severity: 'info',
      title: '',
      recoverable: false,
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  if (attachment && (attachment.pending === true || attachment.converting === true)) {
    return makeStatus({
      state: 'waiting',
      reason: attachment.converting === true ? 'attachment_converting' : 'attachment_pending',
      ownership: 'user',
      severity: 'info',
      title: attachment.converting === true ? 'File processing' : 'Waiting for file',
      detail: 'This cell will continue after the file is ready.',
      recoverable: false,
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  if (error || state === 'error') {
    var status = classifyError(error || displayValue || computedValue || '#ERROR', raw);
    status.debug = { ...status.debug, sheetId: String(sheetId || ''), cellId: normalizedCellId };
    return status;
  }

  if (waitingRefs.length) {
    var label = waitingRefs.length === 1 ? waitingRefs[0] : waitingRefs.length + ' cells';
    return makeStatus({
      state: 'waiting',
      reason: 'waiting_dependency',
      ownership: 'unknown',
      severity: 'info',
      title: 'Waiting for ' + label,
      detail: 'This cell will continue after its dependency finishes.',
      affectedCells: waitingRefs,
      recoverable: false,
      secondaryAction: { label: 'Open dependency', action: 'open_dependency' },
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  if (state === 'pending' || state === 'stale') {
    var previousValue = opts.suppressPreviousResult === true
      ? ''
      : hasPreviousResult(computedValue, raw)
        ? computedValue
        : hasPreviousResult(displayValue, raw)
          ? displayValue
          : '';
    if (previousValue) {
      return makeStatus({
        state: state === 'stale' ? 'stale' : 'running',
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
      state: state === 'stale' ? 'stale' : 'running',
      reason: aiFormula ? 'ai_running' : 'calculating',
      ownership: state === 'stale' ? 'system' : 'unknown',
      severity: 'info',
      title: aiFormula ? 'AI running' : 'Calculating',
      detail: 'The cell is still working. Your input is saved.',
      recoverable: true,
      primaryAction: { label: 'Retry', action: 'retry' },
      debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
    });
  }

  return makeStatus({
    state: 'resolved',
    reason: 'resolved',
    ownership: 'user',
    severity: 'info',
    title: '',
    recoverable: false,
    debug: { sheetId: String(sheetId || ''), cellId: normalizedCellId },
  });
}
