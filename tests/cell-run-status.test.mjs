import test from 'node:test';
import assert from 'node:assert/strict';

import { deriveCellRunStatus } from '../imports/ui/metacell/runtime/cell-run-status.js';

function createApp() {
  return {
    isFormulaLikeRawValue(raw) {
      return String(raw || '').trim().charAt(0) === '=';
    },
  };
}

test('cell run status classifies missing references as user-owned errors', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'A1', {
    raw: '=Missing!A1',
    cellState: 'error',
    errorHint: 'Unknown sheet: Missing',
    displayValue: '#REF!',
    computedValue: '#REF!',
    isFormula: true,
  });

  assert.equal(status.state, 'error');
  assert.equal(status.reason, 'missing_reference');
  assert.equal(status.ownership, 'user');
  assert.equal(status.recoverable, false);
  assert.equal(status.title, 'Missing reference');
});

test('cell run status classifies empty AI responses as recoverable provider errors', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'B2', {
    raw: '=ASK("summarize")',
    cellState: 'error',
    errorHint: 'AI provider returned an empty response',
    displayValue: '',
    computedValue: '',
    isFormula: true,
    aiResultMode: 'value',
  });

  assert.equal(status.state, 'error');
  assert.equal(status.reason, 'empty_response');
  assert.equal(status.ownership, 'provider');
  assert.equal(status.recoverable, true);
  assert.equal(status.title, 'No result returned');
});

test('cell run status exposes waiting dependency cells in the title and details', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'C3', {
    raw: '=@B2',
    cellState: 'pending',
    displayValue: '...waiting',
    computedValue: '...',
    waitingDependencyRefs: ['b2'],
    isFormula: true,
  });

  assert.equal(status.state, 'waiting');
  assert.equal(status.reason, 'waiting_dependency');
  assert.deepEqual(status.affectedCells, ['B2']);
  assert.equal(status.title, 'Waiting for B2');
});

test('cell run status preserves previous result while a recalculation is pending', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'D4', {
    raw: '=ASK("new")',
    cellState: 'stale',
    displayValue: 'old answer',
    computedValue: 'old answer',
    isFormula: true,
    aiResultMode: 'value',
  });

  assert.equal(status.state, 'stale');
  assert.equal(status.reason, 'showing_previous_result');
  assert.equal(status.ownership, 'system');
  assert.equal(status.recoverable, true);
  assert.equal(status.showPreviousResult, true);
});

test('cell run status identifies pending attachments as user action waits', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'E5', {
    raw: '__ATTACHMENT__:{"name":"input.pdf","pending":true}',
    cellState: '',
    displayValue: '',
    computedValue: '',
    attachment: { name: 'input.pdf', pending: true },
  });

  assert.equal(status.state, 'waiting');
  assert.equal(status.reason, 'attachment_pending');
  assert.equal(status.ownership, 'user');
  assert.equal(status.title, 'Waiting for file');
});

test('cell run status treats generating artifact status as pending without legacy pending flag', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'F6', {
    raw: '=VIDEO("clip")',
    cellState: '',
    displayValue: '',
    computedValue: '',
    attachment: {
      name: 'clip.mp4',
      type: 'video/mp4',
      generated: true,
      generatedAs: 'VIDEO',
      pending: false,
      artifactStatus: 'generating',
      downloadUrl: '/artifacts/stale-video',
    },
    isFormula: true,
  });

  assert.equal(status.state, 'waiting');
  assert.equal(status.reason, 'attachment_pending');
  assert.equal(status.title, 'Waiting for file');
});

test('cell run status does not classify manual generated intent as waiting file', () => {
  const status = deriveCellRunStatus(createApp(), 'sheet-1', 'G7', {
    raw: '=IMAGE("poster")',
    cellState: '',
    displayValue: '',
    computedValue: '',
    attachment: {
      name: 'poster.png',
      type: 'image/png',
      generated: true,
      generatedAs: 'IMAGE',
      pending: false,
      artifactStatus: 'manual_wait',
    },
    isFormula: true,
  });

  assert.notEqual(status.reason, 'attachment_pending');
  assert.notEqual(status.state, 'waiting');
});
