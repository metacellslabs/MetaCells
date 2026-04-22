import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveEditorOverlayModalPosition } from '../imports/ui/app/components/workbook/editorOverlayPosition.js';

test('editor overlay tracks the active cell instead of staying centered in the viewport', () => {
  const position = resolveEditorOverlayModalPosition({
    overlayUi: {
      inputLeft: 80,
      inputTop: 220,
      inputWidth: 120,
    },
    viewportWidth: 1440,
    viewportHeight: 900,
    toolbarOffset: 124,
    dragOffset: { x: 0, y: 0 },
  });

  assert.equal(position.left, '20px');
  assert.equal(position.top, '220px');
  assert.equal(position.transform, 'translate(0, 0)');
});

test('editor overlay clamps under the toolbar and near the right viewport edge', () => {
  const position = resolveEditorOverlayModalPosition({
    overlayUi: {
      inputLeft: 1180,
      inputTop: 40,
      inputWidth: 140,
    },
    viewportWidth: 1280,
    viewportHeight: 720,
    toolbarOffset: 124,
    dragOffset: { x: 18, y: -6 },
  });

  assert.equal(position.left, '740px');
  assert.equal(position.top, '140px');
  assert.equal(position.transform, 'translate(18px, -6px)');
});

