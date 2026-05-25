#!/usr/bin/env node

import { closeDatabase, connectToDatabase } from '../lib/db.js';
import {
  migrateAllSheetWorkbookCaches,
} from '../imports/api/sheets/index.js';

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const sheetIds = [];
  let limit = 0;
  let vacuum = false;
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
    }
  }
  return { sheetIds, limit, vacuum };
}

async function main() {
  const { sheetIds, limit, vacuum } = parseArgs(process.argv.slice(2));
  await connectToDatabase({ backend: 'postgres', databaseUrl: process.env.DATABASE_URL });

  const summary = await migrateAllSheetWorkbookCaches({
    sheetIds,
    limit,
  });
  if (vacuum) {
    console.warn('--vacuum is ignored for Postgres-backed migrations; use PostgreSQL maintenance tooling if needed.');
  }

  console.log(
    JSON.stringify(
      {
        sheetIds,
        limit,
        vacuum,
        total: summary.total,
        changedSheets: summary.changedSheets,
        documentSavedBytes: summary.documentSavedBytes,
        runtimeSavedBytes: summary.runtimeSavedBytes,
        totalSavedBytes: summary.totalSavedBytes,
        results: summary.results,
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
