import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeAIProviderUsage } from '../imports/api/billing/usage-normalizer.js';
import { calculateTextUsageCostCents } from '../imports/api/billing/pricing.js';

test('billing usage normalizer reads OpenAI-compatible chat usage', () => {
  const usage = normalizeAIProviderUsage('openai', {
    usage: {
      prompt_tokens: 120,
      completion_tokens: 30,
      total_tokens: 150,
      input_token_details: {
        cached_tokens: 20,
      },
    },
  });

  assert.equal(usage.inputTokens, 120);
  assert.equal(usage.outputTokens, 30);
  assert.equal(usage.totalTokens, 150);
  assert.equal(usage.inputCachedTokens, 20);
  assert.equal(usage.usageSource, 'provider_reported');
});

test('billing usage normalizer reads Gemini usage metadata', () => {
  const usage = normalizeAIProviderUsage('gemini', {
    usageMetadata: {
      promptTokenCount: 80,
      candidatesTokenCount: 25,
      totalTokenCount: 105,
    },
  });

  assert.equal(usage.inputTokens, 80);
  assert.equal(usage.outputTokens, 25);
  assert.equal(usage.totalTokens, 105);
  assert.equal(usage.usageSource, 'provider_reported');
});

test('billing pricing charges only managed configured providers', () => {
  const previousManaged = process.env.BILLING_MANAGED_PROVIDER_IDS;
  const previousFx = process.env.BILLING_USD_EUR_RATE;
  const previousMarkup = process.env.BILLING_PLATFORM_MARKUP_RATE;
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'openai';
  process.env.BILLING_USD_EUR_RATE = '1';
  process.env.BILLING_PLATFORM_MARKUP_RATE = '0.3';
  try {
    const managed = calculateTextUsageCostCents({
      provider: { id: 'openai', type: 'openai' },
      modelId: 'gpt-4.1-mini',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    assert.equal(managed.providerCostCents, 200);
    assert.equal(managed.customerCostCents, 260);
    assert.equal(managed.managed, true);

    const byo = calculateTextUsageCostCents({
      provider: { id: 'user-openai', type: 'openai' },
      modelId: 'gpt-4.1-mini',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    assert.equal(byo.customerCostCents, 0);
    assert.equal(byo.managed, false);
  } finally {
    if (previousManaged == null) delete process.env.BILLING_MANAGED_PROVIDER_IDS;
    else process.env.BILLING_MANAGED_PROVIDER_IDS = previousManaged;
    if (previousFx == null) delete process.env.BILLING_USD_EUR_RATE;
    else process.env.BILLING_USD_EUR_RATE = previousFx;
    if (previousMarkup == null) delete process.env.BILLING_PLATFORM_MARKUP_RATE;
    else process.env.BILLING_PLATFORM_MARKUP_RATE = previousMarkup;
  }
});

