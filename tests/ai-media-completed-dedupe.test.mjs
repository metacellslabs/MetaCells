import assert from 'node:assert/strict';
import test from 'node:test';

import { withPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { Jobs, JobLogs, JOB_STATUS } from '../imports/api/jobs/index.js';
import {
  enqueueAIImageRequestAccepted,
  enqueueAIVideoRequestAccepted,
  registerAIQueueSheetRuntimeHooks,
} from '../imports/api/ai/index.js';

function stablePayloadHash(text) {
  const source = String(text || '');
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function buildMediaDedupeKey(type, queueMeta, options = {}) {
  const queueIdentity = [
    queueMeta.sheetDocumentId,
    queueMeta.activeSheetId || '',
    String(queueMeta.sourceCellId || '').toUpperCase(),
    queueMeta.formulaKind,
    '',
  ].join(':');
  const payloadText = JSON.stringify({
    messages: [],
    prompt: String(options.prompt || ''),
    cacheKey: String(options.cacheKey || ''),
    fileName: String(options.fileName || ''),
    referenceImage: options.referenceImage || null,
    durationSeconds:
      Number.isFinite(Number(options.durationSeconds)) &&
      Number(options.durationSeconds) > 0
        ? Math.round(Number(options.durationSeconds))
        : null,
    queueMeta: {
      queueIdentity,
      formulaKind: String(queueMeta.formulaKind || ''),
      outputFormat: '',
      preparedCacheKey: '',
      preparedCacheKind: '',
      aiProviderOverride: null,
      virtualFormula: null,
      forceRefresh: false,
      refreshNonce: '',
    },
  });
  return `${type}:${queueIdentity}:${stablePayloadHash(payloadText)}`;
}

function buildWorkbook(cell) {
  return {
    version: 1,
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    activeTabId: 'sheet-1',
    aiMode: 'auto',
    namedCells: {},
    sheets: {
      'sheet-1': {
        cells: {
          A1: cell,
        },
      },
    },
    caches: {},
    globals: {},
  };
}

test('accepted media requests reuse completed dedupe jobs without logging completed hits', async () => {
  await withPostgresTestDatabase(async () => {
    const sheetDocumentId = `test-media-dedupe-${Date.now()}`;
    const queueMeta = {
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      sourceCellId: 'A1',
      formulaKind: 'image',
      triggeredBy: 'auto',
    };
    const dedupeKey = buildMediaDedupeKey('image', queueMeta, {
      prompt: 'reuse me',
      cacheKey: 'AI_IMAGE_CACHE:\n---\nreuse me',
      fileName: 'reuse-me.png',
    });
    const jobId = `${sheetDocumentId}:job`;

    registerAIQueueSheetRuntimeHooks({
      loadSheetDocumentStorage: async (requestedSheetDocumentId) =>
        requestedSheetDocumentId === sheetDocumentId
          ? buildWorkbook({
              source: '=IMAGE("reuse me")',
              sourceType: 'formula',
              value: '',
              state: 'pending',
            })
          : null,
    });

    await Jobs.removeAsync({ _id: jobId });
    await JobLogs.removeAsync({
      $or: [
        { jobId },
        { 'details.dedupeKey': dedupeKey },
      ],
    });

    try {
      await Jobs.insertAsync({
        _id: jobId,
        type: 'ai.generate_image',
        status: JOB_STATUS.COMPLETED,
        attempts: 1,
        dedupeKey,
        payload: {
          prompt: 'reuse me',
          cacheKey: 'AI_IMAGE_CACHE:\n---\nreuse me',
          fileName: 'reuse-me.png',
          queueMeta,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
        completedAt: new Date(),
      });

      const accepted = await enqueueAIImageRequestAccepted(
        'reuse me',
        'AI_IMAGE_CACHE:\n---\nreuse me',
        'reuse-me.png',
        queueMeta,
      );

      assert.equal(accepted.accepted, true);
      assert.equal(accepted.jobId, jobId);

      const completedHitLogs = await JobLogs.find({
        jobId,
        event: 'dedupe_hit_completed',
      }).fetchAsync();
      assert.equal(completedHitLogs.length, 0);
    } finally {
      await Jobs.removeAsync({ _id: jobId });
      await JobLogs.removeAsync({
        $or: [
          { jobId },
          { 'details.dedupeKey': dedupeKey },
        ],
      });
    }
  });
});

test('accepted media requests reuse configuration failures without creating duplicate jobs', async () => {
  await withPostgresTestDatabase(async () => {
    const sheetDocumentId = `test-media-failed-dedupe-${Date.now()}`;
    const queueMeta = {
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      sourceCellId: 'A1',
      formulaKind: 'video',
      triggeredBy: 'auto',
    };
    const cacheKey = 'AI_VIDEO_CACHE:\n---\nreuse failed';
    const fileName = 'reuse-failed.mp4';
    const dedupeKey = buildMediaDedupeKey('video', queueMeta, {
      prompt: 'reuse failed',
      cacheKey,
      fileName,
    });
    const jobId = `${sheetDocumentId}:failed-job`;
    const appliedFailures = [];

    registerAIQueueSheetRuntimeHooks({
      loadSheetDocumentStorage: async (requestedSheetDocumentId) =>
        requestedSheetDocumentId === sheetDocumentId
          ? buildWorkbook({
              source: '=VIDEO("reuse failed")',
              sourceType: 'formula',
              value: '',
              state: 'pending',
            })
          : null,
      applyQueuedSheetFailure: async (meta, payload) => {
        appliedFailures.push({ meta, payload });
      },
    });

    await Jobs.removeAsync({ _id: jobId });
    await Jobs.removeAsync({ dedupeKey });
    await JobLogs.removeAsync({ 'details.dedupeKey': dedupeKey });

    try {
      await Jobs.insertAsync({
        _id: jobId,
        type: 'ai.generate_video',
        status: JOB_STATUS.FAILED,
        attempts: 1,
        maxAttempts: 3,
        dedupeKey,
        payload: {
          prompt: 'reuse failed',
          cacheKey,
          fileName,
          queueMeta,
        },
        lastError: 'Configure an API key for Google Gemini before using video generation.',
        createdAt: new Date(),
        updatedAt: new Date(),
        finishedAt: new Date(),
      });

      const accepted = await enqueueAIVideoRequestAccepted(
        'reuse failed',
        cacheKey,
        fileName,
        queueMeta,
      );

      assert.equal(accepted.accepted, true);
      assert.equal(accepted.jobId, jobId);

      const matchingJobs = await Jobs.find({ dedupeKey }).fetchAsync();
      assert.equal(matchingJobs.length, 1);
      assert.equal(appliedFailures.length, 1);
      assert.match(
        String(appliedFailures[0].payload.message || ''),
        /Configure an API key/,
      );
    } finally {
      await Jobs.removeAsync({ dedupeKey });
      await JobLogs.removeAsync({ 'details.dedupeKey': dedupeKey });
    }
  });
});
