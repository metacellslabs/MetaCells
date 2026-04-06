import { getFormulaBarRawValue } from './formula-bar-display-runtime.js';
import { getActiveSourceCellId } from './selection-source-runtime.js';

function normalizeChannelLabel(label) {
  return String(label == null ? '' : label)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeChannelId(id) {
  return String(id == null ? '' : id).trim();
}

function findAvailableChannel(app, channelId, channelLabel) {
  var channels = Array.isArray(app && app.availableChannels) ? app.availableChannels : [];
  var normalizedId = normalizeChannelId(channelId);
  var normalizedLabel = normalizeChannelLabel(channelLabel);
  for (var i = 0; i < channels.length; i++) {
    var channel = channels[i];
    if (!channel || typeof channel !== 'object') continue;
    if (normalizedId && String(channel.id || '') === normalizedId) return channel;
  }
  for (var j = 0; j < channels.length; j++) {
    var fallback = channels[j];
    if (!fallback || typeof fallback !== 'object') continue;
    if (normalizedLabel && normalizeChannelLabel(fallback.label) === normalizedLabel) {
      return fallback;
    }
  }
  return null;
}

function getStoredChannelBinding(app, cellId) {
  if (!app || typeof app.getCellChannelBinding !== 'function') return null;
  return app.getCellChannelBinding(cellId) || null;
}

function stripChannelMentions(text) {
  return String(text == null ? '' : text)
    .replace(/(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(text) {
  return String(text == null ? '' : text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getChannelBindingMode(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return 'table';
  if (/^\/([A-Za-z][A-Za-z0-9_-]*)\s*$/.test(raw)) return 'log';
  if (
    raw.charAt(0) === '#' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function' &&
    app.formulaEngine.parseChannelFeedPromptSpec(raw)
  ) {
    return 'table';
  }
  if (
    raw.charAt(0) === '>' &&
    /(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/.test(raw)
  ) {
    return 'list';
  }
  if (
    raw.charAt(0) === "'" &&
    /(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/.test(raw)
  ) {
    return 'note';
  }
  return 'table';
}

function getBoundChannelLabel(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  var bareMatch = /^\s*\/([A-Za-z][A-Za-z0-9_-]*)\s*$/.exec(raw);
  if (bareMatch && bareMatch[1]) return normalizeChannelLabel(bareMatch[1]);
  var mentionMatch = /(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/.exec(raw);
  if (mentionMatch && mentionMatch[2]) {
    return normalizeChannelLabel(mentionMatch[2]);
  }
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.parseChannelFeedPromptSpec !== 'function'
  ) {
    return '';
  }
  var spec = app.formulaEngine.parseChannelFeedPromptSpec(raw);
  if (!spec || !Array.isArray(spec.labels) || !spec.labels.length) return '';
  return normalizeChannelLabel(spec.labels[0]);
}

function getChannelBindingPrompt(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return '';

  if (
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function'
  ) {
    var feedSpec = app.formulaEngine.parseChannelFeedPromptSpec(raw);
    if (feedSpec && feedSpec.prompt) return stripChannelMentions(feedSpec.prompt);
  }

  if (
    raw.charAt(0) === '#' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseTablePromptSpec === 'function'
  ) {
    var tableSpec = app.formulaEngine.parseTablePromptSpec(raw);
    if (tableSpec && tableSpec.prompt) {
      return stripChannelMentions(tableSpec.prompt);
    }
  }

  if (raw.charAt(0) === "'") return stripChannelMentions(raw.substring(1));

  if (
    raw.charAt(0) === '>' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseListShortcutSpec === 'function'
  ) {
    var listSpec = app.formulaEngine.parseListShortcutSpec(raw);
    if (listSpec && listSpec.prompt) return stripChannelMentions(listSpec.prompt);
  }

  if (raw.charAt(0) !== '=') return stripChannelMentions(raw);
  return '';
}

function buildDefaultChannelBindingPrompt(mode) {
  if (mode === 'note') {
    return 'summarize the latest incoming event in one short paragraph';
  }
  if (mode === 'list') {
    return 'summarize each incoming event in one short line';
  }
  return 'extract key fields from each incoming event';
}

function stripSpecificChannelMention(text, channelLabel) {
  var normalized = normalizeChannelLabel(channelLabel);
  if (!normalized) return String(text == null ? '' : text).trim();
  return String(text == null ? '' : text)
    .replace(
      new RegExp('(^|[^A-Za-z0-9_:/])/' + escapeRegex(normalized) + '\\b', 'g'),
      '$1',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function buildChannelBindingRaw(app, rawValue, channelId, channelLabel, mode) {
  var normalizedLabel = normalizeChannelLabel(channelLabel);
  if (!normalizedLabel) {
    var matchedChannel = findAvailableChannel(app, channelId, channelLabel);
    normalizedLabel = normalizeChannelLabel(matchedChannel && matchedChannel.label);
  }
  var normalizedMode = String(mode || 'table').trim().toLowerCase() || 'table';
  if (!normalizedLabel) return String(rawValue == null ? '' : rawValue);
  if (normalizedMode === 'log') return '/' + normalizedLabel;
  var prompt = stripSpecificChannelMention(
    getChannelBindingPrompt(app, rawValue),
    normalizedLabel,
  );
  if (!prompt) prompt = buildDefaultChannelBindingPrompt(normalizedMode);
  if (normalizedMode === 'note') return "' /" + normalizedLabel + ' ' + prompt;
  if (normalizedMode === 'list') return '> /' + normalizedLabel + ' ' + prompt;
  return '# /' + normalizedLabel + ' ' + prompt;
}

function buildClearedChannelBindingRaw(app, rawValue, channelLabel, bindingMode) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (!raw.trim()) return raw;
  if (raw.trim().charAt(0) === '=') {
    return stripSpecificChannelMention(raw, channelLabel);
  }

  var channelMode = getChannelBindingMode(app, raw);
  if (channelMode === 'log') return '';

  var prompt = stripSpecificChannelMention(
    getChannelBindingPrompt(app, raw),
    channelLabel,
  );
  if (!prompt) return '';

  if (channelMode === 'note') return "' " + prompt;

  if (
    channelMode === 'list' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseListShortcutSpec === 'function'
  ) {
    var listSpec = app.formulaEngine.parseListShortcutSpec(raw);
    var listPrefix = '';
    if (listSpec && listSpec.includeAttachments) {
      listPrefix = '+' + (listSpec.days && listSpec.days > 1 ? String(listSpec.days) : '');
    }
    return '> ' + (listPrefix ? listPrefix + ' ' : '') + prompt;
  }

  if (
    channelMode === 'table' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function'
  ) {
    var feedSpec = app.formulaEngine.parseChannelFeedPromptSpec(raw);
    if (feedSpec) {
      var feedPrefix =
        (feedSpec.includeAttachments ? '+' : '') +
        (feedSpec.days && feedSpec.days > 1 ? String(feedSpec.days) : '');
      return '# ' + (feedPrefix ? feedPrefix + ' ' : '') + prompt;
    }
  }

  if (
    channelMode === 'table' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseTablePromptSpec === 'function'
  ) {
    var tableSpec = app.formulaEngine.parseTablePromptSpec(raw);
    if (tableSpec && tableSpec.cols && tableSpec.rows) {
      return '# ' + prompt + ';' + tableSpec.cols + ';' + tableSpec.rows;
    }
  }

  return stripSpecificChannelMention(raw, channelLabel);
}

function focusFormulaInputAtEnd(app) {
  if (!app || !app.formulaInput) return;
  app.formulaInput.focus();
  if (typeof app.formulaInput.setSelectionRange === 'function') {
    var caret = String(app.formulaInput.value || '').length;
    app.formulaInput.setSelectionRange(caret, caret);
  }
}

export function syncChannelBindingControl(app) {
  if (!app) return;
  var channels = Array.isArray(app.availableChannels) ? app.availableChannels : [];
  var disabled =
    !!(app.isReportActive && app.isReportActive()) ||
    !app.hasSingleSelectedCell() ||
    !channels.length;
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  var currentRaw = activeCellId ? app.getRawCellValue(activeCellId) : '';
  var storedBinding = activeCellId ? getStoredChannelBinding(app, activeCellId) : null;
  var matchedChannel = findAvailableChannel(
    app,
    storedBinding && storedBinding.id,
    storedBinding && storedBinding.label,
  );
  app.currentChannelBindingUi = {
    id: String((storedBinding && storedBinding.id) || (matchedChannel && matchedChannel.id) || ''),
    label:
      String(
        (matchedChannel && matchedChannel.label) ||
          (storedBinding && storedBinding.label) ||
          '',
      ).trim() ||
      getBoundChannelLabel(app, currentRaw),
    mode:
      String((storedBinding && storedBinding.mode) || '').trim() ||
      'incoming',
    disabled: disabled,
  };
  if (typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

export function applyChannelBindingSelection(app, channelId, selectedMode) {
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!activeCellId) {
    syncChannelBindingControl(app);
    return;
  }
  var nextChannelId = normalizeChannelId(channelId);
  var currentRaw = getFormulaBarRawValue(app, activeCellId);
  var storedBinding = getStoredChannelBinding(app, activeCellId);
  if (!nextChannelId) {
    nextChannelId = normalizeChannelId(storedBinding && storedBinding.id);
  }
  var selectedChannel = findAvailableChannel(
    app,
    nextChannelId,
    storedBinding && storedBinding.label,
  );
  var nextChannelLabel = normalizeChannelLabel(
    selectedChannel && selectedChannel.label
      ? selectedChannel.label
      : storedBinding && storedBinding.label
        ? storedBinding.label
        : getBoundChannelLabel(app, currentRaw),
  );
  if (!nextChannelId && selectedChannel && selectedChannel.id) {
    nextChannelId = normalizeChannelId(selectedChannel.id);
  }
  if (!nextChannelId && !nextChannelLabel) {
    syncChannelBindingControl(app);
    return;
  }
  var nextMode = String(selectedMode || 'incoming').trim().toLowerCase() || 'incoming';
  app.setCellChannelBinding(activeCellId, {
    id: nextChannelId,
    label: nextChannelLabel,
    mode: nextMode,
  });
  if (nextMode === 'send') {
    syncChannelBindingControl(app);
    return;
  }
  var nextRaw = buildChannelBindingRaw(
    app,
    currentRaw,
    nextChannelId,
    nextChannelLabel,
    getChannelBindingMode(app, currentRaw),
  );
  if (currentRaw.charAt(0) === '=' && getBoundChannelLabel(app, currentRaw) !== nextChannelLabel) {
    focusFormulaInputAtEnd(app);
    syncChannelBindingControl(app);
    return;
  }
  if (nextRaw === currentRaw) {
    if (typeof app.syncActiveEditorValue === 'function') {
      app.syncActiveEditorValue(currentRaw, { syncOverlay: false });
    }
    focusFormulaInputAtEnd(app);
    syncChannelBindingControl(app);
    return;
  }
  if (typeof app.commitRawCellEdit === 'function') {
    var trace =
      typeof app.beginCellUpdateTrace === 'function'
        ? app.beginCellUpdateTrace(activeCellId, nextRaw)
        : null;
    app.commitRawCellEdit(activeCellId, nextRaw, trace, {
      origin: 'toolbar-channel-binding',
    });
  }
  if (typeof app.syncActiveEditorValue === 'function') {
    app.syncActiveEditorValue(nextRaw, { syncOverlay: false });
  }
  focusFormulaInputAtEnd(app);
  syncChannelBindingControl(app);
}

export function clearChannelBindingSelection(app) {
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!activeCellId) {
    syncChannelBindingControl(app);
    return;
  }

  var currentRaw = getFormulaBarRawValue(app, activeCellId);
  var storedBinding = getStoredChannelBinding(app, activeCellId);
  var currentLabel =
    String((storedBinding && storedBinding.label) || '').trim() ||
    getBoundChannelLabel(app, currentRaw);
  var currentMode =
    String((storedBinding && storedBinding.mode) || '').trim().toLowerCase() ||
    'incoming';
  var nextRaw = buildClearedChannelBindingRaw(
    app,
    currentRaw,
    currentLabel,
    currentMode,
  );

  app.setCellChannelBinding(activeCellId, null);

  if (nextRaw !== currentRaw && typeof app.commitRawCellEdit === 'function') {
    var trace =
      typeof app.beginCellUpdateTrace === 'function'
        ? app.beginCellUpdateTrace(activeCellId, nextRaw)
        : null;
    app.commitRawCellEdit(activeCellId, nextRaw, trace, {
      origin: 'toolbar-channel-binding-clear',
    });
  }
  if (typeof app.syncActiveEditorValue === 'function') {
    app.syncActiveEditorValue(nextRaw, { syncOverlay: false });
  }
  focusFormulaInputAtEnd(app);
  syncChannelBindingControl(app);
}

export function setupChannelBindingControls(app) {
  if (app.useReactShellControls) {
    syncChannelBindingControl(app);
    return;
  }
  var applyCurrentChannelBindingSelection = function () {
    applyChannelBindingSelection(
      app,
      app.bindChannelSelect ? app.bindChannelSelect.value : '',
      app.bindChannelModeSelect ? app.bindChannelModeSelect.value : 'table',
    );
  };

  if (app.bindChannelSelect) {
    app.bindChannelSelect.addEventListener(
      'change',
      applyCurrentChannelBindingSelection,
    );
  }
  if (app.bindChannelModeSelect) {
    app.bindChannelModeSelect.addEventListener(
      'change',
      applyCurrentChannelBindingSelection,
    );
  }
  syncChannelBindingControl(app);
}
