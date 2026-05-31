import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyPendingRuntimeState,
  applyResolvedRuntimeState,
} from '../imports/ui/metacell/runtime/runtime-cell-state-facade.js';

function createRuntimeStateApp() {
  const writes = [];
  return {
    activeSheetId: 'sheet-1',
    writes,
    storage: {
      setCellRuntimeState(sheetId, cellId, patch) {
        writes.push({ sheetId, cellId, patch });
      },
    },
  };
}

test('pending runtime state defaults to pending cell state', () => {
  const app = createRuntimeStateApp();

  assert.equal(
    applyPendingRuntimeState(app, {
      cellId: 'A1',
      placeholder: '...waiting',
    }),
    true,
  );

  assert.equal(app.writes[0].patch.state, 'pending');
});

test('resolved runtime state defaults to resolved cell state', () => {
  const app = createRuntimeStateApp();

  assert.equal(
    applyResolvedRuntimeState(app, {
      cellId: 'A1',
      value: 'done',
    }),
    true,
  );

  assert.equal(app.writes[0].patch.state, 'resolved');
});
