import { getDatabaseBackendKind } from '../../../lib/db.js';
import { createSyncDocumentBackend } from '../../../lib/document-store/index.js';

const WORKBOOK_CACHE_COLLECTION = 'workbook_cache_entries';

function createCurrentDocumentBackend() {
  return createSyncDocumentBackend(getDatabaseBackendKind());
}

export function createRuntimeDbWorkbookCacheBackend() {
  return {
    kind: 'runtime-db',
    readEntryByIdSync(entryId) {
      if (!entryId) return null;
      const documentBackend = createCurrentDocumentBackend();
      return documentBackend.readDocumentByIdSync(
        'runtime',
        WORKBOOK_CACHE_COLLECTION,
        String(entryId || ''),
      );
    },
    writeEntrySync(doc) {
      if (!doc || !doc._id) return false;
      const documentBackend = createCurrentDocumentBackend();
      return documentBackend.writeDocumentSync('runtime', WORKBOOK_CACHE_COLLECTION, doc);
    },
    deleteEntryByIdSync(entryId) {
      if (!entryId) return false;
      const documentBackend = createCurrentDocumentBackend();
      return documentBackend.deleteDocumentByIdSync(
        'runtime',
        WORKBOOK_CACHE_COLLECTION,
        String(entryId || ''),
      );
    },
  };
}

let workbookCacheBackend = createRuntimeDbWorkbookCacheBackend();

export function getWorkbookCacheBackend() {
  return workbookCacheBackend;
}

export function setWorkbookCacheBackend(backend) {
  if (
    !backend ||
    typeof backend.readEntryByIdSync !== 'function' ||
    typeof backend.writeEntrySync !== 'function' ||
    typeof backend.deleteEntryByIdSync !== 'function'
  ) {
    throw new Error('Invalid workbook cache backend');
  }
  workbookCacheBackend = backend;
  return workbookCacheBackend;
}

export function resetWorkbookCacheBackend() {
  workbookCacheBackend = createRuntimeDbWorkbookCacheBackend();
  return workbookCacheBackend;
}
