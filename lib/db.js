let db = null;
let dbPath = '';
let nodeDbRuntime = null;
import { debugLog } from '../imports/lib/debug-log.js';
const SQLITE_BUSY_RETRYABLE_CODES = new Set([5, 'SQLITE_BUSY', 'ERR_SQLITE_ERROR']);

async function loadNodeDbRuntime() {
  if (nodeDbRuntime) return nodeDbRuntime;
  const [{ default: fs }, { default: path }, sqliteModule] = await Promise.all([
    import('fs'),
    import('path'),
    import('node:sqlite'),
  ]);
  nodeDbRuntime = {
    fs,
    path,
    DatabaseSync: sqliteModule.DatabaseSync,
  };
  return nodeDbRuntime;
}

function ensureParentDir(fs, path, filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export function encodeForStorage(value) {
  if (value instanceof Date) {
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
      return new Date(value.__metacellsDate);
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
  `);
}

export async function connectToDatabase(filename) {
  if (db) return db;
  const { fs, path, DatabaseSync } = await loadNodeDbRuntime();
  dbPath = path.resolve(String(filename || 'metacells.db'));
  ensureParentDir(fs, path, dbPath);
  db = new DatabaseSync(dbPath);
  initializeSchema(db);
  debugLog('dbConnection', '[db] connected to sqlite', dbPath);
  return db;
}

export function getDb() {
  if (!db) throw new Error('Database not connected. Call connectToDatabase() first.');
  return db;
}

export function getDbPath() {
  return dbPath;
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

export function runInTransaction(fn, mode = 'IMMEDIATE') {
  const database = getDb();
  database.exec(`BEGIN ${mode}`);
  try {
    const result = fn(database);
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // Ignore rollback failures from already-aborted transactions.
    }
    throw error;
  }
}

export async function closeDatabase() {
  if (db) {
    db.close();
    db = null;
    dbPath = '';
  }
}
