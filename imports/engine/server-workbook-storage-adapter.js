import {
  WorkbookStorageAdapter as BaseWorkbookStorageAdapter,
  createEmptyWorkbook,
} from './workbook-storage-adapter.js';
import {
  removeWorkbookCacheValueSync,
  resolveWorkbookCacheRefValueSync,
  setWorkbookCacheValueSync,
} from '../api/workbook-cache/index.js';

function buildServerWorkbookStorageOptions(options = {}) {
  const source = options && typeof options === 'object' ? options : {};
  return {
    ...source,
    resolveCacheRefSync:
      typeof source.resolveCacheRefSync === 'function'
        ? source.resolveCacheRefSync
        : (refValue, cacheKey) =>
            resolveWorkbookCacheRefValueSync(refValue, cacheKey),
    externalizeCacheValueSync:
      typeof source.externalizeCacheValueSync === 'function'
        ? source.externalizeCacheValueSync
        : (cacheKey, value, storageOptions) =>
            setWorkbookCacheValueSync(cacheKey, value, {
              ownerType: String(
                (storageOptions && storageOptions.cacheOwnerType) ||
                  'workbook-cache',
              ),
              ownerId: String(
                (storageOptions && storageOptions.cacheOwnerId) || '',
              ),
              sheetDocumentId: String(
                (storageOptions && storageOptions.sheetDocumentId) || '',
              ),
            }),
    removeExternalCacheValueSync:
      typeof source.removeExternalCacheValueSync === 'function'
        ? source.removeExternalCacheValueSync
        : (cacheKey, storageOptions) =>
            removeWorkbookCacheValueSync(cacheKey, {
              ownerId: String(
                (storageOptions && storageOptions.cacheOwnerId) || '',
              ),
              sheetDocumentId: String(
                (storageOptions && storageOptions.sheetDocumentId) || '',
              ),
            }),
  };
}

export class WorkbookStorageAdapter extends BaseWorkbookStorageAdapter {
  constructor(workbook, options = {}) {
    super(workbook, buildServerWorkbookStorageOptions(options));
  }
}

export { createEmptyWorkbook };
