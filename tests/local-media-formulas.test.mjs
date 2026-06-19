import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

function createStorage(cells) {
  return {
    getCellValue(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()] || '';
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
}

test('MUSIC queues a music audio attachment request', () => {
  const calls = [];
  const engine = new FormulaEngine(
    createStorage({ B1: '=MUSIC("upbeat intro")' }),
    {
      generateAudioAttachment(prompt, options) {
        calls.push({ prompt, options });
        return 'pending';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['B1'],
  );

  assert.equal(engine.evaluateCell('sheet-1', 'B1', {}, {}), 'pending');
  assert.equal(calls[0].prompt, 'upbeat intro');
  assert.equal(calls[0].options.mediaKind, 'music');
  assert.equal(calls[0].options.queueMeta.formulaKind, 'music');
});

test('SAY behaves as a speech audio formula alias', () => {
  const calls = [];
  const engine = new FormulaEngine(
    createStorage({ B1: '=SAY("hello")' }),
    {
      generateAudioAttachment(prompt, options) {
        calls.push({ prompt, options });
        return 'pending';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['B1'],
  );

  assert.equal(engine.evaluateCell('sheet-1', 'B1', {}, {}), 'pending');
  assert.equal(calls[0].prompt, 'hello');
  assert.equal(calls[0].options.queueMeta.formulaKind, 'audio');
});

test('CREATE_CONTENT passes attachment media references to the assistant', () => {
  const calls = [];
  const imageAttachment =
    '__ATTACHMENT__:{"name":"frame.png","type":"image/png","binaryArtifactId":"artifact-frame","previewUrl":"/api/artifacts/artifact-frame"}';
  const engine = new FormulaEngine(
    createStorage({
      A1: imageAttachment,
      B1: '=CREATE_CONTENT("make a short video", @A1)',
    }),
    {
      generateContentAttachment(prompt, options) {
        calls.push({ prompt, options });
        return 'pending';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['A1', 'B1'],
  );

  assert.equal(engine.evaluateCell('sheet-1', 'B1', {}, {}), 'pending');
  assert.equal(calls[0].prompt, 'make a short video');
  assert.deepEqual(calls[0].options.media, [
    {
      binaryArtifactId: 'artifact-frame',
      name: 'frame.png',
      type: 'image/png',
    },
  ]);
  assert.equal(calls[0].options.queueMeta.formulaKind, 'content');
});
