import { WORKBOOK_SYNC_LIFECYCLES } from '../../../lib/cell-state.js';

export function getWorkbookSyncKey(sheetData) {
  const sheet =
    sheetData && typeof sheetData === 'object' ? sheetData : null;
  if (!sheet) return '';
  if (sheet.runtimeRevision) return String(sheet.runtimeRevision || '');
  if (sheet.documentRevision) return String(sheet.documentRevision || '');
  if (sheet.updatedAt && typeof sheet.updatedAt.getTime === 'function') {
    return String(sheet.updatedAt.getTime());
  }
  return String(sheet.updatedAt || '');
}

export function createInitialWorkbookSyncState(input) {
  const bootstrap = input && typeof input === 'object' ? input : {};
  return {
    lifecycle: WORKBOOK_SYNC_LIFECYCLES.BOOTING,
    documentRevision: String(bootstrap.documentRevision || ''),
    runtimeRevision: String(bootstrap.runtimeRevision || ''),
    appliedSyncKey: String(bootstrap.appliedSyncKey || ''),
    dirty: false,
    localEditActive: false,
    localRevision: Number(bootstrap.localRevision || 0),
    persistedRevision: Number(bootstrap.persistedRevision || 0),
    saveInFlight: false,
    flushScheduled: false,
    flushTimerActive: false,
    nextMutationId: 1,
    lastSaveTargetRevision: 0,
    socketConnected: false,
    lastAckMutationId: 0,
    lastEventSequence: 0,
    deferredSheetData: null,
    deferredSyncKey: '',
    deferredReason: '',
    lastError: null,
  };
}
