import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveEditorOverlayShortcutAction } from '../imports/ui/app/components/workbook/editorOverlayShortcut.js';

test('editor overlay shortcuts map cmd/ctrl+1 through cmd/ctrl+5 and cmd/ctrl+enter', () => {
  assert.deepEqual(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: false, key: '1' }),
    { type: 'mode', value: 'none' },
  );
  assert.deepEqual(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: false, key: '2' }),
    { type: 'mode', value: 'value' },
  );
  assert.deepEqual(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: false, key: '3' }),
    { type: 'mode', value: 'list' },
  );
  assert.deepEqual(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: false, key: '4' }),
    { type: 'mode', value: 'table' },
  );
  assert.deepEqual(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: false, key: '5' }),
    { type: 'fullscreen' },
  );
  assert.deepEqual(
    resolveEditorOverlayShortcutAction({
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      key: 'Enter',
    }),
    { type: 'save' },
  );
});

test('editor overlay shortcuts ignore unsupported and alt-modified keys', () => {
  assert.equal(
    resolveEditorOverlayShortcutAction({ metaKey: false, ctrlKey: false, altKey: false, key: '1' }),
    null,
  );
  assert.equal(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: true, key: '1' }),
    null,
  );
  assert.equal(
    resolveEditorOverlayShortcutAction({ metaKey: true, ctrlKey: false, altKey: false, key: 'x' }),
    null,
  );
});
