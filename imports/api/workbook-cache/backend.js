import {
  deserializeDocument,
  getDb,
  serializeDocument,
} from '../../../lib/db.js';

function safeGetDb(store) {
  try {
    return getDb(store);
  } catch (_error) {
    return null;
  }
}

export function createRuntimeDbWorkbookCacheBackend() {
  return {
    kind: 'runtime-db',
    readEntryByIdSync(entryId) {
      const db = safeGetDb('runtime');
      if (!db || !entryId) return null;
      const row = db
        .prepare(
          `SELECT doc
           FROM documents
           WHERE collection_name = ? AND id = ?
           LIMIT 1`,
        )
        .get('workbook_cache_entries', String(entryId || ''));
      if (!row || !row.doc) return null;
      try {
        return deserializeDocument(String(row.doc || ''));
      } catch (_error) {
        return null;
      }
    },
    writeEntrySync(doc) {
      const db = safeGetDb('runtime');
      if (!db || !doc || !doc._id) return false;
      const serialized = serializeDocument(doc);
      db.prepare(
        `INSERT INTO documents (collection_name, id, doc)
         VALUES (?, ?, ?)
         ON CONFLICT(collection_name, id)
         DO UPDATE SET doc = excluded.doc`,
      ).run('workbook_cache_entries', String(doc._id || ''), serialized);
      return true;
    },
    deleteEntryByIdSync(entryId) {
      const db = safeGetDb('runtime');
      if (!db || !entryId) return false;
      db.prepare(
        `DELETE FROM documents
         WHERE collection_name = ? AND id = ?`,
      ).run('workbook_cache_entries', String(entryId || ''));
      return true;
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
