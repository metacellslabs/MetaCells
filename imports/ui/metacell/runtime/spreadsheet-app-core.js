// Description: Application controller that wires UI, storage, grid rendering, tabs, formulas, and AI updates.
import { rpc } from '../../../../lib/rpc-client.js';
import { normalizeAttachmentThumbnails } from '../../../lib/attachment-thumbnails.js';
import {
  CELL_STATUSES,
  getCellStatusName,
  normalizeCellStatusCode,
} from '../../../lib/cell-state.js';
import { buildCellRuntimePatch } from '../../../lib/runtime-results.js';
import { parseCellReferenceParts } from '../../../lib/cell-reference.js';
import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../../../engine/attachment-source.js';
import { collectAppUiStateSnapshot as collectAppUiStateSnapshotRuntime } from './ui-snapshot-runtime.js';
import {
  initializeSpreadsheetAppState as initializeSpreadsheetAppRuntimeRuntime,
} from './app-bootstrap-init-runtime.js';
import {
  setupSpreadsheetAppBootstrap as setupSpreadsheetAppBootstrapRuntime,
} from './app-bootstrap-setup-runtime.js';
import { destroySpreadsheetAppRuntime as destroySpreadsheetAppRuntimeRuntime } from './app-cleanup-runtime.js';
import { cacheSpreadsheetAttachmentDomRefs as cacheSpreadsheetAttachmentDomRefsRuntime } from './app-dom-attachment-runtime.js';
import { cacheSpreadsheetGridDomRefs as cacheSpreadsheetGridDomRefsRuntime } from './app-dom-grid-runtime.js';
import { cacheSpreadsheetToolbarDomRefs as cacheSpreadsheetToolbarDomRefsRuntime } from './app-dom-toolbar-runtime.js';
import { cacheSpreadsheetWorkbookDomRefs as cacheSpreadsheetWorkbookDomRefsRuntime } from './app-dom-workbook-runtime.js';
import { resolveAttachmentFromCellRecord } from './attachment-cell-facade.js';
import {
  getSelectionRangeState,
  hasSelectionRange,
} from './selection-range-facade.js';
import {
  getActiveSourceCellId,
  getSelectedSourceCellIds,
} from './selection-source-runtime.js';
import { requestRecompute } from './command-recompute-facade.js';
import { getAIResultMode, isAIFormula } from '../../../lib/ai-formula.js';
import { getWindowOrigin, writeClipboardText } from './browser-runtime.js';
import { notifyRuntimeError, notifyRuntimeMessage } from './app-notification-runtime.js';
import {
  collectTargetedRetryCellIds,
  runTargetedStuckCellRetry,
} from './retry-stuck-cells-runtime.js';
import {
  buildChannelSendAttachmentsFromPreparedPrompt,
  buildChannelSendBodyFromPreparedPrompt,
  parseChannelSendCommand,
  stripChannelSendFileAndImagePlaceholders,
} from '../../../api/channels/commands.js';
import {
  DEFAULT_ROW_HEIGHT,
  AI_MODE,
} from './constants.js';
import { performCellActionMenuItem } from './cell-actions-runtime.js';
import { ensureReportUI as ensureReportUIRuntime } from './report-shell-runtime.js';
import {
  deleteColumnsAtContext as deleteColumnsAtContextRuntime,
  deleteRowsAtContext as deleteRowsAtContextRuntime,
  getSelectedColumnBounds as getSelectedColumnBoundsRuntime,
  getSelectedRowBounds as getSelectedRowBoundsRuntime,
  insertColumnsAtContext as insertColumnsAtContextRuntime,
  insertRowsAtContext as insertRowsAtContextRuntime,
} from './structure-runtime.js';
import { getAnyCachedHydratedCellText } from './cell-text-payload-runtime.js';

function cacheSpreadsheetAppDomRefsRuntime(app) {
  cacheSpreadsheetGridDomRefsRuntime(app);
  cacheSpreadsheetAttachmentDomRefsRuntime(app);
  cacheSpreadsheetToolbarDomRefsRuntime(app);
  cacheSpreadsheetWorkbookDomRefsRuntime(app);
}

var REPORT_TAB_ID = 'report';

export function serializeAttachmentSource(payload) {
  var normalizedThumbnails = normalizeAttachmentThumbnails(
    payload && payload.thumbnails,
  );
  return buildAttachmentSourceValue({
    name: String((payload && payload.name) || ''),
    type: String((payload && payload.type) || ''),
    content: String((payload && payload.content) || ''),
    contentArtifactId: String((payload && payload.contentArtifactId) || ''),
    binaryArtifactId: String((payload && payload.binaryArtifactId) || ''),
    downloadUrl: String((payload && payload.downloadUrl) || ''),
    previewUrl: String((payload && payload.previewUrl) || ''),
    info: String((payload && payload.info) || ''),
    ...(normalizedThumbnails ? { thumbnails: normalizedThumbnails } : {}),
    statusText: String((payload && payload.statusText) || ''),
    error: String((payload && payload.error) || ''),
    startedAt: String((payload && payload.startedAt) || ''),
    sheetDocumentId: String((payload && payload.sheetDocumentId) || ''),
    sheetId: String((payload && payload.sheetId) || ''),
    cellId: String((payload && payload.cellId) || '').toUpperCase(),
    attachmentRequestId: String((payload && payload.attachmentRequestId) || ''),
    pending: !!(payload && payload.pending),
    converting: !!(payload && payload.converting),
  });
}

function normalizeChannelSendRecipients(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item == null ? '' : item).trim())
      .filter(Boolean);
  }
  var raw = String(value == null ? '' : value).trim();
  if (!raw) return [];
  return raw
    .split(/[,\n;]/)
    .map(function (item) {
      return String(item || '').trim();
    })
    .filter(Boolean);
}

function parseStructuredChannelSendMessage(message) {
  var raw = String(message == null ? '' : message).trim();
  if (!raw || raw.charAt(0) !== '{') return null;
  try {
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

function parseChannelCommandCellInput(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return null;
  var command = parseChannelSendCommand(raw);
  if (!command) return null;
  return {
    spill: false,
    label: String(command.label || '').trim().toLowerCase(),
    message: String(command.message || ''),
  };
}

function getChannelCommandResultText(result, fallbackLabel) {
  var source = result && typeof result === 'object' ? result : {};
  var stdout = String(source.stdout || '').trim();
  if (stdout) return stdout;
  var body = String(source.body || source.text || source.value || '').trim();
  if (body) return body;
  var stderr = String(source.stderr || '').trim();
  if (stderr) return stderr;
  var message = String(source.message || '').trim();
  if (message) return message;
  return `Sent to /${String(fallbackLabel || '').trim()}`;
}

function splitChannelCommandResultLines(text) {
  return String(text == null ? '' : text)
    .split(/\r?\n/)
    .map(function (line) {
      return String(line || '').trim();
    })
    .filter(Boolean);
}

function getCellRecordForBinding(app, sheetId, cellId) {
  if (
    !app ||
    !app.storage ||
    !app.storage.storage ||
    typeof app.storage.storage.getCellRecord !== 'function'
  ) {
    return null;
  }
  return app.storage.storage.getCellRecord(sheetId, cellId) || null;
}

export class SpreadsheetApp {
  constructor(options) {
    var opts = options || {};
    if (!opts.storage) {
      throw new Error('SpreadsheetApp requires a storage adapter');
    }
    this.sheetDocumentId = String(opts.sheetDocumentId || '');
    this.initialSheetId = String(opts.initialSheetId || '');
    this.onUiStateChange =
      typeof opts.onUiStateChange === 'function' ? opts.onUiStateChange : null;
    this._uiPublishFrameId = 0;
    this._uiPublishPending = false;
    this._uiPublishLastSnapshot = null;
    this.onActiveSheetChange =
      typeof opts.onActiveSheetChange === 'function'
        ? opts.onActiveSheetChange
        : null;
    this.availableChannels = Array.isArray(opts.availableChannels)
      ? opts.availableChannels
          .map(function (channel) {
            return channel && typeof channel === 'object'
              ? {
                  id: String(channel.id || ''),
                  label: String(channel.label || '').trim(),
                }
              : null;
          })
          .filter(Boolean)
      : [];
    this.availableAIProviders = Array.isArray(opts.availableAIProviders)
      ? opts.availableAIProviders.map(function (provider) {
          return provider && typeof provider === 'object' ? { ...provider } : null;
        }).filter(Boolean)
      : [];
    this.activeAIProviderId = String(opts.activeAIProviderId || '');
    this.defaultAIProviders =
      opts.defaultAIProviders && typeof opts.defaultAIProviders === 'object'
        ? JSON.parse(JSON.stringify(opts.defaultAIProviders))
        : {};
    if (!this.sheetDocumentId) {
      throw new Error('SpreadsheetApp requires sheetDocumentId');
    }
    cacheSpreadsheetAppDomRefsRuntime(this);
    this.ensureReportUI();
    initializeSpreadsheetAppRuntimeRuntime(this, opts);
    setupSpreadsheetAppBootstrapRuntime(this);
  }

  captureRenderedRowHeights() {
    if (!this.table || !this.table.rows || !this.table.rows.length) return [];
    var heights = [];
    for (var rowIndex = 0; rowIndex < this.table.rows.length; rowIndex++) {
      var row = this.table.rows[rowIndex];
      heights[rowIndex] = row ? Math.max(0, Math.round(row.offsetHeight || 0)) : 0;
    }
    return heights;
  }

  applyRenderedRowHeights(heights) {
    if (
      !Array.isArray(heights) ||
      !heights.length ||
      !this.table ||
      !this.table.rows ||
      !this.table.rows.length
    ) {
      return;
    }

    var headerHeight = Math.max(24, Number(heights[0] || 24));
    var headerRow = this.table.rows[0];
    if (headerRow) {
      headerRow.style.height = headerHeight + 'px';
      headerRow.style.minHeight = headerHeight + 'px';
      headerRow.style.maxHeight = headerHeight + 'px';
      for (var headerColIndex = 0; headerColIndex < headerRow.cells.length; headerColIndex++) {
        var headerCell = headerRow.cells[headerColIndex];
        if (!headerCell) continue;
        headerCell.style.height = headerHeight + 'px';
        headerCell.style.minHeight = headerHeight + 'px';
        headerCell.style.maxHeight = headerHeight + 'px';
        headerCell.style.lineHeight = headerHeight + 'px';
      }
    }

    for (var rowIndex = 1; rowIndex < this.table.rows.length; rowIndex++) {
      var nextHeight = Math.max(
        DEFAULT_ROW_HEIGHT,
        Number(heights[rowIndex] || DEFAULT_ROW_HEIGHT),
      );
      if (this.grid && typeof this.grid.setRowHeight === 'function') {
        this.grid.setRowHeight(rowIndex, nextHeight);
      }
    }

    if (this.grid && typeof this.grid.updateTableSize === 'function') {
      this.grid.updateTableSize();
    }
  }

  setDisplayMode(mode) {
    var previousMode = this.displayMode === 'formulas' ? 'formulas' : 'values';
    var preservedHeights =
      previousMode === 'values' && mode === 'formulas'
        ? this.captureRenderedRowHeights()
        : null;
    this.displayMode = mode === 'formulas' ? 'formulas' : 'values';
    if (this.displayModeButton) {
      this.displayModeButton.setAttribute(
        'data-display-mode-current',
        this.displayMode,
      );
    }
    this.renderCurrentSheetFromStorage();
    if (preservedHeights) {
      this.applyRenderedRowHeights(preservedHeights);
    }
  }

  hasSingleSelectedCell() {
    if (!this.activeInput) return false;
    var selectionRange = getSelectionRangeState(this);
    if (!selectionRange) return true;
    return (
      selectionRange.startCol === selectionRange.endCol &&
      selectionRange.startRow === selectionRange.endRow
    );
  }

  hasRegionSelection() {
    if (!this.activeInput || !hasSelectionRange(this)) return false;
    return !this.hasSingleSelectedCell();
  }

  syncAttachButtonState() {
    if (!this.attachFileButton) return;
    this.attachFileButton.disabled =
      this.isReportActive() || !this.hasSingleSelectedCell();
  }

  parseAttachmentSource(rawValue) {
    return parseAttachmentSourceValue(rawValue);
  }

  buildAttachmentSource(payload) {
    return serializeAttachmentSource(payload);
  }

  initializeActiveSheetId() {
    var active = this.storage.getActiveSheetId(this.tabs[0].id);
    var setInitialActive =
      this.storage && typeof this.storage.setActiveTabIdSilently === 'function'
        ? this.storage.setActiveTabIdSilently.bind(this.storage)
        : this.storage.setActiveSheetId.bind(this.storage);
    if (this.initialSheetId && this.findTabById(this.initialSheetId)) {
      active = this.initialSheetId;
      setInitialActive(active);
    }
    if (!this.findTabById(active)) {
      active = this.tabs[0].id;
      setInitialActive(active);
    }
    return active;
  }

  ensureReportTabExists() {
    for (var i = 0; i < this.tabs.length; i++) {
      if (this.tabs[i] && this.tabs[i].type === 'report') return;
      if (this.tabs[i] && this.tabs[i].id === REPORT_TAB_ID) {
        this.tabs[i].type = 'report';
        this.storage.saveTabs(this.tabs);
        return;
      }
    }
    this.tabs.push({ id: REPORT_TAB_ID, name: 'Report', type: 'report' });
    this.storage.saveTabs(this.tabs);
  }

  ensureReportUI() {
    ensureReportUIRuntime(this);
  }

  isReportTab(tabId) {
    var tab = this.findTabById(tabId);
    if (!tab) return false;
    return tab.type === 'report' || tab.id === REPORT_TAB_ID;
  }

  isReportActive() {
    return this.isReportTab(this.activeSheetId);
  }

  findTabById(tabId) {
    for (var i = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id === tabId) return this.tabs[i];
    }
  }

  getWorkbookTabs() {
    var tabs = Array.isArray(this.tabs) ? this.tabs : [];
    return tabs.map(function (tab) {
      return tab && typeof tab === 'object' ? { ...tab } : tab;
    });
  }

  copyPublicWebsiteCellLink(input) {
    if (!this.sheetDocumentId || !input) return;
    var activeSheetId =
      input && input.sheetId
        ? String(input.sheetId || '')
        : typeof this.getVisibleSheetId === 'function'
        ? String(this.getVisibleSheetId() || '')
        : String(this.activeSheetId || '');
    var cellId = String(input.cellId || input.id || '').trim().toUpperCase();
    if (!activeSheetId || !cellId) return;
    rpc(
      'sheets.createPublicWebsiteCellLink',
      String(this.sheetDocumentId || ''),
      activeSheetId,
      cellId,
    )
      .then(function (result) {
        var publicPath = String(result && result.publicPath ? result.publicPath : '');
        var origin = getWindowOrigin();
        var publicUrl = origin && publicPath ? origin + publicPath : publicPath;
        return writeClipboardText(publicUrl).then(function (copied) {
          notifyRuntimeMessage({
            tone: copied ? 'success' : 'info',
            title: copied ? 'Public link copied' : 'Public link ready',
            body: copied ? 'Anyone with the link can view this preview.' : publicUrl,
          });
          return publicUrl;
        });
      })
      .catch(function (error) {
        notifyRuntimeError(error, 'Website link could not be created');
      });
  }

  applyViewMode() {
    var report = this.isReportActive();
    document.body.classList.toggle('report-active', report);
    if (this.tableWrap)
      this.tableWrap.style.display = report ? 'none' : 'block';
    if (this.reportWrap)
      this.reportWrap.style.display = report ? 'block' : 'none';
    if (this.formulaBar) this.formulaBar.style.display = 'flex';
    if (this.nameBar) this.nameBar.style.display = 'flex';
    this.deleteTabButton.disabled = report;
    if (
      report &&
      this.regionRecordingState &&
      this.regionRecordingState.isRecording &&
      typeof this.stopRegionRecording === 'function'
    ) {
      this.stopRegionRecording(true);
    }
    if (typeof this.syncRegionRecordingControls === 'function') {
      this.syncRegionRecordingControls();
    }
  }

  runChannelSendCommandForCell(cellId, rawValue) {
    var normalizedCellId = String(cellId || '').toUpperCase();
    var raw = String(rawValue == null ? '' : rawValue);
    var command = parseChannelSendCommand(raw);
    if (!command || !command.label || !command.message) return false;
    var structuredPayload = parseStructuredChannelSendMessage(command.message);
    var messageTemplate = structuredPayload
      ? String(structuredPayload.body || '')
      : command.message;
    var prepared = this.formulaEngine.prepareAIPrompt(
      this.activeSheetId,
      messageTemplate,
      {},
      {},
    );
    var outboundAttachments =
      buildChannelSendAttachmentsFromPreparedPrompt(prepared);
    var outboundBody = outboundAttachments.length
      ? stripChannelSendFileAndImagePlaceholders(prepared.userPrompt || '')
      : buildChannelSendBodyFromPreparedPrompt(prepared);
    var outboundPayload = structuredPayload
      ? {
          to: normalizeChannelSendRecipients(structuredPayload.to),
          subj: String(structuredPayload.subj || ''),
          body: outboundBody,
          attachments: outboundAttachments,
        }
      : {
          body: outboundBody,
          attachments: outboundAttachments,
        };

    if (typeof this.captureHistorySnapshot === 'function') {
      this.captureHistorySnapshot(
        'channel-send:' + this.activeSheetId + ':' + normalizedCellId,
      );
    }
    this.setRawCellValue(normalizedCellId, raw);
    var pendingMessage = `Sending to /${command.label}...`;
    this.storage.setCellRuntimeState(this.activeSheetId, normalizedCellId, {
      value: pendingMessage,
      displayValue: pendingMessage,
      state: getCellStatusName(CELL_STATUSES.PENDING),
      error: '',
    });
    this.renderCurrentSheetFromStorage();
    if (this.activeInput && this.activeInput.id === normalizedCellId) {
      this.formulaInput.value = raw;
    }

    rpc('channels.sendByLabel', command.label, outboundPayload)
      .then(() => {
        var resolvedMessage = `Sent to /${command.label}`;
        this.storage.setCellRuntimeState(this.activeSheetId, normalizedCellId, {
          value: resolvedMessage,
          displayValue: resolvedMessage,
          state: getCellStatusName(CELL_STATUSES.RESOLVED),
          error: '',
        });
        this.renderCurrentSheetFromStorage();
      })
      .catch((error) => {
        var message = String(
          (error && (error.reason || error.message)) ||
            'Failed to send channel message',
        ).trim();
        this.storage.setCellRuntimeState(
          this.activeSheetId,
          normalizedCellId,
          buildCellRuntimePatch({
            error: message || 'Failed to send channel message',
          }),
        );
        this.renderCurrentSheetFromStorage();
      });
    return true;
  }

  maybeDispatchBoundChannelSends() {
    if (!this.activeSheetId || typeof this.getCellChannelBinding !== 'function') {
      return;
    }
    if (!this.boundChannelSendSignatures) {
      this.boundChannelSendSignatures = {};
    }
    var sheet =
      this.storage &&
      this.storage.storage &&
      typeof this.storage.storage.ensureSheet === 'function'
        ? this.storage.storage.ensureSheet(this.activeSheetId)
        : null;
    var cells = sheet && sheet.cells && typeof sheet.cells === 'object' ? sheet.cells : {};
    var self = this;
    Object.keys(cells).forEach(function (cellId) {
      var binding = self.getCellChannelBinding(cellId);
      if (!binding || binding.mode !== 'send' || !binding.id) return;
      var record = getCellRecordForBinding(self, self.activeSheetId, cellId);
      var recordState = normalizeCellStatusCode(
        record && record.state,
        CELL_STATUSES.EMPTY,
      );
      if (!record || recordState === CELL_STATUSES.PENDING || String(record.error || '')) {
        return;
      }
      var attachment = resolveAttachmentFromCellRecord(self, record);
      var outboundPayload = {
        body: attachment ? '' : String(record.displayValue || record.value || '').trim(),
        attachments: attachment
          ? [
              {
                name: String(attachment.name || 'attachment'),
                type: String(attachment.type || ''),
                binaryArtifactId: String(attachment.binaryArtifactId || '').trim(),
                downloadUrl: String(
                  attachment.downloadUrl || attachment.url || attachment.previewUrl || '',
                ).trim(),
              },
            ]
          : [],
      };
      if (!outboundPayload.body && !outboundPayload.attachments.length) return;
      var signature = JSON.stringify({
        value: String(record.displayValue || record.value || ''),
        attachment: attachment
          ? [
              String(attachment.binaryArtifactId || ''),
              String(attachment.downloadUrl || attachment.url || ''),
              String(attachment.name || ''),
            ].join('::')
          : '',
      });
      var sendKey = String(self.activeSheetId || '') + ':' + String(cellId || '').toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(self.boundChannelSendSignatures, sendKey)) {
        self.boundChannelSendSignatures[sendKey] = signature;
        return;
      }
      if (self.boundChannelSendSignatures[sendKey] === signature) return;
      self.boundChannelSendSignatures[sendKey] = signature;
      rpc('channels.sendById', binding.id, outboundPayload).catch(function () {});
    });
  }

  collectUiStateSnapshot() {
    return collectAppUiStateSnapshotRuntime(this);
  }

  publishUiState(options) {
    if (typeof this.onUiStateChange !== 'function') return null;
    var opts = options && typeof options === 'object' ? options : null;
    if (opts && opts.immediate === true) {
      if (
        this._uiPublishFrameId &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(this._uiPublishFrameId);
      }
      this._uiPublishFrameId = 0;
      this._uiPublishPending = false;
      this._uiPublishLastSnapshot = this.collectUiStateSnapshot();
      return this.onUiStateChange(this._uiPublishLastSnapshot);
    }
    if (this._uiPublishPending) return null;
    this._uiPublishPending = true;
    var self = this;
    var flush = function () {
      self._uiPublishFrameId = 0;
      self._uiPublishPending = false;
      self._uiPublishLastSnapshot = self.collectUiStateSnapshot();
      return self.onUiStateChange(self._uiPublishLastSnapshot);
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      this._uiPublishFrameId = window.requestAnimationFrame(flush);
      return null;
    }
    return flush();
  }

  setupGridResizing() {
    setupGridResizingRuntime(this);
  }

  setupColumnSort() {
    setupColumnSortRuntime(this);
  }

  getSortState() {
    return getSortStateRuntime(this);
  }

  cellIdFrom(colIndex, rowIndex) {
    return this.columnIndexToLabel(colIndex) + rowIndex;
  }

  normalizeSortValue(value) {
    return normalizeSortValueRuntime(this, value);
  }

  compareSortValues(a, b, direction) {
    return compareSortValuesRuntime(this, a, b, direction);
  }

  runWithAISuppressed(fn) {
    if (
      this.aiService &&
      typeof this.aiService.withRequestsSuppressed === 'function'
    ) {
      return this.aiService.withRequestsSuppressed(fn);
    }
    return fn();
  }

  updateCalcProgress(current, total) {
    if (!this.calcProgress) return;
    if (!total || total < 1) {
      this.calcProgress.textContent = '';
      this.calcProgress.classList.remove('active');
      return;
    }
    if (this.calcProgressHideTimer) {
      clearTimeout(this.calcProgressHideTimer);
      this.calcProgressHideTimer = null;
    }
    this.calcProgress.textContent = Math.min(current, total) + '/' + total;
    this.calcProgress.classList.add('active');
  }

  finishCalcProgress(total) {
    if (!this.calcProgress) return;
    if (!total || total < 1) {
      this.updateCalcProgress(0, 0);
      return;
    }
    this.updateCalcProgress(total, total);
    this.calcProgressHideTimer = setTimeout(() => {
      this.updateCalcProgress(0, 0);
    }, 800);
  }

  handleMentionAutocompleteKeydown(e, input) {
    if (
      !this.mentionAutocompleteState ||
      this.mentionAutocompleteState.input !== input
    )
      return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      var next = this.mentionAutocompleteState.activeIndex + 1;
      if (next >= this.mentionAutocompleteState.items.length) next = 0;
      this.mentionAutocompleteState.activeIndex = next;
      this.renderMentionAutocompleteList();
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      var prev = this.mentionAutocompleteState.activeIndex - 1;
      if (prev < 0) prev = this.mentionAutocompleteState.items.length - 1;
      this.mentionAutocompleteState.activeIndex = prev;
      this.renderMentionAutocompleteList();
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      this.applyMentionAutocompleteSelection(
        this.mentionAutocompleteState.activeIndex,
      );
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.hideMentionAutocomplete();
      return true;
    }
    return false;
  }

  runContextMenuAction(action) {
    if (!action || this.isReportActive()) return;
    if (
      (action === 'attachment-file-preview' ||
        action === 'attachment-open' ||
        action === 'attachment-preview' ||
        action === 'attachment-download' ||
        action === 'attachment-remove') &&
      this.contextMenuState &&
      this.contextMenuState.type === 'cell'
    ) {
      var attachmentCellId = this.cellIdFrom(
        this.contextMenuState.col,
        this.contextMenuState.row,
      );
      var attachmentInput =
        typeof this.getCellInput === 'function'
          ? this.getCellInput(attachmentCellId)
          : this.inputById[attachmentCellId];
      if (attachmentInput) {
        performCellActionMenuItem(this, attachmentInput, action);
      }
      return;
    }
    if (action === 'recalc') {
      this.recalcContextCell();
      return;
    }
    if (action === 'copy') {
      this.copySelectedRangeToClipboard();
      return;
    }
    if (action === 'paste') {
      this.pasteFromClipboard();
      return;
    }
    if (action === 'view-schedule-runs') {
      this.showScheduleRunsForContextCell();
      return;
    }
    if (action === 'view-brainstorm-session') {
      this.showBrainstormSessionForContextCell();
      return;
    }
    if (action === 'toggle-lock') {
      if (typeof this.getSelectionLockState !== 'function') return;
      var lockState = this.getSelectionLockState();
      if (lockState.disabled) return;
      if (typeof this.toggleSelectionLock === 'function') {
        this.toggleSelectionLock(!lockState.allLocked);
      }
      return;
    }

    if (action === 'insert-row-before') {
      this.insertRowsAtContext('before');
      return;
    }
    if (action === 'insert-row-after') {
      this.insertRowsAtContext('after');
      return;
    }
    if (action === 'delete-row') {
      if (typeof this.getSelectionLockState === 'function') {
        var rowLockState = this.getSelectionLockState();
        if (rowLockState.anyLocked) {
          if (typeof this.showLockedCellsNotice === 'function') {
            this.showLockedCellsNotice(rowLockState.selectedCellIds);
          }
          return;
        }
      }
      this.deleteRowsAtContext();
      return;
    }
    if (action === 'insert-col-before') {
      this.insertColumnsAtContext('before');
      return;
    }
    if (action === 'insert-col-after') {
      this.insertColumnsAtContext('after');
      return;
    }
    if (action === 'delete-col') {
      if (typeof this.getSelectionLockState === 'function') {
        var colLockState = this.getSelectionLockState();
        if (colLockState.anyLocked) {
          if (typeof this.showLockedCellsNotice === 'function') {
            this.showLockedCellsNotice(colLockState.selectedCellIds);
          }
          return;
        }
      }
      this.deleteColumnsAtContext();
    }
  }

  recalcContextCell() {
    if (!this.contextMenuState || this.contextMenuState.type !== 'cell') return;
    var cellId = this.cellIdFrom(
      this.contextMenuState.col,
      this.contextMenuState.row,
    );
    var input =
      typeof this.getCellInput === 'function'
        ? this.getCellInput(cellId)
        : this.inputById[cellId];
    if (!input) return;
    var raw = String(this.getRawCellValue(cellId) || '');
    if (
      !raw ||
      (!isAIFormula(raw, this.getCellMeta(cellId)) &&
        raw.charAt(0) !== '=')
    ) {
      return;
    }
    this.setActiveInput(input);
    input.focus();
    this.runManualAIUpdate({ forceRefreshAI: true });
  }

  runManualAIUpdate(options) {
    var opts = options && typeof options === 'object' ? options : {};
    if (!this.aiService) return;
    if (this.hasUnsavedFormulaBarEdit && this.hasUnsavedFormulaBarEdit()) {
      this.commitFormulaBarValue();
    }
    var explicitTargetCellId = String(opts.cellId || '')
      .trim()
      .toUpperCase();
    var explicitTargetCellIds = Array.isArray(opts.cellIds)
      ? opts.cellIds
          .map(function (cellId) {
            return String(cellId || '').trim().toUpperCase();
          })
          .filter(Boolean)
      : [];
    var explicitTargetSheetId = String(opts.sheetId || '').trim();
    var selectedSourceCellIds = getSelectedSourceCellIds(this);
    var targetCellId = String(
      (explicitTargetCellIds.length ? explicitTargetCellIds[0] : '') ||
        explicitTargetCellId ||
        (Array.isArray(selectedSourceCellIds) && selectedSourceCellIds.length
          ? selectedSourceCellIds[0]
          : '') ||
        getActiveSourceCellId(this) ||
        (this.activeInput && this.activeInput.id ? this.activeInput.id : '') ||
        this.activeCellId ||
        '',
    )
      .trim()
      .toUpperCase();
    var targetCellIds = explicitTargetCellIds.length
      ? explicitTargetCellIds
      : targetCellId
        ? [targetCellId]
        : [];
    if (
      opts.runIncomingChain === true &&
      targetCellId &&
      typeof this.collectIncomingManualRunCellIds === 'function'
    ) {
      var incomingTargetCellIds = this.collectIncomingManualRunCellIds(
        explicitTargetSheetId || this.activeSheetId,
        targetCellId,
      );
      if (Array.isArray(incomingTargetCellIds) && incomingTargetCellIds.length) {
        targetCellIds = incomingTargetCellIds;
      }
    }
    this.aiService.withManualTrigger(() =>
      requestRecompute(this, {
        reason: 'manual-ai',
        localMutation: true,
        computeOptions: {
          bypassPendingEdit: true,
          manualTriggerAI: true,
          forceRefreshAI: !!opts.forceRefreshAI,
          targetSheetId: explicitTargetSheetId,
          targetCellIds: targetCellIds,
        },
      }),
    );
  }

  retryStuckCells(options) {
    return runTargetedStuckCellRetry(this, options);
  }

  repairStuckCellsOnServer(activeSheetId, targetCellIds, options) {
    const sheetDocumentId = String(this.sheetDocumentId || '');
    const sheetId = String(activeSheetId || this.activeSheetId || '');
    if (!sheetDocumentId || !sheetId || !Array.isArray(targetCellIds) || !targetCellIds.length) {
      return Promise.resolve(null);
    }
    const opts = options && typeof options === 'object' ? options : {};
    return rpc('sheets.repairStuckCells', sheetDocumentId, sheetId, {
      targetCellIds,
      cancelActiveJobs: opts.cancelActiveJobs === true,
      staleAfterMs: opts.staleAfterMs,
      traceId: `client-retry-stuck:${Date.now()}`,
    });
  }

  getTargetedRetryCellIds(options) {
    return collectTargetedRetryCellIds(this, options);
  }

  destroy() {
    destroySpreadsheetAppRuntimeRuntime(this);
  }

  getFormulaMentionBaseCellId(fallbackCellId, key) {
    if (!hasSelectionRange(this)) return this.formulaRefCursorId || fallbackCellId;
    var baseInput =
      this.inputById[this.formulaRefCursorId || fallbackCellId] ||
      this.inputById[fallbackCellId];
    var edgeInput = this.getSelectionEdgeInputForDirection(
      baseInput || this.inputById[fallbackCellId],
      key,
    );
    return edgeInput ? edgeInput.id : this.formulaRefCursorId || fallbackCellId;
  }

  getPreferredMentionLabel(cellId) {
    var name = this.storage.getCellNameFor(
      this.activeSheetId,
      String(cellId).toUpperCase(),
    );
    return name ? name : String(cellId).toUpperCase();
  }

  getSelectedRowBounds() {
    return getSelectedRowBoundsRuntime(this);
  }

  getSelectedColumnBounds() {
    return getSelectedColumnBoundsRuntime(this);
  }

  insertRowsAtContext(position) {
    insertRowsAtContextRuntime(this, position);
  }

  deleteRowsAtContext() {
    deleteRowsAtContextRuntime(this);
  }

  insertColumnsAtContext(position) {
    insertColumnsAtContextRuntime(this, position);
  }

  deleteColumnsAtContext() {
    deleteColumnsAtContextRuntime(this);
  }

  parseCellId(cellId) {
    var parts = parseCellReferenceParts(cellId);
    if (!parts) return null;
    return {
      col: this.columnLabelToIndex(parts.colLabel),
      row: parseInt(parts.rowLabel, 10),
    };
  }

  columnLabelToIndex(label) {
    var result = 0;
    for (var i = 0; i < label.length; i++) {
      result = result * 26 + (label.charCodeAt(i) - 64);
    }
    return result;
  }

  columnIndexToLabel(index) {
    var n = Math.max(1, index);
    var label = '';
    while (n > 0) {
      var rem = (n - 1) % 26;
      label = String.fromCharCode(65 + rem) + label;
      n = Math.floor((n - 1) / 26);
    }
    return label;
  }

  formatCellId(col, row) {
    return this.columnIndexToLabel(col) + row;
  }

  shiftFormulaReferences(rawValue, dRow, dCol) {
    if (!rawValue) return rawValue;
    var prefix = rawValue.charAt(0);
    var shiftRef = (colDollar, col, rowDollar, row) => {
      var parsed = this.parseCellId(col + row);
      if (!parsed) return colDollar + col + rowDollar + row;
      var nextCol = colDollar
        ? parsed.col
        : Math.max(1, parsed.col + dCol);
      var nextRow = rowDollar
        ? parsed.row
        : Math.max(1, parsed.row + dRow);
      return (
        colDollar +
        this.columnIndexToLabel(nextCol) +
        rowDollar +
        nextRow
      );
    };
    if (prefix !== '=') {
      return String(rawValue).replace(
        /(^|[^@A-Za-z0-9_])(@@?)(\$?)([A-Za-z]+)(\$?)([0-9]+)(:(\$?)([A-Za-z]+)(\$?)([0-9]+))?/g,
        (
          _,
          leading,
          marker,
          colDollar1,
          col1,
          rowDollar1,
          row1,
          rangePart,
          colDollar2,
          col2,
          rowDollar2,
          row2,
        ) => {
          var left = shiftRef(colDollar1, col1, rowDollar1, row1);
          if (rangePart && col2) {
            return (
              leading +
              marker +
              left +
              ':' +
              shiftRef(colDollar2, col2, rowDollar2, row2)
            );
          }
          return leading + marker + left;
        },
      );
    }
    var body = rawValue.substring(1);
    var replaced = body.replace(
      /((?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)!)?(\$?)([A-Za-z]+)(\$?)([0-9]+)(:(\$?)([A-Za-z]+)(\$?)([0-9]+))?/g,
      (
        _,
        qualifier,
        colDollar1,
        col1,
        rowDollar1,
        row1,
        rangePart,
        colDollar2,
        col2,
        rowDollar2,
        row2,
      ) => {
        var left = shiftRef(colDollar1, col1, rowDollar1, row1);
        if (rangePart && col2) {
          return (
            (qualifier || '') +
            left +
            ':' +
            shiftRef(colDollar2, col2, rowDollar2, row2)
          );
        }
        return (qualifier || '') + left;
      },
    );
    return '=' + replaced;
  }

  readCellComputedValue(sheetId, cellId) {
    var normalizedId = String(cellId).toUpperCase();
    var raw = this.storage.getCellValue(sheetId, normalizedId);
    var meta =
      typeof this.storage.getCellMeta === 'function'
        ? this.storage.getCellMeta(sheetId, normalizedId)
        : null;
    if (raw && !getAIResultMode(raw, meta) && raw.charAt(0) !== '=') {
      return String(raw);
    }
    var hydratedValue = getAnyCachedHydratedCellText(this, sheetId, normalizedId);
    if (typeof hydratedValue !== 'undefined') {
      return String(hydratedValue == null ? '' : hydratedValue);
    }
    var storedComputed = this.storage.getCellComputedValue(sheetId, normalizedId);
    if (String(storedComputed == null ? '' : storedComputed) !== '') {
      return String(storedComputed == null ? '' : storedComputed);
    }
    try {
      var value = this.runWithAISuppressed(() =>
        this.formulaEngine.evaluateCell(sheetId, normalizedId, {})
      );
      return String(value == null ? '' : value);
    } catch (e) {
      return String(raw == null ? '' : raw);
    }
  }

  readCellMentionValue(sheetId, cellId) {
    var normalizedId = String(cellId).toUpperCase();
    var hydratedValue = getAnyCachedHydratedCellText(this, sheetId, normalizedId);
    if (typeof hydratedValue !== 'undefined') {
      return String(hydratedValue == null ? '' : hydratedValue);
    }
    try {
      var value = this.formulaEngine.getMentionValue(
        sheetId,
        normalizedId,
        {},
      );
      return String(value == null ? '' : value);
    } catch (e) {
      return this.readCellComputedValue(sheetId, cellId);
    }
  }

}

export function mountSpreadsheetAppCore() {
  var options = arguments.length > 0 ? arguments[0] : {};
  return new SpreadsheetApp(options);
}
