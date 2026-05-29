import test from 'node:test';
import assert from 'node:assert/strict';

import { getMissingAttachmentJobMessage } from '../imports/api/sheets/attachment-recovery-messages.js';

test('missing generated video job message tells user to update instead of reattach', () => {
  assert.equal(
    getMissingAttachmentJobMessage({
      generated: true,
      type: 'video/mp4',
    }),
    'Video generation has not started yet. Click Update to generate it.',
  );
});

test('missing upload conversion job message still tells user to attach again', () => {
  assert.equal(
    getMissingAttachmentJobMessage({
      type: 'application/pdf',
    }),
    'File conversion job was not found. Try attaching the file again.',
  );
});

test('stale generated image job message is media-specific', () => {
  assert.equal(
    getMissingAttachmentJobMessage({
      generated: true,
      type: 'image/png',
    }, true),
    'Image generation state is stale. Click Update to generate it.',
  );
});
