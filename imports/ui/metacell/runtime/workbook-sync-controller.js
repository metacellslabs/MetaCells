import { rpc } from '../../../../lib/rpc-client.js';
import { buildClientWorkbookSnapshot } from '../../../api/sheets/workbook-codec.js';
import {
  createInitialWorkbookSyncState,
  getWorkbookSyncKey,
} from './workbook-sync-state.js';
import { reduceWorkbookSyncEvent } from './workbook-sync-reducer.js';

function summarizeSheetData(sheetData) {
  const sheet = sheetData && typeof sheetData === 'object' ? sheetData : null;
  if (!sheet) return null;
  return {
    sheetId: String((sheet.sheetId || sheet._id || '') || ''),
    documentRevision: String(sheet.documentRevision || ''),
    runtimeRevision: String(sheet.runtimeRevision || ''),
    syncKey: String(getWorkbookSyncKey(sheet) || ''),
  };
}

function summarizeEvent(event) {
  const nextEvent = event && typeof event === 'object' ? { ...event } : { type: '' };
  if (Object.prototype.hasOwnProperty.call(nextEvent, 'sheetData')) {
    nextEvent.sheetData = summarizeSheetData(nextEvent.sheetData);
  }
  return nextEvent;
}

function summarizeEffect(effect) {
  const nextEffect = effect && typeof effect === 'object' ? { ...effect } : { type: '' };
  if (Object.prototype.hasOwnProperty.call(nextEffect, 'sheetData')) {
    nextEffect.sheetData = summarizeSheetData(nextEffect.sheetData);
  }
  return nextEffect;
}

function summarizeState(state) {
  const nextState = state && typeof state === 'object' ? { ...state } : {};
  if (Object.prototype.hasOwnProperty.call(nextState, 'deferredSheetData')) {
    nextState.deferredSheetData = summarizeSheetData(nextState.deferredSheetData);
  }
  return nextState;
}

export function createWorkbookSyncController(input) {
  const opts = input && typeof input === 'object' ? input : {};
  const sheetId = String(opts.sheetId || '');
  const runtimeAuthority =
    String(opts.runtimeAuthority || '').trim().toLowerCase() === 'v2'
      ? 'v2'
      : 'legacy';
  const storage = opts.storage || null;
  const canApplyRemoteWorkbook =
    typeof opts.canApplyRemoteWorkbook === 'function'
      ? opts.canApplyRemoteWorkbook
      : () => false;
  const applyRemoteSheetData =
    typeof opts.applyRemoteSheetData === 'function'
      ? opts.applyRemoteSheetData
      : () => false;
  const fetchRemoteSheetData =
    typeof opts.fetchRemoteSheetData === 'function'
      ? opts.fetchRemoteSheetData
      : null;
  const onStateChange =
    typeof opts.onStateChange === 'function' ? opts.onStateChange : null;
  const debugLogLimit = Math.max(20, Number(opts.debugLogLimit) || 200);

  let state = createInitialWorkbookSyncState({
    documentRevision: opts.documentRevision,
    runtimeRevision: opts.runtimeRevision,
    appliedSyncKey: opts.appliedSyncKey,
  });
  let deferredApplyTimer = null;
  let saveFlushTimer = null;
  let transitionSequence = 0;
  const debugLog = [];

  function pushDebugEntry(entry) {
    debugLog.push(entry);
    if (debugLog.length > debugLogLimit) {
      debugLog.splice(0, debugLog.length - debugLogLimit);
    }
  }

  function recordTransition(prevState, event, nextState, effects) {
    transitionSequence += 1;
    pushDebugEntry({
      seq: transitionSequence,
      at: Date.now(),
      kind: 'transition',
      event: summarizeEvent(event),
      prevState: summarizeState(prevState),
      nextState: summarizeState(nextState),
      effects: Array.isArray(effects) ? effects.map(summarizeEffect) : [],
    });
  }

  function recordEffectFailure(effect, error) {
    transitionSequence += 1;
    pushDebugEntry({
      seq: transitionSequence,
      at: Date.now(),
      kind: 'effect_error',
      effect: summarizeEffect(effect),
      error: String(error && error.message ? error.message : error || ''),
      state: summarizeState(state),
    });
  }

  function notify(event, effects) {
    if (typeof onStateChange === 'function') {
      onStateChange(state, event, Array.isArray(effects) ? effects : []);
    }
  }

  function getState() {
    return state;
  }

  function getDebugLog() {
    return debugLog.slice();
  }

  function clearDebugLog() {
    debugLog.splice(0, debugLog.length);
  }

  function hasPendingPersistence() {
    return (
      !!state.flushScheduled ||
      !!state.flushTimerActive ||
      !!state.saveInFlight ||
      Number(state.persistedRevision || 0) < Number(state.localRevision || 0)
    );
  }

  function enrichEvent(event) {
    const nextEvent = event && typeof event === 'object' ? { ...event } : { type: '' };
    if (
      nextEvent.type === 'REMOTE_SNAPSHOT_RECEIVED' ||
      nextEvent.type === 'RETRY_DEFERRED_SNAPSHOT'
    ) {
      nextEvent.canApplyRemote = canApplyRemoteWorkbook() === true;
    }
    return nextEvent;
  }

  function dispatch(event) {
    const nextEvent = enrichEvent(event);
    const previousState = state;
    const result = reduceWorkbookSyncEvent(state, nextEvent);
    state = result.state;
    recordTransition(previousState, nextEvent, result.state, result.effects);
    notify(nextEvent, result.effects);
    runEffects(result.effects);
    return state;
  }

  function scheduleDeferredApplyTimer() {
    if (typeof window === 'undefined') return;
    if (deferredApplyTimer) return;
    deferredApplyTimer = window.setTimeout(() => {
      deferredApplyTimer = null;
      dispatch({ type: 'RETRY_DEFERRED_SNAPSHOT' });
    }, 80);
  }

  function scheduleSaveFlushTimer() {
    if (typeof window === 'undefined') return;
    if (saveFlushTimer) return;
    saveFlushTimer = window.setTimeout(() => {
      saveFlushTimer = null;
      dispatch({ type: 'SAVE_TIMER_FIRED' });
    }, 250);
  }

  function scheduleSaveFlushEffect(effect) {
    if (typeof window === 'undefined') return;
    if (saveFlushTimer) return;
    const delayMs = Math.max(250, Math.min(10000, Number(effect && effect.delayMs) || 250));
    saveFlushTimer = window.setTimeout(() => {
      saveFlushTimer = null;
      dispatch({ type: 'SAVE_TIMER_FIRED' });
    }, delayMs);
  }

  function sendSave(effect) {
    if (
      !storage ||
      typeof storage.snapshot !== 'function' ||
      !sheetId
    ) {
      dispatch({
        type: 'SAVE_FAILED',
        message: 'missing_storage_or_sheet',
      });
      return;
    }
    const patchResult =
      storage && typeof storage.getPendingClientWorkbookPatch === 'function'
        ? storage.getPendingClientWorkbookPatch()
        : null;
    if (patchResult && patchResult.hasChanges !== true) {
      if (
        storage &&
        typeof storage.markClientWorkbookPersisted === 'function'
      ) {
        storage.markClientWorkbookPersisted();
      }
      dispatch({
        type: 'SAVE_SUCCEEDED',
        documentRevision:
          storage && typeof storage.getDocumentRevision === 'function'
            ? String(storage.getDocumentRevision() || '')
            : '',
        runtimeRevision: '',
        acknowledgedClientMutationId: Number(effect.clientMutationId || 0),
        targetRevision: Number(effect.targetRevision || 0),
        fetchRemoteSnapshot: false,
      });
      return;
    }
    const documentSnapshot =
      patchResult == null ? buildClientWorkbookSnapshot(storage.snapshot()) : {};
    if (documentSnapshot && typeof documentSnapshot === 'object') {
      documentSnapshot.caches = {};
    }
    rpc(
      'sheets.saveWorkbook',
      sheetId,
      documentSnapshot,
      {
        expectedRevision:
          storage && typeof storage.getDocumentRevision === 'function'
            ? storage.getDocumentRevision()
            : '',
        clientMutationId: Number(effect.clientMutationId || 0),
        runtimeAuthority,
        ...(patchResult && patchResult.hasChanges === true
          ? { clientWorkbookPatch: patchResult.patch }
          : {}),
      },
    )
      .then((result) => {
        const documentRevision = String(
          (result && (result.documentRevision || result.revision)) || '',
        );
        if (
          documentRevision &&
          storage &&
          typeof storage.setDocumentRevision === 'function'
        ) {
          storage.setDocumentRevision(documentRevision);
        }
        if (
          storage &&
          typeof storage.markClientWorkbookPersisted === 'function'
        ) {
          storage.markClientWorkbookPersisted();
        }
        dispatch({
          type: 'SAVE_SUCCEEDED',
          documentRevision,
          runtimeRevision: String((result && result.runtimeRevision) || ''),
          acknowledgedClientMutationId: Number(
            (result && result.acknowledgedClientMutationId) || 0,
          ),
          targetRevision: Number(effect.targetRevision || 0),
          fetchRemoteSnapshot: true,
        });
      })
      .catch((error) => {
        const isConflict =
          error &&
          String(error.error || '').trim().toLowerCase() === 'conflict';
        if (isConflict) {
          const conflictRevision = String(
            (error &&
              error.details &&
              (error.details.documentRevision || error.details.revision)) ||
              '',
          );
          if (
            conflictRevision &&
            storage &&
            typeof storage.setDocumentRevision === 'function'
          ) {
            storage.setDocumentRevision(conflictRevision);
          }
          dispatch({
            type: 'SAVE_CONFLICT',
            documentRevision: conflictRevision,
          });
          return;
        }
        dispatch({
          type: 'SAVE_FAILED',
          message: String(error && error.message ? error.message : error || ''),
        });
      });
  }

  function runEffects(effects) {
    (effects || []).forEach((effect) => {
      const type = String((effect && effect.type) || '');
      try {
        if (type === 'SCHEDULE_DEFERRED_APPLY') {
          scheduleDeferredApplyTimer();
          return;
        }

        if (type === 'SCHEDULE_SAVE_FLUSH') {
          scheduleSaveFlushEffect(effect);
          return;
        }

        if (type === 'SEND_SAVE') {
          sendSave(effect);
          return;
        }

        if (type === 'FETCH_REMOTE_SNAPSHOT') {
          if (typeof fetchRemoteSheetData !== 'function') return;
          fetchRemoteSheetData()
            .then((sheetData) => {
              dispatch({
                type: 'REMOTE_SNAPSHOT_RECEIVED',
                sheetData,
                reason: String(effect.reason || 'fetch'),
              });
            })
            .catch((error) => {
              dispatch({
                type: 'SAVE_FAILED',
                message: String(error && error.message ? error.message : error || ''),
              });
            });
          return;
        }

        if (type === 'APPLY_SNAPSHOT') {
          const sheetData =
            effect && effect.sheetData && typeof effect.sheetData === 'object'
              ? effect.sheetData
              : null;
          if (!sheetData) return;
          if (!canApplyRemoteWorkbook()) {
            dispatch({
              type: 'REMOTE_SNAPSHOT_RECEIVED',
              sheetData,
              reason: 'effect-gated',
            });
            return;
          }
          if (!applyRemoteSheetData(sheetData)) {
            dispatch({
              type: 'REMOTE_SNAPSHOT_RECEIVED',
              sheetData,
              reason: 'apply-failed',
            });
            return;
          }
          dispatch({
            type: 'REMOTE_SNAPSHOT_APPLIED',
            sheetData,
            documentRevision: String(sheetData.documentRevision || ''),
            runtimeRevision: String(sheetData.runtimeRevision || ''),
          });
        }
      } catch (error) {
        recordEffectFailure(effect, error);
        throw error;
      }
    });
  }

  function destroy() {
    if (deferredApplyTimer && typeof window !== 'undefined') {
      window.clearTimeout(deferredApplyTimer);
      deferredApplyTimer = null;
    }
    if (saveFlushTimer && typeof window !== 'undefined') {
      window.clearTimeout(saveFlushTimer);
      saveFlushTimer = null;
    }
  }

  return {
    clearDebugLog,
    dispatch,
    destroy,
    getDebugLog,
    getState,
    hasPendingPersistence,
  };
}
