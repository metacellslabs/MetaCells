import {
  GRID_ROWS,
  GRID_COLS,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
} from './constants.js';
import { StorageService } from './storage-service.js';
import { AIService } from './ai-service.js';
import { FormulaEngine } from './formula-engine.js';
import { GridManager } from './grid-manager.js';
import { requestRecompute } from './command-recompute-facade.js';
import { recomputeFromRawEdit } from './recompute-from-edit-facade.js';
import {
  buildSelectDisplayValue,
  normalizeSelectOptionItems,
  parseSelectDisplayValue,
} from '../../../engine/formulas/select-runtime.js';
import { ensureEditingSession } from './editing-session-runtime.js';
import { ensureRuntimeCache } from './runtime-cache-facade.js';
import { ensureSelectionModel } from './selection-model.js';
import { CELL_STATUSES, getCellStatusName } from '../../../lib/cell-state.js';
import { installAttachmentArtifactTextResolver } from './attachment-artifact-hydration-runtime.js';

function installSelectFormulaChangeHandler(app) {
  if (typeof window === 'undefined' || !window) return;
  function closeSelectFormulaMenu() {
    var existing = document.querySelector('.cell-select-menu');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    document.removeEventListener('pointerdown', handleSelectFormulaDocumentPointerDown, true);
    document.removeEventListener('keydown', handleSelectFormulaDocumentKeydown, true);
  }

  function handleSelectFormulaDocumentPointerDown(event) {
    var target = event && event.target ? event.target : null;
    var menu = document.querySelector('.cell-select-menu');
    if (menu && target && menu.contains(target)) return;
    if (
      target &&
      target.closest &&
      target.closest('.cell-select-trigger')
    ) {
      return;
    }
    closeSelectFormulaMenu();
  }

  function handleSelectFormulaDocumentKeydown(event) {
    if (event && event.key === 'Escape') closeSelectFormulaMenu();
  }

  function appendSelectFormulaOptionContent(item, option) {
    var thumbnailUrl = String(option && option.thumbnailUrl || '').trim();
    if (thumbnailUrl) {
      var thumbnail = document.createElement('span');
      thumbnail.className = 'cell-select-menu__thumbnail';
      thumbnail.setAttribute('aria-hidden', 'true');
      var image = document.createElement('img');
      image.src = thumbnailUrl;
      image.alt = '';
      image.loading = 'lazy';
      thumbnail.appendChild(image);
      item.appendChild(thumbnail);
    }
    var label = document.createElement('span');
    label.className = 'cell-select-menu__label';
    label.textContent = String(option && option.label || '');
    item.appendChild(label);
  }

  window.__metacellsSelectFormulaChange = function (sheetId, cellId, value, options) {
    var targetSheetId = String(sheetId || '');
    var normalizedCellId = String(cellId || '').toUpperCase();
    if (!targetSheetId || !normalizedCellId || !app || !app.storage) return;
    var currentDisplay = app.storage.getCellDisplayValue(
      targetSheetId,
      normalizedCellId,
    );
    var selectDisplay = parseSelectDisplayValue(currentDisplay);
    var optionItems = selectDisplay
      ? selectDisplay.optionItems
      : normalizeSelectOptionItems(options);
    if (!optionItems.length) return;
    var selected = String(value == null ? '' : value);
    var selectedItem =
      optionItems.find(function (option) {
        return option.value === selected;
      }) ||
      optionItems.find(function (option) {
        return option.label === selected;
      }) ||
      optionItems[0];
    selected = selectedItem ? selectedItem.value : '';
    app.storage.setCellRuntimeState(targetSheetId, normalizedCellId, {
      value: selected,
      displayValue: buildSelectDisplayValue(optionItems, selected),
      state: getCellStatusName(CELL_STATUSES.RESOLVED),
      error: '',
    });
    if (typeof app.renderCurrentSheetFromStorage === 'function') {
      app.renderCurrentSheetFromStorage();
    }
    recomputeFromRawEdit(app, {
      sheetId: targetSheetId,
      cellId: normalizedCellId,
      rawValue: '',
      renderOnDefer: true,
    });
  };

  window.__metacellsSelectFormulaOpen = function (button) {
    if (!button || !button.dataset || typeof document === 'undefined') return;
    var sheetId = String(button.dataset.sheetId || '');
    var cellId = String(button.dataset.cellId || '').toUpperCase();
    var selected = String(button.dataset.selected || '');
    var options = [];
    try {
      options = normalizeSelectOptionItems(JSON.parse(decodeURIComponent(String(button.dataset.options || '%5B%5D'))));
    } catch (_error) {
      options = [];
    }
    if (!sheetId || !cellId || !options.length) return;
    closeSelectFormulaMenu();
    var rect = button.getBoundingClientRect();
    var menu = document.createElement('div');
    menu.className = 'cell-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.style.left = Math.round(rect.left) + 'px';
    menu.style.top = Math.round(rect.bottom + 2) + 'px';
    menu.style.minWidth = Math.max(120, Math.round(rect.width)) + 'px';
    for (var i = 0; i < options.length; i += 1) {
      var option = options[i];
      var optionValue = option.value;
      var item = document.createElement('button');
      item.type = 'button';
      item.className =
        'cell-select-menu__option' +
        (optionValue === selected ? ' is-selected' : '');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', optionValue === selected ? 'true' : 'false');
      appendSelectFormulaOptionContent(item, option);
      item.dataset.value = optionValue;
      item.addEventListener('click', function (event) {
        var value = String(event.currentTarget.dataset.value || '');
        window.__metacellsSelectFormulaChange(sheetId, cellId, value, options);
        closeSelectFormulaMenu();
      });
      menu.appendChild(item);
    }
    document.body.appendChild(menu);
    document.addEventListener('pointerdown', handleSelectFormulaDocumentPointerDown, true);
    document.addEventListener('keydown', handleSelectFormulaDocumentKeydown, true);
  };
}

export function initializeSpreadsheetAppState(app, opts) {
  app.useReactShellControls = true;
  app.storage = new StorageService(opts.storage);
  app.tabs = app.storage.readTabs();
  app.ensureReportTabExists();
  app.activeSheetId = app.initializeActiveSheetId();
  app.activeInput = null;
  app.activeCellId = '';
  app.selectionModel = ensureSelectionModel(app);
  app.fillDrag = null;
  app.copiedRangeCellIds = [];
  app.selectionDrag = null;
  app.selectionDragJustFinished = false;
  app.sortStateBySheet = {};
  app.isResorting = false;
  app.dragTabId = null;
  app.editStartRawByCell = {};

  app.gridRows = GRID_ROWS;
  app.gridCols = GRID_COLS;
  app.grid = new GridManager(
    app.table,
    app.gridRows,
    app.gridCols,
    DEFAULT_COL_WIDTH,
    DEFAULT_ROW_HEIGHT,
  );
  installSelectFormulaChangeHandler(app);
  app.cellContentStore = opts.cellContentStore || null;
  app.grid.cellContentStore = app.cellContentStore || null;
  app.grid.resolveInputByCoords = function (rowIndex, colIndex) {
    if (typeof app.getCellInputByCoords === 'function') {
      return app.getCellInputByCoords(rowIndex, colIndex);
    }
    return null;
  };
  app.grid.resolveGridBounds = function () {
    if (typeof app.getGridBounds === 'function') {
      return app.getGridBounds();
    }
    return null;
  };
  app.refreshGridReferences();
  app.selectionAnchorId = null;
  app.selectionRange = null;
  app.editingSession = ensureEditingSession(app);
  app.extendSelectionNav = false;
  app.lastSelectAllShortcutTs = 0;
  app.formulaRefCursorId = null;
  app.formulaMentionPreview = null;

  app.aiService = new AIService(app.storage, function () {
    if (typeof app.recomputeVisibleSheetFromCache === 'function') {
      return app.recomputeVisibleSheetFromCache();
    }
    return requestRecompute(app, {
      reason: 'ai-invalidate',
      preferServerRefresh: true,
      computeOptions: {
        bypassPendingEdit: true,
        forceRefreshAI: false,
        skipExpectedRevision: true,
      },
    });
  }, {
    sheetDocumentId: app.sheetDocumentId,
    getActiveSheetId: function () {
      return app.activeSheetId;
    },
    getEditLockOwnerId: function () {
      return app.editLockOwnerId;
    },
    acceptedOnlyTransport: true,
  });
  app.formulaEngine = new FormulaEngine(
    app.storage,
    app.aiService,
    function () {
      return app.tabs;
    },
    app.cellIds,
  );
  installAttachmentArtifactTextResolver(app);
  app.uncomputedMonitorMs = 2000;
  app.uncomputedMonitorId = null;
  app.uncomputedMonitorLastSignature = '';
  app.uncomputedMonitorRepeatCount = 0;
  app.uncomputedMonitorRepeatBackoffMs = 10000;
  app.uncomputedMonitorRepeatMaxBackoffMs = 60000;
  app.startupRecomputeDelayMs = 800;
  app.startupRecomputeConnectedDelayMs = 2000;
  app.startupRecomputeTimerId = null;
  app.backgroundComputeEnabled = false;
  app.fullscreenOverlay = null;
  app.fullscreenOverlayContent = null;
  app.hydratedCellTextByKey = Object.create(null);
  app.pendingHydratedCellTextByKey = Object.create(null);
  app.reportMode = 'edit';
  app.calcProgressHideTimer = null;
  app.lastReportLiveHtml = '';
  app.addTabMenu = null;
  app.contextMenu = null;
  app.contextMenuState = null;
  app.headerSelectionDrag = null;
  app.mentionAutocomplete = null;
  app.mentionAutocompleteState = null;
  app.formulaAutocompleteState = null;
  app.formulaAutocompleteUiState = null;
  app.editorOverlayForceOpenCellId = '';
  app.editorOverlaySavePendingCellId = '';
  ensureRuntimeCache(app);
  app.crossTabMentionContext = null;
  app.suppressBlurCommitOnce = false;
  app.suppressFormulaBarBlurCommitOnce = false;
  app.isManualAIUpdating = false;
  app.currentServerEditLockKey = '';
  app.displayMode =
    app.displayModeButton &&
    String(
      app.displayModeButton.getAttribute('data-display-mode-current') || '',
    )
      .trim()
      .toLowerCase() === 'formulas'
      ? 'formulas'
      : 'values';
  app.editLockOwnerId =
    'lock-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  app.editLockSequence = 0;
  app.pendingAttachmentContext = null;
  app.serverPushEventsEnabled = false;
  app.serverPushConnectionState = 'disconnected';
  app.serverWorkbookRevision = String(opts.initialWorkbookRevision || '');
  app.bulkRecomputeActive = false;
  app.floatingAttachmentPreview = null;
  app.floatingAttachmentPreviewUiState = null;
  app.attachmentContentUiState = null;
  app.attachmentContentBody = '';
  app.attachmentContentBodyVersion = 0;
  app.attachmentPreviewTimer = null;
  app.attachmentPreviewHideTimer = null;
  app.attachmentPreviewAnchor = null;
  app.handleAttachmentPreviewMouseOver = null;
  app.handleAttachmentPreviewMouseOut = null;
  app.handleAttachmentPreviewScroll = null;
  app.handleAttachmentContentOverlayKeydown = null;
  app.cellRecordingState = null;
  app.cellRecordingTimer = null;
  app.cellRecordingPreviewOverlay = null;
  app.cellRecordingPreviewVideo = null;
  app.undoStack = [];
  app.redoStack = [];
  app.maxHistoryEntries = 100;
  app.historyGroupKey = '';
  app.historyGroupAt = 0;
  app.historyGroupWindowMs = 1200;
  app.isApplyingHistory = false;
  app.regionRecordingState = null;
  app.regionRecordingGifUrl = '';
  app.regionRecordingFilename = '';
  app.regionRecordingDownloadReady = false;
  app.regionRecordingResultSelectionKey = '';
  app.regionRecordingLastSelectionKey = '';
  app.regionRecordingStatus = '';
  app.regionRecordingTimerId = null;
  app.spokenCellSignatureByKey = Object.create(null);
  app.cellRunStatusPopover = null;
  app.cellRunStatusPopoverInstalled = false;
  app.handleCellRunStatusClick = null;
  app.handleCellRunStatusKeydown = null;
}
