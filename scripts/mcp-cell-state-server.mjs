import '../lib/load-env.js';
import { captureWorkbookDebugSnapshot } from './workbook-debug-core.mjs';

const SERVER_NAME = 'metacells-cell-state-mcp';
const SERVER_VERSION = '0.1.0';
const TOOL_NAME = 'get_cell_state';
const SECRET_ENV_NAME = 'METACELLS_CELL_STATE_MCP_SECRET';

function writeMessage(message) {
  const body = JSON.stringify(message);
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

function getToolDefinition() {
  return {
    name: TOOL_NAME,
    description:
      'Open a MetaCells workbook URL in Puppeteer and return DOM, client, and server debug state for one cell.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'Full workbook URL, for example http://127.0.0.1:3400/metacell/<sheetId>/sheet-1',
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
          description: 'Include the full workbook snapshot in the response.',
        },
        headless: {
          type: 'boolean',
          description: 'Run Chromium headless. Default true.',
        },
      },
      required: ['url', 'cell_address'],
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

function verifySecretConfigured() {
  const expected = String(process.env[SECRET_ENV_NAME] || '').trim();
  if (!expected) {
    throw new Error(`${SECRET_ENV_NAME} is not configured.`);
  }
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

async function runGetCellState(argumentsObject) {
  const args = argumentsObject && typeof argumentsObject === 'object' ? argumentsObject : {};
  verifySecretConfigured();
  const cellAddress = normalizeCellAddress(args.cell_address);
  const url = normalizeOptionalString(args.url);
  if (!url) {
    throw new Error('url is required.');
  }
  const snapshot = await captureWorkbookDebugSnapshot({
    url,
    tabId: normalizeOptionalString(args.tab_id),
    cells: [cellAddress],
    waitMs: normalizeNonNegativeInteger(args.wait_ms, 1500),
    timeoutMs: normalizePositiveInteger(args.timeout_ms, 30000),
    includeWorkbookSnapshot: args.include_workbook_snapshot === true,
    headless: args.headless !== false,
  });
  return {
    request: {
      url,
      cell_address: cellAddress,
      tab_id: normalizeOptionalString(args.tab_id),
    },
    capturedAt: snapshot?.capturedAt || '',
    location: snapshot?.location || null,
    workbook: snapshot?.workbook || null,
    sync: snapshot?.sync || null,
    websocket: snapshot?.websocket || null,
    cell: {
      address: cellAddress,
      dom: pickDomCell(snapshot, cellAddress),
      client: pickClientCell(snapshot, cellAddress),
      server: pickServerCell(snapshot, cellAddress),
      serverError: String(snapshot?.cells?.serverError || ''),
    },
    browserLogs: Array.isArray(snapshot?.browserLogs) ? snapshot.browserLogs : [],
  };
}

async function handleToolsCall(id, params) {
  const name = String(params?.name || '').trim();
  if (name !== TOOL_NAME) {
    sendError(id, -32602, `Unknown tool: ${name || '<empty>'}`);
    return;
  }
  try {
    const payload = await runGetCellState(params?.arguments || {});
    sendResult(id, buildToolResult(payload, false));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'Tool call failed');
    sendResult(
      id,
      buildToolResult(
        {
          tool: TOOL_NAME,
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
      tools: [getToolDefinition()],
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

function processBuffer() {
  while (true) {
    const headerEnd = inputBuffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;
    const headerText = inputBuffer.slice(0, headerEnd).toString('utf8');
    const contentLengthMatch = headerText.match(/Content-Length:\s*(\d+)/i);
    if (!contentLengthMatch) {
      inputBuffer = Buffer.alloc(0);
      return;
    }
    const contentLength = Number(contentLengthMatch[1]);
    const frameEnd = headerEnd + 4 + contentLength;
    if (inputBuffer.length < frameEnd) return;
    const body = inputBuffer.slice(headerEnd + 4, frameEnd).toString('utf8');
    inputBuffer = inputBuffer.slice(frameEnd);
    let message = null;
    try {
      message = JSON.parse(body);
    } catch (error) {
      sendError(null, -32700, 'Parse error', {
        detail: error instanceof Error ? error.message : String(error || ''),
      });
      continue;
    }
    Promise.resolve(handleRequest(message)).catch((error) => {
      const id = Object.prototype.hasOwnProperty.call(message || {}, 'id') ? message.id : null;
      sendError(
        id,
        -32603,
        error instanceof Error ? error.message : String(error || 'Internal error'),
      );
    });
  }
}

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, Buffer.from(chunk)]);
  processBuffer();
});

process.stdin.on('end', () => {
  process.exit(0);
});

process.stdin.resume();
