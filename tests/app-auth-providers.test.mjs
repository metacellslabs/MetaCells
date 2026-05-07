import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAppleFallbackEmail, getPublicAppAuthConfig } from '../imports/api/auth/index.js';

const AUTH_ENV_KEYS = [
  'METACELLS_AUTH_REQUIRED',
  'METACELLS_AUTH_SECRET',
  'METACELLS_GOOGLE_CLIENT_ID',
  'METACELLS_GOOGLE_CLIENT_SECRET',
  'METACELLS_APPLE_CLIENT_ID',
  'METACELLS_APPLE_TEAM_ID',
  'METACELLS_APPLE_KEY_ID',
  'METACELLS_APPLE_PRIVATE_KEY',
  'METACELLS_APPLE_PRIVATE_KEY_PATH',
];

function withAuthEnv(values, fn) {
  const previous = Object.fromEntries(AUTH_ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of AUTH_ENV_KEYS) {
    delete process.env[key];
  }
  Object.assign(process.env, values);
  try {
    fn();
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (typeof previous[key] === 'undefined') {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

test('public app auth config advertises Apple and Google sign-in paths', () => {
  withAuthEnv(
    {
      METACELLS_AUTH_SECRET: 'test-secret',
      METACELLS_GOOGLE_CLIENT_ID: 'google-client-id',
      METACELLS_GOOGLE_CLIENT_SECRET: 'google-client-secret',
      METACELLS_APPLE_CLIENT_ID: 'com.metacells.app.signin',
      METACELLS_APPLE_TEAM_ID: 'TEAM12345',
      METACELLS_APPLE_KEY_ID: 'KEY12345',
      METACELLS_APPLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nplaceholder\\n-----END PRIVATE KEY-----',
    },
    () => {
      const config = getPublicAppAuthConfig();
      assert.equal(config.enabled, true);
      assert.equal(config.configured, true);
      assert.deepEqual(config.providers, ['google', 'apple']);
      assert.equal(config.loginPaths.google, '/api/auth/google/start');
      assert.equal(config.loginPaths.apple, '/api/auth/apple/start');
    },
  );
});

test('public app auth config can use Apple as the only configured provider', () => {
  withAuthEnv(
    {
      METACELLS_AUTH_SECRET: 'test-secret',
      METACELLS_APPLE_BUNDLE_ID: 'com.metacells.app',
    },
    () => {
      const config = getPublicAppAuthConfig();
      assert.equal(config.provider, 'apple');
      assert.equal(config.loginPath, '');
      assert.deepEqual(config.providers, ['apple']);
      assert.deepEqual(config.loginPaths, {});
    },
  );
});

test('Apple fallback email supports native identity tokens without email scope', () => {
  assert.equal(
    buildAppleFallbackEmail('001234.abcDEF@example/provider'),
    'apple-001234-abcdef-example-provider@appleid.metacells.local',
  );
  assert.equal(
    buildAppleFallbackEmail('---'),
    'apple-user@appleid.metacells.local',
  );
});
