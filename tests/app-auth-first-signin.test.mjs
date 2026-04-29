import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppAuthOneTimeTokens,
  AppUsers,
  exchangeOneTimeAccessToken,
  issueOneTimeAccessTokenForUser,
  sanitizeAppUser,
  upsertGoogleUser,
} from '../imports/api/auth/index.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('google user upsert marks only the first sign-in as firstSignIn', async () => {
  await connectTestDb();
  const googleSub = `first-signin-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const userId = `google:${googleSub}`;

  try {
    const first = await upsertGoogleUser({
      sub: googleSub,
      email: `${googleSub}@example.test`,
      email_verified: true,
      name: 'First Signin User',
    });
    assert.equal(first.loginCount, 1);
    assert.equal(sanitizeAppUser(first).firstSignIn, true);

    const second = await upsertGoogleUser({
      sub: googleSub,
      email: `${googleSub}@example.test`,
      email_verified: true,
      name: 'First Signin User',
    });
    assert.equal(second.loginCount, 2);
    assert.equal(sanitizeAppUser(second).firstSignIn, false);
    assert.ok(second.firstLoginAt);
    assert.ok(second.lastLoginAt);
  } finally {
    await AppUsers.removeAsync(userId);
  }
});

test('one-time access token exchanges only once into an access-only session', async () => {
  await connectTestDb();
  const previousSecret = process.env.METACELLS_AUTH_SECRET;
  process.env.METACELLS_AUTH_SECRET = 'test-auth-secret';
  const googleSub = `one-time-token-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const userId = `google:${googleSub}`;

  try {
    await upsertGoogleUser({
      sub: googleSub,
      email: `${googleSub}@example.test`,
      email_verified: true,
      name: 'One Time Token User',
    });
    const issued = await issueOneTimeAccessTokenForUser(userId, {
      purpose: 'mobile_billing_top_up',
    });
    assert.match(issued.token, /^[^.]+\.[^.]+\.[^.]+$/);

    const session = await exchangeOneTimeAccessToken(issued.token);
    assert.ok(session.accessToken);
    assert.equal(session.refreshToken, '');
    assert.equal(session.user.id, userId);

    await assert.rejects(
      () => exchangeOneTimeAccessToken(issued.token),
      /already been used/,
    );
  } finally {
    await AppUsers.removeAsync(userId);
    await AppAuthOneTimeTokens.removeAsync({ userId });
    if (previousSecret == null) delete process.env.METACELLS_AUTH_SECRET;
    else process.env.METACELLS_AUTH_SECRET = previousSecret;
  }
});
