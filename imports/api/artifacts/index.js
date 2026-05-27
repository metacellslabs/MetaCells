import { AppError } from '../../../lib/app-error.js';
import { Match, check } from '../../../lib/check.js';
import { defineModel } from '../../../lib/orm.js';
import { registerMethods } from '../../../lib/rpc.js';
import crypto from 'node:crypto';
import { shouldPreferAttachmentArtifactContent } from '../../lib/attachment-text-placeholder.js';
import {
  getArtifactBinaryStorage as getConfiguredArtifactBinaryStorage,
  resetArtifactBinaryStorage,
  setArtifactBinaryStorage,
} from './storage.js';
import {
  cloneCellRecordWithSource,
} from '../sheets/cell-record-helpers.js';

export const Artifacts = defineModel('artifacts');

export function buildArtifactPath(artifactId) {
  return `/artifacts/${encodeURIComponent(String(artifactId || ''))}`;
}

function nowDate() {
  return new Date();
}

function normalizeOwner(owner) {
  const source = owner && typeof owner === 'object' ? owner : {};
  return {
    ownerType: String(source.ownerType || '').trim(),
    ownerId: String(source.ownerId || '').trim(),
    scope: String(source.scope || '').trim(),
  };
}

function buildArtifactHash(prefix, payload) {
  return crypto
    .createHash('sha256')
    .update(`${prefix}\n${String(payload || '')}`)
    .digest('hex');
}

async function getArtifactBinaryStorage() {
  return getConfiguredArtifactBinaryStorage();
}

function sanitizeStorageFileName(fileName) {
  const raw = String(fileName || 'artifact').trim() || 'artifact';
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'artifact';
  return cleaned.slice(0, 180);
}

function normalizeSize(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

function normalizeChecksum(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(normalized) ? normalized : '';
}

function normalizeDirectUploadOwner(value) {
  const owner = normalizeOwner(value);
  return owner.ownerType || owner.ownerId || owner.scope ? owner : null;
}

async function createDirectUpload(input = {}) {
  const storage = await getArtifactBinaryStorage();
  if (!storage || typeof storage.createPresignedUpload !== 'function') {
    throw new AppError(
      'artifacts-direct-upload-unavailable',
      'Direct artifact upload requires cloud artifact storage',
    );
  }
  const source = input && typeof input === 'object' ? input : {};
  const fileName = sanitizeStorageFileName(source.fileName);
  const mimeType =
    String(source.mimeType || '').trim() || 'application/octet-stream';
  const uploadId = crypto.randomUUID();
  const storageKey = `direct-uploads/${uploadId}/${fileName}`;
  const upload = storage.createPresignedUpload({
    key: storageKey,
    mimeType,
    expiresSeconds: normalizeSize(source.expiresSeconds) || undefined,
  });
  return {
    uploadId,
    method: upload.method || 'PUT',
    url: upload.url,
    headers: upload.headers || {},
    storageKind: String(upload.storageKind || storage.kind || 'cloud-object'),
    storageKey: String(upload.storageKey || storageKey),
    expiresAt: String(upload.expiresAt || ''),
    fileName,
    mimeType,
    size: normalizeSize(source.size),
    checksumSha256: normalizeChecksum(source.checksumSha256),
  };
}

async function completeDirectUpload(input = {}) {
  const storage = await getArtifactBinaryStorage();
  if (!storage || typeof storage.headBinary !== 'function') {
    throw new AppError(
      'artifacts-direct-upload-unavailable',
      'Direct artifact upload completion requires cloud artifact storage',
    );
  }
  const source = input && typeof input === 'object' ? input : {};
  const storageKey = String(source.storageKey || '').trim();
  const uploadId = String(source.uploadId || '').trim();
  const fileName = sanitizeStorageFileName(source.fileName);
  const mimeType =
    String(source.mimeType || '').trim() || 'application/octet-stream';
  const expectedPrefix = uploadId ? `direct-uploads/${uploadId}/` : '';
  if (!storageKey || !uploadId || storageKey.indexOf(expectedPrefix) === -1) {
    throw new AppError(
      'artifacts-invalid-direct-upload',
      'Direct upload metadata is invalid',
    );
  }
  const head =
    typeof storage.headBinary === 'function'
      ? await storage.headBinary({ storageKey })
      : null;
  if (!head) {
    throw new AppError(
      'artifacts-direct-upload-missing',
      'Uploaded artifact object was not found',
    );
  }
  const declaredSize = normalizeSize(source.size);
  const observedSize = normalizeSize(head.size);
  if (declaredSize && observedSize && declaredSize !== observedSize) {
    throw new AppError(
      'artifacts-direct-upload-size-mismatch',
      'Uploaded artifact size does not match the completed upload metadata',
    );
  }
  const size = declaredSize || observedSize;
  const checksumSha256 = normalizeChecksum(source.checksumSha256);
  const hash = buildArtifactHash(
    'binary-cloud-direct',
    `${storageKey}\n${mimeType}\n${fileName}\n${size}\n${checksumSha256}`,
  );
  const existing = await Artifacts.findOneAsync({ hash, kind: 'binary' });
  if (existing) return existing;

  const doc = {
    _id: crypto.randomUUID(),
    kind: 'binary',
    mimeType,
    fileName,
    size,
    hash,
    storageKind: String(storage.kind || 'cloud-object'),
    storageKey,
    storagePath: '',
    checksumSha256,
    ...normalizeOwner(source.owner),
    createdAt: nowDate(),
  };
  await Artifacts.insertAsync(doc);
  return doc;
}

export async function createTextArtifact({
  text,
  mimeType = 'text/plain; charset=utf-8',
  fileName = '',
  owner = null,
}) {
  const value = String(text || '');
  const hash = buildArtifactHash('text', `${mimeType}\n${fileName}\n${value}`);
  const existing = await Artifacts.findOneAsync({ hash, kind: 'text' });
  if (existing) return existing;

  const doc = {
    _id: crypto.randomUUID(),
    kind: 'text',
    mimeType: String(mimeType || 'text/plain; charset=utf-8'),
    fileName: String(fileName || ''),
    size: Buffer.byteLength(value, 'utf8'),
    hash,
    text: value,
    ...normalizeOwner(owner),
    createdAt: nowDate(),
  };
  await Artifacts.insertAsync(doc);
  return doc;
}

export async function createBinaryArtifact({
  base64Data,
  mimeType = 'application/octet-stream',
  fileName = '',
  owner = null,
}) {
  const normalizedBase64 = String(base64Data || '');
  const hash = buildArtifactHash(
    'binary',
    `${mimeType}\n${fileName}\n${normalizedBase64}`,
  );
  const existing = await Artifacts.findOneAsync({ hash, kind: 'binary' });
  if (existing) return existing;

  const buffer = Buffer.from(normalizedBase64, 'base64');
  const storage = await getArtifactBinaryStorage();
  const location = await storage.writeBinary({
    key: hash,
    buffer,
    mimeType: String(mimeType || 'application/octet-stream'),
    fileName: String(fileName || ''),
  });
  const doc = {
    _id: crypto.randomUUID(),
    kind: 'binary',
    mimeType: String(mimeType || 'application/octet-stream'),
    fileName: String(fileName || ''),
    size: buffer.length,
    hash,
    storageKind: String((location && location.storageKind) || 'local-file'),
    storageKey: String((location && location.storageKey) || hash),
    storagePath: String((location && location.storagePath) || ''),
    ...normalizeOwner(owner),
    createdAt: nowDate(),
  };
  await Artifacts.insertAsync(doc);
  return doc;
}

export async function getArtifactById(artifactId) {
  if (!artifactId) return null;
  return Artifacts.findOneAsync({ _id: String(artifactId) });
}

export async function getArtifactText(artifactId) {
  const artifact = await getArtifactById(artifactId);
  if (!artifact || artifact.kind !== 'text') return '';
  return String(artifact.text || '');
}

export async function getArtifactBinary(artifactId) {
  const artifact = await getArtifactById(artifactId);
  if (!artifact || artifact.kind !== 'binary') return null;
  if (
    ['file', 'local-file', 's3', 'gcs', 'azure-blob'].includes(String(artifact.storageKind || '').trim())
  ) {
    try {
      const storage = await getArtifactBinaryStorage();
      return {
        mimeType: String(artifact.mimeType || 'application/octet-stream'),
        fileName: String(artifact.fileName || 'artifact'),
        buffer: await storage.readBinary({
          storageKey: String(artifact.storageKey || artifact.hash || ''),
          storagePath: String(artifact.storagePath || ''),
        }),
      };
    } catch (error) {
      return null;
    }
  }
  return {
    mimeType: String(artifact.mimeType || 'application/octet-stream'),
    fileName: String(artifact.fileName || 'artifact'),
    buffer: Buffer.from(String(artifact.base64Data || ''), 'base64'),
  };
}

export function parseAttachmentSourceValue(rawValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  const prefix = raw.indexOf('__ATTACHMENT__:') === 0
    ? '__ATTACHMENT__:'
    : (raw.indexOf('ATTACHMENT:') === 0 ? 'ATTACHMENT:' : '');
  if (!prefix) return null;
  try {
    const parsed = JSON.parse(raw.substring(prefix.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    return null;
  }
}

export function buildAttachmentSourceValue(payload) {
  return `__ATTACHMENT__:${JSON.stringify(payload || {})}`;
}

function normalizeAttachmentArtifactOwner(owner) {
  const source = owner && typeof owner === 'object' ? owner : {};
  return {
    ownerType: String(source.ownerType || 'workbook-cell').trim(),
    ownerId: String(source.ownerId || '').trim(),
    scope: String(source.scope || '').trim(),
  };
}

function buildWorkbookAttachmentOwner(options, sheetId, cellId, fieldName) {
  const source = options && typeof options === 'object' ? options : {};
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const normalizedFieldName = String(fieldName || '').trim().toLowerCase();
  return normalizeAttachmentArtifactOwner({
    ownerType: String(source.ownerType || 'workbook-cell').trim(),
    ownerId: [
      sheetDocumentId,
      normalizedSheetId,
      normalizedCellId,
      normalizedFieldName,
    ]
      .filter(Boolean)
      .join(':'),
    scope: String(source.scope || '').trim(),
  });
}

export async function externalizeAttachmentPayloadContent(
  payload,
  options = {},
) {
  const source = payload && typeof payload === 'object' ? payload : null;
  if (!source) return null;
  const content = String(
    Object.prototype.hasOwnProperty.call(source, 'content')
      ? source.content
      : '',
  );
  const existingArtifactId = String(source.contentArtifactId || '').trim();
  if (!content) {
    return {
      ...source,
      content: '',
      contentArtifactId: existingArtifactId,
    };
  }
  let contentArtifactId = existingArtifactId;
  if (!contentArtifactId) {
    const owner = normalizeAttachmentArtifactOwner(options.owner);
    const textArtifact = await createTextArtifact({
      text: content,
      mimeType:
        String(options.mimeType || source.mimeType || '').trim() ||
        'text/plain; charset=utf-8',
      fileName:
        String(options.fileName || source.name || source.fileName || '').trim(),
      owner:
        owner.ownerType || owner.ownerId || owner.scope
          ? owner
          : null,
    });
    contentArtifactId = String((textArtifact && textArtifact._id) || '').trim();
  }
  return {
    ...source,
    content: '',
    contentArtifactId,
  };
}

export async function externalizeAttachmentValueContent(
  rawValue,
  options = {},
) {
  const attachment = parseAttachmentSourceValue(rawValue);
  if (!attachment) return String(rawValue == null ? '' : rawValue);
  const normalizedAttachment = await externalizeAttachmentPayloadContent(
    attachment,
    options,
  );
  return buildAttachmentSourceValue(normalizedAttachment || attachment);
}

async function hydrateAttachmentFieldValue(value) {
  const attachment = parseAttachmentSourceValue(value);
  const inlineContent = String(
    attachment &&
      Object.prototype.hasOwnProperty.call(attachment, 'content')
      ? attachment.content
      : '',
  );
  const contentArtifactId = String(
    (attachment && attachment.contentArtifactId) || '',
  ).trim();
  const shouldPreferArtifactContent =
    !!contentArtifactId &&
    shouldPreferAttachmentArtifactContent(inlineContent);
  if (
    !attachment ||
    (!contentArtifactId || (inlineContent && !shouldPreferArtifactContent))
  ) {
    return value;
  }
  const content = await getArtifactText(contentArtifactId);
  return buildAttachmentSourceValue({
    ...attachment,
    content: String(content || ''),
  });
}

export async function resolveAttachmentValueContent(rawValue) {
  return hydrateAttachmentFieldValue(rawValue);
}

export async function resolveCellRecordAttachmentArtifacts(cellValue) {
  const cell =
    cellValue && typeof cellValue === 'object' && !Array.isArray(cellValue)
      ? cellValue
      : null;
  if (!cell) return cellValue;
  const nextCell = { ...cell };
  if (Object.prototype.hasOwnProperty.call(nextCell, 'source')) {
    nextCell.source = await hydrateAttachmentFieldValue(nextCell.source);
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'value')) {
    nextCell.value = await hydrateAttachmentFieldValue(nextCell.value);
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'displayValue')) {
    nextCell.displayValue = await hydrateAttachmentFieldValue(
      nextCell.displayValue,
    );
  }
  if (nextCell.runtime && typeof nextCell.runtime === 'object') {
    nextCell.runtime = { ...nextCell.runtime };
    if (Object.prototype.hasOwnProperty.call(nextCell.runtime, 'source')) {
      nextCell.runtime.source = await hydrateAttachmentFieldValue(
        nextCell.runtime.source,
      );
    }
    if (Object.prototype.hasOwnProperty.call(nextCell.runtime, 'value')) {
      nextCell.runtime.value = await hydrateAttachmentFieldValue(
        nextCell.runtime.value,
      );
    }
    if (
      Object.prototype.hasOwnProperty.call(nextCell.runtime, 'displayValue')
    ) {
      nextCell.runtime.displayValue = await hydrateAttachmentFieldValue(
        nextCell.runtime.displayValue,
      );
    }
  }
  return nextCell;
}

export async function externalizeCellRecordAttachmentArtifacts(
  cellValue,
  options = {},
) {
  const cell =
    cellValue && typeof cellValue === 'object' && !Array.isArray(cellValue)
      ? cellValue
      : null;
  if (!cell) return cellValue;
  const normalizedSheetId = String(options.sheetId || '').trim();
  const normalizedCellId = String(options.cellId || '').trim().toUpperCase();
  const nextCell = { ...cell };
  const externalizeField = async (fieldName, value) =>
    externalizeAttachmentValueContent(value, {
      owner: buildWorkbookAttachmentOwner(
        options,
        normalizedSheetId,
        normalizedCellId,
        fieldName,
      ),
      fileName: `${normalizedSheetId}-${normalizedCellId}-${String(fieldName || '')
        .trim()
        .toLowerCase()}.txt`,
      scope: String(options.scope || '').trim(),
    });
  if (Object.prototype.hasOwnProperty.call(nextCell, 'source')) {
    nextCell.source = await externalizeField('source', nextCell.source);
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'value')) {
    nextCell.value = await externalizeField('value', nextCell.value);
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'displayValue')) {
    nextCell.displayValue = await externalizeField(
      'displayValue',
      nextCell.displayValue,
    );
  }
  if (nextCell.runtime && typeof nextCell.runtime === 'object') {
    nextCell.runtime = { ...nextCell.runtime };
    if (Object.prototype.hasOwnProperty.call(nextCell.runtime, 'source')) {
      nextCell.runtime.source = await externalizeField(
        'runtime-source',
        nextCell.runtime.source,
      );
    }
    if (Object.prototype.hasOwnProperty.call(nextCell.runtime, 'value')) {
      nextCell.runtime.value = await externalizeField(
        'runtime-value',
        nextCell.runtime.value,
      );
    }
    if (
      Object.prototype.hasOwnProperty.call(nextCell.runtime, 'displayValue')
    ) {
      nextCell.runtime.displayValue = await externalizeField(
        'runtime-displayValue',
        nextCell.runtime.displayValue,
      );
    }
  }
  return nextCell;
}

function getInlineAttachmentContentSize(rawValue) {
  const attachment = parseAttachmentSourceValue(rawValue);
  if (!attachment) return 0;
  const content = String(
    Object.prototype.hasOwnProperty.call(attachment, 'content')
      ? attachment.content
      : '',
  );
  return content ? Buffer.byteLength(content, 'utf8') : 0;
}

export function collectWorkbookInlineAttachmentContentEntries(
  workbookValue,
  options = {},
) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};
  const limit = Math.max(1, parseInt(options.limit, 10) || 100);
  const entries = [];

  const pushEntry = (sheetId, cellId, fieldPath, rawValue) => {
    const size = getInlineAttachmentContentSize(rawValue);
    if (!size || entries.length >= limit) return;
    entries.push({
      sheetId: String(sheetId || '').trim(),
      cellId: String(cellId || '').trim().toUpperCase(),
      fieldPath: String(fieldPath || '').trim(),
      inlineContentSize: size,
    });
  };

  Object.keys(sheets).forEach((sheetId) => {
    const sheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : {};
    const cells =
      sheet.cells && typeof sheet.cells === 'object' ? sheet.cells : {};
    Object.keys(cells).forEach((cellId) => {
      if (entries.length >= limit) return;
      const cell =
        cells[cellId] && typeof cells[cellId] === 'object' ? cells[cellId] : null;
      if (!cell) return;
      pushEntry(sheetId, cellId, 'source', cell.source);
      pushEntry(sheetId, cellId, 'value', cell.value);
      pushEntry(sheetId, cellId, 'displayValue', cell.displayValue);
      if (cell.runtime && typeof cell.runtime === 'object') {
        pushEntry(sheetId, cellId, 'runtime.source', cell.runtime.source);
        pushEntry(sheetId, cellId, 'runtime.value', cell.runtime.value);
        pushEntry(
          sheetId,
          cellId,
          'runtime.displayValue',
          cell.runtime.displayValue,
        );
      }
    });
  });

  return entries;
}

export function hasWorkbookInlineAttachmentContent(workbookValue) {
  return collectWorkbookInlineAttachmentContentEntries(workbookValue, {
    limit: 1,
  }).length > 0;
}

export function assertWorkbookHasNoInlineAttachmentContent(
  workbookValue,
  options = {},
) {
  const entries = collectWorkbookInlineAttachmentContentEntries(workbookValue, {
    limit: Math.max(1, parseInt(options.limit, 10) || 10),
  });
  if (!entries.length) return;
  const label = String(options.label || 'workbook').trim() || 'workbook';
  const summary = entries
    .map(
      (entry) =>
        `${entry.sheetId || '?'}!${entry.cellId || '?'}:${entry.fieldPath}(${entry.inlineContentSize}b)`,
    )
    .join(', ');
  throw new Error(
    `[attachments] inline attachment content detected in ${label}: ${summary}`,
  );
}

export async function hydrateWorkbookAttachmentArtifacts(workbookValue) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const nextWorkbook = {
    ...workbook,
    sheets: {},
  };
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  for (const sheetId of Object.keys(sheets)) {
    const sourceSheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : {};
    const sourceCells =
      sourceSheet.cells && typeof sourceSheet.cells === 'object'
        ? sourceSheet.cells
        : {};
    const nextCells = {};

    for (const cellId of Object.keys(sourceCells)) {
      const cell =
        sourceCells[cellId] && typeof sourceCells[cellId] === 'object'
          ? sourceCells[cellId]
          : sourceCells[cellId];
      if (!cell || typeof cell !== 'object') {
        nextCells[cellId] = cell;
        continue;
      }
      nextCells[cellId] = await resolveCellRecordAttachmentArtifacts(cell);
    }

    nextWorkbook.sheets[sheetId] = {
      ...sourceSheet,
      cells: nextCells,
    };
  }

  return nextWorkbook;
}

export async function externalizeWorkbookAttachmentArtifacts(
  workbookValue,
  options = {},
) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const nextWorkbook = {
    ...workbook,
    sheets: {},
  };
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  for (const sheetId of Object.keys(sheets)) {
    const sourceSheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : {};
    const sourceCells =
      sourceSheet.cells && typeof sourceSheet.cells === 'object'
        ? sourceSheet.cells
        : {};
    const nextCells = {};

    for (const cellId of Object.keys(sourceCells)) {
      const cell =
        sourceCells[cellId] && typeof sourceCells[cellId] === 'object'
          ? sourceCells[cellId]
          : sourceCells[cellId];
      if (!cell || typeof cell !== 'object') {
        nextCells[cellId] = cell;
        continue;
      }
      nextCells[cellId] = await externalizeCellRecordAttachmentArtifacts(cell, {
        ...options,
        sheetId,
        cellId,
      });
    }

    nextWorkbook.sheets[sheetId] = {
      ...sourceSheet,
      cells: nextCells,
    };
  }

  return nextWorkbook;
}

export function stripWorkbookAttachmentInlineData(workbookValue) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const nextWorkbook = {
    ...workbook,
    sheets: {},
  };
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  Object.keys(sheets).forEach((sheetId) => {
    const sourceSheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : {};
    const sourceCells =
      sourceSheet.cells && typeof sourceSheet.cells === 'object'
        ? sourceSheet.cells
        : {};
    const nextCells = {};

    Object.keys(sourceCells).forEach((cellId) => {
      const cell =
        sourceCells[cellId] && typeof sourceCells[cellId] === 'object'
          ? sourceCells[cellId]
          : sourceCells[cellId];
      const attachment = parseAttachmentSourceValue(cell && cell.source);
      if (!attachment) {
        nextCells[cellId] = cell;
        return;
      }
      nextCells[cellId] = cloneCellRecordWithSource(
        cell,
        buildAttachmentSourceValue({
          ...attachment,
          content: '',
        }),
      );
    });

    nextWorkbook.sheets[sheetId] = {
      ...sourceSheet,
      cells: nextCells,
    };
  });

  return nextWorkbook;
}

registerMethods({
  async 'artifacts.get'(artifactId) {
    return getArtifactById(String(artifactId || ''));
  },
  async 'artifacts.createMediaPublicLink'(artifactId) {
    check(artifactId, String);
    const sheetsModule = await import('../sheets/index.js');
    return sheetsModule.createMediaPublicLink(this, artifactId);
  },
  async 'artifacts.createDirectUpload'(input) {
    check(
      input,
      Match.ObjectIncluding({
        fileName: Match.Optional(String),
        mimeType: Match.Optional(String),
        size: Match.Optional(Number),
        checksumSha256: Match.Optional(String),
        expiresSeconds: Match.Optional(Number),
      }),
    );
    return createDirectUpload(input);
  },
  async 'artifacts.completeDirectUpload'(input) {
    check(
      input,
      Match.ObjectIncluding({
        uploadId: String,
        storageKey: String,
        fileName: Match.Optional(String),
        mimeType: Match.Optional(String),
        size: Match.Optional(Number),
        checksumSha256: Match.Optional(String),
        owner: Match.Optional(Object),
      }),
    );
    return completeDirectUpload({
      ...input,
      owner: normalizeDirectUploadOwner(input && input.owner),
    });
  },
});

export {
  resetArtifactBinaryStorage,
  setArtifactBinaryStorage,
};
