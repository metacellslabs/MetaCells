import {
  createInitialWorkbookSyncState,
  getWorkbookSyncKey,
} from './workbook-sync-state.js';
import { WORKBOOK_SYNC_LIFECYCLES } from '../../../lib/cell-state.js';

function withEffects(state, effects) {
  return {
    state,
    effects: Array.isArray(effects) ? effects : [],
  };
}

function deriveSyncKey(event) {
  if (event && event.sheetData) return getWorkbookSyncKey(event.sheetData);
  if (event && event.runtimeRevision) return String(event.runtimeRevision || '');
  if (event && event.documentRevision) return String(event.documentRevision || '');
  return '';
}

function parseRevisionTime(value) {
  const text = String(value || '').trim();
  if (!text) return 0;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function pickNewerRevision(currentRevision, nextRevision) {
  const current = String(currentRevision || '');
  const next = String(nextRevision || '');
  if (!next) return current;
  if (!current || next === current) return next || current;
  const currentTime = parseRevisionTime(current);
  const nextTime = parseRevisionTime(next);
  if (currentTime && nextTime) return nextTime >= currentTime ? next : current;
  return next >= current ? next : current;
}

export function reduceWorkbookSyncEvent(prevState, event) {
  const state = prevState || createInitialWorkbookSyncState();
  const type = String((event && event.type) || '');

  switch (type) {
    case 'BOOTSTRAP_LOADED': {
      const syncKey = deriveSyncKey(event);
      return withEffects(
        {
          ...state,
          lifecycle: WORKBOOK_SYNC_LIFECYCLES.READY,
          documentRevision: String(event.documentRevision || state.documentRevision || ''),
          runtimeRevision: String(event.runtimeRevision || state.runtimeRevision || ''),
          appliedSyncKey: String(syncKey || state.appliedSyncKey || ''),
          dirty: false,
          localRevision: 0,
          persistedRevision: 0,
          saveInFlight: false,
          flushScheduled: false,
          flushTimerActive: false,
          deferredSheetData: null,
          deferredSyncKey: '',
          deferredReason: '',
          conflictRetryCount: 0,
          lastError: null,
        },
        [],
      );
    }

    case 'LOCAL_EDIT_STARTED':
      return withEffects(
        {
          ...state,
          localEditActive: true,
          lifecycle: state.lifecycle === WORKBOOK_SYNC_LIFECYCLES.BOOTING
            ? WORKBOOK_SYNC_LIFECYCLES.BOOTING
            : WORKBOOK_SYNC_LIFECYCLES.EDITING,
        },
        [],
      );

    case 'LOCAL_EDIT_FINISHED':
      return withEffects(
        {
          ...state,
          localEditActive: false,
          lifecycle: state.saveInFlight
            ? WORKBOOK_SYNC_LIFECYCLES.SAVING
            : WORKBOOK_SYNC_LIFECYCLES.READY,
        },
        [],
      );

    case 'LOCAL_MUTATION_APPLIED': {
      const localRevision = Number(state.localRevision || 0) + 1;
      const effects = [];
      if (!state.flushScheduled && !state.flushTimerActive) {
        effects.push({ type: 'SCHEDULE_SAVE_FLUSH' });
      }
      return withEffects(
        {
          ...state,
          dirty: true,
          localRevision,
          flushScheduled: true,
          flushTimerActive: true,
          lifecycle: state.localEditActive
            ? WORKBOOK_SYNC_LIFECYCLES.EDITING
            : WORKBOOK_SYNC_LIFECYCLES.READY,
        },
        effects,
      );
    }

    case 'SAVE_TIMER_FIRED': {
      const persistedRevision = Number(state.persistedRevision || 0);
      const localRevision = Number(state.localRevision || 0);
      if (state.saveInFlight || persistedRevision >= localRevision) {
        return withEffects(
          {
            ...state,
            flushScheduled: false,
            flushTimerActive: false,
            dirty: persistedRevision < localRevision,
          },
          [],
        );
      }
      const clientMutationId = Number(state.nextMutationId || 1);
      return withEffects(
        {
          ...state,
          saveInFlight: true,
          flushScheduled: false,
          flushTimerActive: false,
          nextMutationId: clientMutationId + 1,
          lastSaveTargetRevision: localRevision,
          lifecycle: WORKBOOK_SYNC_LIFECYCLES.SAVING,
        },
        [
          {
            type: 'SEND_SAVE',
            clientMutationId,
            targetRevision: localRevision,
          },
        ],
      );
    }

    case 'SAVE_SUCCEEDED': {
      const persistedRevision = Math.max(
        Number(state.persistedRevision || 0),
        Number(event.targetRevision || state.lastSaveTargetRevision || 0),
      );
      const localRevision = Number(state.localRevision || 0);
      const dirty = persistedRevision < localRevision;
      const effects = [];
      if (dirty) {
        effects.push({ type: 'SCHEDULE_SAVE_FLUSH' });
      }
      if (event && event.fetchRemoteSnapshot === true && state.socketConnected !== true) {
        effects.push({ type: 'FETCH_REMOTE_SNAPSHOT', reason: 'save-succeeded' });
      }
      return withEffects(
        {
          ...state,
          saveInFlight: false,
          dirty,
          persistedRevision,
          flushScheduled: dirty,
          flushTimerActive: dirty,
          lifecycle: WORKBOOK_SYNC_LIFECYCLES.READY,
          documentRevision: pickNewerRevision(
            state.documentRevision,
            event.documentRevision,
          ),
          runtimeRevision: pickNewerRevision(
            state.runtimeRevision,
            event.runtimeRevision,
          ),
          lastAckMutationId: Math.max(
            Number(state.lastAckMutationId || 0),
            Number(event.acknowledgedClientMutationId || 0),
          ),
          conflictRetryCount: 0,
          lastError: null,
        },
        effects,
      );
    }

    case 'SAVE_CONFLICT': {
      const documentRevision = String(
        event.documentRevision || state.documentRevision || '',
      );
      const dirty =
        Number(state.persistedRevision || 0) < Number(state.localRevision || 0);
      const canRetry = !!dirty;
      const retryCount = Number(state.conflictRetryCount || 0) + 1;
      const retryDelayMs = Math.min(8000, 1000 * Math.pow(2, Math.min(3, retryCount - 1)));
      const effects = [{ type: 'FETCH_REMOTE_SNAPSHOT', reason: 'save-conflict' }];
      if (canRetry) {
        effects.push({
          type: 'SCHEDULE_SAVE_FLUSH',
          delayMs: retryDelayMs,
          reason: 'save-conflict',
        });
      }
      return withEffects(
        {
          ...state,
          saveInFlight: false,
          flushScheduled: canRetry,
          flushTimerActive: canRetry,
          lifecycle: canRetry
            ? WORKBOOK_SYNC_LIFECYCLES.READY
            : WORKBOOK_SYNC_LIFECYCLES.CONFLICTED,
          documentRevision,
          dirty,
          conflictRetryCount: retryCount,
          lastError: 'conflict',
        },
        effects,
      );
    }

    case 'SAVE_FAILED': {
      const dirty = Number(state.persistedRevision || 0) < Number(state.localRevision || 0);
      return withEffects(
        {
          ...state,
          saveInFlight: false,
          flushScheduled: dirty,
          flushTimerActive: dirty,
          lifecycle: WORKBOOK_SYNC_LIFECYCLES.READY,
          dirty,
          conflictRetryCount: 0,
          lastError: String(event.message || 'save_failed'),
        },
        dirty ? [{ type: 'SCHEDULE_SAVE_FLUSH' }] : [],
      );
    }

    case 'WS_CONNECTED':
      return withEffects(
        {
          ...state,
          socketConnected: true,
          lifecycle: state.lifecycle === WORKBOOK_SYNC_LIFECYCLES.OFFLINE
            ? WORKBOOK_SYNC_LIFECYCLES.READY
            : state.lifecycle,
        },
        [],
      );

    case 'WS_DISCONNECTED':
      return withEffects(
        {
          ...state,
          socketConnected: false,
          lifecycle: WORKBOOK_SYNC_LIFECYCLES.OFFLINE,
        },
        [],
      );

    case 'REMOTE_PATCH_RECEIVED': {
      const nextSequence = Number(event.sequence || 0);
      if (nextSequence > 0 && nextSequence <= Number(state.lastEventSequence || 0)) {
        return withEffects(state, []);
      }
      return withEffects(
        {
          ...state,
          lastEventSequence:
            nextSequence > 0 ? nextSequence : Number(state.lastEventSequence || 0),
          runtimeRevision: pickNewerRevision(
            state.runtimeRevision,
            event.runtimeRevision,
          ),
          documentRevision: pickNewerRevision(
            state.documentRevision,
            event.documentRevision,
          ),
        },
        [],
      );
    }

    case 'REQUEST_REMOTE_SNAPSHOT':
      return withEffects(
        state,
        [{ type: 'FETCH_REMOTE_SNAPSHOT', reason: String(event.reason || '') }],
      );

    case 'REMOTE_SNAPSHOT_RECEIVED': {
      const syncKey = deriveSyncKey(event);
      if (syncKey && syncKey === String(state.appliedSyncKey || '')) {
        return withEffects(state, []);
      }
      if (event && event.canApplyRemote === true) {
        return withEffects(state, [
          { type: 'APPLY_SNAPSHOT', sheetData: event.sheetData },
        ]);
      }
      return withEffects(
        {
          ...state,
          deferredSheetData: event.sheetData || null,
          deferredSyncKey: String(syncKey || ''),
          deferredReason: String(event.reason || 'gated'),
        },
        [{ type: 'SCHEDULE_DEFERRED_APPLY' }],
      );
    }

    case 'RETRY_DEFERRED_SNAPSHOT': {
      if (!state.deferredSheetData) return withEffects(state, []);
      if (event && event.canApplyRemote === true) {
        return withEffects(state, [
          { type: 'APPLY_SNAPSHOT', sheetData: state.deferredSheetData },
        ]);
      }
      return withEffects(state, [{ type: 'SCHEDULE_DEFERRED_APPLY' }]);
    }

    case 'REMOTE_SNAPSHOT_APPLIED': {
      const syncKey = deriveSyncKey(event);
      return withEffects(
        {
          ...state,
          lifecycle: WORKBOOK_SYNC_LIFECYCLES.READY,
          documentRevision: pickNewerRevision(
            state.documentRevision,
            event.documentRevision,
          ),
          runtimeRevision: pickNewerRevision(
            state.runtimeRevision,
            event.runtimeRevision,
          ),
          appliedSyncKey: String(syncKey || state.appliedSyncKey || ''),
          dirty: false,
          localRevision: 0,
          persistedRevision: 0,
          saveInFlight: false,
          flushScheduled: false,
          flushTimerActive: false,
          deferredSheetData: null,
          deferredSyncKey: '',
          deferredReason: '',
          conflictRetryCount: 0,
          lastError: null,
        },
        [],
      );
    }

    default:
      return withEffects(state, []);
  }
}
