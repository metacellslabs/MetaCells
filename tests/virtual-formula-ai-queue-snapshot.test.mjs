import test from 'node:test';
import assert from 'node:assert/strict';

import {
  __testing as aiTesting,
  registerAIQueueSheetRuntimeHooks,
} from '../imports/api/ai/index.js';

function buildWorkbook(a2Source) {
  return {
    version: 1,
    activeTabId: 'sheet-1',
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {
          A2: { source: a2Source, value: '', displayValue: a2Source },
          B2: {
            source: '=AI("Create a reel scenario for @@A2")',
            value: '',
            displayValue: '',
          },
        },
      },
    },
    namedCells: {},
  };
}

function buildPortableSnapshot(a2Source) {
  return {
    version: 1,
    snapshotFormatVersion: 1,
    complete: true,
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    namedRefs: {},
    cells: [
      {
        sheetId: 'sheet-1',
        cellId: 'A2',
        role: 'input',
        source: a2Source,
        displayPreview: a2Source,
        meta: null,
        versionInfo: {
          sourceVersion: 1,
          dependencyVersion: 1,
          dependencySignature: '',
        },
      },
      {
        sheetId: 'sheet-1',
        cellId: 'B2',
        role: 'derived',
        source: '=AI("Create a reel scenario for @@A2")',
        displayPreview: '',
        meta: null,
        versionInfo: {
          sourceVersion: 1,
          dependencyVersion: 1,
          dependencySignature: '',
        },
      },
    ],
  };
}

function flattenMessageContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') return String(part.text || '');
      return '';
    })
    .join('\n');
}

test('self-contained virtual formula AI queue payload uses portable snapshot over live workbook', async () => {
  aiTesting.setInstalledVirtualFormulaDefinitionsLoader(async () => ({}));
  registerAIQueueSheetRuntimeHooks({
    loadSheetDocumentStorage: async () => buildWorkbook('live workbook role'),
    loadChannelPayloads: async () => ({}),
  });

  const payload = await aiTesting.buildQueuedPayload({
    sheetDocumentId: 'invocation-workbook',
    activeSheetId: 'sheet-1',
    sourceCellId: 'B2',
    formulaKind: 'ask',
    promptTemplate: 'Create a reel scenario for @@A2',
    virtualFormula: {
      selfContained: true,
      packageRevisionId: 'vf_rev_test',
      formulaVersion: '1.0.1',
      snapshotFormatVersion: 1,
      portableWorkbookSnapshot: buildPortableSnapshot('snapshot role'),
      inputOverrides: {
        'sheet-1': {
          A2: 'snapshot role',
        },
      },
      args: ['snapshot role'],
      definitionName: 'REEL_SCENARIO_FOR_ROLE',
      definitionSheetId: 'sheet-1',
      definitionCellId: 'F5',
    },
  });

  const text = (payload.messages || [])
    .map((message) => flattenMessageContent(message.content))
    .join('\n');

  assert.match(text, /snapshot role/);
  assert.doesNotMatch(text, /live workbook role/);
  aiTesting.setInstalledVirtualFormulaDefinitionsLoader(null);
});

test('self-contained virtual formula AI queue payload rejects missing portable snapshot', async () => {
  aiTesting.setInstalledVirtualFormulaDefinitionsLoader(async () => ({}));
  await assert.rejects(
    () =>
      aiTesting.buildQueuedPayload({
        sheetDocumentId: 'invocation-workbook',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B2',
        formulaKind: 'ask',
        promptTemplate: 'Create a reel scenario for @@A2',
        virtualFormula: {
          selfContained: true,
          packageRevisionId: 'vf_rev_missing_snapshot',
          formulaVersion: '1.0.1',
        },
      }),
    /portable workbook snapshot/,
  );
  aiTesting.setInstalledVirtualFormulaDefinitionsLoader(null);
});
