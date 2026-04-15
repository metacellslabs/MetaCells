import fs from 'node:fs/promises';
import path from 'node:path';
import { debugLog } from '../imports/lib/debug-log.js';
import { getDefaultDebugBaseUrl } from '../lib/service-defaults.js';
import {
  buildWorkbookTargetUrl,
  captureWorkbookDebugSnapshot,
} from './workbook-debug-core.mjs';

function parseArgs(argv) {
  const args = {
    baseUrl: getDefaultDebugBaseUrl(),
    url: '',
    sheetId: '',
    tabId: '',
    cells: [],
    outputPath: '',
    waitMs: 1500,
    timeoutMs: 30000,
    includeWorkbookSnapshot: false,
    headless: true,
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
    if (token === '--cells' && nextValue) {
      args.cells = nextValue
        .split(',')
        .map((item) => String(item || '').trim().toUpperCase())
        .filter(Boolean);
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
    if (token === '--full-workbook') {
      args.includeWorkbookSnapshot = true;
      continue;
    }
    if (token === '--headful') {
      args.headless = false;
      continue;
    }
  }
  return args;
}

function printUsage() {
  debugLog(
    'debugWorkbookClient',
    [
      'Usage:',
      '  node scripts/debug-workbook-client.mjs --sheet <sheetId> [--tab <tabId>] [--cells E8,E11]',
      '  node scripts/debug-workbook-client.mjs --url <fullWorkbookUrl> [--cells E8,E11]',
      '',
      'Options:',
      `  --base-url <url>       Default: ${getDefaultDebugBaseUrl()}`,
      '  --wait <ms>            Extra settle delay after page/debug globals are ready',
      '  --timeout <ms>         Default: 30000',
      '  --output <path>        Write JSON to file instead of stdout only',
      '  --full-workbook        Include full workbook snapshot in output',
      '  --headful              Run Chrome non-headless',
    ].join('\n'),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (
    process.argv.includes('--help') ||
    process.argv.includes('-h')
  ) {
    printUsage();
    process.exit(0);
  }

  const targetUrl = buildWorkbookTargetUrl(args);
  const result = await captureWorkbookDebugSnapshot({
    url: targetUrl,
    tabId: args.tabId,
    cells: args.cells,
    waitMs: args.waitMs,
    timeoutMs: args.timeoutMs,
    includeWorkbookSnapshot: args.includeWorkbookSnapshot,
    headless: args.headless,
  });

  if (args.outputPath) {
    const outputPath = path.resolve(process.cwd(), args.outputPath);
    await fs.writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.error(`Saved debug snapshot to ${outputPath}`);
  }

  debugLog('debugWorkbookClient', JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exit(1);
});
