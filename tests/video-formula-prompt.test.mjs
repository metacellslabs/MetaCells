import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import {
  parseAttachmentSourceValue,
  resolveImageAttachmentSourceToken,
} from '../imports/engine/attachment-source.js';

test('VIDEO preserves commas inside literal prompt strings', () => {
  const prompt =
    '10 sec video : a girl, camera focuses on her face, eyes. then camera moves back';
  const source = `=VIDEO(${JSON.stringify(prompt)})`;
  const calls = [];
  const storageService = {
    getCellValue() {
      return source;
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
  const aiService = {
    generateVideoAttachment(receivedPrompt, options) {
      calls.push({ prompt: receivedPrompt, options });
      return 'pending';
    },
  };
  const engine = new FormulaEngine(
    storageService,
    aiService,
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['G18'],
  );

  assert.equal(engine.evaluateCell('sheet-1', 'G18', {}, {}), 'pending');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, prompt);
  assert.equal(calls[0].options.queueMeta.sourceText, source);
  const pendingAttachment = parseAttachmentSourceValue(calls[0].options.pendingAttachmentSource);
  assert.ok(pendingAttachment);
  assert.equal(pendingAttachment.pending, true);
  assert.match(pendingAttachment.startedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('VIDEO accepts a reference image as the second argument', () => {
  const imageAttachment =
    '__ATTACHMENT__:{"name":"frame.png","type":"image/png","binaryArtifactId":"artifact-frame","previewUrl":"/api/artifacts/artifact-frame"}';
  const calls = [];
  const storageService = {
    getCellValue(_sheetId, cellId) {
      if (cellId === 'A1') return imageAttachment;
      if (cellId === 'B1') return '=VIDEO("animate this frame", @A1, 4)';
      return '';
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
  const aiService = {
    generateVideoAttachment(prompt, options) {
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
  assert.equal(calls[0].prompt, 'animate this frame');
  assert.deepEqual(calls[0].options.referenceImage, {
    binaryArtifactId: 'artifact-frame',
    name: 'frame.png',
    type: 'image/png',
  });
  assert.equal(calls[0].options.durationSeconds, 4);
});

test('attachment source helper resolves image reference tokens from computed cells', () => {
  const imageAttachment =
    '__ATTACHMENT__:{"name":"frame.jpg","type":"image/jpeg","binaryArtifactId":"artifact-frame","previewUrl":"/artifacts/artifact-frame"}';
  const storageService = {
    getCellValue(_sheetId, cellId) {
      if (cellId === 'D3') return '';
      return '';
    },
    getCellComputedValue(_sheetId, cellId) {
      if (cellId === 'D3') return imageAttachment;
      return '';
    },
    readTabs() {
      return [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    },
    resolveNamedCell() {
      return null;
    },
  };

  assert.deepEqual(
    resolveImageAttachmentSourceToken(storageService, 'sheet-1', 'D3'),
    {
      sheetId: 'sheet-1',
      cellId: 'D3',
      name: 'frame.jpg',
      type: 'image/jpeg',
      binaryArtifactId: 'artifact-frame',
      url: '/artifacts/artifact-frame',
      downloadUrl: '/artifacts/artifact-frame',
      previewUrl: '/artifacts/artifact-frame',
    },
  );
});

test('VIDEO treats a numeric second argument as duration when reference image is omitted', () => {
  const calls = [];
  const storageService = {
    getCellValue(_sheetId, cellId) {
      if (cellId === 'B1') return '=VIDEO("animate this frame", 8)';
      return '';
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
  const aiService = {
    generateVideoAttachment(prompt, options) {
      calls.push({ prompt, options });
      return 'pending';
    },
  };
  const engine = new FormulaEngine(
    storageService,
    aiService,
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['B1'],
  );

  assert.equal(engine.evaluateCell('sheet-1', 'B1', {}, {}), 'pending');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, 'animate this frame');
  assert.equal(calls[0].options.referenceImage, null);
  assert.equal(calls[0].options.durationSeconds, 8);
});
