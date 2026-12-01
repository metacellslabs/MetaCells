import test from 'node:test';
import assert from 'node:assert/strict';

import {
  __testing,
  buildRuntimeV2RequestScope,
  isRuntimeV2OperatorRequest,
  isRuntimeV2WorkerRequest,
  isRuntimeV2WorkbookAllowlisted,
} from '../imports/api/runtime-v2/access.js';

test('Runtime V2 access stamps actor, tenant, and workbook workspace scope', () => {
  assert.deepEqual(
    buildRuntimeV2RequestScope(
      {
        auth: {
          user: { id: 'user-1' },
        },
      },
      'workbook-1',
    ),
    {
      actorId: 'user-1',
      tenantId: 'user:user-1',
      workspaceId: 'workbook:workbook-1',
    },
  );
});

test('Runtime V2 worker and operator access requires an explicit privileged identity', () => {
  assert.equal(
    isRuntimeV2OperatorRequest({ auth: { user: { id: 'user-1', role: 'member' } } }),
    false,
  );
  assert.equal(
    isRuntimeV2OperatorRequest({ auth: { user: { id: 'user-2', role: 'developer' } } }),
    true,
  );
  assert.equal(isRuntimeV2OperatorRequest({ auth: { system: true } }), true);
  assert.equal(
    isRuntimeV2OperatorRequest({
      auth: { user: { id: 'worker-1', role: 'worker' } },
    }),
    false,
  );
  assert.equal(
    isRuntimeV2WorkerRequest(
      {
        auth: {
          serviceIdentity: 'projection-service',
          user: { id: 'projection-worker', role: 'service' },
        },
      },
      'event.read',
    ),
    true,
  );
  assert.equal(
    isRuntimeV2WorkerRequest(
      {
        auth: {
          serviceIdentity: 'projection-service',
          user: { id: 'projection-worker', role: 'service' },
        },
      },
      'operation.execute',
    ),
    false,
  );
});

test('Runtime V2 access uses tenant and workspace only from trusted auth claims', () => {
  assert.deepEqual(
    buildRuntimeV2RequestScope(
      {
        auth: {
          user: { id: 'user-1' },
          claims: {
            tenantId: 'tenant-enterprise',
            workspaceId: 'workspace-finance',
          },
        },
        body: {
          tenantId: 'attacker-tenant',
          workspaceId: 'attacker-workspace',
        },
      },
      'workbook-1',
    ),
    {
      actorId: 'user-1',
      tenantId: 'tenant-enterprise',
      workspaceId: 'workspace-finance',
    },
  );
});

test('Runtime V2 production workbook access is allowlist-only', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousAllowlist = process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST;
    assert.equal(isRuntimeV2WorkbookAllowlisted('workbook-1'), false);
    process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST = 'workbook-1,workbook-2';
    assert.equal(isRuntimeV2WorkbookAllowlisted('workbook-1'), true);
    assert.equal(isRuntimeV2WorkbookAllowlisted('workbook-3'), false);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousAllowlist === undefined) {
      delete process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST;
    } else {
      process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST = previousAllowlist;
    }
  }
});

test('Runtime V2 access middleware recognizes protected and public paths', () => {
  assert.equal(
    __testing.isProtectedRuntimeV2Path({ path: '/runtime/workbooks/wb/sheets/main/compute' }),
    true,
  );
  assert.equal(__testing.isProtectedRuntimeV2Path({ path: '/runtime/contracts' }), false);
  assert.equal(__testing.isProtectedRuntimeV2Path({ path: '/missing' }), false);
});
