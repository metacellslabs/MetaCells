import crypto from 'node:crypto';

import {
  deserializeDocument,
  getDb,
  serializeDocument,
} from '../../../lib/db.js';
import { defineModel } from '../../../lib/orm.js';

export const JobPayloadEntries = defineModel('job_payload_entries', {
  store: 'runtime',
});

export const JOB_PAYLOAD_REF_KEY = '__jobPayloadRef';
export const JOB_PAYLOAD_EXTERNALIZE_THRESHOLD_BYTES = 1024;

const SUMMARY_TOP_LEVEL_KEYS = [
  'binaryArtifactId',
  'contentArtifactId',
  'fileArtifactId',
  'attachmentArtifactId',
  'attachmentRequestId',
  'runId',
  'scheduleId',
  'cacheKey',
  'cacheKind',
  'formulaKind',
  'provider',
  'model',
];

const QUEUE_META_KEYS = [
  'sheetDocumentId',
  'activeSheetId',
  'sourceCellId',
  'sourceVersion',
  'formulaKind',
  'queueIdentity',
  'attachmentRequestId',
  'providerId',
  'modelId',
  'provider',
  'model',
  'aiProviderOverride',
];

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isSummaryScalar(value) {
  return (
    value == null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function cloneSummaryScalar(value) {
  if (value == null) return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean') return value;
  return undefined;
}

function normalizePayloadOwner(input = {}) {
  const source = asPlainObject(input);
  return {
    ownerType: String(source.ownerType || '').trim(),
    ownerId: String(source.ownerId || '').trim(),
    fieldKey: String(source.fieldKey || 'payload').trim(),
  };
}

function buildPayloadEntryId(owner) {
  return crypto
    .createHash('sha256')
    .update(`${owner.ownerType}\n${owner.ownerId}\n${owner.fieldKey}`)
    .digest('hex');
}

function buildPayloadChecksum(serializedValue) {
  return crypto
    .createHash('sha256')
    .update(String(serializedValue || 'null'))
    .digest('hex');
}

function buildPayloadRef(entry) {
  const source = asPlainObject(entry);
  return {
    entryId: String(source._id || source.entryId || '').trim(),
    ownerType: String(source.ownerType || '').trim(),
    ownerId: String(source.ownerId || '').trim(),
    fieldKey: String(source.fieldKey || '').trim(),
    size: Number(source.size) || 0,
    checksum: String(source.checksum || '').trim(),
    updatedAt: source.updatedAt || source.createdAt || null,
  };
}

function serializePayload(value) {
  return JSON.stringify(value == null ? null : value);
}

function stableByteSize(value) {
  return Buffer.byteLength(serializePayload(value), 'utf8');
}

export function parseJobPayloadRef(value) {
  const source = asPlainObject(value);
  const ref = asPlainObject(source[JOB_PAYLOAD_REF_KEY]);
  const entryId = String(ref.entryId || '').trim();
  if (!entryId) return null;
  return buildPayloadRef(ref);
}

export function buildJobPayloadSummary(value) {
  const source = asPlainObject(value);
  const summary = {};
  const queueMeta = asPlainObject(source.queueMeta);
  const nextQueueMeta = {};

  QUEUE_META_KEYS.forEach((key) => {
    if (!Object.prototype.hasOwnProperty.call(queueMeta, key)) return;
    const nextValue = cloneSummaryScalar(queueMeta[key]);
    if (nextValue !== undefined) nextQueueMeta[key] = nextValue;
  });

  if (Object.keys(nextQueueMeta).length) {
    summary.queueMeta = nextQueueMeta;
  }

  SUMMARY_TOP_LEVEL_KEYS.forEach((key) => {
    if (!Object.prototype.hasOwnProperty.call(source, key)) return;
    if (!isSummaryScalar(source[key])) return;
    const nextValue = cloneSummaryScalar(source[key]);
    if (nextValue !== undefined) summary[key] = nextValue;
  });

  const existingRef = parseJobPayloadRef(source);
  if (existingRef) {
    summary[JOB_PAYLOAD_REF_KEY] = existingRef;
  }

  return summary;
}

async function upsertJobPayloadEntry(owner, payloadValue) {
  const serializedValue = serializePayload(payloadValue);
  const entryId = buildPayloadEntryId(owner);
  const now = new Date();
  const existingRow = getDb('runtime')
    .prepare(
      `
        SELECT doc
        FROM documents
        WHERE collection_name = 'job_payload_entries' AND id = ?
        LIMIT 1
      `,
    )
    .get(entryId);
  const existing =
    existingRow && existingRow.doc ? deserializeDocument(existingRow.doc) : null;
  const doc = {
    _id: entryId,
    ownerType: owner.ownerType,
    ownerId: owner.ownerId,
    fieldKey: owner.fieldKey,
    payload: payloadValue == null ? null : payloadValue,
    size: Buffer.byteLength(serializedValue, 'utf8'),
    checksum: buildPayloadChecksum(serializedValue),
    createdAt: existing && existing.createdAt ? existing.createdAt : now,
    updatedAt: now,
  };
  getDb('runtime')
    .prepare(
      `
        INSERT INTO documents (collection_name, id, doc)
        VALUES ('job_payload_entries', ?, ?)
        ON CONFLICT(collection_name, id) DO UPDATE SET doc = excluded.doc
      `,
    )
    .run(entryId, serializeDocument(doc));
  return doc;
}

export async function externalizeJobPayloadValue(value, options = {}) {
  const existingRef = parseJobPayloadRef(value);
  if (existingRef) {
    if (options.preserveSummary === false) {
      return { [JOB_PAYLOAD_REF_KEY]: existingRef };
    }
    return buildJobPayloadSummary(value);
  }

  const owner = normalizePayloadOwner(options);
  if (!owner.ownerType || !owner.ownerId || !owner.fieldKey) {
    return value;
  }

  const thresholdBytes = Math.max(
    256,
    Number(options.thresholdBytes) || JOB_PAYLOAD_EXTERNALIZE_THRESHOLD_BYTES,
  );
  if (stableByteSize(value) <= thresholdBytes) {
    return value;
  }

  const entry = await upsertJobPayloadEntry(owner, value == null ? null : value);
  const ref = buildPayloadRef(entry);
  if (options.preserveSummary === false) {
    return { [JOB_PAYLOAD_REF_KEY]: ref };
  }
  return {
    ...buildJobPayloadSummary(value),
    [JOB_PAYLOAD_REF_KEY]: ref,
  };
}

export async function externalizeJobResultValue(value, options = {}) {
  return externalizeJobPayloadValue(value, {
    ...options,
    fieldKey: 'result',
    preserveSummary: false,
  });
}

export async function hydrateJobPayloadValue(value) {
  const ref = parseJobPayloadRef(value);
  if (!ref) return value;
  const entry = await JobPayloadEntries.findByIdAsync(ref.entryId);
  if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'payload')) {
    return value;
  }
  return entry.payload;
}

export async function hydrateJobRecordPayload(job) {
  const source = asPlainObject(job);
  if (!source._id) return job;
  const hasPayload = Object.prototype.hasOwnProperty.call(source, 'payload');
  const nextPayload = hasPayload
    ? await hydrateJobPayloadValue(source.payload)
    : source.payload;
  const hasResult = Object.prototype.hasOwnProperty.call(source, 'result');
  const nextResult = hasResult ? await hydrateJobPayloadValue(source.result) : source.result;
  if (
    (!hasPayload || nextPayload === source.payload) &&
    (!hasResult || nextResult === source.result)
  ) {
    return job;
  }
  return {
    ...source,
    ...(hasPayload ? { payload: nextPayload == null ? {} : nextPayload } : {}),
    ...(hasResult ? { result: nextResult } : {}),
  };
}

export async function hydrateDeadLetterJobRecordPayload(deadLetter) {
  const source = asPlainObject(deadLetter);
  if (!source._id) return deadLetter;
  if (!Object.prototype.hasOwnProperty.call(source, 'payload')) return deadLetter;
  const nextPayload = await hydrateJobPayloadValue(source.payload);
  if (nextPayload === source.payload) return deadLetter;
  return {
    ...source,
    payload: nextPayload == null ? {} : nextPayload,
  };
}
