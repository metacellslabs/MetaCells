const DEFAULT_ACCOUNT_CURRENCY = 'eur';
const DEFAULT_USD_EUR_RATE = 0.92;
const DEFAULT_PLATFORM_MARKUP_RATE = 0.3;

const TEXT_PRICES_USD_PER_1M = {
  openai: {
    'gpt-4.1': { input: 2, output: 8 },
    'gpt-4.1-mini': { input: 0.4, output: 1.6 },
    'gpt-4.1-nano': { input: 0.1, output: 0.4 },
    'gpt-4o': { input: 2.5, output: 10 },
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
    'gpt-realtime': { input: 4, output: 16 },
    'gpt-realtime-mini': { input: 0.6, output: 2.4 },
  },
  gemini: {},
  deepseek: {},
  bedrock: {
    'amazon.nova-micro-v1:0': { input: 0.035, output: 0.14 },
    'eu.amazon.nova-micro-v1:0': { input: 0.035, output: 0.14 },
    'amazon.nova-lite-v1:0': { input: 0.06, output: 0.24 },
  },
};

export function getBillingAccountCurrency() {
  return DEFAULT_ACCOUNT_CURRENCY;
}

export function getBillingUsdEurRate() {
  const configured = Number(process.env.BILLING_USD_EUR_RATE);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_USD_EUR_RATE;
}

export function getBillingPlatformMarkupRate() {
  const configured = Number(process.env.BILLING_PLATFORM_MARKUP_RATE);
  return Number.isFinite(configured) && configured >= 0
    ? configured
    : DEFAULT_PLATFORM_MARKUP_RATE;
}

export function getManagedBillingProviderIds() {
  return String(process.env.BILLING_MANAGED_PROVIDER_IDS || '')
    .split(',')
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

export function isProviderManagedForBilling(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const providerType = String(source.type || '').trim().toLowerCase();
  const sourceType = String(source.sourceType || '').trim().toLowerCase();
  if (
    providerType === 'lm_studio' ||
    providerType === 'ollama' ||
    providerType === 'image_generator' ||
    sourceType === 'local'
  ) {
    return false;
  }
  const ids = getManagedBillingProviderIds();
  if (!ids.length) return false;
  const providerId = String(source.id || '').trim();
  return ids.includes(providerId);
}

export function getTextPricingEntry(provider, modelId) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const providerType = String(source.type || '').trim().toLowerCase();
  const model = String(modelId || source.model || '').trim();
  const providerPrices = TEXT_PRICES_USD_PER_1M[providerType] || {};
  const entry = providerPrices[model] || null;
  if (!entry) return null;
  return {
    providerType,
    modelId: model,
    sourceCurrency: 'usd',
    accountCurrency: DEFAULT_ACCOUNT_CURRENCY,
    pricingVersion: 'builtin-2026-04-25',
    inputPerMillion: Number(entry.input) || 0,
    outputPerMillion: Number(entry.output) || 0,
  };
}

export function calculateTextUsageCostCents({
  provider,
  modelId,
  inputTokens = 0,
  outputTokens = 0,
}) {
  const pricing = getTextPricingEntry(provider, modelId);
  const managed = isProviderManagedForBilling(provider);
  const normalizedInputTokens = Math.max(0, Number(inputTokens) || 0);
  const normalizedOutputTokens = Math.max(0, Number(outputTokens) || 0);
  if (!pricing || !managed) {
    return {
      managed,
      priced: !!pricing,
      providerCostCents: 0,
      customerCostCents: 0,
      currency: DEFAULT_ACCOUNT_CURRENCY,
      pricingVersion: pricing ? pricing.pricingVersion : '',
      markupRate: managed ? getBillingPlatformMarkupRate() : 0,
      fxRate: getBillingUsdEurRate(),
    };
  }
  const providerCostUsd =
    (normalizedInputTokens / 1_000_000) * pricing.inputPerMillion +
    (normalizedOutputTokens / 1_000_000) * pricing.outputPerMillion;
  const fxRate = getBillingUsdEurRate();
  const providerCostEur = providerCostUsd * fxRate;
  const markupRate = getBillingPlatformMarkupRate();
  return {
    managed,
    priced: true,
    providerCostCents: Math.ceil(providerCostEur * 100),
    customerCostCents: Math.ceil(providerCostEur * (1 + markupRate) * 100),
    currency: DEFAULT_ACCOUNT_CURRENCY,
    pricingVersion: pricing.pricingVersion,
    markupRate,
    fxRate,
  };
}
