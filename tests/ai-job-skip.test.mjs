import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isInvalidCompletedSheetAIJob,
  isWaitingDependenciesCompletedSheetAIJob,
  isRecentAIChatRetryJobReusable,
  isRecentWaitingDependenciesAIChatRetryJobReusable,
  isRecentFailedAIChatJobReusable,
  isCompletedAIChatJobReusableForQueueMeta,
  isInvalidResolvedCellText,
  isResolvedValueOnlyPreparedPrompt,
  isStaleQueuedAIChatJob,
  shouldReuseActiveAIChatJobForSameCell,
  shouldSupersedeAIJobForSameCell,
  isInvalidResolvedCellTextForQueueMeta,
} from '../imports/api/ai/index.js';
import {
  canReuseComputedCell,
} from '../imports/api/sheets/server/compute.js';
import {
  checkCellRunTokenForWorkbook,
} from '../imports/api/sheets/cell-run-token.js';
import {
  __testing as jobsRuntimeTesting,
} from '../imports/api/jobs/index.js';
import {
  isInvalidAIResultCacheValue,
  isSkippedAIJobResultEnvelope,
} from '../imports/ui/metacell/runtime/ai-service.js';

test('AI job skip guard does not treat prepared prompt text as provider result', () => {
  assert.equal(
    isResolvedValueOnlyPreparedPrompt('in russian: Superior logistics and supply', {
      messages: [
        {
          role: 'user',
          content: 'in russian: Superior logistics and supply',
        },
      ],
    }),
    true,
  );

  assert.equal(
    isResolvedValueOnlyPreparedPrompt('Превосходная логистика и поставки', {
      messages: [
        {
          role: 'user',
          content: 'in russian: Superior logistics and supply',
        },
      ],
    }),
    false,
  );
});

test('JetStream AI jobs use lease timeout as ack wait, not full AI timeout', () => {
  const config = jobsRuntimeTesting.getJetStreamHandlerConfig('ai.request_chat');

  assert.equal(config.ackWaitMs, 60_000);
  assert.equal(config.maxDeliver, 100);
  assert.ok(config.ackWaitMs < 180_000);
});

test('AI job skip guard rejects technical object string results', () => {
  assert.equal(isInvalidResolvedCellText('[object Object]'), true);
  assert.equal(isInvalidResolvedCellText('[object Promise]'), true);
  assert.equal(isInvalidResolvedCellText('1782751651512'), true);
  assert.equal(isInvalidResolvedCellText('$1782751651512'), true);
  assert.equal(isInvalidResolvedCellText('Real provider answer'), false);
});

test('AI job skip guard rejects scalar-only answers for descriptive prompts', () => {
  assert.equal(
    isInvalidResolvedCellTextForQueueMeta('1000', {
      promptTemplate: '@@marketer describe 3-5 ICPS for @B2',
    }),
    true,
  );
  assert.equal(
    isInvalidResolvedCellTextForQueueMeta('$150,000', {
      promptTemplate: 'describe landing page that explains solution @B11',
    }),
    true,
  );
  assert.equal(
    isInvalidResolvedCellTextForQueueMeta('0.0004', {
      promptTemplate: 'What percentage of a population does your @B7 represent?',
    }),
    false,
  );
  assert.equal(
    isInvalidResolvedCellTextForQueueMeta('400000', {
      promptTemplate: 'assess the total market size for @B2',
    }),
    false,
  );
});

test('AI value prompt echo is not reusable as a computed provider result', () => {
  const prompt = 'in russian: Superior logistics and supply';
  const storageService = {
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    getCellState() {
      return 'resolved';
    },
    getCellComputedValue(_sheetId, cellId) {
      if (cellId === 'F20') return 'Superior logistics and supply';
      return prompt;
    },
    getCellDisplayValue(_sheetId, cellId) {
      if (cellId === 'F20') return 'Superior logistics and supply';
      return prompt;
    },
    getCellVersionInfo() {
      return { dependencySignature: 'deps-v1' };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'B5',
      'in russian: @F20',
      'deps-v1',
      false,
      false,
    ),
    false,
  );
});

test('technical object string is not reusable as a computed AI result', () => {
  const storageService = {
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    getCellState() {
      return 'resolved';
    },
    getCellComputedValue() {
      return '[object Object]';
    },
    getCellDisplayValue() {
      return '[object Object]';
    },
    getCellError() {
      return '';
    },
    getCellVersionInfo() {
      return { dependencySignature: 'deps-v1' };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'D4',
      '@@notion_pr_viral value prompt',
      'deps-v1',
      false,
      false,
    ),
    false,
  );
});

test('resolved AI cell is not reusable when source version is newer than computed result', () => {
  const storageService = {
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return { ai: { resultMode: 'table' } };
    },
    getCellState() {
      return 'resolved';
    },
    getCellComputedValue() {
      return 'old provider table';
    },
    getCellDisplayValue() {
      return 'old provider table';
    },
    getCellError() {
      return '';
    },
    getCellVersionInfo() {
      return {
        sourceVersion: 7,
        computedVersion: 2,
        dependencyVersion: 7,
        dependencySignature: 'deps-v1',
      };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'A18',
      'describe actors @A9:A13',
      'deps-v1',
      false,
      false,
    ),
    false,
  );
});

test('generated AI list spill cell is not reusable while source is pending', () => {
  const records = {
    B18: {
      generatedBy: '',
      raw: 'List current competitors for @A1',
      meta: { ai: { resultMode: 'list' } },
      state: 'pending',
      value: '...',
      displayValue: 'Waiting for AI response',
      versionInfo: {
        sourceVersion: 4,
        computedVersion: 3,
        dependencyVersion: 3,
        dependencySignature: 'source-deps-v3',
      },
    },
    B19: {
      generatedBy: 'B18',
      raw: 'old competitor',
      meta: null,
      state: 'resolved',
      value: 'old competitor',
      displayValue: 'old competitor',
      versionInfo: {
        sourceVersion: 1,
        computedVersion: 1,
        dependencyVersion: 1,
        dependencySignature: '',
      },
    },
  };
  const storageService = {
    getGeneratedCellSource(_sheetId, cellId) {
      return records[cellId]?.generatedBy || '';
    },
    getCellValue(_sheetId, cellId) {
      return records[cellId]?.raw || '';
    },
    getCellMeta(_sheetId, cellId) {
      return records[cellId]?.meta || null;
    },
    getCellState(_sheetId, cellId) {
      return records[cellId]?.state || 'empty';
    },
    getCellComputedValue(_sheetId, cellId) {
      return records[cellId]?.value || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return records[cellId]?.displayValue || '';
    },
    getCellError() {
      return '';
    },
    getCellVersionInfo(_sheetId, cellId) {
      return records[cellId]?.versionInfo || {};
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'B19',
      'old competitor',
      '',
      false,
      false,
    ),
    false,
  );
});

test('generated AI list spill cell is reusable after source is resolved', () => {
  const records = {
    B18: {
      generatedBy: '',
      raw: 'List current competitors for @A1',
      meta: { ai: { resultMode: 'list' } },
      state: 'resolved',
      value: 'fresh competitor list',
      displayValue: 'fresh competitor list',
      versionInfo: {
        sourceVersion: 4,
        computedVersion: 4,
        dependencyVersion: 4,
        dependencySignature: 'source-deps-v4',
      },
    },
    B19: {
      generatedBy: 'B18',
      raw: 'fresh competitor',
      meta: null,
      state: 'resolved',
      value: 'fresh competitor',
      displayValue: 'fresh competitor',
      versionInfo: {
        sourceVersion: 1,
        computedVersion: 1,
        dependencyVersion: 1,
        dependencySignature: '',
      },
    },
  };
  const storageService = {
    getGeneratedCellSource(_sheetId, cellId) {
      return records[cellId]?.generatedBy || '';
    },
    getCellValue(_sheetId, cellId) {
      return records[cellId]?.raw || '';
    },
    getCellMeta(_sheetId, cellId) {
      return records[cellId]?.meta || null;
    },
    getCellState(_sheetId, cellId) {
      return records[cellId]?.state || 'empty';
    },
    getCellComputedValue(_sheetId, cellId) {
      return records[cellId]?.value || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return records[cellId]?.displayValue || '';
    },
    getCellError() {
      return '';
    },
    getCellVersionInfo(_sheetId, cellId) {
      return records[cellId]?.versionInfo || {};
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'B19',
      'fresh competitor',
      '',
      false,
      false,
    ),
    true,
  );
});

function buildAIJob({
  id,
  dedupeKey,
  sourceVersion,
}) {
  return {
    _id: id,
    dedupeKey,
    payload: {
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B8',
        formulaKind: 'person',
        sourceVersion,
      },
    },
  };
}

test('same dedupe AI job does not supersede itself across repeated computes', () => {
  const current = buildAIJob({
    id: 'job-1',
    dedupeKey: 'chat:same-cell:same-payload',
    sourceVersion: 4,
  });
  const newer = buildAIJob({
    id: 'job-2',
    dedupeKey: 'chat:same-cell:same-payload',
    sourceVersion: 4,
  });

  assert.equal(shouldSupersedeAIJobForSameCell(current, newer), false);
});

test('active same-cell AI job is reused across prompt hash drift only with matching prepared cache', () => {
  const activeJob = {
    _id: 'job-1',
    status: 'running',
    dedupeKey: 'chat:sheet-1:B7:ask::oldhash',
    payload: {
      queueMeta: {
        sourceVersion: 6,
        preparedCacheKey: 'prepared:B7:v6:deps-a',
      },
    },
  };

  assert.equal(
    shouldReuseActiveAIChatJobForSameCell(
      activeJob,
      'chat:sheet-1:B7:ask::newhash',
      {
        sheetDocumentId: 'sheet-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B7',
        formulaKind: 'ask',
        sourceVersion: 6,
        preparedCacheKey: 'prepared:B7:v6:deps-a',
      },
    ),
    true,
  );

  assert.equal(
    shouldReuseActiveAIChatJobForSameCell(
      activeJob,
      'chat:sheet-1:B7:ask::newer-source',
      {
        sheetDocumentId: 'sheet-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B7',
        formulaKind: 'ask',
        sourceVersion: 7,
        preparedCacheKey: 'prepared:B7:v7:deps-a',
      },
    ),
    false,
  );

  assert.equal(
    shouldReuseActiveAIChatJobForSameCell(
      activeJob,
      'chat:sheet-1:B7:ask::new-deps',
      {
        sheetDocumentId: 'sheet-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B7',
        formulaKind: 'ask',
        sourceVersion: 6,
        preparedCacheKey: 'prepared:B7:v6:deps-b',
      },
    ),
    false,
  );
});

test('active same-cell AI job is reused during manual force refresh with matching prepared cache', () => {
  const activeJob = {
    _id: 'job-1',
    status: 'queued',
    dedupeKey: 'chat:sheet-1:B2:ask::oldnonce',
    payload: {
      queueMeta: {
        sourceVersion: 3,
        preparedCacheKey: 'prepared:B2:prompt-and-deps',
      },
    },
  };

  assert.equal(
    shouldReuseActiveAIChatJobForSameCell(
      activeJob,
      'chat:sheet-1:B2:ask::newnonce',
      {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B2',
        formulaKind: 'ask',
        forceRefresh: true,
        manualTriggerAI: true,
        triggeredBy: 'user',
        sourceVersion: 3,
        preparedCacheKey: 'prepared:B2:prompt-and-deps',
      },
    ),
    true,
  );
});

test('stale queued same-cell AI job is republished instead of reused', () => {
  const staleJob = {
    _id: 'job-1',
    status: 'queued',
    attempts: 0,
    dedupeKey: 'chat:sheet-1:B2:ask::oldnonce',
    createdAt: new Date('2026-06-30T13:46:38.000Z'),
    updatedAt: new Date('2026-06-30T13:46:38.000Z'),
    payload: {
      queueMeta: {
        sourceVersion: 3,
        preparedCacheKey: 'prepared:B2:prompt-and-deps',
      },
    },
  };
  const nowMs = Date.parse('2026-06-30T13:50:00.000Z');

  assert.equal(isStaleQueuedAIChatJob(staleJob, nowMs), true);
  assert.equal(
    shouldReuseActiveAIChatJobForSameCell(
      staleJob,
      'chat:sheet-1:B2:ask::newnonce',
      {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'B2',
        formulaKind: 'ask',
        sourceVersion: 3,
        preparedCacheKey: 'prepared:B2:prompt-and-deps',
      },
    ),
    false,
  );
});

test('AI cell run token rejects stale dependency snapshot with same source version', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          B2: {
            source: 'enrich @B1',
            sourceVersion: 3,
            version: 3,
            computedVersion: 7,
            dependencyVersion: 12,
            dependencySignature: 'deps-after-b1-change',
          },
        },
      },
    },
  };

  const result = checkCellRunTokenForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'B2',
    sourceText: 'enrich @B1',
    sourceVersion: 3,
    dependencyVersion: 3,
    dependencySignature: 'deps-before-b1-change',
  });

  assert.equal(result.current, false);
  assert.equal(result.reason, 'dependency-signature-mismatch');
});

test('AI cell run token accepts matching dependency signature despite dependency version reset', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          B2: {
            source: 'enrich @B1',
            sourceVersion: 3,
            version: 3,
            dependencyVersion: 1,
            dependencySignature: 'deps-after-b1-change',
          },
        },
      },
    },
  };

  const result = checkCellRunTokenForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'B2',
    sourceText: 'enrich @B1',
    sourceVersion: 3,
    dependencyVersion: 6,
    dependencySignature: 'deps-after-b1-change',
  });

  assert.equal(result.current, true);
});

test('AI cell run token accepts matching target dependency version after signature counter drift', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          B3: {
            source: 'industry @B2',
            sourceVersion: 3,
            version: 3,
            dependencyVersion: 4,
            dependencySignature:
              '{"cells":[{"sheetId":"sheet-1","cellId":"B2","sourceVersion":3,"computedVersion":3,"dependencyVersion":3}]}',
          },
        },
      },
    },
  };

  const result = checkCellRunTokenForWorkbook(workbook, {
    activeSheetId: 'sheet-1',
    sourceCellId: 'B3',
    sourceText: 'industry @B2',
    sourceVersion: 3,
    dependencyVersion: 4,
    dependencySignature:
      '{"cells":[{"sheetId":"sheet-1","cellId":"B2","sourceVersion":3,"computedVersion":4,"dependencyVersion":4}]}',
  });

  assert.equal(result.current, true);
  assert.equal(result.reason, 'dependency-version-match-after-signature-mismatch');
});

test('newer source version AI job supersedes older cell run', () => {
  const current = buildAIJob({
    id: 'job-1',
    dedupeKey: 'chat:same-cell:old-payload',
    sourceVersion: 4,
  });
  const newer = buildAIJob({
    id: 'job-2',
    dedupeKey: 'chat:same-cell:new-payload',
    sourceVersion: 5,
  });

  assert.equal(shouldSupersedeAIJobForSameCell(current, newer), true);
});

test('recent failed AI chat job suppresses immediate identical re-enqueue', () => {
  const now = new Date('2026-06-29T11:50:30.000Z');
  const failed = {
    type: 'ai.request_chat',
    status: 'failed',
    dedupeKey: 'chat:doc:sheet:B26:ask::same',
    updatedAt: new Date('2026-06-29T11:50:10.000Z'),
  };

  assert.equal(
    isRecentFailedAIChatJobReusable(
      failed,
      'chat:doc:sheet:B26:ask::same',
      now,
      60_000,
    ),
    true,
  );
});

test('old or different failed AI chat jobs do not suppress re-enqueue', () => {
  const now = new Date('2026-06-29T11:50:30.000Z');
  const failed = {
    type: 'ai.request_chat',
    status: 'failed',
    dedupeKey: 'chat:doc:sheet:B26:ask::same',
    updatedAt: new Date('2026-06-29T11:48:00.000Z'),
  };

  assert.equal(
    isRecentFailedAIChatJobReusable(
      failed,
      'chat:doc:sheet:B26:ask::same',
      now,
      60_000,
    ),
    false,
  );
  assert.equal(
    isRecentFailedAIChatJobReusable(
      { ...failed, updatedAt: new Date('2026-06-29T11:50:10.000Z') },
      'chat:doc:sheet:B26:ask::different',
      now,
      60_000,
    ),
    false,
  );
});

test('recent retry AI chat job suppresses immediate invalid-completed retry loop', () => {
  const now = new Date('2026-06-29T12:11:30.000Z');
  const retry = {
    type: 'ai.request_chat',
    status: 'running',
    dedupeKey: 'chat:doc:sheet:B26:ask::same:retry:1782735067236:uuid',
    updatedAt: new Date('2026-06-29T12:11:07.000Z'),
  };

  assert.equal(
    isRecentAIChatRetryJobReusable(
      retry,
      'chat:doc:sheet:B26:ask::same',
      now,
      60_000,
    ),
    true,
  );
});

test('recent waiting-dependencies retry suppresses pending dependency enqueue churn', () => {
  const now = new Date('2026-06-29T16:16:00.000Z');
  const retry = {
    type: 'ai.request_chat',
    status: 'completed',
    dedupeKey: 'chat:doc:sheet:B14:ask::same:retry:1782749746748:uuid',
    updatedAt: new Date('2026-06-29T16:15:46.000Z'),
    result: '',
    resultMeta: {
      skipped: true,
      reason: 'waiting_dependencies',
      providerFetch: false,
    },
  };

  assert.equal(
    isRecentWaitingDependenciesAIChatRetryJobReusable(
      retry,
      'chat:doc:sheet:B14:ask::same',
      now,
      60_000,
    ),
    true,
  );

  assert.equal(
    isRecentWaitingDependenciesAIChatRetryJobReusable(
      { ...retry, resultMeta: { providerFetch: true } },
      'chat:doc:sheet:B14:ask::same',
      now,
      60_000,
    ),
    false,
  );
});

test('completed same-cell AI job is reusable across prompt hash drift for same source version', () => {
  const completed = {
    type: 'ai.request_chat',
    status: 'completed',
    dedupeKey: 'chat:doc:sheet:B2:ask::oldhash',
    payload: {
      queueMeta: {
        sheetDocumentId: 'doc',
        activeSheetId: 'sheet',
        sourceCellId: 'B2',
        formulaKind: 'ask',
        sourceVersion: 3,
        preparedCacheKey: 'AI_CACHE:system\n---\nnew prompt',
      },
    },
    result: 'provider answer',
    resultMeta: {
      reason: 'provider_fetch',
      providerFetch: true,
    },
  };

  assert.equal(
    isCompletedAIChatJobReusableForQueueMeta(completed, {
      sheetDocumentId: 'doc',
      activeSheetId: 'sheet',
      sourceCellId: 'B2',
      formulaKind: 'ask',
      sourceVersion: 3,
      preparedCacheKey: 'AI_CACHE:system\n---\nnew prompt',
    }),
    true,
  );
  assert.equal(
    isCompletedAIChatJobReusableForQueueMeta(completed, {
      sheetDocumentId: 'doc',
      activeSheetId: 'sheet',
      sourceCellId: 'B2',
      formulaKind: 'ask',
      sourceVersion: 4,
      preparedCacheKey: 'AI_CACHE:system\n---\nnew prompt',
    }),
    false,
  );
  assert.equal(
    isCompletedAIChatJobReusableForQueueMeta(completed, {
      sheetDocumentId: 'doc',
      activeSheetId: 'sheet',
      sourceCellId: 'B2',
      formulaKind: 'ask',
      sourceVersion: 3,
      preparedCacheKey: 'AI_CACHE:system\n---\nnew prompt',
      triggeredBy: 'user',
    }),
    false,
  );
  assert.equal(
    isCompletedAIChatJobReusableForQueueMeta(completed, {
      sheetDocumentId: 'doc',
      activeSheetId: 'sheet',
      sourceCellId: 'B2',
      formulaKind: 'ask',
      sourceVersion: 3,
      preparedCacheKey: 'AI_CACHE:system\n---\nchanged prompt',
    }),
    false,
  );
  assert.equal(
    isCompletedAIChatJobReusableForQueueMeta(
      {
        ...completed,
        payload: {
          queueMeta: {
            sheetDocumentId: 'doc',
            activeSheetId: 'sheet',
            sourceCellId: 'B2',
            formulaKind: 'ask',
            sourceVersion: 3,
          },
        },
      },
      {
        sheetDocumentId: 'doc',
        activeSheetId: 'sheet',
        sourceCellId: 'B2',
        formulaKind: 'ask',
        sourceVersion: 3,
        preparedCacheKey: 'AI_CACHE:system\n---\nnew prompt',
      },
    ),
    false,
  );
});

test('cancelled retry AI chat job does not suppress a replacement retry', () => {
  const now = new Date('2026-06-29T12:11:30.000Z');
  const retry = {
    type: 'ai.request_chat',
    status: 'cancelled',
    dedupeKey: 'chat:doc:sheet:B26:ask::same:retry:1782735067236:uuid',
    updatedAt: new Date('2026-06-29T12:11:07.000Z'),
  };

  assert.equal(
    isRecentAIChatRetryJobReusable(
      retry,
      'chat:doc:sheet:B26:ask::same',
      now,
      60_000,
    ),
    false,
  );
});

test('old retry AI chat job does not suppress later invalid-completed retry', () => {
  const now = new Date('2026-06-29T12:11:30.000Z');
  const retry = {
    type: 'ai.request_chat',
    status: 'failed',
    dedupeKey: 'chat:doc:sheet:B26:ask::same:retry:1782735067236:uuid',
    updatedAt: new Date('2026-06-29T12:09:00.000Z'),
  };

  assert.equal(
    isRecentAIChatRetryJobReusable(
      retry,
      'chat:doc:sheet:B26:ask::same',
      now,
      60_000,
    ),
    false,
  );
});

test('skipped AI job completions are not reusable as provider results', () => {
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: '',
      resultMeta: {
        reason: 'skip_superseded',
        providerFetch: false,
      },
    }),
    true,
  );
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: '',
      payload: {
        queueMeta: {
          formulaKind: 'ask',
        },
      },
      resultMeta: {
        reason: 'provider_fetch',
        providerFetch: true,
      },
    }),
    true,
  );
  const waitingDependenciesJob = {
    status: 'completed',
    result: '',
    resultMeta: {
      skipped: true,
      reason: 'waiting_dependencies',
      providerFetch: false,
    },
  };
  assert.equal(isInvalidCompletedSheetAIJob(waitingDependenciesJob), true);
  assert.equal(isWaitingDependenciesCompletedSheetAIJob(waitingDependenciesJob), true);
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: 'Real provider answer',
      resultMeta: {
        reason: 'provider_fetch',
        providerFetch: true,
      },
    }),
    false,
  );
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: '1782751651512',
      payload: {
        queueMeta: {
          formulaKind: 'ask',
        },
      },
      resultMeta: {
        reason: 'skip_resolved',
        providerFetch: false,
      },
    }),
    true,
  );
  assert.equal(
    isInvalidCompletedSheetAIJob({
      status: 'completed',
      result: '1000',
      payload: {
        queueMeta: {
          formulaKind: 'ask',
          sourceCellId: 'B6',
        },
      },
      resultMeta: {
        reason: 'provider_fetch',
        providerFetch: true,
      },
    }),
    true,
  );
});

test('skipped AI job result envelopes are not runtime AI answers', () => {
  assert.equal(
    isSkippedAIJobResultEnvelope({
      __jobResultEnvelope: true,
      result: '',
      resultMeta: {
        skipped: true,
        reason: 'waiting_dependencies',
      },
    }),
    true,
  );
  assert.equal(
    isSkippedAIJobResultEnvelope({
      __jobResultEnvelope: true,
      result: '',
      resultMeta: {
        skipped: true,
        reason: 'cancelled',
      },
    }),
    true,
  );
  assert.equal(
    isSkippedAIJobResultEnvelope({
      __jobResultEnvelope: true,
      result: 'Real provider answer',
      resultMeta: {
        reason: 'provider_fetch',
        providerFetch: true,
      },
    }),
    false,
  );
});

test('completed PERSON job with externalized result is not treated as invalid text', () => {
  assert.equal(
    isInvalidCompletedSheetAIJob({
      type: 'ai.request_chat',
      status: 'completed',
      payload: {
        queueMeta: {
          formulaKind: 'person',
          promptTemplate: 'yc founder profile',
        },
      },
      result: {
        __payloadRef: true,
        key: 'job-result-ref',
      },
      resultMeta: {},
    }),
    false,
  );
});

test('pending AI placeholders are not reusable result cache values', () => {
  assert.equal(isInvalidAIResultCacheValue('...'), true);
  assert.equal(
    isInvalidAIResultCacheValue('Waiting for @B7 to recompute'),
    true,
  );
  assert.equal(isInvalidAIResultCacheValue('(empty response)'), true);
  assert.equal(isInvalidAIResultCacheValue('1782751651512'), true);
  assert.equal(isInvalidAIResultCacheValue('#AI_ERROR: Job cancelled'), true);
  assert.equal(isInvalidAIResultCacheValue('Real provider answer'), false);
});
