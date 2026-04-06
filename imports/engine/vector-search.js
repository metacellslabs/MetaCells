function fnv1aHash(text) {
  const source = String(text == null ? '' : text);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function normalizeVectorSearchText(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

export function serializeTextEmbedding(vector) {
  return JSON.stringify(Array.isArray(vector) ? vector : []);
}

export function parseSerializedTextEmbedding(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_error) {
    return [];
  }
}

export function buildTextEmbeddingCacheKey(value, inputType) {
  const normalizedType = String(inputType || 'passage').trim().toLowerCase() || 'passage';
  return `EMBED_E5:${normalizedType}:${fnv1aHash(normalizeVectorSearchText(value)).toString(16)}`;
}

export function getCachedTextEmbedding(storageService, value, inputType) {
  const text = normalizeVectorSearchText(value);
  if (!text) return null;
  const cacheKey = buildTextEmbeddingCacheKey(text, inputType);
  const cached =
    storageService && typeof storageService.getCacheValue === 'function'
      ? storageService.getCacheValue(cacheKey)
      : undefined;
  const parsed = parseSerializedTextEmbedding(cached);
  return parsed.length ? parsed : null;
}

export function setCachedTextEmbedding(storageService, value, inputType, vector) {
  const text = normalizeVectorSearchText(value);
  if (!text) return [];
  const embedding = Array.isArray(vector) ? vector : [];
  if (
    storageService &&
    typeof storageService.setCacheValue === 'function' &&
    embedding.length
  ) {
    storageService.setCacheValue(
      buildTextEmbeddingCacheKey(text, inputType),
      serializeTextEmbedding(embedding),
    );
  }
  return embedding;
}

export function cosineSimilarity(left, right) {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let total = 0;
  for (let i = 0; i < a.length; i += 1) {
    total += Number(a[i] || 0) * Number(b[i] || 0);
  }
  return Number.isFinite(total) ? total : 0;
}

export function warmTextEmbeddingCache() {
  return null;
}
