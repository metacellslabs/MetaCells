import { getDatabaseBackendKind, resolveCollectionStore } from './db.js';
import { createCollectionBackend } from './document-store/index.js';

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
      case '$startsWith':
        return String(value == null ? '' : value).startsWith(String(expected == null ? '' : expected));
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

const collectionBackendHelpers = {
  applyProjection,
  applySort,
  cloneValue,
  getIncludeProjectionEntries,
  isDeepEqual,
  isOperatorObject,
  matchesQuery,
  normalizeSelector,
  setValueByPath,
};

const collectionBackendByKind = new Map();

function getCollectionBackend() {
  const kind = getDatabaseBackendKind();
  if (!collectionBackendByKind.has(kind)) {
    collectionBackendByKind.set(kind, createCollectionBackend(kind, collectionBackendHelpers));
  }
  return collectionBackendByKind.get(kind);
}

const dynamicCollectionBackend = new Proxy(
  {},
  {
    get(_target, property) {
      return getCollectionBackend()[property];
    },
  },
);

export async function runCollectionTransaction(fn, options = {}) {
  if (typeof fn !== 'function') {
    throw new Error('Collection transaction requires a callback');
  }
  const store = resolveCollectionStore('', options.store);
  return dynamicCollectionBackend.runWriteWithRetry(() =>
    dynamicCollectionBackend.runInTransaction(
      (client) => fn(client),
      'IMMEDIATE',
      store,
    ),
  );
}

class DocumentCursor {
  constructor(collectionName, query, opts, store) {
    this._collectionName = collectionName;
    this._store = resolveCollectionStore(collectionName, store);
    this._query = normalizeSelector(query);
    this._opts = { ...(opts || {}) };
    this._backend = dynamicCollectionBackend;
  }

  async _resolveDocuments() {
    let docs = await this._backend.loadCollectionDocsWithQuery(
      this._collectionName,
      this._query,
      this._opts,
      this._store,
    );
    if (!docs) {
      docs = (await this._backend.loadCollectionDocs(this._collectionName, this._store)).filter((doc) =>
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
    const counted = await this._backend.countCollectionDocsWithQuery(
      this._collectionName,
      this._query,
      this._store,
    );
    if (counted != null) return counted;
    const docs = await this._backend.loadCollectionDocs(this._collectionName, this._store);
    return docs.filter((doc) =>
      matchesQuery(doc, this._query),
    ).length;
  }

  async forEachAsync(fn) {
    const docs = await this._resolveDocuments();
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
    this._backend = dynamicCollectionBackend;
  }

  async findOneAndUpdate(query, update, options = {}) {
    return this._backend.runWriteWithRetry(() =>
      this._backend.runInTransaction(async () => {
        const selector = normalizeSelector(query);
        const directId = getDirectIdFromSelector(selector);
        let currentDoc = null;
        if (directId) {
          const candidate = await this._backend.loadCollectionDocById(
            this._collectionName,
            directId,
            this._store,
          );
          currentDoc =
            candidate && matchesQuery(candidate, selector) ? candidate : null;
        } else {
          let docs = await this._backend.loadCollectionDocsWithQuery(
            this._collectionName,
            selector,
            {
              sort: options.sort || {},
              limit: 1,
            },
            this._store,
          );
          if (!docs) {
            docs = (await this._backend.loadCollectionDocs(this._collectionName, this._store)).filter((doc) =>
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
          const inserted = await this._backend.writeDocument(
            this._collectionName,
            applyUpdateOperators(buildUpsertDocument(selector), update, { isUpsert: true }),
            this._store,
          );
          return { value: cloneValue(inserted) };
        }

        const updatedDoc = await this._backend.writeDocument(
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
    this._backend = dynamicCollectionBackend;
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
        (await this._backend.loadCollectionDocByIdProjected(
          this._name,
          selector._id,
          opts && opts.fields,
          this._store,
        )) ||
        (await this._backend.loadCollectionDocById(this._name, selector._id, this._store));
      return doc ? applyProjection(doc, opts && opts.fields) : null;
    }
    const docs =
      (await this._backend.loadCollectionDocsWithQuery(this._name, selector, {
        ...(opts || {}),
        limit: 1,
      }, this._store)) ||
      (await this._backend.loadCollectionDocs(this._name, this._store)).filter((doc) => matchesQuery(doc, selector));
    return docs.length ? applyProjection(docs[0], opts && opts.fields) : null;
  }

  async insertAsync(doc) {
    const nextDoc = cloneValue(doc || {});
    if (!nextDoc._id) nextDoc._id = randomId();
    await this._backend.runWriteWithRetry(async () => {
      await this._backend.writeDocument(this._name, nextDoc, this._store);
    });
    return nextDoc._id;
  }

  async updateAsync(query, update, opts = {}) {
    return this._backend.runWriteWithRetry(() =>
      this._backend.runInTransaction(async () => {
        const selector = normalizeSelector(query);
        const directId = !opts.multi ? getDirectIdFromSelector(selector) : null;
        let matchedDocs = [];
        if (directId) {
          const candidate = await this._backend.loadCollectionDocById(this._name, directId, this._store);
          matchedDocs = candidate && matchesQuery(candidate, selector) ? [candidate] : [];
        } else {
          matchedDocs = await this._backend.loadCollectionDocsWithQuery(
            this._name,
            selector,
            {},
            this._store,
          );
          if (!matchedDocs) {
            matchedDocs = (await this._backend.loadCollectionDocs(this._name, this._store)).filter((doc) =>
              matchesQuery(doc, selector),
            );
          }
        }

        if (!matchedDocs.length) {
          if (!opts.upsert) {
            return 0;
          }
          await this._backend.writeDocument(
            this._name,
            applyUpdateOperators(buildUpsertDocument(selector), update, { isUpsert: true }),
            this._store,
          );
          return 1;
        }

        const docsToUpdate = opts.multi ? matchedDocs : matchedDocs.slice(0, 1);
        for (const doc of docsToUpdate) {
          await this._backend.writeDocument(this._name, applyUpdateOperators(doc, update), this._store);
        }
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
    return this._backend.runWriteWithRetry(() =>
      this._backend.runInTransaction(async () => {
        const selector = normalizeSelector(query);
        const directId = getDirectIdFromSelector(selector);
        let docIds = [];
        if (directId) {
          const candidate = await this._backend.loadCollectionDocById(this._name, directId, this._store);
          docIds = candidate && matchesQuery(candidate, selector) ? [candidate._id] : [];
        } else {
          docIds = await this._backend.loadCollectionDocIdsWithQuery(
            this._name,
            selector,
            {},
            this._store,
          );
          if (!docIds) {
            docIds = (await this._backend.loadCollectionDocs(this._name, this._store))
              .filter((doc) => matchesQuery(doc, selector))
              .map((doc) => doc._id);
          }
        }
        for (const docId of docIds) {
          await this._backend.removeDocument(this._name, docId, this._store);
        }
        return docIds.length;
      }, 'IMMEDIATE', this._store),
    );
  }

  find(query, opts) {
    return new DocumentCursor(this._name, query, opts || {}, this._store);
  }

  rawCollection() {
    return new RawCollection(this._name, this._store);
  }
}
