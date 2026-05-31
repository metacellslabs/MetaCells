import { getAIResultMode } from '../../lib/ai-formula.js';
import {
  ARTIFACT_LIFECYCLES,
  CELL_STATUSES,
  getAttachmentLifecycle,
  getCellStatusName,
  normalizeCellState,
  normalizeCellStatusCode,
} from '../../lib/cell-state.js';
import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../../engine/attachment-source.js';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function buildAttachmentValue(payload) {
  return buildAttachmentSourceValue(payload);
}

function stripAttachmentInlineContent(rawValue) {
  const attachment = parseAttachmentSourceValue(rawValue);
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
  const sourceAttachment = parseAttachmentSourceValue(rawSource);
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

function hasOwnKeys(value) {
  return isPlainObject(value) && Object.keys(value).length > 0;
}

function isFormulaCell(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return false;
  const source = getCellSourceText(cell);
  return !!(source && (getAIResultMode(source, cell.meta) || /^=/.test(source)));
}

function shouldTreatLegacyStaleFormulaAsResolved(cellValue, runtimeFieldsValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell || !isFormulaCell(cell)) return false;
  if (
    normalizeCellStatusCode(cell.state, CELL_STATUSES.EMPTY) !==
    CELL_STATUSES.STALE
  ) {
    return false;
  }
  if (String(getCellErrorText(cell) || '').trim()) return false;

  const runtimeFields =
    runtimeFieldsValue && typeof runtimeFieldsValue === 'object'
      ? runtimeFieldsValue
      : normalizeAttachmentRuntimeFields(cell);
  const dependencySignature = String(
    cell.runtime && cell.runtime.dependencySignature != null
      ? cell.runtime.dependencySignature
      : cell.dependencySignature || '',
  ).trim();
  if (dependencySignature) return false;

  const sourceVersion = Number(cell.sourceVersion || cell.version || 0);
  const computedVersion = Number(
    cell.runtime && cell.runtime.computedVersion != null
      ? cell.runtime.computedVersion
      : cell.computedVersion || 0,
  );
  const dependencyVersion = Number(
    cell.runtime && cell.runtime.dependencyVersion != null
      ? cell.runtime.dependencyVersion
      : cell.dependencyVersion || 0,
  );
  if (!sourceVersion || !computedVersion || !dependencyVersion) return false;
  if (computedVersion !== sourceVersion || dependencyVersion !== sourceVersion) {
    return false;
  }

  return !!(
    String(runtimeFields.value || '').trim() ||
    String(runtimeFields.displayValue || '').trim() ||
    String(cell.generatedBy || '').trim()
  );
}

function hasPendingAttachmentRuntime(cellValue) {
  const attachment = parseAttachmentSourceValue(getCellSourceText(cellValue));
  if (!attachment) return false;
  const lifecycle = getAttachmentLifecycle(attachment);
  return (
    lifecycle === ARTIFACT_LIFECYCLES.PENDING ||
    lifecycle === ARTIFACT_LIFECYCLES.FAILED
  );
}

function shouldDropDerivableRawRuntimeSnapshot(cellValue, snapshot, runtimeFields) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell || !hasOwnKeys(snapshot)) return false;
  if (getCellGeneratedByText(cell) || isFormulaCell(cell)) return false;
  if (hasPendingAttachmentRuntime(cell)) return false;
  if (hasConsistentTextPayloadRef(cell, 'value')) return false;
  if (hasConsistentTextPayloadRef(cell, 'displayValue')) return false;
  if (hasOwnKeys(cell.lastProcessedChannelEventIds)) return false;
  if (hasOwnKeys(cell.channelFeedMeta)) return false;
  if (String(getCellErrorText(cell) || '')) return false;
  if (String(cell.dependencySignature || '')) return false;

  const sourceVersion = Number(cell.sourceVersion || cell.version || 0);
  const expectedKeys = Object.keys(snapshot);
  const hasOnlyVersionKeys = expectedKeys.every((key) =>
    ['sourceVersion', 'computedVersion', 'dependencyVersion'].includes(key),
  );
  if (hasOnlyVersionKeys) {
    return (
      Number(snapshot.sourceVersion || 0) === sourceVersion &&
      Number(
        Object.prototype.hasOwnProperty.call(snapshot, 'computedVersion')
          ? snapshot.computedVersion || 0
          : sourceVersion,
      ) === sourceVersion &&
      Number(
        Object.prototype.hasOwnProperty.call(snapshot, 'dependencyVersion')
          ? snapshot.dependencyVersion || 0
          : sourceVersion,
      ) === sourceVersion
    );
  }
  if (
    expectedKeys.some((key) =>
      ![
        'value',
        'displayValue',
        'state',
        'sourceVersion',
        'computedVersion',
        'dependencyVersion',
      ].includes(key),
    )
  ) {
    return false;
  }

  return (
    String(snapshot.value || '') === String(runtimeFields.value || '') &&
    String(snapshot.displayValue || '') === String(runtimeFields.displayValue || '') &&
    normalizeCellStatusCode(snapshot.state, CELL_STATUSES.EMPTY) ===
      CELL_STATUSES.RESOLVED &&
    Number(snapshot.sourceVersion || 0) === sourceVersion &&
    Number(snapshot.computedVersion || 0) === sourceVersion &&
    Number(snapshot.dependencyVersion || 0) === sourceVersion
  );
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
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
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
    state: String(patch.state || getCellStatusName(CELL_STATUSES.RESOLVED)),
    error: String(patch.error || ''),
  };
}

export function getCellSourceText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  return cell ? String(cell.source || '') : '';
}

export function getCellRuntimeValueText(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return '';
  if (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'value')) {
    return String(cell.runtime.value || '');
  }
  return String(cell.value || '');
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
  if (!cell) return '';
  if (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'generatedBy')) {
    return String(cell.runtime.generatedBy || '').toUpperCase();
  }
  return String(cell.generatedBy || '').toUpperCase();
}

export function getCellStateText(cellValue, runtimeFieldsValue) {
  const cell = isPlainObject(cellValue) ? cellValue : null;
  if (!cell) return '';
  const runtimeFields =
    runtimeFieldsValue && typeof runtimeFieldsValue === 'object'
      ? runtimeFieldsValue
      : normalizeAttachmentRuntimeFields(cell);
  const state = normalizeCellState(
    cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'state')
      ? cell.runtime.state
      : cell.state,
    '',
  );
  const stateCode = normalizeCellStatusCode(state, CELL_STATUSES.EMPTY);
  if (
    stateCode === CELL_STATUSES.STALE &&
    shouldTreatLegacyStaleFormulaAsResolved(cell, runtimeFields)
  ) {
    return getCellStatusName(CELL_STATUSES.RESOLVED);
  }
  return state;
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
  if (parseAttachmentSourceValue(getCellSourceText(cell))) return false;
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
    state: getCellStateText(cell, runtimeFields),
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
    state: getCellStateText(cell, runtimeFields),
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

  const generatedBy = getCellGeneratedByText(cell);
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
  const displayShort = String(cell.displayShort || '');
  if (
    displayShort &&
    (includeDisplayValuePayloadRef || displayShort !== String(runtimeFields.displayValue || ''))
  ) {
    snapshot.displayShort = includeDisplayValuePayloadRef
      ? displayShort
      : String(runtimeFields.displayValue || '');
  }
  if (includeDisplayValuePayloadRef && cell.displayTruncated === true) {
    snapshot.displayTruncated = true;
  }
  if (includeDisplayValuePayloadRef) {
    snapshot.displayValuePayloadRef = { ...cell.displayValuePayloadRef };
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'state')) ||
    Object.prototype.hasOwnProperty.call(cell, 'state')
  ) {
    snapshot.state = getCellStateText(cell, runtimeFields);
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'error')) ||
    Object.prototype.hasOwnProperty.call(cell, 'error')
  ) {
    const errorText = getCellErrorText(cell);
    if (errorText) {
      snapshot.error = errorText;
    }
  }
  const lastProcessedChannelEventIds = hasOwnKeys(
    cell.runtime && cell.runtime.lastProcessedChannelEventIds,
  )
    ? cell.runtime.lastProcessedChannelEventIds
    : cell.lastProcessedChannelEventIds;
  if (hasOwnKeys(lastProcessedChannelEventIds)) {
    snapshot.lastProcessedChannelEventIds = {
      ...lastProcessedChannelEventIds,
    };
  }
  const channelFeedMeta = hasOwnKeys(cell.runtime && cell.runtime.channelFeedMeta)
    ? cell.runtime.channelFeedMeta
    : cell.channelFeedMeta;
  if (hasOwnKeys(channelFeedMeta)) {
    snapshot.channelFeedMeta = {
      ...channelFeedMeta,
    };
  }
  if (cell.channelBinding && typeof cell.channelBinding === 'object') {
    snapshot.channelBinding = normalizeChannelBinding(cell.channelBinding);
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'computedVersion')) ||
    Object.prototype.hasOwnProperty.call(cell, 'computedVersion')
  ) {
    snapshot.computedVersion = Number(
      cell.runtime && cell.runtime.computedVersion != null
        ? cell.runtime.computedVersion
        : cell.computedVersion || 0,
    );
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'sourceVersion')) ||
    Object.prototype.hasOwnProperty.call(cell, 'sourceVersion')
  ) {
    snapshot.sourceVersion = Number(
      cell.runtime && cell.runtime.sourceVersion != null
        ? cell.runtime.sourceVersion
        : cell.sourceVersion || 0,
    );
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'dependencyVersion')) ||
    Object.prototype.hasOwnProperty.call(cell, 'dependencyVersion')
  ) {
    snapshot.dependencyVersion = Number(
      cell.runtime && cell.runtime.dependencyVersion != null
        ? cell.runtime.dependencyVersion
        : cell.dependencyVersion || 0,
    );
  }
  if (
    (cell.runtime && Object.prototype.hasOwnProperty.call(cell.runtime, 'dependencySignature')) ||
    Object.prototype.hasOwnProperty.call(cell, 'dependencySignature')
  ) {
    const dependencySignature = String(
      cell.runtime && cell.runtime.dependencySignature != null
        ? cell.runtime.dependencySignature
        : cell.dependencySignature || '',
    );
    if (dependencySignature) {
      snapshot.dependencySignature = dependencySignature;
    }
  }

  if (shouldDropDerivableRawRuntimeSnapshot(cell, snapshot, runtimeFields)) {
    return null;
  }
  return Object.keys(snapshot).length ? snapshot : null;
}

export function hasRuntimeCellFields(cellValue) {
  return !!buildRuntimeCellSnapshotFromRecord(cellValue);
}

export function normalizeDocumentPersistCellRecord(cellValue) {
  const cell = isPlainObject(cellValue) ? { ...cellValue } : null;
  if (!cell) return null;
  delete cell.runtime;
  delete cell.value;
  delete cell.valuePayloadRef;
  delete cell.displayValue;
  delete cell.displayShort;
  delete cell.displayTruncated;
  delete cell.displayValuePayloadRef;
  delete cell.state;
  delete cell.error;
  delete cell.generatedBy;
  delete cell.lastProcessedChannelEventIds;
  delete cell.channelFeedMeta;
  delete cell.computedVersion;
  delete cell.dependencyVersion;
  delete cell.dependencySignature;

  let source = String(cell.source || '');
  const attachment = parseAttachmentSourceValue(source);
  if (
    attachment &&
    getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING &&
    !String(attachment.startedAt || '').trim() &&
    !String(attachment.attachmentRequestId || '').trim()
  ) {
    source = '';
    delete cell.source;
  }
  const channelBinding = normalizeChannelBinding(cell.channelBinding);
  const meta = isPlainObject(cell.meta) ? cell.meta : null;
  const hasPresentation = hasMeaningfulCellPresentation(cell);

  if (!source && !channelBinding && !meta && !hasPresentation) {
    return null;
  }

  const nextCell = {
    ...cell,
    channelBinding,
  };

  if (!channelBinding) {
    delete nextCell.channelBinding;
  }
  if (!meta) {
    delete nextCell.meta;
  }

  return nextCell;
}

export function compactWorkbookResponseCellRecord(cellValue) {
  const cell = isPlainObject(cellValue) ? { ...cellValue } : null;
  if (!cell) return cellValue;

  delete cell.runtime;

  if (!hasOwnKeys(cell.meta)) {
    delete cell.meta;
  }
  if (!hasOwnKeys(cell.channelBinding)) {
    delete cell.channelBinding;
  }
  if (!hasOwnKeys(cell.channelFeedMeta)) {
    delete cell.channelFeedMeta;
  }
  if (!hasOwnKeys(cell.lastProcessedChannelEventIds)) {
    delete cell.lastProcessedChannelEventIds;
  }
  if (!String(cell.generatedBy || '').trim()) {
    delete cell.generatedBy;
  }
  if (!String(cell.error || '')) {
    delete cell.error;
  }
  if (!String(cell.dependencySignature || '')) {
    delete cell.dependencySignature;
  }

  const displayValue = getCellDisplayValueText(cell);
  const displayShort = String(cell.displayShort || '');
  if (!displayShort || displayShort === displayValue) {
    delete cell.displayShort;
  }
  if (cell.displayTruncated !== true) {
    delete cell.displayTruncated;
  }

  return cell;
}
