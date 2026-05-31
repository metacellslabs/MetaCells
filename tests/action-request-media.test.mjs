import test from 'node:test';
import assert from 'node:assert/strict';

import { buildActionRequestMediaPreview } from '../imports/ui/app/components/actions/action-request-media.js';
import { writeStoredAuthSession } from '../lib/auth-client.js';

function createWindow() {
  const storage = new Map();
  return {
    location: {
      origin: 'https://app.metacells.test',
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
  };
}

test.afterEach(() => {
  delete global.window;
});

test('buildActionRequestMediaPreview prefers preview thumbnails for inline action-card images', () => {
  global.window = createWindow();
  writeStoredAuthSession({
    accessToken: 'user-access-token',
    refreshToken: 'refresh-token',
  });

  const preview = buildActionRequestMediaPreview(
    {
      name: 'poster.png',
      type: 'image/png',
      previewUrl: '/artifacts/original-art',
      downloadUrl: '/artifacts/original-art',
      thumbnails: {
        cell: {
          url: '/artifacts/cell-art',
        },
        preview: {
          url: '/artifacts/preview-art',
        },
      },
    },
    'poster.png',
  );

  assert.deepEqual(preview, {
    kind: 'image',
    url: '/artifacts/preview-art?access_token=user-access-token',
    sourceUrl: '/artifacts/original-art?access_token=user-access-token',
    alt: 'poster.png',
    label: 'poster.png',
  });
});

test('buildActionRequestMediaPreview does not open pending generated media urls', () => {
  global.window = createWindow();
  writeStoredAuthSession({
    accessToken: 'user-access-token',
    refreshToken: 'refresh-token',
  });

  const preview = buildActionRequestMediaPreview(
    {
      name: 'poster.png',
      type: 'image/png',
      generated: true,
      generatedAs: 'IMAGE',
      pending: false,
      artifactStatus: 'generating',
      previewUrl: '/artifacts/original-art',
      downloadUrl: '/artifacts/original-art',
      thumbnails: {
        preview: {
          url: '/artifacts/preview-art',
        },
      },
    },
    'poster.png',
  );

  assert.deepEqual(preview, {
    kind: 'label',
    label: 'poster.png',
  });
});
