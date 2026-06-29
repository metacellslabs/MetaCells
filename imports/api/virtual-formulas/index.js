import crypto from 'crypto';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import {
  decodeFromStorage,
} from '../../../lib/db.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { getActiveChannelPayloadMap } from '../channels/runtime-state.js';
import {
  deferJobExecution,
  DeadLetterJobs,
  enqueueDurableJob,
  hydrateJobRecordPayload,
  JOB_STATUS,
  Jobs,
  registerJobHandler,
} from '../jobs/index.js';
import {
  ASYNC_CONTINUATION_KIND,
  registerAsyncContinuationHandler,
} from '../async-continuations/index.js';
import { parseAttachmentSourceValue } from '../artifacts/index.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import { getWorkbookCellRecord } from '../sheets/cell-record-helpers.js';
import { listOperationTimeline } from '../operation-runtime/index.js';
import { getRegisteredChannelConnectorById } from '../channels/connectors/index.js';
import { getCardProviderBlueprintById } from '../channels/extensions/card-provider/registry.js';
import { getSocialProviderBlueprintById } from '../channels/extensions/social-provider/registry.js';
import { sendMobilePushForAutomationRun } from '../push/index.js';
import {
  externalizeVirtualFormulaCheckpointPayloadValue,
  externalizeVirtualFormulaPayloadValue,
  externalizeVirtualFormulaStepOutputValue,
  hydrateVirtualFormulaPayloadRefsDeep,
  hydrateVirtualFormulaRunCheckpointRecord,
  hydrateVirtualFormulaRunRecord,
  hydrateVirtualFormulaRunStepRecord,
} from './payload-store.js';
import { getAdvanceJobTimeoutDecision } from './advance-reconcile.js';
import {
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  RUNTIME_STATUS_CODES,
  CONTENT_KINDS,
  FORMULA_RESULT_KINDS,
  TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES,
  VIRTUAL_FORMULA_RUN_PHASES,
  VIRTUAL_FORMULA_RUN_STATUSES,
  VIRTUAL_FORMULA_STEP_KINDS,
  VIRTUAL_FORMULA_TRIGGER_KINDS,
  WORKBOOK_OBJECT_KINDS,
  getArtifactStatusText,
  getAttachmentLifecycle,
  isRuntimeInvocationPending,
  normalizeArtifactStatus,
  runtimeStatusText,
} from '../../lib/cell-state.js';
import { RUNTIME_VALUE_MARKERS } from '../../lib/runtime-results.js';

export const VirtualFormulaDefinitions = defineModel(
  'virtual_formula_definitions',
);
export const VirtualFormulaInstallations = defineModel(
  'virtual_formula_installations',
);
export const VirtualFormulaRuns = defineModel('virtual_formula_runs', {
  store: 'runtime',
});
export const VirtualFormulaWatchers = defineModel('virtual_formula_watchers', {
  store: 'runtime',
});
export const VirtualFormulaRunCommits = defineModel(
  'virtual_formula_run_commits',
  { store: 'runtime' },
);
export const VirtualFormulaRunSteps = defineModel('virtual_formula_run_steps', {
  store: 'runtime',
});
export const VirtualFormulaRunOperations = defineModel(
  'virtual_formula_run_operations',
  { store: 'runtime' },
);
export const VirtualFormulaRunCheckpoints = defineModel(
  'virtual_formula_run_checkpoints',
  { store: 'runtime' },
);
export const VirtualFormulaRunOutputProjections = defineModel(
  'virtual_formula_run_output_projections',
  { store: 'runtime' },
);

let refreshRuntimeInvocationHook = null;
let evaluateRuntimeCellHook = null;
let reconcileRuntimeAttachmentsHook = null;
const installedVirtualFormulaDefinitionsCache = new Map();
const INSTALLED_VIRTUAL_FORMULA_DEFINITIONS_TTL_MS = 1_000;
const VIRTUAL_FORMULAS_EVENT_SCOPE = 'virtual-formulas';
const VIRTUAL_FORMULA_ADVANCE_JOB_TYPE = 'virtual_formulas.advance_run';
const VIRTUAL_FORMULA_RUN_LEASE_MS = 60_000;
const VIRTUAL_FORMULA_ENQUEUE_LEASE_MS = 5_000;
const VIRTUAL_FORMULA_RECONCILE_WAIT_GRACE_MS = 30_000;
const virtualFormulaMonitorCache = new Map();

const ACTIVE_JOB_STATUSES = new Set([
  JOB_STATUS.QUEUED,
  JOB_STATUS.LEASED,
  JOB_STATUS.RUNNING,
  JOB_STATUS.RETRYING,
]);
const TERMINAL_JOB_STATUSES = new Set([
  JOB_STATUS.COMPLETED,
  JOB_STATUS.FAILED,
  JOB_STATUS.CANCELLED,
]);
const VIRTUAL_FORMULA_ATTACHMENT_PRODUCER_JOB_TYPES = [
  'ai.generate_image',
  'ai.generate_video',
  'ai.request_chat',
];
const DUPLICATE_COMPLETED_JOB_ERROR = 'Cancelled as duplicate of completed job';

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function withMonitorCache(key, ttlMs, load) {
  const normalizedKey = String(key || '').trim();
  const current = virtualFormulaMonitorCache.get(normalizedKey);
  const now = Date.now();
  if (current && current.expiresAt > now && current.data !== undefined) {
    return Promise.resolve(current.data);
  }
  if (current && current.promise) {
    return current.promise;
  }
  const promise = Promise.resolve()
    .then(load)
    .then((data) => {
      virtualFormulaMonitorCache.set(normalizedKey, {
        data,
        promise: null,
        expiresAt: Date.now() + Math.max(50, Number(ttlMs) || 250),
      });
      return data;
    })
    .catch((error) => {
      virtualFormulaMonitorCache.delete(normalizedKey);
      throw error;
    });
  virtualFormulaMonitorCache.set(normalizedKey, {
    data: undefined,
    promise,
    expiresAt: now + Math.max(50, Number(ttlMs) || 250),
  });
  return promise;
}

function sha1(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex');
}

function stableStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(null);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function shaRevision(value) {
  return `sha1:${sha1(stableStringify(value))}`;
}

function normalizeRevisionId(value) {
  return String(value || '').trim();
}

function buildVirtualFormulaRevisionParts(pkg) {
  const source = asPlainObject(pkg);
  const definition = asPlainObject(source.definition);
  const defaults = asPlainObject(definition.defaults);
  const contract = {
    inputs: Array.isArray(definition.inputs) ? definition.inputs : [],
    outputs: Array.isArray(definition.outputs) ? definition.outputs : [],
    resourceRoles: Array.isArray(definition.resourceRoles) ? definition.resourceRoles : [],
    requiredChannels: Array.isArray(definition.requiredChannels)
      ? definition.requiredChannels
      : [],
    capabilities: Array.isArray(definition.capabilities) ? definition.capabilities : [],
    runtimeInputCells: Array.isArray(defaults.runtimeInputCells)
      ? defaults.runtimeInputCells
      : [],
    portableInputRefs: Array.isArray(defaults.portableInputRefs)
      ? defaults.portableInputRefs
      : [],
    runtimeOutputs: Array.isArray(defaults.runtimeOutputs) ? defaults.runtimeOutputs : [],
    portableOutputRefs: Array.isArray(defaults.portableOutputRefs)
      ? defaults.portableOutputRefs
      : [],
  };
  const graph = {
    executionGraph: asPlainObject(definition.executionGraph),
    portableExecution: defaults.portableExecution || null,
    portableWorkbookSnapshot: defaults.portableWorkbookSnapshot || null,
    bundledResources: Array.isArray(definition.bundledResources)
      ? definition.bundledResources
      : [],
    configurableCells: Array.isArray(definition.configurableCells)
      ? definition.configurableCells
      : [],
  };
  const metadata = {
    title: String(definition.title || source.manifest?.title || '').trim(),
    description: String(definition.description || source.manifest?.description || '').trim(),
    tags: normalizeStringArray(source.manifest?.tags || source.metadata?.tags),
  };
  return {
    contract,
    graph,
    metadata,
    contractHash: shaRevision(contract),
    graphHash: shaRevision(graph),
    metadataHash: shaRevision(metadata),
  };
}

function compareVirtualFormulaRevisionParts(previousParts, nextParts) {
  const changes = [];
  const previous = previousParts && typeof previousParts === 'object' ? previousParts : {};
  const next = nextParts && typeof nextParts === 'object' ? nextParts : {};
  if (previous.contractHash && previous.contractHash !== next.contractHash) {
    changes.push({
      type: 'contract_changed',
      compatibility: 'breaking',
      label: 'Inputs, outputs, resources, channels, or runtime contract changed',
    });
  }
  if (previous.graphHash && previous.graphHash !== next.graphHash) {
    changes.push({
      type: 'execution_graph_changed',
      compatibility: 'compatible',
      label: 'Internal execution graph or portable snapshot changed',
    });
  }
  if (previous.metadataHash && previous.metadataHash !== next.metadataHash) {
    changes.push({
      type: 'metadata_changed',
      compatibility: 'compatible',
      label: 'Title, description, or tags changed',
    });
  }
  return changes;
}

function bumpVirtualFormulaVersion(previousVersion, changeKind) {
  const text = String(previousVersion || '').trim();
  const parts = text.split('.').map((part) => Number(part));
  const major = Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : 1;
  const minor = Number.isFinite(parts[1]) && parts[1] >= 0 ? parts[1] : 0;
  const patch = Number.isFinite(parts[2]) && parts[2] >= 0 ? parts[2] : 0;
  const kind = String(changeKind || '').trim().toLowerCase();
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function omitRevisionMetadata(value) {
  const source = asPlainObject(value);
  const {
    packageRevisionId,
    formulaVersion,
    snapshotFormatVersion,
    previousRevisionId,
    revisionSummary,
    changeKind,
    ...rest
  } = source;
  return rest;
}

function buildVirtualFormulaRevisionEntry(pkg, options = {}) {
  const source = asPlainObject(pkg);
  const definition = asPlainObject(source.definition);
  const metadata = asPlainObject(source.metadata);
  const manifest = asPlainObject(source.manifest);
  const parts = buildVirtualFormulaRevisionParts(source);
  const packageHash = shaRevision({
    definition: omitRevisionMetadata(definition),
    manifest: omitRevisionMetadata(manifest),
    metadata,
  });
  const revisionId = normalizeRevisionId(
    definition.packageRevisionId || manifest.packageRevisionId || packageHash,
  );
  const previousRevision = asPlainObject(options.previousRevision);
  const previousParts = previousRevision.hashes || {};
  const changes = previousRevision.revisionId
    ? compareVirtualFormulaRevisionParts(previousParts, parts)
    : [
        {
          type: 'initial_revision',
          compatibility: 'compatible',
          label: 'Initial formula revision',
        },
      ];
  const compatibility = changes.some(
    (entry) => String(entry && entry.compatibility || '').trim() === 'breaking',
  )
    ? 'breaking'
    : 'compatible';
  const requestedChangeKind = String(options.changeKind || definition.changeKind || '').trim().toLowerCase();
  const changeKind =
    requestedChangeKind ||
    (compatibility === 'breaking'
      ? 'major'
      : changes.some((entry) => String(entry && entry.type || '') === 'execution_graph_changed')
        ? 'patch'
        : 'patch');
  const previousPackageHash = String(previousRevision.hashes && previousRevision.hashes.packageHash || '').trim();
  const packageChanged = !!previousRevision.revisionId && previousPackageHash !== packageHash;
  const requestedFormulaVersion = String(
    definition.formulaVersion || manifest.formulaVersion || '',
  ).trim();
  const fallbackFormulaVersion = String(definition.version || manifest.packageVersion || '1').trim();
  const formulaVersion = packageChanged
    ? requestedFormulaVersion && requestedFormulaVersion !== String(previousRevision.formulaVersion || '').trim()
      ? requestedFormulaVersion
      : bumpVirtualFormulaVersion(previousRevision.formulaVersion, changeKind)
    : String(previousRevision.formulaVersion || requestedFormulaVersion || fallbackFormulaVersion).trim();
  return {
    revisionId,
    formulaVersion,
    snapshotFormatVersion: Math.max(
      1,
      Number(definition.snapshotFormatVersion || definition.snapshotVersion) || 1,
    ),
    previousRevisionId: normalizeRevisionId(
      definition.previousRevisionId ||
        (previousRevision.revisionId && previousRevision.revisionId !== revisionId
          ? previousRevision.revisionId
          : ''),
    ),
    createdAt: String(options.createdAt || manifest.exportedAt || '').trim() || new Date().toISOString(),
    createdByUserId: String(options.createdByUserId || metadata.authorId || '').trim(),
    source: {
      workbookId: String(metadata.sourceWorkbookId || '').trim(),
      sheetId: String(metadata.sourceSheetId || '').trim(),
      definitionCellId: String(
        asPlainObject(asPlainObject(definition.defaults).runtimeDefinitionCell).cellId || '',
      )
        .trim()
        .toUpperCase(),
      sourceWorkbookVersion: Number(metadata.sourceWorkbookVersion) || 0,
    },
    changeKind,
    compatibility,
    hashes: {
      packageHash,
      contractHash: parts.contractHash,
      graphHash: parts.graphHash,
      metadataHash: parts.metadataHash,
    },
    changes,
    summary: String(options.summary || definition.revisionSummary || '').trim(),
  };
}

function attachVirtualFormulaRevisionMetadata(pkg, revision) {
  const source = asPlainObject(pkg);
  const entry = asPlainObject(revision);
  return {
    ...source,
    manifest: {
      ...asPlainObject(source.manifest),
      packageRevisionId: String(entry.revisionId || '').trim(),
      formulaVersion: String(entry.formulaVersion || '').trim(),
      snapshotFormatVersion: Number(entry.snapshotFormatVersion) || 1,
    },
    definition: {
      ...asPlainObject(source.definition),
      packageRevisionId: String(entry.revisionId || '').trim(),
      formulaVersion: String(entry.formulaVersion || '').trim(),
      snapshotFormatVersion: Number(entry.snapshotFormatVersion) || 1,
      previousRevisionId: String(entry.previousRevisionId || '').trim(),
    },
  };
}

function appendVirtualFormulaRevisionHistory(existingRecord, revision) {
  const existingHistory = Array.isArray(existingRecord && existingRecord.revisionHistory)
    ? existingRecord.revisionHistory
    : [];
  const revisionId = String(revision && revision.revisionId ? revision.revisionId : '').trim();
  if (!revisionId) return existingHistory;
  const filtered = existingHistory.filter(
    (entry) => String(entry && entry.revisionId ? entry.revisionId : '').trim() !== revisionId,
  );
  filtered.push(revision);
  return filtered.slice(-50);
}

function buildDefinitionRevisionBinding(definitionRecord) {
  const record = asPlainObject(definitionRecord);
  const definition = asPlainObject(record.definition);
  const manifest = asPlainObject(record.manifest);
  const latestRevision = asPlainObject(record.latestRevision);
  return {
    packageRevisionId: String(
      record.latestRevisionId ||
        latestRevision.revisionId ||
        definition.packageRevisionId ||
        manifest.packageRevisionId ||
        '',
    ).trim(),
    formulaVersion: String(
      latestRevision.formulaVersion ||
        definition.formulaVersion ||
        manifest.formulaVersion ||
        definition.version ||
        '',
    ).trim(),
    snapshotFormatVersion: Math.max(
      1,
      Number(
        latestRevision.snapshotFormatVersion ||
          definition.snapshotFormatVersion ||
          manifest.snapshotFormatVersion,
      ) || 1,
    ),
  };
}

export function buildVirtualFormulaPackageRevision(pkg, previousRevision = {}) {
  const normalized = normalizeVirtualFormulaPackage(pkg);
  const revision = buildVirtualFormulaRevisionEntry(normalized, {
    previousRevision: asPlainObject(previousRevision),
  });
  return {
    package: attachVirtualFormulaRevisionMetadata(normalized, revision),
    revision,
  };
}

function compactLargeString(value, limit = 4096) {
  const text = String(value == null ? '' : value);
  if (text.length <= limit) return text;
  const preview = text.slice(0, 512);
  return `[omitted large text len=${text.length} sha1=${sha1(text).slice(0, 12)}]\n${preview}\n...[truncated]`;
}

function compactLargeValue(value, depth = 0) {
  if (depth > 8) return '[omitted deep value]';
  if (typeof value === 'string') {
    return compactLargeString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => compactLargeValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const next = {};
    Object.keys(value).forEach((key) => {
      next[key] = compactLargeValue(value[key], depth + 1);
    });
    return next;
  }
  return value;
}

async function getVirtualFormulaRunByIdHydrated(runId) {
  const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
  return hydrateVirtualFormulaRunForRead(run);
}

async function listRunStepsHydratedInternal(runId) {
  const steps = await listRunStepsInternal(runId);
  const hydrated = [];
  for (let index = 0; index < steps.length; index += 1) {
    hydrated.push(await hydrateVirtualFormulaRunStepRecord(steps[index]));
  }
  return hydrated;
}

async function listRunCheckpointsHydratedInternal(runId) {
  const checkpoints = await VirtualFormulaRunCheckpoints.find(
    { runId: String(runId || '').trim() },
    { sort: { sequence: 1, createdAt: 1 } },
  ).fetchAsync();
  const hydrated = [];
  for (let index = 0; index < checkpoints.length; index += 1) {
    hydrated.push(
      await hydrateVirtualFormulaRunCheckpointRecord(checkpoints[index]),
    );
  }
  return hydrated;
}

function buildPendingAttachmentInvocationFromOutput(run, output) {
  const source = asPlainObject(output);
  const attachment =
    parseAttachmentSourceValue(
      Object.prototype.hasOwnProperty.call(source, 'computedValue')
        ? source.computedValue
        : null,
    ) ||
    parseAttachmentSourceValue(
      Object.prototype.hasOwnProperty.call(source, 'displayValue')
        ? source.displayValue
        : null,
    ) ||
    null;
  if (!attachment) return {};
  const lifecycle = getAttachmentLifecycle(attachment);
  if (lifecycle !== ARTIFACT_LIFECYCLES.PENDING) {
    return {};
  }

  const statusText = String(
    getArtifactStatusText(attachment.artifactStatus, attachment.generatedAs) ||
      attachment.statusText ||
      source.displayValue ||
      source.statusText ||
      run.statusText ||
      runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_GENERATED_ATTACHMENT),
  ).trim();
  return {
    pending: true,
    kind: 'attachment',
    waitingOn: ['attachment.processing'],
    statusText,
    upstreamSheetId: String(run.activeSheetId || '').trim(),
    upstreamCellId: String(run.rootCellId || '').trim().toUpperCase(),
    attachment: {
      name: String(attachment.name || '').trim(),
      type: String(attachment.type || '').trim(),
      pending: true,
      converting:
        normalizeArtifactStatus(attachment.artifactStatus) ===
        ARTIFACT_STATUSES.CONVERTING,
      binaryArtifactId: String(attachment.binaryArtifactId || '').trim(),
      contentArtifactId: String(attachment.contentArtifactId || '').trim(),
    },
  };
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isVirtualFormulaPlaceholderValue(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return false;
  return (
    text === '...' ||
    /^#(?:WAITING|PENDING|LOADING|BUSY|RUNNING|N\/A|VALUE|ERROR)!?$/i.test(text)
  );
}

function getCollectionModel(store, collectionName) {
  const normalizedStore = String(store || 'state').trim().toLowerCase() === 'runtime'
    ? 'runtime'
    : 'state';
  const normalizedCollectionName = String(collectionName || '').trim();
  if (!normalizedCollectionName) return null;
  if (normalizedCollectionName === 'virtual_formula_definitions' && normalizedStore === 'state') {
    return VirtualFormulaDefinitions;
  }
  if (normalizedCollectionName === 'sheets' && normalizedStore === 'state') {
    return defineModel('sheets', { timestamps: false });
  }
  return defineModel(normalizedCollectionName, {
    store: normalizedStore,
    timestamps: false,
  });
}

async function loadCollectionDocs(store, collectionName, options = {}) {
  const model = getCollectionModel(store, collectionName);
  if (!model) return [];
  const source = asPlainObject(options);
  const docLikePatterns = (Array.isArray(source.docLikePatterns) ? source.docLikePatterns : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
  const docs = await model.find({}).fetchAsync();
  if (!docLikePatterns.length) return docs;
  return docs.filter((doc) => {
    const serialized = JSON.stringify(doc || {});
    return docLikePatterns.every((pattern) => serialized.includes(pattern));
  });
}

async function loadCollectionDocById(store, collectionName, id) {
  const model = getCollectionModel(store, collectionName);
  const normalizedId = String(id || '').trim();
  if (!model || !normalizedId) return null;
  return model.findByIdAsync(normalizedId);
}

function nowDate() {
  return new Date();
}

function getDateValue(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getElapsedMsSince(value) {
  const date = getDateValue(value);
  if (!date) return Infinity;
  return Math.max(0, Date.now() - date.getTime());
}

function isManualCancellationErrorMessage(message) {
  return String(message || '').trim().toLowerCase() === 'cancelled manually';
}

function pickMeaningfulProducerFailure(jobsInput, deadLettersInput) {
  const jobs = Array.isArray(jobsInput) ? jobsInput : [];
  const deadLetters = Array.isArray(deadLettersInput) ? deadLettersInput : [];

  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    const status = String(job && job.status ? job.status : '').trim().toLowerCase();
    const lastError = String(job && job.lastError ? job.lastError : '').trim();
    if (status === JOB_STATUS.FAILED && lastError) {
      return { source: 'job', record: job };
    }
  }

  for (let index = 0; index < deadLetters.length; index += 1) {
    const deadLetter = deadLetters[index];
    const lastError = String(
      deadLetter && deadLetter.lastError ? deadLetter.lastError : '',
    ).trim();
    if (!lastError || isManualCancellationErrorMessage(lastError)) continue;
    return { source: 'dead-letter', record: deadLetter };
  }

  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    const status = String(job && job.status ? job.status : '').trim().toLowerCase();
    const lastError = String(job && job.lastError ? job.lastError : '').trim();
    if (!lastError || !TERMINAL_JOB_STATUSES.has(status)) continue;
    if (isManualCancellationErrorMessage(lastError)) continue;
    return { source: 'job', record: job };
  }

  const latestTerminalJob = jobs.find((job) =>
    TERMINAL_JOB_STATUSES.has(String(job && job.status ? job.status : '').trim().toLowerCase()),
  );
  if (latestTerminalJob) {
    return { source: 'job', record: latestTerminalJob };
  }
  if (deadLetters.length) {
    return { source: 'dead-letter', record: deadLetters[0] };
  }
  return { source: '', record: null };
}

function isMaterializedAttachmentReady(attachment) {
  const source = asPlainObject(attachment);
  if (!Object.keys(source).length) return false;
  return getAttachmentLifecycle(source) === ARTIFACT_LIFECYCLES.MATERIALIZED;
}

function getWorkbookCellAttachment(cell) {
  const source = asPlainObject(cell);
  return (
    parseAttachmentSourceValue(source.value) ||
    parseAttachmentSourceValue(source.source) ||
    parseAttachmentSourceValue(asPlainObject(source.runtime).value) ||
    parseAttachmentSourceValue(asPlainObject(source.runtime).source) ||
    null
  );
}

function isFormulaCellRecord(cell) {
  const source = asPlainObject(cell);
  return String(source.source || '').trim().charAt(0) === '=';
}

function getActualAttachmentCellRefForWait(run, waitStep) {
  const output = asPlainObject(waitStep && waitStep.output);
  const previousOutputs = asPlainObject(output.previousOutputs);
  const evalOutput = asPlainObject(previousOutputs[VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE]);
  const runtimeOutput = asPlainObject(evalOutput.runtimeOutput);
  const pendingInvocation = asPlainObject(output.pendingInvocation);
  const upstreamSheetId = String(pendingInvocation.upstreamSheetId || '').trim();
  const upstreamCellId = String(pendingInvocation.upstreamCellId || '').trim().toUpperCase();
  if (
    String(pendingInvocation.kind || '').trim().toLowerCase() === 'attachment' &&
    upstreamSheetId &&
    upstreamCellId
  ) {
    return {
      sheetId: upstreamSheetId,
      cellId: upstreamCellId,
      source: 'pending-invocation',
    };
  }
  const runtimeSheetId = String(runtimeOutput.sheetId || '').trim();
  const runtimeCellId = String(runtimeOutput.cellId || '').trim().toUpperCase();
  if (
    String(runtimeOutput.kind || '').trim().toLowerCase() === WORKBOOK_OBJECT_KINDS.CELL &&
    runtimeSheetId &&
    runtimeCellId
  ) {
    return {
      sheetId: runtimeSheetId,
      cellId: runtimeCellId,
      source: 'runtime-output',
    };
  }
  if (upstreamSheetId && upstreamCellId) {
    return {
      sheetId: upstreamSheetId,
      cellId: upstreamCellId,
      source: 'pending-invocation',
    };
  }
  return {
    sheetId: String(run.activeSheetId || '').trim(),
    cellId: String(run.rootCellId || '').trim().toUpperCase(),
    source: 'run-root',
  };
}

async function getLatestJobsForSourceCell(sheetDocumentId, activeSheetId, sourceCellId) {
  const workbookId = String(sheetDocumentId || '').trim();
  const sheetId = String(activeSheetId || '').trim();
  const cellId = String(sourceCellId || '').trim().toUpperCase();
  if (!workbookId || !sheetId || !cellId) {
    return {
      activeJob: null,
      latestJob: null,
      latestDeadLetter: null,
      jobs: [],
      deadLetters: [],
    };
  }
  const jobs = await Jobs.find(
    {
      type: { $in: VIRTUAL_FORMULA_ATTACHMENT_PRODUCER_JOB_TYPES },
      'payload.queueMeta.sheetDocumentId': workbookId,
      'payload.queueMeta.activeSheetId': sheetId,
      'payload.queueMeta.sourceCellId': cellId,
    },
    {
      sort: { createdAt: -1 },
      limit: 20,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        lastError: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
        failedAt: 1,
        result: 1,
      },
    },
  ).fetchAsync();
  const activeJob =
    jobs.find((job) => ACTIVE_JOB_STATUSES.has(String(job && job.status || '').trim().toLowerCase())) ||
    null;
  const latestJob = jobs[0] || null;
  const deadLetters = await DeadLetterJobs.find(
    {
      type: { $in: VIRTUAL_FORMULA_ATTACHMENT_PRODUCER_JOB_TYPES },
      'payload.queueMeta.sheetDocumentId': workbookId,
      'payload.queueMeta.activeSheetId': sheetId,
      'payload.queueMeta.sourceCellId': cellId,
    },
    {
      sort: { createdAt: -1 },
      limit: 5,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        lastError: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ).fetchAsync();
  return {
    activeJob,
    latestJob,
    latestDeadLetter: deadLetters[0] || null,
    jobs,
    deadLetters,
  };
}

function normalizeProducerJobResultContent(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  try {
    return JSON.stringify(value);
  } catch (error) {
    return String(value || '').trim();
  }
}

function isDuplicateCompletedJobCancellation(job) {
  const source = asPlainObject(job);
  return (
    String(source.status || '').trim().toLowerCase() === JOB_STATUS.CANCELLED &&
    String(source.lastError || '').trim() === DUPLICATE_COMPLETED_JOB_ERROR
  );
}

async function buildCompletedProducerResumeInput(producerJob, target, pendingInvocation, existingOutput = {}) {
  if (!producerJob) return null;
  if (String(producerJob.status || '').trim().toLowerCase() !== JOB_STATUS.COMPLETED) {
    return null;
  }
  const hydratedJob = await hydrateJobRecordPayload(producerJob);
  const resultContent = normalizeProducerJobResultContent(hydratedJob && hydratedJob.result);
  if (!resultContent) return null;
  const sourceSheetId = String(target && target.sheetId || '').trim();
  const sourceCellId = String(target && target.cellId || '').trim().toUpperCase();
  if (!sourceSheetId || !sourceCellId) return null;
  const previousOutput = asPlainObject(existingOutput);
  const pendingAppliedAIResultsByCell = asPlainObject(
    asPlainObject(pendingInvocation).appliedAIResultsByCell,
  );
  const previousAppliedAIResultsByCell = {
    ...pendingAppliedAIResultsByCell,
    ...asPlainObject(previousOutput.appliedAIResultsByCell),
  };
  const appliedKey = `${sourceSheetId}:${sourceCellId}`;
  if (
    Object.prototype.hasOwnProperty.call(previousAppliedAIResultsByCell, appliedKey) &&
    String(previousAppliedAIResultsByCell[appliedKey] || '').trim()
  ) {
    return null;
  }
  return {
    statusText: String(
      pendingInvocation && pendingInvocation.statusText
        ? pendingInvocation.statusText
        : 'Attachment became available',
    ).trim(),
    output: {
      waiting: false,
      ready: true,
      reconciled: true,
      source: 'completed-producer-job',
      producerJobId: String(producerJob._id || ''),
      sourceSheetId,
      sourceCellId,
      resultContent,
      appliedAIResultsByCell: {
        ...previousAppliedAIResultsByCell,
        [appliedKey]: resultContent,
      },
    },
  };
}

function getAttachmentDependencyRecoveryTargets(primaryTarget, pendingInvocation, waitStep) {
  const primary = {
    sheetId: String(primaryTarget && primaryTarget.sheetId || '').trim(),
    cellId: String(primaryTarget && primaryTarget.cellId || '').trim().toUpperCase(),
  };
  const pending = asPlainObject(pendingInvocation);
  const waitOutput = asPlainObject(waitStep && waitStep.output);
  const previousOutputs = asPlainObject(waitOutput.previousOutputs);
  const dependencySnapshot = asPlainObject(pending.dependencySnapshot);
  const dependencyCells = Array.isArray(dependencySnapshot.cells)
    ? dependencySnapshot.cells
    : [];
  const statusText = String(pending.statusText || '').trim();
  const mentionedCellIds = new Set(
    Array.from(statusText.matchAll(/@([A-Za-z]+[0-9]+)/g))
      .map((match) => String(match[1] || '').trim().toUpperCase())
      .filter(Boolean),
  );
  const seen = new Set();
  const targets = [];
  const addTarget = (entry) => {
    const sheetId = String(entry && entry.sheetId || primary.sheetId || '').trim();
    const cellId = String(entry && entry.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) return;
    const key = `${sheetId}:${cellId}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ sheetId, cellId });
  };
  addTarget(primary);
  Object.values(previousOutputs).forEach((output) => {
    const source = asPlainObject(output);
    addTarget(asPlainObject(source.runtimeOutput));
    const runtimeOutputs = Array.isArray(source.runtimeOutputs) ? source.runtimeOutputs : [];
    runtimeOutputs.forEach((entry) => addTarget(asPlainObject(entry)));
  });
  dependencyCells
    .filter((entry) => mentionedCellIds.has(String(entry && entry.cellId || '').trim().toUpperCase()))
    .forEach(addTarget);
  dependencyCells.forEach(addTarget);
  return targets;
}

async function getLatestAdvanceJobsForRun(runId) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) {
    return {
      activeJob: null,
      latestJob: null,
      latestDeadLetter: null,
    };
  }
  const fields = {
    _id: 1,
    type: 1,
    status: 1,
    lastError: 1,
    createdAt: 1,
    startedAt: 1,
    updatedAt: 1,
    completedAt: 1,
    failedAt: 1,
    timeoutMs: 1,
    heartbeatAt: 1,
  };
  const activeJob = await Jobs.findOneAsync(
    {
      type: VIRTUAL_FORMULA_ADVANCE_JOB_TYPE,
      'payload.runId': normalizedRunId,
      status: { $in: Array.from(ACTIVE_JOB_STATUSES) },
    },
    {
      sort: { updatedAt: -1, createdAt: -1 },
      fields,
    },
  );
  const jobs = await Jobs.find(
    {
      type: VIRTUAL_FORMULA_ADVANCE_JOB_TYPE,
      'payload.runId': normalizedRunId,
    },
    {
      sort: { createdAt: -1 },
      limit: 20,
      fields,
    },
  ).fetchAsync();
  const latestJob =
    jobs.find((job) => !isDuplicateCompletedJobCancellation(job)) ||
    jobs.find((job) => String(job && job.status || '').trim().toLowerCase() === JOB_STATUS.COMPLETED) ||
    jobs[0] ||
    null;
  const deadLetters = await DeadLetterJobs.find(
    {
      type: VIRTUAL_FORMULA_ADVANCE_JOB_TYPE,
      'payload.runId': normalizedRunId,
    },
    {
      sort: { createdAt: -1 },
      limit: 5,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        lastError: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ).fetchAsync();
  return {
    activeJob,
    latestJob,
    latestDeadLetter: deadLetters[0] || null,
  };
}

function parseStoredJsonValue(value) {
  if (value == null || typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return '';
  const firstChar = trimmed.charAt(0);
  const looksJson =
    firstChar === '{' ||
    firstChar === '[' ||
    trimmed === 'null' ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    /^-?\d+(\.\d+)?$/u.test(trimmed);
  if (!looksJson) return value;
  try {
    return decodeFromStorage(JSON.parse(trimmed));
  } catch (_error) {
    return value;
  }
}

function buildJsonFieldPattern(field, value) {
  const normalizedField = String(field || '').trim();
  const normalizedValue = String(value || '').trim();
  if (!normalizedField || !normalizedValue) return '';
  return `"${normalizedField}":${JSON.stringify(normalizedValue)}`;
}

function toTimestampMs(value) {
  if (value instanceof Date) return value.getTime();
  if (
    value &&
    typeof value === 'object' &&
    typeof value.__metacellsDate === 'string'
  ) {
    return Date.parse(value.__metacellsDate) || 0;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return Date.parse(String(value)) || Number(value) || 0;
  }
  return 0;
}

function getRunRecencyMs(run) {
  const source = asPlainObject(run);
  return Math.max(
    toTimestampMs(source.updatedAt),
    toTimestampMs(source.lastCommitAt),
    toTimestampMs(source.completedAt),
    toTimestampMs(source.failedAt),
    toTimestampMs(source.createdAt),
  );
}

function compareByRecencyDesc(left, right) {
  return getRunRecencyMs(right) - getRunRecencyMs(left);
}

function normalizeRecentRunSummaryRow(row, definitionsById = new Map()) {
  const source = asPlainObject(row);
  const definitionId = String(source.definitionId || '').trim();
  const definition = definitionsById.get(definitionId) || null;
  const invocationArgs = Array.isArray(source.invocationArgs) ? source.invocationArgs : [];
  const firstInvocationArg = invocationArgs.length
    ? invocationArgs[0]
    : parseStoredJsonValue(source.firstInvocationArg);
  const invocationArgSummary = String(source.invocationArgSummary || '').trim();
  return {
    _id: String(source._id || source.id || '').trim(),
    runId: String(source._id || source.id || '').trim(),
    definitionId,
    formulaName: String((definition && definition.name) || definitionId || '').trim(),
    formulaTitle: String(
      (definition && (definition.title || definition.name)) ||
        definitionId ||
        'Runtime Formula',
    ).trim(),
    argumentText: invocationArgSummary || summarizeInvocationArg(firstInvocationArg),
    invocationArgs:
      firstInvocationArg === undefined
        ? invocationArgSummary
          ? [invocationArgSummary]
          : []
        : compactLargeValue([firstInvocationArg]),
    invocationFormula: compactLargeString(String(source.invocationFormula || '').trim(), 240),
    status: String(source.status || '').trim(),
    statusText: compactLargeString(String(source.statusText || '').trim(), 240),
    currentStepId: String(source.currentStepId || '').trim(),
    currentPhase: String(source.currentPhase || '').trim(),
    waitingOn: normalizeStringArray(source.waitingOn || parseStoredJsonValue(source.waitingOn)),
    error: compactLargeString(String(source.error || '').trim(), 240),
    sheetDocumentId: String(source.sheetDocumentId || '').trim(),
    activeSheetId: String(source.activeSheetId || '').trim(),
    rootCellId: String(source.rootCellId || '').trim(),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    completedAt: source.completedAt || null,
    failedAt: source.failedAt || null,
    lastCommitAt: source.lastCommitAt || null,
  };
}

async function loadRecentRunMonitorRecords(limit, definitionsById = new Map()) {
  const rows = await VirtualFormulaRuns.find({}, {
    fields: {
      definitionId: 1,
      invocationArgs: 1,
      invocationArgSummary: 1,
      invocationFormula: 1,
      status: 1,
      statusText: 1,
      currentStepId: 1,
      currentPhase: 1,
      waitingOn: 1,
      error: 1,
      sheetDocumentId: 1,
      activeSheetId: 1,
      rootCellId: 1,
      createdAt: 1,
      updatedAt: 1,
      completedAt: 1,
      failedAt: 1,
      lastCommitAt: 1,
    },
  }).fetchAsync();
  rows.sort(compareByRecencyDesc);
  return rows
    .slice(0, Math.max(1, Number(limit) || 3))
    .map((row) => normalizeRecentRunSummaryRow(row, definitionsById));
}

async function loadRunMonitorRecordById(runId, definitionsById = new Map()) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return null;
  const row = await VirtualFormulaRuns.findByIdAsync(normalizedRunId, {
    fields: {
      definitionId: 1,
      invocationArgs: 1,
      invocationArgSummary: 1,
      invocationFormula: 1,
      status: 1,
      statusText: 1,
      currentStepId: 1,
      currentPhase: 1,
      waitingOn: 1,
      error: 1,
      sheetDocumentId: 1,
      activeSheetId: 1,
      rootCellId: 1,
      createdAt: 1,
      updatedAt: 1,
      completedAt: 1,
      failedAt: 1,
      lastCommitAt: 1,
    },
  });
  return row ? normalizeRecentRunSummaryRow(row, definitionsById) : null;
}

async function loadRunStepMonitorRecords(runId) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return [];
  const steps = await listRunStepsHydratedInternal(normalizedRunId);
  return steps.map((step) => normalizeRunStepMonitorRecord(step));
}

async function loadRunOperationTimeline(runId, rpcContext = null) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return [];
  try {
    return await listOperationTimeline(
      {
        ownerType: 'virtual-formula-run',
        runId: normalizedRunId,
      },
      { limit: 100 },
      rpcContext,
    );
  } catch (_error) {
    return [];
  }
}

async function loadRunCheckpointMonitorRecords(runId) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return [];
  const checkpoints = await listRunCheckpointsHydratedInternal(normalizedRunId);
  return checkpoints.map((checkpoint) =>
    normalizeRunCheckpointMonitorRecord(checkpoint),
  );
}

function isTerminalRunStatus(status) {
  return TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES.includes(
    String(status || '').trim().toLowerCase(),
  );
}

async function claimVirtualFormulaRunLease(runId, leaseOwner, leaseMs) {
  const normalizedRunId = String(runId || '').trim();
  const normalizedLeaseOwner = String(leaseOwner || '').trim();
  if (!normalizedRunId || !normalizedLeaseOwner) return null;
  const now = new Date();
  const leaseUntil = new Date(
    now.getTime() + Math.max(1_000, Number(leaseMs) || VIRTUAL_FORMULA_RUN_LEASE_MS),
  );
  const result = await VirtualFormulaRuns.rawCollection().findOneAndUpdate(
    {
      _id: normalizedRunId,
      $and: [
        { status: { $ne: VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED } },
        { status: { $ne: VIRTUAL_FORMULA_RUN_STATUSES.FAILED } },
        { status: { $ne: VIRTUAL_FORMULA_RUN_STATUSES.SUPERSEDED } },
        { status: { $ne: VIRTUAL_FORMULA_RUN_STATUSES.CANCELLED } },
      ],
      $or: [
        { leaseOwner: normalizedLeaseOwner },
        { leaseUntil: { $exists: false } },
        { leaseUntil: null },
        { leaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        leaseOwner: normalizedLeaseOwner,
        leaseUntil,
      },
    },
    { returnDocument: 'after' },
  );
  return result && result.value ? result.value : null;
}

async function releaseVirtualFormulaRunLease(runId, leaseOwner) {
  const normalizedRunId = String(runId || '').trim();
  const normalizedLeaseOwner = String(leaseOwner || '').trim();
  if (!normalizedRunId || !normalizedLeaseOwner) return;
  await VirtualFormulaRuns.updateAsync(
    {
      _id: normalizedRunId,
      leaseOwner: normalizedLeaseOwner,
    },
    {
      $set: {
        leaseOwner: '',
        leaseUntil: null,
      },
    },
  );
}

async function enqueueVirtualFormulaAdvance(runOrId, options = {}) {
  const opts = asPlainObject(options);
  const normalizedRunId =
    runOrId && typeof runOrId === 'object'
      ? String(runOrId._id || '').trim()
      : String(runOrId || '').trim();
  if (!normalizedRunId) return null;
  const run =
    runOrId && typeof runOrId === 'object' && runOrId._id
      ? runOrId
      : await VirtualFormulaRuns.findByIdAsync(normalizedRunId);
  if (!run || !run._id) return null;
  if (isTerminalRunStatus(run.status)) return null;
  let existingAdvance = await getLatestAdvanceJobsForRun(run._id);
  if (existingAdvance.activeJob) {
    return existingAdvance.activeJob;
  }
  const leaseOwner = `enqueue:${normalizedRunId}:${crypto.randomUUID()}`;
  const leasedRun = await claimVirtualFormulaRunLease(
    normalizedRunId,
    leaseOwner,
    VIRTUAL_FORMULA_ENQUEUE_LEASE_MS,
  );
  if (!leasedRun) {
    existingAdvance = await getLatestAdvanceJobsForRun(run._id);
    return existingAdvance.activeJob || VirtualFormulaRuns.findByIdAsync(normalizedRunId);
  }
  try {
    existingAdvance = await getLatestAdvanceJobsForRun(run._id);
    if (existingAdvance.activeJob) {
      return existingAdvance.activeJob;
    }
    if (isTerminalRunStatus(leasedRun.status)) return null;
    const payload = {
      runId: String(run._id || '').trim(),
      reason: String(opts.reason || '').trim(),
      stopAtStepIds: normalizeStringArray(opts.stopAtStepIds),
    };
    const enqueuedJob = await enqueueDurableJob({
      type: VIRTUAL_FORMULA_ADVANCE_JOB_TYPE,
      payload,
    });
    const latestJob =
      enqueuedJob && enqueuedJob._id
        ? await Jobs.findOneAsync(String(enqueuedJob._id || '').trim())
        : enqueuedJob;
    const latestStatus = String((latestJob && latestJob.status) || '').trim().toLowerCase();
    const latestError = String((latestJob && latestJob.lastError) || '').trim();
    if (
      latestStatus === JOB_STATUS.FAILED &&
      latestError.startsWith('Backend enqueue failed:')
    ) {
      return startRunExecutionInternal(leasedRun, {
        stopAtStepIds: normalizeStringArray(opts.stopAtStepIds),
      });
    }
    return latestJob || enqueuedJob;
  } finally {
    await releaseVirtualFormulaRunLease(normalizedRunId, leaseOwner);
  }
}

function summarizeInvocationArg(value) {
  if (typeof value === 'string') {
    return compactLargeString(value, 240).trim() || '—';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value == null) {
    return '—';
  }
  if (Array.isArray(value)) {
    return compactLargeString(JSON.stringify(compactLargeValue(value)), 240).trim() || '—';
  }
  if (typeof value === 'object') {
    const source = asPlainObject(value);
    const preferredText = [
      source.label,
      source.title,
      source.name,
      source.text,
      source.value,
      source.url,
      source.id,
    ]
      .map((item) => String(item || '').trim())
      .find(Boolean);
    if (preferredText) return compactLargeString(preferredText, 240).trim();
    return compactLargeString(JSON.stringify(compactLargeValue(source)), 240).trim() || '—';
  }
  return compactLargeString(String(value), 240).trim() || '—';
}

async function loadDefinitionDisplayMap() {
  const definitions = await loadCollectionDocs('state', 'virtual_formula_definitions');
  const result = new Map();
  definitions.forEach((entry) => {
    const source = asPlainObject(entry);
    const definition = asPlainObject(source.definition);
    const manifest = asPlainObject(source.manifest);
    const pkg = asPlainObject(source.package);
    const packageDefinition = asPlainObject(pkg.definition);
    const packageManifest = asPlainObject(pkg.manifest);
    const definitionId = String(
      definition.id || packageDefinition.id || '',
    ).trim();
    if (!definitionId) return;
    result.set(definitionId, {
      id: definitionId,
      name: String(
        definition.name ||
          packageDefinition.name ||
          manifest.title ||
          packageManifest.title ||
          definitionId,
      ).trim(),
      title: String(
        manifest.title ||
          packageManifest.title ||
          definition.name ||
          packageDefinition.name ||
          definitionId,
      ).trim(),
    });
  });
  return result;
}

function normalizeRunMonitorRecord(run, definitionsById = new Map()) {
  const source = asPlainObject(run);
  const definitionId = String(source.definitionId || '').trim();
  const definition = definitionsById.get(definitionId) || null;
  const invocationArgs = Array.isArray(source.invocationArgs) ? source.invocationArgs : [];
  return {
    _id: String(source._id || '').trim(),
    runId: String(source._id || '').trim(),
    definitionId,
    formulaName: String((definition && definition.name) || definitionId || '').trim(),
    formulaTitle: String(
      (definition && (definition.title || definition.name)) ||
        definitionId ||
        'Runtime Formula',
    ).trim(),
    argumentText: summarizeInvocationArg(invocationArgs[0]),
    invocationArgs: compactLargeValue(invocationArgs),
    invocationFormula: compactLargeString(String(source.invocationFormula || '').trim(), 240),
    status: String(source.status || '').trim(),
    statusText: compactLargeString(String(source.statusText || '').trim(), 240),
    currentStepId: String(source.currentStepId || '').trim(),
    currentPhase: String(source.currentPhase || '').trim(),
    waitingOn: normalizeStringArray(source.waitingOn),
    error: compactLargeString(String(source.error || '').trim(), 240),
    sheetDocumentId: String(source.sheetDocumentId || '').trim(),
    activeSheetId: String(source.activeSheetId || '').trim(),
    rootCellId: String(source.rootCellId || '').trim(),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    completedAt: source.completedAt || null,
    failedAt: source.failedAt || null,
    lastCommitAt: source.lastCommitAt || null,
  };
}

function normalizeRunStepMonitorRecord(step) {
  const source = asPlainObject(step);
  return {
    _id: String(source._id || '').trim(),
    runId: String(source.runId || '').trim(),
    stepId: String(source.stepId || '').trim(),
    sequence: Number(source.sequence) || 0,
    kind: String(source.kind || '').trim(),
    label: String(source.label || '').trim(),
    status: String(source.status || '').trim(),
    statusText: compactLargeString(String(source.statusText || '').trim(), 240),
    attempts: Number(source.attempts) || 0,
    waitingOn: normalizeStringArray(source.waitingOn),
    error: compactLargeString(String(source.error || '').trim(), 240),
    output: compactLargeValue(asPlainObject(source.output)),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    completedAt: source.completedAt || null,
  };
}

function normalizeRunCheckpointMonitorRecord(checkpoint) {
  const source = asPlainObject(checkpoint);
  return {
    _id: String(source._id || '').trim(),
    runId: String(source.runId || '').trim(),
    cursor: String(source.cursor || '').trim(),
    phase: String(source.phase || '').trim(),
    stepId: String(source.stepId || '').trim(),
    statusText: compactLargeString(String(source.statusText || '').trim(), 240),
    payload: compactLargeValue(asPlainObject(source.payload)),
    sequence: Number(source.sequence) || 0,
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
  };
}

function publishVirtualFormulaRunEvent(type, run, payload = {}) {
  const source = asPlainObject(run);
  const normalizedPayload = asPlainObject(payload);
  const runId = String(source._id || normalizedPayload.runId || '').trim();
  if (!runId) return null;
  return publishServerEvent({
    type: String(type || '').trim(),
    scope: VIRTUAL_FORMULAS_EVENT_SCOPE,
    payload: {
      runId,
      definitionId: String(source.definitionId || normalizedPayload.definitionId || '').trim(),
      status: String(source.status || normalizedPayload.status || '').trim(),
      statusText: String(source.statusText || normalizedPayload.statusText || '').trim(),
      currentStepId: String(
        source.currentStepId || normalizedPayload.currentStepId || '',
      ).trim(),
      currentPhase: String(
        source.currentPhase || normalizedPayload.currentPhase || '',
      ).trim(),
      ...normalizedPayload,
    },
  });
}

function normalizeStringArray(value) {
  return (Array.isArray(value) ? value : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

function normalizeExternalSelectorValue(value) {
  return String(value || '').trim();
}

function resolveBlueprintForConnector(connectorId) {
  const target = String(connectorId || '').trim();
  if (!target) return null;
  return getCardProviderBlueprintById(target) || getSocialProviderBlueprintById(target) || null;
}

function normalizeRequiredChannel(value, index) {
  const item = asPlainObject(value);
  const connectorId = String(item.connectorId || '').trim();
  const connector = connectorId ? getRegisteredChannelConnectorById(connectorId) : null;
  const blueprint = connectorId ? resolveBlueprintForConnector(connectorId) : null;
  const blueprintId = String(
    item.blueprintId ||
      (blueprint && blueprint.id) ||
      connectorId,
  ).trim();
  return {
    id: normalizePackageId(
      item.id || item.label || item.connectorId || `channel-${index + 1}`,
      'channel',
    ),
    label: String(item.label || item.connectorId || `channel-${index + 1}`).trim(),
    connectorId,
    channelId: String(item.channelId || '').trim(),
    packageId: String(item.packageId || '').trim(),
    blueprintId,
    providerTemplate: String(
      item.providerTemplate ||
        (blueprint && blueprint.providerTemplate) ||
        (connector && connector.providerTemplate) ||
        'channel',
    ).trim(),
    provider: String(
      item.provider ||
        (blueprint && blueprint.provider) ||
        (connector && connector.name) ||
        connectorId,
    ).trim(),
    oauth: item.oauth === true || !!(connector && connector.capabilities && connector.capabilities.oauth),
    authKind: String(item.authKind || (connector && connector.capabilities && connector.capabilities.oauth ? 'oauth' : '')).trim(),
    summary: String(
      item.summary ||
        (blueprint && blueprint.summary) ||
        (connector && connector.description) ||
        '',
    ).trim(),
  };
}

function mapRuntimeOutputKindToFormulaKind(outputKind) {
  const normalized = String(outputKind || '').trim().toLowerCase();
  if (normalized === WORKBOOK_OBJECT_KINDS.REGION) return FORMULA_RESULT_KINDS.TABLE;
  if (normalized === WORKBOOK_OBJECT_KINDS.CELL) return FORMULA_RESULT_KINDS.ASK;
  if (normalized === WORKBOOK_OBJECT_KINDS.REPORT) return FORMULA_RESULT_KINDS.ASK;
  return normalized || FORMULA_RESULT_KINDS.ASK;
}

function buildRuntimeExternalSelectorFields(source, definitionId, invocationHash) {
  const input = asPlainObject(source);
  const sheetDocumentId = String(input.sheetDocumentId || '').trim();
  const activeSheetId = String(input.activeSheetId || '').trim();
  const rootCellId = String(input.rootCellId || '').trim().toUpperCase();
  const normalizedDefinitionId = String(definitionId || '').trim();
  const normalizedInvocationHash = String(invocationHash || '').trim();
  const formulaKind = String(
    input.formulaKind || mapRuntimeOutputKindToFormulaKind(input.outputKind),
  )
    .trim()
    .toLowerCase();
  const queueIdentity =
    sheetDocumentId && rootCellId && formulaKind
      ? [sheetDocumentId, activeSheetId, rootCellId, formulaKind].join(':')
      : '';
  const externalKey =
    sheetDocumentId &&
    activeSheetId &&
    rootCellId &&
    normalizedDefinitionId &&
    normalizedInvocationHash
      ? [
          'vf',
          sheetDocumentId,
          activeSheetId,
          rootCellId,
          normalizedDefinitionId,
          normalizedInvocationHash,
        ].join(':')
      : '';

  return {
    externalKey,
    externalQueueIdentity: String(input.queueIdentity || queueIdentity).trim(),
    externalDedupeKey: String(input.dedupeKey || '').trim(),
  };
}

function normalizePackageId(value, fallbackPrefix) {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (raw) return raw;
  return `${String(fallbackPrefix || 'vf').trim() || 'vf'}-${sha1(
    Date.now(),
  ).slice(0, 10)}`;
}

function normalizeSchemaField(value, index) {
  const field = asPlainObject(value);
  return {
    id: normalizePackageId(field.id || field.name || `field-${index + 1}`, 'field'),
    name: String(field.name || field.id || `Field ${index + 1}`).trim(),
    type: String(field.type || 'string').trim().toLowerCase() || 'string',
    required: field.required !== false,
    description: String(field.description || '').trim(),
    defaultValue: Object.prototype.hasOwnProperty.call(field, 'defaultValue')
      ? field.defaultValue
      : null,
  };
}

function normalizeCapability(value, index) {
  const item = asPlainObject(value);
  return {
    id: normalizePackageId(item.id || item.name || `capability-${index + 1}`, 'cap'),
    name: String(item.name || item.id || `Capability ${index + 1}`).trim(),
    required: item.required !== false,
    description: String(item.description || '').trim(),
  };
}

function normalizeRole(value, index, kind) {
  const item = asPlainObject(value);
  return {
    id: normalizePackageId(item.id || item.roleId || `${kind}-${index + 1}`, kind),
    label: String(item.label || item.name || item.id || '').trim(),
    kind: String(item.kind || kind).trim().toLowerCase() || kind,
    required: item.required !== false,
    multiplicity:
      String(item.multiplicity || item.cardinality || 'one').trim().toLowerCase() ===
      'many'
        ? 'many'
        : 'one',
    bindingMode: String(item.bindingMode || '').trim().toLowerCase(),
    acceptedMimeTypes: normalizeStringArray(item.acceptedMimeTypes),
    capabilities: (Array.isArray(item.capabilities) ? item.capabilities : []).map(
      normalizeCapability,
    ),
    schema: (Array.isArray(item.schema) ? item.schema : []).map(normalizeSchemaField),
    description: String(item.description || '').trim(),
  };
}

function normalizeBundledResource(value, index) {
  const item = asPlainObject(value);
  return {
    id: normalizePackageId(item.id || item.name || `bundled-${index + 1}`, 'bundled'),
    name: String(item.name || item.id || `Bundled Resource ${index + 1}`).trim(),
    mimeType: String(item.mimeType || item.type || 'application/octet-stream').trim(),
    encoding:
      String(item.encoding || 'utf8').trim().toLowerCase() === 'base64'
        ? 'base64'
        : 'utf8',
    content: String(item.content || ''),
    description: String(item.description || '').trim(),
  };
}

function normalizeConfigurableCell(value, index) {
  const item = asPlainObject(value);
  return {
    id: normalizePackageId(item.id || item.configKey || `config-${index + 1}`, 'config'),
    configKey: normalizePackageId(
      item.configKey || item.id || `config-${index + 1}`,
      'config',
    ),
    sheetId: String(item.sheetId || '').trim(),
    cellId: String(item.cellId || '').trim().toUpperCase(),
    label: String(item.label || item.configKey || item.cellId || '').trim(),
    description: String(item.description || '').trim(),
    inputType:
      String(item.inputType || CONTENT_KINDS.TEXT).trim().toLowerCase() ||
      CONTENT_KINDS.TEXT,
    required: item.required === true,
    defaultValue: Object.prototype.hasOwnProperty.call(item, 'defaultValue')
      ? item.defaultValue
      : null,
  };
}

function normalizeExecutionStep(value, index) {
  const item = asPlainObject(value);
  return {
    id: normalizePackageId(item.id || `step-${index + 1}`, 'step'),
    kind:
      String(item.kind || VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL).trim().toLowerCase() ||
      VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL,
    label: String(item.label || item.id || '').trim(),
    dependsOn: normalizeStringArray(item.dependsOn),
    nodeRef: String(item.nodeRef || '').trim(),
    config: asPlainObject(item.config),
  };
}

function normalizeRunStepRecord(value, index) {
  const item = asPlainObject(value);
  return {
    stepId: normalizePackageId(item.stepId || item.id || `step-${index + 1}`, 'step'),
    sequence: Math.max(1, Number(item.sequence) || index + 1),
    kind:
      String(item.kind || VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL).trim().toLowerCase() ||
      VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL,
    label: String(item.label || item.stepId || item.id || '').trim(),
    dependsOn: normalizeStringArray(item.dependsOn),
    nodeRef: String(item.nodeRef || '').trim(),
    config: asPlainObject(item.config),
  };
}

function buildVirtualFormulaStepOperationId(runId, stepId) {
  return `vfop:${sha1(`${String(runId || '').trim()}\n${String(stepId || '').trim()}`)}`;
}

function buildVirtualFormulaStepOperationPayload(run, step, overrides = {}) {
  const sourceRun = asPlainObject(run);
  const sourceStep = asPlainObject(step);
  const operationId = buildVirtualFormulaStepOperationId(
    sourceRun._id || sourceRun.runId,
    sourceStep.stepId,
  );
  const operationKind = String(sourceStep.kind || '').trim().toLowerCase();
  const dependsOn = normalizeStringArray(sourceStep.dependsOn);
  const idempotencyKey = shaRevision({
    runId: String(sourceRun._id || sourceRun.runId || '').trim(),
    definitionId: String(sourceRun.definitionId || '').trim(),
    packageRevisionId: String(sourceRun.packageRevisionId || '').trim(),
    formulaVersion: String(sourceRun.formulaVersion || '').trim(),
    stepId: String(sourceStep.stepId || '').trim(),
    operationKind,
    dependsOn,
    config: asPlainObject(sourceStep.config),
  });
  return {
    operationId,
    runId: String(sourceRun._id || sourceRun.runId || '').trim(),
    definitionId: String(sourceRun.definitionId || '').trim(),
    installationId: String(sourceRun.installationId || '').trim(),
    packageRevisionId: String(sourceRun.packageRevisionId || '').trim(),
    formulaVersion: String(sourceRun.formulaVersion || '').trim(),
    stepRecordId: String(sourceStep._id || '').trim(),
    stepId: String(sourceStep.stepId || '').trim(),
    sequence: Math.max(1, Number(sourceStep.sequence) || 1),
    operationKind,
    label: String(sourceStep.label || '').trim(),
    dependsOn,
    nodeRef: String(sourceStep.nodeRef || '').trim(),
    config: asPlainObject(sourceStep.config),
    idempotencyKey,
    idempotencyStrategy: 'run-step-config',
    status:
      String(sourceStep.status || VIRTUAL_FORMULA_RUN_STATUSES.PENDING)
        .trim()
        .toLowerCase() || VIRTUAL_FORMULA_RUN_STATUSES.PENDING,
    statusText: String(sourceStep.statusText || '').trim(),
    error: String(sourceStep.error || '').trim(),
    attemptCount: Number(sourceStep.attempts) || 0,
    leaseOwner: String(sourceStep.leaseOwner || '').trim(),
    leaseUntil: sourceStep.leaseUntil || null,
    completedAt: sourceStep.completedAt || null,
    ...asPlainObject(overrides),
  };
}

async function upsertVirtualFormulaRunOperation(run, step, overrides = {}) {
  const payload = buildVirtualFormulaStepOperationPayload(run, step, overrides);
  if (!payload.operationId || !payload.runId || !payload.stepId) return null;
  const now = nowDate();
  const existing = await VirtualFormulaRunOperations.findOneAsync({
    operationId: payload.operationId,
  });
  const doc = {
    ...payload,
    updatedAt: now,
  };
  if (existing && existing._id) {
    await VirtualFormulaRunOperations.updateAsync(existing._id, {
      $set: doc,
    });
    return VirtualFormulaRunOperations.findByIdAsync(existing._id);
  }
  return VirtualFormulaRunOperations.createAsync({
    ...doc,
    createdAt: now,
  });
}

async function syncVirtualFormulaRunOperationFromStep(run, step, overrides = {}) {
  const sourceStep = asPlainObject(step);
  if (!sourceStep.stepId) return null;
  return upsertVirtualFormulaRunOperation(run, sourceStep, overrides);
}

export function normalizeVirtualFormulaPackage(value) {
  const input = asPlainObject(value);
  const manifest = asPlainObject(input.manifest);
  const definition = asPlainObject(input.definition);
  const metadata = asPlainObject(input.metadata);
  const normalizedId = normalizePackageId(
    manifest.id || definition.id || metadata.id || definition.name || manifest.title,
    'vf',
  );
  const normalizedVersion = Math.max(1, Number(manifest.version || definition.version) || 1);
  const normalizedTitle = String(
    definition.title || manifest.title || metadata.title || definition.name || normalizedId,
  ).trim();
  const normalizedName = String(
    definition.name || manifest.formulaName || metadata.formulaName || normalizedId,
  ).trim();

  const sourceRoles = (Array.isArray(definition.sourceRoles)
    ? definition.sourceRoles
    : []
  ).map((entry, index) => normalizeRole(entry, index, 'source'));
  const resourceRoles = (Array.isArray(definition.resourceRoles)
    ? definition.resourceRoles
    : []
  ).map((entry, index) => normalizeRole(entry, index, 'resource'));
  const bundledResources = (Array.isArray(definition.bundledResources)
    ? definition.bundledResources
    : []
  ).map(normalizeBundledResource);
  const configurableCells = (Array.isArray(definition.configurableCells)
    ? definition.configurableCells
    : []
  ).map(normalizeConfigurableCell);
  const normalizedDefaults = asPlainObject(definition.defaults);

  return {
    manifest: {
      format: 'metacells-virtual-formula-package',
      version: 1,
      id: normalizedId,
      packageVersion: normalizedVersion,
      packageRevisionId: String(manifest.packageRevisionId || definition.packageRevisionId || '').trim(),
      formulaVersion: String(
        manifest.formulaVersion || definition.formulaVersion || normalizedVersion,
      ).trim(),
      snapshotFormatVersion: Math.max(
        1,
        Number(manifest.snapshotFormatVersion || definition.snapshotFormatVersion) || 1,
      ),
      title: normalizedTitle,
      exportedAt: String(manifest.exportedAt || '').trim(),
      description: String(manifest.description || definition.description || '').trim(),
      tags: normalizeStringArray(manifest.tags || metadata.tags),
    },
    definition: {
      id: normalizedId,
      name: normalizedName,
      title: normalizedTitle,
      version: normalizedVersion,
      formulaVersion: String(definition.formulaVersion || manifest.formulaVersion || normalizedVersion).trim(),
      packageRevisionId: String(definition.packageRevisionId || manifest.packageRevisionId || '').trim(),
      previousRevisionId: String(definition.previousRevisionId || '').trim(),
      snapshotFormatVersion: Math.max(
        1,
        Number(definition.snapshotFormatVersion || manifest.snapshotFormatVersion) || 1,
      ),
      selfContained: !!(
        normalizedDefaults.portableWorkbookSnapshot &&
        typeof normalizedDefaults.portableWorkbookSnapshot === 'object'
      ),
      description: String(definition.description || manifest.description || '').trim(),
      inputs: (Array.isArray(definition.inputs) ? definition.inputs : []).map(
        normalizeSchemaField,
      ),
      outputs: (Array.isArray(definition.outputs) ? definition.outputs : []).map(
        normalizeSchemaField,
      ),
      sourceRoles,
      resourceRoles,
      bundledResources,
      configurableCells,
      requiredChannels: (Array.isArray(definition.requiredChannels)
        ? definition.requiredChannels
        : []
      ).map(normalizeRequiredChannel),
      capabilities: (Array.isArray(definition.capabilities)
        ? definition.capabilities
        : []
      ).map(normalizeCapability),
      defaults: normalizedDefaults,
      executionGraph: {
        version: Math.max(
          1,
          Number(
            asPlainObject(definition.executionGraph).version ||
              asPlainObject(definition.executionSpec).version,
          ) || 1,
        ),
        nodes: (Array.isArray(asPlainObject(definition.executionGraph).nodes)
          ? asPlainObject(definition.executionGraph).nodes
          : Array.isArray(definition.executionSteps)
            ? definition.executionSteps
            : []
        ).map(normalizeExecutionStep),
      },
    },
    metadata: {
      authorName: String(metadata.authorName || '').trim(),
      authorId: String(metadata.authorId || '').trim(),
      sourceWorkbookId: String(metadata.sourceWorkbookId || '').trim(),
      sourceSheetId: String(metadata.sourceSheetId || '').trim(),
      sourceWorkbookVersion: Number(metadata.sourceWorkbookVersion) || 0,
    },
  };
}

function assertPackageSemantics(pkg) {
  const definition = asPlainObject(pkg.definition);
  if (!String(definition.name || '').trim()) {
    throw new AppError(
      'virtual-formula-invalid-package',
      'Virtual formula package requires a name',
    );
  }
  const configurableCells = Array.isArray(definition.configurableCells)
    ? definition.configurableCells
    : [];
  configurableCells.forEach((entry) => {
    if (!String(entry.sheetId || '').trim() || !String(entry.cellId || '').trim()) {
      throw new AppError(
        'virtual-formula-invalid-package',
        'Configurable cells require both sheetId and cellId',
      );
    }
  });
}

function normalizeBindingEntry(value, index) {
  const item = asPlainObject(value);
  return {
    roleId: normalizePackageId(item.roleId || item.id || `binding-${index + 1}`, 'role'),
    bindingType: String(item.bindingType || 'user-provided').trim().toLowerCase(),
    localResourceId: String(item.localResourceId || '').trim(),
    localSheetId: String(item.localSheetId || '').trim(),
    localCellId: String(item.localCellId || '').trim().toUpperCase(),
    config: asPlainObject(item.config),
  };
}

function normalizeConfigOverride(value, index) {
  const item = asPlainObject(value);
  return {
    configKey: normalizePackageId(
      item.configKey || item.id || `override-${index + 1}`,
      'config',
    ),
    value: Object.prototype.hasOwnProperty.call(item, 'value') ? item.value : null,
  };
}

function hasBindingTarget(binding) {
  if (String(binding.localResourceId || '').trim()) return true;
  if (
    String(binding.localSheetId || '').trim() &&
    String(binding.localCellId || '').trim()
  ) {
    return true;
  }
  return Object.keys(asPlainObject(binding.config)).length > 0;
}

function extractBindingMimeType(binding) {
  const config = asPlainObject(binding.config);
  return String(
    config.mimeType || config.attachedMimeType || config.type || '',
  )
    .trim()
    .toLowerCase();
}

export function buildInstallRequirements(definitionRecord) {
  const definition = asPlainObject(
    definitionRecord && definitionRecord.definition ? definitionRecord.definition : definitionRecord,
  );
  const sourceRoles = Array.isArray(definition.sourceRoles) ? definition.sourceRoles : [];
  const resourceRoles = Array.isArray(definition.resourceRoles)
    ? definition.resourceRoles
    : [];
  const bundledResources = Array.isArray(definition.bundledResources)
    ? definition.bundledResources
    : [];
  const configurableCells = Array.isArray(definition.configurableCells)
    ? definition.configurableCells
    : [];
  const requiredChannels = Array.isArray(definition.requiredChannels)
    ? definition.requiredChannels.map(normalizeRequiredChannel)
    : [];

  const bindingRequirements = sourceRoles
    .map((role) => ({
      roleId: role.id,
      roleType: 'source',
      label: String(role.label || role.id || '').trim(),
      required: role.required !== false,
      multiplicity:
        String(role.multiplicity || 'one').trim().toLowerCase() === 'many'
          ? 'many'
          : 'one',
      bindingMode: String(role.bindingMode || '').trim().toLowerCase(),
      acceptedMimeTypes: normalizeStringArray(role.acceptedMimeTypes),
      capabilities: Array.isArray(role.capabilities) ? role.capabilities : [],
      schema: Array.isArray(role.schema) ? role.schema : [],
      description: String(role.description || '').trim(),
    }))
    .concat(
      resourceRoles.map((role) => ({
        roleId: role.id,
        roleType: 'resource',
        label: String(role.label || role.id || '').trim(),
        required: role.required !== false,
        multiplicity:
          String(role.multiplicity || 'one').trim().toLowerCase() === 'many'
            ? 'many'
            : 'one',
        bindingMode: String(role.bindingMode || '').trim().toLowerCase(),
        acceptedMimeTypes: normalizeStringArray(role.acceptedMimeTypes),
        capabilities: Array.isArray(role.capabilities) ? role.capabilities : [],
        schema: Array.isArray(role.schema) ? role.schema : [],
        description: String(role.description || '').trim(),
      })),
    );

  return {
    definitionId: String(definition.id || '').trim(),
    name: String(definition.name || '').trim(),
    version: Number(definition.version) || 1,
    requiredSourceRoles: bindingRequirements.filter(
      (entry) => entry.roleType === 'source' && entry.required,
    ),
    requiredResourceRoles: bindingRequirements.filter(
      (entry) => entry.roleType === 'resource' && entry.required,
    ),
    bindingRequirements,
    bundledResources: bundledResources.map((item) => ({
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      encoding: item.encoding,
      description: item.description,
      installMode: 'bundled',
    })),
    configurableCells: configurableCells.map((item) => ({
      id: item.id,
      configKey: item.configKey,
      sheetId: item.sheetId,
      cellId: item.cellId,
      label: item.label,
      description: item.description,
      inputType: item.inputType,
      required: item.required === true,
      defaultValue: Object.prototype.hasOwnProperty.call(item, 'defaultValue')
        ? item.defaultValue
        : null,
    })),
    requiredChannels,
    requiredChannelPackages: requiredChannels
      .filter((entry) => String(entry.blueprintId || '').trim() && String(entry.connectorId || '').trim())
      .filter((entry, index, items) => {
        const key = `${String(entry.blueprintId || '').trim()}::${String(entry.connectorId || '').trim()}`;
        return (
          items.findIndex(
            (candidate) =>
              `${String(candidate.blueprintId || '').trim()}::${String(candidate.connectorId || '').trim()}` ===
              key,
          ) === index
        );
      })
      .map((entry) => ({
        id: String(entry.blueprintId || '').trim(),
        blueprintId: String(entry.blueprintId || '').trim(),
        connectorId: String(entry.connectorId || '').trim(),
        providerTemplate: String(entry.providerTemplate || 'channel').trim(),
        provider: String(entry.provider || '').trim(),
        label: String(entry.label || '').trim(),
        oauth: entry.oauth === true,
        authKind: String(entry.authKind || '').trim(),
        summary: String(entry.summary || '').trim(),
        installMode: 'channel-blueprint',
      })),
  };
}

function validateInstallationAgainstDefinition(definitionRecord, input, options = {}) {
  const opts = asPlainObject(options);
  const allowPendingBindings = opts.allowPendingBindings === true;
  const requirements = buildInstallRequirements(definitionRecord);
  const definition = asPlainObject(
    definitionRecord && definitionRecord.definition ? definitionRecord.definition : definitionRecord,
  );
  const roles = {};
  requirements.bindingRequirements.forEach((role) => {
    roles[String(role.roleId || '').trim()] = role;
  });

  const bindings = (Array.isArray(input.bindingEntries) ? input.bindingEntries : []).map(
    normalizeBindingEntry,
  );
  const overrides = (
    Array.isArray(input.configurableCellOverrides) ? input.configurableCellOverrides : []
  ).map(normalizeConfigOverride);

  const bindingsByRoleId = {};
  bindings.forEach((binding) => {
    const roleId = String(binding.roleId || '').trim();
    if (!bindingsByRoleId[roleId]) bindingsByRoleId[roleId] = [];
    bindingsByRoleId[roleId].push(binding);
  });

  const overrideByKey = {};
  overrides.forEach((entry) => {
    overrideByKey[String(entry.configKey || '').trim()] = entry;
  });

  const errors = [];
  const warnings = [];
  const missingBindings = [];
  const invalidBindings = [];
  const missingConfigurableCells = [];
  const unknownRoleIds = [];
  const unknownConfigKeys = [];

  Object.keys(bindingsByRoleId).forEach((roleId) => {
    if (!roles[roleId]) {
      unknownRoleIds.push(roleId);
      warnings.push(`Unknown binding role: ${roleId}`);
    }
  });

  requirements.bindingRequirements.forEach((role) => {
    const roleBindings = bindingsByRoleId[String(role.roleId || '').trim()] || [];
    if (role.required && !roleBindings.length) {
      missingBindings.push(role.roleId);
      if (!allowPendingBindings) {
        errors.push(`Missing required ${role.roleType} binding: ${role.roleId}`);
      }
    }
    if (role.multiplicity !== 'many' && roleBindings.length > 1) {
      invalidBindings.push(role.roleId);
      errors.push(`Role ${role.roleId} accepts only one binding`);
    }
    roleBindings.forEach((binding) => {
      if (!hasBindingTarget(binding)) {
        invalidBindings.push(role.roleId);
        errors.push(`Binding for role ${role.roleId} is missing a local target`);
      }
      const bindingMode = String(role.bindingMode || '').trim().toLowerCase();
      if (bindingMode === 'cell-attachment') {
        return;
      }
      const acceptedMimeTypes = normalizeStringArray(role.acceptedMimeTypes);
      const bindingMimeType = extractBindingMimeType(binding);
      if (
        acceptedMimeTypes.length &&
        bindingMimeType &&
        !acceptedMimeTypes.includes(bindingMimeType)
      ) {
        invalidBindings.push(role.roleId);
        errors.push(
          `Binding for role ${role.roleId} has incompatible mime type ${bindingMimeType}`,
        );
      }
    });
  });

  const configurableCells = Array.isArray(definition.configurableCells)
    ? definition.configurableCells
    : [];
  configurableCells.forEach((entry) => {
    const configKey = String(entry.configKey || '').trim();
    const hasDefault = Object.prototype.hasOwnProperty.call(entry, 'defaultValue');
    const override = overrideByKey[configKey];
    if (entry.required === true && !hasDefault && !override) {
      missingConfigurableCells.push(configKey);
      errors.push(`Missing required configurable cell override: ${configKey}`);
    }
  });

  Object.keys(overrideByKey).forEach((configKey) => {
    const exists = configurableCells.some(
      (entry) => String(entry.configKey || '').trim() === configKey,
    );
    if (!exists) {
      unknownConfigKeys.push(configKey);
      warnings.push(`Unknown configurable cell override: ${configKey}`);
    }
  });

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    missingBindings,
    invalidBindings: [...new Set(invalidBindings)],
    missingConfigurableCells,
    unknownRoleIds,
    unknownConfigKeys,
    bindingEntries: bindings,
    configurableCellOverrides: overrides,
    requirements,
  };
}

async function upsertDefinitionRecord(normalizedPackage, publishState) {
  const normalized = normalizeVirtualFormulaPackage(normalizedPackage);
  const definitionId = String(normalized.definition.id || '').trim();
  const existing = await VirtualFormulaDefinitions.findOneAsync({
    'definition.id': definitionId,
  });
  const previousRevision =
    existing && existing.latestRevision
      ? asPlainObject(existing.latestRevision)
      : existing && existing.revisionHistory && existing.revisionHistory.length
        ? asPlainObject(existing.revisionHistory[existing.revisionHistory.length - 1])
        : {};
  const nextRevision = buildVirtualFormulaRevisionEntry(normalized, {
    previousRevision,
  });
  const revision =
    previousRevision.revisionId && previousRevision.revisionId === nextRevision.revisionId
      ? previousRevision
      : nextRevision;
  const normalizedWithRevision = attachVirtualFormulaRevisionMetadata(
    normalized,
    revision,
  );
  const revisionHistory = appendVirtualFormulaRevisionHistory(existing, revision);
  const payload = {
    package: normalizedWithRevision,
    definition: normalizedWithRevision.definition,
    manifest: normalizedWithRevision.manifest,
    metadata: normalizedWithRevision.metadata,
    latestRevisionId: revision.revisionId,
    latestRevision: revision,
    revisionHistory,
    publishState: String(publishState || 'draft').trim().toLowerCase() || 'draft',
  };

  if (existing && existing._id) {
    await VirtualFormulaDefinitions.updateAsync(existing._id, {
      $set: payload,
    });
    return VirtualFormulaDefinitions.findOneAsync(existing._id);
  }

  return VirtualFormulaDefinitions.createAsync(payload);
}

function buildExportedPackage(definitionRecord, options) {
  const source = asPlainObject(definitionRecord);
  const pkg = normalizeVirtualFormulaPackage(source.package || source);
  const opts = asPlainObject(options);
  return {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      exportedAt:
        String(opts.exportedAt || '').trim() || new Date().toISOString(),
      description:
        String(opts.description || '').trim() || String(pkg.manifest.description || '').trim(),
      tags: normalizeStringArray(
        Array.isArray(opts.tags) ? opts.tags : pkg.manifest.tags,
      ),
    },
    metadata: {
      ...pkg.metadata,
      exportedFromDefinitionId: String(pkg.definition.id || '').trim(),
      exportedFromRecordId: String(source._id || '').trim(),
    },
  };
}

async function upsertInstallationRecord(definitionRecord, input) {
  const definitionId = String(
    definitionRecord &&
      definitionRecord.definition &&
      definitionRecord.definition.id
      ? definitionRecord.definition.id
      : '',
  ).trim();
  const validation = validateInstallationAgainstDefinition(definitionRecord, input, {
    allowPendingBindings: input && input.allowPendingBindings === true,
  });
  if (!validation.ok) {
    throw new AppError(
      'virtual-formula-invalid-installation',
      validation.errors.join('; '),
    );
  }
  const revisionBinding = buildDefinitionRevisionBinding(definitionRecord);

  const payload = {
    definitionId,
    ownerId: String(input.ownerId || '').trim(),
    bindingEntries: validation.bindingEntries,
    configurableCellOverrides: validation.configurableCellOverrides,
    active: input.active !== false,
    definitionVersion:
      Number(definitionRecord.definition && definitionRecord.definition.version) || 1,
    installedRevisionId: revisionBinding.packageRevisionId,
    packageRevisionId: revisionBinding.packageRevisionId,
    formulaVersion: revisionBinding.formulaVersion,
    snapshotFormatVersion: revisionBinding.snapshotFormatVersion,
    updatePolicy: String(input.updatePolicy || 'pinned').trim().toLowerCase() || 'pinned',
    validation: {
      ok: validation.ok,
      warnings: validation.warnings,
      missingBindings: validation.missingBindings,
      invalidBindings: validation.invalidBindings,
      missingConfigurableCells: validation.missingConfigurableCells,
      unknownRoleIds: validation.unknownRoleIds,
      unknownConfigKeys: validation.unknownConfigKeys,
    },
  };

  const existing = await VirtualFormulaInstallations.findOneAsync({
    definitionId,
    ownerId: payload.ownerId,
  });
  if (existing && existing._id) {
    await VirtualFormulaInstallations.updateAsync(existing._id, {
      $set: payload,
    });
    return VirtualFormulaInstallations.findOneAsync(existing._id);
  }

  return VirtualFormulaInstallations.createAsync(payload);
}

function normalizeRunSnapshot(value) {
  const item = asPlainObject(value);
  return {
    cells: Array.isArray(item.cells) ? item.cells : [],
    channels: Array.isArray(item.channels) ? item.channels : [],
    resources: Array.isArray(item.resources)
      ? item.resources.map((entry, index) => normalizeRunSnapshotResource(entry, index))
      : [],
    configurableCells: Array.isArray(item.configurableCells)
      ? item.configurableCells
      : [],
    workbookRevision: String(item.workbookRevision || '').trim(),
  };
}

function normalizeRunSnapshotResource(value, index) {
  const item = asPlainObject(value);
  return {
    roleId: normalizePackageId(item.roleId || item.id || `resource-${index + 1}`, 'role'),
    bindingType: String(item.bindingType || 'snapshot').trim().toLowerCase(),
    localResourceId: String(item.localResourceId || '').trim(),
    localSheetId: String(item.localSheetId || '').trim(),
    localCellId: String(item.localCellId || '').trim().toUpperCase(),
    cell: asPlainObject(item.cell),
    file: asPlainObject(item.file),
    config: asPlainObject(item.config),
  };
}

export async function loadInstalledVirtualFormulaDefinitions(ownerId = 'local-runtime') {
  const normalizedOwnerId = String(ownerId || '').trim();
  const cacheEntry = installedVirtualFormulaDefinitionsCache.get(normalizedOwnerId);
  const now = Date.now();
  if (
    cacheEntry &&
    cacheEntry.value &&
    now - Number(cacheEntry.loadedAt || 0) < INSTALLED_VIRTUAL_FORMULA_DEFINITIONS_TTL_MS
  ) {
    return cacheEntry.value;
  }
  const installations = await VirtualFormulaInstallations.find(
    {
      ownerId: normalizedOwnerId,
      active: { $ne: false },
    },
    { sort: { updatedAt: -1 } },
  ).fetchAsync();
  if (!Array.isArray(installations) || !installations.length) {
    installedVirtualFormulaDefinitionsCache.set(normalizedOwnerId, {
      loadedAt: now,
      value: {},
    });
    return {};
  }

  const definitionIds = installations
    .map((item) => String(item && item.definitionId ? item.definitionId : '').trim())
    .filter(Boolean);
  if (!definitionIds.length) {
    installedVirtualFormulaDefinitionsCache.set(normalizedOwnerId, {
      loadedAt: now,
      value: {},
    });
    return {};
  }

  const definitions = await VirtualFormulaDefinitions.find(
    { 'definition.id': { $in: definitionIds } },
    { sort: { updatedAt: -1 } },
  ).fetchAsync();
  const definitionById = {};
  (Array.isArray(definitions) ? definitions : []).forEach((item) => {
    const definitionId = String(
      item && item.definition && item.definition.id ? item.definition.id : '',
    ).trim();
    if (!definitionId) return;
    definitionById[definitionId] = item;
  });

  const byName = {};
  installations.forEach((installation) => {
    const definitionId = String(
      installation && installation.definitionId ? installation.definitionId : '',
    ).trim();
    const definitionRecord = definitionById[definitionId];
    const definition =
      definitionRecord &&
      definitionRecord.definition &&
      typeof definitionRecord.definition === 'object'
        ? definitionRecord.definition
        : null;
    const name = String(definition && definition.name ? definition.name : '')
      .trim()
      .toUpperCase();
    if (!name) return;
    byName[name] = {
      kind: 'installed',
      name,
      definitionId,
      installationId: String(installation && installation._id ? installation._id : '').trim(),
      definition,
      installation,
    };
  });

  installedVirtualFormulaDefinitionsCache.set(normalizedOwnerId, {
    loadedAt: now,
    value: byName,
  });
  return byName;
}

async function removeVirtualFormulaInstallation(installationId) {
  const normalizedInstallationId = String(installationId || '').trim();
  if (!normalizedInstallationId) {
    throw new AppError(
      'virtual-formula-installation-not-found',
      'Virtual formula installation not found',
    );
  }
  const installation = await VirtualFormulaInstallations.findByIdAsync(
    normalizedInstallationId,
  );
  if (!installation) {
    throw new AppError(
      'virtual-formula-installation-not-found',
      'Virtual formula installation not found',
    );
  }

  await VirtualFormulaWatchers.removeAsync({
    installationId: normalizedInstallationId,
  });
  await VirtualFormulaInstallations.removeAsync(normalizedInstallationId);
  return { ok: true, installationId: normalizedInstallationId };
}

function buildRunStatusPayload(run, input) {
  const patch = asPlainObject(input);
  return {
    status:
      String(patch.status || run.status || VIRTUAL_FORMULA_RUN_STATUSES.QUEUED)
        .trim()
        .toLowerCase() || VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
    statusText: String(
      Object.prototype.hasOwnProperty.call(patch, 'statusText')
        ? patch.statusText
        : run.statusText || '',
    ).trim(),
    currentStepId: String(
      Object.prototype.hasOwnProperty.call(patch, 'currentStepId')
        ? patch.currentStepId
        : run.currentStepId || '',
    ).trim(),
    currentPhase: String(
      Object.prototype.hasOwnProperty.call(patch, 'currentPhase')
        ? patch.currentPhase
        : run.currentPhase || '',
    ).trim(),
    waitingOn: normalizeStringArray(
      Object.prototype.hasOwnProperty.call(patch, 'waitingOn')
        ? patch.waitingOn
        : run.waitingOn,
    ),
    resultPatch: asPlainObject(
      Object.prototype.hasOwnProperty.call(patch, 'resultPatch')
        ? patch.resultPatch
        : run.resultPatch,
    ),
    error: String(
      Object.prototype.hasOwnProperty.call(patch, 'error')
        ? patch.error
        : run.error || '',
    ).trim(),
    leaseOwner: String(
      Object.prototype.hasOwnProperty.call(patch, 'leaseOwner')
        ? patch.leaseOwner
        : run.leaseOwner || '',
    ).trim(),
    leaseUntil: patch.leaseUntil || run.leaseUntil || null,
    resumedAt: patch.resumedAt || null,
  };
}

function normalizeRunOutputProjectionPayload(input = {}) {
  const source = asPlainObject(input);
  const resultPatch = asPlainObject(source.resultPatch);
  const output = asPlainObject(source.output);
  const cells = asPlainObject(
    Object.keys(asPlainObject(output.cells)).length
      ? output.cells
      : resultPatch.cells,
  );
  return {
    projectionVersion: 1,
    outputKind: String(source.outputKind || '').trim().toLowerCase(),
    resultPatch,
    output: {
      ...output,
      ...(Object.keys(cells).length ? { cells } : {}),
    },
    sourceStepId: String(source.sourceStepId || '').trim(),
    statusText: String(source.statusText || '').trim(),
  };
}

export async function upsertVirtualFormulaRunOutputProjection(run, input = {}) {
  const sourceRun = asPlainObject(run);
  const runId = String(sourceRun._id || sourceRun.runId || '').trim();
  if (!runId) return null;
  const payload = normalizeRunOutputProjectionPayload(input);
  if (
    !Object.keys(payload.resultPatch).length &&
    !Object.keys(asPlainObject(payload.output)).length
  ) {
    return null;
  }
  const now = nowDate();
  const existing = await VirtualFormulaRunOutputProjections.findOneAsync({ runId });
  const resultPatch = await externalizeVirtualFormulaPayloadValue(payload.resultPatch, {
    ownerType: 'virtual-formula-run-output-projection',
    ownerId: runId,
    fieldKey: 'resultPatch',
  });
  const output = await externalizeVirtualFormulaPayloadValue(payload.output, {
    ownerType: 'virtual-formula-run-output-projection',
    ownerId: runId,
    fieldKey: 'output',
  });
  const doc = {
    runId,
    definitionId: String(sourceRun.definitionId || '').trim(),
    installationId: String(sourceRun.installationId || '').trim(),
    packageRevisionId: String(sourceRun.packageRevisionId || '').trim(),
    formulaVersion: String(sourceRun.formulaVersion || '').trim(),
    triggerKind: String(sourceRun.triggerKind || '').trim().toLowerCase(),
    activeSheetId: String(sourceRun.activeSheetId || '').trim(),
    rootCellId: String(sourceRun.rootCellId || '').trim().toUpperCase(),
    projectionVersion: payload.projectionVersion,
    outputKind: payload.outputKind,
    resultPatch,
    output,
    sourceStepId: payload.sourceStepId,
    statusText: payload.statusText,
    projectedAt: now,
  };
  if (existing && existing._id) {
    await VirtualFormulaRunOutputProjections.updateAsync(existing._id, {
      $set: doc,
    });
    return hydrateVirtualFormulaRunOutputProjectionRecord(
      await VirtualFormulaRunOutputProjections.findByIdAsync(existing._id),
    );
  }
  return hydrateVirtualFormulaRunOutputProjectionRecord(
    await VirtualFormulaRunOutputProjections.createAsync({
      ...doc,
      createdAt: now,
    }),
  );
}

async function hydrateVirtualFormulaRunOutputProjectionRecord(projection) {
  const source = asPlainObject(projection);
  if (!source._id) return projection;
  return {
    ...source,
    resultPatch: await hydrateVirtualFormulaPayloadRefsDeep(source.resultPatch),
    output: await hydrateVirtualFormulaPayloadRefsDeep(source.output),
  };
}

export async function getVirtualFormulaRunOutputProjection(runId) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return null;
  const projection = await VirtualFormulaRunOutputProjections.findOneAsync({
    runId: normalizedRunId,
  });
  return hydrateVirtualFormulaRunOutputProjectionRecord(projection);
}

export async function getVirtualFormulaRunProjectedResultPatch(run) {
  const source = asPlainObject(run);
  const runId = String(source._id || source.runId || '').trim();
  const fallbackPatch = asPlainObject(
    await hydrateVirtualFormulaPayloadRefsDeep(source.resultPatch),
  );
  if (!runId) return fallbackPatch;
  const projection = await getVirtualFormulaRunOutputProjection(runId);
  const projectedPatch = asPlainObject(projection && projection.resultPatch);
  return Object.keys(projectedPatch).length
    ? projectedPatch
    : fallbackPatch;
}

async function hydrateVirtualFormulaRunForRead(run) {
  const hydratedRun = await hydrateVirtualFormulaRunRecord(run);
  if (!hydratedRun || !hydratedRun._id) return hydratedRun;
  const projectedPatch = await getVirtualFormulaRunProjectedResultPatch(hydratedRun);
  if (!Object.keys(projectedPatch).length) return hydratedRun;
  return {
    ...hydratedRun,
    resultPatch: projectedPatch,
  };
}

function buildCheckpointPayload(value) {
  const item = asPlainObject(value);
  return {
    cursor: String(item.cursor || '').trim(),
    phase: String(item.phase || '').trim(),
    stepId: String(item.stepId || '').trim(),
    statusText: String(item.statusText || '').trim(),
    payload: asPlainObject(item.payload),
    sequence: normalizeCheckpointSequence(item.sequence),
  };
}

function normalizeCheckpointSequence(value) {
  const number = Number(value);
  if (Number.isFinite(number) && number > 0 && number <= 2147483647) {
    return Math.floor(number);
  }
  return Math.floor(Date.now() / 1000);
}

function normalizeExternalVirtualFormulaQueueMeta(queueMeta) {
  const meta = asPlainObject(queueMeta);
  const virtualFormula = asPlainObject(meta.virtualFormula);
  if (String(virtualFormula.runId || '').trim()) {
    return meta;
  }
  const queueIdentity = String(meta.queueIdentity || '').trim();
  const marker = ':vf:';
  const markerIndex = queueIdentity.indexOf(marker);
  if (markerIndex === -1) return meta;
  const runId = String(
    queueIdentity.slice(markerIndex + marker.length).split(':')[0] || '',
  ).trim();
  if (!runId) return meta;
  return {
    ...meta,
    virtualFormula: {
      ...virtualFormula,
      runId,
    },
  };
}

async function compactRunArtifacts(runId) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return;
  const run = await VirtualFormulaRuns.findByIdAsync(normalizedRunId);
  if (!run) return;
  const status = String(run.status || '').trim().toLowerCase();
  if (!TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES.includes(status)) {
    return;
  }

  const hydratedRun = await hydrateVirtualFormulaRunRecord(run);
  const existingProjection =
    (await getVirtualFormulaRunOutputProjection(normalizedRunId)) || {};
  const projectedResultPatch = await getVirtualFormulaRunProjectedResultPatch(hydratedRun);
  if (Object.keys(projectedResultPatch).length) {
    await upsertVirtualFormulaRunOutputProjection(hydratedRun, {
      resultPatch: projectedResultPatch,
      output: Object.keys(asPlainObject(existingProjection.output)).length
        ? existingProjection.output
        : { cells: asPlainObject(projectedResultPatch.cells) },
      outputKind: String(existingProjection.outputKind || '').trim().toLowerCase(),
      sourceStepId: String(existingProjection.sourceStepId || '').trim(),
      statusText: String(existingProjection.statusText || hydratedRun.statusText || '').trim(),
    });
  }
  const invocationArgs = Array.isArray(hydratedRun.invocationArgs)
    ? hydratedRun.invocationArgs
    : [];
  const compactedInvocationArgs = await externalizeVirtualFormulaPayloadValue(
    invocationArgs,
    {
      ownerType: 'virtual-formula-run',
      ownerId: normalizedRunId,
      fieldKey: 'invocationArgs',
    },
  );
  const compactedSnapshot = await externalizeVirtualFormulaPayloadValue(
    asPlainObject(hydratedRun.snapshot),
    {
      ownerType: 'virtual-formula-run',
      ownerId: normalizedRunId,
      fieldKey: 'snapshot',
    },
  );
  await VirtualFormulaRuns.updateAsync(run._id, {
    $set: {
      invocationArgs: compactedInvocationArgs,
      invocationArgSummary: summarizeInvocationArg(invocationArgs[0]),
      snapshot: compactedSnapshot,
      resultPatch: {},
    },
  });

  const steps = await VirtualFormulaRunSteps.find({ runId: normalizedRunId }).fetchAsync();
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index] || {};
    const hydratedStep = await hydrateVirtualFormulaRunStepRecord(step);
    await VirtualFormulaRunSteps.updateAsync(step._id, {
      $set: {
        output: await externalizeVirtualFormulaStepOutputValue(asPlainObject(hydratedStep.output), {
          runId: normalizedRunId,
          stepId: String(step.stepId || '').trim(),
          stepRecordId: String(step._id || '').trim(),
        }),
      },
    });
  }

  const checkpoints = await VirtualFormulaRunCheckpoints.find({
    runId: normalizedRunId,
  }).fetchAsync();
  for (let index = 0; index < checkpoints.length; index += 1) {
    const checkpoint = checkpoints[index] || {};
    const hydratedCheckpoint =
      await hydrateVirtualFormulaRunCheckpointRecord(checkpoint);
    await VirtualFormulaRunCheckpoints.updateAsync(checkpoint._id, {
      $set: {
        payload: await externalizeVirtualFormulaCheckpointPayloadValue(
          asPlainObject(hydratedCheckpoint.payload),
          {
            runId: normalizedRunId,
            checkpointId: String(checkpoint._id || '').trim(),
            stepId: String(checkpoint.stepId || '').trim(),
          },
        ),
      },
    });
  }
}

async function appendRunCheckpointInternal(runId, value) {
  const payload = buildCheckpointPayload(value);
  const checkpoint = await VirtualFormulaRunCheckpoints.createAsync({
    runId,
    cursor: payload.cursor,
    phase: payload.phase,
    stepId: payload.stepId,
    statusText: payload.statusText,
    payload: {},
    sequence: payload.sequence,
  });
  const compactedPayload = await externalizeVirtualFormulaCheckpointPayloadValue(
    payload.payload,
    {
      runId,
      checkpointId: String(checkpoint && checkpoint._id ? checkpoint._id : '').trim(),
      stepId: payload.stepId,
    },
  );
  await VirtualFormulaRunCheckpoints.updateAsync(checkpoint._id, {
    $set: {
      payload: compactedPayload,
    },
  });
  checkpoint.payload = compactedPayload;
  publishVirtualFormulaRunEvent('virtual-formulas.checkpoint', { _id: runId }, {
    checkpointId: String(checkpoint && checkpoint._id ? checkpoint._id : '').trim(),
    phase: payload.phase,
    stepId: payload.stepId,
    statusText: payload.statusText,
    cursor: payload.cursor,
  });
  return checkpoint;
}

async function getDefinitionRecordForRun(run) {
  return VirtualFormulaDefinitions.findOneAsync({
    'definition.id': String(run && run.definitionId ? run.definitionId : '').trim(),
  });
}

async function getInstallationRecordForRun(run) {
  const installationId = String(run && run.installationId ? run.installationId : '').trim();
  if (!installationId) return null;
  return VirtualFormulaInstallations.findByIdAsync(installationId);
}

async function buildCompletedStepOutputMap(steps) {
  const result = {};
  const source = Array.isArray(steps) ? steps : [];
  for (let index = 0; index < source.length; index += 1) {
    const step = source[index] || {};
    if (
      String(step.status || '').trim().toLowerCase() !==
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED
    ) {
      continue;
    }
    const hydratedStep = await hydrateVirtualFormulaRunStepRecord(step);
    result[String(step.stepId || '').trim()] = asPlainObject(hydratedStep.output);
  }
  return result;
}

function shiftCellIdByRows(cellId, rowOffset) {
  const match = /^([A-Z]+)([0-9]+)$/.exec(String(cellId || '').trim().toUpperCase());
  if (!match) return '';
  return `${match[1]}${Math.max(1, (parseInt(match[2], 10) || 1) + (Number(rowOffset) || 0))}`;
}

function collectRuntimeOutputs(runtimeOutput, evalOutput) {
  const evaluation = asPlainObject(evalOutput);
  const outputs = Array.isArray(evaluation.runtimeOutputs)
    ? evaluation.runtimeOutputs.filter((entry) => entry && typeof entry === 'object')
    : [];
  if (outputs.length) return outputs;
  const output = asPlainObject(runtimeOutput);
  return Object.keys(output).length ? [output] : [];
}

function getRuntimeOutputKey(output) {
  const source = asPlainObject(output);
  const kind = String(source.kind || '').trim().toLowerCase();
  if (kind !== WORKBOOK_OBJECT_KINDS.CELL) return '';
  const sheetId = String(source.sheetId || '').trim();
  const cellId = String(source.cellId || '').trim().toUpperCase();
  return sheetId && cellId ? `${sheetId}:${cellId}` : '';
}

function buildCellPatchFromWorkbookCell(cell) {
  const source = asPlainObject(cell);
  if (!Object.keys(source).length) return null;
  if (Object.prototype.hasOwnProperty.call(source, 'value')) {
    return source.value;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'displayValue')) {
    return source.displayValue;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'source')) {
    return source.source;
  }
  return '';
}

async function buildResultPatchFromRuntimeOutput(runtimeOutput, evalOutput, run) {
  const output = asPlainObject(runtimeOutput);
  const evaluation = asPlainObject(evalOutput);
  const kind = String(output.kind || '').trim().toLowerCase();
  const runtimeRun = asPlainObject(run);
  const runtimeSheetId = String(
    runtimeRun.activeSheetId || runtimeRun.sheetId || output.sheetId || '',
  ).trim();
  const runtimeRootCellId = String(runtimeRun.rootCellId || '').trim().toUpperCase();
  const declaredOutputs = collectRuntimeOutputs(runtimeOutput, evaluation);
  const appliedAIResultsByCell = asPlainObject(
    asPlainObject(evaluation.appliedAIResultsByCell),
  );
  const shouldPatchRuntimeOutputCell =
    Array.isArray(evaluation.runtimeOutputs) && evaluation.runtimeOutputs.length > 1;
  const patchCellId = shouldPatchRuntimeOutputCell
    ? String(output.cellId || runtimeRootCellId || '').trim().toUpperCase()
    : String(runtimeRootCellId || output.cellId || '').trim().toUpperCase();
  const cells = {};
  if (
    declaredOutputs.length <= 1 &&
    kind === WORKBOOK_OBJECT_KINDS.CELL &&
    (runtimeSheetId || output.sheetId) &&
    patchCellId &&
    Object.prototype.hasOwnProperty.call(evaluation, 'computedValue')
  ) {
    const evaluatedAttachment = parseAttachmentSourceValue(evaluation.computedValue);
    if (
      !evaluatedAttachment ||
      getAttachmentLifecycle(evaluatedAttachment) !== ARTIFACT_LIFECYCLES.PENDING
    ) {
      return {
        cells: {
          [`${runtimeSheetId || String(output.sheetId).trim()}:${patchCellId}`]:
            evaluation.computedValue,
        },
      };
    }
  }
  if (declaredOutputs.length && String(runtimeRun.sheetDocumentId || '').trim()) {
    const sheetDocument = await loadCollectionDocById(
      'state',
      'sheets',
      String(runtimeRun.sheetDocumentId || '').trim(),
    );
    if (sheetDocument) {
      const workbook = decodeWorkbookDocument(asPlainObject(sheetDocument.workbook));
      const runtimeWorkbook = decodeWorkbookDocument(asPlainObject(sheetDocument.runtimeWorkbook));
      declaredOutputs.forEach((entry) => {
        const next = asPlainObject(entry);
        const nextKind = String(next.kind || '').trim().toLowerCase();
        const nextSheetId = String(next.sheetId || runtimeSheetId || '').trim();
        if (!nextSheetId) return;
        if (nextKind === WORKBOOK_OBJECT_KINDS.CELL) {
          const nextCellId = String(next.cellId || '').trim().toUpperCase();
          if (!nextCellId) return;
          const runtimeCell = getWorkbookCellRecord(runtimeWorkbook, nextSheetId, nextCellId);
          const workbookCell = getWorkbookCellRecord(workbook, nextSheetId, nextCellId);
          const value =
            buildCellPatchFromWorkbookCell(runtimeCell) ??
            buildCellPatchFromWorkbookCell(workbookCell);
          if (value != null) {
            cells[`${nextSheetId}:${nextCellId}`] = value;
          }
          return;
        }
        if (nextKind === WORKBOOK_OBJECT_KINDS.REGION) {
          const startCellId = String(next.startCellId || '').trim().toUpperCase();
          const endCellId = String(next.endCellId || '').trim().toUpperCase();
          if (!startCellId || !endCellId) return;
          const start = /^([A-Z]+)([0-9]+)$/.exec(startCellId);
          const end = /^([A-Z]+)([0-9]+)$/.exec(endCellId);
          if (!start || !end) return;
          const startCol = start[1];
          const endCol = end[1];
          const rowStart = Math.min(parseInt(start[2], 10) || 1, parseInt(end[2], 10) || 1);
          const rowEnd = Math.max(parseInt(start[2], 10) || 1, parseInt(end[2], 10) || 1);
          let startIndex = 0;
          let endIndex = 0;
          for (let i = 0; i < startCol.length; i += 1) startIndex = startIndex * 26 + (startCol.charCodeAt(i) - 64);
          for (let i = 0; i < endCol.length; i += 1) endIndex = endIndex * 26 + (endCol.charCodeAt(i) - 64);
          const colStart = Math.min(startIndex, endIndex);
          const colEnd = Math.max(startIndex, endIndex);
          for (let row = rowStart; row <= rowEnd; row += 1) {
            for (let col = colStart; col <= colEnd; col += 1) {
              let label = '';
              let nextCol = col;
              while (nextCol > 0) {
                const rem = (nextCol - 1) % 26;
                label = String.fromCharCode(65 + rem) + label;
                nextCol = Math.floor((nextCol - 1) / 26);
              }
              const cellId = `${label}${row}`;
              const runtimeCell = getWorkbookCellRecord(runtimeWorkbook, nextSheetId, cellId);
              const workbookCell = getWorkbookCellRecord(workbook, nextSheetId, cellId);
              const value =
                buildCellPatchFromWorkbookCell(runtimeCell) ??
                buildCellPatchFromWorkbookCell(workbookCell);
              if (value != null) {
                cells[`${nextSheetId}:${cellId}`] = value;
              }
            }
          }
        }
      });
    }
  }
  if (declaredOutputs.length && Object.keys(appliedAIResultsByCell).length) {
    declaredOutputs.forEach((entry) => {
      const key = getRuntimeOutputKey(entry);
      if (!key) return;
      if (!Object.prototype.hasOwnProperty.call(appliedAIResultsByCell, key)) return;
      const value = String(appliedAIResultsByCell[key] == null ? '' : appliedAIResultsByCell[key]);
      if (value.trim()) {
        cells[key] = value;
      }
    });
  }
  if (
    kind === WORKBOOK_OBJECT_KINDS.CELL &&
    (runtimeSheetId || output.sheetId) &&
    patchCellId
  ) {
    const patchKey = `${runtimeSheetId || String(output.sheetId).trim()}:${patchCellId}`;
    if (!Object.prototype.hasOwnProperty.call(cells, patchKey)) {
      const producerWorkbookId =
        String(runtimeRun.sheetDocumentId || '').trim() ||
        (runtimeRun._id ? `virtual-formula-run:${String(runtimeRun._id || '').trim()}` : '');
      const producerJobs = await getLatestJobsForSourceCell(
        producerWorkbookId,
        runtimeSheetId || String(output.sheetId).trim(),
        patchCellId,
      );
      const completedProducerJob =
        producerJobs.jobs.find((job) =>
          String(job && job.status || '').trim().toLowerCase() === JOB_STATUS.COMPLETED,
        ) || null;
      if (completedProducerJob) {
        const hydratedJob = await hydrateJobRecordPayload(completedProducerJob);
        const producerContent = normalizeProducerJobResultContent(
          hydratedJob && hydratedJob.result,
        );
        if (producerContent) {
          cells[patchKey] = producerContent;
        }
      }
    }
    if (
      !Object.prototype.hasOwnProperty.call(cells, patchKey) &&
      !(
        Object.prototype.hasOwnProperty.call(evaluation, 'computedValue') &&
        isVirtualFormulaPlaceholderValue(evaluation.computedValue) &&
        evaluation.pending === true
      )
    ) {
      cells[patchKey] = Object.prototype.hasOwnProperty.call(evaluation, 'computedValue')
        ? evaluation.computedValue
        : '';
    }
  }
  if (Object.keys(cells).length) {
    return { cells };
  }
  const regionSheetId = runtimeSheetId || String(output.sheetId || '').trim();
  const regionStartCellId =
    runtimeRootCellId && String(output.sourceCellId || '').trim().toUpperCase()
      ? shiftCellIdByRows(runtimeRootCellId, 1)
      : String(output.startCellId || '').trim().toUpperCase();
  if (
    kind === WORKBOOK_OBJECT_KINDS.REGION &&
    regionSheetId &&
    regionStartCellId &&
    Array.isArray(evaluation.spillMatrix)
  ) {
    const matrix = evaluation.spillMatrix;
    const startCellId = regionStartCellId;
    const match = /^([A-Z]+)([0-9]+)$/.exec(startCellId);
    if (!match) return {};
    const startColLabel = match[1];
    const startRow = parseInt(match[2], 10) || 1;
    let startCol = 0;
    for (let i = 0; i < startColLabel.length; i += 1) {
      startCol = startCol * 26 + (startColLabel.charCodeAt(i) - 64);
    }
    const cells = {};
    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      const row = Array.isArray(matrix[rowIndex]) ? matrix[rowIndex] : [matrix[rowIndex]];
      for (let colIndex = 0; colIndex < row.length; colIndex += 1) {
        let col = startCol + colIndex;
        let label = '';
        while (col > 0) {
          const rem = (col - 1) % 26;
          label = String.fromCharCode(65 + rem) + label;
          col = Math.floor((col - 1) / 26);
        }
        cells[`${regionSheetId}:${label}${startRow + rowIndex}`] =
          row[colIndex];
      }
    }
    return { cells };
  }
  return {};
}

function pickStepConfigRoleIds(step) {
  const config = asPlainObject(step && step.config);
  return normalizeStringArray(
    Array.isArray(config.roleIds)
      ? config.roleIds
      : config.roleId
        ? [config.roleId]
        : [],
  );
}

function pickStepConfigChannelLabels(step, run) {
  const config = asPlainObject(step && step.config);
  const explicit = normalizeStringArray(
    Array.isArray(config.labels)
      ? config.labels
      : config.label
        ? [config.label]
        : [],
  );
  if (explicit.length) return explicit;
  const snapshot = asPlainObject(run && run.snapshot);
  const channels = Array.isArray(snapshot.channels) ? snapshot.channels : [];
  return channels
    .map((item) =>
      String(item && typeof item === 'object' ? item.label || item.id || '' : item || '').trim(),
    )
      .filter(Boolean);
}

function buildSnapshotChannelPayloadLookup(run) {
  const snapshot = asPlainObject(run && run.snapshot);
  const channels = Array.isArray(snapshot.channels) ? snapshot.channels : [];
  const lookup = {};
  channels.forEach((entry) => {
    const item = asPlainObject(entry);
    const label = String(item.label || item.id || '').trim().toLowerCase();
    const payload = asPlainObject(item.payload);
    if (!label || !Object.keys(payload).length) return;
    lookup[label] = payload;
  });
  return lookup;
}

function buildBundledResourceLookup(definitionRecord) {
  const definition = asPlainObject(definitionRecord && definitionRecord.definition);
  const bundled = Array.isArray(definition.bundledResources) ? definition.bundledResources : [];
  const lookup = {};
  bundled.forEach((item) => {
    const id = String(item && item.id ? item.id : '').trim();
    const name = String(item && item.name ? item.name : '').trim();
    if (id) lookup[id] = item;
    if (name && !lookup[name]) lookup[name] = item;
  });
  return lookup;
}

function buildRunSnapshotResourceLookup(run) {
  const snapshot = normalizeRunSnapshot(asPlainObject(run && run.snapshot));
  const result = {};
  snapshot.resources.forEach((entry) => {
    const roleId = String(entry && entry.roleId ? entry.roleId : '').trim();
    if (!roleId) return;
    if (!result[roleId]) result[roleId] = [];
    result[roleId].push(entry);
  });
  return result;
}

function buildResolvedSnapshotResource(snapshotResource) {
  const source = normalizeRunSnapshotResource(snapshotResource, 0);
  return {
    roleId: source.roleId,
    bindingType: source.bindingType,
    localResourceId: source.localResourceId,
    localSheetId: source.localSheetId,
    localCellId: source.localCellId,
    cell: source.cell,
    file: source.file,
    config: source.config,
  };
}

function resolveResourceEntries(definitionRecord, installationRecord, step, run = null) {
  const definition = asPlainObject(definitionRecord && definitionRecord.definition);
  const resourceRoles = Array.isArray(definition.resourceRoles) ? definition.resourceRoles : [];
  const roleMap = {};
  resourceRoles.forEach((role) => {
    const id = String(role && role.id ? role.id : '').trim();
    if (id) roleMap[id] = role;
  });
  const bundledLookup = buildBundledResourceLookup(definitionRecord);
  const bindings = Array.isArray(installationRecord && installationRecord.bindingEntries)
    ? installationRecord.bindingEntries
    : [];
  const snapshotResourceLookup = buildRunSnapshotResourceLookup(run);
  const roleIds = pickStepConfigRoleIds(step);
  const selectedRoleIds = roleIds.length
    ? roleIds
    : resourceRoles
        .map((role) => String(role && role.id ? role.id : '').trim())
        .filter(Boolean);

  return selectedRoleIds.map((roleId) => {
    const role = asPlainObject(roleMap[roleId]);
    const roleBindings = bindings.filter(
      (entry) => String(entry && entry.roleId ? entry.roleId : '').trim() === roleId,
    );
    const bundled =
      bundledLookup[roleId] ||
      bundledLookup[String(asPlainObject(step && step.config).bundledResourceId || '').trim()] ||
      null;
    const snapshotResource = Array.isArray(snapshotResourceLookup[roleId])
      ? snapshotResourceLookup[roleId][0]
      : null;
    const preferredBinding = roleBindings[0] || null;
    const sourceKind = bundled
      ? 'bundled'
      : snapshotResource
        ? 'snapshot'
        : preferredBinding
          ? 'binding'
          : 'missing';
    return {
      roleId,
      role,
      sourceKind,
      binding: preferredBinding,
      snapshotResource,
      bundledResource: bundled,
      resolvedValue: bundled
        ? {
            id: String(bundled.id || '').trim(),
            name: String(bundled.name || '').trim(),
            mimeType: String(bundled.mimeType || '').trim(),
            encoding: String(bundled.encoding || '').trim(),
            content: String(bundled.content || ''),
          }
        : snapshotResource
          ? buildResolvedSnapshotResource(snapshotResource)
        : preferredBinding
          ? {
              roleId,
              bindingType: String(preferredBinding.bindingType || '').trim(),
              localResourceId: String(preferredBinding.localResourceId || '').trim(),
              localSheetId: String(preferredBinding.localSheetId || '').trim(),
              localCellId: String(preferredBinding.localCellId || '').trim().toUpperCase(),
              config: asPlainObject(preferredBinding.config),
            }
          : null,
    };
  });
}

function isAllowedFetchUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return false;
  if (value.startsWith('data:')) return true;
  let parsed;
  try {
    parsed = new URL(value);
  } catch (_error) {
    return false;
  }
  const protocol = String(parsed.protocol || '').toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') return false;
  const hostname = String(parsed.hostname || '').toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.endsWith('.localhost')
  ) {
    return false;
  }
  return true;
}

async function fetchStepUrl(step) {
  const config = asPlainObject(step && step.config);
  const url = String(config.url || '').trim();
  if (!isAllowedFetchUrl(url)) {
    throw new AppError(
      'virtual-formula-fetch-url-blocked',
      'URL fetch step requires an allowed http, https, or data URL',
    );
  }
  const method = String(config.method || 'GET').trim().toUpperCase() || 'GET';
  const timeoutMs = Math.max(1000, Math.min(30000, Number(config.timeoutMs) || 10000));
  const maxChars = Math.max(256, Math.min(1_000_000, Number(config.maxChars) || 100_000));
  const headers = {};
  Object.keys(asPlainObject(config.headers)).forEach((key) => {
    headers[String(key)] = String(config.headers[key] == null ? '' : config.headers[key]);
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  unrefTimer(timer);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body:
        Object.prototype.hasOwnProperty.call(config, 'body') && config.body != null
          ? String(config.body)
          : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    return {
      ok: response.ok,
      status: Number(response.status) || 0,
      statusText: String(response.statusText || '').trim(),
      url: String(response.url || url),
      contentType: String(response.headers.get('content-type') || '').trim(),
      body: String(text || '').slice(0, maxChars),
      fetchedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function listRunStepsInternal(runId) {
  return VirtualFormulaRunSteps.find(
    { runId },
    { sort: { sequence: 1, createdAt: 1 } },
  ).fetchAsync();
}

function isStepReady(step, completedStepIds) {
  const dependsOn = Array.isArray(step.dependsOn) ? step.dependsOn : [];
  return dependsOn.every((item) => completedStepIds.has(String(item || '').trim()));
}

function isGenericMobileCompletionStatusText(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return true;
  return [
    'completed',
    'complete',
    'done',
    'finalize',
    'finalized',
    'finalize run',
    'materialize-output',
    'materialize output',
    'await-external',
    'await external',
  ].includes(normalized);
}

async function maybeSendMobileAutomationRunCompletedPush(runId) {
  const normalizedRunId = String(runId || '').trim();
  if (!normalizedRunId) return;
  const run = await VirtualFormulaRuns.findByIdAsync(normalizedRunId);
  if (!run || run.mobileCompletionPushSentAt) return;
  const userId = String(run.mobileClientUserId || '').trim();
  const jobId = String(run.mobileClientJobId || '').trim();
  if (!userId || !jobId) return;

  await VirtualFormulaRuns.updateAsync(
    {
      _id: normalizedRunId,
      mobileCompletionPushSentAt: { $exists: false },
    },
    {
      $set: {
        mobileCompletionPushSentAt: new Date(),
      },
    },
  );

  try {
    const statusText = String(run.statusText || '').trim();
    const body = isGenericMobileCompletionStatusText(statusText)
      ? 'Your automation result is ready.'
      : statusText;
    await sendMobilePushForAutomationRun({
      runId: normalizedRunId,
      jobId,
      userId,
      title: String(run.mobileAutomationTitle || '').trim() || 'Formula completed',
      body,
    });
  } catch (error) {
    await VirtualFormulaRuns.updateAsync(normalizedRunId, {
      $set: {
        mobileCompletionPushErrorAt: new Date(),
        mobileCompletionPushError: String(error && error.message ? error.message : error || '').trim(),
      },
    });
  }
}

async function completeRunStepInternal(run, step, patch) {
  const next = asPlainObject(patch);
  const nextStatus =
    String(next.status || VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED).trim().toLowerCase() ||
    VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED;
  const nextOutput = asPlainObject(next.output);
  const nextError = String(next.error || '').trim();
  const nextWaitingOn = normalizeStringArray(next.waitingOn);
  const nextResultPatch = asPlainObject(next.resultPatch);
  const nextStatusText = String(next.statusText || '').trim();
  const compactedStepOutput = await externalizeVirtualFormulaStepOutputValue(
    nextOutput,
    {
      runId: String(run && run._id ? run._id : '').trim(),
      stepId: String(step && step.stepId ? step.stepId : '').trim(),
      stepRecordId: String(step && step._id ? step._id : '').trim(),
    },
  );

  await VirtualFormulaRunSteps.updateAsync(step._id, {
    $set: {
      status: nextStatus,
      statusText: nextStatusText,
      output: compactedStepOutput,
      error: nextError,
      leaseOwner: '',
      leaseUntil: null,
      completedAt: nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED ? new Date() : null,
    },
  });

  const steps = await listRunStepsInternal(run._id);
  const allCompleted = steps.every(
    (item) =>
      String(item.status || '').trim().toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
  );
  const nextCursor =
    steps.find(
      (item) =>
        String(item.status || '').trim().toLowerCase() !==
        VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    ) ||
    null;
  const latestRun = (await VirtualFormulaRuns.findByIdAsync(run._id)) || run;
  const currentResultPatch = await getVirtualFormulaRunProjectedResultPatch(latestRun);
  const currentStatusText = String(latestRun.statusText || run.statusText || '').trim();
  const projectedResultPatch =
    nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED &&
    Object.keys(nextResultPatch).length
      ? nextResultPatch
      : currentResultPatch;

  await VirtualFormulaRuns.updateAsync(run._id, {
    $set: {
      status:
        nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED
          ? VIRTUAL_FORMULA_RUN_STATUSES.FAILED
          : nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.WAITING
            ? VIRTUAL_FORMULA_RUN_STATUSES.WAITING
            : allCompleted
              ? VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED
              : VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
      statusText: nextStatusText || currentStatusText,
      currentStepId: nextCursor ? nextCursor.stepId : '',
      currentPhase: allCompleted ? VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED : step.kind,
      waitingOn: nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.WAITING ? nextWaitingOn : [],
      checkpointCursor: nextCursor ? nextCursor.stepId : '',
      resultPatch: {},
      resumeNoForceRefreshAI:
        nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED || allCompleted
          ? false
          : latestRun.resumeNoForceRefreshAI === true,
      externalResumeOutput:
        nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED || allCompleted
          ? {}
          : asPlainObject(latestRun.externalResumeOutput),
      error: nextError,
      leaseOwner: '',
      leaseUntil: null,
      completedAt:
        nextStatus !== VIRTUAL_FORMULA_RUN_STATUSES.FAILED && allCompleted
          ? new Date()
          : latestRun.completedAt || null,
      failedAt:
        nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED
          ? new Date()
          : latestRun.failedAt || null,
    },
  });

  if (Object.keys(projectedResultPatch).length) {
    await upsertVirtualFormulaRunOutputProjection(
      {
        ...latestRun,
        resultPatch: projectedResultPatch,
      },
      {
        resultPatch: projectedResultPatch,
        output:
          nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED &&
          Object.keys(nextOutput).length
            ? nextOutput
            : { cells: asPlainObject(projectedResultPatch.cells) },
        outputKind: String(asPlainObject(nextOutput).outputKind || '').trim().toLowerCase(),
        sourceStepId: String(step && step.stepId ? step.stepId : '').trim(),
        statusText: nextStatusText || currentStatusText,
      },
    );
  }

  await appendRunCheckpointInternal(run._id, {
    cursor: nextCursor ? nextCursor.stepId : '',
    phase: allCompleted ? VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED : step.kind,
    stepId: step.stepId,
    statusText: nextStatusText || currentStatusText,
    payload: {
      stepStatus: nextStatus,
      waitingOn: nextWaitingOn,
      output: nextOutput,
      error: nextError,
    },
  });

  const nextRun = await VirtualFormulaRuns.findByIdAsync(run._id);
  const nextStep = await VirtualFormulaRunSteps.findByIdAsync(step._id);
  await syncVirtualFormulaRunOperationFromStep(nextRun || run, nextStep || step, {
    outputAvailable: Object.keys(nextOutput).length > 0,
    error: nextError,
  });
  publishVirtualFormulaRunEvent('virtual-formulas.step.updated', nextRun, {
    stepId: String(nextStep && nextStep.stepId ? nextStep.stepId : step.stepId || '').trim(),
    stepStatus: String(nextStep && nextStep.status ? nextStep.status : nextStatus).trim(),
    statusText: String(
      (nextStep && nextStep.statusText) || nextStatusText || (nextRun && nextRun.statusText) || '',
    ).trim(),
  });
  if (nextRun && isTerminalRunStatus(nextRun.status)) {
    if (
      String(nextRun.status || '').trim().toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED
    ) {
      await maybeSendMobileAutomationRunCompletedPush(nextRun._id);
    }
    await compactRunArtifacts(nextRun._id);
    return {
      run: await getVirtualFormulaRunByIdHydrated(nextRun._id),
      step: await hydrateVirtualFormulaRunStepRecord(
        await VirtualFormulaRunSteps.findByIdAsync(step._id),
      ),
    };
  }
  return {
    run: await hydrateVirtualFormulaRunForRead(nextRun),
    step: await hydrateVirtualFormulaRunStepRecord(nextStep),
  };
}

async function markRunStepWaiting(run, step, input = {}) {
  const source = asPlainObject(input);
  return completeRunStepInternal(run, step, {
    status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
    statusText: String(source.statusText || step.label || run.statusText || '').trim(),
    waitingOn: normalizeStringArray(source.waitingOn),
    output: asPlainObject(source.output),
  });
}

async function markRunStepCompleted(run, step, input = {}) {
  const source = asPlainObject(input);
  return completeRunStepInternal(run, step, {
    status: VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    statusText: String(source.statusText || step.label || run.statusText || '').trim(),
    resultPatch: asPlainObject(source.resultPatch),
    output: asPlainObject(source.output),
  });
}

async function markRunStepFailed(run, step, input = {}) {
  const source = asPlainObject(input);
  const error = String(source.error || '').trim();
  return completeRunStepInternal(run, step, {
    status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
    statusText: String(source.statusText || error || step.label || 'Step failed').trim(),
    error,
    output: asPlainObject(source.output),
  });
}

function buildRuntimeDefinitionId(name) {
  return `runtime-${normalizePackageId(name || 'runtime-formula', 'vf')}`;
}

function buildRuntimeExecutionNodes(outputKind, inputs, runtimeDefaults = {}) {
  const normalizedOutputKind =
    String(outputKind || WORKBOOK_OBJECT_KINDS.REGION).trim().toLowerCase() ||
    WORKBOOK_OBJECT_KINDS.REGION;
  const normalizedInputs = Array.isArray(inputs) ? inputs : [];
  const defaults = asPlainObject(runtimeDefaults);
  const nodes = [
    {
      id: VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS,
      kind: VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS,
      label: 'Capture invocation inputs',
      config: {
        inputCount: normalizedInputs.length,
      },
    },
  ];
  const outputSheetId = String(defaults.outputSheetId || '').trim();
  const outputSourceCellId = String(defaults.outputSourceCellId || '').trim().toUpperCase();
  const outputCellId = String(defaults.outputCellId || '').trim().toUpperCase();
  const evalTargetCellId = outputSourceCellId || outputCellId;
  if (outputSheetId && evalTargetCellId) {
    nodes.push({
      id: VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE,
      kind: VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL,
      label: 'Evaluate virtual formula source cell',
      dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS],
      config: {
        sheetId: outputSheetId,
        cellId: evalTargetCellId,
        role: outputSourceCellId ? 'output-source' : 'output-cell',
      },
    });
  }
  nodes.push({
    id: VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
    kind: VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
    label: 'Wait for async result',
    dependsOn: [nodes[nodes.length - 1].id],
  });

  if (normalizedOutputKind === WORKBOOK_OBJECT_KINDS.REGION) {
    nodes.push({
      id: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
      kind: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
      label: 'Materialize spill output',
      dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL],
      config: {
        outputKind: normalizedOutputKind,
      },
    });
  } else if (normalizedOutputKind === WORKBOOK_OBJECT_KINDS.REPORT) {
    nodes.push({
      id: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
      kind: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
      label: 'Materialize report output',
      dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL],
      config: {
        outputKind: normalizedOutputKind,
      },
    });
  } else {
    nodes.push({
      id: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
      kind: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
      label: 'Resolve output cell',
      dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL],
      config: {
        outputKind: normalizedOutputKind,
      },
    });
  }

  nodes.push({
    id: VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
    kind: VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
    label: 'Finalize run',
    dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT],
  });

  return nodes;
}

function buildRuntimeVirtualFormulaPackage(invocation) {
  const source = asPlainObject(invocation);
  const definition = asPlainObject(source.definition);
  const normalizedName = String(definition.name || source.definitionName || 'Runtime Formula').trim();
  const normalizedTitle = String(definition.title || normalizedName).trim();
  const definitionId = buildRuntimeDefinitionId(normalizedName);
  const inputs = Array.isArray(definition.inputs) ? definition.inputs : [];
  const outputs = Array.isArray(definition.outputs)
    ? definition.outputs
    : Object.keys(asPlainObject(definition.output)).length
      ? [asPlainObject(definition.output)]
      : [];
  const output = asPlainObject(outputs[0]);
  const outputKind =
    String(source.outputKind || WORKBOOK_OBJECT_KINDS.REGION).trim().toLowerCase() ||
    WORKBOOK_OBJECT_KINDS.REGION;
  const runtimeDefaults = {
    outputSheetId: String(output.sheetId || '').trim(),
    outputCellId: String(output.cellId || '').trim().toUpperCase(),
    outputSourceCellId: String(source.outputSourceCellId || '').trim().toUpperCase(),
  };
  return normalizeVirtualFormulaPackage({
    manifest: {
      id: definitionId,
      title: normalizedTitle,
      description: String(definition.description || '').trim(),
      tags: ['runtime-formula'],
    },
    definition: {
      id: definitionId,
      name: normalizedName,
      title: normalizedTitle,
      description: String(definition.description || '').trim(),
      inputs: inputs.map((entry, index) => ({
        id: entry && entry.cellId ? String(entry.cellId).toUpperCase() : `input-${index + 1}`,
        name: entry && entry.cellId ? String(entry.cellId).toUpperCase() : `Input ${index + 1}`,
        type: WORKBOOK_OBJECT_KINDS.CELL,
      })),
      outputs: (outputs.length ? outputs : [output]).map((entry, index) => ({
        id: `output-${index + 1}`,
        name: String(entry && entry.kind ? entry.kind : outputKind).trim(),
        type: String(entry && entry.kind ? entry.kind : outputKind).trim(),
      })),
      executionGraph: {
        version: 1,
        nodes: buildRuntimeExecutionNodes(outputKind, inputs, runtimeDefaults),
      },
      defaults: {
        runtimeDefinitionCell: {
          sheetId: String(definition.sheetId || '').trim(),
          cellId: String(definition.cellId || '').trim().toUpperCase(),
        },
        runtimeInputCells: inputs.map((entry) => ({
          sheetId: String(entry && entry.sheetId ? entry.sheetId : '').trim(),
          cellId: String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase(),
        })),
        runtimeOutput: {
          kind: String(output.kind || outputKind).trim().toLowerCase(),
          sheetId: String(output.sheetId || '').trim(),
          cellId: String(output.cellId || '').trim().toUpperCase(),
          startCellId: String(output.startCellId || '').trim().toUpperCase(),
          endCellId: String(output.endCellId || '').trim().toUpperCase(),
          reportTabId: String(output.reportTabId || '').trim(),
          sourceCellId: String(source.outputSourceCellId || '').trim().toUpperCase(),
        },
        runtimeOutputs: (outputs.length ? outputs : [output]).map((entry) => ({
          kind: String(entry && entry.kind ? entry.kind : outputKind).trim().toLowerCase(),
          sheetId: String(entry && entry.sheetId ? entry.sheetId : '').trim(),
          cellId: String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase(),
          startCellId: String(entry && entry.startCellId ? entry.startCellId : '').trim().toUpperCase(),
          endCellId: String(entry && entry.endCellId ? entry.endCellId : '').trim().toUpperCase(),
          reportTabId: String(entry && entry.reportTabId ? entry.reportTabId : '').trim(),
          sourceCellId: String(source.outputSourceCellId || '').trim().toUpperCase(),
        })),
      },
    },
    metadata: {
      sourceSheetId: String(definition.sheetId || '').trim(),
    },
  });
}

async function ensureDefinitionRecordForPackage(pkg) {
  const normalized = normalizeVirtualFormulaPackage(pkg);
  const definitionId = String(normalized.definition.id || '').trim();
  const existing = await VirtualFormulaDefinitions.findOneAsync({
    'definition.id': definitionId,
  });
  const previousRevision =
    existing && existing.latestRevision
      ? asPlainObject(existing.latestRevision)
      : existing && existing.revisionHistory && existing.revisionHistory.length
        ? asPlainObject(existing.revisionHistory[existing.revisionHistory.length - 1])
        : {};
  const nextRevision = buildVirtualFormulaRevisionEntry(normalized, {
    previousRevision,
  });
  const revision =
    previousRevision.revisionId && previousRevision.revisionId === nextRevision.revisionId
      ? previousRevision
      : nextRevision;
  const normalizedWithRevision = attachVirtualFormulaRevisionMetadata(
    normalized,
    revision,
  );
  const revisionHistory = appendVirtualFormulaRevisionHistory(existing, revision);
  const payload = {
    package: normalizedWithRevision,
    definition: normalizedWithRevision.definition,
    manifest: normalizedWithRevision.manifest,
    metadata: normalizedWithRevision.metadata,
    latestRevisionId: revision.revisionId,
    latestRevision: revision,
    revisionHistory,
    publishState: 'runtime',
  };
  if (existing && existing._id) {
    await VirtualFormulaDefinitions.updateAsync(existing._id, { $set: payload });
    return VirtualFormulaDefinitions.findByIdAsync(existing._id);
  }
  return VirtualFormulaDefinitions.createAsync(payload);
}

async function createRunRecord(input) {
  const source = asPlainObject(input);
  const resultPatch = asPlainObject(source.resultPatch);
  const run = await VirtualFormulaRuns.createAsync({
    definitionId: String(source.definitionId || '').trim(),
    definitionVersion: Number(source.definitionVersion) || 1,
    packageRevisionId: String(source.packageRevisionId || '').trim(),
    formulaVersion: String(source.formulaVersion || source.definitionVersion || '').trim(),
    snapshotFormatVersion: Math.max(1, Number(source.snapshotFormatVersion) || 1),
    executionGraphVersion: Number(source.executionGraphVersion) || 1,
    installationId: String(source.installationId || '').trim(),
    sheetDocumentId: String(source.sheetDocumentId || '').trim(),
    activeSheetId: String(source.activeSheetId || '').trim(),
    rootCellId: String(source.rootCellId || '').trim().toUpperCase(),
    invocationFormula: String(source.invocationFormula || '').trim(),
    invocationHash: String(source.invocationHash || '').trim(),
    invocationArgs: Array.isArray(source.invocationArgs) ? source.invocationArgs : [],
    externalKey: normalizeExternalSelectorValue(source.externalKey),
    externalQueueIdentity: normalizeExternalSelectorValue(
      source.externalQueueIdentity,
    ),
    externalDedupeKey: normalizeExternalSelectorValue(source.externalDedupeKey),
    triggerKind:
      String(source.triggerKind || VIRTUAL_FORMULA_TRIGGER_KINDS.MANUAL)
        .trim()
        .toLowerCase() || VIRTUAL_FORMULA_TRIGGER_KINDS.MANUAL,
    status:
      String(source.status || VIRTUAL_FORMULA_RUN_STATUSES.QUEUED).trim().toLowerCase() ||
      VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
    statusText: String(source.statusText || '').trim(),
    currentStepId: String(source.currentStepId || '').trim(),
    currentPhase: String(source.currentPhase || VIRTUAL_FORMULA_RUN_STATUSES.QUEUED).trim(),
    waitingOn: normalizeStringArray(source.waitingOn),
    checkpointCursor: String(source.checkpointCursor || '').trim(),
    snapshot: normalizeRunSnapshot(source.snapshot),
    resultPatch: {},
    error: String(source.error || '').trim(),
    leaseOwner: String(source.leaseOwner || '').trim(),
    leaseUntil: source.leaseUntil || null,
    supersededByRunId: String(source.supersededByRunId || '').trim(),
    completedAt: source.completedAt || null,
    failedAt: source.failedAt || null,
  });
  if (Object.keys(resultPatch).length) {
    await upsertVirtualFormulaRunOutputProjection(run, {
      resultPatch,
      output: { cells: asPlainObject(resultPatch.cells) },
      statusText: String(source.statusText || '').trim(),
    });
  }
  return hydrateVirtualFormulaRunForRead(run);
}

async function updateRunLifecycleState(run, input = {}) {
  const source = asPlainObject(input);
  const nextStatus = String(source.status || run.status || '').trim().toLowerCase();
  const nextStatusText = String(source.statusText || run.statusText || '').trim();
  const nextError = String(source.error || '').trim();
  const nextWaitingOn = normalizeStringArray(
    Object.prototype.hasOwnProperty.call(source, 'waitingOn') ? source.waitingOn : run.waitingOn,
  );
  const patch = {
    status: nextStatus,
    statusText: nextStatusText,
    error: nextError,
    currentStepId: String(
      Object.prototype.hasOwnProperty.call(source, 'currentStepId')
        ? source.currentStepId
        : run.currentStepId || '',
    ).trim(),
    currentPhase: String(
      Object.prototype.hasOwnProperty.call(source, 'currentPhase')
        ? source.currentPhase
        : run.currentPhase || '',
    ).trim(),
    waitingOn: nextWaitingOn,
    checkpointCursor: String(
      Object.prototype.hasOwnProperty.call(source, 'checkpointCursor')
        ? source.checkpointCursor
        : run.checkpointCursor || '',
    ).trim(),
    leaseOwner: '',
    leaseUntil: null,
    supersededByRunId: String(
      Object.prototype.hasOwnProperty.call(source, 'supersededByRunId')
        ? source.supersededByRunId
        : run.supersededByRunId || '',
    ).trim(),
  };

  if (nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED) {
    patch.failedAt = source.failedAt || new Date();
  }
  if (nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED) {
    patch.completedAt = source.completedAt || new Date();
  }

  await VirtualFormulaRuns.updateAsync(run._id, { $set: patch });
  const nextRun = await VirtualFormulaRuns.findByIdAsync(run._id);
  publishVirtualFormulaRunEvent('virtual-formulas.run.updated', nextRun, {
    statusReason: String(source.reason || '').trim(),
  });
  if (
    nextRun &&
    TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES.includes(
      String(nextRun.status || '').trim().toLowerCase(),
    )
  ) {
    await compactRunArtifacts(nextRun._id);
    return getVirtualFormulaRunByIdHydrated(run._id);
  }
  return hydrateVirtualFormulaRunForRead(nextRun);
}

async function repairRunCompletedFromTerminalSteps(run, options = {}) {
  let latestRun = await VirtualFormulaRuns.findByIdAsync(
    String(run && run._id ? run._id : '').trim(),
  );
  if (!latestRun) return null;
  const sourceOptions = asPlainObject(options);
  const status = String(latestRun.status || '').trim().toLowerCase();
  if (isTerminalRunStatus(status)) return latestRun;

  if (sourceOptions.allowSafeGraphRepair !== false) {
    latestRun = await repairRunGraphWithSafeActions(latestRun, {
      maxIterations: sourceOptions.maxSafeRepairIterations || 5,
    });
    if (!latestRun || isTerminalRunStatus(latestRun.status)) return latestRun;
  }

  const steps = await listRunStepsInternal(latestRun._id);
  if (!steps.length) return latestRun;

  const failedStep = steps.find(
    (step) =>
      String(step.status || '').trim().toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
  );
  if (failedStep) {
    const message = String(failedStep.error || failedStep.statusText || 'Step failed').trim();
    return updateRunLifecycleState(latestRun, {
      status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
      statusText: message,
      error: message,
      currentStepId: String(failedStep.stepId || '').trim(),
      currentPhase: VIRTUAL_FORMULA_RUN_PHASES.FAILED,
      waitingOn: [],
      failedAt: nowDate(),
      reason: String(sourceOptions.reason || 'terminal-step-failed').trim(),
    });
  }

  const allStepsCompleted = steps.every(
    (step) =>
      String(step.status || '').trim().toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
  );
  const finalizeStep =
    steps.find((step) => String(step.kind || '').trim() === 'finalize') ||
    steps.find((step) => String(step.stepId || '').trim() === 'finalize') ||
    null;
  const finalizeCompleted =
    finalizeStep &&
    String(finalizeStep.status || '').trim().toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED;
  const resultPatch = await getVirtualFormulaRunProjectedResultPatch(latestRun);
  const hasResultPatch = Object.keys(resultPatch).length > 0;

  if (!allStepsCompleted && !(finalizeCompleted && hasResultPatch)) {
    return latestRun;
  }

  if (hasResultPatch) {
    await upsertVirtualFormulaRunOutputProjection(latestRun, {
      resultPatch,
      output: { cells: asPlainObject(resultPatch.cells) },
      sourceStepId: finalizeStep ? String(finalizeStep.stepId || '').trim() : '',
      statusText: 'Completed',
    });
  }

  return updateRunLifecycleState(latestRun, {
    status: VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    statusText: 'Completed',
    currentStepId: '',
    currentPhase: VIRTUAL_FORMULA_RUN_PHASES.COMPLETED,
    checkpointCursor: '',
    waitingOn: [],
    completedAt: latestRun.completedAt || nowDate(),
    reason: String(
      sourceOptions.reason ||
        (allStepsCompleted ? 'all-steps-completed' : 'finalize-step-completed'),
    ).trim(),
  });
}

async function findWaitingExternalStep(run) {
  const steps = await listRunStepsInternal(run._id);
  const step =
    steps.find(
      (entry) =>
        String(entry.status || '').trim().toLowerCase() ===
        VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
    ) ||
    steps.find((entry) => String(entry.stepId || '') === VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL) ||
    null;
  return step ? hydrateVirtualFormulaRunStepRecord(step) : null;
}

async function readRunInteractionState(run) {
  if (!run || !run._id) return null;
  const waitStep = await VirtualFormulaRunSteps.findOneAsync(
    { runId: run._id, stepId: VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL },
    { sort: { updatedAt: -1, createdAt: -1 } },
  );
  if (!waitStep) return null;
  const hydratedWaitStep = await hydrateVirtualFormulaRunStepRecord(waitStep);
  const output = asPlainObject(hydratedWaitStep.output);
  const pendingInvocation = asPlainObject(output.pendingInvocation);
  const interactionResolution = asPlainObject(output.interactionResolution);
  if (pendingInvocation.interaction && typeof pendingInvocation.interaction === 'object') {
    return pendingInvocation.interaction;
  }
  if (
    interactionResolution.interaction &&
    typeof interactionResolution.interaction === 'object'
  ) {
    return interactionResolution.interaction;
  }
  return null;
}

async function resumeRunFromExternalSuccess(run, input = {}) {
  const source = asPlainObject(input);
  let latestRun = await VirtualFormulaRuns.findByIdAsync(
    String(run && run._id ? run._id : '').trim(),
  );
  if (!latestRun) return null;
  const waitStep = await findWaitingExternalStep(latestRun);
  if (!waitStep) return latestRun;
  const waitOutput = asPlainObject(waitStep.output);
  const resumeOutput = asPlainObject(source.output);
  const previousOutputs = asPlainObject(waitOutput.previousOutputs);
  const nextAppliedAIResultsByCell = {
    ...asPlainObject(waitOutput.appliedAIResultsByCell),
    ...asPlainObject(resumeOutput.appliedAIResultsByCell),
  };

  const completedWait = await markRunStepCompleted(latestRun, waitStep, {
    statusText: String(source.statusText || 'External result received').trim(),
    output: {
      ...waitOutput,
      ...resumeOutput,
      waiting: false,
      ready: resumeOutput.ready !== false,
      appliedAIResultsByCell: nextAppliedAIResultsByCell,
      previousOutputs,
    },
  });
  latestRun = completedWait.run;
  await VirtualFormulaRuns.updateAsync(latestRun._id, {
    $set: {
      resumeNoForceRefreshAI: true,
      externalResumeOutput: {
        ...asPlainObject(latestRun.externalResumeOutput),
        ...resumeOutput,
        appliedAIResultsByCell: nextAppliedAIResultsByCell,
      },
    },
  });
  await VirtualFormulaRunSteps.updateAsync(
    {
      runId: latestRun._id,
      kind: {
        $in: [
          VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL,
          VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE,
          VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
          VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
          'finalize',
        ],
      },
    },
    {
      $set: {
        status: VIRTUAL_FORMULA_RUN_STATUSES.PENDING,
        statusText: '',
        output: {},
        error: '',
        leaseOwner: '',
        leaseUntil: null,
        completedAt: null,
      },
    },
    { multi: true },
  );
  await VirtualFormulaRuns.updateAsync(latestRun._id, {
    $set: {
      status: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
      statusText: String(source.statusText || 'External result received').trim(),
      currentStepId: '',
      currentPhase: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
      waitingOn: [],
      checkpointCursor: '',
      completedAt: null,
    },
  });
  await enqueueVirtualFormulaAdvance(latestRun, {
    reason: 'external-success',
  });
  return getVirtualFormulaRunByIdHydrated(String(latestRun._id || '').trim());
}

async function failRunFromExternalError(run, input = {}) {
  const source = asPlainObject(input);
  let latestRun = await VirtualFormulaRuns.findByIdAsync(
    String(run && run._id ? run._id : '').trim(),
  );
  if (!latestRun) return null;
  const activeStep = await findWaitingExternalStep(latestRun);

  if (!activeStep) {
    return updateRunLifecycleState(latestRun, {
      status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
      statusText: String(source.statusText || 'External request failed').trim(),
      error: String(source.error || '').trim(),
      currentPhase: VIRTUAL_FORMULA_RUN_PHASES.FAILED,
      waitingOn: [],
      failedAt: source.failedAt || new Date(),
    });
  }

  const failed = await markRunStepFailed(latestRun, activeStep, {
    statusText: String(source.statusText || 'External request failed').trim(),
    error: String(source.error || '').trim(),
    output: asPlainObject(source.output),
  });
  return failed.run;
}

async function reconcileAttachmentWaitingRun(run) {
  const latestRun = await VirtualFormulaRuns.findByIdAsync(String(run && run._id ? run._id : '').trim());
  if (!latestRun) return null;
  if (
    String(latestRun.status || '').trim().toLowerCase() !==
    VIRTUAL_FORMULA_RUN_STATUSES.WAITING
  ) {
    return latestRun;
  }
  const waitStep = await findWaitingExternalStep(latestRun);
  const waitOutput = asPlainObject(waitStep && waitStep.output);
  const pendingInvocation = asPlainObject(waitOutput.pendingInvocation);
  if (String(pendingInvocation.kind || '').trim().toLowerCase() !== 'attachment') {
    return latestRun;
  }

  const definitionRecord = await getDefinitionRecordForRun(latestRun);
  const metadata = asPlainObject(definitionRecord && definitionRecord.metadata);
  const runScopedWorkbookId = latestRun._id
    ? `virtual-formula-run:${String(latestRun._id || '').trim()}`
    : '';
  const workbookId = String(
    metadata.sourceWorkbookId ||
      latestRun.sheetDocumentId ||
      runScopedWorkbookId,
  ).trim();
  const target = getActualAttachmentCellRefForWait(latestRun, waitStep);
  const runAgeMs = getElapsedMsSince(latestRun.createdAt || latestRun.updatedAt);
  if (!workbookId || !target.sheetId || !target.cellId) {
    if (runAgeMs < VIRTUAL_FORMULA_RECONCILE_WAIT_GRACE_MS) return latestRun;
    return failRunFromExternalError(latestRun, {
      statusText: 'Attachment source is unavailable',
      error: 'Attachment source is unavailable',
      output: {
        reason: 'missing-attachment-source',
        workbookId,
        target,
      },
    });
  }

  const sheetDocument = await loadCollectionDocById('state', 'sheets', workbookId);
  if (!sheetDocument && workbookId !== runScopedWorkbookId) {
    if (runAgeMs < VIRTUAL_FORMULA_RECONCILE_WAIT_GRACE_MS) return latestRun;
    return failRunFromExternalError(latestRun, {
      statusText: 'Source workbook is unavailable',
      error: `Source workbook ${workbookId} is unavailable`,
      output: {
        reason: 'missing-source-workbook',
        workbookId,
        target,
      },
    });
  }

  if (sheetDocument) {
    let workbook = decodeWorkbookDocument(asPlainObject(sheetDocument.workbook));
    let runtimeWorkbook = decodeWorkbookDocument(asPlainObject(sheetDocument.runtimeWorkbook));
    if (typeof reconcileRuntimeAttachmentsHook === 'function') {
      const recoveredAttachments = await reconcileRuntimeAttachmentsHook({
        sheetDocumentId: workbookId,
        sheetDocument,
        workbook: runtimeWorkbook,
        targetCellMap: {
          [target.sheetId]: {
            [target.cellId]: true,
          },
        },
      });
      if (
        recoveredAttachments &&
        recoveredAttachments.recoveredCells > 0 &&
        recoveredAttachments.workbook &&
        typeof recoveredAttachments.workbook === 'object'
      ) {
        runtimeWorkbook = decodeWorkbookDocument(recoveredAttachments.workbook);
      }
    }
    const targetCell = getWorkbookCellRecord(workbook, target.sheetId, target.cellId);
    const runtimeTargetCell = getWorkbookCellRecord(runtimeWorkbook, target.sheetId, target.cellId);
    const attachment =
      getWorkbookCellAttachment(runtimeTargetCell) ||
      getWorkbookCellAttachment(targetCell);
    if (isMaterializedAttachmentReady(attachment)) {
      return resumeRunFromExternalSuccess(latestRun, {
        statusText: String(
          pendingInvocation.statusText || 'Attachment became available',
        ).trim(),
        output: {
          waiting: false,
          ready: true,
          reconciled: true,
          attachment: asPlainObject(attachment),
        },
      });
    }

    const attachmentError = String(attachment && attachment.error ? attachment.error : '').trim();
    if (attachmentError) {
      return failRunFromExternalError(latestRun, {
        statusText: attachmentError,
        error: attachmentError,
        output: {
          reason: 'attachment-error',
          reconciled: true,
          attachment: asPlainObject(attachment),
        },
      });
    }
  }

  const producerJobs = await getLatestJobsForSourceCell(workbookId, target.sheetId, target.cellId);
  if (producerJobs.activeJob) {
    return latestRun;
  }
  const latestProducerJob = producerJobs.latestJob;
  const latestDeadLetter = producerJobs.latestDeadLetter;
  const completedProducerJob =
    producerJobs.jobs.find((job) =>
      String(job && job.status || '').trim().toLowerCase() === JOB_STATUS.COMPLETED,
    ) || null;
  const producerResumeInput = await buildCompletedProducerResumeInput(
    completedProducerJob,
    target,
    pendingInvocation,
    latestRun.externalResumeOutput,
  );
  if (producerResumeInput) {
    return resumeRunFromExternalSuccess(latestRun, producerResumeInput);
  }
  const recoveryTargets = getAttachmentDependencyRecoveryTargets(target, pendingInvocation, waitStep);
  for (let index = 0; index < recoveryTargets.length; index += 1) {
    const recoveryTarget = recoveryTargets[index];
    if (
      recoveryTarget.sheetId === target.sheetId &&
      recoveryTarget.cellId === target.cellId
    ) {
      continue;
    }
    const recoveryProducerJobs = await getLatestJobsForSourceCell(
      workbookId,
      recoveryTarget.sheetId,
      recoveryTarget.cellId,
    );
    const completedRecoveryJob =
      recoveryProducerJobs.jobs.find((job) =>
        String(job && job.status || '').trim().toLowerCase() === JOB_STATUS.COMPLETED,
      ) || null;
    const recoveryResumeInput = await buildCompletedProducerResumeInput(
      completedRecoveryJob,
      recoveryTarget,
      pendingInvocation,
      latestRun.externalResumeOutput,
    );
    if (recoveryResumeInput) {
      return resumeRunFromExternalSuccess(latestRun, recoveryResumeInput);
    }
  }

  if (!targetCell) {
    if (runAgeMs < VIRTUAL_FORMULA_RECONCILE_WAIT_GRACE_MS) return latestRun;
    return failRunFromExternalError(latestRun, {
      statusText: 'Attachment source cell is unavailable',
      error: `Attachment source cell ${target.sheetId}!${target.cellId} is unavailable`,
      output: {
        reason: 'missing-attachment-cell',
        workbookId,
        target,
      },
    });
  }

  if (!isFormulaCellRecord(targetCell)) {
    return latestRun;
  }

  const failureCandidate = pickMeaningfulProducerFailure(
    producerJobs.jobs,
    producerJobs.deadLetters,
  );
  const failureRecord = failureCandidate.record;
  const latestProducerError = String(
    (failureRecord && failureRecord.lastError) ||
      (latestProducerJob && latestProducerJob.lastError) ||
      (latestDeadLetter && latestDeadLetter.lastError) ||
      '',
  ).trim();
  const latestProducerStatus = String(
    (failureRecord && failureRecord.status) ||
      (latestProducerJob && latestProducerJob.status) ||
      '',
  ).trim().toLowerCase();
  if (
    latestProducerError &&
    (TERMINAL_JOB_STATUSES.has(latestProducerStatus) ||
      failureCandidate.source === 'dead-letter' ||
      latestDeadLetter)
  ) {
    return failRunFromExternalError(latestRun, {
      statusText: latestProducerError,
      error: latestProducerError,
      output: {
        reason: 'producer-job-failed',
        reconciled: true,
        producerJobId: String(
          (failureCandidate.source === 'job' && failureRecord && failureRecord._id) ||
            (latestProducerJob && latestProducerJob._id) ||
            '',
        ),
        target,
      },
    });
  }

  if (
    runAgeMs >= VIRTUAL_FORMULA_RECONCILE_WAIT_GRACE_MS &&
    attachment &&
    getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING
  ) {
    return failRunFromExternalError(latestRun, {
      statusText: 'Attachment processing stalled',
      error: `No active producer job found for pending attachment ${target.sheetId}!${target.cellId}`,
      output: {
        reason: 'producer-job-missing',
        reconciled: true,
        target,
        attachment: asPlainObject(attachment),
      },
    });
  }

  return latestRun;
}

async function reconcileAdvanceRun(run) {
  const latestRun = await VirtualFormulaRuns.findByIdAsync(String(run && run._id ? run._id : '').trim());
  if (!latestRun) return null;
  const status = String(latestRun.status || '').trim().toLowerCase();
  if (status !== VIRTUAL_FORMULA_RUN_STATUSES.RUNNING) return latestRun;

  const advanceJobs = await getLatestAdvanceJobsForRun(latestRun._id);
  const activeJob = advanceJobs.activeJob;
  if (activeJob) {
    const timeoutDecision = getAdvanceJobTimeoutDecision(activeJob);
    if (timeoutDecision.timedOut) {
      return updateRunLifecycleState(latestRun, {
        status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
        statusText: 'Virtual formula advance job timed out',
        error: `Advance job ${String(activeJob._id || '')} exceeded ${timeoutDecision.timeoutMs} ms`,
        currentPhase: VIRTUAL_FORMULA_RUN_PHASES.FAILED,
        waitingOn: [],
        failedAt: nowDate(),
        reason: 'advance-job-timeout',
      });
    }
    return latestRun;
  }

  const latestJob = advanceJobs.latestJob;
  const latestDeadLetter = advanceJobs.latestDeadLetter;
  const latestJobStatus = String((latestJob && latestJob.status) || '').trim().toLowerCase();
  const latestJobError = String(
    (latestJob && latestJob.lastError) ||
      (latestDeadLetter && latestDeadLetter.lastError) ||
      '',
  ).trim();
  if (
    latestJobError &&
    ((latestJob && TERMINAL_JOB_STATUSES.has(latestJobStatus)) || latestDeadLetter)
  ) {
    return updateRunLifecycleState(latestRun, {
      status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
      statusText: latestJobError,
      error: latestJobError,
      currentPhase: VIRTUAL_FORMULA_RUN_PHASES.FAILED,
      waitingOn: [],
      failedAt: nowDate(),
      reason: 'advance-job-failed',
    });
  }

  return latestRun;
}

async function reconcileVirtualFormulaRunState(run) {
  const latestRun = await VirtualFormulaRuns.findByIdAsync(String(run && run._id ? run._id : '').trim());
  if (!latestRun) return null;
  const terminalRepair = await repairRunCompletedFromTerminalSteps(latestRun, {
    reason: 'reconcile-terminal-steps',
  });
  if (!terminalRepair) return null;
  if (isTerminalRunStatus(terminalRepair.status)) return terminalRepair;
  const status = String(terminalRepair.status || '').trim().toLowerCase();
  if (status === VIRTUAL_FORMULA_RUN_STATUSES.WAITING) {
    return reconcileAttachmentWaitingRun(terminalRepair);
  }
  if (status === VIRTUAL_FORMULA_RUN_STATUSES.RUNNING) {
    return reconcileAdvanceRun(terminalRepair);
  }
  return hydrateVirtualFormulaRunForRead(terminalRepair);
}

export async function resumeVirtualFormulaRunById(runId, payload = {}) {
  const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
  if (!run) {
    throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
  }
  return resumeRunFromExternalSuccess(run, payload);
}

export async function failVirtualFormulaRunById(runId, payload = {}) {
  const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
  if (!run) {
    throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
  }
  return failRunFromExternalError(run, payload);
}

async function findRunByExternalMeta(queueMeta) {
  const meta = normalizeExternalVirtualFormulaQueueMeta(queueMeta);
  const virtualFormula = asPlainObject(meta.virtualFormula);
  const runId = String(virtualFormula.runId || meta.runId || '').trim();
  if (runId) {
    const run = await VirtualFormulaRuns.findByIdAsync(runId);
    if (!run) return null;
    const status = String(run.status || '').trim().toLowerCase();
    return [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING].includes(status) ? run : null;
  }

  const externalKey = String(meta.externalKey || '').trim();
  if (externalKey) {
    return VirtualFormulaRuns.findOneAsync(
      {
        externalKey,
        status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
      },
      { sort: { updatedAt: -1 } },
    );
  }

  const externalQueueIdentity = String(meta.queueIdentity || '').trim();
  if (externalQueueIdentity) {
    return VirtualFormulaRuns.findOneAsync(
      {
        externalQueueIdentity,
        status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
      },
      { sort: { updatedAt: -1 } },
    );
  }

  const externalDedupeKey = String(meta.dedupeKey || '').trim();
  if (externalDedupeKey) {
    return VirtualFormulaRuns.findOneAsync(
      {
        externalDedupeKey,
        status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
      },
      { sort: { updatedAt: -1 } },
    );
  }

  const explicitDefinitionId = String(meta.definitionId || '').trim();
  const explicitSheetDocumentId = String(meta.sheetDocumentId || '').trim();
  const explicitActiveSheetId = String(meta.activeSheetId || '').trim();
  const explicitRootCellId = String(meta.rootCellId || meta.sourceCellId || '')
    .trim()
    .toUpperCase();
  if (explicitDefinitionId && explicitSheetDocumentId && explicitActiveSheetId && explicitRootCellId) {
    return VirtualFormulaRuns.findOneAsync(
      {
        definitionId: explicitDefinitionId,
        sheetDocumentId: explicitSheetDocumentId,
        activeSheetId: explicitActiveSheetId,
        rootCellId: explicitRootCellId,
        status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
      },
      { sort: { updatedAt: -1 } },
    );
  }

  const virtualFormulaDefinitionId = String(
    virtualFormula.definitionId || '',
  ).trim();
  const virtualFormulaSheetDocumentId = String(
    virtualFormula.sheetDocumentId || meta.sheetDocumentId || '',
  ).trim();
  const virtualFormulaActiveSheetId = String(
    virtualFormula.activeSheetId || meta.activeSheetId || '',
  ).trim();
  const virtualFormulaRootCellId = String(
    virtualFormula.rootCellId || '',
  )
    .trim()
    .toUpperCase();
  if (
    virtualFormulaDefinitionId &&
    virtualFormulaSheetDocumentId &&
    virtualFormulaActiveSheetId &&
    virtualFormulaRootCellId
  ) {
    return VirtualFormulaRuns.findOneAsync(
      {
        definitionId: virtualFormulaDefinitionId,
        sheetDocumentId: virtualFormulaSheetDocumentId,
        activeSheetId: virtualFormulaActiveSheetId,
        rootCellId: virtualFormulaRootCellId,
        status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
      },
      { sort: { updatedAt: -1 } },
    );
  }

  const sheetDocumentId = String(meta.sheetDocumentId || '').trim();
  const activeSheetId = String(meta.activeSheetId || '').trim();
  const rootCellId = String(meta.sourceCellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !rootCellId || !virtualFormula.definitionName) {
    return null;
  }

  const definitionId = buildRuntimeDefinitionId(virtualFormula.definitionName);
  return VirtualFormulaRuns.findOneAsync(
    {
      definitionId,
      sheetDocumentId,
      activeSheetId,
      rootCellId,
      status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
    },
    { sort: { updatedAt: -1 } },
  );
}

export async function resumeQueuedExternalRun(queueMeta, payload) {
  const meta = asPlainObject(queueMeta);
  const virtualFormula = asPlainObject(meta.virtualFormula);
  const run = await findRunByExternalMeta(meta);
  if (!run) return null;
  return resumeRunFromExternalSuccess(run, {
    statusText: String(virtualFormula.statusText || 'External result received').trim(),
    output: asPlainObject(payload),
  });
}

export async function failQueuedExternalRun(queueMeta, payload) {
  const meta = asPlainObject(queueMeta);
  const virtualFormula = asPlainObject(meta.virtualFormula);
  const failure = asPlainObject(payload);
  const run = await findRunByExternalMeta(meta);
  if (!run) return null;
  return failRunFromExternalError(run, {
    statusText: String(virtualFormula.statusText || 'External request failed').trim(),
    error: String(failure.message || failure.error || '').trim(),
    output: failure,
  });
}

registerAsyncContinuationHandler(ASYNC_CONTINUATION_KIND.VIRTUAL_FORMULA_EXTERNAL, {
  onSuccess: resumeQueuedExternalRun,
  onFailure: failQueuedExternalRun,
});

async function planRunForRecord(run, definitionRecord) {
  const existingSteps = await listRunStepsInternal(run._id);
  if (existingSteps.length) return existingSteps;

  const graph = asPlainObject(definitionRecord.definition && definitionRecord.definition.executionGraph);
  const nodes = Array.isArray(graph.nodes) && graph.nodes.length
    ? graph.nodes
    : [{ id: 'finalize', kind: 'finalize', label: 'Finalize run' }];
  for (let index = 0; index < nodes.length; index += 1) {
    const step = normalizeRunStepRecord(nodes[index], index);
    const stepRecord = await VirtualFormulaRunSteps.createAsync({
      runId: run._id,
      definitionId: run.definitionId,
      stepId: step.stepId,
      sequence: step.sequence,
      kind: step.kind,
      label: step.label,
      dependsOn: step.dependsOn,
      nodeRef: step.nodeRef,
      config: step.config,
      status: VIRTUAL_FORMULA_RUN_STATUSES.PENDING,
      attempts: 0,
      leaseOwner: '',
      leaseUntil: null,
      output: {},
      error: '',
      completedAt: null,
    });
    await upsertVirtualFormulaRunOperation(run, stepRecord);
  }
  return listRunStepsInternal(run._id);
}

function buildRuntimeWatcherPayload(source, definitionId, runId) {
  const snapshot = asPlainObject(source.dependencySnapshot);
  const cells = Array.isArray(snapshot.cells) ? snapshot.cells : [];
  const attachments = Array.isArray(snapshot.attachments) ? snapshot.attachments : [];
  const namedRefs = Array.isArray(snapshot.namedRefs) ? snapshot.namedRefs : [];
  const rootCellKey = `${String(source.activeSheetId || '')}:${String(source.rootCellId || '').trim().toUpperCase()}`;

  const inputRefs = cells
    .map((item) => {
      const sheetId = String(item && item.sheetId || '').trim();
      const cellId = String(item && item.cellId || '').trim().toUpperCase();
      if (!sheetId || !cellId) return '';
      const key = `${sheetId}:${cellId}`;
      if (key === rootCellKey) return '';
      return key;
    })
    .filter(Boolean);

  const resourceRefs = attachments
    .map((item) => {
      const sheetId = String(item && item.sheetId || '').trim();
      const cellId = String(item && item.cellId || '').trim().toUpperCase();
      if (!sheetId || !cellId) return '';
      return `attachment:${sheetId}:${cellId}`;
    })
    .concat(
      namedRefs
        .map((name) => String(name || '').trim())
        .filter(Boolean)
        .map((name) => `named:${name}`),
    )
    .filter(Boolean);

  return {
    definitionId,
    installationId: String(source.installationId || '').trim(),
    sheetDocumentId: String(source.sheetDocumentId || '').trim(),
    activeSheetId: String(source.activeSheetId || '').trim(),
    rootCellId: String(source.rootCellId || '').trim().toUpperCase(),
    channelLabels: normalizeStringArray(snapshot.channelLabels),
    resourceRefs: normalizeStringArray(resourceRefs),
    inputRefs: normalizeStringArray(inputRefs),
    active: true,
    lastTriggeredAt: null,
    lastRunId: String(runId || '').trim(),
  };
}

async function upsertWatcherInternal(input) {
  const payload = {
    definitionId: String(input.definitionId || '').trim(),
    installationId: String(input.installationId || '').trim(),
    sheetDocumentId: String(input.sheetDocumentId || '').trim(),
    activeSheetId: String(input.activeSheetId || '').trim(),
    rootCellId: String(input.rootCellId || '').trim().toUpperCase(),
    channelLabels: normalizeStringArray(input.channelLabels),
    resourceRefs: normalizeStringArray(input.resourceRefs),
    inputRefs: normalizeStringArray(input.inputRefs),
    active: input.active !== false,
    lastTriggeredAt: input.lastTriggeredAt || null,
    lastRunId: String(input.lastRunId || '').trim(),
  };

  const existing = await VirtualFormulaWatchers.findOneAsync({
    sheetDocumentId: payload.sheetDocumentId,
    activeSheetId: payload.activeSheetId,
    rootCellId: payload.rootCellId,
  });
  if (existing && existing._id) {
    await VirtualFormulaWatchers.updateAsync(existing._id, { $set: payload });
    return VirtualFormulaWatchers.findByIdAsync(existing._id);
  }
  return VirtualFormulaWatchers.createAsync(payload);
}

async function supersedeActiveRunsForRoot(selector, nextRunId) {
  const activeRuns = await VirtualFormulaRuns.find(
    {
      ...selector,
      status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
    },
    { sort: { updatedAt: -1 } },
  ).fetchAsync();

  for (let index = 0; index < activeRuns.length; index += 1) {
    const run = activeRuns[index];
    if (!run || !run._id || String(run._id) === String(nextRunId || '')) continue;
    await updateRunLifecycleState(run, {
      status: VIRTUAL_FORMULA_RUN_STATUSES.SUPERSEDED,
      currentPhase: VIRTUAL_FORMULA_RUN_PHASES.SUPERSEDED,
      waitingOn: [],
      supersededByRunId: String(nextRunId || '').trim(),
    });
    await appendRunCheckpointInternal(run._id, {
      cursor: '',
      phase: VIRTUAL_FORMULA_RUN_PHASES.SUPERSEDED,
      stepId: '',
      statusText: 'Superseded by newer run',
      payload: {
        supersededByRunId: String(nextRunId || '').trim(),
      },
    });
  }
}

async function cloneRunForWatcherTrigger(watcher, sourceRun, triggerKind) {
  const definitionRecord = await VirtualFormulaDefinitions.findOneAsync({
    'definition.id': String(sourceRun.definitionId || '').trim(),
  });
  if (!definitionRecord) {
    throw new AppError(
      'virtual-formula-not-found',
      'Virtual formula definition not found for watcher trigger',
    );
  }

  const nextRun = await createRunRecord({
    definitionId: String(sourceRun.definitionId || '').trim(),
    definitionVersion: Number(sourceRun.definitionVersion) || 1,
    packageRevisionId: String(sourceRun.packageRevisionId || '').trim(),
    formulaVersion: String(sourceRun.formulaVersion || sourceRun.definitionVersion || '').trim(),
    snapshotFormatVersion: Number(sourceRun.snapshotFormatVersion) || 1,
    executionGraphVersion: Number(sourceRun.executionGraphVersion) || 1,
    installationId: String(sourceRun.installationId || '').trim(),
    sheetDocumentId: String(watcher.sheetDocumentId || sourceRun.sheetDocumentId || '').trim(),
    activeSheetId: String(watcher.activeSheetId || sourceRun.activeSheetId || '').trim(),
    rootCellId: String(watcher.rootCellId || sourceRun.rootCellId || '').trim().toUpperCase(),
    invocationFormula: String(sourceRun.invocationFormula || '').trim(),
    invocationHash: String(sourceRun.invocationHash || '').trim(),
    invocationArgs: Array.isArray(sourceRun.invocationArgs) ? sourceRun.invocationArgs : [],
    externalKey: String(sourceRun.externalKey || '').trim(),
    externalQueueIdentity: String(sourceRun.externalQueueIdentity || '').trim(),
    externalDedupeKey: String(sourceRun.externalDedupeKey || '').trim(),
    triggerKind:
      String(triggerKind || VIRTUAL_FORMULA_TRIGGER_KINDS.WATCHER).trim().toLowerCase(),
    status: VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
    statusText: 'Queued from watcher trigger',
    currentStepId: '',
    currentPhase: VIRTUAL_FORMULA_RUN_PHASES.QUEUED,
    waitingOn: [],
    checkpointCursor: '',
    snapshot: normalizeRunSnapshot(sourceRun.snapshot),
    resultPatch: {},
    error: '',
    leaseOwner: '',
    leaseUntil: null,
    supersededByRunId: '',
    completedAt: null,
    failedAt: null,
  });

  await appendRunCheckpointInternal(nextRun._id, {
    cursor: VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS,
    phase: VIRTUAL_FORMULA_RUN_PHASES.QUEUED,
    stepId: '',
    statusText: 'Queued from watcher trigger',
    payload: {
      sourceRunId: String(sourceRun._id || '').trim(),
      watcherId: String(watcher._id || '').trim(),
    },
  });
  await startRunExecutionViaJobs(nextRun, {
    reason: 'watcher-trigger',
    stopAtStepIds: [VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL],
  });
  return VirtualFormulaRuns.findByIdAsync(nextRun._id);
}

function findNextReadyPendingStep(steps) {
  const source = Array.isArray(steps) ? steps : [];
  const completedStepIds = new Set(
    source
      .filter(
        (step) =>
          String(step.status || '').trim().toLowerCase() ===
          VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
      )
      .map((step) => String(step.stepId || '').trim()),
  );
  return (
    source.find((step) => {
      const status = String(step.status || '').trim().toLowerCase();
      if (status !== VIRTUAL_FORMULA_RUN_STATUSES.PENDING) return false;
      return isStepReady(step, completedStepIds);
    }) || null
  );
}

const SAFE_REPAIR_STEP_KINDS = new Set([
  VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS,
  VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
  VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
  VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
  'finalize',
]);

function isSafeRepairStep(step) {
  const kind = String(step && step.kind ? step.kind : '').trim().toLowerCase();
  return SAFE_REPAIR_STEP_KINDS.has(kind);
}

async function repairRunGraphWithSafeActions(run, options = {}) {
  const opts = asPlainObject(options);
  const maxIterations = Math.max(1, Math.min(10, Number(opts.maxIterations) || 5));
  let latestRun = await VirtualFormulaRuns.findByIdAsync(
    String(run && run._id ? run._id : '').trim(),
  );
  for (let index = 0; index < maxIterations; index += 1) {
    if (!latestRun || isTerminalRunStatus(latestRun.status)) return latestRun;
    const steps = await listRunStepsInternal(latestRun._id);
    const nextStep = findNextReadyPendingStep(steps);
    if (!nextStep) return latestRun;
    if (!isSafeRepairStep(nextStep)) {
      return latestRun;
    }
    const result = await processRunStepRecordInternal(latestRun, nextStep);
    latestRun = result && result.run ? result.run : await VirtualFormulaRuns.findByIdAsync(latestRun._id);
    const status = String(latestRun && latestRun.status ? latestRun.status : '').trim().toLowerCase();
    if (
      status === VIRTUAL_FORMULA_RUN_STATUSES.WAITING ||
      status === VIRTUAL_FORMULA_RUN_STATUSES.FAILED ||
      status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED
    ) {
      return latestRun;
    }
  }
  return latestRun;
}

async function advanceRunByProcessingReadySteps(run, options = {}) {
  const opts = asPlainObject(options);
  const stopAtStepIds = new Set(normalizeStringArray(opts.stopAtStepIds));
  const maxIterations = Math.max(1, Number(opts.maxIterations) || 20);
  let latestRun = run;

  for (let index = 0; index < maxIterations; index += 1) {
    latestRun = await VirtualFormulaRuns.findByIdAsync(String(latestRun._id || '').trim());
    if (!latestRun) return null;
    const runStatus = String(latestRun.status || '').trim().toLowerCase();
    if (
      runStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED ||
      runStatus === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED
    ) {
      return latestRun;
    }

    const steps = await listRunStepsInternal(latestRun._id);
    const nextStep = findNextReadyPendingStep(steps);
    if (!nextStep) return latestRun;
    if (stopAtStepIds.has(String(nextStep.stepId || '').trim())) return latestRun;

    const result = await processRunStepRecordInternal(latestRun, nextStep);
    latestRun = result.run;
    const nextStatus = String(latestRun && latestRun.status ? latestRun.status : '').trim().toLowerCase();
    if (
      nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.WAITING ||
      nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED ||
      nextStatus === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED
    ) {
      return latestRun;
    }
  }

  return latestRun;
}

async function startRunExecutionInternal(run, options = {}) {
  const currentRun = await VirtualFormulaRuns.findByIdAsync(String(run && run._id ? run._id : '').trim());
  if (!currentRun) {
    throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
  }
  const definition = await VirtualFormulaDefinitions.findOneAsync({
    'definition.id': String(currentRun.definitionId || '').trim(),
  });
  if (!definition) {
    throw new AppError(
      'virtual-formula-not-found',
      'Virtual formula definition not found for run start',
    );
  }
  await planRunForRecord(currentRun, definition);
  const latestRun = await VirtualFormulaRuns.findByIdAsync(currentRun._id);
  return advanceRunByProcessingReadySteps(latestRun, options);
}

async function startRunExecutionViaJobs(run, options = {}) {
  const currentRun = await VirtualFormulaRuns.findByIdAsync(
    String(run && run._id ? run._id : '').trim(),
  );
  if (!currentRun) {
    throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
  }
  await enqueueVirtualFormulaAdvance(currentRun, {
    reason: String(asPlainObject(options).reason || 'start-run').trim(),
    stopAtStepIds: normalizeStringArray(asPlainObject(options).stopAtStepIds),
  });
  return VirtualFormulaRuns.findByIdAsync(currentRun._id);
}

registerJobHandler(VIRTUAL_FORMULA_ADVANCE_JOB_TYPE, {
  description: 'Advance virtual formula orchestration state for a single run',
  concurrency: () => 4,
  retryPolicy: {
    maxAttempts: () => 20,
    retryDelayMs: () => 1_000,
  },
  timeoutMs: () => 120_000,
  leaseTimeoutMs: () => 120_000,
  heartbeatIntervalMs: () => 15_000,
  payloadSchema: {
    runId: String,
    reason: Match.Maybe(String),
    stopAtStepIds: Match.Maybe([String]),
  },
  payloadSchemaDescription: 'Object with runId and optional stopAtStepIds',
  idempotencyStrategy: 'reuse active advance jobs for the run; completed jobs do not dedupe progress',
  run: async (job) => {
    const payload = asPlainObject(job && job.payload);
    const runId = String(payload.runId || '').trim();
    if (!runId) {
      throw new Error('virtual_formulas.advance_run requires runId');
    }
    const currentRun = await VirtualFormulaRuns.findByIdAsync(runId);
    if (!currentRun) {
      return { missing: true, runId };
    }
    if (isTerminalRunStatus(currentRun.status)) {
      return {
        skipped: true,
        terminal: true,
        runId,
        status: String(currentRun.status || '').trim(),
      };
    }
    const leaseOwner = `job:${String(job && job._id ? job._id : '').trim() || runId}`;
    const leasedRun = await claimVirtualFormulaRunLease(
      runId,
      leaseOwner,
      VIRTUAL_FORMULA_RUN_LEASE_MS,
    );
    if (!leasedRun) {
      return deferJobExecution(1_000, 'Virtual formula run is leased');
    }
    try {
      const latestRun = await startRunExecutionInternal(leasedRun, {
        stopAtStepIds: normalizeStringArray(payload.stopAtStepIds),
      });
      return {
        runId,
        status: String(latestRun && latestRun.status ? latestRun.status : '').trim(),
        currentStepId: String(
          latestRun && latestRun.currentStepId ? latestRun.currentStepId : '',
        ).trim(),
        reason: String(payload.reason || '').trim(),
      };
    } finally {
      await releaseVirtualFormulaRunLease(runId, leaseOwner);
    }
  },
});

export function registerVirtualFormulaRuntimeHooks(hooks = {}) {
  const nextHooks = asPlainObject(hooks);
  refreshRuntimeInvocationHook =
    typeof nextHooks.refreshRuntimeInvocation === 'function'
      ? nextHooks.refreshRuntimeInvocation
      : refreshRuntimeInvocationHook;
  evaluateRuntimeCellHook =
    typeof nextHooks.evaluateRuntimeCell === 'function'
      ? nextHooks.evaluateRuntimeCell
      : evaluateRuntimeCellHook;
  reconcileRuntimeAttachmentsHook =
    typeof nextHooks.reconcileRuntimeAttachments === 'function'
      ? nextHooks.reconcileRuntimeAttachments
      : reconcileRuntimeAttachmentsHook;
}

async function buildRefreshedRunForWatcherTrigger(watcher, sourceRun, triggerKind) {
  if (typeof refreshRuntimeInvocationHook !== 'function') return null;
  const refreshed = await refreshRuntimeInvocationHook({
    definitionId: String(watcher.definitionId || sourceRun.definitionId || '').trim(),
    installationId: String(watcher.installationId || sourceRun.installationId || '').trim(),
    sheetDocumentId: String(watcher.sheetDocumentId || sourceRun.sheetDocumentId || '').trim(),
    activeSheetId: String(watcher.activeSheetId || sourceRun.activeSheetId || '').trim(),
    rootCellId: String(watcher.rootCellId || sourceRun.rootCellId || '').trim().toUpperCase(),
    sourceRunId: String(sourceRun._id || '').trim(),
    watcherId: String(watcher._id || '').trim(),
  });
  const context = asPlainObject(refreshed);
  if (!isRuntimeInvocationPending(context)) return null;
  return ensureRuntimeVirtualFormulaRun({
    ...context,
    installationId:
      String(context.installationId || watcher.installationId || sourceRun.installationId || '').trim(),
    triggerKind,
    forceNewRun: true,
  });
}

async function triggerWatcherInternal(watcher, options) {
  const opts = asPlainObject(options);
  const sourceRun =
    (watcher.lastRunId
      ? await VirtualFormulaRuns.findByIdAsync(String(watcher.lastRunId || '').trim())
      : null) ||
    (await VirtualFormulaRuns.findOneAsync(
      {
        definitionId: String(watcher.definitionId || '').trim(),
        sheetDocumentId: String(watcher.sheetDocumentId || '').trim(),
        activeSheetId: String(watcher.activeSheetId || '').trim(),
        rootCellId: String(watcher.rootCellId || '').trim().toUpperCase(),
      },
      { sort: { updatedAt: -1 } },
    ));

  if (!sourceRun) {
    throw new AppError(
      'virtual-formula-run-not-found',
      'Cannot trigger watcher without a source run',
    );
  }

  const normalizedTriggerKind = String(opts.triggerKind || 'watcher')
    .trim()
    .toLowerCase();
  const nextRun =
    (await buildRefreshedRunForWatcherTrigger(
      watcher,
      sourceRun,
      normalizedTriggerKind,
    )) ||
    (await cloneRunForWatcherTrigger(
      watcher,
      sourceRun,
      normalizedTriggerKind,
    ));

  await supersedeActiveRunsForRoot(
    {
      definitionId: String(watcher.definitionId || '').trim(),
      sheetDocumentId: String(watcher.sheetDocumentId || '').trim(),
      activeSheetId: String(watcher.activeSheetId || '').trim(),
      rootCellId: String(watcher.rootCellId || '').trim().toUpperCase(),
    },
    nextRun._id,
  );

  await VirtualFormulaWatchers.updateAsync(watcher._id, {
    $set: {
      lastTriggeredAt: new Date(),
      lastRunId: String(nextRun._id || '').trim(),
    },
  });

  return {
    watcher: await VirtualFormulaWatchers.findByIdAsync(watcher._id),
    run: nextRun,
  };
}

export async function dispatchWatcherSignals(input) {
  const source = asPlainObject(input);
  const normalizedSheetDocumentId = String(source.sheetDocumentId || '').trim();
  const triggerKind = String(source.triggerKind || 'watcher-dispatch')
    .trim()
    .toLowerCase();
  const signals = Array.isArray(source.signals) ? source.signals : [];
  const selector = normalizedSheetDocumentId
    ? { sheetDocumentId: normalizedSheetDocumentId, active: true }
    : { active: true };
  const watchers = await VirtualFormulaWatchers.find(
    selector,
    { sort: { updatedAt: -1 } },
  ).fetchAsync();

  const matched = [];
  const triggered = [];
  const seenRoots = {};

  for (let index = 0; index < watchers.length; index += 1) {
    const watcher = watchers[index];
    if (!watcherMatchesSignals(watcher, signals)) continue;
    matched.push(String(watcher._id || ''));

    const dedupeKey = [
      String(watcher.sheetDocumentId || '').trim(),
      String(watcher.activeSheetId || '').trim(),
      String(watcher.rootCellId || '').trim().toUpperCase(),
    ].join(':');
    if (seenRoots[dedupeKey]) continue;
    seenRoots[dedupeKey] = true;

    const result = await triggerWatcherInternal(watcher, {
      triggerKind,
    });
    triggered.push({
      watcherId: String(watcher._id || ''),
      runId: String(result.run && result.run._id ? result.run._id : ''),
      rootCellId: String(watcher.rootCellId || '').trim().toUpperCase(),
    });
  }

  return {
    ok: true,
    matchedCount: matched.length,
    triggeredCount: triggered.length,
    matched,
    triggered,
  };
}

function normalizeWatcherSignal(value) {
  const item = asPlainObject(value);
  const kind = String(item.kind || '').trim().toLowerCase();
  if (kind === 'channel') {
    return {
      kind: 'channel',
      label: String(item.label || '').trim(),
    };
  }
  if (kind === 'resource') {
    return {
      kind: 'resource',
      ref: String(item.ref || '').trim(),
    };
  }
  if (kind === 'input') {
    return {
      kind: 'input',
      ref: String(item.ref || '').trim(),
    };
  }
  if (kind === WORKBOOK_OBJECT_KINDS.CELL) {
    const sheetId = String(item.sheetId || '').trim();
    const cellId = String(item.cellId || '').trim().toUpperCase();
    return {
      kind: 'input',
      ref: sheetId && cellId ? `${sheetId}:${cellId}` : '',
    };
  }
  return {
    kind: '',
    label: '',
    ref: '',
  };
}

function watcherMatchesSignals(watcher, signals) {
  const normalizedSignals = (Array.isArray(signals) ? signals : [])
    .map(normalizeWatcherSignal)
    .filter((item) => item.kind);
  if (!normalizedSignals.length) return false;

  const watcherChannels = normalizeStringArray(watcher.channelLabels);
  const watcherInputs = normalizeStringArray(watcher.inputRefs);
  const watcherResources = normalizeStringArray(watcher.resourceRefs);

  return normalizedSignals.some((signal) => {
    if (signal.kind === 'channel') {
      return watcherChannels.indexOf(String(signal.label || '').trim()) !== -1;
    }
    if (signal.kind === 'input') {
      return watcherInputs.indexOf(String(signal.ref || '').trim()) !== -1;
    }
    if (signal.kind === 'resource') {
      return watcherResources.indexOf(String(signal.ref || '').trim()) !== -1;
    }
    return false;
  });
}

export async function ensureRuntimeVirtualFormulaRun(invocation) {
  const source = asPlainObject(invocation);
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const activeSheetId = String(source.activeSheetId || '').trim();
  const rootCellId = String(source.rootCellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !rootCellId) return null;

  const explicitDefinitionId = String(source.definitionId || '').trim();
  if (explicitDefinitionId) {
    const definitionRecord = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': explicitDefinitionId,
    });
    if (!definitionRecord) {
      throw new AppError(
        'virtual-formula-not-found',
        'Installed virtual formula definition not found for invocation',
      );
    }

    const invocationFormula = String(source.invocationFormula || '').trim();
    const waitingOn = normalizeStringArray(
      source.waitingOn && source.waitingOn.length ? source.waitingOn : ['virtual-formula.run'],
    );
    const statusText = String(
      source.statusText || runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FORMULA_RESULT),
    ).trim();
    const invocationArgs = Array.isArray(source.args) ? source.args : [];
    const invocationHash = sha1(
      JSON.stringify({
        formula: invocationFormula,
        args: invocationArgs,
        definitionId: explicitDefinitionId,
      }),
    );
    const externalSelectors = buildRuntimeExternalSelectorFields(
      {
        ...source,
        formulaKind: 'virtual-formula',
      },
      explicitDefinitionId,
      invocationHash,
    );

    const existing =
      source.forceNewRun === true
        ? null
        : await VirtualFormulaRuns.findOneAsync(
            {
              definitionId: explicitDefinitionId,
              installationId: String(source.installationId || '').trim(),
              sheetDocumentId,
              activeSheetId,
              rootCellId,
              status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
              invocationHash,
            },
            { sort: { updatedAt: -1 } },
          );

    let run = existing;
    const revisionBinding = buildDefinitionRevisionBinding(definitionRecord);
    if (!run) {
      run = await createRunRecord({
        definitionId: explicitDefinitionId,
        definitionVersion: Number(definitionRecord.definition && definitionRecord.definition.version) || 1,
        packageRevisionId: revisionBinding.packageRevisionId,
        formulaVersion: revisionBinding.formulaVersion,
        snapshotFormatVersion: revisionBinding.snapshotFormatVersion,
        executionGraphVersion:
          Number(
            definitionRecord.definition &&
              definitionRecord.definition.executionGraph &&
              definitionRecord.definition.executionGraph.version,
          ) || 1,
        installationId: String(source.installationId || '').trim(),
        sheetDocumentId,
        activeSheetId,
        rootCellId,
        invocationFormula,
        invocationHash,
        invocationArgs,
        externalKey: externalSelectors.externalKey,
        externalQueueIdentity: externalSelectors.externalQueueIdentity,
        externalDedupeKey: externalSelectors.externalDedupeKey,
        triggerKind:
          String(source.triggerKind || VIRTUAL_FORMULA_TRIGGER_KINDS.INSTALLED_FORMULA)
            .trim()
            .toLowerCase(),
        status: VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
        statusText: '',
        currentStepId: '',
        currentPhase: VIRTUAL_FORMULA_RUN_PHASES.QUEUED,
        waitingOn: [],
        checkpointCursor: '',
        snapshot: normalizeRunSnapshot(source.snapshot),
        resultPatch: {},
        error: '',
        leaseOwner: '',
        leaseUntil: null,
        supersededByRunId: '',
        completedAt: null,
        failedAt: null,
      });
    }
    const shouldPreserveWaitingStatusText = !!(
      existing &&
      String(run.status || '').trim().toLowerCase() ===
        VIRTUAL_FORMULA_RUN_STATUSES.WAITING &&
      String(run.statusText || '').trim()
    );
    const nextStatusText = shouldPreserveWaitingStatusText
      ? String(run.statusText || '').trim()
      : statusText;

    await VirtualFormulaRuns.updateAsync(run._id, {
      $set: {
        definitionVersion: Number(definitionRecord.definition && definitionRecord.definition.version) || 1,
        executionGraphVersion:
          Number(
            definitionRecord.definition &&
              definitionRecord.definition.executionGraph &&
              definitionRecord.definition.executionGraph.version,
          ) || 1,
        installationId: String(source.installationId || '').trim(),
        invocationFormula,
        invocationHash,
        invocationArgs,
        externalKey: externalSelectors.externalKey,
        externalQueueIdentity: externalSelectors.externalQueueIdentity,
        externalDedupeKey: externalSelectors.externalDedupeKey,
        snapshot: normalizeRunSnapshot(source.snapshot),
        statusText: nextStatusText,
        error: '',
      },
    });

    await appendRunCheckpointInternal(run._id, {
      cursor: '',
      phase: VIRTUAL_FORMULA_RUN_PHASES.QUEUED,
      stepId: '',
      statusText: nextStatusText,
      payload: {
        definitionId: explicitDefinitionId,
        installationId: String(source.installationId || '').trim(),
      },
    });

    await startRunExecutionViaJobs(run, {
      reason: 'ensure-runtime-installed',
      stopAtStepIds: [VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL],
    });

    if (source.dependencySnapshot && typeof source.dependencySnapshot === 'object') {
      await upsertWatcherInternal(
        buildRuntimeWatcherPayload(source, explicitDefinitionId, run._id),
      );
    }

    return getVirtualFormulaRunByIdHydrated(String(run._id || '').trim());
  }

  const definitionRecord = await ensureDefinitionRecordForPackage(
    buildRuntimeVirtualFormulaPackage(source),
  );
  const definitionId = String(definitionRecord.definition.id || '').trim();
  const invocationFormula = String(source.invocationFormula || '').trim();
  const waitingOn = normalizeStringArray(source.waitingOn && source.waitingOn.length
    ? source.waitingOn
    : ['ai.request_chat']);
  const statusText = String(
    source.statusText || runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE),
  ).trim();
  const invocationArgs = Array.isArray(source.args) ? source.args : [];
  const invocationHash = sha1(
    JSON.stringify({
      formula: invocationFormula,
      args: invocationArgs,
      definitionCellId:
        definitionRecord.definition &&
        definitionRecord.definition.defaults &&
        definitionRecord.definition.defaults.runtimeDefinitionCell
          ? definitionRecord.definition.defaults.runtimeDefinitionCell.cellId
          : '',
    }),
  );
  const externalSelectors = buildRuntimeExternalSelectorFields(
    source,
    definitionId,
    invocationHash,
  );

  const existing =
    source.forceNewRun === true
      ? null
      : await VirtualFormulaRuns.findOneAsync(
          {
            definitionId,
            sheetDocumentId,
            activeSheetId,
            rootCellId,
            status: { $in: [VIRTUAL_FORMULA_RUN_STATUSES.QUEUED, VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, VIRTUAL_FORMULA_RUN_STATUSES.WAITING] },
            invocationHash,
          },
          { sort: { updatedAt: -1 } },
        );

  let run = existing;
  let created = false;
  const revisionBinding = buildDefinitionRevisionBinding(definitionRecord);
  if (!run) {
    created = true;
    run = await createRunRecord({
      definitionId,
      definitionVersion: Number(definitionRecord.definition.version) || 1,
      packageRevisionId: revisionBinding.packageRevisionId,
      formulaVersion: revisionBinding.formulaVersion,
      snapshotFormatVersion: revisionBinding.snapshotFormatVersion,
      executionGraphVersion:
        Number(
          definitionRecord.definition &&
            definitionRecord.definition.executionGraph &&
            definitionRecord.definition.executionGraph.version,
        ) || 1,
      installationId: String(source.installationId || '').trim(),
      sheetDocumentId,
      activeSheetId,
      rootCellId,
      invocationFormula,
      invocationHash,
      invocationArgs,
      externalKey: externalSelectors.externalKey,
      externalQueueIdentity: externalSelectors.externalQueueIdentity,
      externalDedupeKey: externalSelectors.externalDedupeKey,
      triggerKind:
        String(source.triggerKind || VIRTUAL_FORMULA_TRIGGER_KINDS.RUNTIME_FORMULA)
          .trim()
          .toLowerCase(),
      status: VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
      statusText: '',
      currentStepId: '',
      currentPhase: VIRTUAL_FORMULA_RUN_PHASES.QUEUED,
      waitingOn: [],
      checkpointCursor: '',
      snapshot: normalizeRunSnapshot(source.snapshot),
      resultPatch: {},
      error: '',
      leaseOwner: '',
      leaseUntil: null,
      supersededByRunId: '',
      completedAt: null,
      failedAt: null,
    });
  }
  const shouldPreserveRuntimeWaitingState = !!(
    existing &&
    String(run.status || '').trim().toLowerCase() === VIRTUAL_FORMULA_RUN_STATUSES.WAITING
  );
  const nextRuntimeStatusText =
    shouldPreserveRuntimeWaitingState && String(run.statusText || '').trim()
      ? String(run.statusText || '').trim()
      : statusText;
  const nextRuntimeWaitingOn =
    shouldPreserveRuntimeWaitingState && Array.isArray(run.waitingOn) && run.waitingOn.length
      ? normalizeStringArray(run.waitingOn)
      : waitingOn;

  const plannedSteps = await planRunForRecord(run, definitionRecord);
  const evalStep =
    plannedSteps.find((entry) => String(entry.stepId || '') === VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE) ||
    null;
  const captureInputsStep =
    plannedSteps.find((entry) => String(entry.stepId || '') === VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS) ||
    null;
  const waitStep =
    plannedSteps.find((entry) => String(entry.stepId || '') === VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL) ||
    plannedSteps[0] ||
    null;

  await VirtualFormulaRuns.updateAsync(run._id, {
    $set: {
      definitionVersion: Number(definitionRecord.definition.version) || 1,
      executionGraphVersion:
        Number(
          definitionRecord.definition &&
            definitionRecord.definition.executionGraph &&
            definitionRecord.definition.executionGraph.version,
        ) || 1,
      invocationFormula,
      invocationHash,
      invocationArgs,
      externalKey: externalSelectors.externalKey,
      externalQueueIdentity: externalSelectors.externalQueueIdentity,
      externalDedupeKey: externalSelectors.externalDedupeKey,
      status: created ? VIRTUAL_FORMULA_RUN_STATUSES.QUEUED : run.status,
      statusText: nextRuntimeStatusText,
      currentStepId: created ? '' : waitStep ? waitStep.stepId : '',
      currentPhase: created
        ? VIRTUAL_FORMULA_RUN_PHASES.QUEUED
        : VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
      waitingOn: nextRuntimeWaitingOn,
      checkpointCursor: created ? '' : waitStep ? waitStep.stepId : '',
      snapshot: normalizeRunSnapshot(source.snapshot),
      error: '',
      leaseOwner: '',
      leaseUntil: null,
      completedAt: null,
      failedAt: null,
    },
  });

  let latestRun = await VirtualFormulaRuns.findByIdAsync(run._id);
  await startRunExecutionViaJobs(latestRun, {
    reason: created ? 'ensure-runtime-created' : 'ensure-runtime-refresh',
    stopAtStepIds: !evalStep && waitStep ? [waitStep.stepId] : [],
  });
  latestRun = await VirtualFormulaRuns.findByIdAsync(run._id);

  await upsertWatcherInternal(
    buildRuntimeWatcherPayload(source, definitionId, run._id),
  );

  return getVirtualFormulaRunByIdHydrated(latestRun._id);
}

export async function completeRuntimeVirtualFormulaRun(queueMeta, resultPayload) {
  const meta = asPlainObject(queueMeta);
  const virtualFormula = asPlainObject(meta.virtualFormula);
  return resumeQueuedExternalRun(meta, {
    waiting: false,
    ready: true,
    cacheKey: String(resultPayload && resultPayload.cacheKey ? resultPayload.cacheKey : ''),
    cacheKind: String(resultPayload && resultPayload.cacheKind ? resultPayload.cacheKind : ''),
    statusText: String(virtualFormula.statusText || 'AI result received').trim(),
  });
}

export async function failRuntimeVirtualFormulaRun(queueMeta, errorPayload) {
  return failQueuedExternalRun(queueMeta, {
    message: String(errorPayload && errorPayload.message ? errorPayload.message : '').trim(),
    failed: true,
  });
}

async function processRunStepRecordInternal(run, step) {
  try {
    if (String(step.kind || '').trim().toLowerCase() === 'commit') {
      const message = String(
        (step.config && step.config.message) || step.label || 'Progress updated',
      ).trim();
      const commit = await appendRunCommitInternal(run, message, {
        stepId: step.stepId,
      });
      const result = await markRunStepCompleted(run, step, {
        statusText: message,
        output: {
          committed: true,
          message,
        },
      });
      return {
        ...result,
        commit,
      };
    }

    if (step.kind === VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS) {
      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Captured inputs').trim(),
        output: {
          invocationFormula: String(run.invocationFormula || '').trim(),
          invocationArgs: Array.isArray(run.invocationArgs) ? run.invocationArgs : [],
          inputCount: Array.isArray(run.invocationArgs) ? run.invocationArgs.length : 0,
          snapshot: asPlainObject(run.snapshot),
        },
      });
    }

    if (step.kind === 'snapshot-channel') {
      const labels = pickStepConfigChannelLabels(step, run);
      const snapshotPayloadMap = buildSnapshotChannelPayloadLookup(run);
      const payloadMap = await getActiveChannelPayloadMap({ labels });
      const byLabel = {};
      labels.forEach((label) => {
        const normalized = String(label || '').trim().toLowerCase();
        byLabel[normalized] =
          snapshotPayloadMap[normalized] || payloadMap[normalized] || null;
      });
      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Snapshotted channels').trim(),
        output: {
          labels,
          byLabel,
          snapshotAt: new Date().toISOString(),
        },
      });
    }

    if (step.kind === VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL) {
      if (typeof evaluateRuntimeCellHook !== 'function') {
        return markRunStepCompleted(run, step, {
          statusText: String(step.label || 'Evaluated cell').trim(),
          output: {
            skipped: true,
            reason: 'missing-runtime-cell-hook',
          },
        });
      }
      const definitionRecord = await getDefinitionRecordForRun(run);
      const installationRecord = await getInstallationRecordForRun(run);
      const interactionState = await readRunInteractionState(run);
      const evaluation = await evaluateRuntimeCellHook({
        runId: String(run._id || '').trim(),
        sheetDocumentId: String(run.sheetDocumentId || '').trim(),
        activeSheetId: String(run.activeSheetId || '').trim(),
        rootCellId: String(run.rootCellId || '').trim().toUpperCase(),
        resumeNoForceRefreshAI: run.resumeNoForceRefreshAI === true,
        externalResumeOutput: asPlainObject(run.externalResumeOutput),
        invocationFormula: String(run.invocationFormula || '').trim(),
        invocationArgs: Array.isArray(run.invocationArgs) ? run.invocationArgs : [],
        snapshot: asPlainObject(run.snapshot),
        definition: definitionRecord ? asPlainObject(definitionRecord.definition) : {},
        metadata: definitionRecord ? asPlainObject(definitionRecord.metadata) : {},
        installation: installationRecord ? asPlainObject(installationRecord) : {},
        interactionState:
          interactionState && typeof interactionState === 'object'
            ? compactLargeValue(interactionState)
            : null,
        step: {
          stepId: String(step.stepId || '').trim(),
          kind: String(step.kind || '').trim(),
          config: asPlainObject(step.config),
        },
      });
      const dependencySnapshot = asPlainObject(
        evaluation && evaluation.dependencySnapshot ? evaluation.dependencySnapshot : {},
      );
      const attachmentDependencies = Array.isArray(dependencySnapshot.attachments)
        ? dependencySnapshot.attachments
        : [];
      const firstAttachmentDependency =
        attachmentDependencies[0] && typeof attachmentDependencies[0] === 'object'
          ? attachmentDependencies[0]
          : null;
      const shouldWaitForAttachment = !!(
        evaluation &&
        !isRuntimeInvocationPending(evaluation) &&
        String(evaluation.statusText || '').trim().toUpperCase() ===
          RUNTIME_VALUE_MARKERS.SELECT_FILE &&
        firstAttachmentDependency &&
        firstAttachmentDependency.sheetId &&
        firstAttachmentDependency.cellId
      );
      const normalizedPendingInvocation = shouldWaitForAttachment
        ? {
            pending: true,
            kind: CONTENT_KINDS.ATTACHMENT,
            waitingOn: ['attachment.processing'],
            statusText: runtimeStatusText(RUNTIME_STATUS_CODES.ADD_FILE),
            upstreamSheetId: String(firstAttachmentDependency.sheetId || '').trim(),
            upstreamCellId: String(firstAttachmentDependency.cellId || '').trim().toUpperCase(),
          }
        : asPlainObject(
            evaluation && evaluation.pendingInvocation ? evaluation.pendingInvocation : {},
          );
      const nextStatusText =
        String(
          isRuntimeInvocationPending(evaluation) || shouldWaitForAttachment
            ? evaluation.statusText === RUNTIME_VALUE_MARKERS.SELECT_FILE
              ? runtimeStatusText(RUNTIME_STATUS_CODES.ADD_FILE)
              : evaluation.statusText || `Pending ${String(step.label || '').trim()}`
            : evaluation && evaluation.statusText
              ? evaluation.statusText
                : String(step.label || 'Evaluated cell').trim(),
        ).trim();
      return markRunStepCompleted(run, step, {
        statusText: nextStatusText,
        output: {
          computedValue:
            evaluation && Object.prototype.hasOwnProperty.call(evaluation, 'computedValue')
              ? evaluation.computedValue
              : null,
          displayValue:
            evaluation && Object.prototype.hasOwnProperty.call(evaluation, 'displayValue')
              ? evaluation.displayValue
              : null,
          dependencySnapshot,
          pending: !!(isRuntimeInvocationPending(evaluation) || shouldWaitForAttachment),
          pendingInvocation: normalizedPendingInvocation,
          appliedAIResultsByCell: asPlainObject(
            normalizedPendingInvocation.appliedAIResultsByCell,
          ),
          spillMatrix:
            evaluation && Array.isArray(evaluation.spillMatrix)
              ? evaluation.spillMatrix
              : [],
          runtimeOutputs: Array.isArray(evaluation && evaluation.runtimeOutputs)
            ? evaluation.runtimeOutputs
            : [],
          runtimeOutput: asPlainObject(
            evaluation && evaluation.runtimeOutput ? evaluation.runtimeOutput : {},
          ),
        },
      });
    }

    if (step.kind === VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL) {
      const steps = await listRunStepsInternal(run._id);
      const outputs = await buildCompletedStepOutputMap(steps);
      const dependsOn = normalizeStringArray(step.dependsOn);
      const upstreamOutputs = (dependsOn.length
        ? dependsOn
        : [VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE])
        .map((stepId) => asPlainObject(outputs[stepId]))
        .filter((output) => Object.keys(output).length);
      const appliedAIResultsByCell = upstreamOutputs.reduce((acc, output) => {
        const source = asPlainObject(output);
        const pendingInvocation = asPlainObject(source.pendingInvocation);
        return {
          ...acc,
          ...asPlainObject(source.appliedAIResultsByCell),
          ...asPlainObject(pendingInvocation.appliedAIResultsByCell),
        };
      }, asPlainObject(asPlainObject(run.externalResumeOutput).appliedAIResultsByCell));
      const unresolvedUpstreamOutputs = upstreamOutputs.filter((output) => {
        const source = asPlainObject(output);
        const pendingInvocation = asPlainObject(source.pendingInvocation);
        if (!Object.keys(pendingInvocation).length) return false;
        const pendingAttachmentInvocation = buildPendingAttachmentInvocationFromOutput(
          run,
          source,
        );
        if (
          String(pendingInvocation.kind || '').trim().toLowerCase() ===
            CONTENT_KINDS.ATTACHMENT &&
          !Object.keys(pendingAttachmentInvocation).length &&
          source.pending !== true
        ) {
          return false;
        }
        if (source.pending !== true && !Object.keys(pendingAttachmentInvocation).length) {
          return false;
        }
        const runtimeOutputKey = getRuntimeOutputKey(source.runtimeOutput);
        if (
          runtimeOutputKey &&
          Object.prototype.hasOwnProperty.call(appliedAIResultsByCell, runtimeOutputKey) &&
          String(appliedAIResultsByCell[runtimeOutputKey] || '').trim()
        ) {
          return false;
        }
        return true;
      });
      const upstreamOutput =
        unresolvedUpstreamOutputs.find((output) =>
          Object.keys(asPlainObject(output.pendingInvocation)).length,
        ) ||
        unresolvedUpstreamOutputs.find((output) =>
          Object.keys(buildPendingAttachmentInvocationFromOutput(run, output)).length,
        ) ||
        unresolvedUpstreamOutputs[unresolvedUpstreamOutputs.length - 1] ||
        {};
      const pendingInvocation = Object.keys(asPlainObject(upstreamOutput.pendingInvocation)).length
        ? asPlainObject(upstreamOutput.pendingInvocation)
        : buildPendingAttachmentInvocationFromOutput(run, upstreamOutput);
      let waitingOn = normalizeStringArray(
        pendingInvocation.waitingOn && pendingInvocation.waitingOn.length
          ? pendingInvocation.waitingOn
          : run.waitingOn,
      );
      if (
        String(pendingInvocation.kind || '').trim().toLowerCase() === CONTENT_KINDS.ATTACHMENT &&
        Object.keys(buildPendingAttachmentInvocationFromOutput(run, upstreamOutput)).length
      ) {
        waitingOn = ['attachment.processing'];
      }
      const statusText = String(
        upstreamOutput.displayValue ||
          pendingInvocation.statusText ||
          run.statusText ||
          step.label ||
          runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_ASYNC_RESULT),
      ).trim();

      if (Object.keys(pendingInvocation).length) {
        return markRunStepWaiting(run, step, {
          statusText,
          waitingOn,
          output: {
            waiting: true,
            waitingOn,
            pendingInvocation,
            appliedAIResultsByCell,
            previousOutputs: outputs,
          },
        });
      }

      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Async result ready').trim(),
        output: {
          waiting: false,
          appliedAIResultsByCell,
          previousOutputs: outputs,
        },
      });
    }

    if (step.kind === 'resolve-resource') {
      const definitionRecord = await getDefinitionRecordForRun(run);
      if (!definitionRecord) {
        throw new AppError(
          'virtual-formula-not-found',
          'Virtual formula definition not found for resource resolution',
        );
      }
      const installationRecord = await getInstallationRecordForRun(run);
      const resources = resolveResourceEntries(definitionRecord, installationRecord, step, run);
      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Resolved resources').trim(),
        output: {
          resources,
        },
      });
    }

    if (step.kind === 'fetch-url') {
      const fetched = await fetchStepUrl(step);
      if (!fetched.ok) {
        return markRunStepFailed(run, step, {
          statusText: `Fetch failed [${fetched.status}]`,
          error: `HTTP ${fetched.status} ${fetched.statusText}`.trim(),
          output: fetched,
        });
      }
      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Fetched URL').trim(),
        output: fetched,
      });
    }

    if (step.kind === VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT) {
      const steps = await listRunStepsInternal(run._id);
      const outputs = await buildCompletedStepOutputMap(steps);
      const config = asPlainObject(step.config);
      const dependsOn = normalizeStringArray(step.dependsOn);
      const awaitOutput = asPlainObject(
        outputs[VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL] ||
          outputs[dependsOn[dependsOn.length - 1]],
      );
      const previousOutputs = asPlainObject(awaitOutput.previousOutputs);
      const awaitAppliedAIResultsByCell = asPlainObject(awaitOutput.appliedAIResultsByCell);
      const evalOutputs = Object.keys(previousOutputs).length
        ? Object.entries(previousOutputs)
            .filter(([, output]) => {
              const source = asPlainObject(output);
              return (
                Object.keys(asPlainObject(source.runtimeOutput)).length ||
                Array.isArray(source.runtimeOutputs)
              );
            })
            .map(([, output]) => asPlainObject(output))
        : [
            asPlainObject(
              outputs[VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE] ||
                outputs[dependsOn[dependsOn.length - 1]],
            ),
          ].filter((output) => Object.keys(output).length);
      const derivedPatch = { cells: {} };
      for (let index = 0; index < evalOutputs.length; index += 1) {
        const evalOutput = evalOutputs[index];
        const evalAppliedAIResultsByCell = asPlainObject(evalOutput.appliedAIResultsByCell);
        const nextPatch = await buildResultPatchFromRuntimeOutput(
          asPlainObject(evalOutput.runtimeOutput),
          {
            ...evalOutput,
            appliedAIResultsByCell: {
              ...awaitAppliedAIResultsByCell,
              ...evalAppliedAIResultsByCell,
            },
          },
          run,
        );
        Object.assign(derivedPatch.cells, asPlainObject(nextPatch.cells));
      }
      if (!Object.keys(derivedPatch.cells).length) {
        delete derivedPatch.cells;
      }
      const resultPatch = Object.keys(asPlainObject(config.resultPatch)).length
        ? asPlainObject(config.resultPatch)
        : Object.keys(derivedPatch).length
          ? derivedPatch
          : await getVirtualFormulaRunProjectedResultPatch(run);
      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Materialized output').trim(),
        resultPatch,
        output: {
          materialized: true,
          outputKind: String(config.outputKind || '').trim().toLowerCase(),
          derivedResultPatch: derivedPatch,
          previousOutputs: outputs,
        },
      });
    }

    if (step.kind === 'finalize') {
      const resultPatch = asPlainObject(step.config.resultPatch);
      return markRunStepCompleted(run, step, {
        statusText: String(step.label || 'Completed').trim(),
        ...(Object.keys(resultPatch).length ? { resultPatch } : {}),
        output: { finalized: true },
      });
    }

    return markRunStepCompleted(run, step, {
      statusText: String(step.label || '').trim(),
      output: { autoCompleted: true },
    });
  } catch (error) {
    const message = String(
      (error && (error.reason || error.message)) || error || 'Step processing failed',
    ).trim();
    return markRunStepFailed(run, step, {
      statusText: message || `${String(step.label || step.kind || 'Step').trim()} failed`,
      error: message,
      output: { failed: true },
    });
  }
}

const packageMatch = Match.Where((value) => {
  assertPackageSemantics(normalizeVirtualFormulaPackage(value));
  return true;
});

registerMethods({
  'virtualFormulas.validatePackage'(pkg) {
    check(pkg, packageMatch);
    return normalizeVirtualFormulaPackage(pkg);
  },

  async 'virtualFormulas.exportDefinition'(definitionId, options) {
    check(definitionId, String);
    check(options, Match.Maybe(Object));
    const definition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': String(definitionId || '').trim(),
    });
    if (!definition) {
      throw new AppError(
        'virtual-formula-not-found',
        'Virtual formula definition not found',
      );
    }
    return buildExportedPackage(definition, options);
  },

  'virtualFormulas.previewImportPackage'(pkg) {
    check(pkg, packageMatch);
    const normalized = normalizeVirtualFormulaPackage(pkg);
    return {
      package: normalized,
      requirements: buildInstallRequirements(normalized.definition),
    };
  },

  async 'virtualFormulas.importDefinition'(input) {
    check(input, {
      package: packageMatch,
      publishState: Match.Maybe(String),
    });
    return upsertDefinitionRecord(input.package, input.publishState);
  },

  async 'virtualFormulas.getInstallationRequirements'(definitionId) {
    check(definitionId, String);
    const definition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': String(definitionId || '').trim(),
    });
    if (!definition) {
      throw new AppError(
        'virtual-formula-not-found',
        'Virtual formula definition not found',
      );
    }
    return buildInstallRequirements(definition);
  },

  async 'virtualFormulas.validateInstallation'(input) {
    check(input, {
      definitionId: String,
      bindingEntries: Match.Maybe([Object]),
      configurableCellOverrides: Match.Maybe([Object]),
      allowPendingBindings: Match.Maybe(Boolean),
    });
    const definition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': String(input.definitionId || '').trim(),
    });
    if (!definition) {
      throw new AppError(
        'virtual-formula-not-found',
        'Cannot validate installation for a missing virtual formula definition',
      );
    }
    return validateInstallationAgainstDefinition(definition, input, {
      allowPendingBindings: input.allowPendingBindings === true,
    });
  },

  async 'virtualFormulas.saveDefinition'(input) {
    check(input, {
      package: packageMatch,
      publishState: Match.Maybe(String),
    });
    return upsertDefinitionRecord(input.package, input.publishState);
  },

  async 'virtualFormulas.listDefinitions'() {
    return VirtualFormulaDefinitions.find(
      {},
      { sort: { updatedAt: -1 } },
    ).fetchAsync();
  },

  async 'virtualFormulas.getDefinition'(definitionId) {
    check(definitionId, String);
    const item = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': String(definitionId || '').trim(),
    });
    if (!item) {
      throw new AppError(
        'virtual-formula-not-found',
        'Virtual formula definition not found',
      );
    }
    return item;
  },

  async 'virtualFormulas.saveInstallation'(input) {
    check(input, {
      definitionId: String,
      ownerId: Match.Maybe(String),
      bindingEntries: Match.Maybe([Object]),
      configurableCellOverrides: Match.Maybe([Object]),
      active: Match.Maybe(Boolean),
      updatePolicy: Match.Maybe(String),
      allowPendingBindings: Match.Maybe(Boolean),
    });

    const definitionId = String(input.definitionId || '').trim();
    const definition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': definitionId,
    });
    if (!definition) {
      throw new AppError(
        'virtual-formula-not-found',
        'Cannot create installation for a missing virtual formula definition',
      );
    }
    return upsertInstallationRecord(definition, input);
  },

  async 'virtualFormulas.installPackage'(input) {
    check(input, {
      package: packageMatch,
      publishState: Match.Maybe(String),
      ownerId: Match.Maybe(String),
      bindingEntries: Match.Maybe([Object]),
      configurableCellOverrides: Match.Maybe([Object]),
      active: Match.Maybe(Boolean),
      updatePolicy: Match.Maybe(String),
      allowPendingBindings: Match.Maybe(Boolean),
    });

    const definition = await upsertDefinitionRecord(input.package, input.publishState);
    const installation = await upsertInstallationRecord(definition, {
      ownerId: String(input.ownerId || '').trim(),
      bindingEntries: Array.isArray(input.bindingEntries) ? input.bindingEntries : [],
      configurableCellOverrides: Array.isArray(input.configurableCellOverrides)
        ? input.configurableCellOverrides
        : [],
      active: input.active !== false,
      updatePolicy: String(input.updatePolicy || 'pinned').trim().toLowerCase() || 'pinned',
      allowPendingBindings: input.allowPendingBindings === true,
    });
    return {
      definition,
      installation,
      requirements: buildInstallRequirements(definition),
    };
  },

  async 'virtualFormulas.listInstallations'(ownerId) {
    check(ownerId, Match.Maybe(String));
    const selector = String(ownerId || '').trim() ? { ownerId: String(ownerId).trim() } : {};
    return VirtualFormulaInstallations.find(
      selector,
      { sort: { updatedAt: -1 } },
    ).fetchAsync();
  },

  async 'virtualFormulas.removeInstallation'(installationId) {
    check(installationId, String);
    return removeVirtualFormulaInstallation(installationId);
  },

  async 'virtualFormulas.uninstallInstallation'(installationId) {
    check(installationId, String);
    return removeVirtualFormulaInstallation(installationId);
  },

  async 'virtualFormulas.createRun'(input) {
    check(input, {
      definitionId: String,
      installationId: Match.Maybe(String),
      sheetDocumentId: String,
      activeSheetId: String,
      rootCellId: String,
      invocationFormula: Match.Maybe(String),
      snapshot: Match.Maybe(Object),
      triggerKind: Match.Maybe(String),
      externalKey: Match.Maybe(String),
      externalQueueIdentity: Match.Maybe(String),
      externalDedupeKey: Match.Maybe(String),
      autoStart: Match.Maybe(Boolean),
      startOptions: Match.Maybe(Object),
    });

    const definitionId = String(input.definitionId || '').trim();
    const definition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': definitionId,
    });
    if (!definition) {
      throw new AppError(
        'virtual-formula-not-found',
        'Cannot create run for a missing virtual formula definition',
      );
    }

    const revisionBinding = buildDefinitionRevisionBinding(definition);
    const run = await createRunRecord({
      definitionId,
      definitionVersion: Number(definition.definition && definition.definition.version) || 1,
      packageRevisionId: revisionBinding.packageRevisionId,
      formulaVersion: revisionBinding.formulaVersion,
      snapshotFormatVersion: revisionBinding.snapshotFormatVersion,
      executionGraphVersion:
        Number(
          definition.definition &&
            definition.definition.executionGraph &&
            definition.definition.executionGraph.version,
        ) || 1,
      installationId: String(input.installationId || '').trim(),
      sheetDocumentId: String(input.sheetDocumentId || '').trim(),
      activeSheetId: String(input.activeSheetId || '').trim(),
      rootCellId: String(input.rootCellId || '').trim().toUpperCase(),
      invocationFormula: String(input.invocationFormula || '').trim(),
      externalKey: String(input.externalKey || '').trim(),
      externalQueueIdentity: String(input.externalQueueIdentity || '').trim(),
      externalDedupeKey: String(input.externalDedupeKey || '').trim(),
      triggerKind:
        String(input.triggerKind || VIRTUAL_FORMULA_TRIGGER_KINDS.MANUAL)
          .trim()
          .toLowerCase() || VIRTUAL_FORMULA_TRIGGER_KINDS.MANUAL,
      status: VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
      statusText: '',
      currentStepId: '',
      currentPhase: VIRTUAL_FORMULA_RUN_PHASES.QUEUED,
      waitingOn: [],
      checkpointCursor: '',
      snapshot: normalizeRunSnapshot(input.snapshot),
      resultPatch: {},
      error: '',
      leaseOwner: '',
      leaseUntil: null,
      supersededByRunId: '',
      completedAt: null,
      failedAt: null,
    });
    publishVirtualFormulaRunEvent('virtual-formulas.run.created', run, {
      triggerKind: String(run.triggerKind || '').trim(),
    });
    if (input.autoStart === true) {
      return startRunExecutionViaJobs(run, input.startOptions);
    }
    return run;
  },

  async 'virtualFormulas.listRecentRuns'(limitInput) {
    check(limitInput, Match.Maybe(Number));
    const limit = Math.max(1, Math.min(20, Number(limitInput) || 3));
    return withMonitorCache(`virtualFormulas.listRecentRuns:${limit}`, 500, async () => {
      const definitionsById = await loadDefinitionDisplayMap();
      return loadRecentRunMonitorRecords(limit, definitionsById);
    });
  },

  async 'virtualFormulas.getRunStatus'(runId) {
    check(runId, String);
    const normalizedRunId = String(runId || '').trim();
    const cacheUserId = String((this && this.userId) || '').trim() || 'anonymous';
    return withMonitorCache(`virtualFormulas.getRunStatus:${cacheUserId}:${normalizedRunId}`, 250, async () => {
      const definitionsById = await loadDefinitionDisplayMap();
      const run = await loadRunMonitorRecordById(normalizedRunId, definitionsById);
      if (!run) {
        throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
      }
      const steps = await loadRunStepMonitorRecords(normalizedRunId);
      const checkpoints = await loadRunCheckpointMonitorRecords(normalizedRunId);
      const operationTimeline = await loadRunOperationTimeline(normalizedRunId, this);
      return {
        run,
        steps,
        checkpoints,
        operationTimeline,
      };
    });
  },

  async 'virtualFormulas.reconcileRun'(runId) {
    check(runId, String);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    return reconcileVirtualFormulaRunState(run);
  },

  async 'virtualFormulas.repairTerminalRunState'(runId) {
    check(runId, String);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    return repairRunCompletedFromTerminalSteps(run, {
      reason: 'status-terminal-repair',
    });
  },

  async 'virtualFormulas.setRunStatus'(runId, patch) {
    check(runId, String);
    check(patch, Object);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    const next = buildRunStatusPayload(run, patch);
    if (
      next.status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED &&
      !Object.keys(asPlainObject(next.resultPatch)).length
    ) {
      next.resultPatch = await getVirtualFormulaRunProjectedResultPatch(run);
    }
    if (next.status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED && !run.completedAt) {
      next.completedAt = new Date();
    }
    if (next.status === VIRTUAL_FORMULA_RUN_STATUSES.FAILED && !run.failedAt) {
      next.failedAt = new Date();
    }
    if (
      next.status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED &&
      Object.keys(asPlainObject(next.resultPatch)).length
    ) {
      await upsertVirtualFormulaRunOutputProjection(run, {
        resultPatch: next.resultPatch,
        output: { cells: asPlainObject(next.resultPatch.cells) },
        statusText: next.statusText,
      });
    }
    if (next.status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED) {
      next.resultPatch = {};
    }
    await VirtualFormulaRuns.updateAsync(run._id, { $set: next });
    const nextRun = await VirtualFormulaRuns.findByIdAsync(run._id);
    publishVirtualFormulaRunEvent('virtual-formulas.run.updated', nextRun);
    if (nextRun && isTerminalRunStatus(nextRun.status)) {
      await compactRunArtifacts(nextRun._id);
      return getVirtualFormulaRunByIdHydrated(nextRun._id);
    }
    return hydrateVirtualFormulaRunForRead(nextRun);
  },

  async 'virtualFormulas.planRun'(runId) {
    check(runId, String);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    const definition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': String(run.definitionId || '').trim(),
    });
    if (!definition) {
      throw new AppError(
        'virtual-formula-not-found',
        'Virtual formula definition not found for run planning',
      );
    }

    const existingSteps = await listRunStepsInternal(run._id);
    if (existingSteps.length) {
      return existingSteps;
    }

    const graph = asPlainObject(definition.definition && definition.definition.executionGraph);
    const planNodes = Array.isArray(graph.nodes) && graph.nodes.length
      ? graph.nodes
      : [
          {
            id: VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
            kind: VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
            label: 'Finalize run',
            dependsOn: [],
            config: {},
          },
        ];

    for (let index = 0; index < planNodes.length; index += 1) {
      const step = normalizeRunStepRecord(planNodes[index], index);
      const stepRecord = await VirtualFormulaRunSteps.createAsync({
        runId: run._id,
        definitionId: run.definitionId,
        stepId: step.stepId,
        sequence: step.sequence,
        kind: step.kind,
        label: step.label,
        dependsOn: step.dependsOn,
        nodeRef: step.nodeRef,
        config: step.config,
        status: VIRTUAL_FORMULA_RUN_STATUSES.PENDING,
        attempts: 0,
        leaseOwner: '',
        leaseUntil: null,
        output: {},
        error: '',
        completedAt: null,
      });
      await upsertVirtualFormulaRunOperation(run, stepRecord);
    }

    const plannedSteps = await listRunStepsInternal(run._id);
    await VirtualFormulaRuns.updateAsync(run._id, {
      $set: {
        status:
          run.status === VIRTUAL_FORMULA_RUN_STATUSES.QUEUED
            ? VIRTUAL_FORMULA_RUN_STATUSES.RUNNING
            : run.status,
        currentPhase: VIRTUAL_FORMULA_RUN_PHASES.PLANNED,
        checkpointCursor: plannedSteps.length ? plannedSteps[0].stepId : '',
      },
    });
    await appendRunCheckpointInternal(run._id, {
      cursor: plannedSteps.length ? plannedSteps[0].stepId : '',
      phase: VIRTUAL_FORMULA_RUN_PHASES.PLANNED,
      stepId: '',
      statusText: run.statusText || '',
      payload: { plannedStepCount: plannedSteps.length },
    });

    return plannedSteps;
  },

  async 'virtualFormulas.startRun'(runId, options) {
    check(runId, String);
    check(options, Match.Maybe(Object));
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    return startRunExecutionViaJobs(run, options);
  },

  async 'virtualFormulas.resumeRunExternalSuccess'(runId, payload) {
    check(runId, String);
    check(payload, Match.Maybe(Object));
    return resumeVirtualFormulaRunById(runId, payload);
  },

  async 'virtualFormulas.failRunExternal'(runId, payload) {
    check(runId, String);
    check(payload, Match.Maybe(Object));
    return failVirtualFormulaRunById(runId, payload);
  },

  async 'virtualFormulas.listRunSteps'(runId) {
    check(runId, String);
    return listRunStepsHydratedInternal(String(runId || '').trim());
  },

  async 'virtualFormulas.listRunOperations'(runId) {
    check(runId, String);
    return listOperationTimeline(
      {
        ownerType: 'virtual-formula-run',
        runId: String(runId || '').trim(),
      },
      {},
      this,
    );
  },

  async 'virtualFormulas.appendRunCheckpoint'(runId, checkpoint) {
    check(runId, String);
    check(checkpoint, Object);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    const saved = await appendRunCheckpointInternal(run._id, checkpoint);
    if (saved.cursor) {
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          checkpointCursor: saved.cursor,
        },
      });
    }
    return saved;
  },

  async 'virtualFormulas.listRunCheckpoints'(runId) {
    check(runId, String);
    return listRunCheckpointsHydratedInternal(String(runId || '').trim());
  },

  async 'virtualFormulas.claimNextRunStep'(runId, leaseOwner, options) {
    check(runId, String);
    check(leaseOwner, String);
    check(options, Match.Maybe(Object));
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }

    const opts = asPlainObject(options);
    const now = new Date();
    const leaseMs = Math.max(1000, Number(opts.leaseMs) || 30000);
    const steps = await listRunStepsInternal(run._id);
    const completedStepIds = new Set(
      steps
        .filter(
          (step) =>
            String(step.status || '').trim().toLowerCase() ===
            VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
        )
        .map((step) => String(step.stepId || '').trim()),
    );
    const candidate = steps.find((step) => {
      const status = String(step.status || '').trim().toLowerCase();
      const leaseExpired =
        !step.leaseUntil || new Date(step.leaseUntil).getTime() <= now.getTime();
      if (status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED || status === VIRTUAL_FORMULA_RUN_STATUSES.FAILED) return false;
      if (!isStepReady(step, completedStepIds)) return false;
      return (
        status === VIRTUAL_FORMULA_RUN_STATUSES.PENDING ||
        ((status === VIRTUAL_FORMULA_RUN_STATUSES.RUNNING ||
          status === VIRTUAL_FORMULA_RUN_STATUSES.WAITING) &&
          leaseExpired)
      );
    });

    if (!candidate) return null;

    const claimResult = await VirtualFormulaRunSteps.rawCollection().findOneAndUpdate(
      {
        _id: candidate._id,
        $or: [
          { status: VIRTUAL_FORMULA_RUN_STATUSES.PENDING },
          { status: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, leaseUntil: { $lte: now } },
          { status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING, leaseUntil: { $lte: now } },
          { status: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING, leaseUntil: { $exists: false } },
          { status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING, leaseUntil: { $exists: false } },
        ],
      },
      {
        $set: {
          status: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
          leaseOwner: String(leaseOwner || '').trim(),
          leaseUntil: new Date(now.getTime() + leaseMs),
        },
        $inc: {
          attempts: 1,
        },
      },
      { returnDocument: 'after' },
    );

    const claimed = claimResult && claimResult.value ? claimResult.value : null;
    if (!claimed) return null;

    await VirtualFormulaRuns.updateAsync(run._id, {
      $set: {
        status: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
        currentStepId: claimed.stepId,
        currentPhase: claimed.kind,
        leaseOwner: String(leaseOwner || '').trim(),
        leaseUntil: claimed.leaseUntil,
      },
    });
    const nextRun = await VirtualFormulaRuns.findByIdAsync(run._id);
    await syncVirtualFormulaRunOperationFromStep(nextRun || run, claimed, {
      status: VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
      leaseOwner: String(leaseOwner || '').trim(),
      leaseUntil: claimed.leaseUntil,
    });
    publishVirtualFormulaRunEvent('virtual-formulas.step.claimed', nextRun, {
      stepId: String(claimed.stepId || '').trim(),
      stepKind: String(claimed.kind || '').trim(),
      statusText: String(nextRun && nextRun.statusText ? nextRun.statusText : '').trim(),
    });
    return claimed;
  },

  async 'virtualFormulas.completeRunStep'(runId, stepId, patch) {
    check(runId, String);
    check(stepId, String);
    check(patch, Object);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    const step = await VirtualFormulaRunSteps.findOneAsync({
      runId: run._id,
      stepId: String(stepId || '').trim(),
    });
    if (!step) {
      throw new AppError('virtual-formula-step-not-found', 'Virtual formula step not found');
    }
    return completeRunStepInternal(run, step, patch);
  },

  async 'virtualFormulas.processRunStep'(runId, stepId) {
    check(runId, String);
    check(stepId, String);
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    const step = await VirtualFormulaRunSteps.findOneAsync({
      runId: run._id,
      stepId: String(stepId || '').trim(),
    });
    if (!step) {
      throw new AppError('virtual-formula-step-not-found', 'Virtual formula step not found');
    }
    return processRunStepRecordInternal(run, step);
  },

  async 'virtualFormulas.commitRun'(runId, message, options) {
    check(runId, String);
    check(message, String);
    check(options, Match.Maybe(Object));
    const run = await VirtualFormulaRuns.findByIdAsync(String(runId || '').trim());
    if (!run) {
      throw new AppError('virtual-formula-run-not-found', 'Virtual formula run not found');
    }
    const opts = asPlainObject(options);
    const commit = await VirtualFormulaRunCommits.createAsync({
      runId: run._id,
      stepId: String(opts.stepId || '').trim(),
      phase: String(opts.phase || run.currentPhase || '').trim(),
      message: String(message || '').trim(),
      sequence: normalizeCheckpointSequence(opts.sequence),
    });
    await VirtualFormulaRuns.updateAsync(run._id, {
      $set: {
        statusText: String(message || '').trim(),
        lastCommitAt: new Date(),
      },
    });
    await appendRunCheckpointInternal(run._id, {
      cursor: run.checkpointCursor || '',
      phase: String(opts.phase || run.currentPhase || '').trim(),
      stepId: String(opts.stepId || '').trim(),
      statusText: String(message || '').trim(),
      payload: { kind: 'commitRun' },
      sequence: normalizeCheckpointSequence(opts.sequence),
    });
    return {
      run: await VirtualFormulaRuns.findByIdAsync(run._id),
      commit,
    };
  },

  async 'virtualFormulas.upsertWatcher'(input) {
    check(input, {
      definitionId: String,
      installationId: Match.Maybe(String),
      sheetDocumentId: String,
      activeSheetId: String,
      rootCellId: String,
      channelLabels: Match.Maybe([String]),
      resourceRefs: Match.Maybe([String]),
      inputRefs: Match.Maybe([String]),
      active: Match.Maybe(Boolean),
    });

    return upsertWatcherInternal({
      definitionId: String(input.definitionId || '').trim(),
      installationId: String(input.installationId || '').trim(),
      sheetDocumentId: String(input.sheetDocumentId || '').trim(),
      activeSheetId: String(input.activeSheetId || '').trim(),
      rootCellId: String(input.rootCellId || '').trim().toUpperCase(),
      channelLabels: normalizeStringArray(input.channelLabels),
      resourceRefs: normalizeStringArray(input.resourceRefs),
      inputRefs: normalizeStringArray(input.inputRefs),
      active: input.active !== false,
      lastTriggeredAt: null,
      lastRunId: '',
    });
  },

  async 'virtualFormulas.listWatchers'(sheetDocumentId) {
    check(sheetDocumentId, Match.Maybe(String));
    const selector = String(sheetDocumentId || '').trim()
      ? { sheetDocumentId: String(sheetDocumentId).trim() }
      : {};
    return VirtualFormulaWatchers.find(
      selector,
      { sort: { updatedAt: -1 } },
    ).fetchAsync();
  },

  async 'virtualFormulas.triggerWatcher'(watcherId, options) {
    check(watcherId, String);
    check(options, Match.Maybe(Object));
    const watcher = await VirtualFormulaWatchers.findByIdAsync(String(watcherId || '').trim());
    if (!watcher) {
      throw new AppError('virtual-formula-watcher-not-found', 'Virtual formula watcher not found');
    }
    if (watcher.active === false) {
      throw new AppError('virtual-formula-watcher-inactive', 'Virtual formula watcher is inactive');
    }
    return triggerWatcherInternal(watcher, options);
  },

  async 'virtualFormulas.dispatchWatcherSignals'(input) {
    check(input, {
      sheetDocumentId: Match.Maybe(String),
      signals: [Object],
      triggerKind: Match.Maybe(String),
    });
    return dispatchWatcherSignals(input);
  },
});
