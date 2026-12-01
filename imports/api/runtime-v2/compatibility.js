import { defineModel } from '../../../lib/orm.js';
import { getAIResultMode } from '../../lib/ai-formula.js';
import { buildAttachmentSourceValue } from '../../engine/attachment-source.js';
import {
  getCellErrorText,
  getCellGeneratedByText,
  getCellRuntimeValueText,
  getCellSourceText,
  getCellStateText,
  listWorkbookCellEntries,
} from '../sheets/cell-record-helpers.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../sheets/runtime-workbook-merge.js';
import { updateSheetDocumentFields } from '../sheets/sheet-update-helpers.js';
import {
  RuntimeV2AuthoringCells,
  RuntimeV2Nodes,
  RuntimeV2ReadModels,
  normalizeRuntimeV2CellIds,
  writeRuntimeV2CellSources,
} from './core.js';

const LegacySheets = defineModel('sheets');

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeCellId(value) {
  return normalizeText(value).toUpperCase();
}

function buildCompatibilityError(code, message, statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

async function readLegacyWorkbookDocument(workbookId) {
  const normalizedWorkbookId = normalizeText(workbookId);
  if (!normalizedWorkbookId) {
    throw buildCompatibilityError(
      'runtime_v2_workbook_required',
      'workbookId is required',
    );
  }
  const document = await LegacySheets.findOneAsync(
    { _id: normalizedWorkbookId },
    { fields: { _id: 1, workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!document) {
    throw buildCompatibilityError(
      'runtime_v2_legacy_workbook_not_found',
      'Legacy workbook not found',
      404,
    );
  }
  return {
    document,
    workbook: mergeRuntimeWorkbookIntoDocumentWorkbook(
      document.workbook || {},
      document.runtimeWorkbook || {},
    ),
  };
}

function getExplicitLegacyAIResultMode(source) {
  const expression = normalizeText(source).replace(/^=/, '');
  if (/\b(?:listAI|VECLOOKUPS)\s*\(/i.test(expression)) return 'list';
  if (/\btableAI\s*\(/i.test(expression)) return 'table';
  if (/\b(?:ASK|askAI)\s*\(/i.test(expression)) return 'value';
  return '';
}

export function inferRuntimeV2LegacySource(cellValue) {
  const cell = cellValue && typeof cellValue === 'object' ? cellValue : {};
  const source = getCellSourceText(cell);
  const resultMode =
    getAIResultMode(source, cell.meta) ||
    getExplicitLegacyAIResultMode(source);
  const sourceType =
    resultMode === 'list'
      ? 'ai-list'
      : resultMode === 'table'
        ? 'ai-table'
        : resultMode === 'value'
          ? 'ai-value'
          : normalizeText(source).startsWith('=')
            ? 'formula'
            : 'raw';
  const legacyAI =
    cell.meta && cell.meta.ai && typeof cell.meta.ai === 'object'
      ? cell.meta.ai
      : {};
  const providerOverride =
    legacyAI.providerOverride &&
    typeof legacyAI.providerOverride === 'object'
      ? legacyAI.providerOverride
      : {};
  const providerId = normalizeText(
    legacyAI.providerId || providerOverride.providerId,
  );
  const modelId = normalizeText(legacyAI.modelId || providerOverride.modelId);
  const systemPrompt = normalizeText(legacyAI.systemPrompt);
  const outputFormat = normalizeText(legacyAI.outputFormat) || 'text';
  return {
    source,
    sourceType,
    ...(sourceType.startsWith('ai-')
      ? {
          ai: {
            providerId,
            modelId,
            systemPrompt,
            outputFormat,
          },
        }
      : {}),
  };
}

function getCoverageReason(inferred) {
  if (
    !normalizeText(inferred.source) &&
    !normalizeText(inferred.sourceType).startsWith('ai-')
  ) {
    return 'empty_source';
  }
  return '';
}

function buildSelection(input, sheetId) {
  const source = input && typeof input === 'object' ? input : {};
  const requestedSheetId = normalizeText(source.sheetId);
  if (requestedSheetId && requestedSheetId !== normalizeText(sheetId)) {
    return null;
  }
  const hasExplicitCells =
    Boolean(source.range) ||
    Boolean(source.cellId) ||
    (Array.isArray(source.cellIds) && source.cellIds.length > 0) ||
    (Array.isArray(source.cells) && source.cells.length > 0);
  if (!hasExplicitCells) return null;
  return new Set(normalizeRuntimeV2CellIds(source));
}

export async function shadowWriteRuntimeV2Workbook(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  const { workbook } = await readLegacyWorkbookDocument(workbookId);
  const entries = listWorkbookCellEntries(workbook);
  const cellsBySheet = new Map();
  const skipped = [];

  for (const entry of entries) {
    const sheetId = normalizeText(entry.sheetId);
    const cellId = normalizeCellId(entry.cellId);
    const selection = buildSelection(source, sheetId);
    if (selection && !selection.has(cellId)) continue;
    if (normalizeText(source.sheetId) && normalizeText(source.sheetId) !== sheetId) {
      continue;
    }
    if (getCellGeneratedByText(entry.cell)) {
      skipped.push({ sheetId, cellId, reason: 'legacy_generated_cell' });
      continue;
    }
    const inferred = inferRuntimeV2LegacySource(entry.cell);
    const reason = getCoverageReason(inferred);
    if (reason) {
      skipped.push({ sheetId, cellId, reason });
      continue;
    }
    const cells = cellsBySheet.get(sheetId) || [];
    cells.push({ cellId, ...inferred });
    cellsBySheet.set(sheetId, cells);
  }

  const writes = [];
  for (const [sheetId, cells] of cellsBySheet.entries()) {
    if (!cells.length) continue;
    const result = await writeRuntimeV2CellSources({
      workbookId,
      sheetId,
      cells,
      actorId: source.actorId,
      tenantId: source.tenantId,
      workspaceId: source.workspaceId,
    });
    writes.push({
      sheetId,
      cellIds: result.cells.map((cell) => cell.owner.cellId),
      count: result.cells.length,
    });
  }

  return {
    workbookId,
    authority: 'legacy',
    mode: 'shadow',
    importedCount: writes.reduce((total, write) => total + write.count, 0),
    skippedCount: skipped.length,
    writes,
    skipped,
  };
}

function normalizeComparableAIMetadata(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    providerId: normalizeText(source.providerId),
    modelId: normalizeText(source.modelId),
    systemPrompt: normalizeText(source.systemPrompt),
    outputFormat: normalizeText(source.outputFormat) || 'text',
  };
}

export async function purgeLegacyRuntimeAfterV2Migration(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  const tenantId = normalizeText(source.tenantId) || 'local';
  const workspaceId =
    normalizeText(source.workspaceId) || `workbook:${workbookId}`;
  const { document, workbook } = await readLegacyWorkbookDocument(workbookId);
  const expected = new Map();

  for (const entry of listWorkbookCellEntries(workbook)) {
    const sheetId = normalizeText(entry.sheetId);
    const cellId = normalizeCellId(entry.cellId);
    if (getCellGeneratedByText(entry.cell)) continue;
    const inferred = inferRuntimeV2LegacySource(entry.cell);
    if (getCoverageReason(inferred)) continue;
    expected.set(buildCellKey(sheetId, cellId), {
      sheetId,
      cellId,
      source: inferred.source,
      sourceType: inferred.sourceType,
      ai: inferred.ai || null,
    });
  }

  const migrated = await listCompatibilityAuthoringCells(
    workbookId,
    '',
    tenantId,
    workspaceId,
  );
  const migratedByCell = new Map(
    migrated.map((cell) => [
      buildCellKey(cell.owner.sheetId, cell.owner.cellId),
      cell,
    ]),
  );
  const missing = [];
  const mismatched = [];
  for (const [key, expectedCell] of expected.entries()) {
    const migratedCell = migratedByCell.get(key);
    if (!migratedCell) {
      missing.push({
        sheetId: expectedCell.sheetId,
        cellId: expectedCell.cellId,
      });
      continue;
    }
    const sourceMatches =
      normalizeText(migratedCell.source) === normalizeText(expectedCell.source);
    const sourceTypeMatches =
      normalizeText(migratedCell.sourceType) ===
      normalizeText(expectedCell.sourceType);
    const aiMatches =
      JSON.stringify(normalizeComparableAIMetadata(migratedCell.ai)) ===
      JSON.stringify(normalizeComparableAIMetadata(expectedCell.ai));
    if (!sourceMatches || !sourceTypeMatches || !aiMatches) {
      mismatched.push({
        sheetId: expectedCell.sheetId,
        cellId: expectedCell.cellId,
      });
    }
  }

  if (missing.length || mismatched.length) {
    const error = buildCompatibilityError(
      'runtime_v2_migration_incomplete',
      'Runtime V2 authoring migration is incomplete; legacy runtime was not removed.',
      409,
    );
    error.details = { missing, mismatched };
    throw error;
  }

  const hadLegacyRuntime =
    Boolean(document.runtimeWorkbook) || Boolean(document.runtimeUpdatedAt);
  await updateSheetDocumentFields(workbookId, {
    unset: {
        runtimeWorkbook: '',
        runtimeUpdatedAt: '',
    },
  });
  return {
    workbookId,
    authority: 'v2-only',
    migratedAuthoringCount: expected.size,
    legacyRuntimePurged: hadLegacyRuntime,
  };
}

function normalizeComparableState(value) {
  const state = normalizeText(value).toLowerCase();
  if (['resolved', 'completed', 'complete', 'success', 'succeeded'].includes(state)) {
    return 'completed';
  }
  if (['failed', 'error', 'invalid'].includes(state)) return 'failed';
  if (['running', 'queued', 'pending', 'computing', 'loading'].includes(state)) {
    return 'running';
  }
  if (['accepted', 'planned', 'waiting', 'stale', 'empty', ''].includes(state)) {
    return 'waiting';
  }
  return state;
}

function normalizeComparableValue(value) {
  if (value == null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return String(value);
}

function readProjectionValue(projection) {
  const outputRef =
    projection && projection.outputRef && typeof projection.outputRef === 'object'
      ? projection.outputRef
      : null;
  if (!outputRef) return '';
  if (Object.prototype.hasOwnProperty.call(outputRef, 'value')) {
    return outputRef.value;
  }
  if (outputRef.kind === 'artifact' && outputRef.artifactId) {
    return buildAttachmentSourceValue({
      name: normalizeText(outputRef.fileName) || 'artifact',
      type:
        normalizeText(outputRef.mimeType) || 'application/octet-stream',
      content: '',
      binaryArtifactId: normalizeText(outputRef.artifactId),
      downloadUrl: normalizeText(outputRef.downloadPath),
      previewUrl: normalizeText(outputRef.downloadPath),
      generated: true,
      runtimeV2: true,
      artifactKind: normalizeText(outputRef.artifactKind),
    });
  }
  return '';
}

function buildCellKey(sheetId, cellId) {
  return `${normalizeText(sheetId)}\u0000${normalizeCellId(cellId)}`;
}

async function listCompatibilityAuthoringCells(
  workbookId,
  sheetId = '',
  tenantId = 'local',
  workspaceId = `workbook:${workbookId}`,
) {
  const query = {
    'owner.tenantId': tenantId,
    'owner.workspaceId': workspaceId,
    'owner.workbookId': workbookId,
  };
  if (sheetId) query['owner.sheetId'] = sheetId;
  return RuntimeV2AuthoringCells.find(query).fetchAsync();
}

async function listCompatibilityProjections(
  workbookId,
  sheetId = '',
  tenantId = 'local',
  workspaceId = `workbook:${workbookId}`,
) {
  const query = {
    'owner.tenantId': tenantId,
    'owner.workspaceId': workspaceId,
    'owner.workbookId': workbookId,
  };
  if (sheetId) query['owner.sheetId'] = sheetId;
  return RuntimeV2ReadModels.find(query).fetchAsync();
}

export async function shadowCompareRuntimeV2Workbook(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  const requestedSheetId = normalizeText(source.sheetId);
  const tenantId = normalizeText(source.tenantId) || 'local';
  const workspaceId =
    normalizeText(source.workspaceId) || `workbook:${workbookId}`;
  const { workbook } = await readLegacyWorkbookDocument(workbookId);
  const [authoringCells, projections] = await Promise.all([
    listCompatibilityAuthoringCells(
      workbookId,
      requestedSheetId,
      tenantId,
      workspaceId,
    ),
    listCompatibilityProjections(
      workbookId,
      requestedSheetId,
      tenantId,
      workspaceId,
    ),
  ]);
  const authoringByCell = new Map(
    authoringCells.map((cell) => [
      buildCellKey(cell.owner.sheetId, cell.owner.cellId),
      cell,
    ]),
  );
  const projectionByCell = new Map(
    projections.map((projection) => [
      buildCellKey(projection.owner.sheetId, projection.owner.cellId),
      projection,
    ]),
  );
  const explicitCellIds =
    source.cellIds || source.cellId || source.range || source.cells
      ? new Set(normalizeRuntimeV2CellIds(source))
      : null;
  const rows = [];

  for (const entry of listWorkbookCellEntries(workbook)) {
    const sheetId = normalizeText(entry.sheetId);
    const cellId = normalizeCellId(entry.cellId);
    if (requestedSheetId && sheetId !== requestedSheetId) continue;
    if (explicitCellIds && !explicitCellIds.has(cellId)) continue;
    if (getCellGeneratedByText(entry.cell)) continue;
    const key = buildCellKey(sheetId, cellId);
    const authoring = authoringByCell.get(key) || null;
    if (!authoring) continue;
    const projection = projectionByCell.get(key) || null;
    const legacySource = getCellSourceText(entry.cell);
    const legacyValue = getCellRuntimeValueText(entry.cell);
    const legacyState = normalizeComparableState(getCellStateText(entry.cell));
    const v2Value = readProjectionValue(projection);
    const v2State = normalizeComparableState(
      projection ? projection.state : 'missing',
    );
    const differences = [];
    if (normalizeComparableValue(legacySource) !== normalizeComparableValue(authoring.source)) {
      differences.push('source');
    }
    if (normalizeComparableValue(legacyValue) !== normalizeComparableValue(v2Value)) {
      differences.push('value');
    }
    if (legacyState !== v2State) differences.push('state');
    const legacyError = getCellErrorText(entry.cell);
    const v2Error = normalizeText(
      projection && projection.errorRef && projection.errorRef.message,
    );
    if (normalizeText(legacyError) !== v2Error) differences.push('error');
    rows.push({
      owner: { workbookId, sheetId, cellId },
      parity: differences.length === 0,
      differences,
      legacy: {
        source: legacySource,
        value: legacyValue,
        state: legacyState,
        error: legacyError,
      },
      runtimeV2: {
        source: authoring.source,
        sourceType: authoring.sourceType,
        sourceVersion: authoring.sourceVersion,
        value: v2Value,
        state: v2State,
        error: v2Error,
        nodeId: projection && projection.nodeId,
        operationId: projection && projection.operationId,
        outputVersion: projection && projection.outputVersion,
        dependencyFingerprint:
          projection && projection.dependencyFingerprint,
        projectionVersion: projection && projection.projectionVersion,
      },
    });
  }

  const matchedCount = rows.filter((row) => row.parity).length;
  return {
    workbookId,
    authority: 'legacy',
    passive: true,
    comparedCount: rows.length,
    matchedCount,
    mismatchCount: rows.length - matchedCount,
    parity: rows.length > 0 && matchedCount === rows.length,
    cells: rows,
  };
}

function mapProjectionStateToLegacyState(value) {
  const state = normalizeComparableState(value);
  if (state === 'completed') return 'resolved';
  if (state === 'failed') return 'error';
  if (state === 'running') return 'pending';
  return 'stale';
}

export async function buildRuntimeV2WorkbookPatch(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  const sheetId = normalizeText(source.sheetId);
  if (!workbookId || !sheetId) {
    throw buildCompatibilityError(
      'runtime_v2_projection_scope_required',
      'workbookId and sheetId are required',
    );
  }
  const tenantId = normalizeText(source.tenantId) || 'local';
  const workspaceId =
    normalizeText(source.workspaceId) || `workbook:${workbookId}`;
  let projections = await listCompatibilityProjections(
    workbookId,
    sheetId,
    tenantId,
    workspaceId,
  );
  const hasExplicitCells =
    Boolean(source.range) ||
    Boolean(source.cellId) ||
    (Array.isArray(source.cellIds) && source.cellIds.length > 0);
  let requestedCellIds = [];
  if (hasExplicitCells) {
    requestedCellIds = normalizeRuntimeV2CellIds(source);
    const requested = new Set(requestedCellIds);
    projections = projections.filter((projection) =>
      requested.has(normalizeCellId(projection.owner.cellId)),
    );
  } else {
    requestedCellIds = projections
      .map((projection) => normalizeCellId(projection.owner.cellId))
      .sort();
  }
  const generatedNodeIds = [
    ...new Set(
      projections
        .map((projection) => normalizeText(projection.generatedBy))
        .filter(Boolean),
    ),
  ];
  const generatedSources = generatedNodeIds.length
    ? await RuntimeV2Nodes.find({ _id: { $in: generatedNodeIds } }).fetchAsync()
    : [];
  const generatedSourceCellByNodeId = new Map(
    generatedSources.map((node) => [
      node._id,
      normalizeCellId(node.owner && node.owner.cellId),
    ]),
  );
  const patch = {};
  for (const projection of projections) {
    const cellId = normalizeCellId(projection.owner.cellId);
    const value = readProjectionValue(projection);
    const textValue = normalizeComparableValue(value);
    patch[cellId] = {
      value: textValue,
      displayValue: textValue,
      displayShort: textValue,
      displayTruncated: false,
      state: mapProjectionStateToLegacyState(projection.state),
      error: normalizeText(
        projection.errorRef && projection.errorRef.message,
      ),
      generatedBy:
        generatedSourceCellByNodeId.get(normalizeText(projection.generatedBy)) ||
        '',
      runtimeV2: {
        nodeId: projection.nodeId,
        sourceVersion: projection.sourceVersion,
        dependencyFingerprint: projection.dependencyFingerprint,
        outputVersion: projection.outputVersion,
        operationId: projection.operationId,
        spillGroupId: projection.spillGroupId || '',
        sourceOutputVersion: projection.sourceOutputVersion || '',
        projectionVersion: projection.projectionVersion,
      },
    };
  }
  return {
    workbookId,
    sheetId,
    authority: 'runtime-v2-projection',
    projectionOnly: true,
    requestedCellIds,
    cellPatchBySheet: { [sheetId]: patch },
  };
}

export const __testing = {
  getExplicitLegacyAIResultMode,
  mapProjectionStateToLegacyState,
  normalizeComparableState,
  normalizeComparableValue,
  readProjectionValue,
};
