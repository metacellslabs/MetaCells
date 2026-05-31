import test from 'node:test';
import assert from 'node:assert/strict';

import { buildAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import {
  recomputeFromRawEdit,
  shouldForceServerRecomputeForRawEdit,
} from '../imports/ui/metacell/runtime/recompute-from-edit-facade.js';

function attachmentSource(payload) {
  return buildAttachmentSourceValue(payload);
}

function createApp() {
  return {
    activeSheetId: 'sheet-1',
    aiService: {
      getMode() {
        return 'auto';
      },
    },
    collectLocalSyncRecomputePlanForCell() {
      return {
        localTargets: ['A1'],
        serverTargets: ['sheet-1!B1'],
        needsServer: true,
      };
    },
    markClientRecomputeTargetsPending() {
      throw new Error('pending generated attachment edits should not mark recompute targets');
    },
    recomputeLocalSyncTargets() {
      throw new Error('pending generated attachment edits should not recompute locally');
    },
    isFormulaLikeRawValue(raw) {
      return String(raw || '').charAt(0) === '=';
    },
    hasDownstreamDependentsForCell() {
      return true;
    },
  };
}

test('raw edit recompute defers generated manual intent attachments', () => {
  const raw = attachmentSource({
    name: 'poster.png',
    type: 'image/png',
    generated: true,
    generatedAs: 'IMAGE',
    pending: false,
    artifactStatus: 'manual_wait',
  });

  assert.equal(
    shouldForceServerRecomputeForRawEdit(createApp(), 'sheet-1', 'P5', raw),
    false,
  );
  assert.deepEqual(
    recomputeFromRawEdit(createApp(), {
      sheetId: 'sheet-1',
      cellId: 'P5',
      rawValue: raw,
    }),
    {
      localTargets: [],
      serverTargets: [],
      needsServer: false,
      deferred: true,
    },
  );
});

test('raw edit recompute defers generated pending attachments even when stale urls exist', () => {
  const raw = attachmentSource({
    name: 'clip.mp4',
    type: 'video/mp4',
    generated: true,
    generatedAs: 'VIDEO',
    pending: false,
    artifactStatus: 'generating',
    downloadUrl: '/artifacts/stale-video',
  });

  assert.equal(
    shouldForceServerRecomputeForRawEdit(createApp(), 'sheet-1', 'P5', raw),
    false,
  );
  assert.equal(
    recomputeFromRawEdit(createApp(), {
      sheetId: 'sheet-1',
      cellId: 'P5',
      rawValue: raw,
    }).deferred,
    true,
  );
});
