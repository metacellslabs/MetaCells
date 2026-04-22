import { randomUUID } from 'node:crypto';
import nats from 'nats';
import { debugLog } from '../../lib/debug-log.js';
import { getDefaultNatsUrl } from '../../../lib/service-defaults.js';

const {
  AckPolicy,
  DeliverPolicy,
  ReplayPolicy,
  RetentionPolicy,
  StorageType,
  connect,
  nanos,
} = nats;

const DEFAULT_STREAM = 'METACELLS_EVENTS';
const DEFAULT_SUBJECT_PREFIX = 'metacells.events';
const DEFAULT_ACK_WAIT_MS = 30_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PROCESS_ORIGIN_ID = [
  'metacells',
  'events',
  String(process.pid || '0'),
  randomUUID(),
].join(':');

let natsConnectionPromise = null;
let jetStreamManagerPromise = null;
let jetStreamClientPromise = null;
let natsConnection = null;
const transportSessionsByStream = new Map();
const loggedReadyStreams = new Set();
const loggedReadyConsumers = new Set();

function log(event, payload) {
  debugLog('runtimeEvents', `[runtime-events] ${event}`, payload);
}

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

async function withTimeout(
  promise,
  label,
  timeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `${String(label || 'operation')} timed out after ${timeoutMs} ms`,
            ),
          );
        }, timeoutMs);
        unrefTimer(timer);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sanitizeToken(value, fallback = 'global') {
  return (
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || fallback
  );
}

function getNatsServers() {
  const raw = String(getDefaultNatsUrl()).trim();
  return raw
    .split(',')
    .map((entry) => String(entry || '').trim())
    .filter(Boolean);
}

function getEventsStreamName() {
  return (
    String(process.env.METACELLS_NATS_EVENTS_STREAM || '').trim() ||
    DEFAULT_STREAM
  );
}

function getEventsSubjectPrefix() {
  return (
    String(process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX || '')
      .trim()
      .replace(/\.+$/, '') || DEFAULT_SUBJECT_PREFIX
  );
}

function getEventsMaxAgeMs() {
  const value = parseInt(process.env.METACELLS_NATS_EVENTS_MAX_AGE_MS, 10);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_MAX_AGE_MS;
  return value;
}

function buildSubject(stream, partitionKey = '') {
  const streamToken = sanitizeToken(stream, 'global');
  const partitionToken = sanitizeToken(partitionKey, 'global');
  return `${getEventsSubjectPrefix()}.${streamToken}.${partitionToken}`;
}

function buildFilterSubject(stream) {
  return `${getEventsSubjectPrefix()}.${sanitizeToken(stream, 'global')}.>`;
}

function buildConsumerName(stream) {
  const role = sanitizeToken(process.env.METACELLS_ROLE || 'server', 'server');
  const token = sanitizeToken(stream, 'global');
  const unique = sanitizeToken(
    `${process.pid || '0'}_${PROCESS_ORIGIN_ID.slice(-12)}`,
    'process',
  );
  return `metacells_events_${role}_${token}_${unique}`;
}

function getPartitionKey(stream, event, options = {}) {
  if (options.partitionKey) return String(options.partitionKey || '');
  const source = event && typeof event === 'object' ? event : {};
  if (stream === 'workbook') return String(source.sheetDocumentId || '');
  if (stream === 'server') {
    return (
      String(source.scope || '').trim() ||
      String(source.sheetId || '').trim() ||
      'global'
    );
  }
  return 'global';
}

function resetJetStreamRuntime(reason, payload = {}) {
  natsConnectionPromise = null;
  jetStreamManagerPromise = null;
  jetStreamClientPromise = null;
  log('runtime.reset', {
    reason: String(reason || '').trim() || 'unknown',
    ...payload,
  });
}

async function getNatsConnection() {
  if (!natsConnectionPromise) {
    const servers = getNatsServers();
    natsConnectionPromise = withTimeout(
      connect({
        servers,
        name: `metacells-runtime-events-${sanitizeToken(
          process.env.METACELLS_ROLE || 'server',
          'server',
        )}`,
      }),
      'jetstream events connect',
    )
      .then((connection) => {
        natsConnection = connection;
        log('connected', { servers });
        connection.closed().then((error) => {
          natsConnection = null;
          resetJetStreamRuntime('connection.closed', {
            message: error && error.message ? error.message : '',
          });
        });
        return connection;
      })
      .catch((error) => {
        resetJetStreamRuntime('connect_error', {
          servers,
          message: error && error.message ? error.message : String(error),
        });
        throw error;
      });
  }
  return natsConnectionPromise;
}

async function getJetStreamManager() {
  if (!jetStreamManagerPromise) {
    jetStreamManagerPromise = getNatsConnection().then((connection) =>
      connection ? connection.jetstreamManager() : null,
    );
  }
  return jetStreamManagerPromise;
}

async function getJetStreamClient() {
  if (!jetStreamClientPromise) {
    jetStreamClientPromise = getNatsConnection().then((connection) =>
      connection ? connection.jetstream() : null,
    );
  }
  return jetStreamClientPromise;
}

async function ensureEventsStream() {
  const jsm = await getJetStreamManager();
  if (!jsm) return null;
  const streamName = getEventsStreamName();
  try {
    const info = await withTimeout(
      jsm.streams.info(streamName),
      'jetstream events stream.info',
    );
    if (!loggedReadyStreams.has(streamName)) {
      loggedReadyStreams.add(streamName);
      log('stream.ready', {
        stream: streamName,
        messages: Number(info && info.state ? info.state.messages : 0),
        consumers: Number(info && info.state ? info.state.consumer_count : 0),
      });
    }
    return streamName;
  } catch (_error) {}

  await withTimeout(
    jsm.streams.add({
      name: streamName,
      subjects: [`${getEventsSubjectPrefix()}.>`],
      retention: RetentionPolicy.Limits,
      storage: StorageType.File,
      max_consumers: -1,
      max_msgs: -1,
      max_msgs_per_subject: -1,
      max_bytes: -1,
      max_msg_size: -1,
      max_age: nanos(getEventsMaxAgeMs()),
      duplicate_window: nanos(5 * 60_000),
      discard: 'old',
      allow_rollup_hdrs: false,
      num_replicas: 1,
      deny_delete: false,
      deny_purge: false,
      allow_direct: false,
      mirror_direct: false,
      sealed: false,
      first_seq: 0,
    }),
    'jetstream events stream.add',
  );
  log('stream.created', { stream: streamName });
  return streamName;
}

async function ensureStreamConsumer(stream) {
  const jsm = await getJetStreamManager();
  if (!jsm) return null;
  const streamName = await ensureEventsStream();
  const durable = buildConsumerName(stream);
  const config = {
    durable_name: durable,
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.New,
    replay_policy: ReplayPolicy.Instant,
    ack_wait: nanos(DEFAULT_ACK_WAIT_MS),
    max_deliver: 1,
    max_waiting: 8,
    filter_subject: buildFilterSubject(stream),
    inactive_threshold: nanos(10 * 60_000),
  };
  try {
    await withTimeout(
      jsm.consumers.info(streamName, durable),
      'jetstream events consumer.info',
    );
    const logKey = `${streamName}:${durable}`;
    if (!loggedReadyConsumers.has(logKey)) {
      loggedReadyConsumers.add(logKey);
      log('consumer.ready', {
        stream: streamName,
        durable,
        filterSubject: config.filter_subject,
      });
    }
    return { stream: streamName, durable };
  } catch (_error) {
    await withTimeout(
      jsm.consumers.add(streamName, config),
      'jetstream events consumer.add',
    );
  }
  return { stream: streamName, durable };
}

async function getBoundConsumer(stream) {
  const consumerInfo = await ensureStreamConsumer(stream);
  const js = await getJetStreamClient();
  if (!consumerInfo || !js) return null;
  const consumer = await withTimeout(
    js.consumers.get(consumerInfo.stream, consumerInfo.durable),
    'jetstream events consumers.get',
  );
  return {
    consumer,
    consumerInfo,
  };
}

export async function publishRuntimeEvent(stream, event, options = {}) {
  const normalizedStream = String(stream || '').trim() || 'global';
  const partitionKey = getPartitionKey(normalizedStream, event, options);
  const wrapper = {
    originId: PROCESS_ORIGIN_ID,
    stream: normalizedStream,
    event,
    publishedAt: Date.now(),
  };
  const js = await getJetStreamClient();
  if (!js) return false;
  await ensureEventsStream();
  await withTimeout(
    js.publish(
      buildSubject(normalizedStream, partitionKey),
      new TextEncoder().encode(JSON.stringify(wrapper)),
      {
        msgID: `event:${randomUUID()}`,
      },
    ),
    'jetstream events publish',
  );
  return true;
}

export const __testing = {
  buildFilterSubject,
  buildSubject,
  getEventsSubjectPrefix,
  sanitizeToken,
};

export async function closeRuntimeEventsForTest() {
  const sessions = Array.from(transportSessionsByStream.values());
  transportSessionsByStream.clear();
  await Promise.all(
    sessions.map(async (session) => {
      if (session && typeof session.close === 'function') {
        await session.close();
      } else if (session) {
        session.closed = true;
      }
    }),
  );
  const connection = natsConnection;
  natsConnection = null;
  natsConnectionPromise = null;
  jetStreamManagerPromise = null;
  jetStreamClientPromise = null;
  if (connection && typeof connection.close === 'function') {
    await connection.close();
  }
}

export async function subscribeRuntimeEvents(stream, listener) {
  if (typeof listener !== 'function') return function () {};
  const normalizedStream = String(stream || '').trim() || 'global';
  if (transportSessionsByStream.has(normalizedStream)) {
    const session = transportSessionsByStream.get(normalizedStream);
    session.listeners.add(listener);
    return function unsubscribeRuntimeEvents() {
      session.listeners.delete(listener);
      if (!session.listeners.size) {
        transportSessionsByStream.delete(normalizedStream);
        if (typeof session.close === 'function') {
          void session.close();
        } else {
          session.closed = true;
        }
      }
    };
  }

  const session = {
    closed: false,
    listeners: new Set([listener]),
    messages: null,
  };
  transportSessionsByStream.set(normalizedStream, session);

  const handleMessage = (msg) => {
    let wrapper = null;
    try {
      wrapper = msg.json();
    } catch (_error) {
      wrapper = null;
    }

    if (wrapper && wrapper.originId !== PROCESS_ORIGIN_ID) {
      const event = wrapper.event;
      Array.from(session.listeners).forEach((currentListener) => {
        try {
          currentListener(event);
        } catch (_error) {}
      });
    }
    msg.ack();
  };

  const loop = async () => {
    while (!session.closed) {
      let messages = null;
      try {
        const bound = await getBoundConsumer(normalizedStream);
        const consumer = bound ? bound.consumer : null;
        if (!consumer) continue;
        messages = await consumer.consume({
          bind: true,
          callback: handleMessage,
        });
        session.messages = messages;
        log('consumer.started', {
          stream: normalizedStream,
          consumer: bound.consumerInfo ? bound.consumerInfo.durable : '',
        });
        const closeError =
          messages && typeof messages.closed === 'function'
            ? await messages.closed()
            : null;
        if (closeError && !session.closed) {
          throw closeError;
        }
      } catch (error) {
        if (!session.closed) {
          log('consumer.consume_error', {
            stream: normalizedStream,
            message: error && error.message ? error.message : String(error),
          });
          resetJetStreamRuntime('consumer.consume_error', {
            stream: normalizedStream,
            message: error && error.message ? error.message : String(error),
          });
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 1_000);
            unrefTimer(timer);
          });
        }
      } finally {
        if (session.messages === messages) {
          session.messages = null;
        }
        if (messages && typeof messages.close === 'function') {
          try {
            await messages.close();
          } catch (_error) {}
        }
      }
    }
  };

  session.close = async () => {
    session.closed = true;
    const messages = session.messages;
    session.messages = null;
    if (messages && typeof messages.close === 'function') {
      try {
        await messages.close();
      } catch (_error) {}
    }
  };

  void loop();
  return function unsubscribeRuntimeEvents() {
    session.listeners.delete(listener);
    if (!session.listeners.size) {
      transportSessionsByStream.delete(normalizedStream);
      void session.close();
    }
  };
}
