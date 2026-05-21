import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppAuthOneTimeTokens,
  AppUsers,
  exchangeOneTimeAccessToken,
  issueOneTimeAccessTokenForUser,
  normalizeAppUsername,
  sanitizeAppUser,
  setAppUsernameForUser,
  upsertGoogleUser,
  validateAppUsername,
} from '../imports/api/auth/index.js';
import { registerAppAuthRoutes } from '../imports/api/auth/server.js';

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

test('app username is normalized, selected once, and unique', async () => {
  await connectTestDb();
  const googleSub = `username-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const otherGoogleSub = `username-other-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const userId = `google:${googleSub}`;
  const otherUserId = `google:${otherGoogleSub}`;

  try {
    await upsertGoogleUser({
      sub: googleSub,
      email: `${googleSub}@example.test`,
      email_verified: true,
      name: 'Username User',
    });
    await upsertGoogleUser({
      sub: otherGoogleSub,
      email: `${otherGoogleSub}@example.test`,
      email_verified: true,
      name: 'Other Username User',
    });

    assert.equal(normalizeAppUsername(' Alice Smith! '), 'alice-smith');
    assert.equal(validateAppUsername('Alice_Smith'), 'alice_smith');
    assert.throws(() => validateAppUsername('hub'), /reserved/);

    const selected = await setAppUsernameForUser(userId, ' Alice Smith! ');
    assert.equal(selected.username, 'alice-smith');
    assert.equal(selected.needsUsername, false);

    await assert.rejects(
      () => setAppUsernameForUser(userId, 'alice-2'),
      /already been selected/,
    );
    await assert.rejects(
      () => setAppUsernameForUser(otherUserId, 'alice-smith'),
      /already taken/,
    );
  } finally {
    await AppUsers.removeAsync(userId);
    await AppUsers.removeAsync(otherUserId);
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

test('debug auth endpoint issues one-time token only for configured secret and allowed email', async () => {
  await connectTestDb();
  const previousAuthRequired = process.env.METACELLS_AUTH_REQUIRED;
  const previousSecret = process.env.METACELLS_AUTH_SECRET;
  const previousDebugToken = process.env.METACELLS_DEBUG_AUTH_TOKEN;
  const previousDebugEmails = process.env.METACELLS_DEBUG_AUTH_EMAILS;
  process.env.METACELLS_AUTH_REQUIRED = '1';
  process.env.METACELLS_AUTH_SECRET = 'test-auth-secret';
  process.env.METACELLS_DEBUG_AUTH_TOKEN = 'debug-secret';
  process.env.METACELLS_DEBUG_AUTH_EMAILS = 'debug-auth@example.test';
  const googleSub = `debug-auth-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const userId = `google:${googleSub}`;

  try {
    await upsertGoogleUser({
      sub: googleSub,
      email: 'debug-auth@example.test',
      email_verified: true,
      name: 'Debug Auth User',
    });

    const handlers = new Map();
    const app = {
      get() {},
      post(pathname, handler) {
        handlers.set(`POST ${pathname}`, handler);
      },
    };
    registerAppAuthRoutes(app);
    const handler = handlers.get('POST /api/auth/debug/one-time-token');
    assert.equal(typeof handler, 'function');

    async function callDebugAuth(body, authorization = 'Bearer debug-secret') {
      const result = {
        statusCode: 200,
        headers: {},
        body: null,
      };
      const req = {
        body,
        headers: authorization ? { authorization } : {},
      };
      const res = {
        set(name, value) {
          result.headers[name] = value;
          return this;
        },
        status(statusCode) {
          result.statusCode = statusCode;
          return this;
        },
        json(payload) {
          result.body = payload;
          return this;
        },
      };
      await handler(req, res);
      return result;
    }

    const forbidden = await callDebugAuth({ email: 'attacker@example.test' });
    assert.equal(forbidden.statusCode, 403);

    const unauthorized = await callDebugAuth({ email: 'debug-auth@example.test' }, 'Bearer wrong');
    assert.equal(unauthorized.statusCode, 401);

    const issued = await callDebugAuth({ email: 'debug-auth@example.test' });
    assert.equal(issued.statusCode, 200);
    assert.match(issued.body.token, /^[^.]+\.[^.]+\.[^.]+$/);

    const session = await exchangeOneTimeAccessToken(issued.body.token);
    assert.equal(session.refreshToken, '');
    assert.equal(session.user.email, 'debug-auth@example.test');
  } finally {
    await AppUsers.removeAsync(userId);
    await AppAuthOneTimeTokens.removeAsync({ userId });
    if (previousAuthRequired == null) delete process.env.METACELLS_AUTH_REQUIRED;
    else process.env.METACELLS_AUTH_REQUIRED = previousAuthRequired;
    if (previousSecret == null) delete process.env.METACELLS_AUTH_SECRET;
    else process.env.METACELLS_AUTH_SECRET = previousSecret;
    if (previousDebugToken == null) delete process.env.METACELLS_DEBUG_AUTH_TOKEN;
    else process.env.METACELLS_DEBUG_AUTH_TOKEN = previousDebugToken;
    if (previousDebugEmails == null) delete process.env.METACELLS_DEBUG_AUTH_EMAILS;
    else process.env.METACELLS_DEBUG_AUTH_EMAILS = previousDebugEmails;
  }
});
