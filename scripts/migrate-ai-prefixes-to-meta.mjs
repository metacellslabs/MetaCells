import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineModel } from '../lib/orm.js';
import { connectToDatabase, closeDatabase } from '../lib/db.js';
import {
  decodeWorkbookDocument,
  encodeWorkbookForDocument,
} from '../imports/api/sheets/workbook-codec.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const Sheets = defineModel('sheets', { timestamps: false });

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getLegacyAIPrefixMode(rawValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  const trimmed = raw.trimStart();
  const marker = trimmed.charAt(0);
  if (marker === "'") return 'value';
  if (marker === '>') return 'list';
  if (marker === '#') return 'table';
  return '';
}

function stripLegacyAIPrefix(rawValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  const leadingWhitespace = raw.match(/^\s*/)?.[0] || '';
  const rest = raw.slice(leadingWhitespace.length);
  const marker = rest.charAt(0);
  if (marker !== "'" && marker !== '>' && marker !== '#') return raw;
  return leadingWhitespace + rest.slice(1).replace(/^\s+/, '');
}

function mergeAIMeta(metaValue, resultMode) {
  const meta = isPlainObject(metaValue) ? { ...metaValue } : {};
  const aiMeta = isPlainObject(meta.ai) ? { ...meta.ai } : {};
  aiMeta.resultMode = resultMode;
  meta.ai = aiMeta;
  return meta;
}

function migrateWorkbook(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  if (!isPlainObject(workbook) || !isPlainObject(workbook.sheets)) {
    return { changed: false, workbook: workbookValue, changedCells: 0 };
  }

  let changed = false;
  let changedCells = 0;
  const nextWorkbook = {
    ...workbook,
    sheets: { ...workbook.sheets },
  };

  Object.keys(nextWorkbook.sheets).forEach((sheetId) => {
    const sheet = isPlainObject(nextWorkbook.sheets[sheetId])
      ? nextWorkbook.sheets[sheetId]
      : null;
    if (!sheet || !isPlainObject(sheet.cells)) return;
    const nextSheet = {
      ...sheet,
      cells: { ...sheet.cells },
    };
    let sheetChanged = false;

    Object.keys(nextSheet.cells).forEach((cellId) => {
      const cell = isPlainObject(nextSheet.cells[cellId]) ? nextSheet.cells[cellId] : null;
      if (!cell) return;
      const source = String(cell.source || '');
      const legacyMode = getLegacyAIPrefixMode(source);
      if (!legacyMode) return;
      const nextSource = stripLegacyAIPrefix(source);
      const nextMeta = mergeAIMeta(cell.meta, legacyMode);
      nextSheet.cells[cellId] = {
        ...cell,
        source: nextSource,
        meta: nextMeta,
      };
      sheetChanged = true;
      changed = true;
      changedCells += 1;
    });

    if (sheetChanged) {
      nextWorkbook.sheets[sheetId] = nextSheet;
    }
  });

  return {
    changed,
    workbook: changed ? encodeWorkbookForDocument(nextWorkbook) : workbookValue,
    changedCells,
  };
}

async function main() {
  const dbPath = process.env.SQLITE_PATH
    ? String(process.env.SQLITE_PATH)
    : path.join(appRoot, '.data', 'sqlite', 'metacells.db');
  const dryRun = process.argv.includes('--dry-run');

  await connectToDatabase(dbPath);

  const docs = await Sheets.find(
    {},
    { fields: { _id: 1, workbook: 1, runtimeWorkbook: 1 } },
  ).fetchAsync();

  let changedDocs = 0;
  let changedCells = 0;

  for (let index = 0; index < docs.length; index += 1) {
    const doc = docs[index] || {};
    const workbookMigration = migrateWorkbook(doc.workbook || {});
    const runtimeMigration = migrateWorkbook(doc.runtimeWorkbook || {});
    if (!workbookMigration.changed && !runtimeMigration.changed) continue;

    changedDocs += 1;
    changedCells += workbookMigration.changedCells + runtimeMigration.changedCells;

    if (dryRun) continue;

    const update = {
      $set: {
        updatedAt: new Date(),
        workbook: workbookMigration.workbook,
        runtimeWorkbook: runtimeMigration.workbook,
      },
    };
    await Sheets.updateAsync({ _id: doc._id }, update);
  }

  console.log(
    JSON.stringify(
      {
        dbPath,
        dryRun,
        scannedDocs: docs.length,
        changedDocs,
        changedCells,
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
