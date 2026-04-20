import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  connectToDatabase,
  closeDatabase,
  getDb,
  deserializeDocument,
  serializeDocument,
} from '../lib/db.js';
import {
  VirtualFormulaRuns,
  VirtualFormulaRunSteps,
  VirtualFormulaRunCheckpoints,
} from '../imports/api/virtual-formulas/index.js';
import {
  externalizeJobPayloadValue,
  externalizeJobResultValue,
  buildJobPayloadSummary,
  parseJobPayloadRef,
} from '../imports/api/jobs/payload-store.js';
import {
  externalizeVirtualFormulaCheckpointPayloadValue,
  externalizeVirtualFormulaPayloadValue,
  externalizeVirtualFormulaStepOutputValue,
  hydrateVirtualFormulaRunCheckpointRecord,
  hydrateVirtualFormulaRunRecord,
  hydrateVirtualFormulaRunStepRecord,
} from '../imports/api/virtual-formulas/payload-store.js';
import { debugLog } from '../imports/lib/debug-log.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');

function compactLargeString(value, limit = 4096) {
  const text = String(value == null ? '' : value);
  if (text.length <= limit) return text;
  return `[omitted large text len=${text.length}]` + '\n' + text.slice(0, 512) + '\n...[truncated]';
}

function compactLargeValue(value, depth = 0) {
  if (depth > 8) return '[omitted deep value]';
  if (typeof value === 'string') {
    return compactLargeString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => compactLargeValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const next = {};
    Object.keys(value).forEach((key) => {
      next[key] = compactLargeValue(value[key], depth + 1);
    });
    return next;
  }
  return value;
}

function stableSize(value) {
  return Buffer.byteLength(JSON.stringify(value == null ? null : value), 'utf8');
}

function loadRuntimeDocument(collectionName, id) {
  const row = getDb('runtime')
    .prepare(
      `
        SELECT doc
        FROM documents
        WHERE collection_name = ? AND id = ?
        LIMIT 1
      `,
    )
    .get(String(collectionName || ''), String(id || ''));
  return row && row.doc ? deserializeDocument(row.doc) : null;
}

function updateRuntimeDocument(collectionName, id, doc) {
  getDb('runtime')
    .prepare(
      `
        UPDATE documents
        SET doc = ?
        WHERE collection_name = ? AND id = ?
      `,
    )
    .run(serializeDocument(doc), String(collectionName || ''), String(id || ''));
}

async function compactJobsPayloads() {
  const rows = getDb('runtime')
    .prepare(
      `
        SELECT id
        FROM documents
        WHERE collection_name = 'jobs'
      `,
    )
    .all();
  let changed = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const rowId = String((rows[index] && rows[index].id) || '').trim();
    const row = rowId ? loadRuntimeDocument('jobs', rowId) : null;
    if (!row) continue;
    const before = row.payload || {};
    const after = await externalizeJobPayloadValue(before, {
      ownerType: 'job',
      ownerId: String(row._id || rowId || '').trim(),
      fieldKey: 'payload',
    });
    const hasResult = Object.prototype.hasOwnProperty.call(row, 'result');
    const beforeResult = hasResult ? row.result : undefined;
    const afterResult = hasResult
      ? await externalizeJobResultValue(beforeResult, {
          ownerType: 'job',
          ownerId: String(row._id || rowId || '').trim(),
          fieldKey: 'result',
        })
      : undefined;
    const beforeBytes = stableSize(before) + (hasResult ? stableSize(beforeResult) : 0);
    const afterBytes = stableSize(after) + (hasResult ? stableSize(afterResult) : 0);
    if (
      JSON.stringify(before) === JSON.stringify(after) &&
      (!hasResult || JSON.stringify(beforeResult) === JSON.stringify(afterResult))
    ) {
      continue;
    }
    updateRuntimeDocument('jobs', row._id || rowId, {
      ...row,
      payload: after,
      ...(hasResult ? { result: afterResult } : {}),
      updatedAt: row.updatedAt || new Date(),
    });
    changed += 1;
    savedBytes += Math.max(0, beforeBytes - afterBytes);
  }
  return { scanned: rows.length, changed, savedBytes };
}

async function compactDeadLetterJobs() {
  const rows = getDb('runtime')
    .prepare(
      `
        SELECT id
        FROM documents
        WHERE collection_name = 'dead_letter_jobs'
      `,
    )
    .all();
  let changed = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const rowId = String((rows[index] && rows[index].id) || '').trim();
    const row = rowId ? loadRuntimeDocument('dead_letter_jobs', rowId) : null;
    if (!row) continue;
    const beforePayload = row.payload || {};
    const nextPayload = await externalizeJobPayloadValue(beforePayload, {
      ownerType: 'dead-letter-job',
      ownerId: String(row._id || rowId || '').trim(),
      fieldKey: 'payload',
    });
    const nextSnapshot = compactLargeValue({
      ...(row.snapshot && typeof row.snapshot === 'object' ? row.snapshot : {}),
      payload: nextPayload,
    });
    const beforeBytes = stableSize(row.payload || {}) + stableSize(row.snapshot || {});
    const afterBytes = stableSize(nextPayload) + stableSize(nextSnapshot);
    if (
      JSON.stringify(row.payload || {}) === JSON.stringify(nextPayload) &&
      JSON.stringify(row.snapshot || {}) === JSON.stringify(nextSnapshot)
    ) {
      continue;
    }
    updateRuntimeDocument('dead_letter_jobs', row._id || rowId, {
      ...row,
      payload: nextPayload,
      snapshot: nextSnapshot,
      updatedAt: row.updatedAt || new Date(),
    });
    changed += 1;
    savedBytes += Math.max(0, beforeBytes - afterBytes);
  }
  return { scanned: rows.length, changed, savedBytes };
}

function deleteRuntimeDocument(collectionName, id) {
  return getDb('runtime')
    .prepare(
      `
        DELETE FROM documents
        WHERE collection_name = ? AND id = ?
      `,
    )
    .run(String(collectionName || ''), String(id || '')).changes;
}

async function gcTerminalJobPayloadEntries() {
  const terminalStatuses = ['completed', 'failed', 'cancelled'];
  const jobRows = getDb('runtime')
    .prepare(
      `
        SELECT 'jobs' AS collectionName, id, doc
        FROM documents
        WHERE collection_name = 'jobs'
          AND json_extract(doc, '$.status') IN ('completed', 'failed', 'cancelled')
      `,
    )
    .all();
  const deadLetterRows = getDb('runtime')
    .prepare(
      `
        SELECT 'dead_letter_jobs' AS collectionName, id, doc
        FROM documents
        WHERE collection_name = 'dead_letter_jobs'
      `,
    )
    .all();
  const rows = jobRows.concat(deadLetterRows);
  let scanned = 0;
  let changed = 0;
  let deletedEntries = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] || {};
    const doc = row.doc ? deserializeDocument(row.doc) : null;
    if (!doc) continue;
    const collectionName = String(row.collectionName || 'jobs').trim();
    if (
      collectionName === 'jobs' &&
      !terminalStatuses.includes(String(doc.status || '').trim())
    ) {
      continue;
    }
    scanned += 1;
    const ref = parseJobPayloadRef(doc.payload);
    if (!ref || !ref.entryId) continue;
    const entry = loadRuntimeDocument('job_payload_entries', ref.entryId);
    const beforeBytes = stableSize(doc.payload || {}) + stableSize(entry || {});
    const nextPayload = buildJobPayloadSummary(doc.payload || {});
    delete nextPayload.__jobPayloadRef;
    updateRuntimeDocument(collectionName, doc._id || row.id, {
      ...doc,
      payload: nextPayload,
      payloadGarbageCollectedAt: new Date(),
      updatedAt: doc.updatedAt || new Date(),
    });
    const deleted = deleteRuntimeDocument('job_payload_entries', ref.entryId);
    const afterBytes = stableSize(nextPayload);
    changed += 1;
    deletedEntries += deleted ? 1 : 0;
    savedBytes += Math.max(0, beforeBytes - afterBytes);
  }
  return { scanned, changed, deletedEntries, savedBytes };
}

async function compactTerminalVirtualRuns() {
  const runs = await VirtualFormulaRuns.find({
    status: { $in: ['completed', 'failed', 'superseded', 'cancelled'] },
  }).fetchAsync();
  let changedRuns = 0;
  let changedSteps = 0;
  let changedCheckpoints = 0;
  let savedBytes = 0;

  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index] || {};
    const hydratedRun = await hydrateVirtualFormulaRunRecord(run);
    const invocationArgs = Array.isArray(hydratedRun.invocationArgs)
      ? hydratedRun.invocationArgs
      : [];
    const nextInvocationArgs = await externalizeVirtualFormulaPayloadValue(
      invocationArgs,
      {
        ownerType: 'virtual-formula-run',
        ownerId: String(run._id || '').trim(),
        fieldKey: 'invocationArgs',
      },
    );
    const nextSnapshot = await externalizeVirtualFormulaPayloadValue(
      hydratedRun.snapshot || {},
      {
        ownerType: 'virtual-formula-run',
        ownerId: String(run._id || '').trim(),
        fieldKey: 'snapshot',
      },
    );
    const nextResultPatch = await externalizeVirtualFormulaPayloadValue(
      hydratedRun.resultPatch || {},
      {
        ownerType: 'virtual-formula-run',
        ownerId: String(run._id || '').trim(),
        fieldKey: 'resultPatch',
      },
    );
    const beforeRunBytes =
      stableSize(run.invocationArgs || []) +
      stableSize(run.snapshot || {}) +
      stableSize(run.resultPatch || {});
    const afterRunBytes =
      stableSize(nextInvocationArgs) +
      stableSize(nextSnapshot) +
      stableSize(nextResultPatch);
    if (
      JSON.stringify(run.invocationArgs || []) !== JSON.stringify(nextInvocationArgs) ||
      JSON.stringify(run.snapshot || {}) !== JSON.stringify(nextSnapshot) ||
      JSON.stringify(run.resultPatch || {}) !== JSON.stringify(nextResultPatch)
    ) {
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          invocationArgs: nextInvocationArgs,
          invocationArgSummary: compactLargeString(
            String(invocationArgs[0] == null ? '' : invocationArgs[0]),
            240,
          ),
          snapshot: nextSnapshot,
          resultPatch: nextResultPatch,
        },
      });
      changedRuns += 1;
      savedBytes += Math.max(0, beforeRunBytes - afterRunBytes);
    }

    const steps = await VirtualFormulaRunSteps.find({ runId: run._id }).fetchAsync();
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex] || {};
      const hydratedStep = await hydrateVirtualFormulaRunStepRecord(step);
      const before = hydratedStep.output || {};
      const after = await externalizeVirtualFormulaStepOutputValue(before, {
        runId: String(run._id || '').trim(),
        stepId: String(step.stepId || '').trim(),
        stepRecordId: String(step._id || '').trim(),
      });
      const beforeBytes = stableSize(before);
      const afterBytes = stableSize(after);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      await VirtualFormulaRunSteps.updateAsync(step._id, {
        $set: { output: after },
      });
      changedSteps += 1;
      savedBytes += Math.max(0, beforeBytes - afterBytes);
    }

    const checkpoints = await VirtualFormulaRunCheckpoints.find({
      runId: run._id,
    }).fetchAsync();
    for (let checkpointIndex = 0; checkpointIndex < checkpoints.length; checkpointIndex += 1) {
      const checkpoint = checkpoints[checkpointIndex] || {};
      const hydratedCheckpoint =
        await hydrateVirtualFormulaRunCheckpointRecord(checkpoint);
      const before = hydratedCheckpoint.payload || {};
      const after = await externalizeVirtualFormulaCheckpointPayloadValue(before, {
        runId: String(run._id || '').trim(),
        checkpointId: String(checkpoint._id || '').trim(),
        stepId: String(checkpoint.stepId || '').trim(),
      });
      const beforeBytes = stableSize(before);
      const afterBytes = stableSize(after);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      await VirtualFormulaRunCheckpoints.updateAsync(checkpoint._id, {
        $set: { payload: after },
      });
      changedCheckpoints += 1;
      savedBytes += Math.max(0, beforeBytes - afterBytes);
    }
  }

  return {
    scannedRuns: runs.length,
    changedRuns,
    changedSteps,
    changedCheckpoints,
    savedBytes,
  };
}

async function main() {
  const dbPath = process.env.SQLITE_PATH
    ? String(process.env.SQLITE_PATH)
    : path.join(appRoot, '.data', 'sqlite', 'metacells.db');
  await connectToDatabase(dbPath);

  const jobsSummary = await compactJobsPayloads();
  const deadLettersSummary = await compactDeadLetterJobs();
  const jobsOnly = process.argv.includes('--jobs-only');
  const gcTerminalJobPayloads = process.argv.includes('--gc-terminal-job-payloads');
  const jobPayloadGcSummary = gcTerminalJobPayloads
    ? await gcTerminalJobPayloadEntries()
    : { skipped: true, reason: 'missing --gc-terminal-job-payloads' };
  const runsSummary = jobsOnly
    ? { skipped: true, reason: 'jobs-only' }
    : await compactTerminalVirtualRuns();

  if (process.argv.includes('--vacuum')) {
    const db = getDb('runtime');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.exec('VACUUM;');
  }

  debugLog(
    'compactDbHistory',
    JSON.stringify(
      {
        dbPath,
        jobs: jobsSummary,
        deadLetters: deadLettersSummary,
        jobPayloadGc: jobPayloadGcSummary,
        virtualFormulas: runsSummary,
        jobsOnly,
        gcTerminalJobPayloads,
        vacuum: process.argv.includes('--vacuum'),
      },
      null,
      2,
    ),
  );

  await closeDatabase();
}

main().catch(async (error) => {
  console.error(error && error.message ? error.message : String(error));
  try {
    await closeDatabase();
  } catch (_error) {}
  process.exit(1);
});
