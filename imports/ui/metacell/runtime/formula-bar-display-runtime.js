import { getAIResultMode } from '../../../lib/ai-formula.js';

function normalizeChannelLabel(label) {
  return String(label == null ? '' : label)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function stripChannelMentions(text) {
  return String(text == null ? '' : text)
    .replace(/(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingShortcutMarkers(text) {
  return String(text == null ? '' : text)
    .replace(/^\s*(?:[#>']\s*)+/, '')
    .trim();
}

function getActiveCellId(app, explicitCellId) {
  if (explicitCellId) return String(explicitCellId || '').toUpperCase();
  return String((app && app.activeCellId) || '').toUpperCase();
}

function getCellChannelBinding(app, cellId) {
  if (!app || typeof app.getCellChannelBinding !== 'function') return null;
  return app.getCellChannelBinding(String(cellId || '').toUpperCase()) || null;
}

function getBaseRawValue(app, cellId) {
  var normalizedCellId = getActiveCellId(app, cellId);
  if (!normalizedCellId) return '';
  if (app && typeof app.getEditingSessionDraft === 'function') {
    var draft = app.getEditingSessionDraft(normalizedCellId);
    if (draft != null) return String(draft);
  }
  if (app && typeof app.getRawCellValue === 'function') {
    return String(app.getRawCellValue(normalizedCellId) || '');
  }
  return '';
}

function getCellMeta(app, cellId) {
  if (!app || typeof app.getCellMeta !== 'function') return null;
  return app.getCellMeta(String(cellId || '').toUpperCase());
}

function getShortcutMode(app, cellId, rawValue) {
  return getAIResultMode(rawValue, getCellMeta(app, cellId));
}

function getVisiblePromptFromRaw(app, rawValue, cellId) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (!raw) return '';
  var mode = getShortcutMode(app, cellId, raw);
  if (mode === 'value') {
    return stripChannelMentions(stripLeadingShortcutMarkers(raw));
  }
  if (
    mode === 'list' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseListShortcutSpec === 'function'
  ) {
    var listSpec = app.formulaEngine.parseListShortcutSpec(raw);
    return stripChannelMentions(
      listSpec && listSpec.prompt ? listSpec.prompt : raw,
    );
  }
  if (mode === 'list') {
    return stripChannelMentions(raw);
  }
  if (mode === 'table') {
    if (
      app &&
      app.formulaEngine &&
      typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function'
    ) {
      var feedSpec = app.formulaEngine.parseChannelFeedPromptSpec(raw);
      if (feedSpec && feedSpec.prompt) return stripChannelMentions(feedSpec.prompt);
    }
    if (
      app &&
      app.formulaEngine &&
      typeof app.formulaEngine.parseTablePromptSpec === 'function'
    ) {
      var tableSpec = app.formulaEngine.parseTablePromptSpec(raw);
      if (tableSpec && tableSpec.prompt) {
        return stripChannelMentions(tableSpec.prompt);
      }
    }
    return stripChannelMentions(raw);
  }
  return raw;
}

function buildListRaw(app, prompt, baseRaw) {
  var cleanPrompt = stripLeadingShortcutMarkers(prompt);
  var spec =
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseListShortcutSpec === 'function'
      ? app.formulaEngine.parseListShortcutSpec(baseRaw)
      : null;
  if (!spec) return cleanPrompt ? '> ' + cleanPrompt : '> ';
  var prefix = '';
  if (spec.includeAttachments) {
    prefix = '+' + (spec.days && spec.days > 1 ? String(spec.days) : '') + ' ';
  }
  return '> ' + prefix + cleanPrompt;
}

function buildValueRaw(prompt) {
  var cleanPrompt = stripLeadingShortcutMarkers(prompt);
  return cleanPrompt ? "' " + cleanPrompt : "'";
}

function buildTableRaw(app, prompt, baseRaw, binding) {
  var cleanPrompt = stripChannelMentions(stripLeadingShortcutMarkers(prompt));
  var normalizedLabel =
    binding && binding.mode !== 'send' && binding.label
      ? normalizeChannelLabel(binding.label)
      : '';
  var feedSpec =
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function'
      ? app.formulaEngine.parseChannelFeedPromptSpec(baseRaw)
      : null;
  if (feedSpec) {
    var feedPrefix =
      (feedSpec.includeAttachments ? '+' : '') +
      (feedSpec.days && feedSpec.days > 1 ? String(feedSpec.days) : '');
    var feedPrompt = (normalizedLabel ? '/' + normalizedLabel + ' ' : '') + cleanPrompt;
    return '# ' + (feedPrefix ? feedPrefix + ' ' : '') + feedPrompt.trim();
  }
  var tableSpec =
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseTablePromptSpec === 'function'
      ? app.formulaEngine.parseTablePromptSpec(baseRaw)
      : null;
  var payload =
    (normalizedLabel ? '/' + normalizedLabel + ' ' : '') + String(cleanPrompt || '');
  if (tableSpec && tableSpec.cols && tableSpec.rows) {
    payload = payload.trim() + ';' + tableSpec.cols + ';' + tableSpec.rows;
  }
  return '# ' + payload.trim();
}

export function getFormulaBarRawValue(app, cellId) {
  return getBaseRawValue(app, cellId);
}

export function getFormulaBarDisplayValue(app, rawValue, cellId) {
  var raw = rawValue == null ? getBaseRawValue(app, cellId) : String(rawValue);
  return getVisiblePromptFromRaw(app, raw, cellId);
}

export function buildFormulaBarRawValue(app, displayValue, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var cellId = getActiveCellId(app, opts.cellId);
  var baseRaw =
    opts.baseRawValue != null ? String(opts.baseRawValue) : getBaseRawValue(app, cellId);
  var shortcutMode = getShortcutMode(app, cellId, baseRaw);
  if (!shortcutMode) return String(displayValue == null ? '' : displayValue);
  if (shortcutMode === 'value') {
    return buildValueRaw(displayValue);
  }
  if (shortcutMode === 'list') {
    return buildListRaw(app, displayValue, baseRaw);
  }
  if (shortcutMode === 'table') {
    return buildTableRaw(
      app,
      displayValue,
      baseRaw,
      getCellChannelBinding(app, cellId),
    );
  }
  return stripChannelMentions(stripLeadingShortcutMarkers(displayValue));
}
