import assert from 'node:assert/strict';
import test from 'node:test';

import { withPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  enqueueImageAttachmentThumbnailRepair,
  IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
} from '../imports/api/files/image-thumbnail-repair-queue.js';
import { Jobs, JobLogs, JOB_STATUS } from '../imports/api/jobs/index.js';

test('image thumbnail repair reuses completed dedupe jobs without logging completed hits', async () => {
  await withPostgresTestDatabase(async () => {
    const binaryArtifactId = `thumb-artifact-${Date.now()}`;
    const queueMeta = {
      sheetDocumentId: `thumb-sheet-${Date.now()}`,
      activeSheetId: 'sheet-1',
      sourceCellId: 'C7',
    };
    const dedupeKey = [
      IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
      queueMeta.sheetDocumentId,
      queueMeta.activeSheetId,
      queueMeta.sourceCellId,
      binaryArtifactId,
    ].join(':');
    const jobId = `${queueMeta.sheetDocumentId}:thumbnail-job`;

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
        type: IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
        status: JOB_STATUS.COMPLETED,
        attempts: 1,
        dedupeKey,
        payload: {
          binaryArtifactId,
          queueMeta,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
        completedAt: new Date(),
      });

      const job = await enqueueImageAttachmentThumbnailRepair({
        binaryArtifactId,
        queueMeta,
      });

      assert.equal(job && job._id, jobId);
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
