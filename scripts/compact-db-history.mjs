import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  connectToDatabase,
  closeDatabase,
  getDb,
} from '../lib/db.js';
import {
  Jobs,
} from '../imports/api/jobs/index.js';
import {
  VirtualFormulaRuns,
  VirtualFormulaRunSteps,
  VirtualFormulaRunCheckpoints,
} from '../imports/api/virtual-formulas/index.js';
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

async function compactCompletedJobs() {
  const rows = await Jobs.find({
    status: { $in: ['completed', 'failed', 'cancelled'] },
  }).fetchAsync();
  let changed = 0;
  let savedBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] || {};
    const before = row.payload || {};
    const after = compactLargeValue(before);
    const beforeBytes = stableSize(before);
    const afterBytes = stableSize(after);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    await Jobs.updateAsync(row._id, { $set: { payload: after } });
    changed += 1;
    savedBytes += Math.max(0, beforeBytes - afterBytes);
  }
  return { scanned: rows.length, changed, savedBytes };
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
    const nextInvocationArgs = compactLargeValue(
      Array.isArray(run.invocationArgs) ? run.invocationArgs : [],
    );
    const nextSnapshot = compactLargeValue(run.snapshot || {});
    const nextResultPatch = compactLargeValue(run.resultPatch || {});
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
      const before = step.output || {};
      const after = compactLargeValue(before);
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
      const before = checkpoint.payload || {};
      const after = compactLargeValue(before);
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

  const jobsSummary = await compactCompletedJobs();
  const runsSummary = await compactTerminalVirtualRuns();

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
        virtualFormulas: runsSummary,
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
