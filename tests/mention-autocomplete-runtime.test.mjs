import test from 'node:test';
import assert from 'node:assert/strict';

import { buildAttachmentSourceValue } from '../imports/engine/attachment-source.js';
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

function buildAppWithAttachmentCells(cellValues) {
  return {
    availableChannels: [],
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    storage: {
      readNamedCells() {
        return {};
      },
      listAllCellIds() {
        return Object.keys(cellValues).map((cellId) => ({
          sheetId: 'sheet-1',
          cellId,
        }));
      },
      getCellNameFor() {
        return '';
      },
      getCellValue(sheetId, cellId) {
        return sheetId === 'sheet-1' ? cellValues[cellId] || '' : '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellState() {
        return 0;
      },
      getCellError() {
        return '';
      },
    },
    isReportTab() {
      return false;
    },
  };
}

function attachmentSource(payload) {
  return buildAttachmentSourceValue(payload);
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

test('mention autocomplete lists materialized file attachments', () => {
  const items = getMentionAutocompleteItems(
    buildAppWithAttachmentCells({
      B4: attachmentSource({
        name: 'ready-video.mp4',
        type: 'video/mp4',
        generated: true,
        generatedAs: 'VIDEO',
        pending: false,
        artifactStatus: 'ready',
        downloadUrl: '/artifacts/video-1',
      }),
    }),
    'ready',
    '',
  );

  assert.deepEqual(
    items.map((item) => ({ kind: item.kind, token: item.token })),
    [{ kind: 'attachment', token: "File:'Sheet 1'!B4" }],
  );
});

test('mention autocomplete does not list pending generated artifacts as files', () => {
  const items = getMentionAutocompleteItems(
    buildAppWithAttachmentCells({
      P5: attachmentSource({
        name: 'jumping-cat.mp4',
        type: 'video/mp4',
        generated: true,
        generatedAs: 'VIDEO',
        pending: false,
        artifactStatus: 'generating',
        downloadUrl: '/artifacts/video-1',
      }),
    }),
    'jumping',
    '',
  );

  assert.deepEqual(items, []);
});
