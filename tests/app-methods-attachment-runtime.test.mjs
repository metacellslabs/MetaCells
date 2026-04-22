import test from 'node:test';
import assert from 'node:assert/strict';

import { installAttachmentMethods } from '../imports/ui/metacell/runtime/app-methods-attachment.js';

test('handleAttachmentPaste returns false for plain text clipboard before attachment runtime loads', () => {
  function SpreadsheetApp() {}

  installAttachmentMethods(SpreadsheetApp);

  const app = new SpreadsheetApp();
  const result = app.handleAttachmentPaste(
    { id: 'A1' },
    {
      items: [],
      files: [],
      types: ['text/plain', 'text/html', 'text/rtf'],
    },
  );

  assert.equal(result, false);
});
