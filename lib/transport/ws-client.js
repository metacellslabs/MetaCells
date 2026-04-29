import {
  fetchAppAuthConfig,
  getConfiguredAppApiOrigin,
  getStoredAccessToken,
  readCachedAppAuthConfig,
} from '../auth-client.js';

let sharedSocket = null;
let reconnectTimer = null;
let listeners = new Set();
let statusListeners = new Set();
let subscriptions = new Set();
let explicitlyClosed = false;
let socketState = 'disconnected';
let lastServerMessageAt = 0;
let heartbeatWatchdogTimer = null;
let connectAttemptTimer = null;
let lastEventSequenceByDocument = new Map();
let lastAckedSequenceByDocument = new Map();
let serverEventListeners = new Set();
let inFlightAppAuthConfigLoad = null;

function getReadyStateCode() {
  return sharedSocket && typeof sharedSocket.readyState === 'number'
    ? sharedSocket.readyState
    : -1;
}

function getReadyStateState() {
  if (!sharedSocket || typeof WebSocket === 'undefined') return '';
  if (sharedSocket.readyState === WebSocket.OPEN) return 'connected';
  if (sharedSocket.readyState === WebSocket.CONNECTING) return 'connecting';
  if (sharedSocket.readyState === WebSocket.CLOSING) return 'reconnecting';
  if (sharedSocket.readyState === WebSocket.CLOSED) return 'disconnected';
  return '';
}

function buildStatusPayload() {
  const liveState = getReadyStateState();
  return {
    state: liveState || socketState,
    connected: (liveState || socketState) === 'connected',
    lastServerMessageAt,
  };
}

function notifyStatusListeners() {
  const payload = buildStatusPayload();
  statusListeners.forEach((listener) => {
    try {
      listener(payload);
    } catch (error) {}
  });
}

function setSocketState(nextState) {
  const normalized = String(nextState || 'disconnected');
  if (
    normalized === socketState &&
    !(normalized === 'connected' && !lastServerMessageAt)
  ) {
    return;
  }
  socketState = normalized;
  notifyStatusListeners();
}

function getSocketUrl() {
  if (typeof window === 'undefined') return '';
  const explicitUrl =
    window.__METACELLS_WS_URL__ && String(window.__METACELLS_WS_URL__ || '').trim();
  if (explicitUrl) return explicitUrl;

  const explicitOrigin =
    getConfiguredAppApiOrigin() ||
    (window.__METACELLS_API_ORIGIN__ &&
      String(window.__METACELLS_API_ORIGIN__ || '').trim().replace(/\/+$/, ''));
  if (explicitOrigin) {
    const protocol = explicitOrigin.startsWith('https:') ? 'wss:' : 'ws:';
    return explicitOrigin.replace(/^https?:/, protocol) + '/ws';
  }

  if (window.location) {
    const origin = String(window.location.origin || '').trim();
    if (/^https?:\/\//i.test(origin)) {
      return origin.replace(/^https?:/i, origin.startsWith('https:') ? 'wss:' : 'ws:') + '/ws';
    }
    const host = String(window.location.host || '').trim();
    if (host) {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return protocol + '//' + host + '/ws';
    }
  }

  if (typeof document !== 'undefined') {
    const baseUri = String(document.baseURI || '').trim();
    if (/^https?:\/\//i.test(baseUri)) {
      const url = new URL('/ws', baseUri);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      return String(url);
    }
  }
  return '';
}

function appendAccessToken(urlText) {
  var normalizedUrl = String(urlText || '').trim();
  if (!normalizedUrl) return normalizedUrl;
  var accessToken = String(getStoredAccessToken() || '').trim();
  if (!accessToken) return normalizedUrl;
  try {
    var url = new URL(normalizedUrl);
    url.searchParams.set('access_token', accessToken);
    return String(url);
  } catch (error) {
    return normalizedUrl;
  }
}

function hasActiveSocketDemand() {
  return (
    listeners.size > 0 ||
    statusListeners.size > 0 ||
    serverEventListeners.size > 0 ||
    subscriptions.size > 0
  );
}

function ensureClientAuthConfigLoaded() {
  if (typeof window === 'undefined') return;
  if (readCachedAppAuthConfig() || inFlightAppAuthConfigLoad) return;
  inFlightAppAuthConfigLoad = fetchAppAuthConfig()
    .catch(() => null)
    .finally(() => {
      inFlightAppAuthConfigLoad = null;
      if (!sharedSocket && !explicitlyClosed && hasActiveSocketDemand()) {
        ensureWorkbookEventSocket();
      }
    });
}

function shouldWaitForAccessToken() {
  var accessToken = String(getStoredAccessToken() || '').trim();
  if (accessToken) return false;
  var authConfig = readCachedAppAuthConfig();
  if (authConfig && authConfig.enabled !== true) return false;
  ensureClientAuthConfigLoaded();
  return true;
}

function notifyListeners(message) {
  listeners.forEach((listener) => {
    try {
      listener(message);
    } catch (error) {}
  });
}

function notifyServerEventListeners(message) {
  serverEventListeners.forEach((listener) => {
    try {
      listener(message);
    } catch (error) {}
  });
}

function shouldDeliverMessage(message) {
  const payload = message && typeof message === 'object' ? message : {};
  if (String(payload.type || '') !== 'workbook.event') return true;
  const sheetDocumentId = String(payload.sheetDocumentId || '');
  const sequence = Number(
    payload.sequence || (payload.event && payload.event.sequence) || 0,
  );
  if (!sheetDocumentId || !Number.isFinite(sequence) || sequence <= 0) {
    return true;
  }
  const lastSequence = Number(lastEventSequenceByDocument.get(sheetDocumentId) || 0);
  if (sequence <= lastSequence) return false;
  lastEventSequenceByDocument.set(sheetDocumentId, sequence);
  return true;
}

function markServerMessageReceived() {
  lastServerMessageAt = Date.now();
  if (socketState !== 'connected') {
    setSocketState('connected');
    return;
  }
  notifyStatusListeners();
}

function sendJson(payload) {
  if (!sharedSocket || sharedSocket.readyState !== WebSocket.OPEN) return false;
  try {
    sharedSocket.send(JSON.stringify(payload));
    return true;
  } catch (error) {
    return false;
  }
}

function sendWorkbookAck(sheetDocumentId, sequence) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '');
  const normalizedSequence = Number(sequence || 0);
  if (!normalizedSheetDocumentId) return false;
  if (!Number.isFinite(normalizedSequence) || normalizedSequence <= 0) return false;
  const previous = Number(lastAckedSequenceByDocument.get(normalizedSheetDocumentId) || 0);
  if (normalizedSequence <= previous) return false;
  const sent = sendJson({
    type: 'workbook.ack',
    sheetDocumentId: normalizedSheetDocumentId,
    sequence: normalizedSequence,
  });
  if (sent) {
    lastAckedSequenceByDocument.set(normalizedSheetDocumentId, normalizedSequence);
  }
  return sent;
}

function resubscribeAll() {
  subscriptions.forEach((sheetDocumentId) => {
    sendJson({
      type: 'workbook.subscribe',
      sheetDocumentId,
    });
  });
}

function scheduleReconnect() {
  if (explicitlyClosed || reconnectTimer || typeof window === 'undefined') return;
  setSocketState('reconnecting');
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    ensureWorkbookEventSocket();
  }, 1000);
}

function clearHeartbeatWatchdog() {
  if (heartbeatWatchdogTimer && typeof window !== 'undefined') {
    window.clearInterval(heartbeatWatchdogTimer);
    heartbeatWatchdogTimer = null;
  }
}

function clearConnectAttemptTimer() {
  if (connectAttemptTimer && typeof window !== 'undefined') {
    window.clearTimeout(connectAttemptTimer);
    connectAttemptTimer = null;
  }
}

function ensureHeartbeatWatchdog() {
  if (heartbeatWatchdogTimer || typeof window === 'undefined') return;
  heartbeatWatchdogTimer = window.setInterval(() => {
    if (!sharedSocket || sharedSocket.readyState !== WebSocket.OPEN) return;
    if (!lastServerMessageAt) return;
    if (Date.now() - lastServerMessageAt <= 30000) return;
    try {
      sharedSocket.close();
    } catch (error) {}
  }, 5000);
}

function ensureConnectAttemptTimer(socket) {
  if (typeof window === 'undefined') return;
  clearConnectAttemptTimer();
  connectAttemptTimer = window.setTimeout(() => {
    if (!socket || socket !== sharedSocket) return;
    if (typeof WebSocket !== 'undefined' && socket.readyState === WebSocket.CONNECTING) {
      try {
        socket.close();
      } catch (error) {}
      setSocketState('reconnecting');
    }
  }, 5000);
}

export function ensureWorkbookEventSocket() {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
    return null;
  }
  explicitlyClosed = false;
  if (shouldWaitForAccessToken()) {
    setSocketState('disconnected');
    return null;
  }
  if (
    sharedSocket &&
    (sharedSocket.readyState === WebSocket.OPEN ||
      sharedSocket.readyState === WebSocket.CONNECTING)
  ) {
    return sharedSocket;
  }

  setSocketState('connecting');
  sharedSocket = new WebSocket(appendAccessToken(getSocketUrl()));
  ensureConnectAttemptTimer(sharedSocket);
  sharedSocket.addEventListener('open', () => {
    clearConnectAttemptTimer();
    lastServerMessageAt = Date.now();
    setSocketState('connected');
    resubscribeAll();
    ensureHeartbeatWatchdog();
  });
  sharedSocket.addEventListener('message', (event) => {
    const data = event && typeof event.data === 'string' ? event.data : '';
    if (!data) return;
    try {
      const parsed = JSON.parse(data);
      if (parsed && (parsed.type === 'ws.ready' || parsed.type === 'ws.heartbeat')) {
        markServerMessageReceived();
        return;
      }
      markServerMessageReceived();
      if (parsed && parsed.type === 'server.event') {
        notifyServerEventListeners(parsed);
        return;
      }
      if (!shouldDeliverMessage(parsed)) return;
      if (parsed && parsed.type === 'workbook.event') {
        sendWorkbookAck(parsed.sheetDocumentId, parsed.sequence);
      }
      notifyListeners(parsed);
    } catch (error) {}
  });
  sharedSocket.addEventListener('close', () => {
    clearConnectAttemptTimer();
    sharedSocket = null;
    lastServerMessageAt = 0;
    clearHeartbeatWatchdog();
    scheduleReconnect();
  });
  sharedSocket.addEventListener('error', () => {
    if (socketState === 'connecting') {
      setSocketState('reconnecting');
    }
  });
  return sharedSocket;
}

export function subscribeWorkbookEvents(listener) {
  if (typeof listener !== 'function') return function () {};
  listeners.add(listener);
  ensureWorkbookEventSocket();
  return function () {
    listeners.delete(listener);
  };
}

export function subscribeWorkbookSocketStatus(listener) {
  if (typeof listener !== 'function') return function () {};
  statusListeners.add(listener);
  listener(buildStatusPayload());
  ensureWorkbookEventSocket();
  return function () {
    statusListeners.delete(listener);
  };
}

export function subscribeServerEvents(listener) {
  if (typeof listener !== 'function') return function () {};
  serverEventListeners.add(listener);
  ensureWorkbookEventSocket();
  return function () {
    serverEventListeners.delete(listener);
  };
}

export function subscribeWorkbookDocument(sheetDocumentId) {
  const normalized = String(sheetDocumentId || '');
  if (!normalized) return function () {};
  subscriptions.add(normalized);
  ensureWorkbookEventSocket();
  sendJson({
    type: 'workbook.subscribe',
    sheetDocumentId: normalized,
  });
  return function () {
    subscriptions.delete(normalized);
    sendJson({
      type: 'workbook.unsubscribe',
      sheetDocumentId: normalized,
    });
  };
}

export function getWorkbookSocketDebugSnapshot() {
  const sequenceByDocument = {};
  lastEventSequenceByDocument.forEach((value, key) => {
    sequenceByDocument[String(key || '')] = Number(value || 0);
  });
  const ackedSequenceByDocument = {};
  lastAckedSequenceByDocument.forEach((value, key) => {
    ackedSequenceByDocument[String(key || '')] = Number(value || 0);
  });
  return {
    state: String((getReadyStateState() || socketState || 'disconnected')).trim(),
    readyStateCode: getReadyStateCode(),
    url: String(appendAccessToken(getSocketUrl()) || ''),
    explicitlyClosed: explicitlyClosed === true,
    connected: (getReadyStateState() || socketState) === 'connected',
    reconnectScheduled: !!reconnectTimer,
    heartbeatWatchdogActive: !!heartbeatWatchdogTimer,
    connectAttemptPending: !!connectAttemptTimer,
    lastServerMessageAt: Number(lastServerMessageAt || 0),
    subscriptions: Array.from(subscriptions).map((sheetDocumentId) =>
      String(sheetDocumentId || ''),
    ),
    listenerCounts: {
      workbook: listeners.size,
      status: statusListeners.size,
      server: serverEventListeners.size,
    },
    bufferedAmount:
      sharedSocket && Number.isFinite(sharedSocket.bufferedAmount)
        ? Number(sharedSocket.bufferedAmount || 0)
        : 0,
    lastEventSequenceByDocument: sequenceByDocument,
    lastAckedSequenceByDocument: ackedSequenceByDocument,
  };
}

export function closeWorkbookEventSocket() {
  explicitlyClosed = true;
  if (reconnectTimer && typeof window !== 'undefined') {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  clearConnectAttemptTimer();
  clearHeartbeatWatchdog();
  if (sharedSocket) {
    try {
      sharedSocket.close();
    } catch (error) {}
    sharedSocket = null;
  }
  lastServerMessageAt = 0;
  lastEventSequenceByDocument = new Map();
  lastAckedSequenceByDocument = new Map();
  serverEventListeners = new Set();
  setSocketState('disconnected');
}

export const __testing = {
  reset() {
    closeWorkbookEventSocket();
    inFlightAppAuthConfigLoad = null;
    subscriptions = new Set();
    listeners = new Set();
    statusListeners = new Set();
  },
};
