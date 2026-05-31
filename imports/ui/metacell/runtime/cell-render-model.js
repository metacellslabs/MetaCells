import { describeCellSchedule } from '../../../lib/cell-schedule.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../../lib/cell-reference.js';
import {
  getAIResultMode,
  isExplicitAsyncAIFormula,
  isAIFormula,
  isGeneratedAIResultSource,
} from '../../../lib/ai-formula.js';
import { parseChannelSendCommand } from '../../../api/channels/commands.js';
import { getAttachmentDisplayLabel } from './attachment-render-runtime.js';
import { inferAttachmentFromFormulaRaw } from './attachment-formula-runtime.js';
import { deriveCellRunStatus } from './cell-run-status.js';
import { getManualRunControlState } from './manual-run-controls-runtime.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  getAttachmentLifecycle,
  isRuntimeDisplayProgress,
  resolveCellDisplayState,
} from './cell-ui-projection-runtime.js';
import {
  isSelectFormulaRaw,
  parseSelectDisplayValue,
} from '../../../engine/formulas/select-runtime.js';
import {
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  getCellStatusName,
  isManualRunRequiredText,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../../lib/cell-state.js';
import {
  parseSpreadsheetDateValue,
  spreadsheetSerialToDate,
  spreadsheetSerialToDateTime,
} from '../../../engine/date-values.js';

var SHEET_MENTION_REFERENCE_PATTERN = new RegExp(
  `@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var LOCAL_MENTION_REFERENCE_PATTERN = new RegExp(
  `@(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var HIDDEN_CONTEXT_MENTION_PATTERN = new RegExp(
  `@@(?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)!${CELL_REFERENCE_SOURCE}|@@${CELL_REFERENCE_SOURCE}|@@[A-Za-z_][A-Za-z0-9_]*`,
  'g',
);
var dateFormatterCache = {};
var numberFormatterCache = {};

function getCachedDateFormatter(localeKey, options) {
  var formatterOptions =
    options && typeof options === 'object'
      ? options
      : {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        };
  var cacheKey =
    String(localeKey || 'default') + '::' + JSON.stringify(formatterOptions);
  if (!dateFormatterCache[cacheKey]) {
    dateFormatterCache[cacheKey] = new Intl.DateTimeFormat(
      localeKey || undefined,
      formatterOptions,
    );
  }
  return dateFormatterCache[cacheKey];
}

function getCachedNumberFormatter(localeKey, options) {
  var cacheKey =
    String(localeKey || 'default') + '::' + JSON.stringify(options || {});
  if (!numberFormatterCache[cacheKey]) {
    numberFormatterCache[cacheKey] = new Intl.NumberFormat(
      undefined,
      options || {},
    );
  }
  return numberFormatterCache[cacheKey];
}

function parseNumericDisplayValue(value) {
  if (typeof value === 'number' && isFinite(value)) return value;
  var text = String(value == null ? '' : value).trim();
  if (!text) return null;
  var normalized = text.replace(/,/g, '');
  if (!/^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(normalized)) return null;
  var parsed = Number(normalized);
  return isFinite(parsed) ? parsed : null;
}

function parseDateDisplayValue(value) {
  var parsed = parseSpreadsheetDateValue(value);
  if (!parsed || !parsed.date) {
    var numeric = parseNumericDisplayValue(value);
    if (numeric == null) return null;
    return spreadsheetSerialToDate(numeric);
  }
  return new Date(
    parsed.date.getUTCFullYear(),
    parsed.date.getUTCMonth(),
    parsed.date.getUTCDate(),
  );
}

function parseDateTimeDisplayValue(value) {
  var parsed = parseSpreadsheetDateValue(value);
  if (parsed && parsed.date) return parsed.date;
  var numeric = parseNumericDisplayValue(value);
  if (numeric == null) return null;
  return spreadsheetSerialToDateTime(numeric);
}

function getWorkbookLocale(app) {
  var candidates = [
    app && app.workbookLocale,
    app && app.workbookSettings && app.workbookSettings.locale,
    app && app.workbook && app.workbook.settings && app.workbook.settings.locale,
  ];
  for (var i = 0; i < candidates.length; i += 1) {
    var value = String(candidates[i] || '').trim();
    if (value) return value;
  }
  return undefined;
}

export function getCellFormatMeta(app, sheetId, cellId) {
  var presentation = app.storage.getCellPresentation(sheetId, cellId);
  var format =
    presentation && presentation.format ? presentation.format : 'text';
  return {
    format: format,
    align: presentation && presentation.align ? presentation.align : 'left',
    wrapText: !!(presentation && presentation.wrapText),
    bold: !!(presentation && presentation.bold),
    italic: !!(presentation && presentation.italic),
    decimalPlaces:
      presentation && Number.isInteger(presentation.decimalPlaces)
        ? Math.max(0, Math.min(6, presentation.decimalPlaces))
        : null,
    backgroundColor:
      presentation && typeof presentation.backgroundColor === 'string'
        ? presentation.backgroundColor
        : '',
    fontFamily:
      presentation && presentation.fontFamily
        ? presentation.fontFamily
        : 'default',
    fontSize:
      presentation && Number.isFinite(presentation.fontSize)
        ? Math.max(10, Math.min(28, Number(presentation.fontSize)))
        : 14,
    trimDisplayValue: !!(presentation && presentation.trimDisplayValue),
    borders:
      presentation && presentation.borders
        ? presentation.borders
        : {
            top: false,
            right: false,
            bottom: false,
            left: false,
          },
    isNumeric:
      [
        'number',
        'number_0',
        'number_2',
        'percent',
        'percent_2',
        'currency_usd',
        'currency_eur',
        'currency_gbp',
        'date',
        'time',
        'datetime',
      ].indexOf(format) >= 0,
  };
}

function normalizeActionCellDisplayValue(value) {
  var text = String(value == null ? '' : value).trim();
  if (!text) return value;
  var normalized = text.toLowerCase();
  if (normalized === 'waiting for review') {
    return runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT);
  }
  if (normalized === 'waiting for file attachment') {
    return runtimeStatusText(RUNTIME_STATUS_CODES.ADD_FILE);
  }
  if (normalized === 'waiting for confirmation' || normalized.startsWith('waiting for confirmation (')) {
    return runtimeStatusText(RUNTIME_STATUS_CODES.CONFIRM_OR_CANCEL);
  }
  return value;
}

export function formatCellDisplay(app, sheetId, cellId, displayValue, options) {
  var opts = options || {};
  if (opts.showFormulas || opts.attachment || opts.error) return displayValue;
  var presentation = app.storage.getCellPresentation(sheetId, cellId);
  var format = app.storage.getCellFormat(sheetId, cellId);
  var shouldTrimDisplayValue = !!(presentation && presentation.trimDisplayValue);
  var decimalPlaces =
    presentation && Number.isInteger(presentation.decimalPlaces)
      ? Math.max(0, Math.min(6, presentation.decimalPlaces))
      : null;
  function maybeTrimValue(value) {
    var text = String(value == null ? '' : value);
    if (!shouldTrimDisplayValue || text.length <= 50) return text;
    return text.slice(0, 50) + '...';
  }
  if (format === 'date') {
    var dateValue = parseDateDisplayValue(displayValue);
    if (!dateValue) return maybeTrimValue(displayValue);
    return maybeTrimValue(getCachedDateFormatter(getWorkbookLocale(app), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: 'UTC',
    }).format(dateValue));
  }
  if (format === 'time' || format === 'datetime') {
    var dateTimeValue = parseDateTimeDisplayValue(displayValue);
    if (!dateTimeValue) return maybeTrimValue(displayValue);
    var dateTimeOptions =
      format === 'time'
        ? {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'UTC',
          }
        : {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'UTC',
          };
    return maybeTrimValue(
      getCachedDateFormatter(getWorkbookLocale(app), dateTimeOptions).format(
        dateTimeValue,
      ),
    );
  }
  var numericValue = parseNumericDisplayValue(displayValue);
  if (numericValue == null) return maybeTrimValue(displayValue);
  if (
    format === 'currency_usd' ||
    format === 'currency_eur' ||
    format === 'currency_gbp'
  ) {
    return maybeTrimValue(getCachedNumberFormatter('default', {
      style: 'currency',
      currency:
        format === 'currency_eur'
          ? 'EUR'
          : format === 'currency_gbp'
            ? 'GBP'
            : 'USD',
      minimumFractionDigits: decimalPlaces != null ? decimalPlaces : 2,
      maximumFractionDigits: decimalPlaces != null ? decimalPlaces : 2,
    }).format(numericValue));
  }
  if (format === 'percent' || format === 'percent_2') {
    return maybeTrimValue(getCachedNumberFormatter('default', {
      style: 'percent',
      minimumFractionDigits:
        decimalPlaces != null ? decimalPlaces : format === 'percent_2' ? 2 : 0,
      maximumFractionDigits:
        decimalPlaces != null ? decimalPlaces : format === 'percent_2' ? 2 : 0,
    }).format(numericValue));
  }
  if (format !== 'number' && format !== 'number_0' && format !== 'number_2') {
    return maybeTrimValue(displayValue);
  }
  return maybeTrimValue(getCachedNumberFormatter('default', {
    minimumFractionDigits:
      decimalPlaces != null ? decimalPlaces : format === 'number_2' ? 2 : 0,
    maximumFractionDigits:
      decimalPlaces != null
        ? decimalPlaces
        : format === 'number_0'
          ? 0
          : format === 'number_2'
            ? 2
            : 20,
  }).format(numericValue));
}

export function getAISkeletonVariant(rawValue, metaValue) {
  var mode = getAIResultMode(rawValue, metaValue);
  return mode === 'list' || mode === 'table' ? mode : 'default';
}

export function getAIResultModeToken(rawValue, metaValue) {
  return getAIResultMode(rawValue, metaValue);
}

function stripChannelMentions(text) {
  return String(text == null ? '' : text)
    .replace(/(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingShortcutMarkers(text) {
  return String(text == null ? '' : text).trim();
}

function stripHiddenContextMentions(text) {
  return String(text == null ? '' : text)
    .replace(HIDDEN_CONTEXT_MENTION_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getPromptVisibleSheetId(app) {
  if (!app) return '';
  if (typeof app.getVisibleSheetId === 'function') {
    return String(app.getVisibleSheetId() || '');
  }
  return String(app.activeSheetId || '');
}

function getPromptSheetIdByName(app, sheetName) {
  if (!app || typeof app.findSheetIdByName !== 'function') return '';
  return String(app.findSheetIdByName(sheetName) || '');
}

function readPromptMentionDisplayValue(app, sheetId, cellId) {
  if (!app || !app.storage || !sheetId || !cellId) return null;
  var normalizedCellId = normalizeCellReference(cellId);
  if (!normalizedCellId) return null;
  var storage = app.storage;
  var displayValue =
    typeof storage.getCellDisplayValue === 'function'
      ? storage.getCellDisplayValue(sheetId, normalizedCellId)
      : '';
  if (String(displayValue == null ? '' : displayValue) !== '') {
    return String(displayValue);
  }
  var computedValue =
    typeof storage.getCellComputedValue === 'function'
      ? storage.getCellComputedValue(sheetId, normalizedCellId)
      : '';
  if (String(computedValue == null ? '' : computedValue) !== '') {
    return String(computedValue);
  }
  var rawValue =
    typeof storage.getCellValue === 'function'
      ? storage.getCellValue(sheetId, normalizedCellId)
      : '';
  if (String(rawValue == null ? '' : rawValue) !== '') {
    return String(rawValue);
  }
  return null;
}

function resolveVisiblePromptMentions(app, text) {
  var source = String(text == null ? '' : text);
  if (!source || !app || !app.storage) return source;
  var visibleSheetId = getPromptVisibleSheetId(app);
  var withSheetRefs = source.replace(
    SHEET_MENTION_REFERENCE_PATTERN,
    function (match, quoted, plain, cellId) {
      var sheetId = getPromptSheetIdByName(app, quoted || plain || '');
      var value = readPromptMentionDisplayValue(app, sheetId, cellId);
      return value == null ? match : value;
    },
  );
  return withSheetRefs.replace(LOCAL_MENTION_REFERENCE_PATTERN, function (
    match,
    cellId,
  ) {
    var value = readPromptMentionDisplayValue(app, visibleSheetId, cellId);
    return value == null ? match : value;
  });
}

function splitFormulaArgsForDisplay(argsText) {
  var source = String(argsText || '');
  var args = [];
  var current = '';
  var depth = 0;
  var quote = '';
  for (var i = 0; i < source.length; i += 1) {
    var ch = source.charAt(i);
    var prev = i > 0 ? source.charAt(i - 1) : '';
    if (quote) {
      current += ch;
      if (ch === quote && prev !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth > 0) depth -= 1;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  args.push(current.trim());
  return args;
}

function unquoteFormulaStringForDisplay(value) {
  var text = String(value == null ? '' : value).trim();
  if (text.length < 2) return text;
  var quote = text.charAt(0);
  if ((quote !== '"' && quote !== "'") || text.charAt(text.length - 1) !== quote) {
    return text;
  }
  var inner = text.slice(1, -1);
  if (quote === '"') {
    try {
      return JSON.parse(text);
    } catch (_error) {}
  }
  return inner
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function getVisibleMediaFormulaPrompt(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  var match = /^=\s*(IMAGE|VIDEO)\s*\(([\s\S]*)\)\s*$/i.exec(raw);
  if (!match) return '';
  var args =
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.splitFormulaArgumentList === 'function'
      ? app.formulaEngine.splitFormulaArgumentList(String(match[2] || ''))
      : splitFormulaArgsForDisplay(String(match[2] || ''));
  var firstArg = unquoteFormulaStringForDisplay(args[0] || '');
  if (!firstArg) return '';
  return resolveVisiblePromptMentions(app, firstArg);
}

export function getVisibleAIFormulaPrompt(app, rawValue, metaValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (!raw) return '';
  var mediaPrompt = getVisibleMediaFormulaPrompt(app, raw);
  if (mediaPrompt) return mediaPrompt;
  var mode = getAIResultMode(raw, metaValue);
  if (mode === 'value' || mode === 'list' || mode === 'table') {
    var visiblePrompt = stripHiddenContextMentions(
      stripChannelMentions(stripLeadingShortcutMarkers(raw)),
    );
    return resolveVisiblePromptMentions(app, visiblePrompt);
  }
  return '';
}

export function shouldHighlightEmptyMentionedCell(app, sheetId, cellId, rawValue) {
  if (
    !app ||
    !app.storage ||
    typeof app.storage.getDependencyGraph !== 'function' ||
    typeof app.storage.getCellValue !== 'function'
  ) {
    return false;
  }
  if (String(rawValue == null ? '' : rawValue).trim() !== '') return false;
  var graph = app.storage.getDependencyGraph();
  var key = String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
  var dependents =
    graph &&
    graph.dependentsByCell &&
    Array.isArray(graph.dependentsByCell[key])
      ? graph.dependentsByCell[key]
      : [];
  if (!dependents.length) return false;
  for (var i = 0; i < dependents.length; i++) {
    var dependentKey = String(dependents[i] || '');
    if (!dependentKey) continue;
    var separatorIndex = dependentKey.indexOf(':');
    if (separatorIndex < 0) continue;
    var dependentSheetId = dependentKey.slice(0, separatorIndex);
    var dependentCellId = dependentKey.slice(separatorIndex + 1).toUpperCase();
    if (!dependentSheetId || !dependentCellId) continue;
    var dependentRaw = String(
      app.storage.getCellValue(dependentSheetId, dependentCellId) || '',
    );
    if (dependentRaw.indexOf('@') >= 0) {
      return true;
    }
  }
  return false;
}

export function getEmptyNamedCellDisplayName(app, sheetId, cellId, rawValue) {
  if (
    !app ||
    !app.storage ||
    String(rawValue == null ? '' : rawValue).trim() !== ''
  ) {
    return '';
  }
  var targetSheetId = String(sheetId || '');
  var targetCellId = String(cellId || '').toUpperCase();
  if (!targetSheetId || !targetCellId) return '';
  if (typeof app.storage.getCellNameFor === 'function') {
    return String(
      app.storage.getCellNameFor(targetSheetId, targetCellId) || '',
    ).trim();
  }
  if (typeof app.storage.readNamedCells !== 'function') return '';
  var namedCells = app.storage.readNamedCells();
  for (var name in namedCells) {
    if (!Object.prototype.hasOwnProperty.call(namedCells, name)) continue;
    var ref = namedCells[name];
    if (!ref || String(ref.sheetId || '') !== targetSheetId) continue;
    if (String(ref.cellId || '').toUpperCase() === targetCellId) {
      return String(name || '').trim();
    }
    if (String(ref.startCellId || '').toUpperCase() === targetCellId) {
      return String(name || '').trim();
    }
  }
  return '';
}

export function resolveRenderableAttachment(
  app,
  rawValue,
  computedValue,
  displayValue,
) {
  if (!app || typeof app.parseAttachmentSource !== 'function') return null;
  var rawAttachment = app.parseAttachmentSource(rawValue);
  if (rawAttachment) return rawAttachment;
  if (String(rawValue == null ? '' : rawValue).trim() === '') return null;
  return (
    app.parseAttachmentSource(computedValue) ||
    app.parseAttachmentSource(displayValue)
  );
}

export function shouldShowRawFormulaInFormulaView(rawValue, showFormulas) {
  if (showFormulas !== true) return false;
  return /^\s*=\s*(IMAGE|VIDEO|PDF|XLS|XSL|FILE|DRIVE_FILE|GOOGLE_DRIVE_FILE)\s*\(/i.test(
    String(rawValue || ''),
  );
}

function resolveFormulaAttachmentForRender(app, rawValue, computedValue, displayValue) {
  var parsedAttachment = resolveRenderableAttachment(
    app,
    rawValue,
    computedValue,
    displayValue,
  );
  var inferredAttachment = inferAttachmentPreviewFromFormulaRaw(rawValue);
  if (!parsedAttachment) return inferredAttachment;
  if (!inferredAttachment) return parsedAttachment;
  return {
    ...inferredAttachment,
    ...parsedAttachment,
    name: String(
      parsedAttachment.name || inferredAttachment.name || 'Attached file',
    ),
    type: String(
      parsedAttachment.type || inferredAttachment.type || 'application/octet-stream',
    ),
  };
}

export function isChannelSendCommandRaw(rawValue) {
  return !!parseChannelSendCommand(rawValue);
}

export function isAISpillSourceRaw(rawValue, metaValue) {
  return isGeneratedAIResultSource(rawValue, metaValue);
}

export function isAIFormulaRaw(rawValue, metaValue) {
  return (
    isAIFormula(rawValue, metaValue) ||
    isExplicitAsyncAIFormula(rawValue, metaValue)
  );
}

function isProgressDisplayText(value) {
  return isRuntimeDisplayProgress(value);
}

function shouldSuppressStaleComputedFallback(app, sheetId, cellId, cellState) {
  var state = normalizeCellStatusCode(cellState, CELL_STATUSES.EMPTY);
  if (state !== CELL_STATUSES.PENDING && state !== CELL_STATUSES.STALE) return false;
  if (
    !app ||
    !app.storage ||
    typeof app.storage.getCellVersionInfo !== 'function'
  ) {
    return false;
  }
  var versionInfo = app.storage.getCellVersionInfo(sheetId, cellId) || {};
  var sourceVersion = Number(versionInfo.sourceVersion) || 0;
  var computedVersion = Number(versionInfo.computedVersion) || 0;
  return sourceVersion > 0 && computedVersion < sourceVersion;
}

function getCallRecordingUrlFromMeta(meta) {
  var source = meta && typeof meta === 'object' ? meta : {};
  var voice = source.voice && typeof source.voice === 'object' ? source.voice : {};
  var callRecording =
    source.callRecording && typeof source.callRecording === 'object'
      ? source.callRecording
      : {};
  return String(
    voice.callRecordingUrl ||
      voice.recordingUrl ||
      callRecording.url ||
      callRecording.recordingUrl ||
      '',
  ).trim();
}

function collectFormulaDependencyCellRefs(app, sheetId, rawValue) {
  var normalizedSheetId = String(sheetId || '');
  var raw = String(rawValue || '');
  var result = [];
  var seen = Object.create(null);
  var addCell = function (targetSheetId, cellId) {
    var normalizedTargetSheetId = String(targetSheetId || '');
    var normalizedCellId = normalizeCellReference(cellId);
    if (!normalizedTargetSheetId || !normalizedCellId) return;
    var key = normalizedTargetSheetId + ':' + normalizedCellId;
    if (seen[key]) return;
    seen[key] = true;
    result.push({
      sheetId: normalizedTargetSheetId,
      cellId: normalizedCellId,
    });
  };
  raw.replace(
    SHEET_MENTION_REFERENCE_PATTERN,
    function (_, quoted, plain, cellId) {
      var targetSheetId =
        app && typeof app.findSheetIdByName === 'function'
          ? app.findSheetIdByName(quoted || plain || '')
          : '';
      addCell(targetSheetId, cellId);
      return _;
    },
  );
  raw.replace(LOCAL_MENTION_REFERENCE_PATTERN, function (_, cellId) {
    addCell(normalizedSheetId, cellId);
    return _;
  });
  return result;
}

function evaluateSelectControlFromFormula(app, sheetId, cellId, rawValue) {
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.evaluateCell !== 'function' ||
    !isSelectFormulaRaw(rawValue)
  ) {
    return null;
  }
  var runtimeMeta = {};
  try {
    var selected = app.formulaEngine.evaluateCell(
      sheetId,
      cellId,
      {},
      { forceRefreshAI: false, runtimeMeta: runtimeMeta },
    );
    var parsed = parseSelectDisplayValue(runtimeMeta.displayValue);
    if (!parsed) return null;
    var selectedValue = String(selected || parsed.selectedValue || '');
    var selectedItem =
      parsed.optionItems.find(function (option) {
        return option.value === selectedValue;
      }) ||
      parsed.optionItems.find(function (option) {
        return option.label === parsed.selected;
      }) ||
      parsed.optionItems[0] ||
      null;
    return {
      options: parsed.options,
      optionItems: parsed.optionItems,
      selectedValue: selectedItem ? selectedItem.value : selectedValue,
      selected: selectedItem ? selectedItem.label : parsed.selected,
    };
  } catch (_error) {
    return null;
  }
}

function collectWaitingDependencyRefs(app, sheetId, rawValue) {
  if (
    !app ||
    !app.storage ||
    typeof app.storage.getCellValue !== 'function' ||
    typeof app.storage.getCellMeta !== 'function' ||
    typeof app.storage.getCellState !== 'function'
  ) {
    return [];
  }
  var refs = collectFormulaDependencyCellRefs(app, sheetId, rawValue);
  if (!refs.length) return [];
  var waitingRefs = [];
  for (var i = 0; i < refs.length; i++) {
    var ref = refs[i];
    var dependencyRaw = String(
      app.storage.getCellValue(ref.sheetId, ref.cellId) || '',
    );
    if (!dependencyRaw) continue;
    var dependencyMeta = app.storage.getCellMeta(ref.sheetId, ref.cellId);
    var dependencyIsFormula = !!(
      isAIFormulaRaw(dependencyRaw, dependencyMeta) ||
      String(dependencyRaw || '').trim().charAt(0) === '='
    );
    if (!dependencyIsFormula) continue;
    var dependencyState = normalizeCellStatusCode(
      app.storage.getCellState(ref.sheetId, ref.cellId),
      CELL_STATUSES.EMPTY,
    );
    if (
      dependencyState !== CELL_STATUSES.PENDING &&
      dependencyState !== CELL_STATUSES.STALE
    ) continue;
    waitingRefs.push('@' + String(ref.cellId || '').toUpperCase());
  }
  return waitingRefs;
}

function getWaitingDependencyMessage(app, sheetId, rawValue, showFormulas, attachment, errorHint) {
  if (showFormulas || attachment || errorHint) return '';
  var raw = String(rawValue || '').trim();
  if (!raw) return '';
  if (raw.charAt(0) !== '=' && !isAIFormulaRaw(raw, null)) return '';
  var waitingRefs = collectWaitingDependencyRefs(app, sheetId, raw);
  if (!waitingRefs.length) return '';
  return runtimeStatusText(RUNTIME_STATUS_CODES.WAITING);
}

function inferAttachmentPreviewFromFormulaRaw(rawValue) {
  var inferred = inferAttachmentFromFormulaRaw(rawValue);
  if (!inferred) return null;
  if (String(inferred.generatedAs || '').toUpperCase() === 'PDF') {
    return {
      ...inferred,
      name: String(inferred.name || 'application/pdf'),
    };
  }
  if (String(inferred.generatedAs || '').toUpperCase() === 'DOCX_MD') {
    return {
      ...inferred,
      name: String(inferred.name || 'DOCX_MD'),
    };
  }
  if (String(inferred.generatedAs || '').toUpperCase() === 'XLSX') {
    return {
      ...inferred,
      name: String(inferred.name || 'XLSX'),
    };
  }
  return inferred;
}

export function shouldShowGeneratedAISkeleton(
  app,
  generatedBy,
  showFormulas,
  attachment,
  errorHint,
  sheetId,
) {
  var sourceCellId = String(generatedBy || '').toUpperCase();
  if (showFormulas || attachment || errorHint || !sourceCellId) return false;
  if (
    app &&
    app.aiService &&
    typeof app.aiService.getMode === 'function' &&
    String(app.aiService.getMode() || '') === 'manual'
  ) {
    return false;
  }
  var sourceRaw = app.getRawCellValue(sourceCellId);
  var sourceMeta =
    app && typeof app.getCellMeta === 'function'
      ? app.getCellMeta(sourceCellId)
      : null;
  if (!isAISpillSourceRaw(sourceRaw, sourceMeta)) return false;
  var sourceState = normalizeCellStatusCode(
    app.storage.getCellState(sheetId, sourceCellId),
    CELL_STATUSES.EMPTY,
  );
  return sourceState === CELL_STATUSES.PENDING || sourceState === CELL_STATUSES.STALE;
}

export function shouldHideGeneratedAIValue(
  app,
  generatedBy,
  showFormulas,
  attachment,
) {
  if (!showFormulas || attachment) return false;
  var sourceCellId = String(generatedBy || '').toUpperCase();
  if (!sourceCellId) return false;
  var sourceRaw = app.getRawCellValue(sourceCellId);
  var sourceMeta =
    app && typeof app.getCellMeta === 'function'
      ? app.getCellMeta(sourceCellId)
      : null;
  return isAIFormulaRaw(sourceRaw, sourceMeta);
}

export function buildCellRenderModel(app, sheetId, cellId, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var targetSheetId = String(sheetId || '');
  var normalizedCellId = String(cellId || '').toUpperCase();
  var rawSource = Object.prototype.hasOwnProperty.call(opts, 'raw')
    ? opts.raw
    : app.storage.getCellValue(targetSheetId, normalizedCellId);
  var raw = String(rawSource == null ? '' : rawSource);
  var showFormulas = opts.showFormulas === true;
  var storedDisplaySource = Object.prototype.hasOwnProperty.call(
    opts,
    'storedDisplay',
  )
    ? opts.storedDisplay
    : app.storage.getCellDisplayValue(targetSheetId, normalizedCellId);
  var cellMeta =
    app && typeof app.getCellMeta === 'function'
      ? app.getCellMeta(normalizedCellId)
      : null;
  var isLocked = !!(cellMeta && cellMeta.locked === true);
  var aiResultMode = getAIResultMode(raw, cellMeta);
  var isFormula = !!raw && (raw.charAt(0) === '=' || isAIFormula(raw, cellMeta));
  var storedDisplay = String(storedDisplaySource == null ? '' : storedDisplaySource);
  var storedComputedSource = Object.prototype.hasOwnProperty.call(
    opts,
    'storedComputed',
  )
    ? opts.storedComputed
    : app.storage.getCellComputedValue(targetSheetId, normalizedCellId);
  var storedComputed = String(
    storedComputedSource == null ? '' : storedComputedSource,
  );
  var cellStateSource = Object.prototype.hasOwnProperty.call(opts, 'cellState')
    ? opts.cellState
    : app.storage.getCellState(targetSheetId, normalizedCellId);
  var cellStatusCode = normalizeCellStatusCode(cellStateSource, CELL_STATUSES.EMPTY);
  var cellState = getCellStatusName(cellStatusCode);
  var errorHintSource = Object.prototype.hasOwnProperty.call(opts, 'errorHint')
    ? opts.errorHint
    : app.storage.getCellError(targetSheetId, normalizedCellId);
  var errorHint = String(errorHintSource == null ? '' : errorHintSource);
  var transientComputeOverlay =
    !showFormulas &&
    app &&
    typeof app.getTransientComputeOverlayForCell === 'function'
      ? app.getTransientComputeOverlayForCell(targetSheetId, normalizedCellId)
      : null;
  if (transientComputeOverlay) {
    if (Object.prototype.hasOwnProperty.call(transientComputeOverlay, 'displayValue')) {
      storedDisplay = String(transientComputeOverlay.displayValue == null
        ? ''
        : transientComputeOverlay.displayValue);
    }
    if (Object.prototype.hasOwnProperty.call(transientComputeOverlay, 'value')) {
      storedComputed = String(transientComputeOverlay.value == null
        ? ''
        : transientComputeOverlay.value);
    }
    if (Object.prototype.hasOwnProperty.call(transientComputeOverlay, 'state')) {
      cellStatusCode = normalizeCellStatusCode(
        transientComputeOverlay.state,
        cellStatusCode,
      );
      cellState = getCellStatusName(cellStatusCode);
    }
    if (Object.prototype.hasOwnProperty.call(transientComputeOverlay, 'error')) {
      errorHint = String(transientComputeOverlay.error || '');
    }
  }
  var generatedBySource = Object.prototype.hasOwnProperty.call(
    opts,
    'generatedBy',
  )
    ? opts.generatedBy
    : app.storage.getGeneratedCellSource(targetSheetId, normalizedCellId);
  var generatedBy = String(generatedBySource == null ? '' : generatedBySource);
  var cellSchedule = Object.prototype.hasOwnProperty.call(opts, 'cellSchedule')
    ? opts.cellSchedule
    : app.storage.getCellSchedule(targetSheetId, normalizedCellId);
  var isEditing = Object.prototype.hasOwnProperty.call(opts, 'isEditing')
    ? !!opts.isEditing
    : app && typeof app.isEditingCell === 'function'
      ? app.isEditingCell(app.inputById[normalizedCellId] || null)
      : false;
  var literalDisplay = false;
  var isChannelCommand = isChannelSendCommandRaw(raw);
  var displayValue = showFormulas
    ? String(raw || '')
    : isFormula
      ? storedDisplay
      : isChannelCommand && storedDisplay
        ? storedDisplay
        : raw;
  var selectControl = null;
  if (!showFormulas && !errorHint) {
    selectControl =
      parseSelectDisplayValue(storedDisplay) ||
      parseSelectDisplayValue(storedComputed) ||
      parseSelectDisplayValue(displayValue) ||
      evaluateSelectControlFromFormula(app, targetSheetId, normalizedCellId, raw);
  }
  var attachment =
    selectControl || shouldShowRawFormulaInFormulaView(raw, showFormulas)
      ? null
      : isFormula
        ? resolveFormulaAttachmentForRender(app, raw, storedComputed, displayValue)
        : resolveRenderableAttachment(app, raw, storedComputed, displayValue);
  var attachmentLifecycle = getAttachmentLifecycle(attachment);

  if (attachment) {
    displayValue = getAttachmentDisplayLabel(attachment);
  }
  if (selectControl) {
    var computedSelectPayload = parseSelectDisplayValue(storedComputed);
    var computedSelection = String(
      computedSelectPayload ? '' : storedComputed || '',
    );
    var optionItems = Array.isArray(selectControl.optionItems)
      ? selectControl.optionItems
      : [];
    var selectedItem =
      optionItems.find(function (option) {
        return option.value === computedSelection;
      }) ||
      optionItems.find(function (option) {
        return option.value === selectControl.selectedValue;
      }) ||
      optionItems.find(function (option) {
        return option.label === selectControl.selected;
      }) ||
      optionItems[0] ||
      null;
    var selectedLabel =
      selectedItem && selectedItem.label
        ? selectedItem.label
        : selectControl.options.indexOf(computedSelection) >= 0
        ? computedSelection
        : selectControl.options.indexOf(selectControl.selected) >= 0
          ? selectControl.selected
          : selectControl.options[0] || '';
    selectControl = {
      options: selectControl.options,
      optionItems: optionItems,
      selected: selectedLabel,
      selectedValue: selectedItem ? selectedItem.value : selectedLabel,
    };
    displayValue = selectedLabel;
  }
  var waitingDependencyMessage = getWaitingDependencyMessage(
    app,
    targetSheetId,
    raw,
    showFormulas,
    attachment,
    errorHint,
  );
  if (waitingDependencyMessage) {
    displayValue = waitingDependencyMessage;
  }
  if (!showFormulas && !attachment && !errorHint) {
    displayValue = normalizeActionCellDisplayValue(displayValue);
  }
  if (String(displayValue || '').indexOf('#AI_ERROR:') === 0) {
    displayValue =
      String(displayValue).replace(/^#AI_ERROR:\s*/i, '') || 'AI error';
    if (!errorHint) errorHint = String(displayValue || '');
  }
  if (shouldHideGeneratedAIValue(app, generatedBy, showFormulas, attachment)) {
    displayValue = '';
  }
  var waitingDependencyRefs = collectWaitingDependencyRefs(
    app,
    targetSheetId,
    raw,
  );
  var suppressStaleComputedFallbackForStatus = shouldSuppressStaleComputedFallback(
    app,
    targetSheetId,
    normalizedCellId,
    cellState,
  );
  var runStatus = deriveCellRunStatus(app, targetSheetId, normalizedCellId, {
    raw: raw,
    cellMeta: cellMeta,
    cellState: cellState,
    errorHint: errorHint,
    displayValue: displayValue,
    computedValue: storedComputed,
    waitingDependencyRefs: waitingDependencyRefs,
    attachment: attachment,
    isFormula: isFormula,
    aiResultMode: aiResultMode,
    aiFormula: isAIFormulaRaw(raw, cellMeta),
    suppressPreviousResult: suppressStaleComputedFallbackForStatus,
  });
  var initialDisplayState = resolveCellDisplayState({
    showFormulas,
    attachment,
    errorHint,
    runStatus,
    displayValue,
  });
  displayValue = initialDisplayState.displayValue;
  var shouldUseResolvedAIFallback = false;
  if (!showFormulas && !attachment && !errorHint && isAIFormulaRaw(raw, cellMeta)) {
    var suppressStaleComputedFallback = suppressStaleComputedFallbackForStatus;
    var normalizedDisplayValue = String(displayValue == null ? '' : displayValue).trim();
    var normalizedRawValue = String(raw || '').trim();
    var normalizedComputedValue = String(storedComputed == null ? '' : storedComputed).trim();
    var visiblePrompt = getVisibleAIFormulaPrompt(app, raw, cellMeta);
    var normalizedVisiblePrompt = String(visiblePrompt || '').trim();

    if (
      !suppressStaleComputedFallback &&
      normalizedComputedValue &&
      cellStatusCode === CELL_STATUSES.RESOLVED &&
      normalizedComputedValue !== normalizedDisplayValue &&
      (
        aiResultMode === 'value' ||
        !normalizedDisplayValue ||
        normalizedDisplayValue === normalizedRawValue ||
        (normalizedVisiblePrompt &&
          normalizedDisplayValue === normalizedVisiblePrompt)
      )
    ) {
      displayValue = storedComputed;
    } else if (
      !suppressStaleComputedFallback &&
      normalizedComputedValue &&
      cellStatusCode === CELL_STATUSES.RESOLVED &&
      (
        !normalizedDisplayValue ||
        normalizedDisplayValue === normalizedRawValue ||
        (normalizedVisiblePrompt &&
          normalizedDisplayValue === normalizedVisiblePrompt)
      )
    ) {
      displayValue = storedComputed;
    } else if (normalizedDisplayValue === normalizedRawValue && visiblePrompt) {
      displayValue = visiblePrompt;
    }
    var fallbackValue = normalizedComputedValue
      ? storedComputed
      : normalizedDisplayValue
        ? displayValue
        : '';
    var normalizedFallbackValue = String(fallbackValue || '').trim();
    shouldUseResolvedAIFallback = !!(
      !suppressStaleComputedFallback &&
      (cellStatusCode === CELL_STATUSES.PENDING ||
        cellStatusCode === CELL_STATUSES.STALE) &&
      normalizedFallbackValue &&
      !isProgressDisplayText(normalizedFallbackValue) &&
      normalizedFallbackValue !== normalizedRawValue &&
      (!normalizedVisiblePrompt ||
        normalizedFallbackValue !== normalizedVisiblePrompt)
    );
    if (shouldUseResolvedAIFallback) {
      displayValue = fallbackValue;
    }
  }
  var showAISkeleton =
    !showFormulas &&
    isFormula &&
    !attachment &&
    !errorHint &&
    !(
      app &&
      app.aiService &&
      typeof app.aiService.getMode === 'function' &&
      String(app.aiService.getMode() || '') === 'manual'
    ) &&
    (cellStatusCode === CELL_STATUSES.PENDING ||
      cellStatusCode === CELL_STATUSES.STALE) &&
    !shouldUseResolvedAIFallback &&
    (String(displayValue == null ? '' : displayValue).trim() === '...' ||
      isAIFormulaRaw(raw, cellMeta));
  if (waitingDependencyRefs.length > 0) {
    showAISkeleton = false;
  }
  if (
    !showFormulas &&
    !attachment &&
    !errorHint &&
    isAIFormulaRaw(raw, cellMeta) &&
    (cellStatusCode === CELL_STATUSES.PENDING ||
      cellStatusCode === CELL_STATUSES.STALE) &&
    waitingDependencyRefs.length === 0 &&
    !shouldUseResolvedAIFallback
  ) {
    displayValue =
      runStatus && runStatus.title
        ? runStatus.title
        : aiResultMode === 'list' || aiResultMode === 'table'
          ? '...asking ai'
          : '...asking';
    showAISkeleton = false;
  }
  if (
    !showAISkeleton &&
    shouldShowGeneratedAISkeleton(
      app,
      generatedBy,
      showFormulas,
      attachment,
      errorHint,
      targetSheetId,
    )
  ) {
    showAISkeleton = true;
  }
  displayValue = formatCellDisplay(
    app,
    targetSheetId,
    normalizedCellId,
    displayValue,
    {
      showFormulas: showFormulas,
      attachment: attachment,
      error: !!errorHint,
    },
  );

  var formatMeta = getCellFormatMeta(app, targetSheetId, normalizedCellId);
  var emptyNamedCellDisplayName =
    !showAISkeleton &&
    !attachment &&
    !errorHint &&
    String(displayValue == null ? '' : displayValue).trim() === ''
      ? getEmptyNamedCellDisplayName(app, targetSheetId, normalizedCellId, raw)
      : '';
  if (emptyNamedCellDisplayName) {
    displayValue = emptyNamedCellDisplayName;
    formatMeta = {
      ...formatMeta,
      fontSize: Math.max(10, Math.min(formatMeta.fontSize - 2, 12)),
    };
  }
  aiResultMode = aiResultMode || getAIResultModeToken(raw, cellMeta);
  var channelBinding =
    app && typeof app.getCellChannelBinding === 'function'
      ? app.getCellChannelBinding(normalizedCellId)
      : null;
  var callRecordingUrl = getCallRecordingUrlFromMeta(cellMeta);
  if (showAISkeleton || isProgressDisplayText(displayValue)) {
    callRecordingUrl = '';
  }
  var normalizedSystemDisplayValue = String(
    displayValue == null ? '' : displayValue,
  ).trim();
  var systemDisplayState = resolveCellDisplayState({
    showFormulas,
    attachment,
    errorHint: showAISkeleton ? true : errorHint,
    runStatus,
    displayValue: normalizedSystemDisplayValue,
  });
  var isSystemMessageDisplay = systemDisplayState.isSystemMessageDisplay;
  var manualRunControl =
    !showFormulas && !isEditing
      ? getManualRunControlState(app, targetSheetId, normalizedCellId, {
          raw,
          cellState,
          displayValue,
          computedValue: storedComputed,
          errorHint,
        })
      : null;
  if (
    manualRunControl &&
    manualRunControl.visible &&
    !attachment &&
    !errorHint &&
    String(manualRunControl.intentKind || '') === 'text' &&
    (isManualRunRequiredText(displayValue) ||
      isManualRunRequiredText(storedDisplay) ||
      isManualRunRequiredText(storedComputed))
  ) {
    displayValue = getVisibleAIFormulaPrompt(app, raw, cellMeta) || '';
    isSystemMessageDisplay = false;
  }
  if (
    manualRunControl &&
    manualRunControl.visible &&
    attachment &&
    !errorHint &&
    (String(manualRunControl.intentKind || '') === 'image' ||
      String(manualRunControl.intentKind || '') === 'video') &&
    attachmentLifecycle === CELL_ARTIFACT_LIFECYCLES.INTENT
  ) {
    attachment = {
      ...attachment,
      manualIntentText: getVisibleAIFormulaPrompt(app, raw, cellMeta) || '',
    };
  }

  return {
    sheetId: targetSheetId,
    cellId: normalizedCellId,
    raw: raw,
    isFormula: isFormula,
    isChannelCommand: isChannelCommand,
    storedDisplay: storedDisplay,
    storedComputed: storedComputed,
    displayValue: displayValue,
    cellState: cellState,
    errorHint: errorHint,
    runStatus: runStatus,
    generatedBy: generatedBy,
    cellSchedule: cellSchedule,
    scheduleTitle: cellSchedule ? describeCellSchedule(cellSchedule) : '',
    isEditing: isEditing,
    literalDisplay: literalDisplay,
    showFormulas: showFormulas,
    attachment: attachment,
    attachmentLifecycle: attachmentLifecycle,
    emptyNamedCellDisplayName: emptyNamedCellDisplayName,
    isEmptyNamedCellPlaceholder: !!emptyNamedCellDisplayName,
    showAISkeleton: showAISkeleton,
    isSystemMessageDisplay: isSystemMessageDisplay,
    aiSkeletonVariant: getAISkeletonVariant(raw, cellMeta),
    aiResultMode: aiResultMode,
    formatMeta: formatMeta,
    channelBinding: channelBinding,
    isLocked: isLocked,
    callRecordingUrl: callRecordingUrl,
    selectControl: selectControl,
    manualRunControl: manualRunControl,
    highlightEmptyMentioned: shouldHighlightEmptyMentionedCell(
      app,
      targetSheetId,
      normalizedCellId,
      raw,
    ),
  };
}
