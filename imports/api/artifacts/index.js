import { AppError } from '../../../lib/app-error.js';
import { defineModel } from '../../../lib/orm.js';
import { registerMethods } from '../../../lib/rpc.js';
import crypto from 'node:crypto';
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
    ['file', 'local-file'].includes(String(artifact.storageKind || '').trim())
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
      const attachment = parseAttachmentSourceValue(cell && cell.source);
      if (!attachment || attachment.content || !attachment.contentArtifactId) {
        nextCells[cellId] = cell;
        continue;
      }
      const content = await getArtifactText(
        String(attachment.contentArtifactId || ''),
      );
      nextCells[cellId] = cloneCellRecordWithSource(
        cell,
        buildAttachmentSourceValue({
          ...attachment,
          content: String(content || ''),
        }),
      );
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
});

export {
  resetArtifactBinaryStorage,
  setArtifactBinaryStorage,
};
