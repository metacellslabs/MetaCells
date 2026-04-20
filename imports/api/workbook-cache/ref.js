const CACHE_REF_PREFIX = '__CACHE_REF__:';

export function parseWorkbookCacheRef(rawValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  if (raw.indexOf(CACHE_REF_PREFIX) !== 0) return null;
  try {
    const parsed = JSON.parse(raw.slice(CACHE_REF_PREFIX.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

export function buildWorkbookCacheRef(payload) {
  return `${CACHE_REF_PREFIX}${JSON.stringify(payload || {})}`;
}
