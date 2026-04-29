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
const ADMIN_EVENTS_URL = String(process.env.METACELLS_ADMIN_EVENTS_URL || '').trim();
const ADMIN_EVENTS_SOURCE_APP = String(process.env.METACELLS_ADMIN_EVENTS_SOURCE_APP || 'app').trim();
const ADMIN_EVENTS_ENVIRONMENT = String(
  process.env.METACELLS_ENV || process.env.NODE_ENV || 'local',
).trim();

function formatOperationalLogLine(entry) {
  return JSON.stringify(entry, replacer, PRETTY_OPERATIONAL_LOGS ? 2 : 0);
}

function resolveAdminEventsUrl() {
  if (!ADMIN_EVENTS_URL) return '';
  try {
    const parsed = new URL(ADMIN_EVENTS_URL);
    if (parsed.pathname === '/' || !parsed.pathname) {
      parsed.pathname = '/api/events';
      return parsed.toString();
    }
    return ADMIN_EVENTS_URL;
  } catch (_error) {
    return '';
  }
}

function buildAdminEventPayload(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const {
    level,
    scope,
    event,
    error,
    message,
    runId,
    actor,
    fingerprint,
    ...payload
  } = source;
  return {
    sourceApp: ADMIN_EVENTS_SOURCE_APP || 'app',
    environmentId: ADMIN_EVENTS_ENVIRONMENT || 'local',
    level,
    scope,
    event,
    message:
      String(message || '').trim() ||
      String((error && error.message) || '').trim(),
    runId,
    actor,
    fingerprint,
    payload,
    error,
  };
}

function forwardOperationalEvent(entry) {
  const url = resolveAdminEventsUrl();
  if (!url || typeof fetch !== 'function') return;
  try {
    void fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildAdminEventPayload(entry), replacer),
    })
      .then(async (response) => {
        try {
          await response.arrayBuffer();
        } catch (_error) {}
      })
      .catch(() => {});
  } catch (_error) {}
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
  forwardOperationalEvent(entry);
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
