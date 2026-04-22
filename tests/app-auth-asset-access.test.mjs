import test from 'node:test';
import assert from 'node:assert/strict';

const ORIGINAL_AUTH_REQUIRED = process.env.METACELLS_AUTH_REQUIRED;
const ORIGINAL_AUTH_SECRET = process.env.METACELLS_AUTH_SECRET;

function restoreAuthEnv() {
  if (typeof ORIGINAL_AUTH_REQUIRED === 'undefined') {
    delete process.env.METACELLS_AUTH_REQUIRED;
  } else {
    process.env.METACELLS_AUTH_REQUIRED = ORIGINAL_AUTH_REQUIRED;
  }
  if (typeof ORIGINAL_AUTH_SECRET === 'undefined') {
    delete process.env.METACELLS_AUTH_SECRET;
  } else {
    process.env.METACELLS_AUTH_SECRET = ORIGINAL_AUTH_SECRET;
  }
}

test.afterEach(() => {
  restoreAuthEnv();
});

test('readAccessTokenFromRequest reads query tokens only when explicitly allowed', async () => {
  const { readAccessTokenFromRequest } = await import('../imports/api/auth/server.js');

  assert.strictEqual(
    readAccessTokenFromRequest(
      { url: '/artifacts/art-1?access_token=query-token' },
      { allowQueryToken: true },
    ),
    'query-token',
  );
  assert.strictEqual(
    readAccessTokenFromRequest(
      { url: '/artifacts/art-1?access_token=query-token' },
      { allowQueryToken: false },
    ),
    '',
  );
});

test('authenticateAppRequest rejects missing tokens when app auth is enabled', async () => {
  process.env.METACELLS_AUTH_REQUIRED = '1';
  process.env.METACELLS_AUTH_SECRET = 'test-auth-secret';

  const { authenticateAppRequest } = await import('../imports/api/auth/server.js');

  await assert.rejects(
    () => authenticateAppRequest({ url: '/artifacts/art-1' }, { allowQueryToken: true }),
    /Access token is required/,
  );
});

test('authenticateAppRequest reuses a request that is already authenticated', async () => {
  process.env.METACELLS_AUTH_REQUIRED = '1';
  process.env.METACELLS_AUTH_SECRET = 'test-auth-secret';

  const { authenticateAppRequest } = await import('../imports/api/auth/server.js');
  const req = {
    auth: {
      user: { id: 'google:123' },
    },
    user: { id: 'google:123' },
  };

  const authenticated = await authenticateAppRequest(req, { allowQueryToken: true });
  assert.strictEqual(authenticated, req.auth);
});
