const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');

function getEnv(name) {
  return String(process.env[name] || '').trim();
}

function isDisabled(name) {
  return ['0', 'false', 'no', 'off'].includes(getEnv(name).toLowerCase());
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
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

function resolveVmrun() {
  const configuredPath = getEnv('METACELLS_VMWARE_VMRUN');
  if (configuredPath) return configuredPath;

  const defaultPath = '/Applications/VMware Fusion.app/Contents/Library/vmrun';
  if (fs.existsSync(defaultPath)) return defaultPath;

  return 'vmrun';
}

function windowsGuestBuildCommand() {
  const projectDir = getEnv('METACELLS_WINDOWS_VM_PROJECT_DIR');
  const windowsTargets = getEnv('METACELLS_WINDOWS_TARGETS') || 'arm64,x64';
  if (!projectDir) {
    throw new Error(
      [
        'METACELLS_WINDOWS_VM_PROJECT_DIR is required to build Windows through VMware Fusion.',
        'Set it to the path of this checkout inside the Windows guest, for example:',
        '  setx METACELLS_WINDOWS_VM_PROJECT_DIR "Z:\\\\MetaCells\\\\apps\\\\app"',
      ].join('\n'),
    );
  }

  const vsDevCmd = getEnv('METACELLS_WINDOWS_VM_VSDEVCMD') ||
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\Common7\\Tools\\VsDevCmd.bat';
  const command = [
    `call "${vsDevCmd}"`,
    `cd /d "${projectDir}"`,
    'npm run build:frontend',
    `set METACELLS_WINDOWS_TARGETS=${windowsTargets}`,
    'npm run desktop:dist:tauri:win',
  ].join(' && ');

  return command;
}

async function runWindowsBuildThroughVmware() {
  const vmxPath = getEnv('METACELLS_WINDOWS_VM_VMX');
  const guestUser = getEnv('METACELLS_WINDOWS_VM_USER');
  const guestPassword = getEnv('METACELLS_WINDOWS_VM_PASSWORD');

  if (!vmxPath || !guestUser || !guestPassword) {
    throw new Error(
      [
        'Windows desktop build needs either a Windows host or VMware Fusion guest settings.',
        'Set these environment variables on macOS:',
        '  METACELLS_WINDOWS_VM_VMX=/path/to/Windows.vmwarevm/Windows.vmx',
        '  METACELLS_WINDOWS_VM_USER=<guest user>',
        '  METACELLS_WINDOWS_VM_PASSWORD=<guest password>',
        '  METACELLS_WINDOWS_VM_PROJECT_DIR=<checkout path inside Windows>',
        '',
        'The Windows guest must have Node, npm, Rust, Tauri prerequisites, and the updater signing key environment available.',
      ].join('\n'),
    );
  }

  const vmrun = resolveVmrun();
  const command = windowsGuestBuildCommand();

  await run(vmrun, ['-T', 'fusion', 'start', vmxPath, 'nogui']);
  await run(vmrun, [
    '-T',
    'fusion',
    '-gu',
    guestUser,
    '-gp',
    guestPassword,
    'runProgramInGuest',
    vmxPath,
    'C:\\Windows\\System32\\cmd.exe',
    '/c',
    command,
  ]);
}

async function buildMacIfAvailable() {
  if (isDisabled('METACELLS_BUILD_DESKTOP_MAC')) {
    console.log('[build] macOS desktop build skipped by METACELLS_BUILD_DESKTOP_MAC=0');
    return;
  }

  if (process.platform !== 'darwin') {
    console.log('[build] macOS desktop build skipped: host is not macOS');
    return;
  }

  await run('npm', ['run', 'desktop:dist:tauri:mac']);
}

async function buildWindowsIfAvailable() {
  if (isDisabled('METACELLS_BUILD_DESKTOP_WINDOWS')) {
    console.log('[build] Windows desktop build skipped by METACELLS_BUILD_DESKTOP_WINDOWS=0');
    return;
  }

  if (process.platform === 'win32') {
    await run('npm', ['run', 'desktop:dist:tauri:win']);
    return;
  }

  if (process.platform === 'darwin') {
    await runWindowsBuildThroughVmware();
    return;
  }

  throw new Error(
    `Windows desktop build is not configured for ${os.platform()}. Run this on Windows or macOS with VMware Fusion settings.`,
  );
}

async function main() {
  await run('npm', ['run', 'build:frontend']);
  await buildMacIfAvailable();
  await buildWindowsIfAvailable();
}

main().catch((error) => {
  console.error('[build] failed');
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
