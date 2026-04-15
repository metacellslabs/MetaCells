import crypto from 'node:crypto';
import { normalizeVectorSearchText, getCachedTextEmbedding, setCachedTextEmbedding } from '../../engine/vector-search.js';
import { enqueueDurableJobAndWait, registerJobHandler } from '../jobs/index.js';
import { debugLog } from '../../lib/debug-log.js';
import { getDefaultSearchServiceBaseUrl } from '../../../lib/service-defaults.js';

const inFlightEmbeddingRequests = new Map();
const SEARCH_EMBED_TIMEOUT_MS = 60_000;

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function logSearchEmbedding(event, payload) {
  debugLog('searchEmbedding', `[search] ${event}`, payload);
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
    throw error;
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

export async function ensureCachedSearchEmbeddings(
  storageService,
  inputs,
  inputType,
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
    const vectors = await fetchSearchEmbeddings(stillMissing, normalizedType);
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
