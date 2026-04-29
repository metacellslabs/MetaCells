import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import '../imports/api/tickets/index.js';
import { invokeMethodWithContext } from '../lib/rpc.js';
import { buildActiveCellDebugTicketPayload } from '../imports/ui/metacell/runtime/cell-debug-ticket-runtime.js';
import { handleWorkbookGlobalKeydown } from '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js';

function buildTicketApp() {
  const raw = {
    E8: 'source text',
    F8: '=@E8',
    G8: '=F8',
  };
  return {
    sheetDocumentId: 'doc-ticket-1',
    activeSheetId: 'sheet-1',
    activeCellId: 'F8',
    activeInput: { id: 'F8' },
    serverWorkbookRevision: 'runtime-1',
    serverPushEventsEnabled: true,
    serverPushConnectionState: 'open',
    getVisibleSheetId() {
      return 'sheet-1';
    },
    isReportActive() {
      return false;
    },
    hasUnsavedFormulaBarEdit() {
      return false;
    },
    storage: {
      getCellValue(_sheetId, cellId) {
        return raw[String(cellId || '').toUpperCase()] || '';
      },
      getCellDisplayValue(_sheetId, cellId) {
        return `display:${String(cellId || '').toUpperCase()}`;
      },
      getCellComputedValue(_sheetId, cellId) {
        return `computed:${String(cellId || '').toUpperCase()}`;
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
      getCellMeta() {
        return {};
      },
      getCellVersionInfo(_sheetId, cellId) {
        return {
          sourceVersion: String(cellId || '').toUpperCase() === 'F8' ? 2 : 1,
          computedVersion: 2,
          dependencyVersion: 2,
          dependencySignature: '',
        };
      },
    },
    formulaEngine: {
      collectExplicitMentionTokens(text) {
        return String(text || '').includes('@E8')
          ? [{ kind: 'plain', token: 'E8', displayToken: '@E8' }]
          : [];
      },
      collectCellDependencies(_sheetId, cellId) {
        if (String(cellId || '').toUpperCase() === 'F8') {
          return [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'E8' }];
        }
        return [];
      },
      isExistingCellId(value) {
        return /^[A-Z]+[0-9]+$/.test(String(value || '').toUpperCase());
      },
      enumerateRegionCellIds() {
        return [];
      },
    },
    getTransitiveDependentSourceKeysForCell(sheetId, cellId) {
      if (sheetId === 'sheet-1' && String(cellId || '').toUpperCase() === 'F8') {
        return ['sheet-1:G8'];
      }
      return [];
    },
  };
}

test('buildActiveCellDebugTicketPayload captures active, mentioned and dependent client states', () => {
  const payload = buildActiveCellDebugTicketPayload(
    buildTicketApp(),
    'F8 still shows stale text',
  );

  assert.equal(payload.problemText, 'F8 still shows stale text');
  assert.deepEqual(payload.activeCell, {
    sheetId: 'sheet-1',
    cellId: 'F8',
    sourceKey: 'sheet-1:F8',
  });
  assert.equal(payload.client.state.activeCell.cellId, 'F8');
  assert.deepEqual(
    payload.client.state.mentionedCells.map((cell) => cell.cellId),
    ['E8'],
  );
  assert.deepEqual(
    payload.client.state.dependentCells.map((cell) => cell.cellId),
    ['G8'],
  );
});

test('cmd+0 opens the active cell ticket prompt', async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let promptCalls = 0;
  globalThis.document = { activeElement: null };
  globalThis.window = {
    prompt(message) {
      promptCalls += 1;
      assert.equal(message, 'Опишите проблему');
      return null;
    },
    alert() {},
    location: { href: 'http://localhost:3000/metacell/doc-ticket-1' },
  };

  try {
    const event = {
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      key: '0',
      preventDefaultCalled: false,
      preventDefault() {
        this.preventDefaultCalled = true;
      },
    };
    const handled = handleWorkbookGlobalKeydown(buildTicketApp(), event);
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(handled, true);
    assert.equal(event.preventDefaultCalled, true);
    assert.equal(promptCalls, 1);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('tickets.createCellDebugTicket writes a new local ticket file', async () => {
  const result = await invokeMethodWithContext(
    {
      userId: 'user-ticket-1',
      user: { id: 'user-ticket-1', email: 'debugger@example.test' },
    },
    'tickets.createCellDebugTicket',
    buildActiveCellDebugTicketPayload(buildTicketApp(), 'Need to inspect F8'),
  );

  assert.equal(result.status, 'new');
  assert.match(result.relativePath, /^tickets\/new\/ticket-/);
  const filePath = path.resolve(
    new URL('..', import.meta.url).pathname,
    result.relativePath,
  );
  const ticket = JSON.parse(await fs.readFile(filePath, 'utf8'));
  assert.equal(ticket.problemText, 'Need to inspect F8');
  assert.equal(ticket.createdBy.email, 'debugger@example.test');
  assert.equal(ticket.activeCell.cellId, 'F8');
  assert.equal(ticket.client.state.dependentCells[0].cellId, 'G8');
  await fs.unlink(filePath);
});
