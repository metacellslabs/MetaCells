import crypto from 'node:crypto';

import { AppError } from '../../../lib/app-error.js';
import { Match, check } from '../../../lib/check.js';
import { defineModel } from '../../../lib/orm.js';
import { registerMethods } from '../../../lib/rpc.js';
import { getPublicAppBaseUrl, normalizeBaseUrl } from '../../../lib/service-defaults.js';
import { isDesktopRuntime } from '../../../lib/runtime-env.js';
import { registerStartupHook } from '../../../lib/startup-hooks.js';
import {
  enqueueDurableJob,
  registerJobHandler,
} from '../jobs/index.js';
import { getBillingSettings } from '../settings/index.js';
import { normalizeAIProviderUsage } from './usage-normalizer.js';
import {
  calculateTextUsageCostCents,
  getBillingAccountCurrency,
  getManagedBillingProviderIds,
  isProviderManagedForBilling,
} from './pricing.js';
import {
  getLatestProviderPriceSnapshots,
  getProviderPriceRefreshIntervalMs,
  refreshProviderPriceCatalog,
  shouldEnableProviderPriceRefresh,
} from './provider-price-refresh.js';
import { getRegisteredAIProviders } from '../settings/providers/index.js';
import { logOperationalEvent } from '../../../lib/operational-log.js';
import {
  BILLING_PROVIDER_PAYMENT_INTENT_STATUSES,
  BILLING_PROVIDER_BALANCE_STATUSES,
  BILLING_SESSION_STATUSES,
} from '../../lib/cell-state.js';

export const BillingAccounts = defineModel('billing_accounts');
export const BillingLedgerEntries = defineModel('billing_ledger_entries');
export const BillingCheckoutSessions = defineModel('billing_checkout_sessions');
export const BillingAutoTopUpAttempts = defineModel('billing_auto_top_up_attempts');
export const BillingProviderBalanceChecks = defineModel('billing_provider_balance_checks', { store: 'runtime' });
export const AIUsageEvents = defineModel('ai_usage_events', { store: 'runtime' });

const BILLING_ACCOUNT_KIND_USER = 'user';
const DEFAULT_ALLOWED_OVERDRAFT_CENTS = 100;
const DEFAULT_MINIMUM_TOP_UP_CENTS = 500;
const DEFAULT_LOW_BALANCE_THRESHOLD_CENTS = 300;
const DEFAULT_TRIAL_CREDIT_CENTS = 100;
const STRIPE_CHECKOUT_API_URL = 'https://api.stripe.com/v1/checkout/sessions';
const STRIPE_API_BASE_URL = 'https://api.stripe.com/v1';
const AUTO_TOP_UP_PENDING_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_PROVIDER_BALANCE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const MIN_PROVIDER_BALANCE_CHECK_INTERVAL_MS = 60 * 1000;
const DEFAULT_PROVIDER_BALANCE_MINIMUM_CENTS = 5000;
const DEFAULT_PROVIDER_BALANCE_TOP_UP_CENTS = 20000;
const PROVIDER_BALANCE_FETCH_TIMEOUT_MS = 30_000;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeUserId(value) {
  return normalizeText(value);
}

function buildUserBillingAccountId(userId) {
  return `user:${normalizeUserId(userId)}`;
}

function getContextUserId(context) {
  const source = context && typeof context === 'object' ? context : {};
  return normalizeUserId(
    source.userId ||
      (source.user && (source.user.id || source.user._id)) ||
      '',
  );
}

function getBillingEnforcementEnabled() {
  if (isBillingDisabledForRuntime()) return false;
  return /^(1|true|yes|on)$/i.test(normalizeText(process.env.BILLING_ENFORCEMENT_ENABLED));
}

export function isBillingDisabledForRuntime() {
  return (
    isDesktopRuntime() ||
    /^(1|true|yes|on)$/i.test(normalizeText(process.env.METACELLS_BILLING_DISABLED))
  );
}

function nowDate() {
  return new Date();
}

function toCents(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : 0;
}

function readEnv(name) {
  return normalizeText(process.env[name]);
}

function envFlagEnabled(name, fallback = false) {
  const value = readEnv(name);
  if (!value) return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

function envPositiveInt(name, fallback, minimum = 1) {
  const parsed = parseInt(readEnv(name), 10);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return parsed;
}

function getInitialTrialCreditCents() {
  const configured = readEnv('BILLING_INITIAL_TRIAL_CREDIT_CENTS');
  if (!configured) return DEFAULT_TRIAL_CREDIT_CENTS;
  const amount = toCents(configured);
  return amount > 0 ? amount : 0;
}

function shouldGrantInitialTrialCredit() {
  const configured = readEnv('BILLING_INITIAL_TRIAL_CREDIT_ENABLED');
  if (!configured) return true;
  return /^(1|true|yes|on)$/i.test(configured);
}

function normalizeProviderEnvKey(providerId) {
  return normalizeText(providerId)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function readProviderEnv(provider, suffix) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const aliases = [
    normalizeProviderEnvKey(source.id),
    normalizeProviderEnvKey(source.type),
  ].filter(Boolean);
  if (source.id === 'openai' || source.type === 'openai') aliases.push('OPENAI');
  if (source.id === 'gemini' || source.type === 'gemini') aliases.push('GEMINI', 'GOOGLE_AI');
  if (source.id === 'deepseek' || source.type === 'deepseek') aliases.push('DEEPSEEK');
  if (source.id === 'nvidia' || source.type === 'nvidia') aliases.push('NVIDIA');
  const normalizedSuffix = normalizeText(suffix).toUpperCase();
  for (const alias of Array.from(new Set(aliases))) {
    const value = readEnv(`METACELLS_AI_PROVIDER_${alias}_${normalizedSuffix}`);
    if (value) return value;
    if (normalizedSuffix === 'API_KEY') {
      const direct = readEnv(`${alias}_API_KEY`);
      if (direct) return direct;
      if (alias === 'GOOGLE_AI') {
        const google = readEnv('GOOGLE_API_KEY');
        if (google) return google;
      }
    }
  }
  return '';
}

function getProviderBalanceMonitorSettings() {
  return {
    enabled: !isBillingDisabledForRuntime() && envFlagEnabled('BILLING_PROVIDER_BALANCE_CHECK_ENABLED', false),
    intervalMs: envPositiveInt(
      'BILLING_PROVIDER_BALANCE_CHECK_INTERVAL_MS',
      DEFAULT_PROVIDER_BALANCE_CHECK_INTERVAL_MS,
      MIN_PROVIDER_BALANCE_CHECK_INTERVAL_MS,
    ),
    minimumCents: envPositiveInt(
      'BILLING_PROVIDER_BALANCE_MINIMUM_CENTS',
      DEFAULT_PROVIDER_BALANCE_MINIMUM_CENTS,
      1,
    ),
    topUpAmountCents: envPositiveInt(
      'BILLING_PROVIDER_BALANCE_TOP_UP_CENTS',
      DEFAULT_PROVIDER_BALANCE_TOP_UP_CENTS,
      1,
    ),
    topUpWebhookUrl: readEnv('BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_URL'),
    topUpWebhookSecret: readEnv('BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_SECRET'),
  };
}

function getStripeSecretKey() {
  return readEnv('STRIPE_SECRET_KEY');
}

function getStripeWebhookSecret() {
  return readEnv('STRIPE_WEBHOOK_SECRET');
}

function getBillingReturnBaseUrl() {
  return normalizeBaseUrl(readEnv('BILLING_PUBLIC_RETURN_BASE_URL')) || getPublicAppBaseUrl();
}

function buildAppUrl(pathname) {
  const baseUrl = getBillingReturnBaseUrl();
  const normalizedPath = normalizeText(pathname) || '/';
  return `${baseUrl}${normalizedPath.startsWith('/') ? '' : '/'}${normalizedPath}`;
}

function normalizeMobileBillingReturnTo(value) {
  const raw = normalizeText(value);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const path = String(parsed.pathname || '').replace(/^\/+|\/+$/g, '');
    if (parsed.protocol !== 'metacells:' || parsed.hostname !== 'billing' || path !== 'return') {
      return '';
    }
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    return parsed.toString();
  } catch (_error) {
    return '';
  }
}

function stripeFormEncode(input) {
  const params = new URLSearchParams();
  Object.entries(input || {}).forEach(([key, value]) => {
    if (value == null) return;
    params.set(key, String(value));
  });
  return params.toString();
}

async function stripeApiRequest(apiPath, input, options = {}) {
  const secretKey = getStripeSecretKey();
  if (!secretKey) {
    throw new AppError('billing-stripe-not-configured', 'Stripe billing is not configured.');
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new AppError('billing-stripe-unavailable', 'Stripe billing requires fetch.');
  }
  const normalizedPath = normalizeText(apiPath);
  const response = await fetchImpl(`${STRIPE_API_BASE_URL}${normalizedPath.startsWith('/') ? '' : '/'}${normalizedPath}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(options.idempotencyKey ? { 'Idempotency-Key': normalizeText(options.idempotencyKey) } : {}),
    },
    body: stripeFormEncode(input),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const stripeError = normalizeStripeObject(payload.error);
    throw new AppError(
      normalizeText(options.errorCode) || 'billing-stripe-request-failed',
      normalizeText(stripeError.message) || 'Stripe request failed.',
      {
        stripePaymentIntentId: normalizeText(stripeError.payment_intent?.id),
        stripeCode: normalizeText(stripeError.code),
        stripeDeclineCode: normalizeText(stripeError.decline_code),
      },
    );
  }
  return payload;
}

function safeTimingEqualHex(a, b) {
  const left = Buffer.from(String(a || ''), 'hex');
  const right = Buffer.from(String(b || ''), 'hex');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function parseStripeSignatureHeader(header) {
  const parsed = {};
  String(header || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((item) => {
      const separator = item.indexOf('=');
      if (separator === -1) return;
      const key = item.slice(0, separator);
      const value = item.slice(separator + 1);
      if (!parsed[key]) parsed[key] = [];
      parsed[key].push(value);
    });
  return parsed;
}

function verifyStripeWebhookSignature(rawBody, signatureHeader, webhookSecret) {
  const secret = normalizeText(webhookSecret);
  if (!secret) return false;
  const parsed = parseStripeSignatureHeader(signatureHeader);
  const timestamp = normalizeText(parsed.t && parsed.t[0]);
  const signatures = parsed.v1 || [];
  if (!timestamp || !signatures.length) return false;
  const payload = Buffer.isBuffer(rawBody)
    ? rawBody.toString('utf8')
    : String(rawBody || '');
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  return signatures.some((candidate) => safeTimingEqualHex(expected, candidate));
}

function normalizeStripeEvent(rawBody) {
  const text = Buffer.isBuffer(rawBody)
    ? rawBody.toString('utf8')
    : String(rawBody || '');
  return JSON.parse(text || '{}');
}

function normalizeStripeObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function getStripeEventObject(event) {
  return normalizeStripeObject(normalizeStripeObject(event && event.data).object);
}

function sumLedger(entries) {
  return (Array.isArray(entries) ? entries : []).reduce(
    (acc, entry) => {
      const amount = toCents(entry && entry.amountCents);
      const kind = normalizeText(entry && entry.kind).toLowerCase();
      if (kind === 'credit' || kind === 'release') {
        acc.availableCents += amount;
      } else if (kind === 'debit') {
        acc.availableCents -= amount;
      } else if (kind === 'reserve') {
        acc.availableCents -= amount;
        acc.reservedCents += amount;
      } else if (kind === 'adjustment') {
        acc.availableCents += amount;
      }
      return acc;
    },
    {
      availableCents: 0,
      reservedCents: 0,
    },
  );
}

async function loadLedgerForAccount(accountId) {
  return BillingLedgerEntries.find(
    { accountId: normalizeText(accountId) },
    { sort: { createdAt: 1 } },
  ).fetchAsync();
}

export async function ensureBillingAccountForUser(userId) {
  const normalizedUserId = normalizeUserId(userId);
  if (!normalizedUserId) return null;
  const accountId = buildUserBillingAccountId(normalizedUserId);
  const existing = await BillingAccounts.findOneAsync(accountId);
  if (existing) return existing;
  const now = nowDate();
  const doc = {
    _id: accountId,
    ownerKind: BILLING_ACCOUNT_KIND_USER,
    ownerId: normalizedUserId,
    userId: normalizedUserId,
    currency: getBillingAccountCurrency(),
    allowedOverdraftCents: DEFAULT_ALLOWED_OVERDRAFT_CENTS,
    minimumTopUpCents: DEFAULT_MINIMUM_TOP_UP_CENTS,
    lowBalanceThresholdCents: DEFAULT_LOW_BALANCE_THRESHOLD_CENTS,
    stripeCustomerId: '',
    availableCents: 0,
    reservedCents: 0,
    createdAt: now,
    updatedAt: now,
  };
  await BillingAccounts.insertAsync(doc);
  const account = await BillingAccounts.findOneAsync(accountId);
  const trialCreditCents = getInitialTrialCreditCents();
  if (account && shouldGrantInitialTrialCredit() && trialCreditCents > 0) {
    await insertLedgerEntry({
      accountId: account._id,
      userId: normalizedUserId,
      kind: 'credit',
      source: 'initial_trial_credit',
      amountCents: trialCreditCents,
      currency: account.currency || getBillingAccountCurrency(),
      idempotencyKey: `initial-trial-credit:${account._id}`,
      metadata: {
        reason: 'new_user_ai_trial',
      },
    });
  }
  return BillingAccounts.findOneAsync(accountId);
}

export async function getBillingAccountSummaryForUser(userId) {
  const account = await ensureBillingAccountForUser(userId);
  if (!account) {
    return {
      account: null,
      availableCents: 0,
      reservedCents: 0,
      currency: getBillingAccountCurrency(),
    };
  }
  const ledger = await loadLedgerForAccount(account._id);
  const totals = sumLedger(ledger);
  if (
    totals.availableCents !== toCents(account.availableCents) ||
    totals.reservedCents !== toCents(account.reservedCents)
  ) {
    await BillingAccounts.updateAsync(
      { _id: account._id },
      {
        $set: {
          availableCents: totals.availableCents,
          reservedCents: totals.reservedCents,
        },
      },
    );
  }
  return {
    account: {
      _id: account._id,
      ownerKind: account.ownerKind,
      ownerId: account.ownerId,
      userId: account.userId,
      currency: account.currency || getBillingAccountCurrency(),
      allowedOverdraftCents: toCents(account.allowedOverdraftCents),
      minimumTopUpCents: toCents(account.minimumTopUpCents),
      lowBalanceThresholdCents: toCents(account.lowBalanceThresholdCents),
      stripeCustomerConfigured: !!normalizeText(account.stripeCustomerId),
      autoTopUpPaymentMethodConfigured: !!normalizeText(account.stripeDefaultPaymentMethodId),
    },
    availableCents: totals.availableCents,
    reservedCents: totals.reservedCents,
    currency: account.currency || getBillingAccountCurrency(),
    autoTopUp: {
      ...(await getBillingSettings(userId)),
      paymentMethodConfigured: !!normalizeText(account.stripeDefaultPaymentMethodId),
      lastAttemptAt: account.autoTopUpLastAttemptAt || null,
      lastAttemptStatus: normalizeText(account.autoTopUpLastAttemptStatus),
      lastAttemptError: normalizeText(account.autoTopUpLastAttemptError),
    },
  };
}

async function ensureStripeCustomerForAccount(account, userId, options = {}) {
  const accountId = normalizeText(account && account._id);
  const existingCustomerId = normalizeText(account && account.stripeCustomerId);
  if (existingCustomerId) return existingCustomerId;
  if (!accountId) throw new AppError('billing-account-required', 'Billing account is required.');
  const idempotencyKey = `stripe-customer:${accountId}`;
  const payload = await stripeApiRequest('/customers', {
    'metadata[userId]': normalizeUserId(userId),
    'metadata[billingAccountId]': accountId,
  }, {
    fetchImpl: options.fetchImpl,
    idempotencyKey,
    errorCode: 'billing-stripe-customer-failed',
  });
  const stripeCustomerId = normalizeText(payload.id);
  if (!stripeCustomerId) {
    throw new AppError('billing-stripe-customer-invalid', 'Stripe did not return a customer id.');
  }
  await BillingAccounts.updateAsync(
    { _id: accountId },
    {
      $set: {
        stripeCustomerId,
        updatedAt: nowDate(),
      },
    },
  );
  return stripeCustomerId;
}

async function insertLedgerEntry(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const idempotencyKey = normalizeText(source.idempotencyKey);
  const accountId = normalizeText(source.accountId);
  if (!accountId) throw new Error('Billing ledger entry requires accountId');
  const entryId =
    normalizeText(source._id) ||
    (idempotencyKey ? `idem:${idempotencyKey}` : crypto.randomUUID());
  const existing = await BillingLedgerEntries.findOneAsync(entryId);
  if (existing) return existing;
  const now = nowDate();
  const doc = {
    _id: entryId,
    accountId,
    userId: normalizeUserId(source.userId),
    kind: normalizeText(source.kind),
    source: normalizeText(source.source),
    amountCents: toCents(source.amountCents),
    currency: normalizeText(source.currency) || getBillingAccountCurrency(),
    idempotencyKey,
    providerId: normalizeText(source.providerId),
    providerType: normalizeText(source.providerType),
    modelId: normalizeText(source.modelId),
    capabilityKey: normalizeText(source.capabilityKey),
    jobId: normalizeText(source.jobId),
    dedupeKey: normalizeText(source.dedupeKey),
    sheetDocumentId: normalizeText(source.sheetDocumentId),
    sheetId: normalizeText(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    metadata:
      source.metadata && typeof source.metadata === 'object'
        ? structuredClone(source.metadata)
        : {},
    createdAt: now,
    updatedAt: now,
  };
  await BillingLedgerEntries.insertAsync(doc);
  await getBillingAccountSummaryForUser(doc.userId);
  if (doc.kind === 'debit') {
    maybeTriggerAutoTopUpForUser(doc.userId).catch(() => {});
  }
  return BillingLedgerEntries.findOneAsync(entryId);
}

export async function creditBillingAccountForUser(userId, amountCents, options = {}) {
  const account = await ensureBillingAccountForUser(userId);
  if (!account) throw new Error('Billing account user is required');
  return insertLedgerEntry({
    accountId: account._id,
    userId,
    kind: 'credit',
    source: normalizeText(options.source) || 'manual_credit',
    amountCents,
    currency: account.currency || getBillingAccountCurrency(),
    idempotencyKey: normalizeText(options.idempotencyKey) || `manual-credit:${account._id}:${Date.now()}`,
    metadata: options.metadata || {},
  });
}

export async function createTopUpCheckoutSessionForUser(userId, amountCents, options = {}) {
  const normalizedUserId = normalizeUserId(userId);
  const account = await ensureBillingAccountForUser(normalizedUserId);
  if (!account) throw new AppError('billing-auth-required', 'Sign in to top up.');
  const normalizedAmount = toCents(amountCents);
  const minimumTopUpCents = toCents(account.minimumTopUpCents) || DEFAULT_MINIMUM_TOP_UP_CENTS;
  if (normalizedAmount < minimumTopUpCents) {
    throw new AppError('billing-top-up-too-small', 'Minimum top-up is 5 EUR.', {
      minimumTopUpCents,
      currency: account.currency || getBillingAccountCurrency(),
    });
  }
  const secretKey = getStripeSecretKey();
  if (!secretKey) {
    throw new AppError('billing-stripe-not-configured', 'Stripe top-up is not configured.');
  }
  const checkoutRecordId = crypto.randomUUID();
  const idempotencyKey = `stripe-checkout:${account._id}:${checkoutRecordId}`;
  const currency = account.currency || getBillingAccountCurrency();
  const mobileReturnTo = normalizeMobileBillingReturnTo(options.returnTo);
  const returnToParam = mobileReturnTo ? `&return_to=${encodeURIComponent(mobileReturnTo)}` : '';
  const topUpReturnToParam = mobileReturnTo ? `&return_to=${encodeURIComponent(mobileReturnTo)}` : '';
  const successUrl = buildAppUrl(`/billing/return?session_id={CHECKOUT_SESSION_ID}${returnToParam}`);
  const cancelUrl = buildAppUrl(`/billing/top-up?cancelled=1${topUpReturnToParam}`);
  const body = stripeFormEncode({
    mode: 'payment',
    success_url: successUrl,
    cancel_url: cancelUrl,
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': currency,
    'line_items[0][price_data][unit_amount]': normalizedAmount,
    'line_items[0][price_data][product_data][name]': 'MetaCells prepaid balance',
    'metadata[userId]': normalizedUserId,
    'metadata[billingAccountId]': account._id,
    'metadata[checkoutSessionRecordId]': checkoutRecordId,
    'metadata[idempotencyKey]': idempotencyKey,
    'payment_intent_data[metadata][userId]': normalizedUserId,
    'payment_intent_data[metadata][billingAccountId]': account._id,
    'payment_intent_data[metadata][checkoutSessionRecordId]': checkoutRecordId,
    'payment_intent_data[metadata][idempotencyKey]': idempotencyKey,
  });
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new AppError('billing-stripe-unavailable', 'Stripe checkout requires fetch.');
  }
  const response = await fetchImpl(STRIPE_CHECKOUT_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': idempotencyKey,
    },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const stripeError = normalizeStripeObject(payload.error);
    throw new AppError(
      'billing-stripe-checkout-failed',
      normalizeText(stripeError.message) || 'Stripe checkout failed.',
    );
  }
  const now = nowDate();
  const sessionId = normalizeText(payload.id);
  const sessionUrl = normalizeText(payload.url);
  if (!sessionId || !sessionUrl) {
    throw new AppError('billing-stripe-checkout-invalid', 'Stripe did not return a checkout URL.');
  }
  const doc = {
    _id: checkoutRecordId,
    accountId: account._id,
    userId: normalizedUserId,
    amountCents: normalizedAmount,
    currency,
    status: BILLING_SESSION_STATUSES.CREATED,
    stripeSessionId: sessionId,
    stripePaymentIntentId: normalizeText(payload.payment_intent),
    stripeCustomerId: normalizeText(payload.customer),
    checkoutUrl: sessionUrl,
    idempotencyKey,
    createdAt: now,
    updatedAt: now,
  };
  await BillingCheckoutSessions.insertAsync(doc);
  return {
    checkoutSessionId: sessionId,
    checkoutUrl: sessionUrl,
    amountCents: normalizedAmount,
    currency,
  };
}

export async function createAutoTopUpSetupCheckoutSessionForUser(userId, options = {}) {
  const normalizedUserId = normalizeUserId(userId);
  const account = await ensureBillingAccountForUser(normalizedUserId);
  if (!account) throw new AppError('billing-auth-required', 'Sign in to configure auto top-up.');
  const stripeCustomerId = await ensureStripeCustomerForAccount(account, normalizedUserId, options);
  const checkoutRecordId = crypto.randomUUID();
  const idempotencyKey = `stripe-auto-top-up-setup:${account._id}:${checkoutRecordId}`;
  const currency = account.currency || getBillingAccountCurrency();
  const successUrl = buildAppUrl('/billing/return?setup_session_id={CHECKOUT_SESSION_ID}');
  const cancelUrl = buildAppUrl('/settings?tab=billing&setup_cancelled=1');
  const payload = await stripeApiRequest('/checkout/sessions', {
    mode: 'setup',
    customer: stripeCustomerId,
    currency,
    success_url: successUrl,
    cancel_url: cancelUrl,
    'metadata[purpose]': 'auto_top_up_setup',
    'metadata[userId]': normalizedUserId,
    'metadata[billingAccountId]': account._id,
    'metadata[checkoutSessionRecordId]': checkoutRecordId,
    'metadata[idempotencyKey]': idempotencyKey,
    'setup_intent_data[metadata][purpose]': 'auto_top_up_setup',
    'setup_intent_data[metadata][userId]': normalizedUserId,
    'setup_intent_data[metadata][billingAccountId]': account._id,
    'setup_intent_data[metadata][checkoutSessionRecordId]': checkoutRecordId,
    'setup_intent_data[metadata][idempotencyKey]': idempotencyKey,
  }, {
    fetchImpl: options.fetchImpl,
    idempotencyKey,
    errorCode: 'billing-stripe-setup-failed',
  });
  const sessionId = normalizeText(payload.id);
  const sessionUrl = normalizeText(payload.url);
  if (!sessionId || !sessionUrl) {
    throw new AppError('billing-stripe-setup-invalid', 'Stripe did not return a setup URL.');
  }
  const now = nowDate();
  await BillingCheckoutSessions.insertAsync({
    _id: checkoutRecordId,
    accountId: account._id,
    userId: normalizedUserId,
    amountCents: 0,
    currency,
    status: BILLING_SESSION_STATUSES.SETUP_CREATED,
    purpose: 'auto_top_up_setup',
    stripeSessionId: sessionId,
    stripeSetupIntentId: normalizeText(payload.setup_intent),
    stripeCustomerId,
    checkoutUrl: sessionUrl,
    idempotencyKey,
    createdAt: now,
    updatedAt: now,
  });
  return {
    checkoutSessionId: sessionId,
    checkoutUrl: sessionUrl,
    currency,
  };
}

async function saveAutoTopUpPaymentMethodFromSetupIntent(setupIntent, eventId) {
  const metadata = normalizeStripeObject(setupIntent.metadata);
  if (normalizeText(metadata.purpose) !== 'auto_top_up_setup') return null;
  const userId = normalizeUserId(metadata.userId);
  const accountId = normalizeText(metadata.billingAccountId);
  const paymentMethodId = normalizeText(setupIntent.payment_method);
  if (!userId || !accountId || !paymentMethodId) {
    throw new AppError('billing-stripe-setup-intent-invalid', 'Stripe setup intent metadata is incomplete.');
  }
  const account = await ensureBillingAccountForUser(userId);
  if (!account || account._id !== accountId) {
    throw new AppError('billing-stripe-account-mismatch', 'Stripe setup intent account mismatch.');
  }
  await BillingAccounts.updateAsync(
    { _id: accountId },
    {
      $set: {
        stripeCustomerId: normalizeText(setupIntent.customer) || normalizeText(account.stripeCustomerId),
        stripeDefaultPaymentMethodId: paymentMethodId,
        autoTopUpPaymentMethodConfiguredAt: nowDate(),
        autoTopUpLastSetupIntentId: normalizeText(setupIntent.id),
        autoTopUpLastSetupEventId: normalizeText(eventId),
        updatedAt: nowDate(),
      },
    },
  );
  const checkoutSessionRecordId = normalizeText(metadata.checkoutSessionRecordId);
  if (checkoutSessionRecordId) {
    await BillingCheckoutSessions.updateAsync(
      { _id: checkoutSessionRecordId },
      {
        $set: {
          status: BILLING_SESSION_STATUSES.SETUP_SUCCEEDED,
          stripeSetupIntentId: normalizeText(setupIntent.id),
          updatedAt: nowDate(),
        },
      },
    );
  }
  return { paymentMethodConfigured: true };
}

async function creditStripeAutoTopUpPaymentIntent(paymentIntent, eventId) {
  const metadata = normalizeStripeObject(paymentIntent.metadata);
  if (normalizeText(metadata.purpose) !== 'auto_top_up') return null;
  const userId = normalizeUserId(metadata.userId);
  const accountId = normalizeText(metadata.billingAccountId);
  const attemptId = normalizeText(metadata.autoTopUpAttemptId);
  const stripePaymentIntentId = normalizeText(paymentIntent.id);
  const amountCents =
    toCents(paymentIntent.amount_received) || toCents(paymentIntent.amount);
  const currency = normalizeText(paymentIntent.currency).toLowerCase() || getBillingAccountCurrency();
  if (!userId || !accountId || !attemptId || !stripePaymentIntentId || amountCents <= 0) {
    throw new AppError('billing-stripe-auto-top-up-invalid', 'Stripe auto top-up metadata is incomplete.');
  }
  const account = await ensureBillingAccountForUser(userId);
  if (!account || account._id !== accountId) {
    throw new AppError('billing-stripe-account-mismatch', 'Stripe auto top-up account mismatch.');
  }
  const ledger = await creditBillingAccountForUser(userId, amountCents, {
    source: 'stripe_auto_top_up',
    idempotencyKey: `stripe-auto-top-up-credit:${stripePaymentIntentId}`,
    metadata: {
      stripeEventId: normalizeText(eventId),
      stripePaymentIntentId,
      autoTopUpAttemptId: attemptId,
    },
  });
  await BillingAutoTopUpAttempts.updateAsync(
    { _id: attemptId },
    {
      $set: {
        status: BILLING_SESSION_STATUSES.CREDITED,
        creditedLedgerEntryId: ledger && ledger._id ? ledger._id : '',
        stripePaymentIntentId,
        updatedAt: nowDate(),
      },
    },
  );
  await BillingAccounts.updateAsync(
    { _id: accountId },
    {
      $set: {
        autoTopUpLastAttemptStatus: BILLING_SESSION_STATUSES.CREDITED,
        autoTopUpLastAttemptError: '',
        updatedAt: nowDate(),
      },
    },
  );
  return ledger;
}

export async function maybeTriggerAutoTopUpForUser(userId, options = {}) {
  const normalizedUserId = normalizeUserId(userId);
  if (!normalizedUserId) return { triggered: false, reason: 'missing_user' };
  const settings = await getBillingSettings(normalizedUserId);
  if (settings.autoTopUpEnabled !== true) {
    return { triggered: false, reason: 'disabled' };
  }
  const summary = await getBillingAccountSummaryForUser(normalizedUserId);
  const account = await ensureBillingAccountForUser(normalizedUserId);
  const thresholdCents = toCents(settings.autoTopUpThresholdCents) || 500;
  if (toCents(summary.availableCents) >= thresholdCents) {
    return { triggered: false, reason: 'balance_above_threshold' };
  }
  const paymentMethodId = normalizeText(account && account.stripeDefaultPaymentMethodId);
  const stripeCustomerId = normalizeText(account && account.stripeCustomerId);
  if (!paymentMethodId || !stripeCustomerId) {
    return { triggered: false, reason: 'payment_method_missing' };
  }
  const pendingSince = new Date(Date.now() - AUTO_TOP_UP_PENDING_WINDOW_MS);
  const pending = await BillingAutoTopUpAttempts.findOneAsync({
    accountId: account._id,
    status: {
      $in: [
        BILLING_SESSION_STATUSES.CREATED,
        BILLING_SESSION_STATUSES.PROCESSING,
      ],
    },
    createdAt: { $gte: pendingSince },
  });
  if (pending) {
    return { triggered: false, reason: BILLING_SESSION_STATUSES.PENDING, attemptId: pending._id };
  }

  const attemptId = crypto.randomUUID();
  const amountCents = Math.max(500, toCents(settings.autoTopUpAmountCents) || 1000);
  const currency = account.currency || getBillingAccountCurrency();
  const idempotencyKey = `stripe-auto-top-up:${account._id}:${attemptId}`;
  const now = nowDate();
  await BillingAutoTopUpAttempts.insertAsync({
    _id: attemptId,
    accountId: account._id,
    userId: normalizedUserId,
    amountCents,
    currency,
    thresholdCents,
    balanceCentsBefore: toCents(summary.availableCents),
    status: BILLING_SESSION_STATUSES.CREATED,
    stripeCustomerId,
    stripePaymentMethodId: paymentMethodId,
    stripePaymentIntentId: '',
    idempotencyKey,
    lastError: '',
    createdAt: now,
    updatedAt: now,
  });
  await BillingAccounts.updateAsync(
    { _id: account._id },
    {
      $set: {
        autoTopUpLastAttemptAt: now,
        autoTopUpLastAttemptStatus: BILLING_SESSION_STATUSES.CREATED,
        autoTopUpLastAttemptError: '',
        updatedAt: now,
      },
    },
  );

  try {
    const paymentIntent = await stripeApiRequest('/payment_intents', {
      amount: amountCents,
      currency,
      customer: stripeCustomerId,
      payment_method: paymentMethodId,
      off_session: 'true',
      confirm: 'true',
      description: 'MetaCells auto top-up',
      'metadata[purpose]': 'auto_top_up',
      'metadata[userId]': normalizedUserId,
      'metadata[billingAccountId]': account._id,
      'metadata[autoTopUpAttemptId]': attemptId,
      'metadata[idempotencyKey]': idempotencyKey,
    }, {
      fetchImpl: options.fetchImpl,
      idempotencyKey,
      errorCode: 'billing-stripe-auto-top-up-failed',
    });
    const status = normalizeText(paymentIntent.status) || BILLING_SESSION_STATUSES.PROCESSING;
    await BillingAutoTopUpAttempts.updateAsync(
      { _id: attemptId },
      {
        $set: {
          status,
          stripePaymentIntentId: normalizeText(paymentIntent.id),
          updatedAt: nowDate(),
        },
      },
    );
    await BillingAccounts.updateAsync(
      { _id: account._id },
      {
        $set: {
          autoTopUpLastAttemptStatus: status,
          updatedAt: nowDate(),
        },
      },
    );
    if (status === BILLING_PROVIDER_PAYMENT_INTENT_STATUSES.SUCCEEDED) {
      await creditStripeAutoTopUpPaymentIntent(paymentIntent, 'direct');
    }
    return {
      triggered: true,
      attemptId,
      status,
      stripePaymentIntentId: normalizeText(paymentIntent.id),
    };
  } catch (error) {
    const message = normalizeText(error && (error.reason || error.message)) || 'Auto top-up failed.';
    await BillingAutoTopUpAttempts.updateAsync(
      { _id: attemptId },
      {
        $set: {
          status: BILLING_SESSION_STATUSES.FAILED,
          lastError: message,
          updatedAt: nowDate(),
        },
      },
    );
    await BillingAccounts.updateAsync(
      { _id: account._id },
      {
        $set: {
          autoTopUpLastAttemptStatus: BILLING_SESSION_STATUSES.FAILED,
          autoTopUpLastAttemptError: message,
          updatedAt: nowDate(),
        },
      },
    );
    if (options.throwOnError) throw error;
    return { triggered: false, reason: BILLING_SESSION_STATUSES.FAILED, error: message, attemptId };
  }
}

async function creditStripeCheckoutSession(session, eventId) {
  const metadata = normalizeStripeObject(session.metadata);
  const checkoutSessionRecordId = normalizeText(metadata.checkoutSessionRecordId);
  const userId = normalizeUserId(metadata.userId);
  const accountId = normalizeText(metadata.billingAccountId);
  const stripeSessionId = normalizeText(session.id);
  const amountCents = toCents(session.amount_total);
  const currency = normalizeText(session.currency).toLowerCase() || getBillingAccountCurrency();
  if (!checkoutSessionRecordId || !userId || !accountId || !stripeSessionId || amountCents <= 0) {
    throw new AppError('billing-stripe-session-invalid', 'Stripe checkout session metadata is incomplete.');
  }
  const account = await ensureBillingAccountForUser(userId);
  if (!account || account._id !== accountId) {
    throw new AppError('billing-stripe-account-mismatch', 'Stripe checkout session account mismatch.');
  }
  const existingSession = await BillingCheckoutSessions.findOneAsync(checkoutSessionRecordId);
  const now = nowDate();
  if (!existingSession) {
    await BillingCheckoutSessions.insertAsync({
      _id: checkoutSessionRecordId,
      accountId,
      userId,
      amountCents,
      currency,
      status: BILLING_SESSION_STATUSES.PAID,
      stripeSessionId,
      stripePaymentIntentId: normalizeText(session.payment_intent),
      stripeCustomerId: normalizeText(session.customer),
      idempotencyKey: normalizeText(metadata.idempotencyKey),
      createdAt: now,
      updatedAt: now,
    });
  } else {
    await BillingCheckoutSessions.updateAsync(
      { _id: checkoutSessionRecordId },
      {
        $set: {
          status: BILLING_SESSION_STATUSES.PAID,
          stripeSessionId,
          stripePaymentIntentId: normalizeText(session.payment_intent),
          stripeCustomerId: normalizeText(session.customer),
          updatedAt: now,
        },
      },
    );
  }
  const ledger = await creditBillingAccountForUser(userId, amountCents, {
    source: 'stripe_checkout',
    idempotencyKey: `stripe-checkout-credit:${stripeSessionId}`,
    metadata: {
      stripeEventId: normalizeText(eventId),
      stripeSessionId,
      stripePaymentIntentId: normalizeText(session.payment_intent),
      checkoutSessionRecordId,
    },
  });
  await BillingCheckoutSessions.updateAsync(
    { _id: checkoutSessionRecordId },
    {
      $set: {
        status: BILLING_SESSION_STATUSES.CREDITED,
        creditedLedgerEntryId: ledger && ledger._id ? ledger._id : '',
        updatedAt: nowDate(),
      },
    },
  );
  return ledger;
}

export async function acceptStripeBillingWebhook({ rawBody, signatureHeader }) {
  if (!verifyStripeWebhookSignature(rawBody, signatureHeader, getStripeWebhookSecret())) {
    throw new AppError('billing-stripe-webhook-invalid-signature', 'Invalid Stripe webhook signature.');
  }
  const event = normalizeStripeEvent(rawBody);
  const eventId = normalizeText(event.id);
  const eventType = normalizeText(event.type);
  if (!eventId) throw new AppError('billing-stripe-webhook-invalid', 'Stripe webhook event id is missing.');
  if (eventType === 'checkout.session.completed') {
    const session = getStripeEventObject(event);
    const metadata = normalizeStripeObject(session.metadata);
    if (normalizeText(metadata.purpose) === 'auto_top_up_setup' || normalizeText(session.mode) === 'setup') {
      const checkoutSessionRecordId = normalizeText(metadata.checkoutSessionRecordId);
      if (checkoutSessionRecordId) {
        await BillingCheckoutSessions.updateAsync(
          { _id: checkoutSessionRecordId },
          {
            $set: {
              status: BILLING_SESSION_STATUSES.SETUP_COMPLETED,
              stripeSetupIntentId: normalizeText(session.setup_intent),
              updatedAt: nowDate(),
            },
          },
        );
      }
    } else {
      await creditStripeCheckoutSession(session, eventId);
    }
  } else if (eventType === 'checkout.session.expired') {
    const session = getStripeEventObject(event);
    const metadata = normalizeStripeObject(session.metadata);
    const checkoutSessionRecordId = normalizeText(metadata.checkoutSessionRecordId);
    if (checkoutSessionRecordId) {
      await BillingCheckoutSessions.updateAsync(
        { _id: checkoutSessionRecordId },
        { $set: { status: BILLING_SESSION_STATUSES.EXPIRED, updatedAt: nowDate() } },
      );
    }
  } else if (eventType === 'setup_intent.succeeded') {
    await saveAutoTopUpPaymentMethodFromSetupIntent(getStripeEventObject(event), eventId);
  } else if (eventType === 'payment_intent.succeeded') {
    await creditStripeAutoTopUpPaymentIntent(getStripeEventObject(event), eventId);
  } else if (eventType === 'payment_intent.payment_failed') {
    const paymentIntent = getStripeEventObject(event);
    const metadata = normalizeStripeObject(paymentIntent.metadata);
    const attemptId = normalizeText(metadata.autoTopUpAttemptId);
    if (normalizeText(metadata.purpose) === 'auto_top_up' && attemptId) {
      const lastPaymentError = normalizeStripeObject(paymentIntent.last_payment_error);
      const message = normalizeText(lastPaymentError.message) || 'Stripe auto top-up payment failed.';
      await BillingAutoTopUpAttempts.updateAsync(
        { _id: attemptId },
        {
          $set: {
            status: BILLING_SESSION_STATUSES.FAILED,
            lastError: message,
            updatedAt: nowDate(),
          },
        },
      );
      await BillingAccounts.updateAsync(
        { _id: normalizeText(metadata.billingAccountId) },
        {
          $set: {
            autoTopUpLastAttemptStatus: BILLING_SESSION_STATUSES.FAILED,
            autoTopUpLastAttemptError: message,
            updatedAt: nowDate(),
          },
        },
      );
    }
  }
  return { received: true, eventId, eventType };
}

export async function getCheckoutSessionStatusForUser(userId, stripeSessionId) {
  const normalizedUserId = normalizeUserId(userId);
  if (!normalizedUserId) throw new AppError('billing-auth-required', 'Sign in to view billing.');
  const normalizedSessionId = normalizeText(stripeSessionId);
  if (!normalizedSessionId) {
    throw new AppError('billing-session-required', 'Checkout session id is required.');
  }
  const session = await BillingCheckoutSessions.findOneAsync({
    userId: normalizedUserId,
    stripeSessionId: normalizedSessionId,
  });
  if (!session) return { status: BILLING_SESSION_STATUSES.PENDING, stripeSessionId: normalizedSessionId };
  return {
    status: normalizeText(session.status) || BILLING_SESSION_STATUSES.CREATED,
    stripeSessionId: normalizedSessionId,
    amountCents: toCents(session.amountCents),
    currency: normalizeText(session.currency) || getBillingAccountCurrency(),
    creditedLedgerEntryId: normalizeText(session.creditedLedgerEntryId),
  };
}

export async function assertBalanceAllowsAICall({ userId, provider }) {
  if (!getBillingEnforcementEnabled()) return true;
  if (!isProviderManagedForBilling(provider)) return true;
  const summary = await getBillingAccountSummaryForUser(userId);
  const allowed =
    toCents(summary.availableCents) +
    toCents(summary.account && summary.account.allowedOverdraftCents);
  if (allowed > 0) return true;
  throw new AppError('billing-insufficient-balance', 'Top up your MetaCells balance to run this AI provider call.', {
    topUpPath: '/billing/top-up',
    availableCents: summary.availableCents,
    currency: summary.currency,
  });
}

export async function recordAIUsageAndDebit({
  userId,
  provider,
  modelId,
  capabilityKey = 'text2text',
  responseData,
  jobId = '',
  dedupeKey = '',
  queueMeta = null,
}) {
  if (isBillingDisabledForRuntime()) return null;
  const normalizedUserId = normalizeUserId(userId);
  if (!normalizedUserId) return null;
  const account = await ensureBillingAccountForUser(normalizedUserId);
  if (!account) return null;
  const providerSource = provider && typeof provider === 'object' ? provider : {};
  const usage = normalizeAIProviderUsage(providerSource.type, responseData);
  const cost = calculateTextUsageCostCents({
    provider: providerSource,
    modelId,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
  });
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const idempotencyKey = [
    'ai-usage',
    account._id,
    normalizeText(jobId) || normalizeText(dedupeKey) || crypto.randomUUID(),
    normalizeText(providerSource.id || providerSource.type),
    normalizeText(modelId),
    normalizeText(capabilityKey),
  ]
    .filter(Boolean)
    .join(':');
  const existing = await AIUsageEvents.findOneAsync(`idem:${idempotencyKey}`);
  if (existing) return existing;
  const now = nowDate();
  const event = {
    _id: `idem:${idempotencyKey}`,
    accountId: account._id,
    userId: normalizedUserId,
    providerId: normalizeText(providerSource.id),
    providerType: normalizeText(providerSource.type),
    modelId: normalizeText(modelId),
    capabilityKey: normalizeText(capabilityKey),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    inputCachedTokens: usage.inputCachedTokens || 0,
    usageSource: usage.usageSource,
    providerCostCents: cost.providerCostCents,
    costCents: cost.customerCostCents,
    currency: cost.currency,
    pricingVersion: cost.pricingVersion,
    priced: cost.priced,
    managed: cost.managed,
    markupRate: cost.markupRate,
    fxRate: cost.fxRate,
    jobId: normalizeText(jobId),
    dedupeKey: normalizeText(dedupeKey),
    sheetDocumentId: normalizeText(meta.sheetDocumentId),
    sheetId: normalizeText(meta.activeSheetId || meta.sheetId),
    cellId: normalizeText(meta.sourceCellId || meta.cellId).toUpperCase(),
    rawUsage: usage.rawUsage,
    createdAt: now,
    updatedAt: now,
  };
  await AIUsageEvents.insertAsync(event);
  if (event.costCents > 0) {
    await insertLedgerEntry({
      accountId: account._id,
      userId: normalizedUserId,
      kind: 'debit',
      source: 'ai_usage',
      amountCents: event.costCents,
      currency: event.currency,
      idempotencyKey,
      providerId: event.providerId,
      providerType: event.providerType,
      modelId: event.modelId,
      capabilityKey: event.capabilityKey,
      jobId: event.jobId,
      dedupeKey: event.dedupeKey,
      sheetDocumentId: event.sheetDocumentId,
      sheetId: event.sheetId,
      cellId: event.cellId,
      metadata: {
        providerCostCents: event.providerCostCents,
        markupRate: event.markupRate,
        pricingVersion: event.pricingVersion,
        usageEventId: event._id,
      },
    });
  }
  return AIUsageEvents.findOneAsync(event._id);
}

function appendPathToBaseUrl(baseUrl, pathname) {
  const base = normalizeText(baseUrl).replace(/\/+$/, '');
  const path = normalizeText(pathname);
  if (!base || !path) return '';
  return `${base}${path.startsWith('/') ? '' : '/'}${path}`;
}

function createProviderBalanceAbortController(timeoutMs) {
  if (typeof AbortController !== 'function') return { signal: undefined, cancel: () => {} };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
  };
}

function parseProviderBalanceCents(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const candidates = [
    source.balanceCents,
    source.availableCents,
    source.available_balance_cents,
    source.balance_cents,
    source.credit_cents,
  ];
  for (const candidate of candidates) {
    const cents = toCents(candidate);
    if (cents > 0 || Number(candidate) === 0) return cents;
  }
  const majorCandidates = [
    source.available,
    source.balance,
    source.available_balance,
    source.credit,
    source.data && source.data.balance,
    source.data && source.data.available,
  ];
  for (const candidate of majorCandidates) {
    const numeric = Number(candidate);
    if (Number.isFinite(numeric)) return Math.round(numeric * 100);
  }
  return null;
}

function parseDeepSeekBalance(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const rows = Array.isArray(source.balance_infos) ? source.balance_infos : [];
  if (!rows.length) return null;
  let totalMajor = 0;
  let currency = '';
  rows.forEach((row) => {
    const item = row && typeof row === 'object' ? row : {};
    const numeric = Number(item.total_balance);
    if (Number.isFinite(numeric)) totalMajor += numeric;
    if (!currency) currency = normalizeText(item.currency).toLowerCase();
  });
  return {
    balanceCents: Math.round(totalMajor * 100),
    currency: currency || getBillingAccountCurrency(),
    rawBalanceAvailable: source.is_available !== false,
  };
}

async function fetchProviderBalance(provider, options = {}) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const providerType = normalizeText(source.type).toLowerCase();
  const apiKey = normalizeText(source.apiKey) || readProviderEnv(source, 'API_KEY');
  const baseUrl = normalizeText(readProviderEnv(source, 'BASE_URL') || source.baseUrl);
  const explicitBalanceUrl = readProviderEnv(source, 'BALANCE_URL');
  let requestUrl = explicitBalanceUrl;
  if (!requestUrl && providerType === 'deepseek') {
    requestUrl = appendPathToBaseUrl(baseUrl || 'https://api.deepseek.com', '/user/balance');
  }
  if (!requestUrl) {
    return { supported: false, reason: 'balance_endpoint_missing' };
  }
  if (!apiKey) {
    return { supported: true, ok: false, reason: 'api_key_missing' };
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { supported: true, ok: false, reason: 'fetch_unavailable' };
  }
  const abort = createProviderBalanceAbortController(PROVIDER_BALANCE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(requestUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: abort.signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        supported: true,
        ok: false,
        reason: 'provider_balance_request_failed',
        providerStatus: response.status,
      };
    }
    const parsed =
      providerType === 'deepseek'
        ? parseDeepSeekBalance(payload)
        : {
            balanceCents: parseProviderBalanceCents(payload),
            currency: normalizeText(payload.currency).toLowerCase() || getBillingAccountCurrency(),
            rawBalanceAvailable: true,
          };
    if (!parsed || parsed.balanceCents == null) {
      return { supported: true, ok: false, reason: 'provider_balance_unrecognized' };
    }
    return {
      supported: true,
      ok: true,
      balanceCents: toCents(parsed.balanceCents),
      currency: normalizeText(parsed.currency).toLowerCase() || getBillingAccountCurrency(),
      rawBalanceAvailable: parsed.rawBalanceAvailable !== false,
    };
  } catch (error) {
    return {
      supported: true,
      ok: false,
      reason: error && error.name === 'AbortError' ? 'provider_balance_timeout' : 'provider_balance_failed',
    };
  } finally {
    abort.cancel();
  }
}

function getProviderTopUpWebhookUrl(provider, settings) {
  return readProviderEnv(provider, 'TOP_UP_WEBHOOK_URL') || settings.topUpWebhookUrl;
}

async function triggerProviderTopUp(provider, balance, settings, options = {}) {
  const webhookUrl = getProviderTopUpWebhookUrl(provider, settings);
  if (!webhookUrl) return { triggered: false, reason: 'top_up_webhook_missing' };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { triggered: false, reason: 'fetch_unavailable' };
  const payload = {
    providerId: normalizeText(provider.id),
    providerType: normalizeText(provider.type),
    amountCents: settings.topUpAmountCents,
    currency: normalizeText(balance.currency) || getBillingAccountCurrency(),
    thresholdCents: settings.minimumCents,
    balanceCents: toCents(balance.balanceCents),
    requestedAt: new Date().toISOString(),
  };
  const headers = {
    'content-type': 'application/json',
  };
  if (settings.topUpWebhookSecret) {
    headers.Authorization = `Bearer ${settings.topUpWebhookSecret}`;
  }
  const response = await fetchImpl(webhookUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    return {
      triggered: false,
      reason: 'top_up_webhook_failed',
      providerStatus: response.status,
    };
  }
  return { triggered: true };
}

function getManagedProvidersForBalanceChecks() {
  const managedIds = new Set(getManagedBillingProviderIds());
  if (!managedIds.size) return [];
  return getRegisteredAIProviders()
    .filter((provider) => provider && managedIds.has(String(provider.id || '').trim()))
    .map((provider) => ({
      ...provider,
      apiKey: readProviderEnv(provider, 'API_KEY') || provider.apiKey || '',
      baseUrl: readProviderEnv(provider, 'BASE_URL') || provider.baseUrl || '',
    }));
}

async function recordProviderBalanceCheck(doc) {
  const source = doc && typeof doc === 'object' ? doc : {};
  const idempotencyKey = normalizeText(source.idempotencyKey) || crypto.randomUUID();
  const record = {
    _id: `idem:${idempotencyKey}`,
    providerId: normalizeText(source.providerId),
    providerType: normalizeText(source.providerType),
    status: normalizeText(source.status) || 'unknown',
    reason: normalizeText(source.reason),
    balanceCents: toCents(source.balanceCents),
    thresholdCents: toCents(source.thresholdCents),
    topUpAmountCents: toCents(source.topUpAmountCents),
    topUpTriggered: source.topUpTriggered === true,
    currency: normalizeText(source.currency) || getBillingAccountCurrency(),
    providerStatus: toCents(source.providerStatus),
    checkedAt: source.checkedAt || nowDate(),
    createdAt: nowDate(),
    updatedAt: nowDate(),
  };
  const existing = await BillingProviderBalanceChecks.findOneAsync(record._id);
  if (existing) return existing;
  await BillingProviderBalanceChecks.insertAsync(record);
  return BillingProviderBalanceChecks.findOneAsync(record._id);
}

async function checkProviderBalance(provider, settings, options = {}) {
  const providerId = normalizeText(provider && provider.id);
  const providerType = normalizeText(provider && provider.type);
  const checkedAt = nowDate();
  const balance = await fetchProviderBalance(provider, options);
  let status = BILLING_PROVIDER_BALANCE_STATUSES.SKIPPED;
  let topUp = { triggered: false, reason: '' };
  if (balance.ok) {
    status = toCents(balance.balanceCents) < settings.minimumCents
      ? BILLING_PROVIDER_BALANCE_STATUSES.LOW
      : BILLING_PROVIDER_BALANCE_STATUSES.OK;
    if (status === BILLING_PROVIDER_BALANCE_STATUSES.LOW) {
      topUp = await triggerProviderTopUp(provider, balance, settings, options).catch((error) => ({
        triggered: false,
        reason: normalizeText(error && (error.reason || error.message)) || 'top_up_failed',
      }));
    }
  } else if (balance.supported) {
    status = BILLING_PROVIDER_BALANCE_STATUSES.FAILED;
  }
  await recordProviderBalanceCheck({
    idempotencyKey: [
      'provider-balance',
      providerId,
      checkedAt.toISOString(),
    ].join(':'),
    providerId,
    providerType,
    status,
    reason: normalizeText(balance.reason || topUp.reason),
    balanceCents: balance.balanceCents,
    thresholdCents: settings.minimumCents,
    topUpAmountCents: settings.topUpAmountCents,
    topUpTriggered: topUp.triggered === true,
    currency: balance.currency,
    providerStatus: balance.providerStatus || topUp.providerStatus,
    checkedAt,
  });
  if (status === BILLING_PROVIDER_BALANCE_STATUSES.LOW) {
    logOperationalEvent(topUp.triggered ? 'info' : 'warn', 'billing', 'provider_balance.low', {
      providerId,
      providerType,
      balanceCents: toCents(balance.balanceCents),
      thresholdCents: settings.minimumCents,
      currency: normalizeText(balance.currency) || getBillingAccountCurrency(),
      topUpTriggered: topUp.triggered === true,
      reason: normalizeText(topUp.reason),
    });
  } else if (status === BILLING_PROVIDER_BALANCE_STATUSES.FAILED) {
    logOperationalEvent('warn', 'billing', 'provider_balance.check_failed', {
      providerId,
      providerType,
      reason: normalizeText(balance.reason),
      providerStatus: toCents(balance.providerStatus),
    });
  }
  return {
    providerId,
    providerType,
    status,
    reason: normalizeText(balance.reason || topUp.reason),
    balanceCents: balance.balanceCents,
    thresholdCents: settings.minimumCents,
    currency: balance.currency || getBillingAccountCurrency(),
    topUpTriggered: topUp.triggered === true,
  };
}

export async function checkManagedProviderBalances(options = {}) {
  if (isBillingDisabledForRuntime()) {
    return { checked: 0, skipped: true, reason: 'billing_disabled', providers: [] };
  }
  const settings = getProviderBalanceMonitorSettings();
  if (!settings.enabled && options.force !== true) {
    return { checked: 0, skipped: true, reason: 'disabled', providers: [] };
  }
  const providers = getManagedProvidersForBalanceChecks();
  const results = [];
  for (const provider of providers) {
    results.push(await checkProviderBalance(provider, settings, options));
  }
  return {
    checked: results.length,
    skipped: false,
    providers: results,
  };
}

async function enqueueProviderPriceRefreshJob() {
  const today = new Date().toISOString().slice(0, 10);
  return enqueueDurableJob({
    type: 'billing.refresh_provider_prices',
    payload: { requestedAt: new Date().toISOString() },
    dedupeKey: `billing.refresh_provider_prices:${today}`,
    maxAttempts: 2,
    retryDelayMs: 30_000,
  });
}

async function enqueueProviderBalanceCheckJob() {
  const hour = new Date().toISOString().slice(0, 13);
  return enqueueDurableJob({
    type: 'billing.check_provider_balances',
    payload: { requestedAt: new Date().toISOString() },
    dedupeKey: `billing.check_provider_balances:${hour}`,
    maxAttempts: 2,
    retryDelayMs: 30_000,
  });
}

registerJobHandler('billing.refresh_provider_prices', {
  description: 'Refresh provider pricing observations from official pricing pages',
  concurrency: 1,
  retryPolicy: {
    maxAttempts: 2,
    retryDelayMs: 30_000,
  },
  timeoutMs: 120_000,
  leaseTimeoutMs: 180_000,
  heartbeatIntervalMs: 30_000,
  payloadSchema: {
    requestedAt: Match.Maybe(String),
  },
  payloadSchemaDescription: 'Object with optional requestedAt timestamp',
  idempotencyStrategy: 'one completed job per day via date dedupe key',
  run: async () => {
    const snapshots = await refreshProviderPriceCatalog();
    return {
      refreshed: snapshots.length,
      ok: snapshots.every((item) => item && item.ok === true),
      sourceIds: snapshots.map((item) => item.sourceId),
    };
  },
});

registerJobHandler('billing.check_provider_balances', {
  description: 'Check managed AI provider balances and trigger configured operator top-ups',
  concurrency: 1,
  retryPolicy: {
    maxAttempts: 2,
    retryDelayMs: 30_000,
  },
  timeoutMs: 120_000,
  leaseTimeoutMs: 180_000,
  heartbeatIntervalMs: 30_000,
  payloadSchema: {
    requestedAt: Match.Maybe(String),
  },
  payloadSchemaDescription: 'Object with optional requestedAt timestamp',
  idempotencyStrategy: 'one scheduled job per hour via date-hour dedupe key',
  run: async () => checkManagedProviderBalances({ force: true }),
});

registerStartupHook(async () => {
  if (isBillingDisabledForRuntime()) return;
  if (!shouldEnableProviderPriceRefresh()) return;
  await enqueueProviderPriceRefreshJob();
  const intervalMs = getProviderPriceRefreshIntervalMs();
  const timer = setInterval(() => {
    enqueueProviderPriceRefreshJob().catch(() => {});
  }, intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
});

registerStartupHook(async () => {
  const settings = getProviderBalanceMonitorSettings();
  if (!settings.enabled) return;
  await enqueueProviderBalanceCheckJob();
  const timer = setInterval(() => {
    enqueueProviderBalanceCheckJob().catch(() => {});
  }, settings.intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
});

registerMethods({
  async 'billing.getAccountSummary'() {
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to view billing.');
    }
    return getBillingAccountSummaryForUser(userId);
  },
  async 'billing.listUsage'(limit = 100) {
    check(limit, Match.Optional(Number));
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to view billing.');
    }
    return AIUsageEvents.find(
      { userId },
      {
        sort: { createdAt: -1 },
        limit: Math.max(1, Math.min(500, Number(limit) || 100)),
      },
    ).fetchAsync();
  },
  async 'billing.listLedger'(limit = 100) {
    check(limit, Match.Optional(Number));
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to view billing.');
    }
    const account = await ensureBillingAccountForUser(userId);
    return BillingLedgerEntries.find(
      { accountId: account._id },
      {
        sort: { createdAt: -1 },
        limit: Math.max(1, Math.min(500, Number(limit) || 100)),
      },
    ).fetchAsync();
  },
  async 'billing.createTopUpCheckoutSession'(amountCents, options = {}) {
    check(amountCents, Number);
    check(options, Match.Optional(Match.ObjectIncluding({
      returnTo: Match.Optional(String),
    })));
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to top up billing.');
    }
    return createTopUpCheckoutSessionForUser(userId, amountCents, {
      returnTo: options && options.returnTo,
    });
  },
  async 'billing.createAutoTopUpSetupCheckoutSession'() {
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to configure auto top-up.');
    }
    return createAutoTopUpSetupCheckoutSessionForUser(userId);
  },
  async 'billing.triggerAutoTopUpNow'() {
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to run auto top-up.');
    }
    return maybeTriggerAutoTopUpForUser(userId, { throwOnError: true });
  },
  async 'billing.getCheckoutSessionStatus'(stripeSessionId) {
    check(stripeSessionId, String);
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to view billing.');
    }
    return getCheckoutSessionStatusForUser(userId, stripeSessionId);
  },
  async 'billing.refreshProviderPrices'() {
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to refresh pricing.');
    }
    const job = await enqueueProviderPriceRefreshJob();
    return { jobId: job && job._id ? job._id : '' };
  },
  async 'billing.checkProviderBalancesNow'() {
    const userId = getContextUserId(this);
    if (!userId) {
      throw new AppError('billing-auth-required', 'Sign in to check provider balances.');
    }
    const job = await enqueueProviderBalanceCheckJob();
    return { jobId: job && job._id ? job._id : '' };
  },
  async 'billing.listProviderPriceSnapshots'(limit = 20) {
    check(limit, Match.Optional(Number));
    return getLatestProviderPriceSnapshots(limit);
  },
});
