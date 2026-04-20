import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import CONFIRM from '../imports/engine/formulas/CONFIRM.js';
import { createDependencyCollector } from '../imports/api/sheets/server/compute.js';

function buildStorageService(cells) {
  const source = cells && typeof cells === 'object' ? cells : {};
  return {
    getCellValue(_sheetId, cellId) {
      return source[String(cellId || '').toUpperCase()] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return source[String(cellId || '').toUpperCase()] || '';
    },
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return null;
    },
    getCellFormat() {
      return '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellDisplayValue() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
  };
}

function buildFormulaEngine(cells, aiService = { getMode() { return 'auto'; } }) {
  return new FormulaEngine(
    buildStorageService(cells),
    aiService,
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(cells || {}),
  );
}

test('CONFIRM accepts the preprocessed four-argument call shape', () => {
  const runtimeMeta = {};

  const result = CONFIRM.execute({
    args: [
      'Publish this post?',
      '',
      '__ATTACHMENT__:{"name":"poster.png","type":"image/png","binaryArtifactId":"bin-1"}',
      '__CONFIRM_DEFERRED__:0049004e005300540041004700520041004d005f0050004f0053005400280040004200320030002c00200022004c00610075006e00630068002000640061007900220029',
    ],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'F6',
  });

  assert.equal(result, false);
  assert.equal(
    runtimeMeta.actionFormulaInvocation.media,
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","binaryArtifactId":"bin-1"}',
  );
  assert.deepEqual(runtimeMeta.actionFormulaInvocation.deferredAction, {
    source: 'INSTAGRAM_POST(@B20, "Launch day")',
    kind: 'channel',
    formulaName: 'INSTAGRAM_POST',
    preview: 'instagram post',
  });
});

test('CONFIRM accepts the preprocessed media-only call shape', () => {
  const runtimeMeta = {};
  const attachmentSource =
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","binaryArtifactId":"bin-1"}';

  const result = CONFIRM.execute({
    args: [
      'Publish this post?',
      '',
      attachmentSource,
    ],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'F6',
  });

  assert.equal(result, false);
  assert.equal(runtimeMeta.actionFormulaInvocation.media, attachmentSource);
  assert.equal(runtimeMeta.actionFormulaInvocation.deferredAction, null);
});

test('CONFIRM evaluates two-argument media calls without treating media as action', () => {
  const runtimeMeta = {};
  const attachmentSource =
    '__ATTACHMENT__:{"name":"poster.png","type":"image/png","binaryArtifactId":"bin-1"}';
  const engine = buildFormulaEngine({
    B1: attachmentSource,
    C1: '=CONFIRM("Publish this post?", @B1)',
  });
  engine.getRuntimeMeta = () => runtimeMeta;

  const result = engine.evaluateCell('sheet-1', 'C1', {}, {});

  assert.equal(result, false);
  assert.equal(runtimeMeta.actionFormulaInvocation.media, attachmentSource);
  assert.equal(runtimeMeta.actionFormulaInvocation.deferredAction, null);
});

test('CONFIRM rejects unsupported deferred action formulas', () => {
  assert.throws(
    () =>
      CONFIRM.execute({
        args: [
          'Publish this post?',
          '',
          '__ATTACHMENT__:{"name":"poster.png","type":"image/png","binaryArtifactId":"bin-1"}',
          '__CONFIRM_DEFERRED__:0046004f004f0028002900',
        ],
        helpers: {
          firstScalar(value) {
            return value;
          },
        },
        engine: {
          getRuntimeMeta() {
            return {};
          },
        },
        options: {},
        sheetId: 'sheet-1',
        cellId: 'F6',
      }),
    /CONFIRM deferred action does not support FOO yet/,
  );
});

test('pending IMAGE dependency in CONFIRM records attachment dependency for waiting runs', () => {
  const engine = buildFormulaEngine(
    {
      D4: 'Hello ship',
      D7: '=IMAGE(@D4)',
      D11: '=CONFIRM("want to post it?", @D7, INSTAGRAM_POST(@D7, "Launch day"))',
    },
    {
      getMode() {
        return 'auto';
      },
      generateImageAttachment() {
        return '__ATTACHMENT__:{"name":"d7.png","type":"image/png","pending":true,"statusText":"Generating image..."}';
      },
    },
  );
  const dependencyCollector = createDependencyCollector();

  assert.throws(
    () => engine.evaluateCell('sheet-1', 'D11', {}, { dependencyCollector }),
    /#SELECT_FILE/,
  );

  assert.deepEqual(dependencyCollector.snapshot(), {
    cells: [
      { sheetId: 'sheet-1', cellId: 'D7' },
      { sheetId: 'sheet-1', cellId: 'D4' },
    ],
    namedRefs: [],
    channelLabels: [],
    attachments: [{ sheetId: 'sheet-1', cellId: 'D7' }],
  });
});

test('ready attachment in CONFIRM keeps deferred channel action during formula evaluation', () => {
  const runtimeMeta = {};
  const attachmentSource =
    '__ATTACHMENT__:{"name":"d7.png","type":"image/png","binaryArtifactId":"bin-1"}';
  const engine = buildFormulaEngine({
    D7: attachmentSource,
    D11: '=CONFIRM("want to post it?", @D7, INSTAGRAM_POST(@D7, "Launch day"))',
  });
  engine.getRuntimeMeta = () => runtimeMeta;

  const result = engine.evaluateCell('sheet-1', 'D11', {}, {});

  assert.equal(result, false);
  assert.deepEqual(runtimeMeta.actionFormulaInvocation, {
    pending: true,
    kind: 'confirm',
    formulaName: 'CONFIRM',
    message: 'want to post it?',
    media: attachmentSource,
    actorId: '',
    statusText: 'Waiting for confirmation',
    originLabel: 'sheet-1!D11',
    deferredAction: {
      source: 'INSTAGRAM_POST(@D7, "Launch day")',
      kind: 'channel',
      formulaName: 'INSTAGRAM_POST',
      preview: 'instagram post',
    },
  });
});
