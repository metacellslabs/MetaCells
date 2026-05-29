import { getDefaultDebugBaseUrl } from '../lib/service-defaults.js';

const AUTH_STORAGE_KEY = 'metacells.auth.session';

export function buildWorkbookTargetUrl(options = {}) {
  const url = String(options.url || '').trim();
  if (url) return url;
  const sheetId = String(options.sheetId || '').trim();
  if (!sheetId) {
    throw new Error('Pass url or sheetId.');
  }
  const baseUrl = String(options.baseUrl || getDefaultDebugBaseUrl() || '').replace(/\/+$/, '');
  const encodedSheetId = encodeURIComponent(sheetId);
  const tabId = String(options.tabId || '').trim();
  if (tabId) {
    return `${baseUrl}/metacell/${encodedSheetId}/${encodeURIComponent(tabId)}`;
  }
  return `${baseUrl}/metacell/${encodedSheetId}`;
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

function normalizeCellList(values) {
  return (Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim().toUpperCase())
    .filter(Boolean);
}

function normalizeOptionalString(value) {
  return String(value || '').trim();
}

function normalizeAuthSessionJson(value) {
  const raw = normalizeOptionalString(value);
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    const accessToken = normalizeOptionalString(parsed.accessToken);
    const refreshToken = normalizeOptionalString(parsed.refreshToken);
    if (!accessToken && !refreshToken) return '';
    return JSON.stringify({
      accessToken,
      refreshToken,
      expiresAt: normalizeOptionalString(parsed.expiresAt),
      user: parsed.user && typeof parsed.user === 'object' ? { ...parsed.user } : null,
    });
  } catch (_error) {
    return '';
  }
}

async function installAuthSession(page, authSessionJson) {
  const normalizedAuthSessionJson = normalizeAuthSessionJson(authSessionJson);
  if (!normalizedAuthSessionJson) return;
  await page.evaluateOnNewDocument(
    ({ storageKey, sessionJson }) => {
      try {
        window.localStorage.setItem(storageKey, sessionJson);
      } catch (_error) {}
    },
    {
      storageKey: AUTH_STORAGE_KEY,
      sessionJson: normalizedAuthSessionJson,
    },
  );
}

function createBrowserLogCollector(page) {
  const browserLogs = [];
  function append(entry) {
    browserLogs.push(entry);
    if (browserLogs.length > 200) {
      browserLogs.splice(0, browserLogs.length - 200);
    }
  }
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
    append(entry);
  });
  page.on('pageerror', (error) => {
    append({
      type: 'pageerror',
      text: String(error && error.message ? error.message : error || ''),
    });
  });
  page.on('requestfailed', (request) => {
    append({
      type: 'requestfailed',
      text: [
        request.method(),
        request.url(),
        request.failure() ? request.failure().errorText : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
  });
  return browserLogs;
}

async function collectDebugGlobals(page, timeoutMs, browserLogs) {
  try {
    await page.waitForFunction(
      () =>
        !!(
          window.__debugApp &&
          window.__debugStorage &&
          window.__debugSyncController
        ),
      { timeout: timeoutMs },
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
    throw new Error(
      `${String(error && error.message ? error.message : error || '')}\n` +
        `${JSON.stringify({ diagnostics, browserLogs }, null, 2)}`,
    );
  }
}

async function capturePageState(page, options = {}) {
  const normalizedAuthSessionJson = normalizeAuthSessionJson(options.authSessionJson);
  return await page.evaluate(
    async ({ tabId, cells, waitMs, includeWorkbookSnapshot, authStorageKey, authSessionJson }) => {
      function sleep(ms) {
        return new Promise((resolve) => window.setTimeout(resolve, ms));
      }

      function readInjectedAccessToken() {
        if (authSessionJson) {
          try {
            window.localStorage.setItem(authStorageKey, authSessionJson);
            const parsed = JSON.parse(authSessionJson);
            return String((parsed && parsed.accessToken) || '').trim();
          } catch (_error) {}
        }
        try {
          const stored = window.localStorage.getItem(authStorageKey);
          const parsed = stored ? JSON.parse(stored) : null;
          return String((parsed && parsed.accessToken) || '').trim();
        } catch (_error) {
          return '';
        }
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
        const accessToken = readInjectedAccessToken();
        const headers = { 'Content-Type': 'application/json' };
        if (accessToken) {
          headers.Authorization = `Bearer ${accessToken}`;
        }
        const response = await fetch('/api/rpc', {
          method: 'POST',
          headers,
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
        typeof app.getClientCellDebugSnapshotAsync === 'function'
          ? await app.getClientCellDebugSnapshotAsync(normalizedCells, {
              includeSelection: true,
            })
          : (typeof app.getClientCellDebugSnapshot === 'function'
              ? app.getClientCellDebugSnapshot(normalizedCells, {
                  includeSelection: true,
                })
              : null);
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
      if (normalizedCells.length && app.sheetDocumentId && activeSheetId) {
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
      tabId: options.tabId,
      cells: options.cells,
      waitMs: options.waitMs,
      includeWorkbookSnapshot: options.includeWorkbookSnapshot,
      authStorageKey: AUTH_STORAGE_KEY,
      authSessionJson: normalizedAuthSessionJson,
    },
  );
}

export async function captureWorkbookDebugSnapshot(options = {}) {
  const normalizedOptions = {
    baseUrl: String(options.baseUrl || getDefaultDebugBaseUrl() || ''),
    url: String(options.url || ''),
    sheetId: String(options.sheetId || ''),
    tabId: String(options.tabId || ''),
    cells: normalizeCellList(options.cells),
    waitMs: Number.isFinite(Number(options.waitMs)) ? Math.max(0, Number(options.waitMs)) : 1500,
    timeoutMs:
      Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : 30000,
    includeWorkbookSnapshot: options.includeWorkbookSnapshot === true,
    headless: options.headless !== false,
    userDataDir: normalizeOptionalString(options.userDataDir),
    authSessionJson: normalizeOptionalString(options.authSessionJson),
  };
  const targetUrl = buildWorkbookTargetUrl(normalizedOptions);
  const puppeteerModule = await loadPuppeteer();
  const puppeteer = puppeteerModule.default || puppeteerModule;
  const browser = await puppeteer.launch({
    headless: normalizedOptions.headless,
    ...(normalizedOptions.userDataDir ? { userDataDir: normalizedOptions.userDataDir } : {}),
    defaultViewport: {
      width: 1600,
      height: 1100,
      deviceScaleFactor: 1,
    },
  });

  try {
    const page = await browser.newPage();
    await installAuthSession(page, normalizedOptions.authSessionJson);
    const browserLogs = createBrowserLogCollector(page);
    page.setDefaultTimeout(normalizedOptions.timeoutMs);
    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: normalizedOptions.timeoutMs,
    });
    await collectDebugGlobals(page, normalizedOptions.timeoutMs, browserLogs);
    const result = await capturePageState(page, normalizedOptions);
    if (
      result &&
      result.workbook &&
      result.workbook.workbookSnapshot &&
      !normalizedOptions.includeWorkbookSnapshot
    ) {
      result.workbook.workbookSnapshot = null;
    }
    result.browserLogs = browserLogs.slice();
    return result;
  } finally {
    await browser.close();
  }
}
