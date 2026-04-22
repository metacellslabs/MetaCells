import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isAttachmentTextLikelyBinary,
  isAttachmentTextPlaceholder,
  shouldPreferAttachmentArtifactContent,
} from '../imports/lib/attachment-text-placeholder.js';

test('attachment text placeholder detector accepts markdown-wrapped file placeholders', () => {
  assert.equal(isAttachmentTextPlaceholder('[Attached file: brief.pdf]'), true);
  assert.equal(isAttachmentTextPlaceholder('- [Attached file: brief.pdf]'), true);
  assert.equal(isAttachmentTextPlaceholder('1. [Attached file: brief.pdf]'), true);
  assert.equal(isAttachmentTextPlaceholder('Attached file: brief.pdf'), true);
  assert.equal(isAttachmentTextPlaceholder('Real extracted body text'), false);
});

test('attachment text helper detects binary-like inline content', () => {
  assert.equal(
    isAttachmentTextLikelyBinary('PK\u0003\u0004\u0014\u0000\u0006\u0000\u0008\u0000word/document.xml'),
    true,
  );
  assert.equal(
    shouldPreferAttachmentArtifactContent(
      'PK\u0003\u0004\u0014\u0000\u0006\u0000\u0008\u0000word/document.xml',
    ),
    true,
  );
  assert.equal(
    isAttachmentTextLikelyBinary('# Delivery Service Level Agreement\n\n## Purpose'),
    false,
  );
});
