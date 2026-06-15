import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isInvalidCompletedSheetAIJob,
  isInvalidResolvedCellText,
  isResolvedValueOnlyPreparedPrompt,
  shouldSupersedeAIJobForSameCell,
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

function buildAIJob({
  id,
  dedupeKey,
  sourceVersion,
}) {
  return {
    _id: id,
    dedupeKey,
    payload: {
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B8',
        formulaKind: 'person',
        sourceVersion,
      },
    },
  };
}

test('same dedupe AI job does not supersede itself across repeated computes', () => {
  const current = buildAIJob({
    id: 'job-1',
    dedupeKey: 'chat:same-cell:same-payload',
    sourceVersion: 4,
  });
  const newer = buildAIJob({
    id: 'job-2',
    dedupeKey: 'chat:same-cell:same-payload',
    sourceVersion: 4,
  });

  assert.equal(shouldSupersedeAIJobForSameCell(current, newer), false);
});

test('newer source version AI job supersedes older cell run', () => {
  const current = buildAIJob({
    id: 'job-1',
    dedupeKey: 'chat:same-cell:old-payload',
    sourceVersion: 4,
  });
  const newer = buildAIJob({
    id: 'job-2',
    dedupeKey: 'chat:same-cell:new-payload',
    sourceVersion: 5,
  });

  assert.equal(shouldSupersedeAIJobForSameCell(current, newer), true);
});

test('skipped AI job completions are not reusable as provider results', () => {
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: '',
      resultMeta: {
        reason: 'skip_superseded',
        providerFetch: false,
      },
    }),
    true,
  );
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: '',
      resultMeta: {
        reason: 'waiting_dependencies',
        providerFetch: false,
      },
    }),
    true,
  );
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: 'Real provider answer',
      resultMeta: {
        reason: 'provider_fetch',
        providerFetch: true,
      },
    }),
    false,
  );
});
