import { AI_MODE } from './constants.js';
import {
  getFormulaBarDisplayValue,
  getFormulaBarRawValue,
} from './formula-bar-display-runtime.js';
import {
  getToolbarPickerOpenState,
  setToolbarPickerOpenState,
} from './toolbar-popover-runtime.js';
import { runCommandRecompute } from './command-recompute-facade.js';
import { getActiveSourceCellId } from './selection-source-runtime.js';

function normalizeAIResultMode(mode) {
  var normalized = String(mode || 'none').trim().toLowerCase();
  if (
    normalized === 'table' ||
    normalized === 'list' ||
    normalized === 'value' ||
    normalized === 'none'
  ) {
    return normalized;
  }
  return 'none';
}

function getCurrentSourceRaw(app) {
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!activeCellId) return '';
  return getFormulaBarRawValue(app, activeCellId);
}

function extractAIResultPrompt(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return '';
  if (raw.charAt(0) === "'") return raw.substring(1).trim();
  if (
    raw.charAt(0) === '>' &&
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.parseListShortcutSpec === 'function'
  ) {
    var listSpec = app.formulaEngine.parseListShortcutSpec(raw);
    if (listSpec && listSpec.prompt) return String(listSpec.prompt || '').trim();
  }
  if (raw.charAt(0) === '#') {
    if (
      app &&
      app.formulaEngine &&
      typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function'
    ) {
      var channelSpec = app.formulaEngine.parseChannelFeedPromptSpec(raw);
      if (channelSpec && channelSpec.prompt) {
        return String(channelSpec.prompt || '').trim();
      }
    }
    if (
      app &&
      app.formulaEngine &&
      typeof app.formulaEngine.parseTablePromptSpec === 'function'
    ) {
      var tableSpec = app.formulaEngine.parseTablePromptSpec(raw);
      if (tableSpec && tableSpec.prompt) {
        return String(tableSpec.prompt || '').trim();
      }
    }
    return raw.substring(1).trim();
  }
  if (raw.charAt(0) === '=') return '';
  return raw;
}

function buildAIResultRaw(mode, prompt) {
  var normalizedMode = normalizeAIResultMode(mode);
  var content = String(prompt == null ? '' : prompt).trim();
  if (normalizedMode === 'none') return content;
  var prefix = normalizedMode === 'table' ? '# ' : normalizedMode === 'list' ? '> ' : "' ";
  return content ? prefix + content : prefix;
}

function updateAIResultModeMeta(app, cellId, mode) {
  if (!app || typeof app.getCellMeta !== 'function' || typeof app.setCellMeta !== 'function') {
    return;
  }
  var normalizedCellId = String(cellId || '').toUpperCase();
  if (!normalizedCellId) return;
  var currentMeta = app.getCellMeta(normalizedCellId);
  var nextMeta =
    currentMeta && typeof currentMeta === 'object'
      ? JSON.parse(JSON.stringify(currentMeta))
      : {};
  if (!nextMeta.ai || typeof nextMeta.ai !== 'object') {
    nextMeta.ai = {};
  }
  nextMeta.ai.resultMode = normalizeAIResultMode(mode);
  app.setCellMeta(normalizedCellId, nextMeta);
}

function closeDisplayModePicker(app) {
  if (!app || !app.displayModePopover || !app.displayModeButton) return;
  setToolbarPickerOpenState(app, 'displayMode', false);
  if (!app.useReactShellControls) {
    app.displayModePopover.hidden = true;
    app.displayModeButton.setAttribute('aria-expanded', 'false');
  }
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

function openDisplayModePicker(app) {
  if (!app || !app.displayModePopover || !app.displayModeButton) return;
  setToolbarPickerOpenState(app, 'displayMode', true);
  if (!app.useReactShellControls) {
    app.displayModePopover.hidden = false;
    app.displayModeButton.setAttribute('aria-expanded', 'true');
  }
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

function closeAIModePicker(app) {
  if (!app || !app.aiModePopover || !app.aiModeButton) return;
  setToolbarPickerOpenState(app, 'aiMode', false);
  if (!app.useReactShellControls) {
    app.aiModePopover.hidden = true;
    app.aiModeButton.setAttribute('aria-expanded', 'false');
  }
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

function openAIModePicker(app) {
  if (!app || !app.aiModePopover || !app.aiModeButton) return;
  setToolbarPickerOpenState(app, 'aiMode', true);
  if (!app.useReactShellControls) {
    app.aiModePopover.hidden = false;
    app.aiModeButton.setAttribute('aria-expanded', 'true');
  }
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

export function syncAIModeControl(app) {
  if (!app || !app.aiModeButton) return;
  var mode = String(app.aiService.getMode() || AI_MODE.manual);
  app.aiModeButton.setAttribute('data-ai-mode-current', mode);
  if (!app.useReactShellControls && app.aiModeOptions && app.aiModeOptions.length) {
    app.aiModeOptions.forEach(function (option) {
      var optionValue = String(option.getAttribute('data-ai-mode') || 'manual');
      option.classList.toggle('is-active', optionValue === mode);
    });
  }
}

export function syncDisplayModeControlCompat(app) {
  if (!app || !app.displayModeButton) return;
  var mode = app.displayMode === 'formulas' ? 'formulas' : 'values';
  app.displayModeButton.setAttribute('data-display-mode-current', mode);
  if (!app.useReactShellControls && app.displayModeOptions && app.displayModeOptions.length) {
    app.displayModeOptions.forEach(function (option) {
      var optionValue = String(
        option.getAttribute('data-display-mode') || 'values',
      );
      option.classList.toggle('is-active', optionValue === mode);
    });
  }
}

export function toggleDisplayModePicker(app) {
  if (!app || !app.displayModePopover) return;
  if (getToolbarPickerOpenState(app, 'displayMode', app.displayModePopover)) {
    closeDisplayModePicker(app);
  } else {
    openDisplayModePicker(app);
  }
}

export function toggleAIModePicker(app) {
  if (!app || !app.aiModePopover) return;
  if (getToolbarPickerOpenState(app, 'aiMode', app.aiModePopover)) {
    closeAIModePicker(app);
  } else {
    openAIModePicker(app);
  }
}

export function applyAIMode(app, mode) {
  if (!app || !app.aiService) return;
  var nextMode = String(mode || AI_MODE.manual);
  app.captureHistorySnapshot('ai-mode');
  app.aiService.setMode(nextMode);
  syncAIModeControl(app);
  app.syncAIModeUI();
  runCommandRecompute(app);
  closeAIModePicker(app);
}

export function applyDisplayMode(app, mode) {
  if (!app) return;
  app.setDisplayMode(String(mode || 'values'));
  syncDisplayModeControlCompat(app);
  closeDisplayModePicker(app);
  if (typeof app.publishUiState === 'function') app.publishUiState();
}

export function applyAIResultMode(app, mode) {
  if (!app || typeof app.commitRawCellEdit !== 'function') return;
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!activeCellId) return;
  var currentRaw = getCurrentSourceRaw(app);
  if (String(currentRaw || '').trim().charAt(0) === '=') return;
  var nextRaw = buildAIResultRaw(
    mode,
    extractAIResultPrompt(app, currentRaw),
  );
  updateAIResultModeMeta(app, activeCellId, mode);
  if (nextRaw === currentRaw) {
    if (typeof app.publishUiState === 'function') app.publishUiState();
    return;
  }
  var activeInput = typeof app.getActiveCellInput === 'function' ? app.getActiveCellInput() : null;
  if (
    activeInput &&
    String(activeInput.id || '').toUpperCase() === activeCellId &&
    typeof app.isEditingCell === 'function' &&
    app.isEditingCell(activeInput) &&
    typeof app.syncCellDraft === 'function'
  ) {
    app.syncCellDraft(activeInput, nextRaw, {
      origin: 'toolbar-ai-result-mode',
    });
    if (
      app.editorOverlayInput &&
      typeof app.editorOverlayInput.value !== 'undefined'
    ) {
      app.editorOverlayInput.value = getFormulaBarDisplayValue(
        app,
        nextRaw,
        activeCellId,
      );
    }
  }
  var trace =
    typeof app.beginCellUpdateTrace === 'function'
      ? app.beginCellUpdateTrace(activeCellId, nextRaw)
      : null;
  app.commitRawCellEdit(activeCellId, nextRaw, trace, {
    origin: 'toolbar-ai-result-mode',
  });
  if (typeof app.publishUiState === 'function') app.publishUiState();
}

export function setupAIModeControls(app) {
  if (!app.aiModeButton) return;
  app.aiService.setMode(app.storage.getAIMode());
  syncAIModeControl(app);
  app.syncAIModeUI();
  if (app.useReactShellControls) return;
  app.aiModeButton.addEventListener('click', function (event) {
    event.preventDefault();
    toggleAIModePicker(app);
  });
  if (app.aiModePopover) {
    app.aiModePopover.addEventListener('click', function (event) {
      var option =
        event.target && event.target.closest
          ? event.target.closest('.ai-mode-option')
          : null;
      if (!option) return;
      event.preventDefault();
      var mode = String(option.getAttribute('data-ai-mode') || AI_MODE.manual);
      applyAIMode(app, mode);
    });
    document.addEventListener('click', function (event) {
      if (app.aiModePopover.hidden) return;
      var target = event.target;
      if (app.aiModeButton === target) return;
      if (app.aiModeButton.contains && app.aiModeButton.contains(target)) {
        return;
      }
      if (app.aiModePopover.contains && app.aiModePopover.contains(target)) {
        return;
      }
      closeAIModePicker(app);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeAIModePicker(app);
    });
  }
}

export function setupDisplayModeControls(app) {
  if (!app.displayModeButton) return;
  syncDisplayModeControlCompat(app);
  if (app.useReactShellControls) return;
  app.displayModeButton.addEventListener('click', function (event) {
    event.preventDefault();
    toggleDisplayModePicker(app);
  });
  if (app.displayModePopover) {
    app.displayModePopover.addEventListener('click', function (event) {
      var option =
        event.target && event.target.closest
          ? event.target.closest('.display-mode-option')
          : null;
      if (!option) return;
      event.preventDefault();
      applyDisplayMode(
        app,
        String(option.getAttribute('data-display-mode') || 'values'),
      );
    });
    document.addEventListener('click', function (event) {
      if (app.displayModePopover.hidden) return;
      var target = event.target;
      if (app.displayModeButton === target) return;
      if (
        app.displayModeButton.contains &&
        app.displayModeButton.contains(target)
      ) {
        return;
      }
      if (
        app.displayModePopover.contains &&
        app.displayModePopover.contains(target)
      ) {
        return;
      }
      closeDisplayModePicker(app);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeDisplayModePicker(app);
    });
  }
}
