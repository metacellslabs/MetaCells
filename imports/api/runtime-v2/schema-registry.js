import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import { registerRuntimeV2ResetHook } from './core.js';

export const RuntimeV2Schemas = defineModel('runtime_v2_schemas', {
  store: 'runtime',
});

export const RUNTIME_V2_SCHEMA_KINDS = Object.freeze([
  'command',
  'event',
  'operation',
  'package',
  'connector',
  'webhook',
]);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashValue(value) {
  return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function normalizeVersion(value) {
  const version = normalizeText(value);
  if (!/^[1-9]\d*(?:\.\d+){0,2}$/.test(version)) {
    throw new Error('schema version must be a positive numeric version');
  }
  return version;
}

function normalizeSchemaKind(value) {
  const kind = normalizeText(value).toLowerCase();
  if (!RUNTIME_V2_SCHEMA_KINDS.includes(kind)) {
    throw new Error(
      `schema kind must be one of: ${RUNTIME_V2_SCHEMA_KINDS.join(', ')}`,
    );
  }
  return kind;
}

function buildSchemaId(name, version) {
  return `schema:${encodeURIComponent(name)}:${encodeURIComponent(version)}`;
}

function assertJsonSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error('schema must be a JSON Schema object');
  }
  if (schema.type && schema.type !== 'object') {
    throw new Error('Runtime V2 contract schemas must describe objects');
  }
}

export function compareRuntimeV2Schemas(previous, next) {
  assertJsonSchema(previous);
  assertJsonSchema(next);
  const breaking = [];
  const warnings = [];
  const previousProperties = previous.properties || {};
  const nextProperties = next.properties || {};
  const previousRequired = new Set(previous.required || []);
  const nextRequired = new Set(next.required || []);
  for (const [name, definition] of Object.entries(previousProperties)) {
    if (!Object.prototype.hasOwnProperty.call(nextProperties, name)) {
      breaking.push(`property removed: ${name}`);
      continue;
    }
    const nextDefinition = nextProperties[name] || {};
    if (
      definition &&
      definition.type &&
      nextDefinition.type &&
      definition.type !== nextDefinition.type
    ) {
      breaking.push(
        `property type changed: ${name} (${definition.type} -> ${nextDefinition.type})`,
      );
    }
  }
  for (const name of nextRequired) {
    if (!previousRequired.has(name)) {
      breaking.push(`new required property: ${name}`);
    }
  }
  for (const name of Object.keys(nextProperties)) {
    if (!Object.prototype.hasOwnProperty.call(previousProperties, name)) {
      warnings.push(`property added: ${name}`);
    }
  }
  return {
    compatible: breaking.length === 0,
    breaking,
    warnings,
  };
}

export async function publishRuntimeV2Schema(input) {
  const source = input && typeof input === 'object' ? input : {};
  const name = normalizeText(source.name);
  if (!name) throw new Error('schema name is required');
  const version = normalizeVersion(source.version);
  const kind = normalizeSchemaKind(source.kind);
  const schema = structuredClone(source.schema);
  assertJsonSchema(schema);
  const examples = Array.isArray(source.examples)
    ? structuredClone(source.examples)
    : [];
  const id = buildSchemaId(name, version);
  const immutableHash = hashValue({ name, version, kind, schema, examples });
  const existing = await RuntimeV2Schemas.findByIdAsync(id);
  if (existing) {
    if (existing.immutableHash !== immutableHash) {
      const error = new Error('Published schema versions are immutable');
      error.code = 'runtime_v2_schema_version_immutable';
      error.retryable = false;
      throw error;
    }
    return { schema: existing, reused: true };
  }
  const versions = await RuntimeV2Schemas.find(
    { name, status: { $ne: 'deprecated' } },
    { sort: { publishedAt: -1 }, limit: 1 },
  ).fetchAsync();
  const compatibility = versions[0]
    ? compareRuntimeV2Schemas(versions[0].schema, schema)
    : { compatible: true, breaking: [], warnings: [] };
  if (!compatibility.compatible && source.allowBreaking !== true) {
    const error = new Error('Schema change is backward incompatible');
    error.code = 'runtime_v2_schema_incompatible';
    error.retryable = false;
    error.details = compatibility;
    throw error;
  }
  const publishedAt = new Date();
  const document = {
    _id: id,
    name,
    version,
    kind,
    schema,
    examples,
    immutableHash,
    compatibility,
    status: 'published',
    deprecation: null,
    publishedBy: normalizeText(source.actorId) || 'system',
    publishedAt,
    updatedAt: publishedAt,
  };
  await RuntimeV2Schemas.insertAsync(document);
  return { schema: document, reused: false };
}

export async function readRuntimeV2Schema(input) {
  const source =
    typeof input === 'string' ? { name: input } : input || {};
  const name = normalizeText(source.name);
  if (!name) throw new Error('schema name is required');
  const version = normalizeText(source.version);
  if (version) {
    return RuntimeV2Schemas.findByIdAsync(buildSchemaId(name, version));
  }
  const rows = await RuntimeV2Schemas.find(
    { name, status: 'published' },
    { sort: { publishedAt: -1 }, limit: 100 },
  ).fetchAsync();
  return rows.sort((left, right) => {
    const a = left.version.split('.').map(Number);
    const b = right.version.split('.').map(Number);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const difference = (b[index] || 0) - (a[index] || 0);
      if (difference) return difference;
    }
    return 0;
  })[0] || null;
}

export async function deprecateRuntimeV2Schema(input) {
  const source = input && typeof input === 'object' ? input : {};
  const name = normalizeText(source.name);
  const version = normalizeVersion(source.version);
  const existing = await RuntimeV2Schemas.findByIdAsync(
    buildSchemaId(name, version),
  );
  if (!existing) return null;
  const deprecatedAt = new Date();
  await RuntimeV2Schemas.updateAsync(
    { _id: existing._id },
    {
      $set: {
        status: 'deprecated',
        deprecation: {
          reason: normalizeText(source.reason),
          replacementVersion: normalizeText(source.replacementVersion),
          sunsetAt: source.sunsetAt ? new Date(source.sunsetAt) : null,
        },
        deprecatedBy: normalizeText(source.actorId) || 'system',
        deprecatedAt,
        updatedAt: deprecatedAt,
      },
    },
  );
  return RuntimeV2Schemas.findByIdAsync(existing._id);
}

function matchesType(value, type) {
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
  }
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'null') return value === null;
  return typeof value === type;
}

export async function validateRuntimeV2SchemaPayload(input) {
  const source = input && typeof input === 'object' ? input : {};
  const registered = await readRuntimeV2Schema({
    name: source.name,
    version: source.version,
  });
  if (!registered) {
    return {
      valid: false,
      errors: ['schema version is not registered'],
      schema: null,
    };
  }
  const payload = source.payload;
  const errors = [];
  const schema = registered.schema || {};
  if (!matchesType(payload, schema.type || 'object')) {
    errors.push(`payload must be ${schema.type || 'object'}`);
  } else {
    for (const required of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(payload, required)) {
        errors.push(`required property missing: ${required}`);
      }
    }
    for (const [name, definition] of Object.entries(schema.properties || {})) {
      if (
        Object.prototype.hasOwnProperty.call(payload, name) &&
        definition &&
        definition.type &&
        !matchesType(payload[name], definition.type)
      ) {
        errors.push(`property ${name} must be ${definition.type}`);
      }
    }
  }
  return { valid: errors.length === 0, errors, schema: registered };
}

registerRuntimeV2ResetHook(() => RuntimeV2Schemas.removeAsync({}));

export const __testing = {
  buildSchemaId,
  normalizeVersion,
};
