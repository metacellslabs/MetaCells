import test from 'node:test';
import assert from 'node:assert/strict';

function createStorageWindow() {
  const storage = new Map();
  return {
    storage,
    window: {
      location: {
        origin: 'https://app.metacells.test',
      },
      localStorage: {
        getItem(key) {
          return storage.has(key) ? storage.get(key) : null;
        },
        setItem(key, value) {
          storage.set(key, String(value));
        },
        removeItem(key) {
          storage.delete(key);
        },
      },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    },
  };
}

function createJsonResponse(statusCode, payload) {
  return {
    ok: statusCode >= 200 && statusCode < 300,
    status: statusCode,
    async text() {
      return JSON.stringify(payload);
    },
  };
}

function nextTick() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

test.afterEach(async () => {
  delete global.window;
  delete global.fetch;
  delete global.WebSocket;

  const authClient = await import('../lib/auth-client.js');
  authClient.__testing.reset();

  const wsClient = await import('../lib/transport/ws-client.js');
  wsClient.__testing.reset();
});

test('fetchWithAppAuth refreshes before the first protected request when only a refresh token is stored', async () => {
  const { window } = createStorageWindow();
  global.window = window;

  const calls = [];
  global.fetch = async (input, init = {}) => {
    const url = String(input || '');
    const headers = new Headers(init && init.headers ? init.headers : {});
    calls.push({
      url,
      authorization: String(headers.get('Authorization') || ''),
    });
    if (url === '/api/auth/config') {
      return createJsonResponse(200, {
        enabled: true,
        configured: true,
      });
    }
    if (url === '/api/auth/refresh') {
      return createJsonResponse(200, {
        accessToken: 'fresh-access-token',
        refreshToken: 'fresh-refresh-token',
        expiresAt: '2030-01-01T00:00:00.000Z',
      });
    }
    if (url === '/api/rpc') {
      return createJsonResponse(200, { result: { ok: true } });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const authClient = await import('../lib/auth-client.js');
  authClient.__testing.reset();
  authClient.writeStoredAuthSession({
    accessToken: '',
    refreshToken: 'stale-refresh-token',
    user: { id: 'google:test-user' },
  });

  const response = await authClient.fetchWithAppAuth('/api/rpc', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  });

  assert.strictEqual(response.status, 200);
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/api/auth/config', '/api/auth/refresh', '/api/rpc'],
  );
  assert.strictEqual(calls[2].authorization, 'Bearer fresh-access-token');
  assert.deepEqual(authClient.readStoredAuthSession(), {
    accessToken: 'fresh-access-token',
    refreshToken: 'fresh-refresh-token',
    expiresAt: '2030-01-01T00:00:00.000Z',
    user: null,
  });
});

test('fetchWithAppAuth fails locally when auth is enabled and no tokens are available', async () => {
  const { window } = createStorageWindow();
  global.window = window;

  const calls = [];
  global.fetch = async (input) => {
    const url = String(input || '');
    calls.push(url);
    if (url === '/api/auth/config') {
      return createJsonResponse(200, {
        enabled: true,
        configured: true,
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const authClient = await import('../lib/auth-client.js');
  authClient.__testing.reset();
  authClient.clearStoredAuthSession();

  await assert.rejects(
    () => authClient.fetchWithAppAuth('/api/rpc', { method: 'POST' }),
    (error) =>
      error &&
      error.statusCode === 401 &&
      error.error === 'unauthorized' &&
      /Access token is required/.test(String(error.message || '')),
  );

  assert.deepEqual(calls, ['/api/auth/config']);
});

test('websocket client does not open an anonymous socket when app auth is enabled', async () => {
  const { window } = createStorageWindow();
  global.window = window;

  const fetchCalls = [];
  global.fetch = async (input) => {
    const url = String(input || '');
    fetchCalls.push(url);
    if (url === '/api/auth/config') {
      return createJsonResponse(200, {
        enabled: true,
        configured: true,
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const socketUrls = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      socketUrls.push(String(url || ''));
      this.url = String(url || '');
      this.readyState = FakeWebSocket.CONNECTING;
      this.bufferedAmount = 0;
    }

    addEventListener() {}

    close() {
      this.readyState = FakeWebSocket.CLOSED;
    }
  }

  global.WebSocket = FakeWebSocket;

  const authClient = await import('../lib/auth-client.js');
  authClient.__testing.reset();
  authClient.clearStoredAuthSession();

  const wsClient = await import('../lib/transport/ws-client.js');
  wsClient.__testing.reset();

  const unsubscribe = wsClient.subscribeServerEvents(() => {});
  await nextTick();
  await nextTick();
  unsubscribe();

  assert.deepEqual(fetchCalls, ['/api/auth/config']);
  assert.deepEqual(socketUrls, []);
  assert.strictEqual(
    wsClient.getWorkbookSocketDebugSnapshot().state,
    'disconnected',
  );
});

test('websocket client opens normally without a token when app auth is disabled', async () => {
  const { window } = createStorageWindow();
  global.window = window;

  const fetchCalls = [];
  global.fetch = async (input) => {
    const url = String(input || '');
    fetchCalls.push(url);
    if (url === '/api/auth/config') {
      return createJsonResponse(200, {
        enabled: false,
        configured: false,
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const socketUrls = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      socketUrls.push(String(url || ''));
      this.url = String(url || '');
      this.readyState = FakeWebSocket.CONNECTING;
      this.bufferedAmount = 0;
    }

    addEventListener() {}

    close() {
      this.readyState = FakeWebSocket.CLOSED;
    }
  }

  global.WebSocket = FakeWebSocket;

  const authClient = await import('../lib/auth-client.js');
  authClient.__testing.reset();
  authClient.clearStoredAuthSession();

  const wsClient = await import('../lib/transport/ws-client.js');
  wsClient.__testing.reset();

  const unsubscribe = wsClient.subscribeServerEvents(() => {});
  await nextTick();
  await nextTick();
  unsubscribe();

  assert.deepEqual(fetchCalls, ['/api/auth/config']);
  assert.deepEqual(socketUrls, ['wss://app.metacells.test/ws']);
});
