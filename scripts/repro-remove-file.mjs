import puppeteer from 'puppeteer';
import { debugLog } from '../imports/lib/debug-log.js';
import { getDefaultDebugBaseUrl } from '../lib/service-defaults.js';

const TARGET_URL =
  process.argv[2] ||
  `${getDefaultDebugBaseUrl()}/metacell/fd0a6d09d362522b5e33e57a/sheet-1`;

async function main() {
  const browser = await puppeteer.launch({
    headless: true,
    defaultViewport: { width: 1600, height: 1100, deviceScaleFactor: 1 },
  });

  try {
    const page = await browser.newPage();
    await page.goto(TARGET_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(
      () => !!window.__debugApp && !!window.__debugStorage,
      { timeout: 30000 },
    );
    await page.evaluate(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 1500));
    });

    const result = await page.evaluate(() => {
      const app = window.__debugApp;
      const storage = app.storage;
      const sheetId =
        typeof app.getVisibleSheetId === 'function'
          ? String(app.getVisibleSheetId() || '')
          : String(app.activeSheetId || '');

      const beforeRaw = app.buildAttachmentSource({
        name: 'test.txt',
        type: 'text/plain',
        content: 'hello',
        pending: false,
        converting: false,
        sheetDocumentId: app.sheetDocumentId,
        sheetId,
        cellId: 'D8',
      });
      app.captureHistorySnapshot('tmp:D8');
      app.applyRawCellUpdate(sheetId, 'D8', beforeRaw);
      app.renderCurrentSheetFromStorage();

      const input = app.inputById && app.inputById.D8 ? app.inputById.D8 : null;
      const output =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-output')
          : null;
      const before = {
        raw:
          storage && typeof storage.getCellValue === 'function'
            ? storage.getCellValue(sheetId, 'D8')
            : null,
        outputHtml: output ? String(output.innerHTML || '') : '',
        outputText: output ? String(output.textContent || '') : '',
      };

      if (!input) {
        return { before, after: null, error: 'Missing D8 input' };
      }

      return { before, after: null, error: '' };
    });

    await page.evaluate(() => {
      const app = window.__debugApp;
      window.__removeFileTrace = [];
      if (app && typeof app.applyRawCellUpdate === 'function' && !app.__removeFileWrapped) {
        const originalApplyRawCellUpdate = app.applyRawCellUpdate.bind(app);
        app.applyRawCellUpdate = function wrappedApplyRawCellUpdate(sheetId, cellId, rawValue, meta) {
          window.__removeFileTrace.push({
            type: 'applyRawCellUpdate',
            sheetId: String(sheetId || ''),
            cellId: String(cellId || '').toUpperCase(),
            rawValue: String(rawValue == null ? '' : rawValue),
            meta: meta && typeof meta === 'object' ? { ...meta } : meta,
          });
          return originalApplyRawCellUpdate(sheetId, cellId, rawValue, meta);
        };
        app.__removeFileWrapped = true;
      }
      if (app && app.storage && typeof app.storage.setCellValue === 'function' && !app.storage.__removeFileWrapped) {
        const originalSetCellValue = app.storage.setCellValue.bind(app.storage);
        app.storage.setCellValue = function wrappedSetCellValue(sheetId, cellId, value, meta) {
          window.__removeFileTrace.push({
            type: 'storage.setCellValue',
            sheetId: String(sheetId || ''),
            cellId: String(cellId || '').toUpperCase(),
            rawValue: String(value == null ? '' : value),
            meta: meta && typeof meta === 'object' ? { ...meta } : meta,
          });
          return originalSetCellValue(sheetId, cellId, value, meta);
        };
        app.storage.__removeFileWrapped = true;
      }
    });

    await page.evaluate(() => {
      const input = window.__debugApp.inputById.D8;
      const trigger =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-actions .cell-action-trigger')
          : null;
      if (!trigger) throw new Error('Missing D8 action trigger');
      trigger.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
      );
    });
    await page.waitForFunction(() => {
      const input = window.__debugApp.inputById.D8;
      const menu =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-action-menu')
          : null;
      return !!(menu && !menu.hidden && menu.querySelector('[data-menu-action="attachment-remove"]'));
    }, { timeout: 5000 });
    const menuSnapshot = await page.evaluate(() => {
      const input = window.__debugApp.inputById.D8;
      const menu =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-action-menu')
          : null;
      return menu ? String(menu.innerHTML || '') : '';
    });
    await page.evaluate(() => {
      const input = window.__debugApp.inputById.D8;
      const item =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-action-menu [data-menu-action="attachment-remove"]')
          : null;
      if (!item) throw new Error('Missing D8 attachment-remove item');
      item.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
      );
    });
    await page.evaluate(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 300));
    });

    const after = await page.evaluate(async () => {
      const app = window.__debugApp;
      const storage = app.storage;
      const sheetId =
        typeof app.getVisibleSheetId === 'function'
          ? String(app.getVisibleSheetId() || '')
          : String(app.activeSheetId || '');
      const input = app.inputById && app.inputById.D8 ? app.inputById.D8 : null;
      const output =
        input && input.parentElement
          ? input.parentElement.querySelector('.cell-output')
          : null;
      return {
        raw:
          storage && typeof storage.getCellValue === 'function'
            ? storage.getCellValue(sheetId, 'D8')
            : null,
        outputHtml: output ? String(output.innerHTML || '') : '',
        outputText: output ? String(output.textContent || '') : '',
        client:
          typeof app.getClientCellDebugSnapshotAsync === 'function'
            ? await app.getClientCellDebugSnapshotAsync(['D8'])
            : (typeof app.getClientCellDebugSnapshot === 'function'
                ? app.getClientCellDebugSnapshot(['D8'])
                : null),
        trace: Array.isArray(window.__removeFileTrace)
          ? window.__removeFileTrace.slice()
          : [],
      };
    });

    debugLog(
      'reproRemoveFile',
      JSON.stringify({ ...result, menuSnapshot, after }, null, 2),
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
