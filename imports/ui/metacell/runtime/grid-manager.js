// Description: Grid/table rendering, resizing, keyboard navigation, fill-handle support, and markdown cell display.
import {
  buildAttachmentHref,
  buildAttachmentPreviewHref,
  renderAttachmentIconSvg,
  renderAttachmentValue,
  renderDownloadAttachmentLink,
  renderInternalAttachmentLink,
} from './attachment-render-runtime.js';
import {
  getDirectGridCellChild,
  getGridCellFocusProxy,
} from './grid-cell-runtime.js';
import {
  focusGridCellByArrow,
  setGridCellEditing,
} from './grid-navigation-runtime.js';
import { AUDIO_PLAYBACK_STATES } from './keyboard-cell-shell-runtime.js';
import {
  autoFitGridColumnWidth,
  hideGridColumnResizeGuide,
  measureGridCellPreferredWidth,
  moveGridColumnResizeGuide,
  setColumnWidthFromGuide,
  showGridColumnResizeGuide,
} from './grid-resize-runtime.js';
import {
  appendGridColumns,
  appendGridRows,
  buildGridSurface,
  fitGridRowHeaderColumnWidth,
  installGridResizeHandles,
  stabilizeGridHeaderMetrics,
} from './grid-surface-runtime.js';
import {
  applyGridSavedSizes,
  lockGridColumnWidths,
  resetGridColumnWidths,
  setGridColumnWidth,
  setGridRowHeight,
  updateGridTableSize,
} from './grid-size-runtime.js';
import { isTauriDesktopApp } from './browser-runtime.js';
import { renderMentionTokensHtml } from './mention-token-highlight-runtime.js';
import {
  CELL_STATUSES,
  CONFIRMATION_LINK_STATUSES,
  RUNTIME_STATUS_CODES,
  getCellStatusName,
  isRuntimeProgressText,
  runtimeStatusText,
} from '../../../lib/cell-state.js';

function isProgressDisplayText(value) {
  var normalizedValue = value == null ? '' : String(value);
  return (
    isRuntimeProgressText(normalizedValue) ||
    normalizedValue === '...asking' ||
    normalizedValue === '...asking ai'
  );
}

function getBillingTopUpPathFromText(value) {
  var text = String(value == null ? '' : value);
  if (
    text.indexOf('/billing/top-up') === -1 &&
    text.indexOf('billing-insufficient-balance') === -1 &&
    text.toLowerCase().indexOf('top up your metacells balance') === -1 &&
    text.toLowerCase().indexOf('balance low') === -1
  ) {
    return '';
  }
  var match = text.match(/\/billing\/top-up[^\s"'<>)]*/);
  return match ? String(match[0] || '') : '/billing/top-up';
}

function stripCallRecordingDisplayText(value) {
  return String(value || '')
    .replace(
      /(?:\r?\n){1,3}\s*\[Audio recording\]\(((?:https?:\/\/[^/]+)?\/channels\/voice\/recording\/[^)\s]+)\)\s*$/i,
      '',
    )
    .replace(/(?:\r?\n){1,3}\s*\[Audio recording\]\(https:[^\r\n]*\.{3}\s*$/i, '')
    .replace(/(?:\r?\n){1,3}\s*\[Audio recording\]\(https:?\s*$/i, '')
    .trimEnd();
}

function isDesktopAIProviderSetupError(value, errorTitle) {
  if (!isTauriDesktopApp()) return false;
  var lower = [value, errorTitle]
    .map(function (entry) {
      return String(entry == null ? '' : entry);
    })
    .join(' ')
    .toLowerCase();
  if (!lower) return false;
  return (
    lower.indexOf("didn't provide an api key") !== -1 ||
    lower.indexOf('did not provide an api key') !== -1 ||
    lower.indexOf('no api key') !== -1 ||
    lower.indexOf('missing api key') !== -1 ||
    lower.indexOf('incorrect api key') !== -1 ||
    lower.indexOf('invalid api key') !== -1 ||
    lower.indexOf('authorization header using bearer') !== -1 ||
    lower.indexOf('bearer your_key') !== -1 ||
    (lower.indexOf('provider') !== -1 && lower.indexOf('not configured') !== -1) ||
    (lower.indexOf('api key') !== -1 && lower.indexOf('401') !== -1)
  );
}

function normalizeSelectControlOptions(selectControl, grid) {
  var source =
    selectControl && typeof selectControl === 'object' ? selectControl : null;
  if (!source || !Array.isArray(source.options)) return null;
  var seen = Object.create(null);
  var options = [];
  var optionItems = [];
  var rawItems = Array.isArray(source.optionItems) && source.optionItems.length
    ? source.optionItems
    : source.options.map(function (option) {
        return { label: option, value: option, kind: 'text' };
      });
  for (var i = 0; i < rawItems.length; i++) {
    var item = rawItems[i] && typeof rawItems[i] === 'object'
      ? rawItems[i]
      : { label: rawItems[i], value: rawItems[i], kind: 'text' };
    var label = String(item.label == null ? item.value : item.label).trim();
    var value = String(item.value == null ? label : item.value);
    if (!label || !value || seen[value]) continue;
    seen[value] = true;
    options.push(label);
    var option = {
      label: label,
      value: value,
      kind: String(item.kind || 'text'),
    };
    if (item.attachment && typeof item.attachment === 'object') {
      option.attachment = item.attachment;
    }
    var thumbnailUrl = String(item.thumbnailUrl || '').trim();
    if (!thumbnailUrl && option.attachment) {
      thumbnailUrl = buildAttachmentPreviewHref(grid, option.attachment, 'cell');
    }
    if (thumbnailUrl) option.thumbnailUrl = thumbnailUrl;
    optionItems.push(option);
  }
  var selectedValue = String(source.selectedValue == null ? source.selected || '' : source.selectedValue);
  var selectedItem = optionItems.find(function (option) {
    return option.value === selectedValue;
  }) || optionItems.find(function (option) {
    return option.label === String(source.selected || '');
  }) || optionItems[0] || null;
  if (!selectedItem) {
    selectedItem = { label: '', value: '', kind: 'text' };
  }
  return {
    options: options,
    optionItems: optionItems,
    selected: selectedItem.label,
    selectedValue: selectedItem.value,
  };
}

function renderSelectOptionThumbnail(grid, option, className) {
  var source = option && typeof option === 'object' ? option : {};
  var thumbnailUrl = String(source.thumbnailUrl || '').trim();
  if (!thumbnailUrl) return '';
  var label = String(source.label || 'Option thumbnail');
  return (
    "<span class='" +
    grid.escapeHtml(String(className || 'cell-select-thumbnail')) +
    "' aria-hidden='true'><img src='" +
    grid.escapeHtml(thumbnailUrl) +
    "' alt='" +
    grid.escapeHtml(label) +
    "' loading='lazy' /></span>"
  );
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function readRectSize(rect, axis) {
  if (!rect) return 0;
  if (axis === 'width') {
    if (isFiniteNumber(rect.width)) return rect.width;
    if (isFiniteNumber(rect.right) && isFiniteNumber(rect.left)) {
      return rect.right - rect.left;
    }
    return 0;
  }
  if (isFiniteNumber(rect.height)) return rect.height;
  if (isFiniteNumber(rect.bottom) && isFiniteNumber(rect.top)) {
    return rect.bottom - rect.top;
  }
  return 0;
}

function readAxisSize(element, axis) {
  if (!element) return 0;
  var offsetKey = axis === 'width' ? 'offsetWidth' : 'offsetHeight';
  if (isFiniteNumber(element[offsetKey]) && element[offsetKey] > 0) {
    return Number(element[offsetKey]);
  }
  if (typeof element.getBoundingClientRect === 'function') {
    return Math.max(0, readRectSize(element.getBoundingClientRect(), axis));
  }
  return 0;
}

function buildAxisMetrics(items, axis) {
  var metrics = [];
  var cursor = 0;
  for (var index = 0; index < items.length; index += 1) {
    var size = readAxisSize(items[index], axis);
    metrics[index] = {
      start: cursor,
      end: cursor + size,
      size: size,
    };
    cursor += size;
  }
  return metrics;
}

function findAxisMetricIndex(metrics, position) {
  if (!Array.isArray(metrics) || !metrics.length || !isFiniteNumber(position)) {
    return -1;
  }
  var tolerance = 0.5;
  var low = 0;
  var high = metrics.length - 1;
  while (low <= high) {
    var mid = Math.floor((low + high) / 2);
    var item = metrics[mid];
    if (!item) return -1;
    if (position < item.start - tolerance) {
      high = mid - 1;
      continue;
    }
    if (position > item.end + tolerance) {
      low = mid + 1;
      continue;
    }
    return mid;
  }
  return -1;
}

export function shouldReplaceEditingProgressInput(currentValue, nextValue) {
  return isProgressDisplayText(currentValue) && !isProgressDisplayText(nextValue);
}

export class GridManager {
  constructor(tableElement, rows, cols, defaultColWidth, defaultRowHeight) {
    this.table = tableElement;
    this.rows = rows;
    this.cols = cols;
    this.defaultColWidth = defaultColWidth;
    this.defaultRowHeight = defaultRowHeight;
    this.columnResizeGuide = null;
    this.pointerMetrics = null;
    this.pointerMetricsDirty = true;
    this.pointerMetricsResizeObserver = null;
    this.handlePointerMetricsWindowResize = null;

    this.buildGrid();
    this.fitRowHeaderColumnWidth();
    this.stabilizeHeaderMetrics();
    this.bindPointerMetricsObservers();
  }

  buildGrid() {
    buildGridSurface(this);
    this.invalidatePointerMetrics();
  }

  appendRows(startRowIndex, endRowIndex) {
    appendGridRows(this, startRowIndex, endRowIndex);
    this.invalidatePointerMetrics();
  }

  appendColumns(startColIndex, endColIndex) {
    appendGridColumns(this, startColIndex, endColIndex);
    this.invalidatePointerMetrics();
  }

  getInputs() {
    return [].slice.call(this.table.querySelectorAll('.cell-anchor-input'));
  }

  getInputByCoords(rowIndex, colIndex) {
    if (typeof this.resolveInputByCoords === 'function') {
      var resolvedInput = this.resolveInputByCoords(rowIndex, colIndex);
      if (resolvedInput) return resolvedInput;
    }
    if (
      !this.table ||
      !this.table.rows ||
      !this.table.rows[rowIndex] ||
      !this.table.rows[rowIndex].cells[colIndex]
    ) {
      return null;
    }
    return this.table.rows[rowIndex].cells[colIndex].querySelector(
      '.cell-anchor-input',
    );
  }

  getGridBounds() {
    if (typeof this.resolveGridBounds === 'function') {
      var resolvedBounds = this.resolveGridBounds();
      if (resolvedBounds) return resolvedBounds;
    }
    if (!this.table || !this.table.rows || !this.table.rows.length) {
      return { rows: 0, cols: 0 };
    }
    return {
      rows: Math.max(0, this.table.rows.length - 1),
      cols: Math.max(0, this.table.rows[0].cells.length - 1),
    };
  }

  getTableRow(rowIndex) {
    if (!this.table || !this.table.rows) return null;
    if (!Number.isFinite(rowIndex) || rowIndex < 0) return null;
    return this.table.rows[rowIndex] || null;
  }

  getHeaderCell(colIndex) {
    var headerRow = this.getTableRow(0);
    if (!headerRow || !headerRow.cells) return null;
    if (!Number.isFinite(colIndex) || colIndex < 0) return null;
    return headerRow.cells[colIndex] || null;
  }

  getRowHeaderCell(rowIndex) {
    var row = this.getTableRow(rowIndex);
    if (!row || !row.cells) return null;
    return row.cells[0] || null;
  }

  getTableCell(rowIndex, colIndex) {
    var row = this.getTableRow(rowIndex);
    if (!row || !row.cells) return null;
    if (!Number.isFinite(colIndex) || colIndex < 0) return null;
    return row.cells[colIndex] || null;
  }

  getFocusProxy(input) {
    return getGridCellFocusProxy(input);
  }

  fitRowHeaderColumnWidth() {
    fitGridRowHeaderColumnWidth(this);
    this.invalidatePointerMetrics();
  }

  stabilizeHeaderMetrics() {
    stabilizeGridHeaderMetrics(this);
    this.invalidatePointerMetrics();
  }

  setColumnWidth(colIndex, width) {
    var finalWidth = setGridColumnWidth(this, colIndex, width);
    this.invalidatePointerMetrics();
    return finalWidth;
  }

  lockAllColumnWidths() {
    lockGridColumnWidths(this);
  }

  setColumnWidthFromGuide(colIndex, guideLeftX, columnLeftX) {
    var finalWidth = setColumnWidthFromGuide(this, colIndex, guideLeftX, columnLeftX);
    this.invalidatePointerMetrics();
    return finalWidth;
  }

  setRowHeight(rowIndex, height) {
    var finalHeight = setGridRowHeight(this, rowIndex, height);
    this.invalidatePointerMetrics();
    return finalHeight;
  }

  applySavedSizes(getColumnWidth, getRowHeight) {
    applyGridSavedSizes(this, getColumnWidth, getRowHeight);
  }

  resetColumnWidths(clearColumnWidth) {
    resetGridColumnWidths(this, clearColumnWidth);
  }

  installResizeHandles(onColumnResize, onRowResize, options) {
    installGridResizeHandles(this, onColumnResize, onRowResize, options);
  }

  autoFitColumnWidth(colIndex) {
    return autoFitGridColumnWidth(this, colIndex);
  }

  measureCellPreferredWidth(cell) {
    return measureGridCellPreferredWidth(cell);
  }

  showColumnResizeGuide(clientX) {
    showGridColumnResizeGuide(this, clientX);
  }

  moveColumnResizeGuide(clientX) {
    moveGridColumnResizeGuide(this, clientX);
  }

  hideColumnResizeGuide() {
    hideGridColumnResizeGuide(this);
  }

  updateTableSize() {
    updateGridTableSize(this);
    this.invalidatePointerMetrics();
  }

  invalidatePointerMetrics() {
    this.pointerMetricsDirty = true;
  }

  ensurePointerMetrics() {
    if (!this.pointerMetricsDirty && this.pointerMetrics) {
      return this.pointerMetrics;
    }
    this.pointerMetrics = this.buildPointerMetrics();
    this.pointerMetricsDirty = false;
    return this.pointerMetrics;
  }

  buildPointerMetrics() {
    if (!this.table || !this.table.rows || !this.table.rows.length) return null;
    var headerRow = this.table.rows[0];
    if (!headerRow || !headerRow.cells || !headerRow.cells.length) return null;
    return {
      columns: buildAxisMetrics([].slice.call(headerRow.cells), 'width'),
      rows: buildAxisMetrics([].slice.call(this.table.rows), 'height'),
    };
  }

  bindPointerMetricsObservers() {
    var wrap = this.table ? this.table.parentElement : null;
    if (
      typeof ResizeObserver === 'function' &&
      !this.pointerMetricsResizeObserver
    ) {
      var grid = this;
      this.pointerMetricsResizeObserver = new ResizeObserver(function () {
        grid.invalidatePointerMetrics();
      });
      if (wrap) this.pointerMetricsResizeObserver.observe(wrap);
      if (this.table) this.pointerMetricsResizeObserver.observe(this.table);
    }
    if (
      typeof window !== 'undefined' &&
      window &&
      typeof window.addEventListener === 'function' &&
      !this.handlePointerMetricsWindowResize
    ) {
      this.handlePointerMetricsWindowResize = this.invalidatePointerMetrics.bind(this);
      window.addEventListener('resize', this.handlePointerMetricsWindowResize);
    }
  }

  disconnectPointerMetricsObservers() {
    if (
      this.pointerMetricsResizeObserver &&
      typeof this.pointerMetricsResizeObserver.disconnect === 'function'
    ) {
      this.pointerMetricsResizeObserver.disconnect();
    }
    this.pointerMetricsResizeObserver = null;
    if (
      this.handlePointerMetricsWindowResize &&
      typeof window !== 'undefined' &&
      window &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('resize', this.handlePointerMetricsWindowResize);
    }
    this.handlePointerMetricsWindowResize = null;
  }

  resolveCellCoordsFromClientPoint(clientX, clientY, options) {
    if (!isFiniteNumber(clientX) || !isFiniteNumber(clientY)) return null;
    var wrap = this.table ? this.table.parentElement : null;
    if (!wrap || typeof wrap.getBoundingClientRect !== 'function') return null;

    var metrics = this.ensurePointerMetrics();
    if (!metrics || !metrics.columns.length || !metrics.rows.length) return null;

    var wrapRect = wrap.getBoundingClientRect();
    var contentLeft = Number(wrapRect.left || 0) + Number(wrap.clientLeft || 0);
    var contentTop = Number(wrapRect.top || 0) + Number(wrap.clientTop || 0);
    var contentWidth = Math.max(0, Number(wrap.clientWidth || 0));
    var contentHeight = Math.max(0, Number(wrap.clientHeight || 0));
    var tolerance = 0.5;
    if (
      clientX < contentLeft - tolerance ||
      clientX > contentLeft + contentWidth + tolerance ||
      clientY < contentTop - tolerance ||
      clientY > contentTop + contentHeight + tolerance
    ) {
      return null;
    }

    var localX = clientX - contentLeft;
    var localY = clientY - contentTop;
    var rowHeaderWidth =
      metrics.columns[0] && isFiniteNumber(metrics.columns[0].size)
        ? metrics.columns[0].size
        : 0;
    var headerHeight =
      metrics.rows[0] && isFiniteNumber(metrics.rows[0].size)
        ? metrics.rows[0].size
        : 0;
    var surfaceX =
      localX <= rowHeaderWidth + tolerance ? localX : localX + Number(wrap.scrollLeft || 0);
    var surfaceY =
      localY <= headerHeight + tolerance ? localY : localY + Number(wrap.scrollTop || 0);
    var colIndex = findAxisMetricIndex(metrics.columns, surfaceX);
    var rowIndex = findAxisMetricIndex(metrics.rows, surfaceY);
    if (rowIndex < 0 || colIndex < 0) return null;

    var opts = options && typeof options === 'object' ? options : {};
    if (opts.bodyOnly && (rowIndex < 1 || colIndex < 1)) return null;

    var cell = this.getTableCell(rowIndex, colIndex);
    return {
      rowIndex: rowIndex,
      colIndex: colIndex,
      cell: cell,
      region:
        rowIndex === 0
          ? colIndex === 0
            ? 'corner-header'
            : 'column-header'
          : colIndex === 0
            ? 'row-header'
            : 'body',
    };
  }

  setEditing(input, editing) {
    setGridCellEditing(this, input, editing);
  }

  focusCellByArrow(input, key) {
    return focusGridCellByArrow(this, input, key);
  }

  renderCellValue(input, value, isEditing, hasFormula, options) {
    if (
      !isEditing ||
      shouldReplaceEditingProgressInput(input.value, value)
    ) {
      input.value = value;
    }
    input.parentElement.dataset.computedValue =
      value == null ? '' : String(value);

    var output = getDirectGridCellChild(input.parentElement, 'cell-output');
    var lockNode = getDirectGridCellChild(input.parentElement, 'cell-lock-indicator');
    var statusNode = getDirectGridCellChild(input.parentElement, 'cell-status');
    var opts = options || {};
    if (opts.errorTitle) {
      input.parentElement.setAttribute('title', String(opts.errorTitle));
    } else {
      input.parentElement.removeAttribute('title');
    }
    var normalizedValue = value == null ? '' : String(value);
    var billingTopUpPath = opts.error
      ? getBillingTopUpPathFromText(
          String(opts.errorTitle || '') + '\n' + normalizedValue,
        )
      : '';
    var isProgressDisplayValue = isProgressDisplayText(normalizedValue);
    var confirmationLinkSheetId = String(
      (opts.confirmationRequestLink &&
        opts.confirmationRequestLink.sheetId) ||
        '',
    );
    var confirmationLinkCellId = String(
      (opts.confirmationRequestLink &&
        opts.confirmationRequestLink.cellId) ||
        '',
    ).toUpperCase();
    var confirmationLinkStatus = String(
      (opts.confirmationRequestLink &&
        opts.confirmationRequestLink.status) ||
        '',
    ).toLowerCase();
    var confirmationLinkStatusClass =
      confirmationLinkStatus === CONFIRMATION_LINK_STATUSES.CONFIRMED ||
      confirmationLinkStatus === CONFIRMATION_LINK_STATUSES.REJECTED
        ? ' is-resolved is-' + confirmationLinkStatus
        : '';
    var confirmationRequestLinkHtml = opts.confirmationRequestLink
      ? "<button type='button' class='cell-confirmation-request-link" +
        confirmationLinkStatusClass +
        "' data-sheet-id='" +
        this.escapeHtml(confirmationLinkSheetId) +
        "' data-cell-id='" +
        this.escapeHtml(confirmationLinkCellId) +
        "' data-status='" +
        this.escapeHtml(confirmationLinkStatus) +
        "' onclick='window.__metacellsOpenConfirmationRequest && window.__metacellsOpenConfirmationRequest(\"" +
        this.escapeForDoubleQuotedString(confirmationLinkSheetId) +
        "\", \"" +
        this.escapeForDoubleQuotedString(confirmationLinkCellId) +
        "\"); return false;' onpointerdown='window.__metacellsOpenConfirmationRequest && window.__metacellsOpenConfirmationRequest(\"" +
        this.escapeForDoubleQuotedString(confirmationLinkSheetId) +
        "\", \"" +
        this.escapeForDoubleQuotedString(confirmationLinkCellId) +
        "\"); return false;' " +
        ">" +
        this.escapeHtml(
          String(
            (opts.confirmationRequestLink &&
              opts.confirmationRequestLink.label) ||
              'View request',
          ),
        ) +
        '</button>'
      : '';
    var confirmationStatusLinkHtml = opts.confirmationRequestLink
      ? "<button type='button' class='cell-confirmation-status-link" +
        confirmationLinkStatusClass +
        "' data-sheet-id='" +
        this.escapeHtml(confirmationLinkSheetId) +
        "' data-cell-id='" +
        this.escapeHtml(confirmationLinkCellId) +
        "' data-status='" +
        this.escapeHtml(confirmationLinkStatus) +
        "' onclick='window.__metacellsOpenConfirmationRequest && window.__metacellsOpenConfirmationRequest(\"" +
        this.escapeForDoubleQuotedString(confirmationLinkSheetId) +
        "\", \"" +
        this.escapeForDoubleQuotedString(confirmationLinkCellId) +
        "\"); return false;' onpointerdown='window.__metacellsOpenConfirmationRequest && window.__metacellsOpenConfirmationRequest(\"" +
        this.escapeForDoubleQuotedString(confirmationLinkSheetId) +
        "\", \"" +
        this.escapeForDoubleQuotedString(confirmationLinkCellId) +
        "\"); return false;'>" +
        this.escapeHtml(
          String(
            (opts.confirmationRequestLink &&
              opts.confirmationRequestLink.label) ||
              'Request',
          ),
        ) +
        '</button>'
      : '';
    var formulaBadgeMatch = /^__FORMULA_BADGE__:(.+)$/.exec(normalizedValue);
    var selectControl = normalizeSelectControlOptions(opts.selectControl, this);
    var aiSkeletonVariant = String(opts.aiSkeletonVariant || 'default');
    var callRecordingUrl = String(opts.callRecordingUrl || '').trim();
    if (!callRecordingUrl) {
      var callRecordingMatch = /\[Audio recording\]\(((?:https?:\/\/[^/]+)?\/channels\/voice\/recording\/[^)\s]+)\)/.exec(
        normalizedValue,
      );
      callRecordingUrl = callRecordingMatch ? String(callRecordingMatch[1] || '').trim() : '';
    }
    var visibleCellValue = callRecordingUrl
      ? stripCallRecordingDisplayText(normalizedValue)
      : normalizedValue;
    var scheduleNode = getDirectGridCellChild(
      input.parentElement,
      'cell-schedule-indicator',
    );
    var manualRunControl =
      opts.manualRunControl && typeof opts.manualRunControl === 'object'
        ? opts.manualRunControl
        : null;
    var manualRunNode = getDirectGridCellChild(
      input.parentElement,
      'cell-manual-run-controls',
    );
    input.parentElement.classList.toggle(
      'has-manual-run-control',
      !!(manualRunControl && manualRunControl.visible),
    );
    input.parentElement.classList.toggle(
      'has-manual-run-intent',
      !!(
        manualRunControl &&
        manualRunControl.visible &&
        String(manualRunControl.intentKind || '').trim()
      ),
    );
    if (manualRunControl && manualRunControl.visible) {
      if (!manualRunNode) {
        manualRunNode = document.createElement('div');
        manualRunNode.className = 'cell-manual-run-controls';
        input.parentElement.appendChild(manualRunNode);
      }
      var manualRunAction = String(manualRunControl.action || 'single') === 'all'
        ? 'all'
        : 'single';
      var manualRunLabel =
        String(manualRunControl.label || '').trim() ||
        (manualRunAction === 'all' ? 'Run All' : 'Run');
      var manualRunTitle =
        String(manualRunControl.title || '').trim() ||
        (manualRunAction === 'all'
          ? 'Run this cell and its incoming dependencies'
          : 'Run this cell');
      manualRunNode.innerHTML =
        "<button type='button' class='cell-manual-run-button' data-action='" +
        this.escapeHtml(manualRunAction) +
        "' data-sheet-id='" +
        this.escapeHtml(String(opts.sheetId || '')) +
        "' data-cell-id='" +
        this.escapeHtml(String(opts.cellId || input.id || '')) +
        "' title='" +
        this.escapeHtml(manualRunTitle) +
        "' aria-label='" +
        this.escapeHtml(manualRunTitle) +
        "'>" +
        this.escapeHtml(manualRunLabel) +
        '</button>';
    } else if (manualRunNode && manualRunNode.parentNode === input.parentElement) {
      manualRunNode.parentNode.removeChild(manualRunNode);
    }
    input.parentElement.classList.toggle('has-ai-skeleton', !!opts.aiSkeleton);
    input.parentElement.classList.toggle('has-locked-cell', opts.locked === true);
    if (output) {
      output.classList.toggle(
        'has-confirmation-request-link',
        !!confirmationRequestLinkHtml,
      );
      output.classList.toggle('formula-value', !!hasFormula);
      output.classList.toggle('has-select-control', !!selectControl);
      output.classList.toggle('error-value', !!opts.error);
      output.classList.toggle('numeric-value', !!opts.alignRight);
      output.classList.toggle('waiting-value', isProgressDisplayValue);
      output.classList.toggle('system-message-value', !!opts.systemMessage);
      output.classList.toggle(
        'has-manual-run-intent',
        !!(
          manualRunControl &&
          manualRunControl.visible &&
          String(manualRunControl.intentKind || '').trim()
        ),
      );
      output.classList.toggle(
        'has-call-recording-control',
        !!callRecordingUrl,
      );
      output.classList.toggle('ai-skeleton-value', !!opts.aiSkeleton);
      output.classList.toggle(
        'ai-skeleton-list-value',
        !!opts.aiSkeleton && aiSkeletonVariant === 'list',
      );
      output.classList.toggle(
        'ai-skeleton-table-value',
        !!opts.aiSkeleton && aiSkeletonVariant === 'table',
      );
      output.style.backgroundColor = opts.backgroundColor
        ? String(opts.backgroundColor)
        : '';
      output.style.fontSize = opts.fontSize ? String(opts.fontSize) + 'px' : '';
      output.style.fontFamily = getFontFamilyCssValue(opts.fontFamily);
      if (opts.errorTitle) {
        output.setAttribute('title', String(opts.errorTitle));
      } else {
        output.removeAttribute('title');
      }
      if (selectControl) {
        var selectedOption = selectControl.selected;
        var selectedItem =
          selectControl.optionItems.find(function (option) {
            return option.value === selectControl.selectedValue;
          }) ||
          selectControl.optionItems[0] ||
          null;
        var encodedOptions = encodeURIComponent(
          JSON.stringify(selectControl.optionItems || []),
        );
        output.innerHTML =
          "<button type='button' class='cell-select-trigger' data-sheet-id='" +
          this.escapeHtml(String(opts.sheetId || '')) +
          "' data-cell-id='" +
          this.escapeHtml(String(opts.cellId || '')) +
          "' data-selected='" +
          this.escapeHtml(String(selectControl.selectedValue || selectedOption)) +
          "' data-options='" +
          this.escapeHtml(encodedOptions) +
          "' onclick='event.stopPropagation(); window.__metacellsSelectFormulaOpen && window.__metacellsSelectFormulaOpen(this);' onpointerdown='event.stopPropagation();'><span class='cell-select-chevron' aria-hidden='true'>⌄</span>" +
          renderSelectOptionThumbnail(this, selectedItem, 'cell-select-thumbnail') +
          "<span class='cell-select-label'>" +
          this.escapeHtml(selectedOption) +
          "</span></button>";
      } else if (opts.attachment) {
        output.innerHTML = this.renderAttachmentValue(opts.attachment);
      } else if (opts.aiSkeleton) {
        if (aiSkeletonVariant === 'table') {
          output.innerHTML =
            "<span class='cell-ai-skeleton cell-ai-skeleton-table' aria-hidden='true'>" +
            "<span class='cell-ai-skeleton-table-row'><span class='cell-ai-skeleton-block'></span><span class='cell-ai-skeleton-block'></span><span class='cell-ai-skeleton-block'></span></span>" +
            "<span class='cell-ai-skeleton-table-row'><span class='cell-ai-skeleton-block'></span><span class='cell-ai-skeleton-block'></span><span class='cell-ai-skeleton-block'></span></span>" +
            "<span class='cell-ai-skeleton-table-row'><span class='cell-ai-skeleton-block'></span><span class='cell-ai-skeleton-block'></span><span class='cell-ai-skeleton-block'></span></span>" +
            '</span>';
        } else {
          output.innerHTML =
            "<span class='cell-ai-skeleton cell-ai-skeleton-list' aria-hidden='true'>" +
            "<span class='cell-ai-skeleton-line is-long'></span>" +
            "<span class='cell-ai-skeleton-line is-mid'></span>" +
            "<span class='cell-ai-skeleton-line is-short'></span>" +
            '</span>';
        }
      } else {
        var renderCellText = () => {
          if (opts.highlightMentions) {
            return renderMentionTokensHtml(visibleCellValue, {
              hideHiddenContext: opts.hideHiddenContextMentions === true,
            });
          }
          return opts.literal
            ? this.escapeHtml(visibleCellValue).replace(/\r\n?/g, '<br>')
            : this.renderMarkdown(visibleCellValue, {
                callRecordingControls: true,
                callRecordingUrl: callRecordingUrl,
              });
        };
        var renderManualRunIntentPrefix = () => {
          var manualRunIntentKind =
            manualRunControl && manualRunControl.visible
              ? String(manualRunControl.intentKind || '').trim()
              : '';
          if (manualRunIntentKind !== 'text') return '';
          var manualRunIntentTitle = 'AI text will be generated after Run';
          return (
            "<span class='cell-manual-run-inline-intent' title='" +
            this.escapeHtml(manualRunIntentTitle) +
            "' aria-label='" +
            this.escapeHtml(manualRunIntentTitle) +
            "'>" +
            renderAttachmentIconSvg('wand') +
            renderAttachmentIconSvg('text') +
            '</span>'
          );
        };
        if (formulaBadgeMatch) {
          output.innerHTML =
            "<span class='cell-formula-badge'>FX:" +
            this.escapeHtml(String(formulaBadgeMatch[1] || '').trim()) +
            '</span>';
        } else if (opts.confirmationRequestLink && confirmationRequestLinkHtml) {
          output.innerHTML = confirmationRequestLinkHtml;
        } else if (isProgressDisplayValue) {
          output.innerHTML =
            "<span class='cell-waiting-text'>" +
            renderCellText() +
            '</span>' +
            confirmationRequestLinkHtml +
            "<span class='cell-waiting-spinner' aria-hidden='true'>" +
            "<span class='cell-waiting-dot cell-waiting-dot-a'></span>" +
            "<span class='cell-waiting-dot cell-waiting-dot-b'></span>" +
            "<span class='cell-waiting-dot cell-waiting-dot-c'></span>" +
            "<span class='cell-waiting-dot cell-waiting-dot-d'></span>" +
            '</span>';
        } else if (isDesktopAIProviderSetupError(value, opts.errorTitle)) {
          output.innerHTML =
            "<span class='cell-billing-error-text'>AI provider setup needed</span>" +
            "<a class='cell-billing-top-up-link' href='/settings?tab=ai'>Setup AI provider</a>";
        } else if (billingTopUpPath) {
          output.innerHTML =
            "<span class='cell-billing-error-text'>Balance low</span>" +
            "<a class='cell-billing-top-up-link' href='" +
            this.escapeHtml(billingTopUpPath) +
            "'>Top up</a>";
        } else {
          output.innerHTML =
            renderManualRunIntentPrefix() +
            renderCellText() +
            confirmationRequestLinkHtml;
        }
        if (
          callRecordingUrl &&
          output.innerHTML.indexOf('cell-call-recording-control') < 0
        ) {
          output.innerHTML +=
            (output.innerHTML ? '<br><br>' : '') +
            this.renderCallRecordingControl('Audio recording', callRecordingUrl);
        }
      }
    }
    input.style.fontSize = opts.fontSize ? String(opts.fontSize) + 'px' : '';
    input.style.fontFamily = getFontFamilyCssValue(opts.fontFamily);
    input.parentElement.style.setProperty(
      '--cell-bg',
      opts.backgroundColor ? String(opts.backgroundColor) : 'var(--panel)',
    );
    input.parentElement.classList.toggle('display-numeric', !!opts.alignRight);
    input.parentElement.classList.toggle('display-align-left', opts.align === 'left');
    input.parentElement.classList.toggle('display-align-center', opts.align === 'center');
    input.parentElement.classList.toggle('display-align-right', opts.align === 'right');
    input.parentElement.classList.toggle('display-wrap', !!opts.wrapText);
    input.parentElement.classList.toggle('display-bold', !!opts.bold);
    input.parentElement.classList.toggle('display-italic', !!opts.italic);
    var borders = opts.borders || {};
    input.parentElement.classList.toggle('display-border-top', borders.top === true);
    input.parentElement.classList.toggle('display-border-right', borders.right === true);
    input.parentElement.classList.toggle('display-border-bottom', borders.bottom === true);
    input.parentElement.classList.toggle('display-border-left', borders.left === true);
    input.parentElement.classList.toggle('has-schedule', !!opts.hasSchedule);
    if (lockNode) {
      if (opts.locked === true) {
        lockNode.innerHTML =
          "<svg viewBox='0 0 24 24' aria-hidden='true' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='5' y='11' width='14' height='9' rx='2'></rect><path d='M8 11V8a4 4 0 0 1 8 0v3'></path></svg>";
        lockNode.setAttribute('title', 'Locked cell');
      } else {
        lockNode.innerHTML = '';
        lockNode.removeAttribute('title');
      }
    }
    if (scheduleNode) {
      if (opts.hasSchedule) {
        scheduleNode.innerHTML =
          "<svg viewBox='0 0 24 24' aria-hidden='true' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><rect x='3.5' y='5.5' width='17' height='15' rx='2.5'></rect><path d='M7 3.5v4'></path><path d='M17 3.5v4'></path><path d='M3.5 9.5h17'></path></svg>";
        if (opts.scheduleTitle) {
          scheduleNode.setAttribute('title', String(opts.scheduleTitle));
        } else {
          scheduleNode.removeAttribute('title');
        }
      } else {
        scheduleNode.innerHTML = '';
        scheduleNode.removeAttribute('title');
      }
    }
    if (statusNode) {
      var nextState = hasFormula ? String(opts.state || '') : '';
      var runStatus =
        opts.runStatus && typeof opts.runStatus === 'object' ? opts.runStatus : null;
      var showStatusBadge = !(
        isProgressDisplayValue ||
        (opts.aiSkeleton &&
          (nextState === getCellStatusName(CELL_STATUSES.PENDING) ||
            nextState === getCellStatusName(CELL_STATUSES.STALE)))
      );
      var title = '';
      if (runStatus && statusNode.dataset) {
        statusNode.dataset.runState = String(runStatus.state || '');
        statusNode.dataset.runReason = String(runStatus.reason || '');
        statusNode.dataset.runOwnership = String(runStatus.ownership || '');
        statusNode.dataset.runTitle = String(runStatus.title || '');
        statusNode.dataset.runDetail = String(runStatus.detail || '');
        statusNode.dataset.runAffectedCells = Array.isArray(runStatus.affectedCells)
          ? runStatus.affectedCells.join(',')
          : '';
        statusNode.dataset.runRecoverable =
          runStatus.recoverable === true ? 'true' : 'false';
        statusNode.dataset.runPrimaryAction =
          runStatus.primaryAction && runStatus.primaryAction.action
            ? String(runStatus.primaryAction.action)
            : '';
        statusNode.dataset.runPrimaryLabel =
          runStatus.primaryAction && runStatus.primaryAction.label
            ? String(runStatus.primaryAction.label)
            : '';
        if (runStatus.title) {
          statusNode.setAttribute('role', 'button');
          statusNode.setAttribute('tabindex', '0');
          statusNode.setAttribute('aria-label', String(runStatus.title));
          statusNode.removeAttribute('aria-hidden');
        }
      } else if (statusNode.dataset) {
        delete statusNode.dataset.runState;
        delete statusNode.dataset.runReason;
        delete statusNode.dataset.runOwnership;
        delete statusNode.dataset.runTitle;
        delete statusNode.dataset.runDetail;
        delete statusNode.dataset.runAffectedCells;
        delete statusNode.dataset.runRecoverable;
        delete statusNode.dataset.runPrimaryAction;
        delete statusNode.dataset.runPrimaryLabel;
        statusNode.removeAttribute('role');
        statusNode.removeAttribute('tabindex');
        statusNode.removeAttribute('aria-label');
        statusNode.setAttribute('aria-hidden', 'true');
      }
      if (opts.confirmationRequestLink && confirmationStatusLinkHtml) {
        statusNode.innerHTML = confirmationStatusLinkHtml;
        statusNode.className = 'cell-status has-request-link';
        statusNode.removeAttribute('title');
      } else if (
        showStatusBadge &&
        (nextState === getCellStatusName(CELL_STATUSES.PENDING) ||
          nextState === getCellStatusName(CELL_STATUSES.STALE))
      ) {
        title =
          (runStatus && (runStatus.detail || runStatus.title)) ||
          (nextState === getCellStatusName(CELL_STATUSES.STALE)
            ? runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_RECOMPUTE)
            : runtimeStatusText(RUNTIME_STATUS_CODES.COMPUTING));
        statusNode.innerHTML = '';
        statusNode.className =
          'cell-status' + (showStatusBadge && nextState ? ' is-' + nextState : '');
      } else if (nextState === getCellStatusName(CELL_STATUSES.FAILED)) {
        title = String(
          (runStatus && (runStatus.detail || runStatus.title)) ||
            opts.errorTitle ||
            'Error',
        );
        statusNode.innerHTML = '';
        statusNode.className =
          'cell-status' + (showStatusBadge && nextState ? ' is-' + nextState : '');
      } else {
        statusNode.innerHTML = '';
        statusNode.className =
          'cell-status' + (showStatusBadge && nextState ? ' is-' + nextState : '');
      }
      if (title) statusNode.setAttribute('title', title);
      else statusNode.removeAttribute('title');
      if (!(runStatus && runStatus.title)) {
        statusNode.removeAttribute('role');
        statusNode.removeAttribute('tabindex');
        statusNode.removeAttribute('aria-label');
        if (!statusNode.classList || !statusNode.classList.contains('has-request-link')) {
          statusNode.setAttribute('aria-hidden', 'true');
        }
      }
    }
  }

  renderAttachmentValue(attachment) {
    return renderAttachmentValue(this, attachment);
  }

  renderDownloadAttachmentLink(label, href) {
    return renderDownloadAttachmentLink(this, label, href);
  }

  buildAttachmentHref(attachment) {
    return buildAttachmentHref(this, attachment);
  }

  renderMarkdown(value, options) {
    var opts = options || {};
    var text = this.escapeHtml(value == null ? '' : value).replace(/\r\n?/g, '\n');
    var lines = text.split('\n');
    var blocks = [];

    for (var i = 0; i < lines.length; i++) {
      var header = lines[i];
      var separator = lines[i + 1];

      if (this.isMarkdownTableHeader(header, separator)) {
        var tableLines = [header];
        i += 2;
        while (i < lines.length && /\|/.test(lines[i])) {
          tableLines.push(lines[i]);
          i++;
        }
        i--;
        blocks.push(this.renderMarkdownTable(tableLines, opts));
      } else {
        blocks.push(this.renderInlineMarkdown(header, opts));
      }
    }

    var rendered = blocks.join('<br>');
    if (
      opts.callRecordingControls === true &&
      opts.callRecordingUrl &&
      rendered.indexOf('cell-call-recording-control') < 0
    ) {
      rendered +=
        (rendered ? '<br><br>' : '') +
        this.renderCallRecordingControl('Audio recording', opts.callRecordingUrl);
    }
    return rendered;
  }

  isMarkdownTableHeader(headerLine, separatorLine) {
    if (!headerLine || !separatorLine) return false;
    if (!/\|/.test(headerLine)) return false;
    return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(separatorLine);
  }

  renderMarkdownTable(lines, options) {
    var opts = options || {};
    if (!lines.length) return '';

    var headerCells = this.parseTableRow(lines[0]);
    var bodyRows = [];
    for (var i = 1; i < lines.length; i++) bodyRows.push(this.parseTableRow(lines[i]));

    var thead =
      '<thead><tr>' +
      headerCells
        .map((cell) => '<th>' + this.renderInlineMarkdown(cell, opts) + '</th>')
        .join('') +
      '</tr></thead>';
    var tbody =
      '<tbody>' +
      bodyRows
        .map((row) => {
          return (
            '<tr>' +
            row
              .map((cell) => '<td>' + this.renderInlineMarkdown(cell, opts) + '</td>')
              .join('') +
            '</tr>'
          );
        })
        .join('') +
      '</tbody>';

    return "<table class='md-table'>" + thead + tbody + '</table>';
  }

  parseTableRow(line) {
    var normalized = String(line || '').trim();
    if (normalized.charAt(0) === '|') normalized = normalized.substring(1);
    if (normalized.charAt(normalized.length - 1) === '|') {
      normalized = normalized.substring(0, normalized.length - 1);
    }
    return normalized.split('|').map(function (cell) {
      return cell.trim();
    });
  }

  renderInlineMarkdown(text, options) {
    var opts = options || {};
    var output = String(text || '');
    output = output.replace(/&lt;br\s*\/?&gt;/gi, '<br>');
    output = output.replace(/^###\s+/, '');
    output = output.replace(/^##\s+/, '');
    output = output.replace(/^#\s+/, '');
    output = output.replace(
      /\[([^\]]+)\]\((\/channel-events\/[^)\s]+)\)/g,
      (_, label, href) => this.renderInternalAttachmentLink(label, href),
    );
    if (opts.callRecordingControls === true) {
      output = output.replace(
        /\[(Audio recording)\]\(((?:https?:\/\/[^/]+)?\/channels\/voice\/recording\/[^)\s]+)\)/g,
        (_, label, href) => {
          return this.renderCallRecordingControl(label, href);
        },
      );
    }
    output = output.replace(
      /\[([^\]]+)\]\(((?:https?:\/\/|data:|blob:|\/)[^\s)]+)\)/g,
      "<a href='$2' target='_blank' rel='noopener noreferrer'>$1</a>",
    );
    output = output.replace(/`([^`]+)`/g, '<code>$1</code>');
    output = output.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    output = output.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    return output;
  }

  renderCallRecordingControl(label, href) {
    var safeHref = this.escapeHtml(String(href || ''));
    var safeLabel = this.escapeHtml(String(label || 'Audio recording'));
    if (!safeHref) return safeLabel;
    return (
      "<span class='cell-call-recording-control' data-recording-url='" +
      safeHref +
      "'>" +
      "<a class='cell-call-recording-label' href='" +
      safeHref +
      "' target='_blank' rel='noopener noreferrer'>" +
      safeLabel +
      '</a>' +
      "<span class='cell-call-recording-overlay' aria-hidden='false'>" +
      "<button type='button' class='cell-call-recording-toggle' data-recording-url='" +
      safeHref +
      "' aria-label='Play audio recording' title='Play audio recording' data-play-state='" +
      AUDIO_PLAYBACK_STATES.IDLE +
      "'>" +
      "<svg viewBox='0 0 24 24' aria-hidden='true'><polygon points='8 5 19 12 8 19 8 5'></polygon></svg>" +
      '</button>' +
      '</span>' +
      '</span>'
    );
  }

  renderInternalAttachmentLink(label, href) {
    return renderInternalAttachmentLink(this, label, href);
  }

  escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}

function getFontFamilyCssValue(fontFamily) {
  switch (String(fontFamily || 'default')) {
    case 'sans':
      return '"Trebuchet MS", "Segoe UI", sans-serif';
    case 'serif':
      return 'Georgia, "Times New Roman", serif';
    case 'mono':
      return '"SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace';
    case 'display':
      return '"Avenir Next", "Gill Sans", "Trebuchet MS", sans-serif';
    case 'default':
    default:
      return '';
  }
}
