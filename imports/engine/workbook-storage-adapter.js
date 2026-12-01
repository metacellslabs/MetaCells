import { AI_MODE } from './constants.js';
import {
  getAIResultMode,
  getAISpillPromptControlsFromMeta,
} from '../lib/ai-formula.js';
import {
  ARTIFACT_LIFECYCLES,
  CELL_STATUSES,
  getAttachmentLifecycle,
  getCellStatusName,
  normalizeCellState,
  normalizeCellStatusCode,
} from '../lib/cell-state.js';
import {
  parseWorkbookCacheRef,
} from '../api/workbook-cache/ref.js';
import { parseAttachmentSourceValue } from './attachment-source.js';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getTextValue(value) {
  return String(value == null ? '' : value);
}

function hasMeaningfulText(value) {
  return getTextValue(value).trim() !== '';
}

function getVisibleAIPrompt(rawValue, metaValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (!getAIResultMode(raw, metaValue)) return '';
  return raw.trim();
}

function shouldPreferTopLevelResolvedCell(cell, runtime) {
  if (!isPlainObject(cell) || !isPlainObject(runtime)) return false;
  var runtimeState = normalizeCellState(runtime.state, '');
  var cellState = normalizeCellState(cell.state, '');
  var runtimeStatus = normalizeCellStatusCode(runtimeState, CELL_STATUSES.EMPTY);
  var cellStatus = normalizeCellStatusCode(cellState, CELL_STATUSES.EMPTY);
  if (cellStatus !== CELL_STATUSES.RESOLVED) return false;
  if (
    runtimeStatus !== CELL_STATUSES.EMPTY &&
    runtimeStatus !== CELL_STATUSES.STALE &&
    runtimeStatus !== CELL_STATUSES.PENDING
  ) {
    return false;
  }
  return (
    hasMeaningfulText(cell.value) ||
    hasMeaningfulText(cell.displayValue) ||
    hasMeaningfulText(cell.error)
  );
}

function shouldHealLegacyStaleFormulaState(cell, runtime) {
  if (!isPlainObject(cell)) return false;
  var raw = String(cell.source || '');
  var meta = isPlainObject(cell.meta) ? cell.meta : null;
  if (!raw || !(getAIResultMode(raw, meta) || raw.charAt(0) === '=')) return false;
  if (
    normalizeCellStatusCode(cell.state, CELL_STATUSES.EMPTY) !==
    CELL_STATUSES.STALE
  ) {
    return false;
  }
  if (String((runtime && runtime.error) || cell.error || '').trim()) return false;
  var dependencySignature = String(
    runtime && runtime.dependencySignature != null
      ? runtime.dependencySignature
      : cell.dependencySignature || '',
  ).trim();
  if (dependencySignature) return false;

  var sourceVersion = Number(cell.sourceVersion) || Number(cell.version) || 0;
  var computedVersion = Number(
    runtime && runtime.computedVersion != null
      ? runtime.computedVersion
      : cell.computedVersion,
  ) || 0;
  var dependencyVersion = Number(
    runtime && runtime.dependencyVersion != null
      ? runtime.dependencyVersion
      : cell.dependencyVersion,
  ) || 0;
  if (!sourceVersion || !computedVersion || !dependencyVersion) return false;
  if (computedVersion !== sourceVersion || dependencyVersion !== sourceVersion) {
    return false;
  }

  return !!(
    hasMeaningfulText(runtime && runtime.value) ||
    hasMeaningfulText(runtime && runtime.displayValue) ||
    hasMeaningfulText(cell.value) ||
    hasMeaningfulText(cell.displayValue) ||
    hasMeaningfulText(cell.generatedBy) ||
    hasMeaningfulText(runtime && runtime.generatedBy)
  );
}

function stableSerialize(value) {
  return JSON.stringify(value == null ? null : value);
}

function hasDependencyEntryContent(entry) {
  return !!(
    entry &&
    typeof entry === 'object' &&
    ((Array.isArray(entry.cells) && entry.cells.length) ||
      (Array.isArray(entry.namedRefs) && entry.namedRefs.length) ||
      (Array.isArray(entry.channelLabels) && entry.channelLabels.length) ||
      (Array.isArray(entry.attachments) && entry.attachments.length))
  );
}

function isGeneratedResultMode(mode) {
  return mode === 'list' || mode === 'table';
}

function isDriveSearchFormulaRaw(rawValue) {
  return /^\s*=\s*(?:GOOGLE_)?DRIVE_SEARCH\s*\(/iu.test(
    String(rawValue || ''),
  );
}

function isFormulaRaw(rawValue) {
  return /^\s*=/.test(String(rawValue || ''));
}

function isActiveGeneratedCellSource(cell) {
  var sourceCell = cell && typeof cell === 'object' ? cell : null;
  if (!sourceCell) return false;
  var raw = String(sourceCell.source || '');
  if (isGeneratedResultMode(getAIResultMode(raw, sourceCell.meta))) return true;
  if (isDriveSearchFormulaRaw(raw)) return true;
  return isFormulaRaw(raw);
}

function shouldClearGeneratedCellsAfterSourceMutation(previousCell, nextCell) {
  var previous =
    previousCell && typeof previousCell === 'object' ? previousCell : null;
  var next = nextCell && typeof nextCell === 'object' ? nextCell : null;
  if (!previous || !next) return false;
  var previousMode = getAIResultMode(previous.source, previous.meta);
  var nextMode = getAIResultMode(next.source, next.meta);
  if (!isGeneratedResultMode(previousMode)) return false;
  if (previousMode !== nextMode) return true;
  if (String(previous.source || '') !== String(next.source || '')) return true;
  return false;
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value || {}));
}

function parseAttachmentSource(source) {
  var parsed = parseAttachmentSourceValue(source);
  return isPlainObject(parsed) ? parsed : null;
}

function syncTopLevelRuntimeFields(cellValue) {
  var cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return cellValue;
  var runtime = isPlainObject(cell.runtime) ? cell.runtime : null;
  if (!runtime) return cell;
  cell.value = String(runtime.value == null ? '' : runtime.value);
  cell.displayValue = String(
    runtime.displayValue == null ? cell.value || '' : runtime.displayValue,
  );
  cell.state = normalizeCellState(runtime.state, '');
  cell.error = String(runtime.error || '');
  cell.generatedBy = String(runtime.generatedBy || cell.generatedBy || '');
  cell.computedVersion = Number(runtime.computedVersion || 0);
  cell.dependencyVersion = Number(runtime.dependencyVersion || 0);
  cell.dependencySignature = String(runtime.dependencySignature || '');
  return cell;
}

function isPendingAttachmentSource(source) {
  var attachment = parseAttachmentSource(source);
  if (!attachment) return false;
  return getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING;
}

function getAttachmentErrorText(source) {
  var attachment = parseAttachmentSource(source);
  if (!attachment) return '';
  return String(attachment.error || '').trim();
}

function normalizeChannelFeedMeta(meta) {
  if (!isPlainObject(meta)) return null;
  var next = {
    filterMode: String(meta.filterMode || ''),
    decisionMode: String(meta.decisionMode || ''),
    promptTemplate: String(meta.promptTemplate || ''),
    lastDecisionAt: String(meta.lastDecisionAt || ''),
    lastEvaluatedEventId: String(meta.lastEvaluatedEventId || ''),
    lastIncludedEventId: String(meta.lastIncludedEventId || ''),
    lastValuePreview: String(meta.lastValuePreview || ''),
    lastAttributes: isPlainObject(meta.lastAttributes)
      ? deepClone(meta.lastAttributes)
      : {},
  };
  if (
    !next.filterMode &&
    !next.decisionMode &&
    !next.promptTemplate &&
    !next.lastDecisionAt &&
    !next.lastEvaluatedEventId &&
    !next.lastIncludedEventId &&
    !next.lastValuePreview &&
    !Object.keys(next.lastAttributes).length
  ) {
    return null;
  }
  return next;
}

function normalizeChannelBinding(binding) {
  if (!isPlainObject(binding)) return null;
  var id = String(binding.id || '').trim();
  var label = String(binding.label || '').trim().toLowerCase();
  var mode = String(binding.eventMode || binding.mode || '').trim().toLowerCase();
  if (!id && !label) return null;
  if (mode !== 'incoming' && mode !== 'send') return null;
  return {
    id: id,
    label: label,
    mode: mode,
    eventMode: mode,
  };
}

function normalizeSpillBlocked(value) {
  var source = isPlainObject(value) ? value : null;
  if (!source) return null;
  var cellId = String(source.cellId || '').trim().toUpperCase();
  if (!cellId) return null;
  return {
    cellId: cellId,
    rowIndex: Number(source.rowIndex) || 0,
    colIndex: Number(source.colIndex) || 0,
  };
}

function normalizeCellGraphMeta(value) {
  var source = isPlainObject(value) ? value : null;
  if (!source) return null;
  var title = String(source.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!title) return null;
  var titleSource = String(source.titleSource || '').trim().toLowerCase();
  var titleUpdatedAt = String(source.titleUpdatedAt || '').trim();
  var next = {
    title: title,
  };
  if (titleSource === 'manual' || titleSource === 'ai' || titleSource === 'fallback') {
    next.titleSource = titleSource;
  }
  if (titleUpdatedAt) {
    next.titleUpdatedAt = titleUpdatedAt;
  }
  return next;
}

function mergeCellMeta(previousMeta, metaPatch) {
  var previous = isPlainObject(previousMeta) ? deepClone(previousMeta) : {};
  var patch = isPlainObject(metaPatch) ? metaPatch : null;
  if (!patch) return Object.keys(previous).length ? previous : null;
  var next = deepClone(previous);
  if (Object.prototype.hasOwnProperty.call(patch, 'ai')) {
    var aiPatch = isPlainObject(patch.ai) ? patch.ai : null;
    var previousAi = isPlainObject(next.ai) ? deepClone(next.ai) : {};
    if (!aiPatch) {
      delete next.ai;
    } else {
      var resultMode = String((aiPatch && aiPatch.resultMode) || '')
        .trim()
        .toLowerCase();
      if (Object.prototype.hasOwnProperty.call(aiPatch, 'resultMode')) {
        if (
          resultMode === 'value' ||
          resultMode === 'list' ||
          resultMode === 'table'
        ) {
          previousAi.resultMode = resultMode;
        } else {
          delete previousAi.resultMode;
        }
      }
      if (Object.prototype.hasOwnProperty.call(aiPatch, 'search')) {
        var search = String((aiPatch && aiPatch.search) || '').trim();
        if (search) {
          previousAi.search = search;
        } else {
          delete previousAi.search;
        }
      }
      if (Object.prototype.hasOwnProperty.call(aiPatch, 'sort')) {
        var sortPatch =
          aiPatch && isPlainObject(aiPatch.sort) ? aiPatch.sort : null;
        var sortColumn = String((sortPatch && sortPatch.column) || '').trim();
        var sortDirection = String((sortPatch && sortPatch.direction) || '')
          .trim()
          .toLowerCase();
        if (
          sortColumn &&
          (sortDirection === 'asc' || sortDirection === 'desc')
        ) {
          previousAi.sort = {
            column: sortColumn,
            direction: sortDirection,
          };
        } else {
          delete previousAi.sort;
        }
      }
      if (Object.prototype.hasOwnProperty.call(aiPatch, 'filters')) {
        var filtersPatch =
          aiPatch && isPlainObject(aiPatch.filters) ? aiPatch.filters : null;
        var nextFilters = {};
        Object.keys(filtersPatch || {}).forEach(function (key) {
          var column = String(key || '').trim();
          var value = String(filtersPatch[key] == null ? '' : filtersPatch[key]).trim();
          if (!column || !value) return;
          nextFilters[column] = value;
        });
        if (Object.keys(nextFilters).length) {
          previousAi.filters = nextFilters;
        } else {
          delete previousAi.filters;
        }
      }
      if (Object.prototype.hasOwnProperty.call(aiPatch, 'providerId')) {
        var providerId = String((aiPatch && aiPatch.providerId) || '').trim();
        if (providerId) {
          previousAi.providerId = providerId;
        } else {
          delete previousAi.providerId;
        }
      }
      if (Object.prototype.hasOwnProperty.call(aiPatch, 'modelId')) {
        var modelId = String((aiPatch && aiPatch.modelId) || '').trim();
        if (modelId) {
          previousAi.modelId = modelId;
        } else {
          delete previousAi.modelId;
        }
      }
      if (Object.keys(previousAi).length) {
        next.ai = previousAi;
      } else {
        delete next.ai;
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'graph')) {
    var graphPatch = normalizeCellGraphMeta(patch.graph);
    if (graphPatch) {
      next.graph = graphPatch;
    } else {
      delete next.graph;
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'locked')) {
    if (patch.locked === true) {
      next.locked = true;
    } else {
      delete next.locked;
    }
  }
  return Object.keys(next).length ? next : null;
}

function getRawChannelLabel(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  var match = /(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/.exec(raw);
  return match && match[2] ? String(match[2] || '').trim().toLowerCase() : '';
}

function normalizeCellMeta(metaValue, previousMeta, rawValue, previousBinding) {
  var meta = isPlainObject(metaValue) ? metaValue : {};
  var aiMode = getAIResultMode(rawValue, meta);
  var locked = meta.locked === true;
  var aiControls = getAISpillPromptControlsFromMeta({ ai: meta.ai });
  var aiMeta = isPlainObject(meta.ai) ? meta.ai : null;
  var voiceMeta = isPlainObject(meta.voice) ? meta.voice : null;
  var graphMeta = normalizeCellGraphMeta(meta.graph);
  var providerId = String((aiMeta && aiMeta.providerId) || '').trim();
  var modelId = String((aiMeta && aiMeta.modelId) || '').trim();
  var callRecordingUrl = String(
    (voiceMeta && (voiceMeta.callRecordingUrl || voiceMeta.recordingUrl)) || '',
  ).trim();
  if (aiMode !== 'table' && aiMode !== 'list' && aiMode !== 'value') {
    aiMode = '';
  }
  void previousMeta;
  void previousBinding;
  if (!aiMode && !locked && !providerId && !modelId && !callRecordingUrl && !graphMeta) return null;
  var next = {};
  if (aiMode || providerId || modelId) {
    next.ai = {
      ...(aiMode ? { resultMode: aiMode } : {}),
      ...(aiControls || {}),
      ...(providerId ? { providerId: providerId } : {}),
      ...(modelId ? { modelId: modelId } : {}),
    };
  }
  if (locked) {
    next.locked = true;
  }
  if (callRecordingUrl) {
    next.voice = {
      callRecordingUrl: callRecordingUrl,
    };
  }
  if (graphMeta) {
    next.graph = graphMeta;
  }
  return next;
}

function inferCellSourceType(rawValue, metaValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  var aiMode = getAIResultMode(raw, metaValue);
  if (aiMode === 'value' || aiMode === 'list' || aiMode === 'table') {
    return 'formula';
  }
  return /^=/.test(raw) ? 'formula' : 'raw';
}

function normalizeCellPresentationValue(cellValue) {
  var cell = isPlainObject(cellValue) ? cellValue : {};
  var presentation = isPlainObject(cell.presentation) ? cell.presentation : {};
  return {
    format: String(presentation.format || cell.format || 'text'),
    align: String(presentation.align || cell.align || 'left'),
    wrapText:
      presentation.wrapText === true || (!('wrapText' in presentation) && cell.wrapText === true),
    bold: presentation.bold === true || (!('bold' in presentation) && cell.bold === true),
    italic:
      presentation.italic === true || (!('italic' in presentation) && cell.italic === true),
    decimalPlaces:
      Number.isInteger(presentation.decimalPlaces)
        ? Math.max(0, Math.min(6, presentation.decimalPlaces))
        : Number.isInteger(cell.decimalPlaces)
          ? Math.max(0, Math.min(6, cell.decimalPlaces))
          : null,
    backgroundColor: String(
      Object.prototype.hasOwnProperty.call(presentation, 'backgroundColor')
        ? presentation.backgroundColor || ''
        : cell.backgroundColor || '',
    ),
    fontFamily: String(presentation.fontFamily || cell.fontFamily || 'default'),
    fontSize: Number.isFinite(presentation.fontSize)
      ? Math.max(10, Math.min(28, Number(presentation.fontSize)))
      : Number.isFinite(cell.fontSize)
        ? Math.max(10, Math.min(28, Number(cell.fontSize)))
        : 14,
    trimDisplayValue: presentation.trimDisplayValue === true,
    borders:
      isPlainObject(presentation.borders)
        ? {
            top: presentation.borders.top === true,
            right: presentation.borders.right === true,
            bottom: presentation.borders.bottom === true,
            left: presentation.borders.left === true,
          }
        : isPlainObject(cell.borders)
          ? {
              top: cell.borders.top === true,
              right: cell.borders.right === true,
              bottom: cell.borders.bottom === true,
              left: cell.borders.left === true,
            }
          : {
              top: false,
              right: false,
              bottom: false,
              left: false,
            },
  };
}

function normalizeCellRuntimeValue(cellValue, sourceType, sourceValue) {
  var cell = isPlainObject(cellValue) ? cellValue : {};
  var runtime = isPlainObject(cell.runtime) ? cell.runtime : {};
  var raw = String(sourceValue == null ? '' : sourceValue);
  return {
    value:
      sourceType === 'formula'
        ? String(runtime.value != null ? runtime.value : cell.value || '')
        : raw,
    displayValue:
      sourceType === 'formula'
        ? String(
            runtime.displayValue != null
              ? runtime.displayValue
              : cell.displayValue != null
                ? cell.displayValue
                : '',
          )
        : raw,
    state:
      sourceType === 'formula'
        ? String(runtime.state || cell.state || getCellStatusName(CELL_STATUSES.STALE))
        : isPendingAttachmentSource(raw)
          ? getCellStatusName(CELL_STATUSES.PENDING)
          : getCellStatusName(CELL_STATUSES.RESOLVED),
    error: sourceType === 'formula' ? String(runtime.error || cell.error || '') : '',
    generatedBy: String(runtime.generatedBy || cell.generatedBy || ''),
    lastProcessedChannelEventIds: isPlainObject(
      runtime.lastProcessedChannelEventIds || cell.lastProcessedChannelEventIds,
    )
      ? deepClone(runtime.lastProcessedChannelEventIds || cell.lastProcessedChannelEventIds)
      : {},
    channelFeedMeta: normalizeChannelFeedMeta(runtime.channelFeedMeta || cell.channelFeedMeta),
    spillBlocked: normalizeSpillBlocked(runtime.spillBlocked || cell.spillBlocked),
    computedVersion: Number(runtime.computedVersion || cell.computedVersion) || 0,
    dependencyVersion: Number(runtime.dependencyVersion || cell.dependencyVersion) || 0,
    dependencySignature: String(
      runtime.dependencySignature || cell.dependencySignature || '',
    ),
  };
}

function normalizeTabs(tabs) {
  if (!Array.isArray(tabs)) return [];
  return tabs
    .filter(function (tab) {
      return tab && typeof tab.id === 'string' && typeof tab.name === 'string';
    })
    .map(function (tab) {
      return {
        id: String(tab.id),
        name: String(tab.name),
        type: tab.type === 'report' ? 'report' : 'sheet',
      };
    });
}

function normalizeWorkbook(input) {
  var workbook = isPlainObject(input) ? input : {};
  return {
    version: 1,
    tabs: normalizeTabs(workbook.tabs),
    activeTabId:
      typeof workbook.activeTabId === 'string' ? workbook.activeTabId : '',
    aiMode:
      workbook.aiMode === AI_MODE.auto ? AI_MODE.auto : AI_MODE.manual,
    namedCells: isPlainObject(workbook.namedCells)
      ? deepClone(workbook.namedCells)
      : {},
    sheets: isPlainObject(workbook.sheets) ? deepClone(workbook.sheets) : {},
    dependencyGraph: isPlainObject(workbook.dependencyGraph)
      ? deepClone(workbook.dependencyGraph)
      : {
          byCell: {},
          dependentsByCell: {},
          dependentsByNamedRef: {},
          dependentsByChannel: {},
          dependentsByAttachment: {},
          meta: {
            authoritative: false,
            version: 1,
            repairedAt: '',
          },
        },
    caches: isPlainObject(workbook.caches) ? deepClone(workbook.caches) : {},
    globals: isPlainObject(workbook.globals) ? deepClone(workbook.globals) : {},
  };
}

function makeDependencyGraphKey(sheetId, cellId) {
  return String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
}

function normalizeCellRecord(source, previousCell, metaValue) {
  var nextSource = String(source == null ? '' : source);
  var prev = isPlainObject(previousCell) ? previousCell : {};
  var mergedMeta = mergeCellMeta(prev.meta, metaValue);
  var sourceType = inferCellSourceType(nextSource, mergedMeta);
  var sourceChanged = String(prev.source || '') !== nextSource;
  var isPendingAttachment = sourceType === 'raw' && isPendingAttachmentSource(nextSource);
  var sourceVersion = Number(prev.sourceVersion) || Number(prev.version) || 0;
  if (sourceChanged) sourceVersion += 1;
  if (sourceVersion < 1) sourceVersion = 1;
  var computedVersion =
    sourceType === 'formula'
      ? sourceChanged
        ? 0
        : Number(prev.computedVersion) || 0
      : sourceVersion;
  var dependencyVersion =
    sourceType === 'formula'
      ? sourceChanged
        ? 0
        : Number(prev.dependencyVersion) || 0
      : sourceVersion;

  var presentation = normalizeCellPresentationValue(prev);
  var channelBinding = normalizeChannelBinding(prev.channelBinding);
  var runtime = normalizeCellRuntimeValue(prev, sourceType, nextSource);
  if (sourceType === 'formula' && sourceChanged) {
    runtime.state = getCellStatusName(CELL_STATUSES.STALE);
    runtime.error = '';
    runtime.value = String(prev.value || '');
    runtime.displayValue = String(
      runtime.displayValue != null ? runtime.displayValue : prev.displayValue || '',
    );
    runtime.computedVersion = 0;
    runtime.dependencyVersion = 0;
    runtime.dependencySignature = '';
    runtime.channelFeedMeta = null;
  } else if (sourceType === 'raw') {
    var attachmentError = getAttachmentErrorText(nextSource);
    runtime.state = isPendingAttachment
      ? getCellStatusName(CELL_STATUSES.PENDING)
      : attachmentError
        ? getCellStatusName(CELL_STATUSES.FAILED)
        : getCellStatusName(CELL_STATUSES.RESOLVED);
    runtime.error = attachmentError;
    runtime.value = nextSource;
    runtime.displayValue = nextSource;
    runtime.computedVersion = sourceVersion;
    runtime.dependencyVersion = sourceVersion;
    runtime.dependencySignature = '';
    runtime.channelFeedMeta = null;
  }
  var meta = normalizeCellMeta(mergedMeta, prev.meta, nextSource, channelBinding);
  return {
    source: nextSource,
    sourceType: sourceType,
    presentation: deepClone(presentation),
    runtime: deepClone(runtime),
    format: presentation.format,
    align: presentation.align,
    wrapText: presentation.wrapText,
    bold: presentation.bold,
    italic: presentation.italic,
    decimalPlaces: presentation.decimalPlaces,
    backgroundColor: presentation.backgroundColor,
    fontFamily: presentation.fontFamily,
    fontSize: presentation.fontSize,
    borders: deepClone(presentation.borders),
    value: runtime.value,
    ...(isPlainObject(prev.valuePayloadRef)
      ? { valuePayloadRef: deepClone(prev.valuePayloadRef) }
      : {}),
    displayValue: runtime.displayValue,
    displayShort: String(prev.displayShort || runtime.displayValue || ''),
    displayTruncated: prev.displayTruncated === true,
    ...(isPlainObject(prev.displayValuePayloadRef)
      ? { displayValuePayloadRef: deepClone(prev.displayValuePayloadRef) }
      : {}),
    state: runtime.state,
    generatedBy: runtime.generatedBy,
    lastProcessedChannelEventIds: deepClone(runtime.lastProcessedChannelEventIds),
    channelFeedMeta: normalizeChannelFeedMeta(runtime.channelFeedMeta),
    channelBinding: channelBinding,
    sourceVersion: sourceVersion,
    computedVersion: computedVersion,
    dependencyVersion: dependencyVersion,
    dependencySignature:
      sourceType === 'formula' && !sourceChanged
        ? String(prev.dependencySignature || '')
        : '',
    meta: meta,
    version: sourceVersion,
  };
}

export class WorkbookStorageAdapter {
  constructor(workbook, options = {}) {
    this.workbook = normalizeWorkbook(workbook);
    this.options = isPlainObject(options) ? { ...options } : {};
    if (this.options.pruneStaleGeneratedCells === true) {
      this.pruneStaleGeneratedCells();
    }
  }

  snapshot() {
    return deepClone(this.workbook);
  }

  replaceAll(nextWorkbook) {
    this.workbook = normalizeWorkbook(nextWorkbook);
    if (this.options.pruneStaleGeneratedCells === true) {
      this.pruneStaleGeneratedCells();
    }
  }

  ensureSheet(sheetId) {
    var id = String(sheetId || '');
    if (!id) return null;
    if (!isPlainObject(this.workbook.sheets[id])) {
      this.workbook.sheets[id] = {
        cells: {},
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      };
    }
    var sheet = this.workbook.sheets[id];
    if (!isPlainObject(sheet.cells)) sheet.cells = {};
    if (!isPlainObject(sheet.columnWidths)) sheet.columnWidths = {};
    if (!isPlainObject(sheet.rowHeights)) sheet.rowHeights = {};
    if (typeof sheet.reportContent !== 'string')
      sheet.reportContent = String(sheet.reportContent || '');
    return sheet;
  }

  ensureDependencyGraph() {
    if (!isPlainObject(this.workbook.dependencyGraph)) {
      this.workbook.dependencyGraph = {
        byCell: {},
        dependentsByCell: {},
        dependentsByNamedRef: {},
        dependentsByChannel: {},
        dependentsByAttachment: {},
        meta: {
          authoritative: false,
          version: 1,
          repairedAt: '',
        },
      };
    }
    if (!isPlainObject(this.workbook.dependencyGraph.byCell)) {
      this.workbook.dependencyGraph.byCell = {};
    }
    if (!isPlainObject(this.workbook.dependencyGraph.dependentsByCell)) {
      this.workbook.dependencyGraph.dependentsByCell = {};
    }
    if (!isPlainObject(this.workbook.dependencyGraph.dependentsByNamedRef)) {
      this.workbook.dependencyGraph.dependentsByNamedRef = {};
    }
    if (!isPlainObject(this.workbook.dependencyGraph.dependentsByChannel)) {
      this.workbook.dependencyGraph.dependentsByChannel = {};
    }
    if (!isPlainObject(this.workbook.dependencyGraph.dependentsByAttachment)) {
      this.workbook.dependencyGraph.dependentsByAttachment = {};
    }
    if (!isPlainObject(this.workbook.dependencyGraph.meta)) {
      this.workbook.dependencyGraph.meta = {
        authoritative: false,
        version: 1,
        repairedAt: '',
      };
    }
    return this.workbook.dependencyGraph;
  }

  markDependencyGraphAuthoritative(authoritative, reason) {
    var graph = this.ensureDependencyGraph();
    graph.meta = {
      authoritative: authoritative !== false,
      version: Number(graph.meta && graph.meta.version) || 1,
      repairedAt:
        authoritative !== false
          ? new Date().toISOString()
          : String((graph.meta && graph.meta.repairedAt) || ''),
      reason: String(reason || ''),
    };
  }

  rebuildReverseDependencyGraph() {
    var graph = this.ensureDependencyGraph();
    var dependentsByCell = {};
    var dependentsByNamedRef = {};
    var dependentsByChannel = {};
    var dependentsByAttachment = {};
    var register = function (bucket, key, sourceKey) {
      var normalizedKey = String(key || '');
      var normalizedSourceKey = String(sourceKey || '');
      if (!normalizedKey || !normalizedSourceKey) return;
      if (!Array.isArray(bucket[normalizedKey])) bucket[normalizedKey] = [];
      if (bucket[normalizedKey].indexOf(normalizedSourceKey) === -1) {
        bucket[normalizedKey].push(normalizedSourceKey);
      }
    };

    Object.keys(graph.byCell).forEach(function (sourceKey) {
      var entry = isPlainObject(graph.byCell[sourceKey])
        ? graph.byCell[sourceKey]
        : {};

      (Array.isArray(entry.cells) ? entry.cells : []).forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        register(
          dependentsByCell,
          makeDependencyGraphKey(item.sheetId, item.cellId),
          sourceKey,
        );
      });

      (Array.isArray(entry.namedRefs) ? entry.namedRefs : []).forEach(
        function (name) {
          register(dependentsByNamedRef, String(name || '').trim(), sourceKey);
        },
      );

      (Array.isArray(entry.channelLabels) ? entry.channelLabels : []).forEach(
        function (label) {
          register(dependentsByChannel, String(label || '').trim(), sourceKey);
        },
      );

      (Array.isArray(entry.attachments) ? entry.attachments : []).forEach(
        function (item) {
          if (!item || typeof item !== 'object') return;
          register(
            dependentsByAttachment,
            makeDependencyGraphKey(item.sheetId, item.cellId),
            sourceKey,
          );
        },
      );
    });

    this.listSheetIds().forEach(
      function (sheetId) {
        var ids = this.listCellIds(sheetId);
        for (var i = 0; i < ids.length; i += 1) {
          var cellId = String(ids[i] || '').toUpperCase();
          if (!cellId) continue;
          var cell = this.getCellRecord(sheetId, cellId);
          if (!cell) continue;
          var generatedBy = String(cell.generatedBy || '').toUpperCase();
          if (!generatedBy) continue;
          register(
            dependentsByCell,
            makeDependencyGraphKey(sheetId, generatedBy),
            makeDependencyGraphKey(sheetId, cellId),
          );
        }
      }.bind(this),
    );

    graph.dependentsByCell = dependentsByCell;
    graph.dependentsByNamedRef = dependentsByNamedRef;
    graph.dependentsByChannel = dependentsByChannel;
    graph.dependentsByAttachment = dependentsByAttachment;
    return graph;
  }

  listSheetIds() {
    return Object.keys(this.workbook.sheets || {});
  }

  listCellIds(sheetId) {
    var sheet = this.ensureSheet(sheetId);
    return sheet ? Object.keys(sheet.cells || {}) : [];
  }

  getCellRecord(sheetId, cellId) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return null;
    var id = String(cellId || '').toUpperCase();
    return isPlainObject(sheet.cells[id]) ? sheet.cells[id] : null;
  }

  getCellDisplayValue(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return '';
    var runtime = isPlainObject(cell.runtime) ? cell.runtime : null;
    var raw = String(cell.source || '');
    var meta = isPlainObject(cell.meta) ? cell.meta : null;
    var aiResultMode = getAIResultMode(raw, meta);
    var computedValue = this.getCellComputedValue(sheetId, cellId);
    var runtimeDisplay = runtime
      ? String(runtime.displayValue == null ? '' : runtime.displayValue)
      : '';
    if (
      aiResultMode === 'value' &&
      normalizeCellStatusCode(
        this.getCellState(sheetId, cellId),
        CELL_STATUSES.EMPTY,
      ) === CELL_STATUSES.RESOLVED &&
      hasMeaningfulText(computedValue)
    ) {
      var visiblePrompt = getVisibleAIPrompt(raw, meta);
      var normalizedRuntimeDisplay = String(runtimeDisplay || '').trim();
      var normalizedRaw = String(raw || '').trim();
      var normalizedVisiblePrompt = String(visiblePrompt || '').trim();
      if (
        !normalizedRuntimeDisplay ||
        normalizedRuntimeDisplay === normalizedRaw ||
        (normalizedVisiblePrompt &&
          normalizedRuntimeDisplay === normalizedVisiblePrompt)
      ) {
        return getTextValue(computedValue);
      }
    }
    if (shouldPreferTopLevelResolvedCell(cell, runtime)) {
      if (hasMeaningfulText(cell.displayValue)) return getTextValue(cell.displayValue);
      return getTextValue(cell.value);
    }
    if (
      runtime &&
      String(runtime.displayValue == null ? '' : runtime.displayValue) !== ''
    ) {
      return String(runtime.displayValue == null ? '' : runtime.displayValue);
    }
    return String(
      runtime && Object.prototype.hasOwnProperty.call(runtime, 'value')
        ? runtime.value
        : cell.displayValue != null
          ? cell.displayValue
          : cell.value == null
            ? ''
            : cell.value,
    );
  }

  getCellComputedValue(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return '';
    if (shouldPreferTopLevelResolvedCell(cell, cell.runtime)) {
      return getTextValue(cell.value);
    }
    if (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'value')) {
      return String(cell.runtime.value == null ? '' : cell.runtime.value);
    }
    return String(cell.value == null ? '' : cell.value);
  }

  getCellState(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return '';
    var runtime = isPlainObject(cell.runtime) ? cell.runtime : null;
    if (shouldPreferTopLevelResolvedCell(cell, cell.runtime)) {
      return getTextValue(cell.state);
    }
    if (shouldHealLegacyStaleFormulaState(cell, runtime)) {
      return getCellStatusName(CELL_STATUSES.RESOLVED);
    }
    if (runtime && Object.prototype.hasOwnProperty.call(runtime, 'state')) {
      return String(runtime.state || '');
    }
    return String(cell.state || '');
  }

  getCellError(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return '';
    if (shouldPreferTopLevelResolvedCell(cell, cell.runtime)) {
      return getTextValue(cell.error);
    }
    if (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'error')) {
      return String(cell.runtime.error || '');
    }
    return String(cell.error || '');
  }

  getCellProcessedChannelEventIds(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return {};
    if (cell.runtime && isPlainObject(cell.runtime.lastProcessedChannelEventIds)) {
      return deepClone(cell.runtime.lastProcessedChannelEventIds);
    }
    return isPlainObject(cell.lastProcessedChannelEventIds)
      ? deepClone(cell.lastProcessedChannelEventIds)
      : {};
  }

  getCellVersionInfo(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) {
      return {
        sourceVersion: 0,
        computedVersion: 0,
        dependencyVersion: 0,
        dependencySignature: '',
      };
    }
    var computedVersion = Number(
      cell.runtime && cell.runtime.computedVersion != null
        ? cell.runtime.computedVersion
        : cell.computedVersion,
    ) || 0;
    var dependencyVersion = Number(
      cell.runtime && cell.runtime.dependencyVersion != null
        ? cell.runtime.dependencyVersion
        : cell.dependencyVersion,
    ) || 0;
    var sourceVersion = Number(cell.sourceVersion) || Number(cell.version) || 0;
    var generatedBy = String(
      (cell.runtime && cell.runtime.generatedBy) || cell.generatedBy || '',
    ).trim();
    if (!sourceVersion && generatedBy) {
      sourceVersion = computedVersion || dependencyVersion || 1;
    }
    return {
      sourceVersion: sourceVersion,
      computedVersion: computedVersion,
      dependencyVersion: dependencyVersion,
      dependencySignature: String(
        cell.runtime && cell.runtime.dependencySignature != null
          ? cell.runtime.dependencySignature
          : cell.dependencySignature || '',
      ),
    };
  }

  getCellSource(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    return cell ? String(cell.source || '') : '';
  }

  getCellFormat(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    return cell && cell.presentation
      ? String(cell.presentation.format || cell.format || 'text')
      : cell
        ? String(cell.format || 'text')
        : 'text';
  }

  getCellPresentation(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    return normalizeCellPresentationValue(cell);
  }

  getCellSchedule(sheetId, cellId) {
    void sheetId;
    void cellId;
    return null;
  }

  getCellChannelBinding(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return null;
    return normalizeChannelBinding(cell.channelBinding);
  }

  getCellMeta(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    if (!cell) return null;
    return normalizeCellMeta(
      cell.meta,
      cell.meta,
      cell.source,
      cell.channelBinding,
    );
  }

  setCellSource(sheetId, cellId, value, meta) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var previous = this.getCellRecord(sheetId, id);
    var previousSnapshot = previous ? deepClone(previous) : null;
    var next = normalizeCellRecord(value, previous, meta);
    var hasExplicitGeneratedBy =
      !!(
        meta &&
        typeof meta === 'object' &&
        Object.prototype.hasOwnProperty.call(meta, 'generatedBy')
      );
    var generatedBy = hasExplicitGeneratedBy
      ? String((meta && meta.generatedBy) || '').toUpperCase()
      : '';
    if (hasExplicitGeneratedBy) {
      next.generatedBy = generatedBy;
      next.runtime.generatedBy = generatedBy;
    } else {
      var previousGeneratedBy = String((previous && previous.generatedBy) || '');
      var previousSource = String((previous && previous.source) || '');
      var nextSource = String(next.source || '');
      next.generatedBy =
        previousGeneratedBy && previousSource === nextSource ? previousGeneratedBy : '';
      next.runtime.generatedBy = next.generatedBy;
    }
    if (
      !next.source &&
      !next.generatedBy &&
      !next.meta &&
      !next.schedule &&
      !next.channelBinding &&
      String(next.format || 'text') === 'text' &&
      String(next.align || 'left') === 'left' &&
      next.wrapText !== true &&
      next.bold !== true &&
      next.italic !== true &&
      next.decimalPlaces == null &&
      String(next.backgroundColor || '') === '' &&
      String(next.fontFamily || 'default') === 'default' &&
      Number(next.fontSize || 14) === 14 &&
      (!next.borders ||
        (next.borders.top !== true &&
          next.borders.right !== true &&
          next.borders.bottom !== true &&
          next.borders.left !== true))
    ) {
      if (
        previous &&
        String(previous.source || '') !== String(next.source || '')
      ) {
        this.clearCellDependencies(sheetId, id);
      }
      if (shouldClearGeneratedCellsAfterSourceMutation(previousSnapshot, next)) {
        this.clearGeneratedCellsBySource(sheetId, id);
      }
      delete sheet.cells[id];
      return;
    }

    next.error = '';
    next.runtime.error = '';
    next.meta = normalizeCellMeta(
      mergeCellMeta(previous && previous.meta, meta),
      previous && previous.meta,
      next.source,
      next.channelBinding,
    );
    sheet.cells[id] = next;
    if (
      !previous ||
      String(previous.source || '') !== String(next.source || '')
    ) {
      this.clearCellDependencies(sheetId, id);
    }
    if (shouldClearGeneratedCellsAfterSourceMutation(previousSnapshot, next)) {
      this.clearGeneratedCellsBySource(sheetId, id);
    }
  }

  setCellMeta(sheetId, cellId, metaPatch) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var cell = this.getCellRecord(sheetId, id);
    if (!cell) {
      if (!isPlainObject(metaPatch)) return;
      cell = normalizeCellRecord('', null);
    }
    var previousSnapshot = deepClone(cell);
    cell.meta = normalizeCellMeta(
      mergeCellMeta(cell.meta, metaPatch),
      cell.meta,
      cell.source,
      cell.channelBinding,
    );
    if (
      !cell.source &&
      !cell.generatedBy &&
      !cell.channelBinding &&
      !cell.meta &&
      String(cell.format || 'text') === 'text' &&
      String(cell.align || 'left') === 'left' &&
      cell.wrapText !== true &&
      cell.bold !== true &&
      cell.italic !== true &&
      cell.decimalPlaces == null &&
      String(cell.backgroundColor || '') === '' &&
      String(cell.fontFamily || 'default') === 'default' &&
      Number(cell.fontSize || 14) === 14 &&
      (!cell.borders ||
        (cell.borders.top !== true &&
          cell.borders.right !== true &&
          cell.borders.bottom !== true &&
          cell.borders.left !== true))
    ) {
      delete sheet.cells[id];
      if (shouldClearGeneratedCellsAfterSourceMutation(previousSnapshot, cell)) {
        this.clearGeneratedCellsBySource(sheetId, id);
      }
      return;
    }
    sheet.cells[id] = cell;
    if (shouldClearGeneratedCellsAfterSourceMutation(previousSnapshot, cell)) {
      this.clearGeneratedCellsBySource(sheetId, id);
    }
  }

  setCellFormat(sheetId, cellId, format) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var nextFormat =
      [
        'text',
        'number',
        'number_0',
        'number_2',
        'percent',
        'percent_2',
        'date',
        'currency_usd',
        'currency_eur',
        'currency_gbp',
      ].indexOf(String(format || '')) >= 0
        ? String(format)
        : 'text';
    var cell = this.getCellRecord(sheetId, id);
    if (!cell) {
      if (nextFormat === 'text') return;
      cell = normalizeCellRecord('', null);
    }
    cell.format = nextFormat;
    if (!isPlainObject(cell.presentation)) {
      cell.presentation = normalizeCellPresentationValue(cell);
    }
    cell.presentation.format = nextFormat;
    if (
      !cell.source &&
      !cell.generatedBy &&
      !cell.channelBinding &&
      nextFormat === 'text' &&
      String(cell.align || 'left') === 'left' &&
      cell.wrapText !== true &&
      cell.bold !== true &&
      cell.italic !== true
    ) {
      delete sheet.cells[id];
      return;
    }
    sheet.cells[id] = cell;
  }

  setCellPresentation(sheetId, cellId, presentation) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var nextPresentation = isPlainObject(presentation) ? presentation : {};
    var cell = this.getCellRecord(sheetId, id);
    if (!cell) {
      var hasMeaningfulPresentation =
        !!normalizeChannelBinding(nextPresentation.channelBinding) ||
        String(nextPresentation.align || 'left') !== 'left' ||
        nextPresentation.wrapText === true ||
      nextPresentation.bold === true ||
      nextPresentation.italic === true ||
      nextPresentation.trimDisplayValue === true ||
      nextPresentation.decimalPlaces != null ||
      String(nextPresentation.backgroundColor || '') !== '' ||
      String(nextPresentation.fontFamily || 'default') !== 'default' ||
        (Number.isFinite(nextPresentation.fontSize) &&
          Number(nextPresentation.fontSize) !== 14) ||
        (isPlainObject(nextPresentation.borders) &&
          (nextPresentation.borders.top === true ||
            nextPresentation.borders.right === true ||
            nextPresentation.borders.bottom === true ||
            nextPresentation.borders.left === true));
      if (!hasMeaningfulPresentation) return;
      cell = normalizeCellRecord('', null);
    }
    if (!isPlainObject(cell.presentation)) {
      cell.presentation = normalizeCellPresentationValue(cell);
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'align')) {
      var nextAlign = String(nextPresentation.align || 'left');
      cell.align =
        nextAlign === 'center' || nextAlign === 'right' ? nextAlign : 'left';
      cell.presentation.align = cell.align;
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'wrapText')) {
      cell.wrapText = nextPresentation.wrapText === true;
      cell.presentation.wrapText = cell.wrapText;
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'bold')) {
      cell.bold = nextPresentation.bold === true;
      cell.presentation.bold = cell.bold;
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'italic')) {
      cell.italic = nextPresentation.italic === true;
      cell.presentation.italic = cell.italic;
    }
    if (
      Object.prototype.hasOwnProperty.call(nextPresentation, 'decimalPlaces')
    ) {
      cell.decimalPlaces = Number.isInteger(nextPresentation.decimalPlaces)
        ? Math.max(0, Math.min(6, Number(nextPresentation.decimalPlaces)))
        : null;
      cell.presentation.decimalPlaces = cell.decimalPlaces;
    }
    if (
      Object.prototype.hasOwnProperty.call(nextPresentation, 'backgroundColor')
    ) {
      cell.backgroundColor =
        typeof nextPresentation.backgroundColor === 'string'
          ? String(nextPresentation.backgroundColor)
          : '';
      cell.presentation.backgroundColor = cell.backgroundColor;
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'fontFamily')) {
      var nextFontFamily = String(nextPresentation.fontFamily || 'default');
      cell.fontFamily =
        ['default', 'serif', 'sans', 'mono', 'display'].indexOf(
          nextFontFamily,
        ) >= 0
          ? nextFontFamily
          : 'default';
      cell.presentation.fontFamily = cell.fontFamily;
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'fontSize')) {
      cell.fontSize = Number.isFinite(nextPresentation.fontSize)
        ? Math.max(10, Math.min(28, Number(nextPresentation.fontSize)))
        : 14;
      cell.presentation.fontSize = cell.fontSize;
    }
    if (
      Object.prototype.hasOwnProperty.call(nextPresentation, 'trimDisplayValue')
    ) {
      cell.presentation.trimDisplayValue = nextPresentation.trimDisplayValue === true;
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'borders')) {
      var nextBorders = isPlainObject(nextPresentation.borders)
        ? nextPresentation.borders
        : {};
      cell.borders = {
        top: nextBorders.top === true,
        right: nextBorders.right === true,
        bottom: nextBorders.bottom === true,
        left: nextBorders.left === true,
      };
      cell.presentation.borders = deepClone(cell.borders);
    }
    if (Object.prototype.hasOwnProperty.call(nextPresentation, 'channelBinding')) {
      cell.channelBinding = normalizeChannelBinding(nextPresentation.channelBinding);
    }
    if (
      !cell.source &&
      !cell.generatedBy &&
      !cell.channelBinding &&
      String(cell.format || 'text') === 'text' &&
      String(cell.align || 'left') === 'left' &&
      cell.wrapText !== true &&
      cell.bold !== true &&
      cell.italic !== true &&
      cell.presentation.trimDisplayValue !== true &&
      cell.decimalPlaces == null &&
      String(cell.backgroundColor || '') === '' &&
      String(cell.fontFamily || 'default') === 'default' &&
      Number(cell.fontSize || 14) === 14 &&
      (!cell.borders ||
        (cell.borders.top !== true &&
          cell.borders.right !== true &&
          cell.borders.bottom !== true &&
          cell.borders.left !== true))
    ) {
      delete sheet.cells[id];
      return;
    }
    sheet.cells[id] = cell;
  }

  setCellSchedule(sheetId, cellId, scheduleValue) {
    void sheetId;
    void cellId;
    void scheduleValue;
  }

  setCellChannelBinding(sheetId, cellId, bindingValue) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var binding = normalizeChannelBinding(bindingValue);
    var cell = this.getCellRecord(sheetId, id);
    if (!cell) {
      if (!binding) return;
      cell = normalizeCellRecord('', null);
    }
    cell.channelBinding = binding;
    if (
      !cell.source &&
      !cell.generatedBy &&
      !cell.channelBinding &&
      String(cell.format || 'text') === 'text' &&
      String(cell.align || 'left') === 'left' &&
      cell.wrapText !== true &&
      cell.bold !== true &&
      cell.italic !== true &&
      cell.decimalPlaces == null &&
      String(cell.backgroundColor || '') === '' &&
      String(cell.fontFamily || 'default') === 'default' &&
      Number(cell.fontSize || 14) === 14 &&
      (!cell.borders ||
        (cell.borders.top !== true &&
          cell.borders.right !== true &&
          cell.borders.bottom !== true &&
          cell.borders.left !== true))
    ) {
      delete sheet.cells[id];
      return;
    }
    sheet.cells[id] = cell;
  }

  setComputedCellValue(sheetId, cellId, value, state, errorMessage, meta) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var cell = this.getCellRecord(sheetId, id);
    if (!cell) return;
    var details = isPlainObject(meta) ? meta : {};
    if (!isPlainObject(cell.runtime)) {
      cell.runtime = normalizeCellRuntimeValue(cell, cell.sourceType, cell.source);
    }
    var nextValue = String(value == null ? '' : value);
    var nextState = String(state || getCellStatusName(CELL_STATUSES.RESOLVED));
    var nextError = String(errorMessage || '');
    var nextDisplayValue = Object.prototype.hasOwnProperty.call(details, 'displayValue')
      ? String(details.displayValue == null ? '' : details.displayValue)
      : nextValue;
    var nextSignature = Object.prototype.hasOwnProperty.call(details, 'dependencySignature')
      ? String(details.dependencySignature || '')
      : String(cell.dependencySignature || '');
    var nextSpillBlocked = Object.prototype.hasOwnProperty.call(details, 'spillBlocked')
      ? normalizeSpillBlocked(details.spillBlocked)
      : normalizeSpillBlocked(cell.runtime && cell.runtime.spillBlocked);
    var noComputedChange =
      String(cell.value || '') === nextValue &&
      String((cell.runtime && cell.runtime.displayValue) || '') === nextDisplayValue &&
      String(cell.state || '') === nextState &&
      String((cell.runtime && cell.runtime.error) || '') === nextError &&
      String(cell.dependencySignature || '') === nextSignature &&
      stableSerialize(normalizeSpillBlocked(cell.runtime && cell.runtime.spillBlocked)) ===
        stableSerialize(nextSpillBlocked);
    if (noComputedChange) {
      return;
    }
    if (String(cell.value || '') !== nextValue) {
      delete cell.valuePayloadRef;
      if (isPlainObject(cell.runtime)) delete cell.runtime.valuePayloadRef;
    }
    if (String((cell.runtime && cell.runtime.displayValue) || '') !== nextDisplayValue) {
      delete cell.displayValuePayloadRef;
      delete cell.displayShort;
      if (isPlainObject(cell.runtime)) {
        delete cell.runtime.displayValuePayloadRef;
        delete cell.runtime.displayShort;
      }
    }
    cell.value = nextValue;
    cell.runtime.value = cell.value;
    cell.runtime.displayValue = nextDisplayValue;
    cell.state = nextState;
    cell.runtime.state = cell.state;
    cell.runtime.error = nextError;
    cell.computedVersion = Math.max(1, (Number(cell.computedVersion) || 0) + 1);
    cell.runtime.computedVersion = cell.computedVersion;
    if (Object.prototype.hasOwnProperty.call(details, 'dependencySignature')) {
      if (cell.dependencySignature !== nextSignature) {
        cell.dependencyVersion = Math.max(
          1,
          (Number(cell.dependencyVersion) || 0) + 1,
        );
        cell.dependencySignature = nextSignature;
      }
    }
    cell.runtime.dependencyVersion = cell.dependencyVersion;
    cell.runtime.dependencySignature = cell.dependencySignature;
    if (Object.prototype.hasOwnProperty.call(details, 'spillBlocked')) {
      cell.spillBlocked = nextSpillBlocked;
      cell.runtime.spillBlocked = nextSpillBlocked;
    }
    syncTopLevelRuntimeFields(cell);
    sheet.cells[id] = cell;
  }

  setCellRuntimeState(sheetId, cellId, updates) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    var id = String(cellId || '').toUpperCase();
    var cell = this.getCellRecord(sheetId, id);
    if (!cell) return;
    var next = isPlainObject(updates) ? updates : {};
    if (!isPlainObject(cell.runtime)) {
      cell.runtime = normalizeCellRuntimeValue(cell, cell.sourceType, cell.source);
    }
    var currentProcessedIds = isPlainObject(cell.lastProcessedChannelEventIds)
      ? cell.lastProcessedChannelEventIds
      : {};
    var currentFeedMeta = normalizeChannelFeedMeta(cell.channelFeedMeta);
    var hasRuntimeChange = false;
    if (Object.prototype.hasOwnProperty.call(next, 'value')) {
      if (String(cell.value || '') !== String(next.value == null ? '' : next.value)) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'displayValue')) {
      if (
        String((cell.runtime && cell.runtime.displayValue) || '') !==
        String(next.displayValue == null ? '' : next.displayValue)
      ) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'state')) {
      if (String(cell.state || '') !== String(next.state || '')) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'error')) {
      if (String((cell.runtime && cell.runtime.error) || '') !== String(next.error || '')) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'lastProcessedChannelEventIds')) {
      if (
        stableSerialize(currentProcessedIds) !==
        stableSerialize(
          isPlainObject(next.lastProcessedChannelEventIds)
            ? next.lastProcessedChannelEventIds
            : {},
        )
      ) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'channelFeedMeta')) {
      if (
        stableSerialize(currentFeedMeta) !==
        stableSerialize(normalizeChannelFeedMeta(next.channelFeedMeta))
      ) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'channelBinding')) {
      if (
        stableSerialize(cell.channelBinding || null) !==
        stableSerialize(normalizeChannelBinding(next.channelBinding))
      ) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'spillBlocked')) {
      if (
        stableSerialize(normalizeSpillBlocked(cell.runtime && cell.runtime.spillBlocked)) !==
        stableSerialize(normalizeSpillBlocked(next.spillBlocked))
      ) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'computedVersion')) {
      if ((Number(cell.computedVersion) || 0) !== (Number(next.computedVersion) || 0)) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'dependencyVersion')) {
      if ((Number(cell.dependencyVersion) || 0) !== (Number(next.dependencyVersion) || 0)) {
        hasRuntimeChange = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(next, 'dependencySignature')) {
      if (String(cell.dependencySignature || '') !== String(next.dependencySignature || '')) {
        hasRuntimeChange = true;
      }
    }
    if (!hasRuntimeChange) {
      return;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'value')) {
      cell.value = String(next.value == null ? '' : next.value);
      cell.runtime.value = cell.value;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'valuePayloadRef')) {
      cell.valuePayloadRef = isPlainObject(next.valuePayloadRef)
        ? deepClone(next.valuePayloadRef)
        : null;
    } else if (Object.prototype.hasOwnProperty.call(next, 'value')) {
      delete cell.valuePayloadRef;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'displayValue')) {
      cell.runtime.displayValue = String(
        next.displayValue == null ? '' : next.displayValue,
      );
      cell.displayValue = cell.runtime.displayValue;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'displayShort')) {
      cell.displayShort = String(next.displayShort || '');
    }
    if (Object.prototype.hasOwnProperty.call(next, 'displayTruncated')) {
      cell.displayTruncated = next.displayTruncated === true;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'displayValuePayloadRef')) {
      cell.displayValuePayloadRef = isPlainObject(next.displayValuePayloadRef)
        ? deepClone(next.displayValuePayloadRef)
        : null;
    } else if (Object.prototype.hasOwnProperty.call(next, 'displayValue')) {
      delete cell.displayValuePayloadRef;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'state')) {
      cell.state = String(next.state || '');
      cell.runtime.state = cell.state;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'error')) {
      cell.runtime.error = String(next.error || '');
    }
    if (
      Object.prototype.hasOwnProperty.call(next, 'lastProcessedChannelEventIds')
    ) {
      cell.lastProcessedChannelEventIds = isPlainObject(
        next.lastProcessedChannelEventIds,
      )
        ? deepClone(next.lastProcessedChannelEventIds)
        : {};
      cell.runtime.lastProcessedChannelEventIds = deepClone(
        cell.lastProcessedChannelEventIds,
      );
    }
    if (Object.prototype.hasOwnProperty.call(next, 'channelFeedMeta')) {
      cell.channelFeedMeta = normalizeChannelFeedMeta(next.channelFeedMeta);
      cell.runtime.channelFeedMeta = normalizeChannelFeedMeta(next.channelFeedMeta);
    }
    if (Object.prototype.hasOwnProperty.call(next, 'channelBinding')) {
      cell.channelBinding = normalizeChannelBinding(next.channelBinding);
    }
    if (Object.prototype.hasOwnProperty.call(next, 'spillBlocked')) {
      cell.spillBlocked = normalizeSpillBlocked(next.spillBlocked);
      cell.runtime.spillBlocked = cell.spillBlocked;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'computedVersion')) {
      cell.computedVersion = Number(next.computedVersion) || 0;
      cell.runtime.computedVersion = cell.computedVersion;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'dependencyVersion')) {
      cell.dependencyVersion = Number(next.dependencyVersion) || 0;
      cell.runtime.dependencyVersion = cell.dependencyVersion;
    }
    if (Object.prototype.hasOwnProperty.call(next, 'dependencySignature')) {
      cell.dependencySignature = String(next.dependencySignature || '');
      cell.runtime.dependencySignature = cell.dependencySignature;
    }
    syncTopLevelRuntimeFields(cell);
    sheet.cells[id] = cell;
  }

  applyServerCellPatch(sheetId, cellId, patch) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return false;
    var id = String(cellId || '').toUpperCase();
    if (!id) return false;
    var sourcePatch = isPlainObject(patch) ? patch : {};
    if (sourcePatch.clear === true) {
      if (sheet.cells && sheet.cells[id]) {
        delete sheet.cells[id];
      }
      return true;
    }

    var existing = this.getCellRecord(sheetId, id);
    var hasSource = Object.prototype.hasOwnProperty.call(sourcePatch, 'source');
    var nextSource = hasSource
      ? String(sourcePatch.source || '')
      : String((existing && existing.source) || '');
    var generatedBy = String(sourcePatch.generatedBy || '').toUpperCase();
    var cell = existing
      ? existing
      : normalizeCellRecord(nextSource, null);

    if (hasSource && String(cell.source || '') !== nextSource) {
      cell = normalizeCellRecord(nextSource, cell);
    }
    if (generatedBy || hasSource || existing) {
      cell.generatedBy = generatedBy;
    }
    var hasValuePatch = Object.prototype.hasOwnProperty.call(sourcePatch, 'value');
    var hasDisplayValuePatch = Object.prototype.hasOwnProperty.call(
      sourcePatch,
      'displayValue',
    );
    var hasStatePatch = Object.prototype.hasOwnProperty.call(sourcePatch, 'state');
    var hasErrorPatch = Object.prototype.hasOwnProperty.call(sourcePatch, 'error');
    cell.value = String(
      hasValuePatch
        ? sourcePatch.value == null
          ? ''
          : sourcePatch.value
        : cell.value == null
          ? ''
          : cell.value,
    );
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'valuePayloadRef')) {
      cell.valuePayloadRef = isPlainObject(sourcePatch.valuePayloadRef)
        ? deepClone(sourcePatch.valuePayloadRef)
        : null;
    } else {
      delete cell.valuePayloadRef;
    }
    if (!isPlainObject(cell.runtime)) {
      cell.runtime = normalizeCellRuntimeValue(cell, cell.sourceType, cell.source);
    }
    cell.runtime.value = cell.value;
    cell.runtime.displayValue = hasDisplayValuePatch
      ? String(sourcePatch.displayValue == null ? '' : sourcePatch.displayValue)
      : hasValuePatch
        ? String(sourcePatch.value == null ? '' : sourcePatch.value)
        : String(cell.displayValue || cell.value || '');
    cell.displayValue = cell.runtime.displayValue;
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'displayShort')) {
      cell.displayShort = String(sourcePatch.displayShort || '');
    }
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'displayTruncated')) {
      cell.displayTruncated = sourcePatch.displayTruncated === true;
    }
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'displayValuePayloadRef')) {
      cell.displayValuePayloadRef = isPlainObject(sourcePatch.displayValuePayloadRef)
        ? deepClone(sourcePatch.displayValuePayloadRef)
        : null;
    } else {
      delete cell.displayValuePayloadRef;
    }
    cell.state = hasStatePatch
      ? String(sourcePatch.state || '')
      : String(cell.state || (cell.runtime && cell.runtime.state) || '');
    cell.runtime.state = cell.state;
    cell.runtime.error = hasErrorPatch
      ? String(sourcePatch.error || '')
      : String((cell.runtime && cell.runtime.error) || cell.error || '');
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'sourceVersion')) {
      cell.sourceVersion = Number(sourcePatch.sourceVersion || 0);
    }
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'computedVersion')) {
      cell.computedVersion = Number(sourcePatch.computedVersion || 0);
      cell.runtime.computedVersion = cell.computedVersion;
    }
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'dependencyVersion')) {
      cell.dependencyVersion = Number(sourcePatch.dependencyVersion || 0);
      cell.runtime.dependencyVersion = cell.dependencyVersion;
    }
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'dependencySignature')) {
      cell.dependencySignature = String(sourcePatch.dependencySignature || '');
      cell.runtime.dependencySignature = cell.dependencySignature;
    }
    if (Object.prototype.hasOwnProperty.call(sourcePatch, 'channelBinding')) {
      cell.channelBinding = normalizeChannelBinding(sourcePatch.channelBinding);
    }
    syncTopLevelRuntimeFields(cell);
    sheet.cells[id] = cell;
    return true;
  }

  getCellDependencies(sheetId, cellId) {
    var graph = this.ensureDependencyGraph();
    var key = makeDependencyGraphKey(sheetId, cellId);
    var entry = isPlainObject(graph.byCell[key]) ? graph.byCell[key] : null;
    if (!entry) {
      return {
        cells: [],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      };
    }
    return deepClone(entry);
  }

  setCellDependencies(sheetId, cellId, dependencies) {
    var graph = this.ensureDependencyGraph();
    var key = makeDependencyGraphKey(sheetId, cellId);
    var entry = isPlainObject(dependencies) ? deepClone(dependencies) : {};
    var nextEntry = {
      cells: Array.isArray(entry.cells) ? entry.cells : [],
      namedRefs: Array.isArray(entry.namedRefs) ? entry.namedRefs : [],
      channelLabels: Array.isArray(entry.channelLabels)
        ? entry.channelLabels
        : [],
      attachments: Array.isArray(entry.attachments) ? entry.attachments : [],
    };
    var currentEntry = isPlainObject(graph.byCell[key]) ? graph.byCell[key] : null;
    if (!hasDependencyEntryContent(nextEntry)) {
      if (!currentEntry) {
        return;
      }
      delete graph.byCell[key];
      this.rebuildReverseDependencyGraph();
      this.markDependencyGraphAuthoritative(false, 'source-changed');
      return;
    }
    if (stableSerialize(currentEntry || null) === stableSerialize(nextEntry)) {
      return;
    }
    graph.byCell[key] = nextEntry;
    this.rebuildReverseDependencyGraph();
  }

  clearCellDependencies(sheetId, cellId) {
    var graph = this.ensureDependencyGraph();
    var key = makeDependencyGraphKey(sheetId, cellId);
    if (!Object.prototype.hasOwnProperty.call(graph.byCell, key)) return false;
    delete graph.byCell[key];
    this.rebuildReverseDependencyGraph();
    this.markDependencyGraphAuthoritative(false, 'source-changed');
    return true;
  }

  getDependencyGraph() {
    this.rebuildReverseDependencyGraph();
    return deepClone(this.ensureDependencyGraph());
  }

  isDependencyGraphAuthoritative() {
    var graph = this.ensureDependencyGraph();
    return !!(graph.meta && graph.meta.authoritative === true);
  }

  getGeneratedCellSource(sheetId, cellId) {
    var cell = this.getCellRecord(sheetId, cellId);
    return cell ? String(cell.generatedBy || '') : '';
  }

  listGeneratedCellsBySource(sheetId, sourceCellId) {
    var source = String(sourceCellId || '').toUpperCase();
    if (!source) return [];
    var ids = this.listCellIds(sheetId);
    var result = [];
    for (var i = 0; i < ids.length; i++) {
      var cell = this.getCellRecord(sheetId, ids[i]);
      if (!cell) continue;
      if (String(cell.generatedBy || '').toUpperCase() === source)
        result.push(ids[i]);
    }
    return result;
  }

  clearGeneratedCellsBySource(sheetId, sourceCellId) {
    var queue = [String(sourceCellId || '').toUpperCase()];
    var seenSources = Object.create(null);
    var cleared = Object.create(null);
    var total = 0;

    while (queue.length) {
      var source = String(queue.shift() || '').toUpperCase();
      if (!source || seenSources[source]) continue;
      seenSources[source] = true;

      var ids = this.listGeneratedCellsBySource(sheetId, source);
      for (var i = 0; i < ids.length; i++) {
        var targetId = String(ids[i] || '').toUpperCase();
        if (!targetId) continue;
        queue.push(targetId);
        if (cleared[targetId]) continue;
        cleared[targetId] = true;
        this.setCellSource(sheetId, targetId, '', { generatedBy: '' });
        total += 1;
      }
    }

    return total;
  }

  pruneStaleGeneratedCells() {
    var total = 0;
    var changed = true;
    while (changed) {
      changed = false;
      var sheetIds = this.listSheetIds();
      for (var sheetIndex = 0; sheetIndex < sheetIds.length; sheetIndex++) {
        var sheetId = sheetIds[sheetIndex];
        var ids = this.listCellIds(sheetId);
        for (var i = 0; i < ids.length; i++) {
          var cellId = String(ids[i] || '').toUpperCase();
          var cell = this.getCellRecord(sheetId, cellId);
          var generatedBy = String((cell && cell.generatedBy) || '')
            .trim()
            .toUpperCase();
          if (!generatedBy) continue;
          if (isActiveGeneratedCellSource(this.getCellRecord(sheetId, generatedBy))) {
            continue;
          }
          this.setCellSource(sheetId, cellId, '', { generatedBy: '' });
          total += 1;
          changed = true;
        }
      }
    }
    return total;
  }

  getColumnWidth(sheetId, colIndex) {
    var sheet = this.ensureSheet(sheetId);
    var value = sheet ? parseFloat(sheet.columnWidths[String(colIndex)]) : NaN;
    return isNaN(value) ? null : value;
  }

  setColumnWidth(sheetId, colIndex, width) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    sheet.columnWidths[String(colIndex)] = String(width);
  }

  clearColumnWidth(sheetId, colIndex) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    delete sheet.columnWidths[String(colIndex)];
  }

  getRowHeight(sheetId, rowIndex) {
    var sheet = this.ensureSheet(sheetId);
    var value = sheet ? parseFloat(sheet.rowHeights[String(rowIndex)]) : NaN;
    return isNaN(value) ? null : value;
  }

  setRowHeight(sheetId, rowIndex, height) {
    var sheet = this.ensureSheet(sheetId);
    if (!sheet) return;
    sheet.rowHeights[String(rowIndex)] = String(height);
  }

  getTabs() {
    return normalizeTabs(this.workbook.tabs);
  }

  setTabs(tabs) {
    this.workbook.tabs = normalizeTabs(tabs);
  }

  getActiveTabId(defaultSheetId) {
    return String(this.workbook.activeTabId || defaultSheetId || '');
  }

  setActiveTabId(sheetId) {
    this.workbook.activeTabId = String(sheetId || '');
  }

  getAIMode() {
    return this.workbook.aiMode === AI_MODE.auto
      ? AI_MODE.auto
      : AI_MODE.manual;
  }

  setAIMode(mode) {
    this.workbook.aiMode =
      mode === AI_MODE.auto ? AI_MODE.auto : AI_MODE.manual;
  }

  getReportContent(tabId) {
    var id = String(tabId || '');
    if (!id) id = 'report';
    var sheet = this.ensureSheet(id);
    return sheet ? String(sheet.reportContent || '') : '';
  }

  setReportContent(tabId, content) {
    var id = String(tabId || '');
    if (!id) id = 'report';
    var sheet = this.ensureSheet(id);
    if (!sheet) return;
    sheet.reportContent = String(content == null ? '' : content);
  }

  getNamedCells() {
    return deepClone(this.workbook.namedCells || {});
  }

  setNamedCells(namedCells) {
    this.workbook.namedCells = isPlainObject(namedCells)
      ? deepClone(namedCells)
      : {};
  }

  getCacheValue(key) {
    if (!Object.prototype.hasOwnProperty.call(this.workbook.caches, key)) {
      if (typeof this.options.resolveCacheValueByKeySync === 'function') {
        return this.options.resolveCacheValueByKeySync(key, this.options);
      }
      return undefined;
    }
    var storedValue = this.workbook.caches[key];
    if (!parseWorkbookCacheRef(storedValue)) {
      return storedValue;
    }
    if (typeof this.options.resolveCacheRefSync === 'function') {
      return this.options.resolveCacheRefSync(storedValue, key, this.options);
    }
    return undefined;
  }

  setCacheValue(key, value) {
    var normalizedKey = String(key || '');
    var ref =
      typeof this.options.externalizeCacheValueSync === 'function'
        ? this.options.externalizeCacheValueSync(
            normalizedKey,
            value,
            this.options,
          )
        : '';
    this.workbook.caches[normalizedKey] = ref || String(value == null ? '' : value);
  }

  removeCacheValue(key) {
    if (typeof this.options.removeExternalCacheValueSync === 'function') {
      this.options.removeExternalCacheValueSync(key, this.options);
    }
    delete this.workbook.caches[String(key)];
  }

  clearSheet(sheetId) {
    delete this.workbook.sheets[String(sheetId || '')];
  }
}

export function createEmptyWorkbook() {
  return normalizeWorkbook({});
}
