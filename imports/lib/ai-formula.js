function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeAISpillSort(sortValue) {
  const sort = isPlainObject(sortValue) ? sortValue : null;
  if (!sort) return null;
  const column = String(sort.column || '').trim();
  const direction = String(sort.direction || '')
    .trim()
    .toLowerCase();
  if (!column || (direction !== 'asc' && direction !== 'desc')) return null;
  return { column, direction };
}

function normalizeAISpillFilters(filtersValue) {
  const filters = isPlainObject(filtersValue) ? filtersValue : null;
  if (!filters) return null;
  const next = {};
  Object.keys(filters).forEach((key) => {
    const column = String(key || '').trim();
    const value = String(filters[key] == null ? '' : filters[key]).trim();
    if (!column || !value) return;
    next[column] = value;
  });
  return Object.keys(next).length ? next : null;
}

export function getAISpillPromptControlsFromMeta(metaValue) {
  const meta = isPlainObject(metaValue) ? metaValue : null;
  const aiMeta = meta && isPlainObject(meta.ai) ? meta.ai : null;
  if (!aiMeta) return null;
  const search = String(aiMeta.search || '').trim();
  const sort = normalizeAISpillSort(aiMeta.sort);
  const filters = normalizeAISpillFilters(aiMeta.filters);
  if (!search && !sort && !filters) return null;
  return {
    ...(search ? { search } : {}),
    ...(sort ? { sort } : {}),
    ...(filters ? { filters } : {}),
  };
}

export function getAIResultModeFromMeta(metaValue) {
  const meta = isPlainObject(metaValue) ? metaValue : null;
  const aiMeta =
    meta && isPlainObject(meta.ai) ? meta.ai : null;
  const resultMode = String((aiMeta && aiMeta.resultMode) || '')
    .trim()
    .toLowerCase();
  if (resultMode === 'table' || resultMode === 'list' || resultMode === 'value') {
    return resultMode;
  }
  return '';
}

export function getAIResultMode(rawValue, metaValue) {
  const raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return getAIResultModeFromMeta(metaValue);
  if (
    raw.charAt(0) === '=' &&
    /\b(?:ASK|askAI)\s*\(/.test(raw.substring(1))
  ) {
    return 'value';
  }
  if (raw.charAt(0) === '=') return '';
  return getAIResultModeFromMeta(metaValue);
}

export function isAIFormula(rawValue, metaValue) {
  if (getAIResultMode(rawValue, metaValue)) return true;
  return /\b(?:ASK|askAI|listAI|tableAI|recalc|update|append|VECSEARCH|VECLOOKUPS)\s*\(/i.test(
    String(rawValue || ''),
  );
}

export function isExplicitAsyncAIFormula(rawValue, metaValue) {
  if (getAIResultMode(rawValue, metaValue)) return true;
  const raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw || raw.charAt(0) !== '=') return false;
  return /(^|[^A-Za-z0-9_])(askAI|listAI|tableAI|recalc|update|append|VECSEARCH|VECLOOKUPS|PERSON|IMAGE|VIDEO|AUDIO|MUSIC|SAY|CREATE_CONTENT)\s*\(/i.test(
    raw.substring(1),
  );
}

export function isGeneratedAIResultSource(rawValue, metaValue) {
  const resultMode = getAIResultMode(rawValue, metaValue);
  if (resultMode === 'list' || resultMode === 'table') return true;
  return /(^|[^A-Za-z0-9_])(listAI|tableAI|VECLOOKUPS)\s*\(/i.test(
    String(rawValue || ''),
  );
}
