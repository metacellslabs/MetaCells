import {
  publishRuntimeEvent,
  subscribeRuntimeEvents,
} from '../imports/api/runtime-events/index.js';

let wsEventSequence = 0;

function nextWsEventSequence() {
  wsEventSequence += 1;
  return wsEventSequence;
}

function normalizeWsEvent(event) {
  const source = event && typeof event === 'object' ? event : {};
  const payload =
    source.payload && typeof source.payload === 'object' ? source.payload : {};
  return {
    type: String(source.type || ''),
    scope: String(source.scope || 'global'),
    sequence: Number.isFinite(source.sequence)
      ? Number(source.sequence)
      : nextWsEventSequence(),
    timestamp: Number.isFinite(source.timestamp)
      ? Number(source.timestamp)
      : Date.now(),
    jobId: String(source.jobId || ''),
    jobType: String(source.jobType || ''),
    jobStatus: String(source.jobStatus || ''),
    channelId: String(source.channelId || ''),
    channelLabel: String(source.channelLabel || ''),
    sheetId: String(source.sheetId || payload.sheetId || ''),
    payload,
  };
}

export function subscribeServerEvents(listener) {
  return subscribeRuntimeEvents('server', listener);
}

export function publishServerEvent(event) {
  const normalized = normalizeWsEvent(event);
  if (!normalized.type) return normalized;
  publishRuntimeEvent('server', normalized, {
    partitionKey:
      normalized.scope || normalized.sheetId || normalized.channelLabel || 'global',
  });
  return normalized;
}
