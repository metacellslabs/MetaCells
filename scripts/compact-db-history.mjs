import {
  connectToDatabase,
  closeDatabase,
} from '../lib/db.js';
import { Collection } from '../lib/collections.js';
import {
  VirtualFormulaRuns,
  VirtualFormulaRunSteps,
  VirtualFormulaRunCheckpoints,
  getVirtualFormulaRunProjectedResultPatch,
  upsertVirtualFormulaRunOutputProjection,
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

const RuntimeCollections = new Map();

function runtimeCollection(collectionName) {
  const normalizedName = String(collectionName || '').trim();
  if (!RuntimeCollections.has(normalizedName)) {
    RuntimeCollections.set(normalizedName, new Collection(normalizedName, { store: 'runtime' }));
  }
  return RuntimeCollections.get(normalizedName);
}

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

async function loadRuntimeDocument(collectionName, id) {
  return runtimeCollection(collectionName).findOneAsync(String(id || ''));
}

async function updateRuntimeDocument(collectionName, id, doc) {
  await runtimeCollection(collectionName).updateAsync(String(id || ''), { $set: doc });
}

async function compactJobsPayloads() {
  const rows = await runtimeCollection('jobs').find({}, { fields: { _id: 1 } }).fetchAsync();
  let changed = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const rowId = String((rows[index] && rows[index]._id) || '').trim();
    const row = rowId ? await loadRuntimeDocument('jobs', rowId) : null;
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
    await updateRuntimeDocument('jobs', row._id || rowId, {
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
  const rows = await runtimeCollection('dead_letter_jobs').find({}, { fields: { _id: 1 } }).fetchAsync();
  let changed = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const rowId = String((rows[index] && rows[index]._id) || '').trim();
    const row = rowId ? await loadRuntimeDocument('dead_letter_jobs', rowId) : null;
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
    await updateRuntimeDocument('dead_letter_jobs', row._id || rowId, {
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

async function deleteRuntimeDocument(collectionName, id) {
  return runtimeCollection(collectionName).removeAsync(String(id || ''));
}

async function gcTerminalJobPayloadEntries() {
  const terminalStatuses = ['completed', 'failed', 'cancelled'];
  const jobRows = (await runtimeCollection('jobs')
    .find({ status: { $in: terminalStatuses } })
    .fetchAsync()).map((doc) => ({ collectionName: 'jobs', id: doc._id, doc }));
  const deadLetterRows = (await runtimeCollection('dead_letter_jobs')
    .find({})
    .fetchAsync()).map((doc) => ({ collectionName: 'dead_letter_jobs', id: doc._id, doc }));
  const rows = jobRows.concat(deadLetterRows);
  let scanned = 0;
  let changed = 0;
  let deletedEntries = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] || {};
    const doc = row.doc || null;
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
    const entry = await loadRuntimeDocument('job_payload_entries', ref.entryId);
    const beforeBytes = stableSize(doc.payload || {}) + stableSize(entry || {});
    const nextPayload = buildJobPayloadSummary(doc.payload || {});
    delete nextPayload.__jobPayloadRef;
    await updateRuntimeDocument(collectionName, doc._id || row.id, {
      ...doc,
      payload: nextPayload,
      payloadGarbageCollectedAt: new Date(),
      updatedAt: doc.updatedAt || new Date(),
    });
    const deleted = await deleteRuntimeDocument('job_payload_entries', ref.entryId);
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
    const projectedResultPatch = await getVirtualFormulaRunProjectedResultPatch(hydratedRun);
    if (Object.keys(projectedResultPatch).length) {
      await upsertVirtualFormulaRunOutputProjection(hydratedRun, {
        resultPatch: projectedResultPatch,
        output: { cells: projectedResultPatch.cells || {} },
        statusText: String(hydratedRun.statusText || '').trim(),
      });
    }
    const beforeRunBytes =
      stableSize(run.invocationArgs || []) +
      stableSize(run.snapshot || {}) +
      stableSize(run.resultPatch || {});
    const afterRunBytes =
      stableSize(nextInvocationArgs) +
      stableSize(nextSnapshot) +
      stableSize({});
    if (
      JSON.stringify(run.invocationArgs || []) !== JSON.stringify(nextInvocationArgs) ||
      JSON.stringify(run.snapshot || {}) !== JSON.stringify(nextSnapshot) ||
      JSON.stringify(run.resultPatch || {}) !== JSON.stringify({})
    ) {
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          invocationArgs: nextInvocationArgs,
          invocationArgSummary: compactLargeString(
            String(invocationArgs[0] == null ? '' : invocationArgs[0]),
            240,
          ),
          snapshot: nextSnapshot,
          resultPatch: {},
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
  await connectToDatabase({ backend: 'postgres', databaseUrl: process.env.DATABASE_URL });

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
    console.warn('--vacuum is ignored for Postgres-backed compaction; use PostgreSQL maintenance tooling if needed.');
  }

  debugLog(
    'compactDbHistory',
    JSON.stringify(
      {
        databaseBackend: 'postgres',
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
