import { WebSocketServer } from 'ws';
import { subscribeWorkbookEvents } from '../imports/api/sheets/events/events-bus.js';
import { subscribeServerEvents } from './ws-events.js';
import { authenticateAccessToken, isAppAuthEnabled } from '../imports/api/auth/index.js';
import { getPublicAppBaseUrl } from '../lib/service-defaults.js';
import { canUserAccessSheetDocument } from '../imports/api/sheets/index.js';
import { logOperationalEvent } from '../lib/operational-log.js';

const workbookDeliverySequenceByDocument = new Map();

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function safeJsonParse(text) {
  try {
    return JSON.parse(String(text || ''));
  } catch (error) {
    return null;
  }
}

function nextWorkbookDeliverySequence(sheetDocumentId) {
  const key = String(sheetDocumentId || '');
  if (!key) return 0;
  const nextValue = Number(workbookDeliverySequenceByDocument.get(key) || 0) + 1;
  workbookDeliverySequenceByDocument.set(key, nextValue);
  return nextValue;
}

function buildEnvelope(event) {
  const source = event && typeof event === 'object' ? event : {};
  const sheetDocumentId = String(source.sheetDocumentId || '');
  const publisherSequence = Number(source.sequence || 0);
  const sequence = nextWorkbookDeliverySequence(sheetDocumentId);
  const deliveryEvent = {
    ...source,
    ...(publisherSequence > 0 ? { publisherSequence } : {}),
    sequence,
  };
  return JSON.stringify({
    type: 'workbook.event',
    sheetDocumentId,
    sequence,
    event: deliveryEvent,
  });
}

function buildServerEventEnvelope(event) {
  return JSON.stringify({
    type: 'server.event',
    event,
  });
}

function normalizeUserId(value) {
  return String(value || '').trim();
}

function getSocketIp(request, socket) {
  const forwarded = String(
    request?.headers?.['cf-connecting-ip'] || request?.headers?.['x-forwarded-for'] || '',
  )
    .split(',')[0]
    .trim();
  if (forwarded) return forwarded;
  return String(socket?._socket?.remoteAddress || socket?.remoteAddress || '').trim();
}

export function setupWorkbookWebSocketServer(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    let pathname = '';
    try {
      const requestUrl = new URL(
        String(request && request.url ? request.url : '/'),
        getPublicAppBaseUrl(),
      );
      pathname = requestUrl.pathname;
    } catch (_error) {
      pathname = '';
    }
    if (pathname !== '/ws') return;
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((client) => {
      if (!client || client.readyState !== 1) return;
      try {
        client.send(
          JSON.stringify({
            type: 'ws.heartbeat',
            timestamp: Date.now(),
          }),
        );
      } catch (error) {}
    });
  }, 15000);
  unrefTimer(heartbeatInterval);

  const unsubscribe = subscribeWorkbookEvents((event) => {
    const payload = buildEnvelope(event);
    wss.clients.forEach((client) => {
      if (!client || client.readyState !== 1) return;
      const subscriptions = client.__metacellsSubscriptions;
      if (
        subscriptions &&
        subscriptions.size > 0 &&
        !subscriptions.has(String(event.sheetDocumentId || ''))
      ) {
        return;
      }
      try {
        client.send(payload);
      } catch (error) {}
    });
  });
  const unsubscribeServerEvents = subscribeServerEvents((event) => {
    const payload = buildServerEventEnvelope(event);
    wss.clients.forEach((client) => {
      if (!client || client.readyState !== 1) return;
      if (isAppAuthEnabled() && String(event.scope || '') === 'sheets') {
        const eventOwnerUserId = normalizeUserId(
          event &&
            event.payload &&
            typeof event.payload === 'object'
            ? event.payload.ownerUserId
            : '',
        );
        if (!eventOwnerUserId) return;
        if (normalizeUserId(client.__metacellsAuthUserId) !== eventOwnerUserId) {
          return;
        }
      }
      try {
        client.send(payload);
      } catch (_error) {}
    });
  });

  wss.on('connection', async (socket, request) => {
    if (isAppAuthEnabled()) {
      try {
        const requestUrl = new URL(
          String(request && request.url ? request.url : '/ws'),
          getPublicAppBaseUrl(),
        );
        const accessToken = String(
          requestUrl.searchParams.get('access_token') || '',
        ).trim();
        if (!accessToken) {
          logOperationalEvent('warn', 'websocket', 'auth.rejected', {
            reason: 'missing_access_token',
            ip: getSocketIp(request, socket),
          });
          socket.close(4401, 'Unauthorized');
          return;
        }
        const authenticated = await authenticateAccessToken(accessToken);
        socket.__metacellsAuthUser = authenticated.user;
        socket.__metacellsAuthUserId = normalizeUserId(
          authenticated && authenticated.user ? authenticated.user.id : '',
        );
      } catch (_error) {
        logOperationalEvent('warn', 'websocket', 'auth.rejected', {
          reason: 'invalid_access_token',
          ip: getSocketIp(request, socket),
        });
        socket.close(4401, 'Unauthorized');
        return;
      }
    }

    socket.__metacellsSubscriptions = new Set();
    socket.__metacellsAckByDocument = new Map();
    try {
      socket.send(
        JSON.stringify({
          type: 'ws.ready',
        }),
      );
    } catch (error) {}
    logOperationalEvent('info', 'websocket', 'connected', {
      ip: getSocketIp(request, socket),
      clientCount: Number(wss.clients?.size || 0),
      authenticated: isAppAuthEnabled() ? true : false,
      userId: normalizeUserId(socket.__metacellsAuthUserId),
    });

    socket.on('message', (message) => {
      const payload = safeJsonParse(message);
      if (!payload || typeof payload !== 'object') return;
      const action = String(payload.type || '');
      const sheetDocumentId = String(payload.sheetDocumentId || '');
      if (action === 'workbook.ack') {
        if (!sheetDocumentId) return;
        const sequence = Number(payload.sequence || 0);
        if (!Number.isFinite(sequence) || sequence <= 0) return;
        const previous = Number(
          socket.__metacellsAckByDocument.get(sheetDocumentId) || 0,
        );
        if (sequence > previous) {
          socket.__metacellsAckByDocument.set(sheetDocumentId, sequence);
        }
        return;
      }
      if (!sheetDocumentId) return;
      if (action === 'workbook.subscribe') {
        if (isAppAuthEnabled()) {
          void (async () => {
            const allowed = await canUserAccessSheetDocument(
              sheetDocumentId,
              socket.__metacellsAuthUserId,
            );
            if (allowed) {
              socket.__metacellsSubscriptions.add(sheetDocumentId);
              return;
            }
            socket.__metacellsSubscriptions.delete(sheetDocumentId);
          })();
          return;
        }
        socket.__metacellsSubscriptions.add(sheetDocumentId);
        return;
      }
      if (action === 'workbook.unsubscribe') {
        socket.__metacellsSubscriptions.delete(sheetDocumentId);
      }
    });
    socket.on('close', (code, reason) => {
      logOperationalEvent('info', 'websocket', 'disconnected', {
        code: Number(code || 0),
        reason: String(reason || ''),
        userId: normalizeUserId(socket.__metacellsAuthUserId),
        subscriptions: Number(socket.__metacellsSubscriptions?.size || 0),
        clientCount: Math.max(0, Number(wss.clients?.size || 1) - 1),
      });
    });
  });

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
    unsubscribe();
    unsubscribeServerEvents();
  });

  return wss;
}

export const __testing = {
  buildEnvelope,
  resetWorkbookDeliverySequences() {
    workbookDeliverySequenceByDocument.clear();
  },
};
