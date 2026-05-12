import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import {
  findConfiguredChannelByConnectorId,
  getChannelSettingsContextFromSource,
} from '../../configured-channels.js';

const CONNECTOR_ID = 'google-places';
const DEFAULT_PLACES_API_BASE_URL = 'https://places.googleapis.com/v1';
const DEFAULT_GEOCODING_API_BASE_URL =
  'https://maps.googleapis.com/maps/api/geocode/json';
const DEFAULT_API_KEY_ENV = 'METACELLS_GOOGLE_PLACES_API_KEY';
const DEFAULT_RADIUS_METERS = 5000;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;
const MAX_RADIUS_METERS = 50000;
const SUCCESS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 15 * 60 * 1000;
const AI_PARSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const AI_PARSE_FAILURE_CACHE_TTL_MS = 5 * 60 * 1000;
const AI_PARSE_TIMEOUT_MS = 8_000;
const MAX_CACHE_ENTRIES = 200;
const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.websiteUri',
  'places.rating',
  'places.userRatingCount',
  'places.location',
].join(',');

const placesCache = new Map();
const placesAiPlanCache = new Map();

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeNumber(value, fallback, min, max) {
  const text = String(value == null ? '' : value).trim();
  const numeric = text ? Number(text.replace(',', '.')) : NaN;
  const resolved = Number.isFinite(numeric) ? numeric : fallback;
  return Math.max(min, Math.min(max, resolved));
}

function normalizeInteger(value, fallback, min, max) {
  return Math.round(normalizeNumber(value, fallback, min, max));
}

function setLimitedCacheEntry(cache, key, entry) {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
  cache.set(key, entry);
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = normalizeText(value);
    if (text) return text;
  }
  return '';
}

function redactApiKey(value) {
  const text = normalizeText(value);
  if (!text) return '';
  if (text.length <= 8) return '***';
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

function normalizeGooglePlacesSettings(settings) {
  const source = asPlainObject(settings);
  const apiKeyEnv = normalizeText(source.apiKeyEnv || DEFAULT_API_KEY_ENV);
  const envApiKey =
    apiKeyEnv && typeof process !== 'undefined' && process.env
      ? normalizeText(process.env[apiKeyEnv])
      : '';
  const apiKey = firstNonEmpty(source.apiKey, envApiKey);
  return {
    apiKey,
    apiKeyEnv,
    apiKeyFingerprint: redactApiKey(apiKey),
    placesApiBaseUrl: normalizeText(source.placesApiBaseUrl || DEFAULT_PLACES_API_BASE_URL).replace(
      /\/+$/,
      '',
    ),
    geocodingApiBaseUrl: normalizeText(
      source.geocodingApiBaseUrl || DEFAULT_GEOCODING_API_BASE_URL,
    ),
    defaultRadiusMeters: normalizeInteger(
      source.defaultRadiusMeters,
      DEFAULT_RADIUS_METERS,
      100,
      MAX_RADIUS_METERS,
    ),
    defaultLimit: normalizeInteger(source.defaultLimit, DEFAULT_LIMIT, 1, MAX_LIMIT),
    maxLimit: normalizeInteger(source.maxLimit, MAX_LIMIT, 1, MAX_LIMIT),
  };
}

function validateGooglePlacesSettings(settings) {
  const normalized = normalizeGooglePlacesSettings(settings);
  if (!normalized.apiKey) {
    throw new Error('Google Places API key is required');
  }
  if (!normalized.placesApiBaseUrl) {
    throw new Error('Google Places API base URL is required');
  }
  if (!normalized.geocodingApiBaseUrl) {
    throw new Error('Google Geocoding API URL is required');
  }
  return normalized;
}

function stripCountPrefix(text) {
  return normalizeText(
    text.replace(
      /^(?:find|show|list|top|найди|покажи|список)?\s*\d{1,3}\s+/i,
      '',
    ),
  );
}

function extractCount(request, defaultLimit, maxLimit) {
  const text = normalizeText(request);
  const match =
    /\b(?:find|show|list|top)\s+(\d{1,3})\b/i.exec(text) ||
    /\b(?:найди|покажи)\s+(\d{1,3})\b/i.exec(text) ||
    /^\s*(\d{1,3})\s+\S+/.exec(text);
  const raw = match ? parseInt(match[1], 10) : defaultLimit;
  const limit = normalizeInteger(raw, defaultLimit, 1, maxLimit);
  return {
    limit,
    wasClamped: Number.isFinite(raw) && raw > limit,
  };
}

function extractRadius(request, defaultRadiusMeters) {
  const text = normalizeText(request);
  const match =
    /\bwithin\s+([\d.,]+)\s*(km|kilometers?|км|m|meters?|метр(?:ов|а)?)\b/i.exec(text) ||
    /\bin\s+([\d.,]+)\s*(km|kilometers?|км|m|meters?|метр(?:ов|а)?)\s+radius\b/i.exec(text) ||
    /(?:^|\s)в\s+радиусе\s+([\d.,]+)\s*(km|kilometers?|км|m|meters?|метр(?:ов|а)?)(?:\s|$)/i.exec(text);
  if (!match) return { radiusMeters: defaultRadiusMeters, wasClamped: false };
  const amount = Number(String(match[1] || '').replace(',', '.'));
  const unit = normalizeText(match[2]).toLowerCase();
  const meters = /^(?:km|kilometer|kilometers|км)$/.test(unit)
    ? amount * 1000
    : amount;
  const radiusMeters = normalizeInteger(
    meters,
    defaultRadiusMeters,
    100,
    MAX_RADIUS_METERS,
  );
  return {
    radiusMeters,
    wasClamped: Number.isFinite(meters) && meters > radiusMeters,
  };
}

function extractLocation(request) {
  const text = normalizeText(request);
  const patterns = [
    /\bwithin\s+[\d.,]+\s*(?:km|kilometers?|км|m|meters?|метр(?:ов|а)?)\s+of\s+(.+)$/i,
    /\bnear\s+(.+)$/i,
    /\baround\s+(.+)$/i,
    /\bclose\s+to\s+(.+)$/i,
    /\bin\s+(.+)$/i,
    /(?:^|\s)рядом\s+с\s+(.+)$/i,
    /(?:^|\s)около\s+(.+)$/i,
    /(?:^|\s)возле\s+(.+)$/i,
    /(?:^|\s)вокруг\s+(.+)$/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match && normalizeText(match[1])) {
      return {
        locationText: normalizeText(match[1]),
        index: match.index,
        matchedText: match[0],
      };
    }
  }
  return { locationText: '', index: -1, matchedText: '' };
}

function normalizeQueryFragment(value) {
  return stripCountPrefix(
    normalizeText(value)
      .replace(/\bwithin\s+[\d.,]+\s*(?:km|kilometers?|км|m|meters?|метр(?:ов|а)?)\s*$/i, '')
      .replace(/\bin\s+[\d.,]+\s*(?:km|kilometers?|км|m|meters?|метр(?:ов|а)?)\s+radius\s*$/i, '')
      .replace(/(?:^|\s)в\s+радиусе\s+[\d.,]+\s*(?:km|kilometers?|км|m|meters?|метр(?:ов|а)?)\s*$/i, ''),
  );
}

export function normalizePlacesRequest(request, settings = {}) {
  const normalizedSettings = normalizeGooglePlacesSettings(settings);
  const originalRequest = normalizeText(request);
  const count = extractCount(
    originalRequest,
    normalizedSettings.defaultLimit,
    normalizedSettings.maxLimit,
  );
  const radius = extractRadius(originalRequest, normalizedSettings.defaultRadiusMeters);
  const location = extractLocation(originalRequest);
  const querySource =
    location.index >= 0
      ? originalRequest.slice(0, location.index)
      : originalRequest;
  const query = normalizeQueryFragment(querySource);
  const notes = [];
  if (count.wasClamped) notes.push(`Result count was limited to ${count.limit}.`);
  if (radius.wasClamped) notes.push(`Radius was limited to ${radius.radiusMeters} m.`);
  return {
    originalRequest,
    query,
    locationText: location.locationText,
    radiusMeters: radius.radiusMeters,
    limit: count.limit,
    languageCode: 'auto',
    regionCode: 'auto',
    notes,
  };
}

function parseJsonObjectFromText(text) {
  const source = normalizeText(text);
  if (!source) return null;
  const fencedMatch = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fencedMatch && fencedMatch[1]) candidates.push(normalizeText(fencedMatch[1]));
  candidates.push(source);
  const firstBrace = source.indexOf('{');
  const lastBrace = source.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(source.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch (_error) {}
  }
  return null;
}

function normalizeAIPlacesPlan(payload, originalRequest, settings, fallbackPlan) {
  const source = asPlainObject(payload);
  const query = normalizeText(source.query);
  const locationText = normalizeText(
    source.locationText || source.location || source.address || source.place,
  );
  if (!query || !locationText) return null;
  const maxLimit = normalizeInteger(settings.maxLimit, MAX_LIMIT, 1, MAX_LIMIT);
  const limit = normalizeInteger(source.limit, fallbackPlan.limit, 1, maxLimit);
  const radiusMeters = normalizeInteger(
    source.radiusMeters,
    fallbackPlan.radiusMeters,
    100,
    MAX_RADIUS_METERS,
  );
  const notes = [];
  if (Number(source.limit) > limit) notes.push(`Result count was limited to ${limit}.`);
  if (Number(source.radiusMeters) > radiusMeters) {
    notes.push(`Radius was limited to ${radiusMeters} m.`);
  }
  return {
    originalRequest,
    query,
    locationText,
    radiusMeters,
    limit,
    languageCode: normalizeText(source.languageCode) || fallbackPlan.languageCode || 'auto',
    regionCode: normalizeText(source.regionCode) || fallbackPlan.regionCode || 'auto',
    notes,
  };
}

function buildAIPlanCacheKey(request, settings) {
  return JSON.stringify({
    request: normalizeText(request),
    defaultRadiusMeters: settings.defaultRadiusMeters,
    defaultLimit: settings.defaultLimit,
    maxLimit: settings.maxLimit,
    providerVersion: 'places-ai-plan-v1',
  });
}

function getCachedAIPlan(key) {
  const entry = placesAiPlanCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    placesAiPlanCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function setCachedAIPlan(key, value, ttlMs) {
  setLimitedCacheEntry(placesAiPlanCache, key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

async function inferPlacesRequestPlanWithSystemAI(request, settingsContext) {
  const text = normalizeText(request);
  if (!text) return null;
  const { fetchTextProviderCompletion } = await import('../../../ai/index.js');
  const messages = [
    {
      role: 'system',
      content: [
        'Extract a structured Google Places business search plan from the user request.',
        'Return strict JSON only with keys: query, locationText, radiusMeters, limit, languageCode, regionCode.',
        'query is the business/category/search target without count or location words.',
        'locationText is the place, area, city, address, landmark, or neighborhood to geocode.',
        'Correct obvious location transliterations and misspellings when the intended place is clear, e.g. Jaatkaasari/Jatkasaari near Helsinki -> Jätkäsaari Helsinki.',
        'Use radiusMeters 5000 and limit 10 unless the user asks otherwise.',
        'Clamp limit to 1..20 and radiusMeters to 100..50000.',
        'If no location is clear, use an empty string for locationText.',
      ].join(' '),
    },
    {
      role: 'user',
      content: text,
    },
  ];
  const completion = await fetchTextProviderCompletion(
    messages,
    settingsContext,
    AI_PARSE_TIMEOUT_MS,
  );
  return parseJsonObjectFromText(completion && completion.text);
}

export async function normalizePlacesRequestWithSystemAI(
  request,
  settings = {},
  options = {},
) {
  const normalizedSettings = normalizeGooglePlacesSettings(settings);
  const fallbackPlan =
    options && options.fallbackPlan
      ? options.fallbackPlan
      : normalizePlacesRequest(request, normalizedSettings);
  const cacheKey = buildAIPlanCacheKey(request, normalizedSettings);
  const cached = getCachedAIPlan(cacheKey);
  if (cached !== undefined) return cached || fallbackPlan;
  const aiNormalize =
    options && typeof options.aiNormalize === 'function'
      ? options.aiNormalize
      : inferPlacesRequestPlanWithSystemAI;
  try {
    const payload = await aiNormalize(request, options && options.settingsContext);
    const plan = normalizeAIPlacesPlan(
      payload,
      fallbackPlan.originalRequest,
      normalizedSettings,
      fallbackPlan,
    );
    if (!plan) {
      setCachedAIPlan(cacheKey, null, AI_PARSE_FAILURE_CACHE_TTL_MS);
      return fallbackPlan;
    }
    setCachedAIPlan(cacheKey, plan, AI_PARSE_CACHE_TTL_MS);
    return plan;
  } catch (error) {
    setCachedAIPlan(cacheKey, null, AI_PARSE_FAILURE_CACHE_TTL_MS);
    logChannelServerMessage('channels.google-places', 'ai_normalize.fallback', {
      message: normalizeText(error && error.message) || 'AI normalization failed',
    });
    return fallbackPlan;
  }
}

function buildCacheKey(settings, plan) {
  return JSON.stringify({
    credential: settings.apiKeyFingerprint,
    placesApiBaseUrl: settings.placesApiBaseUrl,
    geocodingApiBaseUrl: settings.geocodingApiBaseUrl,
    query: plan.query,
    locationText: plan.locationText,
    radiusMeters: plan.radiusMeters,
    limit: plan.limit,
    languageCode: plan.languageCode,
    regionCode: plan.regionCode,
    providerVersion: 'places-new-v1',
    fields: FIELD_MASK,
  });
}

function getCachedPlaces(key) {
  const entry = placesCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    placesCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedPlaces(key, value, ttlMs) {
  setLimitedCacheEntry(placesCache, key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    const error = asPlainObject(payload && payload.error);
    throw new Error(
      normalizeText(error.message || payload?.error_message || text) ||
        `Google Places request failed with HTTP ${response.status}`,
    );
  }
  return payload || {};
}

async function geocodeLocation(settings, locationText) {
  const url = new URL(settings.geocodingApiBaseUrl);
  url.searchParams.set('address', locationText);
  url.searchParams.set('key', settings.apiKey);
  const payload = await fetchJson(url.toString());
  const status = normalizeText(payload.status);
  if (status && status !== 'OK') {
    const message = normalizeText(payload.error_message) || `Geocoding failed: ${status}`;
    throw new Error(message);
  }
  const result = Array.isArray(payload.results) ? payload.results[0] : null;
  const location = result && result.geometry && result.geometry.location;
  const latitude = Number(location && location.lat);
  const longitude = Number(location && location.lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error(
      'Add a place or address, for example: "dentists near Kamppi Helsinki"',
    );
  }
  return { latitude, longitude };
}

async function textSearchPlaces(settings, plan, coordinates) {
  const body = {
    textQuery: `${plan.query} near ${plan.locationText}`,
    pageSize: plan.limit,
    locationBias: {
      circle: {
        center: coordinates,
        radius: plan.radiusMeters,
      },
    },
  };
  const payload = await fetchJson(`${settings.placesApiBaseUrl}/places:searchText`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': settings.apiKey,
      'X-Goog-FieldMask': FIELD_MASK,
    },
    body: JSON.stringify(body),
  });
  return Array.isArray(payload.places) ? payload.places : [];
}

function normalizeGooglePlace(place, providerIndex) {
  const source = asPlainObject(place);
  const displayName = asPlainObject(source.displayName);
  return {
    placeId: normalizeText(source.id || source.name),
    phone: firstNonEmpty(source.internationalPhoneNumber, source.nationalPhoneNumber),
    address: normalizeText(source.formattedAddress),
    name: normalizeText(displayName.text || source.name),
    website: normalizeText(source.websiteUri),
    rating: Number.isFinite(Number(source.rating)) ? Number(source.rating) : '',
    userRatingCount: Number.isFinite(Number(source.userRatingCount))
      ? Number(source.userRatingCount)
      : 0,
    providerIndex,
  };
}

function normalizeAndSortPlaces(places, limit) {
  const seen = new Set();
  return places
    .map((place, index) => normalizeGooglePlace(place, index))
    .filter((place) => {
      const key = place.placeId || `${place.name}\n${place.address}`;
      if (!normalizeText(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => {
      if (b.userRatingCount !== a.userRatingCount) {
        return b.userRatingCount - a.userRatingCount;
      }
      const ratingDiff = (Number(b.rating) || 0) - (Number(a.rating) || 0);
      if (ratingDiff !== 0) return ratingDiff;
      return a.providerIndex - b.providerIndex;
    })
    .slice(0, limit);
}

async function resolvePlacesChannelContext(preferredLabel = '', contextOrOptions = null) {
  const channel = await findConfiguredChannelByConnectorId(CONNECTOR_ID, {
    preferredLabel,
    contextOrOptions,
    includeDisabled: false,
  });
  if (channel) {
    return {
      channel,
      settings: asPlainObject(channel.settings),
    };
  }
  const envSettings = normalizeGooglePlacesSettings({});
  if (envSettings.apiKey) {
    return {
      channel: { id: 'env-google-places', label: preferredLabel || 'places' },
      settings: { apiKeyEnv: DEFAULT_API_KEY_ENV },
    };
  }
  throw new Error('Google Places communication channel is not configured');
}

export async function searchGooglePlacesChannel({
  channel,
  settings,
  request,
  settingsContext = null,
  aiNormalize = null,
}) {
  const validated = validateGooglePlacesSettings(settings);
  const fallbackPlan = normalizePlacesRequest(request, validated);
  const plan = await normalizePlacesRequestWithSystemAI(request, validated, {
    fallbackPlan,
    settingsContext,
    aiNormalize,
  });
  if (!plan.locationText) {
    throw new Error(
      'Add a place or address, for example: "dentists near Kamppi Helsinki"',
    );
  }
  if (!plan.query) {
    throw new Error('Google Places search query is required');
  }

  const cacheKey = buildCacheKey(validated, plan);
  const cached = getCachedPlaces(cacheKey);
  if (cached) return { ...cached, cached: true };

  const coordinates = await geocodeLocation(validated, plan.locationText);
  const providerPlaces = await textSearchPlaces(validated, plan, coordinates);
  const items = normalizeAndSortPlaces(providerPlaces, plan.limit);
  const result = {
    ok: true,
    query: plan.query,
    locationText: plan.locationText,
    radiusMeters: plan.radiusMeters,
    limit: plan.limit,
    source: 'remote',
    total: items.length,
    items,
    notes: plan.notes,
    channelId: normalizeText(channel && channel.id),
  };
  setCachedPlaces(
    cacheKey,
    result,
    items.length ? SUCCESS_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS,
  );
  logChannelServerMessage('channels.google-places', 'search', {
    channelId: result.channelId,
    query: plan.query,
    locationText: plan.locationText,
    radiusMeters: plan.radiusMeters,
    limit: plan.limit,
    total: items.length,
  });
  return result;
}

async function resolveGooglePlacesFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind || 'places').toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || 'places');
  if (kind !== 'places' && kind !== 'search') {
    return {
      pending: false,
      state: 'error',
      error: `Unsupported Google Places formula invocation: ${kind}`,
      computedValue: '#ERROR',
      displayValue: '#ERROR',
    };
  }

  try {
    const settingsContext = await getChannelSettingsContextFromSource(input);
    const { channel, settings } = await resolvePlacesChannelContext(
      channelLabel,
      settingsContext,
    );
    const search = await searchGooglePlacesChannel({
      channel,
      settings,
      settingsContext,
      request: normalizeText(input.request || input.query),
    });
    const header = [['phone', 'address', 'name', 'website', 'rating']];
    const rows = search.items.map((item) => [
      normalizeText(item.phone),
      normalizeText(item.address),
      normalizeText(item.name),
      normalizeText(item.website),
      item.rating === '' ? '' : String(item.rating),
    ]);
    const noteSuffix = search.notes && search.notes.length ? ` ${search.notes.join(' ')}` : '';
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: rows.length ? normalizeText(rows[0][0]) : '',
      displayValue: rows.length
        ? `Found ${rows.length} Google Places result${rows.length === 1 ? '' : 's'}${noteSuffix}`
        : `No Google Places results found${noteSuffix}`,
      spillMatrix: header.concat(rows),
    };
  } catch (error) {
    return {
      pending: false,
      state: 'error',
      error: normalizeText(error && error.message) || 'Google Places formula invocation failed',
      computedValue: '#ERROR',
      displayValue: '#ERROR',
    };
  }
}

const GOOGLE_PLACES_HANDLER = defineChannelHandler({
  id: CONNECTOR_ID,
  name: 'Google Places',
  summary: 'Google Maps Platform Places search for nearby organization contact lists.',
  docs: [
    'https://developers.google.com/maps/documentation/places/web-service/text-search',
    'https://developers.google.com/maps/documentation/geocoding',
  ],
  popularMethods: ['places.searchText', 'geocode'],
  capabilities: {
    test: true,
    send: false,
    receive: false,
    search: true,
    actions: ['search'],
    entities: ['place', 'business', 'organization'],
  },
  testConnection: async ({ settings }) => {
    validateGooglePlacesSettings(settings);
    return { ok: true, message: 'Google Places settings are configured' };
  },
  search: async ({ channel, settings, query, options }) =>
    searchGooglePlacesChannel({
      channel,
      settings,
      request: normalizeText(query || (options && options.request)),
    }),
  resolveFormulaInvocation: async (input) => resolveGooglePlacesFormulaInvocation(input),
});

export default GOOGLE_PLACES_HANDLER;
