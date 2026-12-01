import {
  publishRuntimeEvent,
  subscribeRuntimeEvents,
} from '../../runtime-events/index.js';

const workbookEventSequenceByDocument = new Map();

function nextWorkbookEventSequence(sheetDocumentId) {
  const key = String(sheetDocumentId || '');
  if (!key) return 0;
  const nextValue = Number(workbookEventSequenceByDocument.get(key) || 0) + 1;
  workbookEventSequenceByDocument.set(key, nextValue);
  return nextValue;
}

function normalizeWorkbookProgress(source) {
  const progress =
    source && source.progress && typeof source.progress === 'object'
      ? source.progress
      : null;
  if (!progress) return null;
  return {
    id: String(progress.id || ''),
    kind: String(progress.kind || ''),
    phase: String(progress.phase || ''),
    role: String(progress.role || ''),
    speaker: String(progress.speaker || ''),
    round: Number(progress.round || 0),
    text: String(progress.text || '').slice(0, 4000),
    transcriptLength: Number(progress.transcriptLength || 0),
  };
}

function normalizeWorkbookEvent(event) {
  const source = event && typeof event === 'object' ? event : {};
  const sheetDocumentId = String(source.sheetDocumentId || '');
  const rawCellPatchBySheet =
    source.cellPatchBySheet && typeof source.cellPatchBySheet === 'object'
      ? source.cellPatchBySheet
      : {};
  const cellPatchBySheet = {};

  Object.keys(rawCellPatchBySheet).forEach((sheetId) => {
    const sheetPatch =
      rawCellPatchBySheet[sheetId] &&
      typeof rawCellPatchBySheet[sheetId] === 'object'
        ? rawCellPatchBySheet[sheetId]
        : null;
    if (!sheetPatch) return;
    const normalizedSheetPatch = {};
    Object.keys(sheetPatch).forEach((cellId) => {
      const patch =
        sheetPatch[cellId] && typeof sheetPatch[cellId] === 'object'
          ? sheetPatch[cellId]
          : null;
      if (!patch) return;
      const generatedBy = String(patch.generatedBy || '').toUpperCase();
      const source = String(patch.source || '');
      const normalizedPatch = {
        clear: patch.clear === true,
        generatedBy,
        value: String(patch.value == null ? '' : patch.value),
        ...(patch.valuePayloadRef && typeof patch.valuePayloadRef === 'object'
          ? { valuePayloadRef: { ...patch.valuePayloadRef } }
          : {}),
        displayValue: String(
          patch.displayValue == null ? '' : patch.displayValue,
        ),
        ...(patch.displayValuePayloadRef &&
        typeof patch.displayValuePayloadRef === 'object'
          ? { displayValuePayloadRef: { ...patch.displayValuePayloadRef } }
          : {}),
        state: String(patch.state || ''),
        error: String(patch.error || ''),
        sourceVersion: Number(patch.sourceVersion || 0),
        computedVersion: Number(patch.computedVersion || 0),
        dependencyVersion: Number(patch.dependencyVersion || 0),
        dependencySignature: String(patch.dependencySignature || ''),
      };
      if (source || generatedBy) {
        normalizedPatch.source = source;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'displayShort')) {
        normalizedPatch.displayShort = String(patch.displayShort || '');
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'displayTruncated')) {
        normalizedPatch.displayTruncated = patch.displayTruncated === true;
      }
      normalizedSheetPatch[String(cellId || '').toUpperCase()] = normalizedPatch;
    });
    if (Object.keys(normalizedSheetPatch).length) {
      cellPatchBySheet[String(sheetId || '')] = normalizedSheetPatch;
    }
  });
  return {
    type: String(source.type || ''),
    sheetDocumentId,
    activeSheetId: String(source.activeSheetId || ''),
    debugTraceId: String(source.debugTraceId || ''),
    revision: String(source.revision || ''),
    documentRevision: String(source.documentRevision || ''),
    runtimeRevision: String(source.runtimeRevision || ''),
    sequence: Number.isFinite(source.sequence)
      ? Number(source.sequence)
      : nextWorkbookEventSequence(sheetDocumentId),
    sourceCellId: String(source.sourceCellId || '').toUpperCase(),
    formulaKind: String(source.formulaKind || ''),
    status: String(source.status || ''),
    channelLabel: String(source.channelLabel || '').trim(),
    mutationPath: String(source.mutationPath || source.path || '').trim(),
    pendingCellIds: Array.isArray(source.pendingCellIds)
      ? source.pendingCellIds
          .map((cellId) => String(cellId || '').toUpperCase())
          .filter(Boolean)
      : [],
    changedCellIds: Array.isArray(source.changedCellIds)
      ? source.changedCellIds
          .map((cellId) => String(cellId || '').toUpperCase())
          .filter(Boolean)
      : [],
    progress: normalizeWorkbookProgress(source),
    cellPatchBySheet: cellPatchBySheet,
    timestamp: Number.isFinite(source.timestamp)
      ? Number(source.timestamp)
      : Date.now(),
  };
}

export function subscribeWorkbookEvents(listener) {
  return subscribeRuntimeEvents('workbook', listener);
}

export function publishWorkbookEvent(event) {
  const normalized = normalizeWorkbookEvent(event);
  if (!normalized.type || !normalized.sheetDocumentId) return normalized;
  try {
    const patchSummary = {};
    Object.keys(normalized.cellPatchBySheet || {}).forEach((sheetId) => {
      patchSummary[sheetId] = {};
      const sheetPatch = normalized.cellPatchBySheet[sheetId] || {};
      Object.keys(sheetPatch).forEach((cellId) => {
        const patch = sheetPatch[cellId] || {};
        const value = String(patch.value || patch.displayValue || '')
          .replace(/\s+/g, ' ')
          .trim();
        patchSummary[sheetId][cellId] = {
          state: String(patch.state || ''),
          value: value.length > 180 ? `${value.slice(0, 177)}...` : value,
          sourceVersion: Number(patch.sourceVersion || 0),
          computedVersion: Number(patch.computedVersion || 0),
          dependencyVersion: Number(patch.dependencyVersion || 0),
          hasValuePayloadRef: !!patch.valuePayloadRef,
          hasDisplayValuePayloadRef: !!patch.displayValuePayloadRef,
        };
      });
    });
    console.log(
      JSON.stringify({
        scope: 'workbook-ws-outbound',
        event: 'publish',
        at: new Date().toISOString(),
        type: normalized.type,
        sheetDocumentId: normalized.sheetDocumentId,
        activeSheetId: normalized.activeSheetId,
        debugTraceId: normalized.debugTraceId,
        revision: normalized.revision,
        documentRevision: normalized.documentRevision,
        runtimeRevision: normalized.runtimeRevision,
        sequence: normalized.sequence,
        sourceCellId: normalized.sourceCellId,
        formulaKind: normalized.formulaKind,
        status: normalized.status,
        mutationPath: normalized.mutationPath,
        changedCellIds: normalized.changedCellIds,
        pendingCellIds: normalized.pendingCellIds,
        patchSummary,
      }),
    );
  } catch (error) {
    console.log(
      JSON.stringify({
        scope: 'workbook-ws-outbound',
        event: 'log_error',
        at: new Date().toISOString(),
        sheetDocumentId: normalized.sheetDocumentId,
        message: error && error.message ? error.message : String(error),
      }),
    );
  }
  publishRuntimeEvent('workbook', normalized, {
    partitionKey: normalized.sheetDocumentId,
  });
  return normalized;
}
