import test from 'node:test';
import assert from 'node:assert/strict';

import { SpreadsheetApp } from '../imports/ui/metacell/runtime/spreadsheet-app-core.js';
import { CELL_STATUSES } from '../imports/lib/cell-state.js';

test('bound channel auto-send skips numeric pending cell state', () => {
  const app = Object.create(SpreadsheetApp.prototype);
  app.activeSheetId = 'sheet-1';
  app.boundChannelSendSignatures = {};
  app.getCellChannelBinding = () => ({ mode: 'send', id: 'twitter' });
  app.storage = {
    storage: {
      ensureSheet() {
        return {
          cells: {
            A1: {
              source: '/twitter hello',
              value: 'hello',
              displayValue: 'hello',
              state: CELL_STATUSES.PENDING,
              error: '',
            },
          },
        };
      },
    },
  };

  app.maybeDispatchBoundChannelSends();

  assert.deepEqual(app.boundChannelSendSignatures, {});
});
