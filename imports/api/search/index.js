import crypto from 'node:crypto';
import { normalizeVectorSearchText, getCachedTextEmbedding, setCachedTextEmbedding } from '../../engine/vector-search.js';
import { enqueueDurableJobAndWait, registerJobHandler } from '../jobs/index.js';
import { debugLog } from '../../lib/debug-log.js';
import { getDefaultSearchServiceBaseUrl } from '../../../lib/service-defaults.js';
import {
  getActiveAIProvider,
  getAIProviderForCapability,
} from '../settings/index.js';

const inFlightEmbeddingRequests = new Map();
const SEARCH_EMBED_TIMEOUT_MS = 60_000;

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function logSearchEmbedding(event, payload) {
  debugLog('searchEmbedding', `[search] ${event}`, payload);
}

function formatSearchFetchError(error) {
  const source = error && typeof error === 'object' ? error : {};
  const cause = source.cause && typeof source.cause === 'object' ? source.cause : {};
  const code = String(cause.code || source.code || '').trim();
  const address = String(cause.address || source.address || '').trim();
  const port = String(cause.port || source.port || '').trim();
  const message = String(source.message || error || 'fetch failed').trim();
  const details = [code, address, port].filter(Boolean).join(' ');
  return details ? `${message} (${details})` : message;
}

function normalizeEmbeddingInputType(inputType) {
  return String(inputType || 'passage').trim().toLowerCase() === 'query'
    ? 'query'
    : 'passage';
}

function normalizeEmbeddingInputs(inputs) {
  return Array.isArray(inputs)
    ? inputs.map((item) => normalizeVectorSearchText(item)).filter(Boolean)
    : [];
}

function buildEmbeddingDedupeKey(values, inputType) {
  const hash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        inputType,
        values,
      }),
    )
    .digest('hex');
  return `search.embed:${inputType}:${hash}`;
}

function rewriteLoopbackBaseUrl(rawUrl) {
  const baseUrl = String(rawUrl || '').trim().replace(/\/+$/, '');
  const alias = String(process.env.METACELLS_CONTAINER_HOST_ALIAS || '').trim();
  if (!baseUrl || !alias) return baseUrl;

  try {
    const parsed = new URL(baseUrl);
    const host = String(parsed.hostname || '').trim().toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
      parsed.hostname = alias;
      return parsed.toString().replace(/\/$/, '');
    }
  } catch (_error) {}

  return baseUrl;
}

function appendApiKeyQuery(url, apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) return url;
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has('key')) {
      parsed.searchParams.set('key', key);
    }
    return parsed.toString();
  } catch (_error) {
    return url;
  }
}

export function getSearchServiceBaseUrl() {
  return rewriteLoopbackBaseUrl(getDefaultSearchServiceBaseUrl());
}

export function isVectorEmbeddingMissingError(error) {
  const message = String(error && error.message ? error.message : error || '');
  return /(^|:\s*)#VECTOR_EMBEDDING_MISSING(?:$|\s)/.test(message);
}

async function fetchSearchEmbeddingsViaHttp(inputs, inputType) {
  const values = normalizeEmbeddingInputs(inputs);
  if (!values.length) return [];
  const normalizedType = normalizeEmbeddingInputType(inputType);

  const baseUrl = getSearchServiceBaseUrl();
  logSearchEmbedding('embed.request', {
    baseUrl,
    inputType: normalizedType,
    count: values.length,
    sample: values.slice(0, 3),
  });
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, SEARCH_EMBED_TIMEOUT_MS);
  unrefTimer(timeoutId);
  let response;
  try {
    response = await fetch(`${baseUrl}/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inputs: values,
        input_type: normalizedType,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    const message = String(error && error.message ? error.message : error || '').trim();
    if (message === 'This operation was aborted' || error?.name === 'AbortError') {
      throw new Error(`search.embed timed out after ${SEARCH_EMBED_TIMEOUT_MS} ms`);
    }
    throw new Error(
      `search.embed request to ${baseUrl}/embed failed: ${formatSearchFetchError(error)}`,
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const body = await response.text();
    console.error('[search] embed.response_error', {
      baseUrl,
      status: response.status,
      body: String(body || '').slice(0, 200),
    });
    throw new Error(
      `search.embed HTTP ${response.status}: ${String(body || '').slice(0, 200)}`,
    );
  }

  const payload = await response.json();
  const vectors = Array.isArray(payload && payload.vectors) ? payload.vectors : [];
  logSearchEmbedding('embed.response', {
    baseUrl,
    count: vectors.length,
    dimensions: Array.isArray(vectors[0]) ? vectors[0].length : 0,
  });
  if (vectors.length !== values.length) {
    throw new Error(
      `search.embed invalid response from ${baseUrl}: expected ${values.length} vectors, got ${vectors.length}`,
    );
  }
  for (let i = 0; i < vectors.length; i += 1) {
    if (!Array.isArray(vectors[i]) || !vectors[i].length) {
      throw new Error(
        `search.embed invalid response from ${baseUrl}: vector ${i + 1} is empty`,
      );
    }
  }
  return vectors;
}

registerJobHandler('search.embed', {
  description: 'Durable embedding request to the local search service',
  concurrency: 4,
  retryPolicy: {
    maxAttempts: 2,
    retryDelayMs: 1_000,
  },
  timeoutMs: SEARCH_EMBED_TIMEOUT_MS + 15_000,
  leaseTimeoutMs: SEARCH_EMBED_TIMEOUT_MS + 30_000,
  heartbeatIntervalMs: 5_000,
  payloadSchema: {
    inputs: [String],
    inputType: String,
  },
  payloadSchemaDescription: 'Object with normalized inputs array and inputType',
  idempotencyStrategy: 'dedupeKey is derived from normalized input type and input texts',
  run: async (job) => {
    const payload = job && job.payload ? job.payload : {};
    return fetchSearchEmbeddingsViaHttp(
      Array.isArray(payload.inputs) ? payload.inputs : [],
      payload.inputType,
    );
  },
});

export async function fetchSearchEmbeddings(inputs, inputType) {
  const values = normalizeEmbeddingInputs(inputs);
  if (!values.length) return [];
  const normalizedType = normalizeEmbeddingInputType(inputType);
  return enqueueDurableJobAndWait(
    {
      type: 'search.embed',
      payload: {
        inputs: values,
        inputType: normalizedType,
      },
      dedupeKey: buildEmbeddingDedupeKey(values, normalizedType),
      maxAttempts: 2,
      retryDelayMs: 1_000,
    },
    {
      timeoutMs: SEARCH_EMBED_TIMEOUT_MS + 20_000,
    },
  );
}

function getProviderEmbeddingConfig(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const capabilities =
    source.capabilities && typeof source.capabilities === 'object'
      ? source.capabilities
      : {};
  const capability =
    (capabilities.embeddingGeneration &&
      typeof capabilities.embeddingGeneration === 'object' &&
      capabilities.embeddingGeneration) ||
    (capabilities.text2embedding &&
      typeof capabilities.text2embedding === 'object' &&
      capabilities.text2embedding) ||
    null;
  const providerType = String(source.type || '').trim().toLowerCase();
  const configuredModel = String(
    capability && (capability.model || capability.defaultModelId)
      ? capability.model || capability.defaultModelId
      : '',
  ).trim();
  let model = configuredModel;
  if (!model && providerType === 'openai') model = 'text-embedding-3-small';
  if (!model && providerType === 'gemini') model = 'text-embedding-004';
  if (!model) {
    model = String(source.defaultModelId || source.model || '').trim();
  }
  return {
    apiStyle: String((capability && capability.apiStyle) || '').trim(),
    model,
  };
}

function normalizeProviderEmbeddingVector(value) {
  const vector = Array.isArray(value) ? value : [];
  return vector.map((item) => Number(item || 0)).filter((item) => Number.isFinite(item));
}

function extractOpenAIEmbeddingVectors(payload) {
  const data = Array.isArray(payload && payload.data) ? payload.data : [];
  return data.map((item) => normalizeProviderEmbeddingVector(item && item.embedding));
}

function extractGeminiEmbeddingVectors(payload) {
  const embeddings = Array.isArray(payload && payload.embeddings)
    ? payload.embeddings
    : payload && payload.embedding
      ? [payload.embedding]
      : [];
  return embeddings.map((item) =>
    normalizeProviderEmbeddingVector(
      (item && Array.isArray(item.values) ? item.values : null) ||
        (item && Array.isArray(item.embedding) ? item.embedding : null) ||
        item,
    ),
  );
}

function isOpenAICompatibleEmbeddingProvider(providerType) {
  return [
    'openai',
    'deepseek',
    'grok',
    'lm_studio',
    'ollama',
    'bedrock',
    'vertex',
    'corporate',
    'corporate_ai_model',
  ].includes(String(providerType || '').trim().toLowerCase());
}

async function resolveEmbeddingProvider(options = {}) {
  const settingsContext =
    options && typeof options === 'object' ? options.settingsContext || null : null;
  const override =
    options && typeof options === 'object' ? options.providerOverride || null : null;
  const capabilityProvider = await getAIProviderForCapability(
    'embeddingGeneration',
    override,
    settingsContext,
  );
  if (
    capabilityProvider &&
    String(capabilityProvider.type || '').trim().toLowerCase() !== 'local_search'
  ) {
    return capabilityProvider;
  }
  const activeProvider = await getActiveAIProvider(settingsContext);
  if (
    activeProvider &&
    String(activeProvider.type || '').trim().toLowerCase() !== 'local_search'
  ) {
    return activeProvider;
  }
  return capabilityProvider || activeProvider;
}

async function fetchProviderEmbeddings(inputs, inputType, options = {}) {
  const values = normalizeEmbeddingInputs(inputs);
  if (!values.length) return [];
  const provider = await resolveEmbeddingProvider(options);
  const providerType = String(provider && provider.type ? provider.type : '')
    .trim()
    .toLowerCase();
  if (!provider || providerType === 'local_search') {
    throw new Error('No AI embedding provider is available');
  }
  const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');
  const { model } = getProviderEmbeddingConfig(provider);
  if (!requestBaseUrl || !model) {
    throw new Error('Active AI provider embedding endpoint is not configured');
  }

  logSearchEmbedding('embed.provider_fallback.request', {
    provider: providerType,
    model,
    inputType: normalizeEmbeddingInputType(inputType),
    count: values.length,
    sample: values.slice(0, 3),
  });

  const headers = { 'Content-Type': 'application/json' };
  let requestUrl = '';
  let requestBody = '';

  if (providerType === 'gemini') {
    requestUrl = `${requestBaseUrl}/models/${encodeURIComponent(model)}:batchEmbedContents`;
    if (provider.apiKey) {
      requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
      headers['X-goog-api-key'] = provider.apiKey;
    }
    requestBody = JSON.stringify({
      requests: values.map((text) => ({
        model: `models/${model}`,
        content: {
          parts: [{ text }],
        },
        taskType:
          normalizeEmbeddingInputType(inputType) === 'query'
            ? 'RETRIEVAL_QUERY'
            : 'RETRIEVAL_DOCUMENT',
      })),
    });
  } else if (isOpenAICompatibleEmbeddingProvider(providerType)) {
    requestUrl = `${requestBaseUrl}/embeddings`;
    if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
    requestBody = JSON.stringify({
      model,
      input: values,
    });
  } else {
    throw new Error(`Unsupported AI embedding provider type: ${providerType}`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, SEARCH_EMBED_TIMEOUT_MS);
  unrefTimer(timeoutId);
  let response;
  try {
    response = await fetch(requestUrl, {
      method: 'POST',
      headers,
      body: requestBody,
      signal: controller.signal,
    });
  } catch (error) {
    const message = String(error && error.message ? error.message : error || '').trim();
    if (message === 'This operation was aborted' || error?.name === 'AbortError') {
      throw new Error(`provider.embed timed out after ${SEARCH_EMBED_TIMEOUT_MS} ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `provider.embed HTTP ${response.status}: ${String(body || '').slice(0, 200)}`,
    );
  }

  const payload = await response.json();
  const vectors =
    providerType === 'gemini'
      ? extractGeminiEmbeddingVectors(payload)
      : extractOpenAIEmbeddingVectors(payload);
  if (vectors.length !== values.length) {
    throw new Error(
      `provider.embed invalid response: expected ${values.length} vectors, got ${vectors.length}`,
    );
  }
  for (let i = 0; i < vectors.length; i += 1) {
    if (!Array.isArray(vectors[i]) || !vectors[i].length) {
      throw new Error(`provider.embed invalid response: vector ${i + 1} is empty`);
    }
  }
  logSearchEmbedding('embed.provider_fallback.response', {
    provider: providerType,
    count: vectors.length,
    dimensions: Array.isArray(vectors[0]) ? vectors[0].length : 0,
  });
  return vectors;
}

export async function ensureCachedSearchEmbeddings(
  storageService,
  inputs,
  inputType,
  options = {},
) {
  const normalizedType = normalizeEmbeddingInputType(inputType);
  const values = normalizeEmbeddingInputs(inputs);
  if (!values.length) return [];

  const missing = [];
  const waiting = [];
  const seen = new Set();
  for (let i = 0; i < values.length; i += 1) {
    const text = values[i];
    if (!text || seen.has(text)) continue;
    seen.add(text);
    if (getCachedTextEmbedding(storageService, text, normalizedType)) {
      continue;
    }
    const inFlightKey = `${normalizedType}:${text}`;
    const existingRequest = inFlightEmbeddingRequests.get(inFlightKey);
    if (existingRequest) {
      waiting.push(existingRequest);
      continue;
    }
    missing.push(text);
  }
  if (waiting.length) {
    await Promise.allSettled(waiting);
  }

  const stillMissing = missing.filter(
    (text) => !getCachedTextEmbedding(storageService, text, normalizedType),
  );
  if (!stillMissing.length) return values;

  logSearchEmbedding('embed.cache_miss', {
    inputType: normalizedType,
    missingCount: stillMissing.length,
    sample: stillMissing.slice(0, 3),
  });

  const deferreds = stillMissing.map((text) => {
    let resolveDeferred;
    let rejectDeferred;
    const promise = new Promise((resolve, reject) => {
      resolveDeferred = resolve;
      rejectDeferred = reject;
    });
    // These promises are shared through the in-flight map and may be rejected
    // before another caller has attached a waiter. Mark them as observed so a
    // transient search service failure does not surface as an unhandled rejection.
    promise.catch(() => {});
    inFlightEmbeddingRequests.set(`${normalizedType}:${text}`, promise);
    return {
      text,
      resolve: resolveDeferred,
      reject: rejectDeferred,
    };
  });

  try {
    let vectors;
    try {
      vectors = await fetchSearchEmbeddings(stillMissing, normalizedType);
    } catch (localError) {
      logSearchEmbedding('embed.local_unavailable_provider_fallback', {
        inputType: normalizedType,
        missingCount: stillMissing.length,
        message:
          localError && localError.message ? localError.message : String(localError),
      });
      vectors = await fetchProviderEmbeddings(stillMissing, normalizedType, options);
    }
    for (let i = 0; i < stillMissing.length; i += 1) {
      setCachedTextEmbedding(storageService, stillMissing[i], normalizedType, vectors[i]);
    }
    for (let i = 0; i < deferreds.length; i += 1) {
      deferreds[i].resolve(true);
    }
  } catch (error) {
    for (let i = 0; i < deferreds.length; i += 1) {
      deferreds[i].reject(error);
    }
    throw error;
  } finally {
    for (let i = 0; i < stillMissing.length; i += 1) {
      inFlightEmbeddingRequests.delete(`${normalizedType}:${stillMissing[i]}`);
    }
  }

  for (let i = 0; i < stillMissing.length; i += 1) {
    if (!getCachedTextEmbedding(storageService, stillMissing[i], normalizedType)) {
      throw new Error(
        `search.embed cache write failed for ${normalizedType} input ${i + 1}`,
      );
    }
  }
  return values;
}
