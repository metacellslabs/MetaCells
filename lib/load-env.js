import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');
const ENV_FILES = ['.env', '.env.local'];

function normalizeEnvValue(rawValue) {
  const value = String(rawValue == null ? '' : rawValue).trim();
  if (!value) return '';
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseEnvFile(contents) {
  const parsed = {};
  for (const line of String(contents || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex <= 0) continue;
    const key = trimmed.slice(0, separatorIndex).trim();
    if (!key) continue;
    const value = normalizeEnvValue(trimmed.slice(separatorIndex + 1));
    parsed[key] = value;
  }
  return parsed;
}

export function loadAppEnv() {
  const externallyDefined = new Set(Object.keys(process.env));
  for (const relativePath of ENV_FILES) {
    const absolutePath = path.join(APP_ROOT, relativePath);
    if (!fs.existsSync(absolutePath)) continue;
    const parsed = parseEnvFile(fs.readFileSync(absolutePath, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (!externallyDefined.has(key)) {
        process.env[key] = value;
      }
    }
  }
}

loadAppEnv();
