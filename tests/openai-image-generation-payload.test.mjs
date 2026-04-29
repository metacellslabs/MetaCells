import test from 'node:test';
import assert from 'node:assert/strict';

import { buildOpenAIImageGenerationRequestPayload } from '../imports/api/ai/index.js';

test('OpenAI GPT Image payload omits legacy response_format', () => {
  const payload = buildOpenAIImageGenerationRequestPayload(
    'gpt-image-1',
    'dragon on an elephant',
    { size: '1024x1024' },
  );

  assert.deepEqual(payload, {
    model: 'gpt-image-1',
    prompt: 'dragon on an elephant',
    size: '1024x1024',
  });
});

test('legacy OpenAI image payload keeps b64 response_format', () => {
  const payload = buildOpenAIImageGenerationRequestPayload(
    'dall-e-3',
    'storm over the harbor',
    { size: '1024x1024' },
  );

  assert.deepEqual(payload, {
    model: 'dall-e-3',
    prompt: 'storm over the harbor',
    size: '1024x1024',
    response_format: 'b64_json',
  });
});
