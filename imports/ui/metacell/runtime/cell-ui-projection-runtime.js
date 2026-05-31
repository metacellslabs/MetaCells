import { parseAttachmentSourceValue } from '../../../engine/attachment-source.js';
import {
  inferAttachmentFromFormulaRaw,
  isAttachmentFormulaRaw,
} from './attachment-formula-runtime.js';
import {
  ARTIFACT_LIFECYCLES,
  CELL_RUN_STATUS_STATES,
  CELL_STATUSES,
  getAttachmentLifecycle as getSharedAttachmentLifecycle,
  isRuntimeProgressText,
  normalizeCellStatusCode,
} from '../../../lib/cell-state.js';
import { deriveCellRunStatus } from './cell-run-status.js';
import { RUNTIME_VALUE_MARKERS } from '../../../lib/runtime-results.js';

export const CELL_ARTIFACT_LIFECYCLES = ARTIFACT_LIFECYCLES;

export const CELL_SOURCE_STATES = Object.freeze({
  EMPTY: 'empty',
  VALUE: 'value',
  FORMULA: 'formula',
  ATTACHMENT_SOURCE: 'attachment_source',
  GENERATED_SOURCE: 'generated_source',
});

export const CELL_EXECUTION_STATES = Object.freeze({
  IDLE: 'idle',
  READY_TO_RUN: 'ready_to_run',
  WAITING_DEPENDENCIES: 'waiting_dependencies',
  RUNNING: 'running',
  RESOLVED: 'resolved',
  FAILED: 'failed',
  STALE: 'stale',
  BLOCKED: 'blocked',
});

export const CELL_DISPLAY_STATES = Object.freeze({
  VALUE: 'value',
  SYSTEM_STATUS: 'system_status',
  ERROR_STATUS: 'error_status',
});

const RUN_STATUS_DISPLAY_STATES = Object.freeze([
  CELL_RUN_STATUS_STATES.WAITING,
  CELL_RUN_STATUS_STATES.RUNNING,
  CELL_RUN_STATUS_STATES.STALE,
]);

function normalizeCellId(value) {
  return String(value || '').trim().toUpperCase();
}

function getVisibleSheetId(app) {
  return app && typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || app.activeSheetId || '')
    : String((app && app.activeSheetId) || '');
}

export function getAttachmentUiLabel(attachment, fallback) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return String(fallback || '');
  return String(
    meta.name ||
      meta.generatedAs ||
      meta.type ||
      fallback ||
      '',
  );
}

export function getAttachmentLifecycle(attachment) {
  return getSharedAttachmentLifecycle(attachment);
}

export function isMaterializedAttachment(attachment) {
  return getAttachmentLifecycle(attachment) === CELL_ARTIFACT_LIFECYCLES.MATERIALIZED;
}

export function getAttachmentCompletenessScore(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return -1;
  var lifecycle = getAttachmentLifecycle(meta);
  var score =
    lifecycle === CELL_ARTIFACT_LIFECYCLES.MATERIALIZED
      ? 100
      : lifecycle === CELL_ARTIFACT_LIFECYCLES.FAILED
        ? -200
        : lifecycle === CELL_ARTIFACT_LIFECYCLES.PENDING
          ? -40
          : lifecycle === CELL_ARTIFACT_LIFECYCLES.INTENT
            ? -80
            : 0;
  if (String(meta.binaryArtifactId || '').trim()) score += 4;
  if (String(meta.contentArtifactId || '').trim()) score += 3;
  if (String(meta.downloadUrl || meta.url || '').trim()) score += 3;
  if (String(meta.previewUrl || '').trim()) score += 2;
  if (String(meta.content || '').trim()) score += 2;
  if (String(meta.name || '').trim()) score += 1;
  if (String(meta.type || '').trim()) score += 1;
  return score;
}

function getCellInput(app, cellId, sheetId) {
  var visibleSheetId = getVisibleSheetId(app);
  if (sheetId && visibleSheetId && String(sheetId || '') !== visibleSheetId) return null;
  if (app && typeof app.getCellInput === 'function') return app.getCellInput(cellId);
  return app && app.inputById ? app.inputById[cellId] : null;
}

function readStoredValues(app, sheetId, cellId, opts) {
  var storage = app && app.storage ? app.storage : null;
  var input = getCellInput(app, cellId, sheetId);
  var renderedValue = String(
    input && input.parentElement ? input.parentElement.dataset.computedValue || '' : '',
  );
  return {
    raw: Object.prototype.hasOwnProperty.call(opts, 'rawValue')
      ? String(opts.rawValue == null ? '' : opts.rawValue)
      : app && typeof app.getRawCellValue === 'function'
        ? String(app.getRawCellValue(cellId) || '')
        : storage && typeof storage.getCellValue === 'function'
          ? String(storage.getCellValue(sheetId, cellId) || '')
          : '',
    display: Object.prototype.hasOwnProperty.call(opts, 'displayValue')
      ? String(opts.displayValue == null ? '' : opts.displayValue)
      : storage && typeof storage.getCellDisplayValue === 'function'
        ? String(storage.getCellDisplayValue(sheetId, cellId) || '')
        : '',
    computed: Object.prototype.hasOwnProperty.call(opts, 'computedValue')
      ? String(opts.computedValue == null ? '' : opts.computedValue)
      : storage && typeof storage.getCellComputedValue === 'function'
        ? String(storage.getCellComputedValue(sheetId, cellId) || '')
        : '',
    rendered: Object.prototype.hasOwnProperty.call(opts, 'renderedValue')
      ? String(opts.renderedValue == null ? '' : opts.renderedValue)
      : renderedValue,
    cellState: Object.prototype.hasOwnProperty.call(opts, 'cellState')
      ? opts.cellState
      : storage && typeof storage.getCellState === 'function'
        ? storage.getCellState(sheetId, cellId)
        : CELL_STATUSES.EMPTY,
    error: Object.prototype.hasOwnProperty.call(opts, 'errorHint')
      ? String(opts.errorHint == null ? '' : opts.errorHint)
      : storage && typeof storage.getCellError === 'function'
        ? String(storage.getCellError(sheetId, cellId) || '')
        : '',
  };
}

function getSourceState(raw, isFormula, sourceAttachment) {
  if (sourceAttachment) {
    return sourceAttachment.generated === true
      ? CELL_SOURCE_STATES.GENERATED_SOURCE
      : CELL_SOURCE_STATES.ATTACHMENT_SOURCE;
  }
  if (isFormula) return CELL_SOURCE_STATES.FORMULA;
  return String(raw || '').trim() ? CELL_SOURCE_STATES.VALUE : CELL_SOURCE_STATES.EMPTY;
}

function normalizeWaitingRefs(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeCellId).filter(Boolean);
}

export function isRuntimeDisplayProgress(value) {
  var text = String(value == null ? '' : value).trim();
  if (!text) return false;
  return (
    isRuntimeProgressText(text) ||
    text === '...asking' ||
    text === '...asking ai'
  );
}

function isDisplayRunStatusState(runStatus) {
  var state = String(runStatus && runStatus.state ? runStatus.state : '');
  return RUN_STATUS_DISPLAY_STATES.indexOf(state) !== -1;
}

export function resolveCellDisplayState(input) {
  var source = input && typeof input === 'object' ? input : {};
  var runStatus = source.runStatus && typeof source.runStatus === 'object'
    ? source.runStatus
    : null;
  var displayValue = String(source.displayValue == null ? '' : source.displayValue);
  var normalizedDisplayValue = displayValue.trim();
  var canShowRunStatus = !!(
    source.showFormulas !== true &&
    !source.attachment &&
    !source.errorHint &&
    runStatus
  );
  var canShowErrorStatus = !!(
    source.showFormulas !== true &&
    !source.attachment &&
    runStatus
  );

  if (
    canShowRunStatus &&
    runStatus.title &&
    runStatus.showPreviousResult !== true &&
    isDisplayRunStatusState(runStatus) &&
    runStatus.reason !== 'calculating' &&
    (isRuntimeDisplayProgress(displayValue) || normalizedDisplayValue === '')
  ) {
    return {
      displayState: CELL_DISPLAY_STATES.SYSTEM_STATUS,
      displayValue: String(runStatus.title || ''),
      isSystemMessageDisplay: true,
    };
  }

  if (
    canShowErrorStatus &&
    runStatus.state === CELL_RUN_STATUS_STATES.ERROR &&
    runStatus.title &&
    (
      normalizedDisplayValue === '' ||
      normalizedDisplayValue === RUNTIME_VALUE_MARKERS.ERROR ||
      normalizedDisplayValue === RUNTIME_VALUE_MARKERS.REF
    )
  ) {
    return {
      displayState: CELL_DISPLAY_STATES.ERROR_STATUS,
      displayValue: String(runStatus.title || ''),
      isSystemMessageDisplay: false,
    };
  }

  return {
    displayState: CELL_DISPLAY_STATES.VALUE,
    displayValue,
    isSystemMessageDisplay: !!(
      canShowRunStatus &&
      runStatus.showPreviousResult !== true &&
      isDisplayRunStatusState(runStatus) &&
      normalizedDisplayValue !== '' &&
      (
        isRuntimeDisplayProgress(normalizedDisplayValue) ||
        normalizedDisplayValue === String(runStatus.title || '').trim()
      )
    ),
  };
}

function mapRunStatusToExecutionState(runStatus, artifactLifecycle, waitingRefs) {
  if (artifactLifecycle === CELL_ARTIFACT_LIFECYCLES.FAILED) {
    return CELL_EXECUTION_STATES.FAILED;
  }
  if (waitingRefs.length) return CELL_EXECUTION_STATES.WAITING_DEPENDENCIES;
  if (artifactLifecycle === CELL_ARTIFACT_LIFECYCLES.PENDING) {
    return CELL_EXECUTION_STATES.RUNNING;
  }
  if (artifactLifecycle === CELL_ARTIFACT_LIFECYCLES.INTENT) {
    return CELL_EXECUTION_STATES.READY_TO_RUN;
  }

  var state = String(runStatus && runStatus.state ? runStatus.state : CELL_RUN_STATUS_STATES.IDLE);
  if (state === CELL_RUN_STATUS_STATES.ERROR) return CELL_EXECUTION_STATES.FAILED;
  if (state === CELL_RUN_STATUS_STATES.WAITING) return CELL_EXECUTION_STATES.WAITING_DEPENDENCIES;
  if (state === CELL_RUN_STATUS_STATES.RUNNING) return CELL_EXECUTION_STATES.RUNNING;
  if (state === CELL_RUN_STATUS_STATES.STALE) return CELL_EXECUTION_STATES.STALE;
  if (state === CELL_RUN_STATUS_STATES.RESOLVED) return CELL_EXECUTION_STATES.RESOLVED;
  return CELL_EXECUTION_STATES.IDLE;
}

function deriveCellStateMachine(app, sheetId, cellId, context) {
  var raw = String(context.values.raw || '');
  var waitingRefs = normalizeWaitingRefs(context.options.waitingDependencyRefs);
  var cellState = normalizeCellStatusCode(context.values.cellState, CELL_STATUSES.EMPTY);
  var runStatus = deriveCellRunStatus(app, sheetId, cellId, {
    raw,
    cellState,
    errorHint: context.values.error,
    displayValue: context.values.display,
    computedValue: context.values.computed,
    waitingDependencyRefs: waitingRefs,
    attachment: context.attachment,
    isFormula: context.isFormula,
  });
  var sourceState = getSourceState(raw, context.isFormula, context.sourceAttachment);
  var executionState = mapRunStatusToExecutionState(
    runStatus,
    context.artifactLifecycle,
    waitingRefs,
  );

  var isLocked = context.options.locked === true;
  var materialized = context.artifactLifecycle === CELL_ARTIFACT_LIFECYCLES.MATERIALIZED;
  var canRun =
    !isLocked &&
    (executionState === CELL_EXECUTION_STATES.READY_TO_RUN ||
      executionState === CELL_EXECUTION_STATES.STALE ||
      (executionState === CELL_EXECUTION_STATES.FAILED && runStatus.recoverable === true));

  return {
    sourceState,
    executionState,
    artifactState: context.artifactLifecycle,
    runStatus,
    cellStatus: cellState,
    waitingDependencyRefs: waitingRefs,
    canEditSource: !isLocked,
    canRun,
    canRunAll: !isLocked && waitingRefs.length > 0,
    canOpenArtifact: materialized,
    canPreviewArtifact: materialized,
    canDownloadArtifact: materialized,
    canShowFileActions: materialized,
  };
}

export function resolveCellUiProjection(app, sheetId, cellId, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var normalizedCellId = normalizeCellId(cellId);
  var targetSheetId = String(sheetId || getVisibleSheetId(app) || '');
  var values = readStoredValues(app, targetSheetId, normalizedCellId, opts);
  var storedSourceRaw =
    app && typeof app.getRawCellValue === 'function'
      ? String(app.getRawCellValue(normalizedCellId) || '')
      : values.raw;
  var sourceAttachment = parseAttachmentSourceValue(values.raw);
  var computedAttachment =
    parseAttachmentSourceValue(values.computed) ||
    parseAttachmentSourceValue(values.rendered) ||
    parseAttachmentSourceValue(values.display);
  var inferredAttachment =
    !computedAttachment && isAttachmentFormulaRaw(values.raw)
      ? inferAttachmentFromFormulaRaw(values.raw)
      : null;
  var attachment = sourceAttachment || computedAttachment || inferredAttachment;
  var lifecycle = getAttachmentLifecycle(attachment);
  var attachmentLabel = getAttachmentUiLabel(attachment, values.display);
  var isFormula = values.raw.trimStart().charAt(0) === '=';
  var runtimeState = deriveCellStateMachine(app, targetSheetId, normalizedCellId, {
    options: opts,
    values,
    sourceAttachment,
    attachment,
    artifactLifecycle: lifecycle,
    isFormula,
  });

  var sourceDraft = sourceAttachment
    ? storedSourceRaw && !parseAttachmentSourceValue(storedSourceRaw)
      ? storedSourceRaw
      : attachmentLabel
    : values.raw;
  var valueLabel = '';
  if (isFormula) {
    valueLabel = String(
      values.display ||
        (computedAttachment ? attachmentLabel : '') ||
        values.rendered ||
        values.raw ||
        '',
    );
  } else if (sourceAttachment) {
    valueLabel = attachmentLabel;
  } else {
    valueLabel = String(
      opts.preferDisplay && values.display
        ? values.display
        : values.raw ||
            values.display ||
            (computedAttachment ? attachmentLabel : '') ||
            values.rendered ||
            '',
    );
  }

  return {
    sheetId: targetSheetId,
    cellId: normalizedCellId,
    raw: values.raw,
    display: values.display,
    computed: values.computed,
    rendered: values.rendered,
    isFormula,
    attachment,
    attachmentLifecycle: lifecycle,
    runtimeState,
    sourceState: runtimeState.sourceState,
    executionState: runtimeState.executionState,
    artifactState: runtimeState.artifactState,
    runStatus: runtimeState.runStatus,
    materializedAttachment: isMaterializedAttachment(attachment) ? attachment : null,
    sourceDraft,
    valueLabel,
    canEditSource: runtimeState.canEditSource,
    canRun: runtimeState.canRun,
    canRunAll: runtimeState.canRunAll,
    canOpenArtifact: runtimeState.canOpenArtifact,
    canPreviewArtifact: runtimeState.canPreviewArtifact,
    canDownloadArtifact: runtimeState.canDownloadArtifact,
    canShowFileActions: runtimeState.canShowFileActions,
  };
}

export function resolveCellRuntimeState(app, sheetId, cellId, options) {
  return resolveCellUiProjection(app, sheetId, cellId, options).runtimeState;
}
