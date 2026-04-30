const fs = require('fs');

const expectedVersion = String(process.argv[2] || '').trim().replace(/^v/i, '');
if (!expectedVersion) {
  console.error('Usage: node scripts/desktop-release-version-check.cjs <semver>');
  process.exit(2);
}

const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const tauriConfig = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
const cargoToml = fs.readFileSync('src-tauri/Cargo.toml', 'utf8');
const cargoVersionMatch = cargoToml.match(/^\s*version\s*=\s*"([^"]+)"/m);

const versions = {
  'package.json': packageJson.version,
  'src-tauri/tauri.conf.json': tauriConfig.version,
  'src-tauri/Cargo.toml': cargoVersionMatch ? cargoVersionMatch[1] : '',
};

const mismatches = Object.entries(versions).filter(([, value]) => value !== expectedVersion);
if (mismatches.length) {
  console.error(`Desktop release version mismatch. Expected ${expectedVersion}.`);
  for (const [filePath, value] of Object.entries(versions)) {
    console.error(`- ${filePath}: ${value || '(missing)'}`);
  }
  process.exit(1);
}

console.log(`[desktop-release-version-check] version ${expectedVersion} ok`);
