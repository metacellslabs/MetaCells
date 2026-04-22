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

const PRETTY_OPERATIONAL_LOGS = /^(1|true|yes|on)$/i.test(
  String(
    process.env.METACELLS_PRETTY_LOGS ??
      (process.env.NODE_ENV === 'production' ? 'false' : 'true'),
  ),
);

function formatOperationalLogLine(entry) {
  return JSON.stringify(entry, replacer, PRETTY_OPERATIONAL_LOGS ? 2 : 0);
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
  const line = formatOperationalLogLine(entry);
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
