import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import {
  buildOpenAIImageEditRequestBody,
} from '../imports/api/ai/index.js';
import { AIService } from '../imports/ui/metacell/runtime/ai-service.js';
import { registerMethods, getRegisteredMethods } from '../lib/rpc.js';

function createStorage(cells) {
  const normalizedCells = cells && typeof cells === 'object' ? cells : {};
  return {
    getCellValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellFormat() {
      return 'text';
    },
    getCellMeta() {
      return null;
    },
    getGeneratedCellSource() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
    listGeneratedCellsBySource() {
      return [];
    },
    getCellVersionInfo() {
      return { sourceVersion: 1 };
    },
  };
}

test('IMAGE accepts a reference image as the second argument', () => {
  const imageAttachment =
    '__ATTACHMENT__:{"name":"source.png","type":"image/png","binaryArtifactId":"artifact-source","previewUrl":"/api/artifacts/artifact-source"}';
  const calls = [];
  const storageService = createStorage({
    A1: imageAttachment,
    B1: '=IMAGE("change the background to white", @A1)',
  });
  const aiService = {
    generateImageAttachment(prompt, options) {
      calls.push({ prompt, options });
      return 'pending';
    },
  };
  const engine = new FormulaEngine(
    storageService,
    aiService,
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['A1', 'B1'],
  );

  assert.equal(engine.evaluateCell('sheet-1', 'B1', {}, {}), 'pending');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, 'change the background to white');
  assert.deepEqual(calls[0].options.referenceImage, {
    binaryArtifactId: 'artifact-source',
    name: 'source.png',
    type: 'image/png',
  });
});

test('AIService sends IMAGE reference image through cache key and RPC payload', async () => {
  const previousMethods = getRegisteredMethods();
  const calls = [];
  registerMethods({
    ...previousMethods,
    'ai.generateImageAttachment': async (prompt, options) => {
      calls.push({ prompt, options });
      return '__ATTACHMENT__:{"name":"edited.png","type":"image/png","binaryArtifactId":"edited"}';
    },
  });
  try {
    const storageService = {
      getCacheValue() {
        return undefined;
      },
      setCacheValue() {},
      getCellState() {
        return 'resolved';
      },
      getAIMode() {
        return 'auto';
      },
    };
    const service = new AIService(storageService, () => {}, {
      sheetDocumentId: 'doc-1',
      getActiveSheetId() {
        return 'sheet-1';
      },
    });
    service.autoDebounceMs = 0;

    const result = service.generateImageAttachment('make it brighter', {
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B1',
        formulaKind: 'image',
      },
      referenceImage: {
        binaryArtifactId: 'artifact-source',
        name: 'source.png',
        type: 'image/png',
      },
    });

    assert.match(String(result || ''), /"pending":true/);
    await service.waitForPendingRequests();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].prompt, 'make it brighter');
    assert.match(calls[0].options.cacheKey, /reference-image:artifact-source/);
    assert.deepEqual(calls[0].options.referenceImage, {
      binaryArtifactId: 'artifact-source',
      name: 'source.png',
      type: 'image/png',
    });
  } finally {
    registerMethods(previousMethods);
  }
});

test('OpenAI image edit payload includes prompt and reference image file', async () => {
  const formData = buildOpenAIImageEditRequestBody(
    'gpt-image-1',
    'change the background',
    { size: '1024x1024' },
    {
      mimeType: 'image/png',
      bytesBase64Encoded: Buffer.from('png-bytes').toString('base64'),
      name: 'source.png',
    },
  );

  assert.equal(formData.get('model'), 'gpt-image-1');
  assert.equal(formData.get('prompt'), 'change the background');
  assert.equal(formData.get('size'), '1024x1024');
  const image = formData.get('image');
  assert.ok(image);
  assert.equal(image.type, 'image/png');
  assert.equal(image.name, 'source.png');
  assert.equal(await image.text(), 'png-bytes');
});
