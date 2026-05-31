import { AI_MODE, STORAGE_KEYS } from '../../engine/constants.js';
import { decodeStorageMap } from './storage-codec.js';
import { cloneCellRecordWithComputedValue } from './cell-record-helpers.js';
import {
  getAIResultMode,
  getAIResultModeFromMeta,
  getAISpillPromptControlsFromMeta,
} from '../../lib/ai-formula.js';
import {
  CELL_STATUSES,
  getCellStatusName,
} from '../../lib/cell-state.js';

const FORMULA_PREFIXES = {
  '=': true,
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJsonValue(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function stableSerialize(value) {
  return JSON.stringify(value == null ? null : value);
}

function normalizeCellMeta(metaValue) {
  const resultMode = getAIResultModeFromMeta(metaValue);
  const controls = getAISpillPromptControlsFromMeta(metaValue);
  const meta = isPlainObject(metaValue) ? metaValue : null;
  const locked = !!(meta && meta.locked === true);
  const aiMeta = meta && isPlainObject(meta.ai) ? meta.ai : null;
  const voiceMeta = meta && isPlainObject(meta.voice) ? meta.voice : null;
  const providerId = String((aiMeta && aiMeta.providerId) || '').trim();
  const modelId = String((aiMeta && aiMeta.modelId) || '').trim();
  const callRecordingUrl = String(
    (voiceMeta && (voiceMeta.callRecordingUrl || voiceMeta.recordingUrl)) || '',
  ).trim();
  if (!resultMode && !locked && !providerId && !modelId && !callRecordingUrl) return null;
  const next = {};
  if (resultMode || providerId || modelId) {
    next.ai = {
      ...(resultMode ? { resultMode } : {}),
      ...(controls || {}),
      ...(providerId ? { providerId } : {}),
      ...(modelId ? { modelId } : {}),
    };
  }
  if (locked) {
    next.locked = true;
  }
  if (callRecordingUrl) {
    next.voice = {
      callRecordingUrl,
    };
  }
  return next;
}

function isFormulaSource(value, metaValue) {
  if (getAIResultMode(value, metaValue)) return true;
  const source = String(value || '');
  return !!FORMULA_PREFIXES[source.charAt(0)];
}

function toBase64(value) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(value, 'utf8').toString('base64');
  }

  return btoa(unescape(encodeURIComponent(value)));
}

function fromBase64(value) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(value, 'base64').toString('utf8');
  }

  return decodeURIComponent(escape(atob(value)));
}

function encodeDynamicMapKeys(sourceValue) {
  const source = isPlainObject(sourceValue) ? sourceValue : {};
  const encoded = {};

  Object.keys(source).forEach((key) => {
    encoded[`k:${toBase64(String(key))}`] = String(source[key] ?? '');
  });

  return encoded;
}

function decodeDynamicMapKeys(sourceValue) {
  const source = isPlainObject(sourceValue) ? sourceValue : {};
  const decoded = {};

  Object.keys(source).forEach((key) => {
    if (String(key).startsWith('k:')) {
      decoded[fromBase64(String(key).slice(2))] = String(source[key] ?? '');
      return;
    }

    decoded[String(key)] = String(source[key] ?? '');
  });

  return decoded;
}

function cloneTabs(tabs) {
  if (!Array.isArray(tabs)) return [];

  return tabs
    .filter(
      (tab) =>
        tab && typeof tab.id === 'string' && typeof tab.name === 'string',
    )
    .map((tab) => ({
      id: String(tab.id),
      name: String(tab.name),
      type: tab.type === 'report' ? 'report' : 'sheet',
    }));
}

function parseJsonObject(rawValue, fallbackValue) {
  const fallback = isPlainObject(fallbackValue) ? fallbackValue : {};
  if (!rawValue) return { ...fallback };

  try {
    const parsed = JSON.parse(rawValue);
    return isPlainObject(parsed) ? parsed : { ...fallback };
  } catch (error) {
    return { ...fallback };
  }
}

function parseJsonTabs(rawValue, fallbackValue) {
  if (!rawValue) return cloneTabs(fallbackValue);

  try {
    return cloneTabs(JSON.parse(rawValue));
  } catch (error) {
    return cloneTabs(fallbackValue);
  }
}

function normalizeChannelFeedMeta(metaValue) {
  const meta = isPlainObject(metaValue) ? metaValue : null;
  if (!meta) return null;
  const next = {
    filterMode: String(meta.filterMode || ''),
    decisionMode: String(meta.decisionMode || ''),
    promptTemplate: String(meta.promptTemplate || ''),
    lastDecisionAt: String(meta.lastDecisionAt || ''),
    lastEvaluatedEventId: String(meta.lastEvaluatedEventId || ''),
    lastIncludedEventId: String(meta.lastIncludedEventId || ''),
    lastValuePreview: String(meta.lastValuePreview || ''),
    lastAttributes: isPlainObject(meta.lastAttributes)
      ? { ...meta.lastAttributes }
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

function normalizeChannelBinding(bindingValue) {
  const binding = isPlainObject(bindingValue) ? bindingValue : null;
  if (!binding) return null;
  const id = String(binding.id || '').trim();
  const label = String(binding.label || '').trim().toLowerCase();
  const mode = String(binding.eventMode || binding.mode || '').trim().toLowerCase();
  if (!id && !label) return null;
  if (mode !== 'incoming' && mode !== 'send') return null;
  return { id, label, mode, eventMode: mode };
}

function hasMeaningfulPresentation(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  return !!(
    String(cell.format || 'text') !== 'text' ||
    String(cell.align || 'left') !== 'left' ||
    cell.wrapText === true ||
    cell.bold === true ||
    cell.italic === true ||
    cell.decimalPlaces != null ||
    normalizeChannelBinding(cell.channelBinding) ||
    String(cell.backgroundColor || '') !== '' ||
    String(cell.fontFamily || 'default') !== 'default' ||
    (Number.isFinite(cell.fontSize) && Number(cell.fontSize) !== 14) ||
    (isPlainObject(cell.borders) &&
      (cell.borders.top === true ||
        cell.borders.right === true ||
        cell.borders.bottom === true ||
        cell.borders.left === true))
  );
}

function hasPersistedCellEnvelope(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  if (String(cell.source || '')) return true;
  if (String(cell.generatedBy || '')) return true;
  if (normalizeChannelBinding(cell.channelBinding)) return true;
  if (normalizeCellMeta(cell.meta)) return true;
  if (hasMeaningfulPresentation(cell)) return true;
  if (isPlainObject(cell.schedule) && Object.keys(cell.schedule).length) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'value')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'valuePayloadRef')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'displayValue')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'displayValuePayloadRef')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'displayShort')) return true;
  if (cell.displayTruncated === true) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'state')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'error')) return true;
  if (
    isPlainObject(cell.lastProcessedChannelEventIds) &&
    Object.keys(cell.lastProcessedChannelEventIds).length
  ) {
    return true;
  }
  if (normalizeChannelFeedMeta(cell.channelFeedMeta)) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'sourceVersion')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'computedVersion')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'dependencyVersion')) return true;
  if (String(cell.dependencySignature || '')) return true;
  if (Object.prototype.hasOwnProperty.call(cell, 'runtime')) return true;
  return false;
}

function createEmptySheetEntry() {
  return {
    cells: {},
    columnWidths: {},
    rowHeights: {},
    reportContent: '',
  };
}

function normalizeDependencyRefList(items, mode) {
  if (!Array.isArray(items)) return [];
  const seen = {};
  const result = [];

  items.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const sheetId = String(item.sheetId || '');
    const cellId = String(item.cellId || '').toUpperCase();
    if (!sheetId || !cellId) return;
    const key = `${sheetId}:${cellId}`;
    if (seen[key]) return;
    seen[key] = true;
    result.push(
      mode === 'attachment' ? { sheetId, cellId } : { sheetId, cellId },
    );
  });

  return result;
}

function normalizeStringList(items) {
  if (!Array.isArray(items)) return [];
  const seen = {};
  const result = [];

  items.forEach((item) => {
    const value = String(item || '').trim();
    if (!value || seen[value]) return;
    seen[value] = true;
    result.push(value);
  });

  return result;
}

function normalizeDependentKeyList(items) {
  if (!Array.isArray(items)) return [];
  const seen = {};
  const result = [];
  items.forEach((item) => {
    const value = String(item || '');
    if (!value || seen[value]) return;
    seen[value] = true;
    result.push(value);
  });
  return result;
}

function buildReverseDependencyIndexes(byCell) {
  const dependentsByCell = {};
  const dependentsByNamedRef = {};
  const dependentsByChannel = {};
  const dependentsByAttachment = {};
  const register = (bucket, key, sourceKey) => {
    const normalizedKey = String(key || '');
    const normalizedSourceKey = String(sourceKey || '');
    if (!normalizedKey || !normalizedSourceKey) return;
    if (!Array.isArray(bucket[normalizedKey])) bucket[normalizedKey] = [];
    if (bucket[normalizedKey].indexOf(normalizedSourceKey) === -1) {
      bucket[normalizedKey].push(normalizedSourceKey);
    }
  };

  Object.keys(byCell || {}).forEach((sourceKey) => {
    const entry = isPlainObject(byCell[sourceKey]) ? byCell[sourceKey] : {};
    (Array.isArray(entry.cells) ? entry.cells : []).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      register(
        dependentsByCell,
        `${String(item.sheetId || '')}:${String(item.cellId || '').toUpperCase()}`,
        sourceKey,
      );
    });
    (Array.isArray(entry.namedRefs) ? entry.namedRefs : []).forEach((name) => {
      register(dependentsByNamedRef, String(name || '').trim(), sourceKey);
    });
    (Array.isArray(entry.channelLabels) ? entry.channelLabels : []).forEach(
      (label) => {
        register(dependentsByChannel, String(label || '').trim(), sourceKey);
      },
    );
    (Array.isArray(entry.attachments) ? entry.attachments : []).forEach(
      (item) => {
        if (!item || typeof item !== 'object') return;
        register(
          dependentsByAttachment,
          `${String(item.sheetId || '')}:${String(item.cellId || '').toUpperCase()}`,
          sourceKey,
        );
      },
    );
  });

  return {
    dependentsByCell,
    dependentsByNamedRef,
    dependentsByChannel,
    dependentsByAttachment,
  };
}

function hasDependencyEntryContent(entry) {
  if (!isPlainObject(entry)) return false;
  return !!(
    (Array.isArray(entry.cells) && entry.cells.length) ||
    (Array.isArray(entry.namedRefs) && entry.namedRefs.length) ||
    (Array.isArray(entry.channelLabels) && entry.channelLabels.length) ||
    (Array.isArray(entry.attachments) && entry.attachments.length)
  );
}

function normalizeDependencyGraph(graphValue) {
  const source = isPlainObject(graphValue) ? graphValue : {};
  const byCellSource = isPlainObject(source.byCell) ? source.byCell : {};
  const byCell = {};

  Object.keys(byCellSource).forEach((cellKey) => {
    const entry = isPlainObject(byCellSource[cellKey])
      ? byCellSource[cellKey]
      : {};
    const normalizedEntry = {
      cells: normalizeDependencyRefList(entry.cells),
      namedRefs: normalizeStringList(entry.namedRefs),
      channelLabels: normalizeStringList(entry.channelLabels),
      attachments: normalizeDependencyRefList(entry.attachments, 'attachment'),
    };
    if (!hasDependencyEntryContent(normalizedEntry)) return;
    byCell[String(cellKey)] = normalizedEntry;
  });

  const reverse = buildReverseDependencyIndexes(byCell);
  return {
    byCell,
    dependentsByCell: Object.fromEntries(
      Object.keys(reverse.dependentsByCell).map((key) => [
        key,
        normalizeDependentKeyList(reverse.dependentsByCell[key]),
      ]),
    ),
    dependentsByNamedRef: Object.fromEntries(
      Object.keys(reverse.dependentsByNamedRef).map((key) => [
        key,
        normalizeDependentKeyList(reverse.dependentsByNamedRef[key]),
      ]),
    ),
    dependentsByChannel: Object.fromEntries(
      Object.keys(reverse.dependentsByChannel).map((key) => [
        key,
        normalizeDependentKeyList(reverse.dependentsByChannel[key]),
      ]),
    ),
    dependentsByAttachment: Object.fromEntries(
      Object.keys(reverse.dependentsByAttachment).map((key) => [
        key,
        normalizeDependentKeyList(reverse.dependentsByAttachment[key]),
      ]),
    ),
    meta: {
      authoritative: source.meta && source.meta.authoritative === true,
      version: 1,
      repairedAt: String((source.meta && source.meta.repairedAt) || ''),
      reason: String((source.meta && source.meta.reason) || ''),
    },
  };
}

function ensureSheetEntry(workbook, sheetId) {
  if (!isPlainObject(workbook.sheets)) workbook.sheets = {};
  if (!isPlainObject(workbook.sheets[sheetId])) {
    workbook.sheets[sheetId] = createEmptySheetEntry();
  }
  return workbook.sheets[sheetId];
}

function normalizeWorkbookSheetsShape(workbookValue) {
  const workbook = isPlainObject(workbookValue) ? workbookValue : {};
  const tabs = cloneTabs(workbook.tabs);
  const sheets = isPlainObject(workbook.sheets) ? { ...workbook.sheets } : {};

  if (isPlainObject(workbook.report) && !isPlainObject(sheets.report)) {
    sheets.report = { ...workbook.report };
  }

  const sheetTabIds = tabs
    .filter((tab) => tab && tab.type !== 'report')
    .map((tab) => String(tab.id || ''))
    .filter(Boolean);

  if (sheetTabIds.length === 1) {
    const primarySheetId = sheetTabIds[0];
    const primarySheet = isPlainObject(sheets[primarySheetId])
      ? { ...sheets[primarySheetId] }
      : null;
    if (primarySheet) {
      if (
        isPlainObject(sheets.columnWidths) &&
        !isPlainObject(primarySheet.columnWidths)
      ) {
        primarySheet.columnWidths = { ...sheets.columnWidths };
        delete sheets.columnWidths;
      }
      if (
        isPlainObject(sheets.rowHeights) &&
        !isPlainObject(primarySheet.rowHeights)
      ) {
        primarySheet.rowHeights = { ...sheets.rowHeights };
        delete sheets.rowHeights;
      }
      if (
        Object.prototype.hasOwnProperty.call(sheets, 'reportContent') &&
        typeof primarySheet.reportContent !== 'string'
      ) {
        primarySheet.reportContent = String(sheets.reportContent || '');
        delete sheets.reportContent;
      }
      sheets[primarySheetId] = primarySheet;
    }
  }

  Object.keys(sheets).forEach((sheetId) => {
    const sheetEntry = isPlainObject(sheets[sheetId])
      ? { ...sheets[sheetId] }
      : createEmptySheetEntry();
    const sourceCells = isPlainObject(sheetEntry.cells) ? sheetEntry.cells : {};
    const nextCells = {};

    Object.keys(sourceCells).forEach((cellId) => {
      const cell = isPlainObject(sourceCells[cellId]) ? sourceCells[cellId] : null;
      if (!cell) return;
      if (!hasPersistedCellEnvelope(cell)) return;
      const sourceValue = String(cell.source || '');
      const meta = normalizeCellMeta(cell.meta);
      const generatedBy = String(cell.generatedBy || '');
      const channelBinding = normalizeChannelBinding(cell.channelBinding);
      const sourceType = isFormulaSource(sourceValue, meta) ? 'formula' : 'raw';
      const fallbackValue = sourceValue
        ? String(sourceType === 'formula' ? '' : sourceValue)
        : '';
      const persistedValue = String(cell.value ?? fallbackValue);
      const persistedDisplayValue = String(
        Object.prototype.hasOwnProperty.call(cell, 'displayValue')
          ? cell.displayValue == null
            ? persistedValue
            : cell.displayValue
          : persistedValue,
      );
      const sourceVersion = Number(cell.sourceVersion) || Number(cell.version) || 1;
      const computedVersion =
        sourceType === 'formula'
          ? Number(cell.computedVersion) || 0
          : Object.prototype.hasOwnProperty.call(cell, 'computedVersion')
            ? Number(cell.computedVersion) || sourceVersion
            : sourceVersion;
      const dependencyVersion =
        sourceType === 'formula'
          ? Number(cell.dependencyVersion) || 0
          : Object.prototype.hasOwnProperty.call(cell, 'dependencyVersion')
            ? Number(cell.dependencyVersion) || sourceVersion
            : sourceVersion;

      nextCells[cellId] = {
        ...cell,
        source: sourceValue,
        sourceType,
        meta,
        value: persistedValue,
        displayValue: persistedDisplayValue,
        state: String(
          cell.state ||
            (sourceType === 'formula'
              ? getCellStatusName(CELL_STATUSES.STALE)
              : getCellStatusName(CELL_STATUSES.RESOLVED)),
        ),
        generatedBy,
        lastProcessedChannelEventIds: isPlainObject(
          cell.lastProcessedChannelEventIds,
        )
          ? { ...cell.lastProcessedChannelEventIds }
          : {},
        channelFeedMeta: normalizeChannelFeedMeta(cell.channelFeedMeta),
        channelBinding,
        sourceVersion,
        computedVersion,
        dependencyVersion,
        dependencySignature: String(cell.dependencySignature || ''),
        version: Number(cell.version) || 1,
      };
    });

    sheetEntry.cells = nextCells;
    if (!isPlainObject(sheetEntry.columnWidths)) sheetEntry.columnWidths = {};
    if (!isPlainObject(sheetEntry.rowHeights)) sheetEntry.rowHeights = {};
    if (typeof sheetEntry.reportContent !== 'string') {
      sheetEntry.reportContent = String(sheetEntry.reportContent || '');
    }
    sheets[sheetId] = sheetEntry;
  });

  return sheets;
}

function normalizeWorkbookSheetsForEncoding(workbookValue) {
  const workbook = isPlainObject(workbookValue) ? workbookValue : {};
  const tabs = cloneTabs(workbook.tabs);
  const sheets = isPlainObject(workbook.sheets) ? { ...workbook.sheets } : {};

  if (isPlainObject(workbook.report) && !isPlainObject(sheets.report)) {
    sheets.report = { ...workbook.report };
  }

  const sheetTabIds = tabs
    .filter((tab) => tab && tab.type !== 'report')
    .map((tab) => String(tab.id || ''))
    .filter(Boolean);

  if (sheetTabIds.length === 1) {
    const primarySheetId = sheetTabIds[0];
    const primarySheet = isPlainObject(sheets[primarySheetId])
      ? { ...sheets[primarySheetId] }
      : null;
    if (primarySheet) {
      if (
        isPlainObject(sheets.columnWidths) &&
        !isPlainObject(primarySheet.columnWidths)
      ) {
        primarySheet.columnWidths = { ...sheets.columnWidths };
        delete sheets.columnWidths;
      }
      if (
        isPlainObject(sheets.rowHeights) &&
        !isPlainObject(primarySheet.rowHeights)
      ) {
        primarySheet.rowHeights = { ...sheets.rowHeights };
        delete sheets.rowHeights;
      }
      if (
        Object.prototype.hasOwnProperty.call(sheets, 'reportContent') &&
        typeof primarySheet.reportContent !== 'string'
      ) {
        primarySheet.reportContent = String(sheets.reportContent || '');
        delete sheets.reportContent;
      }
      sheets[primarySheetId] = primarySheet;
    }
  }

  const nextSheets = {};
  Object.keys(sheets).forEach((sheetId) => {
    const sheetEntry = isPlainObject(sheets[sheetId]) ? sheets[sheetId] : null;
    if (!sheetEntry) return;
    const nextCells = {};
    Object.keys(sheetEntry.cells || {}).forEach((cellId) => {
      const cell = isPlainObject(sheetEntry.cells[cellId])
        ? sheetEntry.cells[cellId]
        : null;
      if (!cell) return;
      nextCells[String(cellId).toUpperCase()] = { ...cell };
    });
    nextSheets[sheetId] = {
      ...sheetEntry,
      cells: nextCells,
      columnWidths: isPlainObject(sheetEntry.columnWidths)
        ? { ...sheetEntry.columnWidths }
        : {},
      rowHeights: isPlainObject(sheetEntry.rowHeights)
        ? { ...sheetEntry.rowHeights }
        : {},
      reportContent: String(sheetEntry.reportContent || ''),
    };
  });

  return nextSheets;
}

function inferTabsFromFlatStorage(flatStorage, namedCells) {
  const source = isPlainObject(flatStorage) ? flatStorage : {};
  const tabs = [];
  const sheetIds = [];
  const reportIds = [];

  const pushUnique = (list, value) => {
    if (!value || list.indexOf(value) !== -1) return;
    list.push(value);
  };

  Object.keys(source).forEach((key) => {
    const reportMatch = /^SHEET:([^:]+):REPORT_CONTENT$/.exec(key);
    if (reportMatch) {
      pushUnique(reportIds, reportMatch[1]);
      return;
    }

    const sheetMatch =
      /^SHEET:([^:]+):(CELL:|CELL_GEN_SOURCE:|COL_WIDTH:|ROW_HEIGHT:)/.exec(
        key,
      );
    if (sheetMatch) {
      pushUnique(sheetIds, sheetMatch[1]);
    }
  });

  Object.keys(namedCells || {}).forEach((name) => {
    const ref = namedCells[name];
    if (!ref || typeof ref.sheetId !== 'string') return;
    pushUnique(sheetIds, ref.sheetId);
  });

  sheetIds.forEach((sheetId, index) => {
    tabs.push({
      id: sheetId,
      name: `Sheet ${index + 1}`,
      type: 'sheet',
    });
  });

  reportIds.forEach((sheetId, index) => {
    tabs.push({
      id: sheetId,
      name: index === 0 ? 'Report' : `Report ${index + 1}`,
      type: 'report',
    });
  });

  return tabs;
}

function buildCellRecord(source, previousCell) {
  const nextSource = String(source || '');
  const previous = isPlainObject(previousCell) ? previousCell : {};
  const nextMeta = normalizeCellMeta(previous.meta);
  const nextSourceType = isFormulaSource(nextSource, nextMeta) ? 'formula' : 'raw';
  const sourceChanged = String(previous.source || '') !== nextSource;
  const nextVersion = sourceChanged
    ? (Number(previous.version) || 0) + 1
    : Number(previous.version) || 1;
  const nextValue =
    nextSourceType === 'formula' ? String(previous.value || '') : nextSource;
  const nextDisplayValue =
    nextSourceType === 'formula'
      ? String(
          previous.runtime &&
            Object.prototype.hasOwnProperty.call(previous.runtime, 'displayValue')
            ? previous.runtime.displayValue == null
              ? previous.value || ''
              : previous.runtime.displayValue
            : Object.prototype.hasOwnProperty.call(previous, 'displayValue')
              ? previous.displayValue == null
                ? previous.value || ''
                : previous.displayValue
              : previous.value || '',
        )
      : nextSource;

  return {
    source: nextSource,
    sourceType: nextSourceType,
    meta: nextMeta,
    presentation:
      previous && previous.presentation && typeof previous.presentation === 'object'
        ? { ...previous.presentation }
        : null,
    runtime:
      previous && previous.runtime && typeof previous.runtime === 'object'
        ? { ...previous.runtime }
        : null,
    value: nextValue,
    displayValue: nextDisplayValue,
    state:
      nextSourceType === 'formula'
        ? sourceChanged
          ? getCellStatusName(CELL_STATUSES.STALE)
          : String(previous.state || getCellStatusName(CELL_STATUSES.STALE))
        : getCellStatusName(CELL_STATUSES.RESOLVED),
    generatedBy: String(previous.generatedBy || ''),
    lastProcessedChannelEventIds: isPlainObject(
      previous.lastProcessedChannelEventIds,
    )
      ? { ...previous.lastProcessedChannelEventIds }
      : {},
    channelFeedMeta:
      nextSourceType === 'formula' && !sourceChanged
        ? normalizeChannelFeedMeta(previous.channelFeedMeta)
        : null,
    channelBinding: normalizeChannelBinding(previous.channelBinding),
    sourceVersion: nextVersion,
    computedVersion:
      nextSourceType === 'formula'
        ? sourceChanged
          ? 0
          : Number(previous.computedVersion) || 0
        : nextVersion,
    dependencyVersion:
      nextSourceType === 'formula'
        ? sourceChanged
          ? 0
          : Number(previous.dependencyVersion) || 0
        : nextVersion,
    dependencySignature:
      nextSourceType === 'formula' && !sourceChanged
        ? String(previous.dependencySignature || '')
        : '',
    version: nextVersion,
  };
}

export function decodeWorkbookDocument(workbookValue) {
  const workbook = isPlainObject(workbookValue) ? workbookValue : {};

  return {
    version: 1,
    tabs: cloneTabs(workbook.tabs),
    activeTabId:
      typeof workbook.activeTabId === 'string' ? workbook.activeTabId : '',
    aiMode: workbook.aiMode === AI_MODE.auto ? AI_MODE.auto : AI_MODE.manual,
    namedCells: isPlainObject(workbook.namedCells)
      ? { ...workbook.namedCells }
      : {},
    sheets: normalizeWorkbookSheetsShape(workbook),
    dependencyGraph: normalizeDependencyGraph(workbook.dependencyGraph),
    caches: decodeDynamicMapKeys(workbook.caches),
    globals: decodeDynamicMapKeys(workbook.globals),
  };
}

export function buildWorkbookFromFlatStorage(
  flatStorage,
  previousWorkbook,
  options = {},
) {
  const source = isPlainObject(flatStorage) ? flatStorage : {};
  const previous = decodeWorkbookDocument(previousWorkbook);
  const workbook = decodeWorkbookDocument(previousWorkbook);
  const namedCells = parseJsonObject(
    source[STORAGE_KEYS.namedCells],
    previous.namedCells,
  );
  let tabs = parseJsonTabs(source[STORAGE_KEYS.tabs], previous.tabs);

  if (!tabs.length) {
    tabs = inferTabsFromFlatStorage(source, namedCells);
  }

  workbook.tabs = tabs;
  workbook.activeTabId = String(
    source[STORAGE_KEYS.activeTab] ||
      previous.activeTabId ||
      (tabs[0] && tabs[0].id) ||
      '',
  );
  workbook.aiMode =
    source[STORAGE_KEYS.aiMode] === AI_MODE.auto
      ? AI_MODE.auto
      : AI_MODE.manual;
  workbook.namedCells = namedCells;
  workbook.sheets = {};
  workbook.dependencyGraph =
    previous.dependencyGraph || normalizeDependencyGraph({});
  workbook.caches = {};
  workbook.globals = {};

  if (typeof source[STORAGE_KEYS.reportContent] !== 'undefined') {
    ensureSheetEntry(workbook, 'report').reportContent = String(
      source[STORAGE_KEYS.reportContent] || '',
    );
  }

  Object.keys(source).forEach((key) => {
    const value = String(source[key] ?? '');

    if (
      key === STORAGE_KEYS.tabs ||
      key === STORAGE_KEYS.activeTab ||
      key === STORAGE_KEYS.aiMode ||
      key === STORAGE_KEYS.namedCells ||
      key === STORAGE_KEYS.reportContent
    ) {
      return;
    }

    let match = /^SHEET:([^:]+):CELL:([A-Za-z]+[0-9]+)$/.exec(key);
    if (match) {
      const sheetId = match[1];
      const cellId = String(match[2]).toUpperCase();
      if (!value) return;
      const previousCell = previous.sheets?.[sheetId]?.cells?.[cellId];
      ensureSheetEntry(workbook, sheetId).cells[cellId] = buildCellRecord(
        value,
        previousCell,
      );
      return;
    }

    match = /^SHEET:([^:]+):CELL_GEN_SOURCE:([A-Za-z]+[0-9]+)$/.exec(key);
    if (match) {
      const sheetId = match[1];
      const cellId = String(match[2]).toUpperCase();
      if (!value) return;
      const sheetEntry = ensureSheetEntry(workbook, sheetId);
      const nextCell =
        sheetEntry.cells[cellId] ||
        buildCellRecord('', previous.sheets?.[sheetId]?.cells?.[cellId]);
      nextCell.generatedBy = String(value).toUpperCase();
      sheetEntry.cells[cellId] = nextCell;
      return;
    }

    match = /^SHEET:([^:]+):COL_WIDTH:([0-9]+)$/.exec(key);
    if (match) {
      ensureSheetEntry(workbook, match[1]).columnWidths[match[2]] = value;
      return;
    }

    match = /^SHEET:([^:]+):ROW_HEIGHT:([0-9]+)$/.exec(key);
    if (match) {
      ensureSheetEntry(workbook, match[1]).rowHeights[match[2]] = value;
      return;
    }

    match = /^SHEET:([^:]+):REPORT_CONTENT$/.exec(key);
    if (match) {
      ensureSheetEntry(workbook, match[1]).reportContent = value;
      return;
    }

    if (key.indexOf('AI_') === 0) {
      workbook.caches[key] = value;
      return;
    }

    workbook.globals[key] = value;
  });

  const computedValues = isPlainObject(options.computedValues)
    ? options.computedValues
    : null;
  const computedSheetId = String(options.activeSheetId || '');
  if (computedValues && computedSheetId) {
    const sheetEntry = ensureSheetEntry(workbook, computedSheetId);
    Object.keys(computedValues).forEach((cellId) => {
      const normalizedCellId = String(cellId).toUpperCase();
      const cell = sheetEntry.cells[normalizedCellId];
      if (!cell) return;
      sheetEntry.cells[normalizedCellId] = cloneCellRecordWithComputedValue(
        cell,
        computedValues[cellId],
      );
    });
  }

  Object.keys(workbook.sheets).forEach((sheetId) => {
    const sheetEntry = workbook.sheets[sheetId];
    if (!isPlainObject(sheetEntry)) {
      delete workbook.sheets[sheetId];
      return;
    }

    const nextCells = {};
    Object.keys(sheetEntry.cells || {}).forEach((cellId) => {
      const cell = sheetEntry.cells[cellId];
      if (!isPlainObject(cell)) return;
      const sourceValue = String(cell.source || '');
      const meta = normalizeCellMeta(cell.meta);
      const generatedBy = String(cell.generatedBy || '');
      const channelBinding = normalizeChannelBinding(cell.channelBinding);
      if (!sourceValue && !generatedBy && !channelBinding) return;
      const sourceType = isFormulaSource(sourceValue, meta) ? 'formula' : 'raw';
      const fallbackValue = sourceValue
        ? String(
            sourceType === 'formula'
              ? ''
              : sourceValue,
          )
        : '';
      const persistedValue = String(cell.value ?? fallbackValue);
      const persistedDisplayValue = String(
        Object.prototype.hasOwnProperty.call(cell, 'displayValue')
          ? cell.displayValue == null
            ? persistedValue
            : cell.displayValue
          : persistedValue,
      );
      const sourceVersion = Number(cell.sourceVersion) || Number(cell.version) || 1;
      const computedVersion =
        sourceType === 'formula'
          ? Number(cell.computedVersion) || 0
          : Object.prototype.hasOwnProperty.call(cell, 'computedVersion')
            ? Number(cell.computedVersion) || sourceVersion
            : sourceVersion;
      const dependencyVersion =
        sourceType === 'formula'
          ? Number(cell.dependencyVersion) || 0
          : Object.prototype.hasOwnProperty.call(cell, 'dependencyVersion')
            ? Number(cell.dependencyVersion) || sourceVersion
            : sourceVersion;
      nextCells[cellId] = {
        source: sourceValue,
        sourceType,
        meta,
        value: persistedValue,
        displayValue: persistedDisplayValue,
        state: String(
          cell.state ||
            (sourceType === 'formula'
              ? getCellStatusName(CELL_STATUSES.STALE)
              : getCellStatusName(CELL_STATUSES.RESOLVED)),
        ),
        generatedBy,
        lastProcessedChannelEventIds: isPlainObject(
          cell.lastProcessedChannelEventIds,
        )
          ? { ...cell.lastProcessedChannelEventIds }
          : {},
        channelFeedMeta: normalizeChannelFeedMeta(cell.channelFeedMeta),
        channelBinding,
        sourceVersion,
        computedVersion,
        dependencyVersion,
        dependencySignature: String(cell.dependencySignature || ''),
        version: Number(cell.version) || 1,
      };
    });

    sheetEntry.cells = nextCells;
    if (!isPlainObject(sheetEntry.columnWidths)) sheetEntry.columnWidths = {};
    if (!isPlainObject(sheetEntry.rowHeights)) sheetEntry.rowHeights = {};
    if (typeof sheetEntry.reportContent !== 'string')
      sheetEntry.reportContent = String(sheetEntry.reportContent || '');
  });

  if (!workbook.tabs.length) {
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  }

  if (
    !workbook.activeTabId ||
    !workbook.tabs.some((tab) => tab.id === workbook.activeTabId)
  ) {
    workbook.activeTabId = workbook.tabs[0].id;
  }

  return workbook;
}

export function flattenWorkbook(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue);
  const storage = {};

  if (workbook.tabs.length) {
    storage[STORAGE_KEYS.tabs] = JSON.stringify(workbook.tabs);
  }
  if (workbook.activeTabId) {
    storage[STORAGE_KEYS.activeTab] = workbook.activeTabId;
  }
  storage[STORAGE_KEYS.aiMode] =
    workbook.aiMode === AI_MODE.auto ? AI_MODE.auto : AI_MODE.manual;
  if (Object.keys(workbook.namedCells).length) {
    storage[STORAGE_KEYS.namedCells] = JSON.stringify(workbook.namedCells);
  }

  Object.keys(workbook.sheets).forEach((sheetId) => {
    const sheetEntry = workbook.sheets[sheetId];
    if (!isPlainObject(sheetEntry)) return;

    Object.keys(sheetEntry.cells || {}).forEach((cellId) => {
      const cell = sheetEntry.cells[cellId];
      if (!isPlainObject(cell)) return;
      const source = String(cell.source || '');
      const generatedBy = String(cell.generatedBy || '');
      if (source) {
        storage[`SHEET:${sheetId}:CELL:${String(cellId).toUpperCase()}`] =
          source;
      }
      if (generatedBy) {
        storage[
          `SHEET:${sheetId}:CELL_GEN_SOURCE:${String(cellId).toUpperCase()}`
        ] = generatedBy;
      }
    });

    Object.keys(sheetEntry.columnWidths || {}).forEach((index) => {
      const width = String(sheetEntry.columnWidths[index] ?? '');
      if (!width) return;
      storage[`SHEET:${sheetId}:COL_WIDTH:${index}`] = width;
    });

    Object.keys(sheetEntry.rowHeights || {}).forEach((index) => {
      const height = String(sheetEntry.rowHeights[index] ?? '');
      if (!height) return;
      storage[`SHEET:${sheetId}:ROW_HEIGHT:${index}`] = height;
    });

    if (sheetEntry.reportContent) {
      storage[`SHEET:${sheetId}:REPORT_CONTENT`] = String(
        sheetEntry.reportContent,
      );
      if (sheetId === 'report') {
        storage[STORAGE_KEYS.reportContent] = String(sheetEntry.reportContent);
      }
    }
  });

  Object.keys(workbook.caches).forEach((key) => {
    storage[key] = String(workbook.caches[key] ?? '');
  });

  Object.keys(workbook.globals).forEach((key) => {
    storage[key] = String(workbook.globals[key] ?? '');
  });

  return storage;
}

export function encodeWorkbookForDocument(workbookValue) {
  const workbook = isPlainObject(workbookValue) ? workbookValue : {};
  const tabs = cloneTabs(workbook.tabs);
  const activeTabId =
    typeof workbook.activeTabId === 'string' ? workbook.activeTabId : '';
  const aiMode = workbook.aiMode === AI_MODE.auto ? AI_MODE.auto : AI_MODE.manual;
  const namedCells = isPlainObject(workbook.namedCells)
    ? { ...workbook.namedCells }
    : {};

  return {
    version: 1,
    tabs,
    activeTabId,
    aiMode,
    namedCells,
    sheets: normalizeWorkbookSheetsForEncoding(workbook),
    dependencyGraph: normalizeDependencyGraph(workbook.dependencyGraph),
    caches: encodeDynamicMapKeys(
      isPlainObject(workbook.caches) ? workbook.caches : {},
    ),
    globals: encodeDynamicMapKeys(
      isPlainObject(workbook.globals) ? workbook.globals : {},
    ),
  };
}

export function buildClientWorkbookSnapshot(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue);
  const nextWorkbook = {
    version: workbook.version,
    tabs: cloneTabs(workbook.tabs),
    activeTabId: workbook.activeTabId,
    aiMode: workbook.aiMode,
    namedCells: { ...workbook.namedCells },
    sheets: {},
    dependencyGraph: normalizeDependencyGraph({}),
    caches: {},
    globals: decodeDynamicMapKeys(workbook.globals),
  };

  Object.keys(workbook.sheets || {}).forEach((sheetId) => {
    const sheet = workbook.sheets[sheetId];
    if (!isPlainObject(sheet)) return;
    const nextSheet = createEmptySheetEntry();
    nextSheet.columnWidths = isPlainObject(sheet.columnWidths)
      ? { ...sheet.columnWidths }
      : {};
    nextSheet.rowHeights = isPlainObject(sheet.rowHeights)
      ? { ...sheet.rowHeights }
      : {};
    nextSheet.reportContent = String(sheet.reportContent || '');

    Object.keys(sheet.cells || {}).forEach((cellId) => {
      const cell = isPlainObject(sheet.cells[cellId]) ? sheet.cells[cellId] : null;
      if (!cell) return;
      if (String(cell.generatedBy || '').trim()) return;
      const source = String(cell.source || '');
      const schedule = isPlainObject(cell.schedule) ? { ...cell.schedule } : null;
      const meta = normalizeCellMeta(cell.meta);
      const channelBinding = normalizeChannelBinding(cell.channelBinding);
      const hasPresentation = hasMeaningfulPresentation(cell);
      if (!source && !channelBinding && !hasPresentation && !meta) return;

      const nextCell = {
        source,
        sourceType: isFormulaSource(source, meta) ? 'formula' : 'raw',
        sourceVersion: Math.max(
          1,
          Number(cell.sourceVersion) || Number(cell.version) || 1,
        ),
      };
      nextCell.version = nextCell.sourceVersion;
      if (meta) {
        nextCell.meta = meta;
      }
      if (hasPresentation) {
        nextCell.format = String(cell.format || 'text');
        nextCell.align = String(cell.align || 'left');
        nextCell.wrapText = cell.wrapText === true;
        nextCell.bold = cell.bold === true;
        nextCell.italic = cell.italic === true;
        nextCell.decimalPlaces = Number.isInteger(cell.decimalPlaces)
          ? Math.max(0, Math.min(6, cell.decimalPlaces))
          : null;
        nextCell.backgroundColor = String(cell.backgroundColor || '');
        nextCell.fontFamily = String(cell.fontFamily || 'default');
        nextCell.fontSize = Number.isFinite(cell.fontSize)
          ? Math.max(10, Math.min(28, Number(cell.fontSize)))
          : 14;
        nextCell.borders = isPlainObject(cell.borders)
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
            };
      }
      if (schedule) {
        nextCell.schedule = schedule;
      }
      if (channelBinding) {
        nextCell.channelBinding = channelBinding;
      }
      nextSheet.cells[String(cellId).toUpperCase()] = nextCell;
    });

    nextWorkbook.sheets[sheetId] = nextSheet;
  });

  return nextWorkbook;
}

export function buildClientWorkbookPatch(workbookValue, previousWorkbookValue) {
  const previousWorkbook = buildClientWorkbookSnapshot(previousWorkbookValue);
  const nextWorkbook = buildClientWorkbookSnapshot(workbookValue);
  const patch = {};
  let hasChanges = false;

  if (stableSerialize(nextWorkbook.tabs) !== stableSerialize(previousWorkbook.tabs)) {
    patch.tabs = cloneTabs(nextWorkbook.tabs);
    hasChanges = true;
  }

  if (
    String(nextWorkbook.activeTabId || '') !==
    String(previousWorkbook.activeTabId || '')
  ) {
    patch.activeTabId = String(nextWorkbook.activeTabId || '');
    hasChanges = true;
  }

  if (String(nextWorkbook.aiMode || '') !== String(previousWorkbook.aiMode || '')) {
    patch.aiMode = String(nextWorkbook.aiMode || '');
    hasChanges = true;
  }

  if (
    stableSerialize(nextWorkbook.namedCells) !==
    stableSerialize(previousWorkbook.namedCells)
  ) {
    patch.namedCells = cloneJsonValue(nextWorkbook.namedCells || {});
    hasChanges = true;
  }

  const sheetPatchById = {};
  const sheetIds = new Set([
    ...Object.keys(previousWorkbook.sheets || {}),
    ...Object.keys(nextWorkbook.sheets || {}),
  ]);
  sheetIds.forEach((sheetId) => {
    const previousSheet =
      previousWorkbook.sheets && isPlainObject(previousWorkbook.sheets[sheetId])
        ? previousWorkbook.sheets[sheetId]
        : null;
    const nextSheet =
      nextWorkbook.sheets && isPlainObject(nextWorkbook.sheets[sheetId])
        ? nextWorkbook.sheets[sheetId]
        : null;

    if (!nextSheet && previousSheet) {
      sheetPatchById[sheetId] = { delete: true };
      hasChanges = true;
      return;
    }

    if (nextSheet && !previousSheet) {
      sheetPatchById[sheetId] = cloneJsonValue(nextSheet);
      hasChanges = true;
      return;
    }

    if (!nextSheet || !previousSheet) return;

    const sheetPatch = {};
    if (
      stableSerialize(nextSheet.columnWidths || {}) !==
      stableSerialize(previousSheet.columnWidths || {})
    ) {
      sheetPatch.columnWidths = cloneJsonValue(nextSheet.columnWidths || {});
      hasChanges = true;
    }
    if (
      stableSerialize(nextSheet.rowHeights || {}) !==
      stableSerialize(previousSheet.rowHeights || {})
    ) {
      sheetPatch.rowHeights = cloneJsonValue(nextSheet.rowHeights || {});
      hasChanges = true;
    }
    if (
      String(nextSheet.reportContent || '') !==
      String(previousSheet.reportContent || '')
    ) {
      sheetPatch.reportContent = String(nextSheet.reportContent || '');
      hasChanges = true;
    }

    const cellPatchById = {};
    const cellIds = new Set([
      ...Object.keys(previousSheet.cells || {}),
      ...Object.keys(nextSheet.cells || {}),
    ]);
    cellIds.forEach((cellId) => {
      const previousCell =
        previousSheet.cells && isPlainObject(previousSheet.cells[cellId])
          ? previousSheet.cells[cellId]
          : null;
      const nextCell =
        nextSheet.cells && isPlainObject(nextSheet.cells[cellId])
          ? nextSheet.cells[cellId]
          : null;
      if (!nextCell && previousCell) {
        cellPatchById[String(cellId || '').toUpperCase()] = null;
        hasChanges = true;
        return;
      }
      if (!nextCell) return;
      if (
        stableSerialize(nextCell) !== stableSerialize(previousCell)
      ) {
        cellPatchById[String(cellId || '').toUpperCase()] = cloneJsonValue(nextCell);
        hasChanges = true;
      }
    });
    if (Object.keys(cellPatchById).length) {
      sheetPatch.cells = cellPatchById;
    }
    if (Object.keys(sheetPatch).length) {
      sheetPatchById[sheetId] = sheetPatch;
    }
  });
  if (Object.keys(sheetPatchById).length) {
    patch.sheets = sheetPatchById;
  }

  const globalsPatch = {};
  const globalKeys = new Set([
    ...Object.keys(previousWorkbook.globals || {}),
    ...Object.keys(nextWorkbook.globals || {}),
  ]);
  globalKeys.forEach((key) => {
    const hasNext = Object.prototype.hasOwnProperty.call(
      nextWorkbook.globals || {},
      key,
    );
    const hasPrevious = Object.prototype.hasOwnProperty.call(
      previousWorkbook.globals || {},
      key,
    );
    if (!hasNext && hasPrevious) {
      globalsPatch[key] = null;
      hasChanges = true;
      return;
    }
    if (
      hasNext &&
      String(nextWorkbook.globals[key] ?? '') !==
        String((previousWorkbook.globals || {})[key] ?? '')
    ) {
      globalsPatch[key] = String(nextWorkbook.globals[key] ?? '');
      hasChanges = true;
    }
  });
  if (Object.keys(globalsPatch).length) {
    patch.globals = globalsPatch;
  }

  return {
    patch,
    hasChanges,
    nextWorkbook,
  };
}

export function applyClientWorkbookPatch(previousWorkbookValue, patchValue) {
  const previousWorkbook = buildClientWorkbookSnapshot(previousWorkbookValue);
  const patch = isPlainObject(patchValue) ? patchValue : {};
  const nextWorkbook = cloneJsonValue(previousWorkbook) || {};

  if (Array.isArray(patch.tabs)) {
    nextWorkbook.tabs = cloneTabs(patch.tabs);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'activeTabId')) {
    nextWorkbook.activeTabId = String(patch.activeTabId || '');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'aiMode')) {
    nextWorkbook.aiMode =
      String(patch.aiMode || '') === AI_MODE.auto ? AI_MODE.auto : AI_MODE.manual;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'namedCells')) {
    nextWorkbook.namedCells = isPlainObject(patch.namedCells)
      ? cloneJsonValue(patch.namedCells)
      : {};
  }

  if (!isPlainObject(nextWorkbook.sheets)) {
    nextWorkbook.sheets = {};
  }
  const sheetPatchById = isPlainObject(patch.sheets) ? patch.sheets : {};
  Object.keys(sheetPatchById).forEach((sheetId) => {
    const sheetPatch = isPlainObject(sheetPatchById[sheetId])
      ? sheetPatchById[sheetId]
      : null;
    if (!sheetPatch) return;
    if (sheetPatch.delete === true) {
      delete nextWorkbook.sheets[sheetId];
      return;
    }
    const previousSheet = isPlainObject(nextWorkbook.sheets[sheetId])
      ? nextWorkbook.sheets[sheetId]
      : createEmptySheetEntry();
    const nextSheet = {
      ...cloneJsonValue(previousSheet),
      cells: isPlainObject(previousSheet.cells)
        ? cloneJsonValue(previousSheet.cells)
        : {},
      columnWidths: isPlainObject(previousSheet.columnWidths)
        ? cloneJsonValue(previousSheet.columnWidths)
        : {},
      rowHeights: isPlainObject(previousSheet.rowHeights)
        ? cloneJsonValue(previousSheet.rowHeights)
        : {},
      reportContent: String(previousSheet.reportContent || ''),
    };
    if (Object.prototype.hasOwnProperty.call(sheetPatch, 'columnWidths')) {
      nextSheet.columnWidths = isPlainObject(sheetPatch.columnWidths)
        ? cloneJsonValue(sheetPatch.columnWidths)
        : {};
    }
    if (Object.prototype.hasOwnProperty.call(sheetPatch, 'rowHeights')) {
      nextSheet.rowHeights = isPlainObject(sheetPatch.rowHeights)
        ? cloneJsonValue(sheetPatch.rowHeights)
        : {};
    }
    if (Object.prototype.hasOwnProperty.call(sheetPatch, 'reportContent')) {
      nextSheet.reportContent = String(sheetPatch.reportContent || '');
    }
    if (isPlainObject(sheetPatch.cells)) {
      Object.keys(sheetPatch.cells).forEach((cellId) => {
        const normalizedCellId = String(cellId || '').toUpperCase();
        const cellPatch = sheetPatch.cells[cellId];
        if (cellPatch == null) {
          delete nextSheet.cells[normalizedCellId];
          return;
        }
        if (!isPlainObject(cellPatch)) return;
        nextSheet.cells[normalizedCellId] = cloneJsonValue(cellPatch);
      });
    }
    nextWorkbook.sheets[sheetId] = nextSheet;
  });

  nextWorkbook.caches = {};

  if (!isPlainObject(nextWorkbook.globals)) {
    nextWorkbook.globals = {};
  }
  if (isPlainObject(patch.globals)) {
    Object.keys(patch.globals).forEach((key) => {
      if (patch.globals[key] == null) {
        delete nextWorkbook.globals[key];
        return;
      }
      nextWorkbook.globals[key] = String(patch.globals[key] ?? '');
    });
  }

  return buildClientWorkbookSnapshot(nextWorkbook);
}

export function decodeSheetDocumentStorage(sheetDocument) {
  if (sheetDocument && isPlainObject(sheetDocument.workbook)) {
    return flattenWorkbook(sheetDocument.workbook);
  }

  return decodeStorageMap((sheetDocument && sheetDocument.storage) || {});
}
