import fs from 'node:fs/promises';
import path from 'node:path';
import { debugLog } from '../imports/lib/debug-log.js';

function parseArgs(argv) {
  const args = {
    baseUrl: process.env.METACELLS_DEBUG_BASE_URL || 'http://127.0.0.1:3400',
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

function buildTargetUrl(args) {
  if (args.url) return String(args.url);
  if (!args.sheetId) {
    throw new Error('Pass --url or --sheet <sheetId>.');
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
    'debugWorkbookClient',
    [
      'Usage:',
      '  node scripts/debug-workbook-client.mjs --sheet <sheetId> [--tab <tabId>] [--cells E8,E11]',
      '  node scripts/debug-workbook-client.mjs --url <fullWorkbookUrl> [--cells E8,E11]',
      '',
      'Options:',
      '  --base-url <url>       Default: http://127.0.0.1:3400',
      '  --wait <ms>            Extra settle delay after page/debug globals are ready',
      '  --timeout <ms>         Default: 30000',
      '  --output <path>        Write JSON to file instead of stdout only',
      '  --full-workbook        Include full workbook snapshot in output',
      '  --headful              Run Chrome non-headless',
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (
    process.argv.includes('--help') ||
    process.argv.includes('-h')
  ) {
    printUsage();
    process.exit(0);
  }

  const targetUrl = buildTargetUrl(args);
  const puppeteerModule = await loadPuppeteer();
  const puppeteer = puppeteerModule.default || puppeteerModule;
  const browser = await puppeteer.launch({
    headless: args.headless,
    defaultViewport: {
      width: 1600,
      height: 1100,
      deviceScaleFactor: 1,
    },
  });

  try {
    const page = await browser.newPage();
    const browserLogs = [];
    page.on('console', async (msg) => {
      const entry = {
        type: msg.type(),
        text: msg.text(),
      };
      try {
        const args = await Promise.all(
          msg.args().map(async (handle) => {
            try {
              return await handle.jsonValue();
            } catch (_error) {
              return undefined;
            }
          }),
        );
        if (args.some((value) => typeof value !== 'undefined')) {
          entry.args = args;
        }
      } catch (_error) {}
      browserLogs.push(entry);
      if (browserLogs.length > 200) {
        browserLogs.splice(0, browserLogs.length - 200);
      }
    });
    page.on('pageerror', (error) => {
      browserLogs.push({
        type: 'pageerror',
        text: String(error && error.message ? error.message : error || ''),
      });
      if (browserLogs.length > 200) {
        browserLogs.splice(0, browserLogs.length - 200);
      }
    });
    page.on('requestfailed', (request) => {
      browserLogs.push({
        type: 'requestfailed',
        text: [
          request.method(),
          request.url(),
          request.failure() ? request.failure().errorText : '',
        ]
          .filter(Boolean)
          .join(' '),
      });
      if (browserLogs.length > 200) {
        browserLogs.splice(0, browserLogs.length - 200);
      }
    });
    page.setDefaultTimeout(args.timeoutMs);
    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: args.timeoutMs,
    });

    try {
      await page.waitForFunction(
        () =>
          !!(
            window.__debugApp &&
            window.__debugStorage
          ),
        { timeout: args.timeoutMs },
      );
    } catch (error) {
      const diagnostics = await page.evaluate(() => ({
        href: String(window.location.href || ''),
        title: String(document.title || ''),
        readyState: String(document.readyState || ''),
        hasDebugApp: !!window.__debugApp,
        hasDebugStorage: !!window.__debugStorage,
        hasDebugSyncController: !!window.__debugSyncController,
        bodyText: String(document.body ? document.body.innerText || '' : '').slice(0, 1500),
      }));
      const wrappedError = new Error(
        `${String(error && error.message ? error.message : error || '')}\n` +
          `${JSON.stringify({ diagnostics, browserLogs }, null, 2)}`,
      );
      throw wrappedError;
    }

    const result = await page.evaluate(
      async ({ tabId, cells, waitMs, includeWorkbookSnapshot }) => {
        function sleep(ms) {
          return new Promise((resolve) => window.setTimeout(resolve, ms));
        }

        function summarizeWorkbookSnapshotLocal(snapshot) {
          const workbook = snapshot && typeof snapshot === 'object' ? snapshot : null;
          const tabs = Array.isArray(workbook && workbook.tabs) ? workbook.tabs : [];
          const sheets =
            workbook && workbook.sheets && typeof workbook.sheets === 'object'
              ? workbook.sheets
              : {};
          const sheetSummaries = Object.keys(sheets)
            .sort()
            .map((sheetId) => {
              const sheet =
                sheets[sheetId] && typeof sheets[sheetId] === 'object'
                  ? sheets[sheetId]
                  : {};
              const sheetCells =
                sheet.cells && typeof sheet.cells === 'object' ? sheet.cells : {};
              return {
                sheetId: String(sheetId || ''),
                name: String(sheet.name || ''),
                type: String(sheet.type || ''),
                cellCount: Object.keys(sheetCells).length,
              };
            });
          return {
            activeTabId: String((workbook && workbook.activeTabId) || ''),
            aiMode: String((workbook && workbook.aiMode) || ''),
            tabCount: tabs.length,
            tabs: tabs.map((tab) => ({
              id: String((tab && tab.id) || ''),
              name: String((tab && tab.name) || ''),
              type: String((tab && tab.type) || ''),
            })),
            sheetCount: sheetSummaries.length,
            sheets: sheetSummaries,
            namedCellCount:
              workbook && workbook.namedCells && typeof workbook.namedCells === 'object'
                ? Object.keys(workbook.namedCells).length
                : 0,
          };
        }

        async function rpcCall(method, ...params) {
          const response = await fetch('/api/rpc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ method, params }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok || payload.error) {
            throw new Error(
              String(
                payload.error ||
                  payload.reason ||
                  response.statusText ||
                  response.status ||
                  'rpc_failed',
              ),
            );
          }
          return payload.result;
        }

        const app = window.__debugApp;
        const storage = window.__debugStorage;
        const syncController = window.__debugSyncController;
        if (!app || !storage || !syncController) {
          throw new Error('Debug globals are not available on this page.');
        }

        if (tabId && typeof app.switchToSheet === 'function') {
          app.switchToSheet(String(tabId || ''));
        }

        if (waitMs > 0) {
          await sleep(Number(waitMs) || 0);
        }

        const normalizedCells = Array.isArray(cells)
          ? cells.map((item) => String(item || '').trim().toUpperCase()).filter(Boolean)
          : [];

        const activeSheetId =
          typeof app.getVisibleSheetId === 'function'
            ? String(app.getVisibleSheetId() || '')
            : String(app.activeSheetId || '');
        const workbookSnapshot =
          storage && typeof storage.snapshot === 'function' ? storage.snapshot() : null;
        const clientCellSnapshot =
          typeof app.getClientCellDebugSnapshot === 'function'
            ? app.getClientCellDebugSnapshot(normalizedCells, { includeSelection: true })
            : null;
        const syncState =
          typeof syncController.getState === 'function' ? syncController.getState() : null;
        const syncLog =
          typeof syncController.getDebugLog === 'function'
            ? syncController.getDebugLog()
            : [];
        const wsSnapshot =
          typeof app.getWebSocketDebugSnapshot === 'function'
            ? app.getWebSocketDebugSnapshot()
            : null;

        let serverCellSnapshot = null;
        let serverCellSnapshotError = '';
        if (
          normalizedCells.length &&
          typeof rpcCall === 'function' &&
          app.sheetDocumentId &&
          activeSheetId
        ) {
          try {
            serverCellSnapshot = await rpcCall(
              'sheets.debugCellState',
              String(app.sheetDocumentId || ''),
              activeSheetId,
              normalizedCells,
            );
          } catch (error) {
            serverCellSnapshotError = String(
              error && error.message ? error.message : error || '',
            );
          }
        }

        const domCells = normalizedCells.map((cellId) => {
          const input =
            app.inputById && Object.prototype.hasOwnProperty.call(app.inputById, cellId)
              ? app.inputById[cellId]
              : null;
          const cell = input && input.parentElement ? input.parentElement : null;
          const output =
            cell && typeof cell.querySelector === 'function'
              ? cell.querySelector('.cell-output')
              : null;
          return {
            cellId,
            existsInDom: !!cell,
            isMountedInput: !!input,
            isActive: !!(
              input &&
              typeof app.getActiveCellInput === 'function' &&
              app.getActiveCellInput() === input
            ),
            isEditing: !!(
              input &&
              typeof app.isEditingCell === 'function' &&
              app.isEditingCell(input)
            ),
            className: cell ? String(cell.className || '') : '',
            inputValue: input ? String(input.value || '') : '',
            outputText: output ? String(output.textContent || '') : '',
            stateAttr:
              cell && typeof cell.getAttribute === 'function'
                ? String(cell.getAttribute('data-cell-state') || '')
                : '',
          };
        });

        return {
          capturedAt: new Date().toISOString(),
          browserLogs: [],
          location: {
            href: String(window.location.href || ''),
            pathname: String(window.location.pathname || ''),
          },
          workbook: {
            sheetDocumentId: String(app.sheetDocumentId || ''),
            activeSheetId,
            activeCellId:
              typeof app.getSelectionActiveCellId === 'function'
                ? String(app.getSelectionActiveCellId() || '')
                : String(app.activeCellId || ''),
            workbookSummary: summarizeWorkbookSnapshotLocal(workbookSnapshot),
            workbookSnapshot: includeWorkbookSnapshot ? workbookSnapshot : null,
          },
          sync: {
            state: syncState,
            pendingPersistence:
              typeof syncController.hasPendingPersistence === 'function'
                ? syncController.hasPendingPersistence()
                : null,
            log: syncLog,
          },
          websocket: wsSnapshot,
          cells: {
            requested: normalizedCells,
            dom: domCells,
            client: clientCellSnapshot,
            server: serverCellSnapshot,
            serverError: serverCellSnapshotError,
          },
        };
      },
      {
        tabId: args.tabId,
        cells: args.cells,
        waitMs: args.waitMs,
        includeWorkbookSnapshot: args.includeWorkbookSnapshot,
      },
    );

    if (
      result &&
      result.workbook &&
      result.workbook.workbookSnapshot &&
      !args.includeWorkbookSnapshot
    ) {
      result.workbook.workbookSnapshot = null;
    }
    result.browserLogs = browserLogs.slice();

    if (args.outputPath) {
      const outputPath = path.resolve(process.cwd(), args.outputPath);
      await fs.writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      console.error(`Saved debug snapshot to ${outputPath}`);
    }

    debugLog('debugWorkbookClient', JSON.stringify(result, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exit(1);
});
