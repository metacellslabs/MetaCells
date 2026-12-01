import assert from 'node:assert/strict';
import test from 'node:test';

import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import { AIService } from '../imports/ui/metacell/runtime/ai-service.js';

function makeStorage(overrides = {}) {
  const cache = new Map();
  return {
    getAIMode() {
      return 'auto';
    },
    getCacheValue(key) {
      return cache.has(key) ? cache.get(key) : undefined;
    },
    setCacheValue(key, value) {
      cache.set(key, value);
    },
    getCellMeta() {
      return null;
    },
    ...overrides,
  };
}

test('AIService queue meta omits workbookSnapshot when sheetDocumentId is available', () => {
  let snapshotCalls = 0;
  const service = new AIService(
    makeStorage({
      getCellVersionInfo(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'C5');
        return { sourceVersion: 6 };
      },
      storage: {
        snapshot() {
          snapshotCalls += 1;
          return { sheets: { 'sheet-1': { cells: { C5: { source: 'heavy' } } } } };
        },
      },
    }),
    () => {},
    {
      sheetDocumentId: 'doc-1',
      getActiveSheetId: () => 'sheet-1',
    },
  );

  const meta = service.buildQueueMeta({
    formulaKind: 'ask',
    sourceCellId: 'c5',
  });

  assert.equal(meta.sheetDocumentId, 'doc-1');
  assert.equal(meta.activeSheetId, 'sheet-1');
  assert.equal(meta.sourceCellId, 'C5');
  assert.equal(meta.sourceVersion, 6);
  assert.equal(meta.workbookSnapshot, null);
  assert.equal(snapshotCalls, 0);
});

test('AIService requestAsk sends compact prepared queue meta', async () => {
  let capturedQueueMeta = null;
  const service = new AIService(makeStorage(), () => {}, {
    sheetDocumentId: 'doc-1',
    getActiveSheetId: () => 'sheet-1',
  });
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChat = (_messages, queueMeta) => {
    capturedQueueMeta = queueMeta;
    return Promise.resolve('Gemini');
  };

  const value = service.ask('who are you?', {
    queueMeta: {
      formulaKind: 'ask',
      sourceCellId: 'C5',
    },
  });

  assert.equal(value, '...');
  await service.waitForPendingRequests();

  assert.equal(capturedQueueMeta.sheetDocumentId, 'doc-1');
  assert.equal(capturedQueueMeta.activeSheetId, 'sheet-1');
  assert.equal(capturedQueueMeta.sourceCellId, 'C5');
  assert.equal(
    capturedQueueMeta.preparedCacheKey,
    'AI_CACHE:\n---\nwho are you?',
  );
  assert.equal(capturedQueueMeta.preparedCacheKind, 'ask');
  assert.equal(capturedQueueMeta.workbookSnapshot, null);
  assert.equal(capturedQueueMeta.forceRefresh, false);
  assert.equal(capturedQueueMeta.refreshNonce, '');
});

test('AIService reports the accepted durable queue token before enqueue wait settles', async () => {
  let acceptedQueueMeta = null;
  const service = new AIService(makeStorage(), () => {}, {
    sheetDocumentId: 'doc-1',
    getActiveSheetId: () => 'sheet-1',
    acceptedOnlyTransport: true,
    onAccepted(queueMeta) {
      acceptedQueueMeta = queueMeta;
    },
  });
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChatAccepted = () => Promise.resolve({
    accepted: true,
    jobId: 'job-1',
  });

  const value = service.ask('translate dependency', {
    queueMeta: {
      formulaKind: 'ask',
      sourceCellId: 'D7',
      sourceVersion: 1,
      dependencyVersion: 4,
      dependencySignature: 'dependency-v4',
    },
  });

  assert.equal(value, '...');
  await service.waitForPendingRequests();
  assert.equal(acceptedQueueMeta.sourceCellId, 'D7');
  assert.equal(acceptedQueueMeta.dependencyVersion, 4);
  assert.equal(acceptedQueueMeta.dependencySignature, 'dependency-v4');
});

test('AIService does not debounce runtime continuation asks', async () => {
  let requestCount = 0;
  const service = new AIService(makeStorage(), () => {}, {
    sheetDocumentId: 'doc-1',
    getActiveSheetId: () => 'sheet-1',
  });
  service.autoDebounceActive = true;
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChat = () => {
    requestCount += 1;
    return Promise.resolve('Runtime result');
  };

  const value = service.ask('continue after dependency', {
    queueMeta: {
      formulaKind: 'person',
      sourceCellId: 'H1',
      triggerReason: 'ai-result-apply',
      triggeredBy: 'auto',
    },
  });

  assert.equal(value, '...');
  assert.deepEqual(service.queuedAutoRequests, {});
  await service.waitForPendingRequests();
  assert.equal(requestCount, 1);
});

test('AIService force refresh adds a refresh nonce for durable dedupe', async () => {
  let capturedQueueMeta = null;
  const service = new AIService(makeStorage(), () => {}, {
    sheetDocumentId: 'doc-1',
    getActiveSheetId: () => 'sheet-1',
  });
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChat = (_messages, queueMeta) => {
    capturedQueueMeta = queueMeta;
    return Promise.resolve('Gemini');
  };

  service.ask('manual fresh prompt', {
    forceRefresh: true,
    queueMeta: {
      formulaKind: 'ask',
      sourceCellId: 'C5',
      manualTriggerAI: true,
      triggeredBy: 'user',
    },
  });
  await service.waitForPendingRequests();

  assert.equal(capturedQueueMeta.forceRefresh, true);
  assert.match(capturedQueueMeta.refreshNonce, /^[0-9]+-[a-z0-9]+$/);
});

test('AIService auto force refresh does not add durable refresh nonce', async () => {
  let capturedQueueMeta = null;
  const service = new AIService(makeStorage(), () => {}, {
    sheetDocumentId: 'doc-1',
    getActiveSheetId: () => 'sheet-1',
  });
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChat = (_messages, queueMeta) => {
    capturedQueueMeta = queueMeta;
    return Promise.resolve('Gemini');
  };

  service.ask('auto fresh prompt', {
    forceRefresh: true,
    queueMeta: {
      formulaKind: 'ask',
      sourceCellId: 'C5',
      triggeredBy: 'auto',
    },
  });
  await service.waitForPendingRequests();

  assert.equal(capturedQueueMeta.forceRefresh, false);
  assert.equal(capturedQueueMeta.refreshNonce, '');
});

test('AIService auto force refresh reuses resolved cache without enqueueing', () => {
  const cache = new Map([
    ['AI_CACHE:\n---\nwho are you?', 'Gemini'],
  ]);
  const service = new AIService(
    makeStorage({
      getCacheValue(key) {
        return cache.has(key) ? cache.get(key) : undefined;
      },
    }),
    () => {},
    {
      sheetDocumentId: 'doc-1',
      getActiveSheetId: () => 'sheet-1',
    },
  );
  service.requestChat = () => {
    throw new Error('auto cache hit should not enqueue');
  };

  const value = service.ask('who are you?', {
    forceRefresh: true,
    queueMeta: {
      formulaKind: 'ask',
      sourceCellId: 'C5',
      triggeredBy: 'auto',
    },
  });

  assert.equal(value, 'Gemini');
});

test('AIService manual generated media placeholder switches to generating once run starts', () => {
  const service = new AIService(
    makeStorage({
      getAIMode() {
        return 'manual';
      },
    }),
    () => {},
    {
      sheetDocumentId: 'doc-1',
      getActiveSheetId: () => 'sheet-1',
    },
  );
  service.requestVideoAttachment = () => Promise.resolve('');

  const waitingAttachment = parseAttachmentSourceValue(
    service.generateVideoAttachment('jumping cat', {
      queueMeta: {
        formulaKind: 'video',
        sourceCellId: 'P5',
      },
    }),
  );
  assert.equal(waitingAttachment.artifactStatus, 'manual_wait');

  const runningAttachment = parseAttachmentSourceValue(
    service.generateVideoAttachment('jumping cat', {
      forceRefresh: true,
      queueMeta: {
        formulaKind: 'video',
        sourceCellId: 'P5',
        manualTriggerAI: true,
        triggeredBy: 'user',
      },
    }),
  );
  assert.equal(runningAttachment.artifactStatus, 'generating');
});

test('AIService manual generated media reuses resolved cache after run', () => {
  const resolvedAttachmentSource =
    '__ATTACHMENT__:{"name":"for-hello-man.png","type":"image/png","content":"","contentArtifactId":"artifact-1","binaryArtifactId":"binary-1","generated":true}';
  const cache = new Map([
    ['IMAGE_CACHE:for hello man', resolvedAttachmentSource],
  ]);
  const service = new AIService(
    makeStorage({
      getAIMode() {
        return 'manual';
      },
      getCacheValue(key) {
        return cache.has(key) ? cache.get(key) : undefined;
      },
    }),
    () => {},
    {
      sheetDocumentId: 'doc-1',
      getActiveSheetId: () => 'sheet-1',
    },
  );
  service.requestImageAttachment = () => {
    throw new Error('manual recompute should reuse resolved cache');
  };

  const value = service.generateImageAttachment('for hello man', {
    cacheKey: 'IMAGE_CACHE:for hello man',
    queueMeta: {
      formulaKind: 'image',
      sourceCellId: 'P9',
    },
  });

  assert.equal(value, resolvedAttachmentSource);
});

test('AIService manual generated video reuses resolved cache after run', () => {
  const resolvedAttachmentSource =
    '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","content":"","contentArtifactId":"artifact-1","binaryArtifactId":"binary-1","generated":true}';
  const cache = new Map([
    ['VIDEO_CACHE:jumping cat', resolvedAttachmentSource],
  ]);
  const service = new AIService(
    makeStorage({
      getAIMode() {
        return 'manual';
      },
      getCacheValue(key) {
        return cache.has(key) ? cache.get(key) : undefined;
      },
    }),
    () => {},
    {
      sheetDocumentId: 'doc-1',
      getActiveSheetId: () => 'sheet-1',
    },
  );
  service.requestVideoAttachment = () => {
    throw new Error('manual video recompute should reuse resolved cache');
  };

  const value = service.generateVideoAttachment('jumping cat', {
    cacheKey: 'VIDEO_CACHE:jumping cat',
    queueMeta: {
      formulaKind: 'video',
      sourceCellId: 'P5',
    },
  });

  assert.equal(value, resolvedAttachmentSource);
});
