import assert from 'node:assert/strict';
import test from 'node:test';

import { humanizeAppError } from '../imports/ui/app/app-error-messages.js';

test('humanizeAppError explains missing AI provider API keys with settings action', () => {
  const message =
    `HTTP 401: {"error":{"message":"You didn't provide an API key. You need to provide your API key in an Authorization header using Bearer auth."}}`;
  const result = humanizeAppError(message);
  assert.equal(result.title, 'AI provider key is missing');
  assert.match(result.body, /Settings > AI Providers/);
  assert.equal(result.actionHref, '/settings?tab=ai');
  assert.equal(result.technicalText, message);
});

test('humanizeAppError explains Stripe configuration failures as owner action', () => {
  const result = humanizeAppError('Stripe top-up is not configured.');
  assert.equal(result.title, 'Payments are not ready');
  assert.match(result.body, /STRIPE_SECRET_KEY/);
  assert.equal(result.actionHref, '/billing/top-up');
});

test('humanizeAppError explains auth failures without raw RPC text', () => {
  const result = humanizeAppError({ statusCode: 401, error: 'auth-required' });
  assert.equal(result.title, 'Sign in again');
  assert.match(result.body, /Sign in again/);
  assert.equal(result.actionHref, '/api/auth/google/start');
});

test('humanizeAppError hides long technical fallback text', () => {
  const result = humanizeAppError(`HTTP 500: ${'technical '.repeat(40)}`);
  assert.equal(result.title, 'Action could not finish');
  assert.match(result.body, /technical details were hidden/);
});

test('humanizeAppError preserves alert success messages as success', () => {
  const result = humanizeAppError('Provider connection OK', { source: 'alert' });
  assert.equal(result.tone, 'success');
  assert.equal(result.title, 'Done');
  assert.equal(result.body, 'Provider connection OK');
});
