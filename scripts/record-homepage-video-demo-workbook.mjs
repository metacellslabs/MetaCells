import path from 'node:path';

import puppeteer from 'puppeteer';

import { closeDatabase, connectToDatabase } from '../lib/db.js';
import { AppUsers, issueAppAuthSession } from '../imports/api/auth/index.js';

const DEFAULT_URL = process.env.HOMEPAGE_DEMO_WORKBOOK_URL || '';
const OUTPUT_PATH =
  process.env.HOMEPAGE_DEMO_RECORDING ||
  path.resolve(
    new URL('..', import.meta.url).pathname,
    '../website/generated-media/homepage-local-workbook-walkthrough.webm',
  );
const USER_DATA_DIR =
  process.env.METACELLS_CELL_STATE_BROWSER_PROFILE_DIR ||
  `${process.env.HOME || ''}/.metacells/cell-state-mcp-chrome`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function buildLocalAuthSession() {
  if (process.env.METACELLS_RECORD_AUTH !== '1') return null;
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required when METACELLS_RECORD_AUTH=1.');
  }
  await connectToDatabase({ backend: 'postgres', databaseUrl: process.env.DATABASE_URL });
  try {
    const user = await AppUsers.findOneAsync({}, { sort: { createdAt: 1, _id: 1 } });
    if (!user || !user._id) {
      throw new Error('No local app user found for recording auth.');
    }
    return issueAppAuthSession(user);
  } finally {
    await closeDatabase().catch(() => {});
  }
}

async function highlight(page, cells, text, duration = 3200) {
  await page.evaluate(
    ({ cells: nextCells, text: nextText }) => {
      document.querySelectorAll('.recording-highlight').forEach((node) => {
        node.classList.remove('recording-highlight');
      });
      nextCells.forEach((cellId) => {
        document
          .querySelectorAll(`[data-cell-id="${String(cellId).toUpperCase()}"]`)
          .forEach((node) => {
            const td = node.closest('td[data-cell-id]') || node;
            td.classList.add('recording-highlight');
          });
      });
      const caption = document.querySelector('.recording-caption');
      if (caption) caption.textContent = nextText;
    },
    { cells, text },
  );
  await sleep(duration);
}

async function main() {
  if (!DEFAULT_URL) {
    throw new Error('HOMEPAGE_DEMO_WORKBOOK_URL is required.');
  }
  const authSession = await buildLocalAuthSession();

  const browser = await puppeteer.launch({
    headless: 'new',
    userDataDir: USER_DATA_DIR,
    defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--window-size=1280,720',
    ],
  });

  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument((session) => {
      window.localStorage.setItem('metacells.workbookTheme', 'dark');
      document.documentElement.setAttribute('data-theme', 'dark');
      if (document.body) document.body.setAttribute('data-theme', 'dark');
      if (session && session.accessToken) {
        window.localStorage.setItem('metacells.auth.session', JSON.stringify(session));
      }
    }, authSession);

    await page.goto(DEFAULT_URL, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForSelector('td[data-cell-id="A1"]', { timeout: 60000 });
    await page.waitForFunction(
      () =>
        String(document.querySelector('td[data-cell-id="A1"]')?.textContent || '').includes(
          'Source video',
        ) &&
        String(document.querySelector('td[data-cell-id="J1"]')?.textContent || '').includes(
          'Approval',
        ),
      { timeout: 60000 },
    );
    await sleep(1200);
    await page.evaluate(() => {
      document.body.classList.add('recording-homepage-demo');
      const style = document.createElement('style');
      style.textContent = `
        html, body {
          background: #05060a !important;
          color: #e8eef6 !important;
          overflow: hidden !important;
        }
        html,
        body,
        #react-target,
        [data-theme] {
          --mc-bg: #05060a !important;
          --mc-surface: #090d14 !important;
          --mc-surface-elevated: #0d121c !important;
          --mc-border: rgba(255, 255, 255, 0.14) !important;
          --mc-text: #f4f7fb !important;
          --mc-text-muted: #9aa8b8 !important;
        }
        .recording-homepage-demo .topbar,
        .recording-homepage-demo [data-testid="app-sidebar"],
        .recording-homepage-demo .sheet-formula-bar,
        .recording-homepage-demo .workbook-topbar {
          opacity: 0.92;
        }
        .recording-homepage-demo .sheet-page,
        .recording-homepage-demo .workbook-editor,
        .recording-homepage-demo .spreadsheet-app {
          background: #05060a !important;
          color: #e8eef6 !important;
        }
        .recording-homepage-demo header,
        .recording-homepage-demo nav,
        .recording-homepage-demo main,
        .recording-homepage-demo section,
        .recording-homepage-demo [role="toolbar"],
        .recording-homepage-demo .toolbar,
        .recording-homepage-demo .sheet-formula-bar,
        .recording-homepage-demo .workbook-topbar {
          background-color: #070b12 !important;
          color: #e8eef6 !important;
          border-color: rgba(255, 255, 255, 0.12) !important;
        }
        .recording-homepage-demo .formula-bar,
        .recording-homepage-demo .formula-bar *,
        .recording-homepage-demo .formula-bar-row,
        .recording-homepage-demo .formula-bar-row *,
        .recording-homepage-demo .formula-bar button,
        .recording-homepage-demo .formula-bar input,
        .recording-homepage-demo .formula-bar textarea,
        .recording-homepage-demo .formula-bar select,
        .recording-homepage-demo [class*="toolbar"],
        .recording-homepage-demo [class*="toolbar"] *,
        .recording-homepage-demo [class*="topbar"],
        .recording-homepage-demo [class*="topbar"] * {
          background-color: #070b12 !important;
          background-image: none !important;
          color: #eef4fb !important;
          -webkit-text-fill-color: #eef4fb !important;
          border-color: rgba(255, 255, 255, 0.14) !important;
          box-shadow: none !important;
        }
        .recording-homepage-demo .formula-bar svg,
        .recording-homepage-demo [class*="toolbar"] svg,
        .recording-homepage-demo [class*="topbar"] svg {
          color: #eef4fb !important;
          fill: none !important;
          stroke: currentColor !important;
        }
        .recording-homepage-demo .workbook-editor,
        .recording-homepage-demo .spreadsheet-app,
        .recording-homepage-demo .grid-root,
        .recording-homepage-demo table {
          font-size: 11px !important;
        }
        .recording-homepage-demo .grid-scroll-container,
        .recording-homepage-demo .grid-container,
        .recording-homepage-demo .spreadsheet-grid-container {
          transform: scale(0.74);
          transform-origin: top left;
          width: 135% !important;
          height: 135% !important;
        }
        .recording-homepage-demo td[data-cell-id] {
          background: #080c13 !important;
          color: #edf3fa !important;
          -webkit-text-fill-color: #edf3fa !important;
          border-color: rgba(255, 255, 255, 0.12) !important;
          overflow: hidden !important;
          position: relative !important;
          transition: box-shadow 180ms ease, outline-color 180ms ease, filter 180ms ease;
        }
        .recording-homepage-demo td[data-cell-id] .cell-output,
        .recording-homepage-demo td[data-cell-id] .cell-output *,
        .recording-homepage-demo td[data-cell-id] .attachment-chip,
        .recording-homepage-demo td[data-cell-id] .attachment-chip * {
          color: #edf3fa !important;
          -webkit-text-fill-color: #edf3fa !important;
          opacity: 1 !important;
          visibility: visible !important;
          mix-blend-mode: normal !important;
        }
        .recording-homepage-demo td[data-cell-id] .cell-output {
          display: block !important;
          position: absolute !important;
          inset: 6px 8px !important;
          z-index: 20 !important;
          max-height: calc(100% - 12px) !important;
          overflow: hidden !important;
          white-space: normal !important;
          line-height: 1.18 !important;
          pointer-events: none !important;
        }
        .recording-homepage-demo .cell-anchor-input,
        .recording-homepage-demo [data-testid="grid-cell-input"] {
          background: transparent !important;
          border-color: transparent !important;
          opacity: 0 !important;
          color: transparent !important;
          -webkit-text-fill-color: transparent !important;
        }
        .recording-homepage-demo th,
        .recording-homepage-demo [role="columnheader"],
        .recording-homepage-demo [role="rowheader"] {
          background: #0d131d !important;
          color: #b7c4d3 !important;
          border-color: rgba(255, 255, 255, 0.12) !important;
        }
        .recording-homepage-demo input,
        .recording-homepage-demo textarea,
        .recording-homepage-demo button,
        .recording-homepage-demo select {
          background-color: #0b1018 !important;
          color: #e8eef6 !important;
          border-color: rgba(255, 255, 255, 0.16) !important;
        }
        .recording-homepage-demo td[data-cell-id] video,
        .recording-homepage-demo td[data-cell-id] img {
          max-height: 86px !important;
          object-fit: cover !important;
        }
        .recording-homepage-demo .recording-highlight {
          outline: 3px solid #7df7ce !important;
          outline-offset: -3px !important;
          box-shadow: inset 0 0 0 1px rgba(125, 247, 206, 0.8), 0 0 26px rgba(125, 247, 206, 0.35) !important;
          position: relative;
          z-index: 3;
        }
        .recording-caption {
          position: fixed;
          left: 34px;
          right: 34px;
          bottom: 28px;
          z-index: 999999;
          min-height: 54px;
          padding: 16px 20px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          border-radius: 14px;
          background: rgba(3, 5, 10, 0.78);
          color: #f7f9fb;
          font: 500 22px/1.35 Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          letter-spacing: 0;
          box-shadow: 0 18px 52px rgba(0, 0, 0, 0.48);
          backdrop-filter: blur(18px);
        }
        .recording-badge {
          position: fixed;
          right: 34px;
          top: 24px;
          z-index: 999999;
          padding: 9px 12px;
          border: 1px solid rgba(125, 247, 206, 0.28);
          border-radius: 999px;
          background: rgba(4, 8, 14, 0.76);
          color: #b9ffe8;
          font: 600 12px/1 Inter, system-ui, sans-serif;
          letter-spacing: 0;
          text-transform: uppercase;
        }
      `;
      document.head.appendChild(style);

      const caption = document.createElement('div');
      caption.className = 'recording-caption';
      caption.textContent = 'A local MetaCells workbook opens in dark mode.';
      document.body.appendChild(caption);

      const badge = document.createElement('div');
      badge.className = 'recording-badge';
      badge.textContent = '5 x 10 cells visible';
      document.body.appendChild(badge);

      window.scrollTo(0, 0);
      const firstCell = document.querySelector('td[data-cell-id="A1"]');
      if (firstCell && firstCell.scrollIntoView) {
        firstCell.scrollIntoView({ block: 'start', inline: 'start' });
      }
    });

    const recorder = await page.screencast({
      path: OUTPUT_PATH,
    });

    await highlight(
      page,
      ['A1', 'B1', 'C1', 'D1'],
      'The workflow starts with the source video and its first frame as real attachment cells.',
      3600,
    );
    await highlight(
      page,
      ['A2', 'B2', 'D2', 'E2'],
      'The prompt cell writes the exact narration that appears after the reveal.',
      3600,
    );
    await highlight(
      page,
      ['A3', 'B3', 'H2', 'I2'],
      'A formula connects image, script, cloned voice, and video generation into one pipeline.',
      3800,
    );
    await highlight(
      page,
      ['C3', 'D3', 'E3'],
      'The generated media lands back in the worksheet as a preview cell.',
      3600,
    );
    await highlight(
      page,
      ['A4', 'B4', 'C4', 'J4'],
      'The full path remains visible: source photo, prompt, spoken text, video formula, output.',
      4200,
    );
    await highlight(
      page,
      ['F5', 'G5', 'H5', 'I5', 'J5'],
      'This is the reusable system behind the homepage reveal: change one idea, regenerate the media.',
      4200,
    );

    await recorder.stop();
    console.log(OUTPUT_PATH);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
