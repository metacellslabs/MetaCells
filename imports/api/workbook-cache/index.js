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

export function isInvalidWorkbookCacheValue(value) {
  if (value && typeof value === 'object') return true;
  const normalized = String(value == null ? '' : value).trim();
  return (
    normalized === '[object Object]' ||
    normalized === '[object Promise]' ||
    normalized === '[object AsyncFunction]' ||
    normalized === '[object Function]'
  );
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

async function readCacheEntryByIdAsync(entryId) {
  if (!entryId) return null;
  return WorkbookCacheEntries.findByIdAsync(String(entryId || ''));
}

async function writeCacheEntryAsync(doc) {
  if (!doc || !doc._id) return false;
  await WorkbookCacheEntries.updateAsync(
    { _id: String(doc._id || '') },
    { $set: doc },
    { upsert: true },
  );
  return true;
}

async function deleteCacheEntryByIdAsync(entryId) {
  if (!entryId) return false;
  await WorkbookCacheEntries.removeAsync({ _id: String(entryId || '') });
  return true;
}

export function getWorkbookCacheValueSync(cacheKey, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return undefined;
  const entryId = buildWorkbookCacheEntryId(
    normalizedCacheKey,
    normalizeText(options.ownerId || options.sheetDocumentId),
  );
  const doc = readCacheEntryByIdSync(entryId);
  if (!doc) return undefined;
  if (isInvalidWorkbookCacheValue(doc.value)) return undefined;
  return String(doc.value == null ? '' : doc.value);
}

export async function getWorkbookCacheValueAsync(cacheKey, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return undefined;
  const entryId = buildWorkbookCacheEntryId(
    normalizedCacheKey,
    normalizeText(options.ownerId || options.sheetDocumentId),
  );
  const doc = await readCacheEntryByIdAsync(entryId);
  if (!doc) return undefined;
  if (isInvalidWorkbookCacheValue(doc.value)) return undefined;
  return String(doc.value == null ? '' : doc.value);
}

export function resolveWorkbookCacheRefValueSync(refValue, cacheKey = '') {
  const ref = parseWorkbookCacheRef(refValue);
  if (!ref) return undefined;
  const entryId = normalizeText(ref.entryId) || buildWorkbookCacheEntryId(cacheKey);
  if (!entryId) return undefined;
  const doc = readCacheEntryByIdSync(entryId);
  if (!doc) return undefined;
  if (isInvalidWorkbookCacheValue(doc.value)) return undefined;
  return String(doc.value == null ? '' : doc.value);
}

export async function resolveWorkbookCacheRefValueAsync(refValue, cacheKey = '') {
  const ref = parseWorkbookCacheRef(refValue);
  if (!ref) return undefined;
  const entryId = normalizeText(ref.entryId) || buildWorkbookCacheEntryId(cacheKey);
  if (!entryId) return undefined;
  const doc = await readCacheEntryByIdAsync(entryId);
  if (!doc) return undefined;
  if (isInvalidWorkbookCacheValue(doc.value)) return undefined;
  return String(doc.value == null ? '' : doc.value);
}

export function setWorkbookCacheValueSync(cacheKey, value, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return '';
  if (isInvalidWorkbookCacheValue(value)) return '';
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

export async function setWorkbookCacheValueAsync(cacheKey, value, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return '';
  if (isInvalidWorkbookCacheValue(value)) return '';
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
  const wrote = await writeCacheEntryAsync(doc);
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

export async function removeWorkbookCacheValueAsync(cacheKey, options = {}) {
  const normalizedCacheKey = normalizeText(cacheKey);
  if (!normalizedCacheKey) return false;
  const entryId = buildWorkbookCacheEntryId(
    normalizedCacheKey,
    normalizeText(options.ownerId || options.sheetDocumentId),
  );
  return deleteCacheEntryByIdAsync(entryId);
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
    if (isInvalidWorkbookCacheValue(rawValue)) return;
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

export async function externalizeWorkbookCacheEntriesAsync(workbookValue, options = {}) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const nextCaches = {};
  for (const cacheKey of Object.keys(caches)) {
    const rawValue = caches[cacheKey];
    if (isInvalidWorkbookCacheValue(rawValue)) continue;
    const existingRef = parseWorkbookCacheRef(rawValue);
    if (existingRef) {
      nextCaches[cacheKey] = buildWorkbookCacheRef(existingRef);
      continue;
    }
    const ref = await setWorkbookCacheValueAsync(cacheKey, rawValue, {
      ownerType: normalizeText(options.ownerType || 'workbook-cache'),
      ownerId: normalizeText(options.ownerId || options.sheetDocumentId),
      sheetDocumentId: normalizeText(options.sheetDocumentId),
    });
    nextCaches[cacheKey] = ref || String(rawValue == null ? '' : rawValue);
  }
  return {
    ...workbook,
    caches: nextCaches,
  };
}

export async function hydrateWorkbookCacheEntriesAsync(workbookValue) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const nextCaches = {};
  for (const cacheKey of Object.keys(caches)) {
    const rawValue = caches[cacheKey];
    if (isInvalidWorkbookCacheValue(rawValue)) continue;
    if (!parseWorkbookCacheRef(rawValue)) {
      nextCaches[cacheKey] = String(rawValue == null ? '' : rawValue);
      continue;
    }
    const resolvedValue = await resolveWorkbookCacheRefValueAsync(rawValue, cacheKey);
    if (resolvedValue !== undefined) {
      nextCaches[cacheKey] = resolvedValue;
    }
  }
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
    if (isInvalidWorkbookCacheValue(rawValue)) return;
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
