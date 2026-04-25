import test from 'node:test';
import assert from 'node:assert/strict';

import { SpreadsheetApp } from '../imports/ui/metacell/runtime/bootstrap.js';

test('bootstrap runtime installs editor state methods needed during initial render', () => {
  assert.equal(typeof SpreadsheetApp.prototype.isEditingCell, 'function');
  assert.equal(typeof SpreadsheetApp.prototype.getEditingSessionDraft, 'function');
  assert.equal(typeof SpreadsheetApp.prototype.clearEditingSession, 'function');

  let publishCount = 0;
  const app = {
    activeInput: { id: 'A1' },
    activeSheetId: 'sheet-1',
    editingSession: {
      sheetId: 'sheet-1',
      cellId: 'A1',
      draftRaw: '=SUM(B1:B2)',
      origin: 'cell',
      startedAt: 123,
    },
    publishUiState() {
      publishCount += 1;
    },
  };

  assert.equal(SpreadsheetApp.prototype.isEditingCell.call(app, app.activeInput), true);
  assert.equal(
    SpreadsheetApp.prototype.getEditingSessionDraft.call(app, 'A1'),
    '=SUM(B1:B2)',
  );

  SpreadsheetApp.prototype.clearEditingSession.call(app, { cellId: 'A1' });

  assert.deepEqual(app.editingSession, {
    sheetId: '',
    cellId: '',
    draftRaw: '',
    origin: '',
    startedAt: 0,
  });
  assert.equal(publishCount, 1);
});
