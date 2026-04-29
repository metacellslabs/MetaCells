const fs = require('fs');
const path = require('path');

const DEFAULT_BUNDLE_PATH = path.join(
  __dirname,
  '..',
  'src-tauri',
  'target',
  'release',
  'bundle',
  'macos',
  'MetaCells.app',
);

const TEXT_FILE_EXTENSIONS = new Set([
  '.cjs',
  '.conf',
  '.css',
  '.html',
  '.js',
  '.json',
  '.mjs',
  '.sample',
  '.sql',
  '.txt',
  '.xml',
  '',
]);

const FORBIDDEN_PATH_PATTERNS = [
  /(^|\/)(?:credentials|plans|plan|codex)(?:\/|$)/i,
  /(^|\/)AGENTS\.md$/i,
  /(^|\/)\.env(?:\..*)?$/i,
  /(^|\/).*(?:brainstorm|rfc).*\.md$/i,
  /\.(?:pem|key|p12|pfx)$/i,
];

const SECRET_VALUE_PATTERNS = [
  /-----BEGIN (?:RSA |DSA |EC |OPENSSH |)PRIVATE KEY-----[\s\S]{20,}-----END (?:RSA |DSA |EC |OPENSSH |)PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{20,}\b/,
  /\b(?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|STRIPE|AWS|SUPABASE|NEON)_[A-Z0-9_]*(?:SECRET|TOKEN|KEY)\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{16,}/,
];

const allowSqliteBundle = process.env.METACELLS_DESKTOP_ALLOW_SQLITE_BUNDLE === '1';

function walkFiles(rootPath) {
  const files = [];
  const stack = [rootPath];
  while (stack.length) {
    const currentPath = stack.pop();
    const entries = fs.readdirSync(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (entry.isFile()) {
        files.push(entryPath);
      }
    }
  }
  return files.sort();
}

function isProbablyTextFile(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return TEXT_FILE_EXTENSIONS.has(extension);
}

function assertDesktopBundleHygiene(appBundlePath) {
  const resourcesRoot = path.join(appBundlePath, 'Contents', 'Resources', '_up_');
  if (!fs.existsSync(resourcesRoot)) {
    throw new Error(`Desktop bundle resources are missing: ${resourcesRoot}`);
  }

  const runtimeManifestPath = path.join(resourcesRoot, '.desktop-runtime', 'manifest.json');
  if (!fs.existsSync(runtimeManifestPath)) {
    throw new Error(`Desktop runtime manifest is missing: ${runtimeManifestPath}`);
  }

  const runtimeManifest = JSON.parse(fs.readFileSync(runtimeManifestPath, 'utf8'));
  const databaseBackend = String(runtimeManifest?.database?.backend || '').trim().toLowerCase();
  if (!databaseBackend) {
    throw new Error('Desktop runtime manifest is missing database.backend');
  }
  if (databaseBackend === 'sqlite' && !allowSqliteBundle) {
    throw new Error(
      'Desktop bundle uses SQLite database backend. Set METACELLS_DESKTOP_ALLOW_SQLITE_BUNDLE=1 for an intentional SQLite desktop build.',
    );
  }

  const offenders = [];
  const files = walkFiles(resourcesRoot);

  for (const filePath of files) {
    const relativePath = path.relative(resourcesRoot, filePath).replaceAll(path.sep, '/');
    if (FORBIDDEN_PATH_PATTERNS.some((pattern) => pattern.test(relativePath))) {
      offenders.push(`forbidden path: ${relativePath}`);
      continue;
    }

    if (!isProbablyTextFile(filePath)) continue;
    let content = '';
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch (_error) {
      continue;
    }
    if (content.includes('\u0000')) continue;

    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (!pattern.test(content)) continue;
      offenders.push(`possible secret content: ${relativePath}`);
      break;
    }
  }

  if (!offenders.length) return;
  throw new Error(
    [
      'Desktop bundle hygiene check failed.',
      'The packaged app appears to include repo-local private material or high-confidence secret values:',
      ...offenders.map((entry) => `- ${entry}`),
    ].join('\n'),
  );
}

if (require.main === module) {
  const appBundlePath = path.resolve(process.argv[2] || DEFAULT_BUNDLE_PATH);
  assertDesktopBundleHygiene(appBundlePath);
  console.log(`[desktop-bundle-hygiene] ok ${appBundlePath}`);
}

module.exports = { assertDesktopBundleHygiene };
