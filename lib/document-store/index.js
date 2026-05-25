import { createPostgresCollectionBackend } from './postgres.js';

export function createCollectionBackend(kind, helpers) {
  const normalizedKind = String(kind || '').trim().toLowerCase() || 'postgres';
  if (normalizedKind === 'postgres') {
    return createPostgresCollectionBackend(helpers);
  }
  throw new Error(
    `Collection backend "${normalizedKind}" is not implemented. Add a document-store adapter before using this database backend.`,
  );
}

export function createSyncDocumentBackend(kind) {
  const normalizedKind = String(kind || '').trim().toLowerCase() || 'postgres';
  return {
    kind: normalizedKind,
    readDocumentByIdSync() {
      return null;
    },
    writeDocumentSync() {
      return false;
    },
    deleteDocumentByIdSync() {
      return false;
    },
  };
}
