import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectLocalChannelCommandRuntimeState,
} from '../imports/ui/metacell/runtime/compute-support-runtime.js';
import { CELL_STATUSES } from '../imports/lib/cell-state.js';

test('local channel command runtime snapshot canonicalizes numeric state code', () => {
  const app = {
    storage: {
      listAllCellIds() {
        return [{ sheetId: 'sheet-1', cellId: 'A1' }];
      },
      getCellValue() {
        return '/twitter Post hello';
      },
      getCellDisplayValue() {
        return 'Sending';
      },
      getCellComputedValue() {
        return 'Sending';
      },
      getCellState() {
        return CELL_STATUSES.PENDING;
      },
      getCellError() {
        return '';
      },
    },
  };

  const entries = collectLocalChannelCommandRuntimeState(app);

  assert.equal(entries.length, 1);
  assert.equal(entries[0].state, 'pending');
});
