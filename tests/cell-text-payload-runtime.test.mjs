import test from 'node:test';
import assert from 'node:assert/strict';

import { registerMethods, getMethodHandler } from '../lib/rpc.js';
import {
  HYDRATED_CELL_TEXT_PURPOSES,
  loadHydratedCellText,
} from '../imports/ui/metacell/runtime/cell-text-payload-runtime.js';

function createPayloadApp(overrides = {}) {
  return {
    sheetDocumentId: 'sheet-doc-1',
    hydratedCellTextByKey: Object.create(null),
    pendingHydratedCellTextByKey: Object.create(null),
    storage: {
      storage: {
        getCellRecord() {
          return {
            displayValuePayloadRef: {
              entryId: 'payload-1',
              checksum: 'checksum-1',
            },
          };
        },
      },
    },
    ...overrides,
  };
}

test('loadHydratedCellText prefers payload hydration and caches the result', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  let payloadCalls = 0;
  let contentCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Hydrated from cell content' };
    },
  });

  try {
    const app = createPayloadApp();
    const first = await loadHydratedCellText(
      app,
      'sheet-1',
      'A1',
      'Short preview...',
    );
    const second = await loadHydratedCellText(
      app,
      'sheet-1',
      'A1',
      'Short preview...',
    );

    assert.equal(first, 'Hydrated from payload ref');
    assert.equal(second, 'Hydrated from payload ref');
    assert.equal(payloadCalls, 1);
    assert.equal(contentCalls, 0);
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('loadHydratedCellText invalidates cached payload text when the payload ref changes', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  let payloadCalls = 0;
  let checksum = 'checksum-1';

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return {
        value:
          payloadCalls === 1
            ? 'Hydrated from first payload ref'
            : 'Hydrated from updated payload ref',
      };
    },
  });

  try {
    const app = createPayloadApp({
      storage: {
        storage: {
          getCellRecord() {
            return {
              displayValuePayloadRef: {
                entryId: 'payload-1',
                checksum,
              },
            };
          },
        },
      },
    });

    const first = await loadHydratedCellText(
      app,
      'sheet-1',
      'A1',
      'Short preview...',
    );
    checksum = 'checksum-2';
    const second = await loadHydratedCellText(
      app,
      'sheet-1',
      'A1',
      'Short preview...',
    );

    assert.equal(first, 'Hydrated from first payload ref');
    assert.equal(second, 'Hydrated from updated payload ref');
    assert.equal(payloadCalls, 2);
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
    });
  }
});

test('loadHydratedCellText can prefer displayValue from cell content fallback', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  let contentCalls = 0;

  registerMethods({
    'sheets.cellPayload': originalCellPayload || undefined,
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return {
        value: '=AI("prompt")',
        displayValue: 'Visible formula answer',
      };
    },
  });

  try {
    const app = createPayloadApp({
      storage: {
        storage: {
          getCellRecord() {
            return null;
          },
        },
      },
    });

    const value = await loadHydratedCellText(
      app,
      'sheet-1',
      'A1',
      '=AI("prompt")',
      '',
      {
        preferDisplayValue: true,
      },
    );

    assert.equal(value, 'Visible formula answer');
    assert.equal(contentCalls, 1);
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('loadHydratedCellText uses explicit display text purpose for cell content fallback', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');

  registerMethods({
    'sheets.cellPayload': originalCellPayload || undefined,
    'sheets.cellContent': async function () {
      return {
        value: '__ATTACHMENT__:{"name":"result.mp4"}',
        displayValue: 'Generated video',
      };
    },
  });

  try {
    const app = createPayloadApp({
      storage: {
        storage: {
          getCellRecord() {
            return null;
          },
        },
      },
    });

    const value = await loadHydratedCellText(
      app,
      'sheet-1',
      'P5',
      'fallback',
      '',
      {
        purpose: HYDRATED_CELL_TEXT_PURPOSES.DISPLAY_TEXT,
      },
    );

    assert.equal(value, 'Generated video');
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('loadHydratedCellText never hydrates source draft purpose from result payloads', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  let payloadCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'result payload' };
    },
  });

  try {
    const app = createPayloadApp();
    const value = await loadHydratedCellText(
      app,
      'sheet-1',
      'A1',
      '=VIDEO("cat")',
      '',
      {
        purpose: HYDRATED_CELL_TEXT_PURPOSES.SOURCE_DRAFT,
      },
    );

    assert.equal(value, '=VIDEO("cat")');
    assert.equal(payloadCalls, 0);
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
    });
  }
});
