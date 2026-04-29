#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const appRoot = path.resolve(path.dirname(__filename), '..');

const SOURCE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.css', '.json', '.svg'];
const FRONTEND_BUILD_DEPS = [
  '@vitejs/plugin-react',
  'vite',
  'vite-plugin-svgr',
];
const PUBLIC_REDIRECTS = '/* /index.html 200\n';

function normalizeSlash(value) {
  return String(value || '').replace(/\\/g, '/');
}

function parseArgs(argv) {
  const result = {
    outDir: path.resolve(appRoot, 'tmp', 'frontend-export'),
    force: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] || '');
    if (arg === '--out') {
      result.outDir = path.resolve(String(argv[index + 1] || ''));
      index += 1;
      continue;
    }
    if (arg.startsWith('--out=')) {
      result.outDir = path.resolve(arg.slice('--out='.length));
      continue;
    }
    if (arg === '--force') {
      result.force = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      result.help = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return result;
}

function printHelp() {
  console.log(`Usage: npm run export:frontend -- [--out <dir>] [--force]

Exports the Vite browser frontend source into a standalone repo-shaped folder.

Default output:
  tmp/frontend-export

Examples:
  npm run export:frontend
  npm run export:frontend -- --out /tmp/metacells-frontend --force`);
}

function assertSafeOutDir(outDir) {
  const resolved = path.resolve(outDir);
  const forbidden = new Set([
    path.parse(resolved).root,
    appRoot,
    path.dirname(appRoot),
    path.resolve(appRoot, 'client'),
    path.resolve(appRoot, 'imports'),
    path.resolve(appRoot, 'lib'),
    path.resolve(appRoot, 'server'),
    path.resolve(appRoot, 'public'),
  ]);
  if (forbidden.has(resolved)) {
    throw new Error(`Refusing to export into unsafe path: ${resolved}`);
  }
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (_error) {
    return false;
  }
}

async function ensureCleanOutDir(outDir, force) {
  assertSafeOutDir(outDir);
  if (await pathExists(outDir)) {
    if (!force) {
      throw new Error(`Output directory already exists: ${outDir}. Pass --force to replace it.`);
    }
    await fs.rm(outDir, { recursive: true, force: true });
  }
  await fs.mkdir(outDir, { recursive: true });
}

function isRelativeSpecifier(specifier) {
  return specifier.startsWith('./') || specifier.startsWith('../');
}

function getPackageName(specifier) {
  if (!specifier || isRelativeSpecifier(specifier) || specifier.startsWith('/')) return '';
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0] || '';
}

async function resolveRelativeSpecifier(fromFile, specifier) {
  const basePath = path.resolve(path.dirname(fromFile), specifier);
  const ext = path.extname(basePath);
  if (ext && await pathExists(basePath)) return basePath;
  if (!ext) {
    for (const candidateExt of SOURCE_EXTENSIONS) {
      const candidate = `${basePath}${candidateExt}`;
      if (await pathExists(candidate)) return candidate;
    }
    for (const candidateExt of SOURCE_EXTENSIONS) {
      const candidate = path.join(basePath, `index${candidateExt}`);
      if (await pathExists(candidate)) return candidate;
    }
  }
  throw new Error(
    `Could not resolve ${specifier} imported by ${normalizeSlash(path.relative(appRoot, fromFile))}`,
  );
}

function extractHtmlEntrypoints(source) {
  const entrypoints = [];
  const scriptRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let match = null;
  while ((match = scriptRe.exec(source))) {
    const src = String(match[1] || '').trim();
    if (src.startsWith('/') && !src.startsWith('//')) {
      entrypoints.push(path.resolve(appRoot, src.slice(1)));
    }
  }
  return entrypoints;
}

function extractSourceSpecifiers(source, filePath) {
  const specifiers = [];
  if (/\.css$/i.test(filePath)) {
    const cssImportRe = /@import\s+(?:url\()?["']([^"']+)["']\)?/g;
    let cssMatch = null;
    while ((cssMatch = cssImportRe.exec(source))) {
      specifiers.push(String(cssMatch[1] || '').trim());
    }
    return specifiers;
  }

  const sourceWithoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const jsImportRe =
    /(?:import|export)\s+(?:[^'"()]*?\s+from\s+)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;
  let match = null;
  while ((match = jsImportRe.exec(sourceWithoutComments))) {
    specifiers.push(String(match[1] || match[2] || '').trim());
  }
  return specifiers;
}

async function collectSourceGraph(entrypoints) {
  const seen = new Set();
  const files = [];
  const externalPackages = new Set();
  const queue = [...entrypoints];

  while (queue.length) {
    const filePath = path.resolve(queue.shift());
    if (!filePath.startsWith(appRoot + path.sep)) {
      throw new Error(`Frontend source import escaped app root: ${filePath}`);
    }
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    files.push(filePath);

    const source = await fs.readFile(filePath, 'utf8');
    for (const specifier of extractSourceSpecifiers(source, filePath)) {
      if (!specifier || specifier.startsWith('data:') || specifier.startsWith('http')) continue;
      if (isRelativeSpecifier(specifier)) {
        queue.push(await resolveRelativeSpecifier(filePath, specifier));
        continue;
      }
      const packageName = getPackageName(specifier);
      if (packageName) externalPackages.add(packageName);
    }
  }

  return {
    files: files.sort(),
    externalPackages: Array.from(externalPackages).sort(),
  };
}

async function copyFilePreservingRelative(filePath, outDir) {
  const relativePath = path.relative(appRoot, filePath);
  const target = path.join(outDir, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(filePath, target);
}

async function copyIfExists(relativePath, outDir) {
  const source = path.join(appRoot, relativePath);
  if (!await pathExists(source)) return false;
  const target = path.join(outDir, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(source, target, { recursive: true });
  return true;
}

async function readJson(relativePath) {
  return JSON.parse(await fs.readFile(path.join(appRoot, relativePath), 'utf8'));
}

function pickDependencyVersions(packageJson, packageNames) {
  const dependencies = {};
  const all = {
    ...(packageJson.dependencies || {}),
    ...(packageJson.devDependencies || {}),
  };
  for (const name of packageNames) {
    if (all[name]) dependencies[name] = all[name];
  }
  return dependencies;
}

async function writeFrontendPackageJson(outDir, externalPackages) {
  const packageJson = await readJson('package.json');
  const dependencyNames = new Set(externalPackages);
  dependencyNames.delete('vite');
  dependencyNames.delete('@vitejs/plugin-react');
  dependencyNames.delete('vite-plugin-svgr');

  const nextPackageJson = {
    name: 'metacells-frontend',
    description: 'MetaCells browser frontend for static hosting',
    type: 'module',
    private: true,
    version: packageJson.version || '0.1.0',
    scripts: {
      dev: 'vite --host 0.0.0.0',
      build: 'vite build',
      preview: 'vite preview --host 0.0.0.0',
    },
    dependencies: pickDependencyVersions(packageJson, Array.from(dependencyNames).sort()),
    devDependencies: pickDependencyVersions(packageJson, FRONTEND_BUILD_DEPS),
  };

  await fs.writeFile(
    path.join(outDir, 'package.json'),
    `${JSON.stringify(nextPackageJson, null, 2)}\n`,
  );
}

async function writeSupportFiles(outDir, copiedFileCount, externalPackages) {
  await fs.writeFile(
    path.join(outDir, '.gitignore'),
    ['node_modules/', 'dist/', '.env', '.env.*', '!.env.example', '.DS_Store', ''].join('\n'),
  );
  await fs.writeFile(
    path.join(outDir, '.env.example'),
    [
      '# API/WebSocket origin for a separately hosted apps/app backend.',
      'VITE_METACELLS_API_ORIGIN=https://api.example.com',
      '',
    ].join('\n'),
  );
  await fs.mkdir(path.join(outDir, 'public'), { recursive: true });
  await fs.writeFile(path.join(outDir, 'public', '_redirects'), PUBLIC_REDIRECTS);
  await fs.writeFile(
    path.join(outDir, 'README.md'),
    `# MetaCells Frontend

This folder was exported from \`apps/app\` for static frontend hosting.

## Local build

\`\`\`bash
npm install
cp .env.example .env
npm run build
\`\`\`

## Cloudflare Pages

- Build command: \`npm run build\`
- Build output directory: \`dist/client\`
- Environment: \`VITE_METACELLS_API_ORIGIN=https://api.example.com\`

The backend must allow this frontend origin with:

- \`METACELLS_CORS_ALLOWED_ORIGINS=https://app.example.com\`
- \`METACELLS_AUTH_ALLOWED_RETURN_ORIGINS=https://app.example.com\`

Export stats:

- Source files copied: ${copiedFileCount}
- External packages: ${externalPackages.join(', ') || 'none'}
`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  await ensureCleanOutDir(args.outDir, args.force);

  const indexPath = path.join(appRoot, 'index.html');
  const indexHtml = await fs.readFile(indexPath, 'utf8');
  const entrypoints = [indexPath, ...extractHtmlEntrypoints(indexHtml)];
  const graph = await collectSourceGraph(entrypoints);

  for (const filePath of graph.files) {
    await copyFilePreservingRelative(filePath, args.outDir);
  }
  await copyIfExists('public', args.outDir);
  await copyIfExists('vite.config.js', args.outDir);
  await copyIfExists('debug-log-blocks.json', args.outDir);
  await copyIfExists('LICENSE (MIT)', args.outDir);
  await writeFrontendPackageJson(args.outDir, graph.externalPackages);
  await writeSupportFiles(args.outDir, graph.files.length, graph.externalPackages);

  console.log(
    JSON.stringify(
      {
        outDir: args.outDir,
        sourceFiles: graph.files.length,
        externalPackages: graph.externalPackages,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
