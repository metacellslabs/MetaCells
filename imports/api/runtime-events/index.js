import {
  publishRuntimeEvent as publishMemoryRuntimeEvent,
  subscribeRuntimeEvents as subscribeMemoryRuntimeEvents,
} from './memory.js';

const JETSTREAM_ALIASES = new Set(['jetstream', 'nats', 'nats-jetstream']);
const jetStreamSubscriptionsByStream = new Map();
const localSubscriptionCountsByStream = new Map();

let jetStreamModulePromise = null;

function isNodeRuntime() {
  return !!(
    typeof process !== 'undefined' &&
    process &&
    process.versions &&
    process.versions.node
  );
}

function getEnvValue(name) {
  if (!isNodeRuntime()) return '';
  return String(process.env[name] || '').trim();
}

function normalizeBackendKind(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (JETSTREAM_ALIASES.has(raw)) return 'jetstream';
  return 'memory';
}

export function getRuntimeEventsBackendKind() {
  return normalizeBackendKind(
    getEnvValue('METACELLS_EVENTS_BACKEND') ||
      getEnvValue('METACELLS_RUNTIME_EVENTS_BACKEND'),
  );
}

function shouldUseJetStreamTransport() {
  return isNodeRuntime() && getRuntimeEventsBackendKind() === 'jetstream';
}

function buildEventLogContext(stream, event, options = {}) {
  const source = event && typeof event === 'object' ? event : {};
  const payload =
    source.payload && typeof source.payload === 'object' ? source.payload : {};
  return {
    stream: String(stream || '').trim() || 'global',
    partitionKey: String(options.partitionKey || '').trim(),
    eventType: String(source.type || '').trim(),
    sheetDocumentId: String(
      source.sheetDocumentId || payload.sheetDocumentId || '',
    ).trim(),
    activeSheetId: String(source.activeSheetId || payload.activeSheetId || ''),
    sourceCellId: String(source.sourceCellId || payload.sourceCellId || '')
      .trim()
      .toUpperCase(),
    scope: String(source.scope || '').trim(),
    jobId: String(source.jobId || payload.jobId || '').trim(),
    sequence: Number(source.sequence || 0),
  };
}

function logJetStreamError(action, error, context = {}) {
  if (!isNodeRuntime()) return;
  const message = error && error.message ? error.message : String(error || '');
  console.warn(`[runtime-events] jetstream ${action} failed`, {
    message,
    ...context,
  });
}

function loadJetStreamModule() {
  if (!jetStreamModulePromise) {
    const specifier = new URL('./jetstream.js', import.meta.url).href;
    const dynamicImport = Function('specifier', 'return import(specifier)');
    jetStreamModulePromise = dynamicImport(specifier);
  }
  return jetStreamModulePromise;
}

function ensureJetStreamSubscription(stream) {
  const normalizedStream = String(stream || '').trim() || 'global';
  if (!shouldUseJetStreamTransport()) return;
  const existing = jetStreamSubscriptionsByStream.get(normalizedStream);
  if (existing && !existing.closed) return;

  const session = {
    closed: false,
    unsubscribe: null,
  };
  jetStreamSubscriptionsByStream.set(normalizedStream, session);

  loadJetStreamModule()
    .then((module) =>
      module.subscribeRuntimeEvents(normalizedStream, (event) => {
        if (session.closed) return;
        publishMemoryRuntimeEvent(normalizedStream, event);
      }),
    )
    .then((unsubscribe) => {
      if (session.closed && typeof unsubscribe === 'function') {
        unsubscribe();
        return;
      }
      session.unsubscribe =
        typeof unsubscribe === 'function' ? unsubscribe : null;
    })
    .catch((error) => {
      jetStreamSubscriptionsByStream.delete(normalizedStream);
      logJetStreamError('subscribe', error, { stream: normalizedStream });
    });
}

function retainLocalSubscription(stream) {
  const normalizedStream = String(stream || '').trim() || 'global';
  const count = Number(localSubscriptionCountsByStream.get(normalizedStream) || 0);
  localSubscriptionCountsByStream.set(normalizedStream, count + 1);
}

function releaseLocalSubscription(stream) {
  const normalizedStream = String(stream || '').trim() || 'global';
  const count = Number(localSubscriptionCountsByStream.get(normalizedStream) || 0);
  if (count > 1) {
    localSubscriptionCountsByStream.set(normalizedStream, count - 1);
    return;
  }
  localSubscriptionCountsByStream.delete(normalizedStream);
  const session = jetStreamSubscriptionsByStream.get(normalizedStream);
  if (!session) return;
  session.closed = true;
  jetStreamSubscriptionsByStream.delete(normalizedStream);
  if (typeof session.unsubscribe === 'function') {
    session.unsubscribe();
  }
}

export function subscribeRuntimeEvents(stream, listener, options = {}) {
  if (typeof listener !== 'function') return function () {};
  const normalizedStream = String(stream || '').trim() || 'global';
  retainLocalSubscription(normalizedStream);
  const unsubscribeMemory = subscribeMemoryRuntimeEvents(
    normalizedStream,
    listener,
    options,
  );
  ensureJetStreamSubscription(normalizedStream);
  return function unsubscribeRuntimeEvents() {
    unsubscribeMemory();
    releaseLocalSubscription(normalizedStream);
  };
}

export function publishRuntimeEvent(stream, event, options = {}) {
  const normalizedStream = String(stream || '').trim() || 'global';
  publishMemoryRuntimeEvent(normalizedStream, event);
  if (shouldUseJetStreamTransport()) {
    const logContext = buildEventLogContext(normalizedStream, event, options);
    loadJetStreamModule()
      .then((module) =>
        module.publishRuntimeEvent(normalizedStream, event, options),
      )
      .catch((error) => {
        logJetStreamError('publish', error, logContext);
      });
  }
  return event;
}
