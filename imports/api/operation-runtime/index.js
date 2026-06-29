import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { defineModel } from '../../../lib/orm.js';
import { registerMethods } from '../../../lib/rpc.js';
import { isAppAuthEnabled } from '../auth/index.js';

const Sheets = defineModel('sheets');
const VirtualFormulaRuns = defineModel('virtual_formula_runs', {
  store: 'runtime',
});
const VirtualFormulaRunOperations = defineModel(
  'virtual_formula_run_operations',
  { store: 'runtime' },
);
const WorkbookCellOperationProjections = defineModel(
  'workbook_cell_operation_projections',
  { store: 'runtime' },
);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeCellId(value) {
  return normalizeText(value).toUpperCase();
}

function clampLimit(value, fallback = 100) {
  const numeric = Math.max(1, Math.floor(Number(value) || fallback));
  return Math.min(numeric, 500);
}

function getMethodUserId(context) {
  const source = context && typeof context === 'object' ? context : {};
  return normalizeText(
    source.userId ||
      source.ownerUserId ||
      (source.user && (source.user.id || source.user._id)) ||
      '',
  );
}

function isSystemContext(context) {
  const source = context && typeof context === 'object' ? context : {};
  return source.system === true;
}

function isOwnershipEnforced(context) {
  return isAppAuthEnabled() && !isSystemContext(context);
}

function normalizeOwnerUserId(value) {
  return normalizeText(value);
}

function assertOwnerUserAccess(context, ownerUserId, message) {
  if (!isOwnershipEnforced(context)) return;
  const currentUserId = getMethodUserId(context);
  if (!currentUserId) {
    throw new AppError('forbidden', message || 'Operation timeline requires an authenticated user');
  }
  const normalizedOwnerUserId = normalizeOwnerUserId(ownerUserId);
  if (normalizedOwnerUserId && normalizedOwnerUserId !== currentUserId) {
    throw new AppError('forbidden', message || 'Operation timeline is not accessible');
  }
}

async function assertWorkbookCellTimelineAccess(context, owner) {
  if (!isOwnershipEnforced(context)) return;
  const sheetDocumentId = normalizeText(owner.sheetDocumentId);
  if (!sheetDocumentId) {
    assertOwnerUserAccess(context, '', 'Workbook operation timeline requires a workbook id');
    return;
  }
  const sheet = await Sheets.findByIdAsync(sheetDocumentId, {
    fields: { ownerUserId: 1 },
  });
  if (!sheet) {
    throw new AppError('not-found', 'Workbook not found');
  }
  assertOwnerUserAccess(
    context,
    sheet.ownerUserId,
    'Workbook operation timeline is not accessible',
  );
}

async function assertVirtualFormulaTimelineAccess(context, owner) {
  if (!isOwnershipEnforced(context)) return;
  const runId = normalizeText(owner.runId || owner.ownerId || owner.mobileRunId);
  if (!runId) {
    assertOwnerUserAccess(context, '', 'Virtual formula operation timeline requires a run id');
    return;
  }
  const run = await VirtualFormulaRuns.findByIdAsync(runId, {
    fields: {
      ownerUserId: 1,
      createdByUserId: 1,
      mobileClientUserId: 1,
      userId: 1,
    },
  });
  if (!run) {
    throw new AppError('not-found', 'Virtual formula run not found');
  }
  assertOwnerUserAccess(
    context,
    run.ownerUserId || run.createdByUserId || run.mobileClientUserId || run.userId,
    'Virtual formula operation timeline is not accessible',
  );
}

function normalizeDateValue(value) {
  if (value instanceof Date) return value.toISOString();
  const text = normalizeText(value);
  return text || null;
}

function resolveOperationTimelineOwnerType(ownerInput) {
  const owner = ownerInput && typeof ownerInput === 'object' ? ownerInput : {};
  const ownerType = normalizeText(owner.ownerType || owner.type).toLowerCase();
  if (ownerType === 'virtual-formula-run' || ownerType === 'mobile-run') {
    return 'virtual-formula-run';
  }
  if (ownerType === 'workbook-cell') {
    return 'workbook-cell';
  }
  if (owner.runId || owner.mobileRunId) {
    return 'virtual-formula-run';
  }
  if (owner.sheetDocumentId && owner.sheetId && owner.cellId) {
    return 'workbook-cell';
  }
  return '';
}

function normalizeVirtualFormulaOperation(row) {
  const source = row && typeof row === 'object' ? row : {};
  return {
    _id: normalizeText(source._id),
    operationId: normalizeText(source.operationId),
    ownerType: 'virtual-formula-run',
    ownerId: normalizeText(source.runId),
    runId: normalizeText(source.runId),
    definitionId: normalizeText(source.definitionId),
    installationId: normalizeText(source.installationId),
    packageRevisionId: normalizeText(source.packageRevisionId),
    formulaVersion: normalizeText(source.formulaVersion),
    stepRecordId: normalizeText(source.stepRecordId),
    stepId: normalizeText(source.stepId),
    sequence: Math.max(1, Number(source.sequence) || 1),
    operationKind: normalizeText(source.operationKind),
    label: normalizeText(source.label),
    dependsOn: Array.isArray(source.dependsOn)
      ? source.dependsOn.map(normalizeText).filter(Boolean)
      : [],
    nodeRef: normalizeText(source.nodeRef),
    idempotencyKey: normalizeText(source.idempotencyKey),
    idempotencyStrategy: normalizeText(source.idempotencyStrategy),
    status: normalizeText(source.status).toLowerCase(),
    statusText: normalizeText(source.statusText),
    error: normalizeText(source.error),
    attemptCount: Number(source.attemptCount) || 0,
    leaseOwner: normalizeText(source.leaseOwner),
    leaseUntil: normalizeDateValue(source.leaseUntil),
    completedAt: normalizeDateValue(source.completedAt),
    createdAt: normalizeDateValue(source.createdAt),
    updatedAt: normalizeDateValue(source.updatedAt),
  };
}

function normalizeWorkbookCellOperation(row) {
  const source = row && typeof row === 'object' ? row : {};
  return {
    _id: normalizeText(source._id),
    operationId: normalizeText(source.operationId),
    ownerType: 'workbook-cell',
    ownerId: normalizeText(source.ownerId),
    sheetDocumentId: normalizeText(source.sheetDocumentId),
    sheetId: normalizeText(source.sheetId),
    cellId: normalizeCellId(source.cellId),
    operationKind: normalizeText(source.operationKind),
    sourceOperationId: normalizeText(source.sourceOperationId),
    operationName: normalizeText(source.operationName),
    sourceSheetId: normalizeText(source.sourceSheetId),
    sourceCellId: normalizeCellId(source.sourceCellId),
    targetSheetId: normalizeText(source.targetSheetId),
    targetCellId: normalizeCellId(source.targetCellId),
    effectKey: normalizeText(source.effectKey),
    payloadHash: normalizeText(source.payloadHash),
    idempotencyKey: normalizeText(source.idempotencyKey),
    idempotencyStrategy: normalizeText(source.idempotencyStrategy),
    versionToken: normalizeText(source.versionToken),
    status: normalizeText(source.status).toLowerCase(),
    createdAt: normalizeDateValue(source.createdAt),
    updatedAt: normalizeDateValue(source.updatedAt),
  };
}

async function listVirtualFormulaOperationTimeline(owner, options, context) {
  await assertVirtualFormulaTimelineAccess(context, owner);
  const runId = normalizeText(owner.runId || owner.ownerId || owner.mobileRunId);
  if (!runId) return [];
  const rows = await VirtualFormulaRunOperations.find(
    { runId },
    {
      sort: { sequence: 1, createdAt: 1 },
      limit: clampLimit(options.limit),
    },
  ).fetchAsync();
  return rows.map(normalizeVirtualFormulaOperation);
}

async function listWorkbookCellOperationTimeline(owner, options, context) {
  await assertWorkbookCellTimelineAccess(context, owner);
  const sheetDocumentId = normalizeText(owner.sheetDocumentId);
  const sheetId = normalizeText(owner.sheetId);
  const cellId = normalizeCellId(owner.cellId);
  const ownerId = normalizeText(owner.ownerId) ||
    (sheetDocumentId && sheetId && cellId
      ? `${sheetDocumentId}:${sheetId}:${cellId}`
      : '');
  if (!ownerId) return [];
  const rows = await WorkbookCellOperationProjections.find(
    { ownerId },
    {
      sort: { updatedAt: 1, createdAt: 1 },
      limit: clampLimit(options.limit),
    },
  ).fetchAsync();
  return rows.map(normalizeWorkbookCellOperation);
}

export async function listOperationTimeline(ownerInput, optionsInput = {}, context = null) {
  const owner = ownerInput && typeof ownerInput === 'object' ? ownerInput : {};
  const options = optionsInput && typeof optionsInput === 'object' ? optionsInput : {};
  const ownerType = resolveOperationTimelineOwnerType(owner);
  if (ownerType === 'virtual-formula-run') {
    return listVirtualFormulaOperationTimeline(owner, options, context);
  }
  if (ownerType === 'workbook-cell') {
    return listWorkbookCellOperationTimeline(owner, options, context);
  }
  return [];
}

export const __testing = {
  clampLimit,
  normalizeVirtualFormulaOperation,
  normalizeWorkbookCellOperation,
  resolveOperationTimelineOwnerType,
};

registerMethods({
  async 'operationRuntime.listTimeline'(owner, options = {}) {
    check(owner, Object);
    check(options, Match.Maybe(Object));
    return listOperationTimeline(owner, options, this);
  },
});
