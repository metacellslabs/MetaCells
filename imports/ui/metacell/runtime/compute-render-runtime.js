import { AI_MODE } from './constants.js';
import {
  buildCellRenderModel,
  resolveRenderableAttachment,
  shouldShowRawFormulaInFormulaView,
} from './cell-render-model.js';
import { inferAttachmentFromFormulaRaw } from './attachment-formula-runtime.js';
import {
  ensureGridCellChrome,
  getDirectGridCellChild,
  removeDirectGridCellChild,
} from './grid-cell-runtime.js';
import { shouldReplaceEditingProgressInput } from './grid-manager.js';
import { speakText } from './browser-runtime.js';
import {
  CONFIRMATION_LINK_STATUSES,
  getCellStatusName,
  CELL_STATUSES,
} from '../../../lib/cell-state.js';

function isSpeakFormulaRaw(rawValue) {
  return /^\s*=\s*SPEAK\s*\(/i.test(String(rawValue || ''));
}

function isConfirmFormulaRaw(rawValue) {
  return /^\s*=\s*CONFIRM\s*\(/i.test(String(rawValue || ''));
}

function getConfirmationCellLink(model, normalizedSheetId, normalizedCellId) {
  if (!model || !isConfirmFormulaRaw(model.raw)) return null;
  var displayValue = String(model.displayValue || '').trim();
  var status = displayValue.toLowerCase();
  if (!displayValue) {
    return null;
  }
  return {
    sheetId: normalizedSheetId,
    cellId: normalizedCellId,
    label: displayValue,
    status:
      status === CONFIRMATION_LINK_STATUSES.CONFIRMED
        ? CONFIRMATION_LINK_STATUSES.CONFIRMED
        : status === CONFIRMATION_LINK_STATUSES.REJECTED
          ? CONFIRMATION_LINK_STATUSES.REJECTED
          : CONFIRMATION_LINK_STATUSES.PENDING,
  };
}

function syncSpeakFormulaPlayback(app, model) {
  if (!app || !model) return;
  var storage =
    app.spokenCellSignatureByKey &&
    typeof app.spokenCellSignatureByKey === 'object'
      ? app.spokenCellSignatureByKey
      : null;
  if (!storage) {
    app.spokenCellSignatureByKey = Object.create(null);
    storage = app.spokenCellSignatureByKey;
  }
  var cellKey =
    String(model.sheetId || '') + ':' + String(model.cellId || '').toUpperCase();
  if (!cellKey || !isSpeakFormulaRaw(model.raw)) {
    if (cellKey) delete storage[cellKey];
    return;
  }
  if (model.showFormulas || model.attachment || model.errorHint) return;
  if (
    String(model.cellState || '').toLowerCase() !==
    getCellStatusName(CELL_STATUSES.RESOLVED)
  ) return;
  var text = String(
    model.storedComputed || model.displayValue || '',
  ).trim();
  if (!text) {
    delete storage[cellKey];
    return;
  }
  var signature = JSON.stringify({
    raw: String(model.raw || ''),
    text: text,
  });
  if (storage[cellKey] === signature) return;
  if (speakText(text)) {
    storage[cellKey] = signature;
  }
}

function resolveAttachmentForRender(app, model, modelOptions, sheetId, cellId) {
  if (model && shouldShowRawFormulaInFormulaView(model.raw, model.showFormulas)) {
    return null;
  }
  var attachment = model && model.attachment ? model.attachment : null;
  if (attachment) return attachment;
  if (!app || typeof app.parseAttachmentSource !== 'function') {
    return model && model.isFormula
      ? inferAttachmentFromFormulaRaw(model.raw)
      : null;
  }
  var raw =
    model && Object.prototype.hasOwnProperty.call(model, 'raw')
      ? model.raw
      : modelOptions && Object.prototype.hasOwnProperty.call(modelOptions, 'raw')
        ? modelOptions.raw
        : app.storage.getCellValue(sheetId, cellId);
  var storedComputed =
    modelOptions && Object.prototype.hasOwnProperty.call(modelOptions, 'storedComputed')
      ? modelOptions.storedComputed
      : app.storage.getCellComputedValue(sheetId, cellId);
  var storedDisplay =
    modelOptions && Object.prototype.hasOwnProperty.call(modelOptions, 'storedDisplay')
      ? modelOptions.storedDisplay
      : app.storage.getCellDisplayValue(sheetId, cellId);
  return (
    resolveRenderableAttachment(app, raw, storedComputed, storedDisplay) ||
    (model && model.isFormula ? inferAttachmentFromFormulaRaw(raw) : null)
  );
}

export function buildRenderSignature(app, model) {
  if (!model) return '';
  var availableChannelLabels = Array.isArray(app && app.availableChannels)
    ? app.availableChannels
        .map(function (channel) {
          return channel && channel.label ? String(channel.label) : '';
        })
        .filter(Boolean)
        .join('|')
    : '';
  return JSON.stringify({
    displayMode: app && app.displayMode ? app.displayMode : 'values',
    aiMode:
      app && app.aiService && typeof app.aiService.getMode === 'function'
        ? String(app.aiService.getMode() || '')
        : '',
    isEditing: !!model.isEditing,
    isFormula: !!model.isFormula,
    raw: String(model.raw == null ? '' : model.raw),
    displayValue: String(model.displayValue == null ? '' : model.displayValue),
    errorHint: String(model.errorHint || ''),
    cellState: String(model.cellState || ''),
    runStatusState: String(model.runStatus && model.runStatus.state || ''),
    runStatusReason: String(model.runStatus && model.runStatus.reason || ''),
    runStatusOwnership: String(model.runStatus && model.runStatus.ownership || ''),
    runStatusTitle: String(model.runStatus && model.runStatus.title || ''),
    generatedBy: String(model.generatedBy || ''),
    attachmentName:
      model.attachment && model.attachment.name
        ? String(model.attachment.name)
        : '',
    attachmentType:
      model.attachment && model.attachment.type
        ? String(model.attachment.type)
        : '',
    attachmentLifecycle: String(model.attachmentLifecycle || ''),
    attachmentHasContent:
      !!(
        model.attachment &&
        String(model.attachment.content == null ? '' : model.attachment.content)
      ),
    attachmentHasDownloadUrl:
      !!(
        model.attachment &&
        String(
          model.attachment.downloadUrl ||
            model.attachment.url ||
            model.attachment.binaryArtifactId ||
            '',
        ).trim()
      ),
    attachmentHasPreviewUrl:
      !!(
        model.attachment &&
        String(model.attachment.previewUrl || '').trim()
      ),
    attachmentContentArtifactId:
      model.attachment && model.attachment.contentArtifactId
        ? String(model.attachment.contentArtifactId)
        : '',
    attachmentBinaryArtifactId:
      model.attachment && model.attachment.binaryArtifactId
        ? String(model.attachment.binaryArtifactId)
        : '',
    showAISkeleton: !!model.showAISkeleton,
    emptyNamedCellDisplayName: String(model.emptyNamedCellDisplayName || ''),
    isEmptyNamedCellPlaceholder: !!model.isEmptyNamedCellPlaceholder,
    aiSkeletonVariant: String(model.aiSkeletonVariant || ''),
    aiResultMode: String(model.aiResultMode || ''),
    isLocked: !!model.isLocked,
    highlightEmptyMentioned: !!model.highlightEmptyMentioned,
    scheduleTitle: String(model.scheduleTitle || ''),
    formatMeta: model.formatMeta || null,
    literalDisplay: !!model.literalDisplay,
    showFormulas: !!model.showFormulas,
    channelBindingLabel:
      model.channelBinding && model.channelBinding.label
        ? String(model.channelBinding.label)
        : '',
    channelBindingMode:
      model.channelBinding && model.channelBinding.mode
        ? String(model.channelBinding.mode)
        : '',
    callRecordingUrl: String(model.callRecordingUrl || ''),
    availableChannelLabels: availableChannelLabels,
  });
}

export function repairSkippedEditingProgressInput(input, model) {
  if (
    input &&
    model &&
    model.isEditing &&
    shouldReplaceEditingProgressInput(input.value, model.displayValue)
  ) {
    input.value = model.displayValue;
    return true;
  }
  return false;
}

function syncCellPrefixStrip(cell, model) {
  void model;
  if (!cell) return;
  var prefixStrip = getDirectGridCellChild(cell, 'cell-prefix-strip');
  if (prefixStrip && prefixStrip.parentNode === cell) {
    prefixStrip.parentNode.removeChild(prefixStrip);
  }
  cell.classList.remove('has-cell-prefix');
  cell.classList.remove('has-ai-result-mode');
  cell.classList.toggle(
    'has-channel-binding',
    !!(model && model.channelBinding && model.channelBinding.label),
  );
  cell.style.removeProperty('--cell-prefix-inline-size');
}

export function applyComputedCellRender(app, input, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var targetSheetId =
    app && typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  var modelOptions = {
    isEditing:
      Object.prototype.hasOwnProperty.call(opts, 'isEditing')
        ? opts.isEditing
        : app && typeof app.isEditingCell === 'function'
          ? app.isEditingCell(input)
          : document.activeElement === input,
    showFormulas:
      Object.prototype.hasOwnProperty.call(opts, 'showFormulas')
        ? opts.showFormulas
        : app.displayMode === 'formulas',
  };
  if (Object.prototype.hasOwnProperty.call(opts, 'raw')) {
    modelOptions.raw = opts.raw;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'storedDisplay')) {
    modelOptions.storedDisplay = opts.storedDisplay;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'storedComputed')) {
    modelOptions.storedComputed = opts.storedComputed;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'cellState')) {
    modelOptions.cellState = opts.cellState;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'errorHint')) {
    modelOptions.errorHint = opts.errorHint;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'generatedBy')) {
    modelOptions.generatedBy = opts.generatedBy;
  }
  var model = buildCellRenderModel(app, targetSheetId, input.id, modelOptions);
  model.attachment = resolveAttachmentForRender(
    app,
    model,
    modelOptions,
    targetSheetId,
    input.id,
  );
  var renderSignature = buildRenderSignature(app, model);
  var cell = input.parentElement;
  var normalizedCellId = String(input && input.id ? input.id : '').toUpperCase();
  var normalizedSheetId = String(targetSheetId || '');
  if (input && input.dataset) {
    input.dataset.testid = 'grid-cell-input';
    input.dataset.cellId = normalizedCellId;
    input.dataset.sheetId = normalizedSheetId;
  }
  if (cell && cell.dataset) {
    cell.dataset.testid = 'grid-cell';
    cell.dataset.cellId = normalizedCellId;
    cell.dataset.sheetId = normalizedSheetId;
  }
  var focusProxy = getDirectGridCellChild(cell, 'cell-focus-proxy');
  if (focusProxy && focusProxy.dataset) {
    focusProxy.dataset.testid = 'grid-cell-focus-proxy';
    focusProxy.dataset.cellId = normalizedCellId;
    focusProxy.dataset.sheetId = normalizedSheetId;
  }
  var inputValueMatchesRender =
    model.isEditing ||
    String(!input || input.value == null ? '' : input.value) ===
      String(model.displayValue == null ? '' : model.displayValue);
  if (cell && cell.dataset.renderSignature === renderSignature && inputValueMatchesRender) {
    repairSkippedEditingProgressInput(input, model);
    model.renderSkipped = true;
    return model;
  }
  if (cell) {
    removeDirectGridCellChild(cell, 'cell-react-shell');
    ensureGridCellChrome(cell, input);
  }
  if (
    app &&
    app.cellContentStore &&
    typeof app.cellContentStore.resetCell === 'function'
  ) {
    app.cellContentStore.resetCell(input.id);
  }

  input.parentElement.classList.toggle(
    'manual-formula',
    app.aiService.getMode() === AI_MODE.manual && model.isFormula,
  );
  input.parentElement.classList.toggle('has-formula', model.isFormula);
  input.parentElement.classList.toggle(
    'has-ai-answer',
    !!String(model.aiResultMode || '').trim() &&
      !String(model.generatedBy || '').trim(),
  );
  var aiResultMode = String(model.aiResultMode || '').trim();
  if (aiResultMode) {
    input.parentElement.setAttribute('data-ai-result-mode', aiResultMode);
  } else {
    input.parentElement.removeAttribute('data-ai-result-mode');
  }
  input.parentElement.classList.toggle(
    'empty-mentioned-cell',
    model.highlightEmptyMentioned,
  );
  input.parentElement.classList.toggle(
    'empty-named-cell',
    !!model.isEmptyNamedCellPlaceholder,
  );
  input.parentElement.classList.toggle(
    'has-display-value',
    String(model.displayValue == null ? '' : model.displayValue) !== '',
  );
  input.parentElement.classList.toggle('has-attachment', !!model.attachment);
  input.parentElement.classList.toggle(
    'has-channel-binding',
    !!(model.channelBinding && model.channelBinding.label),
  );
  input.parentElement.classList.toggle(
    'has-generated-spill-value',
    !!String(model.generatedBy || '').trim(),
  );
  input.parentElement.classList.toggle('has-locked-cell', !!model.isLocked);
  input.parentElement.removeAttribute('data-channel-binding-label');
  input.parentElement.removeAttribute('data-channel-binding-mode');
  syncCellPrefixStrip(input.parentElement, model);
  input.parentElement.classList.toggle('has-error', !!model.errorHint);
  if (model.errorHint) {
    input.parentElement.setAttribute('data-error-hint', model.errorHint);
  } else {
    input.parentElement.removeAttribute('data-error-hint');
  }
  var runStatus = model.runStatus && typeof model.runStatus === 'object'
    ? model.runStatus
    : null;
  if (runStatus) {
    input.parentElement.setAttribute('data-run-state', String(runStatus.state || ''));
    input.parentElement.setAttribute('data-run-reason', String(runStatus.reason || ''));
    input.parentElement.setAttribute(
      'data-run-ownership',
      String(runStatus.ownership || ''),
    );
    input.parentElement.setAttribute('data-run-title', String(runStatus.title || ''));
    input.parentElement.setAttribute('data-run-detail', String(runStatus.detail || ''));
    input.parentElement.setAttribute(
      'data-run-affected-cells',
      Array.isArray(runStatus.affectedCells) ? runStatus.affectedCells.join(',') : '',
    );
    input.parentElement.setAttribute(
      'data-run-recoverable',
      runStatus.recoverable === true ? 'true' : 'false',
    );
    input.parentElement.setAttribute(
      'data-run-primary-action',
      runStatus.primaryAction && runStatus.primaryAction.action
        ? String(runStatus.primaryAction.action)
        : '',
    );
    input.parentElement.setAttribute(
      'data-run-primary-label',
      runStatus.primaryAction && runStatus.primaryAction.label
        ? String(runStatus.primaryAction.label)
        : '',
    );
  } else {
    input.parentElement.removeAttribute('data-run-state');
    input.parentElement.removeAttribute('data-run-reason');
    input.parentElement.removeAttribute('data-run-ownership');
    input.parentElement.removeAttribute('data-run-title');
    input.parentElement.removeAttribute('data-run-detail');
    input.parentElement.removeAttribute('data-run-affected-cells');
    input.parentElement.removeAttribute('data-run-recoverable');
    input.parentElement.removeAttribute('data-run-primary-action');
    input.parentElement.removeAttribute('data-run-primary-label');
  }
  app.grid.renderCellValue(
    input,
    model.displayValue,
    model.isEditing,
    model.isFormula,
    {
      literal: model.showFormulas ? true : model.literalDisplay,
      attachment: model.attachment,
      aiSkeleton: model.showAISkeleton,
      aiSkeletonVariant: model.aiSkeletonVariant,
      systemMessage: !!model.isSystemMessageDisplay,
      error: !!model.errorHint,
      errorTitle: model.errorHint,
      state: model.cellState,
      runStatus: runStatus,
      alignRight: !model.showFormulas && model.formatMeta.isNumeric,
      align: model.showFormulas ? 'left' : model.formatMeta.align,
      wrapText: !model.showFormulas && model.formatMeta.wrapText,
      bold: !model.showFormulas && model.formatMeta.bold,
      italic: !model.showFormulas && model.formatMeta.italic,
      backgroundColor: !model.showFormulas
        ? model.formatMeta.backgroundColor
        : '',
      fontFamily: !model.showFormulas ? model.formatMeta.fontFamily : 'default',
      fontSize: !model.showFormulas ? model.formatMeta.fontSize : 14,
      borders: model.formatMeta.borders,
      locked: !!model.isLocked,
      highlightMentions: !!(model.showFormulas || model.isFormula || model.aiResultMode),
      hideHiddenContextMentions: !model.showFormulas,
      hasSchedule: !!model.cellSchedule,
      scheduleTitle: model.scheduleTitle,
      confirmationRequestLink: getConfirmationCellLink(
        model,
        normalizedSheetId,
        normalizedCellId,
      ),
      onConfirmationRequestOpen:
        typeof app.openConfirmationRequestForCell === 'function'
          ? app.openConfirmationRequestForCell
          : null,
      callRecordingUrl: model.callRecordingUrl,
      selectControl: model.selectControl,
      manualRunControl: model.manualRunControl,
      sheetId: model.sheetId,
      cellId: model.cellId,
    },
  );
  if (cell) {
    cell.dataset.renderSignature = renderSignature;
    cell.removeAttribute('data-viewport-pruned');
  }
  syncSpeakFormulaPlayback(app, model);
  return model;
}

export function clearComputedCellRenderState(input, app) {
  if (!input || !input.parentElement) return;
  input.parentElement.classList.remove('manual-formula');
  input.parentElement.classList.remove('has-formula');
  input.parentElement.classList.remove('has-ai-answer');
  input.parentElement.removeAttribute('data-ai-result-mode');
  input.parentElement.classList.remove('empty-mentioned-cell');
  input.parentElement.classList.remove('empty-named-cell');
  input.parentElement.classList.remove('has-display-value');
  input.parentElement.classList.remove('has-attachment');
  input.parentElement.classList.remove('has-generated-spill-value');
  input.parentElement.classList.remove('has-locked-cell');
  input.parentElement.classList.remove('has-error');
  input.parentElement.removeAttribute('data-error-hint');
  input.parentElement.removeAttribute('data-render-signature');
  if (
    app &&
    app.cellContentStore &&
    typeof app.cellContentStore.resetCell === 'function'
  ) {
    app.cellContentStore.resetCell(input.id);
  }
}
