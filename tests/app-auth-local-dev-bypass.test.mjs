import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createAppAuthMiddleware,
  shouldBypassAppAuthForLocalDev,
} from '../imports/api/auth/server.js';

function withEnv(overrides, fn) {
  const previous = {};
  Object.keys(overrides).forEach((key) => {
    previous[key] = process.env[key];
    const next = overrides[key];
    if (next == null) {
      delete process.env[key];
    } else {
      process.env[key] = String(next);
    }
  });
  try {
    return fn();
  } finally {
    Object.keys(overrides).forEach((key) => {
      const next = previous[key];
      if (next == null) {
        delete process.env[key];
      } else {
        process.env[key] = next;
      }
    });
  }
}

test('local dev auth bypass only enables for explicit env + loopback request', () => {
  withEnv(
    {
      METACELLS_DEV_ALLOW_LOCAL_API_WITHOUT_AUTH: '1',
      NODE_ENV: 'development',
    },
    () => {
      assert.equal(
        shouldBypassAppAuthForLocalDev({
          headers: { host: 'localhost:3400' },
          socket: { remoteAddress: '127.0.0.1' },
        }),
        true,
      );
      assert.equal(
        shouldBypassAppAuthForLocalDev({
          headers: { host: 'app.example.com' },
          socket: { remoteAddress: '127.0.0.1' },
        }),
        false,
      );
      assert.equal(
        shouldBypassAppAuthForLocalDev({
          headers: { host: 'localhost:3400' },
          socket: { remoteAddress: '10.0.0.12' },
        }),
        false,
      );
    },
  );
});

test('local dev auth bypass stays off in production even when env flag is set', () => {
  withEnv(
    {
      METACELLS_DEV_ALLOW_LOCAL_API_WITHOUT_AUTH: '1',
      NODE_ENV: 'production',
    },
    () => {
      assert.equal(
        shouldBypassAppAuthForLocalDev({
          headers: { host: 'localhost:3400' },
          socket: { remoteAddress: '127.0.0.1' },
        }),
        false,
      );
    },
  );
});

test('app auth middleware injects a local system auth context when bypass is enabled', async () => {
  await withEnv(
    {
      METACELLS_DEV_ALLOW_LOCAL_API_WITHOUT_AUTH: '1',
      METACELLS_AUTH_REQUIRED: 'true',
      NODE_ENV: 'development',
    },
    async () => {
      const middleware = createAppAuthMiddleware();
      const req = {
        headers: { host: 'localhost:3400' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const res = {
        set() {
          return this;
        },
        status() {
          return this;
        },
        json() {
          throw new Error('middleware should not send unauthorized');
        },
      };
      let nextCalled = 0;

      await middleware(req, res, () => {
        nextCalled += 1;
      });

      assert.equal(nextCalled, 1);
      assert.equal(req.auth.localDevBypass, true);
      assert.equal(req.auth.system, true);
      assert.equal(req.user.id, 'local-dev-auth-bypass');
    },
  );
});
