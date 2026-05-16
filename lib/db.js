import path from 'node:path';
import { debugLog } from '../imports/lib/debug-log.js';
let nodeDbRuntime = null;
const dbByStore = new Map();
const dbPathByStore = new Map();
let postgresPool = null;
const SQLITE_BUSY_RETRYABLE_CODES = new Set([5, 'SQLITE_BUSY', 'ERR_SQLITE_ERROR']);
const DEFAULT_DB_STORE = 'state';
const RUNTIME_DB_STORE = 'runtime';
const SQLITE_DB_BACKEND = 'sqlite';
const POSTGRES_DB_BACKEND = 'postgres';
const SUPPORTED_DB_BACKENDS = new Set([SQLITE_DB_BACKEND, POSTGRES_DB_BACKEND]);
let activeDatabaseBackendKind = '';
export const RUNTIME_COLLECTION_NAMES = new Set([
  'dead_letter_jobs',
  'cell_payload_entries',
  'job_logs',
  'job_payload_entries',
  'jobs',
  'provider_runtime_states',
  'recompute_traces',
  'virtual_formula_run_checkpoints',
  'virtual_formula_run_commits',
  'virtual_formula_run_steps',
  'virtual_formula_runs',
  'virtual_formula_watchers',
]);

async function loadNodeDbRuntime() {
  if (nodeDbRuntime) return nodeDbRuntime;
  const [{ default: fs }, sqliteModule] = await Promise.all([
    import('fs'),
    import('node:sqlite'),
  ]);
  nodeDbRuntime = {
    fs,
    DatabaseSync: sqliteModule.DatabaseSync,
  };
  return nodeDbRuntime;
}

async function loadPostgresRuntime() {
  const pgModule = await import('pg');
  const Pool = pgModule.Pool || (pgModule.default && pgModule.default.Pool);
  if (!Pool) {
    throw new Error('Postgres driver did not expose Pool');
  }
  return { Pool };
}

function ensureParentDir(fs, path, filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export function encodeForStorage(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return { __metacellsDate: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => encodeForStorage(entry));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, encodeForStorage(entry)]),
    );
  }
  return value;
}

export function decodeFromStorage(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => decodeFromStorage(entry));
  }
  if (value && typeof value === 'object') {
    if (
      Object.keys(value).length === 1 &&
      typeof value.__metacellsDate === 'string'
    ) {
      const parsed = new Date(value.__metacellsDate);
      return Number.isNaN(parsed.getTime()) ? value.__metacellsDate : parsed;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, decodeFromStorage(entry)]),
    );
  }
  return value;
}

export function serializeDocument(doc) {
  return JSON.stringify(encodeForStorage(doc));
}

export function deserializeDocument(text) {
  return decodeFromStorage(JSON.parse(text));
}

function normalizeStoreName(store) {
  return String(store || '').trim().toLowerCase() === RUNTIME_DB_STORE
    ? RUNTIME_DB_STORE
    : DEFAULT_DB_STORE;
}

function normalizeDatabaseBackendKind(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return SQLITE_DB_BACKEND;
  if (normalized === 'postgresql') return POSTGRES_DB_BACKEND;
  if (normalized === 'pg') return POSTGRES_DB_BACKEND;
  if (SUPPORTED_DB_BACKENDS.has(normalized)) return normalized;
  throw new Error(
    `Unsupported database backend "${value}". Expected sqlite or postgres.`,
  );
}

export function resolveDatabaseBackendKind(input) {
  if (input && typeof input === 'object') {
    const explicit = String(input.backend || input.dbBackend || '').trim();
    if (explicit) return normalizeDatabaseBackendKind(explicit);
  }
  return normalizeDatabaseBackendKind(process.env.METACELLS_DB_BACKEND || '');
}

export function getDatabaseBackendKind() {
  return activeDatabaseBackendKind || SQLITE_DB_BACKEND;
}

export function isPostgresDatabaseBackend() {
  return getDatabaseBackendKind() === POSTGRES_DB_BACKEND;
}

export function getDatabaseBackendContract() {
  const kind = getDatabaseBackendKind();
  return {
    kind,
    documentStore: true,
    nativeSqliteHandles: kind === SQLITE_DB_BACKEND,
    stores: [DEFAULT_DB_STORE, RUNTIME_DB_STORE],
    defaultStore: DEFAULT_DB_STORE,
    runtimeStore: RUNTIME_DB_STORE,
  };
}

export function getPostgresPool() {
  if (!postgresPool) {
    throw new Error('Postgres database not connected. Call connectToDatabase() first.');
  }
  return postgresPool;
}

function resolvePostgresConnectionString(input) {
  if (input && typeof input === 'object') {
    const explicit = String(input.databaseUrl || input.connectionString || '').trim();
    if (explicit) return explicit;
  }
  return String(process.env.DATABASE_URL || '').trim();
}

function stripStoreSuffix(name) {
  return String(name || '').replace(/-(state|runtime)$/u, '');
}

function deriveStorePath(anchorPath, store) {
  const resolvedPath = path.resolve(String(anchorPath || 'metacells.db'));
  const ext = path.extname(resolvedPath) || '.db';
  const dir = path.dirname(resolvedPath);
  const baseName = stripStoreSuffix(path.basename(resolvedPath, ext));
  return path.join(dir, `${baseName}-${normalizeStoreName(store)}${ext}`);
}

export function resolveDatabasePaths(input) {
  if (typeof input === 'string' || input == null) {
    const legacyPath = path.resolve(String(input || 'metacells.db'));
    return {
      statePath: deriveStorePath(legacyPath, DEFAULT_DB_STORE),
      runtimePath: deriveStorePath(legacyPath, RUNTIME_DB_STORE),
      legacyPath,
    };
  }

  const source = input && typeof input === 'object' ? input : {};
  const explicitStatePath = String(source.statePath || '').trim();
  const explicitRuntimePath = String(source.runtimePath || '').trim();
  const explicitLegacyPath = String(source.legacyPath || source.path || source.basePath || '').trim();
  const anchorPath = explicitStatePath || explicitRuntimePath || explicitLegacyPath || 'metacells.db';

  return {
    statePath: path.resolve(explicitStatePath || deriveStorePath(anchorPath, DEFAULT_DB_STORE)),
    runtimePath: path.resolve(explicitRuntimePath || deriveStorePath(anchorPath, RUNTIME_DB_STORE)),
    legacyPath: explicitLegacyPath ? path.resolve(explicitLegacyPath) : '',
  };
}

export function resolveCollectionStore(collectionName, preferredStore) {
  if (preferredStore) return normalizeStoreName(preferredStore);
  return RUNTIME_COLLECTION_NAMES.has(String(collectionName || '').trim())
    ? RUNTIME_DB_STORE
    : DEFAULT_DB_STORE;
}

function initializeSchema(database) {
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS documents (
      collection_name TEXT NOT NULL,
      id TEXT NOT NULL,
      doc TEXT NOT NULL,
      PRIMARY KEY (collection_name, id)
    );
    CREATE INDEX IF NOT EXISTS documents_collection_idx
      ON documents (collection_name);
    CREATE INDEX IF NOT EXISTS documents_jobs_status_updated_idx
      ON documents (
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt')),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_status_lock_until_idx
      ON documents (
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.lockUntil.__metacellsDate'), json_extract(doc, '$.lockUntil'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_claim_type_status_run_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.runAt.__metacellsDate'), json_extract(doc, '$.runAt')),
        CAST(COALESCE(json_extract(doc, '$.priority'), 0) AS INTEGER),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_type_dedupe_status_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.dedupeKey'),
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt')),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_queue_identity_status_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.payload.queueMeta.queueIdentity'),
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt')),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_queue_meta_status_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.payload.queueMeta.sheetDocumentId'),
        json_extract(doc, '$.payload.queueMeta.activeSheetId'),
        json_extract(doc, '$.payload.queueMeta.sourceCellId'),
        json_extract(doc, '$.payload.queueMeta.formulaKind'),
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt')),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_queue_meta_created_idx
      ON documents (
        json_extract(doc, '$.payload.queueMeta.sheetDocumentId'),
        json_extract(doc, '$.payload.queueMeta.activeSheetId'),
        json_extract(doc, '$.payload.queueMeta.sourceCellId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_type_payload_schedule_status_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.payload.scheduleId'),
        json_extract(doc, '$.status')
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_type_payload_run_created_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.payload.runId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_jobs_stale_cell_latest_idx
      ON documents (
        json_extract(doc, '$.stalePolicy'),
        json_extract(doc, '$.payload.queueMeta.sheetDocumentId'),
        json_extract(doc, '$.payload.queueMeta.activeSheetId'),
        json_extract(doc, '$.payload.queueMeta.sourceCellId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt')),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_virtual_formula_runs_updated_idx
      ON documents (
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt')),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'virtual_formula_runs';
    CREATE INDEX IF NOT EXISTS documents_virtual_formula_steps_run_sequence_idx
      ON documents (
        json_extract(doc, '$.runId'),
        CAST(COALESCE(json_extract(doc, '$.sequence'), 0) AS INTEGER),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'virtual_formula_run_steps';
    CREATE INDEX IF NOT EXISTS documents_virtual_formula_checkpoints_run_sequence_idx
      ON documents (
        json_extract(doc, '$.runId'),
        CAST(COALESCE(json_extract(doc, '$.sequence'), 0) AS INTEGER),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'virtual_formula_run_checkpoints';
    CREATE INDEX IF NOT EXISTS documents_dead_letter_queue_meta_created_idx
      ON documents (
        json_extract(doc, '$.payload.queueMeta.sheetDocumentId'),
        json_extract(doc, '$.payload.queueMeta.activeSheetId'),
        json_extract(doc, '$.payload.queueMeta.sourceCellId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'dead_letter_jobs';
    CREATE INDEX IF NOT EXISTS documents_dead_letter_type_payload_run_created_idx
      ON documents (
        json_extract(doc, '$.type'),
        json_extract(doc, '$.payload.runId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'dead_letter_jobs';
    CREATE INDEX IF NOT EXISTS documents_sheets_owner_updated_idx
      ON documents (
        json_extract(doc, '$.ownerUserId'),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt')),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'sheets';
    CREATE INDEX IF NOT EXISTS documents_channel_events_label_created_idx
      ON documents (
        json_extract(doc, '$.label'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_channel_events_label_normalized_created_idx
      ON documents (
        json_extract(doc, '$.labelNormalized'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_channel_events_channel_created_idx
      ON documents (
        json_extract(doc, '$.channelId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_channel_events_connector_created_idx
      ON documents (
        json_extract(doc, '$.connectorId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_cell_schedules_sheet_idx
      ON documents (
        json_extract(doc, '$.sheetDocumentId')
      )
      WHERE collection_name = 'cell_schedules';
    CREATE INDEX IF NOT EXISTS documents_scheduled_invocations_sheet_kind_idx
      ON documents (
        json_extract(doc, '$.scope'),
        json_extract(doc, '$.sheetDocumentId'),
        json_extract(doc, '$.registrationKind')
      )
      WHERE collection_name = 'scheduled_invocations';
    CREATE INDEX IF NOT EXISTS documents_scheduled_runs_schedule_idx
      ON documents (
        json_extract(doc, '$.scheduleId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt')),
        COALESCE(json_extract(doc, '$.dueAt.__metacellsDate'), json_extract(doc, '$.dueAt'))
      )
      WHERE collection_name = 'scheduled_runs';
    CREATE INDEX IF NOT EXISTS documents_scheduled_runs_cell_owner_idx
      ON documents (
        json_extract(doc, '$.sheetDocumentId'),
        json_extract(doc, '$.sheetId'),
        json_extract(doc, '$.cellId'),
        COALESCE(json_extract(doc, '$.createdAt.__metacellsDate'), json_extract(doc, '$.createdAt')),
        COALESCE(json_extract(doc, '$.dueAt.__metacellsDate'), json_extract(doc, '$.dueAt'))
      )
      WHERE collection_name = 'scheduled_runs';
    CREATE INDEX IF NOT EXISTS documents_virtual_formula_runs_root_status_updated_idx
      ON documents (
        json_extract(doc, '$.definitionId'),
        json_extract(doc, '$.sheetDocumentId'),
        json_extract(doc, '$.activeSheetId'),
        json_extract(doc, '$.rootCellId'),
        json_extract(doc, '$.status'),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt'))
      )
      WHERE collection_name = 'virtual_formula_runs';
    CREATE INDEX IF NOT EXISTS documents_virtual_formula_watchers_root_idx
      ON documents (
        json_extract(doc, '$.sheetDocumentId'),
        json_extract(doc, '$.activeSheetId'),
        json_extract(doc, '$.rootCellId')
      )
      WHERE collection_name = 'virtual_formula_watchers';
    CREATE INDEX IF NOT EXISTS documents_virtual_formula_watchers_active_updated_idx
      ON documents (
        json_extract(doc, '$.sheetDocumentId'),
        json_extract(doc, '$.active'),
        COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt'))
      )
      WHERE collection_name = 'virtual_formula_watchers';
    CREATE INDEX IF NOT EXISTS documents_artifacts_hash_kind_idx
      ON documents (
        json_extract(doc, '$.hash'),
        json_extract(doc, '$.kind')
      )
      WHERE collection_name = 'artifacts';
  `);
}

async function initializePostgresSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS documents_state (
      collection_name text NOT NULL,
      id text NOT NULL,
      doc jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (collection_name, id)
    );
    CREATE INDEX IF NOT EXISTS documents_state_collection_idx
      ON documents_state (collection_name);
    CREATE INDEX IF NOT EXISTS documents_state_sheets_owner_updated_idx
      ON documents_state (
        (doc #>> '{ownerUserId}'),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}')),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'sheets';
    CREATE INDEX IF NOT EXISTS documents_state_channel_events_label_created_idx
      ON documents_state (
        (doc #>> '{label}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_state_channel_events_label_normalized_created_idx
      ON documents_state (
        (doc #>> '{labelNormalized}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_state_channel_events_channel_created_idx
      ON documents_state (
        (doc #>> '{channelId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_state_channel_events_connector_created_idx
      ON documents_state (
        (doc #>> '{connectorId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'channel_events';
    CREATE INDEX IF NOT EXISTS documents_state_cell_schedules_sheet_idx
      ON documents_state ((doc #>> '{sheetDocumentId}'))
      WHERE collection_name = 'cell_schedules';
    CREATE INDEX IF NOT EXISTS documents_state_scheduled_invocations_sheet_kind_idx
      ON documents_state (
        (doc #>> '{scope}'),
        (doc #>> '{sheetDocumentId}'),
        (doc #>> '{registrationKind}')
      )
      WHERE collection_name = 'scheduled_invocations';
    CREATE INDEX IF NOT EXISTS documents_state_scheduled_runs_schedule_idx
      ON documents_state (
        (doc #>> '{scheduleId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}')),
        (COALESCE(doc #>> '{dueAt,__metacellsDate}', doc #>> '{dueAt}'))
      )
      WHERE collection_name = 'scheduled_runs';
    CREATE INDEX IF NOT EXISTS documents_state_scheduled_runs_cell_owner_idx
      ON documents_state (
        (doc #>> '{sheetDocumentId}'),
        (doc #>> '{sheetId}'),
        (doc #>> '{cellId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}')),
        (COALESCE(doc #>> '{dueAt,__metacellsDate}', doc #>> '{dueAt}'))
      )
      WHERE collection_name = 'scheduled_runs';
    CREATE INDEX IF NOT EXISTS documents_state_artifacts_hash_kind_idx
      ON documents_state (
        (doc #>> '{hash}'),
        (doc #>> '{kind}')
      )
      WHERE collection_name = 'artifacts';

    CREATE TABLE IF NOT EXISTS documents_runtime (
      collection_name text NOT NULL,
      id text NOT NULL,
      doc jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (collection_name, id)
    );
    CREATE INDEX IF NOT EXISTS documents_runtime_collection_idx
      ON documents_runtime (collection_name);
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_status_updated_idx
      ON documents_runtime (
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}')),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_status_lock_until_idx
      ON documents_runtime (
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{lockUntil,__metacellsDate}', doc #>> '{lockUntil}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_claim_type_status_run_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{runAt,__metacellsDate}', doc #>> '{runAt}')),
        ((COALESCE(doc #>> '{priority}', '0'))::integer),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_type_dedupe_status_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{dedupeKey}'),
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}')),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_queue_identity_status_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{payload,queueMeta,queueIdentity}'),
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}')),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_queue_meta_status_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{payload,queueMeta,sheetDocumentId}'),
        (doc #>> '{payload,queueMeta,activeSheetId}'),
        (doc #>> '{payload,queueMeta,sourceCellId}'),
        (doc #>> '{payload,queueMeta,formulaKind}'),
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}')),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_queue_meta_created_idx
      ON documents_runtime (
        (doc #>> '{payload,queueMeta,sheetDocumentId}'),
        (doc #>> '{payload,queueMeta,activeSheetId}'),
        (doc #>> '{payload,queueMeta,sourceCellId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_type_payload_schedule_status_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{payload,scheduleId}'),
        (doc #>> '{status}')
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_type_payload_run_created_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{payload,runId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_stale_cell_latest_idx
      ON documents_runtime (
        (doc #>> '{stalePolicy}'),
        (doc #>> '{payload,queueMeta,sheetDocumentId}'),
        (doc #>> '{payload,queueMeta,activeSheetId}'),
        (doc #>> '{payload,queueMeta,sourceCellId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}')),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}'))
      )
      WHERE collection_name = 'jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_virtual_formula_runs_updated_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}')),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'virtual_formula_runs';
    CREATE INDEX IF NOT EXISTS documents_runtime_virtual_formula_steps_run_sequence_idx
      ON documents_runtime (
        (doc #>> '{runId}'),
        ((COALESCE(doc #>> '{sequence}', '0'))::integer),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'virtual_formula_run_steps';
    CREATE INDEX IF NOT EXISTS documents_runtime_virtual_formula_checkpoints_run_sequence_idx
      ON documents_runtime (
        (doc #>> '{runId}'),
        ((COALESCE(doc #>> '{sequence}', '0'))::integer),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'virtual_formula_run_checkpoints';
    CREATE INDEX IF NOT EXISTS documents_runtime_dead_letter_queue_meta_created_idx
      ON documents_runtime (
        (doc #>> '{payload,queueMeta,sheetDocumentId}'),
        (doc #>> '{payload,queueMeta,activeSheetId}'),
        (doc #>> '{payload,queueMeta,sourceCellId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'dead_letter_jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_dead_letter_type_payload_run_created_idx
      ON documents_runtime (
        (doc #>> '{type}'),
        (doc #>> '{payload,runId}'),
        (COALESCE(doc #>> '{createdAt,__metacellsDate}', doc #>> '{createdAt}'))
      )
      WHERE collection_name = 'dead_letter_jobs';
    CREATE INDEX IF NOT EXISTS documents_runtime_virtual_formula_runs_root_status_updated_idx
      ON documents_runtime (
        (doc #>> '{definitionId}'),
        (doc #>> '{sheetDocumentId}'),
        (doc #>> '{activeSheetId}'),
        (doc #>> '{rootCellId}'),
        (doc #>> '{status}'),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}'))
      )
      WHERE collection_name = 'virtual_formula_runs';
    CREATE INDEX IF NOT EXISTS documents_runtime_virtual_formula_watchers_root_idx
      ON documents_runtime (
        (doc #>> '{sheetDocumentId}'),
        (doc #>> '{activeSheetId}'),
        (doc #>> '{rootCellId}')
      )
      WHERE collection_name = 'virtual_formula_watchers';
    CREATE INDEX IF NOT EXISTS documents_runtime_virtual_formula_watchers_active_updated_idx
      ON documents_runtime (
        (doc #>> '{sheetDocumentId}'),
        (doc #>> '{active}'),
        (COALESCE(doc #>> '{updatedAt,__metacellsDate}', doc #>> '{updatedAt}'))
      )
      WHERE collection_name = 'virtual_formula_watchers';
  `);
}

function countStoredDocuments(database) {
  const row = database.prepare('SELECT COUNT(1) AS count FROM documents').get();
  return Number((row && row.count) || 0);
}

function escapeSqliteLiteral(value) {
  return String(value || '').replace(/'/g, "''");
}

async function migrateLegacyDatabaseIfNeeded(paths) {
  const legacyPath = String(paths && paths.legacyPath ? paths.legacyPath : '').trim();
  if (!legacyPath) return false;

  const statePath = String(paths && paths.statePath ? paths.statePath : '').trim();
  const runtimePath = String(paths && paths.runtimePath ? paths.runtimePath : '').trim();
  if (!statePath || !runtimePath) return false;
  if (legacyPath === statePath || legacyPath === runtimePath) return false;

  const { fs } = await loadNodeDbRuntime();
  if (!fs.existsSync(legacyPath)) return false;

  const stateDb = dbByStore.get(DEFAULT_DB_STORE);
  const runtimeDb = dbByStore.get(RUNTIME_DB_STORE);
  if (!stateDb || !runtimeDb) return false;
  if (countStoredDocuments(stateDb) > 0 || countStoredDocuments(runtimeDb) > 0) return false;

  const runtimeNames = Array.from(RUNTIME_COLLECTION_NAMES)
    .sort()
    .map((name) => `'${escapeSqliteLiteral(name)}'`)
    .join(', ');

  let legacyAttached = false;
  let runtimeAttached = false;
  try {
    stateDb.exec(`ATTACH DATABASE '${escapeSqliteLiteral(legacyPath)}' AS legacy_split`);
    legacyAttached = true;
    const legacyDocumentsTable = stateDb
      .prepare(`
        SELECT name
        FROM legacy_split.sqlite_schema
        WHERE type = 'table' AND name = 'documents'
        LIMIT 1
      `)
      .get();
    if (!legacyDocumentsTable) {
      return false;
    }

    stateDb.exec(`ATTACH DATABASE '${escapeSqliteLiteral(runtimePath)}' AS runtime_split`);
    runtimeAttached = true;
    stateDb.exec(`
      BEGIN IMMEDIATE;
      INSERT OR IGNORE INTO main.documents (collection_name, id, doc)
      SELECT collection_name, id, doc
      FROM legacy_split.documents
      WHERE collection_name NOT IN (${runtimeNames});
      INSERT OR IGNORE INTO runtime_split.documents (collection_name, id, doc)
      SELECT collection_name, id, doc
      FROM legacy_split.documents
      WHERE collection_name IN (${runtimeNames});
      COMMIT;
    `);

    debugLog('dbConnection', '[db] migrated legacy sqlite split', {
      legacyPath,
      statePath,
      runtimePath,
      stateRows: countStoredDocuments(stateDb),
      runtimeRows: countStoredDocuments(runtimeDb),
    });
    return true;
  } catch (error) {
    try {
      stateDb.exec('ROLLBACK');
    } catch {
      // Ignore rollback failures from already-aborted migrations.
    }
    throw error;
  } finally {
    if (runtimeAttached) {
      try {
        stateDb.exec('DETACH DATABASE runtime_split');
      } catch {
        // Ignore detach failures during shutdown.
      }
    }
    if (legacyAttached) {
      try {
        stateDb.exec('DETACH DATABASE legacy_split');
      } catch {
        // Ignore detach failures during shutdown.
      }
    }
  }
}

export async function connectToDatabase(pathInput) {
  if (dbByStore.size || postgresPool) {
    return {
      backend: getDatabaseBackendKind(),
      ...(getDatabaseBackendKind() === SQLITE_DB_BACKEND
        ? {
            state: getDb(DEFAULT_DB_STORE),
            runtime: getDb(RUNTIME_DB_STORE),
          }
        : {
            pool: getPostgresPool(),
          }),
    };
  }

  const backendKind = resolveDatabaseBackendKind(pathInput);
  if (backendKind === POSTGRES_DB_BACKEND) {
    const connectionString = resolvePostgresConnectionString(pathInput);
    if (!connectionString) {
      throw new Error('DATABASE_URL is required when METACELLS_DB_BACKEND=postgres.');
    }
    const { Pool } = await loadPostgresRuntime();
    postgresPool = new Pool({ connectionString });
    await initializePostgresSchema(postgresPool);
    activeDatabaseBackendKind = POSTGRES_DB_BACKEND;
    debugLog('dbConnection', '[db] connected to postgres document store', {
      backend: POSTGRES_DB_BACKEND,
    });
    return {
      backend: POSTGRES_DB_BACKEND,
      pool: postgresPool,
    };
  }

  const { fs, DatabaseSync } = await loadNodeDbRuntime();
  const paths = resolveDatabasePaths(pathInput);
  ensureParentDir(fs, path, paths.statePath);
  ensureParentDir(fs, path, paths.runtimePath);

  const stateDb = new DatabaseSync(paths.statePath);
  const runtimeDb = new DatabaseSync(paths.runtimePath);
  initializeSchema(stateDb);
  initializeSchema(runtimeDb);

  dbByStore.set(DEFAULT_DB_STORE, stateDb);
  dbByStore.set(RUNTIME_DB_STORE, runtimeDb);
  dbPathByStore.set(DEFAULT_DB_STORE, paths.statePath);
  dbPathByStore.set(RUNTIME_DB_STORE, paths.runtimePath);
  activeDatabaseBackendKind = SQLITE_DB_BACKEND;

  try {
    await migrateLegacyDatabaseIfNeeded(paths);
  } catch (error) {
    await closeDatabase();
    throw error;
  }

  debugLog('dbConnection', '[db] connected to sqlite stores', {
    statePath: paths.statePath,
    runtimePath: paths.runtimePath,
    legacyPath: paths.legacyPath,
  });
  return {
    backend: SQLITE_DB_BACKEND,
    state: stateDb,
    runtime: runtimeDb,
  };
}

export function getDb(store = DEFAULT_DB_STORE) {
  if (getDatabaseBackendKind() !== SQLITE_DB_BACKEND) {
    throw new Error(
      `getDb() exposes SQLite native handles and is unavailable for ${getDatabaseBackendKind()} backend.`,
    );
  }
  const normalizedStore = normalizeStoreName(store);
  const database = dbByStore.get(normalizedStore);
  if (!database) {
    throw new Error(`Database store "${normalizedStore}" not connected. Call connectToDatabase() first.`);
  }
  return database;
}

export function getDbPath(store = DEFAULT_DB_STORE) {
  return dbPathByStore.get(normalizeStoreName(store)) || '';
}

export function isSqliteBusyError(error) {
  if (!error) return false;
  const message = String(error.message || error || '').toLowerCase();
  const errstr = String(error.errstr || '').toLowerCase();
  const code = error.code;
  const errcode = error.errcode;
  return (
    SQLITE_BUSY_RETRYABLE_CODES.has(code) ||
    SQLITE_BUSY_RETRYABLE_CODES.has(errcode) ||
    message.includes('database is locked') ||
    message.includes('sqlite_busy') ||
    errstr.includes('database is locked')
  );
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

export async function withSqliteBusyRetry(fn, options = {}) {
  const run = typeof fn === 'function' ? fn : null;
  if (!run) return null;
  const maxAttempts = Math.max(1, parseInt(options.maxAttempts, 10) || 6);
  const baseDelayMs = Math.max(1, parseInt(options.baseDelayMs, 10) || 40);
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await run(attempt);
    } catch (error) {
      lastError = error;
      if (!isSqliteBusyError(error) || attempt >= maxAttempts) {
        throw error;
      }
      await wait(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
  throw lastError || new Error('SQLite busy retry exhausted');
}

export function runInTransaction(fn, mode = 'IMMEDIATE', store = DEFAULT_DB_STORE) {
  const database = getDb(store);
  let finished = false;
  const rollback = () => {
    if (finished) return;
    finished = true;
    try {
      database.exec('ROLLBACK');
    } catch {
      // Ignore rollback failures from already-aborted transactions.
    }
  };
  database.exec(`BEGIN ${mode}`);
  try {
    const result = fn(database);
    if (result && typeof result.then === 'function') {
      return result.then(
        (value) => {
          database.exec('COMMIT');
          finished = true;
          return value;
        },
        (error) => {
          rollback();
          throw error;
        },
      );
    }
    database.exec('COMMIT');
    finished = true;
    return result;
  } catch (error) {
    rollback();
    throw error;
  }
}

export async function closeDatabase() {
  if (postgresPool) {
    await postgresPool.end();
    postgresPool = null;
  }
  for (const store of [RUNTIME_DB_STORE, DEFAULT_DB_STORE]) {
    const database = dbByStore.get(store);
    if (!database) continue;
    database.close();
    dbByStore.delete(store);
    dbPathByStore.delete(store);
  }
  activeDatabaseBackendKind = '';
}
