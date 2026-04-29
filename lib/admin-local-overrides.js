import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');
const defaultRegistrySettingsPath = path.join(repoRoot, 'registry', 'settings.json');
const defaultOverridesPath = path.join(
  repoRoot,
  'apps',
  'admin',
  '.data',
  'settings-overrides.json',
);

function normalizeFlag(value) {
  return String(value ?? '').trim().toLowerCase();
}

function flagIsEnabled(value) {
  return ['1', 'true', 'yes', 'on'].includes(normalizeFlag(value));
}

function flagIsDisabled(value) {
  return ['0', 'false', 'no', 'off'].includes(normalizeFlag(value));
}

function shouldLoadAdminLocalOverrides(env) {
  const explicit = normalizeFlag(env.METACELLS_LOAD_ADMIN_SETTINGS_OVERRIDES);
  if (explicit) return flagIsEnabled(explicit) || !flagIsDisabled(explicit);
  return String(env.NODE_ENV || '').trim() !== 'production';
}

function isSafeEnvVarName(value) {
  return /^[A-Z_][A-Z0-9_]*$/.test(String(value || '').trim());
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_error) {
    return null;
  }
}

export function applyAdminLocalSettingsOverrides(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  if (!shouldLoadAdminLocalOverrides(env)) {
    return { applied: 0, skipped: 0 };
  }

  const registry = readJsonFile(options.registrySettingsPath || defaultRegistrySettingsPath);
  const overrides = readJsonFile(options.overridesPath || defaultOverridesPath);
  const settings = Array.isArray(registry?.settings) ? registry.settings : [];
  const values =
    overrides && overrides.values && typeof overrides.values === 'object' ? overrides.values : {};

  let applied = 0;
  let skipped = 0;
  for (const setting of settings) {
    const id = String(setting?.id || '').trim();
    const envVar = String(setting?.envVar || '').trim();
    if (!id || !isSafeEnvVarName(envVar)) {
      skipped += 1;
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(values, id)) continue;

    const value = String(values[id] ?? '').trim();
    if (!value) continue;
    if (String(env[envVar] || '').trim()) {
      skipped += 1;
      continue;
    }

    env[envVar] = value;
    applied += 1;
  }

  return { applied, skipped };
}

applyAdminLocalSettingsOverrides();
