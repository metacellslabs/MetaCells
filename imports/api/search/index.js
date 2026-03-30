import { normalizeVectorSearchText, getCachedTextEmbedding, setCachedTextEmbedding } from '../../engine/vector-search.js';

const inFlightEmbeddingRequests = new Map();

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
  return rewriteLoopbackBaseUrl(
    String(process.env.METACELLS_SEARCH_API_URL || 'http://127.0.0.1:8000').trim(),
  );
}

export function isVectorEmbeddingMissingError(error) {
  const message = String(error && error.message ? error.message : error || '');
  return /(^|:\s*)#VECTOR_EMBEDDING_MISSING(?:$|\s)/.test(message);
}

export async function fetchSearchEmbeddings(inputs, inputType) {
  const values = Array.isArray(inputs)
    ? inputs.map((item) => normalizeVectorSearchText(item)).filter(Boolean)
    : [];
  if (!values.length) return [];

  const baseUrl = getSearchServiceBaseUrl();
  console.log('[search] embed.request', {
    baseUrl,
    inputType:
      String(inputType || 'passage').trim().toLowerCase() === 'query'
        ? 'query'
        : 'passage',
    count: values.length,
    sample: values.slice(0, 3),
  });
  const response = await fetch(`${baseUrl}/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      inputs: values,
      input_type:
        String(inputType || 'passage').trim().toLowerCase() === 'query'
          ? 'query'
          : 'passage',
    }),
  });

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
  console.log('[search] embed.response', {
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

export async function ensureCachedSearchEmbeddings(
  storageService,
  inputs,
  inputType,
) {
  const normalizedType =
    String(inputType || 'passage').trim().toLowerCase() === 'query'
      ? 'query'
      : 'passage';
  const values = Array.isArray(inputs)
    ? inputs.map((item) => normalizeVectorSearchText(item)).filter(Boolean)
    : [];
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

  console.log('[search] embed.cache_miss', {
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
