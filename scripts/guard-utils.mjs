import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { debugLog } from '../imports/lib/debug-log.js';

export const rootDir = process.cwd();
const fileLineCache = new Map();

export function listFiles(dir) {
  const results = [];
  const entries = readdirSync(dir);
  for (const entry of entries) {
    const fullPath = path.join(dir, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      results.push(...listFiles(fullPath));
      continue;
    }
    if (
      !fullPath.endsWith('.js') &&
      !fullPath.endsWith('.jsx') &&
      !fullPath.endsWith('.mjs')
    ) {
      continue;
    }
    results.push(fullPath);
  }
  return results;
}

export function resolveFiles(scanRoots) {
  const roots = Array.isArray(scanRoots) ? scanRoots : [];
  return roots.flatMap((relativeRoot) => listFiles(path.join(rootDir, relativeRoot)));
}

export function readLines(file) {
  if (!fileLineCache.has(file)) {
    fileLineCache.set(file, readFileSync(file, 'utf8').split('\n'));
  }
  return fileLineCache.get(file);
}

export function relativeFile(file) {
  return path.relative(rootDir, file);
}

function detectFunctionNameAtLine(lines, lineNumber) {
  const startIndex = Math.max(0, Number(lineNumber || 1) - 1);
  const patterns = [
    /function\s+([A-Za-z0-9_$]+)\s*\(/,
    /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?function\b/,
    /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/,
    /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?[A-Za-z0-9_$]+\s*=>/,
    /([A-Za-z0-9_$]+)\s*:\s*(?:async\s*)?function\b/,
    /([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{/,
  ];

  for (let index = startIndex; index >= 0; index -= 1) {
    const line = String(lines[index] || '').trim();
    if (!line) continue;
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (!match) continue;
      const name = String(match[1] || '').trim();
      if (name && !['if', 'for', 'while', 'switch', 'catch'].includes(name)) {
        return name;
      }
    }
  }
  return null;
}

function annotateViolationWithFunction(violation) {
  const text = String(violation || '');
  const match = /^([^:\n]+):(\d+):(.*)$/.exec(text);
  if (!match) return text;

  const relativePath = String(match[1] || '').trim();
  const lineNumber = Number(match[2] || 0);
  if (!relativePath || !lineNumber) return text;

  const absolutePath = path.join(rootDir, relativePath);
  let lines;
  try {
    lines = readLines(absolutePath);
  } catch (_error) {
    return text;
  }

  const functionName = detectFunctionNameAtLine(lines, lineNumber);
  if (!functionName) return text;
  return `${relativePath}:${lineNumber} [function: ${functionName}]:${match[3]}`;
}

export function describeViolation(file, lineNumber, details = '') {
  const relativePath = relativeFile(file);
  const suffix = details ? `: ${String(details).trim()}` : '';
  return annotateViolationWithFunction(`${relativePath}:${Number(lineNumber) || 1}${suffix}`);
}

export function printViolationsAndExit(title, violations, successMessage = 'No guard violations found.') {
  if (!violations.length) {
    debugLog('guardUtils', successMessage);
    return;
  }
  console.error(`${title}:\n`);
  for (const violation of violations) {
    console.error(violation);
  }
  process.exit(1);
}
