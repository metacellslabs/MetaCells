import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';

export const VirtualFormulaPayloadEntries = defineModel(
  'virtual_formula_payload_entries',
  { store: 'runtime' },
);

export const VIRTUAL_FORMULA_PAYLOAD_REF_KEY = '__virtualFormulaPayloadRef';
export const VIRTUAL_FORMULA_PAYLOAD_EXTERNALIZE_THRESHOLD_BYTES = 1024;

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizePayloadOwner(input = {}) {
  const source = asPlainObject(input);
  return {
    ownerType: String(source.ownerType || '').trim(),
    ownerId: String(source.ownerId || '').trim(),
    fieldKey: String(source.fieldKey || '').trim(),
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
    [VIRTUAL_FORMULA_PAYLOAD_REF_KEY]: {
      entryId: String(source._id || source.entryId || '').trim(),
      ownerType: String(source.ownerType || '').trim(),
      ownerId: String(source.ownerId || '').trim(),
      fieldKey: String(source.fieldKey || '').trim(),
      size: Number(source.size) || 0,
      checksum: String(source.checksum || '').trim(),
      updatedAt: source.updatedAt || source.createdAt || null,
    },
  };
}

export function parseVirtualFormulaPayloadRef(value) {
  const source = asPlainObject(value);
  const ref = asPlainObject(source[VIRTUAL_FORMULA_PAYLOAD_REF_KEY]);
  const entryId = String(ref.entryId || '').trim();
  if (!entryId) return null;
  return {
    entryId,
    ownerType: String(ref.ownerType || '').trim(),
    ownerId: String(ref.ownerId || '').trim(),
    fieldKey: String(ref.fieldKey || '').trim(),
    size: Number(ref.size) || 0,
    checksum: String(ref.checksum || '').trim(),
    updatedAt: ref.updatedAt || null,
  };
}

async function upsertVirtualFormulaPayloadEntry(owner, payloadValue) {
  const serializedValue = JSON.stringify(payloadValue == null ? null : payloadValue);
  const entryId = buildPayloadEntryId(owner);
  const now = new Date();
  const existing = await VirtualFormulaPayloadEntries.findByIdAsync(entryId);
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
  if (existing && existing._id) {
    await VirtualFormulaPayloadEntries.updateAsync(existing._id, {
      $set: {
        payload: doc.payload,
        size: doc.size,
        checksum: doc.checksum,
        updatedAt: doc.updatedAt,
      },
    });
    return {
      ...doc,
      createdAt: existing.createdAt || doc.createdAt,
    };
  }
  await VirtualFormulaPayloadEntries.createAsync(doc);
  return doc;
}

export async function externalizeVirtualFormulaPayloadValue(value, options = {}) {
  const existingRef = parseVirtualFormulaPayloadRef(value);
  if (existingRef) return value;

  const owner = normalizePayloadOwner(options);
  if (!owner.ownerType || !owner.ownerId || !owner.fieldKey) {
    return value;
  }

  const thresholdBytes = Math.max(
    256,
    Number(options.thresholdBytes) || VIRTUAL_FORMULA_PAYLOAD_EXTERNALIZE_THRESHOLD_BYTES,
  );
  const serializedValue = JSON.stringify(value == null ? null : value);
  if (Buffer.byteLength(serializedValue, 'utf8') <= thresholdBytes) {
    return value;
  }

  const entry = await upsertVirtualFormulaPayloadEntry(owner, value == null ? null : value);
  return buildPayloadRef(entry);
}

export async function hydrateVirtualFormulaPayloadValue(value) {
  const ref = parseVirtualFormulaPayloadRef(value);
  if (!ref) return value;
  const entry = await VirtualFormulaPayloadEntries.findByIdAsync(ref.entryId);
  if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'payload')) {
    return null;
  }
  return entry.payload;
}

export async function hydrateVirtualFormulaPayloadRefsDeep(value, depth = 0) {
  if (depth > 12) return value;
  const ref = parseVirtualFormulaPayloadRef(value);
  if (ref) {
    const hydrated = await hydrateVirtualFormulaPayloadValue(value);
    return hydrateVirtualFormulaPayloadRefsDeep(hydrated, depth + 1);
  }
  if (Array.isArray(value)) {
    const next = [];
    for (let index = 0; index < value.length; index += 1) {
      next.push(await hydrateVirtualFormulaPayloadRefsDeep(value[index], depth + 1));
    }
    return next;
  }
  if (value && typeof value === 'object') {
    const next = {};
    for (const [key, entry] of Object.entries(value)) {
      next[key] = await hydrateVirtualFormulaPayloadRefsDeep(entry, depth + 1);
    }
    return next;
  }
  return value;
}

export async function externalizeVirtualFormulaStepOutputValue(
  value,
  options = {},
) {
  const source = asPlainObject(value);
  const runId = String(options.runId || '').trim();
  const stepId = String(options.stepId || '').trim();
  const stepRecordId = String(options.stepRecordId || '').trim();
  let output = source;

  if (source.previousOutputs && typeof source.previousOutputs === 'object') {
    const previousOutputs = {};
    for (const [previousStepId, previousOutput] of Object.entries(
      asPlainObject(source.previousOutputs),
    )) {
      const normalizedPreviousStepId = String(previousStepId || '').trim();
      previousOutputs[normalizedPreviousStepId] =
        await externalizeVirtualFormulaPayloadValue(previousOutput, {
          ownerType: 'virtual-formula-step-output',
          ownerId: [runId, normalizedPreviousStepId].filter(Boolean).join(':'),
          fieldKey: 'output',
          thresholdBytes: options.thresholdBytes,
        });
    }
    output = {
      ...source,
      previousOutputs,
    };
  }

  return externalizeVirtualFormulaPayloadValue(output, {
    ownerType: 'virtual-formula-step',
    ownerId: stepRecordId || [runId, stepId].filter(Boolean).join(':'),
    fieldKey: 'output',
    thresholdBytes: options.thresholdBytes,
  });
}

export async function externalizeVirtualFormulaCheckpointPayloadValue(
  value,
  options = {},
) {
  const source = asPlainObject(value);
  let payload = source;
  if (source.output && typeof source.output === 'object') {
    payload = {
      ...source,
      output: await externalizeVirtualFormulaStepOutputValue(source.output, {
        runId: options.runId,
        stepId: options.stepId,
        stepRecordId: options.stepRecordId,
        thresholdBytes: options.thresholdBytes,
      }),
    };
  }
  return externalizeVirtualFormulaPayloadValue(payload, {
    ownerType: 'virtual-formula-checkpoint',
    ownerId: String(options.checkpointId || options.ownerId || '').trim(),
    fieldKey: 'payload',
    thresholdBytes: options.thresholdBytes,
  });
}

export async function hydrateVirtualFormulaRunRecord(run) {
  const source = asPlainObject(run);
  if (!source._id) return run;
  const next = { ...source };

  if (Object.prototype.hasOwnProperty.call(next, 'invocationArgs')) {
    const invocationArgsRef = parseVirtualFormulaPayloadRef(next.invocationArgs);
    const invocationArgs = await hydrateVirtualFormulaPayloadValue(next.invocationArgs);
    if (invocationArgs !== null || invocationArgsRef) {
      next.invocationArgs = Array.isArray(invocationArgs) ? invocationArgs : [];
    }
  }
  if (Object.prototype.hasOwnProperty.call(next, 'snapshot')) {
    const snapshotRef = parseVirtualFormulaPayloadRef(next.snapshot);
    const snapshot = await hydrateVirtualFormulaPayloadValue(next.snapshot);
    if (snapshot !== null || snapshotRef) next.snapshot = snapshot == null ? {} : snapshot;
  }
  if (Object.prototype.hasOwnProperty.call(next, 'resultPatch')) {
    const resultPatchRef = parseVirtualFormulaPayloadRef(next.resultPatch);
    const resultPatch = await hydrateVirtualFormulaPayloadValue(next.resultPatch);
    if (resultPatch !== null || resultPatchRef) {
      next.resultPatch = resultPatch == null ? {} : resultPatch;
    }
  }

  return next;
}

export async function hydrateVirtualFormulaRunStepRecord(step) {
  const source = asPlainObject(step);
  if (!source._id) return step;
  const next = { ...source };
  if (Object.prototype.hasOwnProperty.call(next, 'output')) {
    const outputRef = parseVirtualFormulaPayloadRef(next.output);
    const output = await hydrateVirtualFormulaPayloadValue(next.output);
    if (output !== null || outputRef) {
      next.output = await hydrateVirtualFormulaPayloadRefsDeep(output == null ? {} : output);
    } else {
      next.output = await hydrateVirtualFormulaPayloadRefsDeep(next.output);
    }
  }
  return next;
}

export async function hydrateVirtualFormulaRunCheckpointRecord(checkpoint) {
  const source = asPlainObject(checkpoint);
  if (!source._id) return checkpoint;
  const next = { ...source };
  if (Object.prototype.hasOwnProperty.call(next, 'payload')) {
    const payloadRef = parseVirtualFormulaPayloadRef(next.payload);
    const payload = await hydrateVirtualFormulaPayloadValue(next.payload);
    if (payload !== null || payloadRef) {
      next.payload = await hydrateVirtualFormulaPayloadRefsDeep(payload == null ? {} : payload);
    } else {
      next.payload = await hydrateVirtualFormulaPayloadRefsDeep(next.payload);
    }
  }
  return next;
}
