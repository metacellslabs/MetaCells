import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  ATTACHMENT_PENDING_STATES,
  CELL_STATUSES,
  CHANNEL_AUTH_STATES,
  CHANNEL_STATUSES,
  RUNTIME_STATUS_CODES,
  VIRTUAL_FORMULA_RUN_STATUSES,
  getArtifactStatusText,
  getAttachmentLifecycle,
  getCellStatusName,
  isActiveVirtualFormulaRunStatus,
  isManualRunRequiredText,
  isRuntimeInvocationPending,
  isRuntimePendingPlaceholder,
  isRuntimePreviewPending,
  isRuntimeProgressText,
  isRuntimeWaitingText,
  isTerminalVirtualFormulaRunStatus,
  isVirtualFormulaRunStatus,
  normalizeRuntimeInvocationState,
  normalizeRuntimePreviewState,
  normalizeCellState,
  normalizeCellStatusCode,
  normalizeVirtualFormulaRunStatus,
  runtimeStatusText,
} from '../imports/lib/cell-state.js';

test('cell status registry maps stable codes to legacy storage names', () => {
  assert.equal(CELL_STATUSES.FAILED, 5);
  assert.equal(CELL_STATUSES.RESOLVED, 6);
  assert.equal(getCellStatusName(CELL_STATUSES.FAILED), 'error');
  assert.equal(getCellStatusName(CELL_STATUSES.RESOLVED), 'resolved');
  assert.equal(getCellStatusName(CELL_STATUSES.PENDING), 'pending');
});

test('cell status normalization accepts canonical strings and stable codes', () => {
  assert.equal(normalizeCellState('error'), 'error');
  assert.equal(normalizeCellStatusCode('error'), CELL_STATUSES.FAILED);
  assert.equal(normalizeCellStatusCode(CELL_STATUSES.RESOLVED), CELL_STATUSES.RESOLVED);
  assert.equal(normalizeCellStatusCode('unknown', CELL_STATUSES.STALE), CELL_STATUSES.STALE);
});

test('runtime status text registry owns user-visible lifecycle labels', () => {
  assert.equal(
    runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED),
    '(manual: click Update)',
  );
  assert.equal(
    runtimeStatusText(RUNTIME_STATUS_CODES.GENERATING_IMAGE),
    'Generating image...',
  );
  assert.equal(
    runtimeStatusText(RUNTIME_STATUS_CODES.GENERATING_VIDEO),
    'Generating video...',
  );
  assert.equal(runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI), 'Waiting for AI');
  assert.equal(
    runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FOR, {
      waitingRefs: ['B2', 'C3'],
    }),
    'Waiting for 2 cells',
  );
  assert.equal(
    runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_RECOMPUTE_FOR, {
      labels: ['@A1', '@B2'],
    }),
    'Waiting for @A1, @B2 to recompute',
  );
  assert.equal(
    runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION, {
      approvalsCount: 1,
      requiredApprovals: 2,
    }),
    'Waiting for confirmation (1/2)',
  );
});

test('runtime placeholder helpers classify legacy text at the boundary', () => {
  assert.equal(isManualRunRequiredText('(manual: click Update)'), true);
  assert.equal(isRuntimePendingPlaceholder('...'), true);
  assert.equal(isRuntimePendingPlaceholder('(manual: click Update)'), true);
  assert.equal(isRuntimePendingPlaceholder('. . .'), false);
  assert.equal(isRuntimeWaitingText('waiting'), true);
  assert.equal(isRuntimeWaitingText('Waiting for A1'), false);
  assert.equal(
    isRuntimeWaitingText(runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE)),
    true,
  );
  assert.equal(isRuntimeProgressText('AI running'), true);
  assert.equal(isRuntimeProgressText('Calculating'), true);
  assert.equal(isRuntimeProgressText('real value'), false);
});

test('artifact lifecycle status derives display text without statusText logic', () => {
  assert.equal(
    getArtifactStatusText(ARTIFACT_STATUSES.MANUAL_WAIT, 'IMAGE'),
    runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED),
  );
  assert.equal(
    getArtifactStatusText(ARTIFACT_STATUSES.GENERATING, 'VIDEO'),
    runtimeStatusText(RUNTIME_STATUS_CODES.GENERATING_VIDEO),
  );
});

test('attachment lifecycle treats status as authoritative over stale artifact urls', () => {
  assert.equal(ATTACHMENT_PENDING_STATES.PENDING, 'pending');
  assert.equal(ATTACHMENT_PENDING_STATES.CONVERTING, 'converting');
  assert.equal(
    getAttachmentLifecycle({
      artifactStatus: ARTIFACT_STATUSES.GENERATING,
      pending: false,
      binaryArtifactId: 'bin-1',
      downloadUrl: '/artifacts/bin-1',
    }),
    ARTIFACT_LIFECYCLES.PENDING,
  );
  assert.equal(
    getAttachmentLifecycle({
      artifactStatus: ARTIFACT_STATUSES.MANUAL_WAIT,
      binaryArtifactId: 'bin-1',
      downloadUrl: '/artifacts/bin-1',
    }),
    ARTIFACT_LIFECYCLES.INTENT,
  );
  assert.equal(
    getAttachmentLifecycle({
      binaryArtifactId: 'bin-1',
      downloadUrl: '/artifacts/bin-1',
    }),
    ARTIFACT_LIFECYCLES.MATERIALIZED,
  );
});

test('runtime invocation helper accepts legacy pending and explicit states', () => {
  assert.equal(isRuntimeInvocationPending({ pending: true }), true);
  assert.equal(isRuntimeInvocationPending({ state: 'queued' }), true);
  assert.equal(isRuntimeInvocationPending({ status: 'running' }), true);
  assert.equal(isRuntimeInvocationPending({ state: 'completed' }), false);
  assert.equal(normalizeRuntimeInvocationState({ error: 'failed' }), 'failed');
});

test('virtual formula run status helpers own run lifecycle classification', () => {
  assert.equal(VIRTUAL_FORMULA_RUN_STATUSES.CANCELLED, 'cancelled');
  assert.equal(normalizeVirtualFormulaRunStatus({ status: 'RUNNING' }), 'running');
  assert.equal(
    isVirtualFormulaRunStatus(
      { status: 'completed' },
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    ),
    true,
  );
  assert.equal(isActiveVirtualFormulaRunStatus({ status: 'queued' }), true);
  assert.equal(isActiveVirtualFormulaRunStatus({ status: 'waiting' }), true);
  assert.equal(isActiveVirtualFormulaRunStatus({ status: 'completed' }), false);
  assert.equal(isTerminalVirtualFormulaRunStatus({ status: 'failed' }), true);
  assert.equal(isTerminalVirtualFormulaRunStatus({ status: 'cancelled' }), true);
});

test('channel connection status enums cover persisted setup states', () => {
  assert.equal(CHANNEL_STATUSES.PENDING_CONFIG, 'pending-config');
  assert.equal(CHANNEL_STATUSES.REAUTH_REQUIRED, 'reauth-required');
  assert.equal(CHANNEL_AUTH_STATES.PENDING_CONFIG, 'pending-config');
  assert.equal(CHANNEL_AUTH_STATES.OAUTH_IN_PROGRESS, 'oauth-in-progress');
});

test('runtime preview helper accepts legacy pending/loading and explicit states', () => {
  assert.equal(isRuntimePreviewPending({ pending: true }), true);
  assert.equal(isRuntimePreviewPending({ loading: true }), true);
  assert.equal(isRuntimePreviewPending({ status: 'loading' }), true);
  assert.equal(isRuntimePreviewPending({ status: 'ready' }), false);
  assert.equal(normalizeRuntimePreviewState({ error: 'failed' }), 'failed');
});
