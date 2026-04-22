import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getMentionAutocompleteContext,
  getMentionAutocompleteItems,
} from '../imports/ui/metacell/runtime/mention-runtime.js';

function buildAppWithNamedCells() {
  return {
    availableChannels: [],
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    storage: {
      readNamedCells() {
        return {
          policyDoc: { sheetId: 'sheet-1', cellId: 'B4' },
          policySummary: { sheetId: 'sheet-1', cellId: 'B5' },
          budgetTotal: { sheetId: 'sheet-1', cellId: 'C7' },
        };
      },
      listAllCellIds() {
        return [{ sheetId: 'sheet-1', cellId: 'B4' }];
      },
      getCellNameFor() {
        return '';
      },
    },
    isReportTab() {
      return false;
    },
  };
}

test('mention autocomplete does not start for a bare at-sign', () => {
  const input = {
    value: '=SUM(@',
    selectionStart: 6,
    selectionEnd: 6,
  };

  assert.equal(getMentionAutocompleteContext(buildAppWithNamedCells(), input), null);
});

test('mention autocomplete returns only matching named cells for @ queries', () => {
  const items = getMentionAutocompleteItems(buildAppWithNamedCells(), 'pol', '@');

  assert.deepEqual(
    items.map((item) => ({ kind: item.kind, token: item.token })),
    [
      { kind: 'named', token: '@policyDoc' },
      { kind: 'named', token: '@policySummary' },
    ],
  );
});

test('mention autocomplete matches by named-cell name, not by location metadata', () => {
  const items = getMentionAutocompleteItems(buildAppWithNamedCells(), 'b4', '@');

  assert.deepEqual(items, []);
});
