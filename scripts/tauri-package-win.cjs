const { spawn } = require('child_process');
const { cargoTargetDir, ensureCleanCargoTarget, projectRoot } = require('./tauri-target.cjs');
const { configureUpdaterSigningEnv } = require('./desktop-updater-signing.cjs');

const WINDOWS_TARGETS = {
  arm64: {
    arch: 'arm64',
    rustTarget: 'aarch64-pc-windows-msvc',
  },
  aarch64: {
    arch: 'arm64',
    rustTarget: 'aarch64-pc-windows-msvc',
  },
  x64: {
    arch: 'x64',
    rustTarget: 'x86_64-pc-windows-msvc',
  },
  x86_64: {
    arch: 'x64',
    rustTarget: 'x86_64-pc-windows-msvc',
  },
};

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      stdio: 'inherit',
      env: configureUpdaterSigningEnv({
        ...process.env,
        CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || cargoTargetDir,
        ...(options.env || {}),
      }, projectRoot),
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

function normalizeTarget(value) {
  const key = String(value || '').trim().toLowerCase();
  if (!key) return null;
  const target = WINDOWS_TARGETS[key];
  if (!target) {
    throw new Error(
      `Unsupported Windows desktop target "${value}". Expected one of: arm64, x64.`,
    );
  }
  return target;
}

function targetsFromEnvOrArgs() {
  const args = process.argv.slice(2).filter(Boolean);
  if (args.length) {
    return args.map(normalizeTarget);
  }

  const envTargets = String(process.env.METACELLS_WINDOWS_TARGETS || '').trim();
  if (envTargets) {
    return envTargets.split(',').map(normalizeTarget);
  }

  const singleTarget =
    normalizeTarget(process.env.METACELLS_WINDOWS_TARGET) ||
    normalizeTarget(process.env.METACELLS_DESKTOP_TARGET_ARCH);
  if (singleTarget) {
    return [singleTarget];
  }

  return [
    WINDOWS_TARGETS.arm64,
    WINDOWS_TARGETS.x64,
  ];
}

async function buildTarget(target) {
  const tauriCli = process.platform === 'win32' ? 'tauri.cmd' : 'tauri';
  await run('rustup', ['target', 'add', target.rustTarget], {
    env: {
      METACELLS_DESKTOP_TARGET_PLATFORM: 'win32',
      METACELLS_DESKTOP_TARGET_ARCH: target.arch,
    },
  });
  await run(tauriCli, [
    'build',
    '--config',
    'src-tauri/tauri.conf.json',
    '--bundles',
    'nsis,msi',
    '--target',
    target.rustTarget,
  ], {
    env: {
      METACELLS_DESKTOP_TARGET_PLATFORM: 'win32',
      METACELLS_DESKTOP_TARGET_ARCH: target.arch,
    },
  });
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error(
      'Tauri Windows bundles (NSIS/MSI) must be built on Windows. Run this command on a Windows machine or in Windows CI.',
    );
  }

  ensureCleanCargoTarget();

  const targets = targetsFromEnvOrArgs();
  for (const target of targets) {
    console.log(`[desktop:dist:tauri:win] building ${target.arch} (${target.rustTarget})`);
    await buildTarget(target);
  }
}

main().catch((error) => {
  console.error('[desktop:dist:tauri:win] failed');
  console.error(error.message || error);
  process.exit(1);
});
