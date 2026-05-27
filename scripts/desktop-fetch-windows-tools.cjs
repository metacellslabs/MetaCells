const fs = require('fs');
const https = require('https');
const path = require('path');
const JSZip = require('jszip');

const projectRoot = path.resolve(__dirname, '..');
const cacheRoot = path.join(projectRoot, '.desktop-cache', 'downloads');
const toolsRoot = path.join(projectRoot, '.desktop-tools');

const nodeVersion = String(process.env.METACELLS_WINDOWS_NODE_VERSION || process.version).replace(/^v/, '');
const natsVersion = String(process.env.METACELLS_WINDOWS_NATS_VERSION || '2.14.0').replace(/^v/, '');
const postgresVersion = String(process.env.METACELLS_WINDOWS_POSTGRES_VERSION || '17.10-1');

const targets = [
  { arch: 'arm64', nodeArch: 'arm64', natsArch: 'arm64' },
  { arch: 'x64', nodeArch: 'x64', natsArch: 'amd64' },
];

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function download(url, destination) {
  return new Promise((resolve, reject) => {
    ensureDir(path.dirname(destination));
    const request = https.get(url, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        download(response.headers.location, destination).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Download failed with HTTP ${response.statusCode}: ${url}`));
        return;
      }

      const file = fs.createWriteStream(destination);
      response.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', reject);
    });
    request.on('error', reject);
  });
}

async function extractZip(zipPath, destination) {
  const archive = await JSZip.loadAsync(fs.readFileSync(zipPath));
  fs.rmSync(destination, { recursive: true, force: true });
  ensureDir(destination);

  for (const [entryName, entry] of Object.entries(archive.files)) {
    const normalizedName = entryName.replace(/\\/g, '/');
    if (!normalizedName || normalizedName.includes('..')) continue;
    const outputPath = path.join(destination, normalizedName);
    if (entry.dir) {
      ensureDir(outputPath);
      continue;
    }
    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, await entry.async('nodebuffer'));
  }
}

function findFile(rootPath, basename) {
  const stack = [rootPath];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (entry.name.toLowerCase() === basename.toLowerCase()) {
        return entryPath;
      }
    }
  }
  return '';
}

async function fetchZip(url, filename, destination) {
  const zipPath = path.join(cacheRoot, filename);
  if (!fs.existsSync(zipPath)) {
    console.log(`[desktop:tools:win] downloading ${filename}`);
    await download(url, zipPath);
  }
  await extractZip(zipPath, destination);
}

async function fetchNode(target) {
  const filename = `node-v${nodeVersion}-win-${target.nodeArch}.zip`;
  const destination = path.join(toolsRoot, `node-v${nodeVersion}-win32-${target.arch}`);
  await fetchZip(`https://nodejs.org/dist/v${nodeVersion}/${filename}`, filename, destination);
  const binary = findFile(destination, 'node.exe');
  if (!binary) {
    throw new Error(`node.exe was not found after extracting ${filename}`);
  }
  if (path.dirname(binary) !== destination) {
    fs.copyFileSync(binary, path.join(destination, 'node.exe'));
  }
}

async function fetchNats(target) {
  const filename = `nats-server-v${natsVersion}-windows-${target.natsArch}.zip`;
  const destination = path.join(toolsRoot, `nats-server-v${natsVersion}-win32-${target.arch}`);
  await fetchZip(
    `https://github.com/nats-io/nats-server/releases/download/v${natsVersion}/${filename}`,
    filename,
    destination,
  );
  const binary = findFile(destination, 'nats-server.exe');
  if (!binary) {
    throw new Error(`nats-server.exe was not found after extracting ${filename}`);
  }
  if (path.dirname(binary) !== destination) {
    fs.copyFileSync(binary, path.join(destination, 'nats-server.exe'));
  }
}

async function fetchPostgres() {
  const filename = `postgresql-${postgresVersion}-windows-x64-binaries.zip`;
  const destination = path.join(toolsRoot, `postgresql-${postgresVersion}-win32-x64`);
  await fetchZip(`https://get.enterprisedb.com/postgresql/${filename}`, filename, destination);
  if (!findFile(destination, 'postgres.exe') || !findFile(destination, 'initdb.exe')) {
    throw new Error(`Postgres runtime binaries were not found after extracting ${filename}`);
  }
}

async function main() {
  ensureDir(cacheRoot);
  ensureDir(toolsRoot);
  for (const target of targets) {
    await fetchNode(target);
    await fetchNats(target);
  }
  await fetchPostgres();
  console.log('[desktop:tools:win] ready');
}

main().catch((error) => {
  console.error('[desktop:tools:win] failed');
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
