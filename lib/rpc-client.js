import { getMethodHandler } from './rpc.js';
import { fetchWithAppAuth } from './auth-client.js';
import { debugLog } from '../imports/lib/debug-log.js';

const RPC_RETRYABLE_STATUS_CODES = new Set([502, 503, 504]);
const RPC_INITIAL_RETRY_DELAY_MS = 250;
const RPC_MAX_RETRY_DELAY_MS = 2000;

function stringifyRpcErrorDetails(details) {
  if (!details || typeof details !== 'object') return '';
  try {
    return JSON.stringify(details);
  } catch (_error) {
    return '';
  }
}

function buildRpcErrorMessage(method, statusCode, payload, fallbackMessage) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const errorType = String(body.errorType || '').trim();
  const errorMessage = String(body.error || fallbackMessage || 'RPC request failed');
  const detailsText = stringifyRpcErrorDetails(body.details);
  let message = `RPC ${String(method || '')} failed`;
  if (statusCode) {
    message += ` [${String(statusCode)}]`;
  }
  if (errorType) {
    message += ` ${errorType}`;
  }
  if (errorMessage) {
    message += `: ${errorMessage}`;
  }
  if (detailsText) {
    message += ` | details=${detailsText}`;
  }
  return message;
}

function isRetryableNetworkError(error) {
  if (!error) return false;
  const message = String(error && error.message ? error.message : error).toLowerCase();
  return (
    error instanceof TypeError ||
    message.includes('fetch failed') ||
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed')
  );
}

function shouldRetryRpcFailure(error) {
  if (!error || typeof window === 'undefined') return false;
  if (isRetryableNetworkError(error)) return true;
  const statusCode = Number(error.statusCode || 0);
  const errorType = String(error.error || '').trim().toLowerCase();
  return (
    RPC_RETRYABLE_STATUS_CODES.has(statusCode) ||
    errorType === 'server-unavailable'
  );
}

function delay(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function performRpcFetch(method, params) {
  const res = await fetchWithAppAuth('/api/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });

  let data = null;
  try {
    data = await res.json();
  } catch (_error) {
    data = null;
  }

  if (!res.ok || (data && data.error)) {
    const payload = data && typeof data === 'object' ? data : {};
    const err = new Error(
      buildRpcErrorMessage(method, res.status, payload, res.statusText),
    );
    err.reason = payload.error || res.statusText || 'RPC request failed';
    if (payload.errorType) err.error = payload.errorType;
    if (payload.details && typeof payload.details === 'object') {
      err.details = payload.details;
    }
    if (payload.statusCode) {
      err.statusCode = payload.statusCode;
    } else {
      err.statusCode = res.status;
    }
    err.method = String(method || '');
    throw err;
  }

  return data ? data.result : null;
}

export async function rpc(method, ...params) {
  // On the server (Node.js), call the handler directly to avoid
  // fetch() failing with relative URLs (Node.js fetch requires absolute URLs)
  if (typeof window === 'undefined') {
    const handler = getMethodHandler(method);
    if (handler) {
      const result = await handler(...params);
      return result !== undefined ? result : null;
    }
  }

  if (String(method || '') === 'sheets.computeGrid') {
    debugLog('rpcTraceComputeGrid', '[rpc trace] sheets.computeGrid params', params);
    try {
      console.trace('[rpc trace] sheets.computeGrid caller');
    } catch (_error) {}
  }

  let attempt = 0;
  let retryDelayMs = RPC_INITIAL_RETRY_DELAY_MS;
  for (;;) {
    try {
      return await performRpcFetch(method, params);
    } catch (error) {
      attempt += 1;
      if (!shouldRetryRpcFailure(error)) {
        throw error;
      }
      await delay(retryDelayMs);
      retryDelayMs = Math.min(RPC_MAX_RETRY_DELAY_MS, retryDelayMs * 2);
    }
  }
}
