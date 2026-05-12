import test from 'node:test';
import assert from 'node:assert/strict';

import { getRegisteredChannelConnectors } from '../imports/api/channels/connectors/index.js';
import { getRegisteredChannelFormulaDefinitions } from '../imports/api/channels/extensions/formulas.js';
import {
  normalizePlacesRequest,
  normalizePlacesRequestWithSystemAI,
  searchGooglePlacesChannel,
} from '../imports/api/channels/server/handlers/google-places.js';

test('PLACES formula and google-places connector are registered', () => {
  const connector = getRegisteredChannelConnectors().find(
    (item) => String(item && item.id) === 'google-places',
  );
  assert.ok(connector, 'expected google-places connector to be registered');
  assert.equal(connector.name, 'Google Places');

  const formula = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'PLACES',
  );
  assert.ok(formula, 'expected PLACES formula to be registered');
  assert.equal(formula.signature, 'PLACES(request, [channelLabel])');
  assert.equal(formula.effectPolicy.oncePerInput, true);
});

test('normalizePlacesRequest parses English text-first searches', () => {
  const parsed = normalizePlacesRequest('find 10 dentists within 5 km of Kamppi Helsinki');
  assert.equal(parsed.query, 'dentists');
  assert.equal(parsed.locationText, 'Kamppi Helsinki');
  assert.equal(parsed.radiusMeters, 5000);
  assert.equal(parsed.limit, 10);
});

test('normalizePlacesRequest parses Russian nearby searches with defaults', () => {
  const parsed = normalizePlacesRequest('аптеки рядом с метро Арбатская');
  assert.equal(parsed.query, 'аптеки');
  assert.equal(parsed.locationText, 'метро Арбатская');
  assert.equal(parsed.radiusMeters, 5000);
  assert.equal(parsed.limit, 10);
});

test('normalizePlacesRequest treats plain "in location" as a location hint', () => {
  const parsed = normalizePlacesRequest('10 bike repair shops in Jaatkaasari');
  assert.equal(parsed.query, 'bike repair shops');
  assert.equal(parsed.locationText, 'Jaatkaasari');
  assert.equal(parsed.radiusMeters, 5000);
  assert.equal(parsed.limit, 10);
});

test('normalizePlacesRequestWithSystemAI uses system AI extraction when available', async () => {
  const parsed = await normalizePlacesRequestWithSystemAI(
    '10 bike repair shops in Jaatkaasari',
    {},
    {
      aiNormalize: async () => ({
        query: 'bike repair shops',
        locationText: 'Jätkäsaari Helsinki',
        radiusMeters: 5000,
        limit: 10,
        languageCode: 'en',
        regionCode: 'FI',
      }),
    },
  );
  assert.equal(parsed.query, 'bike repair shops');
  assert.equal(parsed.locationText, 'Jätkäsaari Helsinki');
  assert.equal(parsed.radiusMeters, 5000);
  assert.equal(parsed.limit, 10);
});

test('normalizePlacesRequestWithSystemAI falls back to deterministic parsing', async () => {
  const parsed = await normalizePlacesRequestWithSystemAI(
    '10 bike repair shops in Jatkasaari',
    {},
    {
      aiNormalize: async () => {
        throw new Error('provider unavailable');
      },
    },
  );
  assert.equal(parsed.query, 'bike repair shops');
  assert.equal(parsed.locationText, 'Jatkasaari');
  assert.equal(parsed.radiusMeters, 5000);
  assert.equal(parsed.limit, 10);
});

test('searchGooglePlacesChannel geocodes, calls text search, sorts, and projects contacts', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    calls.push({ href, options });
    if (href.startsWith('https://maps.test/geocode?')) {
      const parsed = new URL(href);
      assert.equal(parsed.searchParams.get('address'), 'Kamppi Helsinki');
      assert.equal(parsed.searchParams.get('key'), 'places-test-key');
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            status: 'OK',
            results: [{ geometry: { location: { lat: 60.1699, lng: 24.9384 } } }],
          });
        },
      };
    }
    if (href === 'https://places.test/v1/places:searchText') {
      assert.equal(String(options.method), 'POST');
      assert.equal(options.headers['X-Goog-Api-Key'], 'places-test-key');
      assert.match(options.headers['X-Goog-FieldMask'], /places\.websiteUri/);
      const body = JSON.parse(String(options.body || '{}'));
      assert.equal(body.textQuery, 'dentists near Kamppi Helsinki');
      assert.equal(body.pageSize, 3);
      assert.equal(body.locationBias.circle.radius, 5000);
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            places: [
              {
                id: 'place-low',
                displayName: { text: 'Small Dental' },
                formattedAddress: 'Small Street 1, Helsinki',
                nationalPhoneNumber: '010 100 100',
                websiteUri: 'https://small.example',
                rating: 5,
                userRatingCount: 2,
              },
              {
                id: 'place-high',
                displayName: { text: 'Reviewed Dental' },
                formattedAddress: 'Main Street 1, Helsinki',
                internationalPhoneNumber: '+358 10 200 200',
                websiteUri: 'https://reviewed.example',
                rating: 4.7,
                userRatingCount: 200,
              },
            ],
          });
        },
      };
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };

  try {
    const result = await searchGooglePlacesChannel({
      channel: { id: 'places-test' },
      settings: {
        apiKey: 'places-test-key',
        placesApiBaseUrl: 'https://places.test/v1',
        geocodingApiBaseUrl: 'https://maps.test/geocode',
        defaultLimit: 3,
      },
      request: 'dentists near Kamppi Helsinki',
      aiNormalize: async () => null,
    });
    assert.equal(result.total, 2);
    assert.equal(result.items[0].name, 'Reviewed Dental');
    assert.equal(result.items[0].phone, '+358 10 200 200');
    assert.equal(result.items[1].name, 'Small Dental');
    assert.equal(calls.length, 2);
  } finally {
    global.fetch = originalFetch;
  }
});
