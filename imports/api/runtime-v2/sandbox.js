import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import { computeRuntimeV2Cells, registerRuntimeV2ResetHook, writeRuntimeV2CellSources } from './core.js';
import { diffRuntimeV2PackageManifests } from './packages.js';
import { validateRuntimeV2SchemaPayload } from './schema-registry.js';

export const RuntimeV2SandboxReports = defineModel(
  'runtime_v2_sandbox_reports',
  { store: 'runtime' },
);

const FORBIDDEN_KEY_PATTERN =
  /(?:api[_-]?key|token|secret|password|authorization|cookie|credentialRef)/i;

export const RUNTIME_V2_SANDBOX_FIXTURES = Object.freeze({
  formula: {
    schemaVersion: 1,
    cells: [
      { cellId: 'A1', source: '2' },
      { cellId: 'A2', source: '=A1*3' },
    ],
    targets: ['A2'],
  },
  package: {
    schemaVersion: 1,
    previousManifest: { capabilities: {}, resources: [], outputs: ['A1'] },
    nextManifest: {
      capabilities: { providers: ['mock-ai'] },
      resources: [],
      outputs: ['A1'],
    },
  },
  channel: {
    schemaVersion: 1,
    connectorId: 'mock-channel',
    action: 'send',
    input: { text: 'sandbox message' },
    expected: { accepted: true, externalEffect: false },
  },
});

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

export function sanitizeRuntimeV2SandboxFixture(value, path = 'fixture') {
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      sanitizeRuntimeV2SandboxFixture(entry, `${path}[${index}]`),
    );
  }
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_KEY_PATTERN.test(key)) {
      const error = new Error(
        `Production credential material is forbidden in sandbox fixture: ${path}.${key}`,
      );
      error.code = 'runtime_v2_sandbox_credential_forbidden';
      error.retryable = false;
      throw error;
    }
    result[key] = sanitizeRuntimeV2SandboxFixture(
      nested,
      `${path}.${key}`,
    );
  }
  return result;
}

async function runFormulaFixture(fixture, reportId) {
  const workbookId = `sandbox:${reportId}`;
  const owner = {
    tenantId: 'runtime-v2-sandbox',
    workspaceId: `sandbox:${reportId}`,
    workbookId,
    sheetId: 'main',
  };
  await writeRuntimeV2CellSources({
    ...owner,
    cells: Array.isArray(fixture.cells) ? fixture.cells : [],
    actorId: 'sandbox',
  });
  const result = await computeRuntimeV2Cells({
    ...owner,
    cellIds: Array.isArray(fixture.targets) ? fixture.targets : [],
    actorId: 'sandbox',
  });
  return {
    kind: 'formula',
    executionOrder: result.executionOrder,
    outputs: result.cells.map((cell) => ({
      cellId: cell.owner.cellId,
      state: cell.node.state,
      outputRef: cell.node.outputRef,
    })),
    externalEffects: 0,
  };
}

function runPackageFixture(fixture) {
  return {
    kind: 'package',
    diff: diffRuntimeV2PackageManifests(
      fixture.previousManifest,
      fixture.nextManifest,
    ),
    externalEffects: 0,
  };
}

function runChannelFixture(fixture) {
  return {
    kind: 'channel',
    connectorId: normalizeText(fixture.connectorId),
    action: normalizeText(fixture.action),
    output: {
      accepted: true,
      echoedInput: fixture.input || {},
      externalEffect: false,
    },
    externalEffects: 0,
  };
}

export async function runRuntimeV2SandboxFixture(input) {
  const source = input && typeof input === 'object' ? input : {};
  const kind = normalizeText(source.kind).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(RUNTIME_V2_SANDBOX_FIXTURES, kind)) {
    throw new Error('sandbox kind must be formula, package, or channel');
  }
  const fixture = sanitizeRuntimeV2SandboxFixture(
    source.fixture || RUNTIME_V2_SANDBOX_FIXTURES[kind],
  );
  if (source.schemaName) {
    const validation = await validateRuntimeV2SchemaPayload({
      name: source.schemaName,
      version: source.schemaVersion,
      payload: fixture,
    });
    if (!validation.valid) {
      const error = new Error('Sandbox fixture failed schema validation');
      error.code = 'runtime_v2_sandbox_schema_invalid';
      error.details = validation.errors;
      throw error;
    }
  }
  const fixtureHash = hashValue({ kind, fixture });
  const reportId = `sandbox-report:${fixtureHash}`;
  const existing = await RuntimeV2SandboxReports.findByIdAsync(reportId);
  if (existing) return { report: existing, reused: true };
  const startedAt = new Date();
  const result =
    kind === 'formula'
      ? await runFormulaFixture(fixture, fixtureHash)
      : kind === 'package'
        ? runPackageFixture(fixture)
        : runChannelFixture(fixture);
  const finishedAt = new Date();
  const report = {
    _id: reportId,
    schemaVersion: 1,
    kind,
    fixtureHash,
    state: 'passed',
    result,
    sanitized: true,
    productionCredentialsUsed: false,
    startedAt,
    finishedAt,
    durationMs: finishedAt.getTime() - startedAt.getTime(),
  };
  await RuntimeV2SandboxReports.insertAsync(report);
  return { report, reused: false };
}

registerRuntimeV2ResetHook(() => RuntimeV2SandboxReports.removeAsync({}));

export const __testing = {
  hashValue,
};
