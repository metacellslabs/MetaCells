import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRuntimeV2SpillTargets,
  parseRuntimeV2SpillMatrix,
} from '../imports/api/runtime-v2/spill.js';

test('Runtime V2 list spill parses JSON and line-oriented provider results', () => {
  assert.deepEqual(
    parseRuntimeV2SpillMatrix('["one", "two"]', 'list'),
    [['one'], ['two']],
  );
  assert.deepEqual(
    parseRuntimeV2SpillMatrix('- one\n- two', 'list'),
    [['one'], ['two']],
  );
});

test('Runtime V2 table spill parses object arrays and maps below the source cell', () => {
  const matrix = parseRuntimeV2SpillMatrix(
    '[{"name":"Ada","score":10},{"name":"Lin","score":9}]',
    'table',
  );
  assert.deepEqual(matrix, [
    ['name', 'score'],
    ['Ada', 10],
    ['Lin', 9],
  ]);
  assert.deepEqual(buildRuntimeV2SpillTargets('B3', matrix), [
    { rowIndex: 0, columnIndex: 0, cellId: 'B4', value: 'name' },
    { rowIndex: 0, columnIndex: 1, cellId: 'C4', value: 'score' },
    { rowIndex: 1, columnIndex: 0, cellId: 'B5', value: 'Ada' },
    { rowIndex: 1, columnIndex: 1, cellId: 'C5', value: 10 },
    { rowIndex: 2, columnIndex: 0, cellId: 'B6', value: 'Lin' },
    { rowIndex: 2, columnIndex: 1, cellId: 'C6', value: 9 },
  ]);
});
