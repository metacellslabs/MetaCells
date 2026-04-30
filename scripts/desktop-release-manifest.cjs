const fs = require('fs');
const path = require('path');

const DEFAULT_REPO = 'metacellslabs/metacells-desktop-releases';

function usage() {
  return [
    'Usage:',
    '  node scripts/desktop-release-manifest.cjs --version <semver> --out <latest.json> [--repo owner/repo] <platform>=<artifact>...',
    '',
    'Example:',
    '  node scripts/desktop-release-manifest.cjs --version 0.1.1 --out dist/desktop/latest.json darwin-aarch64=src-tauri/target/release/bundle/macos/MetaCells.app.tar.gz',
  ].join('\n');
}

function readArgs(argv) {
  const options = {
    repo: process.env.METACELLS_DESKTOP_RELEASE_REPO || DEFAULT_REPO,
    version: '',
    out: '',
    notes: process.env.METACELLS_DESKTOP_RELEASE_NOTES || '',
    artifacts: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--repo') {
      options.repo = String(argv[++index] || '').trim();
      continue;
    }
    if (arg === '--version') {
      options.version = String(argv[++index] || '').trim().replace(/^v/i, '');
      continue;
    }
    if (arg === '--out') {
      options.out = String(argv[++index] || '').trim();
      continue;
    }
    if (arg === '--notes') {
      options.notes = String(argv[++index] || '');
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    }
    options.artifacts.push(arg);
  }

  return options;
}

function assertPlatform(value) {
  if (!/^(darwin|windows|linux)-(x86_64|aarch64|i686|armv7)$/.test(value)) {
    throw new Error(`Invalid platform key: ${value}`);
  }
}

function releaseAssetUrl(repo, version, artifactPath) {
  const filename = encodeURIComponent(path.basename(artifactPath));
  return `https://github.com/${repo}/releases/download/v${version}/${filename}`;
}

function readSignature(artifactPath) {
  const signaturePath = `${artifactPath}.sig`;
  if (!fs.existsSync(signaturePath)) {
    throw new Error(`Missing updater signature: ${signaturePath}`);
  }
  return fs.readFileSync(signaturePath, 'utf8').trim();
}

function main() {
  const options = readArgs(process.argv.slice(2));
  if (!options.version || !options.out || !options.artifacts.length) {
    console.error(usage());
    process.exit(2);
  }

  const manifest = {
    version: options.version,
    notes: options.notes,
    pub_date: new Date().toISOString(),
    platforms: {},
  };

  for (const item of options.artifacts) {
    const separatorIndex = item.indexOf('=');
    if (separatorIndex <= 0) {
      throw new Error(`Artifact must use <platform>=<path>: ${item}`);
    }
    const platform = item.slice(0, separatorIndex).trim();
    const artifactPath = path.resolve(item.slice(separatorIndex + 1).trim());
    assertPlatform(platform);
    if (!fs.existsSync(artifactPath)) {
      throw new Error(`Missing updater artifact: ${artifactPath}`);
    }
    manifest.platforms[platform] = {
      signature: readSignature(artifactPath),
      url: releaseAssetUrl(options.repo, options.version, artifactPath),
    };
  }

  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.writeFileSync(options.out, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[desktop-release-manifest] wrote ${options.out}`);
}

main();
