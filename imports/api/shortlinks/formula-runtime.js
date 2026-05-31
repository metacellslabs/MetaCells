import { getShortenerSettings } from '../settings/index.js';
import { isRuntimeInvocationPending } from '../../lib/cell-state.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function encodePathSegment(value) {
  return encodeURIComponent(String(value == null ? '' : value).trim());
}

function buildBearerHeaders(token) {
  const normalizedToken = normalizeText(token);
  return normalizedToken
    ? {
        authorization: `Bearer ${normalizedToken}`,
      }
    : {};
}

function buildShortenerKey(sheetDocumentId, activeSheetId, rootCellId) {
  const workbookId = normalizeText(sheetDocumentId);
  const sheetId = normalizeText(activeSheetId);
  const cellId = normalizeText(rootCellId).toUpperCase();
  if (!workbookId || !sheetId || !cellId) return '';
  return `${workbookId}:${sheetId}:${cellId}`;
}

function extractShortlinkCode(value) {
  const raw = normalizeText(value);
  if (!raw) {
    throw new Error('STATS: shortlink is required');
  }
  if (/^[A-Za-z]{7}$/.test(raw)) {
    return raw;
  }
  let parsed = null;
  try {
    parsed = new URL(
      raw.startsWith('http://') || raw.startsWith('https://')
        ? raw
        : `https://${raw}`,
    );
  } catch (_error) {
    throw new Error('STATS: invalid shortlink');
  }
  const segments = String(parsed.pathname || '')
    .split('/')
    .filter(Boolean);
  const candidate = normalizeText(segments[segments.length - 1]);
  if (!/^[A-Za-z]{7}$/.test(candidate)) {
    throw new Error('STATS: invalid shortlink');
  }
  return candidate;
}

async function parseJsonResponse(response, fallbackMessage) {
  const text = await response.text();
  const raw = normalizeText(text);
  let payload = null;
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch (_error) {
      payload = null;
    }
  }
  if (!response.ok) {
    const message =
      normalizeText(payload && payload.error) ||
      normalizeText(response.statusText) ||
      normalizeText(fallbackMessage) ||
      'Request failed';
    throw new Error(message);
  }
  return asPlainObject(payload);
}

async function resolveEffectiveShortenerSettings(input) {
  const source = asPlainObject(input);
  if (normalizeText(source.apiBaseUrl)) {
    return {
      apiBaseUrl: normalizeText(source.apiBaseUrl),
      token: normalizeText(source.apiToken || source.token),
    };
  }
  return getShortenerSettings();
}

export async function resolveShortlinkFormulaInvocation(input) {
  const source = asPlainObject(input);
  const settings = await resolveEffectiveShortenerSettings(source);
  const apiBaseUrl = normalizeText(settings && settings.apiBaseUrl);
  const token = normalizeText(settings && settings.token);

  if (!apiBaseUrl) {
    throw new Error('Shortener service is not configured');
  }

  const baseUrl = apiBaseUrl.replace(/\/+$/, '');
  const kind = normalizeText(source.kind).toLowerCase();

  if (kind === 'shorten') {
    const targetUrl = normalizeText(source.url);
    if (!targetUrl) {
      throw new Error('SHORT: url is required');
    }
    const response = await fetch(`${baseUrl}/api/links`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...buildBearerHeaders(token),
      },
      body: JSON.stringify({
        url: targetUrl,
        key:
          normalizeText(source.key) ||
          buildShortenerKey(
            source.sheetDocumentId,
            source.activeSheetId,
            source.rootCellId,
          ),
      }),
    });
    const payload = await parseJsonResponse(
      response,
      'Failed to create shortlink',
    );
    return {
      pending: false,
      computedValue: normalizeText(payload.shortUrl),
      displayValue: normalizeText(payload.shortUrl),
      record: payload,
    };
  }

  if (kind === 'stats') {
    const code = extractShortlinkCode(source.shortlink);
    const response = await fetch(
      `${baseUrl}/api/links/${encodePathSegment(code)}/stats`,
      {
        method: 'GET',
        headers: {
          ...buildBearerHeaders(token),
        },
      },
    );
    const payload = await parseJsonResponse(
      response,
      'Failed to load shortlink stats',
    );
    const totalClicks = Number(payload.totalClicks) || 0;
    return {
      pending: false,
      computedValue: totalClicks,
      displayValue: String(totalClicks),
      record: payload,
    };
  }

  throw new Error(`Unsupported shortlink formula invocation kind: ${kind || 'unknown'}`);
}

export function applyShortlinkFormulaRuntimeMeta(result, runtimeMeta) {
  const output = asPlainObject(result);
  const target = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!target) return output;

  if (Object.prototype.hasOwnProperty.call(output, 'displayValue')) {
    target.displayValue = normalizeText(output.displayValue);
  }

  if (isRuntimeInvocationPending(output)) {
    const previous = asPlainObject(target.shortlinkFormulaInvocation);
    target.shortlinkFormulaInvocation = {
      ...previous,
      pending: true,
      kind: normalizeText(output.kind) || normalizeText(previous.kind),
      statusText:
        normalizeText(output.displayValue) ||
        normalizeText(previous.statusText),
    };
  } else if (Object.prototype.hasOwnProperty.call(target, 'shortlinkFormulaInvocation')) {
    delete target.shortlinkFormulaInvocation;
  }

  return output;
}
