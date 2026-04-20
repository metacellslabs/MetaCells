const listenersByStream = new Map();

function normalizeStream(value) {
  return String(value || '').trim() || 'global';
}

export function subscribeRuntimeEvents(stream, listener) {
  if (typeof listener !== 'function') return function () {};
  const normalizedStream = normalizeStream(stream);
  let listeners = listenersByStream.get(normalizedStream);
  if (!listeners) {
    listeners = new Set();
    listenersByStream.set(normalizedStream, listeners);
  }
  listeners.add(listener);
  return function unsubscribeRuntimeEvents() {
    listeners.delete(listener);
    if (!listeners.size) {
      listenersByStream.delete(normalizedStream);
    }
  };
}

export function publishRuntimeEvent(stream, event) {
  const normalizedStream = normalizeStream(stream);
  const listeners = listenersByStream.get(normalizedStream);
  if (!listeners || !listeners.size) return event;
  Array.from(listeners).forEach((listener) => {
    try {
      listener(event);
    } catch (_error) {}
  });
  return event;
}
