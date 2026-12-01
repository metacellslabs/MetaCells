import { getAIResultMode } from '../../../lib/ai-formula.js';
import { fetchWithAppAuth } from '../../../../lib/auth-client.js';

const RUNTIME_V2_API_PREFIX = '/api/v2';
const RUNTIME_V2_TERMINAL_STATES = new Set([
  'completed',
  'failed',
  'canceled',
  'dead_lettered',
]);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeCellId(value) {
  return normalizeText(value).toUpperCase();
}

function getWorkbookSheet(workbook, sheetId) {
  const source = workbook && typeof workbook === 'object' ? workbook : null;
  const sheets =
    source && source.sheets && typeof source.sheets === 'object'
      ? source.sheets
      : {};
  return sheets[normalizeText(sheetId)] || null;
}

function getSheetCells(workbook, sheetId) {
  const sheet = getWorkbookSheet(workbook, sheetId);
  return sheet && sheet.cells && typeof sheet.cells === 'object'
    ? sheet.cells
    : {};
}

function inferSourceType(cell) {
  const source = String(cell && cell.source != null ? cell.source : '');
  const resultMode = getAIResultMode(
    source,
    cell && cell.meta && typeof cell.meta === 'object' ? cell.meta : null,
  );
  if (resultMode === 'list') return 'ai-list';
  if (resultMode === 'table') return 'ai-table';
  if (resultMode === 'value') return 'ai-value';
  const expression = normalizeText(source).replace(/^=/, '');
  if (/\b(?:listAI|VECLOOKUPS)\s*\(/i.test(expression)) return 'ai-list';
  if (/\btableAI\s*\(/i.test(expression)) return 'ai-table';
  if (/\b(?:ASK|askAI)\s*\(/i.test(expression)) return 'ai-value';
  return normalizeText(source).startsWith('=') ? 'formula' : 'raw';
}

function buildAIMetadata(cell) {
  const ai =
    cell && cell.meta && cell.meta.ai && typeof cell.meta.ai === 'object'
      ? cell.meta.ai
      : {};
  const providerOverride =
    ai.providerOverride && typeof ai.providerOverride === 'object'
      ? ai.providerOverride
      : {};
  return {
    providerId: normalizeText(ai.providerId || providerOverride.providerId),
    modelId: normalizeText(ai.modelId || providerOverride.modelId),
    systemPrompt: normalizeText(ai.systemPrompt),
    outputFormat: normalizeText(ai.outputFormat) || 'text',
  };
}

function parseCellPosition(cellId) {
  const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(normalizeCellId(cellId));
  if (!match) return { row: Number.MAX_SAFE_INTEGER, column: Number.MAX_SAFE_INTEGER };
  let column = 0;
  for (const character of match[1]) {
    column = column * 26 + character.charCodeAt(0) - 64;
  }
  return { row: Number(match[2]), column };
}

function compareCellIds(left, right) {
  const leftPosition = parseCellPosition(left);
  const rightPosition = parseCellPosition(right);
  if (leftPosition.row !== rightPosition.row) {
    return leftPosition.row - rightPosition.row;
  }
  if (leftPosition.column !== rightPosition.column) {
    return leftPosition.column - rightPosition.column;
  }
  return normalizeCellId(left).localeCompare(normalizeCellId(right));
}

function cloneJson(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function buildRuntimeV2Error(payload, response) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const details =
    source.error && typeof source.error === 'object' ? source.error : source;
  const error = new Error(
    normalizeText(details.message) ||
      `Runtime V2 request failed with HTTP ${Number(response && response.status) || 0}`,
  );
  error.code = normalizeText(details.code) || 'runtime_v2_request_failed';
  error.statusCode = Number(response && response.status) || 0;
  error.details = details.details || null;
  return error;
}

async function requestRuntimeV2(path, options = {}) {
  const response = await fetchWithAppAuth(`${RUNTIME_V2_API_PREFIX}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw buildRuntimeV2Error(payload, response);
  }
  return payload;
}

function wait(delayMs) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, delayMs);
  });
}

export function isRuntimeV2ExecutionRollout(rollout) {
  const source = rollout && typeof rollout === 'object' ? rollout : {};
  const mode = normalizeText(source.mode).toLowerCase();
  return (
    (mode === 'v2-only' ||
      (source.source === 'stored' && mode === 'execution')) &&
    source.killSwitch !== true
  );
}

export function collectRuntimeV2AuthoringCells(workbook, sheetId) {
  const cells = getSheetCells(workbook, sheetId);
  return Object.entries(cells)
    .map(([cellId, value]) => {
      const cell = value && typeof value === 'object' ? value : {};
      const source = String(Reflect.get(cell, 'source') ?? '');
      if (!source && !cell.meta) return null;
      if (normalizeText(cell.generatedBy)) return null;
      const sourceType = inferSourceType(cell);
      return {
        cellId: normalizeCellId(cellId),
        source,
        sourceType,
        ...(sourceType.startsWith('ai-') ? { ai: buildAIMetadata(cell) } : {}),
      };
    })
    .filter(Boolean)
    .sort((left, right) => compareCellIds(left.cellId, right.cellId));
}

export function applyRuntimeV2PatchToWorkbook(
  workbook,
  sheetId,
  cellPatchBySheet,
  options = {},
) {
  const nextWorkbook = cloneJson(workbook || {});
  const cells = getSheetCells(nextWorkbook, sheetId);
  const patch =
    cellPatchBySheet &&
    cellPatchBySheet[sheetId] &&
    typeof cellPatchBySheet[sheetId] === 'object'
      ? cellPatchBySheet[sheetId]
      : {};
  const markMissing = options.markMissing !== false;

  for (const [rawCellId, value] of Object.entries(cells)) {
    const cellId = normalizeCellId(rawCellId);
    const cell = value && typeof value === 'object' ? value : {};
    if (normalizeText(cell.generatedBy)) continue;
    if (patch[cellId] && typeof patch[cellId] === 'object') {
      Object.assign(cell, patch[cellId]);
      continue;
    }
    if (!markMissing || (!normalizeText(cell.source) && !cell.meta)) continue;
    Object.assign(cell, {
      value: '',
      displayValue: 'Waiting for Runtime V2 projection',
      displayShort: 'Waiting for Runtime V2 projection',
      state: 'stale',
      error: '',
      runtimeV2: {
        state: 'missing',
      },
    });
  }

  for (const [rawCellId, cellPatch] of Object.entries(patch)) {
    const cellId = normalizeCellId(rawCellId);
    if (!cells[cellId]) {
      cells[cellId] = {
        source: '',
        sourceType: 'raw',
        ...cellPatch,
      };
    }
  }
  return nextWorkbook;
}

export async function loadRuntimeV2SheetDocument(sheetData) {
  const sheet = sheetData && typeof sheetData === 'object' ? sheetData : null;
  const workbookId = normalizeText(sheet && (sheet._id || sheet.sheetId));
  if (!sheet || !workbookId) return sheetData;
  const rolloutPayload = await requestRuntimeV2(
    `/runtime/workbooks/${encodeURIComponent(workbookId)}/rollout`,
  );
  const rollout = rolloutPayload.rollout || null;
  if (
    normalizeText(rollout && rollout.mode).toLowerCase() === 'v2-only' &&
    rollout &&
    rollout.killSwitch === true
  ) {
    const error = new Error(
      'Runtime V2 is the only authority for this workbook and is currently disabled.',
    );
    error.code = 'runtime_v2_only_unavailable';
    error.details = { workbookId, rollout };
    throw error;
  }
  if (!isRuntimeV2ExecutionRollout(rollout)) {
    return {
      ...sheet,
      runtimeAuthority: 'legacy',
      runtimeV2Rollout: rollout,
    };
  }
  const workbook =
    sheet.workbook && typeof sheet.workbook === 'object' ? sheet.workbook : {};
  const sheetIds =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? Object.keys(workbook.sheets)
      : [];
  let nextWorkbook = workbook;
  for (const sheetId of sheetIds) {
    if (normalizeText(rollout && rollout.mode).toLowerCase() === 'v2-only') {
      const authoringCells = collectRuntimeV2AuthoringCells(workbook, sheetId);
      if (authoringCells.length) {
        await writeRuntimeV2AuthoringCells(
          workbookId,
          sheetId,
          authoringCells,
        );
      }
    }
    const patchPayload = await requestRuntimeV2(
      `/projections/workbooks/${encodeURIComponent(workbookId)}` +
        `/sheets/${encodeURIComponent(sheetId)}/patch`,
    );
    nextWorkbook = applyRuntimeV2PatchToWorkbook(
      nextWorkbook,
      sheetId,
      patchPayload.cellPatchBySheet,
      { markMissing: true },
    );
  }
  return {
    ...sheet,
    workbook: nextWorkbook,
    runtimeAuthority: 'v2',
    runtimeV2Rollout: rollout,
  };
}

export async function readRuntimeV2WorkbookPatch(workbookId, sheetId) {
  return requestRuntimeV2(
    `/projections/workbooks/${encodeURIComponent(workbookId)}` +
      `/sheets/${encodeURIComponent(sheetId)}/patch`,
  );
}

export async function writeRuntimeV2AuthoringCells(
  workbookId,
  sheetId,
  cells,
) {
  return requestRuntimeV2(
    `/authoring/workbooks/${encodeURIComponent(workbookId)}` +
      `/sheets/${encodeURIComponent(sheetId)}/cells`,
    {
      method: 'PUT',
      body: JSON.stringify({ cells }),
    },
  );
}

export async function computeRuntimeV2Cell(workbookId, sheetId, cellId) {
  return requestRuntimeV2(
    `/runtime/workbooks/${encodeURIComponent(workbookId)}` +
      `/sheets/${encodeURIComponent(sheetId)}` +
      `/cells/${encodeURIComponent(normalizeCellId(cellId))}/compute`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function readRuntimeV2CellProjection(
  workbookId,
  sheetId,
  cellId,
) {
  return requestRuntimeV2(
    `/projections/workbooks/${encodeURIComponent(workbookId)}` +
      `/sheets/${encodeURIComponent(sheetId)}` +
      `/cells/${encodeURIComponent(normalizeCellId(cellId))}`,
  );
}

export async function waitForRuntimeV2CellTerminal(
  workbookId,
  sheetId,
  cellId,
  options = {},
) {
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 120000);
  const pollMs = Math.max(100, Number(options.pollMs) || 300);
  const startedAt = Date.now();
  let latest = null;
  while (Date.now() - startedAt < timeoutMs) {
    latest = await readRuntimeV2CellProjection(workbookId, sheetId, cellId);
    const state = normalizeText(latest && latest.projection && latest.projection.state);
    if (RUNTIME_V2_TERMINAL_STATES.has(state)) return latest;
    await wait(pollMs);
  }
  const error = new Error(
    `Runtime V2 cell ${normalizeCellId(cellId)} did not settle before timeout`,
  );
  error.code = 'runtime_v2_projection_timeout';
  error.details = latest;
  throw error;
}

export async function runRuntimeV2WorkbookCompute({
  workbookId,
  sheetId,
  workbook,
  cellIds,
  onPatch,
}) {
  const authoringCells = collectRuntimeV2AuthoringCells(workbook, sheetId);
  if (!authoringCells.length) {
    return readRuntimeV2WorkbookPatch(workbookId, sheetId);
  }
  await writeRuntimeV2AuthoringCells(workbookId, sheetId, authoringCells);
  const available = new Set(authoringCells.map((cell) => cell.cellId));
  const requested = Array.isArray(cellIds) && cellIds.length
    ? cellIds.map(normalizeCellId).filter((cellId) => available.has(cellId))
    : authoringCells.map((cell) => cell.cellId);
  const requestedCellIds = [...new Set(requested)];
  if (!requestedCellIds.length) return readRuntimeV2WorkbookPatch(workbookId, sheetId);
  await requestRuntimeV2(
    `/runtime/workbooks/${encodeURIComponent(workbookId)}` +
      `/sheets/${encodeURIComponent(sheetId)}/compute`,
    { method: 'POST', body: JSON.stringify({ cellIds: requestedCellIds }) },
  );
  const initialPatch = await readRuntimeV2WorkbookPatch(workbookId, sheetId);
  if (typeof onPatch === 'function') await onPatch(initialPatch);

  // All work is already durable. These reads update the UI only; disconnecting
  // this client cannot interrupt scheduling of downstream cells.
  for (const cellId of requestedCellIds) {
    await waitForRuntimeV2CellTerminal(workbookId, sheetId, cellId);
    const patch = await readRuntimeV2WorkbookPatch(workbookId, sheetId);
    if (typeof onPatch === 'function') await onPatch(patch);
  }
  return readRuntimeV2WorkbookPatch(workbookId, sheetId);
}

export const __testing = {
  compareCellIds,
  inferSourceType,
};
