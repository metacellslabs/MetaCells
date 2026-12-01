import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  acceptStripeBillingWebhook,
  BillingAutoTopUpAttempts,
  BillingCheckoutSessions,
  BillingLedgerEntries,
  BillingAccounts,
  createAutoTopUpSetupCheckoutSessionForUser,
  createTopUpCheckoutSessionForUser,
  ensureBillingAccountForUser,
  getBillingAccountSummaryForUser,
  maybeTriggerAutoTopUpForUser,
} from '../imports/api/billing/index.js';
import {
  AppSettings,
  buildSettingsDocumentId,
  ensureSettingsForUser,
} from '../imports/api/settings/index.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);
const previousTrialCredit = process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
test.before(() => { process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = 'false'; });
test.after(() => {
  if (previousTrialCredit === undefined) delete process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED;
  else process.env.BILLING_INITIAL_TRIAL_CREDIT_ENABLED = previousTrialCredit;
});

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

function signStripePayload(payload, secret, timestamp = 1234567890) {
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

test('billing creates Stripe checkout sessions with server metadata', async () => {
  await connectTestDb();
  const previousSecret = process.env.STRIPE_SECRET_KEY;
  const previousBaseUrl = process.env.BILLING_PUBLIC_RETURN_BASE_URL;
  process.env.STRIPE_SECRET_KEY = 'sk_test_checkout';
  process.env.BILLING_PUBLIC_RETURN_BASE_URL = 'https://app.example.test';
  try {
    const userId = `stripe-create-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let request = null;
    const result = await createTopUpCheckoutSessionForUser(userId, 500, {
      returnTo: 'metacells://billing/return',
      fetchImpl: async (url, options) => {
        request = { url, options };
        return {
          ok: true,
          async json() {
            return {
              id: 'cs_test_created',
              url: 'https://checkout.stripe.test/session',
              payment_intent: 'pi_test_created',
            };
          },
        };
      },
    });

    assert.equal(result.checkoutSessionId, 'cs_test_created');
    assert.equal(result.checkoutUrl, 'https://checkout.stripe.test/session');
    assert.equal(request.url, 'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(request.options.headers.Authorization, 'Bearer sk_test_checkout');
    const params = new URLSearchParams(request.options.body);
    assert.equal(params.get('mode'), 'payment');
    assert.equal(params.get('line_items[0][price_data][unit_amount]'), '500');
    assert.equal(params.get('metadata[userId]'), userId);
    const successUrl = params.get('success_url');
    assert.ok(successUrl.startsWith('https://app.example.test/billing/return?'));
    assert.match(successUrl, /session_id=\{CHECKOUT_SESSION_ID\}/);
    assert.equal(new URL(successUrl).searchParams.get('return_to'), 'metacells://billing/return');
    assert.equal(
      new URL(params.get('cancel_url')).searchParams.get('return_to'),
      'metacells://billing/return',
    );

    const stored = await BillingCheckoutSessions.findOneAsync({
      userId,
      stripeSessionId: 'cs_test_created',
    });
    assert.equal(stored.status, 'created');
  } finally {
    if (previousSecret == null) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousSecret;
    if (previousBaseUrl == null) delete process.env.BILLING_PUBLIC_RETURN_BASE_URL;
    else process.env.BILLING_PUBLIC_RETURN_BASE_URL = previousBaseUrl;
  }
});

test('billing credits Stripe checkout webhook exactly once', async () => {
  await connectTestDb();
  const previousSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
  try {
    const userId = `stripe-webhook-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const account = await ensureBillingAccountForUser(userId);
    const checkoutSessionRecordId = `checkout-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const stripeSessionId = `cs_test_completed_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const stripeEventId = `evt_test_checkout_completed_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const payload = JSON.stringify({
      id: stripeEventId,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: stripeSessionId,
          amount_total: 1200,
          currency: 'eur',
          payment_intent: 'pi_test_completed',
          customer: 'cus_test',
          metadata: {
            userId,
            billingAccountId: account._id,
            checkoutSessionRecordId,
            idempotencyKey: `stripe-checkout:${account._id}:${checkoutSessionRecordId}`,
          },
        },
      },
    });
    const signatureHeader = signStripePayload(payload, process.env.STRIPE_WEBHOOK_SECRET);

    const first = await acceptStripeBillingWebhook({
      rawBody: Buffer.from(payload),
      signatureHeader,
    });
    const second = await acceptStripeBillingWebhook({
      rawBody: Buffer.from(payload),
      signatureHeader,
    });

    assert.equal(first.received, true);
    assert.equal(second.received, true);

    const ledger = await BillingLedgerEntries.find({ accountId: account._id }).fetchAsync();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].kind, 'credit');
    assert.equal(ledger[0].amountCents, 1200);

    const summary = await getBillingAccountSummaryForUser(userId);
    assert.equal(summary.availableCents, 1200);
  } finally {
    if (previousSecret == null) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previousSecret;
  }
});

test('billing stores Stripe setup payment methods for auto top-up', async () => {
  await connectTestDb();
  const previousSecret = process.env.STRIPE_SECRET_KEY;
  const previousWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const previousBaseUrl = process.env.BILLING_PUBLIC_RETURN_BASE_URL;
  process.env.STRIPE_SECRET_KEY = 'sk_test_setup';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_setup';
  process.env.BILLING_PUBLIC_RETURN_BASE_URL = 'https://app.example.test';
  try {
    const userId = `stripe-setup-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const requests = [];
    const result = await createAutoTopUpSetupCheckoutSessionForUser(userId, {
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        if (String(url).endsWith('/customers')) {
          return {
            ok: true,
            async json() {
              return { id: 'cus_auto_top_up_setup' };
            },
          };
        }
        return {
          ok: true,
          async json() {
            return {
              id: 'cs_setup_auto_top_up',
              url: 'https://checkout.stripe.test/setup',
              setup_intent: 'seti_auto_top_up',
            };
          },
        };
      },
    });

    assert.equal(result.checkoutSessionId, 'cs_setup_auto_top_up');
    assert.equal(result.checkoutUrl, 'https://checkout.stripe.test/setup');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, 'https://api.stripe.com/v1/customers');
    assert.equal(requests[1].url, 'https://api.stripe.com/v1/checkout/sessions');
    const checkoutParams = new URLSearchParams(requests[1].options.body);
    assert.equal(checkoutParams.get('mode'), 'setup');
    assert.equal(checkoutParams.get('customer'), 'cus_auto_top_up_setup');
    assert.equal(checkoutParams.get('currency'), 'eur');
    assert.equal(checkoutParams.get('metadata[purpose]'), 'auto_top_up_setup');

    const stored = await BillingCheckoutSessions.findOneAsync({
      userId,
      stripeSessionId: 'cs_setup_auto_top_up',
    });
    assert.equal(stored.status, 'setup_created');

    const setupPayload = JSON.stringify({
      id: 'evt_setup_succeeded',
      type: 'setup_intent.succeeded',
      data: {
        object: {
          id: 'seti_auto_top_up',
          customer: 'cus_auto_top_up_setup',
          payment_method: 'pm_auto_top_up',
          metadata: {
            purpose: 'auto_top_up_setup',
            userId,
            billingAccountId: stored.accountId,
            checkoutSessionRecordId: stored._id,
          },
        },
      },
    });
    await acceptStripeBillingWebhook({
      rawBody: Buffer.from(setupPayload),
      signatureHeader: signStripePayload(setupPayload, process.env.STRIPE_WEBHOOK_SECRET),
    });

    const account = await BillingAccounts.findOneAsync(stored.accountId);
    assert.equal(account.stripeCustomerId, 'cus_auto_top_up_setup');
    assert.equal(account.stripeDefaultPaymentMethodId, 'pm_auto_top_up');
    const updatedSession = await BillingCheckoutSessions.findOneAsync(stored._id);
    assert.equal(updatedSession.status, 'setup_succeeded');
  } finally {
    if (previousSecret == null) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousSecret;
    if (previousWebhookSecret == null) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
    if (previousBaseUrl == null) delete process.env.BILLING_PUBLIC_RETURN_BASE_URL;
    else process.env.BILLING_PUBLIC_RETURN_BASE_URL = previousBaseUrl;
  }
});

test('billing auto top-up charges saved payment method when balance is below threshold', async () => {
  await connectTestDb();
  const previousSecret = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = 'sk_test_auto_top_up';
  try {
    const userId = `auto-top-up-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const account = await ensureBillingAccountForUser(userId);
    await BillingAccounts.updateAsync(
      { _id: account._id },
      {
        $set: {
          stripeCustomerId: 'cus_auto_top_up',
          stripeDefaultPaymentMethodId: 'pm_auto_top_up',
          updatedAt: new Date(),
        },
      },
    );
    await ensureSettingsForUser(userId);
    await AppSettings.updateAsync(
      { _id: buildSettingsDocumentId(userId) },
      {
        $set: {
          billing: {
            autoTopUpEnabled: true,
            autoTopUpThresholdCents: 500,
            autoTopUpAmountCents: 1000,
          },
          updatedAt: new Date(),
        },
      },
    );

    let request = null;
    const stripePaymentIntentId = `pi_auto_top_up_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const result = await maybeTriggerAutoTopUpForUser(userId, {
      fetchImpl: async (url, options) => {
        request = { url, options };
        const params = new URLSearchParams(options.body);
        return {
          ok: true,
          async json() {
            return {
              id: stripePaymentIntentId,
              status: 'succeeded',
              amount: 1000,
              amount_received: 1000,
              currency: 'eur',
              customer: 'cus_auto_top_up',
              payment_method: 'pm_auto_top_up',
              metadata: {
                purpose: 'auto_top_up',
                userId,
                billingAccountId: account._id,
                autoTopUpAttemptId: params.get('metadata[autoTopUpAttemptId]'),
              },
            };
          },
        };
      },
    });

    assert.equal(result.triggered, true);
    assert.equal(result.status, 'succeeded');
    assert.equal(request.url, 'https://api.stripe.com/v1/payment_intents');
    const params = new URLSearchParams(request.options.body);
    assert.equal(params.get('amount'), '1000');
    assert.equal(params.get('customer'), 'cus_auto_top_up');
    assert.equal(params.get('payment_method'), 'pm_auto_top_up');
    assert.equal(params.get('off_session'), 'true');
    assert.equal(params.get('confirm'), 'true');

    const attempts = await BillingAutoTopUpAttempts.find({ userId }).fetchAsync();
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].status, 'credited');

    const ledger = await BillingLedgerEntries.find({
      accountId: account._id,
      source: 'stripe_auto_top_up',
    }).fetchAsync();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].amountCents, 1000);

    const summary = await getBillingAccountSummaryForUser(userId);
    assert.equal(summary.availableCents, 1000);
    assert.equal(summary.autoTopUp.paymentMethodConfigured, true);
  } finally {
    if (previousSecret == null) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousSecret;
  }
});
