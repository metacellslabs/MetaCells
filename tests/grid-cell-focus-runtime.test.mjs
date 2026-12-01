import assert from 'node:assert/strict';
import test from 'node:test';

import { focusGridCellInput } from '../imports/ui/metacell/runtime/grid-cell-runtime.js';
import { focusGridCellByArrow } from '../imports/ui/metacell/runtime/grid-navigation-runtime.js';

test('grid cell focus prevents browser centering and scrolls only to nearest edge', () => {
  const focusCalls = [];
  const scrollCalls = [];
  const proxy = {
    classList: {
      contains(className) {
        return className === 'cell-focus-proxy';
      },
    },
    focus(options) {
      focusCalls.push(options);
    },
  };
  const cell = {
    children: [proxy],
    scrollIntoView(options) {
      scrollCalls.push(options);
    },
  };
  const input = { id: 'A24', parentElement: cell };

  assert.equal(focusGridCellInput(input), true);
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);
  assert.deepEqual(scrollCalls, [{ block: 'nearest', inline: 'nearest' }]);
});

test('arrow navigation restores a virtualized target before focusing it', () => {
  const calls = [];
  const currentInput = {
    id: 'A1',
    parentElement: {
      cellIndex: 1,
      parentElement: { rowIndex: 1 },
    },
  };
  const nextProxy = {
    classList: { contains: className => className === 'cell-focus-proxy' },
    focus() {
      calls.push('focus');
    },
  };
  const nextCell = {
    children: [nextProxy],
    scrollIntoView() {},
  };
  const nextInput = { id: 'A2', parentElement: nextCell };
  const grid = {
    getGridBounds() {
      return { rows: 2, cols: 1 };
    },
    getInputByCoords() {
      return nextInput;
    },
    deferViewportRender() {
      calls.push('defer');
    },
    ensureInputRendered(input) {
      calls.push(`render:${input.id}`);
    },
  };

  assert.equal(focusGridCellByArrow(grid, currentInput, 'ArrowDown'), true);
  assert.deepEqual(calls, ['defer', 'render:A2', 'focus']);
});

test('arrow navigation prefers the viewport-aware target renderer', () => {
  const calls = [];
  const currentInput = {
    id: 'A1',
    parentElement: {
      cellIndex: 1,
      parentElement: { rowIndex: 1 },
    },
  };
  const nextInput = {
    id: 'A2',
    parentElement: {
      children: [
        {
          classList: {
            contains(className) {
              return className === 'cell-focus-proxy';
            },
          },
          focus() {
            calls.push('focus');
          },
        },
      ],
      scrollIntoView() {},
    },
  };
  const grid = {
    getGridBounds() {
      return { rows: 2, cols: 1 };
    },
    getInputByCoords() {
      return nextInput;
    },
    ensureNavigationTargetRendered(input, key) {
      calls.push(`window:${input.id}:${key}`);
    },
    ensureInputRendered() {
      calls.push('single');
    },
  };

  assert.equal(focusGridCellByArrow(grid, currentInput, 'ArrowDown'), true);
  assert.deepEqual(calls, ['window:A2:ArrowDown', 'focus']);
});
