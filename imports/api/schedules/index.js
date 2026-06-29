import { defineModel } from '../../../lib/orm.js';
import { Match, check } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import {
  computeCellScheduleNextRun,
  normalizeCellSchedule,
} from '../../lib/cell-schedule.js';
import {
  JOB_STATUS,
  Jobs,
  registerJobHandler,
  enqueueDurableJob,
} from '../jobs/index.js';
import {
  ensureActionRequest,
  registerActionRequestResolutionHandler,
} from '../actions/index.js';
import { enqueueAIChatRequest } from '../ai/index.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { Sheets, applyRuntimeWorkbookMutation } from '../sheets/index.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import {
  cloneCellRecordWithRuntimeDisplayPatch,
  getCellRuntimeValueText,
  getCellSourceText,
  getWorkbookCellRecord,
} from '../sheets/cell-record-helpers.js';
import { setWorkbookCellRecord } from '../sheets/cell-snapshot-facade.js';
import {
  buildCellRunToken,
  checkCellRunTokenForWorkbook,
} from '../sheets/cell-run-token.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../sheets/runtime-workbook-merge.js';
import {
  ACTION_REQUEST_STATUSES,
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  SCHEDULE_RUN_STATUSES,
  SCHEDULE_STATUSES,
  VIRTUAL_FORMULA_RUN_STATUSES,
  getCellStatusName,
  isRuntimeInvocationPending,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../lib/cell-state.js';
import { buildCellRuntimePatch } from '../../lib/runtime-results.js';
import { getActiveChannelPayloadMap } from '../channels/runtime-state.js';
import { hydrateWorkbookAttachmentArtifacts, stripWorkbookAttachmentInlineData } from '../artifacts/index.js';
import { computeSheetSnapshot } from '../sheets/server/compute.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import { StorageService } from '../../engine/storage-service.js';
import { WorkbookStorageAdapter } from '../../engine/server-workbook-storage-adapter.js';
import {
  ensureRuntimeVirtualFormulaRun,
  getVirtualFormulaRunProjectedResultPatch,
  loadInstalledVirtualFormulaDefinitions,
} from '../virtual-formulas/index.js';
import { resolveChannelFormulaInvocation } from '../channels/formula-runtime.js';
import { resolveShortlinkFormulaInvocation } from '../shortlinks/formula-runtime.js';

export const CellSchedules = defineModel('cell_schedules');
export const ScheduledInvocations = defineModel('scheduled_invocations');
export const ScheduledRuns = defineModel('scheduled_runs');
const SERVER_SIDE_SCHEDULES_ENABLED = /^(1|true|yes|on)$/i.test(
  String(process.env.METACELLS_ENABLE_SERVER_SCHEDULES || '').trim(),
);

export function areServerSideSchedulesEnabled() {
  return SERVER_SIDE_SCHEDULES_ENABLED;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeScheduleStatus(value) {
  const status = normalizeText(value).toLowerCase();
  if (status === SCHEDULE_STATUSES.PAUSED || status === SCHEDULE_STATUSES.DISABLED) return status;
  return SCHEDULE_STATUSES.ACTIVE;
}

function scheduleDocId(sheetDocumentId, sheetId, cellId) {
  return `${String(sheetDocumentId || '')}:${String(sheetId || '')}:${String(cellId || '').toUpperCase()}`;
}

function scheduledInvocationIdForCell(sheetDocumentId, sheetId, cellId) {
  return `cell:${scheduleDocId(sheetDocumentId, sheetId, cellId)}`;
}

function scheduledRunDocId(scheduleId, dueAtValue) {
  const dueAt =
    dueAtValue instanceof Date ? dueAtValue : new Date(dueAtValue || Date.now());
  return `${String(scheduleId || '')}:${dueAt.toISOString()}`;
}

function buildCellOwnerSelector(sheetDocumentId, sheetId, cellId) {
  return {
    scope: 'cell-evaluation',
    sheetDocumentId: String(sheetDocumentId || ''),
    sheetId: String(sheetId || ''),
    cellId: String(cellId || '').toUpperCase(),
  };
}

function publishSchedulesEvent(type, payload = {}) {
  const source = isPlainObject(payload) ? payload : {};
  return publishServerEvent({
    type,
    scope: 'schedules',
    sheetId: normalizeText(source.sheetId),
    payload: {
      scheduleId: normalizeText(source.scheduleId),
      runId: normalizeText(source.runId),
      sheetDocumentId: normalizeText(source.sheetDocumentId),
      sheetId: normalizeText(source.sheetId),
      cellId: normalizeText(source.cellId).toUpperCase(),
      status: normalizeText(source.status),
      nextRunAt: source.nextRunAt || null,
      action: normalizeText(source.action),
      reason: normalizeText(source.reason),
    },
  });
}

function mergeRuntimeWorkbook(documentWorkbookValue, runtimeWorkbookValue) {
  return mergeRuntimeWorkbookIntoDocumentWorkbook(
    documentWorkbookValue,
    runtimeWorkbookValue,
  );
}

function findSheetTab(workbook, sheetId) {
  const target = normalizeText(sheetId);
  if (!target) return null;
  const tabs = Array.isArray(workbook && workbook.tabs) ? workbook.tabs : [];
  for (let index = 0; index < tabs.length; index += 1) {
    const tab = tabs[index];
    if (normalizeText(tab && tab.id) === target) return tab;
  }
  return null;
}

function findSheetNameById(workbook, sheetId) {
  const tab = findSheetTab(workbook, sheetId);
  return normalizeText(tab && tab.name);
}

function listWorkbookCells(workbook) {
  const normalizedWorkbook = decodeWorkbookDocument(workbook || {});
  const items = [];
  Object.keys(normalizedWorkbook.sheets || {}).forEach((sheetId) => {
    const cells =
      normalizedWorkbook.sheets[sheetId] &&
      normalizedWorkbook.sheets[sheetId].cells &&
      typeof normalizedWorkbook.sheets[sheetId].cells === 'object'
        ? normalizedWorkbook.sheets[sheetId].cells
        : {};
    Object.keys(cells).forEach((cellId) => {
      const cell = cells[cellId];
      if (!isPlainObject(cell)) return;
      items.push({
        sheetId,
        cellId: String(cellId).toUpperCase(),
        cell,
      });
    });
  });
  return items;
}

function splitFormulaArgumentList(text) {
  const source = String(text == null ? '' : text);
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = '';

  for (let index = 0; index < source.length; index += 1) {
    const ch = source.charAt(index);
    const prev = index > 0 ? source.charAt(index - 1) : '';
    if (quote) {
      current += ch;
      if (ch === quote && prev !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth -= 1;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  parts.push(current);
  return parts;
}

function parseQuotedStringLiteral(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (
    (raw.charAt(0) === '"' && raw.charAt(raw.length - 1) === '"') ||
    (raw.charAt(0) === "'" && raw.charAt(raw.length - 1) === "'")
  ) {
    try {
      if (raw.charAt(0) === '"') return JSON.parse(raw);
    } catch (_error) {}
    return raw.slice(1, -1);
  }
  return raw;
}

function parseBooleanFlag(rawValue, defaultValue = true) {
  const normalized = parseQuotedStringLiteral(rawValue).trim().toLowerCase();
  if (!normalized) return defaultValue;
  return !['false', '0', 'no', 'off'].includes(normalized);
}

function formatNextRunText(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return 'No future runs scheduled';
  }
  return `Next run on ${date.toLocaleString()}`;
}

function stripMarkdownCodeFence(text) {
  const source = String(text == null ? '' : text).trim();
  if (!source) return '';
  const fencedMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(source);
  return fencedMatch ? String(fencedMatch[1] || '').trim() : source;
}

function parseScheduleSpecFromAIResponse(text) {
  const source = stripMarkdownCodeFence(text);
  if (!source) return null;
  try {
    const parsed = JSON.parse(source);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function normalizeRunAtWhenSpec(rawArg) {
  const text = parseQuotedStringLiteral(rawArg);
  if (!text) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return {
    kind: 'once',
    datetime: parsed.toISOString(),
  };
}

function resolveRunAtTargetArg(sheetId, rawArg) {
  const text = String(rawArg == null ? '' : rawArg).trim();
  if (!text) return null;
  const sheetCellMatch = /^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$/i.exec(
    text,
  );
  if (sheetCellMatch) {
    return {
      kind: 'source_cell_ref',
      sheetName: String(sheetCellMatch[1] || sheetCellMatch[2] || '').trim(),
      sheetId: '',
      cellId: String(sheetCellMatch[3] || '').toUpperCase(),
      source: '',
    };
  }
  const localCellMatch = /^@([A-Za-z]+[0-9]+)$/i.exec(text);
  if (localCellMatch) {
    return {
      kind: 'source_cell_ref',
      sheetName: '',
      sheetId: String(sheetId || ''),
      cellId: String(localCellMatch[1] || '').toUpperCase(),
      source: '',
    };
  }
  return {
    kind: 'inline_source',
    sheetName: '',
    sheetId: String(sheetId || ''),
    cellId: '',
    source: text.replace(/^=\s*/, ''),
  };
}

function resolveRunAtTargetForWorkbook(workbook, ownerSheetId, rawArg) {
  const target = resolveRunAtTargetArg(ownerSheetId, rawArg);
  if (!target) return null;
  if (target.kind !== 'source_cell_ref') return target;
  const sheetName = String(target.sheetName || '').trim();
  const resolvedSheetId = sheetName
    ? (Array.isArray(workbook && workbook.tabs) ? workbook.tabs : []).find((tab) => {
        return (
          tab &&
          String(tab.type || 'sheet') === 'sheet' &&
          String(tab.name || '').trim().toLowerCase() === sheetName.toLowerCase()
        );
      })?.id || ''
    : String(target.sheetId || ownerSheetId || '');
  if (!resolvedSheetId || !target.cellId) return null;
  const cell = getWorkbookCellRecord(workbook, resolvedSheetId, target.cellId);
  return {
    kind: 'source_cell_ref',
    sheetName: sheetName || findSheetNameById(workbook, resolvedSheetId),
    sheetId: resolvedSheetId,
    cellId: target.cellId,
    source: getCellSourceText(cell),
  };
}

function buildRunAtInvocationDoc(sheetDocumentId, workbook, sheetId, cellId, cell) {
  const source = getCellSourceText(cell).trim();
  const match = /^=\s*RUN_AT\s*\(([\s\S]*)\)\s*$/i.exec(source);
  if (!match) return null;
  const args = splitFormulaArgumentList(String(match[1] || ''));
  if (args.length < 2) return null;
  const scheduleSpec = normalizeRunAtWhenSpec(args[0]);
  const target = resolveRunAtTargetForWorkbook(workbook, sheetId, args[1]);
  if (!scheduleSpec || !target) return null;
  const normalizedSchedule = normalizeCellSchedule(scheduleSpec);
  if (!normalizedSchedule) return null;
  const withConfirmationRaw =
    args.length >= 3 ? parseQuotedStringLiteral(args[2]).trim().toLowerCase() : '';
  const withConfirmation = withConfirmationRaw
    ? !['false', '0', 'no', 'off'].includes(withConfirmationRaw)
    : true;
  const now = new Date();
  return {
    _id: scheduledInvocationIdForCell(sheetDocumentId, sheetId, cellId),
    ...buildCellOwnerSelector(sheetDocumentId, sheetId, cellId),
    sheetName: findSheetNameById(workbook, sheetId),
    registrationKind: 'formula-run-at',
    formulaName: 'RUN_AT',
    scheduleInput: {
      kind: 'datetime',
      raw: parseQuotedStringLiteral(args[0]),
    },
    scheduleSpec: normalizedSchedule,
    target,
    withConfirmation,
    timezone: String(normalizedSchedule.timezone || '').trim(),
    status: SCHEDULE_STATUSES.ACTIVE,
    nextRunAt: computeCellScheduleNextRun(normalizedSchedule, now),
    lastRunAt: null,
    lastRunId: '',
    lastKnownSource: getCellSourceText(cell),
    lastKnownValue: getCellRuntimeValueText(cell),
    updatedAt: now,
  };
}

function parseRunOnRegistration(workbook, sheetId, cell) {
  const source = getCellSourceText(cell).trim();
  const match = /^=\s*RUN_ON\s*\(([\s\S]*)\)\s*$/i.exec(source);
  if (!match) return null;
  const args = splitFormulaArgumentList(String(match[1] || ''));
  if (args.length < 2) return null;
  const description = parseQuotedStringLiteral(args[0]);
  const target = resolveRunAtTargetForWorkbook(workbook, sheetId, args[1]);
  if (!description || !target) return null;
  return {
    description,
    target,
    withConfirmation: args.length >= 3 ? parseBooleanFlag(args[2], true) : true,
  };
}

function buildRunOnSystemPrompt(context = {}) {
  const nowIso = String(context.nowIso || '').trim();
  const timezone = String(context.timezone || '').trim() || 'UTC';
  return [
    'Convert a natural-language schedule description into one JSON object.',
    'Return JSON only. No markdown. No explanation.',
    'Allowed output kinds:',
    '- {"kind":"once","datetime":"ISO-8601 datetime"}',
    '- {"kind":"daily","time":"HH:MM","timezone":"IANA timezone optional"}',
    '- {"kind":"weekly","time":"HH:MM","daysOfWeek":[0-6],"timezone":"IANA timezone optional"}',
    '- {"kind":"monthly","time":"HH:MM","dayOfMonth":1-31,"timezone":"IANA timezone optional"}',
    '- {"kind":"interval","intervalMinutes":integer}',
    '- {"kind":"cron","cron":"five-field cron expression","timezone":"IANA timezone optional"}',
    '- {"error":"reason"} if the description is ambiguous or cannot be normalized safely.',
    'Interpret weekdays with Sunday=0, Monday=1, ..., Saturday=6.',
    'Prefer structured kinds over cron when possible.',
    'Use timezone-aware interpretation.',
    `Reference timezone: ${timezone}.`,
    nowIso ? `Reference current time: ${nowIso}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function normalizeRunOnDescriptionToScheduleSpec(description, queueMeta = {}) {
  const now = new Date();
  const timezone =
    String(Intl.DateTimeFormat().resolvedOptions().timeZone || '').trim() || 'UTC';
  const responseText = await enqueueAIChatRequest(
    [
      {
        role: 'system',
        content: buildRunOnSystemPrompt({
          timezone,
          nowIso: now.toISOString(),
        }),
      },
      {
        role: 'user',
        content: JSON.stringify({
          description: String(description || ''),
        }),
      },
    ],
    {
      ...queueMeta,
      formulaKind: 'schedule-normalize',
    },
    { timeoutMs: 180_000 },
  );
  const parsed = parseScheduleSpecFromAIResponse(responseText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Schedule description normalization did not return valid JSON');
  }
  if (String(parsed.error || '').trim()) {
    throw new Error(String(parsed.error || '').trim());
  }
  const normalizedSchedule = normalizeCellSchedule(parsed);
  if (!normalizedSchedule) {
    throw new Error('Schedule description normalization returned an unsupported schedule');
  }
  return normalizedSchedule;
}

function buildRunOnInvocationDoc(
  sheetDocumentId,
  workbook,
  sheetId,
  cellId,
  registration,
  normalizedSchedule,
  cell,
) {
  if (!registration || !normalizedSchedule) return null;
  const now = new Date();
  return {
    _id: scheduledInvocationIdForCell(sheetDocumentId, sheetId, cellId),
    ...buildCellOwnerSelector(sheetDocumentId, sheetId, cellId),
    sheetName: findSheetNameById(workbook, sheetId),
    registrationKind: 'formula-run-on',
    formulaName: 'RUN_ON',
    scheduleInput: {
      kind: 'description',
      raw: String(registration.description || ''),
    },
    scheduleSpec: normalizedSchedule,
    target: registration.target || null,
    cellRunToken: buildCellRunToken({
      sheetDocumentId,
      workbook,
      activeSheetId: sheetId,
      sourceCellId: cellId,
    }),
    withConfirmation: registration.withConfirmation !== false,
    timezone: String(normalizedSchedule.timezone || '').trim(),
    status: SCHEDULE_STATUSES.ACTIVE,
    nextRunAt: computeCellScheduleNextRun(normalizedSchedule, now),
    lastRunAt: null,
    lastRunId: '',
    lastKnownSource: getCellSourceText(cell),
    lastKnownValue: getCellRuntimeValueText(cell),
    updatedAt: now,
  };
}

function buildRuntimeScheduleInvocationDoc({
  sheetDocumentId,
  workbook,
  sheetId,
  cellId,
  cell,
  registration,
  normalizedSchedule,
}) {
  const sourceRegistration = isPlainObject(registration) ? registration : {};
  const formulaName = normalizeText(sourceRegistration.formulaName).toUpperCase();
  const target = sourceRegistration.target || null;
  if (!sheetDocumentId || !sheetId || !cellId || !formulaName || !target || !normalizedSchedule) {
    return null;
  }
  const now = new Date();
  const registrationKind =
    formulaName === 'RUN_ON' ? 'formula-run-on' : 'formula-run-at';
  const scheduleInput =
    formulaName === 'RUN_ON'
      ? {
          kind: 'description',
          raw: String(sourceRegistration.description || ''),
        }
      : {
          kind: 'datetime',
          raw: String(sourceRegistration.when || ''),
        };
  const doc = {
    _id: scheduledInvocationIdForCell(sheetDocumentId, sheetId, cellId),
    ...buildCellOwnerSelector(sheetDocumentId, sheetId, cellId),
    sheetName: findSheetNameById(workbook, sheetId),
    registrationKind,
    formulaName,
    scheduleInput,
    scheduleSpec: normalizedSchedule,
    target,
    withConfirmation: sourceRegistration.withConfirmation !== false,
    timezone: String(normalizedSchedule.timezone || '').trim(),
    status: SCHEDULE_STATUSES.ACTIVE,
    nextRunAt: computeCellScheduleNextRun(normalizedSchedule, now),
    lastRunAt: null,
    lastRunId: '',
    lastKnownSource: getCellSourceText(cell),
    lastKnownValue: getCellRuntimeValueText(cell),
    updatedAt: now,
  };
  if (formulaName === 'RUN_ON') {
    doc.cellRunToken = buildCellRunToken({
      sheetDocumentId,
      workbook,
      activeSheetId: sheetId,
      sourceCellId: cellId,
    });
  }
  return doc;
}

async function upsertScheduledInvocationDoc(invocationDoc) {
  if (!invocationDoc || !invocationDoc._id) return null;
  const existingDoc = await ScheduledInvocations.findOneAsync(invocationDoc._id);
  const existingNextRunAt =
    existingDoc && existingDoc.nextRunAt instanceof Date
      ? existingDoc.nextRunAt
      : null;
  const existingStatus = normalizeScheduleStatus(existingDoc && existingDoc.status);
  const invocationChanged =
    JSON.stringify(
      existingDoc
        ? {
            scheduleInput: existingDoc.scheduleInput || null,
            scheduleSpec: existingDoc.scheduleSpec || null,
            target: existingDoc.target || null,
            withConfirmation: existingDoc.withConfirmation !== false,
          }
        : null,
    ) !==
    JSON.stringify({
      scheduleInput: invocationDoc.scheduleInput || null,
      scheduleSpec: invocationDoc.scheduleSpec || null,
      target: invocationDoc.target || null,
      withConfirmation: invocationDoc.withConfirmation !== false,
    });
  let shouldEnqueue = !existingDoc || invocationChanged || !existingNextRunAt;
  if (existingStatus === SCHEDULE_STATUSES.DISABLED && invocationChanged) {
    invocationDoc.status = SCHEDULE_STATUSES.ACTIVE;
  } else if (existingStatus !== SCHEDULE_STATUSES.ACTIVE) {
    invocationDoc.status = existingStatus;
    invocationDoc.nextRunAt = null;
    shouldEnqueue = false;
  } else if (
    !invocationChanged &&
    existingNextRunAt &&
    existingNextRunAt.getTime() > Date.now()
  ) {
    invocationDoc.nextRunAt = existingNextRunAt;
    shouldEnqueue = false;
  }
  if (invocationChanged && existingDoc) {
    await removePendingScheduledInvocationJobs([existingDoc._id]);
  }
  await ScheduledInvocations.upsertAsync(
    { _id: invocationDoc._id },
    {
      $set: {
        ...invocationDoc,
        lastRunAt:
          existingDoc && existingDoc.lastRunAt instanceof Date
            ? existingDoc.lastRunAt
            : null,
        lastRunId: String((existingDoc && existingDoc.lastRunId) || ''),
      },
      $setOnInsert: {
        createdAt: new Date(),
      },
    },
  );
  if (shouldEnqueue && invocationDoc.nextRunAt instanceof Date) {
    await enqueueNextScheduledInvocationRun(invocationDoc);
  }
  const updatedDoc = await ScheduledInvocations.findOneAsync(invocationDoc._id);
  const effectiveDoc = updatedDoc || invocationDoc;
  publishSchedulesEvent('schedules.invocation.updated', {
    scheduleId: effectiveDoc._id,
    sheetDocumentId: effectiveDoc.sheetDocumentId,
    sheetId: effectiveDoc.sheetId,
    cellId: effectiveDoc.cellId,
    status: effectiveDoc.status,
    nextRunAt: effectiveDoc.nextRunAt,
    action: existingDoc ? 'runtime-update' : 'runtime-create',
  });
  await patchScheduledInvocationOwnerDisplay(effectiveDoc);
  return effectiveDoc;
}

export async function registerRuntimeScheduleInvocation({
  sheetDocumentId,
  workbook,
  sheetId,
  cellId,
  cell,
  scheduleInvocation,
  queueMeta,
} = {}) {
  if (!areServerSideSchedulesEnabled()) return null;
  const source = isPlainObject(scheduleInvocation) ? scheduleInvocation : null;
  if (!source) return null;
  const formulaName = normalizeText(source.formulaName).toUpperCase();
  if (formulaName !== 'RUN_AT' && formulaName !== 'RUN_ON') return null;
  const ownerSheetDocumentId = normalizeText(sheetDocumentId);
  const ownerSheetId = normalizeText(sheetId);
  const ownerCellId = normalizeText(cellId).toUpperCase();
  if (!ownerSheetDocumentId || !ownerSheetId || !ownerCellId) return null;
  const target = resolveRunAtTargetForWorkbook(
    workbook || {},
    ownerSheetId,
    source.targetRaw,
  );
  if (!target) {
    throw new Error(`${formulaName} target could not be resolved`);
  }
  let normalizedSchedule = null;
  if (formulaName === 'RUN_AT') {
    normalizedSchedule = normalizeCellSchedule({
      kind: 'once',
      datetime: String(source.when || ''),
    });
  } else {
    normalizedSchedule = await normalizeRunOnDescriptionToScheduleSpec(
      source.description,
      queueMeta || {},
    );
  }
  if (!normalizedSchedule) {
    throw new Error(`${formulaName} schedule could not be resolved`);
  }
  const invocationDoc = buildRuntimeScheduleInvocationDoc({
    sheetDocumentId: ownerSheetDocumentId,
    workbook: workbook || {},
    sheetId: ownerSheetId,
    cellId: ownerCellId,
    cell: cell || getWorkbookCellRecord(workbook || {}, ownerSheetId, ownerCellId),
    registration: {
      ...source,
      formulaName,
      target,
    },
    normalizedSchedule,
  });
  const updatedDoc = await upsertScheduledInvocationDoc(invocationDoc);
  if (!updatedDoc) return null;
  return {
    scheduleId: String(updatedDoc._id || ''),
    sheetDocumentId: String(updatedDoc.sheetDocumentId || ''),
    sheetId: String(updatedDoc.sheetId || ''),
    cellId: String(updatedDoc.cellId || '').toUpperCase(),
    formulaName: String(updatedDoc.formulaName || formulaName),
    status: normalizeScheduleStatus(updatedDoc.status),
    nextRunAt:
      updatedDoc.nextRunAt instanceof Date
        ? updatedDoc.nextRunAt.toISOString()
        : updatedDoc.nextRunAt || null,
    statusText: formatScheduledInvocationDisplayValue(
      updatedDoc.status,
      updatedDoc.nextRunAt,
    ),
  };
}

function buildScheduledInvocationOriginLabel(invocationDoc) {
  return `${normalizeText(
    (invocationDoc && invocationDoc.sheetName) || (invocationDoc && invocationDoc.sheetId),
  )}!${normalizeText(
    invocationDoc && invocationDoc.cellId,
  ).toUpperCase()}`;
}

function buildScheduledInvocationTargetLabel(target) {
  const source = isPlainObject(target) ? target : {};
  if (String(source.kind || '') === 'source_cell_ref') {
    return `${normalizeText(source.sheetName || source.sheetId)}!${normalizeText(
      source.cellId,
    ).toUpperCase()}`;
  }
  const inlineSource = normalizeText(source.source);
  return inlineSource ? `=${inlineSource}` : 'target';
}

function buildScheduledInvocationConfirmationMessage(invocationDoc, dueAt) {
  const formulaName = normalizeText(invocationDoc && invocationDoc.formulaName) || 'scheduled run';
  const targetLabel = buildScheduledInvocationTargetLabel(invocationDoc && invocationDoc.target);
  const dueText =
    dueAt instanceof Date && !Number.isNaN(dueAt.getTime())
      ? dueAt.toLocaleString()
      : '';
  return dueText
    ? `Run ${formulaName} for ${targetLabel} scheduled on ${dueText}?`
    : `Run ${formulaName} for ${targetLabel}?`;
}

function formatScheduledInvocationDisplayValue(status, nextRunAt) {
  const normalizedStatus = normalizeScheduleStatus(status);
  if (normalizedStatus === SCHEDULE_STATUSES.PAUSED) return 'Paused. No runs scheduled.';
  if (normalizedStatus === SCHEDULE_STATUSES.DISABLED) {
    return 'Removed. Edit the formula to create a new schedule.';
  }
  return formatNextRunText(nextRunAt);
}

async function patchScheduledInvocationOwnerDisplay(invocationDoc, override = {}) {
  const source = isPlainObject(invocationDoc) ? invocationDoc : null;
  if (!source) return;
  const sheetDocumentId = normalizeText(source.sheetDocumentId);
  const sheetId = normalizeText(source.sheetId);
  const cellId = normalizeText(source.cellId).toUpperCase();
  if (!sheetDocumentId || !sheetId || !cellId) return;
  const sheetDocument = await Sheets.findOneAsync(
    { _id: sheetDocumentId },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  const workbook = mergeRuntimeWorkbook(
    sheetDocument && sheetDocument.workbook ? sheetDocument.workbook : {},
    sheetDocument && sheetDocument.runtimeWorkbook ? sheetDocument.runtimeWorkbook : {},
  );
  await applyScheduleRuntimeDisplayPatches(
    sheetDocumentId,
    workbook,
    [
      {
        sheetId,
        cellId,
        value: formatScheduledInvocationDisplayValue(
          override.status || source.status,
          Object.prototype.hasOwnProperty.call(override, 'nextRunAt')
            ? override.nextRunAt
            : source.nextRunAt,
        ),
        displayValue: formatScheduledInvocationDisplayValue(
          override.status || source.status,
          Object.prototype.hasOwnProperty.call(override, 'nextRunAt')
            ? override.nextRunAt
            : source.nextRunAt,
        ),
        state: getCellStatusName(CELL_STATUSES.RESOLVED),
        error: '',
      },
    ],
  );
}

function ensureMutableExplicitInvocation(invocationDoc) {
  const source = isPlainObject(invocationDoc) ? invocationDoc : null;
  if (!source) {
    throw new Error('Scheduled invocation not found');
  }
  return source;
}

async function advanceScheduledInvocationAfterCompletion(scheduleId, dueAt, patch = {}) {
  const invocationDoc = await ScheduledInvocations.findOneAsync(scheduleId);
  if (!invocationDoc) return { invocationDoc: null, nextRunAt: null };
  const status = normalizeScheduleStatus(invocationDoc.status);
  const nextRunAt =
    status === SCHEDULE_STATUSES.ACTIVE
      ? computeCellScheduleNextRun(invocationDoc.scheduleSpec, dueAt || new Date())
      : null;
  await ScheduledInvocations.updateAsync(
    { _id: scheduleId },
    {
      $set: {
        lastRunId: normalizeText(patch.lastRunId) || normalizeText(invocationDoc.lastRunId),
        lastRunAt:
          patch.markExecuted === true ? patch.completedAt || new Date() : invocationDoc.lastRunAt || null,
        nextRunAt,
        updatedAt: new Date(),
      },
    },
  );
  if (nextRunAt) {
    await enqueueNextScheduledInvocationRun({ ...invocationDoc, nextRunAt });
  }
  publishSchedulesEvent('schedules.invocation.updated', {
    scheduleId,
    sheetDocumentId: invocationDoc.sheetDocumentId,
    sheetId: invocationDoc.sheetId,
    cellId: invocationDoc.cellId,
    status,
    nextRunAt,
    action: 'advance',
  });
  await patchScheduledInvocationOwnerDisplay(invocationDoc, { status, nextRunAt });
  return { invocationDoc, nextRunAt };
}

async function ensureScheduledInvocationConfirmationRequest(
  invocationDoc,
  scheduledRunId,
  dueAt,
) {
  return ensureActionRequest({
    actorId: 'local-user',
    kind: 'confirm',
    scope: 'scheduled-invocation',
    formulaName: normalizeText(invocationDoc && invocationDoc.formulaName) || 'RUN_AT',
    runId: normalizeText(scheduledRunId),
    sheetDocumentId: normalizeText(invocationDoc && invocationDoc.sheetDocumentId),
    sheetId: normalizeText(invocationDoc && invocationDoc.sheetId),
    cellId: normalizeText(invocationDoc && invocationDoc.cellId).toUpperCase(),
    originLabel: buildScheduledInvocationOriginLabel(invocationDoc),
    message: buildScheduledInvocationConfirmationMessage(invocationDoc, dueAt),
    statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION),
  });
}

function evaluateScheduledInvocationExpression(engine, sheetId, cellId, expression, options) {
  if (
    !engine ||
    typeof engine.createContext !== 'function' ||
    typeof engine.preprocessFormula !== 'function'
  ) {
    return '';
  }
  const source = String(expression || '').trim();
  if (!source) return '';
  const sheetKey = normalizeText(sheetId);
  const cellKey = normalizeText(cellId).toUpperCase();
  const existingOverrides =
    options &&
    options.virtualFormulaOverrides &&
    typeof options.virtualFormulaOverrides === 'object'
      ? options.virtualFormulaOverrides
      : {};
  const sheetOverrides =
    existingOverrides[sheetKey] && typeof existingOverrides[sheetKey] === 'object'
      ? existingOverrides[sheetKey]
      : {};
  const evaluationOptions = {
    ...(options && typeof options === 'object' ? options : {}),
    virtualFormulaOverrides: {
      ...existingOverrides,
      [sheetKey]: {
        ...sheetOverrides,
        [cellKey]: '=' + source,
      },
    },
  };
  const context = engine.createContext(sheetKey, cellKey, {}, evaluationOptions, {
    emptyMentionAsZero:
      typeof engine.shouldTreatEmptyMentionsAsZero === 'function'
        ? engine.shouldTreatEmptyMentionsAsZero(source)
        : false,
  });
  const processed = engine.preprocessFormula(source, cellKey);
  const fn = Function('context', 'with (context) { return (' + processed + '); }');
  return fn(context);
}

function extractVirtualFormulaPatchedCellValue(resultPatch, sheetId, cellId) {
  const patch =
    resultPatch && typeof resultPatch === 'object' && !Array.isArray(resultPatch)
      ? resultPatch
      : null;
  const cells =
    patch && patch.cells && typeof patch.cells === 'object' && !Array.isArray(patch.cells)
      ? patch.cells
      : null;
  if (!cells) return { found: false, value: '' };
  const normalizedSheetId = normalizeText(sheetId);
  const normalizedCellId = normalizeText(cellId).toUpperCase();
  const sheetKey = normalizedSheetId && normalizedCellId
    ? `${normalizedSheetId}:${normalizedCellId}`
    : '';
  if (sheetKey && Object.prototype.hasOwnProperty.call(cells, sheetKey)) {
    return { found: true, value: cells[sheetKey] };
  }
  if (normalizedCellId && Object.prototype.hasOwnProperty.call(cells, normalizedCellId)) {
    return { found: true, value: cells[normalizedCellId] };
  }
  return { found: false, value: '' };
}

function normalizeInlineInvocationErrorMessage(prefix, output) {
  const source = isPlainObject(output) ? output : {};
  return (
    normalizeText(source.error) ||
    normalizeText(source.statusText) ||
    normalizeText(prefix) ||
    'Scheduled inline invocation failed'
  );
}

async function executeInlineScheduledInvocationTarget(invocationDoc, target) {
  const sheetDocument = await Sheets.findOneAsync(
    { _id: normalizeText(invocationDoc && invocationDoc.sheetDocumentId) },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!sheetDocument) {
    throw new Error('Workbook not found for scheduled invocation');
  }

  const mergedWorkbook = mergeRuntimeWorkbook(
    sheetDocument.workbook || {},
    sheetDocument.runtimeWorkbook || {},
  );
  const hydratedWorkbook = await hydrateWorkbookAttachmentArtifacts(mergedWorkbook);
  const storageService = new StorageService(
    new WorkbookStorageAdapter(hydratedWorkbook, {
      sheetDocumentId: String(sheetDocumentId || ''),
    }),
  );
  const aiService = {
    getMode() {
      return 'auto';
    },
    ask() {
      return '...';
    },
    list() {
      return ['...'];
    },
    askTable() {
      return [['...']];
    },
  };
  const cellIds = listWorkbookCells(hydratedWorkbook).map(({ cellId }) =>
    String(cellId || '').toUpperCase(),
  );
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    cellIds,
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');

  const runtimeMeta = {};
  evaluateScheduledInvocationExpression(
    formulaEngine,
    invocationDoc.sheetId,
    invocationDoc.cellId,
    target.source,
    {
      runtimeMeta,
      actionActorId: 'local-user',
    },
  );

  const virtualFormulaInvocation =
    runtimeMeta &&
    runtimeMeta.virtualFormulaInvocation &&
    typeof runtimeMeta.virtualFormulaInvocation === 'object'
      ? runtimeMeta.virtualFormulaInvocation
      : null;
  if (isRuntimeInvocationPending(virtualFormulaInvocation)) {
    const run = await ensureRuntimeVirtualFormulaRun({
      ...virtualFormulaInvocation,
      sheetDocumentId: normalizeText(invocationDoc.sheetDocumentId),
      activeSheetId: normalizeText(invocationDoc.sheetId),
      rootCellId: normalizeText(invocationDoc.cellId).toUpperCase(),
      triggerKind: 'scheduled-invocation',
    });
    const status = normalizeText(run && run.status).toLowerCase();
    if (status === SCHEDULE_RUN_STATUSES.FAILED || status === SCHEDULE_RUN_STATUSES.CANCELLED) {
      throw new Error(
        normalizeInlineInvocationErrorMessage(
          'Scheduled inline virtual formula failed',
          run,
        ),
      );
    }
    const patchedValue = extractVirtualFormulaPatchedCellValue(
      await getVirtualFormulaRunProjectedResultPatch(run),
      invocationDoc.sheetId,
      invocationDoc.cellId,
    );
    return {
      state: status || VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
      displayValue:
        normalizeText(run && run.statusText) ||
        normalizeText(runtimeMeta.displayValue),
      computedValue: patchedValue.found ? patchedValue.value : undefined,
      pending: status !== SCHEDULE_RUN_STATUSES.COMPLETED,
      runId: normalizeText(run && run._id),
    };
  }

  const actionInvocation =
    runtimeMeta &&
    runtimeMeta.actionFormulaInvocation &&
    typeof runtimeMeta.actionFormulaInvocation === 'object'
      ? runtimeMeta.actionFormulaInvocation
      : null;
  if (isRuntimeInvocationPending(actionInvocation)) {
    const actionFormulaName =
      normalizeText(actionInvocation.formulaName).toUpperCase() || 'CONFIRM';
    throw new Error(
      `Inline scheduled invocation does not support ${actionFormulaName}; schedule a cell reference with @mention instead`,
    );
  }

  const channelInvocation =
    runtimeMeta && runtimeMeta.channelFormulaInvocation && typeof runtimeMeta.channelFormulaInvocation === 'object'
      ? runtimeMeta.channelFormulaInvocation
      : null;
  if (isRuntimeInvocationPending(channelInvocation) && normalizeText(channelInvocation.connectorId)) {
    const channelResult = await resolveChannelFormulaInvocation({
      ...channelInvocation,
      sheetDocumentId: normalizeText(invocationDoc.sheetDocumentId),
      activeSheetId: normalizeText(invocationDoc.sheetId),
      rootCellId: normalizeText(invocationDoc.cellId).toUpperCase(),
    });
    const output = channelResult && typeof channelResult === 'object' ? channelResult : {};
    if (
      normalizeCellStatusCode(output.state, CELL_STATUSES.EMPTY) === CELL_STATUSES.FAILED ||
      normalizeText(output.error)
    ) {
      throw new Error(normalizeText(output.error) || 'Scheduled inline invocation failed');
    }
    return output;
  }

  const shortlinkInvocation =
    runtimeMeta &&
    runtimeMeta.shortlinkFormulaInvocation &&
    typeof runtimeMeta.shortlinkFormulaInvocation === 'object'
      ? runtimeMeta.shortlinkFormulaInvocation
      : null;
  if (isRuntimeInvocationPending(shortlinkInvocation)) {
    return resolveShortlinkFormulaInvocation({
      ...shortlinkInvocation,
      sheetDocumentId: normalizeText(invocationDoc.sheetDocumentId),
      activeSheetId: normalizeText(invocationDoc.sheetId),
      rootCellId: normalizeText(invocationDoc.cellId).toUpperCase(),
    });
  }

  throw new Error(
    'Inline scheduled invocation target must resolve to a supported runtime formula',
  );
}

async function executeScheduledInvocationTarget(invocationDoc) {
  const target =
    invocationDoc && typeof invocationDoc.target === 'object'
      ? invocationDoc.target
      : null;
  if (!target) {
    throw new Error('Scheduled invocation target is missing');
  }
  if (String(target.kind || '') === 'source_cell_ref') {
    if (!target.sheetId || !target.cellId) {
      throw new Error('Scheduled invocation target cell reference is incomplete');
    }
    await recomputeWorkbookCell(
      invocationDoc.sheetDocumentId,
      target.sheetId,
      target.cellId,
    );
    return;
  }
  if (String(target.kind || '') === 'inline_source') {
    await executeInlineScheduledInvocationTarget(invocationDoc, target);
    return;
  }
  throw new Error('Scheduled invocation target kind is not supported');
}

async function checkScheduledInvocationCellRunCurrent(invocationDoc) {
  const source = isPlainObject(invocationDoc) ? invocationDoc : null;
  if (!source) return { current: true, reason: 'missing-invocation' };
  const token = isPlainObject(source.cellRunToken) ? source.cellRunToken : null;
  if (!token || (!Number(token.sourceVersion) && !normalizeText(token.sourceHash))) {
    return { current: true, reason: 'missing-cell-run-token' };
  }
  const sheetDocument = await Sheets.findOneAsync(
    { _id: normalizeText(source.sheetDocumentId) },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!sheetDocument) return { current: false, reason: 'missing-workbook' };
  const workbook = mergeRuntimeWorkbook(
    sheetDocument.workbook || {},
    sheetDocument.runtimeWorkbook || {},
  );
  return checkCellRunTokenForWorkbook(workbook, token, {
    activeSheetId: normalizeText(source.sheetId),
    sourceCellId: normalizeText(source.cellId).toUpperCase(),
  });
}

function applyCellRuntimeDisplayPatchToWorkbook(workbook, patch) {
  const source = patch && typeof patch === 'object' ? patch : null;
  if (!source) return false;
  const sheetId = normalizeText(source.sheetId);
  const cellId = normalizeText(source.cellId).toUpperCase();
  if (!sheetId || !cellId) return false;
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  if (!cell) return false;
  setWorkbookCellRecord(
    workbook,
    sheetId,
    cellId,
    cloneCellRecordWithRuntimeDisplayPatch(cell, source),
  );
  return true;
}

async function applyScheduleRuntimeDisplayPatches(sheetDocumentId, workbook, patches) {
  const items = Array.isArray(patches) ? patches.filter(Boolean) : [];
  if (!items.length) return workbook;
  let nextWorkbook = decodeWorkbookDocument(workbook || {});
  let changed = false;
  items.forEach((patch) => {
    changed = applyCellRuntimeDisplayPatchToWorkbook(nextWorkbook, patch) || changed;
  });
  if (!changed) return nextWorkbook;
  const sheetIds = Array.from(
    new Set(items.map((item) => normalizeText(item && item.sheetId)).filter(Boolean)),
  );
  let previousWorkbook = decodeWorkbookDocument(workbook || {});
  for (let index = 0; index < sheetIds.length; index += 1) {
    const result = await applyRuntimeWorkbookMutation({
      sheetDocumentId,
      activeSheetId: sheetIds[index],
      previousWorkbook,
      nextWorkbook,
    });
    previousWorkbook =
      result && result.workbook ? decodeWorkbookDocument(result.workbook) : nextWorkbook;
    nextWorkbook = previousWorkbook;
  }
  return nextWorkbook;
}

async function removePendingScheduledRunJobs(scheduleIds) {
  const ids = Array.isArray(scheduleIds)
    ? scheduleIds.map((value) => String(value || '')).filter(Boolean)
    : [];
  if (!ids.length) return 0;
  return Jobs.removeAsync({
    type: 'schedules.run_cell',
    'payload.scheduleId': { $in: ids },
    status: { $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING] },
  });
}

async function enqueueNextScheduledRun(scheduleDoc) {
  if (!scheduleDoc || !(scheduleDoc.nextRunAt instanceof Date)) return null;
  return enqueueDurableJob({
    type: 'schedules.run_cell',
    payload: {
      scheduleId: String(scheduleDoc._id || ''),
    },
    dedupeKey: `${String(scheduleDoc._id || '')}:${scheduleDoc.nextRunAt.toISOString()}`,
    runAt: scheduleDoc.nextRunAt,
    maxAttempts: 3,
    retryDelayMs: 2_000,
  });
}

async function removePendingScheduledInvocationJobs(scheduleIds) {
  const ids = Array.isArray(scheduleIds)
    ? scheduleIds.map((value) => String(value || '')).filter(Boolean)
    : [];
  if (!ids.length) return 0;
  return Jobs.removeAsync({
    type: 'schedules.run_invocation',
    'payload.scheduleId': { $in: ids },
    status: { $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING] },
  });
}

async function enqueueNextScheduledInvocationRun(invocationDoc) {
  if (!invocationDoc || !(invocationDoc.nextRunAt instanceof Date)) return null;
  return enqueueDurableJob({
    type: 'schedules.run_invocation',
    payload: {
      scheduleId: String(invocationDoc._id || ''),
    },
    dedupeKey: `${String(invocationDoc._id || '')}:${invocationDoc.nextRunAt.toISOString()}`,
    runAt: invocationDoc.nextRunAt,
    maxAttempts: 3,
    retryDelayMs: 2_000,
  });
}

async function enqueueImmediateScheduledInvocationRun(invocationDoc, runAt = new Date()) {
  if (!invocationDoc) return null;
  const scheduledAt = runAt instanceof Date ? runAt : new Date(runAt || Date.now());
  return enqueueDurableJob({
    type: 'schedules.run_invocation',
    payload: {
      scheduleId: String(invocationDoc._id || ''),
      forceRunNow: true,
    },
    dedupeKey: `manual:${String(invocationDoc._id || '')}:${scheduledAt.toISOString()}`,
    runAt: scheduledAt,
    maxAttempts: 3,
    retryDelayMs: 2_000,
  });
}

async function syncManualSchedules(sheetDocumentId, workbook) {
  const existing = await CellSchedules.find({ sheetDocumentId }).fetchAsync();
  const removedIds = existing
    .map((entry) => String((entry && entry._id) || ''))
    .filter(Boolean);
  if (removedIds.length) {
    await removePendingScheduledRunJobs(removedIds);
    await CellSchedules.removeAsync({
      sheetDocumentId,
    });
  }
  const existingInvocations = await ScheduledInvocations.find({
    scope: 'cell-evaluation',
    sheetDocumentId,
    registrationKind: 'legacy-manual-cell-schedule',
  }).fetchAsync();
  const removedInvocationIds = existingInvocations
    .map((entry) => String((entry && entry._id) || ''))
    .filter(Boolean);
  if (removedInvocationIds.length) {
    await removePendingScheduledInvocationJobs(removedInvocationIds);
    await ScheduledInvocations.removeAsync({
      scope: 'cell-evaluation',
      sheetDocumentId,
      registrationKind: 'legacy-manual-cell-schedule',
    });
    await ScheduledRuns.removeAsync({
      scheduleId: { $in: removedInvocationIds },
    });
  }
}

async function syncRunAtSchedules(sheetDocumentId, workbook) {
  const docsToKeep = {};
  const existingInvocations = await ScheduledInvocations.find({
    scope: 'cell-evaluation',
    sheetDocumentId,
    registrationKind: 'formula-run-at',
  }).fetchAsync();
  const existingById = new Map();
  for (let i = 0; i < existingInvocations.length; i += 1) {
    existingById.set(String(existingInvocations[i]._id || ''), existingInvocations[i]);
  }
  const cells = listWorkbookCells(workbook);
  for (let i = 0; i < cells.length; i += 1) {
    const entry = cells[i];
    const invocationDoc = buildRunAtInvocationDoc(
      sheetDocumentId,
      workbook,
      entry.sheetId,
      entry.cellId,
      entry.cell,
    );
    if (!invocationDoc) continue;
    docsToKeep[String(invocationDoc._id || '')] = true;
    const existingDoc = existingById.get(String(invocationDoc._id || '')) || null;
    const existingNextRunAt =
      existingDoc && existingDoc.nextRunAt instanceof Date
        ? existingDoc.nextRunAt
        : null;
    const existingStatus = normalizeScheduleStatus(existingDoc && existingDoc.status);
    const invocationChanged =
      JSON.stringify(
        existingDoc
          ? {
              scheduleSpec: existingDoc.scheduleSpec || null,
              target: existingDoc.target || null,
              withConfirmation: existingDoc.withConfirmation !== false,
            }
          : null,
      ) !==
      JSON.stringify({
        scheduleSpec: invocationDoc.scheduleSpec || null,
        target: invocationDoc.target || null,
        withConfirmation: invocationDoc.withConfirmation !== false,
      });
    let shouldEnqueue = !existingDoc || invocationChanged || !existingNextRunAt;
    if (existingStatus === SCHEDULE_STATUSES.DISABLED && invocationChanged) {
      invocationDoc.status = SCHEDULE_STATUSES.ACTIVE;
    } else if (existingStatus !== SCHEDULE_STATUSES.ACTIVE) {
      invocationDoc.status = existingStatus;
      invocationDoc.nextRunAt = null;
      shouldEnqueue = false;
    } else if (
      !invocationChanged &&
      existingNextRunAt &&
      existingNextRunAt.getTime() > Date.now()
    ) {
      invocationDoc.nextRunAt = existingNextRunAt;
      shouldEnqueue = false;
    }
    if (invocationChanged && existingDoc) {
      await removePendingScheduledInvocationJobs([existingDoc._id]);
    }
    await ScheduledInvocations.upsertAsync(
      { _id: invocationDoc._id },
      {
        $set: {
          ...invocationDoc,
          lastRunAt:
            existingDoc && existingDoc.lastRunAt instanceof Date
              ? existingDoc.lastRunAt
              : null,
          lastRunId: String((existingDoc && existingDoc.lastRunId) || ''),
        },
        $setOnInsert: {
          createdAt: new Date(),
        },
      },
    );
    if (shouldEnqueue && invocationDoc.nextRunAt instanceof Date) {
      await enqueueNextScheduledInvocationRun(invocationDoc);
    }
    if (normalizeScheduleStatus(invocationDoc.status) !== SCHEDULE_STATUSES.ACTIVE) {
      await patchScheduledInvocationOwnerDisplay(invocationDoc, {
        status: invocationDoc.status,
        nextRunAt: invocationDoc.nextRunAt,
      });
    }
  }

  const removedIds = [];
  for (let i = 0; i < existingInvocations.length; i += 1) {
    const currentId = String(existingInvocations[i]._id || '');
    if (docsToKeep[currentId]) continue;
    removedIds.push(currentId);
    await ScheduledInvocations.removeAsync(existingInvocations[i]._id);
  }
  if (removedIds.length) {
    await removePendingScheduledInvocationJobs(removedIds);
    await ScheduledRuns.removeAsync({
      scheduleId: { $in: removedIds },
    });
  }
}

async function syncRunOnSchedules(sheetDocumentId, workbook) {
  const docsToKeep = {};
  const runtimePatches = [];
  const existingInvocations = await ScheduledInvocations.find({
    scope: 'cell-evaluation',
    sheetDocumentId,
    registrationKind: 'formula-run-on',
  }).fetchAsync();
  const existingById = new Map();
  for (let i = 0; i < existingInvocations.length; i += 1) {
    existingById.set(String(existingInvocations[i]._id || ''), existingInvocations[i]);
  }
  const cells = listWorkbookCells(workbook);
  for (let i = 0; i < cells.length; i += 1) {
    const entry = cells[i];
    const registration = parseRunOnRegistration(workbook, entry.sheetId, entry.cell);
    if (!registration) continue;
    const invocationId = scheduledInvocationIdForCell(
      sheetDocumentId,
      entry.sheetId,
      entry.cellId,
    );
    docsToKeep[invocationId] = true;
    const existingDoc = existingById.get(invocationId) || null;
    const inputUnchanged =
      !!existingDoc &&
      String((existingDoc.scheduleInput && existingDoc.scheduleInput.raw) || '') ===
        String(registration.description || '') &&
      JSON.stringify(existingDoc.target || null) === JSON.stringify(registration.target || null) &&
      (existingDoc.withConfirmation !== false) === (registration.withConfirmation !== false);

    let normalizedSchedule =
      inputUnchanged && existingDoc && existingDoc.scheduleSpec
        ? normalizeCellSchedule(existingDoc.scheduleSpec)
        : null;

    if (!normalizedSchedule) {
      try {
        normalizedSchedule = await normalizeRunOnDescriptionToScheduleSpec(
          registration.description,
          {
            sheetDocumentId,
            activeSheetId: entry.sheetId,
            sourceCellId: entry.cellId,
            sourceVersion:
              Number(entry && entry.cell && entry.cell.sourceVersion) ||
              Number(entry && entry.cell && entry.cell.version) ||
              0,
            queueIdentity: `${sheetDocumentId}:${entry.sheetId}:${entry.cellId}:run-on`,
          },
        );
      } catch (error) {
        const message =
          error && error.message ? String(error.message || '') : String(error || '');
        runtimePatches.push({
          sheetId: entry.sheetId,
          cellId: entry.cellId,
          ...buildCellRuntimePatch({
            error: message || 'Schedule parse failed',
          }),
        });
        if (existingDoc) {
          await removePendingScheduledInvocationJobs([existingDoc._id]);
          await ScheduledInvocations.removeAsync(existingDoc._id);
          await ScheduledRuns.removeAsync({ scheduleId: existingDoc._id });
        }
        continue;
      }
    }

    const invocationDoc = buildRunOnInvocationDoc(
      sheetDocumentId,
      workbook,
      entry.sheetId,
      entry.cellId,
      registration,
      normalizedSchedule,
      entry.cell,
    );
    if (!invocationDoc) continue;
    const existingNextRunAt =
      existingDoc && existingDoc.nextRunAt instanceof Date
        ? existingDoc.nextRunAt
        : null;
    const existingStatus = normalizeScheduleStatus(existingDoc && existingDoc.status);
    const invocationChanged =
      JSON.stringify(
        existingDoc
          ? {
              scheduleInput: existingDoc.scheduleInput || null,
              scheduleSpec: existingDoc.scheduleSpec || null,
              target: existingDoc.target || null,
              withConfirmation: existingDoc.withConfirmation !== false,
            }
          : null,
      ) !==
      JSON.stringify({
        scheduleInput: invocationDoc.scheduleInput || null,
        scheduleSpec: invocationDoc.scheduleSpec || null,
        target: invocationDoc.target || null,
        withConfirmation: invocationDoc.withConfirmation !== false,
      });
    let shouldEnqueue = !existingDoc || invocationChanged || !existingNextRunAt;
    if (existingStatus === SCHEDULE_STATUSES.DISABLED && invocationChanged) {
      invocationDoc.status = SCHEDULE_STATUSES.ACTIVE;
    } else if (existingStatus !== SCHEDULE_STATUSES.ACTIVE) {
      invocationDoc.status = existingStatus;
      invocationDoc.nextRunAt = null;
      shouldEnqueue = false;
    } else if (
      !invocationChanged &&
      existingNextRunAt &&
      existingNextRunAt.getTime() > Date.now()
    ) {
      invocationDoc.nextRunAt = existingNextRunAt;
      shouldEnqueue = false;
    }
    if (invocationChanged && existingDoc) {
      await removePendingScheduledInvocationJobs([existingDoc._id]);
    }
    await ScheduledInvocations.upsertAsync(
      { _id: invocationDoc._id },
      {
        $set: {
          ...invocationDoc,
          lastRunAt:
            existingDoc && existingDoc.lastRunAt instanceof Date
              ? existingDoc.lastRunAt
              : null,
          lastRunId: String((existingDoc && existingDoc.lastRunId) || ''),
        },
        $setOnInsert: {
          createdAt: new Date(),
        },
      },
    );
    if (shouldEnqueue && invocationDoc.nextRunAt instanceof Date) {
      await enqueueNextScheduledInvocationRun(invocationDoc);
    }
    runtimePatches.push({
      sheetId: entry.sheetId,
      cellId: entry.cellId,
      value: formatScheduledInvocationDisplayValue(
        invocationDoc.status,
        invocationDoc.nextRunAt,
      ),
      displayValue: formatScheduledInvocationDisplayValue(
        invocationDoc.status,
        invocationDoc.nextRunAt,
      ),
      state: getCellStatusName(CELL_STATUSES.RESOLVED),
      error: '',
    });
  }

  const removedIds = [];
  for (let i = 0; i < existingInvocations.length; i += 1) {
    const currentId = String(existingInvocations[i]._id || '');
    if (docsToKeep[currentId]) continue;
    removedIds.push(currentId);
    await ScheduledInvocations.removeAsync(existingInvocations[i]._id);
  }
  if (removedIds.length) {
    await removePendingScheduledInvocationJobs(removedIds);
    await ScheduledRuns.removeAsync({
      scheduleId: { $in: removedIds },
    });
  }

  await applyScheduleRuntimeDisplayPatches(sheetDocumentId, workbook, runtimePatches);
}

export async function syncWorkbookSchedulesOnSave({
  sheetDocumentId,
  nextWorkbook,
}) {
  if (!SERVER_SIDE_SCHEDULES_ENABLED) {
    await removeWorkbookSchedulesAndJobs(sheetDocumentId);
    return;
  }
  const workbook = decodeWorkbookDocument(nextWorkbook || {});
  await syncManualSchedules(sheetDocumentId, workbook);
  await syncRunAtSchedules(sheetDocumentId, workbook);
  await syncRunOnSchedules(sheetDocumentId, workbook);
}

export async function removeWorkbookSchedulesAndJobs(sheetDocumentId) {
  const workbookId = String(sheetDocumentId || '');
  if (!workbookId) return { removedSchedules: 0, removedJobs: 0 };
  const existing = await CellSchedules.find({
    sheetDocumentId: workbookId,
  }).fetchAsync();
  const scheduleIds = existing
    .map((entry) => String(entry && entry._id ? entry._id : ''))
    .filter(Boolean);
  const removedRunJobs = scheduleIds.length
    ? await removePendingScheduledRunJobs(scheduleIds)
    : 0;
  const removedSchedules = await CellSchedules.removeAsync({
    sheetDocumentId: workbookId,
  });
  const existingInvocationIds = (
    await ScheduledInvocations.find({
      scope: 'cell-evaluation',
      sheetDocumentId: workbookId,
    }).fetchAsync()
  )
    .map((entry) => String((entry && entry._id) || ''))
    .filter(Boolean);
  await ScheduledInvocations.removeAsync({
    scope: 'cell-evaluation',
    sheetDocumentId: workbookId,
  });
  await ScheduledRuns.removeAsync({
    scope: 'cell-evaluation',
    sheetDocumentId: workbookId,
  });
  if (existingInvocationIds.length) {
    await removePendingScheduledInvocationJobs(existingInvocationIds);
  }
  return {
    removedSchedules,
    removedJobs: Number(removedRunJobs || 0),
  };
}

async function markScheduledRunState(runId, patch) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return null;
  const nextPatch =
    patch && typeof patch === 'object'
      ? { ...patch }
      : {};
  delete nextPatch._id;
  await ScheduledRuns.upsertAsync(
    { _id: normalizedRunId },
    {
      $set: {
        ...nextPatch,
        updatedAt: new Date(),
      },
      $setOnInsert: {
        createdAt: new Date(),
      },
    },
  );
  const updatedRun = await ScheduledRuns.findOneAsync(normalizedRunId);
  publishSchedulesEvent('schedules.run.updated', {
    scheduleId: normalizeText(updatedRun && updatedRun.scheduleId),
    runId: normalizedRunId,
    sheetDocumentId: normalizeText(updatedRun && updatedRun.sheetDocumentId),
    sheetId: normalizeText(updatedRun && updatedRun.sheetId),
    cellId: normalizeText(updatedRun && updatedRun.cellId),
    status: normalizeText(updatedRun && updatedRun.status),
    action: 'run-state',
  });
  return updatedRun;
}

async function recomputeWorkbookCell(sheetDocumentId, sheetId, cellId) {
  const targetSheetDocumentId = String(sheetDocumentId || '');
  const targetSheetId = String(sheetId || '');
  const targetCellId = String(cellId || '').toUpperCase();
  const sheetDocument = await Sheets.findOneAsync(
    { _id: targetSheetDocumentId },
    { fields: { workbook: 1 } },
  );
  if (!sheetDocument) return null;
  const persistedWorkbook = decodeWorkbookDocument(sheetDocument.workbook || {});
  const hydratedWorkbook = await hydrateWorkbookAttachmentArtifacts(persistedWorkbook);
  const channelPayloads = await getActiveChannelPayloadMap();
  return computeSheetSnapshot({
    sheetDocumentId: targetSheetDocumentId,
    workbookData: hydratedWorkbook,
    activeSheetId: targetSheetId,
    channelPayloads,
    forceRefreshAI: true,
    manualTriggerAI: true,
    waitForPendingAI: false,
    changedSignals: [{ kind: 'cell', sheetId: targetSheetId, cellId: targetCellId }],
    persistWorkbook: async (nextWorkbook) => {
      const persistedNextWorkbook = stripWorkbookAttachmentInlineData(
        decodeWorkbookDocument(nextWorkbook),
      );
      await applyRuntimeWorkbookMutation({
        sheetDocumentId: targetSheetDocumentId,
        activeSheetId: targetSheetId,
        previousWorkbook: hydratedWorkbook,
        nextWorkbook: persistedNextWorkbook,
      });
      await syncWorkbookSchedulesOnSave({
        sheetDocumentId: targetSheetDocumentId,
        nextWorkbook: persistedNextWorkbook,
      });
    },
  });
}

async function runScheduledCellJob(job) {
  void job;
  return null;
}

async function runScheduledInvocationJob(job) {
  if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
  const payload = job && job.payload ? job.payload : {};
  const scheduleId = String(payload.scheduleId || '');
  const forceRunNow = payload.forceRunNow === true;
  if (!scheduleId) return null;
  const invocationDoc = await ScheduledInvocations.findOneAsync(scheduleId);
  if (!invocationDoc || normalizeScheduleStatus(invocationDoc.status) !== SCHEDULE_STATUSES.ACTIVE) {
    return null;
  }
  const jobRunAt =
    job && job.notBeforeAt instanceof Date
      ? job.notBeforeAt
      : job && job.runAt instanceof Date
        ? job.runAt
        : null;
  const currentNextRunAt =
    invocationDoc.nextRunAt instanceof Date ? invocationDoc.nextRunAt : null;
  const dueAt = forceRunNow ? jobRunAt || new Date() : currentNextRunAt || jobRunAt || new Date();
  const scheduledRunId = scheduledRunDocId(scheduleId, dueAt);
  if (
    !forceRunNow &&
    jobRunAt &&
    currentNextRunAt &&
    Math.abs(jobRunAt.getTime() - currentNextRunAt.getTime()) > 1_000
  ) {
    await markScheduledRunState(scheduledRunId, {
      _id: scheduledRunId,
      scheduleId,
      ...buildCellOwnerSelector(
        invocationDoc.sheetDocumentId,
        invocationDoc.sheetId,
        invocationDoc.cellId,
      ),
      dueAt,
      targetSnapshot: invocationDoc.target || null,
      status: SCHEDULE_RUN_STATUSES.SKIPPED,
      statusText: 'Skipped stale scheduled invocation run',
      jobId: String((job && job._id) || ''),
      startedAt: null,
      completedAt: new Date(),
      result: null,
      error: '',
    });
    return {
      skipped: true,
      reason: 'stale-scheduled-invocation-run',
      jobRunAt,
      currentNextRunAt,
    };
  }
  const existingRun = await ScheduledRuns.findOneAsync(scheduledRunId);
  const existingStatus = normalizeText(existingRun && existingRun.status).toLowerCase();
  if (
    existingStatus === SCHEDULE_RUN_STATUSES.RUNNING ||
    existingStatus === SCHEDULE_RUN_STATUSES.COMPLETED ||
    existingStatus === SCHEDULE_RUN_STATUSES.CANCELLED
  ) {
    return {
      skipped: true,
      reason: `scheduled-run-already-${existingStatus || 'processed'}`,
      scheduledRunId,
      scheduleId,
    };
  }
  const currentRunCheck = await checkScheduledInvocationCellRunCurrent(invocationDoc);
  if (!currentRunCheck.current) {
    await markScheduledRunState(scheduledRunId, {
      _id: scheduledRunId,
      scheduleId,
      ...buildCellOwnerSelector(
        invocationDoc.sheetDocumentId,
        invocationDoc.sheetId,
        invocationDoc.cellId,
      ),
      dueAt,
      targetSnapshot: invocationDoc.target || null,
      status: SCHEDULE_RUN_STATUSES.SKIPPED,
      statusText: 'Skipped stale scheduled invocation source',
      jobId: String((job && job._id) || ''),
      startedAt: null,
      completedAt: new Date(),
      result: {
        reason: currentRunCheck.reason,
        expectedSourceVersion: currentRunCheck.expectedSourceVersion,
        currentSourceVersion: currentRunCheck.currentSourceVersion,
      },
      error: '',
    });
    return {
      skipped: true,
      reason: 'stale-cell-run',
      currentRunCheck,
      scheduledRunId,
      scheduleId,
    };
  }
  if (invocationDoc.withConfirmation !== false) {
    const request = await ensureScheduledInvocationConfirmationRequest(
      invocationDoc,
      scheduledRunId,
      dueAt,
    );
    const requestStatus = normalizeText(request && request.status).toLowerCase();
    if (requestStatus === ACTION_REQUEST_STATUSES.CANCELLED) {
      const cancelledAt = new Date();
      const { nextRunAt } = await advanceScheduledInvocationAfterCompletion(
        scheduleId,
        dueAt,
        {
          lastRunId: scheduledRunId,
          completedAt: cancelledAt,
          markExecuted: false,
        },
      );
      await markScheduledRunState(scheduledRunId, {
        _id: scheduledRunId,
        scheduleId,
        ...buildCellOwnerSelector(
          invocationDoc.sheetDocumentId,
          invocationDoc.sheetId,
          invocationDoc.cellId,
        ),
        dueAt,
        targetSnapshot: invocationDoc.target || null,
        status: SCHEDULE_RUN_STATUSES.CANCELLED,
        statusText: 'Cancelled by confirmation flow',
        jobId: String((job && job._id) || ''),
        actionRequestId: normalizeText(request && request._id),
        actionRequestStatus: requestStatus,
        startedAt: null,
        completedAt: cancelledAt,
        result: {
          nextRunAt,
        },
        error: '',
      });
      return { cancelled: true, nextRunAt, scheduledRunId, scheduleId };
    }
    if (requestStatus !== ACTION_REQUEST_STATUSES.CONFIRMED) {
      await markScheduledRunState(scheduledRunId, {
        _id: scheduledRunId,
        scheduleId,
        ...buildCellOwnerSelector(
          invocationDoc.sheetDocumentId,
          invocationDoc.sheetId,
          invocationDoc.cellId,
        ),
        dueAt,
        targetSnapshot: invocationDoc.target || null,
        status: SCHEDULE_RUN_STATUSES.AWAITING_CONFIRMATION,
        statusText:
          normalizeText(request && request.statusText) ||
          runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION),
        jobId: String((job && job._id) || ''),
        actionRequestId: normalizeText(request && request._id),
        actionRequestStatus: requestStatus || ACTION_REQUEST_STATUSES.PENDING,
        startedAt: null,
        completedAt: null,
        result: null,
        error: '',
      });
      return {
        pending: true,
        reason: 'awaiting-confirmation',
        scheduledRunId,
        scheduleId,
        actionRequestId: normalizeText(request && request._id),
      };
    }
  }
  const startedAt = new Date();
  await markScheduledRunState(scheduledRunId, {
    _id: scheduledRunId,
    scheduleId,
    ...buildCellOwnerSelector(
      invocationDoc.sheetDocumentId,
      invocationDoc.sheetId,
      invocationDoc.cellId,
    ),
    dueAt,
    targetSnapshot: invocationDoc.target || null,
    status: SCHEDULE_RUN_STATUSES.RUNNING,
    statusText: 'Running scheduled invocation',
    jobId: String((job && job._id) || ''),
    startedAt,
    completedAt: null,
    result: null,
    error: '',
  });
  try {
    await executeScheduledInvocationTarget(invocationDoc);
    const now = new Date();
    const { nextRunAt } = await advanceScheduledInvocationAfterCompletion(
      scheduleId,
      dueAt,
      {
        lastRunId: scheduledRunId,
        completedAt: now,
        markExecuted: true,
      },
    );
    await markScheduledRunState(scheduledRunId, {
      status: SCHEDULE_RUN_STATUSES.COMPLETED,
      statusText: 'Completed scheduled invocation',
      completedAt: now,
      result: {
        nextRunAt,
      },
      error: '',
    });
    return { ran: true, nextRunAt, scheduledRunId, scheduleId };
  } catch (error) {
    const failedAt = new Date();
    await markScheduledRunState(scheduledRunId, {
      status: SCHEDULE_RUN_STATUSES.FAILED,
      statusText: 'Scheduled invocation failed',
      completedAt: failedAt,
      error:
        error && error.message ? String(error.message || '') : String(error || ''),
    });
    throw error;
  }
}

async function handleResolvedScheduledInvocationRequest(request) {
  const source = request && typeof request === 'object' ? request : {};
  if (normalizeText(source.scope).toLowerCase() !== 'scheduled-invocation') return;
  const requestStatus = normalizeText(source.status).toLowerCase();
  if (
    requestStatus !== ACTION_REQUEST_STATUSES.CONFIRMED &&
    requestStatus !== ACTION_REQUEST_STATUSES.CANCELLED
  ) return;
  const scheduledRunId = normalizeText(source.runId);
  if (!scheduledRunId) return;
  const scheduledRun = await ScheduledRuns.findOneAsync(scheduledRunId);
  if (!scheduledRun) return;
  const currentStatus = normalizeText(scheduledRun.status).toLowerCase();
  if (
    currentStatus === SCHEDULE_RUN_STATUSES.COMPLETED ||
    currentStatus === SCHEDULE_RUN_STATUSES.RUNNING ||
    currentStatus === SCHEDULE_RUN_STATUSES.FAILED ||
    currentStatus === SCHEDULE_RUN_STATUSES.CANCELLED
  ) {
    return;
  }
  const scheduleId = normalizeText(scheduledRun.scheduleId);
  const invocationDoc = await ScheduledInvocations.findOneAsync(scheduleId);
  if (!invocationDoc) return;
  const dueAt =
    scheduledRun.dueAt instanceof Date ? scheduledRun.dueAt : new Date();

  if (requestStatus === ACTION_REQUEST_STATUSES.CANCELLED) {
    const cancelledAt = new Date();
    const { nextRunAt } = await advanceScheduledInvocationAfterCompletion(
      scheduleId,
      dueAt,
      {
        lastRunId: scheduledRunId,
        completedAt: cancelledAt,
        markExecuted: false,
      },
    );
    await markScheduledRunState(scheduledRunId, {
      status: SCHEDULE_RUN_STATUSES.CANCELLED,
      statusText: 'Cancelled by user',
      actionRequestId: normalizeText(source._id),
      actionRequestStatus: requestStatus,
      completedAt: cancelledAt,
      result: {
        nextRunAt,
      },
      error: '',
    });
    return;
  }

  const startedAt = new Date();
  await markScheduledRunState(scheduledRunId, {
    status: SCHEDULE_RUN_STATUSES.RUNNING,
    statusText: 'Running scheduled invocation',
    actionRequestId: normalizeText(source._id),
    actionRequestStatus: requestStatus,
    startedAt,
    completedAt: null,
    error: '',
  });
  try {
    await executeScheduledInvocationTarget(invocationDoc);
    const completedAt = new Date();
    const { nextRunAt } = await advanceScheduledInvocationAfterCompletion(
      scheduleId,
      dueAt,
      {
        lastRunId: scheduledRunId,
        completedAt,
        markExecuted: true,
      },
    );
    await markScheduledRunState(scheduledRunId, {
      status: SCHEDULE_RUN_STATUSES.COMPLETED,
      statusText: 'Completed scheduled invocation',
      actionRequestId: normalizeText(source._id),
      actionRequestStatus: requestStatus,
      completedAt,
      result: {
        nextRunAt,
      },
      error: '',
    });
  } catch (error) {
    const failedAt = new Date();
    await markScheduledRunState(scheduledRunId, {
      status: SCHEDULE_RUN_STATUSES.FAILED,
      statusText: 'Scheduled invocation failed',
      actionRequestId: normalizeText(source._id),
      actionRequestStatus: requestStatus,
      completedAt: failedAt,
      error:
        error && error.message ? String(error.message || '') : String(error || ''),
    });
    throw error;
  }
}

registerActionRequestResolutionHandler(async (request) => {
  try {
    await handleResolvedScheduledInvocationRequest(request);
  } catch (error) {
    console.error('[schedules] failed to resolve scheduled invocation request', error);
  }
});

registerJobHandler('schedules.run_cell', {
  description: 'Recompute a scheduled workbook cell and enqueue its next run',
  timeoutMs: 180_000,
  payloadSchema: {
    scheduleId: String,
  },
  idempotencyStrategy:
    'dedupeKey is derived from schedule id and the scheduled nextRunAt timestamp',
  run: runScheduledCellJob,
});

registerJobHandler('schedules.run_invocation', {
  description: 'Execute an explicit scheduled invocation and enqueue its next run',
  timeoutMs: 180_000,
  payloadSchema: {
    scheduleId: String,
    forceRunNow: Match.Optional(Boolean),
  },
  idempotencyStrategy:
    'dedupeKey is derived from scheduled invocation id and the scheduled nextRunAt timestamp',
  run: runScheduledInvocationJob,
});

registerMethods({
  async 'schedules.getCell'(sheetDocumentId, sheetId, cellId) {
    check(sheetDocumentId, String);
    check(sheetId, String);
    check(cellId, String);
    return null;
  },
  async 'schedules.getByOwner'(sheetDocumentId, sheetId, cellId) {
    check(sheetDocumentId, String);
    check(sheetId, String);
    check(cellId, String);
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
    return ScheduledInvocations.findOneAsync(
      scheduledInvocationIdForCell(sheetDocumentId, sheetId, cellId),
    );
  },
  async 'schedules.listRunsForCell'(sheetDocumentId, sheetId, cellId, limit = 100) {
    check(sheetDocumentId, String);
    check(sheetId, String);
    check(cellId, String);
    check(limit, Match.Optional(Number));
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return [];
    return ScheduledRuns.find(
      buildCellOwnerSelector(sheetDocumentId, sheetId, cellId),
      {
        sort: { createdAt: -1, dueAt: -1 },
        limit: Math.max(1, Math.min(500, parseInt(limit, 10) || 100)),
      },
    ).fetchAsync();
  },
  async 'schedules.getRun'(runId) {
    check(runId, String);
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
    return ScheduledRuns.findOneAsync(String(runId || '').trim());
  },
  async 'schedules.pause'(scheduleId) {
    check(scheduleId, String);
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
    const invocationDoc = ensureMutableExplicitInvocation(
      await ScheduledInvocations.findOneAsync(normalizeText(scheduleId)),
    );
    await removePendingScheduledInvocationJobs([invocationDoc._id]);
    await ScheduledInvocations.updateAsync(
      { _id: invocationDoc._id },
      {
        $set: {
          status: SCHEDULE_STATUSES.PAUSED,
          nextRunAt: null,
          updatedAt: new Date(),
        },
      },
    );
    const updated = await ScheduledInvocations.findOneAsync(invocationDoc._id);
    publishSchedulesEvent('schedules.invocation.updated', {
      scheduleId: invocationDoc._id,
      sheetDocumentId: invocationDoc.sheetDocumentId,
      sheetId: invocationDoc.sheetId,
      cellId: invocationDoc.cellId,
      status: SCHEDULE_STATUSES.PAUSED,
      nextRunAt: null,
      action: 'pause',
    });
    await patchScheduledInvocationOwnerDisplay(updated, {
      status: SCHEDULE_STATUSES.PAUSED,
      nextRunAt: null,
    });
    return updated;
  },
  async 'schedules.resume'(scheduleId) {
    check(scheduleId, String);
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
    const invocationDoc = ensureMutableExplicitInvocation(
      await ScheduledInvocations.findOneAsync(normalizeText(scheduleId)),
    );
    if (normalizeScheduleStatus(invocationDoc.status) === SCHEDULE_STATUSES.DISABLED) {
      throw new Error('Removed schedules are recreated by editing the formula, not by resuming');
    }
    const nextRunAt = computeCellScheduleNextRun(invocationDoc.scheduleSpec, new Date());
    await removePendingScheduledInvocationJobs([invocationDoc._id]);
    await ScheduledInvocations.updateAsync(
      { _id: invocationDoc._id },
      {
        $set: {
          status: SCHEDULE_STATUSES.ACTIVE,
          nextRunAt,
          updatedAt: new Date(),
        },
      },
    );
    const updated = await ScheduledInvocations.findOneAsync(invocationDoc._id);
    if (updated && updated.nextRunAt instanceof Date) {
      await enqueueNextScheduledInvocationRun(updated);
    }
    publishSchedulesEvent('schedules.invocation.updated', {
      scheduleId: invocationDoc._id,
      sheetDocumentId: invocationDoc.sheetDocumentId,
      sheetId: invocationDoc.sheetId,
      cellId: invocationDoc.cellId,
      status: SCHEDULE_STATUSES.ACTIVE,
      nextRunAt,
      action: 'resume',
    });
    await patchScheduledInvocationOwnerDisplay(updated, {
      status: SCHEDULE_STATUSES.ACTIVE,
      nextRunAt,
    });
    return updated;
  },
  async 'schedules.delete'(scheduleId) {
    check(scheduleId, String);
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
    const invocationDoc = ensureMutableExplicitInvocation(
      await ScheduledInvocations.findOneAsync(normalizeText(scheduleId)),
    );
    await removePendingScheduledInvocationJobs([invocationDoc._id]);
    await ScheduledInvocations.updateAsync(
      { _id: invocationDoc._id },
      {
        $set: {
          status: SCHEDULE_STATUSES.DISABLED,
          nextRunAt: null,
          updatedAt: new Date(),
        },
      },
    );
    const updated = await ScheduledInvocations.findOneAsync(invocationDoc._id);
    publishSchedulesEvent('schedules.invocation.updated', {
      scheduleId: invocationDoc._id,
      sheetDocumentId: invocationDoc.sheetDocumentId,
      sheetId: invocationDoc.sheetId,
      cellId: invocationDoc.cellId,
      status: SCHEDULE_STATUSES.DISABLED,
      nextRunAt: null,
      action: 'delete',
    });
    await patchScheduledInvocationOwnerDisplay(updated, {
      status: SCHEDULE_STATUSES.DISABLED,
      nextRunAt: null,
    });
    return updated;
  },
  async 'schedules.runNow'(scheduleId) {
    check(scheduleId, String);
    if (!SERVER_SIDE_SCHEDULES_ENABLED) return null;
    const invocationDoc = ensureMutableExplicitInvocation(
      await ScheduledInvocations.findOneAsync(normalizeText(scheduleId)),
    );
    if (normalizeScheduleStatus(invocationDoc.status) !== SCHEDULE_STATUSES.ACTIVE) {
      throw new Error('Schedule must be active before running now');
    }
    const job = await enqueueImmediateScheduledInvocationRun(invocationDoc, new Date());
    publishSchedulesEvent('schedules.invocation.updated', {
      scheduleId: invocationDoc._id,
      sheetDocumentId: invocationDoc.sheetDocumentId,
      sheetId: invocationDoc.sheetId,
      cellId: invocationDoc.cellId,
      status: normalizeText(invocationDoc.status),
      nextRunAt: invocationDoc.nextRunAt || null,
      action: 'run-now',
      reason: normalizeText(job && job._id),
    });
    return {
      ok: true,
      jobId: normalizeText(job && job._id),
      scheduleId: invocationDoc._id,
    };
  },
});
