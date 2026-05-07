import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isInvalidResolvedCellText,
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

test('AI job skip guard rejects technical object string results', () => {
  assert.equal(isInvalidResolvedCellText('[object Object]'), true);
  assert.equal(isInvalidResolvedCellText('[object Promise]'), true);
  assert.equal(isInvalidResolvedCellText('Real provider answer'), false);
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

test('technical object string is not reusable as a computed AI result', () => {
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
    getCellComputedValue() {
      return '[object Object]';
    },
    getCellDisplayValue() {
      return '[object Object]';
    },
    getCellError() {
      return '';
    },
    getCellVersionInfo() {
      return { dependencySignature: 'deps-v1' };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'D4',
      '@@notion_pr_viral value prompt',
      'deps-v1',
      false,
      false,
    ),
    false,
  );
});

test('resolved AI cell is not reusable when source version is newer than computed result', () => {
  const storageService = {
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return { ai: { resultMode: 'table' } };
    },
    getCellState() {
      return 'resolved';
    },
    getCellComputedValue() {
      return 'old provider table';
    },
    getCellDisplayValue() {
      return 'old provider table';
    },
    getCellError() {
      return '';
    },
    getCellVersionInfo() {
      return {
        sourceVersion: 7,
        computedVersion: 2,
        dependencyVersion: 7,
        dependencySignature: 'deps-v1',
      };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'A18',
      'describe actors @A9:A13',
      'deps-v1',
      false,
      false,
    ),
    false,
  );
});
