import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LEGACY_ATTACHMENT_SOURCE_PREFIX,
  buildAttachmentSourceValue,
} from '../imports/engine/attachment-source.js';
import { preserveMoreCompleteLocalAttachments } from '../imports/ui/app/pages/sheetPageWorkbookHelpers.js';

function attachmentSource(payload) {
  return buildAttachmentSourceValue(payload);
}

function legacyAttachmentSource(payload) {
  return LEGACY_ATTACHMENT_SOURCE_PREFIX + JSON.stringify(payload);
}

function createStorage(workbook) {
  return {
    snapshot() {
      return JSON.parse(JSON.stringify(workbook));
    },
  };
}

test('preserveMoreCompleteLocalAttachments keeps materialized local artifact over generating payload with stale urls', () => {
  const localReady = attachmentSource({
    name: 'clip.mp4',
    type: 'video/mp4',
    generated: true,
    generatedAs: 'VIDEO',
    pending: false,
    binaryArtifactId: 'ready-bin',
    downloadUrl: '/artifacts/ready-bin',
  });
  const remoteGenerating = attachmentSource({
    name: 'clip.mp4',
    type: 'video/mp4',
    generated: true,
    generatedAs: 'VIDEO',
    pending: false,
    artifactStatus: 'generating',
    binaryArtifactId: 'stale-bin',
    downloadUrl: '/artifacts/stale-bin',
  });

  const merged = preserveMoreCompleteLocalAttachments(
    createStorage({
      sheets: {
        'sheet-1': {
          cells: {
            P5: { source: localReady, value: localReady, displayValue: 'VIDEO' },
          },
        },
      },
    }),
    {
      sheets: {
        'sheet-1': {
          cells: {
            P5: {
              source: remoteGenerating,
              value: remoteGenerating,
              displayValue: 'Generating video',
            },
          },
        },
      },
    },
  );

  assert.equal(merged.sheets['sheet-1'].cells.P5.source, localReady);
});

test('preserveMoreCompleteLocalAttachments keeps remote materialized artifact over local pending payload', () => {
  const localPending = attachmentSource({
    name: 'clip.mp4',
    type: 'video/mp4',
    generated: true,
    generatedAs: 'VIDEO',
    pending: false,
    artifactStatus: 'generating',
    binaryArtifactId: 'stale-bin',
    downloadUrl: '/artifacts/stale-bin',
  });
  const remoteReady = attachmentSource({
    name: 'clip.mp4',
    type: 'video/mp4',
    generated: true,
    generatedAs: 'VIDEO',
    pending: false,
    binaryArtifactId: 'ready-bin',
    downloadUrl: '/artifacts/ready-bin',
  });

  const merged = preserveMoreCompleteLocalAttachments(
    createStorage({
      sheets: {
        'sheet-1': {
          cells: {
            P5: { source: localPending, value: localPending },
          },
        },
      },
    }),
    {
      sheets: {
        'sheet-1': {
          cells: {
            P5: { source: remoteReady, value: remoteReady },
          },
        },
      },
    },
  );

  assert.equal(merged.sheets['sheet-1'].cells.P5.source, remoteReady);
});

test('preserveMoreCompleteLocalAttachments uses shared parser for legacy attachment markers', () => {
  const localReady = legacyAttachmentSource({
    name: 'legacy.pdf',
    type: 'application/pdf',
    contentArtifactId: 'content-1',
  });
  const remoteIntent = attachmentSource({
    name: 'legacy.pdf',
    type: 'application/pdf',
    generated: true,
  });

  const merged = preserveMoreCompleteLocalAttachments(
    createStorage({
      sheets: {
        'sheet-1': {
          cells: {
            C3: { source: localReady, value: localReady },
          },
        },
      },
    }),
    {
      sheets: {
        'sheet-1': {
          cells: {
            C3: { source: remoteIntent, value: remoteIntent },
          },
        },
      },
    },
  );

  assert.equal(merged.sheets['sheet-1'].cells.C3.source, localReady);
});
