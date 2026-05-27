import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { StorageService } from '../imports/engine/storage-service.js';
import { parseSelectDisplayValue } from '../imports/engine/formulas/select-runtime.js';
import { buildCellRenderModel } from '../imports/ui/metacell/runtime/cell-render-model.js';
import { GridManager } from '../imports/ui/metacell/runtime/grid-manager.js';

function createStyle() {
  return {
    setProperty(name, value) {
      this[name] = value;
    },
  };
}

function createClassList(initial) {
  const set = new Set(initial || []);
  return {
    toggle(name, value) {
      const normalized = String(name || '');
      const nextValue = typeof value === 'undefined' ? !set.has(normalized) : !!value;
      if (nextValue) set.add(normalized);
      else set.delete(normalized);
      return nextValue;
    },
    contains(name) {
      return set.has(String(name || ''));
    },
  };
}

function createMockNode(className) {
  const attributes = {};
  return {
    className,
    classList: createClassList(String(className || '').split(/\s+/).filter(Boolean)),
    style: createStyle(),
    innerHTML: '',
    attributes,
    setAttribute(name, value) {
      attributes[String(name || '')] = String(value || '');
    },
    removeAttribute(name) {
      delete attributes[String(name || '')];
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null;
    },
  };
}

function createFormulaEngine(cells, options = {}) {
  const normalizedCells = {};
  Object.keys(cells || {}).forEach((cellId) => {
    normalizedCells[String(cellId || '').toUpperCase()] = String(cells[cellId]);
  });
  const computedValues = options.computedValues || {};
  const displayValues = options.displayValues || {};
  const namedCells = options.namedCells || {};
  const storage = {
    getCellSource(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      const id = String(cellId || '').toUpperCase();
      return Object.prototype.hasOwnProperty.call(displayValues, id)
        ? displayValues[id]
        : normalizedCells[id] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return computedValues[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellMeta() {
      return null;
    },
    getCellFormat() {
      return 'text';
    },
    getGeneratedCellSource() {
      return '';
    },
    getNamedCells() {
      return namedCells;
    },
    listSheetIds() {
      return ['sheet-1'];
    },
    listCellIds() {
      return Object.keys(normalizedCells);
    },
  };
  return new FormulaEngine(
    new StorageService(storage),
    { getMode: () => 'auto' },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(normalizedCells),
  );
}

function createRenderApp(raw, computed, display, overrides = {}) {
  return {
    storage: {
      getCellValue() {
        return raw;
      },
      getCellDisplayValue() {
        return display;
      },
      getCellComputedValue() {
        return computed;
      },
      getCellState() {
        return 'resolved';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    getCellMeta() {
      return null;
    },
    isEditingCell() {
      return false;
    },
    inputById: {},
    ...overrides,
  };
}

test('SELECT exposes named range options and keeps the selected value', () => {
  const runtimeMeta = {};
  const formulaEngine = createFormulaEngine(
    {
      A1: '=SELECT(@region)',
      B1: 'North',
      B2: 'South',
      B3: 'West',
    },
    {
      computedValues: { A1: 'South' },
      namedCells: {
        region: { sheetId: 'sheet-1', startCellId: 'B1', endCellId: 'B3' },
      },
    },
  );

  const value = formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta });

  assert.equal(value, 'South');
  assert.match(runtimeMeta.displayValue, /^__SELECT__:/);
  const selectDisplay = parseSelectDisplayValue(runtimeMeta.displayValue);
  assert.deepEqual(selectDisplay.options, ['North', 'South', 'West']);
  assert.equal(selectDisplay.selected, 'South');
  assert.equal(selectDisplay.selectedValue, 'South');
  assert.deepEqual(
    selectDisplay.optionItems.map(({ label, value, kind }) => ({ label, value, kind })),
    [
      { label: 'North', value: 'North', kind: 'text' },
      { label: 'South', value: 'South', kind: 'text' },
      { label: 'West', value: 'West', kind: 'text' },
    ],
  );
});

test('SELECT accepts lowercase direct range mentions', () => {
  const runtimeMeta = {};
  const formulaEngine = createFormulaEngine(
    {
      A1: '=select(@H14:H17)',
      H14: '1',
      H15: '2',
      H16: '3',
      H17: '4',
    },
    {
      computedValues: { A1: '3' },
    },
  );

  const value = formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta });

  assert.equal(value, '3');
  assert.match(runtimeMeta.displayValue, /^__SELECT__:/);
  const selectDisplay = parseSelectDisplayValue(runtimeMeta.displayValue);
  assert.deepEqual(selectDisplay.options, ['1', '2', '3', '4']);
  assert.equal(selectDisplay.selected, '3');
  assert.equal(selectDisplay.selectedValue, '3');
});

test('SELECT stores typed attachment options and returns attachment values', () => {
  const runtimeMeta = {};
  const attachmentValue =
    '__ATTACHMENT__:' +
    JSON.stringify({
      name: 'deck.pdf',
      type: 'application/pdf',
      binaryArtifactId: 'artifact-1',
    });
  const formulaEngine = createFormulaEngine(
    {
      A1: '=SELECT(@B1:B2)',
      B1: attachmentValue,
      B2: 'Plain',
    },
    {
      computedValues: {
        A1: attachmentValue,
        B1: attachmentValue,
      },
    },
  );

  const value = formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta });
  const selectDisplay = parseSelectDisplayValue(runtimeMeta.displayValue);

  assert.equal(value, attachmentValue);
  assert.equal(selectDisplay.selected, 'deck.pdf');
  assert.equal(selectDisplay.selectedValue, attachmentValue);
  assert.deepEqual(selectDisplay.optionItems[0], {
    label: 'deck.pdf',
    value: attachmentValue,
    kind: 'pdf',
    attachment: {
      name: 'deck.pdf',
      type: 'application/pdf',
      binaryArtifactId: 'artifact-1',
    },
  });
});

test('SELECT render model keeps image attachment values as dropdown controls', () => {
  const imageAttachmentValue =
    '__ATTACHMENT__:' +
    JSON.stringify({
      name: 'poster.png',
      type: 'image/png',
      binaryArtifactId: 'artifact-image-1',
      thumbnails: {
        cell: {
          url: '/artifacts/poster-cell-thumb',
          width: 64,
          height: 64,
          type: 'image/png',
        },
      },
    });
  const formulaEngine = createFormulaEngine(
    {
      H2: '=select(@B1:B2)',
      B1: imageAttachmentValue,
      B2: 'Plain',
    },
    {
      computedValues: {
        H2: imageAttachmentValue,
        B1: imageAttachmentValue,
      },
    },
  );
  const app = createRenderApp(
    '=select(@B1:B2)',
    imageAttachmentValue,
    'poster.png',
    { formulaEngine },
  );

  const model = buildCellRenderModel(app, 'sheet-1', 'H2', {});

  assert.equal(model.displayValue, 'poster.png');
  assert.equal(model.attachment, null);
  assert.deepEqual(model.selectControl, {
    options: ['poster.png', 'Plain'],
    optionItems: [
      {
        label: 'poster.png',
        value: imageAttachmentValue,
        kind: 'image',
        attachment: {
          name: 'poster.png',
          type: 'image/png',
          binaryArtifactId: 'artifact-image-1',
          thumbnails: {
            cell: {
              url: '/artifacts/poster-cell-thumb',
              width: 64,
              height: 64,
              type: 'image/png',
            },
          },
        },
      },
      { label: 'Plain', value: 'Plain', kind: 'text' },
    ],
    selected: 'poster.png',
    selectedValue: imageAttachmentValue,
  });

  const output = createMockNode('cell-output');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml: GridManager.prototype.escapeHtml,
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    model.displayValue,
    false,
    true,
    {
      selectControl: model.selectControl,
      sheetId: model.sheetId,
      cellId: model.cellId,
    },
  );

  assert.match(output.innerHTML, /class='cell-select-thumbnail'/);
  assert.match(output.innerHTML, /poster-cell-thumb/);
  assert.doesNotMatch(output.innerHTML, /attachment-image-preview/);
});

test('SELECT render model and grid render a dropdown while preserving value', () => {
  const display = '__SELECT__:{"options":["North","South"],"selected":"South"}';
  const app = createRenderApp('=SELECT(@region)', 'South', display);
  const model = buildCellRenderModel(app, 'sheet-1', 'A1', {});

  assert.equal(model.displayValue, 'South');
  assert.deepEqual(model.selectControl, {
    options: ['North', 'South'],
    optionItems: [
      { label: 'North', value: 'North', kind: 'text' },
      { label: 'South', value: 'South', kind: 'text' },
    ],
    selected: 'South',
    selectedValue: 'South',
  });

  const output = createMockNode('cell-output');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml: GridManager.prototype.escapeHtml,
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    model.displayValue,
    false,
    true,
    {
      selectControl: model.selectControl,
      sheetId: model.sheetId,
      cellId: model.cellId,
    },
  );

  assert.match(output.innerHTML, /class='cell-select-trigger'/);
  assert.match(output.innerHTML, /class='cell-select-label'>South<\/span>/);
  assert.match(output.innerHTML, /data-options='/);
  assert.equal(output.classList.contains('has-select-control'), true);
});

test('SELECT render model treats persisted display payloads as dropdowns', () => {
  const payload = '__SELECT__:{"options":["1","3","4"],"selected":"1"}';
  const app = createRenderApp(payload, payload, payload);
  const model = buildCellRenderModel(app, 'sheet-1', 'A1', {});

  assert.equal(model.displayValue, '1');
  assert.deepEqual(model.selectControl, {
    options: ['1', '3', '4'],
    optionItems: [
      { label: '1', value: '1', kind: 'text' },
      { label: '3', value: '3', kind: 'text' },
      { label: '4', value: '4', kind: 'text' },
    ],
    selected: '1',
    selectedValue: '1',
  });
});

test('SELECT render model rebuilds dropdowns when display payloads are truncated', () => {
  const formulaEngine = createFormulaEngine(
    {
      A1: '=select(@F4:F5)',
      F4: 'aaa',
      F5: 'bbb',
    },
    {
      computedValues: { A1: 'aaa' },
    },
  );
  const app = createRenderApp(
    '=select(@F4:F5)',
    'aaa',
    '__SELECT__:{"options":["aaa","bbb"],"selected":"aa...',
    { formulaEngine },
  );
  const model = buildCellRenderModel(app, 'sheet-1', 'A1', {});

  assert.equal(model.displayValue, 'aaa');
  assert.deepEqual(model.selectControl, {
    options: ['aaa', 'bbb'],
    optionItems: [
      { label: 'aaa', value: 'aaa', kind: 'text' },
      { label: 'bbb', value: 'bbb', kind: 'text' },
    ],
    selected: 'aaa',
    selectedValue: 'aaa',
  });
});

test('SELECT render model ignores computed values that are not options', () => {
  const display = '__SELECT__:{"options":["aaa","bbb","22"],"selected":"aaa"}';
  const app = createRenderApp('=SELECT(@F4:F6)', 'aaa bbb 22', display);
  const model = buildCellRenderModel(app, 'sheet-1', 'F11', {});

  assert.equal(model.displayValue, 'aaa');
  assert.deepEqual(model.selectControl, {
    options: ['aaa', 'bbb', '22'],
    optionItems: [
      { label: 'aaa', value: 'aaa', kind: 'text' },
      { label: 'bbb', value: 'bbb', kind: 'text' },
      { label: '22', value: '22', kind: 'text' },
    ],
    selected: 'aaa',
    selectedValue: 'aaa',
  });
});
