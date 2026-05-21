import {
  decodeFromStorage,
  deserializeDocument,
  getDb,
  resolveCollectionStore,
  runInTransaction,
  serializeDocument,
} from '../db.js';

const SQLITE_LOCK_RETRY_ATTEMPTS = 12;
const SQLITE_LOCK_RETRY_DELAY_MS = 25;

function sleepSync(ms) {
  const delayMs = Math.max(0, Number(ms) || 0);
  if (!delayMs) return;
  const buffer = new SharedArrayBuffer(4);
  const view = new Int32Array(buffer);
  Atomics.wait(view, 0, 0, delayMs);
}

function isSqliteLockedError(error) {
  const code = String(error && error.code ? error.code : '').trim();
  const errstr = String(error && error.errstr ? error.errstr : '').trim().toLowerCase();
  const message = String(error && error.message ? error.message : '').trim().toLowerCase();
  return (
    code === 'ERR_SQLITE_ERROR' &&
    (errstr.includes('database is locked') ||
      errstr.includes('database is busy') ||
      message.includes('database is locked') ||
      message.includes('database is busy'))
  );
}

function runSqliteWriteWithRetry(fn) {
  let lastError = null;
  for (let attempt = 0; attempt < SQLITE_LOCK_RETRY_ATTEMPTS; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (!isSqliteLockedError(error)) throw error;
      lastError = error;
      if (attempt >= SQLITE_LOCK_RETRY_ATTEMPTS - 1) break;
      sleepSync(SQLITE_LOCK_RETRY_DELAY_MS * (attempt + 1));
    }
  }
  throw lastError || new Error('SQLite write failed');
}

function decodeProjectedSqlValue(value, jsonType) {
  if (value == null || !jsonType) {
    return value == null ? undefined : value;
  }
  const normalizedType = String(jsonType || '').trim().toLowerCase();
  if (!normalizedType) return value;
  if (normalizedType === 'null') return null;
  if (normalizedType === 'true') return true;
  if (normalizedType === 'false') return false;
  if (normalizedType === 'object' || normalizedType === 'array') {
    try {
      return decodeFromStorage(JSON.parse(String(value)));
    } catch (_error) {
      return undefined;
    }
  }
  return value;
}

function isScalarComparableValue(value) {
  return (
    value == null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  );
}

function normalizeSqlComparableValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function buildJsonExtractExpression(pathSpec) {
  const normalizedPath = String(pathSpec || '').trim();
  if (!normalizedPath) return '';
  const escapedPath = normalizedPath.replace(/'/g, "''");
  const escapedDatePath = `${escapedPath}.__metacellsDate`;
  return `COALESCE(json_extract(doc, '$.${escapedDatePath}'), json_extract(doc, '$.${escapedPath}'))`;
}

function buildJsonTypeExpression(pathSpec) {
  const normalizedPath = String(pathSpec || '').trim();
  if (!normalizedPath) return '';
  const escapedPath = normalizedPath.replace(/'/g, "''");
  return `json_type(doc, '$.${escapedPath}')`;
}

export function createSqliteCollectionBackend(helpers) {
  const {
    applyProjection,
    applySort,
    cloneValue,
    getIncludeProjectionEntries,
    isDeepEqual,
    isOperatorObject,
    normalizeSelector,
    setValueByPath,
  } = helpers || {};

  function hydrateProjectedRow(row, projection) {
    if (!row || !projection) return null;
    const projected = {};
    if (!projection.excludeId && row.__id != null) {
      projected._id = String(row.__id);
    }
    projection.includeEntries.forEach(([key], index) => {
      const value = decodeProjectedSqlValue(
        row[`__f${index}`],
        row[`__t${index}`],
      );
      if (value !== undefined) {
        setValueByPath(projected, key, cloneValue(value));
      }
    });
    return projected;
  }

  function buildSimpleWhereClause(query) {
    const selector = normalizeSelector(query);
    const clauses = [];
    const params = [];

    for (const [key, expected] of Object.entries(selector)) {
      if (key === '$or' || key === '$and') {
        return null;
      }
      const expr = buildJsonExtractExpression(key);
      if (!expr) return null;

      if (!isOperatorObject(expected)) {
        if (!isScalarComparableValue(expected)) return null;
        if (expected == null) {
          clauses.push(`${expr} IS NULL`);
        } else {
          clauses.push(`${expr} = ?`);
          params.push(normalizeSqlComparableValue(expected));
        }
        continue;
      }

      for (const [operator, operand] of Object.entries(expected)) {
        switch (operator) {
          case '$in': {
            if (!Array.isArray(operand) || !operand.length) return null;
            if (operand.some((entry) => !isScalarComparableValue(entry))) return null;
            clauses.push(
              `${expr} IN (${operand.map(() => '?').join(', ')})`,
            );
            operand.forEach((entry) => {
              params.push(normalizeSqlComparableValue(entry));
            });
            break;
          }
          case '$lte':
          case '$lt':
          case '$gte':
          case '$gt':
          case '$ne': {
            if (!isScalarComparableValue(operand)) return null;
            const sqlOperator =
              operator === '$lte'
                ? '<='
                : operator === '$lt'
                  ? '<'
                  : operator === '$gte'
                    ? '>='
                    : operator === '$gt'
                      ? '>'
                      : '!=';
            clauses.push(`${expr} ${sqlOperator} ?`);
            params.push(normalizeSqlComparableValue(operand));
            break;
          }
          case '$exists': {
            clauses.push(Boolean(operand) ? `${expr} IS NOT NULL` : `${expr} IS NULL`);
            break;
          }
          case '$startsWith': {
            if (!isScalarComparableValue(operand)) return null;
            clauses.push(`${expr} LIKE ? ESCAPE '\\'`);
            params.push(
              `${String(normalizeSqlComparableValue(operand)).replace(/([%_\\])/g, '\\$1')}%`,
            );
            break;
          }
          default:
            return null;
        }
      }
    }

    return {
      whereSql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  function buildSimpleOrderClause(sortSpec = {}) {
    const entries = Object.entries(sortSpec || {});
    if (!entries.length) return '';
    const clauses = [];
    for (const [key, direction] of entries) {
      const expr = buildJsonExtractExpression(key);
      if (!expr) return null;
      clauses.push(`${expr} ${Number(direction) < 0 ? 'DESC' : 'ASC'}`);
    }
    return clauses.length ? ` ORDER BY ${clauses.join(', ')}` : '';
  }

  function buildQueryParts(query, opts = {}) {
    const where = buildSimpleWhereClause(query);
    if (!where) return null;
    const orderSql = buildSimpleOrderClause(opts.sort || {});
    if (orderSql == null) return null;
    const limitValue =
      opts && Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0
        ? Math.floor(Number(opts.limit))
        : 0;
    const skipValue =
      opts && Number.isFinite(Number(opts.skip)) && Number(opts.skip) > 0
        ? Math.floor(Number(opts.skip))
        : 0;
    return {
      whereSql: where.whereSql,
      params: where.params,
      orderSql,
      limitSql: limitValue ? ` LIMIT ${limitValue}` : '',
      offsetSql: skipValue ? ` OFFSET ${skipValue}` : '',
    };
  }

  function mergeSimpleSelectorParts(base, branch) {
    if (
      !base ||
      !branch ||
      typeof base !== 'object' ||
      typeof branch !== 'object' ||
      Array.isArray(base) ||
      Array.isArray(branch)
    ) {
      return null;
    }
    const merged = { ...base };
    for (const [key, value] of Object.entries(branch)) {
      if (key === '$or' || key === '$and') return null;
      if (
        Object.prototype.hasOwnProperty.call(merged, key) &&
        !isDeepEqual(merged[key], value)
      ) {
        return null;
      }
      merged[key] = value;
    }
    return merged;
  }

  function buildTopLevelOrBranches(query) {
    const selector = normalizeSelector(query);
    if (
      !selector ||
      typeof selector !== 'object' ||
      Array.isArray(selector) ||
      !Array.isArray(selector.$or) ||
      !selector.$or.length
    ) {
      return null;
    }
    const base = { ...selector };
    delete base.$or;
    if (Object.prototype.hasOwnProperty.call(base, '$and')) return null;
    const branches = [];
    for (let index = 0; index < selector.$or.length; index += 1) {
      const branch = selector.$or[index];
      const merged = mergeSimpleSelectorParts(base, branch);
      if (!merged || !buildQueryParts(merged)) return null;
      branches.push(merged);
    }
    return branches.length ? branches : null;
  }

  function applyClientQueryOptions(docs, opts = {}) {
    let result = Array.isArray(docs) ? docs.slice() : [];
    result = applySort(result, opts.sort || {});
    if (opts.skip) {
      result = result.slice(opts.skip);
    }
    if (opts.limit) {
      result = result.slice(0, opts.limit);
    }
    return result;
  }

  function loadCollectionDocs(collectionName, store) {
    const rows = getDb(resolveCollectionStore(collectionName, store))
      .prepare('SELECT id, doc FROM documents WHERE collection_name = ?')
      .all(collectionName);
    return rows.map((row) => deserializeDocument(row.doc));
  }

  function loadCollectionDocById(collectionName, id, store) {
    const row = getDb(resolveCollectionStore(collectionName, store))
      .prepare('SELECT doc FROM documents WHERE collection_name = ? AND id = ? LIMIT 1')
      .get(collectionName, String(id));
    if (!row || typeof row.doc !== 'string') return null;
    return deserializeDocument(row.doc);
  }

  function loadCollectionDocsWithTopLevelOrQuery(collectionName, query, opts = {}, store) {
    const branches = buildTopLevelOrBranches(query);
    if (!branches) return null;
    const docsById = new Map();
    for (let index = 0; index < branches.length; index += 1) {
      const docs = loadCollectionDocsWithQuery(
        collectionName,
        branches[index],
        {},
        store,
      );
      if (!docs) return null;
      docs.forEach((doc) => {
        if (!doc || doc._id == null) return;
        docsById.set(String(doc._id), doc);
      });
    }
    return applyClientQueryOptions(Array.from(docsById.values()), opts).map((doc) =>
      applyProjection(doc, opts && opts.fields),
    );
  }

  function loadCollectionDocIdsWithTopLevelOrQuery(collectionName, query, opts = {}, store) {
    const branches = buildTopLevelOrBranches(query);
    if (!branches) return null;
    const ids = new Set();
    for (let index = 0; index < branches.length; index += 1) {
      const branchIds = loadCollectionDocIdsWithQuery(
        collectionName,
        branches[index],
        {},
        store,
      );
      if (!branchIds) return null;
      branchIds.forEach((id) => ids.add(String(id)));
    }
    return applyClientQueryOptions(
      Array.from(ids).map((id) => ({ _id: id })),
      opts,
    ).map((doc) => doc._id);
  }

  function loadCollectionDocsWithQuery(collectionName, query, opts = {}, store) {
    const parts = buildQueryParts(query, opts);
    if (!parts) {
      return loadCollectionDocsWithTopLevelOrQuery(collectionName, query, opts, store);
    }
    const projection = getIncludeProjectionEntries(opts && opts.fields);
    if (projection) {
      const selectColumns = ['id AS __id'];
      projection.includeEntries.forEach(([key], index) => {
        const extractExpr = buildJsonExtractExpression(key);
        const typeExpr = buildJsonTypeExpression(key);
        if (!extractExpr || !typeExpr) return;
        selectColumns.push(`${extractExpr} AS __f${index}`);
        selectColumns.push(`${typeExpr} AS __t${index}`);
      });
      const rows = getDb(resolveCollectionStore(collectionName, store))
        .prepare(
          `SELECT ${selectColumns.join(', ')} FROM documents WHERE collection_name = ?${parts.whereSql}${parts.orderSql}${parts.limitSql}${parts.offsetSql}`,
        )
        .all(collectionName, ...parts.params);
      return rows
        .map((row) => hydrateProjectedRow(row, projection))
        .filter(Boolean);
    }
    const rows = getDb(resolveCollectionStore(collectionName, store))
      .prepare(
        `SELECT doc FROM documents WHERE collection_name = ?${parts.whereSql}${parts.orderSql}${parts.limitSql}${parts.offsetSql}`,
      )
      .all(collectionName, ...parts.params);
    return rows.map((row) => deserializeDocument(row.doc));
  }

  function loadCollectionDocIdsWithQuery(collectionName, query, opts = {}, store) {
    const parts = buildQueryParts(query, opts);
    if (!parts) {
      return loadCollectionDocIdsWithTopLevelOrQuery(collectionName, query, opts, store);
    }
    const rows = getDb(resolveCollectionStore(collectionName, store))
      .prepare(
        `SELECT id FROM documents WHERE collection_name = ?${parts.whereSql}${parts.orderSql}${parts.limitSql}${parts.offsetSql}`,
      )
      .all(collectionName, ...parts.params);
    return rows.map((row) => String(row.id || '')).filter(Boolean);
  }

  function loadCollectionDocByIdProjected(collectionName, id, fields, store) {
    const projection = getIncludeProjectionEntries(fields);
    if (!projection) return null;
    const selectColumns = ['id AS __id'];
    projection.includeEntries.forEach(([key], index) => {
      const extractExpr = buildJsonExtractExpression(key);
      const typeExpr = buildJsonTypeExpression(key);
      if (!extractExpr || !typeExpr) return;
      selectColumns.push(`${extractExpr} AS __f${index}`);
      selectColumns.push(`${typeExpr} AS __t${index}`);
    });
    const row = getDb(resolveCollectionStore(collectionName, store))
      .prepare(
        `SELECT ${selectColumns.join(', ')}
         FROM documents
         WHERE collection_name = ? AND id = ?
         LIMIT 1`,
      )
      .get(collectionName, String(id));
    return hydrateProjectedRow(row, projection);
  }

  function countCollectionDocsWithQuery(collectionName, query, store) {
    const parts = buildQueryParts(query);
    if (!parts) return null;
    const row = getDb(resolveCollectionStore(collectionName, store))
      .prepare(`SELECT COUNT(1) AS count FROM documents WHERE collection_name = ?${parts.whereSql}`)
      .get(collectionName, ...parts.params);
    return Number((row && row.count) || 0);
  }

  function writeDocument(collectionName, doc, store) {
    const nextDoc = cloneValue(doc);
    const resolvedStore = resolveCollectionStore(collectionName, store);
    runSqliteWriteWithRetry(() =>
      getDb(resolvedStore)
        .prepare(`
          INSERT INTO documents (collection_name, id, doc)
          VALUES (?, ?, ?)
          ON CONFLICT(collection_name, id)
          DO UPDATE SET doc = excluded.doc
        `)
        .run(collectionName, String(nextDoc._id), serializeDocument(nextDoc)),
    );
    return nextDoc;
  }

  function removeDocument(collectionName, id, store) {
    const resolvedStore = resolveCollectionStore(collectionName, store);
    return runSqliteWriteWithRetry(
      () =>
        getDb(resolvedStore)
          .prepare('DELETE FROM documents WHERE collection_name = ? AND id = ?')
          .run(collectionName, String(id)).changes,
    );
  }

  return {
    kind: 'sqlite',
    loadCollectionDocs,
    loadCollectionDocById,
    loadCollectionDocsWithQuery,
    loadCollectionDocIdsWithQuery,
    loadCollectionDocByIdProjected,
    countCollectionDocsWithQuery,
    writeDocument,
    removeDocument,
    runWriteWithRetry: runSqliteWriteWithRetry,
    runInTransaction,
  };
}

export function createSqliteSyncDocumentBackend() {
  function readDocumentByIdSync(store, collectionName, id) {
    const normalizedCollectionName = String(collectionName || '').trim();
    const normalizedId = String(id || '').trim();
    if (!normalizedCollectionName || !normalizedId) return null;
    const row = getDb(resolveCollectionStore(normalizedCollectionName, store))
      .prepare('SELECT doc FROM documents WHERE collection_name = ? AND id = ? LIMIT 1')
      .get(normalizedCollectionName, normalizedId);
    if (!row || !row.doc) return null;
    try {
      return deserializeDocument(String(row.doc || ''));
    } catch (_error) {
      return null;
    }
  }

  function writeDocumentSync(store, collectionName, doc) {
    const normalizedCollectionName = String(collectionName || '').trim();
    if (!normalizedCollectionName || !doc || !doc._id) return false;
    getDb(resolveCollectionStore(normalizedCollectionName, store))
      .prepare(
        `INSERT INTO documents (collection_name, id, doc)
         VALUES (?, ?, ?)
         ON CONFLICT(collection_name, id)
         DO UPDATE SET doc = excluded.doc`,
      )
      .run(normalizedCollectionName, String(doc._id || ''), serializeDocument(doc));
    return true;
  }

  function deleteDocumentByIdSync(store, collectionName, id) {
    const normalizedCollectionName = String(collectionName || '').trim();
    const normalizedId = String(id || '').trim();
    if (!normalizedCollectionName || !normalizedId) return false;
    getDb(resolveCollectionStore(normalizedCollectionName, store))
      .prepare('DELETE FROM documents WHERE collection_name = ? AND id = ?')
      .run(normalizedCollectionName, normalizedId);
    return true;
  }

  return {
    kind: 'sqlite',
    readDocumentByIdSync,
    writeDocumentSync,
    deleteDocumentByIdSync,
  };
}
