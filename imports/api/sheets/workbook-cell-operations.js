import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import { debugLog } from '../../lib/debug-log.js';

export const WorkbookCellOperationProjections = defineModel(
  'workbook_cell_operation_projections',
  { store: 'runtime' },
);

function normalizeCellId(value) {
  return String(value || '').trim().toUpperCase();
}

function stableHash(value) {
  return crypto
    .createHash('sha1')
    .update(String(value == null ? '' : value))
    .digest('hex');
}

function normalizeOperation(operation) {
  const source = operation && typeof operation === 'object' ? operation : {};
  const effectKey = String(source.effectKey || '').trim();
  const sourceOperationId = String(source.operationId || '').trim();
  if (!effectKey || !sourceOperationId) return null;
  return {
    sourceOperationId,
    operationName: String(source.operationName || '').trim(),
    sourceSheetId: String(source.sourceSheetId || '').trim(),
    sourceCellId: normalizeCellId(source.sourceCellId),
    targetSheetId: String(source.targetSheetId || '').trim(),
    targetCellId: normalizeCellId(source.targetCellId),
    effectKey,
    payloadHash: String(source.payloadHash || '').trim(),
    idempotencyKey: String(source.idempotencyKey || '').trim(),
    idempotencyStrategy: String(source.idempotencyStrategy || '').trim(),
    versionToken: String(source.versionToken || '').trim(),
    status: String(source.status || '').trim().toLowerCase() || 'unknown',
  };
}

function buildWorkbookCellOperationProjection(input, operation) {
  const source = input && typeof input === 'object' ? input : {};
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const sheetId = String(source.sheetId || '').trim();
  const cellId = normalizeCellId(source.cellId);
  const normalizedOperation = normalizeOperation(operation);
  if (!sheetDocumentId || !sheetId || !cellId || !normalizedOperation) return null;
  const ownerId = `${sheetDocumentId}:${sheetId}:${cellId}`;
  const operationId = `wbop:${stableHash([
    ownerId,
    normalizedOperation.sourceOperationId,
    normalizedOperation.effectKey,
  ].join('\u001f'))}`;
  return {
    operationId,
    ownerType: 'workbook-cell',
    ownerId,
    sheetDocumentId,
    sheetId,
    cellId,
    operationKind: 'workbook-formula-effect',
    ...normalizedOperation,
  };
}

async function upsertWorkbookCellOperationProjection(projection) {
  const payload =
    projection && typeof projection === 'object' ? projection : null;
  if (!payload || !payload.operationId || !payload.ownerId) return null;
  const now = new Date();
  const doc = {
    ...payload,
    updatedAt: now,
  };
  const existing = await WorkbookCellOperationProjections.findOneAsync({
    operationId: payload.operationId,
  });
  if (existing && existing._id) {
    await WorkbookCellOperationProjections.updateAsync(existing._id, {
      $set: doc,
    });
    return WorkbookCellOperationProjections.findByIdAsync(existing._id);
  }
  return WorkbookCellOperationProjections.createAsync({
    ...doc,
    createdAt: now,
  });
}

export async function projectWorkbookCellEffectfulOperations(input) {
  const source = input && typeof input === 'object' ? input : {};
  const runtimeMeta =
    source.runtimeMeta && typeof source.runtimeMeta === 'object'
      ? source.runtimeMeta
      : {};
  const operations = Array.isArray(runtimeMeta.effectfulFormulaOperations)
    ? runtimeMeta.effectfulFormulaOperations
    : [];
  if (!operations.length) return [];
  const projections = operations
    .map((operation) => buildWorkbookCellOperationProjection(source, operation))
    .filter(Boolean);
  if (!projections.length) return [];
  const results = [];
  for (let index = 0; index < projections.length; index += 1) {
    try {
      results.push(await upsertWorkbookCellOperationProjection(projections[index]));
    } catch (error) {
      debugLog(
        'workbookCellOperations',
        '[workbook-cell-operations] projection skipped',
        {
          operationId: projections[index].operationId,
          ownerId: projections[index].ownerId,
          error: error && error.message ? error.message : String(error),
        },
      );
    }
  }
  return results.filter(Boolean);
}
