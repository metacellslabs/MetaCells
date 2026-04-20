import { getAIResultMode } from '../../lib/ai-formula.js';
import { normalizeCellState } from '../../lib/cell-state.js';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseAttachmentValue(rawValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  const prefix = raw.indexOf('__ATTACHMENT__:') === 0
    ? '__ATTACHMENT__:'
    : (raw.indexOf('ATTACHMENT:') === 0 ? 'ATTACHMENT:' : '');
  if (!prefix) return null;
  try {
    const parsed = JSON.parse(raw.slice(prefix.length));
    return isPlainObject(parsed) ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function buildAttachmentValue(payload) {
  return `__ATTACHMENT__:${JSON.stringify(payload || {})}`;
}

function stripAttachmentInlineContent(rawValue) {
  const attachment = parseAttachmentValue(rawValue);
  if (!attachment) return String(rawValue == null ? '' : rawValue);
  return buildAttachmentValue({
    ...attachment,
    content: '',
  });
}

function normalizeAttachmentRuntimeFields(cellValue) {
  const rawSource = getCellSourceText(cellValue);
  const rawValue = getCellRuntimeValueText(cellValue);
  const rawDisplayValue = getCellDisplayValueText(cellValue);
  const sourceAttachment = parseAttachmentValue(rawSource);
  if (!sourceAttachment) {
    return {
      source: rawSource,
      value: rawValue,
      displayValue: rawDisplayValue,
    };
  }

  const compactAttachment = buildAttachmentValue({
    ...sourceAttachment,
    content: '',
  });
  const displayLabel =
    String(sourceAttachment.name || '').trim() ||
    String(sourceAttachment.fileName || '').trim() ||
    rawDisplayValue;

  return {
    source: stripAttachmentInlineContent(rawSource),
    value: compactAttachment,
    displayValue: displayLabel,
  };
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

function hasMeaningfulCellPresentation(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  return !!(
    String(cell.format || 'text') !== 'text' ||
    String(cell.align || 'left') !== 'left' ||
    cell.wrapText === true ||
    cell.bold === true ||
    cell.italic === true ||
    cell.decimalPlaces != null ||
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

export function getWorkbookSheetCells(workbookValue, sheetId) {
  const workbook = isPlainObject(workbookValue) ? workbookValue : {};
  const sheets = isPlainObject(workbook.sheets) ? workbook.sheets : {};
  const sheet = isPlainObject(sheets[sheetId]) ? sheets[sheetId] : null;
  return sheet && isPlainObject(sheet.cells) ? sheet.cells : null;
}

export function getWorkbookCellRecord(workbookValue, sheetId, cellId) {
  const cells = getWorkbookSheetCells(workbookValue, sheetId);
  if (!cells) return null;
  const normalizedCellId = String(cellId || '').toUpperCase();
  return isPlainObject(cells[normalizedCellId]) ? cells[normalizedCellId] : null;
}

export function listWorkbookCellEntries(workbookValue) {
  const workbook = isPlainObject(workbookValue) ? workbookValue : {};
  const sheets = isPlainObject(workbook.sheets) ? workbook.sheets : {};
  const entries = [];

  Object.keys(sheets).forEach((sheetId) => {
    const cells = getWorkbookSheetCells(workbook, sheetId);
    if (!cells) return;
    Object.keys(cells).forEach((cellId) => {
      const cell = isPlainObject(cells[cellId]) ? cells[cellId] : null;
      if (!cell) return;
      entries.push({
        sheetId: String(sheetId || ''),
        cellId: String(cellId || '').toUpperCase(),
        cell,
      });
    });
  });

  return entries;
}

export function cloneCellRecordWithSource(cellValue, source) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  return {
    ...cell,
    source: String(source || ''),
  };
}

export function cloneCellRecordWithSchedule(cellValue, schedule) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  return {
    ...cell,
    schedule,
  };
}

export function cloneCellRecordWithComputedValue(cellValue, value) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  return {
    ...cell,
    value: String(value == null ? '' : value),
    state: 'resolved',
  };
}

export function cloneCellRecordWithRuntimeDisplayPatch(cellValue, patchValue) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  const patch = isPlainObject(patchValue) ? patchValue : {};
  const nextValue = String(patch.value == null ? '' : patch.value);
  return {
    ...cell,
    value: nextValue,
    displayValue: String(
      Object.prototype.hasOwnProperty.call(patch, 'displayValue')
        ? patch.displayValue == null
          ? ''
          : patch.displayValue
        : nextValue,
    ),
    state: String(patch.state || 'resolved'),
    error: String(patch.error || ''),
  };
}

export function getCellSourceText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  return cell ? String(cell.source || '') : '';
}

export function getCellRuntimeValueText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  return cell ? String(cell.value || '') : '';
}

export function getCellDisplayValueText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return '';
  if (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'displayValue')) {
    return String(
      cell.runtime.displayValue == null
        ? cell.value || ''
        : cell.runtime.displayValue,
    );
  }
  return String(
    Object.prototype.hasOwnProperty.call(cell, 'displayValue')
      ? cell.displayValue
      : cell.value,
  );
}

export function getCellGeneratedByText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  return cell ? String(cell.generatedBy || '').toUpperCase() : '';
}

export function getCellStateText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  return cell ? normalizeCellState(cell.state, '') : '';
}

export function getCellErrorText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (cell && cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'error')) {
    return String(cell.runtime.error || '');
  }
  return cell ? String(cell.error || '') : '';
}

function hasConsistentTextPayloadRef(cellValue, fieldKey) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return false;
  if (parseAttachmentValue(getCellSourceText(cell))) return false;
  const refKey = `${fieldKey}PayloadRef`;
  if (!isPlainObject(cell[refKey])) return false;
  if (!Object.prototype.hasOwnProperty.call(cell, 'displayShort')) return true;
  const fieldValue = String(cell[fieldKey] == null ? '' : cell[fieldKey]);
  const displayShort = String(cell.displayShort || '');
  if (!displayShort) return true;
  return fieldValue === displayShort;
}

export function buildWorkbookCellPatchRecordFromCell(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return { clear: true };
  const runtimeFields = normalizeAttachmentRuntimeFields(cell);
  const includeValuePayloadRef = hasConsistentTextPayloadRef(cell, 'value');
  const includeDisplayValuePayloadRef = hasConsistentTextPayloadRef(
    cell,
    'displayValue',
  );
  return {
    source: runtimeFields.source,
    generatedBy: getCellGeneratedByText(cell),
    value: runtimeFields.value,
    ...(includeValuePayloadRef ? { valuePayloadRef: cell.valuePayloadRef } : {}),
    displayValue: runtimeFields.displayValue,
    displayShort: includeDisplayValuePayloadRef
      ? String(cell.displayShort || runtimeFields.displayValue || '')
      : String(runtimeFields.displayValue || ''),
    displayTruncated:
      includeDisplayValuePayloadRef && cell.displayTruncated === true,
    ...(includeDisplayValuePayloadRef
      ? { displayValuePayloadRef: cell.displayValuePayloadRef }
      : {}),
    state: getCellStateText(cell),
    error: getCellErrorText(cell),
    channelBinding: normalizeChannelBinding(cell.channelBinding),
    sourceVersion: Number(cell.sourceVersion || cell.version || 0),
    computedVersion: Number(
      cell.runtime && cell.runtime.computedVersion != null
        ? cell.runtime.computedVersion
        : cell.computedVersion || 0,
    ),
    dependencyVersion: Number(
      cell.runtime && cell.runtime.dependencyVersion != null
        ? cell.runtime.dependencyVersion
        : cell.dependencyVersion || 0,
    ),
    dependencySignature: String(
      cell.runtime && cell.runtime.dependencySignature != null
        ? cell.runtime.dependencySignature
        : cell.dependencySignature || '',
    ),
  };
}

export function normalizeRuntimeCellForDiffRecord(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return null;
  const runtimeFields = normalizeAttachmentRuntimeFields(cell);
  const includeValuePayloadRef = hasConsistentTextPayloadRef(cell, 'value');
  const includeDisplayValuePayloadRef = hasConsistentTextPayloadRef(
    cell,
    'displayValue',
  );
  return {
    source: runtimeFields.source,
    generatedBy: getCellGeneratedByText(cell),
    value: runtimeFields.value,
    ...(includeValuePayloadRef ? { valuePayloadRef: cell.valuePayloadRef } : {}),
    displayValue: runtimeFields.displayValue,
    displayShort: includeDisplayValuePayloadRef
      ? String(cell.displayShort || runtimeFields.displayValue || '')
      : String(runtimeFields.displayValue || ''),
    displayTruncated:
      includeDisplayValuePayloadRef && cell.displayTruncated === true,
    ...(includeDisplayValuePayloadRef
      ? { displayValuePayloadRef: cell.displayValuePayloadRef }
      : {}),
    state: getCellStateText(cell),
    error: getCellErrorText(cell),
    channelBinding: normalizeChannelBinding(cell.channelBinding),
  };
}

export function buildRuntimeCellSnapshotFromRecord(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return null;
  const runtimeFields = normalizeAttachmentRuntimeFields(cell);
  const includeValuePayloadRef = hasConsistentTextPayloadRef(cell, 'value');
  const includeDisplayValuePayloadRef = hasConsistentTextPayloadRef(
    cell,
    'displayValue',
  );

  const generatedBy = String(cell.generatedBy || '').toUpperCase();
  const snapshot = {};

  if (generatedBy && Object.prototype.hasOwnProperty.call(cell, 'source')) {
    snapshot.source = runtimeFields.source;
  }
  if (generatedBy) snapshot.generatedBy = generatedBy;
  if (Object.prototype.hasOwnProperty.call(cell, 'value')) {
    snapshot.value = runtimeFields.value;
  }
  if (includeValuePayloadRef) {
    snapshot.valuePayloadRef = { ...cell.valuePayloadRef };
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'displayValue')) ||
    Object.prototype.hasOwnProperty.call(cell, 'displayValue')
  ) {
    snapshot.displayValue = runtimeFields.displayValue;
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'displayShort')) {
    snapshot.displayShort = includeDisplayValuePayloadRef
      ? String(cell.displayShort || '')
      : String(runtimeFields.displayValue || '');
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'displayTruncated')) {
    snapshot.displayTruncated =
      includeDisplayValuePayloadRef && cell.displayTruncated === true;
  }
  if (includeDisplayValuePayloadRef) {
    snapshot.displayValuePayloadRef = { ...cell.displayValuePayloadRef };
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'state')) {
    snapshot.state = String(cell.state || '');
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'error')) ||
    Object.prototype.hasOwnProperty.call(cell, 'error')
  ) {
    snapshot.error = getCellErrorText(cell);
  }
  if (
    cell.lastProcessedChannelEventIds &&
    typeof cell.lastProcessedChannelEventIds === 'object'
  ) {
    snapshot.lastProcessedChannelEventIds = {
      ...cell.lastProcessedChannelEventIds,
    };
  }
  if (cell.channelFeedMeta && typeof cell.channelFeedMeta === 'object') {
    snapshot.channelFeedMeta = {
      ...cell.channelFeedMeta,
    };
  }
  if (cell.channelBinding && typeof cell.channelBinding === 'object') {
    snapshot.channelBinding = normalizeChannelBinding(cell.channelBinding);
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'computedVersion')) {
    snapshot.computedVersion = Number(cell.computedVersion || 0);
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'sourceVersion')) {
    snapshot.sourceVersion = Number(cell.sourceVersion || 0);
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'dependencyVersion')) {
    snapshot.dependencyVersion = Number(cell.dependencyVersion || 0);
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'dependencySignature')) {
    snapshot.dependencySignature = String(cell.dependencySignature || '');
  }

  return Object.keys(snapshot).length ? snapshot : null;
}

export function hasRuntimeCellFields(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return false;
  return !!(
    String(cell.generatedBy || '').toUpperCase() ||
    String(cell.state || '') ||
    String(cell.error || '') ||
    String(cell.displayValue || '') ||
    String(cell.displayShort || '') ||
    String(cell.value || '') ||
    cell.valuePayloadRef ||
    cell.displayValuePayloadRef ||
    cell.channelBinding ||
    cell.channelFeedMeta ||
    (cell.lastProcessedChannelEventIds &&
      typeof cell.lastProcessedChannelEventIds === 'object' &&
      Object.keys(cell.lastProcessedChannelEventIds).length) ||
    Number(cell.computedVersion || 0) ||
    Number(cell.dependencyVersion || 0) ||
    String(cell.dependencySignature || '')
  );
}

export function normalizeDocumentPersistCellRecord(cellValue) {
  const cell = isPlainObject(cellValue) ? { ...cellValue } : null;
  if (!cell) return null;
  delete cell.runtime;

  const source = String(cell.source || '');
  const generatedBy = String(cell.generatedBy || '').toUpperCase();
  const isFormula =
    !!source && (getAIResultMode(source, cell.meta) || /^=/.test(source));
  const channelBinding = normalizeChannelBinding(cell.channelBinding);

  if (!source && generatedBy) {
    return null;
  }

  if (
    !source &&
    !generatedBy &&
    !channelBinding &&
    !hasMeaningfulCellPresentation(cell)
  ) {
    return null;
  }

  if (isFormula) {
    return {
      ...cell,
      value: '',
      displayValue: '',
      error: '',
      state: 'stale',
      lastProcessedChannelEventIds: {},
      channelFeedMeta: null,
      channelBinding: channelBinding,
      computedVersion: 0,
      dependencyVersion: 0,
      dependencySignature: '',
    };
  }

  const nextVersion = Number(cell.sourceVersion || cell.version || 1) || 1;
  return {
    ...cell,
    value: source,
    state: source ? 'resolved' : '',
    lastProcessedChannelEventIds: {},
    channelFeedMeta: null,
    channelBinding: channelBinding,
    computedVersion: nextVersion,
    dependencyVersion: nextVersion,
    dependencySignature: '',
  };
}
