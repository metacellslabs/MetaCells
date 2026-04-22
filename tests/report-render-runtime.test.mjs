import test from 'node:test';
import assert from 'node:assert/strict';

import { registerMethods, getMethodHandler } from '../lib/rpc.js';
import { hydrateReportMentionTargets } from '../imports/ui/metacell/runtime/report-render-runtime.js';

function createReportRenderApp(overrides = {}) {
  const rerenders = [];
  return {
    sheetDocumentId: 'sheet-doc-1',
    reportMode: 'view',
    hydratedCellTextByKey: Object.create(null),
    pendingHydratedCellTextByKey: Object.create(null),
    storage: {
      storage: {
        getCellRecord(sheetId, cellId) {
          if (sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'A1') {
            return {
              displayValuePayloadRef: { entryId: 'payload-a1', checksum: 'checksum-a1' },
            };
          }
          return null;
        },
      },
    },
    resolveReportReference(token) {
      if (token === 'Sheet!A1') {
        return { sheetId: 'sheet-1', cellId: 'A1', value: 'Short preview...' };
      }
      return null;
    },
    renderReportLiveValues(forceRender) {
      rerenders.push(Boolean(forceRender));
    },
    _rerenders: rerenders,
    ...overrides,
  };
}

test('hydrateReportMentionTargets hydrates repeated scalar mentions once and rerenders the report', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  let payloadCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated mention value' };
    },
  });

  try {
    const app = createReportRenderApp();
    const hydrated = await hydrateReportMentionTargets(
      app,
      'Summary: Sheet!A1 / Sheet!A1',
    );

    assert.equal(hydrated, true);
    assert.equal(payloadCalls, 1);
    assert.deepEqual(app._rerenders, [true]);
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
    });
  }
});

test('hydrateReportMentionTargets hydrates region mentions cell by cell', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  let payloadCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated region cell ' + payloadCalls };
    },
  });

  try {
    const app = createReportRenderApp({
      storage: {
        storage: {
          getCellRecord(sheetId, cellId) {
            if (sheetId !== 'sheet-1') return null;
            var normalized = String(cellId || '').toUpperCase();
            if (normalized === 'A1' || normalized === 'B1') {
              return {
                displayValuePayloadRef: {
                  entryId: 'payload-' + normalized.toLowerCase(),
                  checksum: 'checksum-' + normalized.toLowerCase(),
                },
              };
            }
            return null;
          },
        },
      },
      resolveReportReference(token) {
        if (token === 'Sheet!A1:B1') {
          return {
            type: 'region',
            sheetId: 'sheet-1',
            startCellId: 'A1',
            endCellId: 'B1',
            rows: [['Short A1', 'Short B1']],
          };
        }
        return null;
      },
      parseCellId(cellId) {
        var normalized = String(cellId || '').toUpperCase();
        var col = normalized.charCodeAt(0) - 64;
        var row = Number(normalized.slice(1));
        return { col, row };
      },
      formatCellId(col, row) {
        return String.fromCharCode(64 + Number(col || 0)) + String(row || '');
      },
    });

    const hydrated = await hydrateReportMentionTargets(app, 'Table: Sheet!A1:B1');

    assert.equal(hydrated, true);
    assert.equal(payloadCalls, 2);
    assert.deepEqual(app._rerenders, [true]);
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
    });
  }
});
