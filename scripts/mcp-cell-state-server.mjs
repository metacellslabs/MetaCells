import '../lib/load-env.js';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {
  buildLocalServiceBaseUrl,
  getConfiguredPort,
  normalizeBaseUrl,
} from '../lib/service-defaults.js';
import {
  buildWorkbookTargetUrl,
  captureWorkbookDebugSnapshot,
} from './workbook-debug-core.mjs';

const SERVER_NAME = 'metacells-cell-state-mcp';
const SERVER_VERSION = '0.3.2';
const GET_CELL_STATE_TOOL_NAME = 'get_cell_state';
const STATUS_TOOL_NAME = 'get_cell_state_mcp_status';
const DEFAULT_LOCAL_DEBUG_PORTS = [3401, 3400];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const AUTH_SESSION_JSON_ENV_NAME = 'METACELLS_CELL_STATE_AUTH_SESSION_JSON';
const AUTH_SESSION_FILE_ENV_NAME = 'METACELLS_CELL_STATE_AUTH_SESSION_FILE';
const BROWSER_PROFILE_DIR_ENV_NAME = 'METACELLS_CELL_STATE_BROWSER_PROFILE_DIR';
const DEBUG_AUTH_TOKEN_ENV_NAME = 'METACELLS_CELL_STATE_DEBUG_AUTH_TOKEN';
const DEBUG_AUTH_TOKEN_FILE_ENV_NAME = 'METACELLS_CELL_STATE_DEBUG_AUTH_TOKEN_FILE';
const DEBUG_AUTH_EMAIL_ENV_NAME = 'METACELLS_CELL_STATE_DEBUG_AUTH_EMAIL';
const SERVER_DEBUG_AUTH_TOKEN_ENV_NAME = 'METACELLS_DEBUG_AUTH_TOKEN';
const DEFAULT_DEBUG_AUTH_EMAIL = 'zentelechia@gmail.com';

let outputFraming = 'content-length';

function writeMessage(message) {
  const body = JSON.stringify(message);
  if (outputFraming === 'json-lines') {
    process.stdout.write(`${body}\n`);
    return;
  }
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
}

function sendResult(id, result) {
  writeMessage({
    jsonrpc: '2.0',
    id,
    result,
  });
}

function sendError(id, code, message, data) {
  writeMessage({
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(typeof data === 'undefined' ? {} : { data }),
    },
  });
}

function buildToolResult(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    isError,
  };
}

function getCellStateToolDefinition() {
  return {
    name: GET_CELL_STATE_TOOL_NAME,
    description:
      'Open a MetaCells workbook in Puppeteer and return only the requested cell plus its upstream and downstream dependency state. If the URL uses a stale local port, the MCP server rewrites it to the reachable local app server.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full workbook URL, for example http://127.0.0.1:3401/metacell/<sheetId>/sheet-1.',
        },
        sheet_id: {
          type: 'string',
          description: 'Workbook/sheet document id. Use when url is not provided.',
        },
        base_url: {
          type: 'string',
          description:
            'Optional app base URL override. Defaults to METACELLS_DEBUG_BASE_URL, PORT, 3401, then 3400.',
        },
        cell_address: {
          type: 'string',
          description: 'Spreadsheet cell address such as C15.',
        },
        tab_id: {
          type: 'string',
          description: 'Optional tab id to switch to after the page loads.',
        },
        wait_ms: {
          type: 'integer',
          minimum: 0,
          description: 'Extra settle delay after debug globals are ready. Default 1500.',
        },
        timeout_ms: {
          type: 'integer',
          minimum: 1000,
          description: 'Navigation and debug timeout in milliseconds. Default 30000.',
        },
        include_workbook_snapshot: {
          type: 'boolean',
          description: 'Deprecated and ignored. Responses are scoped to the requested cell.',
        },
        headless: {
          type: 'boolean',
          description: 'Run Chromium headless. Default true.',
        },
      },
      required: ['cell_address'],
      additionalProperties: false,
    },
  };
}

function getStatusToolDefinition() {
  return {
    name: STATUS_TOOL_NAME,
    description:
      'Return the local MetaCells app URLs this MCP server can reach and the default URL it will use for sheet_id-based calls.',
    inputSchema: {
      type: 'object',
      properties: {
        base_url: {
          type: 'string',
          description: 'Optional app base URL override to test first.',
        },
      },
      additionalProperties: false,
    },
  };
}

function normalizeCellAddress(value) {
  const normalized = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]+[1-9][0-9]*$/.test(normalized)) {
    throw new Error('cell_address must look like C15.');
  }
  return normalized;
}

function normalizeOptionalString(value) {
  return String(value || '').trim();
}

function normalizeNonNegativeInteger(value, fallback) {
  if (typeof value === 'undefined' || value === null || value === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error('wait_ms must be a non-negative integer.');
  }
  return Math.trunc(parsed);
}

function normalizePositiveInteger(value, fallback) {
  if (typeof value === 'undefined' || value === null || value === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error('timeout_ms must be a positive integer.');
  }
  return Math.trunc(parsed);
}

function uniqueStrings(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const normalized = normalizeBaseUrl(value);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function isLoopbackUrl(value) {
  try {
    const parsed = new URL(value);
    return LOOPBACK_HOSTS.has(parsed.hostname);
  } catch (_error) {
    return false;
  }
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_error) {
    return false;
  }
}

function buildDebugBaseUrlCandidates(options = {}) {
  const explicitBaseUrl = normalizeOptionalString(options.baseUrl);
  const debugBaseUrl = normalizeOptionalString(process.env.METACELLS_DEBUG_BASE_URL);
  const configuredPort = getConfiguredPort('PORT', 0);
  const configuredBaseUrl =
    configuredPort > 0 ? buildLocalServiceBaseUrl(configuredPort) : '';
  const defaultBases = DEFAULT_LOCAL_DEBUG_PORTS.map((port) => buildLocalServiceBaseUrl(port));
  return uniqueStrings([explicitBaseUrl, debugBaseUrl, configuredBaseUrl, ...defaultBases]);
}

async function probeBaseUrl(baseUrl, timeoutMs = 1500) {
  return await new Promise((resolve) => {
    let parsed = null;
    try {
      parsed = new URL(baseUrl);
    } catch (_error) {
      resolve({
        baseUrl,
        reachable: false,
        status: 0,
        error: 'invalid_url',
      });
      return;
    }
    const client = parsed.protocol === 'https:' ? https : parsed.protocol === 'http:' ? http : null;
    if (!client) {
      resolve({
        baseUrl,
        reachable: false,
        status: 0,
        error: 'unsupported_protocol',
      });
      return;
    }
    const request = client.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
      },
      (response) => {
        response.resume();
        response.on('end', () => {
          const status = Number(response.statusCode || 0);
          const reachable = status >= 200 && status < 400;
          resolve({
            baseUrl,
            reachable,
            status,
            error: reachable ? '' : `http_status_${status || 'unknown'}`,
          });
        });
      },
    );
    request.on('timeout', () => {
      request.destroy(new Error('timeout'));
    });
    request.on('error', (error) => {
      resolve({
        baseUrl,
        reachable: false,
        status: 0,
        error: error instanceof Error ? error.message : String(error || 'unreachable'),
      });
    });
    request.end();
  });
}

async function inspectDebugBaseUrls(options = {}) {
  const candidates = buildDebugBaseUrlCandidates(options);
  const inspected = [];
  for (const baseUrl of candidates) {
    inspected.push(await probeBaseUrl(baseUrl));
  }
  return inspected;
}

async function pickReachableDebugBaseUrl(options = {}) {
  const inspected = await inspectDebugBaseUrls(options);
  const reachable = inspected.find((entry) => entry.reachable);
  return {
    baseUrl: reachable ? reachable.baseUrl : '',
    candidates: inspected,
  };
}

function replaceUrlOrigin(url, baseUrl) {
  const parsedUrl = new URL(url);
  const parsedBase = new URL(baseUrl);
  parsedUrl.protocol = parsedBase.protocol;
  parsedUrl.host = parsedBase.host;
  return parsedUrl.toString();
}

async function isReachableBaseUrl(baseUrl) {
  const result = await probeBaseUrl(baseUrl);
  return result.reachable === true;
}

function readAuthSessionJsonFromEnv() {
  const direct = normalizeOptionalString(process.env[AUTH_SESSION_JSON_ENV_NAME]);
  if (direct) return direct;
  const filePath = normalizeOptionalString(process.env[AUTH_SESSION_FILE_ENV_NAME]);
  if (!filePath) return '';
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (_error) {
    return '';
  }
}

function parseAuthSessionJson(value) {
  const raw = normalizeOptionalString(value);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function shouldRefreshAuthSession(session, nowMs = Date.now()) {
  if (!session || typeof session !== 'object') return false;
  if (!normalizeOptionalString(session.refreshToken)) return false;
  if (!normalizeOptionalString(session.accessToken)) return true;
  const expiresAt = normalizeOptionalString(session.expiresAt);
  if (!expiresAt) return false;
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return false;
  return expiresAtMs - nowMs <= 60_000;
}

async function refreshAuthSessionJsonForTarget(authSessionJson, targetUrl) {
  const session = parseAuthSessionJson(authSessionJson);
  if (!shouldRefreshAuthSession(session)) return authSessionJson;
  if (!isLoopbackUrl(targetUrl)) return authSessionJson;

  const refreshToken = normalizeOptionalString(session.refreshToken);
  const refreshUrl = new URL('/api/auth/refresh', targetUrl).toString();
  const response = await fetch(refreshUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ refreshToken }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    return authSessionJson;
  }
  const nextSession = {
    accessToken: normalizeOptionalString(payload.accessToken),
    refreshToken: normalizeOptionalString(payload.refreshToken) || refreshToken,
    expiresAt: normalizeOptionalString(payload.expiresAt),
    user: payload.user && typeof payload.user === 'object' ? { ...payload.user } : session.user || null,
  };
  if (!nextSession.accessToken) return authSessionJson;
  const nextSessionJson = JSON.stringify(nextSession);
  const filePath = normalizeOptionalString(process.env[AUTH_SESSION_FILE_ENV_NAME]);
  if (filePath && !process.env[AUTH_SESSION_JSON_ENV_NAME]) {
    try {
      fs.writeFileSync(filePath, `${JSON.stringify(nextSession, null, 2)}\n`, { mode: 0o600 });
    } catch (_error) {}
  }
  return nextSessionJson;
}

function readDebugAuthTokenFromEnv() {
  const filePath = normalizeOptionalString(process.env[DEBUG_AUTH_TOKEN_FILE_ENV_NAME]);
  if (filePath) {
    try {
      const token = normalizeOptionalString(fs.readFileSync(filePath, 'utf8'));
      if (token) return token;
    } catch (_error) {}
  }
  return (
    normalizeOptionalString(process.env[DEBUG_AUTH_TOKEN_ENV_NAME]) ||
    normalizeOptionalString(process.env[SERVER_DEBUG_AUTH_TOKEN_ENV_NAME])
  );
}

function readDebugAuthEmailFromEnv() {
  return normalizeOptionalString(process.env[DEBUG_AUTH_EMAIL_ENV_NAME]) || DEFAULT_DEBUG_AUTH_EMAIL;
}

function appendOneTimeTokenToUrl(targetUrl, token) {
  const normalizedToken = normalizeOptionalString(token);
  if (!normalizedToken) return targetUrl;
  const parsed = new URL(targetUrl);
  parsed.searchParams.set('one_time_token', normalizedToken);
  return parsed.toString();
}

async function issueDebugOneTimeTokenForTarget(targetUrl) {
  const debugAuthToken = readDebugAuthTokenFromEnv();
  if (!debugAuthToken) return null;
  const email = readDebugAuthEmailFromEnv();
  if (!email) return null;
  const tokenUrl = new URL('/api/auth/debug/one-time-token', targetUrl).toString();
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${debugAuthToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      `Debug auth token request failed for ${new URL(targetUrl).origin}: ${
        normalizeOptionalString(payload && (payload.error || payload.errorType)) ||
        response.statusText ||
        response.status
      }`,
    );
  }
  const token = normalizeOptionalString(payload && payload.token);
  if (!token) {
    throw new Error('Debug auth token response did not include a one-time token.');
  }
  return {
    token,
    email,
    expiresAt: normalizeOptionalString(payload && payload.expiresAt),
  };
}

async function resolveWorkbookTarget(args) {
  const rawUrl = normalizeOptionalString(args.url);
  const sheetId = normalizeOptionalString(args.sheet_id);
  const tabId = normalizeOptionalString(args.tab_id);
  const baseUrlOverride = normalizeOptionalString(args.base_url);
  const inspected = await pickReachableDebugBaseUrl({ baseUrl: baseUrlOverride });

  if (rawUrl) {
    if (!isHttpUrl(rawUrl)) {
      throw new Error('url must be an http(s) URL.');
    }
    const isLocalUrl = isLoopbackUrl(rawUrl);
    const rawUrlReachable = isLocalUrl
      ? await isReachableBaseUrl(new URL(rawUrl).origin)
      : false;
    if (rawUrlReachable || !isLocalUrl || !inspected.baseUrl) {
      return {
        url: rawUrl,
        baseUrl: inspected.baseUrl,
        resolvedFrom: rawUrlReachable ? 'url' : 'url_unverified',
        candidates: inspected.candidates,
      };
    }
    return {
      url: replaceUrlOrigin(rawUrl, inspected.baseUrl),
      baseUrl: inspected.baseUrl,
      resolvedFrom: 'rewritten_local_url',
      candidates: inspected.candidates,
    };
  }

  if (!sheetId) {
    throw new Error('Pass url or sheet_id.');
  }
  if (!inspected.baseUrl) {
    throw new Error(
      'No reachable local MetaCells app server found. Start `npm run local`, `npm run dev`, `npm run start`, or set METACELLS_DEBUG_BASE_URL.',
    );
  }
  return {
    url: buildWorkbookTargetUrl({
      baseUrl: inspected.baseUrl,
      sheetId,
      tabId,
    }),
    baseUrl: inspected.baseUrl,
    resolvedFrom: 'sheet_id',
    candidates: inspected.candidates,
  };
}

function pickClientCell(snapshot, cellAddress) {
  const entries = Array.isArray(snapshot?.cells?.client?.cells) ? snapshot.cells.client.cells : [];
  return (
    entries.find((entry) => String(entry?.address || '').toUpperCase() === cellAddress) ||
    entries.find((entry) => String(entry?.address || '').toUpperCase().endsWith(`!${cellAddress}`)) ||
    null
  );
}

function pickServerCell(snapshot, cellAddress) {
  const entries = Array.isArray(snapshot?.cells?.server?.cells) ? snapshot.cells.server.cells : [];
  return (
    entries.find((entry) => String(entry?.cellId || '').toUpperCase() === cellAddress) || null
  );
}

function pickDomCell(snapshot, cellAddress) {
  const entries = Array.isArray(snapshot?.cells?.dom) ? snapshot.cells.dom : [];
  return (
    entries.find((entry) => String(entry?.cellId || '').toUpperCase() === cellAddress) || null
  );
}

function normalizeCellIdList(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const normalized = String(value || '').trim().toUpperCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function parseDependencySignature(signature) {
  const raw = String(signature || '').trim();
  if (!raw) {
    return {
      cells: [],
      namedRefs: [],
      channelLabels: [],
      attachments: [],
    };
  }
  try {
    const parsed = JSON.parse(raw);
    const cells = Array.isArray(parsed?.cells)
      ? parsed.cells
          .map((item) => ({
            sheetId: normalizeOptionalString(item?.sheetId),
            cellId: normalizeOptionalString(item?.cellId).toUpperCase(),
            sourceVersion: Number(item?.sourceVersion || 0),
            computedVersion: Number(item?.computedVersion || 0),
            dependencyVersion: Number(item?.dependencyVersion || 0),
          }))
          .filter((item) => item.sheetId && item.cellId)
      : [];
    const attachments = Array.isArray(parsed?.attachments)
      ? parsed.attachments
          .map((item) => ({
            sheetId: normalizeOptionalString(item?.sheetId),
            cellId: normalizeOptionalString(item?.cellId).toUpperCase(),
            sourceVersion: Number(item?.sourceVersion || 0),
            computedVersion: Number(item?.computedVersion || 0),
          }))
          .filter((item) => item.sheetId && item.cellId)
      : [];
    return {
      cells,
      namedRefs: Array.isArray(parsed?.namedRefs)
        ? parsed.namedRefs.map((value) => String(value || '').trim()).filter(Boolean)
        : [],
      channelLabels: Array.isArray(parsed?.channelLabels)
        ? parsed.channelLabels.map((value) => String(value || '').trim()).filter(Boolean)
        : [],
      attachments,
    };
  } catch (_error) {
    return {
      cells: [],
      namedRefs: [],
      channelLabels: [],
      attachments: [],
      parseError: 'invalid_dependency_signature_json',
    };
  }
}

function buildDependencySummary(clientCell) {
  const upstreamCells = normalizeCellIdList(clientCell?.depsIn);
  const downstreamCells = normalizeCellIdList(clientCell?.depsOut);
  const signature = parseDependencySignature(clientCell?.dependencySignature);
  return {
    upstream: {
      cells: upstreamCells,
      signature,
    },
    downstream: {
      cells: downstreamCells,
    },
  };
}

async function runGetCellState(argumentsObject) {
  const args = argumentsObject && typeof argumentsObject === 'object' ? argumentsObject : {};
  const cellAddress = normalizeCellAddress(args.cell_address);
  const target = await resolveWorkbookTarget(args);
  const hasDebugAuthToken = !!readDebugAuthTokenFromEnv();
  const authSessionJson = await refreshAuthSessionJsonForTarget(
    hasDebugAuthToken ? '' : readAuthSessionJsonFromEnv(),
    target.url,
  );
  const debugAuth =
    authSessionJson ||
    (!hasDebugAuthToken && normalizeOptionalString(process.env[BROWSER_PROFILE_DIR_ENV_NAME]))
      ? null
      : await issueDebugOneTimeTokenForTarget(target.url);
  const captureUrl = debugAuth ? appendOneTimeTokenToUrl(target.url, debugAuth.token) : target.url;
  const snapshot = await captureWorkbookDebugSnapshot({
    url: captureUrl,
    tabId: normalizeOptionalString(args.tab_id),
    cells: [cellAddress],
    waitMs: normalizeNonNegativeInteger(args.wait_ms, 1500),
    timeoutMs: normalizePositiveInteger(args.timeout_ms, 30000),
    includeWorkbookSnapshot: false,
    headless: args.headless !== false,
    userDataDir: hasDebugAuthToken
      ? ''
      : normalizeOptionalString(process.env[BROWSER_PROFILE_DIR_ENV_NAME]),
    authSessionJson,
  });
  const clientCell = pickClientCell(snapshot, cellAddress);
  return {
    request: {
      url: normalizeOptionalString(args.url),
      sheet_id: normalizeOptionalString(args.sheet_id),
      base_url: normalizeOptionalString(args.base_url),
      cell_address: cellAddress,
      tab_id: normalizeOptionalString(args.tab_id),
    },
    target: {
      url: target.url,
      baseUrl: target.baseUrl,
      resolvedFrom: target.resolvedFrom,
      auth: debugAuth
        ? {
            mode: 'debug_one_time_token',
            email: debugAuth.email,
            expiresAt: debugAuth.expiresAt,
          }
        : authSessionJson
          ? { mode: 'auth_session' }
          : normalizeOptionalString(process.env[BROWSER_PROFILE_DIR_ENV_NAME])
            ? { mode: 'browser_profile' }
            : { mode: 'none' },
    },
    capturedAt: snapshot?.capturedAt || '',
    location: snapshot?.location || null,
    cell: {
      address: cellAddress,
      dom: pickDomCell(snapshot, cellAddress),
      client: clientCell,
      server: pickServerCell(snapshot, cellAddress),
      serverError: String(snapshot?.cells?.serverError || ''),
    },
    dependencies: buildDependencySummary(clientCell),
  };
}

async function runStatus(argumentsObject) {
  const args = argumentsObject && typeof argumentsObject === 'object' ? argumentsObject : {};
  const candidates = await inspectDebugBaseUrls({
    baseUrl: normalizeOptionalString(args.base_url),
  });
  const reachable = candidates.find((entry) => entry.reachable) || null;
  return {
    server: {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    environment: {
      METACELLS_DEBUG_BASE_URL: normalizeOptionalString(process.env.METACELLS_DEBUG_BASE_URL),
      PORT: normalizeOptionalString(process.env.PORT),
      METACELLS_DB_BACKEND: normalizeOptionalString(process.env.METACELLS_DB_BACKEND),
      DATABASE_URL: process.env.DATABASE_URL ? '<configured>' : '',
      [AUTH_SESSION_JSON_ENV_NAME]: process.env[AUTH_SESSION_JSON_ENV_NAME] ? '<configured>' : '',
      [AUTH_SESSION_FILE_ENV_NAME]: process.env[AUTH_SESSION_FILE_ENV_NAME] ? '<configured>' : '',
      [BROWSER_PROFILE_DIR_ENV_NAME]: process.env[BROWSER_PROFILE_DIR_ENV_NAME]
        ? '<configured>'
        : '',
      [DEBUG_AUTH_TOKEN_FILE_ENV_NAME]: process.env[DEBUG_AUTH_TOKEN_FILE_ENV_NAME]
        ? '<configured>'
        : '',
      [DEBUG_AUTH_TOKEN_ENV_NAME]: process.env[DEBUG_AUTH_TOKEN_ENV_NAME] ? '<configured>' : '',
      [SERVER_DEBUG_AUTH_TOKEN_ENV_NAME]: process.env[SERVER_DEBUG_AUTH_TOKEN_ENV_NAME]
        ? '<configured>'
        : '',
      [DEBUG_AUTH_EMAIL_ENV_NAME]: normalizeOptionalString(process.env[DEBUG_AUTH_EMAIL_ENV_NAME]),
    },
    selectedBaseUrl: reachable ? reachable.baseUrl : '',
    candidates,
  };
}

async function handleToolsCall(id, params) {
  const name = String(params?.name || '').trim();
  try {
    let payload = null;
    if (name === GET_CELL_STATE_TOOL_NAME) {
      payload = await runGetCellState(params?.arguments || {});
    } else if (name === STATUS_TOOL_NAME) {
      payload = await runStatus(params?.arguments || {});
    } else {
      sendError(id, -32602, `Unknown tool: ${name || '<empty>'}`);
      return;
    }
    sendResult(id, buildToolResult(payload, false));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'Tool call failed');
    sendResult(
      id,
      buildToolResult(
        {
          tool: name,
          error: message,
        },
        true,
      ),
    );
  }
}

async function handleRequest(message) {
  const id = Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : null;
  const method = String(message?.method || '');
  if (method === 'initialize') {
    sendResult(id, {
      protocolVersion: '2024-11-05',
      capabilities: {
        tools: {},
      },
      serverInfo: {
        name: SERVER_NAME,
        version: SERVER_VERSION,
      },
    });
    return;
  }
  if (method === 'ping') {
    sendResult(id, {});
    return;
  }
  if (method === 'tools/list') {
    sendResult(id, {
      tools: [getCellStateToolDefinition(), getStatusToolDefinition()],
    });
    return;
  }
  if (method === 'tools/call') {
    await handleToolsCall(id, message?.params || {});
    return;
  }
  if (method === 'resources/list') {
    sendResult(id, { resources: [] });
    return;
  }
  if (method === 'prompts/list') {
    sendResult(id, { prompts: [] });
    return;
  }
  if (method === 'notifications/initialized') {
    return;
  }
  sendError(id, -32601, `Method not found: ${method || '<empty>'}`);
}

let inputBuffer = Buffer.alloc(0);
let pendingRequests = 0;
let stdinEnded = false;
const launchParentPid = process.ppid;

function exitCleanly() {
  process.exit(0);
}

function exitWhenIdle() {
  if (stdinEnded && pendingRequests === 0) {
    process.exit(0);
  }
}

function dispatchMessage(message) {
  pendingRequests += 1;
  Promise.resolve(handleRequest(message))
    .catch((error) => {
      const id = Object.prototype.hasOwnProperty.call(message || {}, 'id') ? message.id : null;
      sendError(
        id,
        -32603,
        error instanceof Error ? error.message : String(error || 'Internal error'),
      );
    })
    .finally(() => {
      pendingRequests = Math.max(0, pendingRequests - 1);
      exitWhenIdle();
    });
}

function processContentLengthFrame(headerEnd) {
  const headerText = inputBuffer.slice(0, headerEnd).toString('utf8');
  const contentLengthMatch = headerText.match(/Content-Length:\s*(\d+)/i);
  if (!contentLengthMatch) {
    inputBuffer = Buffer.alloc(0);
    return false;
  }
  const contentLength = Number(contentLengthMatch[1]);
  const frameEnd = headerEnd + 4 + contentLength;
  if (inputBuffer.length < frameEnd) return false;
  const body = inputBuffer.slice(headerEnd + 4, frameEnd).toString('utf8');
  inputBuffer = inputBuffer.slice(frameEnd);
  let message = null;
  try {
    message = JSON.parse(body);
  } catch (error) {
    sendError(null, -32700, 'Parse error', {
      detail: error instanceof Error ? error.message : String(error || ''),
    });
    return true;
  }
  outputFraming = 'content-length';
  dispatchMessage(message);
  return true;
}

function processJsonLineFrame(lineEnd) {
  const body = inputBuffer.slice(0, lineEnd).toString('utf8').trim();
  inputBuffer = inputBuffer.slice(lineEnd + 1);
  if (!body) return true;
  let message = null;
  try {
    message = JSON.parse(body);
  } catch (error) {
    sendError(null, -32700, 'Parse error', {
      detail: error instanceof Error ? error.message : String(error || ''),
    });
    return true;
  }
  outputFraming = 'json-lines';
  dispatchMessage(message);
  return true;
}

function processBuffer() {
  while (true) {
    const headerEnd = inputBuffer.indexOf('\r\n\r\n');
    if (headerEnd !== -1 && !processContentLengthFrame(headerEnd)) return;
    if (headerEnd !== -1) continue;

    const lineEnd = inputBuffer.indexOf('\n');
    if (lineEnd === -1) return;
    processJsonLineFrame(lineEnd);
  }
}

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, Buffer.from(chunk)]);
  processBuffer();
});

process.stdin.on('end', () => {
  stdinEnded = true;
  exitWhenIdle();
});

process.on('SIGINT', exitCleanly);
process.on('SIGTERM', exitCleanly);

// Codex owns this MCP over stdio. If the parent process goes away without
// closing stdin, do not leave orphan MCP servers that keep a dead transport.
setInterval(() => {
  if (launchParentPid > 1 && process.ppid === 1) {
    process.exit(0);
  }
}, 5000).unref();

process.stdin.resume();
