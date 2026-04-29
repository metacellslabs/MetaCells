import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isResolvedValueOnlyPreparedPrompt,
} from '../imports/api/ai/index.js';
import {
  canReuseComputedCell,
} from '../imports/api/sheets/server/compute.js';

test('AI job skip guard does not treat prepared prompt text as provider result', () => {
  assert.equal(
    isResolvedValueOnlyPreparedPrompt('in russian: Superior logistics and supply', {
      messages: [
        {
          role: 'user',
          content: 'in russian: Superior logistics and supply',
        },
      ],
    }),
    true,
  );

  assert.equal(
    isResolvedValueOnlyPreparedPrompt('Превосходная логистика и поставки', {
      messages: [
        {
          role: 'user',
          content: 'in russian: Superior logistics and supply',
        },
      ],
    }),
    false,
  );
});

test('AI value prompt echo is not reusable as a computed provider result', () => {
  const prompt = 'in russian: Superior logistics and supply';
  const storageService = {
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    getCellState() {
      return 'resolved';
    },
    getCellComputedValue(_sheetId, cellId) {
      if (cellId === 'F20') return 'Superior logistics and supply';
      return prompt;
    },
    getCellDisplayValue(_sheetId, cellId) {
      if (cellId === 'F20') return 'Superior logistics and supply';
      return prompt;
    },
    getCellVersionInfo() {
      return { dependencySignature: 'deps-v1' };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'B5',
      'in russian: @F20',
      'deps-v1',
      false,
      false,
    ),
    false,
  );
});
