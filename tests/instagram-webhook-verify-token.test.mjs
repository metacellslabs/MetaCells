import test from 'node:test';
import assert from 'node:assert/strict';

function snapshotEnv(keys) {
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  Object.keys(snapshot).forEach((key) => {
    if (snapshot[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  });
}

function createResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}

test('Instagram webhook verification uses system-level verify token env', async () => {
  const originalEnv = snapshotEnv([
    'METACELLS_INSTAGRAM_WEBHOOK_VERIFY_TOKEN',
    'METACELLS_META_WEBHOOK_VERIFY_TOKEN',
    'INSTAGRAM_WEBHOOK_VERIFY_TOKEN',
  ]);
  process.env.METACELLS_INSTAGRAM_WEBHOOK_VERIFY_TOKEN = 'system-verify-token';
  delete process.env.METACELLS_META_WEBHOOK_VERIFY_TOKEN;
  delete process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;

  try {
    const { getRegisteredChannelHandlerById } = await import(
      '../imports/api/channels/server/handlers/index.js'
    );
    const instagramHandler = getRegisteredChannelHandlerById('instagram');
    const middleware = instagramHandler.createMiddleware();
    const req = {
      method: 'GET',
      url: '/channels/instagram/webhook',
      query: {
        'hub.mode': 'subscribe',
        'hub.challenge': 'expected-challenge',
        'hub.verify_token': 'system-verify-token',
      },
      headers: {},
    };
    const res = createResponse();
    let nextCalled = false;

    await middleware(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, 'expected-challenge');
  } finally {
    restoreEnv(originalEnv);
  }
});

test('Instagram webhook verification rejects wrong system-level verify token', async () => {
  const originalEnv = snapshotEnv([
    'METACELLS_INSTAGRAM_WEBHOOK_VERIFY_TOKEN',
    'METACELLS_META_WEBHOOK_VERIFY_TOKEN',
    'INSTAGRAM_WEBHOOK_VERIFY_TOKEN',
  ]);
  process.env.METACELLS_INSTAGRAM_WEBHOOK_VERIFY_TOKEN = 'system-verify-token';
  delete process.env.METACELLS_META_WEBHOOK_VERIFY_TOKEN;
  delete process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;

  try {
    const { getRegisteredChannelHandlerById } = await import(
      '../imports/api/channels/server/handlers/index.js'
    );
    const instagramHandler = getRegisteredChannelHandlerById('instagram');
    const middleware = instagramHandler.createMiddleware();
    const req = {
      method: 'GET',
      url: '/channels/instagram/webhook',
      query: {
        'hub.mode': 'subscribe',
        'hub.challenge': 'expected-challenge',
        'hub.verify_token': 'other-token',
      },
      headers: {},
    };
    const res = createResponse();
    let nextCalled = false;

    await middleware(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body, 'Invalid Instagram webhook verify token');
  } finally {
    restoreEnv(originalEnv);
  }
});
