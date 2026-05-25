#!/usr/bin/env node

import { closeDatabase, connectToDatabase } from '../lib/db.js';
import {
  migrateAllSheetRuntimeWorkbookCompaction,
} from '../imports/api/sheets/index.js';

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const sheetIds = [];
  let limit = 0;
  let vacuum = false;
  let dryRun = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index] || '').trim();
    if (!arg) continue;
    if (arg === '--sheet') {
      const value = String(args[index + 1] || '').trim();
      if (value) sheetIds.push(value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--sheet=')) {
      const value = arg.slice('--sheet='.length).trim();
      if (value) sheetIds.push(value);
      continue;
    }
    if (arg === '--limit') {
      limit = Math.max(0, parseInt(args[index + 1], 10) || 0);
      index += 1;
      continue;
    }
    if (arg.startsWith('--limit=')) {
      limit = Math.max(0, parseInt(arg.slice('--limit='.length), 10) || 0);
      continue;
    }
    if (arg === '--vacuum') {
      vacuum = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
    }
  }
  return { sheetIds, limit, vacuum, dryRun };
}

async function main() {
  const { sheetIds, limit, vacuum, dryRun } = parseArgs(process.argv.slice(2));
  await connectToDatabase({ backend: 'postgres', databaseUrl: process.env.DATABASE_URL });

  const summary = await migrateAllSheetRuntimeWorkbookCompaction({
    sheetIds,
    limit,
    dryRun,
  });

  if (vacuum && !dryRun) {
    console.warn('--vacuum is ignored for Postgres-backed migrations; use PostgreSQL maintenance tooling if needed.');
  }

  const compactResults = summary.results.map((item) => ({
    sheetId: String(item.sheetId || ''),
    changed: !!item.changed,
    beforeWorkbookBytes: Math.max(0, Number(item.beforeWorkbookBytes) || 0),
    afterWorkbookBytes: Math.max(0, Number(item.afterWorkbookBytes) || 0),
    documentSavedBytes: Math.max(0, Number(item.documentSavedBytes) || 0),
    beforeRuntimeBytes: Math.max(0, Number(item.beforeRuntimeBytes) || 0),
    afterRuntimeBytes: Math.max(0, Number(item.afterRuntimeBytes) || 0),
    runtimeSavedBytes: Math.max(0, Number(item.runtimeSavedBytes) || 0),
    beforeRuntimeCells: Math.max(0, Number(item.beforeRuntimeCells) || 0),
    afterRuntimeCells: Math.max(0, Number(item.afterRuntimeCells) || 0),
    removedRuntimeCells: Math.max(0, Number(item.removedRuntimeCells) || 0),
    payloadExternalizationSkipped: item.payloadExternalizationSkipped === true,
  }));

  console.log(
    JSON.stringify(
      {
        sheetIds,
        limit,
        dryRun,
        vacuum: vacuum && !dryRun,
        total: summary.total,
        changedSheets: summary.changedSheets,
        documentSavedBytes: summary.documentSavedBytes,
        runtimeSavedBytes: summary.runtimeSavedBytes,
        totalSavedBytes: summary.totalSavedBytes,
        removedRuntimeCells: summary.removedRuntimeCells,
        results: compactResults,
      },
      null,
      2,
    ),
  );

  await closeDatabase();
}

main().catch(async (error) => {
  console.error(error && error.stack ? error.stack : String(error));
  try {
    await closeDatabase();
  } catch (_error) {}
  process.exit(1);
});
