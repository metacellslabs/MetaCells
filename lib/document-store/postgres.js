import { AsyncLocalStorage } from 'node:async_hooks';

import {
  decodeFromStorage,
  getPostgresPool,
  resolveCollectionStore,
  serializeDocument,
} from '../db.js';

const transactionStorage = new AsyncLocalStorage();

function getQueryTarget() {
  return transactionStorage.getStore() || getPostgresPool();
}

function tableNameForStore(store) {
  return resolveCollectionStore('', store) === 'runtime'
    ? 'documents_runtime'
    : 'documents_state';
}

function hydrateDocument(value) {
  if (!value || typeof value !== 'object') return null;
  return decodeFromStorage(value);
}

function getPathSegments(pathSpec) {
  return String(pathSpec || '')
    .split('.')
    .map((part) => part.trim())
    .filter(Boolean);
}

function pgPathLiteral(pathSpec, suffix = []) {
  const segments = getPathSegments(pathSpec).concat(suffix);
  return `{${segments.map((segment) => String(segment).replace(/"/g, '\\"')).join(',')}}`;
}

function buildJsonTextExpression(pathSpec) {
  const basePath = pgPathLiteral(pathSpec);
  const datePath = pgPathLiteral(pathSpec, ['__metacellsDate']);
  return `COALESCE(doc #>> '${datePath}', doc #>> '${basePath}')`;
}

function buildJsonValueExpression(pathSpec) {
  return `doc #> '${pgPathLiteral(pathSpec)}'`;
}

function buildJsonNumberExpression(pathSpec) {
  const valueExpr = buildJsonValueExpression(pathSpec);
  const textExpr = buildJsonTextExpression(pathSpec);
  return `CASE WHEN jsonb_typeof(${valueExpr}) = 'number' THEN (${textExpr})::numeric END`;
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

function isScalarComparableValue(value) {
  return (
    value == null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  );
}

function normalizeComparableValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value == null) return null;
  return String(value);
}

function normalizeNumericComparableValue(value) {
  return Number(value);
}

function buildSimpleWhereClause(query, startIndex = 2) {
  const selector = query && typeof query === 'object' ? query : {};
  const clauses = [];
  const params = [];
  let paramIndex = startIndex;

  for (const [key, expected] of Object.entries(selector)) {
    if (key === '$or' || key === '$and') return null;
    const expr = buildJsonTextExpression(key);
    if (!expr) return null;

    if (!isOperatorObject(expected)) {
      if (!isScalarComparableValue(expected)) return null;
      const valueExpr = typeof expected === 'number'
        ? buildJsonNumberExpression(key)
        : expr;
      if (expected == null) {
        clauses.push(`${expr} IS NULL`);
      } else {
        clauses.push(`${valueExpr} = $${paramIndex}`);
        params.push(
          typeof expected === 'number'
            ? normalizeNumericComparableValue(expected)
            : normalizeComparableValue(expected),
        );
        paramIndex += 1;
      }
      continue;
    }

    for (const [operator, operand] of Object.entries(expected)) {
      switch (operator) {
        case '$in': {
          if (!Array.isArray(operand) || !operand.length) return null;
          if (operand.some((entry) => !isScalarComparableValue(entry))) return null;
          const allNumeric = operand.every((entry) => typeof entry === 'number');
          const anyNumeric = operand.some((entry) => typeof entry === 'number');
          if (anyNumeric && !allNumeric) return null;
          const valueExpr = allNumeric ? buildJsonNumberExpression(key) : expr;
          const placeholders = operand.map(() => {
            const placeholder = `$${paramIndex}`;
            paramIndex += 1;
            return placeholder;
          });
          clauses.push(`${valueExpr} IN (${placeholders.join(', ')})`);
          operand.forEach((entry) => {
            params.push(
              allNumeric
                ? normalizeNumericComparableValue(entry)
                : normalizeComparableValue(entry),
            );
          });
          break;
        }
        case '$lte':
        case '$lt':
        case '$gte':
        case '$gt':
        case '$ne': {
          if (!isScalarComparableValue(operand)) return null;
          const valueExpr = typeof operand === 'number'
            ? buildJsonNumberExpression(key)
            : expr;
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
          clauses.push(`${valueExpr} ${sqlOperator} $${paramIndex}`);
          params.push(
            typeof operand === 'number'
              ? normalizeNumericComparableValue(operand)
              : normalizeComparableValue(operand),
          );
          paramIndex += 1;
          break;
        }
        case '$exists': {
          clauses.push(Boolean(operand) ? `${expr} IS NOT NULL` : `${expr} IS NULL`);
          break;
        }
        case '$startsWith': {
          if (!isScalarComparableValue(operand)) return null;
          clauses.push(`${expr} LIKE $${paramIndex} ESCAPE '\\'`);
          params.push(`${normalizeComparableValue(operand).replace(/([%_\\])/g, '\\$1')}%`);
          paramIndex += 1;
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
    nextParamIndex: paramIndex,
  };
}

function buildSimpleOrderClause(sortSpec = {}) {
  const clauses = [];
  for (const [key, direction] of Object.entries(sortSpec || {})) {
    const expr = buildJsonTextExpression(key);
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
  const params = where.params.slice();
  let nextParamIndex = where.nextParamIndex;
  let limitSql = '';
  let offsetSql = '';
  if (opts && Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0) {
    limitSql = ` LIMIT $${nextParamIndex}`;
    params.push(Math.floor(Number(opts.limit)));
    nextParamIndex += 1;
  }
  if (opts && Number.isFinite(Number(opts.skip)) && Number(opts.skip) > 0) {
    offsetSql = ` OFFSET $${nextParamIndex}`;
    params.push(Math.floor(Number(opts.skip)));
  }
  return {
    whereSql: where.whereSql,
    params,
    orderSql,
    limitSql,
    offsetSql,
  };
}

export function createPostgresCollectionBackend(helpers) {
  const {
    applyProjection,
    applySort,
    cloneValue,
    matchesQuery,
  } = helpers || {};

  async function loadCollectionDocs(collectionName, store) {
    const tableName = tableNameForStore(store);
    const result = await getQueryTarget().query(
      `SELECT doc FROM ${tableName} WHERE collection_name = $1`,
      [collectionName],
    );
    return result.rows.map((row) => hydrateDocument(row.doc)).filter(Boolean);
  }

  async function loadCollectionDocById(collectionName, id, store) {
    const tableName = tableNameForStore(store);
    const result = await getQueryTarget().query(
      `SELECT doc FROM ${tableName} WHERE collection_name = $1 AND id = $2 LIMIT 1`,
      [collectionName, String(id)],
    );
    return hydrateDocument(result.rows[0] && result.rows[0].doc);
  }

  async function loadCollectionDocsWithQuery(collectionName, query, opts = {}, store) {
    if (query && typeof query === 'object' && (query.$or || query.$and)) {
      const docs = await loadCollectionDocs(collectionName, store);
      const filtered = docs.filter((doc) => matchesQuery(doc, query));
      const sorted = applySort(filtered, opts.sort || {});
      const skipped = opts.skip ? sorted.slice(opts.skip) : sorted;
      const limited = opts.limit ? skipped.slice(0, opts.limit) : skipped;
      return limited.map((doc) => applyProjection(doc, opts.fields));
    }
    if (opts && opts.sort && Object.keys(opts.sort).length) {
      const where = buildSimpleWhereClause(query);
      if (!where) return null;
      const tableName = tableNameForStore(store);
      const result = await getQueryTarget().query(
        `SELECT doc FROM ${tableName} WHERE collection_name = $1${where.whereSql}`,
        [collectionName, ...where.params],
      );
      const docs = result.rows.map((row) => hydrateDocument(row.doc)).filter(Boolean);
      const sorted = applySort(docs, opts.sort || {});
      const skipped = opts.skip ? sorted.slice(opts.skip) : sorted;
      const limited = opts.limit ? skipped.slice(0, opts.limit) : skipped;
      return limited.map((doc) => applyProjection(doc, opts.fields));
    }
    const parts = buildQueryParts(query, opts);
    if (!parts) return null;
    const tableName = tableNameForStore(store);
    const result = await getQueryTarget().query(
      `SELECT doc FROM ${tableName} WHERE collection_name = $1${parts.whereSql}${parts.orderSql}${parts.limitSql}${parts.offsetSql}`,
      [collectionName, ...parts.params],
    );
    return result.rows.map((row) => hydrateDocument(row.doc)).filter(Boolean);
  }

  async function loadCollectionDocIdsWithQuery(collectionName, query, opts = {}, store) {
    const docs = await loadCollectionDocsWithQuery(collectionName, query, opts, store);
    if (!docs) return null;
    return docs.map((doc) => String(doc && doc._id ? doc._id : '')).filter(Boolean);
  }

  async function loadCollectionDocByIdProjected(collectionName, id, fields, store) {
    const doc = await loadCollectionDocById(collectionName, id, store);
    return doc ? applyProjection(doc, fields) : null;
  }

  async function countCollectionDocsWithQuery(collectionName, query, store) {
    const parts = buildQueryParts(query);
    if (!parts) return null;
    const tableName = tableNameForStore(store);
    const result = await getQueryTarget().query(
      `SELECT COUNT(1) AS count FROM ${tableName} WHERE collection_name = $1${parts.whereSql}`,
      [collectionName, ...parts.params],
    );
    return Number(result.rows[0] && result.rows[0].count) || 0;
  }

  async function writeDocument(collectionName, doc, store) {
    const nextDoc = cloneValue(doc);
    const tableName = tableNameForStore(store);
    await getQueryTarget().query(
      `INSERT INTO ${tableName} (collection_name, id, doc, updated_at)
       VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (collection_name, id)
       DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()`,
      [collectionName, String(nextDoc._id), serializeDocument(nextDoc)],
    );
    return nextDoc;
  }

  async function removeDocument(collectionName, id, store) {
    const tableName = tableNameForStore(store);
    const result = await getQueryTarget().query(
      `DELETE FROM ${tableName} WHERE collection_name = $1 AND id = $2`,
      [collectionName, String(id)],
    );
    return Number(result.rowCount) || 0;
  }

  async function runWriteWithRetry(fn) {
    return fn();
  }

  async function runInTransaction(fn, _mode, _store) {
    const activeClient = transactionStorage.getStore();
    if (activeClient) {
      return fn(activeClient);
    }
    const pool = getPostgresPool();
    const client = await pool.connect();
    try {
      return await transactionStorage.run(client, async () => {
        await client.query('BEGIN');
        try {
          const result = await fn(client);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // Ignore rollback failure from an already-broken transaction.
          }
          throw error;
        }
      });
    } catch (error) {
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    kind: 'postgres',
    loadCollectionDocs,
    loadCollectionDocById,
    loadCollectionDocsWithQuery,
    loadCollectionDocIdsWithQuery,
    loadCollectionDocByIdProjected,
    countCollectionDocsWithQuery,
    writeDocument,
    removeDocument,
    runWriteWithRetry,
    runInTransaction,
  };
}
