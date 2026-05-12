import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  BillingProviderBalanceChecks,
  checkManagedProviderBalances,
} from '../imports/api/billing/index.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

function restoreEnv(previous) {
  Object.entries(previous).forEach(([key, value]) => {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  });
}

test('billing checks managed provider balance and triggers configured top-up webhook', async () => {
  await connectTestDb();
  const envKeys = [
    'BILLING_MANAGED_PROVIDER_IDS',
    'BILLING_PROVIDER_BALANCE_CHECK_ENABLED',
    'BILLING_PROVIDER_BALANCE_MINIMUM_CENTS',
    'BILLING_PROVIDER_BALANCE_TOP_UP_CENTS',
    'BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_URL',
    'BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_SECRET',
    'METACELLS_AI_PROVIDER_DEEPSEEK_API_KEY',
  ];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'deepseek';
  process.env.BILLING_PROVIDER_BALANCE_CHECK_ENABLED = 'true';
  process.env.BILLING_PROVIDER_BALANCE_MINIMUM_CENTS = '5000';
  process.env.BILLING_PROVIDER_BALANCE_TOP_UP_CENTS = '20000';
  process.env.BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_URL = 'https://ops.example.test/top-up';
  process.env.BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_SECRET = 'top_up_secret';
  process.env.METACELLS_AI_PROVIDER_DEEPSEEK_API_KEY = 'sk_test_deepseek';

  const requests = [];
  try {
    const result = await checkManagedProviderBalances({
      force: true,
      fetchImpl: async (url, options) => {
        requests.push({ url: String(url), options });
        if (String(url).includes('/user/balance')) {
          return {
            ok: true,
            async json() {
              return {
                is_available: true,
                balance_infos: [
                  {
                    currency: 'USD',
                    total_balance: '12.34',
                  },
                ],
              };
            },
          };
        }
        return {
          ok: true,
          async json() {
            return { ok: true };
          },
        };
      },
    });

    assert.equal(result.checked, 1);
    assert.equal(result.providers[0].providerId, 'deepseek');
    assert.equal(result.providers[0].status, 'low');
    assert.equal(result.providers[0].balanceCents, 1234);
    assert.equal(result.providers[0].topUpTriggered, true);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].options.headers.Authorization, 'Bearer sk_test_deepseek');
    assert.equal(requests[1].url, 'https://ops.example.test/top-up');
    assert.equal(requests[1].options.headers.Authorization, 'Bearer top_up_secret');
    const topUpPayload = JSON.parse(requests[1].options.body);
    assert.equal(topUpPayload.providerId, 'deepseek');
    assert.equal(topUpPayload.amountCents, 20000);
    assert.equal(topUpPayload.thresholdCents, 5000);

    const records = await BillingProviderBalanceChecks.find({
      providerId: 'deepseek',
    }, {
      sort: { checkedAt: -1 },
      limit: 1,
    }).fetchAsync();
    assert.equal(records[0].status, 'low');
    assert.equal(records[0].topUpTriggered, true);
  } finally {
    restoreEnv(previous);
  }
});

test('billing disabled runtime skips managed provider balance checks even when forced', async () => {
  await connectTestDb();
  const envKeys = [
    'METACELLS_BILLING_DISABLED',
    'BILLING_MANAGED_PROVIDER_IDS',
    'BILLING_PROVIDER_BALANCE_CHECK_ENABLED',
  ];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  process.env.METACELLS_BILLING_DISABLED = 'true';
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'deepseek';
  process.env.BILLING_PROVIDER_BALANCE_CHECK_ENABLED = 'true';
  try {
    const result = await checkManagedProviderBalances({
      force: true,
      fetchImpl: async () => {
        throw new Error('fetch should not be called when billing is disabled');
      },
    });

    assert.equal(result.checked, 0);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'billing_disabled');
    assert.deepEqual(result.providers, []);
  } finally {
    restoreEnv(previous);
  }
});
