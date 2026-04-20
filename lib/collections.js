import {
  decodeFromStorage,
  deserializeDocument,
  getDb,
  resolveCollectionStore,
  runInTransaction,
  serializeDocument,
} from './db.js';

const SQLITE_LOCK_RETRY_ATTEMPTS = 12;
const SQLITE_LOCK_RETRY_DELAY_MS = 25;

function getCryptoApi() {
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    return globalThis.crypto;
  }
  throw new Error('Secure random generator unavailable');
}

function randomId() {
  const bytes = new Uint8Array(12);
  getCryptoApi().getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

function isDeepEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!isDeepEqual(left[index], right[index])) return false;
    }
    return true;
  }
  if (
    !left ||
    !right ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return false;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index];
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (!isDeepEqual(left[key], right[key])) return false;
  }
  return true;
}

function normalizeSelector(query) {
  if (query == null) return {};
  if (typeof query === 'string') return { _id: query };
  return query;
}

function getDirectIdFromSelector(query) {
  const selector = normalizeSelector(query);
  if (
    !selector ||
    typeof selector !== 'object' ||
    !Object.prototype.hasOwnProperty.call(selector, '_id')
  ) {
    return null;
  }
  const value = selector._id;
  if (value == null || isOperatorObject(value) || typeof value === 'object') {
    return null;
  }
  return String(value);
}

function cloneValue(value) {
  return structuredClone(value);
}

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

function getPathSegments(pathSpec) {
  return String(pathSpec || '')
    .split('.')
    .filter(Boolean);
}

function getValueByPath(doc, pathSpec) {
  const segments = getPathSegments(pathSpec);
  let current = doc;
  for (let index = 0; index < segments.length; index += 1) {
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    current = current[segments[index]];
  }
  return current;
}

function setValueByPath(doc, pathSpec, value) {
  const segments = getPathSegments(pathSpec);
  if (!segments.length) return;
  let current = doc;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const key = segments[index];
    if (!current[key] || typeof current[key] !== 'object' || Array.isArray(current[key])) {
      current[key] = {};
    }
    current = current[key];
  }
  current[segments[segments.length - 1]] = value;
}

function unsetValueByPath(doc, pathSpec) {
  const segments = getPathSegments(pathSpec);
  if (!segments.length) return;
  let current = doc;
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (current == null || typeof current !== 'object') {
      return;
    }
    current = current[segments[index]];
  }
  if (current && typeof current === 'object') {
    delete current[segments[segments.length - 1]];
  }
}

function isOperatorObject(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    Object.keys(value).some((key) => key.startsWith('$'))
  );
}

function compareValues(left, right) {
  const normalize = (value) => {
    if (value instanceof Date) return value.getTime();
    return value;
  };
  const a = normalize(left);
  const b = normalize(right);
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return a < b ? -1 : 1;
}

function matchesCondition(value, condition) {
  if (!isOperatorObject(condition)) {
    return isDeepEqual(value, condition);
  }

  return Object.entries(condition).every(([operator, expected]) => {
    switch (operator) {
      case '$in':
        if (!Array.isArray(expected)) return false;
        if (Array.isArray(value)) {
          return value.some((entry) =>
            expected.some((candidate) => isDeepEqual(entry, candidate)),
          );
        }
        return expected.some((candidate) => isDeepEqual(value, candidate));
      case '$lte':
        return compareValues(value, expected) <= 0;
      case '$lt':
        return compareValues(value, expected) < 0;
      case '$gte':
        return compareValues(value, expected) >= 0;
      case '$gt':
        return compareValues(value, expected) > 0;
      case '$ne':
        return !isDeepEqual(value, expected);
      case '$exists':
        return Boolean(expected) ? value !== undefined : value === undefined;
      default:
        throw new Error(`Unsupported query operator: ${operator}`);
    }
  });
}

function matchesQuery(doc, query) {
  const selector = normalizeSelector(query);
  return Object.entries(selector).every(([key, expected]) => {
    if (key === '$or') {
      return Array.isArray(expected) && expected.some((entry) => matchesQuery(doc, entry));
    }
    if (key === '$and') {
      return Array.isArray(expected) && expected.every((entry) => matchesQuery(doc, entry));
    }
    return matchesCondition(getValueByPath(doc, key), expected);
  });
}

function applyProjection(doc, fields) {
  if (!fields) return cloneValue(doc);
  const entries = Object.entries(fields);
  const includeEntries = entries.filter(([, value]) => Boolean(value));
  const excludeId = Object.prototype.hasOwnProperty.call(fields, '_id') && !fields._id;

  if (!includeEntries.length) {
    if (!excludeId) return cloneValue(doc);
    const copy = cloneValue(doc);
    delete copy._id;
    return copy;
  }

  const projected = {};
  if (!excludeId && Object.prototype.hasOwnProperty.call(doc, '_id')) {
    projected._id = cloneValue(doc._id);
  }

  includeEntries.forEach(([key]) => {
    const value = getValueByPath(doc, key);
    if (value !== undefined) {
      setValueByPath(projected, key, cloneValue(value));
    }
  });
  return projected;
}

function getIncludeProjectionEntries(fields) {
  if (!fields || typeof fields !== 'object') return null;
  const entries = Object.entries(fields);
  const includeEntries = entries.filter(
    ([key, value]) => key !== '_id' && Boolean(value),
  );
  if (!includeEntries.length) return null;
  return {
    includeEntries,
    excludeId: Object.prototype.hasOwnProperty.call(fields, '_id') && !fields._id,
  };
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

function applySort(docs, sortSpec = {}) {
  const sortEntries = Object.entries(sortSpec);
  if (!sortEntries.length) return docs;

  return docs.sort((left, right) => {
    for (let index = 0; index < sortEntries.length; index += 1) {
      const [key, direction] = sortEntries[index];
      const comparison = compareValues(getValueByPath(left, key), getValueByPath(right, key));
      if (comparison !== 0) {
        return direction < 0 ? -comparison : comparison;
      }
    }
    return 0;
  });
}

function buildUpsertDocument(query) {
  const selector = normalizeSelector(query);
  const doc = {};
  Object.entries(selector).forEach(([key, value]) => {
    if (key.startsWith('$') || isOperatorObject(value)) return;
    setValueByPath(doc, key, cloneValue(value));
  });
  if (!doc._id) {
    doc._id = randomId();
  }
  return doc;
}

function applyUpdateOperators(targetDoc, update, { isUpsert = false } = {}) {
  const nextDoc = cloneValue(targetDoc);
  const hasOperators = Object.keys(update || {}).some((key) => key.startsWith('$'));

  if (!hasOperators) {
    const replacement = cloneValue(update || {});
    if (!replacement._id) {
      replacement._id = nextDoc._id || randomId();
    }
    return replacement;
  }

  Object.entries(update || {}).forEach(([operator, payload]) => {
    switch (operator) {
      case '$set':
        Object.entries(payload || {}).forEach(([key, value]) => {
          setValueByPath(nextDoc, key, cloneValue(value));
        });
        break;
      case '$unset':
        Object.keys(payload || {}).forEach((key) => {
          unsetValueByPath(nextDoc, key);
        });
        break;
      case '$inc':
        Object.entries(payload || {}).forEach(([key, value]) => {
          const current = getValueByPath(nextDoc, key);
          const base = typeof current === 'number' ? current : 0;
          setValueByPath(nextDoc, key, base + Number(value || 0));
        });
        break;
      case '$setOnInsert':
        if (isUpsert) {
          Object.entries(payload || {}).forEach(([key, value]) => {
            setValueByPath(nextDoc, key, cloneValue(value));
          });
        }
        break;
      default:
        throw new Error(`Unsupported update operator: ${operator}`);
    }
  });

  if (!nextDoc._id) {
    nextDoc._id = randomId();
  }
  return nextDoc;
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
  if (!nextDoc._id) nextDoc._id = randomId();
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

class SqliteCursor {
  constructor(collectionName, query, opts, store) {
    this._collectionName = collectionName;
    this._store = resolveCollectionStore(collectionName, store);
    this._query = normalizeSelector(query);
    this._opts = { ...(opts || {}) };
  }

  _resolveDocuments() {
    let docs = loadCollectionDocsWithQuery(
      this._collectionName,
      this._query,
      this._opts,
      this._store,
    );
    if (!docs) {
      docs = loadCollectionDocs(this._collectionName, this._store).filter((doc) =>
        matchesQuery(doc, this._query),
      );
      docs = applySort(docs, this._opts.sort || {});
      if (this._opts.skip) {
        docs = docs.slice(this._opts.skip);
      }
      if (this._opts.limit) {
        docs = docs.slice(0, this._opts.limit);
      }
    }
    return docs.map((doc) => applyProjection(doc, this._opts.fields));
  }

  async fetchAsync() {
    return this._resolveDocuments();
  }

  async countAsync() {
    const counted = countCollectionDocsWithQuery(
      this._collectionName,
      this._query,
      this._store,
    );
    if (counted != null) return counted;
    return loadCollectionDocs(this._collectionName, this._store).filter((doc) =>
      matchesQuery(doc, this._query),
    ).length;
  }

  async forEachAsync(fn) {
    const docs = this._resolveDocuments();
    for (const doc of docs) {
      await fn(doc);
    }
  }

  sort(spec) {
    this._opts.sort = spec;
    return this;
  }

  limit(n) {
    this._opts.limit = n;
    return this;
  }
}

class RawCollection {
  constructor(collectionName, store) {
    this._collectionName = collectionName;
    this._store = resolveCollectionStore(collectionName, store);
  }

  async findOneAndUpdate(query, update, options = {}) {
    return runSqliteWriteWithRetry(() =>
      runInTransaction(() => {
        const selector = normalizeSelector(query);
        const directId = getDirectIdFromSelector(selector);
        let currentDoc = null;
        if (directId) {
          const candidate = loadCollectionDocById(
            this._collectionName,
            directId,
            this._store,
          );
          currentDoc =
            candidate && matchesQuery(candidate, selector) ? candidate : null;
        } else {
          let docs = loadCollectionDocsWithQuery(
            this._collectionName,
            selector,
            {
              sort: options.sort || {},
              limit: 1,
            },
            this._store,
          );
          if (!docs) {
            docs = loadCollectionDocs(this._collectionName, this._store).filter((doc) =>
              matchesQuery(doc, selector),
            );
            docs = applySort(docs, options.sort || {});
          }
          currentDoc = docs[0] || null;
        }

        if (!currentDoc) {
          if (!options.upsert) {
            return { value: null };
          }
          const inserted = writeDocument(
            this._collectionName,
            applyUpdateOperators(buildUpsertDocument(selector), update, { isUpsert: true }),
            this._store,
          );
          return { value: cloneValue(inserted) };
        }

        const updatedDoc = writeDocument(
          this._collectionName,
          applyUpdateOperators(currentDoc, update),
          this._store,
        );

        if (options.returnDocument === 'before') {
          return { value: cloneValue(currentDoc) };
        }
        return { value: cloneValue(updatedDoc) };
      }, 'IMMEDIATE', this._store),
    );
  }
}

export class Collection {
  constructor(name, options = {}) {
    this._name = name;
    this._store = resolveCollectionStore(name, options.store);
  }

  async findOneAsync(query, opts) {
    const selector = normalizeSelector(query);
    const selectorKeys = Object.keys(selector);
    if (
      selectorKeys.length === 1 &&
      selectorKeys[0] === '_id' &&
      !isOperatorObject(selector._id)
    ) {
      const doc =
        loadCollectionDocByIdProjected(
          this._name,
          selector._id,
          opts && opts.fields,
          this._store,
        ) ||
        loadCollectionDocById(this._name, selector._id, this._store);
      return doc ? applyProjection(doc, opts && opts.fields) : null;
    }
    const docs =
      loadCollectionDocsWithQuery(this._name, selector, {
        ...(opts || {}),
        limit: 1,
      }, this._store) ||
      loadCollectionDocs(this._name, this._store).filter((doc) => matchesQuery(doc, selector));
    return docs.length ? applyProjection(docs[0], opts && opts.fields) : null;
  }

  async insertAsync(doc) {
    const nextDoc = cloneValue(doc || {});
    if (!nextDoc._id) nextDoc._id = randomId();
    runSqliteWriteWithRetry(() => {
      writeDocument(this._name, nextDoc, this._store);
    });
    return nextDoc._id;
  }

  async updateAsync(query, update, opts = {}) {
    return runSqliteWriteWithRetry(() =>
      runInTransaction(() => {
        const selector = normalizeSelector(query);
        const directId = !opts.multi ? getDirectIdFromSelector(selector) : null;
        let matchedDocs = [];
        if (directId) {
          const candidate = loadCollectionDocById(this._name, directId, this._store);
          matchedDocs = candidate && matchesQuery(candidate, selector) ? [candidate] : [];
        } else {
          matchedDocs = loadCollectionDocsWithQuery(
            this._name,
            selector,
            {},
            this._store,
          );
          if (!matchedDocs) {
            matchedDocs = loadCollectionDocs(this._name, this._store).filter((doc) =>
              matchesQuery(doc, selector),
            );
          }
        }

        if (!matchedDocs.length) {
          if (!opts.upsert) {
            return 0;
          }
          writeDocument(
            this._name,
            applyUpdateOperators(buildUpsertDocument(selector), update, { isUpsert: true }),
            this._store,
          );
          return 1;
        }

        const docsToUpdate = opts.multi ? matchedDocs : matchedDocs.slice(0, 1);
        docsToUpdate.forEach((doc) => {
          writeDocument(this._name, applyUpdateOperators(doc, update), this._store);
        });
        return docsToUpdate.length;
      }, 'IMMEDIATE', this._store),
    );
  }

  async upsertAsync(query, update) {
    return this.rawCollection().findOneAndUpdate(query, update, {
      upsert: true,
      returnDocument: 'after',
    });
  }

  async removeAsync(query) {
    return runSqliteWriteWithRetry(() =>
      runInTransaction(() => {
        const selector = normalizeSelector(query);
        const directId = getDirectIdFromSelector(selector);
        let docIds = [];
        if (directId) {
          const candidate = loadCollectionDocById(this._name, directId, this._store);
          docIds = candidate && matchesQuery(candidate, selector) ? [candidate._id] : [];
        } else {
          docIds = loadCollectionDocIdsWithQuery(
            this._name,
            selector,
            {},
            this._store,
          );
          if (!docIds) {
            docIds = loadCollectionDocs(this._name, this._store)
              .filter((doc) => matchesQuery(doc, selector))
              .map((doc) => doc._id);
          }
        }
        docIds.forEach((docId) => {
          removeDocument(this._name, docId, this._store);
        });
        return docIds.length;
      }, 'IMMEDIATE', this._store),
    );
  }

  find(query, opts) {
    return new SqliteCursor(this._name, query, opts || {}, this._store);
  }

  rawCollection() {
    return new RawCollection(this._name, this._store);
  }
}
