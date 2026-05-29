import path from 'node:path';

import puppeteer from 'puppeteer';

import { closeDatabase, connectToDatabase } from '../lib/db.js';
import { AppUsers, issueAppAuthSession } from '../imports/api/auth/index.js';

const WORKBOOK_URL = process.env.HOMEPAGE_DEMO_WORKBOOK_URL || '';
const OUTPUT_PATH =
  process.env.HOMEPAGE_LOGIC_ZOOM_RECORDING ||
  path.resolve(
    new URL('..', import.meta.url).pathname,
    '../website/generated-media/homepage-workbook-logic-zoom.webm',
  );
const SOURCE_VIDEO_URL =
  process.env.HOMEPAGE_LOGIC_ZOOM_SOURCE_VIDEO ||
  'http://127.0.0.1:4105/generated-media/homepage-carousel-01-source.mp4';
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
    if (!user || !user._id) throw new Error('No local app user found for recording auth.');
    return issueAppAuthSession(user);
  } finally {
    await closeDatabase().catch(() => {});
  }
}

async function runScene(page) {
  await page.evaluate(async ({ sourceVideoUrl }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const cellRect = (cellId) => {
      const node = document.querySelector(`td[data-cell-id="${cellId}"]`);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    };

    document.body.classList.add('logic-zoom-recording');
    document.documentElement.setAttribute('data-theme', 'dark');
    document.body.setAttribute('data-theme', 'dark');

    const style = document.createElement('style');
    style.textContent = `
      html, body {
        background: #05060a !important;
        color: #eef4fb !important;
        overflow: hidden !important;
      }
      .logic-zoom-recording {
        --demo-bg: #05070c;
        --demo-panel: #070b12;
        --demo-line: rgba(255,255,255,.14);
        --demo-text: #eef4fb;
        --demo-muted: rgba(238,244,251,.66);
        --demo-accent: #7df7ce;
      }
      .logic-zoom-recording header,
      .logic-zoom-recording nav,
      .logic-zoom-recording main,
      .logic-zoom-recording section,
      .logic-zoom-recording .formula-bar,
      .logic-zoom-recording .formula-bar *,
      .logic-zoom-recording [class*="toolbar"],
      .logic-zoom-recording [class*="toolbar"] *,
      .logic-zoom-recording [class*="topbar"],
      .logic-zoom-recording [class*="topbar"] * {
        background-color: #070b12 !important;
        background-image: none !important;
        color: #eef4fb !important;
        -webkit-text-fill-color: #eef4fb !important;
        border-color: rgba(255,255,255,.14) !important;
        box-shadow: none !important;
      }
      .logic-zoom-recording .metacells-logo,
      .logic-zoom-recording .metacells-logo * {
        opacity: 1 !important;
        visibility: visible !important;
        -webkit-text-fill-color: initial !important;
        box-shadow: none !important;
      }
      .logic-zoom-recording .metacells-logo {
        --logo-blue: #7df7ce !important;
        --logo-gray: rgba(238, 244, 251, 0.72) !important;
        --logo-text: #eef4fb !important;
        --logo-dot-border: #070b12 !important;
        background: transparent !important;
        color: #eef4fb !important;
      }
      .logic-zoom-recording .metacells-logo__surface,
      .logic-zoom-recording .metacells-logo__content,
      .logic-zoom-recording .metacells-logo__robot-wrap {
        background: transparent !important;
      }
      .logic-zoom-recording .metacells-logo__robot {
        opacity: 1 !important;
        filter: none !important;
      }
      .logic-zoom-recording .metacells-logo__frame {
        background: transparent !important;
        border-color: var(--logo-blue) !important;
      }
      .logic-zoom-recording .metacells-logo__dot {
        background: var(--logo-blue) !important;
        border-color: var(--logo-dot-border) !important;
      }
      .logic-zoom-recording .metacells-logo__segment {
        background: var(--logo-gray) !important;
      }
      .logic-zoom-recording .metacells-logo__robot-brow,
      .logic-zoom-recording .metacells-logo__robot-eye {
        background: #070b12 !important;
      }
      .logic-zoom-recording .metacells-logo__robot-iris {
        background: var(--logo-blue) !important;
      }
      .logic-zoom-recording .sheet-page,
      .logic-zoom-recording .workbook-editor,
      .logic-zoom-recording .spreadsheet-app {
        background: #05060a !important;
        color: #eef4fb !important;
      }
      .logic-zoom-recording td[data-cell-id] {
        background: #080c13 !important;
        color: #edf3fa !important;
        border-color: rgba(255,255,255,.12) !important;
        font-size: 0 !important;
      }
      .logic-zoom-recording td[data-cell-id] > .cell-output {
        font-size: 14px !important;
      }
      .logic-zoom-recording td[data-cell-id] .cell-anchor-input,
      .logic-zoom-recording td[data-cell-id] input,
      .logic-zoom-recording td[data-cell-id] .cell-focus-proxy {
        opacity: 0 !important;
        color: transparent !important;
        -webkit-text-fill-color: transparent !important;
        caret-color: transparent !important;
      }
      .logic-zoom-recording td[data-cell-id] .mention-token-input-mirror,
      .logic-zoom-recording td[data-cell-id] .cell-edit-mention-mirror {
        opacity: 0 !important;
      }
      .logic-zoom-recording .cell-editor-overlay,
      .logic-zoom-recording .cell-editor-overlay-input,
      .logic-zoom-recording .cell-editor-overlay-shell {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      .logic-zoom-recording td.demo-text-cell {
        position: relative !important;
        overflow: hidden !important;
      }
      .logic-zoom-recording td.demo-text-cell > * {
        opacity: 0 !important;
      }
      .logic-zoom-recording td.demo-text-cell::after {
        content: attr(data-demo-value);
        position: absolute;
        inset: 0;
        z-index: 80;
        box-sizing: border-box;
        padding: 6px 8px;
        background: #080c13;
        color: #edf3fa;
        -webkit-text-fill-color: #edf3fa;
        font: 650 14px/1.18 Inter, system-ui, sans-serif;
        letter-spacing: 0;
        text-transform: none;
        white-space: pre-line;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
      }
      .logic-zoom-recording td[data-cell-id^="A1"],
      .logic-zoom-recording td[data-cell-id^="B1"],
      .logic-zoom-recording td[data-cell-id^="C1"],
      .logic-zoom-recording td[data-cell-id^="D1"],
      .logic-zoom-recording td[data-cell-id^="E1"],
      .logic-zoom-recording td[data-cell-id^="F1"],
      .logic-zoom-recording td[data-cell-id^="G1"],
      .logic-zoom-recording td[data-cell-id^="H1"],
      .logic-zoom-recording td[data-cell-id^="I1"],
      .logic-zoom-recording td[data-cell-id^="J1"] {
        background:
          linear-gradient(180deg, rgba(35, 55, 74, 0.98), rgba(18, 30, 43, 0.98)) !important;
        color: #f4fbff !important;
        -webkit-text-fill-color: #f4fbff !important;
        font-weight: 800 !important;
        text-transform: uppercase !important;
        letter-spacing: 0.04em !important;
        border-top: 1px solid rgba(125, 247, 206, 0.42) !important;
        border-bottom: 2px solid rgba(125, 247, 206, 0.72) !important;
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.10),
          inset 0 -1px 0 rgba(125, 247, 206, 0.32) !important;
      }
      .logic-zoom-recording td[data-cell-id^="A1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="B1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="C1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="D1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="E1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="F1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="G1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="H1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="I1"] > .cell-output,
      .logic-zoom-recording td[data-cell-id^="J1"] > .cell-output {
        font-size: 12px !important;
      }
      .logic-zoom-recording td.demo-header-cell::after {
        background:
          linear-gradient(180deg, rgba(35, 55, 74, 0.98), rgba(18, 30, 43, 0.98));
        color: #f4fbff;
        -webkit-text-fill-color: #f4fbff;
        font: 850 12px/1 Inter, system-ui, sans-serif;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .logic-zoom-recording td.demo-header-cell > * {
        opacity: 0 !important;
      }
      .logic-zoom-recording td[data-cell-id^="A1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="B1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="C1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="D1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="E1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="F1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="G1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="H1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="I1"] .cell-output,
      .logic-zoom-recording td[data-cell-id^="J1"] .cell-output {
        color: #f4fbff !important;
        -webkit-text-fill-color: #f4fbff !important;
        font-size: 12px !important;
        font-weight: 850 !important;
        text-transform: uppercase !important;
        letter-spacing: 0.04em !important;
      }
      .logic-zoom-recording th,
      .logic-zoom-recording [role="columnheader"],
      .logic-zoom-recording [role="rowheader"] {
        background: #0d131d !important;
        color: #b7c4d3 !important;
        border-color: rgba(255,255,255,.12) !important;
      }
      #react-target {
        opacity: 0;
        transition: opacity 900ms ease, transform 1200ms cubic-bezier(.2,.8,.2,1);
        transform-origin: 52% 58%;
      }
      body.logic-app-visible #react-target {
        opacity: 1;
      }
      body.logic-formula-zoom #react-target {
        transform: scale(1.08) translateY(-10px);
      }
      .demo-cinema-video {
        position: fixed;
        z-index: 1000000;
        left: 0;
        top: 0;
        width: 100vw;
        height: 100vh;
        object-fit: cover;
        background: #000;
        border: 0 solid rgba(125,247,206,0);
        box-shadow: 0 0 0 rgba(0,0,0,0);
        transition:
          left 1300ms cubic-bezier(.2,.8,.2,1),
          top 1300ms cubic-bezier(.2,.8,.2,1),
          width 1300ms cubic-bezier(.2,.8,.2,1),
          height 1300ms cubic-bezier(.2,.8,.2,1),
          border-radius 1300ms cubic-bezier(.2,.8,.2,1),
          border-color 900ms ease,
          box-shadow 900ms ease,
          filter 900ms ease,
          opacity 500ms ease;
      }
      .demo-cinema-video.is-preview {
        object-fit: cover;
        border: 1px solid rgba(125,247,206,.62);
        border-radius: 8px;
        box-shadow: 0 0 0 1px rgba(125,247,206,.18), 0 18px 54px rgba(0,0,0,.56);
        filter: saturate(.92) contrast(.95);
      }
      .demo-caption {
        position: fixed;
        left: 34px;
        right: 34px;
        bottom: 28px;
        z-index: 1000002;
        min-height: 54px;
        padding: 16px 20px;
        border: 1px solid rgba(255,255,255,.14);
        border-radius: 14px;
        background: rgba(3,5,10,.78);
        color: #f7f9fb;
        font: 500 22px/1.35 Inter, system-ui, sans-serif;
        box-shadow: 0 18px 52px rgba(0,0,0,.48);
        backdrop-filter: blur(18px);
      }
      .demo-toggle {
        position: fixed;
        top: 154px;
        right: 34px;
        z-index: 1000002;
        display: flex;
        gap: 4px;
        padding: 5px;
        border: 1px solid rgba(255,255,255,.14);
        border-radius: 999px;
        background: rgba(3,5,10,.72);
        color: rgba(238,244,251,.7);
        font: 700 12px/1 Inter, system-ui, sans-serif;
        text-transform: uppercase;
        letter-spacing: 0;
      }
      .demo-toggle span {
        padding: 8px 11px;
        border-radius: 999px;
      }
      .demo-toggle[data-mode="formulas"] .formulas,
      .demo-toggle[data-mode="content"] .content {
        background: rgba(125,247,206,.18);
        color: #b9ffe8;
      }
      .logic-cell-layer {
        position: fixed;
        inset: 0;
        z-index: 1000001;
        pointer-events: none;
        transition: transform 1200ms cubic-bezier(.2,.8,.2,1), opacity 400ms ease;
        transform-origin: 52% 58%;
        opacity: 0;
      }
      body.logic-overlay-visible .logic-cell-layer {
        opacity: 1;
      }
      body.logic-formula-zoom .logic-cell-layer {
        transform: scale(1.08) translateY(-10px);
      }
      body.logic-overlay-visible td[data-cell-id] .cell-output,
      body.logic-overlay-visible td[data-cell-id] .attachment-chip {
        opacity: 0 !important;
      }
      .logic-cell {
        position: fixed;
        overflow: hidden;
        padding: 8px 10px;
        border: 1px solid rgba(255,255,255,.12);
        background: rgba(8,12,19,.94);
        color: #edf3fa;
        font: 700 13px/1.22 Inter, system-ui, sans-serif;
        box-shadow: inset 0 0 0 1px rgba(255,255,255,.03);
        transition: border-color 400ms ease, box-shadow 400ms ease, background 400ms ease;
      }
      .logic-cell b {
        display: block;
        margin-bottom: 4px;
        color: rgba(237,243,250,.62);
        font-size: 10px;
        text-transform: uppercase;
      }
      .logic-cell .formula {
        color: #7df7ce;
        font-size: 14px;
      }
      .logic-cell .content {
        color: #eef4fb;
      }
      .logic-cell.is-hot {
        border-color: rgba(125,247,206,.82);
        box-shadow: 0 0 0 1px rgba(125,247,206,.22), 0 0 34px rgba(125,247,206,.22);
      }
    `;
    document.head.appendChild(style);

    const demoValues = {
      A1: 'Date',
      B1: 'Social',
      C1: 'Theme',
      D1: 'Source video',
      E1: 'First frame',
      F1: 'Prompt',
      G1: 'Script',
      H1: 'Video preview',
      I1: 'Caption',
      J1: 'Approval',
      A2: '2026-06-01',
      B2: 'Instagram Reel',
      C2: 'AI workflow reveal',
      D2: 'source.mp4',
      F2: 'Write a short reveal VO\nfrom the idea.',
      G2: 'AI running',
      I2: 'Formula needs\nattention',
      J2: 'Formula needs\nattention',
      A3: '2026-06-03',
      B3: 'TikTok',
      C3: 'One idea ->\nsystem',
      D3: '@D2',
      E3: '@E2',
      F3: 'Make the hook\nfaster.',
      G3: 'AI running',
      H3: 'Formula needs\nattention',
      I3: 'Formula needs\nattention',
      J3: 'Draft',
      A4: '2026-06-05',
      B4: 'YouTube Short',
      C4: 'Behind the\nworkflow',
      D4: '@D2',
      E4: '@E2',
      F4: 'Explain the content\nplan.',
      G4: 'AI running',
      H4: 'Formula needs\nattention',
      I4: 'Formula needs\nattention',
      J4: 'Queued',
      A5: '2026-06-07',
      B5: 'LinkedIn',
      C5: 'Creative systems',
      D5: '@D2',
      E5: '@E2',
      F5: 'Turn workflow into\npost.',
      G5: 'AI running',
      H5: 'Formula needs\nattention',
      I5: 'Formula needs\nattention',
      J5: 'Review',
    };
    window.__logicZoomApplyDemoValues = () => {
      Object.entries(demoValues).forEach(([cellId, value]) => {
        const cell = document.querySelector(`td[data-cell-id="${cellId}"]`);
        if (!cell) return;
        cell.dataset.demoValue = value;
        cell.classList.add('demo-text-cell');
        if (cellId.endsWith('1')) cell.classList.add('demo-header-cell');
      });
    };
    window.__logicZoomApplyDemoValues();
    window.__logicZoomDemoValueInterval = window.setInterval(
      window.__logicZoomApplyDemoValues,
      250,
    );

    const video = document.createElement('video');
    video.className = 'demo-cinema-video';
    video.src = sourceVideoUrl;
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.loop = false;
    document.body.appendChild(video);

    const caption = document.createElement('div');
    caption.className = 'demo-caption';
    caption.textContent = 'The original generated video plays first.';
    document.body.appendChild(caption);

    const toggle = document.createElement('div');
    toggle.className = 'demo-toggle';
    toggle.dataset.mode = 'content';
    toggle.innerHTML = '<span class="content">Content</span><span class="formulas">Formulas</span>';
    document.body.appendChild(toggle);

    const layer = document.createElement('div');
    layer.className = 'logic-cell-layer';
    document.body.appendChild(layer);

    const cells = [
      {
        id: 'D2',
        label: 'Source video',
        content: 'video/mp4 attachment',
        formula: '@source_video',
      },
      {
        id: 'E2',
        label: 'First frame',
        content: 'reference image',
        formula: '@source_frame',
      },
      {
        id: 'F2',
        label: 'Prompt',
        content: 'Write a short reveal VO',
        formula: '@prompt',
      },
      {
        id: 'G2',
        label: 'Script',
        content: 'generates spoken text',
        formula: '=INTERACT("Write voiceover from @F2")',
      },
      {
        id: 'H2',
        label: 'Video preview',
        content: 'generated Reel',
        formula: '=VIDEO(E2,G2)',
      },
      {
        id: 'I2',
        label: 'Caption',
        content: 'social caption',
        formula: '=INTERACT("Write caption for @C2")',
      },
      {
        id: 'J2',
        label: 'Approval',
        content: 'ready for review',
        formula: '=CONFIRM("Approve this Reel?", @H2)',
      },
    ];

    const renderCells = (mode) => {
      layer.innerHTML = '';
      cells.forEach((cell) => {
        const rect = cellRect(cell.id);
        if (!rect) return;
        const item = document.createElement('div');
        item.className = 'logic-cell';
        item.dataset.cell = cell.id;
        const width = Math.min(210, Math.max(148, rect.width * 1.16));
        const height = Math.min(96, Math.max(66, rect.height * 0.9));
        item.style.left = `${Math.min(window.innerWidth - width - 18, Math.max(18, rect.left))}px`;
        item.style.top = `${Math.min(window.innerHeight - height - 112, Math.max(142, rect.top))}px`;
        item.style.width = `${width}px`;
        item.style.height = `${height}px`;
        item.innerHTML = `<b>${cell.id} · ${cell.label}</b><span class="${mode}">${
          mode === 'formulas' ? cell.formula : cell.content
        }</span>`;
        layer.appendChild(item);
      });
    };

    const setHot = (...cellIds) => {
      document.querySelectorAll('.logic-cell').forEach((node) => {
        node.classList.toggle('is-hot', cellIds.includes(node.dataset.cell));
      });
    };

    await video.play().catch(() => {});
    await sleep(8000);

    document.body.classList.add('logic-app-visible');
    caption.textContent = 'Then it pulls back into the app: the clip is just a preview inside a cell.';
    await sleep(100);

    const previewRect = cellRect('H2') || cellRect('H3');
    if (previewRect) {
      video.classList.add('is-preview');
      video.style.left = `${previewRect.left + 8}px`;
      video.style.top = `${previewRect.top + 8}px`;
      video.style.width = `${Math.max(120, previewRect.width - 16)}px`;
      video.style.height = `${Math.max(64, previewRect.height - 16)}px`;
    }
    await sleep(1600);

    renderCells('content');
    document.body.classList.add('logic-overlay-visible');
    setHot('A2', 'B2', 'C2', 'H2');
    await sleep(2400);

    document.body.classList.add('logic-formula-zoom');
    caption.textContent = 'Now zoom into one row: each cell generates part of the content plan.';
    setHot('F2', 'G2', 'H2', 'I2', 'J2');
    await sleep(2400);

    toggle.dataset.mode = 'formulas';
    renderCells('formulas');
    setHot('G2', 'H2', 'I2', 'J2');
    caption.textContent = 'Formula view shows the programmable chain behind a single social post.';
    await sleep(2800);

    toggle.dataset.mode = 'content';
    renderCells('content');
    setHot('B2', 'C2', 'F2', 'G2', 'H2');
    caption.textContent = 'Content view reads like a calendar: date, channel, theme, prompt, script, video.';
    await sleep(2800);

    toggle.dataset.mode = 'formulas';
    renderCells('formulas');
    setHot('D2', 'E2', 'G2', 'H2', 'I2', 'J2');
    caption.textContent = 'The whole sheet is a content plan; each row is a reusable generation workflow.';
    await sleep(4300);
  }, { sourceVideoUrl: SOURCE_VIDEO_URL });
}

async function getCellCenter(page, cellId) {
  return page.evaluate((targetCellId) => {
    const node = document.querySelector(`td[data-cell-id="${targetCellId}"]`);
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }, cellId);
}

async function selectInspectorTab(page, mode) {
  const tabLabel =
    mode === 'formula' ? 'Formula' : mode === 'content' ? 'Content' : 'Value';
  await page.evaluate((label) => {
    const buttons = Array.from(
      document.querySelectorAll('.cell-inspector-sidebar__tab'),
    );
    const button = buttons.find(
      (item) => String(item.textContent || '').trim() === label,
    );
    if (button) button.click();
  }, tabLabel);
}

async function selectCellWithInspector(page, cellId, mode, pressArrow = false) {
  if (pressArrow) {
    await page.keyboard.press('ArrowRight');
  } else {
    const center = await getCellCenter(page, cellId);
    if (center) await page.mouse.click(center.x, center.y);
  }
  await page.waitForFunction(
    (targetCellId) =>
      String(
        document.querySelector('.cell-inspector-sidebar__title')?.textContent || '',
      ).trim() === targetCellId,
    { timeout: 5000 },
    cellId,
  ).catch(() => {});
  await selectInspectorTab(page, mode);
}

async function runSceneWithInspector(page) {
  await page.evaluate(({ sourceVideoUrl }) => {
    const cellRect = (cellId) => {
      const node = document.querySelector(`td[data-cell-id="${cellId}"]`);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    };

    document.body.classList.add('logic-zoom-recording');
    document.documentElement.setAttribute('data-theme', 'dark');
    document.body.setAttribute('data-theme', 'dark');

    const style = document.createElement('style');
    style.textContent = `
      html, body { background: #05060a !important; color: #eef4fb !important; overflow: hidden !important; }
      .logic-zoom-recording {
        --demo-panel: #070b12;
        --demo-line: rgba(255,255,255,.14);
        --demo-accent: #7df7ce;
      }
      .logic-zoom-recording header,
      .logic-zoom-recording nav,
      .logic-zoom-recording main,
      .logic-zoom-recording section,
      .logic-zoom-recording .formula-bar,
      .logic-zoom-recording .formula-bar *,
      .logic-zoom-recording [class*="toolbar"],
      .logic-zoom-recording [class*="toolbar"] *,
      .logic-zoom-recording [class*="topbar"],
      .logic-zoom-recording [class*="topbar"] * {
        background-color: #070b12 !important;
        background-image: none !important;
        color: #eef4fb !important;
        -webkit-text-fill-color: #eef4fb !important;
        border-color: rgba(255,255,255,.14) !important;
        box-shadow: none !important;
      }
      .logic-zoom-recording .metacells-logo {
        --logo-blue: #7df7ce !important;
        --logo-gray: rgba(238,244,251,.72) !important;
        --logo-text: #eef4fb !important;
        --logo-dot-border: #070b12 !important;
        background: transparent !important;
      }
      .logic-zoom-recording .metacells-logo *,
      .logic-zoom-recording .metacells-logo__surface,
      .logic-zoom-recording .metacells-logo__content,
      .logic-zoom-recording .metacells-logo__robot-wrap {
        opacity: 1 !important;
        visibility: visible !important;
      }
      .logic-zoom-recording .metacells-logo__surface,
      .logic-zoom-recording .metacells-logo__content,
      .logic-zoom-recording .metacells-logo__robot-wrap { background: transparent !important; }
      .logic-zoom-recording .metacells-logo__frame { background: transparent !important; border-color: var(--logo-blue) !important; }
      .logic-zoom-recording .metacells-logo__dot { background: var(--logo-blue) !important; border-color: var(--logo-dot-border) !important; }
      .logic-zoom-recording .metacells-logo__segment { background: var(--logo-gray) !important; }
      .logic-zoom-recording .metacells-logo__robot-brow,
      .logic-zoom-recording .metacells-logo__robot-eye { background: #070b12 !important; }
      .logic-zoom-recording .metacells-logo__robot-iris { background: var(--logo-blue) !important; }
      .logic-zoom-recording .sheet-page,
      .logic-zoom-recording .workbook-editor,
      .logic-zoom-recording .spreadsheet-app { background: #05060a !important; color: #eef4fb !important; }
      .logic-zoom-recording td[data-cell-id] {
        background: #080c13 !important;
        color: #edf3fa !important;
        border-color: rgba(255,255,255,.12) !important;
      }
      .logic-zoom-recording td[data-cell-id^="A1"],
      .logic-zoom-recording td[data-cell-id^="B1"],
      .logic-zoom-recording td[data-cell-id^="C1"],
      .logic-zoom-recording td[data-cell-id^="D1"],
      .logic-zoom-recording td[data-cell-id^="E1"],
      .logic-zoom-recording td[data-cell-id^="F1"],
      .logic-zoom-recording td[data-cell-id^="G1"],
      .logic-zoom-recording td[data-cell-id^="H1"],
      .logic-zoom-recording td[data-cell-id^="I1"],
      .logic-zoom-recording td[data-cell-id^="J1"] {
        background: linear-gradient(180deg, rgba(35,55,74,.98), rgba(18,30,43,.98)) !important;
        color: #f4fbff !important;
        -webkit-text-fill-color: #f4fbff !important;
        font-weight: 850 !important;
        text-transform: uppercase !important;
        letter-spacing: .04em !important;
        border-bottom: 2px solid rgba(125,247,206,.72) !important;
      }
      .logic-zoom-recording th,
      .logic-zoom-recording [role="columnheader"],
      .logic-zoom-recording [role="rowheader"] {
        background: #0d131d !important;
        color: #b7c4d3 !important;
        border-color: rgba(255,255,255,.12) !important;
      }
      #react-target {
        opacity: 0;
        transition: opacity 900ms ease, transform 1200ms cubic-bezier(.2,.8,.2,1);
        transform-origin: 52% 58%;
      }
      body.logic-app-visible #react-target { opacity: 1; }
      body.logic-formula-zoom #react-target { transform: scale(1.04) translate(-54px, -6px); }
      .demo-cinema-video {
        position: fixed;
        z-index: 1000000;
        left: 0;
        top: 0;
        width: 100vw;
        height: 100vh;
        object-fit: cover;
        background: #000;
        transition: left 1300ms cubic-bezier(.2,.8,.2,1), top 1300ms cubic-bezier(.2,.8,.2,1), width 1300ms cubic-bezier(.2,.8,.2,1), height 1300ms cubic-bezier(.2,.8,.2,1), border-radius 1300ms cubic-bezier(.2,.8,.2,1), box-shadow 900ms ease, filter 900ms ease;
      }
      .demo-cinema-video.is-preview {
        border: 1px solid rgba(125,247,206,.62);
        border-radius: 8px;
        box-shadow: 0 0 0 1px rgba(125,247,206,.18), 0 18px 54px rgba(0,0,0,.56);
      }
      .logic-zoom-recording .cell-inspector-sidebar {
        z-index: 1000002 !important;
        top: 144px !important;
        right: 0 !important;
        bottom: 14px !important;
        width: 236px !important;
        border-color: rgba(255,255,255,.14) !important;
        background: rgba(5,8,13,.92) !important;
        color: #eef4fb !important;
        box-shadow: 0 24px 70px rgba(0,0,0,.48) !important;
        backdrop-filter: blur(18px);
      }
      .logic-zoom-recording .cell-inspector-sidebar__tab.is-active,
      .logic-zoom-recording .cell-inspector-sidebar__setting-button.is-active {
        background: #eef4fb !important;
        color: #071018 !important;
        border-color: rgba(255,255,255,.72) !important;
        box-shadow: 0 0 0 1px rgba(125,247,206,.22), 0 8px 24px rgba(125,247,206,.18) !important;
      }
      .logic-zoom-recording .cell-inspector-sidebar__tab,
      .logic-zoom-recording .cell-inspector-sidebar__setting-button {
        color: rgba(238,244,251,.78) !important;
      }
      .logic-zoom-recording .cell-inspector-sidebar__quick,
      .logic-zoom-recording .cell-inspector-sidebar__setting,
      .logic-zoom-recording .cell-inspector-sidebar__segmented,
      .logic-zoom-recording .cell-inspector-sidebar__status {
        display: none !important;
      }
      .logic-zoom-recording .cell-inspector-sidebar__tabs {
        border-top: 1px solid rgba(255,255,255,.10) !important;
        border-bottom: 1px solid rgba(255,255,255,.10) !important;
        padding: 8px 12px !important;
      }
      .logic-zoom-recording .cell-inspector-sidebar__tab {
        padding: 7px 10px !important;
      }
      .logic-zoom-recording .cell-inspector-sidebar__actions,
      .logic-zoom-recording .cell-inspector-sidebar__attachment-actions {
        display: none !important;
      }
      .logic-zoom-recording .cell-inspector-sidebar img,
      .logic-zoom-recording .cell-inspector-sidebar video,
      .logic-zoom-recording .cell-inspector-sidebar__media-preview,
      .logic-zoom-recording .cell-inspector-sidebar__attachment-card {
        border-radius: 3px !important;
      }
      td.logic-active-cell {
        outline: none !important;
        box-shadow: none !important;
        position: relative !important;
        z-index: 1 !important;
      }
      .demo-clean-cell-layer {
        position: fixed;
        inset: 0;
        z-index: 999998;
        pointer-events: none;
        opacity: 0;
        transition: opacity 500ms ease;
      }
      body.logic-app-visible .demo-clean-cell-layer {
        opacity: 1;
      }
      .demo-empty-grid-cover {
        position: fixed;
        z-index: 999997;
        pointer-events: none;
        opacity: 0;
        background:
          linear-gradient(rgba(255,255,255,.09) 1px, transparent 1px),
          linear-gradient(90deg, rgba(255,255,255,.08) 1px, transparent 1px),
          #05070c;
        background-size: 100% 28px, 142px 100%, 100% 100%;
        border-top: 1px solid rgba(125,247,206,.18);
        transition: opacity 500ms ease;
      }
      body.logic-app-visible .demo-empty-grid-cover {
        opacity: 1;
      }
      .demo-clean-cell {
        position: fixed;
        box-sizing: border-box;
        overflow: hidden;
        padding: 6px 8px;
        border: 1px solid rgba(255,255,255,.12);
        background: #080c13;
        color: #edf3fa;
        -webkit-text-fill-color: #edf3fa;
        font: 650 14px/1.18 Inter, system-ui, sans-serif;
        letter-spacing: 0;
        white-space: pre-line;
      }
      .demo-clean-cell.is-header {
        padding-top: 7px;
        background: linear-gradient(180deg, rgba(35,55,74,.98), rgba(18,30,43,.98));
        color: #f4fbff;
        -webkit-text-fill-color: #f4fbff;
        font: 850 12px/1 Inter, system-ui, sans-serif;
        letter-spacing: .04em;
        text-transform: uppercase;
        border-bottom: 2px solid rgba(125,247,206,.72);
      }
      .demo-clean-cell.is-active {
        border-color: rgba(125,247,206,.9);
        box-shadow:
          inset 0 0 0 2px rgba(125,247,206,.84),
          0 0 34px rgba(125,247,206,.24);
      }
    `;
    document.head.appendChild(style);

    const emptyGridCover = document.createElement('div');
    emptyGridCover.className = 'demo-empty-grid-cover';
    document.body.appendChild(emptyGridCover);

    const cleanLayer = document.createElement('div');
    cleanLayer.className = 'demo-clean-cell-layer';
    document.body.appendChild(cleanLayer);

    const demoValues = {
      A1: 'Date',
      B1: 'Social',
      C1: 'Theme',
      D1: 'Source video',
      E1: 'First frame',
      F1: 'Prompt',
      G1: 'Script',
      H1: 'Video preview',
      I1: 'Caption',
      J1: 'Approval',
      A2: '2026-06-01',
      B2: 'Instagram Reel',
      C2: 'AI workflow reveal',
      D2: 'source.mp4',
      E2: 'reference image',
      F2: 'Write a short reveal VO\nfrom the idea.',
      G2: 'AI running',
      I2: 'Formula needs\nattention',
      J2: 'Formula needs\nattention',
      A3: '2026-06-03',
      B3: 'TikTok',
      C3: 'One idea ->\nsystem',
      D3: '@D2',
      E3: '@E2',
      F3: 'Make the hook\nfaster.',
      G3: 'AI running',
      H3: 'Formula needs\nattention',
      I3: 'Formula needs\nattention',
      J3: 'Draft',
      A4: '2026-06-05',
      B4: 'YouTube Short',
      C4: 'Behind the\nworkflow',
      D4: '@D2',
      E4: '@E2',
      F4: 'Explain the content\nplan.',
      G4: 'AI running',
      H4: 'Formula needs\nattention',
      I4: 'Formula needs\nattention',
      J4: 'Queued',
      A5: '2026-06-07',
      B5: 'LinkedIn',
      C5: 'Creative systems',
      D5: '@D2',
      E5: '@E2',
      F5: 'Turn workflow into\npost.',
      G5: 'AI running',
      H5: 'Formula needs\nattention',
      I5: 'Formula needs\nattention',
      J5: 'Review',
    };

    window.__logicZoomApplyDemoValues = () => {
      cleanLayer.innerHTML = '';
      const bottomRowRect = cellRect('A5') || cellRect('B5') || cellRect('J5');
      const sidebarRect = document
        .querySelector('.cell-inspector-sidebar')
        ?.getBoundingClientRect();
      if (bottomRowRect) {
        emptyGridCover.style.left = '0px';
        emptyGridCover.style.top = `${bottomRowRect.top + bottomRowRect.height}px`;
        emptyGridCover.style.width = `${Math.max(
          0,
          (sidebarRect ? sidebarRect.left : window.innerWidth) - 2,
        )}px`;
        emptyGridCover.style.height = `${Math.max(
          0,
          window.innerHeight - bottomRowRect.top - bottomRowRect.height - 30,
        )}px`;
      }
      Object.entries(demoValues).forEach(([cellId, value]) => {
        const rect = cellRect(cellId);
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        const maxRight = Math.max(0, (sidebarRect ? sidebarRect.left : window.innerWidth) - 2);
        if (rect.left >= maxRight) return;
        const visibleWidth = Math.min(rect.width, maxRight - rect.left);
        if (visibleWidth <= 0) return;
        const item = document.createElement('div');
        item.className = `demo-clean-cell${cellId.endsWith('1') ? ' is-header' : ''}`;
        if (document.querySelector(`td[data-cell-id="${cellId}"].logic-active-cell`)) {
          item.classList.add('is-active');
        }
        item.style.left = `${rect.left}px`;
        item.style.top = `${rect.top}px`;
        item.style.width = `${visibleWidth}px`;
        item.style.height = `${rect.height}px`;
        item.textContent = value;
        cleanLayer.appendChild(item);
      });
    };
    window.__logicZoomApplyDemoValues();
    window.__logicZoomDemoValueInterval = window.setInterval(
      window.__logicZoomApplyDemoValues,
      200,
    );

    const video = document.createElement('video');
    video.className = 'demo-cinema-video';
    video.src = sourceVideoUrl;
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.loop = false;
    document.body.appendChild(video);

    window.__logicZoomShrinkVideo = () => {
      const rect = cellRect('H2');
      document.body.classList.add('logic-app-visible');
      if (rect) {
        video.classList.add('is-preview');
        video.style.left = `${rect.left + 8}px`;
        video.style.top = `${rect.top + 8}px`;
        video.style.width = `${Math.max(120, rect.width - 16)}px`;
        video.style.height = `${Math.max(64, rect.height - 16)}px`;
      }
    };

    window.__logicZoomFocusPlan = () => {
      document.body.classList.add('logic-formula-zoom');
    };

    video.play().catch(() => {});
  }, { sourceVideoUrl: SOURCE_VIDEO_URL });

  await sleep(8000);
  await page.evaluate(() => window.__logicZoomShrinkVideo?.());
  await sleep(1500);
  await page.evaluate(() => window.__logicZoomFocusPlan?.());
  await page.waitForSelector('[data-testid="cell-inspector-button"]', {
    timeout: 5000,
  });
  await page.click('[data-testid="cell-inspector-button"]');
  await page.waitForSelector('.cell-inspector-sidebar.is-open', { timeout: 5000 });
  await sleep(500);

  const sequence = [
    ['A2', 'content', false, 850],
    ['B2', 'content', true, 850],
    ['C2', 'content', true, 900],
    ['D2', 'value', true, 950],
    ['E2', 'value', true, 950],
    ['F2', 'content', true, 1100],
    ['G2', 'formula', true, 1200],
    ['H2', 'value', true, 2400],
    ['I2', 'formula', true, 1200],
    ['J2', 'formula', true, 1400],
    ['J2', 'value', false, 2100],
  ];

  for (const [cellId, mode, pressArrow, duration] of sequence) {
    await selectCellWithInspector(page, cellId, mode, pressArrow);
    await page.evaluate(() => window.__logicZoomApplyDemoValues?.());
    await sleep(duration);
  }
}

async function main() {
  if (!WORKBOOK_URL) throw new Error('HOMEPAGE_DEMO_WORKBOOK_URL is required.');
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
      localStorage.setItem('metacells.workbookTheme', 'dark');
      if (session && session.accessToken) {
        localStorage.setItem('metacells.auth.session', JSON.stringify(session));
      }
    }, authSession);
    await page.goto(WORKBOOK_URL, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForSelector('td[data-cell-id="A1"]', { timeout: 60000 });
    await page.waitForFunction(
      () =>
        String(document.querySelector('td[data-cell-id="B2"]')?.textContent || '').includes(
          'Instagram',
        ) &&
        String(document.querySelector('td[data-cell-id="J1"]')?.textContent || '').includes(
          'Approval',
        ),
      { timeout: 60000 },
    );
    await sleep(1000);

    const recorder = await page.screencast({ path: OUTPUT_PATH });
    await runSceneWithInspector(page);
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
