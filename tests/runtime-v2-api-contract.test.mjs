import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';

import { closeDatabase } from '../lib/db.js';
import { defineModel } from '../lib/orm.js';
import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  RUNTIME_V2_API_PREFIX,
  RUNTIME_V2_BOOTSTRAP_ENDPOINTS,
  RUNTIME_V2_STAGE0_ENDPOINTS,
  buildRuntimeV2Capabilities,
  buildRuntimeV2Contracts,
  buildRuntimeV2Error,
} from '../imports/api/runtime-v2/contracts.js';
import {
  cancelRuntimeV2Command,
  claimNextRuntimeV2Command,
  computeRuntimeV2Cell,
  computeRuntimeV2Cells,
  deadLetterRuntimeV2Command,
  dispatchNextRuntimeV2OutboxMessage,
  enqueueRuntimeV2ComputeCommand,
  enqueueRuntimeV2ProjectionRebuildCommand,
  expandRuntimeV2CellRange,
  heartbeatRuntimeV2Command,
  listRuntimeV2DeadLetterCommands,
  listRuntimeV2OwnerTimeline,
  listRuntimeV2RealtimeEvents,
  normalizeRuntimeV2CellIds,
  planRuntimeV2ComputeCells,
  processNextRuntimeV2Command,
  processRuntimeV2Command,
  readRuntimeV2Command,
  recoverExpiredRuntimeV2Commands,
  RuntimeV2CommandAttempts,
  RuntimeV2Commands,
  RuntimeV2Events,
  RuntimeV2Outbox,
  RuntimeV2ProjectionSequences,
  RuntimeV2ReadModels,
  RuntimeV2SpillGroups,
  retryRuntimeV2Command,
  readRuntimeV2CellProjections,
  readRuntimeV2CellProjection,
  resetRuntimeV2TestState,
  writeRuntimeV2CellSources,
  writeRuntimeV2CellSource,
} from '../imports/api/runtime-v2/core.js';
import { createRuntimeV2Router } from '../imports/api/runtime-v2/server.js';
import {
  buildRuntimeV2WorkbookPatch,
  inferRuntimeV2LegacySource,
  purgeLegacyRuntimeAfterV2Migration,
  shadowCompareRuntimeV2Workbook,
  shadowWriteRuntimeV2Workbook,
} from '../imports/api/runtime-v2/compatibility.js';
import {
  RUNTIME_V2_AI_JOB_TYPE,
  runRuntimeV2AIJob,
  setRuntimeV2AIProviderExecutorForTest,
} from '../imports/api/runtime-v2/ai-transport.js';
import { Jobs } from '../imports/api/jobs/store.js';
import { getArtifactText } from '../imports/api/artifacts/index.js';
import {
  requestRuntimeV2Artifact,
  setRuntimeV2ArtifactExecutorForTest,
} from '../imports/api/runtime-v2/artifacts.js';
import {
  createRuntimeV2ApprovalRequest,
  listRuntimeV2ActionRequests,
  readRuntimeV2Conversation,
  respondRuntimeV2Conversation,
} from '../imports/api/runtime-v2/conversations.js';
import {
  isRuntimeV2OnlyWorkbook,
  readRuntimeV2Rollout,
  updateRuntimeV2Rollout,
} from '../imports/api/runtime-v2/rollout.js';
import {
  createRuntimeV2Run,
  enqueueRuntimeV2RunAdvance,
  readRuntimeV2RunProjection,
} from '../imports/api/runtime-v2/runs.js';
import {
  createRuntimeV2Schedule,
  enqueueRuntimeV2ScheduleMaterialization,
  listRuntimeV2ScheduleOccurrences,
  readRuntimeV2ScheduleProjection,
  reviewRuntimeV2Schedule,
} from '../imports/api/runtime-v2/schedules.js';
import {
  ingestRuntimeV2ChannelEvent,
  requestRuntimeV2ChannelAction,
  reviewRuntimeV2ChannelAction,
  setRuntimeV2ChannelExecutorForTest,
} from '../imports/api/runtime-v2/channels.js';
import {
  readRuntimeV2Circuit,
  readRuntimeV2GovernorStatus,
  simulateRuntimeV2Admission,
  updateRuntimeV2WorkerControl,
  updateRuntimeV2GovernorPolicy,
} from '../imports/api/runtime-v2/governor.js';
import {
  acknowledgeRuntimeV2ServiceCursor,
  coalesceRuntimeV2WorkbookPatchEvents,
  consumeRuntimeV2ServiceEvents,
  pullRuntimeV2ServiceEvents,
  readRuntimeV2ServiceCursor,
} from '../imports/api/runtime-v2/event-stream.js';
import {
  readRuntimeV2Usage,
  updateRuntimeV2QuotaPolicy,
} from '../imports/api/runtime-v2/quota.js';
import {
  assertRuntimeV2ServicePermission,
  executeRuntimeV2Retention,
  exportRuntimeV2Audit,
  previewRuntimeV2Retention,
  recordRuntimeV2AuditEvent,
  runRuntimeV2RestoreDrill,
  updateRuntimeV2EnterprisePolicy,
} from '../imports/api/runtime-v2/enterprise.js';
import {
  compareRuntimeV2Schemas,
  publishRuntimeV2Schema,
  readRuntimeV2Schema,
  validateRuntimeV2SchemaPayload,
} from '../imports/api/runtime-v2/schema-registry.js';
import {
  installRuntimeV2Package,
  publishRuntimeV2PackageRevision,
  reviewRuntimeV2PackageInstall,
  rollbackRuntimeV2PackageInstall,
} from '../imports/api/runtime-v2/packages.js';
import {
  installRuntimeV2ConnectorApp,
  publishRuntimeV2ConnectorApp,
  rotateRuntimeV2ConnectorSecrets,
  setRuntimeV2ConnectorSecretResolverForTest,
  uninstallRuntimeV2ConnectorApp,
  updateRuntimeV2ConnectorCursor,
  verifyRuntimeV2ConnectorWebhook,
} from '../imports/api/runtime-v2/connectors.js';
import {
  runRuntimeV2SandboxFixture,
} from '../imports/api/runtime-v2/sandbox.js';

const RuntimeV2LegacyTestSheets = defineModel('sheets');

const hasPostgresTestDatabase = Boolean(
  String(process.env.METACELLS_POSTGRES_TEST_DATABASE_URL || '').trim(),
);

test.before(async () => {
  if (!hasPostgresTestDatabase) return;
  await connectToPostgresTestDatabase();
});

test.after(async () => {
  if (!hasPostgresTestDatabase) return;
  await closeDatabase();
});

async function withRuntimeV2TestServer(callback, userId = null) {
  const app = express();
  app.use(express.json());
  if (userId) app.use((req, _res, next) => {
    req.auth = { user: { id: userId } };
    next();
  });
  app.use('/api/v2', createRuntimeV2Router());
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test.beforeEach(async () => {
  if (!hasPostgresTestDatabase) return;
  await resetRuntimeV2TestState();
});

test('Runtime V2 bootstrap endpoints live only under /api/v2', () => {
  assert.equal(RUNTIME_V2_API_PREFIX, '/api/v2');
  assert.ok(RUNTIME_V2_BOOTSTRAP_ENDPOINTS.length >= 3);

  for (const endpoint of RUNTIME_V2_BOOTSTRAP_ENDPOINTS) {
    assert.match(endpoint.path, /^\/api\/v2\//);
    assert.ok(endpoint.method);
    assert.ok(endpoint.purpose);
  }
  for (const endpoint of RUNTIME_V2_STAGE0_ENDPOINTS) {
    assert.match(endpoint.path, /^\/api\/v2\//);
    assert.ok(endpoint.method);
    assert.ok(endpoint.purpose);
    assert.doesNotMatch(endpoint.auth, /pending/);
  }
});

test('Runtime V2 capabilities describe the development v2-only default', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  const capabilities = buildRuntimeV2Capabilities();
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;

  assert.equal(capabilities.ok, true);
  assert.equal(capabilities.runtime, 'v2');
  assert.equal(capabilities.prefix, '/api/v2');
  assert.equal(capabilities.rolloutMode, 'v2-only');
  assert.equal(capabilities.oldBackendDefault, false);
  assert.equal(capabilities.v2Switching.level, '/api/v2');
  assert.ok(capabilities.surfaces.includes('web-workbook'));
  assert.ok(capabilities.surfaces.includes('mobile-automation'));
  assert.ok(capabilities.stateModel.includes('waiting'));
  assert.ok(
    capabilities.endpoints.some(
      (endpoint) =>
        endpoint.method === 'PUT' &&
        endpoint.path.endsWith('/cells'),
    ),
  );
});

test('Runtime V2 contracts cover frontend and mobile integration groups', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  const contracts = buildRuntimeV2Contracts();
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  const groups = new Set(contracts.requiredContracts.map((group) => group.id));

  assert.equal(contracts.ok, true);
  assert.equal(
    contracts.switching.oldBackend,
    'Legacy workbook runtime routes are rejected and never used as fallback.',
  );
  assert.equal(contracts.switching.v2Backend, 'Only /api/v2 routes are allowed to execute Runtime V2 behavior.');
  assert.deepEqual(
    ['authoring', 'commands', 'projections', 'realtime', 'errors', 'identity', 'artifacts']
      .filter((group) => !groups.has(group)),
    [],
  );
  assert.ok(contracts.forbiddenClientDependencies.includes('jobs as product truth'));
  assert.ok(
    contracts.stage0Endpoints.some(
      (endpoint) =>
        endpoint.method === 'POST' &&
        endpoint.path.endsWith('/:sheetId/compute'),
    ),
  );
  assert.ok(
    contracts.stage0Endpoints.some(
      (endpoint) =>
        endpoint.method === 'POST' &&
        endpoint.path.endsWith('/commands/process-next'),
    ),
  );
  assert.ok(
    contracts.stage0Endpoints.some(
      (endpoint) =>
        endpoint.method === 'POST' &&
        endpoint.path.endsWith('/commands/:commandId/retry'),
    ),
  );
  assert.ok(
    contracts.stage0Endpoints.some(
      (endpoint) =>
        endpoint.method === 'GET' &&
        endpoint.path.endsWith('/events'),
    ),
  );
  assert.ok(contracts.states.includes('dead_lettered'));
  assert.equal(contracts.schemas.commandSchemaVersion, 1);
  assert.equal(contracts.schemas.eventSchemaVersion, 1);
  assert.ok(contracts.schemas.commandKinds.includes('compute_cells'));
  assert.match(contracts.schemas.poisonMessageRule, /dead-lettered|quarantined/);
});

test('Runtime V2 cell range helpers normalize grid-shaped requests', () => {
  assert.deepEqual(expandRuntimeV2CellRange('A1:B2'), ['A1', 'B1', 'A2', 'B2']);
  assert.deepEqual(expandRuntimeV2CellRange('b2:a1'), ['A1', 'B1', 'A2', 'B2']);
  assert.deepEqual(
    normalizeRuntimeV2CellIds({
      cellIds: ['a1', 'A1'],
      range: 'B1:C1',
      cells: [{ cellId: 'c1' }, { cellId: 'D1' }],
    }),
    ['A1', 'B1', 'C1', 'D1'],
  );
  assert.throws(
    () => expandRuntimeV2CellRange('A1:ZZ1000', { maxCells: 10 }),
    /exceeds 10 cells/,
  );
});

test('Runtime V2 errors use a stable JSON envelope', () => {
  const payload = buildRuntimeV2Error({
    code: 'blocked',
    message: 'Waiting for approval.',
    status: 409,
    details: { operationId: 'op-1' },
  });

  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'blocked');
  assert.equal(payload.error.status, 409);
  assert.deepEqual(payload.error.details, { operationId: 'op-1' });
});

test('Runtime V2 compatibility infers covered legacy AI source kinds', () => {
  assert.equal(
    inferRuntimeV2LegacySource({
      source: 'Summarize @A1',
      meta: { ai: { resultMode: 'value' } },
    }).sourceType,
    'ai-value',
  );
  assert.equal(
    inferRuntimeV2LegacySource({ source: '=listAI("items")' }).sourceType,
    'ai-list',
  );
  assert.equal(
    inferRuntimeV2LegacySource({ source: '=tableAI("rows")' }).sourceType,
    'ai-table',
  );
  assert.equal(
    inferRuntimeV2LegacySource({ source: '=$A$1 + 2' }).sourceType,
    'formula',
  );
});

test('Runtime V2 router serves bootstrap discovery under /api/v2', async () => {
  await withRuntimeV2TestServer(async (baseUrl) => {
    const health = await fetch(`${baseUrl}/api/v2/runtime/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal((await health.json()).runtime, 'v2');

    const contracts = await fetch(`${baseUrl}/api/v2/runtime/contracts`);
    const contractsPayload = await contracts.json();
    assert.equal(contracts.status, 200);
    assert.equal(contractsPayload.prefix, '/api/v2');

    const missing = await fetch(`${baseUrl}/api/v2/missing`);
    const missingPayload = await missing.json();
    assert.equal(missing.status, 404);
    assert.equal(missingPayload.ok, false);
    assert.equal(missingPayload.error.code, 'runtime_v2_route_not_found');
  });
});

test('Runtime V2 core computes raw cells and arithmetic formulas into projections', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'A1',
    source: '2',
  });
  await writeRuntimeV2CellSource({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'B1',
    source: '=A1 + 3',
  });

  const a1 = await computeRuntimeV2Cell({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.equal(a1.node.state, 'completed');
  assert.equal(a1.node.outputRef.value, 2);

  const b1 = await computeRuntimeV2Cell({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'B1',
  });
  assert.equal(b1.node.state, 'completed');
  assert.equal(b1.node.outputRef.value, 5);

  const projection = await readRuntimeV2CellProjection({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'B1',
  });
  assert.equal(projection.state, 'completed');
  assert.equal(projection.outputRef.value, 5);
});

test('Runtime V2 authoring sync is idempotent for an unchanged source', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    workbookId: 'wb-idempotent-authoring',
    sheetId: 'main',
    cellId: 'A1',
  };
  const first = await writeRuntimeV2CellSource({
    ...owner,
    source: 'same source',
    sourceType: 'raw',
  });
  const second = await writeRuntimeV2CellSource({
    ...owner,
    source: 'same source',
    sourceType: 'raw',
  });

  assert.equal(second.reused, true);
  assert.equal(
    second.projection.projectionSequence,
    first.projection.projectionSequence,
  );
  assert.equal(second.node.updatedAt.getTime(), first.node.updatedAt.getTime());
});

test('Runtime V2 formula can pass through a completed string dependency', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    tenantId: 'tenant-passthrough',
    workspaceId: 'workspace-passthrough',
    workbookId: 'workbook-passthrough',
    sheetId: 'sheet-1',
    cells: [
      { cellId: 'B1', source: 'sky', sourceType: 'raw' },
      { cellId: 'A1', source: '=@B1', sourceType: 'formula' },
    ],
  });

  const result = await computeRuntimeV2Cells({
    tenantId: 'tenant-passthrough',
    workspaceId: 'workspace-passthrough',
    workbookId: 'workbook-passthrough',
    sheetId: 'sheet-1',
    cellIds: ['A1'],
  });

  const projection = result.cells[result.cells.length - 1].projection;
  assert.equal(projection.state, 'completed');
  assert.equal(projection.outputRef.value, 'sky');
});

test('Runtime V2 canonical cell identities isolate equal workbook ids across tenants', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const shared = {
    workbookId: 'same-workbook-id',
    sheetId: 'main',
    cellId: 'A1',
  };
  await writeRuntimeV2CellSource({
    ...shared,
    tenantId: 'tenant-a',
    workspaceId: 'workspace-a',
    source: '11',
  });
  await writeRuntimeV2CellSource({
    ...shared,
    tenantId: 'tenant-b',
    workspaceId: 'workspace-b',
    source: '22',
  });
  const tenantA = await computeRuntimeV2Cell({
    ...shared,
    tenantId: 'tenant-a',
    workspaceId: 'workspace-a',
  });
  const tenantB = await computeRuntimeV2Cell({
    ...shared,
    tenantId: 'tenant-b',
    workspaceId: 'workspace-b',
  });
  assert.notEqual(tenantA.node._id, tenantB.node._id);
  assert.equal(tenantA.node.outputRef.value, 11);
  assert.equal(tenantB.node.outputRef.value, 22);
  assert.equal(
    (
      await readRuntimeV2CellProjection({
        ...shared,
        tenantId: 'tenant-a',
        workspaceId: 'workspace-a',
      })
    ).outputRef.value,
    11,
  );
  assert.equal(
    await readRuntimeV2CellProjection({
      ...shared,
      tenantId: 'tenant-a',
      workspaceId: 'workspace-b',
    }),
    null,
  );
});

test('Runtime V2 core records failed projection without throwing for missing dependency', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'C1',
    source: '=Z9 + 1',
  });

  const result = await computeRuntimeV2Cell({
    workbookId: 'wb-1',
    sheetId: 'main',
    cellId: 'C1',
  });

  assert.equal(result.node.state, 'failed');
  assert.equal(result.operation.state, 'failed');
  assert.equal(result.projection.state, 'failed');
  assert.equal(result.projection.errorRef.code, 'runtime_v2_compute_failed');
});

test('Runtime V2 core supports batch write, compute, and projection reads', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const write = await writeRuntimeV2CellSources({
    workbookId: 'wb-batch',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '4' },
      { cellId: 'B1', source: '6' },
      { cellId: 'C1', source: '=A1 + B1' },
    ],
  });
  assert.equal(write.cells.length, 3);

  const computed = await computeRuntimeV2Cells({
    workbookId: 'wb-batch',
    sheetId: 'main',
    range: 'A1:C1',
  });
  assert.deepEqual(
    computed.cells.map((cell) => cell.node.outputRef && cell.node.outputRef.value),
    [4, 6, 10],
  );

  const projections = await readRuntimeV2CellProjections({
    workbookId: 'wb-batch',
    sheetId: 'main',
    cellIds: ['A1', 'C1', 'D1'],
  });
  assert.equal(projections.projections[0].outputRef.value, 4);
  assert.equal(projections.projections[1].outputRef.value, 10);
  assert.equal(projections.projections[2].state, 'missing');
});

test('Runtime V2 seeded legacy workbook passes passive shadow compare and projection patch', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const workbookId = 'wb-runtime-v2-shadow-seed';
  const workbook = {
    version: 1,
    tabs: [{ id: 'main', name: 'Main' }],
    activeTabId: 'main',
    sheets: {
      main: {
        cells: {
          A1: {
            source: '2',
            sourceType: 'raw',
            value: '2',
            displayValue: '2',
            state: 'resolved',
          },
          B1: {
            source: '=$A$1 + 3',
            sourceType: 'formula',
            value: '5',
            displayValue: '5',
            state: 'resolved',
          },
          C1: {
            source: '=image(@A1)',
            sourceType: 'formula',
            value: '',
            displayValue: '',
            state: 'stale',
          },
        },
      },
    },
  };
  await RuntimeV2LegacyTestSheets.insertAsync({
    _id: workbookId,
    workbook,
    runtimeWorkbook: {},
  });

  try {
    const legacyBefore = await RuntimeV2LegacyTestSheets.findByIdAsync(workbookId);
    const shadowWrite = await shadowWriteRuntimeV2Workbook({
      workbookId,
      actorId: 'shadow-test',
      tenantId: 'test',
      workspaceId: `workbook:${workbookId}`,
    });
    assert.equal(shadowWrite.authority, 'legacy');
    assert.equal(shadowWrite.importedCount, 3);
    assert.equal(shadowWrite.skippedCount, 0);

    const computed = await computeRuntimeV2Cells({
      workbookId,
      sheetId: 'main',
      cellIds: ['B1'],
      actorId: 'shadow-test',
      tenantId: 'test',
      workspaceId: `workbook:${workbookId}`,
    });
    assert.deepEqual(computed.executionOrder, ['A1', 'B1']);
    assert.equal(computed.cells[1].node.outputRef.value, 5);

    const commandCountBeforeCompare =
      await RuntimeV2Commands.find({}).countAsync();
    const comparison = await shadowCompareRuntimeV2Workbook({
      workbookId,
      sheetId: 'main',
      cellIds: ['A1', 'B1'],
      tenantId: 'test',
      workspaceId: `workbook:${workbookId}`,
    });
    const commandCountAfterCompare =
      await RuntimeV2Commands.find({}).countAsync();
    assert.equal(comparison.passive, true);
    assert.equal(comparison.comparedCount, 2);
    assert.equal(comparison.mismatchCount, 0);
    assert.equal(comparison.parity, true);
    assert.equal(commandCountAfterCompare, commandCountBeforeCompare);

    const projectionPatch = await buildRuntimeV2WorkbookPatch({
      workbookId,
      sheetId: 'main',
      range: 'A1:B1',
      tenantId: 'test',
      workspaceId: `workbook:${workbookId}`,
    });
    assert.equal(projectionPatch.projectionOnly, true);
    assert.equal(projectionPatch.cellPatchBySheet.main.A1.value, '2');
    assert.equal(projectionPatch.cellPatchBySheet.main.B1.value, '5');
    assert.equal(projectionPatch.cellPatchBySheet.main.B1.state, 'resolved');
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        projectionPatch.cellPatchBySheet.main.B1,
        'source',
      ),
      false,
    );

    const legacyAfter = await RuntimeV2LegacyTestSheets.findByIdAsync(workbookId);
    assert.deepEqual(legacyAfter.workbook, legacyBefore.workbook);
    assert.deepEqual(legacyAfter.runtimeWorkbook, legacyBefore.runtimeWorkbook);

    const cleanup = await purgeLegacyRuntimeAfterV2Migration({
      workbookId,
      tenantId: 'test',
      workspaceId: `workbook:${workbookId}`,
    });
    assert.equal(cleanup.authority, 'v2-only');
    assert.equal(cleanup.migratedAuthoringCount, 3);
    assert.equal(cleanup.legacyRuntimePurged, true);
    const v2OnlyDocument =
      await RuntimeV2LegacyTestSheets.findByIdAsync(workbookId);
    assert.equal(
      Object.prototype.hasOwnProperty.call(v2OnlyDocument, 'runtimeWorkbook'),
      false,
    );
  } finally {
    await RuntimeV2LegacyTestSheets.removeAsync({ _id: workbookId });
  }
});

test('Runtime V2 refuses legacy runtime removal before authoring migration', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const workbookId = 'wb-runtime-v2-incomplete-migration';
  await RuntimeV2LegacyTestSheets.insertAsync({
    _id: workbookId,
    workbook: {
      sheets: {
        main: {
          cells: {
            A1: { source: 'must migrate', sourceType: 'raw' },
          },
        },
      },
    },
    runtimeWorkbook: {
      sheets: {
        main: {
          cells: {
            A1: { value: 'legacy value', state: 'resolved' },
          },
        },
      },
    },
  });

  try {
    await assert.rejects(
      () =>
        purgeLegacyRuntimeAfterV2Migration({
          workbookId,
          tenantId: 'test-incomplete',
          workspaceId: `workbook:${workbookId}`,
        }),
      (error) => error.code === 'runtime_v2_migration_incomplete',
    );
    const document =
      await RuntimeV2LegacyTestSheets.findByIdAsync(workbookId);
    assert.ok(document.runtimeWorkbook);
  } finally {
    await RuntimeV2LegacyTestSheets.removeAsync({ _id: workbookId });
  }
});

test('Runtime V2 compute planner orders dependencies before dependents', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-plan',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '3' },
      { cellId: 'B1', source: '=A1 + 4' },
    ],
  });

  const plan = await planRuntimeV2ComputeCells({
    workbookId: 'wb-plan',
    sheetId: 'main',
    cellIds: ['B1', 'A1'],
  });
  assert.deepEqual(plan.executionOrder, ['A1', 'B1']);

  const computed = await computeRuntimeV2Cells({
    workbookId: 'wb-plan',
    sheetId: 'main',
    cellIds: ['B1'],
  });
  assert.deepEqual(computed.requestedCellIds, ['B1']);
  assert.deepEqual(computed.executionOrder, ['A1', 'B1']);
  assert.equal(computed.cells[1].node.outputRef.value, 7);
});

test('Runtime V2 compute planner rejects dependency cycles before execution', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-cycle',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '=B1 + 1' },
      { cellId: 'B1', source: '=A1 + 1' },
    ],
  });

  await assert.rejects(
    () =>
      planRuntimeV2ComputeCells({
        workbookId: 'wb-cycle',
        sheetId: 'main',
        cellIds: ['A1'],
      }),
    /dependency cycle/,
  );
});

test('Runtime V2 source edits mark downstream projections waiting', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-stale',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '1' },
      { cellId: 'B1', source: '=A1 + 1' },
      { cellId: 'C1', source: '=B1 + 1' },
    ],
  });
  await computeRuntimeV2Cells({
    workbookId: 'wb-stale',
    sheetId: 'main',
    cellIds: ['C1'],
  });

  const changed = await writeRuntimeV2CellSource({
    workbookId: 'wb-stale',
    sheetId: 'main',
    cellId: 'A1',
    source: '10',
  });
  assert.deepEqual(
    changed.stale.map((entry) => entry.owner.cellId),
    ['B1', 'C1'],
  );

  const stale = await readRuntimeV2CellProjections({
    workbookId: 'wb-stale',
    sheetId: 'main',
    cellIds: ['A1', 'B1', 'C1'],
  });
  assert.equal(stale.projections[0].state, 'accepted');
  assert.equal(stale.projections[1].state, 'waiting');
  assert.equal(stale.projections[1].outputRef, null);
  assert.equal(stale.projections[1].errorRef.code, 'runtime_v2_stale_dependency');
  assert.equal(stale.projections[2].state, 'waiting');

  const recomputed = await computeRuntimeV2Cells({
    workbookId: 'wb-stale',
    sheetId: 'main',
    cellIds: ['C1'],
  });
  assert.deepEqual(recomputed.executionOrder, ['A1', 'B1', 'C1']);
  assert.deepEqual(
    recomputed.cells.map((cell) => cell.node.outputRef.value),
    [10, 11, 12],
  );
});

test('Runtime V2 compute commands are durable and idempotent', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-command',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '2' },
      { cellId: 'B1', source: '=A1 + 5' },
    ],
  });

  const command = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-command',
    sheetId: 'main',
    cellIds: ['B1'],
    actorId: 'tester',
  });
  assert.equal(command.state, 'queued');

  const processed = await processRuntimeV2Command(command._id);
  assert.equal(processed.command.state, 'completed');
  assert.deepEqual(processed.result.executionOrder, ['A1', 'B1']);
  assert.equal(processed.result.cells[1].node.outputRef.value, 7);

  const reused = await processRuntimeV2Command(command._id);
  assert.equal(reused.reused, true);
  assert.equal(reused.command.state, 'completed');
  assert.deepEqual(reused.result.executionOrder, ['A1', 'B1']);
  assert.equal(reused.result.cells[1].node.outputRef.value, 7);

  const timeline = await listRuntimeV2OwnerTimeline({
    workbookId: 'wb-command',
    sheetId: 'main',
    cellId: 'B1',
  });
  assert.equal(timeline.commands.length, 1);
  assert.equal(timeline.commands[0]._id, command._id);
});

test('Runtime V2 command outbox, leases, heartbeat, and attempts are durable', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-durable-transport',
    sheetId: 'main',
    cellId: 'A1',
    source: '8',
  });
  const command = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-durable-transport',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  const pendingOutbox = await RuntimeV2Outbox.findByIdAsync(
    `outbox:${command._id}`,
  );
  assert.equal(pendingOutbox.state, 'pending');
  assert.equal(pendingOutbox.queueFamily, 'runtime.formula');

  const dispatched = await dispatchNextRuntimeV2OutboxMessage({
    workerId: 'transport-worker',
  });
  assert.equal(dispatched.command._id, command._id);
  assert.equal(dispatched.message.state, 'delivered');

  const claimed = await claimNextRuntimeV2Command({
    workerId: 'command-worker',
    leaseMs: 5000,
  });
  assert.equal(claimed._id, command._id);
  const rejectedHeartbeat = await heartbeatRuntimeV2Command(command._id, {
    workerId: 'wrong-worker',
    leaseMs: 5000,
  });
  assert.equal(rejectedHeartbeat, null);
  const heartbeat = await heartbeatRuntimeV2Command(command._id, {
    workerId: 'command-worker',
    leaseMs: 10000,
  });
  assert.equal(heartbeat.leaseOwner, 'command-worker');
  assert.ok(
    new Date(heartbeat.leaseUntil).getTime() >
      new Date(claimed.leaseUntil).getTime(),
  );

  const runningAttempt = await RuntimeV2CommandAttempts.findByIdAsync(
    `${command._id}:attempt:1`,
  );
  assert.equal(runningAttempt.state, 'running');
  assert.equal(runningAttempt.workerId, 'command-worker');

  const processed = await processRuntimeV2Command(command._id, {
    workerId: 'command-worker',
  });
  assert.equal(processed.command.state, 'completed');
  const completedAttempt = await RuntimeV2CommandAttempts.findByIdAsync(
    `${command._id}:attempt:1`,
  );
  assert.equal(completedAttempt.state, 'completed');
  assert.ok(completedAttempt.finishedAt);
});

test('Runtime V2 reuses a current completed AI dependency during downstream compute', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const workbookId = 'wb-ai-downstream-reuse';
  const sheetId = 'main';
  await writeRuntimeV2CellSources({
    workbookId,
    sheetId,
    cells: [
      { cellId: 'A1', source: 'hello' },
      {
        cellId: 'A2',
        source: 'translate @A1',
        sourceType: 'ai-value',
      },
      {
        cellId: 'A3',
        source: 'translate again @A2',
        sourceType: 'ai-value',
      },
    ],
  });
  await computeRuntimeV2Cell({ workbookId, sheetId, cellId: 'A1' });
  setRuntimeV2AIProviderExecutorForTest(async ({ messages }) => ({
    content: `result:${messages[messages.length - 1].content}`,
    providerId: 'test',
    modelId: 'test',
  }));
  const firstAI = await computeRuntimeV2Cell({
    workbookId,
    sheetId,
    cellId: 'A2',
  });
  const firstJob = await Jobs.findByIdAsync(firstAI.job.jobId);
  await runRuntimeV2AIJob({
    ...firstJob,
    attempts: 1,
    maxAttempts: 1,
  });
  const before = await Jobs.find({
    type: RUNTIME_V2_AI_JOB_TYPE,
  }).countAsync();
  const downstream = await computeRuntimeV2Cells({
    workbookId,
    sheetId,
    cellIds: ['A3'],
  });
  const reused = downstream.cells.find((cell) => cell.owner.cellId === 'A2');
  const queuedDownstream = downstream.cells.find(
    (cell) => cell.owner.cellId === 'A3',
  );
  assert.equal(reused.reused, true);
  assert.equal(reused.node.state, 'completed');
  assert.equal(queuedDownstream.node.state, 'running');
  const after = await Jobs.find({
    type: RUNTIME_V2_AI_JOB_TYPE,
  }).countAsync();
  assert.equal(after, before + 1);
  const downstreamJob = await Jobs.findByIdAsync(queuedDownstream.job.jobId);
  await runRuntimeV2AIJob({
    ...downstreamJob,
    attempts: 1,
    maxAttempts: 1,
  });
});

test('Runtime V2 recovery retries expired leases and exposes reason-coded DLQ', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-command-recovery',
    sheetId: 'main',
    cellId: 'A1',
    source: '6',
  });
  const retryCommand = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-command-recovery',
    sheetId: 'main',
    cellIds: ['A1'],
    maxAttempts: 2,
  });
  await claimNextRuntimeV2Command({
    workerId: 'crashed-worker',
    leaseMs: 5000,
  });
  const expiredAt = new Date(Date.now() - 1000);
  await RuntimeV2Commands.updateAsync(
    { _id: retryCommand._id },
    { $set: { leaseUntil: expiredAt } },
  );
  const recovered = await recoverExpiredRuntimeV2Commands();
  assert.equal(recovered.recovered.length, 1);
  assert.equal(recovered.recovered[0].state, 'queued');
  assert.equal(recovered.recovered[0].lastError.code, 'runtime_v2_command_lease_expired');
  const retryOutbox = await RuntimeV2Outbox.findByIdAsync(
    `outbox:${retryCommand._id}`,
  );
  assert.equal(retryOutbox.state, 'pending');

  await RuntimeV2Commands.updateAsync(
    { _id: retryCommand._id },
    {
      $set: {
        state: 'running',
        leaseOwner: 'crashed-worker-again',
        leaseUntil: expiredAt,
        attemptCount: 2,
      },
    },
  );
  const exhausted = await recoverExpiredRuntimeV2Commands();
  assert.equal(exhausted.deadLettered.length, 1);
  assert.equal(exhausted.deadLettered[0].state, 'dead_lettered');
  assert.equal(
    exhausted.deadLettered[0].deadLetterReason,
    'lease_expired_attempts_exhausted',
  );
  const deadLetters = await listRuntimeV2DeadLetterCommands({
    workbookId: 'wb-command-recovery',
  });
  assert.equal(deadLetters.length, 1);
  assert.equal(deadLetters[0].reason, 'lease_expired_attempts_exhausted');
  assert.equal(deadLetters[0].attemptCount, 2);
});

test('Runtime V2 queued source snapshots supersede safely and produce a new command id', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-command-snapshot',
    sheetId: 'main',
    cellId: 'A1',
    source: '1',
  });
  const oldCommand = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-command-snapshot',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  await writeRuntimeV2CellSource({
    workbookId: 'wb-command-snapshot',
    sheetId: 'main',
    cellId: 'A1',
    source: '2',
  });
  const superseded = await processRuntimeV2Command(oldCommand._id);
  assert.equal(superseded.command.state, 'canceled');
  assert.equal(
    superseded.command.lastError.code,
    'runtime_v2_command_superseded',
  );

  const currentCommand = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-command-snapshot',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  assert.notEqual(currentCommand._id, oldCommand._id);
  const current = await processRuntimeV2Command(currentCommand._id);
  assert.equal(current.command.state, 'completed');
  assert.equal(current.result.cells[0].node.outputRef.value, 2);
});

test('Runtime V2 projection rebuild command restores read models from runtime truth', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-projection-rebuild',
    sheetId: 'main',
    cellId: 'A1',
    source: '12',
  });
  await computeRuntimeV2Cell({
    workbookId: 'wb-projection-rebuild',
    sheetId: 'main',
    cellId: 'A1',
  });
  await RuntimeV2ReadModels.removeAsync({
    'owner.workbookId': 'wb-projection-rebuild',
  });
  assert.equal(
    await readRuntimeV2CellProjection({
      workbookId: 'wb-projection-rebuild',
      sheetId: 'main',
      cellId: 'A1',
    }),
    null,
  );
  const command = await enqueueRuntimeV2ProjectionRebuildCommand({
    workbookId: 'wb-projection-rebuild',
    sheetId: 'main',
  });
  assert.equal(command.queueFamily, 'runtime.projections');
  const processed = await processRuntimeV2Command(command._id);
  assert.equal(processed.command.state, 'completed');
  assert.equal(processed.result.rebuiltCount, 1);
  const rebuilt = await readRuntimeV2CellProjection({
    workbookId: 'wb-projection-rebuild',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.equal(rebuilt.state, 'completed');
  assert.equal(rebuilt.outputRef.value, 12);
});

test('Runtime V2 rollout modes and kill switches gate command execution explicitly', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-rollout-gate',
    sheetId: 'main',
    cellId: 'A1',
    source: '3',
  });
  const defaults = await readRuntimeV2Rollout('wb-rollout-gate');
  assert.equal(defaults.mode, 'execution');

  await updateRuntimeV2Rollout({
    workbookId: 'wb-rollout-gate',
    mode: 'v2-only',
    actorId: 'operator',
    reason: 'exclusive v2 authority',
  });
  const v2OnlyCommand = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-rollout-gate',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  assert.equal(v2OnlyCommand.state, 'queued');
  assert.equal(await isRuntimeV2OnlyWorkbook('wb-rollout-gate'), true);

  await updateRuntimeV2Rollout({
    workbookId: 'wb-rollout-gate',
    mode: 'shadow',
    actorId: 'operator',
    reason: 'shadow validation',
  });
  assert.equal(await isRuntimeV2OnlyWorkbook('wb-rollout-gate'), false);
  await assert.rejects(
    () =>
      enqueueRuntimeV2ComputeCommand({
        workbookId: 'wb-rollout-gate',
        sheetId: 'main',
        cellIds: ['A1'],
      }),
    (error) => error.code === 'runtime_v2_execution_not_enabled',
  );

  await updateRuntimeV2Rollout({
    workbookId: 'wb-rollout-gate',
    mode: 'execution',
    killSwitch: true,
    actorId: 'operator',
    reason: 'incident',
  });
  await assert.rejects(
    () =>
      enqueueRuntimeV2ComputeCommand({
        workbookId: 'wb-rollout-gate',
        sheetId: 'main',
        cellIds: ['A1'],
      }),
    (error) => error.code === 'runtime_v2_kill_switch_active',
  );

  await updateRuntimeV2Rollout({
    workbookId: 'wb-rollout-gate',
    mode: 'execution',
    killSwitch: false,
    actorId: 'operator',
    queueFamilies: { 'runtime.artifacts': 'shadow' },
  });
  const command = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-rollout-gate',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  assert.equal(command.state, 'queued');
  await assert.rejects(
    () =>
      requestRuntimeV2Artifact({
        workbookId: 'wb-rollout-gate',
        artifactKind: 'text',
        content: 'blocked by family gate',
      }),
    (error) => error.code === 'runtime_v2_execution_not_enabled',
  );
});

test('Runtime V2 rollout policies isolate equal workbook ids across tenants', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await updateRuntimeV2Rollout({
    tenantId: 'tenant-rollout-a',
    workspaceId: 'workspace-a',
    workbookId: 'shared-workbook',
    mode: 'shadow',
    actorId: 'operator',
  });
  await updateRuntimeV2Rollout({
    tenantId: 'tenant-rollout-b',
    workspaceId: 'workspace-b',
    workbookId: 'shared-workbook',
    mode: 'execution',
    actorId: 'operator',
  });

  const tenantA = await readRuntimeV2Rollout({
    tenantId: 'tenant-rollout-a',
    workspaceId: 'workspace-a',
    workbookId: 'shared-workbook',
  });
  const tenantB = await readRuntimeV2Rollout({
    tenantId: 'tenant-rollout-b',
    workspaceId: 'workspace-b',
    workbookId: 'shared-workbook',
  });
  assert.equal(tenantA.mode, 'shadow');
  assert.equal(tenantB.mode, 'execution');
  assert.notEqual(tenantA.rolloutId, tenantB.rolloutId);
});

test('Runtime V2 quota rejects new work before execution and commits usage', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-quota',
    workspaceId: 'workspace-quota',
    workbookId: 'wb-quota',
  };
  await updateRuntimeV2QuotaPolicy({
    ...owner,
    limits: {
      operationsPerMonth: 1,
      costMicrosPerMonth: 100,
    },
    mode: 'enforce',
    actorId: 'quota-admin',
  });
  await writeRuntimeV2CellSources({
    ...owner,
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '1' },
      { cellId: 'A2', source: '2' },
    ],
  });
  const accepted = await enqueueRuntimeV2ComputeCommand({
    ...owner,
    sheetId: 'main',
    cellIds: ['A1'],
    estimatedCostMicros: 25,
  });
  await assert.rejects(
    () =>
      enqueueRuntimeV2ComputeCommand({
        ...owner,
        sheetId: 'main',
        cellIds: ['A2'],
      }),
    (error) => error.code === 'runtime_v2_quota_exhausted',
  );
  await processRuntimeV2Command(accepted._id);
  const summary = await readRuntimeV2Usage(owner);
  assert.equal(summary.usage.usedOperations, 1);
  assert.equal(summary.usage.reservedOperations, 0);
});

test('Runtime V2 schema registry publishes immutable compatible contracts', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const baseSchema = {
    type: 'object',
    required: ['schemaVersion', 'commandId'],
    properties: {
      schemaVersion: { type: 'integer' },
      commandId: { type: 'string' },
    },
  };
  const first = await publishRuntimeV2Schema({
    name: 'runtime.command.fixture',
    version: '1.0.0',
    kind: 'command',
    schema: baseSchema,
    examples: [{ schemaVersion: 1, commandId: 'cmd:fixture' }],
  });
  assert.equal(first.reused, false);
  const nextSchema = {
    ...baseSchema,
    properties: {
      ...baseSchema.properties,
      traceId: { type: 'string' },
    },
  };
  const compatibility = compareRuntimeV2Schemas(baseSchema, nextSchema);
  assert.equal(compatibility.compatible, true);
  await publishRuntimeV2Schema({
    name: 'runtime.command.fixture',
    version: '1.1.0',
    kind: 'command',
    schema: nextSchema,
  });
  const latest = await readRuntimeV2Schema('runtime.command.fixture');
  assert.equal(latest.version, '1.1.0');
  const validation = await validateRuntimeV2SchemaPayload({
    name: 'runtime.command.fixture',
    version: '1.1.0',
    payload: { schemaVersion: 1, commandId: 'cmd:validated' },
  });
  assert.equal(validation.valid, true);
  await assert.rejects(
    () =>
      publishRuntimeV2Schema({
        name: 'runtime.command.fixture',
        version: '2.0.0',
        kind: 'command',
        schema: {
          ...nextSchema,
          required: [...nextSchema.required, 'traceId'],
        },
      }),
    (error) => error.code === 'runtime_v2_schema_incompatible',
  );
});

test('Runtime V2 audit export is tenant scoped and redacts secret fields', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-audit',
    workspaceId: 'workspace-audit',
    workbookId: 'wb-audit',
  };
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: 'audit-user',
    action: 'channel.action_requested',
    target: { kind: 'workbook', id: owner.workbookId },
    afterManifest: {
      connectorId: 'slack',
      credentialRef: 'credential-ref-must-be-redacted',
      accessToken: 'fake-token-must-be-redacted',
    },
    operationId: 'operation-audit-1',
    sourceRevision: 'source-v1',
  });
  const exported = await exportRuntimeV2Audit({
    ...owner,
    actorId: 'audit-admin',
  });
  assert.equal(exported.eventCount, 1);
  const text = await getArtifactText(exported.artifactId);
  assert.match(text, /channel\.action_requested/);
  assert.match(text, /\[REDACTED\]/);
  assert.doesNotMatch(text, /credential-ref-must-be-redacted/);
  assert.doesNotMatch(text, /fake-token-must-be-redacted/);
});

test('Runtime V2 retention requires backed-up preview and removes terminal history only', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-retention',
    workspaceId: 'workspace-retention',
    workbookId: 'wb-retention',
  };
  await writeRuntimeV2CellSource({
    ...owner,
    sheetId: 'main',
    cellId: 'A1',
    source: '8',
  });
  const command = await enqueueRuntimeV2ComputeCommand({
    ...owner,
    sheetId: 'main',
    cellIds: ['A1'],
  });
  await processRuntimeV2Command(command._id);
  const oldDate = new Date('2020-01-01T00:00:00.000Z');
  await RuntimeV2Commands.updateAsync(
    { _id: command._id },
    { $set: { updatedAt: oldDate } },
  );
  const preview = await previewRuntimeV2Retention({
    ...owner,
    cutoff: new Date('2021-01-01T00:00:00.000Z'),
    actorId: 'retention-admin',
  });
  assert.equal(preview.counts.commands, 1);
  assert.ok(preview.backupArtifactId);
  const result = await executeRuntimeV2Retention({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    approvalId: preview.approvalId,
    actorId: 'retention-admin',
  });
  assert.equal(result.counts.commands, 1);
  assert.equal(await RuntimeV2Commands.findByIdAsync(command._id), null);
  assert.ok(await readRuntimeV2CellProjection({
    ...owner,
    sheetId: 'main',
    cellId: 'A1',
  }));
});

test('Runtime V2 restore drill rebuilds projections without replaying effects', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-restore',
    workspaceId: 'workspace-restore',
    workbookId: 'wb-restore',
    sheetId: 'main',
  };
  await writeRuntimeV2CellSource({
    ...owner,
    cellId: 'A1',
    source: '13',
  });
  await computeRuntimeV2Cell({ ...owner, cellId: 'A1' });
  setRuntimeV2ChannelExecutorForTest(async () => ({
    providerRequestId: 'restore-effect-1',
    result: { messageId: 'restore-message-1' },
  }));
  const effect = await requestRuntimeV2ChannelAction({
    ...owner,
    cellId: 'A1',
    connectorId: 'slack',
    credentialRef: 'restore-credential-ref',
    action: 'send_message',
    input: { text: 'restore drill effect' },
  });
  await processRuntimeV2Command(effect.command._id);
  await RuntimeV2ReadModels.removeAsync({
    'owner.tenantId': owner.tenantId,
    'owner.workbookId': owner.workbookId,
  });
  const report = await runRuntimeV2RestoreDrill({
    ...owner,
    actorId: 'restore-admin',
  });
  assert.equal(report.status, 'passed');
  assert.equal(report.rebuiltCount, 1);
  assert.equal(report.externalEffectsBefore, 1);
  assert.equal(report.externalEffectsAfter, 1);
  assert.equal(report.externalEffectsReplayed, 0);
});

test('Runtime V2 package updates require approval on capability escalation and can roll back', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-package',
    workspaceId: 'workspace-package',
    workbookId: 'wb-package',
  };
  await updateRuntimeV2EnterprisePolicy({
    ...owner,
    packageAllowlist: ['package.enterprise'],
    reviews: {
      packageInstalls: false,
      capabilityEscalation: true,
    },
    actorId: 'enterprise-admin',
  });
  const first = await publishRuntimeV2PackageRevision({
    ...owner,
    packageId: 'package.enterprise',
    revision: '1.0.0',
    name: 'Enterprise package',
    portableSnapshot: { revision: 1 },
    manifest: { outputs: ['A1'] },
    releaseNotes: 'Initial release',
    actorId: 'publisher',
  });
  const second = await publishRuntimeV2PackageRevision({
    ...owner,
    packageId: 'package.enterprise',
    revision: '2.0.0',
    name: 'Enterprise package',
    portableSnapshot: { revision: 2 },
    manifest: {
      capabilities: { connectors: ['slack'] },
      outputs: ['A1'],
    },
    releaseNotes: 'Adds Slack delivery',
    actorId: 'publisher',
  });
  const installed = await installRuntimeV2Package({
    ...owner,
    packageId: 'package.enterprise',
    revisionId: first.packageRevision._id,
    actorId: 'installer',
  });
  assert.equal(installed.state, 'active');
  const pending = await installRuntimeV2Package({
    ...owner,
    packageId: 'package.enterprise',
    revisionId: second.packageRevision._id,
    actorId: 'installer',
  });
  assert.equal(pending.state, 'pending_approval');
  assert.equal(pending.preview.diff.escalated, true);
  const approved = await reviewRuntimeV2PackageInstall({
    ...owner,
    reviewId: pending.reviewId,
    decision: 'approve',
    actorId: 'enterprise-admin',
  });
  assert.equal(
    approved.installation.pinnedRevisionId,
    second.packageRevision._id,
  );
  const rolledBack = await rollbackRuntimeV2PackageInstall({
    ...owner,
    packageId: 'package.enterprise',
    actorId: 'enterprise-admin',
  });
  assert.equal(
    rolledBack.installation.pinnedRevisionId,
    first.packageRevision._id,
  );
});

test('Runtime V2 connector app lifecycle keeps only refs and cleans owned cursors', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-connector',
    workspaceId: 'workspace-connector',
    workbookId: 'wb-connector-app',
  };
  await updateRuntimeV2EnterprisePolicy({
    ...owner,
    connectorAllowlist: ['slack-enterprise'],
    actorId: 'enterprise-admin',
  });
  await publishRuntimeV2ConnectorApp({
    connectorId: 'slack-enterprise',
    version: '1.0.0',
    scopes: ['messages:write', 'events:read'],
    actions: { send: { inputSchema: 'slack.send.v1' } },
    webhooks: { event: { schema: 'slack.event.v1' } },
    actorId: 'connector-publisher',
  });
  const installation = await installRuntimeV2ConnectorApp({
    ...owner,
    connectorId: 'slack-enterprise',
    version: '1.0.0',
    scopes: ['messages:write'],
    credentialRef: 'credential-ref-v1',
    webhookSecretRef: 'webhook-secret-ref-v1',
    actorId: 'connector-admin',
  });
  assert.equal(installation.credentialRef, 'credential-ref-v1');
  assert.equal(
    Object.prototype.hasOwnProperty.call(installation, 'credentialValue'),
    false,
  );
  await updateRuntimeV2ConnectorCursor({
    ...owner,
    connectorId: 'slack-enterprise',
    cursorName: 'events',
    cursor: 'cursor-1',
  });
  const rotated = await rotateRuntimeV2ConnectorSecrets({
    ...owner,
    connectorId: 'slack-enterprise',
    credentialRef: 'credential-ref-v2',
    webhookSecretRef: 'webhook-secret-ref-v2',
    actorId: 'connector-admin',
  });
  assert.equal(rotated.secretVersion, 2);
  setRuntimeV2ConnectorSecretResolverForTest(async ({ secretRef }) => {
    assert.equal(secretRef, 'webhook-secret-ref-v2');
    return 'sandbox-webhook-secret';
  });
  const body = '{"event":"test"}';
  const signature = crypto
    .createHmac('sha256', 'sandbox-webhook-secret')
    .update(body)
    .digest('hex');
  const verification = await verifyRuntimeV2ConnectorWebhook({
    ...owner,
    connectorId: 'slack-enterprise',
    body,
    signature,
  });
  assert.equal(verification.verified, true);
  const removed = await uninstallRuntimeV2ConnectorApp({
    ...owner,
    connectorId: 'slack-enterprise',
    actorId: 'connector-admin',
  });
  assert.equal(removed.removedCursors, 1);
  assert.equal(removed.installation.state, 'uninstalled');
  assert.equal(removed.installation.credentialRef, '');
});

test('Runtime V2 developer sandbox runs sanitized fixtures without external effects', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const formula = await runRuntimeV2SandboxFixture({ kind: 'formula' });
  assert.equal(formula.report.state, 'passed');
  assert.equal(formula.report.result.externalEffects, 0);
  assert.equal(formula.report.productionCredentialsUsed, false);
  const channel = await runRuntimeV2SandboxFixture({ kind: 'channel' });
  assert.equal(channel.report.result.output.externalEffect, false);
  await assert.rejects(
    () =>
      runRuntimeV2SandboxFixture({
        kind: 'channel',
        fixture: {
          connectorId: 'mock',
          credentialRef: 'production-credential',
        },
      }),
    (error) => error.code === 'runtime_v2_sandbox_credential_forbidden',
  );
});

test('Runtime V2 service IAM denies undeclared cross-service actions', () => {
  assert.equal(
    assertRuntimeV2ServicePermission({
      serviceIdentity: 'projection-service',
      action: 'projection.write',
    }).allowed,
    true,
  );
  assert.throws(
    () =>
      assertRuntimeV2ServicePermission({
        serviceIdentity: 'projection-service',
        action: 'credential.resolve',
      }),
    (error) => error.code === 'runtime_v2_service_iam_forbidden',
  );
});

test('Runtime V2 artifact materialization uses immutable refs and stable manual reuse', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const requested = await requestRuntimeV2Artifact({
    workbookId: 'wb-artifact-runtime',
    sheetId: 'main',
    cellId: 'A1',
    artifactKind: 'website',
    content: '<!doctype html><title>Runtime V2</title>',
    actorId: 'artifact-user',
  });
  assert.equal(requested.operation.state, 'queued');
  assert.equal(requested.command.queueFamily, 'runtime.artifacts');
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      requested.command.payload,
      'content',
    ),
    false,
  );

  const processed = await processRuntimeV2Command(requested.command._id);
  assert.equal(processed.command.state, 'completed');
  assert.equal(processed.result.artifactRef.kind, 'artifact');
  assert.equal(processed.result.artifactRef.artifactKind, 'website');
  assert.equal(processed.result.artifactRef.fileName, 'index.html');
  assert.equal(
    await getArtifactText(processed.result.artifactRef.artifactId),
    '<!doctype html><title>Runtime V2</title>',
  );

  const repeated = await requestRuntimeV2Artifact({
    workbookId: 'wb-artifact-runtime',
    sheetId: 'main',
    cellId: 'A1',
    artifactKind: 'website',
    content: '<!doctype html><title>Runtime V2</title>',
    actorId: 'artifact-user',
  });
  assert.equal(repeated.reused, true);
  assert.equal(repeated.operation.state, 'completed');
  assert.deepEqual(
    repeated.operation.resultRef,
    processed.result.artifactRef,
  );
});

test('Runtime V2 image formula materializes an artifact projection', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  setRuntimeV2ArtifactExecutorForTest(async ({ artifactKind, content }) => {
    assert.equal(artifactKind, 'image');
    assert.equal(content, 'blue sky');
    return {
      binaryBase64: Buffer.from('runtime-v2-image').toString('base64'),
      mimeType: 'image/png',
      fileName: 'sky.png',
    };
  });
  await writeRuntimeV2CellSources({
    workbookId: 'wb-artifact-formula',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: 'blue sky', sourceType: 'raw' },
      { cellId: 'B1', source: '=image(@A1)', sourceType: 'formula' },
    ],
  });
  await computeRuntimeV2Cell({
    workbookId: 'wb-artifact-formula',
    sheetId: 'main',
    cellId: 'A1',
  });

  const result = await computeRuntimeV2Cell({
    workbookId: 'wb-artifact-formula',
    sheetId: 'main',
    cellId: 'B1',
  });

  assert.equal(result.node.state, 'completed');
  assert.equal(result.node.outputRef.kind, 'artifact');
  assert.equal(result.node.outputRef.artifactKind, 'image');
  assert.equal(result.node.outputRef.fileName, 'sky.png');
});

test('Runtime V2 private artifact dedupe is tenant scoped', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const tenantA = await requestRuntimeV2Artifact({
    tenantId: 'tenant-artifact-a',
    workspaceId: 'workspace-artifact-a',
    workbookId: 'shared-artifact-workbook',
    sheetId: 'main',
    cellId: 'A1',
    artifactKind: 'text',
    content: 'same private content',
  });
  const tenantB = await requestRuntimeV2Artifact({
    tenantId: 'tenant-artifact-b',
    workspaceId: 'workspace-artifact-b',
    workbookId: 'shared-artifact-workbook',
    sheetId: 'main',
    cellId: 'A1',
    artifactKind: 'text',
    content: 'same private content',
  });

  assert.notEqual(
    tenantA.operation.inputRef.artifactId,
    tenantB.operation.inputRef.artifactId,
  );
  assert.notEqual(
    tenantA.operation.inputRef.immutableHash,
    tenantB.operation.inputRef.immutableHash,
  );
});

test('Runtime V2 approval applies one deferred command at most once and reads passively', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-conversation-runtime',
    sheetId: 'main',
    cellId: 'A1',
    source: '9',
  });
  const approval = await createRuntimeV2ApprovalRequest({
    workbookId: 'wb-conversation-runtime',
    sheetId: 'main',
    cellId: 'A1',
    prompt: 'Run the calculation?',
    actorId: 'requester',
    deferredCommand: {
      kind: 'compute_cells',
      payload: {
        workbookId: 'wb-conversation-runtime',
        sheetId: 'main',
        cellIds: ['A1'],
      },
    },
  });
  assert.equal(approval.conversation.state, 'waiting_user');
  assert.equal(approval.actionRequest.state, 'waiting_user');
  assert.equal(
    await RuntimeV2Commands.find({ kind: 'compute_cells' }).countAsync(),
    0,
  );

  const commandCountBeforeRead = await RuntimeV2Commands.find({}).countAsync();
  const actionRequests = await listRuntimeV2ActionRequests({
    workbookId: 'wb-conversation-runtime',
  });
  const commandCountAfterRead = await RuntimeV2Commands.find({}).countAsync();
  assert.equal(actionRequests.length, 1);
  assert.equal(commandCountAfterRead, commandCountBeforeRead);

  const response = await respondRuntimeV2Conversation({
    workbookId: 'wb-conversation-runtime',
    conversationId: approval.conversation._id,
    decision: 'approve',
    responseId: 'response-approve-once',
    actorId: 'approver',
  });
  assert.equal(response.command.queueFamily, 'runtime.conversations');
  const applied = await processRuntimeV2Command(response.command._id);
  assert.equal(applied.command.state, 'completed');
  assert.equal(applied.result.decision, 'approve');
  assert.ok(applied.result.deferredCommandId);

  const target = await processRuntimeV2Command(
    applied.result.deferredCommandId,
  );
  assert.equal(target.command.state, 'completed');
  assert.equal(target.result.cells[0].node.outputRef.value, 9);

  const repeated = await respondRuntimeV2Conversation({
    workbookId: 'wb-conversation-runtime',
    conversationId: approval.conversation._id,
    decision: 'approve',
    responseId: 'response-approve-twice',
    actorId: 'approver',
  });
  assert.equal(repeated.terminal, true);
  assert.equal(
    await RuntimeV2Commands.find({ kind: 'compute_cells' }).countAsync(),
    1,
  );
  const conversation = await readRuntimeV2Conversation({
    workbookId: 'wb-conversation-runtime',
    conversationId: approval.conversation._id,
  });
  assert.equal(conversation.state, 'approved');
  assert.equal(
    conversation.deferredCommandId,
    applied.result.deferredCommandId,
  );
});

test('Runtime V2 mobile run is revision-bound, single-advance, and status-read passive', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-mobile-run',
    sheetId: 'main',
    cellId: 'A1',
    source: '4',
  });
  const created = await createRuntimeV2Run({
    workbookId: 'wb-mobile-run',
    runKind: 'mobile',
    revisionId: 'formula-revision-1',
    portableSnapshot: {
      version: 1,
      cells: [{ sheetId: 'main', cellId: 'A1', role: 'output' }],
    },
    inputBindings: { amount: 4 },
    resourceBindings: {},
    deviceId: 'device-1',
    actorId: 'mobile-user',
    steps: [
      {
        kind: 'compute_cells',
        outputName: 'result',
        payload: {
          workbookId: 'wb-mobile-run',
          sheetId: 'main',
          cellIds: ['A1'],
        },
      },
    ],
  });
  assert.equal(created.run.revisionId, 'formula-revision-1');
  assert.equal(created.run.runKind, 'mobile');
  assert.equal(created.run.portableSnapshotRef.kind, 'artifact');
  assert.deepEqual(
    created.run.capabilityManifest.commandKinds,
    ['compute_cells'],
  );

  const duplicateAdvance = await enqueueRuntimeV2RunAdvance({
    workbookId: 'wb-mobile-run',
    runId: created.run._id,
  });
  assert.equal(duplicateAdvance._id, created.advanceCommand._id);
  assert.equal(
    await RuntimeV2Commands.find({ kind: 'advance_run' }).countAsync(),
    1,
  );

  const firstAdvance = await processRuntimeV2Command(
    created.advanceCommand._id,
  );
  assert.equal(firstAdvance.result.state, 'waiting');
  assert.ok(firstAdvance.result.activeStepCommandId);

  const commandCountBeforeStatus =
    await RuntimeV2Commands.find({}).countAsync();
  const waitingProjection = await readRuntimeV2RunProjection({
    workbookId: 'wb-mobile-run',
    runId: created.run._id,
  });
  const commandCountAfterStatus =
    await RuntimeV2Commands.find({}).countAsync();
  assert.equal(waitingProjection.state, 'waiting');
  assert.equal(commandCountAfterStatus, commandCountBeforeStatus);

  await processRuntimeV2Command(firstAdvance.result.activeStepCommandId);
  const finalAdvanceCommand = await enqueueRuntimeV2RunAdvance({
    workbookId: 'wb-mobile-run',
    runId: created.run._id,
  });
  const finalAdvance = await processRuntimeV2Command(
    finalAdvanceCommand._id,
  );
  assert.equal(finalAdvance.result.state, 'completed');
  const completedProjection = await readRuntimeV2RunProjection({
    workbookId: 'wb-mobile-run',
    runId: created.run._id,
  });
  assert.equal(completedProjection.state, 'completed');
  assert.equal(
    completedProjection.outputs.result.resultSummary.states[0].state,
    'completed',
  );
});

test('Runtime V2 schedules materialize one durable occurrence without timers or read repair', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-runtime-schedule',
    sheetId: 'main',
    cellId: 'A1',
    source: '15',
  });
  const dueAt = new Date(Date.now() - 1000);
  const created = await createRuntimeV2Schedule({
    workbookId: 'wb-runtime-schedule',
    actorId: 'scheduler-user',
    runAt: dueAt,
    timezone: 'UTC',
    confirmationPolicy: 'none',
    sourceVersion: 'schedule-source-v1',
    targetDescriptor: {
      kind: 'compute_cells',
      payload: {
        workbookId: 'wb-runtime-schedule',
        sheetId: 'main',
        cellIds: ['A1'],
      },
    },
  });
  assert.equal(created.schedule.state, 'active');
  assert.equal(created.schedule.targetDescriptor.payload.sheetId, 'main');

  const commandsBeforeRead = await RuntimeV2Commands.find({}).countAsync();
  const activeProjection = await readRuntimeV2ScheduleProjection({
    workbookId: 'wb-runtime-schedule',
    scheduleId: created.schedule._id,
  });
  const commandsAfterRead = await RuntimeV2Commands.find({}).countAsync();
  assert.equal(activeProjection.state, 'active');
  assert.equal(commandsAfterRead, commandsBeforeRead);

  const sweep = await enqueueRuntimeV2ScheduleMaterialization({
    workbookId: 'wb-runtime-schedule',
    dueThrough: new Date(),
  });
  const materialized = await processRuntimeV2Command(sweep._id);
  assert.equal(materialized.result.materializedCount, 1);
  const occurrence = materialized.result.occurrences[0];
  assert.equal(occurrence.state, 'command_created');
  assert.ok(occurrence.commandId);
  assert.equal(occurrence.conversationId, '');

  const target = await processRuntimeV2Command(occurrence.commandId);
  assert.equal(target.result.cells[0].node.outputRef.value, 15);
  const occurrences = await listRuntimeV2ScheduleOccurrences({
    workbookId: 'wb-runtime-schedule',
    scheduleId: created.schedule._id,
  });
  assert.equal(occurrences.length, 1);
  const completedProjection = await readRuntimeV2ScheduleProjection({
    workbookId: 'wb-runtime-schedule',
    scheduleId: created.schedule._id,
  });
  assert.equal(completedProjection.state, 'completed');
  assert.equal(completedProjection.nextOccurrenceAt, null);

  const repeatedSweep = await enqueueRuntimeV2ScheduleMaterialization({
    workbookId: 'wb-runtime-schedule',
    dueThrough: new Date(materialized.result.dueThrough),
  });
  const repeated = await processRuntimeV2Command(repeatedSweep._id);
  assert.equal(repeated.reused, true);
  assert.equal(
    (
      await listRuntimeV2ScheduleOccurrences({
        workbookId: 'wb-runtime-schedule',
        scheduleId: created.schedule._id,
      })
    ).length,
    1,
  );
});

test('Runtime V2 channels use allowlisted credential refs, idempotency, and event cursors', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const calls = [];
  setRuntimeV2ChannelExecutorForTest(async (request) => {
    calls.push(request);
    return {
      providerRequestId: 'provider-request-1',
      result: { messageId: 'message-1', status: 'sent' },
    };
  });
  const requested = await requestRuntimeV2ChannelAction({
    workbookId: 'wb-runtime-channel',
    connectorId: 'slack',
    credentialRef: 'credential-ref-1',
    action: 'send_message',
    input: { channel: 'ops', text: 'Runtime V2 ready' },
    actorId: 'channel-user',
  });
  assert.equal(requested.command.queueFamily, 'runtime.channels');
  assert.equal(requested.command.payload.credentialRef, 'credential-ref-1');
  assert.equal(
    Object.prototype.hasOwnProperty.call(requested.command.payload, 'input'),
    false,
  );
  const processed = await processRuntimeV2Command(requested.command._id);
  assert.equal(processed.command.state, 'completed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].idempotencyKey, requested.operation.idempotencyKey);
  assert.deepEqual(
    JSON.parse(await getArtifactText(processed.result.resultRef.artifactId)),
    { messageId: 'message-1', status: 'sent' },
  );

  const repeated = await requestRuntimeV2ChannelAction({
    workbookId: 'wb-runtime-channel',
    connectorId: 'slack',
    credentialRef: 'credential-ref-1',
    action: 'send_message',
    input: { channel: 'ops', text: 'Runtime V2 ready' },
    actorId: 'channel-user',
  });
  assert.equal(repeated.reused, true);
  assert.equal(calls.length, 1);

  await assert.rejects(
    () =>
      requestRuntimeV2ChannelAction({
        workbookId: 'wb-runtime-channel',
        connectorId: 'slack',
        credentialRef: 'credential-ref-1',
        action: 'send_message',
        input: { accessToken: 'fake-must-not-be-stored' },
      }),
    (error) =>
      error.code ===
      'runtime_v2_channel_credential_material_forbidden',
  );

  const commandsBeforeEvent = await RuntimeV2Commands.find({}).countAsync();
  const firstEvent = await ingestRuntimeV2ChannelEvent({
    workbookId: 'wb-runtime-channel',
    connectorId: 'slack',
    channelId: 'ops',
    providerEventId: 'event-1',
    cursor: 'cursor-10',
    payload: { type: 'message', text: 'hello' },
  });
  const repeatedEvent = await ingestRuntimeV2ChannelEvent({
    workbookId: 'wb-runtime-channel',
    connectorId: 'slack',
    channelId: 'ops',
    providerEventId: 'event-1',
    cursor: 'cursor-10',
    payload: { type: 'message', text: 'hello' },
  });
  const commandsAfterEvent = await RuntimeV2Commands.find({}).countAsync();
  assert.equal(firstEvent.reused, false);
  assert.equal(repeatedEvent.reused, true);
  assert.equal(repeatedEvent.event._id, firstEvent.event._id);
  assert.equal(commandsAfterEvent, commandsBeforeEvent);
});

test('Runtime V2 enterprise review gates schedule activation and channel effects', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-reviewed-automation',
    workspaceId: 'workspace-reviewed-automation',
    workbookId: 'wb-reviewed-automation',
  };
  await updateRuntimeV2EnterprisePolicy({
    ...owner,
    reviews: {
      schedules: true,
      channelActions: true,
    },
    actorId: 'enterprise-admin',
  });
  await writeRuntimeV2CellSource({
    ...owner,
    sheetId: 'main',
    cellId: 'A1',
    source: '21',
  });
  const schedule = await createRuntimeV2Schedule({
    ...owner,
    actorId: 'automation-author',
    runAt: new Date(Date.now() - 1000),
    targetDescriptor: {
      kind: 'compute_cells',
      payload: {
        workbookId: owner.workbookId,
        sheetId: 'main',
        cellIds: ['A1'],
      },
    },
  });
  assert.equal(schedule.state, 'pending_approval');
  assert.equal(schedule.schedule.state, 'pending_approval');
  const beforeApprovalSweep = await enqueueRuntimeV2ScheduleMaterialization({
    ...owner,
    dueThrough: new Date(),
  });
  const beforeApprovalResult = await processRuntimeV2Command(
    beforeApprovalSweep._id,
  );
  assert.equal(beforeApprovalResult.result.materializedCount, 0);
  const approvedSchedule = await reviewRuntimeV2Schedule({
    ...owner,
    scheduleId: schedule.schedule._id,
    decision: 'approve',
    actorId: 'enterprise-reviewer',
  });
  assert.equal(approvedSchedule.schedule.state, 'active');

  const calls = [];
  setRuntimeV2ChannelExecutorForTest(async (request) => {
    calls.push(request);
    return { result: { status: 'sent' } };
  });
  const action = await requestRuntimeV2ChannelAction({
    ...owner,
    connectorId: 'slack',
    credentialRef: 'credential-ref-reviewed',
    action: 'send_message',
    input: { channel: 'ops', text: 'approved effect' },
    actorId: 'automation-author',
  });
  assert.equal(action.state, 'pending_approval');
  assert.equal(action.command, null);
  assert.equal(calls.length, 0);
  const approvedAction = await reviewRuntimeV2ChannelAction({
    ...owner,
    operationId: action.operation._id,
    decision: 'approve',
    actorId: 'enterprise-reviewer',
  });
  assert.equal(approvedAction.operation.state, 'queued');
  await processRuntimeV2Command(approvedAction.command._id);
  assert.equal(calls.length, 1);
});

test('Runtime V2 10k mixed-operation admission respects every active limit', () => {
  const families = [
    'runtime.formula',
    'runtime.ai',
    'runtime.artifacts',
    'runtime.channels',
    'runtime.virtual',
    'runtime.mobile',
    'runtime.schedules',
    'runtime.projections',
  ];
  const operations = Array.from({ length: 10000 }, (_value, index) => ({
    tenantId: `tenant-${index % 10}`,
    workbookId: `workbook-${index % 200}`,
    runId: `run-${index % 400}`,
    providerId: `provider-${index % 20}`,
    credentialRef: `credential-${index % 100}`,
    queueFamily: families[index % families.length],
  }));
  const result = simulateRuntimeV2Admission({
    operations,
    policy: {
      tenantActiveLimit: 120,
      workbookActiveLimit: 12,
      runActiveLimit: 4,
      providerActiveLimit: 30,
      credentialActiveLimit: 3,
      queueFamilyActiveLimit: 40,
    },
  });
  assert.equal(result.inputCount, 10000);
  assert.equal(result.admittedCount + result.deferredCount, 10000);
  assert.ok(result.deferredCount > 0);
  assert.ok(result.maxima.tenant <= 120);
  assert.ok(result.maxima.workbook <= 12);
  assert.ok(result.maxima.run <= 4);
  assert.ok(result.maxima.provider <= 30);
  assert.ok(result.maxima.credential <= 3);
  assert.ok(result.maxima.queueFamily <= 40);
});

test('Runtime V2 governor enforces active limits and releases permits after completion', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await updateRuntimeV2GovernorPolicy({
    tenantId: 'scale-tenant',
    tenantActiveLimit: 1,
    workbookActiveLimit: 1,
    queueFamilyLimits: { 'runtime.formula': 1 },
    retryBudgetPerMinute: 10,
    circuitFailureThreshold: 5,
    circuitOpenMs: 60000,
  });
  await writeRuntimeV2CellSource({
    tenantId: 'scale-tenant',
    workbookId: 'wb-scale-1',
    sheetId: 'main',
    cellId: 'A1',
    source: '1',
  });
  await writeRuntimeV2CellSource({
    tenantId: 'scale-tenant',
    workbookId: 'wb-scale-2',
    sheetId: 'main',
    cellId: 'A1',
    source: '2',
  });
  const firstCommand = await enqueueRuntimeV2ComputeCommand({
    tenantId: 'scale-tenant',
    workbookId: 'wb-scale-1',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  const secondCommand = await enqueueRuntimeV2ComputeCommand({
    tenantId: 'scale-tenant',
    workbookId: 'wb-scale-2',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  const firstClaim = await claimNextRuntimeV2Command({
    workerId: 'scale-worker-1',
  });
  assert.equal(firstClaim._id, firstCommand._id);
  const blockedClaim = await claimNextRuntimeV2Command({
    workerId: 'scale-worker-2',
  });
  assert.equal(blockedClaim, null);
  const backpressured = await readRuntimeV2Command(secondCommand._id);
  assert.equal(backpressured.state, 'queued');
  assert.equal(backpressured.attemptCount, 0);
  assert.equal(backpressured.lastError.code, 'runtime_v2_backpressure');

  const activeStatus = await readRuntimeV2GovernorStatus({
    tenantId: 'scale-tenant',
  });
  assert.equal(activeStatus.activePermitCount, 1);
  await processRuntimeV2Command(firstCommand._id, {
    workerId: 'scale-worker-1',
  });
  assert.equal(
    (
      await readRuntimeV2GovernorStatus({
        tenantId: 'scale-tenant',
      })
    ).activePermitCount,
    0,
  );

  await RuntimeV2Commands.updateAsync(
    { _id: secondCommand._id },
    { $set: { notBeforeAt: new Date(Date.now() - 1) } },
  );
  const secondClaim = await claimNextRuntimeV2Command({
    workerId: 'scale-worker-2',
  });
  assert.equal(secondClaim._id, secondCommand._id);
  const secondResult = await processRuntimeV2Command(secondCommand._id, {
    workerId: 'scale-worker-2',
  });
  assert.equal(secondResult.result.cells[0].node.outputRef.value, 2);
});

test('Runtime V2 retry budgets and circuit breakers prevent provider retry storms', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await updateRuntimeV2GovernorPolicy({
    tenantId: 'provider-tenant',
    tenantActiveLimit: 10,
    workbookActiveLimit: 10,
    queueFamilyLimits: { 'runtime.channels': 10 },
    retryBudgetPerMinute: 1,
    circuitFailureThreshold: 100,
    circuitOpenMs: 60000,
  });
  setRuntimeV2ChannelExecutorForTest(async () => {
    const error = new Error('Provider unavailable');
    error.code = 'provider_unavailable';
    error.retryable = true;
    throw error;
  });
  const first = await requestRuntimeV2ChannelAction({
    tenantId: 'provider-tenant',
    workbookId: 'wb-provider-governor',
    connectorId: 'slack',
    credentialRef: 'credential-ref',
    action: 'send_message',
    input: { text: 'first' },
  });
  const second = await requestRuntimeV2ChannelAction({
    tenantId: 'provider-tenant',
    workbookId: 'wb-provider-governor',
    connectorId: 'slack',
    credentialRef: 'credential-ref',
    action: 'send_message',
    input: { text: 'second' },
  });
  const firstFailure = await processRuntimeV2Command(first.command._id);
  assert.equal(firstFailure.command.state, 'queued');
  const secondFailure = await processRuntimeV2Command(second.command._id);
  assert.equal(secondFailure.command.state, 'dead_lettered');
  assert.equal(
    secondFailure.command.deadLetterReason,
    'retry_budget_exhausted',
  );

  await updateRuntimeV2GovernorPolicy({
    tenantId: 'provider-tenant',
    tenantActiveLimit: 10,
    workbookActiveLimit: 10,
    queueFamilyLimits: { 'runtime.channels': 10 },
    retryBudgetPerMinute: 1,
    circuitFailureThreshold: 1,
    circuitOpenMs: 60000,
  });
  const third = await requestRuntimeV2ChannelAction({
    tenantId: 'provider-tenant',
    workbookId: 'wb-provider-governor',
    connectorId: 'slack',
    credentialRef: 'credential-ref',
    action: 'send_message',
    input: { text: 'third' },
  });
  await processRuntimeV2Command(third.command._id);
  const circuit = await readRuntimeV2Circuit({
    tenantId: 'provider-tenant',
    queueFamily: 'runtime.channels',
  });
  assert.equal(circuit.state, 'open');

  const fourth = await requestRuntimeV2ChannelAction({
    tenantId: 'provider-tenant',
    workbookId: 'wb-provider-governor',
    connectorId: 'slack',
    credentialRef: 'credential-ref',
    action: 'send_message',
    input: { text: 'fourth' },
  });
  const circuitDeferred = await processRuntimeV2Command(
    fourth.command._id,
  );
  assert.equal(circuitDeferred.command.state, 'queued');
  assert.equal(circuitDeferred.command.attemptCount, 0);
  assert.equal(
    circuitDeferred.command.lastError.code,
    'runtime_v2_circuit_open',
  );
});

test('Runtime V2 workers claim explicit queue families and honor durable drain mode', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-worker-pools',
    sheetId: 'main',
    cellId: 'A1',
    source: '5',
  });
  const formulaCommand = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-worker-pools',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  const projectionCommand =
    await enqueueRuntimeV2ProjectionRebuildCommand({
      workbookId: 'wb-worker-pools',
      sheetId: 'main',
    });

  const projectionClaim = await claimNextRuntimeV2Command({
    workerId: 'projection-worker',
    queueFamilies: ['runtime.projections'],
  });
  assert.equal(projectionClaim._id, projectionCommand._id);
  assert.equal(projectionClaim.queueFamily, 'runtime.projections');

  const formulaClaim = await claimNextRuntimeV2Command({
    workerId: 'formula-worker',
    queueFamilies: ['runtime.formula'],
  });
  assert.equal(formulaClaim._id, formulaCommand._id);
  await processRuntimeV2Command(formulaClaim._id, {
    workerId: 'formula-worker',
  });
  await processRuntimeV2Command(projectionClaim._id, {
    workerId: 'projection-worker',
  });

  await writeRuntimeV2CellSource({
    workbookId: 'wb-worker-pools',
    sheetId: 'main',
    cellId: 'A1',
    source: '6',
  });
  await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-worker-pools',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  await updateRuntimeV2WorkerControl({
    workerId: 'formula-worker',
    draining: true,
    queueFamilies: ['runtime.formula'],
    reason: 'deploy',
  });
  assert.equal(
    await claimNextRuntimeV2Command({
      workerId: 'formula-worker',
      queueFamilies: ['runtime.formula'],
    }),
    null,
  );
  await updateRuntimeV2WorkerControl({
    workerId: 'formula-worker',
    draining: false,
  });
  const afterDrain = await claimNextRuntimeV2Command({
    workerId: 'formula-worker',
    queueFamilies: ['runtime.formula'],
  });
  assert.equal(afterDrain.queueFamily, 'runtime.formula');
});

test('Runtime V2 event consumers use durable monotonic cursors and quarantine poison events', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-event-stream',
    sheetId: 'main',
    cellId: 'A1',
    source: '7',
  });
  await computeRuntimeV2Cell({
    workbookId: 'wb-event-stream',
    sheetId: 'main',
    cellId: 'A1',
  });
  const first = await pullRuntimeV2ServiceEvents({
    service: 'projection-service',
    partition: 'wb-event-stream',
    workbookId: 'wb-event-stream',
    limit: 100,
  });
  assert.ok(first.events.length >= 2);
  await acknowledgeRuntimeV2ServiceCursor({
    service: 'projection-service',
    partition: 'wb-event-stream',
    cursor: first.nextCursor,
  });
  const empty = await pullRuntimeV2ServiceEvents({
    service: 'projection-service',
    partition: 'wb-event-stream',
    workbookId: 'wb-event-stream',
  });
  assert.equal(empty.events.length, 0);
  const cursorBeforeOldAck = await readRuntimeV2ServiceCursor({
    service: 'projection-service',
    partition: 'wb-event-stream',
  });
  await acknowledgeRuntimeV2ServiceCursor({
    service: 'projection-service',
    partition: 'wb-event-stream',
    cursor: first.events.length
      ? `${new Date(first.events[0].createdAt).toISOString()}|${first.events[0]._id}`
      : first.nextCursor,
  });
  const cursorAfterOldAck = await readRuntimeV2ServiceCursor({
    service: 'projection-service',
    partition: 'wb-event-stream',
  });
  assert.equal(cursorAfterOldAck.cursor, cursorBeforeOldAck.cursor);

  const coalesced = await coalesceRuntimeV2WorkbookPatchEvents({
    service: 'coalescing-service',
    partition: 'wb-event-stream',
    workbookId: 'wb-event-stream',
  });
  assert.equal(coalesced.coalescedEventCount, 1);
  assert.equal(coalesced.projections.length, 1);

  await RuntimeV2Events.insertAsync({
    _id: 'event-poison-schema',
    schemaVersion: 999,
    owner: {
      tenantId: 'local',
      workbookId: 'wb-event-stream',
      sheetId: 'main',
      cellId: 'A1',
    },
    type: 'runtime_v2.poison_fixture',
    payload: {},
    createdAt: new Date(Date.now() + 1000),
  });
  const handled = [];
  const consumed = await consumeRuntimeV2ServiceEvents(
    {
      service: 'audit-service',
      partition: 'wb-event-stream',
      workbookId: 'wb-event-stream',
      limit: 100,
    },
    async (event) => {
      handled.push(event._id);
    },
  );
  assert.ok(handled.length >= 2);
  assert.deepEqual(consumed.quarantined, ['event-poison-schema']);
  assert.equal(
    consumed.processed.includes('event-poison-schema'),
    false,
  );
});

test('Runtime V2 service cursors isolate equal service partitions across tenants', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const createdAt = new Date();
  await RuntimeV2Events.insertAsync({
    _id: 'event-cursor-tenant-a',
    schemaVersion: 1,
    owner: {
      tenantId: 'cursor-tenant-a',
      workspaceId: 'cursor-workspace-a',
      workbookId: 'cursor-workbook',
      sheetId: 'main',
      cellId: 'A1',
    },
    type: 'runtime_v2.cursor_fixture',
    payload: {},
    createdAt,
  });
  await RuntimeV2Events.insertAsync({
    _id: 'event-cursor-tenant-b',
    schemaVersion: 1,
    owner: {
      tenantId: 'cursor-tenant-b',
      workspaceId: 'cursor-workspace-b',
      workbookId: 'cursor-workbook',
      sheetId: 'main',
      cellId: 'A1',
    },
    type: 'runtime_v2.cursor_fixture',
    payload: {},
    createdAt,
  });
  const tenantA = await pullRuntimeV2ServiceEvents({
    tenantId: 'cursor-tenant-a',
    service: 'projection-service',
    partition: 'same-partition',
  });
  assert.deepEqual(
    tenantA.events.map((event) => event._id),
    ['event-cursor-tenant-a'],
  );
  await acknowledgeRuntimeV2ServiceCursor({
    tenantId: 'cursor-tenant-a',
    service: 'projection-service',
    partition: 'same-partition',
    cursor: tenantA.nextCursor,
  });
  assert.equal(
    await readRuntimeV2ServiceCursor({
      tenantId: 'cursor-tenant-b',
      service: 'projection-service',
      partition: 'same-partition',
    }),
    null,
  );
  const tenantB = await pullRuntimeV2ServiceEvents({
    tenantId: 'cursor-tenant-b',
    service: 'projection-service',
    partition: 'same-partition',
  });
  assert.deepEqual(
    tenantB.events.map((event) => event._id),
    ['event-cursor-tenant-b'],
  );
});

test('Runtime V2 workers can claim and process the next due command', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-worker',
    sheetId: 'main',
    cells: [
      { cellId: 'A1', source: '3' },
      { cellId: 'B1', source: '=A1 * 4' },
    ],
  });

  const command = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-worker',
    sheetId: 'main',
    cellIds: ['B1'],
    actorId: 'worker-test',
  });

  const claimed = await claimNextRuntimeV2Command({
    workerId: 'test-worker',
    leaseMs: 5000,
  });
  assert.equal(claimed._id, command._id);
  assert.equal(claimed.state, 'running');
  assert.equal(claimed.leaseOwner, 'test-worker');
  assert.ok(claimed.leaseUntil);
  assert.equal(claimed.attemptCount, 1);

  const none = await claimNextRuntimeV2Command({ workerId: 'test-worker-2' });
  assert.equal(none, null);

  const processed = await processRuntimeV2Command(command._id, {
    workerId: 'test-worker',
  });
  assert.equal(processed.command.state, 'completed');
  assert.equal(processed.command.leaseOwner, null);
  assert.deepEqual(processed.result.executionOrder, ['A1', 'B1']);
  assert.equal(processed.result.cells[1].node.outputRef.value, 12);

  const stored = await readRuntimeV2Command(command._id);
  assert.equal(stored.resultSummary.states[1].state, 'completed');
});

test('Runtime V2 worker can process-next without a separate claim request', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-process-next',
    sheetId: 'main',
    cellId: 'A1',
    source: '9',
  });
  await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-process-next',
    sheetId: 'main',
    cellIds: ['A1'],
  });

  const processed = await processNextRuntimeV2Command({
    workerId: 'next-worker',
  });
  assert.equal(processed.command.state, 'completed');
  assert.equal(processed.result.cells[0].node.outputRef.value, 9);

  const empty = await processNextRuntimeV2Command({
    workerId: 'next-worker',
  });
  assert.equal(empty.command, null);
  assert.equal(empty.result, null);
});

test('Runtime V2 command lifecycle supports cancel, retry, and dead-letter recovery', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-lifecycle',
    sheetId: 'main',
    cellId: 'A1',
    source: '4',
  });

  const command = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-lifecycle',
    sheetId: 'main',
    cellIds: ['A1'],
  });

  const canceled = await cancelRuntimeV2Command(command._id, {
    actorId: 'operator',
    reason: 'test_cancel',
  });
  assert.equal(canceled.canceled, true);
  assert.equal(canceled.command.state, 'canceled');
  assert.equal(canceled.command.leaseOwner, null);

  const processCanceled = await processRuntimeV2Command(command._id);
  assert.equal(processCanceled.reused, true);
  assert.equal(processCanceled.command.state, 'canceled');
  assert.equal(processCanceled.result, null);

  const retried = await retryRuntimeV2Command(command._id, {
    reason: 'test_retry',
    delayMs: 5,
  });
  assert.equal(retried.retried, true);
  assert.equal(retried.command.state, 'queued');
  assert.ok(retried.command.notBeforeAt);

  const deadLettered = await deadLetterRuntimeV2Command(command._id, {
    actorId: 'operator',
    reason: 'poison_message',
  });
  assert.equal(deadLettered.deadLettered, true);
  assert.equal(deadLettered.command.state, 'dead_lettered');

  const processDeadLettered = await processRuntimeV2Command(command._id);
  assert.equal(processDeadLettered.reused, true);
  assert.equal(processDeadLettered.command.state, 'dead_lettered');

  const retryFromDeadLetter = await retryRuntimeV2Command(command._id, {
    reason: 'operator_requeue',
  });
  assert.equal(retryFromDeadLetter.retried, true);
  assert.equal(retryFromDeadLetter.command.state, 'queued');
});

test('Runtime V2 incompatible command schemas are dead-lettered as poison messages', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await RuntimeV2Commands.insertAsync({
    _id: 'cmd:poison-schema',
    schemaVersion: 999,
    kind: 'compute_cells',
    state: 'queued',
    payload: {
      workbookId: 'wb-poison',
      sheetId: 'main',
      cellIds: ['A1'],
      actorId: 'tester',
    },
    idempotencyKey: 'cmd:poison-schema',
    attemptCount: 0,
    notBeforeAt: new Date(),
  });

  const processed = await processRuntimeV2Command('cmd:poison-schema');
  assert.equal(processed.result, null);
  assert.equal(processed.command.state, 'dead_lettered');
  assert.equal(processed.command.deadLetterReason, 'runtime_v2_unsupported_command_schema');
  assert.equal(processed.command.lastError.code, 'runtime_v2_unsupported_command_schema');
  assert.equal(processed.schemaError.details.expectedSchemaVersion, 1);
});

test('Runtime V2 events and commands persist schema versions', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-schema',
    sheetId: 'main',
    cellId: 'A1',
    source: '1',
  });
  const command = await enqueueRuntimeV2ComputeCommand({
    workbookId: 'wb-schema',
    sheetId: 'main',
    cellIds: ['A1'],
  });
  assert.equal(command.schemaVersion, 1);

  const feed = await listRuntimeV2RealtimeEvents({
    workbookId: 'wb-schema',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.ok(feed.events.length >= 1);
  assert.ok(feed.events.every((event) => event.schemaVersion === 1));
});

test('Runtime V2 realtime feed exposes cursor-based projection events without mutation', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-realtime',
    sheetId: 'main',
    cellId: 'A1',
    source: '5',
  });
  await computeRuntimeV2Cells({
    workbookId: 'wb-realtime',
    sheetId: 'main',
    cellIds: ['A1'],
  });

  const firstPage = await listRuntimeV2RealtimeEvents({
    workbookId: 'wb-realtime',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.ok(firstPage.events.length >= 2);
  assert.equal(firstPage.events[0].runtime, 'v2');
  assert.equal(firstPage.events[0].schemaVersion, 1);
  assert.equal(firstPage.events[0].owner.cellId, 'A1');
  assert.ok(firstPage.events[0].cursor);
  assert.ok(firstPage.events.some((event) => event.type === 'workbook.patch'));
  assert.ok(firstPage.recovery.projectionEndpoint.includes('/api/v2/projections/'));
  assert.ok(firstPage.events.every((event) => Number.isFinite(event.projectionSequence)));
  const projectionSequences = firstPage.events
    .filter((event) => event.type === 'workbook.patch')
    .map((event) => event.projectionSequence);
  assert.deepEqual(projectionSequences, [...projectionSequences].sort((a, b) => a - b));
  assert.ok(Math.max(...projectionSequences) >= 2);

  const afterLast = await listRuntimeV2RealtimeEvents(
    {
      workbookId: 'wb-realtime',
      sheetId: 'main',
      cellId: 'A1',
    },
    { after: firstPage.cursor },
  );
  assert.equal(afterLast.events.length, 0);
  assert.equal(afterLast.cursor, firstPage.cursor);
});

test('Runtime V2 router supports Stage 0 write/compute/projection/timeline flow', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await withRuntimeV2TestServer(async (baseUrl) => {
    const write = await fetch(
      `${baseUrl}/api/v2/authoring/workbooks/wb-2/sheets/main/cells/A1`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: '7' }),
      },
    );
    const writePayload = await write.json();
    assert.equal(write.status, 200);
    assert.equal(writePayload.node.state, 'accepted');

    const compute = await fetch(
      `${baseUrl}/api/v2/runtime/workbooks/wb-2/sheets/main/cells/A1/compute`,
      { method: 'POST' },
    );
    const computePayload = await compute.json();
    assert.equal(compute.status, 200);
    assert.equal(computePayload.command.state, 'completed');
    assert.equal(computePayload.node.state, 'completed');
    assert.equal(computePayload.node.outputRef.value, 7);

    const projection = await fetch(
      `${baseUrl}/api/v2/projections/workbooks/wb-2/sheets/main/cells/A1`,
    );
    const projectionPayload = await projection.json();
    assert.equal(projection.status, 200);
    assert.equal(projectionPayload.projection.outputRef.value, 7);
    assert.equal(projectionPayload.projection.projectionVersion, 2);
    assert.equal(projectionPayload.projection.projectionSequence, 2);
    assert.ok(projectionPayload.projection.projectionSequenceId);
    assert.ok(projectionPayload.projection.projectionFingerprint);
    const sequenceRow = await RuntimeV2ProjectionSequences.findByIdAsync(
      projectionPayload.projection.projectionSequenceId,
    );
    assert.equal(sequenceRow.projectionSequence, 2);
    assert.equal(
      sequenceRow.projectionFingerprint,
      projectionPayload.projection.projectionFingerprint,
    );

    const timeline = await fetch(
      `${baseUrl}/api/v2/runtime/workbooks/wb-2/sheets/main/cells/A1/timeline`,
    );
    const timelinePayload = await timeline.json();
    assert.equal(timeline.status, 200);
    assert.equal(timelinePayload.timeline.commands.length, 1);
    assert.ok(timelinePayload.timeline.operations.length >= 1);
    assert.ok(timelinePayload.timeline.events.length >= 2);

    const events = await fetch(
      `${baseUrl}/api/v2/realtime/workbooks/wb-2/sheets/main/cells/A1/events`,
    );
    const eventsPayload = await events.json();
    assert.equal(events.status, 200);
    assert.ok(eventsPayload.feed.events.length >= 2);
    assert.equal(eventsPayload.feed.events[0].owner.cellId, 'A1');
    assert.ok(eventsPayload.feed.cursor);
    assert.ok(eventsPayload.feed.events.every((event) => Number.isFinite(event.projectionSequence)));
  });
});

test('Runtime V2 router supports Stage 0 batch grid flow', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await withRuntimeV2TestServer(async (baseUrl) => {
    const write = await fetch(
      `${baseUrl}/api/v2/authoring/workbooks/wb-router-batch/sheets/main/cells`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cells: [
            { cellId: 'A1', source: '10' },
            { cellId: 'B1', source: '=A1 * 2' },
          ],
        }),
      },
    );
    const writePayload = await write.json();
    assert.equal(write.status, 200);
    assert.equal(writePayload.cells.length, 2);

    const compute = await fetch(
      `${baseUrl}/api/v2/runtime/workbooks/wb-router-batch/sheets/main/compute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ range: 'A1:B1' }),
      },
    );
    const computePayload = await compute.json();
    assert.equal(compute.status, 200);
    assert.equal(computePayload.command.state, 'completed');
    assert.deepEqual(computePayload.executionOrder, ['A1', 'B1']);
    assert.deepEqual(
      computePayload.cells.map((cell) => cell.node.outputRef.value),
      [10, 20],
    );

    const projections = await fetch(
      `${baseUrl}/api/v2/projections/workbooks/wb-router-batch/sheets/main/cells?range=A1:B1`,
    );
    const projectionsPayload = await projections.json();
    assert.equal(projections.status, 200);
    assert.deepEqual(
      projectionsPayload.projections.map((projection) => projection.outputRef.value),
      [10, 20],
    );
  });
});

test('Runtime V2 provider policy blocks AI before durable provider enqueue', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    tenantId: 'tenant-ai-policy',
    workspaceId: 'workspace-ai-policy',
    workbookId: 'wb-ai-policy',
  };
  await updateRuntimeV2EnterprisePolicy({
    ...owner,
    providerAllowlist: ['approved-provider'],
    actorId: 'enterprise-admin',
  });
  await writeRuntimeV2CellSource({
    ...owner,
    sheetId: 'main',
    cellId: 'A1',
    source: 'Generate a summary',
    sourceType: 'ai-value',
    ai: {
      providerId: 'blocked-provider',
      modelId: 'blocked-model',
    },
  });
  const jobsBefore = await Jobs.find({
    type: RUNTIME_V2_AI_JOB_TYPE,
  }).countAsync();
  await assert.rejects(
    () =>
      computeRuntimeV2Cell({
        ...owner,
        sheetId: 'main',
        cellId: 'A1',
        actorId: 'ai-user',
      }),
    (error) => error.code === 'runtime_v2_provider_policy_forbidden',
  );
  const jobsAfter = await Jobs.find({
    type: RUNTIME_V2_AI_JOB_TYPE,
  }).countAsync();
  assert.equal(jobsAfter, jobsBefore);
});

test('Runtime V2 AI value operation applies one durable provider result', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai',
    sheetId: 'main',
    cellId: 'A1',
    source: 'customer context',
  });
  await computeRuntimeV2Cell({
    workbookId: 'wb-ai',
    sheetId: 'main',
    cellId: 'A1',
  });
  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai',
    sheetId: 'main',
    cellId: 'B1',
    source: 'Write a summary for @A1',
    sourceType: 'ai-value',
    ai: {
      systemPrompt: 'Be concise.',
      providerId: 'test-provider',
      modelId: 'test-model',
    },
  });
  const queued = await computeRuntimeV2Cell({
    workbookId: 'wb-ai',
    sheetId: 'main',
    cellId: 'B1',
    actorId: 'user-ai',
  });
  assert.equal(queued.node.state, 'running');
  assert.equal(queued.operation.kind, 'ai_value');
  assert.ok(queued.job.jobId);

  let receivedPayload = null;
  setRuntimeV2AIProviderExecutorForTest(async (payload) => {
    receivedPayload = payload;
    return {
      content: 'Concise customer summary',
      providerId: 'test-provider',
      modelId: 'test-model',
    };
  });
  const job = await Jobs.findByIdAsync(queued.job.jobId);
  assert.equal(job.type, RUNTIME_V2_AI_JOB_TYPE);
  const outcome = await runRuntimeV2AIJob({
    ...job,
    attempts: 1,
    maxAttempts: 1,
  });
  assert.equal(outcome.result, 'Concise customer summary');
  assert.equal(outcome.resultMeta.appliedToRuntimeV2, true);
  assert.deepEqual(receivedPayload.messages, [
    { role: 'system', content: 'Be concise.' },
    { role: 'user', content: 'Write a summary for customer context' },
  ]);

  const projection = await readRuntimeV2CellProjection({
    workbookId: 'wb-ai',
    sheetId: 'main',
    cellId: 'B1',
  });
  assert.equal(projection.state, 'completed');
  assert.equal(projection.outputRef.value, 'Concise customer summary');
});

test('Runtime V2 AI operation identity changes with dependency output', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const owner = {
    workbookId: 'wb-ai-dependency-identity',
    sheetId: 'main',
  };
  await writeRuntimeV2CellSources({
    ...owner,
    cells: [
      { cellId: 'A1', source: 'cat', sourceType: 'raw' },
      {
        cellId: 'B1',
        source: 'Translate @A1',
        sourceType: 'ai-value',
      },
    ],
  });
  await computeRuntimeV2Cell({ ...owner, cellId: 'A1' });
  const first = await computeRuntimeV2Cell({
    ...owner,
    cellId: 'B1',
    actorId: 'dependency-user',
  });
  setRuntimeV2AIProviderExecutorForTest(async (payload) => ({
    content: payload.messages[0].content.includes('cat') ? 'кошка' : 'собака',
    providerId: 'test-provider',
    modelId: 'test-model',
  }));
  await runRuntimeV2AIJob({
    ...(await Jobs.findByIdAsync(first.job.jobId)),
    attempts: 1,
    maxAttempts: 1,
  });

  await writeRuntimeV2CellSource({
    ...owner,
    cellId: 'A1',
    source: 'dog',
    sourceType: 'raw',
  });
  await computeRuntimeV2Cell({ ...owner, cellId: 'A1' });
  const second = await computeRuntimeV2Cell({
    ...owner,
    cellId: 'B1',
    actorId: 'dependency-user',
  });

  assert.notEqual(second.operation._id, first.operation._id);
  assert.notEqual(second.job.jobId, first.job.jobId);
  await runRuntimeV2AIJob({
    ...(await Jobs.findByIdAsync(second.job.jobId)),
    attempts: 1,
    maxAttempts: 1,
  });
  const projection = await readRuntimeV2CellProjection({
    ...owner,
    cellId: 'B1',
  });
  assert.equal(projection.state, 'completed');
  assert.equal(projection.outputRef.value, 'собака');
});

test('Runtime V2 stale AI result cannot overwrite a newer source version', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai-stale',
    sheetId: 'main',
    cellId: 'A1',
    source: 'first prompt',
    sourceType: 'ai-value',
  });
  const queued = await computeRuntimeV2Cell({
    workbookId: 'wb-ai-stale',
    sheetId: 'main',
    cellId: 'A1',
  });
  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai-stale',
    sheetId: 'main',
    cellId: 'A1',
    source: 'newer prompt',
    sourceType: 'ai-value',
  });
  setRuntimeV2AIProviderExecutorForTest(async () => ({
    content: 'stale provider result',
    providerId: 'test-provider',
    modelId: 'test-model',
  }));
  const job = await Jobs.findByIdAsync(queued.job.jobId);
  const outcome = await runRuntimeV2AIJob({
    ...job,
    attempts: 1,
    maxAttempts: 1,
  });
  assert.equal(outcome.resultMeta.skipped, true);
  assert.equal(outcome.resultMeta.reason, 'source_version_changed');

  const projection = await readRuntimeV2CellProjection({
    workbookId: 'wb-ai-stale',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.equal(projection.state, 'accepted');
  assert.equal(projection.outputRef, null);
});

test('Runtime V2 AI control outcomes remain waiting and never become output values', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai-control',
    sheetId: 'main',
    cellId: 'A1',
    source: 'prompt',
    sourceType: 'ai-value',
  });
  const first = await computeRuntimeV2Cell({
    workbookId: 'wb-ai-control',
    sheetId: 'main',
    cellId: 'A1',
  });
  const duplicate = await computeRuntimeV2Cell({
    workbookId: 'wb-ai-control',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.equal(duplicate.job.jobId, first.job.jobId);

  setRuntimeV2AIProviderExecutorForTest(async () => ({
    skipped: true,
    reason: 'waiting_dependencies',
    message: 'Waiting for dependencies',
  }));
  const job = await Jobs.findByIdAsync(first.job.jobId);
  const outcome = await runRuntimeV2AIJob({
    ...job,
    attempts: 1,
    maxAttempts: 1,
  });
  assert.equal(outcome.result, '');
  assert.equal(outcome.resultMeta.skipped, true);

  const projection = await readRuntimeV2CellProjection({
    workbookId: 'wb-ai-control',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.equal(projection.state, 'waiting');
  assert.equal(projection.outputRef, null);
  assert.equal(projection.errorRef.reason, 'waiting_dependencies');
});

test('Runtime V2 final AI provider failure produces a typed failed projection', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai-failure',
    sheetId: 'main',
    cellId: 'A1',
    source: 'prompt',
    sourceType: 'ai-value',
  });
  const queued = await computeRuntimeV2Cell({
    workbookId: 'wb-ai-failure',
    sheetId: 'main',
    cellId: 'A1',
  });
  setRuntimeV2AIProviderExecutorForTest(async () => {
    throw Object.assign(new Error('Provider is not configured'), { providerRequestRejected: true });
  });
  const job = await Jobs.findByIdAsync(queued.job.jobId);
  await assert.rejects(
    runRuntimeV2AIJob({
      ...job,
      attempts: 3,
      maxAttempts: 3,
    }),
    /not configured/,
  );

  const projection = await readRuntimeV2CellProjection({
    workbookId: 'wb-ai-failure',
    sheetId: 'main',
    cellId: 'A1',
  });
  assert.equal(projection.state, 'failed');
  assert.equal(projection.outputRef, null);
  assert.equal(projection.errorRef.code, 'runtime_v2_ai_provider_unconfigured');
  assert.equal(projection.errorRef.retryable, false);
});

test('Runtime V2 LIST spill is source-output-version owned and invalidates downstream', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-ai-list',
    sheetId: 'main',
    cells: [
      {
        cellId: 'B1',
        source: 'Return two scores',
        sourceType: 'ai-list',
      },
      { cellId: 'C1', source: '=B2 + B3' },
    ],
  });
  const queued = await computeRuntimeV2Cell({
    workbookId: 'wb-ai-list',
    sheetId: 'main',
    cellId: 'B1',
  });
  assert.equal(queued.operation.kind, 'ai_list');
  setRuntimeV2AIProviderExecutorForTest(async () => ({
    content: '[1, 2]',
    providerId: 'test-provider',
    modelId: 'test-model',
  }));
  const job = await Jobs.findByIdAsync(queued.job.jobId);
  await runRuntimeV2AIJob({
    ...job,
    attempts: 1,
    maxAttempts: 1,
  });

  const projections = await readRuntimeV2CellProjections({
    workbookId: 'wb-ai-list',
    sheetId: 'main',
    cellIds: ['B1', 'B2', 'B3'],
  });
  assert.equal(projections.projections[0].state, 'completed');
  assert.equal(projections.projections[0].outputRef.kind, 'spill-group');
  assert.equal(projections.projections[1].outputRef.value, 1);
  assert.equal(projections.projections[2].outputRef.value, 2);
  assert.equal(
    projections.projections[1].sourceOutputVersion,
    projections.projections[0].outputVersion,
  );

  const computed = await computeRuntimeV2Cells({
    workbookId: 'wb-ai-list',
    sheetId: 'main',
    cellIds: ['C1'],
  });
  assert.deepEqual(computed.executionOrder, ['C1']);
  assert.equal(computed.cells[0].node.outputRef.value, 3);

  await writeRuntimeV2CellSource({
    workbookId: 'wb-ai-list',
    sheetId: 'main',
    cellId: 'B1',
    source: 'Return newer scores',
    sourceType: 'ai-list',
  });
  const invalidated = await readRuntimeV2CellProjections({
    workbookId: 'wb-ai-list',
    sheetId: 'main',
    cellIds: ['B2', 'B3', 'C1'],
  });
  assert.deepEqual(
    invalidated.projections.map((projection) => projection.state),
    ['waiting', 'waiting', 'waiting'],
  );
  assert.ok(
    invalidated.projections.every((projection) => projection.outputRef === null),
  );
  const group = await RuntimeV2SpillGroups.findOneAsync({
    sourceNodeId: projections.projections[0].nodeId,
  });
  assert.equal(group.status, 'invalidated');
});

test('Runtime V2 spill never overwrites authored target cells', {
  skip: hasPostgresTestDatabase
    ? false
    : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  await writeRuntimeV2CellSources({
    workbookId: 'wb-ai-list-conflict',
    sheetId: 'main',
    cells: [
      {
        cellId: 'B1',
        source: 'Return values',
        sourceType: 'ai-list',
      },
      { cellId: 'B2', source: 'authored value' },
    ],
  });
  const queued = await computeRuntimeV2Cell({
    workbookId: 'wb-ai-list-conflict',
    sheetId: 'main',
    cellId: 'B1',
  });
  setRuntimeV2AIProviderExecutorForTest(async () => ({
    content: '["generated value"]',
    providerId: 'test-provider',
    modelId: 'test-model',
  }));
  const job = await Jobs.findByIdAsync(queued.job.jobId);
  await assert.rejects(
    runRuntimeV2AIJob({
      ...job,
      attempts: 1,
      maxAttempts: 1,
    }),
    /contains authored source/,
  );
  const sourceProjection = await readRuntimeV2CellProjection({
    workbookId: 'wb-ai-list-conflict',
    sheetId: 'main',
    cellId: 'B1',
  });
  assert.equal(sourceProjection.state, 'failed');
  assert.equal(sourceProjection.errorRef.code, 'runtime_v2_spill_conflict');

  await computeRuntimeV2Cell({
    workbookId: 'wb-ai-list-conflict',
    sheetId: 'main',
    cellId: 'B2',
  });
  const targetProjection = await readRuntimeV2CellProjection({
    workbookId: 'wb-ai-list-conflict',
    sheetId: 'main',
    cellId: 'B2',
  });
  assert.equal(targetProjection.outputRef.value, 'authored value');
});


test('production owners can discover shadow rollout without enabling V2 execution', {
  skip: hasPostgresTestDatabase ? false : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const envKeys = ['NODE_ENV', 'METACELLS_AUTH_REQUIRED', 'METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST', 'METACELLS_RUNTIME_V2_WORKBOOK_IDS'];
  const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const sheets = defineModel('sheets');
  const workbookId = `rollout-discovery-${crypto.randomUUID()}`;
  try {
    process.env.NODE_ENV = 'production';
    process.env.METACELLS_AUTH_REQUIRED = 'true';
    delete process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST;
    delete process.env.METACELLS_RUNTIME_V2_WORKBOOK_IDS;
    await sheets.insertAsync({ _id: workbookId, ownerUserId: 'rollout-owner' });
    const path = `/api/v2/runtime/workbooks/${workbookId}`;
    await withRuntimeV2TestServer(async (baseUrl) => {
      const discovery = await fetch(`${baseUrl}${path}/rollout`);
      assert.equal(discovery.status, 200);
      assert.equal((await discovery.json()).rollout.mode, 'shadow');
      const compute = await fetch(`${baseUrl}${path}/sheets/sheet-1/compute`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(compute.status, 403);
      assert.equal((await compute.json()).error.code, 'runtime_v2_workbook_not_allowlisted');
    }, 'rollout-owner');
    await withRuntimeV2TestServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}${path}/rollout`);
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error.code, 'runtime_v2_workbook_forbidden');
    }, 'different-owner');
    await withRuntimeV2TestServer(async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}${path}/rollout`)).status, 401);
    });
  } finally {
    await sheets.removeAsync({ _id: workbookId });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
