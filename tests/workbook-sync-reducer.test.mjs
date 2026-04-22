import test from 'node:test';
import assert from 'node:assert/strict';

import { reduceWorkbookSyncEvent } from '../imports/ui/metacell/runtime/workbook-sync-reducer.js';

test('workbook sync reducer does not move document/runtime revisions backwards', () => {
  const state = {
    documentRevision: '2026-04-20T10:00:10.000Z',
    runtimeRevision: '2026-04-20T10:00:10.000Z',
    appliedSyncKey: '2026-04-20T10:00:10.000Z',
    localRevision: 2,
    persistedRevision: 1,
    saveInFlight: true,
    nextMutationId: 3,
    lastAckMutationId: 1,
    lastEventSequence: 5,
  };

  const saved = reduceWorkbookSyncEvent(state, {
    type: 'SAVE_SUCCEEDED',
    documentRevision: '2026-04-20T10:00:05.000Z',
    runtimeRevision: '2026-04-20T10:00:05.000Z',
    acknowledgedClientMutationId: 1,
    targetRevision: 1,
  }).state;

  assert.equal(saved.documentRevision, '2026-04-20T10:00:10.000Z');
  assert.equal(saved.runtimeRevision, '2026-04-20T10:00:10.000Z');

  const patched = reduceWorkbookSyncEvent(saved, {
    type: 'REMOTE_PATCH_RECEIVED',
    sequence: 6,
    documentRevision: '2026-04-20T10:00:04.000Z',
    runtimeRevision: '2026-04-20T10:00:04.000Z',
  }).state;

  assert.equal(patched.documentRevision, '2026-04-20T10:00:10.000Z');
  assert.equal(patched.runtimeRevision, '2026-04-20T10:00:10.000Z');
  assert.equal(patched.lastEventSequence, 6);
});

test('save success does not fetch remote snapshot while socket is connected', () => {
  const result = reduceWorkbookSyncEvent(
    {
      socketConnected: true,
      localRevision: 1,
      persistedRevision: 0,
      saveInFlight: true,
      flushScheduled: false,
      flushTimerActive: false,
      documentRevision: '2026-04-20T10:00:00.000Z',
      runtimeRevision: '2026-04-20T10:00:00.000Z',
    },
    {
      type: 'SAVE_SUCCEEDED',
      documentRevision: '2026-04-20T10:00:05.000Z',
      runtimeRevision: '2026-04-20T10:00:05.000Z',
      targetRevision: 1,
      fetchRemoteSnapshot: true,
    },
  );

  assert.deepStrictEqual(result.effects, []);
});

test('save success still fetches remote snapshot while socket is disconnected', () => {
  const result = reduceWorkbookSyncEvent(
    {
      socketConnected: false,
      localRevision: 1,
      persistedRevision: 0,
      saveInFlight: true,
      flushScheduled: false,
      flushTimerActive: false,
      documentRevision: '2026-04-20T10:00:00.000Z',
      runtimeRevision: '2026-04-20T10:00:00.000Z',
    },
    {
      type: 'SAVE_SUCCEEDED',
      documentRevision: '2026-04-20T10:00:05.000Z',
      runtimeRevision: '2026-04-20T10:00:05.000Z',
      targetRevision: 1,
      fetchRemoteSnapshot: true,
    },
  );

  assert.deepStrictEqual(result.effects, [
    { type: 'FETCH_REMOTE_SNAPSHOT', reason: 'save-succeeded' },
  ]);
});
