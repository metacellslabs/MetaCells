import {
  externalizeCellRecordAttachmentArtifacts,
  resolveCellRecordAttachmentArtifacts,
} from '../artifacts/index.js';
import crypto from 'node:crypto';
import {
  deserializeDocument,
  getDb,
  serializeDocument,
} from '../../../lib/db.js';
import { defineModel } from '../../../lib/orm.js';
import {
  cloneCellRecordWithSource,
  getCellDisplayValueText,
  getCellRuntimeValueText,
  getWorkbookCellRecord,
  listWorkbookCellEntries,
} from './cell-record-helpers.js';
import { setWorkbookCellRecord } from './cell-snapshot-facade.js';

export const CellPayloadEntries = defineModel('cell_payload_entries', {
  store: 'runtime',
});

export const CELL_TEXT_REF_KEY = '__cellTextRef';
export const CELL_TEXT_DISPLAY_LIMIT = 50;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeCellTextOwner(options = {}, sheetId = '', cellId = '', fieldKey = '') {
  const source = isPlainObject(options) ? options : {};
  return {
    ownerType: String(source.ownerType || 'workbook-cell').trim(),
    ownerId: [
      String(source.sheetDocumentId || '').trim(),
      String(sheetId || '').trim(),
      String(cellId || '').trim().toUpperCase(),
      String(fieldKey || '').trim(),
    ]
      .filter(Boolean)
      .join(':'),
    fieldKey: String(fieldKey || '').trim(),
    scope: String(source.scope || '').trim(),
  };
}

function buildCellTextEntryId(owner) {
  return crypto
    .createHash('sha256')
    .update(
      [
        String(owner.ownerType || ''),
        String(owner.ownerId || ''),
        String(owner.fieldKey || ''),
        String(owner.scope || ''),
      ].join('\n'),
    )
    .digest('hex');
}

function buildTextChecksum(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function buildTextRef(entry) {
  const source = isPlainObject(entry) ? entry : {};
  return {
    entryId: String(source._id || source.entryId || '').trim(),
    ownerType: String(source.ownerType || '').trim(),
    ownerId: String(source.ownerId || '').trim(),
    fieldKey: String(source.fieldKey || '').trim(),
    scope: String(source.scope || '').trim(),
    size: Number(source.size) || 0,
    checksum: String(source.checksum || '').trim(),
    updatedAt: source.updatedAt || source.createdAt || null,
  };
}

function parseCellTextRef(value) {
  const ref = isPlainObject(value) ? value : {};
  const entryId = String(ref.entryId || '').trim();
  if (!entryId) return null;
  return buildTextRef(ref);
}

function isAttachmentSourceText(value) {
  const text = String(value == null ? '' : value);
  return text.indexOf('__ATTACHMENT__:') === 0 || text.indexOf('ATTACHMENT:') === 0;
}

function withoutTextRef(cell, fieldKey, value) {
  const refKey = `${fieldKey}PayloadRef`;
  const nextCell = {
    ...cell,
    [fieldKey]: String(value == null ? '' : value),
  };
  delete nextCell[refKey];
  if (fieldKey === 'displayValue') {
    nextCell.displayShort = getDisplayShort(value);
    nextCell.displayTruncated =
      Array.from(String(value == null ? '' : value)).length >
      CELL_TEXT_DISPLAY_LIMIT;
  }
  return nextCell;
}

export function getDisplayShort(text, limit = CELL_TEXT_DISPLAY_LIMIT) {
  const chars = Array.from(String(text == null ? '' : text));
  const maxChars = Math.max(1, Number(limit) || CELL_TEXT_DISPLAY_LIMIT);
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars).join('')}...`;
}

async function upsertCellTextEntry(owner, text) {
  const value = String(text == null ? '' : text);
  const entryId = buildCellTextEntryId(owner);
  const now = new Date();
  const existingRow = getDb('runtime')
    .prepare(
      `
        SELECT doc
        FROM documents
        WHERE collection_name = 'cell_payload_entries' AND id = ?
        LIMIT 1
      `,
    )
    .get(entryId);
  const existing =
    existingRow && existingRow.doc ? deserializeDocument(existingRow.doc) : null;
  const checksum = buildTextChecksum(value);
  if (
    existing &&
    String(existing.checksum || '') === checksum &&
    String(existing.text || '') === value
  ) {
    return existing;
  }
  const doc = {
    _id: entryId,
    ownerType: owner.ownerType,
    ownerId: owner.ownerId,
    fieldKey: owner.fieldKey,
    scope: owner.scope,
    text: value,
    size: Buffer.byteLength(value, 'utf8'),
    checksum,
    createdAt: existing && existing.createdAt ? existing.createdAt : now,
    updatedAt: now,
  };
  getDb('runtime')
    .prepare(
      `
        INSERT INTO documents (collection_name, id, doc)
        VALUES ('cell_payload_entries', ?, ?)
        ON CONFLICT(collection_name, id) DO UPDATE SET doc = excluded.doc
      `,
    )
    .run(entryId, serializeDocument(doc));
  return doc;
}

async function hydrateCellTextField(cell, fieldKey) {
  const refKey = `${fieldKey}PayloadRef`;
  const ref = parseCellTextRef(cell[refKey]);
  if (!ref) return cell[fieldKey];
  const entry = await CellPayloadEntries.findByIdAsync(ref.entryId);
  if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'text')) {
    return cell[fieldKey];
  }
  return String(entry.text || '');
}

async function externalizeCellTextField(cell, fieldKey, options, sheetId, cellId) {
  if (!Object.prototype.hasOwnProperty.call(cell, fieldKey)) return cell;
  const refKey = `${fieldKey}PayloadRef`;
  const existingRef = parseCellTextRef(cell[refKey]);
  const inlineValue = String(cell[fieldKey] == null ? '' : cell[fieldKey]);
  let value = inlineValue;
  let canReuseExistingRef = false;
  if (existingRef) {
    const hydratedValue = String(await hydrateCellTextField(cell, fieldKey));
    const hydratedShort = getDisplayShort(hydratedValue);
    canReuseExistingRef =
      inlineValue === hydratedValue || inlineValue === hydratedShort;
    value = canReuseExistingRef ? hydratedValue : inlineValue;
  }
  if (isAttachmentSourceText(value)) {
    return withoutTextRef(cell, fieldKey, value);
  }
  const isLong = Array.from(value).length > CELL_TEXT_DISPLAY_LIMIT;
  if (!isLong) return existingRef ? withoutTextRef(cell, fieldKey, value) : cell;

  const owner = normalizeCellTextOwner(options, sheetId, cellId, fieldKey);
  if (!owner.ownerId || !owner.fieldKey) return cell;
  const entry = existingRef && canReuseExistingRef
    ? null
    : await upsertCellTextEntry(owner, value);
  const ref = existingRef && canReuseExistingRef ? existingRef : buildTextRef(entry);
  const shortValue = getDisplayShort(value);
  return {
    ...cell,
    [fieldKey]: shortValue,
    [refKey]: ref,
    ...(fieldKey === 'displayValue'
      ? {
          displayShort: shortValue,
          displayTruncated: true,
        }
      : {}),
  };
}

export async function compactWorkbookCellRecordPayload(
  cellValue,
  options = {},
) {
  let compactCell = await externalizeCellRecordAttachmentArtifacts(
    cellValue,
    options,
  );
  if (!isPlainObject(compactCell)) return compactCell;
  const sheetId = String(options.sheetId || '').trim();
  const cellId = String(options.cellId || '').trim().toUpperCase();
  compactCell = await externalizeCellTextField(
    compactCell,
    'value',
    options,
    sheetId,
    cellId,
  );
  compactCell = await externalizeCellTextField(
    compactCell,
    'displayValue',
    options,
    sheetId,
    cellId,
  );
  if (
    !compactCell.displayTruncated &&
    Object.prototype.hasOwnProperty.call(compactCell, 'displayValue')
  ) {
    compactCell.displayShort = getDisplayShort(compactCell.displayValue);
    compactCell.displayTruncated =
      Array.from(String(compactCell.displayValue || '')).length >
      CELL_TEXT_DISPLAY_LIMIT;
  }
  return compactCell;
}

export async function hydrateWorkbookCellRecordPayload(cellValue) {
  let cell = await resolveCellRecordAttachmentArtifacts(cellValue);
  if (!isPlainObject(cell)) return cell;
  const nextCell = { ...cell };
  if (Object.prototype.hasOwnProperty.call(nextCell, 'valuePayloadRef')) {
    nextCell.value = await hydrateCellTextField(nextCell, 'value');
    if (isPlainObject(nextCell.runtime)) {
      nextCell.runtime = {
        ...nextCell.runtime,
        value: nextCell.value,
      };
    }
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'displayValuePayloadRef')) {
    nextCell.displayValue = await hydrateCellTextField(nextCell, 'displayValue');
    if (isPlainObject(nextCell.runtime)) {
      nextCell.runtime = {
        ...nextCell.runtime,
        displayValue: nextCell.displayValue,
      };
    }
    nextCell.displayShort = getDisplayShort(nextCell.displayValue);
    nextCell.displayTruncated =
      Array.from(String(nextCell.displayValue || '')).length >
      CELL_TEXT_DISPLAY_LIMIT;
  }
  return nextCell;
}

export async function getWorkbookCellRecordHydrated(
  workbookValue,
  sheetId,
  cellId,
) {
  const cell = getWorkbookCellRecord(workbookValue, sheetId, cellId);
  if (!cell) return null;
  return hydrateWorkbookCellRecordPayload(cell);
}

export async function getWorkbookCellTextFieldHydrated(
  workbookValue,
  sheetId,
  cellId,
  fieldKey,
) {
  const normalizedFieldKey =
    String(fieldKey || '') === 'displayValue' ? 'displayValue' : 'value';
  const cell = getWorkbookCellRecord(workbookValue, sheetId, cellId);
  if (!cell) return '';
  if (normalizedFieldKey === 'displayValue') {
    if (Object.prototype.hasOwnProperty.call(cell, 'displayValuePayloadRef')) {
      return String(await hydrateCellTextField(cell, 'displayValue'));
    }
    return getCellDisplayValueText(cell);
  }
  if (Object.prototype.hasOwnProperty.call(cell, 'valuePayloadRef')) {
    return String(await hydrateCellTextField(cell, 'value'));
  }
  return getCellRuntimeValueText(cell);
}

export async function compactWorkbookCellTextPayloads(
  workbookValue,
  options = {},
) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const entries = listWorkbookCellEntries(workbook);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] || {};
    const compactCell = await compactWorkbookCellRecordPayload(entry.cell, {
      ...options,
      sheetId: entry.sheetId,
      cellId: entry.cellId,
    });
    setWorkbookCellRecord(
      workbook,
      entry.sheetId,
      entry.cellId,
      compactCell,
    );
  }
  return workbook;
}

export async function hydrateWorkbookCellTextPayloads(workbookValue) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const entries = listWorkbookCellEntries(workbook);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] || {};
    const hydratedCell = await hydrateWorkbookCellRecordPayload(entry.cell);
    setWorkbookCellRecord(
      workbook,
      entry.sheetId,
      entry.cellId,
      hydratedCell,
    );
  }
  return workbook;
}

export async function setWorkbookCellRecordCompact(
  workbookValue,
  sheetId,
  cellId,
  cellValue,
  options = {},
  sheetPatch = {},
) {
  const compactCell = await compactWorkbookCellRecordPayload(cellValue, {
    ...options,
    sheetId: String(sheetId || '').trim(),
    cellId: String(cellId || '').trim().toUpperCase(),
  });
  return setWorkbookCellRecord(
    workbookValue,
    sheetId,
    cellId,
    compactCell,
    sheetPatch,
  );
}

export async function setWorkbookCellSourceCompact(
  workbookValue,
  sheetId,
  cellId,
  source,
  options = {},
  sheetPatch = {},
) {
  const previous = getWorkbookCellRecord(workbookValue, sheetId, cellId);
  return setWorkbookCellRecordCompact(
    workbookValue,
    sheetId,
    cellId,
    cloneCellRecordWithSource(previous, source),
    options,
    sheetPatch,
  );
}
