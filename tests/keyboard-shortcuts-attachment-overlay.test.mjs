import test from 'node:test';
import assert from 'node:assert/strict';

import { handleWorkbookGlobalKeydown } from '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js';

test('Escape closes the attachment content overlay before other workbook shortcuts run', () => {
  let closed = 0;
  let mentionCalls = 0;
  const app = {
    attachmentContentUiState: {
      open: true,
    },
    hideAttachmentContentOverlay() {
      closed += 1;
    },
    mentionAutocompleteState: {
      open: true,
    },
    handleMentionAutocompleteKeydown() {
      mentionCalls += 1;
      return true;
    },
  };

  const event = {
    key: 'Escape',
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.equal(closed, 1);
  assert.equal(mentionCalls, 0);
});
