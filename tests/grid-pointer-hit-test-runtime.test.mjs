import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveGridCellBodyInputFromEvent,
  resolveGridCellInputFromEvent,
  resolveGridCellInputFromElements,
  resolveGridCellInputFromPoint,
} from '../imports/ui/metacell/runtime/grid-pointer-hit-test-runtime.js';

function createClassList(names = []) {
  const values = new Set(names);
  return {
    contains(name) {
      return values.has(String(name || ''));
    },
  };
}

function createCell(input, table) {
  return {
    children: [input],
    classList: createClassList(),
    getBoundingClientRect() {
      return { left: 0, right: 100, top: 0, bottom: 24 };
    },
    closest(selector) {
      if (selector === 'td') return this;
      if (selector === 'table') return table;
      return null;
    },
    parentElement: null,
  };
}

function createFocusProxy(cell) {
  return {
    classList: createClassList(['cell-focus-proxy']),
    parentElement: cell,
    closest(selector) {
      if (selector === '.cell-focus-proxy') return this;
      if (selector === 'td') return cell;
      if (selector === 'table') return cell ? cell.closest('table') : null;
      return null;
    },
  };
}

function createInput(id, cell) {
  return {
    id,
    parentElement: cell,
    classList: createClassList(['cell-anchor-input']),
    closest(selector) {
      if (selector === 'td') return cell;
      if (selector === 'table') return cell ? cell.closest('table') : null;
      return null;
    },
  };
}

test('elements hit-test resolves the actual topmost grid cell input', () => {
  const table = {};
  const lowerCell = createCell(null, table);
  const lowerInput = createInput('B9', lowerCell);
  lowerCell.children = [lowerInput];

  const upperCell = createCell(null, table);
  const upperInput = createInput('B8', upperCell);
  upperCell.children = [upperInput];

  const resolved = resolveGridCellInputFromElements(
    { table },
    [{ closest: () => null }, lowerInput, upperInput],
  );

  assert.equal(resolved, lowerInput);
});

test('point hit-test prefers DOM point resolution over rectangle fallback', () => {
  const previousDocument = globalThis.document;
  const expectedInput = { id: 'C8' };
  const fallbackInput = { id: 'C7' };
  const fallbackCell = {
    getBoundingClientRect() {
      return { left: 0, right: 100, top: 0, bottom: 30 };
    },
    children: [
      {
        classList: createClassList(['cell-anchor-input']),
        id: fallbackInput.id,
      },
    ],
  };
  const fallbackRow = {
    cells: [{}, fallbackCell],
    getBoundingClientRect() {
      return { top: 0, bottom: 30 };
    },
  };

  globalThis.document = {
    elementsFromPoint() {
      return [
        {
          closest(selector) {
            if (selector === 'td') {
              return {
                children: [
                  {
                    classList: createClassList(['cell-anchor-input']),
                    id: expectedInput.id,
                  },
                ],
                closest(innerSelector) {
                  if (innerSelector === 'table') return table;
                  return null;
                },
              };
            }
            return null;
          },
        },
      ];
    },
    elementFromPoint() {
      return null;
    },
  };

  const table = {
    rows: [{}, fallbackRow],
  };

  try {
    const resolved = resolveGridCellInputFromPoint(
      { table },
      10,
      10,
    );
    assert.equal(resolved && resolved.id, expectedInput.id);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('point hit-test prefers grid surface coordinates over DOM stack when available', () => {
  const previousDocument = globalThis.document;
  const table = { rows: [{}] };
  const overflowCell = createCell(null, table);
  const overflowInput = createInput('C7', overflowCell);
  overflowCell.children = [overflowInput];
  const expectedInput = { id: 'C8' };

  globalThis.document = {
    elementsFromPoint() {
      return [overflowCell];
    },
    elementFromPoint() {
      return overflowCell;
    },
  };

  try {
    const resolved = resolveGridCellInputFromPoint(
      {
        table,
        grid: {
          resolveCellCoordsFromClientPoint() {
            return {
              rowIndex: 8,
              colIndex: 3,
              cell: null,
              region: 'body',
            };
          },
          getInputByCoords(rowIndex, colIndex) {
            if (rowIndex === 8 && colIndex === 3) return expectedInput;
            return null;
          },
        },
      },
      10,
      10,
    );
    assert.equal(resolved, expectedInput);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('event hit-test prefers event target cell over point fallback', () => {
  const table = {};
  const higherCell = createCell(null, table);
  const higherInput = createInput('D7', higherCell);
  higherCell.children = [higherInput];

  const actualCell = createCell(null, table);
  const actualInput = createInput('D8', actualCell);
  actualCell.children = [actualInput];

  const event = {
    target: actualCell,
    clientX: 10,
    clientY: 10,
  };

  const previousDocument = globalThis.document;
  globalThis.document = {
    elementsFromPoint() {
      return [higherCell];
    },
    elementFromPoint() {
      return higherCell;
    },
  };

  try {
    const resolved = resolveGridCellInputFromEvent({ table }, event);
    assert.equal(resolved, actualInput);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('event hit-test prefers a valid event target over stale grid surface coordinates', () => {
  const table = {};
  const actualCell = createCell(null, table);
  actualCell.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 24,
    bottom: 48,
  });
  const actualInput = createInput('D8', actualCell);
  actualCell.children = [actualInput];

  const staleSurfaceInput = { id: 'D7' };
  const event = {
    target: actualCell,
    clientX: 10,
    clientY: 30,
  };

  const resolved = resolveGridCellInputFromEvent(
    {
      table,
      grid: {
        resolveCellCoordsFromClientPoint() {
          return {
            rowIndex: 7,
            colIndex: 4,
            cell: null,
            region: 'body',
          };
        },
        getInputByCoords(rowIndex, colIndex) {
          if (rowIndex === 7 && colIndex === 4) return staleSurfaceInput;
          return null;
        },
      },
    },
    event,
  );

  assert.equal(resolved, actualInput);
});

test('body event hit-test prefers focus proxy owner cell', () => {
  const table = {};
  const cell = createCell(null, table);
  const input = createInput('G8', cell);
  const proxy = createFocusProxy(cell);
  cell.children = [input, proxy];

  const event = {
    target: proxy,
    clientX: 10,
    clientY: 10,
  };

  const resolved = resolveGridCellBodyInputFromEvent({ table }, event);
  assert.equal(resolved, input);
});

test('body event hit-test prefers a valid event target over stale grid surface coordinates', () => {
  const table = {};
  const actualCell = createCell(null, table);
  actualCell.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 24,
    bottom: 48,
  });
  const actualInput = createInput('G8', actualCell);
  actualCell.children = [actualInput];

  const event = {
    target: actualCell,
    clientX: 10,
    clientY: 30,
  };

  const resolved = resolveGridCellBodyInputFromEvent(
    {
      table,
      grid: {
        resolveCellCoordsFromClientPoint() {
          return {
            rowIndex: 7,
            colIndex: 7,
            cell: null,
            region: 'body',
          };
        },
        getInputByCoords(rowIndex, colIndex) {
          if (rowIndex === 7 && colIndex === 7) return { id: 'G7' };
          return null;
        },
      },
    },
    event,
  );

  assert.equal(resolved, actualInput);
});

test('event hit-test ignores overflow target when the point is outside the target cell', () => {
  const table = { rows: [{}] };
  const overflowCell = createCell(null, table);
  overflowCell.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 0,
    bottom: 24,
  });
  const overflowInput = createInput('E7', overflowCell);
  overflowCell.children = [overflowInput];

  const actualCell = createCell(null, table);
  actualCell.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 24,
    bottom: 48,
  });
  const actualInput = createInput('E8', actualCell);
  actualCell.children = [actualInput];

  const event = {
    target: overflowCell,
    clientX: 10,
    clientY: 30,
  };

  const previousDocument = globalThis.document;
  globalThis.document = {
    elementsFromPoint() {
      return [overflowCell, actualCell];
    },
    elementFromPoint() {
      return overflowCell;
    },
  };

  try {
    const resolved = resolveGridCellInputFromEvent({ table }, event);
    assert.equal(resolved, actualInput);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('point hit-test ignores overflow element when the point is outside its owner cell', () => {
  const table = { rows: [{}] };
  const overflowCell = createCell(null, table);
  overflowCell.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 0,
    bottom: 24,
  });
  const overflowInput = createInput('F7', overflowCell);
  overflowCell.children = [overflowInput];

  const actualCell = createCell(null, table);
  actualCell.getBoundingClientRect = () => ({
    left: 0,
    right: 100,
    top: 24,
    bottom: 48,
  });
  const actualInput = createInput('F8', actualCell);
  actualCell.children = [actualInput];

  const previousDocument = globalThis.document;
  globalThis.document = {
    elementsFromPoint() {
      return [overflowCell, actualCell];
    },
    elementFromPoint() {
      return overflowCell;
    },
  };

  try {
    const resolved = resolveGridCellInputFromPoint({ table }, 10, 30);
    assert.equal(resolved, actualInput);
  } finally {
    globalThis.document = previousDocument;
  }
});
