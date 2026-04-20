import crypto from 'node:crypto';
import { defineModel } from '../../../lib/orm.js';
import {
  buildWorkbookCacheRef,
  parseWorkbookCacheRef,
} from './ref.js';
import {
  getWorkbookCacheBackend,
} from './backend.js';

export const WorkbookCacheEntries = defineModel('workbook_cache_entries', {
  store: 'runtime',
});

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function buildChecksum(value) {
  return crypto
    .createHash('sha256')
    .update(String(value == null ? '' : value))
    .digest('hex');
}

function buildWorkbookCacheEntryId(cacheKey, ownerId = '') {
  return crypto
    .createHash('sha256')
    .update(`${normalizeText(ownerId)}\n${normalizeText(cacheKey)}`)
    .digest('hex');
}

function readCacheEntryByIdSync(entryId) {
  const backend = getWorkbookCacheBackend();
  if (!backend || !entryId) return null;
  return backend.readEntryByIdSync(String(entryId || ''));
}

function writeCacheEntrySync(doc) {
  const backend = getWorkbookCacheBackend();
  if (!backend || !doc || !doc._id) return false;
  return backend.writeEntrySync(doc);
}

function deleteCacheEntryByIdSync(entryId) {
  const backend = getWorkbookCacheBackend();
  if (!backend || !entryId) return false;
  return backend.deleteEntryByIdSync(String(entryId || ''));
}

export { buildWorkbookCacheRef, parseWorkbookCacheRef };

export function getWorkbookCacheValueSync(cacheKey, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return undefined;
  const entryId = buildWorkbookCacheEntryId(
    normalizedCacheKey,
    normalizeText(options.ownerId || options.sheetDocumentId),
  );
  const doc = readCacheEntryByIdSync(entryId);
  if (!doc) return undefined;
  return String(doc.value == null ? '' : doc.value);
}

export function resolveWorkbookCacheRefValueSync(refValue, cacheKey = '') {
  const ref = parseWorkbookCacheRef(refValue);
  if (!ref) return undefined;
  const entryId = normalizeText(ref.entryId) || buildWorkbookCacheEntryId(cacheKey);
  if (!entryId) return undefined;
  const doc = readCacheEntryByIdSync(entryId);
  if (!doc) return undefined;
  return String(doc.value == null ? '' : doc.value);
}

export function setWorkbookCacheValueSync(cacheKey, value, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return '';
  const normalizedValue = String(value == null ? '' : value);
  const checksum = buildChecksum(normalizedValue);
  const ownerId = normalizeText(options.ownerId || options.sheetDocumentId);
  const doc = {
    _id: buildWorkbookCacheEntryId(normalizedCacheKey, ownerId),
    cacheKey: normalizedCacheKey,
    value: normalizedValue,
    size: Buffer.byteLength(normalizedValue, 'utf8'),
    checksum,
    ownerType: normalizeText(options.ownerType || 'workbook-cache'),
    ownerId,
    sheetDocumentId: normalizeText(options.sheetDocumentId),
    updatedAt: new Date(),
  };
  const wrote = writeCacheEntrySync(doc);
  if (!wrote) return '';
  return buildWorkbookCacheRef({
    entryId: doc._id,
    cacheKey: normalizedCacheKey,
    size: doc.size,
    checksum,
    updatedAt: doc.updatedAt.toISOString(),
  });
}

export function removeWorkbookCacheValueSync(cacheKey, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return false;
  const entryId = buildWorkbookCacheEntryId(
    normalizedCacheKey,
    normalizeText(options.ownerId || options.sheetDocumentId),
  );
  return deleteCacheEntryByIdSync(entryId);
}

export function externalizeWorkbookCacheEntries(workbookValue, options = {}) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const nextCaches = {};
  Object.keys(caches).forEach((cacheKey) => {
    const rawValue = caches[cacheKey];
    const existingRef = parseWorkbookCacheRef(rawValue);
    if (existingRef) {
      nextCaches[cacheKey] = buildWorkbookCacheRef(existingRef);
      return;
    }
    const ref = setWorkbookCacheValueSync(cacheKey, rawValue, {
      ownerType: normalizeText(options.ownerType || 'workbook-cache'),
      ownerId: normalizeText(options.ownerId || options.sheetDocumentId),
      sheetDocumentId: normalizeText(options.sheetDocumentId),
    });
    nextCaches[cacheKey] = ref || String(rawValue == null ? '' : rawValue);
  });
  return {
    ...workbook,
    caches: nextCaches,
  };
}

export function hydrateWorkbookCacheEntriesSync(workbookValue) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const nextCaches = {};
  Object.keys(caches).forEach((cacheKey) => {
    const rawValue = caches[cacheKey];
    if (!parseWorkbookCacheRef(rawValue)) {
      nextCaches[cacheKey] = String(rawValue == null ? '' : rawValue);
      return;
    }
    const resolvedValue = resolveWorkbookCacheRefValueSync(rawValue, cacheKey);
    if (resolvedValue !== undefined) {
      nextCaches[cacheKey] = resolvedValue;
    }
  });
  return {
    ...workbook,
    caches: nextCaches,
  };
}

export function collectWorkbookInlineCacheEntries(workbookValue, options = {}) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const limit = Math.max(1, parseInt(options.limit, 10) || 100);
  const entries = [];
  Object.keys(caches).forEach((cacheKey) => {
    if (entries.length >= limit) return;
    if (parseWorkbookCacheRef(caches[cacheKey])) return;
    const value = String(caches[cacheKey] == null ? '' : caches[cacheKey]);
    entries.push({
      cacheKey: String(cacheKey || ''),
      inlineValueSize: Buffer.byteLength(value, 'utf8'),
    });
  });
  return entries;
}

export function assertWorkbookHasNoInlineCacheEntries(
  workbookValue,
  options = {},
) {
  const entries = collectWorkbookInlineCacheEntries(workbookValue, {
    limit: Math.max(1, parseInt(options.limit, 10) || 10),
  });
  if (!entries.length) return;
  const label = normalizeText(options.label || 'workbook') || 'workbook';
  const summary = entries
    .map((entry) => `${entry.cacheKey}(${entry.inlineValueSize}b)`)
    .join(', ');
  throw new Error(
    `[workbook-cache] inline cache entries detected in ${label}: ${summary}`,
  );
}
