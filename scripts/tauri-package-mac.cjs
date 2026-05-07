const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { cargoTargetDir, ensureCleanCargoTarget, projectRoot } = require('./tauri-target.cjs');
const { assertDesktopBundleHygiene } = require('./desktop-bundle-hygiene.cjs');
const { configureUpdaterSigningEnv } = require('./desktop-updater-signing.cjs');
const { debugLog } = require('../imports/lib/debug-log.cjs');
const nodeRuntimeEntitlementsPath = path.join(
  projectRoot,
  'src-tauri',
  'node-runtime.entitlements',
);

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      stdio: 'inherit',
      env: configureUpdaterSigningEnv({
        ...process.env,
        CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || cargoTargetDir,
      }, projectRoot),
      ...options,
    });
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${args.join(' ')} failed with exit code ${code}`));
    });
    child.on('error', reject);
  });
}

function removeIfExists(targetPath) {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function listMountedDiskImages() {
  const output = execFileSync('hdiutil', ['info'], {
    cwd: projectRoot,
    env: process.env,
    encoding: 'utf8',
  });
  const lines = String(output || '').split('\n');
  const images = [];
  let current = null;

  for (const rawLine of lines) {
    const line = String(rawLine || '');
    if (line.startsWith('image-path      : ')) {
      if (current) images.push(current);
      current = {
        imagePath: line.slice('image-path      : '.length).trim(),
        mounts: [],
      };
      continue;
    }
    if (!current) continue;
    const mountMatch = line.match(/^\S+\s+\S+\s+(.+)$/);
    if (mountMatch && mountMatch[1] && mountMatch[1].startsWith('/Volumes/')) {
      current.mounts.push(mountMatch[1].trim());
    }
  }
  if (current) images.push(current);
  return images;
}

function detachMountedImage(target) {
  try {
    execFileSync('hdiutil', ['detach', target, '-force'], {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
    });
  } catch (error) {
    console.warn('[desktop:dist:tauri:mac] failed to detach mounted image', {
      target,
      error: error && error.message ? error.message : String(error || ''),
    });
  }
}

function detachStaleDmgMounts(productName, dmgPath) {
  const normalizedDmgPath = path.resolve(dmgPath);
  const mountedImages = listMountedDiskImages();
  const volumePrefix = `/Volumes/${productName}`;
  const targets = new Set();

  for (const image of mountedImages) {
    const imagePath = path.resolve(String(image.imagePath || ''));
    const mounts = Array.isArray(image.mounts) ? image.mounts : [];
    const matchesDmgPath = imagePath === normalizedDmgPath;
    const matchesProductVolume = mounts.some((mountPath) => {
      return (
        mountPath === volumePrefix ||
        mountPath.startsWith(`${volumePrefix} `)
      );
    });
    if (!matchesDmgPath && !matchesProductVolume) continue;
    mounts.forEach((mountPath) => targets.add(mountPath));
  }

  Array.from(targets)
    .sort()
    .reverse()
    .forEach((mountPath) => detachMountedImage(mountPath));
}

function ensureSymlink(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath);
  } catch (error) {
    if (error && error.code === 'EEXIST') return;
    throw error;
  }
}

function archLabel() {
  if (process.arch === 'arm64') return 'aarch64';
  if (process.arch === 'x64') return 'x64';
  return process.arch;
}

function getOptionalEnv(name) {
  const value = String(process.env[name] || '').trim();
  return value || '';
}

function listCodesignIdentities() {
  const output = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    cwd: projectRoot,
    env: process.env,
    encoding: 'utf8',
  });
  return String(output)
    .split('\n')
    .map((line) => {
      const match = line.match(/\)\s+[0-9A-F]+\s+"([^"]+)"/);
      return match ? match[1] : '';
    })
    .filter(Boolean);
}

function resolveCodesignIdentity() {
  const requestedIdentity = getOptionalEnv('APPLE_SIGN_IDENTITY');
  const requestedTeamId = getOptionalEnv('APPLE_TEAM_ID');
  const allIdentities = listCodesignIdentities();
  const developerIdIdentities = allIdentities.filter((identity) =>
    identity.startsWith('Developer ID Application: '),
  );

  if (requestedIdentity) {
    if (allIdentities.includes(requestedIdentity)) {
      return requestedIdentity;
    }
    console.warn(
      `[desktop:dist:tauri:mac] APPLE_SIGN_IDENTITY not found in keychain, ignoring value: ${requestedIdentity}`,
    );
  }

  let matchingIdentities = developerIdIdentities;
  if (requestedTeamId) {
    matchingIdentities = matchingIdentities.filter((identity) =>
      identity.includes(`(${requestedTeamId})`),
    );
  }

  if (matchingIdentities.length === 1) {
    debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] using detected signing identity', {
      identity: matchingIdentities[0],
    });
    return matchingIdentities[0];
  }

  if (!matchingIdentities.length) {
    if (!requestedIdentity && !requestedTeamId) {
      debugLog(
        'desktopDistTauriMac',
        '[desktop:dist:tauri:mac] codesign skipped: no Developer ID Application identity found and APPLE_SIGN_IDENTITY is not set',
      );
      return '';
    }
    throw new Error(
      `No matching Developer ID Application identity found${
        requestedTeamId ? ` for team ${requestedTeamId}` : ''
      }. Available identities: ${developerIdIdentities.join(' | ') || 'none'}`,
    );
  }

  throw new Error(
    `Multiple Developer ID Application identities match${
      requestedTeamId ? ` team ${requestedTeamId}` : ''
    }. Set APPLE_SIGN_IDENTITY to one of: ${matchingIdentities.join(' | ')}`,
  );
}

function listEmbeddedMachOBinaries(rootPath) {
  const paths = findFiles(rootPath, () => true);
  return paths.filter((filePath) => {
    try {
      const description = execFileSync('file', [filePath], {
        cwd: projectRoot,
        env: process.env,
        encoding: 'utf8',
      });
      return description.includes('Mach-O');
    } catch (_error) {
      return false;
    }
  });
}

function listDynamicLibraries(binaryPath) {
  const output = execFileSync('otool', ['-L', binaryPath], {
    cwd: projectRoot,
    env: process.env,
    encoding: 'utf8',
  });
  return String(output)
    .split('\n')
    .slice(1)
    .map((line) => String(line || '').trim())
    .filter(Boolean)
    .map((line) => line.split(' (')[0].trim())
    .filter(Boolean);
}

function findFiles(rootPath, predicate) {
  if (!fs.existsSync(rootPath)) return [];
  const results = [];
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
      if (entry.isFile() && predicate(entryPath)) {
        results.push(entryPath);
      }
    }
  }
  return results.sort();
}

function unmaskFile(maskedPath, executable) {
  const targetPath = maskedPath.replace(/\.masked$/, '');
  const buffer = fs.readFileSync(maskedPath);
  for (let index = 0; index < buffer.length; index += 1) {
    buffer[index] ^= 0xff;
  }
  fs.writeFileSync(targetPath, buffer);
  fs.chmodSync(targetPath, executable ? 0o755 : 0o644);
  fs.rmSync(maskedPath, { force: true });
  return targetPath;
}

function assertNoExternalPostgresDylibs(postgresRoot) {
  const offenders = [];
  const machOBinaries = listEmbeddedMachOBinaries(postgresRoot);
  for (const filePath of machOBinaries) {
    for (const installName of listDynamicLibraries(filePath)) {
      if (
        installName.startsWith('/System/') ||
        installName.startsWith('/usr/lib/') ||
        installName.startsWith('@executable_path/') ||
        installName.startsWith('@loader_path/') ||
        installName.startsWith('@rpath/')
      ) {
        continue;
      }
      offenders.push(`${filePath}: ${installName}`);
    }
  }
  if (!offenders.length) return;
  throw new Error(
    [
      'Bundled Postgres runtime still has non-portable dynamic library paths:',
      ...offenders.map((entry) => `- ${entry}`),
    ].join('\n'),
  );
}

function postprocessBundledPostgresRuntime(appBundlePath) {
  const resourcesRoot = path.join(appBundlePath, 'Contents', 'Resources');
  const manifestPaths = findFiles(resourcesRoot, (filePath) => path.basename(filePath) === 'manifest.json');
  let processedCount = 0;

  for (const manifestPath of manifestPaths) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const database = manifest && manifest.database && typeof manifest.database === 'object'
      ? manifest.database
      : null;
    if (!database || database.backend !== 'postgres') continue;

    const runtimeRoot = path.dirname(manifestPath);
    const postgresRoot = path.join(runtimeRoot, 'postgres');
    if (!fs.existsSync(postgresRoot)) {
      throw new Error(`Postgres manifest is present but runtime is missing: ${postgresRoot}`);
    }

    const maskedFiles = findFiles(postgresRoot, (filePath) => filePath.endsWith('.masked'));
    for (const maskedPath of maskedFiles) {
      const executable = maskedPath.includes(`${path.sep}bin${path.sep}`);
      unmaskFile(maskedPath, executable);
    }

    for (const key of ['postgres', 'initdb', 'pgCtl']) {
      if (typeof database[key] === 'string' && database[key].endsWith('.masked')) {
        database[key] = database[key].slice(0, -'.masked'.length);
      }
    }
    if (fs.existsSync(path.join(postgresRoot, 'lib'))) {
      database.libDir = database.libDir || 'postgres/lib';
      database.pkglibDir = database.pkglibDir || 'postgres/lib';
    }
    database.masked = false;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    assertNoExternalPostgresDylibs(postgresRoot);
    processedCount += 1;
  }

  if (processedCount) {
    debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] postgres runtime postprocessed', {
      count: processedCount,
    });
  }
}

async function codesignFile(targetPath, identity, extraArgs = []) {
  await run('codesign', [
    '--force',
    '--timestamp',
    '--sign',
    identity,
    ...extraArgs,
    targetPath,
  ]);
}

async function adHocCodesignFile(targetPath, extraArgs = []) {
  await run('codesign', [
    '--force',
    '--sign',
    '-',
    ...extraArgs,
    targetPath,
  ]);
}

async function codesignEmbeddedBinaries(appBundlePath, identity) {
  const embeddedBinaries = listEmbeddedMachOBinaries(appBundlePath)
    .filter((filePath) => filePath !== path.join(appBundlePath, 'Contents', 'MacOS', 'metacells_tauri'))
    .sort((left, right) => {
      const leftIsLibrary = left.endsWith('.dylib') ? 0 : 1;
      const rightIsLibrary = right.endsWith('.dylib') ? 0 : 1;
      if (leftIsLibrary !== rightIsLibrary) return leftIsLibrary - rightIsLibrary;
      return left.localeCompare(right);
    });

  for (const binaryPath of embeddedBinaries) {
    const extraArgs = ['--options', 'runtime'];
    if (
      binaryPath.endsWith(`${path.sep}.desktop-runtime${path.sep}node${path.sep}node`) &&
      fs.existsSync(nodeRuntimeEntitlementsPath)
    ) {
      extraArgs.push('--entitlements', nodeRuntimeEntitlementsPath);
    }
    await codesignFile(binaryPath, identity, extraArgs);
  }

  if (embeddedBinaries.length) {
    debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] embedded binary codesign complete', {
      count: embeddedBinaries.length,
    });
  }
}

async function codesignApp(appBundlePath, identity) {
  await codesignEmbeddedBinaries(appBundlePath, identity);

  await codesignFile(appBundlePath, identity, [
    '--deep',
    '--options',
    'runtime',
  ]);

  await run('codesign', [
    '--verify',
    '--deep',
    '--strict',
    '--verbose=2',
    appBundlePath,
  ]);

  debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] codesign complete', { appBundlePath });
  return true;
}

async function adHocCodesignEmbeddedBinaries(appBundlePath) {
  const embeddedBinaries = listEmbeddedMachOBinaries(appBundlePath)
    .filter((filePath) => filePath !== path.join(appBundlePath, 'Contents', 'MacOS', 'metacells_tauri'))
    .sort((left, right) => {
      const leftIsLibrary = left.endsWith('.dylib') ? 0 : 1;
      const rightIsLibrary = right.endsWith('.dylib') ? 0 : 1;
      if (leftIsLibrary !== rightIsLibrary) return leftIsLibrary - rightIsLibrary;
      return left.localeCompare(right);
    });

  for (const binaryPath of embeddedBinaries) {
    const extraArgs = ['--options', 'runtime'];
    if (
      binaryPath.endsWith(`${path.sep}.desktop-runtime${path.sep}node${path.sep}node`) &&
      fs.existsSync(nodeRuntimeEntitlementsPath)
    ) {
      extraArgs.push('--entitlements', nodeRuntimeEntitlementsPath);
    }
    await adHocCodesignFile(binaryPath, extraArgs);
  }

  if (embeddedBinaries.length) {
    debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] embedded binary ad-hoc codesign complete', {
      count: embeddedBinaries.length,
    });
  }
}

async function adHocCodesignApp(appBundlePath) {
  await adHocCodesignEmbeddedBinaries(appBundlePath);

  await adHocCodesignFile(appBundlePath, [
    '--deep',
    '--options',
    'runtime',
  ]);

  await run('codesign', [
    '--verify',
    '--deep',
    '--strict',
    '--verbose=2',
    appBundlePath,
  ]);

  debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] ad-hoc codesign complete', { appBundlePath });
  return true;
}

async function codesignDmg(dmgPath, identity) {
  await codesignFile(dmgPath, identity);

  await run('codesign', [
    '--verify',
    '--verbose=2',
    dmgPath,
  ]);

  debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] dmg codesign complete', { dmgPath });
  return true;
}

async function notarizeDmg(dmgPath) {
  const keychainProfile = getOptionalEnv('APPLE_NOTARY_PROFILE');
  if (!keychainProfile) {
    debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] notarization skipped: APPLE_NOTARY_PROFILE is not set');
    return false;
  }

  await run('xcrun', [
    'notarytool',
    'submit',
    dmgPath,
    '--keychain-profile',
    keychainProfile,
    '--wait',
  ]);

  await run('xcrun', ['stapler', 'staple', dmgPath]);
  debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] notarization complete', { dmgPath });
  return true;
}

async function revealDmgInFinder(dmgPath) {
  if (process.platform !== 'darwin') return;
  if (String(process.env.CI || '').trim()) return;
  await run('open', ['-R', dmgPath]);
}

async function main() {
  ensureCleanCargoTarget();

  const packageJson = JSON.parse(
    fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
  );
  const productName = String(
    (packageJson.build && packageJson.build.productName) || packageJson.name || 'MetaCells',
  );
  const version = String(packageJson.version || '0.0.0');
  const tauriCli = process.platform === 'win32' ? 'tauri.cmd' : 'tauri';

  await run(tauriCli, ['build', '--config', 'src-tauri/tauri.conf.json', '--bundles', 'app']);

  const appBundlePath = path.join(
    cargoTargetDir,
    'release',
    'bundle',
    'macos',
    `${productName}.app`,
  );
  if (!fs.existsSync(appBundlePath)) {
    throw new Error(`Expected app bundle at ${appBundlePath}`);
  }

  postprocessBundledPostgresRuntime(appBundlePath);
  assertDesktopBundleHygiene(appBundlePath);

  const identity = resolveCodesignIdentity();
  if (identity) {
    await codesignApp(appBundlePath, identity);
  } else {
    await adHocCodesignApp(appBundlePath);
  }

  const dmgDir = path.join(
    cargoTargetDir,
    'release',
    'bundle',
    'dmg',
  );
  fs.mkdirSync(dmgDir, { recursive: true });

  const fileBase = `${productName}_${version}_${archLabel()}`;
  const dmgPath = path.join(dmgDir, `${fileBase}.dmg`);
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metacells-tauri-dmg-'));

  try {
    const stagedAppPath = path.join(stagingDir, `${productName}.app`);
    fs.cpSync(appBundlePath, stagedAppPath, { recursive: true });
    ensureSymlink('/Applications', path.join(stagingDir, 'Applications'));
    detachStaleDmgMounts(productName, dmgPath);
    removeIfExists(dmgPath);

    await run('hdiutil', [
      'create',
      '-volname',
      productName,
      '-srcfolder',
      stagingDir,
      '-ov',
      '-format',
      'UDZO',
      dmgPath,
    ]);

    if (identity) {
      await codesignDmg(dmgPath, identity);
      await notarizeDmg(dmgPath);
    }

    debugLog('desktopDistTauriMac', '[desktop:dist:tauri:mac] ready', { appBundlePath, dmgPath });
    await revealDmgInFinder(dmgPath);
  } finally {
    removeIfExists(stagingDir);
  }
}

main().catch((error) => {
  console.error('[desktop:dist:tauri:mac] failed');
  console.error(error);
  process.exit(1);
});
