import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { debugLog } from '../imports/lib/debug-log.js';
import { getDefaultDebugBaseUrl } from '../lib/service-defaults.js';

function logProgress(message, payload) {
  if (payload && typeof payload === 'object') {
    debugLog('dslE2E', `[dsl] ${message}`, payload);
    return;
  }
  debugLog('dslE2E', `[dsl] ${message}`);
}

function parseArgs(argv) {
  const args = {
    baseUrl: getDefaultDebugBaseUrl(),
    url: '',
    sheetId: '',
    tabId: '',
    scriptPath: '',
    outputPath: '',
    waitMs: 1200,
    timeoutMs: 30000,
    headless: true,
    createTestSheet: true,
    keepAutoCreatedWorkbook: false,
    media: {
      files: [],
    },
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i] || '');
    const nextValue = i + 1 < argv.length ? String(argv[i + 1] || '') : '';
    if (token === '--base-url' && nextValue) {
      args.baseUrl = nextValue;
      i += 1;
      continue;
    }
    if (token === '--url' && nextValue) {
      args.url = nextValue;
      i += 1;
      continue;
    }
    if (token === '--sheet' && nextValue) {
      args.sheetId = nextValue;
      i += 1;
      continue;
    }
    if (token === '--tab' && nextValue) {
      args.tabId = nextValue;
      i += 1;
      continue;
    }
    if (token === '--script' && nextValue) {
      args.scriptPath = nextValue;
      i += 1;
      continue;
    }
    if (token === '--output' && nextValue) {
      args.outputPath = nextValue;
      i += 1;
      continue;
    }
    if (token === '--wait' && nextValue) {
      const parsed = Number(nextValue);
      if (Number.isFinite(parsed) && parsed >= 0) args.waitMs = parsed;
      i += 1;
      continue;
    }
    if (token === '--timeout' && nextValue) {
      const parsed = Number(nextValue);
      if (Number.isFinite(parsed) && parsed > 0) args.timeoutMs = parsed;
      i += 1;
      continue;
    }
    if (token === '--headful') {
      args.headless = false;
      continue;
    }
    if (token === '--no-create-test-sheet') {
      args.createTestSheet = false;
      continue;
    }
    if (token === '--keep-auto-created-workbook') {
      args.keepAutoCreatedWorkbook = true;
      continue;
    }
  }
  return args;
}

function buildTargetUrl(args) {
  if (args.url) return String(args.url);
  if (!args.sheetId) {
    throw new Error('Pass --url, --sheet, or allow the runner to create a workbook automatically.');
  }
  const baseUrl = String(args.baseUrl || '').replace(/\/+$/, '');
  const sheetId = encodeURIComponent(String(args.sheetId || ''));
  if (args.tabId) {
    return `${baseUrl}/metacell/${sheetId}/${encodeURIComponent(String(args.tabId || ''))}`;
  }
  return `${baseUrl}/metacell/${sheetId}`;
}

function printUsage() {
  debugLog(
    'dslE2E',
    [
      'Usage:',
      '  node scripts/run-workbook-client-e2e.mjs --sheet <sheetId> --script <path>',
      '  node scripts/run-workbook-client-e2e.mjs --url <fullWorkbookUrl> --script <path>',
      '  node scripts/run-workbook-client-e2e.mjs --script <path>  # auto-creates a workbook',
      '',
      'Options:',
      `  --base-url <url>       Default: ${getDefaultDebugBaseUrl()}`,
      '  --wait <ms>            Initial settle delay after debug globals are ready',
      '  --timeout <ms>         Default: 30000',
      '  --output <path>        Write JSON result to file',
      '  --headful              Run Chrome non-headless',
      '  --no-create-test-sheet Run on the currently active sheet instead of creating a fresh test sheet',
      '  --keep-auto-created-workbook Keep automatically created workbooks after the run',
      '',
      'DSL:',
      '  activate C2',
      '  set C2 "hello"',
      '  type "> summary @D8"',
      '  clear D8',
      '  update E8',
      '  wait 1500',
      '  attach D8 ./fixtures/file.pdf',
      '  remove_file D8',
      '  type_cell C2 "hello" delay 35',
      '  seed_embedding "professional" query [1,0]',
      '  media_start ../website/generated-media/confirm.webm',
      '  media_screenshot ../website/generated-media/confirm.png selector .sheet-workbook-shell',
      '  media_start ../website/generated-media/grid-region.gif selector .table-wrap',
      '  media_stop',
      '  page_open phone http://localhost:5173 mobile',
      '  page_use phone',
      '  page_click ".action-request-card"',
      '  page_type "textarea" "Looks good" delay 35',
      '  profile_update E8 within 45000',
      '  profile_set E8 "# Summarize this" within 45000',
      '  expect D8 formula equals ""',
      '  expect D8 shownOutput contains "Select file"',
      '  expect_eventually E8 cellState equals "resolved" within 30000',
    ].join('\n'),
  );
}

async function loadPuppeteer() {
  try {
    return await import('puppeteer');
  } catch (_error) {
    throw new Error(
      'Missing dependency: install puppeteer in app/ with `npm install --save-dev puppeteer`.',
    );
  }
}

async function createWorkbookIfNeeded(args) {
  if (args.url || args.sheetId) {
    return {
      sheetId: String(args.sheetId || ''),
      created: false,
    };
  }

  const baseUrl = String(args.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('Missing --base-url for automatic workbook creation.');
  }

  const workbookName = `E2E Workbook ${new Date().toISOString()}`;
  const response = await fetch(`${baseUrl}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: 'sheets.create',
      params: [workbookName],
    }),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok || (payload && payload.error)) {
    const reason =
      payload && typeof payload === 'object'
        ? String(payload.error || payload.reason || '')
        : '';
    throw new Error(
      `Failed to create workbook via sheets.create${reason ? `: ${reason}` : ''}`,
    );
  }

  const createdSheetId = String(payload && payload.result ? payload.result : '').trim();
  if (!createdSheetId) {
    throw new Error('sheets.create returned an empty workbook id');
  }

  return {
    sheetId: createdSheetId,
    created: true,
    name: workbookName,
  };
}

async function callRpc(baseUrl, method, params = []) {
  const normalizedBaseUrl = String(baseUrl || '').replace(/\/+$/, '');
  if (!normalizedBaseUrl) {
    throw new Error(`Missing baseUrl for RPC ${method}`);
  }

  const response = await fetch(`${normalizedBaseUrl}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: String(method || ''),
      params: Array.isArray(params) ? params : [],
    }),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok || (payload && payload.error)) {
    const reason =
      payload && typeof payload === 'object'
        ? String(payload.error || payload.reason || '')
        : '';
    throw new Error(`RPC ${method} failed${reason ? `: ${reason}` : ''}`);
  }

  return payload ? payload.result : null;
}

async function deleteWorkbook(baseUrl, sheetId) {
  const normalizedBaseUrl = String(baseUrl || '').replace(/\/+$/, '');
  const normalizedSheetId = String(sheetId || '').trim();
  if (!normalizedBaseUrl || !normalizedSheetId) return;

  const response = await fetch(`${normalizedBaseUrl}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: 'sheets.remove',
      params: [normalizedSheetId],
    }),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok || (payload && payload.error)) {
    const reason =
      payload && typeof payload === 'object'
        ? String(payload.error || payload.reason || '')
        : '';
    throw new Error(
      `Failed to delete workbook via sheets.remove${reason ? `: ${reason}` : ''}`,
    );
  }
}

async function listE2EWorkbooks(baseUrl) {
  const normalizedBaseUrl = String(baseUrl || '').replace(/\/+$/, '');
  if (!normalizedBaseUrl) return [];

  let response = null;
  try {
    response = await fetch(`${normalizedBaseUrl}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: 'sheets.list',
        params: [],
      }),
    });
  } catch (error) {
    const cause = error && error.cause ? `; cause=${String(error.cause.message || error.cause)}` : '';
    throw new Error(
      `Failed to list workbooks via sheets.list at ${normalizedBaseUrl}/api/rpc: ${String(error && error.message ? error.message : error || '')}${cause}`,
    );
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok || (payload && payload.error)) {
    const reason =
      payload && typeof payload === 'object'
        ? String(payload.error || payload.reason || '')
        : '';
    throw new Error(
      `Failed to list workbooks via sheets.list${reason ? `: ${reason}` : ''}`,
    );
  }

  const rows = Array.isArray(payload && payload.result) ? payload.result : [];
  return rows.filter((row) => /^E2E Workbook\b/i.test(String((row && row.name) || '').trim()));
}

async function cleanupE2EWorkbooks(baseUrl, options = {}) {
  const normalizedBaseUrl = String(baseUrl || '').replace(/\/+$/, '');
  if (!normalizedBaseUrl) {
    return { attempted: false, deletedSheetIds: [], errors: [] };
  }

  const excludeSheetIds = new Set(
    (Array.isArray(options.excludeSheetIds) ? options.excludeSheetIds : []).map((value) =>
      String(value || '').trim(),
    ),
  );
  const deletedSheetIds = [];
  const errors = [];
  const workbooks = await listE2EWorkbooks(normalizedBaseUrl);

  for (const workbook of workbooks) {
    const sheetId = String((workbook && workbook._id) || '').trim();
    if (!sheetId || excludeSheetIds.has(sheetId)) continue;
    try {
      await deleteWorkbook(normalizedBaseUrl, sheetId);
      deletedSheetIds.push(sheetId);
    } catch (error) {
      errors.push(String(error && error.message ? error.message : error || ''));
    }
  }

  return {
    attempted: true,
    deletedSheetIds,
    errors,
  };
}

function isCellId(value) {
  return /^[A-Z]+[1-9][0-9]*$/.test(String(value || '').trim().toUpperCase());
}

function unquote(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return '';
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\\/g, '\\');
  }
  return raw;
}

function parseOptionalDelay(text) {
  const raw = String(text == null ? '' : text).trim();
  const match = /^(.*?)\s+delay\s+([0-9]+)$/i.exec(raw);
  if (!match) {
    return {
      text: unquote(raw),
      delayMs: 20,
    };
  }
  return {
    text: unquote(match[1]),
    delayMs: Math.max(0, Number(match[2] || 0)),
  };
}

function parseMediaTarget(text) {
  const raw = String(text == null ? '' : text).trim();
  const parts = {
    outputPath: raw,
    pageName: '',
    selector: '',
  };
  let remaining = raw;
  const selectorIndex = remaining.toLowerCase().indexOf(' selector ');
  if (selectorIndex >= 0) {
    parts.selector = unquote(remaining.slice(selectorIndex + 10).trim());
    remaining = remaining.slice(0, selectorIndex).trim();
  }
  const pageMatch = /^(.*?)\s+page\s+([A-Za-z0-9_-]+)$/i.exec(remaining);
  if (pageMatch) {
    parts.outputPath = pageMatch[1];
    parts.pageName = String(pageMatch[2] || '').trim();
  } else {
    parts.outputPath = remaining;
  }
  parts.outputPath = unquote(parts.outputPath);
  return parts;
}

function parseMediaScreenshotArgs(text) {
  return parseMediaTarget(text);
}

function parsePageOpenArgs(text, lineNumber) {
  const raw = String(text == null ? '' : text).trim();
  const match = /^([A-Za-z0-9_-]+)\s+(\S+)(?:\s+(mobile|desktop))?$/i.exec(raw);
  if (!match) {
    throw new Error(`Invalid page_open syntax on line ${lineNumber}`);
  }
  return {
    name: String(match[1] || '').trim(),
    url: unquote(match[2]),
    profile: String(match[3] || 'desktop').trim().toLowerCase(),
  };
}

function parseVectorLiteral(text, lineNumber) {
  try {
    const parsed = JSON.parse(String(text || ''));
    if (!Array.isArray(parsed)) {
      throw new Error('Embedding vector must be a JSON array');
    }
    return parsed.map((value) => Number(value || 0));
  } catch (error) {
    throw new Error(
      `Invalid embedding vector on line ${lineNumber}: ${error && error.message ? error.message : String(error)}`,
    );
  }
}

function parseScript(text) {
  const lines = String(text || '').split(/\r?\n/);
  const steps = [];

  for (let index = 0; index < lines.length; index += 1) {
    const originalLine = String(lines[index] || '');
    const line = originalLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    let match = null;

    match = /^activate\s+([A-Z]+[1-9][0-9]*)$/i.exec(line);
    if (match) {
      steps.push({ type: 'activate', cellId: String(match[1] || '').toUpperCase(), line: index + 1 });
      continue;
    }

    match = /^clear(?:\s+([A-Z]+[1-9][0-9]*|active))?$/i.exec(line);
    if (match) {
      steps.push({
        type: 'clear',
        target: String(match[1] || 'active').toUpperCase(),
        line: index + 1,
      });
      continue;
    }

    match = /^remove_file(?:\s+([A-Z]+[1-9][0-9]*|active))?$/i.exec(line);
    if (match) {
      steps.push({
        type: 'remove_file',
        target: String(match[1] || 'active').toUpperCase(),
        line: index + 1,
      });
      continue;
    }

    match = /^wait\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({ type: 'wait', ms: Number(match[1] || 0), line: index + 1 });
      continue;
    }

    match = /^update(?:\s+([A-Z]+[1-9][0-9]*|active))?$/i.exec(line);
    if (match) {
      steps.push({
        type: 'update',
        target: String(match[1] || 'active').toUpperCase(),
        line: index + 1,
      });
      continue;
    }

    match = /^profile_update(?:\s+([A-Z]+[1-9][0-9]*|active))?\s+within\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'profile_update',
        target: String(match[1] || 'active').toUpperCase(),
        withinMs: Number(match[2] || 0),
        line: index + 1,
      });
      continue;
    }

    match = /^profile_set\s+([A-Z]+[1-9][0-9]*|active)\s+(.+)\s+within\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'profile_set',
        target: String(match[1] || 'active').toUpperCase(),
        value: unquote(match[2]),
        withinMs: Number(match[3] || 0),
        line: index + 1,
      });
      continue;
    }

    match = /^set\s+([A-Z]+[1-9][0-9]*|active)\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'set',
        target: String(match[1] || 'active').toUpperCase(),
        value: unquote(match[2]),
        line: index + 1,
      });
      continue;
    }

    match = /^type\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'set',
        target: 'ACTIVE',
        value: unquote(match[1]),
        line: index + 1,
      });
      continue;
    }

    match = /^type_cell\s+([A-Z]+[1-9][0-9]*|active)\s+(.+)$/i.exec(line);
    if (match) {
      const parsed = parseOptionalDelay(match[2]);
      steps.push({
        type: 'type_cell',
        target: String(match[1] || 'active').toUpperCase(),
        value: parsed.text,
        delayMs: parsed.delayMs,
        line: index + 1,
      });
      continue;
    }

    match = /^attach\s+([A-Z]+[1-9][0-9]*|active)\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'attach',
        target: String(match[1] || 'active').toUpperCase(),
        filePath: unquote(match[2]),
        line: index + 1,
      });
      continue;
    }

    match = /^attach\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'attach',
        target: 'ACTIVE',
        filePath: unquote(match[1]),
        line: index + 1,
      });
      continue;
    }

    match = /^seed_embedding\s+(".*?"|'.*?'|\S+)\s+([A-Za-z]+)\s+(\[[\s\S]+\])$/i.exec(line);
    if (match) {
      steps.push({
        type: 'seed_embedding',
        text: unquote(match[1]),
        inputType: String(match[2] || '').trim().toLowerCase(),
        vector: parseVectorLiteral(match[3], index + 1),
        line: index + 1,
      });
      continue;
    }

    match = /^cell_wrap\s+([A-Z]+[1-9][0-9]*(?::[A-Z]+[1-9][0-9]*)?)\s+(on|off|true|false)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'cell_wrap',
        range: String(match[1] || '').toUpperCase(),
        enabled: /^(on|true)$/i.test(String(match[2] || '')),
        line: index + 1,
      });
      continue;
    }

    match = /^column_width\s+([A-Z]+)\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'column_width',
        column: String(match[1] || '').toUpperCase(),
        width: Number(match[2] || 0),
        line: index + 1,
      });
      continue;
    }

    match = /^row_height\s+([1-9][0-9]*)\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'row_height',
        row: Number(match[1] || 0),
        height: Number(match[2] || 0),
        line: index + 1,
      });
      continue;
    }

    match = /^media_start\s+(.+)$/i.exec(line);
    if (match) {
      const parsed = parseMediaTarget(match[1]);
      steps.push({
        type: 'media_start',
        outputPath: parsed.outputPath,
        pageName: parsed.pageName,
        selector: parsed.selector,
        line: index + 1,
      });
      continue;
    }

    match = /^media_stop$/i.exec(line);
    if (match) {
      steps.push({ type: 'media_stop', line: index + 1 });
      continue;
    }

    match = /^media_screenshot\s+(.+)$/i.exec(line);
    if (match) {
      const parsed = parseMediaScreenshotArgs(match[1]);
      steps.push({
        type: 'media_screenshot',
        outputPath: parsed.outputPath,
        pageName: parsed.pageName,
        selector: parsed.selector,
        line: index + 1,
      });
      continue;
    }

    match = /^page_open\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'page_open',
        ...parsePageOpenArgs(match[1], index + 1),
        line: index + 1,
      });
      continue;
    }

    match = /^page_use\s+([A-Za-z0-9_-]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'page_use',
        name: String(match[1] || '').trim(),
        line: index + 1,
      });
      continue;
    }

    match = /^page_goto\s+([A-Za-z0-9_-]+)\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'page_goto',
        name: String(match[1] || '').trim(),
        url: unquote(match[2]),
        line: index + 1,
      });
      continue;
    }

    match = /^page_click\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'page_click',
        selector: unquote(match[1]),
        line: index + 1,
      });
      continue;
    }

    match = /^page_type\s+(.+?)\s+(.+)$/i.exec(line);
    if (match) {
      const parsed = parseOptionalDelay(match[2]);
      steps.push({
        type: 'page_type',
        selector: unquote(match[1]),
        value: parsed.text,
        delayMs: parsed.delayMs,
        line: index + 1,
      });
      continue;
    }

    match = /^page_wait_selector\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'page_wait_selector',
        selector: unquote(match[1]),
        line: index + 1,
      });
      continue;
    }

    match = /^page_wait\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'page_wait',
        ms: Number(match[1] || 0),
        line: index + 1,
      });
      continue;
    }

    match = /^expect\s+([A-Z]+[1-9][0-9]*|active)\s+([A-Za-z0-9_.-]+)\s+(equals|contains|not_equals|matches)\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'expect',
        target: String(match[1] || 'active').toUpperCase(),
        field: String(match[2] || ''),
        op: String(match[3] || '').toLowerCase(),
        expected: unquote(match[4]),
        line: index + 1,
      });
      continue;
    }

    match = /^expect_eventually\s+([A-Z]+[1-9][0-9]*|active)\s+([A-Za-z0-9_.-]+)\s+(equals|contains|not_equals|matches)\s+(.+?)\s+within\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'expect_eventually',
        target: String(match[1] || 'active').toUpperCase(),
        field: String(match[2] || ''),
        op: String(match[3] || '').toLowerCase(),
        expected: unquote(match[4]),
        withinMs: Number(match[5] || 0),
        line: index + 1,
      });
      continue;
    }

    match = /^interact_message\s+([A-Z]+[1-9][0-9]*|active)\s+(.+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'interact_message',
        target: String(match[1] || 'active').toUpperCase(),
        message: unquote(match[2]),
        line: index + 1,
      });
      continue;
    }

    match = /^interact_confirm(?:\s+([A-Z]+[1-9][0-9]*|active))?$/i.exec(line);
    if (match) {
      steps.push({
        type: 'interact_confirm',
        target: String(match[1] || 'active').toUpperCase(),
        line: index + 1,
      });
      continue;
    }

    match = /^interact_cancel(?:\s+([A-Z]+[1-9][0-9]*|active))?$/i.exec(line);
    if (match) {
      steps.push({
        type: 'interact_cancel',
        target: String(match[1] || 'active').toUpperCase(),
        line: index + 1,
      });
      continue;
    }

    match = /^expect_request_eventually\s+([A-Z]+[1-9][0-9]*|active)\s+([A-Za-z0-9_.-]+)\s+(equals|contains|not_equals|matches)\s+(.+?)\s+within\s+([0-9]+)$/i.exec(line);
    if (match) {
      steps.push({
        type: 'expect_request_eventually',
        target: String(match[1] || 'active').toUpperCase(),
        field: String(match[2] || ''),
        op: String(match[3] || '').toLowerCase(),
        expected: unquote(match[4]),
        withinMs: Number(match[5] || 0),
        line: index + 1,
      });
      continue;
    }

    throw new Error(`Unsupported DSL line ${index + 1}: ${originalLine}`);
  }

  return steps;
}

async function readScript(scriptPath) {
  if (!scriptPath) {
    throw new Error('Pass --script <path> or let the runner discover all DSL files.');
  }
  return fs.readFile(path.resolve(process.cwd(), scriptPath), 'utf8');
}

async function discoverAllScripts() {
  const dslDir = path.resolve(process.cwd(), 'tests', 'e2e-dsl');
  const entries = await fs.readdir(dslDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry && entry.isFile() && entry.name.endsWith('.dsl'))
    .map((entry) => path.join('tests', 'e2e-dsl', entry.name))
    .sort((left, right) => String(left).localeCompare(String(right)));
}

async function executeSingleScript(args) {
  const scriptText = await readScript(args.scriptPath);
  const steps = parseScript(scriptText);
  logProgress('script.start', {
    scriptPath: path.resolve(process.cwd(), args.scriptPath),
    stepCount: steps.length,
  });
  const preRunCleanup = await cleanupE2EWorkbooks(args.baseUrl);
  if (preRunCleanup.attempted) {
    logProgress('workbook.cleanup.prerun', {
      deletedSheetIds: preRunCleanup.deletedSheetIds,
      errors: preRunCleanup.errors,
    });
  }
  const workbookInfo = await createWorkbookIfNeeded(args);
  logProgress('workbook.ready', {
    autoCreated: workbookInfo.created === true,
    sheetDocumentId: String(workbookInfo.sheetId || args.sheetId || ''),
    name: String(workbookInfo.name || ''),
  });
  if (!args.sheetId && workbookInfo.sheetId) {
    args.sheetId = workbookInfo.sheetId;
  }
  const targetUrl = buildTargetUrl(args);
  logProgress('page.target', { targetUrl });
  const puppeteerModule = await loadPuppeteer();
  const puppeteer = puppeteerModule.default || puppeteerModule;
  const browser = await puppeteer.launch({
    headless: args.headless,
    defaultViewport: { width: 1600, height: 1100, deviceScaleFactor: 1 },
  });

  const result = {
    targetUrl,
    scriptPath: path.resolve(process.cwd(), args.scriptPath),
    createTestSheet: args.createTestSheet === true,
    workbook: {
      autoCreated: workbookInfo.created === true,
      sheetDocumentId: String(args.sheetId || ''),
      name: String(workbookInfo.name || ''),
    },
    cleanup: {
      attempted: false,
      deletedWorkbook: false,
      deletedStaleWorkbooks: [],
      error: '',
    },
    media: [],
    success: false,
    steps: [],
    profiles: [],
  };

  let executionError = null;
  let activeRecorder = null;
  let activeRecording = null;

  try {
    const page = await browser.newPage();
    const pages = new Map([['workbook', page]]);
    let activePageName = 'workbook';
    page.setDefaultTimeout(args.timeoutMs);
    const consoleMessages = [];
    page.on('console', (message) => {
      const text = message && typeof message.text === 'function' ? message.text() : '';
      let parsed = null;
      try {
        parsed = text && text.startsWith('{') ? JSON.parse(text) : null;
      } catch (_error) {
        parsed = null;
      }
      consoleMessages.push({
        ts: Date.now(),
        type: typeof message.type === 'function' ? message.type() : '',
        text,
        parsed,
      });
    });
    logProgress('page.open');
    await ensureDebugPage(page, args);
    logProgress('page.ready');

    if (args.createTestSheet) {
      logProgress('sheet.create_test.start');
      result.testSheet = await createFreshTestSheet(page, args.timeoutMs);
      logProgress('sheet.create_test.done', result.testSheet);
    }

    let lastActiveCellId = '';

    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const entry = {
        index,
        line: step.line,
        type: step.type,
      };
      logProgress(`step.${index + 1}.start`, {
        line: step.line,
        type: step.type,
        target:
          step.cellId ||
          step.target ||
          step.text ||
          '',
      });
      try {
        if (step.type === 'activate') {
          await activateCell(page, step.cellId);
          lastActiveCellId = step.cellId;
          entry.cellId = step.cellId;
        } else if (step.type === 'set') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          await setCellRaw(page, cellId, step.value);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
          entry.value = step.value;
        } else if (step.type === 'type_cell') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          await typeCellRaw(page, cellId, step.value, step.delayMs);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
          entry.value = step.value;
          entry.delayMs = step.delayMs;
        } else if (step.type === 'clear') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          await setCellRaw(page, cellId, '');
          lastActiveCellId = cellId;
          entry.cellId = cellId;
        } else if (step.type === 'wait') {
          await waitMs(page, step.ms);
          entry.ms = step.ms;
        } else if (step.type === 'update') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          await runManualUpdate(page, cellId);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
        } else if (step.type === 'profile_update') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const profileOptions = {
            sheetDocumentId: String(args.sheetId || ''),
            activeSheetId: String(
              result.testSheet && result.testSheet.sheetId ? result.testSheet.sheetId : '',
            ),
            sourceCellId: cellId,
            maxAgeMinutes: 20,
            limit: 300,
          };
          const consoleStartIndex = consoleMessages.length;
          await callRpc(args.baseUrl, 'testing.clearAIProfiling', [
            profileOptions,
          ]);
          const startedAt = Date.now();
          await runManualUpdate(page, cellId);
          const serverProfile = await waitForAIProfilingSummary(
            args.baseUrl,
            profileOptions,
            step.withinMs,
          );
          const settled = await waitForCellResolution(page, cellId, step.withinMs);
          await waitMs(page, 350);
          const clientProfile = summarizeClientAIProfile(
            consoleMessages.slice(consoleStartIndex),
            cellId,
          );
          entry.cellId = cellId;
          entry.withinMs = step.withinMs;
          entry.elapsedMs = settled.elapsedMs;
          lastActiveCellId = cellId;
          entry.profile = {
            startedAt: new Date(startedAt).toISOString(),
            finishedAt: new Date().toISOString(),
            summary: {
              aiProviderDurationMs:
                serverProfile &&
                serverProfile.aiProvider &&
                Number.isFinite(Number(serverProfile.aiProvider.durationMs))
                  ? Number(serverProfile.aiProvider.durationMs)
                  : null,
              inputToRenderMs: settled.elapsedMs,
              inputToRenderOverProviderMs:
                serverProfile &&
                serverProfile.aiProvider &&
                Number.isFinite(Number(serverProfile.aiProvider.durationMs))
                  ? Math.max(
                      0,
                      settled.elapsedMs - Number(serverProfile.aiProvider.durationMs),
                    )
                  : null,
              maxAllowedOverProviderMs: 2000,
              withinInputToRenderSla:
                serverProfile &&
                serverProfile.aiProvider &&
                Number.isFinite(Number(serverProfile.aiProvider.durationMs))
                  ? settled.elapsedMs <= Number(serverProfile.aiProvider.durationMs) + 2000
                  : null,
              dispatchToRenderMs:
                clientProfile &&
                clientProfile.durationsMs &&
                Number.isFinite(Number(clientProfile.durationsMs.dispatchToRender))
                  ? Number(clientProfile.durationsMs.dispatchToRender)
                  : null,
            },
            client: clientProfile,
            server: serverProfile,
          };
          result.profiles.push({
            cellId,
            kind: 'profile_update',
            profile: entry.profile,
          });
          if (entry.profile.summary.withinInputToRenderSla === false) {
            throw new Error(
              `AI cell ${cellId} exceeded input-to-render SLA: ${settled.elapsedMs}ms > provider ${entry.profile.summary.aiProviderDurationMs}ms + 2000ms`,
            );
          }
        } else if (step.type === 'profile_set') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const profileOptions = {
            sheetDocumentId: String(args.sheetId || ''),
            activeSheetId: String(
              result.testSheet && result.testSheet.sheetId ? result.testSheet.sheetId : '',
            ),
            sourceCellId: cellId,
            maxAgeMinutes: 20,
            limit: 300,
          };
          await setAIMode(page, 'auto');
          const consoleStartIndex = consoleMessages.length;
          await callRpc(args.baseUrl, 'testing.clearAIProfiling', [
            profileOptions,
          ]);
          const startedAt = Date.now();
          await setCellRaw(page, cellId, step.value);
          const serverProfile = await waitForAIProfilingSummary(
            args.baseUrl,
            profileOptions,
            step.withinMs,
          );
          const settled = await waitForCellResolution(page, cellId, step.withinMs);
          await waitMs(page, 350);
          const clientProfile = summarizeClientAIProfile(
            consoleMessages.slice(consoleStartIndex),
            cellId,
          );
          entry.cellId = cellId;
          entry.value = step.value;
          entry.withinMs = step.withinMs;
          entry.elapsedMs = settled.elapsedMs;
          lastActiveCellId = cellId;
          entry.profile = {
            startedAt: new Date(startedAt).toISOString(),
            finishedAt: new Date().toISOString(),
            summary: {
              aiProviderDurationMs:
                serverProfile &&
                serverProfile.aiProvider &&
                Number.isFinite(Number(serverProfile.aiProvider.durationMs))
                  ? Number(serverProfile.aiProvider.durationMs)
                  : null,
              inputToRenderMs: settled.elapsedMs,
              inputToRenderOverProviderMs:
                serverProfile &&
                serverProfile.aiProvider &&
                Number.isFinite(Number(serverProfile.aiProvider.durationMs))
                  ? Math.max(
                      0,
                      settled.elapsedMs - Number(serverProfile.aiProvider.durationMs),
                    )
                  : null,
              maxAllowedOverProviderMs: 2000,
              withinInputToRenderSla:
                serverProfile &&
                serverProfile.aiProvider &&
                Number.isFinite(Number(serverProfile.aiProvider.durationMs))
                  ? settled.elapsedMs <= Number(serverProfile.aiProvider.durationMs) + 2000
                  : null,
              dispatchToRenderMs:
                clientProfile &&
                clientProfile.durationsMs &&
                Number.isFinite(Number(clientProfile.durationsMs.dispatchToRender))
                  ? Number(clientProfile.durationsMs.dispatchToRender)
                  : null,
            },
            client: clientProfile,
            server: serverProfile,
          };
          result.profiles.push({
            cellId,
            kind: 'profile_set',
            profile: entry.profile,
          });
          if (entry.profile.summary.withinInputToRenderSla === false) {
            throw new Error(
              `AI cell ${cellId} exceeded input-to-render SLA: ${settled.elapsedMs}ms > provider ${entry.profile.summary.aiProviderDurationMs}ms + 2000ms`,
            );
          }
        } else if (step.type === 'attach') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          await attachFileToCell(page, cellId, step.filePath, args.timeoutMs);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
          entry.filePath = path.resolve(process.cwd(), step.filePath);
        } else if (step.type === 'seed_embedding') {
          await seedEmbedding(page, step.text, step.inputType, step.vector);
          entry.text = step.text;
          entry.inputType = step.inputType;
          entry.vector = step.vector;
        } else if (step.type === 'cell_wrap') {
          await setCellWrap(page, step.range, step.enabled);
          entry.range = step.range;
          entry.enabled = step.enabled;
        } else if (step.type === 'column_width') {
          await setColumnWidth(page, step.column, step.width);
          entry.column = step.column;
          entry.width = step.width;
        } else if (step.type === 'row_height') {
          await setRowHeight(page, step.row, step.height);
          entry.row = step.row;
          entry.height = step.height;
        } else if (step.type === 'media_start') {
          if (activeRecorder) {
            throw new Error(`Recording already active: ${activeRecording && activeRecording.outputPath ? activeRecording.outputPath : ''}`);
          }
          const targetPage = getNamedPage(pages, step.pageName || activePageName);
          const outputPath = await ensureOutputParent(step.outputPath);
          const selector = String(step.selector || '').trim();
          const needsPostProcess = selector || isGifOutputPath(outputPath);
          const recordPath = needsPostProcess ? await buildTemporaryRecordingPath(outputPath) : outputPath;
          const region = selector ? await getSelectorCropRegion(targetPage, selector) : null;
          activeRecorder = await targetPage.screencast({ path: recordPath });
          activeRecording = {
            outputPath,
            recordPath,
            pageName: step.pageName || activePageName,
            selector,
            region,
          };
          entry.outputPath = outputPath;
          entry.recordPath = recordPath;
          entry.pageName = step.pageName || activePageName;
          entry.selector = selector;
          result.media.push({
            type: isGifOutputPath(outputPath) ? 'gif' : 'video',
            status: 'recording',
            outputPath,
            recordPath,
            pageName: entry.pageName,
            selector,
          });
        } else if (step.type === 'media_stop') {
          if (!activeRecorder) {
            throw new Error('No recording is active.');
          }
          await activeRecorder.stop();
          const savedRecording = activeRecording;
          const finalized = await finalizeRecording(savedRecording);
          entry.outputPath = finalized.outputPath;
          entry.recordPath = finalized.recordPath;
          entry.selector = finalized.selector;
          result.media.push({
            type: isGifOutputPath(finalized.outputPath) ? 'gif' : 'video',
            status: 'saved',
            outputPath: finalized.outputPath,
            recordPath: finalized.recordPath,
            selector: finalized.selector,
            crop: finalized.crop || null,
          });
          activeRecorder = null;
          activeRecording = null;
        } else if (step.type === 'media_screenshot') {
          const targetPage = getNamedPage(pages, step.pageName || activePageName);
          const outputPath = await capturePageScreenshot(targetPage, {
            outputPath: step.outputPath,
            selector: step.selector,
          });
          entry.outputPath = outputPath;
          entry.pageName = step.pageName || activePageName;
          entry.selector = step.selector || '';
          result.media.push({
            type: 'screenshot',
            outputPath,
            pageName: entry.pageName,
            selector: entry.selector,
          });
        } else if (step.type === 'page_open') {
          if (pages.has(step.name)) {
            throw new Error(`Page already exists: ${step.name}`);
          }
          const nextPage = await browser.newPage();
          nextPage.setDefaultTimeout(args.timeoutMs);
          await nextPage.evaluateOnNewDocument(() => {
            try {
              window.localStorage.setItem('PROFILE_AI_LATENCY', '1');
              window.localStorage.setItem('PROFILE_CELL_UPDATES', '1');
            } catch (_error) {}
          });
          await configurePageProfile(nextPage, step.profile);
          await nextPage.goto(step.url, {
            waitUntil: 'domcontentloaded',
            timeout: args.timeoutMs,
          });
          pages.set(step.name, nextPage);
          activePageName = step.name;
          entry.name = step.name;
          entry.url = step.url;
          entry.profile = step.profile;
        } else if (step.type === 'page_use') {
          getNamedPage(pages, step.name);
          activePageName = step.name;
          entry.name = step.name;
        } else if (step.type === 'page_goto') {
          const targetPage = getNamedPage(pages, step.name);
          await targetPage.goto(step.url, {
            waitUntil: 'domcontentloaded',
            timeout: args.timeoutMs,
          });
          activePageName = step.name;
          entry.name = step.name;
          entry.url = step.url;
        } else if (step.type === 'page_click') {
          const targetPage = getNamedPage(pages, activePageName);
          await targetPage.waitForSelector(step.selector, { timeout: args.timeoutMs });
          await targetPage.click(step.selector);
          entry.pageName = activePageName;
          entry.selector = step.selector;
        } else if (step.type === 'page_type') {
          const targetPage = getNamedPage(pages, activePageName);
          await targetPage.waitForSelector(step.selector, { timeout: args.timeoutMs });
          await targetPage.click(step.selector);
          await targetPage.keyboard.type(step.value, { delay: step.delayMs });
          entry.pageName = activePageName;
          entry.selector = step.selector;
          entry.value = step.value;
          entry.delayMs = step.delayMs;
        } else if (step.type === 'page_wait_selector') {
          const targetPage = getNamedPage(pages, activePageName);
          await targetPage.waitForSelector(step.selector, { timeout: args.timeoutMs });
          entry.pageName = activePageName;
          entry.selector = step.selector;
        } else if (step.type === 'page_wait') {
          const targetPage = getNamedPage(pages, activePageName);
          await targetPage.evaluate(async (delayMs) => {
            await new Promise((resolve) => window.setTimeout(resolve, delayMs));
          }, step.ms);
          entry.pageName = activePageName;
          entry.ms = step.ms;
        } else if (step.type === 'remove_file') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          await removeFileFromCell(page, cellId, args.timeoutMs);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
        } else if (step.type === 'expect') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const state = await getCellState(page, cellId);
          const actual = readFieldFromState(state, step.field);
          const passed = evaluateExpectation(actual, step.op, step.expected);
          entry.cellId = cellId;
          entry.field = step.field;
          entry.op = step.op;
          entry.expected = step.expected;
          entry.actual = actual;
          if (!passed) {
            throw new Error(
              `Expectation failed for ${cellId}.${step.field}: ${step.op} ${JSON.stringify(step.expected)}; actual=${JSON.stringify(actual)}`,
            );
          }
        } else if (step.type === 'expect_eventually') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const settled = await waitForExpectation(
            page,
            cellId,
            step.field,
            step.op,
            step.expected,
            step.withinMs,
          );
          entry.cellId = cellId;
          entry.field = step.field;
          entry.op = step.op;
          entry.expected = step.expected;
          entry.actual = settled.actual;
          entry.withinMs = step.withinMs;
          entry.elapsedMs = settled.elapsedMs;
        } else if (step.type === 'interact_message') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const request = await waitForInteractRequest(
            args.baseUrl,
            String(args.sheetId || ''),
            cellId,
            20000,
          );
          await callRpc(args.baseUrl, 'actions.respond', [
            {
              requestId: String(request._id || ''),
              actorId: 'local-user',
              decision: 'message',
              message: step.message,
              channel: 'desktop',
            },
          ]);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
          entry.message = step.message;
          entry.requestId = String(request._id || '');
        } else if (step.type === 'interact_confirm' || step.type === 'interact_cancel') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const request = await waitForInteractRequest(
            args.baseUrl,
            String(args.sheetId || ''),
            cellId,
            20000,
          );
          await callRpc(args.baseUrl, 'actions.respond', [
            {
              requestId: String(request._id || ''),
              actorId: 'local-user',
              decision: step.type === 'interact_confirm' ? 'confirm' : 'cancel',
              channel: 'desktop',
            },
          ]);
          lastActiveCellId = cellId;
          entry.cellId = cellId;
          entry.requestId = String(request._id || '');
        } else if (step.type === 'expect_request_eventually') {
          const cellId = await resolveTargetCellId(page, step.target, lastActiveCellId);
          const settled = await waitForInteractRequestExpectation(
            args.baseUrl,
            String(args.sheetId || ''),
            cellId,
            step.field,
            step.op,
            step.expected,
            step.withinMs,
          );
          entry.cellId = cellId;
          entry.field = step.field;
          entry.op = step.op;
          entry.expected = step.expected;
          entry.actual = settled.actual;
          entry.withinMs = step.withinMs;
          entry.elapsedMs = settled.elapsedMs;
          entry.requestId = String((settled.request && settled.request._id) || '');
        } else {
          throw new Error(`Unsupported step type: ${step.type}`);
        }
        result.steps.push({ ...entry, ok: true });
        logProgress(`step.${index + 1}.ok`, {
          line: step.line,
          type: step.type,
          cellId: entry.cellId || '',
        });
      } catch (error) {
        result.steps.push({
          ...entry,
          ok: false,
          error: String(error && error.message ? error.message : error || ''),
        });
        logProgress(`step.${index + 1}.failed`, {
          line: step.line,
          type: step.type,
          error: String(error && error.message ? error.message : error || ''),
        });
        result.success = false;
        throw error;
      }
    }

    result.success = true;
    if (lastActiveCellId) {
      result.finalCell = await getCellState(page, lastActiveCellId);
    }
    logProgress('script.success', {
      scriptPath: result.scriptPath,
      finalCellId: lastActiveCellId,
    });
  } catch (error) {
    executionError = error;
    throw error;
  } finally {
    if (activeRecorder) {
      try {
        await activeRecorder.stop();
        const finalized = await finalizeRecording(activeRecording);
        result.media.push({
          type: isGifOutputPath(finalized.outputPath) ? 'gif' : 'video',
          status: 'saved-after-error',
          outputPath: finalized.outputPath,
          recordPath: finalized.recordPath,
          selector: finalized.selector,
          crop: finalized.crop || null,
        });
      } catch (_error) {}
      activeRecorder = null;
      activeRecording = null;
    }
    await browser.close();
    if (
      workbookInfo.created === true &&
      !args.keepAutoCreatedWorkbook &&
      workbookInfo.sheetId
    ) {
      result.cleanup.attempted = true;
      try {
        await deleteWorkbook(args.baseUrl, workbookInfo.sheetId);
        result.cleanup.deletedWorkbook = true;
        logProgress('workbook.cleanup.deleted', {
          sheetDocumentId: String(workbookInfo.sheetId || ''),
        });
      } catch (cleanupError) {
        result.cleanup.error = String(
          cleanupError && cleanupError.message
            ? cleanupError.message
            : cleanupError || '',
        );
        logProgress('workbook.cleanup.failed', {
          sheetDocumentId: String(workbookInfo.sheetId || ''),
          error: result.cleanup.error,
        });
        if (!executionError) {
          throw cleanupError;
        }
      }
    }
    try {
      const staleCleanup = await cleanupE2EWorkbooks(args.baseUrl, {
        excludeSheetIds: [workbookInfo.sheetId],
      });
      result.cleanup.deletedStaleWorkbooks = staleCleanup.deletedSheetIds;
      if (staleCleanup.errors.length && !result.cleanup.error) {
        result.cleanup.error = staleCleanup.errors.join('; ');
      }
    } catch (cleanupSweepError) {
      if (!result.cleanup.error) {
        result.cleanup.error = String(
          cleanupSweepError && cleanupSweepError.message
            ? cleanupSweepError.message
            : cleanupSweepError || '',
        );
      }
    }
  }

  if (args.outputPath) {
    const outputPath = path.resolve(process.cwd(), args.outputPath);
    await fs.writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  return result;
}

async function ensureDebugPage(page, args) {
  logProgress('page.goto.start');
  await page.evaluateOnNewDocument(() => {
    try {
      window.localStorage.setItem('PROFILE_AI_LATENCY', '1');
      window.localStorage.setItem('PROFILE_CELL_UPDATES', '1');
    } catch (_error) {}
  });
  await page.goto(buildTargetUrl(args), {
    waitUntil: 'domcontentloaded',
    timeout: args.timeoutMs,
  });
  logProgress('page.goto.done');
  try {
    await page.waitForFunction(
      () => !!window.__debugApp && !!window.__debugStorage,
      { timeout: args.timeoutMs },
    );
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      href: String(window.location.href || ''),
      title: String(document.title || ''),
      readyState: String(document.readyState || ''),
      hasDebugApp: !!window.__debugApp,
      hasDebugStorage: !!window.__debugStorage,
      bodyText: String(document.body ? document.body.innerText || '' : '').slice(0, 1600),
    }));
    throw new Error(
      `${String(error && error.message ? error.message : error || '')}\n${JSON.stringify(diagnostics, null, 2)}`,
    );
  }
  logProgress('debug.globals.ready');
  if (args.waitMs > 0) {
    await page.evaluate(async (waitMs) => {
      await new Promise((resolve) => window.setTimeout(resolve, waitMs));
    }, args.waitMs);
    logProgress('page.settle.done', { waitMs: args.waitMs });
  }
}

async function resolveTargetCellId(page, target, lastActiveCellId) {
  const normalized = String(target || '').toUpperCase();
  if (normalized && normalized !== 'ACTIVE') return normalized;
  if (lastActiveCellId) return lastActiveCellId;
  const activeCellId = await page.evaluate(() => {
    const app = window.__debugApp;
    if (!app) return '';
    if (typeof app.getSelectionActiveCellId === 'function') {
      return String(app.getSelectionActiveCellId() || '').toUpperCase();
    }
    return String(app.activeCellId || '').toUpperCase();
  });
  if (!activeCellId) {
    throw new Error('No active cell is selected.');
  }
  return activeCellId;
}

async function activateCell(page, cellId) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  await page.evaluate((targetCellId) => {
    const app = window.__debugApp;
    if (!app || !app.inputById || !app.inputById[targetCellId]) {
      throw new Error(`Cell not mounted: ${targetCellId}`);
    }
    const input = app.inputById[targetCellId];
    app.setActiveInput(input);
    if (typeof app.setSelectionAnchor === 'function') {
      app.setSelectionAnchor(targetCellId);
    }
    if (typeof app.clearSelectionRange === 'function') {
      app.clearSelectionRange();
    }
    if (typeof app.focusCellProxy === 'function') {
      app.focusCellProxy(input);
    } else if (typeof input.focus === 'function') {
      input.focus();
    }
  }, normalizedCellId);
}

async function setCellRaw(page, cellId, value) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  const rawValue = String(value == null ? '' : value);
  await page.evaluate(({ targetCellId, rawValue }) => {
    const app = window.__debugApp;
    if (!app) throw new Error('Missing debug app');
    const input = app.inputById && app.inputById[targetCellId] ? app.inputById[targetCellId] : null;
    if (!input) throw new Error(`Cell not mounted: ${targetCellId}`);
    if (typeof app.setActiveInput === 'function') {
      app.setActiveInput(input);
    }
    if (typeof app.enterCellEditing === 'function') {
      app.enterCellEditing(input, { origin: 'cell' });
    }
    if (typeof app.commitFormulaBarEditing === 'function') {
      app.commitFormulaBarEditing(input, {
        rawValue,
        origin: 'formula-bar',
      });
      return;
    }
    if (typeof app.commitRawCellEdit === 'function') {
      app.commitRawCellEdit(targetCellId, rawValue, null, {});
      return;
    }
    throw new Error('App does not expose a supported commit path');
  }, { targetCellId: normalizedCellId, rawValue });
}

async function typeCellRaw(page, cellId, value, delayMs) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  const rawValue = String(value == null ? '' : value);
  await activateCell(page, normalizedCellId);
  const typedInFormulaBar = await page.evaluate((targetCellId) => {
    const app = window.__debugApp;
    if (!app) throw new Error('Missing debug app');
    const input = app.inputById && app.inputById[targetCellId] ? app.inputById[targetCellId] : null;
    if (!input) throw new Error(`Cell not mounted: ${targetCellId}`);
    if (typeof app.setActiveInput === 'function') {
      app.setActiveInput(input);
    }
    if (typeof app.enterCellEditing === 'function') {
      app.enterCellEditing(input, { origin: 'cell' });
    }
    if (typeof input.focus === 'function') {
      input.focus();
    }
    const formulaInput = document.querySelector('#formula-input');
    if (formulaInput && 'value' in formulaInput) {
      formulaInput.value = '';
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof formulaInput.focus === 'function') {
        formulaInput.focus();
      }
      return true;
    }
    return false;
  }, normalizedCellId);
  if (typedInFormulaBar) {
    await page.keyboard.type(rawValue, { delay: Math.max(0, Number(delayMs) || 0) });
    await waitMs(page, 150);
  }
  await setCellRaw(page, normalizedCellId, rawValue);
}

async function ensureOutputParent(outputPath) {
  const resolved = path.resolve(process.cwd(), String(outputPath || '').trim());
  if (!resolved) throw new Error('Missing media output path.');
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  return resolved;
}

function isGifOutputPath(outputPath) {
  return /\.gif$/i.test(String(outputPath || '').trim());
}

async function buildTemporaryRecordingPath(outputPath) {
  const finalPath = await ensureOutputParent(outputPath);
  const parsed = path.parse(finalPath);
  const tempName = `${parsed.name}.raw-${Date.now()}-${Math.floor(Math.random() * 10000)}.webm`;
  return path.join(parsed.dir, tempName);
}

function runExecFile(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout, stderr) => {
      if (error) {
        const message = [
          String(error && error.message ? error.message : error || ''),
          stdout ? `stdout:\n${stdout}` : '',
          stderr ? `stderr:\n${stderr}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        reject(new Error(message));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function getSelectorCropRegion(page, selector) {
  const normalizedSelector = String(selector || '').trim();
  if (!normalizedSelector) return null;
  return page.evaluate((targetSelector) => {
    function columnLabelToIndex(label) {
      var text = String(label || '').toUpperCase();
      var index = 0;
      for (var i = 0; i < text.length; i += 1) {
        var code = text.charCodeAt(i);
        if (code < 65 || code > 90) return 0;
        index = index * 26 + (code - 64);
      }
      return index;
    }
    function columnIndexToLabel(index) {
      var n = Number(index) || 0;
      var label = '';
      while (n > 0) {
        var rem = (n - 1) % 26;
        label = String.fromCharCode(65 + rem) + label;
        n = Math.floor((n - 1) / 26);
      }
      return label;
    }
    function parseCellRef(value) {
      var match = /^([A-Za-z]+)([0-9]+)$/.exec(String(value || '').trim());
      if (!match) return null;
      return {
        col: columnLabelToIndex(match[1]),
        row: Number(match[2]) || 0,
      };
    }
    function getCellRangeElements(rangeText) {
      var parts = String(rangeText || '').split(':');
      var start = parseCellRef(parts[0]);
      var end = parseCellRef(parts[1] || parts[0]);
      if (!start || !end || !start.col || !end.col || !start.row || !end.row) {
        throw new Error(`Invalid media cell range selector: ${targetSelector}`);
      }
      var minCol = Math.min(start.col, end.col);
      var maxCol = Math.max(start.col, end.col);
      var minRow = Math.min(start.row, end.row);
      var maxRow = Math.max(start.row, end.row);
      var elements = [];
      var corner = document.querySelector('td[data-testid="grid-corner-header"]');
      if (corner) elements.push(corner);
      for (var headerCol = minCol; headerCol <= maxCol; headerCol += 1) {
        var colHeader = document.querySelector(
          `td[data-testid="grid-column-header"][data-col-index="${headerCol}"]`,
        );
        if (colHeader) elements.push(colHeader);
      }
      for (var headerRow = minRow; headerRow <= maxRow; headerRow += 1) {
        var rowHeader = document.querySelector(
          `td[data-testid="grid-row-header"][data-row-index="${headerRow}"]`,
        );
        if (rowHeader) elements.push(rowHeader);
      }
      for (var row = minRow; row <= maxRow; row += 1) {
        for (var col = minCol; col <= maxCol; col += 1) {
          var cellId = columnIndexToLabel(col) + String(row);
          var cell = document.querySelector(`td[data-cell-id="${cellId}"]`);
          if (cell) elements.push(cell);
        }
      }
      if (!elements.length) {
        throw new Error(`Media cell range selector not found: ${targetSelector}`);
      }
      return elements;
    }
    function getTargetElements() {
      var cellRangeMatch = /^cells\s+(.+)$/i.exec(targetSelector);
      if (cellRangeMatch) return getCellRangeElements(cellRangeMatch[1]);
      var element = document.querySelector(targetSelector);
      if (!element) throw new Error(`Media region selector not found: ${targetSelector}`);
      return [element];
    }
    var elements = getTargetElements();
    var union = null;
    for (var i = 0; i < elements.length; i += 1) {
      var elementRect = elements[i].getBoundingClientRect();
      if (!union) {
        union = {
          left: Number(elementRect.left) || 0,
          top: Number(elementRect.top) || 0,
          right: Number(elementRect.right) || 0,
          bottom: Number(elementRect.bottom) || 0,
        };
      } else {
        union.left = Math.min(union.left, Number(elementRect.left) || 0);
        union.top = Math.min(union.top, Number(elementRect.top) || 0);
        union.right = Math.max(union.right, Number(elementRect.right) || 0);
        union.bottom = Math.max(union.bottom, Number(elementRect.bottom) || 0);
      }
    }
    const rect = union;
    const viewportWidth = Math.max(1, Number(window.innerWidth) || 1);
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 1);
    const left = Math.max(0, Math.min(viewportWidth, Number(rect.left) || 0));
    const top = Math.max(0, Math.min(viewportHeight, Number(rect.top) || 0));
    const right = Math.max(left + 1, Math.min(viewportWidth, Number(rect.right) || 0));
    const bottom = Math.max(top + 1, Math.min(viewportHeight, Number(rect.bottom) || 0));
    return {
      selector: targetSelector,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      viewportWidth,
      viewportHeight,
    };
  }, normalizedSelector);
}

async function setCellWrap(page, range, enabled) {
  await page.evaluate(
    ({ targetRange, wrapEnabled }) => {
      function columnLabelToIndex(label) {
        var text = String(label || '').toUpperCase();
        var index = 0;
        for (var i = 0; i < text.length; i += 1) {
          var code = text.charCodeAt(i);
          if (code < 65 || code > 90) return 0;
          index = index * 26 + (code - 64);
        }
        return index;
      }
      function columnIndexToLabel(index) {
        var n = Number(index) || 0;
        var label = '';
        while (n > 0) {
          var rem = (n - 1) % 26;
          label = String.fromCharCode(65 + rem) + label;
          n = Math.floor((n - 1) / 26);
        }
        return label;
      }
      function parseCellRef(value) {
        var match = /^([A-Za-z]+)([0-9]+)$/.exec(String(value || '').trim());
        if (!match) return null;
        return {
          col: columnLabelToIndex(match[1]),
          row: Number(match[2]) || 0,
        };
      }
      var parts = String(targetRange || '').split(':');
      var start = parseCellRef(parts[0]);
      var end = parseCellRef(parts[1] || parts[0]);
      if (!start || !end || !start.col || !end.col || !start.row || !end.row) {
        throw new Error(`Invalid cell_wrap range: ${targetRange}`);
      }
      var app = window.__debugApp;
      if (!app || !app.storage || typeof app.setCellPresentation !== 'function') {
        throw new Error('Workbook app is not ready for cell_wrap.');
      }
      var minCol = Math.min(start.col, end.col);
      var maxCol = Math.max(start.col, end.col);
      var minRow = Math.min(start.row, end.row);
      var maxRow = Math.max(start.row, end.row);
      for (var row = minRow; row <= maxRow; row += 1) {
        for (var col = minCol; col <= maxCol; col += 1) {
          var cellId = columnIndexToLabel(col) + String(row);
          var previous =
            typeof app.storage.getCellPresentation === 'function'
              ? app.storage.getCellPresentation(app.activeSheetId, cellId) || {}
              : {};
          app.setCellPresentation(cellId, {
            ...previous,
            wrapText: wrapEnabled === true,
          });
        }
      }
      if (typeof app.renderCurrentSheetFromStorage === 'function') {
        app.renderCurrentSheetFromStorage();
      }
    },
    { targetRange: String(range || '').toUpperCase(), wrapEnabled: enabled === true },
  );
}

async function setColumnWidth(page, column, width) {
  await page.evaluate(
    ({ columnLabel, targetWidth }) => {
      function columnLabelToIndex(label) {
        var text = String(label || '').toUpperCase();
        var index = 0;
        for (var i = 0; i < text.length; i += 1) {
          var code = text.charCodeAt(i);
          if (code < 65 || code > 90) return 0;
          index = index * 26 + (code - 64);
        }
        return index;
      }
      var app = window.__debugApp;
      var colIndex = columnLabelToIndex(columnLabel);
      var finalWidth = Math.max(1, Number(targetWidth) || 0);
      if (!app || !app.storage || !app.grid || !colIndex) {
        throw new Error(`Workbook app is not ready for column_width ${columnLabel}.`);
      }
      if (typeof app.storage.setColumnWidth === 'function') {
        app.storage.setColumnWidth(app.activeSheetId, colIndex, finalWidth);
      }
      if (typeof app.grid.setColumnWidth === 'function') {
        app.grid.setColumnWidth(colIndex, finalWidth);
      }
      if (typeof app.grid.updateTableSize === 'function') {
        app.grid.updateTableSize();
      }
    },
    { columnLabel: String(column || '').toUpperCase(), targetWidth: width },
  );
}

async function setRowHeight(page, row, height) {
  await page.evaluate(
    ({ rowIndex, targetHeight }) => {
      var app = window.__debugApp;
      var finalRow = Math.max(1, Number(rowIndex) || 0);
      var finalHeight = Math.max(1, Number(targetHeight) || 0);
      if (!app || !app.storage || !app.grid || !finalRow) {
        throw new Error(`Workbook app is not ready for row_height ${rowIndex}.`);
      }
      if (typeof app.storage.setRowHeight === 'function') {
        app.storage.setRowHeight(app.activeSheetId, finalRow, finalHeight);
      }
      if (typeof app.grid.setRowHeight === 'function') {
        app.grid.setRowHeight(finalRow, finalHeight);
      }
      if (typeof app.grid.updateTableSize === 'function') {
        app.grid.updateTableSize();
      }
    },
    { rowIndex: row, targetHeight: height },
  );
}

function buildCropFilter(region) {
  const source = region && typeof region === 'object' ? region : null;
  if (!source) return '';
  const viewportWidth = Math.max(1, Number(source.viewportWidth) || 1);
  const viewportHeight = Math.max(1, Number(source.viewportHeight) || 1);
  const x = Math.max(0, Number(source.x) || 0);
  const y = Math.max(0, Number(source.y) || 0);
  const width = Math.max(1, Number(source.width) || 1);
  const height = Math.max(1, Number(source.height) || 1);
  return [
    `crop=`,
    `trunc((${width}*iw/${viewportWidth})/2)*2:`,
    `trunc((${height}*ih/${viewportHeight})/2)*2:`,
    `trunc((${x}*iw/${viewportWidth})/2)*2:`,
    `trunc((${y}*ih/${viewportHeight})/2)*2`,
  ].join('');
}

async function finalizeRecording(recording) {
  const source = recording && typeof recording === 'object' ? recording : {};
  const outputPath = await ensureOutputParent(source.outputPath);
  const recordPath = String(source.recordPath || outputPath);
  const selector = String(source.selector || '');
  const cropFilter = buildCropFilter(source.region);
  if (recordPath === outputPath && !cropFilter && !isGifOutputPath(outputPath)) {
    return {
      outputPath,
      recordPath,
      selector,
      crop: null,
    };
  }

  const filters = [];
  if (cropFilter) filters.push(cropFilter);
  if (isGifOutputPath(outputPath)) {
    filters.push('fps=12,scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos');
  }

  const args = ['-y', '-i', recordPath];
  if (isGifOutputPath(outputPath)) {
    const filterChain = filters.length ? filters.join(',') : 'fps=12,scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos';
    args.push(
      '-filter_complex',
      `${filterChain},split[gif_src][palette_src];[palette_src]palettegen=stats_mode=full[palette];[gif_src][palette]paletteuse=dither=none`,
      '-loop',
      '0',
    );
  } else if (filters.length) {
    args.push('-vf', filters.join(','));
  }
  if (!isGifOutputPath(outputPath)) {
    args.push('-c:v', 'libvpx-vp9', '-an');
  }
  args.push(outputPath);
  await runExecFile('ffmpeg', args);

  if (recordPath !== outputPath) {
    await fs.rm(recordPath, { force: true });
  }
  return {
    outputPath,
    recordPath,
    selector,
    crop: source.region || null,
  };
}

function getNamedPage(pages, name) {
  const normalizedName = String(name || 'workbook').trim() || 'workbook';
  const page = pages.get(normalizedName);
  if (!page) {
    throw new Error(`Unknown page: ${normalizedName}`);
  }
  return page;
}

async function configurePageProfile(page, profile) {
  const normalizedProfile = String(profile || 'desktop').trim().toLowerCase();
  if (normalizedProfile === 'mobile') {
    await page.setViewport({
      width: 430,
      height: 932,
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    return;
  }
  await page.setViewport({
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
  });
}

async function capturePageScreenshot(page, options = {}) {
  const outputPath = await ensureOutputParent(options.outputPath);
  const selector = String(options.selector || '').trim();
  if (selector) {
    if (/^cells\s+.+$/i.test(selector)) {
      const region = await getSelectorCropRegion(page, selector);
      await page.screenshot({
        path: outputPath,
        clip: {
          x: Math.max(0, Math.floor(Number(region.x) || 0)),
          y: Math.max(0, Math.floor(Number(region.y) || 0)),
          width: Math.max(1, Math.ceil(Number(region.width) || 1)),
          height: Math.max(1, Math.ceil(Number(region.height) || 1)),
        },
      });
      return outputPath;
    }
    await page.waitForSelector(selector);
    const handle = await page.$(selector);
    if (!handle) throw new Error(`Screenshot selector not found: ${selector}`);
    await handle.screenshot({ path: outputPath });
    return outputPath;
  }
  await page.screenshot({ path: outputPath, fullPage: false });
  return outputPath;
}

async function attachFileToCell(page, cellId, filePath, timeoutMs) {
  const absolutePath = path.resolve(process.cwd(), filePath);
  await fs.access(absolutePath);
  const normalizedCellId = String(cellId || '').toUpperCase();
  await activateCell(page, normalizedCellId);
  await page.evaluate(async (targetCellId) => {
    const app = window.__debugApp;
    const input = app && app.inputById ? app.inputById[targetCellId] : null;
    if (!app || !input) throw new Error(`Cell not mounted: ${targetCellId}`);
    app.setActiveInput(input);
    if (typeof app.loadDebugRuntime === 'function') {
      await app.loadDebugRuntime();
    }
    await app.prepareActiveCellAttachmentSelection();
  }, normalizedCellId);
  await page.waitForSelector('#attach-file-input', { timeout: timeoutMs });
  const fileInput = await page.$('#attach-file-input');
  if (!fileInput) throw new Error('Missing #attach-file-input');
  await fileInput.uploadFile(absolutePath);
  await page.waitForFunction(
    (targetCellId) => {
      const app = window.__debugApp;
      if (!app || !app.storage) return false;
      const sheetId =
        typeof app.getVisibleSheetId === 'function'
          ? String(app.getVisibleSheetId() || '')
          : String(app.activeSheetId || '');
      const source =
        app.storage && typeof app.storage.getCellSource === 'function'
          ? String(app.storage.getCellSource(sheetId, targetCellId) || '')
          : '';
      if (source.startsWith('__ATTACHMENT__:')) {
        return true;
      }
      const snapshot =
        typeof app.getClientCellDebugSnapshot === 'function'
          ? app.getClientCellDebugSnapshot([targetCellId], { includeSelection: false })
          : null;
      const cell =
        snapshot && Array.isArray(snapshot.cells) && snapshot.cells.length
          ? snapshot.cells[0]
          : null;
      return String((cell && (cell.formula || cell.source || '')) || '').startsWith(
        '__ATTACHMENT__:',
      );
    },
    { timeout: timeoutMs },
    normalizedCellId,
  );
}

async function removeFileFromCell(page, cellId, timeoutMs) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  await activateCell(page, normalizedCellId);
  await page.evaluate((targetCellId) => {
    const app = window.__debugApp;
    const input = app && app.inputById ? app.inputById[targetCellId] : null;
    const trigger =
      input && input.parentElement
        ? input.parentElement.querySelector('.cell-actions .cell-action-trigger')
        : null;
    if (!trigger) throw new Error(`Missing action trigger for ${targetCellId}`);
    trigger.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
    );
  }, normalizedCellId);
  await page.waitForFunction(
    (targetCellId) => {
      const app = window.__debugApp;
      const input = app && app.inputById ? app.inputById[targetCellId] : null;
      const menu =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-action-menu')
          : null;
      return !!(
        menu &&
        !menu.hidden &&
        menu.querySelector('[data-menu-action="attachment-remove"]')
      );
    },
    { timeout: timeoutMs },
    normalizedCellId,
  );
  await page.evaluate((targetCellId) => {
    const app = window.__debugApp;
    const input = app && app.inputById ? app.inputById[targetCellId] : null;
    const item =
      input && input.parentElement
        ? input.parentElement.querySelector(
            '.cell-action-menu [data-menu-action="attachment-remove"]',
          )
        : null;
    if (!item) throw new Error(`Missing attachment-remove action for ${targetCellId}`);
    item.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
    );
  }, normalizedCellId);
}

async function waitMs(page, ms) {
  await page.evaluate(async (delayMs) => {
    await new Promise((resolve) => window.setTimeout(resolve, delayMs));
  }, Number(ms) || 0);
}

async function runManualUpdate(page, cellId) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  await page.evaluate((targetCellId) => {
    const app = window.__debugApp;
    if (!app) throw new Error('Missing debug app');
    const input = app.inputById && app.inputById[targetCellId] ? app.inputById[targetCellId] : null;
    if (!input) throw new Error(`Cell not mounted: ${targetCellId}`);
    if (typeof app.setActiveInput === 'function') {
      app.setActiveInput(input);
    }
    if (typeof input.focus === 'function') {
      input.focus();
    }
    if (typeof app.runManualAIUpdate !== 'function') {
      throw new Error('App does not expose runManualAIUpdate');
    }
    app.runManualAIUpdate();
  }, normalizedCellId);
}

async function setAIMode(page, mode) {
  const normalizedMode = String(mode || '').trim().toLowerCase();
  await page.evaluate((nextMode) => {
    const app = window.__debugApp;
    if (!app || !app.aiService || typeof app.aiService.setMode !== 'function') {
      throw new Error('App does not expose AI mode controls');
    }
    app.aiService.setMode(nextMode === 'auto' ? 'auto' : 'manual');
    if (typeof app.syncAIModeUI === 'function') app.syncAIModeUI();
  }, normalizedMode);
}

async function seedEmbedding(page, text, inputType, vector) {
  await page.evaluate(
    ({ text: embeddingText, inputType: embeddingInputType, vector: embeddingVector }) => {
      const storage = window.__debugStorage;
      if (!storage || typeof storage.setCacheValue !== 'function') {
        throw new Error('Missing debug storage cache API');
      }

      function normalizeVectorSearchText(value) {
        return String(value == null ? '' : value)
          .normalize('NFKC')
          .replace(/\s+/g, ' ')
          .trim();
      }

      function fnv1aHash(value) {
        const source = String(value == null ? '' : value);
        let hash = 2166136261;
        for (let i = 0; i < source.length; i += 1) {
          hash ^= source.charCodeAt(i);
          hash = Math.imul(hash, 16777619);
        }
        return hash >>> 0;
      }

      const normalizedText = normalizeVectorSearchText(embeddingText);
      const normalizedType =
        String(embeddingInputType || 'passage').trim().toLowerCase() || 'passage';
      const cacheKey = `EMBED_E5:${normalizedType}:${fnv1aHash(normalizedText).toString(16)}`;
      storage.setCacheValue(cacheKey, JSON.stringify(Array.isArray(embeddingVector) ? embeddingVector : []));
    },
    {
      text,
      inputType,
      vector,
    },
  );
}

async function createFreshTestSheet(page, timeoutMs) {
  return page.evaluate(async ({ timeoutMs: innerTimeoutMs }) => {
    const app = window.__debugApp;
    if (!app || !app.storage) {
      throw new Error('Missing debug app/storage');
    }

    const storage = app.storage;
    const tabs =
      typeof storage.readTabs === 'function'
        ? storage.readTabs().slice()
        : Array.isArray(app.tabs)
          ? app.tabs.slice()
          : [];

    const makeSheetId =
      typeof storage.makeSheetId === 'function'
        ? () => String(storage.makeSheetId() || '')
        : () => `sheet-test-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tab = {
      id: makeSheetId() || `sheet-test-${Date.now()}`,
      name: `E2E ${timestamp}`,
      type: 'sheet',
    };

    const insertAt = tabs.findIndex((entry) => entry && entry.type === 'report');
    if (insertAt < 0) {
      tabs.push(tab);
    } else {
      tabs.splice(insertAt, 0, tab);
    }

    if (typeof app.captureHistorySnapshot === 'function') {
      app.captureHistorySnapshot(`dsl:create-sheet:${tab.id}`);
    }

    if (typeof storage.saveTabs === 'function') {
      storage.saveTabs(tabs);
    } else if (typeof storage.setTabs === 'function') {
      storage.setTabs(tabs);
    } else {
      throw new Error('Storage does not support tab creation');
    }

    if (Array.isArray(app.tabs)) {
      app.tabs = typeof storage.readTabs === 'function' ? storage.readTabs() : tabs.slice();
    }

    if (typeof app.switchToSheet === 'function') {
      app.switchToSheet(tab.id);
    } else if (typeof storage.setActiveSheetId === 'function') {
      storage.setActiveSheetId(tab.id);
      if (typeof app.renderCurrentSheetFromStorage === 'function') {
        app.renderCurrentSheetFromStorage();
      }
    } else {
      throw new Error('App does not support switching to the new sheet');
    }

    const startedAt = Date.now();
    while (Date.now() - startedAt < innerTimeoutMs) {
      const activeSheetId =
        typeof app.getVisibleSheetId === 'function'
          ? String(app.getVisibleSheetId() || '')
          : String(app.activeSheetId || '');
      const inputById = app.inputById && typeof app.inputById === 'object' ? app.inputById : {};
      if (activeSheetId === tab.id && inputById.A1) {
        return {
          sheetId: tab.id,
          name: tab.name,
        };
      }
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }

    throw new Error(`Timed out switching to fresh test sheet ${tab.id}`);
  }, { timeoutMs });
}

async function getCellState(page, cellId) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  return page.evaluate(async (targetCellId) => {
    const app = window.__debugApp;
    const storage = window.__debugStorage;
    if (!app) throw new Error('Missing debug app');
    const sheetId =
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || '')
        : String(app.activeSheetId || '');
    const snapshot =
      typeof app.getClientCellDebugSnapshotAsync === 'function'
        ? await app.getClientCellDebugSnapshotAsync([targetCellId], {
            includeSelection: true,
          })
        : (typeof app.getClientCellDebugSnapshot === 'function'
            ? app.getClientCellDebugSnapshot([targetCellId], {
                includeSelection: true,
              })
            : null);
    const cell =
      snapshot &&
      Array.isArray(snapshot.cells) &&
      snapshot.cells.length
        ? snapshot.cells[0]
        : null;
    const input = app.inputById && app.inputById[targetCellId] ? app.inputById[targetCellId] : null;
    const output =
      input && input.parentElement
        ? input.parentElement.querySelector('.cell-output')
        : null;
    return {
      cellId: targetCellId,
      activeCellId:
        typeof app.getSelectionActiveCellId === 'function'
          ? String(app.getSelectionActiveCellId() || '').toUpperCase()
          : String(app.activeCellId || '').toUpperCase(),
      raw:
        storage && typeof storage.getCellSource === 'function'
          ? String(storage.getCellSource(sheetId, targetCellId) || '')
          : storage && typeof storage.getCellValue === 'function'
            ? String(storage.getCellValue(sheetId, targetCellId) || '')
            : '',
      cell: cell || null,
      outputText: output ? String(output.textContent || '') : '',
      outputHtml: output ? String(output.innerHTML || '') : '',
      aiMode:
        app && app.aiService && typeof app.aiService.getMode === 'function'
          ? String(app.aiService.getMode() || '')
          : '',
      recomputeRecent:
        app &&
        app.recomputeDiagnostics &&
        Array.isArray(app.recomputeDiagnostics.recent)
          ? app.recomputeDiagnostics.recent.slice(-5)
          : [],
    };
  }, normalizedCellId);
}

function readFieldFromState(state, field) {
  const key = String(field || '');
  if (key === 'active' || key === 'activeCellId') return String(state.activeCellId || '');
  if (key === 'raw') return String(state.raw || '');
  if (key === 'formula') {
    const cell = state && state.cell && typeof state.cell === 'object' ? state.cell : {};
    return String(cell.formula || cell.source || state.raw || '');
  }
  if (key === 'outputText') return String(state.outputText || '');
  if (key === 'outputHtml') return String(state.outputHtml || '');
  const cell = state && state.cell && typeof state.cell === 'object' ? state.cell : {};
  return String(cell[key] == null ? '' : cell[key]);
}

function readPathValue(source, field) {
  const pathParts = String(field || '')
    .split('.')
    .map((part) => String(part || '').trim())
    .filter(Boolean);
  let current = source;
  for (let index = 0; index < pathParts.length; index += 1) {
    if (current == null) return '';
    const part = pathParts[index];
    if (Array.isArray(current) && /^[0-9]+$/.test(part)) {
      current = current[Number(part)];
      continue;
    }
    if (typeof current !== 'object') return '';
    current = current[part];
  }
  if (current == null) return '';
  if (typeof current === 'string') return current;
  if (typeof current === 'number' || typeof current === 'boolean') return String(current);
  return JSON.stringify(current);
}

async function listPendingInteractRequests(baseUrl, sheetDocumentId) {
  const items = await callRpc(baseUrl, 'actions.listPending', [
    {
      actorId: 'local-user',
      sheetDocumentId: String(sheetDocumentId || ''),
      limit: 50,
    },
  ]);
  return (Array.isArray(items) ? items : []).filter(
    (item) => String(item && item.kind ? item.kind : '').toLowerCase() === 'interact',
  );
}

async function waitForInteractRequest(baseUrl, sheetDocumentId, cellId, timeoutMs) {
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const startedAt = Date.now();
  let lastRequests = [];
  while (Date.now() - startedAt < timeoutMs) {
    const requests = await listPendingInteractRequests(baseUrl, sheetDocumentId);
    lastRequests = requests;
    const match = requests.find(
      (item) => String(item && item.cellId ? item.cellId : '').trim().toUpperCase() === normalizedCellId,
    );
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for interact request on ${normalizedCellId}; lastRequests=${JSON.stringify(lastRequests)}`,
  );
}

async function waitForInteractRequestExpectation(
  baseUrl,
  sheetDocumentId,
  cellId,
  field,
  op,
  expected,
  timeoutMs,
) {
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const startedAt = Date.now();
  let lastActual = '';
  let lastRequest = null;
  while (Date.now() - startedAt < timeoutMs) {
    const request = await waitForInteractRequest(
      baseUrl,
      sheetDocumentId,
      normalizedCellId,
      Math.min(timeoutMs, 5000),
    );
    lastRequest = request;
    const actual = readPathValue(request, field);
    lastActual = actual;
    if (evaluateExpectation(actual, op, expected)) {
      return {
        request,
        actual,
        elapsedMs: Date.now() - startedAt,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for request ${normalizedCellId}.${field}: ${op} ${JSON.stringify(expected)}; lastActual=${JSON.stringify(lastActual)}; lastRequest=${JSON.stringify(lastRequest)}`,
  );
}

function evaluateExpectation(actual, op, expected) {
  const left = String(actual == null ? '' : actual);
  const right = String(expected == null ? '' : expected);
  if (op === 'equals') return left === right;
  if (op === 'not_equals') return left !== right;
  if (op === 'contains') return left.includes(right);
  if (op === 'matches') return new RegExp(right).test(left);
  throw new Error(`Unsupported expect op: ${op}`);
}

async function waitForExpectation(page, cellId, field, op, expected, timeoutMs) {
  const startedAt = Date.now();
  let lastActual = '';
  let lastState = null;
  while (Date.now() - startedAt < timeoutMs) {
    const state = await getCellState(page, cellId);
    lastState = state;
    const actual = readFieldFromState(state, field);
    lastActual = actual;
    if (evaluateExpectation(actual, op, expected)) {
      return {
        state,
        actual,
        elapsedMs: Date.now() - startedAt,
      };
    }
    await waitMs(page, 250);
  }
  throw new Error(
    `Timed out waiting for ${cellId}.${field}: ${op} ${JSON.stringify(expected)}; lastActual=${JSON.stringify(lastActual)}; lastState=${JSON.stringify(lastState)}`,
  );
}

async function waitForCellResolution(page, cellId, timeoutMs) {
  const startedAt = Date.now();
  let lastState = null;
  while (Date.now() - startedAt < timeoutMs) {
    const state = await getCellState(page, cellId);
    lastState = state;
    const cell = state && state.cell && typeof state.cell === 'object' ? state.cell : {};
    const cellState = String(cell.cellState || cell.state || '').trim().toLowerCase();
    if (
      cellState &&
      cellState !== 'pending' &&
      cellState !== 'stale' &&
      cellState !== 'loading' &&
      cellState !== 'skeleton'
    ) {
      return {
        state,
        elapsedMs: Date.now() - startedAt,
      };
    }
    await waitMs(page, 250);
  }
  throw new Error(
    `Timed out waiting for ${cellId} to resolve; lastState=${JSON.stringify(lastState)}`,
  );
}

async function waitForAIProfilingSummary(baseUrl, options, timeoutMs) {
  const startedAt = Date.now();
  let lastSummary = null;
  while (Date.now() - startedAt < timeoutMs) {
    const summary = await callRpc(baseUrl, 'testing.getAIProfilingSummary', [options || {}]);
    lastSummary = summary;
    const durations = summary && summary.durationsMs ? summary.durationsMs : {};
    if (
      summary &&
      summary.found === true &&
      (Number.isFinite(durations.providerFetch) ||
        Number.isFinite(durations.apply) ||
        Number.isFinite(durations.totalJobToApplyDone))
    ) {
      return summary;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for AI profiling summary; lastSummary=${JSON.stringify(lastSummary)}`,
  );
}

function summarizeClientAIProfile(consoleMessages, cellId) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  const relevant = (Array.isArray(consoleMessages) ? consoleMessages : [])
    .map((entry) => entry && typeof entry === 'object' ? entry : {})
    .filter((entry) => entry.parsed && typeof entry.parsed === 'object')
    .filter((entry) => {
      const payload = entry.parsed || {};
      const targetCellIds = Array.isArray(payload.targetCellIds)
        ? payload.targetCellIds.map((value) => String(value || '').toUpperCase())
        : [];
      const traceId = String(payload.traceId || '').toUpperCase();
      return (
        targetCellIds.includes(normalizedCellId) ||
        traceId.endsWith(`:${normalizedCellId}`) ||
        String(payload.cellId || '').toUpperCase() === normalizedCellId
      );
    });

  const findTs = (predicate) => {
    const match = relevant.find((entry) => {
      const payload = entry.parsed || {};
      return predicate(payload);
    });
    const payload = match && match.parsed ? match.parsed : {};
    return Number(payload.ts) || (match ? match.ts : 0) || null;
  };

  const dispatchTs = findTs(
    (payload) =>
      payload.block === 'aiRecomputeDispatch' &&
      payload.step === 'requestRecompute.dispatch' &&
      (payload.reason === 'manual-ai' || payload.reason === 'edit-commit'),
  );
  const inputCommitTs = findTs(
    (payload) =>
      payload.block === 'cellProfileClient' && payload.step === 'edit.commit.start',
  );
  const rpcStartTs = findTs(
    (payload) =>
      payload.block === 'aiComputeRpc' && payload.step === 'sheets.computeGrid.rpc.start',
  );
  const eventReceivedTs = findTs(
    (payload) =>
      payload.block === 'aiClientEvent' && payload.step === 'event.received',
  );
  const renderDoneTs = findTs(
    (payload) =>
      payload.block === 'aiClientPatch' && payload.step === 'event.render.done',
  );
  const remoteSyncCount = relevant.filter((entry) => {
    const payload = entry.parsed || {};
    return (
      payload.block === 'aiRecomputeDispatch' &&
      payload.step === 'requestRecompute.dispatch' &&
      payload.reason === 'remote-sync'
    );
  }).length;

  return {
    eventCount: relevant.length,
    remoteSyncCount,
    durationsMs: {
      dispatchToRpc:
        Number.isFinite(dispatchTs) && Number.isFinite(rpcStartTs)
          ? Math.max(0, rpcStartTs - dispatchTs)
          : null,
      rpcToEvent:
        Number.isFinite(rpcStartTs) && Number.isFinite(eventReceivedTs)
          ? Math.max(0, eventReceivedTs - rpcStartTs)
          : null,
      eventToRender:
        Number.isFinite(eventReceivedTs) && Number.isFinite(renderDoneTs)
          ? Math.max(0, renderDoneTs - eventReceivedTs)
          : null,
      dispatchToRender:
        Number.isFinite(dispatchTs) && Number.isFinite(renderDoneTs)
          ? Math.max(0, renderDoneTs - dispatchTs)
          : null,
      inputCommitToRender:
        Number.isFinite(inputCommitTs) && Number.isFinite(renderDoneTs)
          ? Math.max(0, renderDoneTs - inputCommitTs)
          : null,
    },
    recentEvents: relevant.slice(-20).map((entry) => entry.parsed),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  if (!args.scriptPath) {
    const discoveredScripts = await discoverAllScripts();
    if (!discoveredScripts.length) {
      throw new Error('No DSL scripts found in tests/e2e-dsl.');
    }
    const aggregate = {
      success: true,
      scriptCount: discoveredScripts.length,
      scripts: [],
    };
    for (let index = 0; index < discoveredScripts.length; index += 1) {
      const nextArgs = parseArgs([...process.argv.slice(2), '--script', discoveredScripts[index]]);
      try {
        const runResult = await executeSingleScript(nextArgs);
        aggregate.scripts.push({
          scriptPath: path.resolve(process.cwd(), discoveredScripts[index]),
          stepCount: Array.isArray(runResult.steps) ? runResult.steps.length : 0,
          ok: true,
          workbook: runResult.workbook,
          cleanup: runResult.cleanup || null,
          testSheet: runResult.testSheet || null,
        });
      } catch (error) {
        aggregate.success = false;
        aggregate.scripts.push({
          scriptPath: path.resolve(process.cwd(), discoveredScripts[index]),
          ok: false,
          error: String(error && error.message ? error.message : error || ''),
        });
      }
    }
    debugLog(
      'dslE2E',
      JSON.stringify(
        {
          ...aggregate,
        },
        null,
        2,
      ),
    );
    process.exit(aggregate.success ? 0 : 1);
  }

  const result = await executeSingleScript(args);
  debugLog('dslE2E', JSON.stringify(result, null, 2));
  if (!result.success) process.exit(1);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error && error.message ? error.message : String(error));
  process.exit(1);
});
