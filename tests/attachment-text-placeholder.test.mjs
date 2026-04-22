import test from 'node:test';
import assert from 'node:assert/strict';

import { isAttachmentTextPlaceholder } from '../imports/lib/attachment-text-placeholder.js';

test('attachment text placeholder detector accepts markdown-wrapped file placeholders', () => {
  assert.equal(isAttachmentTextPlaceholder('[Attached file: brief.pdf]'), true);
  assert.equal(isAttachmentTextPlaceholder('- [Attached file: brief.pdf]'), true);
  assert.equal(isAttachmentTextPlaceholder('1. [Attached file: brief.pdf]'), true);
  assert.equal(isAttachmentTextPlaceholder('Attached file: brief.pdf'), true);
  assert.equal(isAttachmentTextPlaceholder('Real extracted body text'), false);
});
