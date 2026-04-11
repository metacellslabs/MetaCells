import { getFormulaBarRawValue } from './formula-bar-display-runtime.js';
import { getActiveSourceCellId } from './selection-source-runtime.js';
import { getAIResultMode } from '../../../lib/ai-formula.js';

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

function getCellMeta(app, cellId) {
  if (!app || typeof app.getCellMeta !== 'function') return null;
  return app.getCellMeta(String(cellId || '').toUpperCase());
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
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  var aiMode = getAIResultMode(raw, getCellMeta(app, activeCellId));
  if (!raw) return 'table';
  if (/^\/([A-Za-z][A-Za-z0-9_-]*)\s*$/.test(raw)) return 'log';
  if (aiMode === 'value') return 'note';
  if (aiMode === 'list') return 'list';
  if (aiMode === 'table') {
    return 'table';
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
  return '';
}

function getChannelBindingPrompt(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  var aiMode = getAIResultMode(raw, getCellMeta(app, activeCellId));
  if (!raw) return '';

  if (
    aiMode === 'table' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseTablePromptSpec === 'function'
  ) {
    var tableSpec = app.formulaEngine.parseTablePromptSpec(raw);
    if (tableSpec && tableSpec.prompt) {
      return stripChannelMentions(tableSpec.prompt);
    }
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
  return '/' + normalizedLabel + ' ' + prompt;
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

  return prompt;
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
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  var disabled =
    !!(app.isReportActive && app.isReportActive()) ||
    !app.hasSingleSelectedCell() ||
    !channels.length ||
    !!(
      activeCellId &&
      typeof app.isCellLocked === 'function' &&
      app.isCellLocked(activeCellId)
    );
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
  if (
    typeof app.ensureEditableSourceCells === 'function' &&
    !app.ensureEditableSourceCells([activeCellId])
  ) {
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
      meta: {
        ai: {
          resultMode:
            getChannelBindingMode(app, nextRaw) === 'note'
              ? 'value'
              : getChannelBindingMode(app, nextRaw),
        },
      },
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
  if (
    typeof app.ensureEditableSourceCells === 'function' &&
    !app.ensureEditableSourceCells([activeCellId])
  ) {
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
      meta: {
        ai: {
          resultMode: '',
        },
      },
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
