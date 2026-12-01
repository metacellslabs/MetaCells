import { t } from "../../../i18n/index.js";
import { useEffect, useMemo, useState } from 'react';
import { getRegisteredFormulas } from '../../../../engine/formulas/index.js';
import {
  buildAttachmentHref,
  buildAttachmentPreviewHref,
  getAttachmentDisplayLabel,
  getAttachmentStatusLabel,
} from '../../../metacell/runtime/attachment-render-runtime.js';
import { clearAttachmentToPlaceholder } from '../../../metacell/runtime/attachment-selection-facade.js';
import { loadAttachmentContentText, openAttachmentContentPreview, openAttachmentFilePreview } from '../../../metacell/runtime/attachment-preview-runtime.js';
import {
  HYDRATED_CELL_TEXT_PURPOSES,
  loadHydratedCellText,
} from '../../../metacell/runtime/cell-text-payload-runtime.js';
import { collectMentionTokenRanges } from '../../../metacell/runtime/mention-token-highlight-runtime.js';
import { resolveOverlayValueDraft } from '../../../metacell/runtime/editor-overlay-draft-runtime.js';
import {
  ATTACHMENT_CONTENT_STATUSES,
  CELL_RUN_STATUS_STATES,
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../../../../lib/cell-state.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  resolveCellUiProjection,
} from '../../../metacell/runtime/cell-ui-projection-runtime.js';
import { isSelectFormulaRaw, parseSelectDisplayValue } from '../../../../engine/formulas/select-runtime.js';
import { LucideIcon } from '../icons/LucideIcon.jsx';
const INSPECTOR_TABS = [{
  id: 'content',
  label: 'Content'
}, {
  id: 'formula',
  label: 'Formula'
}, {
  id: 'value',
  label: 'Value'
}];
const FORMULA_DEFINITIONS_BY_NAME = getRegisteredFormulas().reduce((acc, item) => {
  const name = String(item && item.name ? item.name : '').trim().toUpperCase();
  if (name) acc[name] = item;
  return acc;
}, {});
function normalizeCellId(value) {
  return String(value || '').replace(/\$/g, '').toUpperCase();
}
function stripMentionMarker(token) {
  const source = String(token || '');
  const rawMode = source.indexOf('_@') === 0;
  const withoutRaw = rawMode ? source.slice(1) : source;
  const marker = withoutRaw.indexOf('@@') === 0 ? '@@' : '@';
  return {
    rawMode,
    body: withoutRaw.slice(marker.length)
  };
}
function stripQuotedSheetName(value) {
  const text = String(value || '').trim();
  if (text.charAt(0) === "'" && text.charAt(text.length - 1) === "'") {
    return text.slice(1, -1);
  }
  return text;
}
function readCellValue(app, sheetId, cellId, rawMode) {
  const storage = app && app.storage ? app.storage : null;
  const normalizedCellId = normalizeCellId(cellId);
  if (!storage || !sheetId || !normalizedCellId) return null;
  if (rawMode && typeof storage.getCellValue === 'function') {
    return String(storage.getCellValue(sheetId, normalizedCellId) || '');
  }
  const rawValue =
    typeof storage.getCellValue === 'function'
      ? String(storage.getCellValue(sheetId, normalizedCellId) || '')
      : '';
  const computedValue =
    typeof storage.getCellComputedValue === 'function'
      ? String(storage.getCellComputedValue(sheetId, normalizedCellId) || '')
      : '';
  const displayValue =
    typeof storage.getCellDisplayValue === 'function'
      ? String(storage.getCellDisplayValue(sheetId, normalizedCellId) || '')
      : '';
  const selectDisplay = parseSelectDisplayValue(displayValue) || parseSelectDisplayValue(computedValue);
  if (selectDisplay) {
    return selectDisplay.options.includes(computedValue) ? computedValue : selectDisplay.options.includes(selectDisplay.selected) ? selectDisplay.selected : selectDisplay.options[0] || '';
  }
  if (computedValue) return computedValue;
  if (rawValue.trimStart().charAt(0) !== '=' && rawValue) return rawValue;
  if (displayValue) return displayValue;
  return rawValue;
}
function readInspectorValuePayloadField(app, sheetId, cellId) {
  const storage = app && app.storage && app.storage.storage ? app.storage.storage : null;
  const normalizedCellId = normalizeCellId(cellId);
  if (!storage || !sheetId || !normalizedCellId || typeof storage.getCellRecord !== 'function') return '';
  const record = storage.getCellRecord(sheetId, normalizedCellId);
  if (!record || typeof record !== 'object') return '';
  if (record.valuePayloadRef && typeof record.valuePayloadRef === 'object') return 'value';
  if (record.displayValuePayloadRef && typeof record.displayValuePayloadRef === 'object') return 'displayValue';
  return '';
}
function resolveDisplayedValue(workbookUiState, appRef) {
  const ui = workbookUiState && typeof workbookUiState === 'object' ? workbookUiState : {};
  const app = appRef && appRef.current ? appRef.current : null;
  const cellId = normalizeCellId(ui.activeCellId || ui.activeInputId || '');
  const sheetId = String(ui.visibleSheetId || app && app.activeSheetId || '');
  if (app && app.storage && sheetId && cellId) {
    const raw = typeof app.storage.getCellValue === 'function' ? String(app.storage.getCellValue(sheetId, cellId) || '') : '';
    const computed = typeof app.storage.getCellComputedValue === 'function' ? String(app.storage.getCellComputedValue(sheetId, cellId) || '') : '';
    const display = typeof app.storage.getCellDisplayValue === 'function' ? String(app.storage.getCellDisplayValue(sheetId, cellId) || '') : '';
    const selectDisplay = parseSelectDisplayValue(display) || parseSelectDisplayValue(computed);
    if (selectDisplay) {
      return selectDisplay.options.includes(computed) ? computed : selectDisplay.options.includes(selectDisplay.selected) ? selectDisplay.selected : selectDisplay.options[0] || '';
    }
    if (isSelectFormulaRaw(raw) && app.formulaEngine && typeof app.formulaEngine.evaluateCell === 'function') {
      const runtimeMeta = {};
      try {
        const selected = String(app.formulaEngine.evaluateCell(sheetId, cellId, {}, {
          forceRefreshAI: false,
          runtimeMeta
        }) || '');
        const evaluatedControl = parseSelectDisplayValue(runtimeMeta.displayValue);
        if (evaluatedControl) {
          return evaluatedControl.options.includes(selected) ? selected : evaluatedControl.options.includes(evaluatedControl.selected) ? evaluatedControl.selected : evaluatedControl.options[0] || '';
        }
      } catch (_error) {}
    }
    if (computed) return computed;
    if (raw.trimStart().charAt(0) !== '=' && raw) return raw;
    if (display) return display;
    return resolveOverlayValueDraft(app, cellId, raw, {
      sheetId
    });
  }
  return '';
}
/*
 * The value tab must not reuse grid display formatting: grid cells may intentionally
 * trim long text for readability, while the inspector is the place to inspect the full value.
 */
function resolveHydratedInspectorValue(app, sheetId, cellId, fallbackValue) {
  const payloadField = readInspectorValuePayloadField(app, sheetId, cellId);
  if (!payloadField) return Promise.resolve(String(fallbackValue == null ? '' : fallbackValue));
  return loadHydratedCellText(
    app,
    sheetId,
    cellId,
    fallbackValue,
    payloadField,
    {
      purpose: HYDRATED_CELL_TEXT_PURPOSES.COMPUTED_PAYLOAD
    },
  );
}
function resolveSheetId(app, visibleSheetId, sheetName) {
  const name = stripQuotedSheetName(sheetName);
  if (!name) return visibleSheetId;
  if (app && typeof app.findSheetIdByName === 'function') {
    const sheetId = app.findSheetIdByName(name);
    if (sheetId) return String(sheetId);
  }
  return '';
}
function resolveRangeValue(app, sheetId, startCellId, endCellId, rawMode) {
  if (!app || !sheetId || !startCellId || !endCellId) return null;
  const start = normalizeCellId(startCellId);
  const end = normalizeCellId(endCellId);
  const cellIds = typeof app.enumerateRegionCellIds === 'function' ? app.enumerateRegionCellIds(start, end) : [start];
  if (!Array.isArray(cellIds) || !cellIds.length) return null;
  return cellIds.map(cellId => readCellValue(app, sheetId, cellId, rawMode) || '').join('\n');
}
function resolveNamedValue(app, visibleSheetId, name, rawMode) {
  const storage = app && app.storage ? app.storage : null;
  if (!storage || typeof storage.resolveNamedCell !== 'function') return null;
  const named = storage.resolveNamedCell(String(name || '').trim());
  if (!named || typeof named !== 'object') return null;
  const sheetId = String(named.sheetId || visibleSheetId || '');
  if (named.startCellId && named.endCellId) {
    return resolveRangeValue(app, sheetId, named.startCellId, named.endCellId, rawMode);
  }
  if (named.cellId) {
    return readCellValue(app, sheetId, named.cellId, rawMode);
  }
  return null;
}
function resolveMentionValue(app, visibleSheetId, token) {
  const parsed = stripMentionMarker(token);
  const body = String(parsed.body || '').trim();
  if (!body || body.charAt(0) === '/') return null;
  const sheetSplitIndex = body.lastIndexOf('!');
  const sheetName = sheetSplitIndex >= 0 ? body.slice(0, sheetSplitIndex) : '';
  const ref = sheetSplitIndex >= 0 ? body.slice(sheetSplitIndex + 1) : body;
  const sheetId = resolveSheetId(app, visibleSheetId, sheetName);
  if (!sheetId) return null;
  const rangeMatch = /^(\$?[A-Za-z]+\$?[0-9]+):(\$?[A-Za-z]+\$?[0-9]+|\$?[0-9]+)$/i.exec(ref);
  if (rangeMatch) {
    const start = normalizeCellId(rangeMatch[1]);
    const end = /^[0-9]+$/.test(rangeMatch[2].replace(/\$/g, '')) ? start.replace(/[0-9]+$/, '') + rangeMatch[2].replace(/\$/g, '') : normalizeCellId(rangeMatch[2]);
    return resolveRangeValue(app, sheetId, start, end, parsed.rawMode);
  }
  if (/^\$?[A-Za-z]+\$?[0-9]+$/i.test(ref)) {
    return readCellValue(app, sheetId, ref, parsed.rawMode);
  }
  return resolveNamedValue(app, visibleSheetId, ref, parsed.rawMode);
}
function buildResolvedContentParts(app, visibleSheetId, formula) {
  const source = String(formula == null ? '' : formula);
  if (!source) return [];
  const ranges = collectMentionTokenRanges(source);
  if (!ranges.length) return [{
    type: 'text',
    text: source
  }];
  const parts = [];
  let lastIndex = 0;
  ranges.forEach(range => {
    if (range.start > lastIndex) {
      parts.push({
        type: 'text',
        text: source.slice(lastIndex, range.start)
      });
    }
    const token = source.slice(range.start, range.end);
    const value = resolveMentionValue(app, visibleSheetId, token);
    if (value == null) {
      parts.push({
        type: 'text',
        text: token
      });
    } else {
      parts.push({
        type: 'substitution',
        text: value,
        token
      });
    }
    lastIndex = range.end;
  });
  if (lastIndex < source.length) {
    parts.push({
      type: 'text',
      text: source.slice(lastIndex)
    });
  }
  return parts;
}
function resolveFormulaValue(workbookUiState, appRef) {
  const ui = workbookUiState && typeof workbookUiState === 'object' ? workbookUiState : {};
  const app = appRef && appRef.current ? appRef.current : null;
  const cellId = normalizeCellId(ui.activeCellId || ui.activeInputId || '');
  if (app && cellId && typeof app.getRawCellValue === 'function') {
    return String(app.getRawCellValue(cellId) || '');
  }
  return String(ui.formulaValue || '');
}
function normalizeInspectorValueText(value) {
  const parsed = parseSelectDisplayValue(value);
  if (!parsed) return String(value == null ? '' : value);
  return parsed.options.includes(parsed.selected) ? parsed.selected : parsed.options[0] || '';
}
function getAttachmentPreviewKind(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const type = String(source.type || '').toLowerCase();
  const name = String(source.name || '').toLowerCase();
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) {
    return 'image';
  }
  if (type.indexOf('video/') === 0 || /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)) {
    return 'video';
  }
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return 'pdf';
  }
  if (type.indexOf('text/') === 0 || type.indexOf('application/json') === 0 || /\.(txt|md|json|csv|tsv|html?)$/i.test(name)) {
    return 'content';
  }
  return '';
}
function isHtmlAttachment(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const type = String(source.type || '').toLowerCase();
  const name = String(source.name || '').toLowerCase();
  const generatedAs = String(source.generatedAs || '').toUpperCase();
  return generatedAs === 'WEBSITE' || type.indexOf('text/html') === 0 || /\.html?$/.test(name);
}
function getActiveInput(app, cellId) {
  if (!app || !cellId) return null;
  if (typeof app.getCellInput === 'function') {
    return app.getCellInput(cellId);
  }
  if (app.inputById && app.inputById[cellId]) {
    return app.inputById[cellId];
  }
  return null;
}
function getCellMeta(app, cellId) {
  const normalizedCellId = normalizeCellId(cellId);
  if (!app || !normalizedCellId) return null;
  if (typeof app.getCellMeta === 'function') {
    const meta = app.getCellMeta(normalizedCellId) || null;
    if (meta) return meta;
  }
  const sheetId = String(app.activeSheetId || app.visibleSheetId || '');
  if (!sheetId || !app.storage) return null;
  if (typeof app.storage.getCellMeta === 'function') {
    const meta = app.storage.getCellMeta(sheetId, normalizedCellId) || null;
    if (meta) return meta;
  }
  if (app.storage.storage && typeof app.storage.storage.getCellMeta === 'function') {
    return app.storage.storage.getCellMeta(sheetId, normalizedCellId) || null;
  }
  return null;
}
function normalizeGraphCellTitle(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().replace(/^["'`]+|["'`]+$/g, '').slice(0, 80);
}
function buildGraphCellTitleFallback(cellId, formula, value, attachment) {
  const raw = String(formula || '').trim();
  const formulaName = getFormulaName(raw);
  if (attachment) {
    return normalizeGraphCellTitle(getAttachmentDisplayLabel(attachment) || attachment.name || cellId);
  }
  if (formulaName) return normalizeGraphCellTitle(`${formulaName} formula`);
  const source = String(raw || value || '').replace(/^['>#]\s*/, '').trim();
  if (source) return normalizeGraphCellTitle(source);
  return normalizeGraphCellTitle(cellId || 'Cell');
}
function buildGraphCellTitlePrompt(model) {
  const raw = String(model && model.source ? model.source.raw || '' : '').trim();
  const value = String(model && model.output ? model.output.value || '' : '').trim();
  const kind = String(model && model.source ? model.source.kind || '' : '').trim();
  const formulaName = String(model && model.source ? model.source.formulaName || '' : '').trim();
  return [
    'Create a short node title for a spreadsheet cell dependency graph.',
    'Return only the title. No quotes, no markdown, no punctuation at the end.',
    'Use 2 to 6 words, maximum 48 characters.',
    'Base it on the formula, AI prompt, value, and cell purpose.',
    '',
    `Cell: ${model && model.identity ? model.identity.cellId : ''}`,
    `Kind: ${kind}`,
    formulaName ? `Formula name: ${formulaName}` : '',
    raw ? `Formula or prompt: ${raw.slice(0, 1000)}` : '',
    value ? `Current value: ${value.slice(0, 500)}` : '',
  ].filter(Boolean).join('\n');
}
function saveGraphCellTitle(model, title, source) {
  const app = model && model.app;
  const cellId = model && model.identity ? model.identity.cellId : '';
  const sheetId = model && model.identity ? model.identity.sheetId : '';
  if (!app || !app.storage || !sheetId || !cellId) return false;
  const metaStorage =
    app.storage.storage && typeof app.storage.storage.setCellMeta === 'function'
      ? app.storage.storage
      : app.storage;
  if (!metaStorage || typeof metaStorage.setCellMeta !== 'function') return false;
  const normalizedTitle = normalizeGraphCellTitle(title);
  metaStorage.setCellMeta(sheetId, cellId, {
    graph: {
      title: normalizedTitle,
      titleSource: String(source || 'manual'),
      titleUpdatedAt: new Date().toISOString()
    }
  });
  if (typeof app.publishUiState === 'function') app.publishUiState({ immediate: true });
  return true;
}
async function generateGraphCellTitle(model) {
  const fallback = buildGraphCellTitleFallback(
    model && model.identity ? model.identity.cellId : '',
    model && model.source ? model.source.raw : '',
    model && model.output ? model.output.value : '',
    model && model.output ? model.output.attachment || model.output.pendingAttachment : null,
  );
  const app = model && model.app;
  if (!app || !app.aiService || typeof app.aiService.requestChat !== 'function') {
    return fallback;
  }
  const response = await app.aiService.requestChat([
    {
      role: 'system',
      content: 'You write concise labels for spreadsheet workflow graph nodes.'
    },
    {
      role: 'user',
      content: buildGraphCellTitlePrompt(model)
    }
  ], {
    // UI-only helper request. Do not pass sheet/cell identity here: AI jobs with
    // sheetDocumentId + sourceCellId are treated as formula results by the
    // backend and applied back into the workbook cell.
    purpose: 'graph-cell-title',
    uiOnly: true,
    targetCellId: model && model.identity ? model.identity.cellId : ''
  });
  const title = normalizeGraphCellTitle(response);
  return title || fallback;
}
function getResultMode(app, cellId, formula) {
  const meta = getCellMeta(app, cellId);
  const metaMode = meta && meta.ai && meta.ai.resultMode ? String(meta.ai.resultMode || '') : '';
  if (metaMode) return metaMode;
  const raw = String(formula || '').trim();
  if (raw.charAt(0) === "'") return 'value';
  if (raw.charAt(0) === '>') return 'list';
  if (raw.charAt(0) === '#') return 'table';
  return 'none';
}
function getFormulaName(formula) {
  const match = /^=\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|$)/.exec(String(formula || '').trim());
  return match ? String(match[1] || '').toUpperCase() : '';
}
function getCellRunStatus(input) {
  const cell = input && input.parentElement ? input.parentElement : null;
  const dataset = cell && cell.dataset ? cell.dataset : {};
  const title = String(dataset.runTitle || '').trim();
  const state = String(dataset.runState || '').trim();
  return {
    state: state || (title ? 'info' : 'idle'),
    reason: String(dataset.runReason || '').trim(),
    title,
    detail: String(dataset.runDetail || '').trim(),
    recoverable: String(dataset.runRecoverable || '') === 'true',
    primaryAction: String(dataset.runPrimaryAction || '').trim(),
    primaryLabel: String(dataset.runPrimaryLabel || '').trim()
  };
}
function getAttachment(app, sheetId, cellId) {
  if (!app || !sheetId || !cellId) {
    return {
      attachment: null,
      materializedAttachment: null,
      attachmentLifecycle: CELL_ARTIFACT_LIFECYCLES.NONE,
    };
  }
  const projection = resolveCellUiProjection(app, sheetId, cellId);
  return {
    attachment: projection.attachment,
    materializedAttachment: projection.materializedAttachment,
    attachmentLifecycle: projection.attachmentLifecycle,
  };
}
function getChannelBinding(app, cellId) {
  return app && typeof app.getCellChannelBinding === 'function' ? app.getCellChannelBinding(cellId) : null;
}
function buildCellInspectorModel(workbookUiState, appRef) {
  const ui = workbookUiState && typeof workbookUiState === 'object' ? workbookUiState : {};
  const app = appRef && appRef.current ? appRef.current : null;
  const cellId = normalizeCellId(ui.activeCellId || ui.activeInputId || '');
  const sheetId = String(ui.visibleSheetId || app && app.activeSheetId || '');
  const input = getActiveInput(app, cellId);
  const formula = resolveFormulaValue(workbookUiState, appRef);
  const value = resolveDisplayedValue(workbookUiState, appRef);
  const formulaName = getFormulaName(formula);
  const formulaDefinition = formulaName ? FORMULA_DEFINITIONS_BY_NAME[formulaName] : null;
  const isFormula = String(formula || '').trim().charAt(0) === '=';
  const isEffectful = !!(formulaDefinition && formulaDefinition.effectPolicy);
  const resultMode = getResultMode(app, cellId, formula);
  const isPromptLike = !isFormula;
  const attachmentProjection = getAttachment(app, sheetId, cellId);
  const attachment = attachmentProjection.materializedAttachment;
  const pendingAttachment = attachment ? null : attachmentProjection.attachment;
  const attachmentLifecycle = attachmentProjection.attachmentLifecycle;
  const cellMeta = getCellMeta(app, cellId);
  const graphMeta = cellMeta && cellMeta.graph && typeof cellMeta.graph === 'object' ? cellMeta.graph : {};
  const savedTitle = normalizeGraphCellTitle(graphMeta.title);
  const fallbackTitle = buildGraphCellTitleFallback(cellId, formula, value, attachment || pendingAttachment);
  const downloadHref = attachment && app && app.grid ? String(buildAttachmentHref(app.grid, attachment) || '').trim() : '';
  const channelBinding = getChannelBinding(app, cellId);
  const availableChannels = Array.isArray(app && app.availableChannels) ? app.availableChannels.filter(item => item && item.id && item.label) : [];
  const aiModeUi = ui.toolbarUi && ui.toolbarUi.aiModeUi && typeof ui.toolbarUi.aiModeUi === 'object' ? ui.toolbarUi.aiModeUi : ui.aiModeUi && typeof ui.aiModeUi === 'object' ? ui.aiModeUi : {};
  const status = getCellRunStatus(input);
  const capabilities = {
    empty: !String(formula || '').trim(),
    value: !!String(formula || '').trim() && !isFormula && resultMode === 'none',
    spreadsheetFormula: isFormula && !isEffectful,
    aiPrompt: isPromptLike && resultMode !== 'none',
    effectFormula: isEffectful,
    attachmentResult: !!attachment,
    scheduled: formulaName === 'RUN_AT' || formulaName === 'RUN_ON',
    interactive: formulaName === 'CONFIRM' || formulaName === 'INTERACT',
    virtualFormula: formulaName === 'NEWFORMULA',
    channelBound: !!(channelBinding && (channelBinding.id || channelBinding.label)),
    runnable: !!(cellId && String(formula || '').trim() && (isFormula || resultMode !== 'none'))
  };
  const kind = capabilities.empty ? 'Empty' : capabilities.aiPrompt ? 'AI Prompt' : capabilities.effectFormula ? 'Action Formula' : capabilities.spreadsheetFormula ? 'Formula' : 'Value';
  return {
    app,
    input,
    identity: {
      cellId,
      sheetId,
      title: savedTitle || fallbackTitle,
      titleSaved: savedTitle,
      titleSource: savedTitle ? String(graphMeta.titleSource || '') : 'fallback'
    },
    source: {
      raw: formula,
      kind,
      formulaName,
      formulaDefinition,
      isFormula,
      isPromptLike,
      isEffectful
    },
    status,
    output: {
      value,
      attachment,
      pendingAttachment,
      attachmentLifecycle,
      downloadHref
    },
    settings: {
      resultMode,
      aiMode: String(aiModeUi.mode || 'manual'),
      channelBinding,
      availableChannels
    },
    capabilities
  };
}
function triggerDownload(name, href) {
  if (!href || typeof document === 'undefined') return;
  const link = document.createElement('a');
  link.href = href;
  link.download = String(name || 'Attached file');
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    if (link.parentNode) link.parentNode.removeChild(link);
  }
}
function removeAttachment(model) {
  const {
    app
  } = model;
  const {
    sheetId,
    cellId
  } = model.identity;
  if (!app || !sheetId || !cellId) return;
  clearAttachmentToPlaceholder(app, {
    sheetId,
    cellId,
    withHistory: true,
    clearComputed: true,
    renderMode: 'sheet'
  });
  if (typeof app.renderCurrentSheetFromStorage === 'function') {
    app.renderCurrentSheetFromStorage();
  }
}
function ensureActiveInput(model) {
  if (model.app && model.input && typeof model.app.setActiveInput === 'function') {
    model.app.setActiveInput(model.input);
  }
  return model.input;
}
function applyResultMode(model, mode) {
  if (!model.app || typeof model.app.applyAIResultMode !== 'function') return;
  ensureActiveInput(model);
  model.app.applyAIResultMode(mode);
}
function applyAIMode(model, mode) {
  if (!model.app || typeof model.app.applyAIMode !== 'function') return;
  model.app.applyAIMode(mode);
}
function applyChannelMode(model, mode) {
  if (!model.app || !model.settings.availableChannels.length) return;
  ensureActiveInput(model);
  if (mode === 'none') {
    if (typeof model.app.clearChannelBindingSelection === 'function') {
      model.app.clearChannelBindingSelection();
    }
    return;
  }
  const current = model.settings.channelBinding || {};
  const fallback = model.settings.availableChannels[0] || {};
  const channelId = current.id || fallback.id || '';
  if (channelId && typeof model.app.applyChannelBindingSelection === 'function') {
    model.app.applyChannelBindingSelection(channelId, mode);
  }
}
function performAction(model, action) {
  const app = model.app;
  const input = ensureActiveInput(model);
  if (!app || !input) return;
  if (action === 'copy' && typeof app.copyCellValue === 'function') {
    app.copyCellValue(input);
  }
  if (action === 'fullscreen' && typeof app.openFullscreenCell === 'function') {
    app.openFullscreenCell(input);
  }
  if (action === 'edit' && app.formulaInput && typeof app.formulaInput.focus === 'function') {
    app.formulaInput.focus();
  }
  if (action === 'run' && typeof app.runFormulaForCell === 'function') {
    app.runFormulaForCell(input);
  }
  if (action === 'attachment-content') {
    openAttachmentContentPreview(app, model.identity.sheetId, model.identity.cellId);
  }
  if (action === 'attachment-preview') {
    openAttachmentFilePreview(app, model.identity.sheetId, model.identity.cellId, input);
  }
  if (action === 'attachment-download') {
    triggerDownload(model.output.attachment && model.output.attachment.name, model.output.downloadHref);
  }
  if (action === 'attachment-remove') {
    removeAttachment(model);
  }
}
function SettingButton({
  active,
  children,
  onClick
}) {
  return <button type="button" className={`cell-inspector-sidebar__setting-button${active ? ' is-active' : ''}`} aria-pressed={active ? 'true' : 'false'} onClick={onClick}>
      {children}
    </button>;
}
function requestElementFullscreen(event) {
  const target = event && event.currentTarget && event.currentTarget.closest ? event.currentTarget.closest('.cell-inspector-sidebar__media-preview') : null;
  if (!target) return;
  const request = target.requestFullscreen || target.webkitRequestFullscreen || target.msRequestFullscreen;
  if (typeof request === 'function') {
    request.call(target);
  }
}
export function WorkbookCellInspectorSidebar({
  isOpen,
  workbookUiState,
  appRef,
  onClose
}) {
  const [activeTab, setActiveTab] = useState('value');
  const [hydratedValue, setHydratedValue] = useState('');
  const [attachmentContentPreview, setAttachmentContentPreview] = useState('');
  const [attachmentPreviewStatus, setAttachmentPreviewStatus] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [titleStatus, setTitleStatus] = useState('');
  const [titleAutoGeneratedKey, setTitleAutoGeneratedKey] = useState('');
  const model = buildCellInspectorModel(workbookUiState, appRef);
  const app = model.app;
  const {
    cellId,
    sheetId
  } = model.identity;
  const formula = model.source.raw;
  const value = model.output.value;
  const contentParts = useMemo(() => buildResolvedContentParts(app, sheetId, formula), [app, sheetId, formula]);
  const hasFormula = String(formula || '').trim() !== '';
  const mentionRanges = useMemo(() => collectMentionTokenRanges(formula), [formula]);
  const statusLabel = model.status.title || (model.capabilities.empty ? 'Empty' : 'Ready');
  const canShowResultSettings = !!cellId && model.source.isPromptLike && !model.capabilities.attachmentResult;
  const canShowChannelSettings = canShowResultSettings && model.settings.availableChannels.length > 0;
  const canRun = model.capabilities.runnable;
  const attachment = model.output.attachment;
  const pendingAttachment = model.output.pendingAttachment;
  const attachmentLifecycle = model.output.attachmentLifecycle;
  const attachmentPreviewKind = getAttachmentPreviewKind(attachment);
  const attachmentPreviewHref = attachment && app && app.grid ? attachmentPreviewKind === 'image' ? buildAttachmentPreviewHref(app.grid, attachment, 'preview') : buildAttachmentHref(app.grid, attachment) : '';
  const valueText = hydratedValue || value;
  const titleCellKey = `${sheetId}:${cellId}`;
  const canGenerateTitle = !!cellId && !!String(formula || value || '').trim();
  const titleDirty = normalizeGraphCellTitle(titleDraft) !== normalizeGraphCellTitle(model.identity.titleSaved || model.identity.title || '');
  useEffect(() => {
    setTitleDraft(model.identity.title || '');
    setTitleStatus('');
  }, [titleCellKey, model.identity.title]);
  useEffect(() => {
    let cancelled = false;
    if (!isOpen || !cellId || !canGenerateTitle || model.identity.titleSaved || titleAutoGeneratedKey === titleCellKey) {
      return undefined;
    }
    setTitleAutoGeneratedKey(titleCellKey);
    setTitleStatus('Generating title...');
    generateGraphCellTitle(model).then((nextTitle) => {
      if (cancelled) return;
      const normalized = normalizeGraphCellTitle(nextTitle);
      if (normalized) {
        saveGraphCellTitle(model, normalized, 'ai');
        setTitleDraft(normalized);
        setTitleStatus('Title generated');
      } else {
        setTitleStatus('');
      }
    }).catch(() => {
      if (cancelled) return;
      const fallback = buildGraphCellTitleFallback(cellId, formula, value, attachment || pendingAttachment);
      if (fallback) {
        saveGraphCellTitle(model, fallback, 'fallback');
        setTitleDraft(fallback);
      }
      setTitleStatus('Using fallback title');
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, cellId, canGenerateTitle, model.identity.titleSaved, titleAutoGeneratedKey, titleCellKey, formula, value, attachment, pendingAttachment]);
  const handleSaveTitle = () => {
    const normalized = normalizeGraphCellTitle(titleDraft);
    if (!normalized) return;
    if (saveGraphCellTitle(model, normalized, 'manual')) {
      setTitleDraft(normalized);
      setTitleStatus('Title saved');
    }
  };
  const handleGenerateTitle = () => {
    if (!canGenerateTitle) return;
    setTitleStatus('Generating title...');
    generateGraphCellTitle(model).then((nextTitle) => {
      const normalized = normalizeGraphCellTitle(nextTitle);
      if (!normalized) {
        setTitleStatus('');
        return;
      }
      saveGraphCellTitle(model, normalized, 'ai');
      setTitleDraft(normalized);
      setTitleStatus('Title generated');
    }).catch(() => {
      const fallback = buildGraphCellTitleFallback(cellId, formula, value, attachment || pendingAttachment);
      if (fallback) {
        saveGraphCellTitle(model, fallback, 'fallback');
        setTitleDraft(fallback);
      }
      setTitleStatus('Using fallback title');
    });
  };
  useEffect(() => {
    let cancelled = false;
    setHydratedValue('');
    if (!app || !sheetId || !cellId || !isOpen) return undefined;
    resolveHydratedInspectorValue(app, sheetId, cellId, value || formula || '').then(nextValue => {
      if (!cancelled) setHydratedValue(normalizeInspectorValueText(nextValue));
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [app, sheetId, cellId, value, formula, isOpen]);
  useEffect(() => {
    let cancelled = false;
    setAttachmentContentPreview('');
    setAttachmentPreviewStatus('');
    if (!attachment || attachmentPreviewKind !== 'content' || !isOpen) {
      return undefined;
    }
    setAttachmentPreviewStatus('loading');
    loadAttachmentContentText(attachment).then(text => {
      if (cancelled) return;
      setAttachmentContentPreview(String(text || 'No extracted text content is available for this attachment.'));
      setAttachmentPreviewStatus('ready');
    }).catch(() => {
      if (cancelled) return;
      setAttachmentContentPreview('Failed to load extracted content.');
      setAttachmentPreviewStatus('error');
    });
    return () => {
      cancelled = true;
    };
  }, [attachment, attachmentPreviewKind, isOpen]);
  const renderAttachmentPreview = () => {
    if (!attachment) return null;
    if (attachmentPreviewKind === 'image' && attachmentPreviewHref) {
      return <div className="cell-inspector-sidebar__media-preview">
          <button type="button" className="cell-inspector-sidebar__media-fullscreen" onClick={requestElementFullscreen}>{t("action.fullscreen")}</button>
          <img src={attachmentPreviewHref} alt={String(attachment.name || 'Attachment')} />
        </div>;
    }
    if (attachmentPreviewKind === 'video' && attachmentPreviewHref) {
      return <div className="cell-inspector-sidebar__media-preview">
          <button type="button" className="cell-inspector-sidebar__media-fullscreen" onClick={requestElementFullscreen}>{t("action.fullscreen")}</button>
          <video src={attachmentPreviewHref} controls />
        </div>;
    }
    if (attachmentPreviewKind === 'pdf' && attachmentPreviewHref) {
      return <div className="cell-inspector-sidebar__media-preview">
          <button type="button" className="cell-inspector-sidebar__media-fullscreen" onClick={requestElementFullscreen}>{t("action.fullscreen")}</button>
          <iframe title={String(attachment.name || 'PDF preview')} src={attachmentPreviewHref} />
        </div>;
    }
    if (attachmentPreviewKind === 'content') {
      const content =
        attachmentContentPreview ||
        (attachmentPreviewStatus === ATTACHMENT_CONTENT_STATUSES.LOADING
          ? 'Loading preview...'
          : '');
      if (isHtmlAttachment(attachment) && attachmentPreviewHref) {
        return <div className="cell-inspector-sidebar__media-preview">
            <button type="button" className="cell-inspector-sidebar__media-fullscreen" onClick={requestElementFullscreen}>{t("action.fullscreen")}</button>
            <iframe title={String(attachment.name || 'HTML preview')} src={attachmentPreviewHref} />
          </div>;
      }
      return <pre className="cell-inspector-sidebar__content-file-preview">
          {content || 'No preview available.'}
        </pre>;
    }
    return null;
  };
  const renderBody = () => {
    if (!cellId) {
      return <div className="cell-inspector-sidebar__empty">{t("inspector.noCellSelected")}</div>;
    }
    if (activeTab === 'formula') {
      return <pre className="cell-inspector-sidebar__code">
          {hasFormula ? formula : 'Empty'}
        </pre>;
    }
    if (activeTab === 'value') {
      if (pendingAttachment && attachmentLifecycle !== CELL_ARTIFACT_LIFECYCLES.MATERIALIZED) {
        const pendingName = getAttachmentDisplayLabel(pendingAttachment);
        const pendingStatus = getAttachmentStatusLabel(pendingAttachment);
        return <div className="cell-inspector-sidebar__value-stack">
            <div className="cell-inspector-sidebar__attachment-card">
              <div className="cell-inspector-sidebar__attachment-name">
                {pendingName || String(pendingAttachment.generatedAs || 'Attachment')}
              </div>
              <div className="cell-inspector-sidebar__attachment-meta">
                {pendingStatus ||
                  String(
                    pendingAttachment.type ||
                      pendingAttachment.mimeType ||
                      runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_GENERATED_ATTACHMENT),
                  )}
              </div>
            </div>
            <pre className="cell-inspector-sidebar__code">
              {String(valueText || '').trim() ? valueText : pendingStatus || pendingName || 'Pending artifact'}
            </pre>
          </div>;
      }
      if (attachment) {
        return <div className="cell-inspector-sidebar__value-stack">
            <div className="cell-inspector-sidebar__attachment-card">
              <div className="cell-inspector-sidebar__attachment-name">
                {String(attachment.name || attachment.generatedAs || 'Attachment')}
              </div>
              <div className="cell-inspector-sidebar__attachment-meta">
                {String(attachment.type || attachment.mimeType || 'file')}
              </div>
              {renderAttachmentPreview()}
              <div className="cell-inspector-sidebar__attachment-actions">
                <button type="button" onClick={() => performAction(model, 'attachment-preview')} disabled={!model.output.downloadHref}>{t("action.preview")}</button>
                <button type="button" onClick={() => performAction(model, 'attachment-content')}>{t("inspector.content")}</button>
                <button type="button" onClick={() => performAction(model, 'attachment-download')} disabled={!model.output.downloadHref}>{t("action.download")}</button>
                <button type="button" onClick={() => performAction(model, 'attachment-remove')}>{t("action.remove")}</button>
              </div>
            </div>
            <pre className="cell-inspector-sidebar__code">
              {String(valueText || '').trim() ? valueText : 'Attachment'}
            </pre>
          </div>;
      }
      return <pre className="cell-inspector-sidebar__code">
          {String(valueText || formula || '').trim() ? valueText || formula : 'Empty'}
        </pre>;
    }
    return <div className="cell-inspector-sidebar__content-preview">
        {contentParts.length ? contentParts.map((part, index) => part.type === 'substitution' ? <span key={`${part.token}:${index}`} className="cell-inspector-sidebar__substitution" title={part.token}>
                {part.text || ' '}
              </span> : <span key={`text:${index}`}>{part.text}</span>) : <span className="cell-inspector-sidebar__muted">{t("inspector.empty")}</span>}
      </div>;
  };
  return <aside className={`cell-inspector-sidebar${isOpen ? ' is-open' : ''}`} aria-hidden={isOpen ? 'false' : 'true'} aria-label={t("inspector.cellSidebar")}>
      <div className="cell-inspector-sidebar__header">
        <div>
          <h2 className="cell-inspector-sidebar__title">
            {cellId || 'Cell'}
          </h2>
          <p className="cell-inspector-sidebar__subtitle">
            {model.source.kind}
            {model.source.formulaName ? ` · ${model.source.formulaName}` : ''}
          </p>
        </div>
        <span className={`cell-inspector-sidebar__status is-${String(model.status.state || CELL_RUN_STATUS_STATES.IDLE)}`} title={model.status.detail || statusLabel}>
          {statusLabel}
        </span>
        <button type="button" className="cell-inspector-sidebar__close" aria-label={t("inspector.closeCellSidebar")} title={t("action.close")} onClick={onClose}>
          <LucideIcon size={16}>
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </LucideIcon>
        </button>
      </div>
      <div className="cell-inspector-sidebar__quick">
        {cellId ? <div className="cell-inspector-sidebar__setting cell-inspector-sidebar__title-setting">
            <div className="cell-inspector-sidebar__setting-label">Title</div>
            <div className="cell-inspector-sidebar__title-editor">
              <input
                type="text"
                value={titleDraft}
                maxLength={80}
                data-testid="cell-graph-title-input"
                aria-label="Node title"
                onChange={(event) => {
                  setTitleDraft(event.target.value);
                  setTitleStatus('');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleSaveTitle();
                  }
                }}
              />
              <div className="cell-inspector-sidebar__title-actions">
                <button type="button" data-testid="cell-graph-title-save-button" onClick={handleSaveTitle} disabled={!normalizeGraphCellTitle(titleDraft) || !titleDirty}>Save</button>
                <button type="button" data-testid="cell-graph-title-generate-button" onClick={handleGenerateTitle} disabled={!canGenerateTitle || titleStatus === 'Generating title...'}>Generate</button>
              </div>
              {titleStatus ? <div className="cell-inspector-sidebar__title-status">{titleStatus}</div> : null}
            </div>
          </div> : null}
        {canShowResultSettings ? <div className="cell-inspector-sidebar__setting">
            <div className="cell-inspector-sidebar__setting-label">{t("inspector.result")}</div>
            <div className="cell-inspector-sidebar__segmented">
              {[['none', 'Plain'], ['value', 'Value'], ['list', 'List'], ['table', 'Table']].map(([mode, label]) => <SettingButton key={mode} active={model.settings.resultMode === mode} onClick={() => applyResultMode(model, mode)}>
                  {label}
                </SettingButton>)}
            </div>
          </div> : null}
        <div className="cell-inspector-sidebar__setting">
          <div className="cell-inspector-sidebar__setting-label">{t("action.run")}</div>
          <div className="cell-inspector-sidebar__segmented">
            <SettingButton active={model.settings.aiMode !== 'auto'} onClick={() => applyAIMode(model, 'manual')}>{t("inspector.manual")}</SettingButton>
            <SettingButton active={model.settings.aiMode === 'auto'} onClick={() => applyAIMode(model, 'auto')}>{t("inspector.auto")}</SettingButton>
            {canRun ? <button type="button" className="cell-inspector-sidebar__primary-action" onClick={() => performAction(model, 'run')}>
                {model.status.recoverable ? 'Retry' : 'Run'}
              </button> : null}
          </div>
        </div>
        {canShowChannelSettings ? <div className="cell-inspector-sidebar__setting">
            <div className="cell-inspector-sidebar__setting-label">{t("label.channel")}</div>
            <div className="cell-inspector-sidebar__segmented">
              {[['none', 'None'], ['incoming', 'Incoming'], ['send', 'Send']].map(([mode, label]) => {
            const currentMode = model.settings.channelBinding && String(model.settings.channelBinding.mode || '').toLowerCase();
            return <SettingButton key={mode} active={mode === 'none' ? !currentMode : currentMode === mode} onClick={() => applyChannelMode(model, mode)}>
                    {label}
                  </SettingButton>;
          })}
            </div>
          </div> : null}
      </div>
      <div className="cell-inspector-sidebar__tabs" role="tablist" aria-label={t("inspector.cellSidebarTabs")}>
        {INSPECTOR_TABS.map(tab => <button key={tab.id} type="button" className={`cell-inspector-sidebar__tab${activeTab === tab.id ? ' is-active' : ''}`} role="tab" aria-selected={activeTab === tab.id ? 'true' : 'false'} onClick={() => setActiveTab(tab.id)}>
            {tab.label}
          </button>)}
      </div>
      <div className="cell-inspector-sidebar__body">
        {activeTab === 'formula' && mentionRanges.length ? <div className="cell-inspector-sidebar__mentions">
            {mentionRanges.map((range, index) => <span key={`${range.token}:${index}`}>{range.token}</span>)}
          </div> : null}
        {renderBody()}
      </div>
      <div className="cell-inspector-sidebar__actions">
        <button type="button" onClick={() => performAction(model, 'copy')}>{t("inspector.copy")}</button>
        <button type="button" onClick={() => performAction(model, 'fullscreen')}>{t("action.fullscreen")}</button>
        <button type="button" onClick={() => performAction(model, 'edit')}>{t("action.edit")}</button>
      </div>
    </aside>;
}
