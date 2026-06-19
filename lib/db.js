import { debugLog } from '../imports/lib/debug-log.js';
let postgresPool = null;
const DEFAULT_DB_STORE = 'state';
const RUNTIME_DB_STORE = 'runtime';
const POSTGRES_DB_BACKEND = 'postgres';
const SUPPORTED_DB_BACKENDS = new Set([POSTGRES_DB_BACKEND]);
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

async function loadPostgresRuntime() {
  const pgModule = await import('pg');
  const Pool = pgModule.Pool || (pgModule.default && pgModule.default.Pool);
  if (!Pool) {
    throw new Error('Postgres driver did not expose Pool');
  }
  return { Pool };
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
  if (!normalized) return POSTGRES_DB_BACKEND;
  if (normalized === 'postgresql') return POSTGRES_DB_BACKEND;
  if (normalized === 'pg') return POSTGRES_DB_BACKEND;
  if (SUPPORTED_DB_BACKENDS.has(normalized)) return normalized;
  throw new Error(
    `Unsupported database backend "${value}". Expected postgres.`,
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
  return activeDatabaseBackendKind || POSTGRES_DB_BACKEND;
}

export function isPostgresDatabaseBackend() {
  return getDatabaseBackendKind() === POSTGRES_DB_BACKEND;
}

export function getDatabaseBackendContract() {
  const kind = getDatabaseBackendKind();
  return {
    kind,
    documentStore: true,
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

export function resolveDatabasePaths(input) {
  const source = input && typeof input === 'object' ? input : { path: input };
  return {
    backend: POSTGRES_DB_BACKEND,
    databaseUrl: String(source.databaseUrl || source.connectionString || process.env.DATABASE_URL || '').trim(),
  };
}

export function resolveCollectionStore(collectionName, preferredStore) {
  if (preferredStore) return normalizeStoreName(preferredStore);
  return RUNTIME_COLLECTION_NAMES.has(String(collectionName || '').trim())
    ? RUNTIME_DB_STORE
    : DEFAULT_DB_STORE;
}

async function initializePostgresSchema(pool) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(1297211985)');
    await client.query(`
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_status_updated_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{status,__metacellsDate}', doc #>> '{status}')),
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_status_lock_until_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{status,__metacellsDate}', doc #>> '{status}')),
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_claim_type_status_run_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{type,__metacellsDate}', doc #>> '{type}')),
        (COALESCE(doc #>> '{status,__metacellsDate}', doc #>> '{status}')),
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_type_dedupe_status_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{type,__metacellsDate}', doc #>> '{type}')),
        (COALESCE(doc #>> '{dedupeKey,__metacellsDate}', doc #>> '{dedupeKey}')),
        (COALESCE(doc #>> '{status,__metacellsDate}', doc #>> '{status}')),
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_queue_identity_status_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{type,__metacellsDate}', doc #>> '{type}')),
        (COALESCE(doc #>> '{payload,queueMeta,queueIdentity,__metacellsDate}', doc #>> '{payload,queueMeta,queueIdentity}')),
        (COALESCE(doc #>> '{status,__metacellsDate}', doc #>> '{status}')),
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_queue_meta_status_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{type,__metacellsDate}', doc #>> '{type}')),
        (COALESCE(doc #>> '{payload,queueMeta,sheetDocumentId,__metacellsDate}', doc #>> '{payload,queueMeta,sheetDocumentId}')),
        (COALESCE(doc #>> '{payload,queueMeta,activeSheetId,__metacellsDate}', doc #>> '{payload,queueMeta,activeSheetId}')),
        (COALESCE(doc #>> '{payload,queueMeta,sourceCellId,__metacellsDate}', doc #>> '{payload,queueMeta,sourceCellId}')),
        (COALESCE(doc #>> '{payload,queueMeta,formulaKind,__metacellsDate}', doc #>> '{payload,queueMeta,formulaKind}')),
        (COALESCE(doc #>> '{status,__metacellsDate}', doc #>> '{status}')),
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
    CREATE INDEX IF NOT EXISTS documents_runtime_jobs_type_payload_run_created_v2_idx
      ON documents_runtime (
        (COALESCE(doc #>> '{type,__metacellsDate}', doc #>> '{type}')),
        (COALESCE(doc #>> '{payload,runId,__metacellsDate}', doc #>> '{payload,runId}')),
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
  } finally {
    await client.query('SELECT pg_advisory_unlock(1297211985)').catch(() => {});
    client.release();
  }
}


export async function connectToDatabase(pathInput) {
  if (postgresPool) {
    return {
      backend: getDatabaseBackendKind(),
      pool: getPostgresPool(),
    };
  }

  const backendKind = resolveDatabaseBackendKind(pathInput);
  if (backendKind !== POSTGRES_DB_BACKEND) {
    throw new Error(`Unsupported database backend "${backendKind}". Expected postgres.`);
  }
  const connectionString = resolvePostgresConnectionString(pathInput);
  if (!connectionString) {
    throw new Error('DATABASE_URL is required for the Postgres database backend.');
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

export function getDb(store = DEFAULT_DB_STORE) {
  throw new Error(
    `getDb(${String(store || DEFAULT_DB_STORE)}) is unavailable; MetaCells uses Postgres through getPostgresPool().`,
  );
}

export function getDbPath() {
  return '';
}

export function isTransientDatabaseError(error) {
  if (!error) return false;
  const message = String(error.message || error || '').toLowerCase();
  const errstr = String(error.errstr || '').toLowerCase();
  return (
    message.includes('database is locked') ||
    message.includes('could not serialize access') ||
    message.includes('deadlock detected') ||
    errstr.includes('database is locked')
  );
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

export async function withDatabaseBusyRetry(fn, options = {}) {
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
      if (!isTransientDatabaseError(error) || attempt >= maxAttempts) {
        throw error;
      }
      await wait(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
  throw lastError || new Error('Database busy retry exhausted');
}

export async function runInTransaction(fn) {
  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function closeDatabase() {
  if (postgresPool) {
    await postgresPool.end();
    postgresPool = null;
  }
  activeDatabaseBackendKind = '';
}
