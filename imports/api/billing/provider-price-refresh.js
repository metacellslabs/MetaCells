import { defineModel } from '../../../lib/orm.js';

export const ProviderPriceSnapshots = defineModel('provider_price_snapshots');

const PRICE_SOURCES = [
  {
    id: 'openai-api-pricing',
    providerId: 'openai',
    providerType: 'openai',
    url: 'https://platform.openai.com/docs/pricing/',
    patterns: {
      gptRealtimeAudioInputUsdPer1M: /gpt-realtime\s*\|\s*\$?32\.00/im,
      gptRealtimeAudioOutputUsdPer1M: /gpt-realtime\s*\|\s*\$?32\.00[^\n]+?\$?64\.00/im,
    },
  },
  {
    id: 'twilio-voice-us',
    providerId: 'twilio',
    providerType: 'twilio',
    url: 'https://www.twilio.com/en-us/voice/pricing/us',
    patterns: {
      localOutboundUsdPerMin: /\$0\.0140\s*\/\s*min/i,
      sipInterfaceUsdPerMin: /\$0\.0040\s*\/\s*min/i,
    },
  },
  {
    id: 'twilio-voice-fi',
    providerId: 'twilio',
    providerType: 'twilio',
    url: 'https://www.twilio.com/en-us/voice/pricing/fi',
    patterns: {
      commonOutboundUsdPerMin: /\$0\.0440\s*\/\s*min/i,
      highCostOutboundUsdPerMin: /\$0\.4950\s*\/\s*min/i,
      sipInterfaceUsdPerMin: /\$0\.0040\s*\/\s*min/i,
    },
  },
];

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function hashText(text) {
  let hash = 5381;
  const source = String(text || '');
  for (let index = 0; index < source.length; index += 1) {
    hash = ((hash << 5) + hash) ^ source.charCodeAt(index);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

async function fetchText(fetchImpl, url) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Accept: 'text/html, text/plain;q=0.9, */*;q=0.8',
    },
  });
  if (!response || !response.ok) {
    throw new Error(`Price source fetch failed: ${response ? response.status : 'no response'}`);
  }
  return response.text();
}

function evaluatePatterns(patterns, text) {
  const results = {};
  Object.entries(patterns || {}).forEach(([key, pattern]) => {
    results[key] = pattern.test(text);
  });
  return results;
}

export async function refreshProviderPriceCatalog(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Provider price refresh requires fetch');
  }
  const now = new Date();
  const refreshed = [];
  for (let index = 0; index < PRICE_SOURCES.length; index += 1) {
    const source = PRICE_SOURCES[index];
    const text = await fetchText(fetchImpl, source.url);
    const patternResults = evaluatePatterns(source.patterns, text);
    const snapshot = {
      _id: `${source.id}:${now.toISOString().slice(0, 10)}`,
      sourceId: source.id,
      providerId: source.providerId,
      providerType: source.providerType,
      url: source.url,
      fetchedAt: now,
      contentHash: hashText(text),
      patternResults,
      ok: Object.values(patternResults).every(Boolean),
      observedTextLength: text.length,
    };
    await ProviderPriceSnapshots.upsertAsync(
      { _id: snapshot._id },
      {
        $set: snapshot,
      },
    );
    refreshed.push(snapshot);
  }
  return refreshed;
}

export async function getLatestProviderPriceSnapshots(limit = 20) {
  return ProviderPriceSnapshots.find(
    {},
    {
      sort: { fetchedAt: -1, createdAt: -1 },
      limit: Math.max(1, Math.min(100, Number(limit) || 20)),
    },
  ).fetchAsync();
}

export function shouldEnableProviderPriceRefresh() {
  return /^(1|true|yes|on)$/i.test(
    normalizeText(process.env.BILLING_PRICE_REFRESH_ENABLED),
  );
}

export function getProviderPriceRefreshIntervalMs() {
  const configured = Number(process.env.BILLING_PRICE_REFRESH_INTERVAL_MS);
  return Number.isFinite(configured) && configured >= 60_000
    ? Math.round(configured)
    : 24 * 60 * 60 * 1000;
}

