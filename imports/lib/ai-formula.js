function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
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
  const metaMode = getAIResultModeFromMeta(metaValue);
  if (metaMode) return metaMode;
  const raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return '';
  if (raw.charAt(0) === "'") return 'value';
  if (raw.charAt(0) === '>') return 'list';
  if (raw.charAt(0) === '#') return 'table';
  if (
    raw.charAt(0) === '=' &&
    /\b(?:ASK|askAI)\s*\(/.test(raw.substring(1))
  ) {
    return 'value';
  }
  return '';
}

export function isAIFormula(rawValue, metaValue) {
  if (getAIResultMode(rawValue, metaValue)) return true;
  return /\b(?:ASK|askAI|listAI|tableAI|recalc|update|VECSEARCH|VECLOOKUPS)\s*\(/i.test(
    String(rawValue || ''),
  );
}

export function isExplicitAsyncAIFormula(rawValue, metaValue) {
  if (getAIResultMode(rawValue, metaValue)) return true;
  const raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw || raw.charAt(0) !== '=') return false;
  return /(^|[^A-Za-z0-9_])(askAI|listAI|tableAI|recalc|update|VECSEARCH|VECLOOKUPS)\s*\(/i.test(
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
