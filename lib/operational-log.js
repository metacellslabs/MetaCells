function normalizeError(error) {
  if (!error) return null;
  if (error instanceof Error) {
    return {
      name: String(error.name || 'Error'),
      message: String(error.message || ''),
      stack: String(error.stack || ''),
      code: String(error.code || ''),
    };
  }
  return {
    message: String(error),
  };
}

function replacer(_key, value) {
  if (value instanceof Error) return normalizeError(value);
  if (typeof value === 'bigint') return String(value);
  return value;
}

export function logOperationalEvent(level, scope, event, payload = {}) {
  const normalizedLevel = String(level || 'info').trim().toLowerCase() || 'info';
  const normalizedScope = String(scope || 'app').trim() || 'app';
  const normalizedEvent = String(event || 'event').trim() || 'event';
  const source = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const entry = {
    ts: new Date().toISOString(),
    level: normalizedLevel,
    scope: normalizedScope,
    event: normalizedEvent,
    ...source,
  };
  const line = JSON.stringify(entry, replacer);
  if (normalizedLevel === 'error') {
    console.error(line);
    return;
  }
  if (normalizedLevel === 'warn') {
    console.warn(line);
    return;
  }
  console.log(line);
}

export function logOperationalError(scope, event, error, payload = {}) {
  logOperationalEvent('error', scope, event, {
    ...payload,
    error: normalizeError(error),
  });
}
