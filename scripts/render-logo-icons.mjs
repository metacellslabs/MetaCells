import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const appRoot = path.join(repoRoot, 'app');
const previewUrl = process.env.METACELLS_LOGO_PREVIEW_URL || 'http://127.0.0.1:3401/__logo-icon';
const masterIconPath = path.join(repoRoot, 'tmp', 'metacells-logo-app-icon-master.png');

const targets = [
  path.join(repoRoot, 'mobile', 'metacells-mobile-app', 'src-tauri', 'icons'),
  path.join(
    repoRoot,
    'mobile',
    'metacells-mobile-app',
    'src-tauri',
    'gen',
    'apple',
    'Assets.xcassets',
    'AppIcon.appiconset',
  ),
  path.join(repoRoot, 'app', 'src-tauri', 'icons'),
  path.join(repoRoot, 'app', 'src-tauri', 'icons', 'icon.iconset'),
];
const desktopIconSetDir = path.join(repoRoot, 'app', 'src-tauri', 'icons', 'icon.iconset');
const desktopIcnsPath = path.join(repoRoot, 'app', 'src-tauri', 'icons', 'icon.icns');
const explicitSizeOverrides = new Map([
  [path.join(repoRoot, 'app', 'src-tauri', 'icons', 'icon.png'), { width: 1024, height: 1024 }],
  [
    path.join(repoRoot, 'app', 'src-tauri', 'icons', 'icon-square.png'),
    { width: 1024, height: 1024 },
  ],
]);

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function resolveChromePath() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || undefined;
}

function listPngFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((entry) => entry.toLowerCase().endsWith('.png'))
    .map((entry) => path.join(dirPath, entry));
}

function readImageSize(filePath) {
  const output = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const widthMatch = output.match(/pixelWidth:\s+(\d+)/);
  const heightMatch = output.match(/pixelHeight:\s+(\d+)/);
  return {
    width: widthMatch ? Number(widthMatch[1]) : 0,
    height: heightMatch ? Number(heightMatch[1]) : 0,
  };
}

function renderSizedIcon(sourcePath, targetPath) {
  const override = explicitSizeOverrides.get(targetPath);
  const { width, height } = override || readImageSize(targetPath);
  if (!(width > 0) || !(height > 0)) return;
  execFileSync(
    'magick',
    [
      sourcePath,
      '-background',
      'none',
      '-alpha',
      'on',
      '-resize',
      `${width}x${height}`,
      '-gravity',
      'center',
      '-extent',
      `${width}x${height}`,
      'PNG32:' + targetPath,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

async function renderMasterIcon() {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: resolveChromePath(),
    defaultViewport: {
      width: 1024,
      height: 1024,
      deviceScaleFactor: 2,
    },
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(previewUrl, { waitUntil: 'networkidle0' });
    await page.waitForSelector('.logo-icon-preview-canvas', { timeout: 15000 });
    const canvas = await page.$('.logo-icon-preview-canvas');
    if (!canvas) {
      throw new Error('Logo preview canvas not found');
    }
    await canvas.screenshot({
      path: masterIconPath,
      omitBackground: true,
    });
  } finally {
    await browser.close();
  }
}

async function main() {
  ensureDir(path.dirname(masterIconPath));
  await renderMasterIcon();
  targets.forEach((dirPath) => {
    listPngFiles(dirPath).forEach((targetPath) => {
      renderSizedIcon(masterIconPath, targetPath);
    });
  });
  execFileSync('iconutil', ['-c', 'icns', desktopIconSetDir, '-o', desktopIcnsPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  process.stdout.write(`Rendered MetaCells app icon to ${masterIconPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : String(error)}\n`);
  process.exit(1);
});
