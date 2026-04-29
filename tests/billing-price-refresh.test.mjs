import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  getLatestProviderPriceSnapshots,
  refreshProviderPriceCatalog,
} from '../imports/api/billing/provider-price-refresh.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('provider price refresh stores daily official-source observations', async () => {
  await connectTestDb();

  const fetchImpl = async (url) => {
    const text = String(url).includes('openai')
      ? 'gpt-realtime | $32.00 | $0.40 | $64.00'
      : String(url).endsWith('/fi')
        ? '$0.0440 / min $0.4950 / min $0.0040 / min'
        : '$0.0140 / min $0.0040 / min';
    return {
      ok: true,
      status: 200,
      async text() {
        return text;
      },
    };
  };

  const snapshots = await refreshProviderPriceCatalog({ fetchImpl });
  assert.equal(snapshots.length, 3);
  assert.equal(snapshots.every((item) => item.ok), true);

  const latest = await getLatestProviderPriceSnapshots(10);
  assert.ok(latest.some((item) => item.sourceId === 'openai-api-pricing'));
  assert.ok(latest.some((item) => item.sourceId === 'twilio-voice-us'));
  assert.ok(latest.some((item) => item.sourceId === 'twilio-voice-fi'));
});

