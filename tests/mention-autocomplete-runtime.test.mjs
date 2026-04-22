import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMentionAutocompleteSelection,
  getMentionAutocompleteItems,
} from '../imports/ui/metacell/runtime/mention-runtime.js';

function buildAttachmentApp() {
  return {
    availableChannels: [],
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    storage: {
      readNamedCells() {
        return {};
      },
      listAllCellIds() {
        return [{ sheetId: 'sheet-1', cellId: 'B4' }];
      },
      getCellValue() {
        return '__ATTACHMENT__:{"name":"policy.pdf","type":"application/pdf"}';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellNameFor() {
        return '';
      },
    },
    parseAttachmentSource(value) {
      const raw = String(value || '');
      if (!raw.startsWith('__ATTACHMENT__:')) return null;
      return JSON.parse(raw.slice('__ATTACHMENT__:'.length));
    },
    isReportTab() {
      return false;
    },
  };
}

test('attachment mention autocomplete keeps report token and exposes formula token', () => {
  const items = getMentionAutocompleteItems(buildAttachmentApp(), 'B4', '@');
  const attachmentItem = items.find((item) => item.kind === 'attachment');

  assert.ok(attachmentItem);
  assert.equal(attachmentItem.token, "File:@'Sheet 1'!B4");
  assert.equal(attachmentItem.formulaToken, "@'Sheet 1'!B4");
});

test('mention autocomplete inserts formula token outside the report editor', () => {
  const input = {
    value: '=',
    selectionStart: 1,
    selectionEnd: 1,
    focused: false,
    focus() {
      this.focused = true;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
  };

  const app = {
    formulaInput: input,
    activeInput: { id: 'A1' },
    mentionAutocompleteState: {
      input,
      start: 1,
      end: 1,
      items: [
        {
          token: "File:@'Sheet 1'!B4",
          formulaToken: "@'Sheet 1'!B4",
        },
      ],
      activeIndex: 0,
    },
    syncFormulaBarDraft(_activeInput, next) {
      this.syncedValue = next;
    },
    syncAIDraftLock() {},
    syncAIModeUI() {},
    publishUiState() {},
    setEditorSelectionRange(start, end, target) {
      target.setSelectionRange(start, end);
    },
  };

  applyMentionAutocompleteSelection(app, 0);

  assert.equal(input.value, "=@'Sheet 1'!B4");
  assert.equal(app.syncedValue, "=@'Sheet 1'!B4");
  assert.equal(input.selectionStart, 14);
  assert.equal(input.selectionEnd, 14);
  assert.equal(input.focused, true);
  assert.equal(app.mentionAutocompleteState, null);
});

test('report editor mention autocomplete still inserts the report control token', () => {
  const originalNode = globalThis.Node;
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  globalThis.Node = { TEXT_NODE: 3 };
  globalThis.window = {
    getSelection() {
      return {
        removeAllRanges() {},
        addRange() {},
      };
    },
  };
  globalThis.document = {
    createRange() {
      return {
        setStart() {},
        collapse() {},
      };
    },
  };

  try {
    const textNode = {
      nodeType: 3,
      nodeValue: 'See @pol',
    };
    const editor = {
      focused: false,
      focus() {
        this.focused = true;
      },
    };
    const app = {
      mentionAutocompleteState: {
        kind: 'reportEditor',
        input: editor,
        textNode,
        startOffset: 4,
        endOffset: 8,
        items: [
          {
            token: 'File:@policy',
            formulaToken: '@policy',
          },
        ],
        activeIndex: 0,
      },
    };

    applyMentionAutocompleteSelection(app, 0);

    assert.equal(textNode.nodeValue, 'See File:@policy ');
    assert.equal(editor.focused, true);
    assert.equal(app.mentionAutocompleteState, null);
  } finally {
    globalThis.Node = originalNode;
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});
