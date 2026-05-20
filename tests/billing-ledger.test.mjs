import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  BillingLedgerEntries,
  AIUsageEvents,
  BillingAccounts,
  assertBalanceAllowsAICall,
  ensureBillingAccountForUser,
  getBillingAccountSummaryForUser,
  isBillingDisabledForRuntime,
  recordAIUsageAndDebit,
} from '../imports/api/billing/index.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('billing records AI usage and debits managed providers idempotently', async () => {
  await connectTestDb();

  const previousManaged = process.env.BILLING_MANAGED_PROVIDER_IDS;
  const previousFx = process.env.BILLING_USD_EUR_RATE;
  const previousMarkup = process.env.BILLING_PLATFORM_MARKUP_RATE;
  const previousTrial = process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'openai';
  process.env.BILLING_USD_EUR_RATE = '1';
  process.env.BILLING_PLATFORM_MARKUP_RATE = '0.3';
  process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = 'false';
  try {
    const userId = `billing-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await ensureBillingAccountForUser(userId);

    const payload = {
      userId,
      provider: { id: 'openai', type: 'openai' },
      modelId: 'gpt-4.1-mini',
      responseData: {
        usage: {
          prompt_tokens: 1_000_000,
          completion_tokens: 1_000_000,
          total_tokens: 2_000_000,
        },
      },
      jobId: 'job-1',
      dedupeKey: 'dedupe-1',
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'C4',
      },
    };

    const first = await recordAIUsageAndDebit(payload);
    const second = await recordAIUsageAndDebit(payload);

    assert.equal(first._id, second._id);
    assert.equal(first.costCents, 260);

    const usageEvents = await AIUsageEvents.find({ userId }).fetchAsync();
    assert.equal(usageEvents.length, 1);

    const account = await ensureBillingAccountForUser(userId);
    const ledger = await BillingLedgerEntries.find({ accountId: account._id }).fetchAsync();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].kind, 'debit');
    assert.equal(ledger[0].amountCents, 260);

    const summary = await getBillingAccountSummaryForUser(userId);
    assert.equal(summary.availableCents, -260);
  } finally {
    if (previousManaged == null) delete process.env.BILLING_MANAGED_PROVIDER_IDS;
    else process.env.BILLING_MANAGED_PROVIDER_IDS = previousManaged;
    if (previousFx == null) delete process.env.BILLING_USD_EUR_RATE;
    else process.env.BILLING_USD_EUR_RATE = previousFx;
    if (previousMarkup == null) delete process.env.BILLING_PLATFORM_MARKUP_RATE;
    else process.env.BILLING_PLATFORM_MARKUP_RATE = previousMarkup;
    if (previousTrial == null) delete process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
    else process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = previousTrial;
  }
});

test('billing grants initial trial credit once for new users', async () => {
  await connectTestDb();

  const previousTrialEnabled = process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
  const previousTrialAmount = process.env.BILLING_INITIAL_TRIAL_CREDIT_CENTS;
  process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = 'true';
  process.env.BILLING_INITIAL_TRIAL_CREDIT_CENTS = '100';
  try {
    const userId = `billing-trial-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const account = await ensureBillingAccountForUser(userId);
    await ensureBillingAccountForUser(userId);

    const ledger = await BillingLedgerEntries.find({ accountId: account._id }).fetchAsync();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].kind, 'credit');
    assert.equal(ledger[0].source, 'initial_trial_credit');
    assert.equal(ledger[0].amountCents, 100);

    const summary = await getBillingAccountSummaryForUser(userId);
    assert.equal(summary.availableCents, 100);
  } finally {
    if (previousTrialEnabled == null) delete process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
    else process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = previousTrialEnabled;
    if (previousTrialAmount == null) delete process.env.BILLING_INITIAL_TRIAL_CREDIT_CENTS;
    else process.env.BILLING_INITIAL_TRIAL_CREDIT_CENTS = previousTrialAmount;
  }
});

test('billing records BYO usage without prepaid debit', async () => {
  await connectTestDb();

  const previousManaged = process.env.BILLING_MANAGED_PROVIDER_IDS;
  const previousTrial = process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'openai';
  process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = 'false';
  try {
    const userId = `billing-byo-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await recordAIUsageAndDebit({
      userId,
      provider: { id: 'user-openai', type: 'openai' },
      modelId: 'gpt-4.1-mini',
      responseData: {
        usage: {
          prompt_tokens: 1_000,
          completion_tokens: 1_000,
          total_tokens: 2_000,
        },
      },
      jobId: 'job-byo-1',
    });

    const usageEvents = await AIUsageEvents.find({ userId }).fetchAsync();
    assert.equal(usageEvents.length, 1);
    assert.equal(usageEvents[0].managed, false);
    assert.equal(usageEvents[0].costCents, 0);

    const account = await ensureBillingAccountForUser(userId);
    const ledger = await BillingLedgerEntries.find({ accountId: account._id }).fetchAsync();
    assert.equal(ledger.length, 0);
  } finally {
    if (previousManaged == null) delete process.env.BILLING_MANAGED_PROVIDER_IDS;
    else process.env.BILLING_MANAGED_PROVIDER_IDS = previousManaged;
    if (previousTrial == null) delete process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
    else process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = previousTrial;
  }
});

test('billing preflight throws standard insufficient balance error for managed providers', async () => {
  await connectTestDb();

  const previousManaged = process.env.BILLING_MANAGED_PROVIDER_IDS;
  const previousEnforcement = process.env.BILLING_ENFORCEMENT_ENABLED;
  const previousTrial = process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'openai';
  process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
  process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = 'false';
  try {
    const userId = `billing-low-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const account = await ensureBillingAccountForUser(userId);
    await BillingAccounts.updateAsync(
      { _id: account._id },
      { $set: { allowedOverdraftCents: 0 } },
    );

    await assert.rejects(
      () => assertBalanceAllowsAICall({ userId, provider: { id: 'openai', type: 'openai' } }),
      (error) => {
        assert.equal(error.error, 'billing-insufficient-balance');
        assert.equal(error.details?.topUpPath, '/billing/top-up');
        return true;
      },
    );

    await assert.doesNotReject(() =>
      assertBalanceAllowsAICall({ userId, provider: { id: 'user-openai', type: 'openai' } }),
    );
  } finally {
    if (previousManaged == null) delete process.env.BILLING_MANAGED_PROVIDER_IDS;
    else process.env.BILLING_MANAGED_PROVIDER_IDS = previousManaged;
    if (previousEnforcement == null) delete process.env.BILLING_ENFORCEMENT_ENABLED;
    else process.env.BILLING_ENFORCEMENT_ENABLED = previousEnforcement;
    if (previousTrial == null) delete process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
    else process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = previousTrial;
  }
});

test('billing disabled runtime bypasses AI preflight and billing ledger writes', async () => {
  await connectTestDb();

  const previousDisabled = process.env.METACELLS_BILLING_DISABLED;
  const previousManaged = process.env.BILLING_MANAGED_PROVIDER_IDS;
  const previousEnforcement = process.env.BILLING_ENFORCEMENT_ENABLED;
  process.env.METACELLS_BILLING_DISABLED = 'true';
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'openai';
  process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
  try {
    const userId = `billing-disabled-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    assert.equal(isBillingDisabledForRuntime(), true);
    await assert.doesNotReject(() =>
      assertBalanceAllowsAICall({ userId, provider: { id: 'openai', type: 'openai' } }),
    );

    const event = await recordAIUsageAndDebit({
      userId,
      provider: { id: 'openai', type: 'openai' },
      modelId: 'gpt-4.1-mini',
      responseData: {
        usage: {
          prompt_tokens: 1_000_000,
          completion_tokens: 1_000_000,
          total_tokens: 2_000_000,
        },
      },
      jobId: 'job-disabled-1',
    });

    assert.equal(event, null);
    assert.equal(await AIUsageEvents.find({ userId }).countAsync(), 0);
    assert.equal(await BillingAccounts.find({ _id: `user:${userId}` }).countAsync(), 0);
  } finally {
    if (previousDisabled == null) delete process.env.METACELLS_BILLING_DISABLED;
    else process.env.METACELLS_BILLING_DISABLED = previousDisabled;
    if (previousManaged == null) delete process.env.BILLING_MANAGED_PROVIDER_IDS;
    else process.env.BILLING_MANAGED_PROVIDER_IDS = previousManaged;
    if (previousEnforcement == null) delete process.env.BILLING_ENFORCEMENT_ENABLED;
    else process.env.BILLING_ENFORCEMENT_ENABLED = previousEnforcement;
  }
});
