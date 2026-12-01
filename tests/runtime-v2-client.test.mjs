import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyRuntimeV2PatchToWorkbook,
  collectRuntimeV2AuthoringCells,
  isRuntimeV2ExecutionRollout,
  readRuntimeV2WorkbookPatch,
  runRuntimeV2WorkbookCompute,
} from '../imports/ui/metacell/runtime/runtime-v2-client.js';

test('Runtime V2 client authenticates protected API requests', async () => {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const storedValues = new Map([
    [
      'metacells.auth.session',
      JSON.stringify({
        accessToken: 'runtime-v2-access-token',
        refreshToken: '',
        expiresAt: '',
        user: null,
      }),
    ],
  ]);
  let capturedRequest = null;

  globalThis.window = {
    location: {
      origin: 'http://localhost:3401',
    },
    localStorage: {
      getItem(key) {
        return storedValues.get(key) || null;
      },
      setItem(key, value) {
        storedValues.set(key, String(value));
      },
      removeItem(key) {
        storedValues.delete(key);
      },
    },
  };
  globalThis.fetch = async (input, init) => {
    capturedRequest = { input, init };
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          cellPatchBySheet: {},
        };
      },
    };
  };

  try {
    await readRuntimeV2WorkbookPatch('workbook-1', 'sheet-1');
    assert.equal(
      capturedRequest.init.headers.get('Authorization'),
      'Bearer runtime-v2-access-token',
    );
    assert.equal(
      capturedRequest.input,
      '/api/v2/projections/workbooks/workbook-1/sheets/sheet-1/patch',
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (hadWindow) globalThis.window = originalWindow;
    else delete globalThis.window;
  }
});

test('Runtime V2 submits the complete requested chain before observing any results', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    requests.push({ path, method: init.method, body: init.body && JSON.parse(init.body) });
    if (path.endsWith('/patch')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, cellPatchBySheet: {} }) };
    }
    return { ok: true, status: 202, json: async () => ({ ok: true, command: { state: 'queued' } }) };
  };
  try {
    await assert.rejects(() => runRuntimeV2WorkbookCompute({
      workbookId: 'workbook', sheetId: 'main',
      workbook: { sheets: { main: { cells: {
        B1: { source: 'Translate this', meta: { ai: { resultMode: 'value' } } },
        C1: { source: '=@B1' },
      } } } },
      onPatch: () => { throw new Error('client disconnected'); },
    }), /client disconnected/);
    const computes = requests.filter((request) => request.path.endsWith('/compute'));
    assert.equal(computes.length, 1);
    assert.equal(computes[0].path, '/api/v2/runtime/workbooks/workbook/sheets/main/compute');
    assert.deepEqual(computes[0].body.cellIds, ['B1', 'C1']);
    assert.ok(requests.findIndex((request) => request.path.endsWith('/patch')) > requests.indexOf(computes[0]));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Runtime V2 UI authority accepts explicit execution or v2-only authority', () => {
  assert.equal(
    isRuntimeV2ExecutionRollout({
      source: 'default',
      mode: 'execution',
      killSwitch: false,
    }),
    false,
  );
  assert.equal(
    isRuntimeV2ExecutionRollout({
      source: 'stored',
      mode: 'execution',
      killSwitch: false,
    }),
    true,
  );
  assert.equal(
    isRuntimeV2ExecutionRollout({
      source: 'stored',
      mode: 'execution',
      killSwitch: true,
    }),
    false,
  );
  assert.equal(
    isRuntimeV2ExecutionRollout({
      source: 'default',
      mode: 'v2-only',
      killSwitch: false,
    }),
    true,
  );
  assert.equal(
    isRuntimeV2ExecutionRollout({
      source: 'stored',
      mode: 'v2-only',
      killSwitch: true,
    }),
    false,
  );
});

test('Runtime V2 authoring adapter preserves AI prompts and ordinary formulas', () => {
  const workbook = {
    sheets: {
      main: {
        cells: {
          A1: {
            source: 'a moonlight',
            sourceType: 'raw',
          },
          A3: {
            source: 'in russian: @A1',
            sourceType: 'formula',
            meta: { ai: { resultMode: 'value' } },
          },
          B9: {
            source: '=image(@A3)',
            sourceType: 'formula',
          },
        },
      },
    },
  };
  assert.deepEqual(
    collectRuntimeV2AuthoringCells(workbook, 'main').map((cell) => ({
      cellId: cell.cellId,
      source: cell.source,
      sourceType: cell.sourceType,
    })),
    [
      { cellId: 'A1', source: 'a moonlight', sourceType: 'raw' },
      { cellId: 'A3', source: 'in russian: @A1', sourceType: 'ai-value' },
      { cellId: 'B9', source: '=image(@A3)', sourceType: 'formula' },
    ],
  );
});

test('Runtime V2 projection adapter never falls back to legacy runtime values', () => {
  const workbook = {
    sheets: {
      main: {
        cells: {
          A1: {
            source: 'new source',
            value: 'legacy value',
            displayValue: 'legacy value',
            state: 'resolved',
          },
          B1: {
            source: '=A1',
            value: 'legacy downstream',
            displayValue: 'legacy downstream',
            state: 'resolved',
          },
        },
      },
    },
  };
  const projected = applyRuntimeV2PatchToWorkbook(
    workbook,
    'main',
    {
      main: {
        A1: {
          value: 'v2 value',
          displayValue: 'v2 value',
          state: 'resolved',
          runtimeV2: { projectionVersion: 7 },
        },
      },
    },
    { markMissing: true },
  );
  assert.equal(projected.sheets.main.cells.A1.value, 'v2 value');
  assert.equal(projected.sheets.main.cells.A1.source, 'new source');
  assert.equal(projected.sheets.main.cells.B1.value, '');
  assert.equal(projected.sheets.main.cells.B1.state, 'stale');
  assert.equal(
    projected.sheets.main.cells.B1.displayValue,
    'Waiting for Runtime V2 projection',
  );
  assert.equal(workbook.sheets.main.cells.A1.value, 'legacy value');
});
