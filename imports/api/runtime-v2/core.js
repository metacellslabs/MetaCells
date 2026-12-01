import crypto from 'node:crypto';

import { defineModel, runModelTransaction } from '../../../lib/orm.js';
import {
  collectCanonicalFormulaDependencies,
} from '../../lib/formula-dependency-parser.js';
import {
  enqueueRuntimeV2AIJob,
  RUNTIME_V2_AI_INVOCATION_STATES,
  registerRuntimeV2AIApplyHooks,
  resetRuntimeV2AITransportTestState,
} from './ai-transport.js';
import {
  buildRuntimeV2SpillTargets,
  parseRuntimeV2SpillMatrix,
} from './spill.js';
import {
  RuntimeV2Rollouts,
  assertRuntimeV2QueueExecutionAllowed,
} from './rollout.js';
import {
  acquireRuntimeV2ExecutionPermit,
  assertRuntimeV2CircuitAllows,
  consumeRuntimeV2RetryBudget,
  recordRuntimeV2CircuitFailure,
  recordRuntimeV2CircuitSuccess,
  releaseRuntimeV2ExecutionPermit,
  renewRuntimeV2ExecutionPermit,
  resetRuntimeV2GovernorTestState,
  isRuntimeV2WorkerDraining,
} from './governor.js';
import {
  RuntimeV2CostEvents,
  RuntimeV2QuotaPolicies,
  RuntimeV2QuotaReservations,
  RuntimeV2QuotaUsage,
  commitRuntimeV2Quota,
  releaseRuntimeV2Quota,
  reserveRuntimeV2Quota,
} from './quota.js';

export const RuntimeV2AuthoringCells = defineModel('runtime_v2_authoring_cells', {
  store: 'runtime',
});
export const RuntimeV2Nodes = defineModel('runtime_v2_nodes', {
  store: 'runtime',
});
export const RuntimeV2Edges = defineModel('runtime_v2_edges', {
  store: 'runtime',
});
export const RuntimeV2Operations = defineModel('runtime_v2_operations', {
  store: 'runtime',
});
export const RuntimeV2Commands = defineModel('runtime_v2_commands', {
  store: 'runtime',
});
export const RuntimeV2Events = defineModel('runtime_v2_events', {
  store: 'runtime',
});
export const RuntimeV2ReadModels = defineModel('runtime_v2_read_models', {
  store: 'runtime',
});
export const RuntimeV2ProjectionSequences = defineModel('runtime_v2_projection_sequences', {
  store: 'runtime',
});
export const RuntimeV2SpillGroups = defineModel('runtime_v2_spill_groups', {
  store: 'runtime',
});
export const RuntimeV2Outbox = defineModel('runtime_v2_outbox', {
  store: 'runtime',
});
export const RuntimeV2CommandAttempts = defineModel('runtime_v2_jobs', {
  store: 'runtime',
});

export const RUNTIME_V2_NODE_STATES = Object.freeze({
  ACCEPTED: 'accepted',
  PLANNED: 'planned',
  RUNNING: 'running',
  WAITING: 'waiting',
  COMPLETED: 'completed',
  FAILED: 'failed',
});

export const RUNTIME_V2_COMMAND_STATES = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELED: 'canceled',
  DEAD_LETTERED: 'dead_lettered',
});

export const RUNTIME_V2_SCHEMA_VERSION = 1;
export const RUNTIME_V2_COMMAND_SCHEMA_VERSION = RUNTIME_V2_SCHEMA_VERSION;
export const RUNTIME_V2_EVENT_SCHEMA_VERSION = RUNTIME_V2_SCHEMA_VERSION;
export const RUNTIME_V2_EXECUTION_REVISION = 'runtime-v2-core-6';
export const RUNTIME_V2_DEFAULT_MAX_ATTEMPTS = 5;
export const RUNTIME_V2_DEFAULT_COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
export const RUNTIME_V2_OUTBOX_STATES = Object.freeze({
  PENDING: 'pending',
  DELIVERING: 'delivering',
  DELIVERED: 'delivered',
  FAILED: 'failed',
});

const runtimeV2CommandHandlers = new Map();
const runtimeV2ResetHooks = new Set();

export function registerRuntimeV2CommandHandler(kind, handler) {
  const normalizedKind = normalizeText(kind);
  if (!normalizedKind || !handler || typeof handler.execute !== 'function') {
    throw new Error('Runtime V2 command handler requires kind and execute()');
  }
  runtimeV2CommandHandlers.set(normalizedKind, handler);
  return () => runtimeV2CommandHandlers.delete(normalizedKind);
}

export function registerRuntimeV2ResetHook(hook) {
  if (typeof hook !== 'function') {
    throw new Error('Runtime V2 reset hook must be a function');
  }
  runtimeV2ResetHooks.add(hook);
  return () => runtimeV2ResetHooks.delete(hook);
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeId(value, label) {
  const normalized = normalizeText(value);
  if (!normalized) {
    throw new Error(`${label} is required`);
  }
  return normalized;
}

function normalizeCellId(value) {
  return normalizeId(value, 'cellId').toUpperCase();
}

function parseCellAddress(value) {
  const cellId = normalizeCellId(value);
  const match = cellId.match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/);
  if (!match) {
    throw new Error(`Invalid cell id: ${cellId}`);
  }
  let column = 0;
  for (const char of match[1]) {
    column = column * 26 + (char.charCodeAt(0) - 64);
  }
  return {
    cellId,
    column,
    row: Number(match[2]),
  };
}

function columnNumberToName(value) {
  let current = Number(value) || 0;
  if (current < 1) throw new Error('Column number must be positive');
  let name = '';
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
}

export function expandRuntimeV2CellRange(range, { maxCells = 500 } = {}) {
  const source = normalizeText(range).toUpperCase();
  if (!source) return [];
  const [startRaw, endRaw = startRaw] = source.split(':');
  const start = parseCellAddress(startRaw);
  const end = parseCellAddress(endRaw);
  const minColumn = Math.min(start.column, end.column);
  const maxColumn = Math.max(start.column, end.column);
  const minRow = Math.min(start.row, end.row);
  const maxRow = Math.max(start.row, end.row);
  const cells = [];
  for (let row = minRow; row <= maxRow; row += 1) {
    for (let column = minColumn; column <= maxColumn; column += 1) {
      cells.push(`${columnNumberToName(column)}${row}`);
      if (cells.length > maxCells) {
        throw new Error(`Runtime V2 range exceeds ${maxCells} cells`);
      }
    }
  }
  return cells;
}

export function normalizeRuntimeV2CellIds(input, { maxCells = 500 } = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const ids = [];
  if (Array.isArray(source.cellIds)) {
    ids.push(...source.cellIds);
  }
  if (source.range) {
    ids.push(...expandRuntimeV2CellRange(source.range, { maxCells }));
  }
  if (Array.isArray(source.cells)) {
    ids.push(...source.cells.map((cell) => (cell && typeof cell === 'object' ? cell.cellId : cell)));
  }
  if (source.cellId) {
    ids.push(source.cellId);
  }
  const unique = [];
  const seen = new Set();
  for (const value of ids) {
    const cellId = normalizeCellId(value);
    if (seen.has(cellId)) continue;
    seen.add(cellId);
    unique.push(cellId);
    if (unique.length > maxCells) {
      throw new Error(`Runtime V2 cell request exceeds ${maxCells} cells`);
    }
  }
  return unique;
}

function normalizeSource(value) {
  return String(value == null ? '' : value);
}

function stableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableJson(entry)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashValue(value) {
  return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function buildCellKey({
  tenantId,
  workspaceId,
  workbookId,
  sheetId,
  cellId,
}) {
  const normalizedWorkbookId = normalizeId(workbookId, 'workbookId');
  return [
    normalizeText(tenantId) || 'local',
    normalizeText(workspaceId) || `workbook:${normalizedWorkbookId}`,
    normalizedWorkbookId,
    normalizeId(sheetId, 'sheetId'),
    normalizeCellId(cellId),
  ].join(':');
}

function buildNodeId(owner) {
  return `workbook-cell:${buildCellKey(owner)}`;
}

function buildReadModelId(owner) {
  return `cell:${buildCellKey(owner)}`;
}

function buildProjectionSequenceId(owner) {
  return `projection-sequence:${buildCellKey(owner)}`;
}

function buildRuntimeV2CommandId({ kind, payload }) {
  return `cmd:${hashValue({ kind, payload })}`;
}

async function runRuntimeV2SheetMutation(owner, callback) {
  const normalizedOwner = normalizeRuntimeV2CellOwner(owner);
  const lockKey = `runtime-v2:${normalizedOwner.workbookId}:${normalizedOwner.sheetId}`;
  return runModelTransaction(
    async (client) => {
      if (client && typeof client.query === 'function') {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
      }
      return callback(normalizedOwner);
    },
    { store: 'runtime' },
  );
}

function buildRuntimeV2SchemaError(code, message, details = {}) {
  return {
    code,
    message,
    details,
  };
}

function validateRuntimeV2Command(command) {
  const schemaVersion = Number(command && command.schemaVersion);
  if (schemaVersion !== RUNTIME_V2_COMMAND_SCHEMA_VERSION) {
    return buildRuntimeV2SchemaError(
      'runtime_v2_unsupported_command_schema',
      `Unsupported Runtime V2 command schema version: ${schemaVersion || 'missing'}`,
      {
        expectedSchemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
        actualSchemaVersion: command && command.schemaVersion,
      },
    );
  }
  if (
    !['compute_cells', 'rebuild_workbook_projection'].includes(command.kind) &&
    !runtimeV2CommandHandlers.has(command.kind)
  ) {
    return buildRuntimeV2SchemaError(
      'runtime_v2_unsupported_command_kind',
      `Unsupported Runtime V2 command kind: ${normalizeText(command && command.kind) || 'missing'}`,
      { kind: command && command.kind },
    );
  }
  const registeredHandler = runtimeV2CommandHandlers.get(command.kind);
  if (registeredHandler && typeof registeredHandler.validate === 'function') {
    const error = registeredHandler.validate(command);
    if (error) return error;
  }
  const payload = command && command.payload && typeof command.payload === 'object'
    ? command.payload
    : {};
  if (!normalizeText(payload.workbookId)) {
    return buildRuntimeV2SchemaError(
      'runtime_v2_invalid_command_payload',
      'Runtime V2 command payload requires workbookId.',
      { required: ['workbookId'] },
    );
  }
  if (registeredHandler) return null;
  if (command.kind === 'rebuild_workbook_projection') return null;
  if (!normalizeText(payload.sheetId)) {
    return buildRuntimeV2SchemaError(
      'runtime_v2_invalid_command_payload',
      'Runtime V2 compute command payload requires sheetId.',
      { required: ['sheetId'] },
    );
  }
  if (!Array.isArray(payload.cellIds) || !payload.cellIds.length) {
    return buildRuntimeV2SchemaError(
      'runtime_v2_invalid_command_payload',
      'Runtime V2 compute command payload requires non-empty cellIds.',
      { required: ['cellIds'] },
    );
  }
  try {
    normalizeRuntimeV2CellIds({ cellIds: payload.cellIds });
  } catch (error) {
    return buildRuntimeV2SchemaError(
      'runtime_v2_invalid_command_payload',
      error && error.message ? String(error.message) : 'Invalid Runtime V2 cell ids.',
      { cellIds: payload.cellIds },
    );
  }
  return null;
}

function getRuntimeV2CommandOwner(command) {
  const payload = command && command.payload ? command.payload : {};
  const cellIds = Array.isArray(payload.cellIds) ? payload.cellIds : [];
  return {
    tenantId: normalizeText(payload.tenantId) || 'local',
    workspaceId:
      normalizeText(payload.workspaceId) ||
      `workbook:${normalizeText(payload.workbookId) || 'unknown'}`,
    workbookId: normalizeText(payload.workbookId) || 'unknown',
    sheetId: normalizeText(payload.sheetId) || 'unknown',
    cellId: cellIds[0] ? normalizeCellId(cellIds[0]) : 'A1',
  };
}

function normalizeRuntimeV2DelayMs(value, fallback = 0) {
  return Math.min(
    24 * 60 * 60 * 1000,
    Math.max(0, Math.floor(Number(value) || fallback)),
  );
}

function isFormulaSource(source) {
  return normalizeSource(source).trim().startsWith('=');
}

function normalizeRuntimeV2SourceType(value, source) {
  const normalized = normalizeText(value).toLowerCase().replace(/_/g, '-');
  if (['ai-list', 'list-ai', 'list'].includes(normalized)) {
    return 'ai-list';
  }
  if (['ai-table', 'table-ai', 'table'].includes(normalized)) {
    return 'ai-table';
  }
  if (['ai', 'ai-value', 'ai-value-cell'].includes(normalized)) {
    return 'ai-value';
  }
  if (normalized === 'formula' || isFormulaSource(source)) return 'formula';
  return 'raw';
}

function normalizeRuntimeV2AIMetadata(value) {
  const source = value && typeof value === 'object' ? value : {};
  const providerId = normalizeText(source.providerId);
  const modelId = normalizeText(source.modelId);
  const systemPrompt = normalizeText(source.systemPrompt);
  const outputFormat = normalizeText(source.outputFormat) || 'text';
  return {
    ...(providerId || modelId
      ? {
          providerOverride: {
            providerId,
            modelId,
          },
        }
      : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    outputFormat,
  };
}

function isRuntimeV2AIValueCell(authoringCell) {
  return ['ai-value', 'ai-list', 'ai-table'].includes(
    normalizeText(authoringCell && authoringCell.sourceType),
  );
}

function getRuntimeV2AIResultKind(authoringCell) {
  const sourceType = normalizeText(authoringCell && authoringCell.sourceType);
  if (sourceType === 'ai-list') return 'list';
  if (sourceType === 'ai-table') return 'table';
  return 'value';
}

function parseLiteralValue(source) {
  const text = normalizeSource(source);
  const trimmed = text.trim();
  if (trimmed === '') return '';
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (/^(true|false)$/i.test(trimmed)) return /^true$/i.test(trimmed);
  return text;
}

function parseRuntimeV2ArtifactFormula(source) {
  const match = /^=\s*(image)\s*\(\s*(.*?)\s*\)\s*$/i.exec(
    normalizeSource(source),
  );
  if (!match) return null;
  const argument = normalizeText(match[2]);
  const reference = /^@?\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})$/i.exec(
    argument,
  );
  if (reference) {
    return {
      artifactKind: match[1].toLowerCase(),
      dependencyCellId: `${reference[1]}${reference[2]}`.toUpperCase(),
      content: '',
    };
  }
  const quoted = /^(["'])([\s\S]*)\1$/.exec(argument);
  return {
    artifactKind: match[1].toLowerCase(),
    dependencyCellId: '',
    content: quoted ? quoted[2] : argument,
  };
}

function collectRuntimeV2SourceDependencies(authoringCell, sheetId) {
  const source = normalizeSource(authoringCell && authoringCell.source);
  const isAIValue = isRuntimeV2AIValueCell(authoringCell);
  const expression =
    normalizeText(authoringCell && authoringCell.sourceType) === 'formula'
      ? source.trim().slice(1)
      : source;
  return collectCanonicalFormulaDependencies(expression, {
    currentSheetId: sheetId,
  }).filter((dependency) => {
    if (dependency.kind !== 'cell' || dependency.sheetId !== sheetId) return false;
    if (!isAIValue) return true;
    return dependency.source === 'mention' || dependency.source === 'named-ref';
  });
}

function getRuntimeV2SourceCellRefs(authoringCell, sheetId) {
  return collectRuntimeV2SourceDependencies(authoringCell, sheetId)
    .map((dependency) => dependency.cellId)
    .filter(Boolean)
    .filter((cellId, index, list) => list.indexOf(cellId) === index)
    .sort();
}

async function syncRuntimeV2DependencyEdges(owner, authoringCell) {
  const nodeId = buildNodeId(owner);
  const refs = isFormulaSource(authoringCell.source) || isRuntimeV2AIValueCell(authoringCell)
    ? getRuntimeV2SourceCellRefs(authoringCell, owner.sheetId)
    : [];
  const existing = await RuntimeV2Edges.find({ toNodeId: nodeId }).fetchAsync();
  if (stableJson(existing.map((edge) => edge.ref).sort()) === stableJson(refs)) return;
  await RuntimeV2Edges.removeAsync({ toNodeId: nodeId });
  for (const ref of refs) {
    const fromNodeId = buildNodeId({ ...owner, cellId: ref });
    await RuntimeV2Edges.insertAsync({
      _id: `${nodeId}->${fromNodeId}`,
      owner,
      fromNodeId,
      toNodeId: nodeId,
      ref,
    });
  }
}

function buildRuntimeV2AIMessages(authoringCell, dependencyValues, sheetId) {
  let prompt = normalizeSource(authoringCell && authoringCell.source);
  const dependencies = collectRuntimeV2SourceDependencies(authoringCell, sheetId);
  const valuesByToken = new Map();
  for (const dependency of dependencies) {
    const token = normalizeText(dependency.token);
    if (!token) continue;
    const values = valuesByToken.get(token) || [];
    values.push(dependencyValues.get(dependency.cellId));
    valuesByToken.set(token, values);
  }
  for (const [token, values] of valuesByToken.entries()) {
    const rendered = values
      .map((value) =>
        value == null
          ? ''
          : typeof value === 'object'
            ? stableJson(value)
            : String(value),
      )
      .join(values.length > 1 ? '\n' : '');
    prompt = prompt.split(token).join(rendered);
  }
  const ai = normalizeRuntimeV2AIMetadata(authoringCell && authoringCell.ai);
  const messages = [];
  if (ai.systemPrompt) {
    messages.push({ role: 'system', content: ai.systemPrompt });
  }
  const resultKind = getRuntimeV2AIResultKind(authoringCell);
  if (resultKind === 'list') {
    messages.push({
      role: 'system',
      content:
        'Return only a JSON array. Each array item is one generated list row.',
    });
  } else if (resultKind === 'table') {
    messages.push({
      role: 'system',
      content:
        'Return only a JSON array of row objects or row arrays for the generated table.',
    });
  }
  messages.push({ role: 'user', content: prompt });
  return {
    messages,
    providerOverride: ai.providerOverride || null,
    outputFormat: ai.outputFormat,
    resultKind,
  };
}

function buildDependencyFingerprint(dependencies) {
  return hashValue(
    dependencies.map((dependency) => ({
      nodeId: dependency.nodeId,
      outputVersion: dependency.outputVersion || '',
      outputRef: dependency.outputRef || null,
      state: dependency.state || '',
    })),
  );
}

async function getRuntimeV2AuthoringCell({
  tenantId,
  workspaceId,
  workbookId,
  sheetId,
  cellId,
}) {
  return RuntimeV2AuthoringCells.findByIdAsync(
    buildCellKey({
      tenantId,
      workspaceId,
      workbookId,
      sheetId,
      cellId,
    }),
  );
}

async function collectRuntimeV2ComputeClosure({
  tenantId,
  workspaceId,
  workbookId,
  sheetId,
  cellIds,
  includeDependencies = true,
  maxCells = 500,
}) {
  const requestedCellIds = cellIds.map(normalizeCellId);
  const seen = new Set();
  const queue = [...requestedCellIds];
  const authoringByCellId = new Map();

  while (queue.length) {
    const cellId = normalizeCellId(queue.shift());
    if (seen.has(cellId)) continue;
    seen.add(cellId);
    if (seen.size > maxCells) {
      throw new Error(`Runtime V2 compute closure exceeds ${maxCells} cells`);
    }
    const authoringCell = await getRuntimeV2AuthoringCell({
      tenantId,
      workspaceId,
      workbookId,
      sheetId,
      cellId,
    });
    if (!authoringCell) continue;
    authoringByCellId.set(cellId, authoringCell);
    if (
      !includeDependencies ||
      (!isFormulaSource(authoringCell.source) && !isRuntimeV2AIValueCell(authoringCell))
    ) {
      continue;
    }
    for (const ref of getRuntimeV2SourceCellRefs(authoringCell, sheetId)) {
      if (!seen.has(ref)) queue.push(ref);
    }
  }

  return {
    requestedCellIds,
    discoveredCellIds: [...seen],
    cellIds: [...authoringByCellId.keys()],
    authoringByCellId,
  };
}

export async function planRuntimeV2ComputeCells(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeId(source.sheetId, 'sheetId');
  const tenantId = normalizeText(source.tenantId) || 'local';
  const workspaceId =
    normalizeText(source.workspaceId) || `workbook:${workbookId}`;
  const seedCellIds = normalizeRuntimeV2CellIds(source);
  if (!seedCellIds.length) {
    throw new Error('At least one cell id or range is required');
  }
  const closure = await collectRuntimeV2ComputeClosure({
    tenantId,
    workspaceId,
    workbookId,
    sheetId,
    cellIds: seedCellIds,
    includeDependencies: source.includeDependencies !== false,
  });
  const closureSet = new Set(closure.cellIds);
  const dependencyByCellId = new Map();
  for (const cellId of closure.cellIds) {
    const authoringCell = closure.authoringByCellId.get(cellId);
    const refs =
      authoringCell &&
      (isFormulaSource(authoringCell.source) || isRuntimeV2AIValueCell(authoringCell))
        ? getRuntimeV2SourceCellRefs(authoringCell, sheetId)
        : [];
    dependencyByCellId.set(
      cellId,
      refs.filter((ref) => closureSet.has(ref)),
    );
  }

  const visiting = new Set();
  const visited = new Set();
  const order = [];
  const stack = [];

  function visit(cellId) {
    if (visited.has(cellId)) return;
    if (visiting.has(cellId)) {
      const startIndex = stack.indexOf(cellId);
      const cycle = [...stack.slice(Math.max(0, startIndex)), cellId];
      throw new Error(`Runtime V2 compute dependency cycle: ${cycle.join(' -> ')}`);
    }
    visiting.add(cellId);
    stack.push(cellId);
    for (const dependency of dependencyByCellId.get(cellId) || []) {
      visit(dependency);
    }
    stack.pop();
    visiting.delete(cellId);
    visited.add(cellId);
    order.push(cellId);
  }

  for (const cellId of closure.cellIds) {
    visit(cellId);
  }

  return {
    tenantId,
    workspaceId,
    workbookId,
    sheetId,
    requestedCellIds: closure.requestedCellIds,
    cellIds: closure.cellIds,
    executionOrder: order,
    dependencies: Object.fromEntries(
      [...dependencyByCellId.entries()].map(([cellId, dependencies]) => [
        cellId,
        dependencies,
      ]),
    ),
  };
}

function evaluateArithmeticExpression(expression, dependencyValues) {
  const directReference = /^@?\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})$/i.exec(
    String(expression || '').trim(),
  );
  if (directReference) {
    const cellId = `${directReference[1]}${directReference[2]}`.toUpperCase();
    if (!dependencyValues.has(cellId)) {
      throw new Error(`Dependency ${cellId} does not have a completed value`);
    }
    return dependencyValues.get(cellId);
  }
  const replaced = String(expression || '').replace(
    /\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})\b/gi,
    (token) => {
      const cellId = String(token || '').replace(/\$/g, '').toUpperCase();
      const value = dependencyValues.get(cellId);
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`Dependency ${cellId} is not a numeric completed value`);
      }
      return String(value);
    },
  );
  if (!/^[0-9+\-*/().\s]+$/.test(replaced)) {
    throw new Error('Only numeric arithmetic formulas are supported in Runtime V2 bootstrap');
  }
  // The expression is limited to numeric literals, arithmetic operators, dots,
  // spaces, and parentheses by the guard above.
  const value = Function(`"use strict"; return (${replaced});`)();
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Formula did not produce a finite number');
  }
  return value;
}

async function insertRuntimeEvent({ owner, type, payload }) {
  const now = new Date();
  const eventId = `evt:${hashValue({
    owner,
    type,
    payload,
    at: now.toISOString(),
    random: crypto.randomUUID(),
  })}`;
  await RuntimeV2Events.insertAsync({
    _id: eventId,
    schemaVersion: RUNTIME_V2_EVENT_SCHEMA_VERSION,
    owner,
    type,
    payload,
    createdAt: now,
  });
  return eventId;
}

export async function recordRuntimeV2Event(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = source.owner && typeof source.owner === 'object'
    ? source.owner
    : {};
  return insertRuntimeEvent({
    owner: {
      tenantId: normalizeText(owner.tenantId) || 'local',
      workspaceId:
        normalizeText(owner.workspaceId) ||
        `workbook:${normalizeText(owner.workbookId) || '*'}`,
      workbookId: normalizeText(owner.workbookId) || '*',
      sheetId: normalizeText(owner.sheetId) || '*',
      cellId: normalizeCellId(owner.cellId || 'A1'),
    },
    type: normalizeId(source.type, 'type'),
    payload:
      source.payload && typeof source.payload === 'object'
        ? structuredClone(source.payload)
        : {},
  });
}

function buildRuntimeV2EventCursor(event) {
  const createdAt =
    event && event.createdAt instanceof Date
      ? event.createdAt.toISOString()
      : new Date(event && event.createdAt ? event.createdAt : 0).toISOString();
  return `${createdAt}|${normalizeText(event && event._id)}`;
}

function parseRuntimeV2EventCursor(value) {
  const text = normalizeText(value);
  if (!text) return null;
  const [createdAtRaw, eventId = ''] = text.split('|');
  const createdAt = new Date(createdAtRaw);
  if (Number.isNaN(createdAt.getTime())) return null;
  return {
    createdAt,
    eventId: normalizeText(eventId),
    raw: text,
  };
}

function compareRuntimeV2EventCursor(event, cursor) {
  if (!cursor) return 1;
  const eventCreatedAt =
    event && event.createdAt instanceof Date
      ? event.createdAt
      : new Date(event && event.createdAt ? event.createdAt : 0);
  const timeDelta = eventCreatedAt.getTime() - cursor.createdAt.getTime();
  if (timeDelta !== 0) return timeDelta;
  return normalizeText(event && event._id).localeCompare(cursor.eventId);
}

function mapRuntimeV2RealtimeEventType(event) {
  const type = normalizeText(event && event.type);
  if (type.startsWith('runtime_v2.command_')) {
    return 'operation.timeline.updated';
  }
  return 'workbook.patch';
}

function buildRuntimeV2RealtimeOwnerId(owner) {
  return [
    'tenant',
    normalizeText(owner && owner.tenantId) || 'local',
    'workspace',
    normalizeText(owner && owner.workspaceId) ||
      `workbook:${normalizeId(owner && owner.workbookId, 'workbookId')}`,
    'workbook',
    normalizeId(owner && owner.workbookId, 'workbookId'),
    'sheet',
    normalizeId(owner && owner.sheetId, 'sheetId'),
    'cell',
    normalizeCellId(owner && owner.cellId),
  ].join(':');
}

function buildRuntimeV2RealtimeEnvelope(event, projection = null) {
  const owner = normalizeRuntimeV2CellOwner(event && event.owner);
  const eventProjectionVersion =
    event && event.payload && event.payload.projectionVersion !== undefined
      ? event.payload.projectionVersion
      : null;
  return {
    eventId: event._id,
    cursor: buildRuntimeV2EventCursor(event),
    schemaVersion: RUNTIME_V2_EVENT_SCHEMA_VERSION,
    runtime: 'v2',
    ownerKind: 'workbook-cell',
    ownerId: buildRuntimeV2RealtimeOwnerId(owner),
    owner,
    projectionVersion: eventProjectionVersion !== null
      ? eventProjectionVersion
      : projection && projection.projectionVersion
      ? projection.projectionVersion
      : '',
    projectionSequence:
      event && event.payload && Number.isFinite(event.payload.projectionSequence)
        ? event.payload.projectionSequence
        : projection && Number.isFinite(projection.projectionSequence)
          ? projection.projectionSequence
          : 0,
    type: mapRuntimeV2RealtimeEventType(event),
    runtimeEventType: event.type,
    createdAt: event.createdAt,
    payload: event.payload || {},
  };
}

async function allocateRuntimeV2ProjectionSequence({ owner, projectionFingerprint }) {
  const sequenceId = buildProjectionSequenceId(owner);
  const now = new Date();
  const result = await RuntimeV2ProjectionSequences.rawCollection().findOneAndUpdate(
    { _id: sequenceId },
    {
      $inc: { projectionSequence: 1 },
      $set: {
        owner,
        projectionFingerprint,
        updatedAt: now,
      },
      $setOnInsert: {
        _id: sequenceId,
        ownerType: 'workbook-cell',
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: 'after' },
  );
  const row = result && result.value ? result.value : {};
  return Math.max(1, Number(row.projectionSequence) || 1);
}

async function upsertRuntimeReadModel({ owner, node, operation = null }) {
  const readModelId = buildReadModelId(owner);
  const projectionFingerprint = hashValue({
    nodeId: node._id,
    state: node.state,
    outputVersion: node.outputVersion || '',
    outputRef: node.outputRef || null,
    errorRef: node.errorRef || null,
  });
  const projectionSequence = await allocateRuntimeV2ProjectionSequence({
    owner,
    projectionFingerprint,
  });
  const projection = {
    _id: readModelId,
    ownerType: 'workbook-cell',
    owner,
    nodeId: node._id,
    state: node.state,
    outputRef: node.outputRef || null,
    outputVersion: node.outputVersion || '',
    errorRef: node.errorRef || null,
    sourceVersion: node.sourceVersion || '',
    dependencyFingerprint: node.dependencyFingerprint || '',
    generatedBy: node.generatedBy || '',
    spillGroupId: node.spillGroupId || '',
    sourceOutputVersion: node.sourceOutputVersion || '',
    spillRowIndex:
      Number.isFinite(node.spillRowIndex) ? node.spillRowIndex : null,
    spillColumnIndex:
      Number.isFinite(node.spillColumnIndex) ? node.spillColumnIndex : null,
    operationId: operation && operation._id ? operation._id : node.operationId || '',
    projectionSequenceId: buildProjectionSequenceId(owner),
    projectionFingerprint,
    projectionVersion: projectionSequence,
    projectionSequence,
  };
  await RuntimeV2ReadModels.upsertAsync(
    { _id: readModelId },
    { $set: projection },
  );
  return RuntimeV2ReadModels.findByIdAsync(readModelId);
}

async function markRuntimeV2DownstreamWaiting({
  sourceNodeId,
  reason = 'source_changed',
  maxNodes = 500,
}) {
  const stale = [];
  const seen = new Set([sourceNodeId]);
  const queue = [sourceNodeId];

  while (queue.length) {
    const currentNodeId = queue.shift();
    const outgoingEdges = await RuntimeV2Edges.find({ fromNodeId: currentNodeId }).fetchAsync();
    for (const edge of outgoingEdges) {
      const downstreamNodeId = normalizeText(edge && edge.toNodeId);
      if (!downstreamNodeId || seen.has(downstreamNodeId)) continue;
      seen.add(downstreamNodeId);
      if (seen.size > maxNodes) {
        throw new Error(`Runtime V2 stale propagation exceeds ${maxNodes} nodes`);
      }
      queue.push(downstreamNodeId);

      const node = await RuntimeV2Nodes.findByIdAsync(downstreamNodeId);
      if (!node || node.state === RUNTIME_V2_NODE_STATES.WAITING) continue;
      const owner = node.owner || {};
      const errorRef = {
        code: 'runtime_v2_stale_dependency',
        message: 'Waiting for an updated dependency to be recomputed.',
        dependencyNodeId: currentNodeId,
        reason,
      };
      await RuntimeV2Nodes.upsertAsync(
        { _id: downstreamNodeId },
        {
          $set: {
            ...node,
            state: RUNTIME_V2_NODE_STATES.WAITING,
            outputRef: null,
            errorRef,
            staleDependencyNodeId: currentNodeId,
            staleReason: reason,
            staleAt: new Date(),
          },
        },
      );
      const updatedNode = await RuntimeV2Nodes.findByIdAsync(downstreamNodeId);
      const projection = await upsertRuntimeReadModel({ owner, node: updatedNode });
      await insertRuntimeEvent({
        owner,
        type: 'runtime_v2.node_waiting_dependency',
        payload: {
          nodeId: downstreamNodeId,
          dependencyNodeId: currentNodeId,
          reason,
          projectionVersion: projection.projectionVersion,
          projectionSequence: projection.projectionSequence,
        },
      });
      stale.push({ owner, node: updatedNode, projection });
    }
  }

  return stale;
}

export function normalizeRuntimeV2CellOwner(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  return {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId: normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
    sheetId: normalizeId(source.sheetId, 'sheetId'),
    cellId: normalizeCellId(source.cellId),
  };
}

async function writeRuntimeV2CellSourceMutation(input) {
  const owner = normalizeRuntimeV2CellOwner(input);
  const source = normalizeSource(input.source);
  const sourceType = normalizeRuntimeV2SourceType(input.sourceType, source);
  const ai =
    sourceType.startsWith('ai-')
      ? normalizeRuntimeV2AIMetadata(input.ai || input.metadata)
      : null;
  const sourceVersion = hashValue({
    source,
    sourceType,
    ai,
  });
  const authoringId = buildCellKey(owner);
  const nodeId = buildNodeId(owner);
  const now = new Date();
  const previousAuthoringCell =
    await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
  const previousNode = await RuntimeV2Nodes.findByIdAsync(nodeId);

  // Edges describe authored dependencies, including cells that have not run yet.
  await syncRuntimeV2DependencyEdges(owner, { source, sourceType, ai });

  if (
    previousAuthoringCell &&
    previousAuthoringCell.sourceVersion === sourceVersion &&
    previousNode &&
    previousNode.sourceVersion === sourceVersion
  ) {
    const existingProjection =
      await RuntimeV2ReadModels.findByIdAsync(buildReadModelId(owner));
    return {
      owner,
      authoringCell: previousAuthoringCell,
      node: previousNode,
      projection:
        existingProjection ||
        (await upsertRuntimeReadModel({ owner, node: previousNode })),
      stale: [],
      invalidatedSpillGroups: [],
      reused: true,
    };
  }

  const authoringCell = {
    _id: authoringId,
    owner,
    source,
    sourceType,
    ...(ai ? { ai } : {}),
    sourceVersion,
  };
  await RuntimeV2AuthoringCells.upsertAsync(
    { _id: authoringId },
    { $set: authoringCell },
  );

  const versionChangedForStalePropagation =
    !previousNode || previousNode.sourceVersion !== sourceVersion;
  const nextNode = {
    _id: nodeId,
    ownerType: 'workbook-cell',
    owner,
    sourceRef: {
      kind: 'runtime_v2_authoring_cell',
      id: authoringId,
    },
    sourceVersion,
    dependencyFingerprint: '',
    outputVersion:
      previousNode && previousNode.sourceVersion === sourceVersion
        ? previousNode.outputVersion || ''
        : '',
    state:
      previousNode && previousNode.sourceVersion === sourceVersion
        ? previousNode.state || RUNTIME_V2_NODE_STATES.ACCEPTED
        : RUNTIME_V2_NODE_STATES.ACCEPTED,
    outputRef:
      previousNode && previousNode.sourceVersion === sourceVersion
        ? previousNode.outputRef || null
        : null,
    errorRef: null,
    updatedAt: now,
  };
  await RuntimeV2Nodes.upsertAsync({ _id: nodeId }, { $set: nextNode });
  const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
  const projection = await upsertRuntimeReadModel({ owner, node });
  await insertRuntimeEvent({
    owner,
    type: 'runtime_v2.source_written',
    payload: {
      nodeId,
      sourceVersion,
      projectionVersion: projection.projectionVersion,
      projectionSequence: projection.projectionSequence,
    },
  });
  const stale = versionChangedForStalePropagation
    ? await markRuntimeV2DownstreamWaiting({
        sourceNodeId: nodeId,
        reason: 'source_changed',
      })
    : [];
  const invalidatedSpillGroups = versionChangedForStalePropagation
    ? await invalidateRuntimeV2SpillGroupsForSource({
        owner,
        sourceNodeId: nodeId,
        reason: 'source_changed',
      })
    : [];
  return {
    owner,
    authoringCell,
    node,
    projection,
    stale,
    invalidatedSpillGroups,
  };
}

export async function writeRuntimeV2CellSource(input) {
  const owner = normalizeRuntimeV2CellOwner(input);
  return runRuntimeV2SheetMutation(owner, () =>
    writeRuntimeV2CellSourceMutation({
      ...(input && typeof input === 'object' ? input : {}),
      ...owner,
    }),
  );
}

export async function writeRuntimeV2CellSources(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeId(source.sheetId, 'sheetId');
  const cells = Array.isArray(source.cells) ? source.cells : [];
  if (!cells.length) {
    throw new Error('cells array is required');
  }
  const results = [];
  for (const cell of cells) {
    const item = cell && typeof cell === 'object' ? cell : {};
    results.push(
      await writeRuntimeV2CellSource({
        workbookId,
        sheetId,
        cellId: item.cellId,
        source: Object.prototype.hasOwnProperty.call(item, 'source')
          ? item.source
          : '',
        sourceType: item.sourceType,
        ai: item.ai || item.metadata,
        actorId: source.actorId,
        tenantId: source.tenantId,
        workspaceId: source.workspaceId,
      }),
    );
  }
  return {
    workbookId,
    sheetId,
    cells: results,
  };
}

async function computeRuntimeV2CellMutation(input) {
  const owner = normalizeRuntimeV2CellOwner(input);
  const authoringId = buildCellKey(owner);
  const nodeId = buildNodeId(owner);
  const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
  if (!authoringCell) {
    throw new Error('Runtime V2 authoring cell not found');
  }
  await syncRuntimeV2DependencyEdges(owner, authoringCell);

  const aiResultKind = getRuntimeV2AIResultKind(authoringCell);
  const artifactFormula = parseRuntimeV2ArtifactFormula(authoringCell.source);
  const operationKind = artifactFormula
    ? `artifact_${artifactFormula.artifactKind}`
    : isRuntimeV2AIValueCell(authoringCell)
      ? aiResultKind === 'value'
        ? 'ai_value'
        : `ai_${aiResultKind}`
      : 'compute_cell';
  let dependencyFingerprint = '';
  let operationId = `op:${hashValue({
    nodeId,
    sourceVersion: authoringCell.sourceVersion,
    kind: operationKind,
    dependencyFingerprint,
  })}`;
  const now = new Date();
  let operationBase = {
    _id: operationId,
    ownerType: 'workbook-cell',
    owner,
    nodeId,
    kind: operationKind,
    state: RUNTIME_V2_NODE_STATES.RUNNING,
    inputFingerprint: hashValue({
      sourceVersion: authoringCell.sourceVersion,
      source: authoringCell.source,
      sourceType: authoringCell.sourceType,
      ai: authoringCell.ai || null,
    }),
    idempotencyKey: operationId,
    createdBy: normalizeText(input.actorId) || 'system',
    startedAt: now,
  };
  try {
    const source = normalizeSource(authoringCell.source);
    let outputValue;
    let dependencies = [];
    const dependencyValues = new Map();
    if (isFormulaSource(source) || isRuntimeV2AIValueCell(authoringCell)) {
      const refs = getRuntimeV2SourceCellRefs(authoringCell, owner.sheetId);
      for (const ref of refs) {
        const dependencyOwner = { ...owner, cellId: ref };
        const dependencyNode = await RuntimeV2Nodes.findByIdAsync(
          buildNodeId(dependencyOwner),
        );
        if (!dependencyNode || dependencyNode.state !== RUNTIME_V2_NODE_STATES.COMPLETED) {
          const error = new Error(`Dependency ${ref} is not completed`);
          if (dependencyNode && dependencyNode.state !== RUNTIME_V2_NODE_STATES.FAILED) {
            error.code = 'runtime_v2_waiting_dependency';
          }
          throw error;
        }
        const value = dependencyNode.outputRef && dependencyNode.outputRef.value;
        dependencyValues.set(ref, value);
        dependencies.push({
          edgeId: `${nodeId}->${dependencyNode._id}`,
          fromNodeId: dependencyNode._id,
          toNodeId: nodeId,
          ref,
          nodeId: dependencyNode._id,
          outputVersion: dependencyNode.outputVersion,
          outputRef: dependencyNode.outputRef,
          state: dependencyNode.state,
        });
      }
    }
    dependencyFingerprint = buildDependencyFingerprint(dependencies);
    operationId = `op:${hashValue({
      nodeId,
      sourceVersion: authoringCell.sourceVersion,
      kind: operationKind,
      dependencyFingerprint,
    })}`;
    operationBase = {
      ...operationBase,
      _id: operationId,
      inputFingerprint: hashValue({
        sourceVersion: authoringCell.sourceVersion,
        source: authoringCell.source,
        sourceType: authoringCell.sourceType,
        ai: authoringCell.ai || null,
        dependencyFingerprint,
      }),
      idempotencyKey: operationId,
    };
    if (isFormulaSource(source) && !artifactFormula) {
      const expression = source.trim().slice(1);
      outputValue = evaluateArithmeticExpression(expression, dependencyValues);
    } else if (!isRuntimeV2AIValueCell(authoringCell)) {
      outputValue = parseLiteralValue(source);
    }

    const currentAuthoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
    if (
      !currentAuthoringCell ||
      currentAuthoringCell.sourceVersion !== authoringCell.sourceVersion
    ) {
      throw new Error('Runtime V2 compute was superseded by a newer source version');
    }
    const currentDependencies = [];
    for (const dependency of dependencies) {
      currentDependencies.push(
        await RuntimeV2Nodes.findByIdAsync(dependency.nodeId),
      );
    }
    for (let index = 0; index < dependencies.length; index += 1) {
      const expected = dependencies[index];
      const current = currentDependencies[index];
      if (
        !current ||
        current.state !== RUNTIME_V2_NODE_STATES.COMPLETED ||
        current.outputVersion !== expected.outputVersion
      ) {
        throw new Error(
          `Runtime V2 dependency ${expected.ref} changed before result application`,
        );
      }
    }

    const currentNode = await RuntimeV2Nodes.findByIdAsync(nodeId);
    if (
      currentNode &&
      currentNode.sourceVersion === authoringCell.sourceVersion &&
      currentNode.dependencyFingerprint === dependencyFingerprint &&
      currentNode.state === RUNTIME_V2_NODE_STATES.COMPLETED &&
      currentNode.outputRef
    ) {
      const currentOperation = currentNode.operationId
        ? await RuntimeV2Operations.findByIdAsync(currentNode.operationId)
        : null;
      const projection = await readRuntimeV2CellProjection(owner);
      return {
        owner,
        node: currentNode,
        operation: currentOperation,
        projection,
        reused: true,
      };
    }
    // An unchanged compute must not reset a dispatched or paused AI operation.
    // Its durable job owns receipt application and any safe pre-dispatch retries.
    const existingAIOperation = isRuntimeV2AIValueCell(authoringCell)
      ? await RuntimeV2Operations.findByIdAsync(operationId)
      : null;
    if (currentNode?.operationId === operationId && existingAIOperation?.providerInvocation) {
      return {
        owner, node: currentNode, operation: existingAIOperation,
        projection: await readRuntimeV2CellProjection(owner), reused: true,
      };
    }
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      { $set: operationBase },
    );
    if (artifactFormula) {
      const content = artifactFormula.dependencyCellId
        ? dependencyValues.get(artifactFormula.dependencyCellId)
        : artifactFormula.content;
      const queuedAt = new Date();
      await RuntimeV2Nodes.upsertAsync(
        { _id: nodeId },
        {
          $set: {
            _id: nodeId,
            ownerType: 'workbook-cell',
            owner,
            sourceRef: {
              kind: 'runtime_v2_authoring_cell',
              id: authoringId,
            },
            sourceVersion: authoringCell.sourceVersion,
            dependencyFingerprint,
            outputVersion: '',
            state: RUNTIME_V2_NODE_STATES.RUNNING,
            outputRef: null,
            operationId,
            errorRef: null,
            queuedAt,
          },
        },
      );
      await RuntimeV2Operations.upsertAsync(
        { _id: operationId },
        {
          $set: {
            ...operationBase,
            state: RUNTIME_V2_NODE_STATES.RUNNING,
            dependencyFingerprint,
            queuedAt,
          },
        },
      );
      const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
      const operation = await RuntimeV2Operations.findByIdAsync(operationId);
      const projection = await upsertRuntimeReadModel({
        owner,
        node,
        operation,
      });
      await insertRuntimeEvent({
        owner,
        type: 'runtime_v2.artifact_queued',
        payload: {
          nodeId,
          operationId,
          artifactKind: artifactFormula.artifactKind,
          sourceVersion: authoringCell.sourceVersion,
          dependencyFingerprint,
          projectionVersion: projection.projectionVersion,
          projectionSequence: projection.projectionSequence,
        },
      });
      return {
        owner,
        node,
        operation,
        projection,
        artifactRequest: {
          operationId,
          owner,
          sourceVersion: authoringCell.sourceVersion,
          dependencyFingerprint,
          artifactKind: artifactFormula.artifactKind,
          content: String(content == null ? '' : content),
          actorId: normalizeText(input.actorId) || 'system',
        },
      };
    }
    if (isRuntimeV2AIValueCell(authoringCell)) {
      if (getRuntimeV2AIResultKind(authoringCell) !== 'value') {
        await invalidateRuntimeV2SpillGroupsForSource({
          owner,
          sourceNodeId: nodeId,
          reason: 'source_recompute_started',
        });
      }
      const prepared = buildRuntimeV2AIMessages(
        authoringCell,
        dependencyValues,
        owner.sheetId,
      );
      const queuedAt = new Date();
      await RuntimeV2Nodes.upsertAsync(
        { _id: nodeId },
        {
          $set: {
            _id: nodeId,
            ownerType: 'workbook-cell',
            owner,
            sourceRef: {
              kind: 'runtime_v2_authoring_cell',
              id: authoringId,
            },
            sourceVersion: authoringCell.sourceVersion,
            dependencyFingerprint,
            outputVersion: '',
            state: RUNTIME_V2_NODE_STATES.RUNNING,
            outputRef: null,
            operationId,
            errorRef: null,
            queuedAt,
          },
        },
      );
      await RuntimeV2Operations.upsertAsync(
        { _id: operationId },
        {
          $set: {
            ...operationBase,
            state: RUNTIME_V2_NODE_STATES.RUNNING,
            dependencyFingerprint,
            queuedAt,
          },
        },
      );
      const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
      const operation = await RuntimeV2Operations.findByIdAsync(operationId);
      const projection = await upsertRuntimeReadModel({ owner, node, operation });
      await insertRuntimeEvent({
        owner,
        type: 'runtime_v2.ai_queued',
        payload: {
          nodeId,
          operationId,
          sourceVersion: authoringCell.sourceVersion,
          dependencyFingerprint,
          projectionVersion: projection.projectionVersion,
          projectionSequence: projection.projectionSequence,
        },
      });
      return {
        owner,
        node,
        operation,
        projection,
        aiJobRequest: {
          operationId,
          owner,
          sourceVersion: authoringCell.sourceVersion,
          dependencyFingerprint,
          messages: prepared.messages,
          settingsUserId: normalizeText(input.actorId),
          providerOverride: prepared.providerOverride || undefined,
          resultKind: prepared.resultKind,
          tenantId: owner.tenantId,
          workspaceId: owner.workspaceId,
        },
      };
    }
    const outputRef = {
      kind: 'inline',
      value: outputValue,
      valueType: typeof outputValue,
    };
    const outputVersion = hashValue({
      nodeId,
      sourceVersion: authoringCell.sourceVersion,
      dependencyFingerprint,
      outputRef,
    });
    const completedAt = new Date();
    const nodePatch = {
      ownerType: 'workbook-cell',
      owner,
      sourceRef: {
        kind: 'runtime_v2_authoring_cell',
        id: authoringId,
      },
      sourceVersion: authoringCell.sourceVersion,
      dependencyFingerprint,
      outputVersion,
      state: RUNTIME_V2_NODE_STATES.COMPLETED,
      outputRef,
      operationId,
      errorRef: null,
      completedAt,
    };
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      { $set: { _id: nodeId, ...nodePatch } },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operationBase,
          state: RUNTIME_V2_NODE_STATES.COMPLETED,
          resultRef: outputRef,
          completedAt,
        },
      },
    );
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({ owner, node, operation });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.node_completed',
      payload: {
        nodeId,
        operationId,
        outputVersion,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    return { owner, node, operation, projection };
  } catch (error) {
    const failedAt = new Date();
    const state = error && error.code === 'runtime_v2_waiting_dependency'
      ? RUNTIME_V2_NODE_STATES.WAITING
      : RUNTIME_V2_NODE_STATES.FAILED;
    const errorRef = {
      code:
        normalizeText(error && error.code) || 'runtime_v2_compute_failed',
      message: error && error.message ? String(error.message) : 'Runtime V2 compute failed',
    };
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      {
        $set: {
          _id: nodeId,
          ownerType: 'workbook-cell',
          owner,
          sourceRef: {
            kind: 'runtime_v2_authoring_cell',
            id: authoringId,
          },
          sourceVersion: authoringCell.sourceVersion,
          state,
          outputRef: null,
          outputVersion: '',
          operationId,
          errorRef,
          failedAt,
        },
      },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operationBase,
          state,
          errorRef,
          failedAt,
        },
      },
    );
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({ owner, node, operation });
    await insertRuntimeEvent({
      owner,
      type: state === RUNTIME_V2_NODE_STATES.WAITING
        ? 'runtime_v2.node_waiting_dependency'
        : 'runtime_v2.node_failed',
      payload: {
        nodeId,
        operationId,
        errorRef,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    return { owner, node, operation, projection };
  }
}

async function readRuntimeV2DependencySnapshot(nodeId) {
  const edges = await RuntimeV2Edges.find({ toNodeId: nodeId }).fetchAsync();
  const dependencies = [];
  for (const edge of edges) {
    const node = await RuntimeV2Nodes.findByIdAsync(edge.fromNodeId);
    dependencies.push(
      node
        ? {
            nodeId: node._id,
            outputVersion: node.outputVersion || '',
            outputRef: node.outputRef || null,
            state: node.state || '',
          }
        : {
            nodeId: edge.fromNodeId,
            outputVersion: '',
            outputRef: null,
            state: 'missing',
          },
    );
  }
  return dependencies.sort((left, right) =>
    String(left.nodeId || '').localeCompare(String(right.nodeId || '')),
  );
}

async function markRuntimeV2AIOperationSuperseded(operationId, reason) {
  const operation = await RuntimeV2Operations.findByIdAsync(operationId);
  if (!operation || operation.state === RUNTIME_V2_NODE_STATES.COMPLETED) return;
  await RuntimeV2Operations.upsertAsync(
    { _id: operationId },
    {
      $set: {
        ...operation,
        state: 'canceled',
        canceledReason: normalizeText(reason) || 'superseded',
        canceledAt: new Date(),
      },
    },
  );
}

async function invalidateRuntimeV2SpillGroupsForSource({
  owner,
  sourceNodeId,
  reason,
}) {
  const groups = await RuntimeV2SpillGroups.find({
    sourceNodeId,
    status: 'active',
  }).fetchAsync();
  const invalidated = [];
  for (const group of groups) {
    const generatedCellIds = Array.isArray(group.generatedCellIds)
      ? group.generatedCellIds
      : [];
    for (const cellId of generatedCellIds) {
      const generatedOwner = { ...owner, cellId };
      const generatedNodeId = buildNodeId(generatedOwner);
      const generatedNode = await RuntimeV2Nodes.findByIdAsync(generatedNodeId);
      if (
        !generatedNode ||
        generatedNode.generatedBy !== sourceNodeId ||
        generatedNode.sourceOutputVersion !== group.sourceOutputVersion
      ) {
        continue;
      }
      if (
        generatedNode.state === RUNTIME_V2_NODE_STATES.WAITING &&
        !generatedNode.outputRef
      ) {
        continue;
      }
      const errorRef = {
        code: 'runtime_v2_spill_source_not_current',
        reason: normalizeText(reason) || 'source_not_current',
        message: 'Generated spill output is waiting for its source output version.',
      };
      await RuntimeV2Nodes.upsertAsync(
        { _id: generatedNodeId },
        {
          $set: {
            ...generatedNode,
            state: RUNTIME_V2_NODE_STATES.WAITING,
            outputRef: null,
            outputVersion: '',
            errorRef,
            invalidatedAt: new Date(),
          },
        },
      );
      const updatedNode = await RuntimeV2Nodes.findByIdAsync(generatedNodeId);
      const projection = await upsertRuntimeReadModel({
        owner: generatedOwner,
        node: updatedNode,
      });
      await insertRuntimeEvent({
        owner: generatedOwner,
        type: 'runtime_v2.spill_cell_waiting',
        payload: {
          nodeId: generatedNodeId,
          sourceNodeId,
          spillGroupId: group._id,
          reason: normalizeText(reason) || 'source_not_current',
          projectionVersion: projection.projectionVersion,
          projectionSequence: projection.projectionSequence,
        },
      });
    }
    await RuntimeV2SpillGroups.upsertAsync(
      { _id: group._id },
      {
        $set: {
          ...group,
          status: 'invalidated',
          invalidatedReason: normalizeText(reason) || 'source_not_current',
          invalidatedAt: new Date(),
        },
      },
    );
    invalidated.push(group._id);
  }
  return invalidated;
}

async function materializeRuntimeV2Spill({
  owner,
  sourceNodeId,
  sourceOutputVersion,
  operationId,
  kind,
  matrix,
}) {
  const targets = buildRuntimeV2SpillTargets(owner.cellId, matrix);
  for (const target of targets) {
    const targetAuthoring = await getRuntimeV2AuthoringCell({
      ...owner,
      cellId: target.cellId,
    });
    if (targetAuthoring && normalizeSource(targetAuthoring.source).trim()) {
      const error = new Error(
        `Runtime V2 spill target ${target.cellId} contains authored source`,
      );
      error.retryable = false;
      error.code = 'runtime_v2_spill_conflict';
      throw error;
    }
  }
  await invalidateRuntimeV2SpillGroupsForSource({
    owner,
    sourceNodeId,
    reason: 'replaced_by_new_source_output',
  });
  const spillGroupId = `spill:${hashValue({
    sourceNodeId,
    sourceOutputVersion,
    kind,
  })}`;
  const now = new Date();
  await RuntimeV2SpillGroups.upsertAsync(
    { _id: spillGroupId },
    {
      $set: {
        _id: spillGroupId,
        owner,
        sourceNodeId,
        sourceOutputVersion,
        operationId,
        kind,
        status: 'active',
        rowCount: matrix.length,
        columnCount: matrix.reduce(
          (maximum, row) => Math.max(maximum, row.length),
          0,
        ),
        generatedCellIds: targets.map((target) => target.cellId),
        createdAt: now,
      },
    },
  );
  for (const target of targets) {
    const generatedOwner = { ...owner, cellId: target.cellId };
    const generatedNodeId = buildNodeId(generatedOwner);
    const outputRef = {
      kind: 'inline',
      value: target.value,
      valueType: typeof target.value,
    };
    const outputVersion = hashValue({
      generatedNodeId,
      sourceOutputVersion,
      rowIndex: target.rowIndex,
      columnIndex: target.columnIndex,
      outputRef,
    });
    await RuntimeV2Nodes.upsertAsync(
      { _id: generatedNodeId },
      {
        $set: {
          _id: generatedNodeId,
          ownerType: 'workbook-cell',
          owner: generatedOwner,
          sourceRef: {
            kind: 'runtime_v2_spill_group',
            id: spillGroupId,
          },
          sourceVersion: sourceOutputVersion,
          sourceOutputVersion,
          dependencyFingerprint: sourceOutputVersion,
          outputVersion,
          state: RUNTIME_V2_NODE_STATES.COMPLETED,
          outputRef,
          operationId,
          generatedBy: sourceNodeId,
          spillGroupId,
          spillRowIndex: target.rowIndex,
          spillColumnIndex: target.columnIndex,
          errorRef: null,
          completedAt: now,
        },
      },
    );
    await RuntimeV2Edges.upsertAsync(
      { _id: `${sourceNodeId}->${generatedNodeId}` },
      {
        $set: {
          _id: `${sourceNodeId}->${generatedNodeId}`,
          owner: generatedOwner,
          fromNodeId: sourceNodeId,
          toNodeId: generatedNodeId,
          ref: `spill:${target.rowIndex}:${target.columnIndex}`,
          sourceOutputVersion,
        },
      },
    );
    const generatedNode = await RuntimeV2Nodes.findByIdAsync(generatedNodeId);
    const projection = await upsertRuntimeReadModel({
      owner: generatedOwner,
      node: generatedNode,
    });
    await insertRuntimeEvent({
      owner: generatedOwner,
      type: 'runtime_v2.spill_cell_completed',
      payload: {
        nodeId: generatedNodeId,
        sourceNodeId,
        sourceOutputVersion,
        spillGroupId,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
  }
  return {
    spillGroupId,
    rowCount: matrix.length,
    columnCount: matrix.reduce(
      (maximum, row) => Math.max(maximum, row.length),
      0,
    ),
    generatedCellIds: targets.map((target) => target.cellId),
  };
}

export async function applyRuntimeV2AIResult(payload, result) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const owner = normalizeRuntimeV2CellOwner(source.owner);
  const operationId = normalizeId(source.operationId, 'operationId');
  const content = normalizeText(result && result.content);
  const resultMeta =
    result && result.resultMeta && typeof result.resultMeta === 'object'
      ? result.resultMeta
      : {};
  if (resultMeta.skipped === true || !content) {
    return {
      applied: false,
      reason: resultMeta.skipped === true ? 'control_outcome' : 'empty_result',
    };
  }
  return runRuntimeV2SheetMutation(owner, async () => {
    const authoringId = buildCellKey(owner);
    const nodeId = buildNodeId(owner);
    const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    const sourceIsCurrent =
      authoringCell &&
      authoringCell.sourceVersion === normalizeText(source.sourceVersion);
    const operationIsCurrent =
      node &&
      node.operationId === operationId &&
      operation &&
      normalizeText(operation.kind).startsWith('ai_');
    const dependencySnapshot = await readRuntimeV2DependencySnapshot(nodeId);
    const currentDependencyFingerprint =
      buildDependencyFingerprint(dependencySnapshot);
    const dependenciesAreCurrent =
      currentDependencyFingerprint ===
      normalizeText(source.dependencyFingerprint);
    if (!sourceIsCurrent || !operationIsCurrent || !dependenciesAreCurrent) {
      await markRuntimeV2AIOperationSuperseded(
        operationId,
        !sourceIsCurrent
          ? 'source_version_changed'
          : !operationIsCurrent
            ? 'newer_operation_active'
            : 'dependency_fingerprint_changed',
      );
      return {
        applied: false,
        reason: !sourceIsCurrent
          ? 'source_version_changed'
          : !operationIsCurrent
            ? 'newer_operation_active'
            : 'dependency_fingerprint_changed',
      };
    }
    if (node.state === RUNTIME_V2_NODE_STATES.COMPLETED) {
      return {
        applied: true,
        reused: true,
        owner,
        node,
        operation,
        projection: await readRuntimeV2CellProjection(owner),
      };
    }
    const resultKind = getRuntimeV2AIResultKind(authoringCell);
    const spillMatrix =
      resultKind === 'value'
        ? null
        : parseRuntimeV2SpillMatrix(content, resultKind);
    const outputRef =
      resultKind === 'value'
        ? {
            kind: 'inline',
            value: content,
            valueType: 'string',
          }
        : {
            kind: 'spill-group',
            value: content,
            valueType: 'string',
            rowCount: spillMatrix.length,
            columnCount: spillMatrix.reduce(
              (maximum, row) => Math.max(maximum, row.length),
              0,
            ),
          };
    const outputVersion = hashValue({
      nodeId,
      sourceVersion: source.sourceVersion,
      dependencyFingerprint: source.dependencyFingerprint,
      outputRef,
    });
    const completedAt = new Date();
    if (spillMatrix) {
      outputRef.spillGroupId = `spill:${hashValue({
        sourceNodeId: nodeId,
        sourceOutputVersion: outputVersion,
        kind: resultKind,
      })}`;
    }
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      {
        $set: {
          ...node,
          state: RUNTIME_V2_NODE_STATES.COMPLETED,
          outputRef,
          outputVersion,
          errorRef: null,
          providerRef: {
            providerId: normalizeText(result && result.providerId),
            modelId: normalizeText(result && result.modelId),
          },
          jobId: normalizeText(result && result.jobId),
          completedAt,
        },
      },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operation,
          state: RUNTIME_V2_NODE_STATES.COMPLETED,
          resultRef: outputRef,
          providerRef: {
            providerId: normalizeText(result && result.providerId),
            modelId: normalizeText(result && result.modelId),
          },
          jobId: normalizeText(result && result.jobId),
          completedAt,
        },
      },
    );
    const spill = spillMatrix
      ? await materializeRuntimeV2Spill({
          owner,
          sourceNodeId: nodeId,
          sourceOutputVersion: outputVersion,
          operationId,
          kind: resultKind,
          matrix: spillMatrix,
        })
      : null;
    const updatedNode = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const updatedOperation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({
      owner,
      node: updatedNode,
      operation: updatedOperation,
    });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.ai_completed',
      payload: {
        nodeId,
        operationId,
        jobId: normalizeText(result && result.jobId),
        outputVersion,
        ...(spill
          ? {
              spillGroupId: spill.spillGroupId,
              generatedCellIds: spill.generatedCellIds,
            }
          : {}),
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    await enqueueRuntimeV2DownstreamContinuation({
      owner, node: updatedNode, operation: updatedOperation, spill,
    });
    return {
      applied: true,
      owner,
      node: updatedNode,
      operation: updatedOperation,
      projection,
      spill,
    };
  });
}

export async function applyRuntimeV2AIFailure(payload, failure) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const owner = normalizeRuntimeV2CellOwner(source.owner);
  const operationId = normalizeId(source.operationId, 'operationId');
  return runRuntimeV2SheetMutation(owner, async () => {
    const authoringId = buildCellKey(owner);
    const nodeId = buildNodeId(owner);
    const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    if (
      !authoringCell ||
      authoringCell.sourceVersion !== normalizeText(source.sourceVersion) ||
      !node ||
      node.operationId !== operationId ||
      !operation
    ) {
      await markRuntimeV2AIOperationSuperseded(operationId, 'failure_for_stale_operation');
      return { applied: false, reason: 'stale_operation' };
    }
    if (node.state === RUNTIME_V2_NODE_STATES.COMPLETED) {
      return { applied: false, reason: 'operation_already_completed' };
    }
    const failedAt = new Date();
    const errorRef = {
      code:
        normalizeText(failure && failure.code) ||
        'runtime_v2_ai_provider_failed',
      message:
        normalizeText(failure && failure.message) ||
        'Runtime V2 AI provider request failed',
      retryable: failure && failure.retryable === true,
    };
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      {
        $set: {
          ...node,
          state: RUNTIME_V2_NODE_STATES.FAILED,
          outputRef: null,
          outputVersion: '',
          errorRef,
          jobId: normalizeText(failure && failure.jobId),
          failedAt,
        },
      },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operation,
          state: RUNTIME_V2_NODE_STATES.FAILED,
          errorRef,
          jobId: normalizeText(failure && failure.jobId),
          failedAt,
        },
      },
    );
    const updatedNode = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const updatedOperation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({
      owner,
      node: updatedNode,
      operation: updatedOperation,
    });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.ai_failed',
      payload: {
        nodeId,
        operationId,
        jobId: normalizeText(failure && failure.jobId),
        errorRef,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    await enqueueRuntimeV2DownstreamContinuation({
      owner, node: updatedNode, operation: updatedOperation,
    });
    return {
      applied: true,
      owner,
      node: updatedNode,
      operation: updatedOperation,
      projection,
    };
  });
}

export async function applyRuntimeV2AIControlOutcome(payload, control) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const owner = normalizeRuntimeV2CellOwner(source.owner);
  const operationId = normalizeId(source.operationId, 'operationId');
  return runRuntimeV2SheetMutation(owner, async () => {
    const authoringId = buildCellKey(owner);
    const nodeId = buildNodeId(owner);
    const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    if (
      !authoringCell ||
      authoringCell.sourceVersion !== normalizeText(source.sourceVersion) ||
      !node ||
      node.operationId !== operationId ||
      !operation
    ) {
      await markRuntimeV2AIOperationSuperseded(operationId, 'stale_control_outcome');
      return { applied: false, reason: 'stale_operation' };
    }
    if (node.state === RUNTIME_V2_NODE_STATES.COMPLETED) {
      return { applied: false, reason: 'operation_already_completed' };
    }
    const waitingAt = new Date();
    const reason =
      normalizeText(control && control.reason) ||
      'runtime_v2_ai_control_outcome';
    const errorRef = {
      code: 'runtime_v2_ai_waiting',
      reason,
      message:
        normalizeText(control && control.message) ||
        'Runtime V2 AI operation is waiting',
    };
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      {
        $set: {
          ...node,
          state: RUNTIME_V2_NODE_STATES.WAITING,
          outputRef: null,
          outputVersion: '',
          errorRef,
          jobId: normalizeText(control && control.jobId),
          waitingAt,
        },
      },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operation,
          state: RUNTIME_V2_NODE_STATES.WAITING,
          errorRef,
          jobId: normalizeText(control && control.jobId),
          waitingAt,
        },
      },
    );
    const updatedNode = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const updatedOperation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({
      owner,
      node: updatedNode,
      operation: updatedOperation,
    });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.ai_waiting',
      payload: {
        nodeId,
        operationId,
        jobId: normalizeText(control && control.jobId),
        reason,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    return {
      applied: true,
      owner,
      node: updatedNode,
      operation: updatedOperation,
      projection,
    };
  });
}

async function linkRuntimeV2AIJob(payload, job) {
  const owner = normalizeRuntimeV2CellOwner(payload.owner);
  return runRuntimeV2SheetMutation(owner, async () => {
    const nodeId = buildNodeId(owner);
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(payload.operationId);
    const jobId = normalizeText(job && job._id);
    if (node && node.operationId === payload.operationId) {
      await RuntimeV2Nodes.upsertAsync(
        { _id: nodeId },
        { $set: { ...node, jobId } },
      );
    }
    if (operation) {
      await RuntimeV2Operations.upsertAsync(
        { _id: payload.operationId },
        { $set: { ...operation, jobId } },
      );
    }
    return {
      node: await RuntimeV2Nodes.findByIdAsync(nodeId),
      operation: await RuntimeV2Operations.findByIdAsync(payload.operationId),
    };
  });
}

async function readRuntimeV2AIJobOutcomeMutation(payload, owner) {
  const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(buildCellKey(owner));
  const node = await RuntimeV2Nodes.findByIdAsync(buildNodeId(owner));
  if (!authoringCell || authoringCell.sourceVersion !== payload.sourceVersion) {
    return { reason: 'source_version_changed' };
  }
  if (!node || node.operationId !== payload.operationId) {
    return { reason: 'newer_operation_active' };
  }
  if (buildDependencyFingerprint(await readRuntimeV2DependencySnapshot(node._id)) !== payload.dependencyFingerprint) {
    return { reason: 'dependency_fingerprint_changed' };
  }
  if (node.state === RUNTIME_V2_NODE_STATES.COMPLETED && node.outputRef) {
    return { completed: true, content: normalizeText(node.outputRef.value) };
  }
  return null;
}

export async function claimRuntimeV2AIInvocation(payload, options) {
  const owner = normalizeRuntimeV2CellOwner(payload.owner);
  return runRuntimeV2SheetMutation(owner, async () => {
    const outcome = await readRuntimeV2AIJobOutcomeMutation(payload, owner);
    if (outcome) return { outcome };
    const operation = await RuntimeV2Operations.findByIdAsync(payload.operationId);
    if (!operation || buildCellKey(operation.owner) !== buildCellKey(owner) || !operation.kind.startsWith('ai_')) {
      return { outcome: { reason: 'newer_operation_active' } };
    }
    const states = RUNTIME_V2_AI_INVOCATION_STATES;
    const previous = operation.providerInvocation;
    if (previous && [states.RECEIVED, states.FAILED, states.UNKNOWN].includes(previous.state)) {
      return { invocation: previous };
    }
    const now = new Date();
    if (previous && [states.PREPARED, states.STARTED].includes(previous.state)) {
      const remaining = new Date(previous.expiresAt).getTime() - now.getTime();
      if (remaining > 0) {
        return { deferred: true, delayMs: Math.min(15_000, Math.max(250, remaining)) };
      }
    }
    // An expired dispatch lease does not grant permission to repeat an external effect.
    const uncertain = previous?.state === states.STARTED || (!previous && options.legacyRedelivery);
    const invocation = uncertain ? {
      ...previous,
      state: states.UNKNOWN,
      jobId: normalizeText(options.jobId),
      updatedAt: now,
    } : {
      state: states.PREPARED,
      token: normalizeId(options.token, 'invocation token'),
      jobId: normalizeText(options.jobId),
      preparedAt: now,
      expiresAt: new Date(now.getTime() + 210_000),
    };
    await RuntimeV2Operations.updateAsync(operation._id, { $set: { providerInvocation: invocation } });
    return { invocation };
  });
}

export async function updateRuntimeV2AIInvocation(payload, token, changes, expectedStates) {
  const owner = normalizeRuntimeV2CellOwner(payload.owner);
  return runRuntimeV2SheetMutation(owner, async () => {
    const operation = await RuntimeV2Operations.findByIdAsync(payload.operationId);
    const invocation = operation?.providerInvocation;
    if (!operation || buildCellKey(operation.owner) !== buildCellKey(owner) ||
        !invocation || invocation.token !== token || !expectedStates.includes(invocation.state)) return false;
    const states = RUNTIME_V2_AI_INVOCATION_STATES;
    if (invocation.state === states.RECEIVED) return true;
    if (changes.state === states.STARTED) {
      // A worker delayed during preflight must be fenced before it sends anything.
      if (new Date(invocation.expiresAt).getTime() <= Date.now()) return false;
      if (await readRuntimeV2AIJobOutcomeMutation(payload, owner)) return false;
    }
    await RuntimeV2Operations.updateAsync(operation._id, {
      $set: { providerInvocation: { ...invocation, ...changes, updatedAt: new Date() } },
    });
    return true;
  });
}

registerRuntimeV2AIApplyHooks({
  claimInvocation: claimRuntimeV2AIInvocation,
  updateInvocation: updateRuntimeV2AIInvocation,
  applyResult: applyRuntimeV2AIResult,
  applyFailure: applyRuntimeV2AIFailure,
  applyControlOutcome: applyRuntimeV2AIControlOutcome,
});

export async function applyRuntimeV2ArtifactResult(payload, result) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const owner = normalizeRuntimeV2CellOwner(source.owner);
  const operationId = normalizeId(source.operationId, 'operationId');
  const artifactRef =
    result && result.artifactRef && typeof result.artifactRef === 'object'
      ? result.artifactRef
      : null;
  if (!artifactRef || artifactRef.kind !== 'artifact') {
    return { applied: false, reason: 'artifact_result_missing' };
  }
  return runRuntimeV2SheetMutation(owner, async () => {
    const authoringId = buildCellKey(owner);
    const nodeId = buildNodeId(owner);
    const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    const dependencySnapshot = await readRuntimeV2DependencySnapshot(nodeId);
    const currentDependencyFingerprint =
      buildDependencyFingerprint(dependencySnapshot);
    const current =
      authoringCell &&
      authoringCell.sourceVersion === normalizeText(source.sourceVersion) &&
      node &&
      node.operationId === operationId &&
      operation &&
      normalizeText(operation.kind).startsWith('artifact_') &&
      currentDependencyFingerprint ===
        normalizeText(source.dependencyFingerprint);
    if (!current) {
      return { applied: false, reason: 'stale_artifact_operation' };
    }
    if (node.state === RUNTIME_V2_NODE_STATES.COMPLETED) {
      return {
        applied: true,
        reused: true,
        owner,
        node,
        operation,
        projection: await readRuntimeV2CellProjection(owner),
      };
    }
    const outputVersion = hashValue({
      nodeId,
      sourceVersion: source.sourceVersion,
      dependencyFingerprint: source.dependencyFingerprint,
      outputRef: artifactRef,
    });
    const completedAt = new Date();
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      {
        $set: {
          ...node,
          state: RUNTIME_V2_NODE_STATES.COMPLETED,
          outputRef: artifactRef,
          outputVersion,
          errorRef: null,
          completedAt,
        },
      },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operation,
          state: RUNTIME_V2_NODE_STATES.COMPLETED,
          resultRef: artifactRef,
          artifactOperationId: normalizeText(result.artifactOperationId),
          completedAt,
        },
      },
    );
    const updatedNode = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const updatedOperation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({
      owner,
      node: updatedNode,
      operation: updatedOperation,
    });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.artifact_completed',
      payload: {
        nodeId,
        operationId,
        artifactId: normalizeText(artifactRef.artifactId),
        outputVersion,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    await enqueueRuntimeV2DownstreamContinuation({
      owner, node: updatedNode, operation: updatedOperation,
    });
    return {
      applied: true,
      owner,
      node: updatedNode,
      operation: updatedOperation,
      projection,
    };
  });
}

export async function applyRuntimeV2ArtifactFailure(payload, failure) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const owner = normalizeRuntimeV2CellOwner(source.owner);
  const operationId = normalizeId(source.operationId, 'operationId');
  return runRuntimeV2SheetMutation(owner, async () => {
    const authoringId = buildCellKey(owner);
    const nodeId = buildNodeId(owner);
    const authoringCell = await RuntimeV2AuthoringCells.findByIdAsync(authoringId);
    const node = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const operation = await RuntimeV2Operations.findByIdAsync(operationId);
    if (
      !authoringCell ||
      authoringCell.sourceVersion !== normalizeText(source.sourceVersion) ||
      !node ||
      node.operationId !== operationId ||
      !operation
    ) {
      return { applied: false, reason: 'stale_artifact_operation' };
    }
    if (node.state === RUNTIME_V2_NODE_STATES.COMPLETED) {
      return { applied: false, reason: 'operation_already_completed' };
    }
    const failedAt = new Date();
    const errorRef = {
      code:
        normalizeText(failure && failure.code) ||
        'runtime_v2_artifact_failed',
      message:
        normalizeText(failure && failure.message) ||
        'Runtime V2 artifact operation failed',
      retryable: failure && failure.retryable === true,
    };
    await RuntimeV2Nodes.upsertAsync(
      { _id: nodeId },
      {
        $set: {
          ...node,
          state: RUNTIME_V2_NODE_STATES.FAILED,
          outputRef: null,
          outputVersion: '',
          errorRef,
          failedAt,
        },
      },
    );
    await RuntimeV2Operations.upsertAsync(
      { _id: operationId },
      {
        $set: {
          ...operation,
          state: RUNTIME_V2_NODE_STATES.FAILED,
          errorRef,
          failedAt,
        },
      },
    );
    const updatedNode = await RuntimeV2Nodes.findByIdAsync(nodeId);
    const updatedOperation = await RuntimeV2Operations.findByIdAsync(operationId);
    const projection = await upsertRuntimeReadModel({
      owner,
      node: updatedNode,
      operation: updatedOperation,
    });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.artifact_failed',
      payload: {
        nodeId,
        operationId,
        errorRef,
        projectionVersion: projection.projectionVersion,
        projectionSequence: projection.projectionSequence,
      },
    });
    await enqueueRuntimeV2DownstreamContinuation({
      owner, node: updatedNode, operation: updatedOperation,
    });
    return {
      applied: true,
      owner,
      node: updatedNode,
      operation: updatedOperation,
      projection,
    };
  });
}

export async function computeRuntimeV2Cell(input) {
  const owner = normalizeRuntimeV2CellOwner(input);
  const result = await runRuntimeV2SheetMutation(owner, async () => {
    const computed = await computeRuntimeV2CellMutation({
      ...(input && typeof input === 'object' ? input : {}),
      ...owner,
    });
    // Outside the evaluator's error handler: failed delivery persistence must
    // roll back the result, rather than commit a result without its continuation.
    if (!computed.reused) await enqueueRuntimeV2DownstreamContinuation(computed);
    return computed;
  });
  if (result && result.artifactRequest) {
    let artifactCommand = null;
    try {
      const { requestRuntimeV2Artifact } = await import('./artifacts.js');
      const requested = await requestRuntimeV2Artifact({
        ...result.artifactRequest.owner,
        artifactKind: result.artifactRequest.artifactKind,
        content: result.artifactRequest.content,
        actorId: result.artifactRequest.actorId,
        timeoutMs: 180_000,
      });
      let artifactRef =
        requested.operation && requested.operation.resultRef;
      let artifactOperationId =
        normalizeText(requested.operation && requested.operation._id);
      if (!artifactRef && requested.command && requested.command._id) {
        const processed = await processRuntimeV2Command(requested.command._id);
        artifactCommand = processed.command || null;
        artifactRef =
          processed &&
          processed.result &&
          processed.result.artifactRef;
        artifactOperationId =
          normalizeText(
            processed &&
              processed.result &&
              processed.result.operationId,
          ) || artifactOperationId;
      }
      if (!artifactRef) {
        const error = new Error(
          normalizeText(
            artifactCommand &&
              artifactCommand.lastError &&
              artifactCommand.lastError.message,
          ) || 'Runtime V2 artifact operation did not produce a result',
        );
        error.code =
          normalizeText(
            artifactCommand &&
              artifactCommand.lastError &&
              artifactCommand.lastError.code,
          ) || 'runtime_v2_artifact_result_missing';
        error.retryable = false;
        throw error;
      }
      const applied = await applyRuntimeV2ArtifactResult(
        result.artifactRequest,
        { artifactRef, artifactOperationId },
      );
      return {
        ...result,
        node: applied.node || result.node,
        operation: applied.operation || result.operation,
        projection: applied.projection || result.projection,
        artifactCommand,
        artifactRequest: undefined,
      };
    } catch (error) {
      const applied = await applyRuntimeV2ArtifactFailure(
        result.artifactRequest,
        {
          code:
            normalizeText(error && error.code) ||
            'runtime_v2_artifact_failed',
          message:
            normalizeText(error && error.message) ||
            'Runtime V2 artifact operation failed',
          retryable: error && error.retryable === true,
        },
      );
      return {
        ...result,
        node: applied.node || result.node,
        operation: applied.operation || result.operation,
        projection: applied.projection || result.projection,
        artifactCommand,
        artifactRequest: undefined,
      };
    }
  }
  if (!result || !result.aiJobRequest) return result;
  try {
    const { assertRuntimeV2EnterpriseCapabilityAllowed } =
      await import('./enterprise.js');
    await assertRuntimeV2EnterpriseCapabilityAllowed({
      ...result.aiJobRequest.owner,
      capabilityKind: 'provider',
      capabilityId: normalizeText(
        result.aiJobRequest.providerOverride &&
          result.aiJobRequest.providerOverride.providerId,
      ),
    });
    const job = await enqueueRuntimeV2AIJob(result.aiJobRequest);
    const linked = await linkRuntimeV2AIJob(result.aiJobRequest, job);
    return {
      ...result,
      node: linked.node || result.node,
      operation: linked.operation || result.operation,
      job: {
        jobId: normalizeText(job && job._id),
        status: normalizeText(job && job.status),
        type: normalizeText(job && job.type),
      },
      aiJobRequest: undefined,
    };
  } catch (error) {
    await applyRuntimeV2AIFailure(result.aiJobRequest, {
      code: 'runtime_v2_ai_enqueue_failed',
      message:
        error && error.message
          ? String(error.message)
          : 'Runtime V2 AI job enqueue failed',
      retryable: true,
    });
    throw error;
  }
}

export async function computeRuntimeV2Cells(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeId(source.sheetId, 'sheetId');
  const plan = await planRuntimeV2ComputeCells(source);
  const results = [];
  for (const cellId of plan.executionOrder) {
    results.push(
      await computeRuntimeV2Cell({
        workbookId,
        sheetId,
        cellId,
        actorId: source.actorId,
        tenantId: source.tenantId,
        workspaceId: source.workspaceId,
      }),
    );
  }
  return {
    workbookId,
    sheetId,
    requestedCellIds: plan.requestedCellIds,
    executionOrder: plan.executionOrder,
    cells: results,
  };
}

function runtimeV2CompletionFingerprint(node) {
  return hashValue({
    sourceVersion: node.sourceVersion,
    state: node.state,
    outputVersion: node.outputVersion || '',
    errorRef: node.errorRef || null,
  });
}

async function enqueueRuntimeV2DownstreamContinuation({ owner, node, operation, spill }) {
  if (![RUNTIME_V2_NODE_STATES.COMPLETED, RUNTIME_V2_NODE_STATES.FAILED].includes(node.state)) return;
  const sourceNodeIds = [node._id, ...(spill?.generatedCellIds || []).map(
    (cellId) => buildNodeId({ ...owner, cellId }),
  )];
  const edge = await RuntimeV2Edges.findOneAsync({ fromNodeId: { $in: sourceNodeIds } });
  if (!edge) return;
  // This joins the result transaction. The queue is the persisted continuation;
  // a browser connection or an in-process callback is never required to resume.
  await enqueueRuntimeV2CommandDescriptor({
    kind: 'continue_dependents',
    queueFamily: 'runtime.formula',
    payload: {
      ...owner,
      sourceNodeId: node._id,
      sourceNodeIds,
      completionFingerprint: runtimeV2CompletionFingerprint(node),
      actorId: normalizeText(operation && operation.createdBy) || 'system',
      executionRevision: RUNTIME_V2_EXECUTION_REVISION,
    },
  });
}

registerRuntimeV2CommandHandler('continue_dependents', {
  validate(command) {
    const payload = command.payload || {};
    if (!payload.sourceNodeId || !payload.completionFingerprint ||
        !Array.isArray(payload.sourceNodeIds) || !payload.sourceNodeIds.length) {
      return buildRuntimeV2SchemaError('runtime_v2_invalid_continuation', 'Continuation requires a committed source completion.');
    }
    return null;
  },
  async execute(command) {
    const payload = command.payload;
    const owner = normalizeRuntimeV2CellOwner(payload);
    const sourceNode = await RuntimeV2Nodes.findByIdAsync(buildNodeId(owner));
    if (!sourceNode || runtimeV2CompletionFingerprint(sourceNode) !== payload.completionFingerprint) {
      const error = new Error('Runtime V2 continuation was superseded by a newer source state');
      error.code = 'runtime_v2_command_superseded';
      error.retryable = false;
      throw error;
    }
    const edges = await RuntimeV2Edges.find({
      fromNodeId: { $in: payload.sourceNodeIds },
      'owner.tenantId': owner.tenantId,
      'owner.workspaceId': owner.workspaceId,
      'owner.workbookId': owner.workbookId,
      'owner.sheetId': owner.sheetId,
    }, { limit: 501 }).fetchAsync();
    if (edges.length > 500) {
      const error = new Error('Runtime V2 continuation exceeds 500 dependency edges');
      error.retryable = false;
      throw error;
    }
    const cellIds = [...new Set(edges.map((edge) => edge.owner.cellId))];
    if (!cellIds.length) return { workbookId: owner.workbookId, sheetId: owner.sheetId, cells: [] };
    return computeRuntimeV2Cells({
      ...owner,
      cellIds,
      cellId: undefined,
      actorId: payload.actorId,
      includeDependencies: false,
    });
  },
  summarize(result) {
    return {
      cellIds: result.cells.map((cell) => cell.owner.cellId),
      states: result.cells.map((cell) => cell.node.state),
    };
  },
});

function getRuntimeV2CommandQueueFamily(kind) {
  if (kind === 'compute_cells') return 'runtime.formula';
  if (kind === 'rebuild_workbook_projection') return 'runtime.projections';
  return 'runtime.maintenance';
}

function buildRuntimeV2CommandPartitionKey(payload) {
  return [
    normalizeText(payload && payload.tenantId) || 'local',
    normalizeText(payload && payload.workbookId) || 'unknown',
    normalizeText(payload && payload.sheetId) || '*',
  ].join(':');
}

function buildRuntimeV2OutboxMessage(command) {
  const now = new Date();
  return {
    _id: `outbox:${command._id}`,
    schemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
    type: 'runtime_v2.command.available',
    queueFamily: command.queueFamily,
    partitionKey: command.partitionKey,
    commandId: command._id,
    state: RUNTIME_V2_OUTBOX_STATES.PENDING,
    attemptCount: 0,
    notBeforeAt: command.notBeforeAt || now,
    leaseOwner: null,
    leaseUntil: null,
    deliveredAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
}

async function requeueRuntimeV2OutboxForCommand(
  command,
  { notBeforeAt = null, reason = '' } = {},
) {
  const now = new Date();
  const nextNotBeforeAt =
    notBeforeAt instanceof Date
      ? notBeforeAt
      : command.notBeforeAt instanceof Date
        ? command.notBeforeAt
        : now;
  const message = buildRuntimeV2OutboxMessage({
    ...command,
    notBeforeAt: nextNotBeforeAt,
  });
  await RuntimeV2Outbox.upsertAsync(
    { _id: message._id },
    {
      $set: {
        ...message,
        state: RUNTIME_V2_OUTBOX_STATES.PENDING,
        notBeforeAt: nextNotBeforeAt,
        lastError: normalizeText(reason),
        updatedAt: now,
      },
    },
  );
  return RuntimeV2Outbox.findByIdAsync(message._id);
}

async function insertRuntimeV2CommandWithOutbox(command) {
  const existing = await RuntimeV2Commands.findByIdAsync(command._id);
  if (existing) {
    if (
      hashValue(existing.payload || {}) !== hashValue(command.payload || {}) ||
      existing.kind !== command.kind
    ) {
      const error = new Error(
        'Runtime V2 idempotency key is already bound to a different command payload',
      );
      error.code = 'runtime_v2_idempotency_conflict';
      error.retryable = false;
      throw error;
    }
    const existingOutbox = await RuntimeV2Outbox.findByIdAsync(
      `outbox:${command._id}`,
    );
    if (!existingOutbox) {
      await RuntimeV2Outbox.insertAsync(buildRuntimeV2OutboxMessage(existing));
    }
    return existing;
  }
  if (command.kind !== 'continue_dependents') {
    const quotaReservationId = `quota-reservation:${command._id}`;
    await reserveRuntimeV2Quota({
      ...getRuntimeV2CommandOwner(command),
      reservationId: quotaReservationId,
      category: command.queueFamily,
      operations: 1,
      estimatedCostMicros:
        Number(command.estimatedCostMicros) ||
        Number(command.payload && command.payload.estimatedCostMicros) ||
        0,
    });
    command.quotaReservationId = quotaReservationId;
  }
  await RuntimeV2Commands.insertAsync(command);
  await RuntimeV2Outbox.insertAsync(buildRuntimeV2OutboxMessage(command));
  await insertRuntimeEvent({
    owner: getRuntimeV2CommandOwner(command),
    type: 'runtime_v2.command_queued',
    payload: {
      commandId: command._id,
      kind: command.kind,
      queueFamily: command.queueFamily,
      cellIds: command.payload.cellIds || [],
    },
  });
  return RuntimeV2Commands.findByIdAsync(command._id);
}

export async function enqueueRuntimeV2CommandDescriptor(input) {
  const source = input && typeof input === 'object' ? input : {};
  const kind = normalizeId(source.kind, 'kind');
  const payload =
    source.payload && typeof source.payload === 'object'
      ? structuredClone(source.payload)
      : {};
  const workbookId = normalizeId(payload.workbookId, 'workbookId');
  const sheetId = normalizeText(payload.sheetId) || '*';
  const idempotencyKey =
    normalizeText(source.idempotencyKey) ||
    `${kind}:${hashValue(payload)}`;
  const commandId = `cmd:${hashValue({
    tenantId: normalizeText(payload.tenantId) || 'local',
    workbookId,
    kind,
    idempotencyKey,
  })}`;
  const now = new Date();
  const command = {
    _id: commandId,
    schemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
    kind,
    state: RUNTIME_V2_COMMAND_STATES.QUEUED,
    payload: {
      ...payload,
      tenantId: normalizeText(payload.tenantId) || 'local',
      workspaceId:
        normalizeText(payload.workspaceId) || `workbook:${workbookId}`,
      workbookId,
      sheetId,
      actorId: normalizeText(payload.actorId) || 'system',
    },
    queueFamily:
      normalizeText(source.queueFamily) ||
      getRuntimeV2CommandQueueFamily(kind),
    partitionKey:
      normalizeText(source.partitionKey) ||
      buildRuntimeV2CommandPartitionKey({ ...payload, workbookId, sheetId }),
    idempotencyKey,
    attemptCount: 0,
    maxAttempts: Math.max(
      1,
      Math.min(
        20,
        Math.floor(
          Number(source.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS,
        ),
      ),
    ),
    timeoutMs: Math.max(
      1000,
      Math.min(
        30 * 60 * 1000,
        Math.floor(
          Number(source.timeoutMs) || RUNTIME_V2_DEFAULT_COMMAND_TIMEOUT_MS,
        ),
      ),
    ),
    priority: Math.max(-100, Math.min(100, Number(source.priority) || 0)),
    notBeforeAt:
      source.notBeforeAt instanceof Date
        ? source.notBeforeAt
        : source.notBeforeAt
          ? new Date(source.notBeforeAt)
          : now,
    leaseOwner: null,
    leaseUntil: null,
    result: null,
    resultSummary: null,
    lastError: null,
    deadLetterReason: null,
    canceledReason: null,
    traceId: normalizeText(source.traceId) || `trace:${commandId}`,
    createdAt: now,
    updatedAt: now,
  };
  // A completion must be committed even when subsequent work is paused or over
  // quota. Continuation admission runs at consumption, before any new effects.
  if (kind !== 'continue_dependents') {
    await assertRuntimeV2QueueExecutionAllowed({
      tenantId: command.payload.tenantId,
      workspaceId: command.payload.workspaceId,
      workbookId,
      queueFamily: command.queueFamily,
    });
  }
  return runRuntimeV2SheetMutation(
    {
      ...command.payload,
      cellId:
        Array.isArray(command.payload.cellIds) && command.payload.cellIds[0]
          ? command.payload.cellIds[0]
          : command.payload.cellId || 'A1',
    },
    () => insertRuntimeV2CommandWithOutbox(command),
  );
}

async function readRuntimeV2PlanSourceVersions(plan) {
  const cellIds = Array.isArray(plan && plan.executionOrder)
    ? plan.executionOrder
    : [];
  if (!cellIds.length) return {};
  const rows = await RuntimeV2AuthoringCells.find({
    _id: {
      $in: cellIds.map((cellId) =>
        buildCellKey({
          tenantId: plan.tenantId,
          workspaceId: plan.workspaceId,
          workbookId: plan.workbookId,
          sheetId: plan.sheetId,
          cellId,
        }),
      ),
    },
  }).fetchAsync();
  return Object.fromEntries(
    rows
      .map((row) => [
        normalizeCellId(row.owner && row.owner.cellId),
        normalizeText(row.sourceVersion),
      ])
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

export async function enqueueRuntimeV2ComputeCommand(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeId(source.sheetId, 'sheetId');
  const cellIds = normalizeRuntimeV2CellIds(source);
  if (!cellIds.length) {
    throw new Error('At least one cell id or range is required');
  }
  const plan = await planRuntimeV2ComputeCells({
    ...source,
    workbookId,
    sheetId,
    cellIds,
  });
  const sourceVersions = await readRuntimeV2PlanSourceVersions(plan);
  const payload = {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId: normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
    sheetId,
    cellIds,
    sourceVersions,
    executionRevision: RUNTIME_V2_EXECUTION_REVISION,
    actorId: normalizeText(source.actorId) || 'system',
  };
  const commandId = buildRuntimeV2CommandId({
    kind: 'compute_cells',
    payload,
  });
  const command = {
    _id: commandId,
    schemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
    kind: 'compute_cells',
    state: RUNTIME_V2_COMMAND_STATES.QUEUED,
    payload,
    queueFamily: getRuntimeV2CommandQueueFamily('compute_cells'),
    partitionKey: buildRuntimeV2CommandPartitionKey(payload),
    idempotencyKey: commandId,
    attemptCount: 0,
    maxAttempts: Math.max(
      1,
      Math.min(20, Math.floor(Number(source.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS)),
    ),
    timeoutMs: Math.max(
      1000,
      Math.min(
        30 * 60 * 1000,
        Math.floor(Number(source.timeoutMs) || RUNTIME_V2_DEFAULT_COMMAND_TIMEOUT_MS),
      ),
    ),
    notBeforeAt: new Date(),
    leaseOwner: null,
    leaseUntil: null,
    result: null,
    resultSummary: null,
    lastError: null,
    deadLetterReason: null,
    canceledReason: null,
    traceId: normalizeText(source.traceId) || `trace:${commandId}`,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: payload.tenantId,
    workspaceId: payload.workspaceId,
    workbookId,
    queueFamily: command.queueFamily,
  });
  return runRuntimeV2SheetMutation(
    { ...payload, cellId: cellIds[0] },
    () => insertRuntimeV2CommandWithOutbox(command),
  );
}

export async function enqueueRuntimeV2ProjectionRebuildCommand(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeText(source.sheetId);
  const nodes = await RuntimeV2Nodes.find({
    'owner.tenantId': normalizeText(source.tenantId) || 'local',
    'owner.workspaceId':
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    'owner.workbookId': workbookId,
    ...(sheetId ? { 'owner.sheetId': sheetId } : {}),
  }).fetchAsync();
  const payload = {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId: normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
    sheetId,
    nodeVersions: Object.fromEntries(
      nodes
        .map((node) => [
          `${normalizeText(node.owner && node.owner.sheetId)}:${normalizeCellId(node.owner && node.owner.cellId)}`,
          normalizeText(node.outputVersion || node.sourceVersion),
        ])
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
    actorId: normalizeText(source.actorId) || 'system',
  };
  const commandId = buildRuntimeV2CommandId({
    kind: 'rebuild_workbook_projection',
    payload,
  });
  const now = new Date();
  const command = {
    _id: commandId,
    schemaVersion: RUNTIME_V2_COMMAND_SCHEMA_VERSION,
    kind: 'rebuild_workbook_projection',
    state: RUNTIME_V2_COMMAND_STATES.QUEUED,
    payload,
    queueFamily: getRuntimeV2CommandQueueFamily('rebuild_workbook_projection'),
    partitionKey: buildRuntimeV2CommandPartitionKey(payload),
    idempotencyKey: commandId,
    attemptCount: 0,
    maxAttempts: Math.max(
      1,
      Math.min(20, Math.floor(Number(source.maxAttempts) || 3)),
    ),
    timeoutMs: Math.max(
      1000,
      Math.min(30 * 60 * 1000, Math.floor(Number(source.timeoutMs) || 120000)),
    ),
    notBeforeAt: now,
    leaseOwner: null,
    leaseUntil: null,
    result: null,
    resultSummary: null,
    lastError: null,
    deadLetterReason: null,
    canceledReason: null,
    traceId: normalizeText(source.traceId) || `trace:${commandId}`,
    createdAt: now,
    updatedAt: now,
  };
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: payload.tenantId,
    workspaceId: payload.workspaceId,
    workbookId,
    queueFamily: command.queueFamily,
  });
  return runRuntimeV2SheetMutation(
    {
      ...payload,
      sheetId: sheetId || '*',
      cellId: 'A1',
    },
    () => insertRuntimeV2CommandWithOutbox(command),
  );
}

export async function readRuntimeV2Command(input) {
  const commandId = normalizeId(
    typeof input === 'string' ? input : input && input.commandId,
    'commandId',
  );
  return RuntimeV2Commands.findByIdAsync(commandId);
}

export async function listRuntimeV2DeadLetterCommands(options = {}) {
  const limit = Math.min(
    500,
    Math.max(1, Math.floor(Number(options.limit) || 100)),
  );
  const query = {
    state: RUNTIME_V2_COMMAND_STATES.DEAD_LETTERED,
    ...(normalizeText(options.queueFamily)
      ? { queueFamily: normalizeText(options.queueFamily) }
      : {}),
    ...(normalizeText(options.workbookId)
      ? { 'payload.workbookId': normalizeText(options.workbookId) }
      : {}),
  };
  const commands = await RuntimeV2Commands.find(query, {
    sort: { deadLetteredAt: -1, updatedAt: -1 },
    limit,
  }).fetchAsync();
  return commands.map((command) => ({
    commandId: command._id,
    queueFamily: command.queueFamily || '',
    kind: command.kind,
    owner: getRuntimeV2CommandOwner(command),
    attemptCount: Number(command.attemptCount) || 0,
    maxAttempts:
      Number(command.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS,
    reason: command.deadLetterReason || 'unknown',
    errorRef: command.lastError || null,
    deadLetteredAt: command.deadLetteredAt || command.updatedAt || null,
    traceId: command.traceId || '',
  }));
}

export async function readRuntimeV2QueueStatus(options = {}) {
  const workbookId = normalizeText(options.workbookId);
  const query = workbookId ? { 'payload.workbookId': workbookId } : {};
  const [commands, outbox] = await Promise.all([
    RuntimeV2Commands.find(query).fetchAsync(),
    RuntimeV2Outbox.find({}).fetchAsync(),
  ]);
  const now = Date.now();
  const families = {};
  for (const command of commands) {
    const family = normalizeText(command.queueFamily) || 'unknown';
    const state = normalizeText(command.state) || 'unknown';
    if (!families[family]) {
      families[family] = {
        total: 0,
        states: {},
        oldestPendingAgeMs: 0,
      };
    }
    families[family].total += 1;
    families[family].states[state] =
      (Number(families[family].states[state]) || 0) + 1;
    if (
      state === RUNTIME_V2_COMMAND_STATES.QUEUED ||
      state === RUNTIME_V2_COMMAND_STATES.RUNNING
    ) {
      const createdAt = new Date(command.createdAt || command.updatedAt || now);
      families[family].oldestPendingAgeMs = Math.max(
        families[family].oldestPendingAgeMs,
        Math.max(0, now - createdAt.getTime()),
      );
    }
  }
  return {
    observedAt: new Date(now),
    workbookId,
    commandCount: commands.length,
    outbox: {
      total: outbox.length,
      pending: outbox.filter(
        (message) => message.state === RUNTIME_V2_OUTBOX_STATES.PENDING,
      ).length,
      delivering: outbox.filter(
        (message) => message.state === RUNTIME_V2_OUTBOX_STATES.DELIVERING,
      ).length,
      delivered: outbox.filter(
        (message) => message.state === RUNTIME_V2_OUTBOX_STATES.DELIVERED,
      ).length,
      failed: outbox.filter(
        (message) => message.state === RUNTIME_V2_OUTBOX_STATES.FAILED,
      ).length,
    },
    families,
  };
}

export async function claimNextRuntimeV2OutboxMessage(options = {}) {
  const workerId = normalizeText(options.workerId) || 'runtime-v2-outbox';
  const now = options.now instanceof Date ? options.now : new Date();
  const lease = buildRuntimeV2Lease({
    workerId,
    leaseMs: options.leaseMs || 30000,
  });
  const result = await RuntimeV2Outbox.rawCollection().findOneAndUpdate(
    {
      $or: [
        {
          state: RUNTIME_V2_OUTBOX_STATES.PENDING,
          notBeforeAt: { $lte: now },
        },
        {
          state: RUNTIME_V2_OUTBOX_STATES.DELIVERING,
          leaseUntil: { $lte: now },
        },
      ],
    },
    {
      $set: {
        state: RUNTIME_V2_OUTBOX_STATES.DELIVERING,
        leaseOwner: lease.leaseOwner,
        leaseUntil: lease.leaseUntil,
        claimedAt: now,
        updatedAt: now,
        lastError: null,
      },
      $inc: { attemptCount: 1 },
    },
    {
      sort: { notBeforeAt: 1, createdAt: 1 },
      returnDocument: 'after',
    },
  );
  return result && Object.prototype.hasOwnProperty.call(result, 'value')
    ? result.value
    : result || null;
}

export async function acknowledgeRuntimeV2OutboxMessage(input, options = {}) {
  const messageId = normalizeId(
    typeof input === 'string' ? input : input && input.messageId,
    'messageId',
  );
  const workerId = normalizeText(options.workerId);
  const query = {
    _id: messageId,
    state: {
      $in: [
        RUNTIME_V2_OUTBOX_STATES.PENDING,
        RUNTIME_V2_OUTBOX_STATES.DELIVERING,
      ],
    },
    ...(workerId ? { $or: [{ leaseOwner: workerId }, { leaseOwner: null }] } : {}),
  };
  const deliveredAt = new Date();
  const result = await RuntimeV2Outbox.rawCollection().findOneAndUpdate(
    query,
    {
      $set: {
        state: RUNTIME_V2_OUTBOX_STATES.DELIVERED,
        leaseOwner: null,
        leaseUntil: null,
        deliveredAt,
        updatedAt: deliveredAt,
      },
    },
    { returnDocument: 'after' },
  );
  return result && Object.prototype.hasOwnProperty.call(result, 'value')
    ? result.value
    : result || null;
}

export async function releaseRuntimeV2OutboxMessage(input, options = {}) {
  const messageId = normalizeId(
    typeof input === 'string' ? input : input && input.messageId,
    'messageId',
  );
  const workerId = normalizeText(options.workerId);
  const now = new Date();
  const delayMs = normalizeRuntimeV2DelayMs(options.delayMs, 1000);
  const result = await RuntimeV2Outbox.rawCollection().findOneAndUpdate(
    {
      _id: messageId,
      state: RUNTIME_V2_OUTBOX_STATES.DELIVERING,
      ...(workerId ? { leaseOwner: workerId } : {}),
    },
    {
      $set: {
        state: RUNTIME_V2_OUTBOX_STATES.PENDING,
        leaseOwner: null,
        leaseUntil: null,
        notBeforeAt: new Date(now.getTime() + delayMs),
        lastError: normalizeText(options.error) || 'delivery_released',
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  );
  return result && Object.prototype.hasOwnProperty.call(result, 'value')
    ? result.value
    : result || null;
}

export async function dispatchNextRuntimeV2OutboxMessage(options = {}) {
  const workerId = normalizeText(options.workerId) || 'runtime-v2-outbox';
  const message = await claimNextRuntimeV2OutboxMessage({
    ...options,
    workerId,
  });
  if (!message) return { message: null, command: null };
  const command = await RuntimeV2Commands.findByIdAsync(message.commandId);
  if (!command) {
    await releaseRuntimeV2OutboxMessage(message._id, {
      workerId,
      delayMs: options.retryDelayMs || 5000,
      error: 'command_not_found',
    });
    return { message, command: null };
  }
  const delivered = await acknowledgeRuntimeV2OutboxMessage(message._id, {
    workerId,
  });
  return { message: delivered || message, command };
}

function buildRuntimeV2Lease({ workerId = 'inline', leaseMs = 30000 } = {}) {
  const normalizedLeaseMs = Math.min(
    15 * 60 * 1000,
    Math.max(1000, Math.floor(Number(leaseMs) || 30000)),
  );
  return {
    leaseOwner: normalizeText(workerId) || 'inline',
    leaseUntil: new Date(Date.now() + normalizedLeaseMs),
  };
}

function buildRuntimeV2AttemptId(command) {
  return `${command._id}:attempt:${Number(command.attemptCount) || 0}`;
}

async function recordRuntimeV2CommandAttempt(command, patch = {}) {
  const attemptId = buildRuntimeV2AttemptId(command);
  const now = new Date();
  await RuntimeV2CommandAttempts.upsertAsync(
    { _id: attemptId },
    {
      $set: {
        _id: attemptId,
        commandId: command._id,
        traceId: command.traceId || '',
        queueFamily: command.queueFamily || '',
        partitionKey: command.partitionKey || '',
        attempt: Number(command.attemptCount) || 0,
        workerId: command.leaseOwner || '',
        state: patch.state || 'running',
        leaseUntil: command.leaseUntil || null,
        heartbeatAt: patch.heartbeatAt || now,
        startedAt: patch.startedAt || command.claimedAt || now,
        ...patch,
        updatedAt: now,
      },
    },
  );
  return RuntimeV2CommandAttempts.findByIdAsync(attemptId);
}

export async function heartbeatRuntimeV2Command(input, options = {}) {
  const commandId = normalizeId(
    typeof input === 'string' ? input : input && input.commandId,
    'commandId',
  );
  const workerId = normalizeId(options.workerId, 'workerId');
  const heartbeatAt = options.now instanceof Date ? options.now : new Date();
  const lease = buildRuntimeV2Lease({
    workerId,
    leaseMs: options.leaseMs,
  });
  const result = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
    {
      _id: commandId,
      state: RUNTIME_V2_COMMAND_STATES.RUNNING,
      leaseOwner: workerId,
      leaseUntil: { $gt: heartbeatAt },
    },
    {
      $set: {
        heartbeatAt,
        leaseUntil: lease.leaseUntil,
        updatedAt: heartbeatAt,
      },
    },
    { returnDocument: 'after' },
  );
  const command =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  if (!command) return null;
  await renewRuntimeV2ExecutionPermit(command._id, lease.leaseUntil);
  await recordRuntimeV2CommandAttempt(command, {
    state: 'running',
    heartbeatAt,
    leaseUntil: lease.leaseUntil,
  });
  return command;
}

function getRuntimeV2RetryDelayMs(command) {
  const attempt = Math.max(1, Number(command && command.attemptCount) || 1);
  const baseMs = Math.min(60000, 500 * (2 ** Math.min(8, attempt - 1)));
  const digest = crypto
    .createHash('sha256')
    .update(`${command && command._id}:${attempt}`)
    .digest();
  const jitter = digest.readUInt16BE(0) % Math.max(1, Math.floor(baseMs / 2));
  return baseMs + jitter;
}

export async function recoverExpiredRuntimeV2Commands(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const expired = await RuntimeV2Commands.find({
    state: RUNTIME_V2_COMMAND_STATES.RUNNING,
    leaseUntil: { $lte: now },
  }).fetchAsync();
  const recovered = [];
  const deadLettered = [];
  for (const command of expired) {
    const maxAttempts =
      Number(command.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS;
    await releaseRuntimeV2ExecutionPermit(command._id, 'lease_expired');
    if (Number(command.attemptCount) >= maxAttempts) {
      const result = await deadLetterRuntimeV2Command(command._id, {
        actorId: 'runtime-v2-recovery',
        reason: 'lease_expired_attempts_exhausted',
        errorRef: {
          code: 'runtime_v2_command_lease_exhausted',
          message: 'Runtime V2 command lease expired after maximum attempts.',
        },
      });
      if (result.deadLettered) deadLettered.push(result.command);
      await recordRuntimeV2CommandAttempt(command, {
        state: 'dead_lettered',
        finishedAt: now,
        errorRef: result.command.lastError,
      });
      continue;
    }
    const notBeforeAt = new Date(
      now.getTime() + getRuntimeV2RetryDelayMs(command),
    );
    const result = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
      {
        _id: command._id,
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: command.leaseOwner,
        leaseUntil: { $lte: now },
      },
      {
        $set: {
          state: RUNTIME_V2_COMMAND_STATES.QUEUED,
          leaseOwner: null,
          leaseUntil: null,
          heartbeatAt: null,
          notBeforeAt,
          lastError: {
            code: 'runtime_v2_command_lease_expired',
            message: 'Recovered expired Runtime V2 command lease.',
          },
          updatedAt: now,
        },
      },
      { returnDocument: 'after' },
    );
    const updated =
      result && Object.prototype.hasOwnProperty.call(result, 'value')
        ? result.value
        : result || null;
    if (!updated) continue;
    recovered.push(updated);
    await requeueRuntimeV2OutboxForCommand(updated, {
      notBeforeAt,
      reason: 'lease_recovered',
    });
    await recordRuntimeV2CommandAttempt(command, {
      state: 'abandoned',
      finishedAt: now,
      errorRef: updated.lastError,
    });
    await insertRuntimeEvent({
      owner: getRuntimeV2CommandOwner(command),
      type: 'runtime_v2.command_lease_recovered',
      payload: { commandId: command._id, notBeforeAt },
    });
  }
  return { recovered, deadLettered };
}

async function prepareClaimedRuntimeV2Command(command, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  try {
    await assertRuntimeV2CircuitAllows(command);
  } catch (error) {
    const retryAfterMs = Math.max(
      1000,
      Number(error && error.retryAfterMs) || 1000,
    );
    const notBeforeAt = new Date(now.getTime() + retryAfterMs);
    await RuntimeV2Commands.rawCollection().findOneAndUpdate(
      {
        _id: command._id,
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: command.leaseOwner,
        attemptCount: command.attemptCount,
      },
      {
        $set: {
          state: RUNTIME_V2_COMMAND_STATES.QUEUED,
          leaseOwner: null,
          leaseUntil: null,
          heartbeatAt: null,
          notBeforeAt,
          lastError: {
            code: error.code,
            message: error.message,
          },
          updatedAt: now,
        },
        $inc: { attemptCount: -1 },
      },
      { returnDocument: 'after' },
    );
    await requeueRuntimeV2OutboxForCommand(command, {
      notBeforeAt,
      reason: error.code,
    });
    return {
      ready: false,
      reason: error.code,
      retryAfterMs,
    };
  }
  const permit = await acquireRuntimeV2ExecutionPermit(command, {
    now,
    leaseUntil: command.leaseUntil,
  });
  if (!permit.acquired) {
    const retryAfterMs = Math.max(
      250,
      Number(permit.retryAfterMs) || 1000,
    );
    const notBeforeAt = new Date(now.getTime() + retryAfterMs);
    const result = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
      {
        _id: command._id,
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: command.leaseOwner,
        attemptCount: command.attemptCount,
      },
      {
        $set: {
          state: RUNTIME_V2_COMMAND_STATES.QUEUED,
          leaseOwner: null,
          leaseUntil: null,
          heartbeatAt: null,
          notBeforeAt,
          lastError: {
            code: 'runtime_v2_backpressure',
            message: `Runtime V2 command delayed by ${permit.reason}`,
          },
          updatedAt: now,
        },
        $inc: { attemptCount: -1 },
      },
      { returnDocument: 'after' },
    );
    const deferred =
      result && Object.prototype.hasOwnProperty.call(result, 'value')
        ? result.value
        : result || command;
    await requeueRuntimeV2OutboxForCommand(deferred, {
      notBeforeAt,
      reason: permit.reason,
    });
    await insertRuntimeEvent({
      owner: getRuntimeV2CommandOwner(command),
      type: 'runtime_v2.command_backpressured',
      payload: {
        commandId: command._id,
        reason: permit.reason,
        retryAfterMs,
        notBeforeAt,
      },
    });
    return {
      ready: false,
      reason: permit.reason,
      retryAfterMs,
    };
  }
  return { ready: true, permit: permit.permit };
}

export async function claimNextRuntimeV2Command(options = {}) {
  const workerId = normalizeText(options.workerId) || 'runtime-v2-worker';
  const now = options.now instanceof Date ? options.now : new Date();
  const requestedQueueFamilies = Array.isArray(options.queueFamilies)
    ? [
        ...new Set(
          options.queueFamilies.map((family) => normalizeText(family)).filter(Boolean),
        ),
      ]
    : normalizeText(options.queueFamily)
      ? [normalizeText(options.queueFamily)]
      : [];
  const queueFamilies = [];
  for (const family of requestedQueueFamilies) {
    if (!(await isRuntimeV2WorkerDraining(workerId, family))) {
      queueFamilies.push(family);
    }
  }
  if (
    (requestedQueueFamilies.length && !queueFamilies.length) ||
    (!requestedQueueFamilies.length &&
      (await isRuntimeV2WorkerDraining(workerId)))
  ) {
    return null;
  }
  await recoverExpiredRuntimeV2Commands({ now });
  const lease = buildRuntimeV2Lease({ workerId, leaseMs: options.leaseMs });
  const result = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
    {
      state: RUNTIME_V2_COMMAND_STATES.QUEUED,
      notBeforeAt: { $lte: now },
      ...(queueFamilies.length
        ? { queueFamily: { $in: queueFamilies } }
        : {}),
    },
    {
      $set: {
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: lease.leaseOwner,
        leaseUntil: lease.leaseUntil,
        heartbeatAt: now,
        claimedAt: now,
        startedAt: now,
        updatedAt: now,
        lastError: null,
      },
      $inc: { attemptCount: 1 },
    },
    {
      sort: { priority: -1, notBeforeAt: 1, createdAt: 1 },
      returnDocument: 'after',
    },
  );
  const claimed =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  if (!claimed) return null;
  const maxAttempts =
    Number(claimed.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS;
  if (Number(claimed.attemptCount) > maxAttempts) {
    await deadLetterRuntimeV2Command(claimed._id, {
      actorId: workerId,
      reason: 'attempts_exhausted_before_claim',
    });
    return claimNextRuntimeV2Command(options);
  }
  const prepared = await prepareClaimedRuntimeV2Command(claimed, {
    now,
  });
  if (!prepared.ready) {
    return claimNextRuntimeV2Command(options);
  }
  await recordRuntimeV2CommandAttempt(claimed, {
    state: 'running',
    startedAt: now,
    heartbeatAt: now,
  });
  await acknowledgeRuntimeV2OutboxMessage(`outbox:${claimed._id}`);
  await insertRuntimeEvent({
    owner: getRuntimeV2CommandOwner(claimed),
    type: 'runtime_v2.command_claimed',
    payload: {
      commandId: claimed._id,
      workerId: lease.leaseOwner,
      leaseUntil: lease.leaseUntil,
      attemptCount: claimed.attemptCount,
    },
  });
  return claimed;
}

async function claimRuntimeV2CommandById(commandId, options = {}) {
  const workerId = normalizeText(options.workerId) || `inline:${crypto.randomUUID()}`;
  const now = options.now instanceof Date ? options.now : new Date();
  await recoverExpiredRuntimeV2Commands({ now });
  const lease = buildRuntimeV2Lease({ workerId, leaseMs: options.leaseMs });
  const result = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
    {
      _id: commandId,
      state: RUNTIME_V2_COMMAND_STATES.QUEUED,
      notBeforeAt: { $lte: now },
    },
    {
      $set: {
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: lease.leaseOwner,
        leaseUntil: lease.leaseUntil,
        heartbeatAt: now,
        claimedAt: now,
        startedAt: now,
        updatedAt: now,
        lastError: null,
      },
      $inc: { attemptCount: 1 },
    },
    { returnDocument: 'after' },
  );
  const claimed =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  if (!claimed) return null;
  const maxAttempts =
    Number(claimed.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS;
  if (Number(claimed.attemptCount) > maxAttempts) {
    await deadLetterRuntimeV2Command(claimed._id, {
      actorId: workerId,
      reason: 'attempts_exhausted_before_claim',
    });
    return null;
  }
  const prepared = await prepareClaimedRuntimeV2Command(claimed, {
    now,
  });
  if (!prepared.ready) return null;
  await recordRuntimeV2CommandAttempt(claimed, {
    state: 'running',
    startedAt: now,
    heartbeatAt: now,
  });
  await acknowledgeRuntimeV2OutboxMessage(`outbox:${claimed._id}`);
  await insertRuntimeEvent({
    owner: getRuntimeV2CommandOwner(claimed),
    type: 'runtime_v2.command_claimed',
    payload: {
      commandId: claimed._id,
      workerId,
      leaseUntil: lease.leaseUntil,
      attemptCount: claimed.attemptCount,
    },
  });
  return claimed;
}

async function assertRuntimeV2ComputeSnapshotCurrent(command) {
  if (command.kind !== 'compute_cells') return;
  const expected =
    command.payload &&
    command.payload.sourceVersions &&
    typeof command.payload.sourceVersions === 'object'
      ? command.payload.sourceVersions
      : {};
  const cellIds = Object.keys(expected);
  if (!cellIds.length) return;
  const rows = await RuntimeV2AuthoringCells.find({
    _id: {
      $in: cellIds.map((cellId) =>
        buildCellKey({
          tenantId: command.payload.tenantId,
          workspaceId: command.payload.workspaceId,
          workbookId: command.payload.workbookId,
          sheetId: command.payload.sheetId,
          cellId,
        }),
      ),
    },
  }).fetchAsync();
  const current = new Map(
    rows.map((row) => [
      normalizeCellId(row.owner && row.owner.cellId),
      normalizeText(row.sourceVersion),
    ]),
  );
  const changedCellIds = cellIds.filter(
    (cellId) => current.get(normalizeCellId(cellId)) !== expected[cellId],
  );
  if (changedCellIds.length) {
    const error = new Error(
      `Runtime V2 command source snapshot changed: ${changedCellIds.join(', ')}`,
    );
    error.code = 'runtime_v2_command_superseded';
    error.retryable = false;
    error.details = { changedCellIds };
    throw error;
  }
}

export async function rebuildRuntimeV2WorkbookProjections(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeText(source.sheetId);
  const nodes = await RuntimeV2Nodes.find({
    'owner.tenantId': normalizeText(source.tenantId) || 'local',
    'owner.workspaceId':
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    'owner.workbookId': workbookId,
    ...(sheetId ? { 'owner.sheetId': sheetId } : {}),
  }).fetchAsync();
  const rebuilt = [];
  for (const node of nodes) {
    const operation = node.operationId
      ? await RuntimeV2Operations.findByIdAsync(node.operationId)
      : null;
    rebuilt.push(
      await upsertRuntimeReadModel({
        owner: node.owner,
        node,
        operation,
      }),
    );
  }
  await insertRuntimeEvent({
    owner: {
      tenantId: normalizeText(source.tenantId) || 'local',
      workspaceId:
        normalizeText(source.workspaceId) || `workbook:${workbookId}`,
      workbookId,
      sheetId: sheetId || '*',
      cellId: 'A1',
    },
    type: 'runtime_v2.projections_rebuilt',
    payload: {
      workbookId,
      sheetId,
      rebuiltCount: rebuilt.length,
    },
  });
  return {
    workbookId,
    sheetId,
    rebuiltCount: rebuilt.length,
    projections: rebuilt,
  };
}

async function executeRuntimeV2Command(command) {
  await assertRuntimeV2QueueExecutionAllowed({
    ...command.payload,
    queueFamily: command.queueFamily,
  });
  if (command.kind === 'continue_dependents') {
    await reserveRuntimeV2Quota({
      ...getRuntimeV2CommandOwner(command),
      reservationId: command.quotaReservationId || `quota-reservation:${command._id}`,
      category: command.queueFamily,
      operations: 1,
      estimatedCostMicros: 0,
    });
  }
  await assertRuntimeV2ComputeSnapshotCurrent(command);
  if (command.kind === 'compute_cells') {
    return computeRuntimeV2Cells({
      ...command.payload,
      cellIds: command.payload && command.payload.cellIds,
    });
  }
  if (command.kind === 'rebuild_workbook_projection') {
    return rebuildRuntimeV2WorkbookProjections(command.payload);
  }
  const registeredHandler = runtimeV2CommandHandlers.get(command.kind);
  if (registeredHandler) {
    return registeredHandler.execute(command);
  }
  const error = new Error(`Unsupported Runtime V2 command kind: ${command.kind}`);
  error.code = 'runtime_v2_unsupported_command_kind';
  error.retryable = false;
  throw error;
}

async function executeRuntimeV2CommandWithTimeout(command) {
  const timeoutMs = Math.max(
    1000,
    Number(command.timeoutMs) || RUNTIME_V2_DEFAULT_COMMAND_TIMEOUT_MS,
  );
  let timer = null;
  try {
    return await Promise.race([
      executeRuntimeV2Command(command),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(
            `Runtime V2 command timed out after ${timeoutMs}ms`,
          );
          error.code = 'runtime_v2_command_timeout';
          error.retryable = true;
          reject(error);
        }, timeoutMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildRuntimeV2ResultSummary(command, result) {
  if (command.kind === 'compute_cells') {
    return {
      workbookId: result.workbookId,
      sheetId: result.sheetId,
      requestedCellIds: result.requestedCellIds,
      executionOrder: result.executionOrder,
      states: result.cells.map((cell) => ({
        cellId: cell.owner.cellId,
        state: cell.node.state,
        outputVersion: cell.node.outputVersion || '',
      })),
    };
  }
  const registeredHandler = runtimeV2CommandHandlers.get(command.kind);
  if (
    registeredHandler &&
    typeof registeredHandler.summarize === 'function'
  ) {
    return registeredHandler.summarize(result, command);
  }
  return {
    workbookId: result.workbookId,
    sheetId: result.sheetId || '',
    rebuiltCount: Number(result.rebuiltCount) || 0,
  };
}

export async function processRuntimeV2Command(input, options = {}) {
  const commandId = normalizeId(
    typeof input === 'string' ? input : input && input.commandId,
    'commandId',
  );
  const command = await RuntimeV2Commands.findByIdAsync(commandId);
  if (!command) {
    throw new Error('Runtime V2 command not found');
  }
  if (command.state === RUNTIME_V2_COMMAND_STATES.COMPLETED) {
    return {
      command,
      result: command.result || null,
      reused: true,
    };
  }
  if (
    command.state === RUNTIME_V2_COMMAND_STATES.CANCELED ||
    command.state === RUNTIME_V2_COMMAND_STATES.DEAD_LETTERED
  ) {
    return {
      command,
      result: null,
      reused: true,
    };
  }
  const schemaError = validateRuntimeV2Command(command);
  if (schemaError) {
    const deadLettered = await deadLetterRuntimeV2Command(commandId, {
      actorId: 'schema-validator',
      reason: schemaError.code,
      errorRef: schemaError,
    });
    return {
      command: deadLettered.command,
      result: null,
      reused: false,
      schemaError,
    };
  }
  let activeCommand = command;
  if (command.state !== RUNTIME_V2_COMMAND_STATES.RUNNING) {
    activeCommand = await claimRuntimeV2CommandById(commandId, options);
    if (!activeCommand) {
      const latest = await RuntimeV2Commands.findByIdAsync(commandId);
      return {
        command: latest,
        result: latest && latest.result,
        reused: true,
      };
    }
  } else {
    const requestedWorkerId = normalizeText(options.workerId);
    if (!requestedWorkerId) {
      return { command, result: null, reused: true };
    }
    if (
      requestedWorkerId &&
      normalizeText(command.leaseOwner) !== requestedWorkerId
    ) {
      throw new Error('Runtime V2 command is leased by another worker');
    }
    if (
      command.leaseUntil &&
      new Date(command.leaseUntil).getTime() <= Date.now()
    ) {
      await recoverExpiredRuntimeV2Commands();
      activeCommand = await claimRuntimeV2CommandById(commandId, options);
      if (!activeCommand) {
        return {
          command: await RuntimeV2Commands.findByIdAsync(commandId),
          result: null,
          reused: true,
        };
      }
    }
  }
  const leaseMs = Math.max(1000, Number(options.leaseMs) || 30000);
  let heartbeatInFlight = null;
  const heartbeatTimer = setInterval(() => {
    if (heartbeatInFlight) return;
    heartbeatInFlight = heartbeatRuntimeV2Command(commandId, {
      workerId: activeCommand.leaseOwner,
      leaseMs,
    }).catch(() => null).finally(() => { heartbeatInFlight = null; });
  }, Math.max(250, Math.floor(leaseMs / 3)));
  heartbeatTimer.unref();
  try {
    const result = await executeRuntimeV2CommandWithTimeout(activeCommand);
    const completedAt = new Date();
    const resultSummary = buildRuntimeV2ResultSummary(activeCommand, result);
    const updateResult = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
      {
        _id: commandId,
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: activeCommand.leaseOwner,
        attemptCount: activeCommand.attemptCount,
      },
      {
        $set: {
          state: RUNTIME_V2_COMMAND_STATES.COMPLETED,
          result,
          resultSummary,
          leaseOwner: null,
          leaseUntil: null,
          heartbeatAt: completedAt,
          completedAt,
          updatedAt: completedAt,
          lastError: null,
        },
      },
      { returnDocument: 'after' },
    );
    const updated =
      updateResult && Object.prototype.hasOwnProperty.call(updateResult, 'value')
        ? updateResult.value
        : updateResult || null;
    if (!updated) {
      throw new Error('Runtime V2 command lease was lost before completion');
    }
    await recordRuntimeV2CommandAttempt(activeCommand, {
      state: 'completed',
      heartbeatAt: completedAt,
      finishedAt: completedAt,
      resultSummary,
    });
    await recordRuntimeV2CircuitSuccess(activeCommand);
    await commitRuntimeV2Quota({
      reservationId:
        activeCommand.quotaReservationId ||
        `quota-reservation:${activeCommand._id}`,
      actualCostMicros:
        Number(result && result.costMicros) ||
        Number(
          activeCommand.payload &&
            activeCommand.payload.estimatedCostMicros,
        ) ||
        0,
    });
    await releaseRuntimeV2ExecutionPermit(commandId, 'completed');
    await insertRuntimeEvent({
      owner: getRuntimeV2CommandOwner(activeCommand),
      type: 'runtime_v2.command_completed',
      payload: {
        commandId,
        kind: activeCommand.kind,
        executionOrder: result.executionOrder || [],
      },
    });
    return { command: updated, result, reused: false };
  } catch (error) {
    const failedAt = new Date();
    const errorRef = {
      code: normalizeText(error && error.code) || 'runtime_v2_command_failed',
      message: error && error.message ? String(error.message) : 'Runtime V2 command failed',
      details:
        error && error.details && typeof error.details === 'object'
          ? error.details
          : {},
    };
    const superseded = errorRef.code === 'runtime_v2_command_superseded';
    const retryable = !superseded && (!error || error.retryable !== false);
    const circuit = retryable
      ? await recordRuntimeV2CircuitFailure(activeCommand, errorRef)
      : null;
    const retryBudget = retryable
      ? await consumeRuntimeV2RetryBudget(activeCommand)
      : { allowed: false, consumed: 0, limit: 0 };
    const maxAttempts =
      Number(activeCommand.maxAttempts) || RUNTIME_V2_DEFAULT_MAX_ATTEMPTS;
    const canRetry =
      retryable &&
      retryBudget.allowed &&
      Number(activeCommand.attemptCount) < maxAttempts;
    const nextState = superseded
      ? RUNTIME_V2_COMMAND_STATES.CANCELED
      : canRetry
        ? RUNTIME_V2_COMMAND_STATES.QUEUED
        : RUNTIME_V2_COMMAND_STATES.DEAD_LETTERED;
    const retryDelayMs = canRetry
      ? Math.max(
          getRuntimeV2RetryDelayMs(activeCommand),
          Number(error && error.retryAfterMs) || 0,
          circuit && circuit.state === 'open' && circuit.openUntil
            ? Math.max(
                0,
                new Date(circuit.openUntil).getTime() - failedAt.getTime(),
              )
            : 0,
        )
      : 0;
    const notBeforeAt = new Date(failedAt.getTime() + retryDelayMs);
    const updateResult = await RuntimeV2Commands.rawCollection().findOneAndUpdate(
      {
        _id: commandId,
        state: RUNTIME_V2_COMMAND_STATES.RUNNING,
        leaseOwner: activeCommand.leaseOwner,
        attemptCount: activeCommand.attemptCount,
      },
      {
        $set: {
          state: nextState,
          leaseOwner: null,
          leaseUntil: null,
          heartbeatAt: failedAt,
          notBeforeAt,
          lastError: errorRef,
          failedAt,
          updatedAt: failedAt,
          ...(superseded
            ? {
                canceledReason: 'superseded_source_snapshot',
                canceledAt: failedAt,
              }
            : {}),
          ...(!superseded && !canRetry
            ? {
                deadLetterReason: retryable
                  ? retryBudget.allowed
                    ? 'attempts_exhausted'
                    : 'retry_budget_exhausted'
                  : 'non_retryable_failure',
                deadLetteredAt: failedAt,
              }
            : {}),
        },
      },
      { returnDocument: 'after' },
    );
    const updated =
      updateResult && Object.prototype.hasOwnProperty.call(updateResult, 'value')
        ? updateResult.value
        : updateResult || (await RuntimeV2Commands.findByIdAsync(commandId));
    if (canRetry && updated) {
      await requeueRuntimeV2OutboxForCommand(updated, {
        notBeforeAt,
        reason: errorRef.code,
      });
    }
    await recordRuntimeV2CommandAttempt(activeCommand, {
      state: superseded
        ? 'canceled'
        : canRetry
          ? 'retrying'
          : 'dead_lettered',
      heartbeatAt: failedAt,
      finishedAt: failedAt,
      errorRef,
      retryDelayMs,
      notBeforeAt,
      retryBudget,
    });
    await releaseRuntimeV2ExecutionPermit(
      commandId,
      superseded ? 'canceled' : canRetry ? 'retrying' : 'dead_lettered',
    );
    if (!canRetry) {
      await releaseRuntimeV2Quota({
        reservationId:
          activeCommand.quotaReservationId ||
          `quota-reservation:${activeCommand._id}`,
      });
    }
    await insertRuntimeEvent({
      owner: getRuntimeV2CommandOwner(activeCommand),
      type: superseded
        ? 'runtime_v2.command_canceled'
        : canRetry
          ? 'runtime_v2.command_retry_scheduled'
          : 'runtime_v2.command_dead_lettered',
      payload: {
        commandId,
        errorRef,
        retryable,
        retryDelayMs,
        notBeforeAt,
        retryBudget,
      },
    });
    return { command: updated, result: null, reused: false };
  } finally {
    clearInterval(heartbeatTimer);
    if (heartbeatInFlight) await heartbeatInFlight;
  }
}

export async function retryRuntimeV2Command(input, options = {}) {
  const commandId = normalizeId(
    typeof input === 'string' ? input : input && input.commandId,
    'commandId',
  );
  const command = await RuntimeV2Commands.findByIdAsync(commandId);
  if (!command) {
    throw new Error('Runtime V2 command not found');
  }
  if (command.state === RUNTIME_V2_COMMAND_STATES.COMPLETED) {
    return {
      command,
      retried: false,
      reason: 'completed',
    };
  }
  if (command.state === RUNTIME_V2_COMMAND_STATES.RUNNING) {
    return {
      command,
      retried: false,
      reason: 'running',
    };
  }
  const now = new Date();
  const delayMs = normalizeRuntimeV2DelayMs(options.delayMs);
  const retriedAt = now;
  const notBeforeAt = new Date(now.getTime() + delayMs);
  const reason = normalizeText(options.reason) || 'manual_retry';
  const quotaReservationId = `quota-reservation:${command._id}:retry:${hashValue({
    retriedAt: retriedAt.toISOString(),
    attemptCount: command.attemptCount,
    reason,
  })}`;
  const owner = getRuntimeV2CommandOwner(command);
  let updated = null;
  await runRuntimeV2SheetMutation(owner, async () => {
    await reserveRuntimeV2Quota({
      ...owner,
      reservationId: quotaReservationId,
      category: command.queueFamily,
      operations: 1,
      estimatedCostMicros:
        Number(command.payload && command.payload.estimatedCostMicros) || 0,
    });
    await RuntimeV2Commands.upsertAsync(
      { _id: commandId },
      {
        $set: {
          ...command,
          state: RUNTIME_V2_COMMAND_STATES.QUEUED,
          notBeforeAt,
          leaseOwner: null,
          leaseUntil: null,
          result: null,
          resultSummary: null,
          lastError: null,
          deadLetterReason: null,
          canceledReason: null,
          retryReason: reason,
          quotaReservationId,
          retriedAt,
          updatedAt: retriedAt,
        },
      },
    );
    updated = await RuntimeV2Commands.findByIdAsync(commandId);
    await requeueRuntimeV2OutboxForCommand(updated, {
      notBeforeAt,
      reason,
    });
    await insertRuntimeEvent({
      owner,
      type: 'runtime_v2.command_retried',
      payload: { commandId, reason, notBeforeAt },
    });
  });
  return {
    command: updated,
    retried: true,
    reason,
  };
}

export async function cancelRuntimeV2Command(input, options = {}) {
  const commandId = normalizeId(
    typeof input === 'string' ? input : input && input.commandId,
    'commandId',
  );
  const command = await RuntimeV2Commands.findByIdAsync(commandId);
  if (!command) {
    throw new Error('Runtime V2 command not found');
  }
  if (
    command.state === RUNTIME_V2_COMMAND_STATES.COMPLETED ||
    command.state === RUNTIME_V2_COMMAND_STATES.DEAD_LETTERED
  ) {
    return {
      command,
      canceled: false,
      reason: command.state,
    };
  }
  if (command.state === RUNTIME_V2_COMMAND_STATES.CANCELED) {
    return {
      command,
      canceled: false,
      reason: 'already_canceled',
    };
  }
  const canceledAt = new Date();
  const reason = normalizeText(options.reason) || 'manual_cancel';
  await RuntimeV2Commands.upsertAsync(
    { _id: commandId },
    {
      $set: {
        ...command,
        state: RUNTIME_V2_COMMAND_STATES.CANCELED,
        leaseOwner: null,
        leaseUntil: null,
        canceledReason: reason,
        canceledBy: normalizeText(options.actorId) || 'system',
        canceledAt,
        updatedAt: canceledAt,
      },
    },
  );
  const updated = await RuntimeV2Commands.findByIdAsync(commandId);
  await releaseRuntimeV2ExecutionPermit(commandId, 'canceled');
  await releaseRuntimeV2Quota({
    reservationId:
      command.quotaReservationId || `quota-reservation:${command._id}`,
  });
  await insertRuntimeEvent({
    owner: getRuntimeV2CommandOwner(command),
    type: 'runtime_v2.command_canceled',
    payload: { commandId, reason },
  });
  return {
    command: updated,
    canceled: true,
    reason,
  };
}

export async function deadLetterRuntimeV2Command(input, options = {}) {
  const commandId = normalizeId(
    typeof input === 'string' ? input : input && input.commandId,
    'commandId',
  );
  const command = await RuntimeV2Commands.findByIdAsync(commandId);
  if (!command) {
    throw new Error('Runtime V2 command not found');
  }
  if (command.state === RUNTIME_V2_COMMAND_STATES.COMPLETED) {
    return {
      command,
      deadLettered: false,
      reason: 'completed',
    };
  }
  if (command.state === RUNTIME_V2_COMMAND_STATES.DEAD_LETTERED) {
    return {
      command,
      deadLettered: false,
      reason: 'already_dead_lettered',
    };
  }
  const deadLetteredAt = new Date();
  const reason = normalizeText(options.reason) || 'manual_dead_letter';
  const errorRef =
    options.errorRef && typeof options.errorRef === 'object'
      ? options.errorRef
      : {
          code: 'runtime_v2_command_dead_lettered',
          message: reason,
        };
  await RuntimeV2Commands.upsertAsync(
    { _id: commandId },
    {
      $set: {
        ...command,
        state: RUNTIME_V2_COMMAND_STATES.DEAD_LETTERED,
        leaseOwner: null,
        leaseUntil: null,
        deadLetterReason: reason,
        lastError: errorRef,
        deadLetteredBy: normalizeText(options.actorId) || 'system',
        deadLetteredAt,
        updatedAt: deadLetteredAt,
      },
    },
  );
  const updated = await RuntimeV2Commands.findByIdAsync(commandId);
  await releaseRuntimeV2ExecutionPermit(commandId, 'dead_lettered');
  await releaseRuntimeV2Quota({
    reservationId:
      command.quotaReservationId || `quota-reservation:${command._id}`,
  });
  await insertRuntimeEvent({
    owner: getRuntimeV2CommandOwner(command),
    type: 'runtime_v2.command_dead_lettered',
    payload: { commandId, reason, errorRef },
  });
  return {
    command: updated,
    deadLettered: true,
    reason,
  };
}

export async function processNextRuntimeV2Command(options = {}) {
  await dispatchNextRuntimeV2OutboxMessage({
    workerId: `${normalizeText(options.workerId) || 'runtime-v2-worker'}:outbox`,
    leaseMs: options.leaseMs,
  });
  const command = await claimNextRuntimeV2Command(options);
  if (!command) {
    return {
      command: null,
      result: null,
      reused: false,
    };
  }
  return processRuntimeV2Command(command._id, {
    workerId: command.leaseOwner || options.workerId,
    leaseMs: options.leaseMs,
  });
}

export async function readRuntimeV2CellProjection(input) {
  const owner = normalizeRuntimeV2CellOwner(input);
  return RuntimeV2ReadModels.findByIdAsync(buildReadModelId(owner));
}

export async function readRuntimeV2CellProjections(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeId(source.workbookId, 'workbookId');
  const sheetId = normalizeId(source.sheetId, 'sheetId');
  const tenantId = normalizeText(source.tenantId) || 'local';
  const workspaceId = normalizeText(source.workspaceId) || `workbook:${workbookId}`;
  const cellIds = normalizeRuntimeV2CellIds(source);
  if (!cellIds.length) {
    throw new Error('At least one cell id or range is required');
  }
  const projections = await RuntimeV2ReadModels.find(
    {
      _id: {
        $in: cellIds.map((cellId) =>
          buildReadModelId({
            tenantId,
            workspaceId,
            workbookId,
            sheetId,
            cellId,
          }),
        ),
      },
    },
  ).fetchAsync();
  const byCellId = new Map(
    projections.map((projection) => [
      normalizeCellId(projection && projection.owner && projection.owner.cellId),
      projection,
    ]),
  );
  return {
    workbookId,
    sheetId,
    cellIds,
    projections: cellIds.map((cellId) => byCellId.get(cellId) || {
      ownerType: 'workbook-cell',
      owner: { tenantId, workspaceId, workbookId, sheetId, cellId },
      state: 'missing',
      outputRef: null,
      errorRef: null,
    }),
  };
}

export async function listRuntimeV2OwnerTimeline(input, options = {}) {
  const owner = normalizeRuntimeV2CellOwner(input);
  const nodeId = buildNodeId(owner);
  const limit = Math.min(200, Math.max(1, Math.floor(Number(options.limit) || 100)));
  const [operations, events, ownerCommands] = await Promise.all([
    RuntimeV2Operations.find({ nodeId }, { sort: { updatedAt: -1 }, limit }).fetchAsync(),
    RuntimeV2Events.find({ owner }, { sort: { createdAt: -1 }, limit }).fetchAsync(),
    RuntimeV2Commands.find(
      {
        'payload.tenantId': owner.tenantId,
        'payload.workspaceId': owner.workspaceId,
        'payload.workbookId': owner.workbookId,
        'payload.sheetId': owner.sheetId,
      },
      { sort: { updatedAt: -1 }, limit },
    ).fetchAsync(),
  ]);
  return {
    owner,
    commands: ownerCommands.filter((command) =>
      Array.isArray(command && command.payload && command.payload.cellIds) &&
      command.payload.cellIds.includes(owner.cellId),
    ),
    operations,
    events,
  };
}

export async function listRuntimeV2RealtimeEvents(input, options = {}) {
  const owner = normalizeRuntimeV2CellOwner(input);
  const limit = Math.min(200, Math.max(1, Math.floor(Number(options.limit) || 100)));
  const afterCursor = parseRuntimeV2EventCursor(options.after || options.cursor);
  const query = afterCursor
    ? {
        owner,
        createdAt: { $gte: afterCursor.createdAt },
      }
    : { owner };
  const rows = await RuntimeV2Events.find(
    query,
    { sort: { createdAt: 1, _id: 1 }, limit: limit + 1 },
  ).fetchAsync();
  const filtered = rows
    .filter((event) => compareRuntimeV2EventCursor(event, afterCursor) > 0)
    .slice(0, limit + 1);
  const visible = filtered.slice(0, limit);
  const projection = await readRuntimeV2CellProjection(owner);
  const events = visible.map((event) =>
    buildRuntimeV2RealtimeEnvelope(event, projection),
  );
  const lastEvent = events[events.length - 1] || null;
  return {
    owner,
    events,
    cursor: lastEvent ? lastEvent.cursor : (afterCursor && afterCursor.raw) || '',
    hasMore: filtered.length > limit,
    recovery: {
      rule: 'If a client detects a missing cursor or stale projection, refetch the projection snapshot. This feed does not repair or advance runtime state.',
      projectionEndpoint:
        `/api/v2/projections/workbooks/${encodeURIComponent(owner.workbookId)}` +
        `/sheets/${encodeURIComponent(owner.sheetId)}` +
        `/cells/${encodeURIComponent(owner.cellId)}`,
    },
  };
}

export async function resetRuntimeV2TestState() {
  await Promise.all([
    resetRuntimeV2AITransportTestState(),
    RuntimeV2AuthoringCells.removeAsync({}),
    RuntimeV2Nodes.removeAsync({}),
    RuntimeV2Edges.removeAsync({}),
    RuntimeV2Operations.removeAsync({}),
    RuntimeV2Commands.removeAsync({}),
    RuntimeV2Events.removeAsync({}),
    RuntimeV2ReadModels.removeAsync({}),
    RuntimeV2ProjectionSequences.removeAsync({}),
    RuntimeV2SpillGroups.removeAsync({}),
    RuntimeV2Outbox.removeAsync({}),
    RuntimeV2CommandAttempts.removeAsync({}),
    RuntimeV2Rollouts.removeAsync({}),
    RuntimeV2QuotaPolicies.removeAsync({}),
    RuntimeV2QuotaUsage.removeAsync({}),
    RuntimeV2QuotaReservations.removeAsync({}),
    RuntimeV2CostEvents.removeAsync({}),
    resetRuntimeV2GovernorTestState(),
    ...[...runtimeV2ResetHooks].map((hook) => hook()),
  ]);
}
