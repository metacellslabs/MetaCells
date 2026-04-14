import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveShortlinkFormulaInvocation } from '../imports/api/shortlinks/formula-runtime.js';

test('resolveShortlinkFormulaInvocation shortens and loads stats through external API', async () => {
  const seen = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    seen.push({
      url: String(url || ''),
      method: String(options.method || 'GET').toUpperCase(),
      authorization: String(
        options.headers && options.headers.authorization
          ? options.headers.authorization
          : '',
      ),
      body: options.body ? JSON.parse(String(options.body)) : null,
    });

    if (String(url) === 'http://shortener.test/api/links') {
      return new Response(
        JSON.stringify({
          code: 'AbCdEfG',
          shortUrl: 'https://link.metacells.dev/AbCdEfG',
          totalClicks: 0,
        }),
        {
          status: 201,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }

    if (String(url) === 'http://shortener.test/api/links/AbCdEfG/stats') {
      return new Response(
        JSON.stringify({
          code: 'AbCdEfG',
          totalClicks: 17,
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      );
    }

    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: {
        'content-type': 'application/json',
      },
    });
  };

  try {
    const shortened = await resolveShortlinkFormulaInvocation({
      kind: 'shorten',
      url: 'https://example.com/alpha',
      sheetDocumentId: 'doc-1',
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
      apiBaseUrl: 'http://shortener.test',
      apiToken: 'token-1',
    });
    assert.equal(shortened.computedValue, 'https://link.metacells.dev/AbCdEfG');

    const stats = await resolveShortlinkFormulaInvocation({
      kind: 'stats',
      shortlink: 'https://link.metacells.dev/AbCdEfG',
      apiBaseUrl: 'http://shortener.test',
      apiToken: 'token-1',
    });
    assert.equal(stats.computedValue, 17);
  } finally {
    global.fetch = originalFetch;
  }

  assert.deepEqual(seen, [
    {
      url: 'http://shortener.test/api/links',
      method: 'POST',
      authorization: 'Bearer token-1',
      body: {
        url: 'https://example.com/alpha',
        key: 'doc-1:sheet-1:A1',
      },
    },
    {
      url: 'http://shortener.test/api/links/AbCdEfG/stats',
      method: 'GET',
      authorization: 'Bearer token-1',
      body: null,
    },
  ]);
});
