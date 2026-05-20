import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildNovaInvokeBody,
  extractNovaResponseText,
  getBedrockModelId,
  isNativeBedrockProvider,
} from '../imports/api/ai/bedrock-runtime.js';
import { normalizeAIProviderUsage } from '../imports/api/billing/usage-normalizer.js';
import { calculateTextUsageCostCents } from '../imports/api/billing/pricing.js';

test('native Bedrock provider builds Nova text invoke body', () => {
  const body = buildNovaInvokeBody([
    { role: 'system', content: 'You are concise.' },
    { role: 'user', content: 'Reply with OK.' },
  ]);

  assert.deepEqual(body.system, [{ text: 'You are concise.' }]);
  assert.deepEqual(body.messages, [
    {
      role: 'user',
      content: [{ text: 'Reply with OK.' }],
    },
  ]);
  assert.equal(body.inferenceConfig.maxTokens, 1000);
});

test('native Bedrock provider is detected for operator-managed AWS provider', () => {
  assert.equal(
    isNativeBedrockProvider({
      id: 'aws-bedrock',
      type: 'bedrock',
      model: 'eu.amazon.nova-micro-v1:0',
      baseUrl: '',
    }),
    true,
  );
  assert.equal(getBedrockModelId(null, ''), 'eu.amazon.nova-micro-v1:0');
});

test('Bedrock Nova response text and usage normalize for billing', () => {
  const response = {
    output: {
      message: {
        content: [{ text: 'OK' }],
      },
    },
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      totalTokens: 1500,
    },
  };

  assert.equal(extractNovaResponseText(response), 'OK');
  const usage = normalizeAIProviderUsage('bedrock', response);
  assert.equal(usage.inputTokens, 1000);
  assert.equal(usage.outputTokens, 500);
  assert.equal(usage.totalTokens, 1500);
});

test('Bedrock Nova Micro managed pricing is available', () => {
  const previousManaged = process.env.BILLING_MANAGED_PROVIDER_IDS;
  const previousFx = process.env.BILLING_USD_EUR_RATE;
  const previousMarkup = process.env.BILLING_PLATFORM_MARKUP_RATE;
  process.env.BILLING_MANAGED_PROVIDER_IDS = 'aws-bedrock';
  process.env.BILLING_USD_EUR_RATE = '1';
  process.env.BILLING_PLATFORM_MARKUP_RATE = '0';
  try {
    const cost = calculateTextUsageCostCents({
      provider: { id: 'aws-bedrock', type: 'bedrock' },
      modelId: 'amazon.nova-micro-v1:0',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    assert.equal(cost.managed, true);
    assert.equal(cost.priced, true);
    assert.equal(cost.customerCostCents, 18);
  } finally {
    if (previousManaged == null) delete process.env.BILLING_MANAGED_PROVIDER_IDS;
    else process.env.BILLING_MANAGED_PROVIDER_IDS = previousManaged;
    if (previousFx == null) delete process.env.BILLING_USD_EUR_RATE;
    else process.env.BILLING_USD_EUR_RATE = previousFx;
    if (previousMarkup == null) delete process.env.BILLING_PLATFORM_MARKUP_RATE;
    else process.env.BILLING_PLATFORM_MARKUP_RATE = previousMarkup;
  }
});
