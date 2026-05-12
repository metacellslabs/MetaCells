import test from 'node:test';
import assert from 'node:assert/strict';

import { buildActionRequestInputFingerprint } from '../imports/api/actions/index.js';

test('action request fingerprint ignores transient attachment artifact ids when content id is stable', () => {
  const base = {
    message: 'wow!',
    media: {
      kind: 'attachment',
      name: 'f3.png',
      type: 'image/png',
      contentArtifactId: 'content-1',
      contentHash: 'hash-a',
      binaryArtifactId: 'binary-a',
      url: '/artifacts/binary-a',
      previewUrl: '/artifacts/binary-a',
      thumbnails: {
        cell: { binaryArtifactId: 'thumb-a', url: '/artifacts/thumb-a' },
      },
    },
  };
  const equivalent = {
    ...base,
    media: {
      ...base.media,
      contentHash: 'hash-b',
      binaryArtifactId: 'binary-b',
      url: '/artifacts/binary-b',
      previewUrl: '/artifacts/binary-b',
      thumbnails: {
        cell: { binaryArtifactId: 'thumb-b', url: '/artifacts/thumb-b' },
      },
    },
  };

  assert.equal(
    buildActionRequestInputFingerprint(base),
    buildActionRequestInputFingerprint(equivalent),
  );
});

test('action request fingerprint changes when stable attachment content id changes', () => {
  const first = buildActionRequestInputFingerprint({
    message: 'wow!',
    media: {
      kind: 'attachment',
      name: 'f3.png',
      type: 'image/png',
      contentArtifactId: 'content-1',
      binaryArtifactId: 'binary-a',
    },
  });
  const second = buildActionRequestInputFingerprint({
    message: 'wow!',
    media: {
      kind: 'attachment',
      name: 'f3.png',
      type: 'image/png',
      contentArtifactId: 'content-2',
      binaryArtifactId: 'binary-a',
    },
  });

  assert.notEqual(first, second);
});
