import test from 'node:test';
import assert from 'node:assert/strict';

import { defineModel } from '../lib/orm.js';
import { deleteAppUserAccount } from '../imports/api/auth/account-deletion.js';
import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';

const AppUsers = defineModel('app_users');
const ActionRequests = defineModel('action_requests');
const ActionResponses = defineModel('action_responses');
const ActionDeliveries = defineModel('action_deliveries');
const ActionRequestMessages = defineModel('action_request_messages');
const AIUsageEvents = defineModel('ai_usage_events', { store: 'runtime' });
const BillingProviderBalanceChecks = defineModel('billing_provider_balance_checks', {
  store: 'runtime',
});
const VirtualFormulaRuns = defineModel('virtual_formula_runs', { store: 'runtime' });

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

test('account deletion removes mobile runs and actor-owned runtime records', async () => {
  await connectTestDb();

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const userId = `google:delete-${suffix}`;
  const otherUserId = `google:delete-other-${suffix}`;
  const requestId = `delete-action-${suffix}`;
  const runId = `delete-run-${suffix}`;
  const otherRunId = `delete-other-run-${suffix}`;

  await AppUsers.insertAsync({
    _id: userId,
    authProvider: 'google',
    googleSub: `delete-${suffix}`,
    email: `delete-${suffix}@example.test`,
    name: 'Delete Test User',
  });
  await ActionRequests.insertAsync({
    _id: requestId,
    ownerUserId: userId,
    status: 'confirmed',
    resolutionPolicy: {
      eligibleActors: [userId],
    },
  });
  await ActionResponses.insertAsync({
    _id: `${requestId}-response`,
    requestId,
    actorId: userId,
  });
  await ActionDeliveries.insertAsync({
    _id: `${requestId}-delivery`,
    requestId,
    targetId: userId,
  });
  await ActionRequestMessages.insertAsync({
    _id: `${requestId}-message`,
    requestId,
    userId,
  });
  await AIUsageEvents.insertAsync({
    _id: `delete-usage-${suffix}`,
    userId,
    provider: 'openai',
  });
  await BillingProviderBalanceChecks.insertAsync({
    _id: `delete-balance-check-${suffix}`,
    userId,
    provider: 'openai',
  });
  await VirtualFormulaRuns.insertAsync({
    _id: runId,
    definitionId: 'delete-test',
    mobileClientUserId: userId,
    status: 'completed',
  });
  await VirtualFormulaRuns.insertAsync({
    _id: otherRunId,
    definitionId: 'delete-test',
    mobileClientUserId: otherUserId,
    status: 'completed',
  });

  try {
    const result = await deleteAppUserAccount(userId);
    assert.equal(result.deleted, true);
    assert.equal(result.summary.actionRequests, 1);
    assert.equal(result.summary.actionResponses, 1);
    assert.equal(result.summary.actionDeliveries, 1);
    assert.equal(result.summary.actionRequestMessages, 1);
    assert.equal(result.summary.aiUsageEvents, 1);
    assert.equal(result.summary.billingProviderBalanceChecks, 1);
    assert.equal(result.summary.virtualFormulaRuns, 1);

    assert.equal(await AppUsers.findOneAsync(userId), null);
    assert.equal(await ActionRequests.findOneAsync(requestId), null);
    assert.equal(await ActionResponses.findOneAsync(`${requestId}-response`), null);
    assert.equal(await ActionDeliveries.findOneAsync(`${requestId}-delivery`), null);
    assert.equal(await ActionRequestMessages.findOneAsync(`${requestId}-message`), null);
    assert.equal(await AIUsageEvents.findOneAsync(`delete-usage-${suffix}`), null);
    assert.equal(
      await BillingProviderBalanceChecks.findOneAsync(`delete-balance-check-${suffix}`),
      null,
    );
    assert.equal(await VirtualFormulaRuns.findOneAsync(runId), null);
    assert.ok(await VirtualFormulaRuns.findOneAsync(otherRunId));
  } finally {
    await AppUsers.removeAsync(userId);
    await ActionRequests.removeAsync(requestId);
    await ActionResponses.removeAsync(`${requestId}-response`);
    await ActionDeliveries.removeAsync(`${requestId}-delivery`);
    await ActionRequestMessages.removeAsync(`${requestId}-message`);
    await AIUsageEvents.removeAsync(`delete-usage-${suffix}`);
    await BillingProviderBalanceChecks.removeAsync(`delete-balance-check-${suffix}`);
    await VirtualFormulaRuns.removeAsync(runId);
    await VirtualFormulaRuns.removeAsync(otherRunId);
  }
});
