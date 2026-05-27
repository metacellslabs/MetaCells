import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getDiscoveredFormulaManifest } from '../../engine/formulas/index.js';

function getAppRoot() {
  const pwd = process.env.PWD;
  if (pwd) return pwd;
  return path.resolve(process.cwd(), '../../../../..');
}

function getFormulaDirectory() {
  return path.join(
    getAppRoot(),
    'imports',
    'engine',
    'formulas'
  );
}

function shouldIgnoreFormulaFile(fileName) {
  return /^(?:index|definition|helpers|prompt-file-name|select-runtime)\.js$/i.test(String(fileName || ''));
}

function hashFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildBundledManifestHashes(manifest) {
  return manifest.map((item) => ({
    file: String(item.file || ''),
    name: item.name,
    hash: 'bundled',
  }));
}

function isVirtualFormulaManifestFile(fileName) {
  return String(fileName || '').includes('/');
}

export function validateDiscoveredFormulasOnServer() {
  const manifest = getDiscoveredFormulaManifest();
  const formulasDir = getFormulaDirectory();

  if (!fs.existsSync(formulasDir)) {
    return buildBundledManifestHashes(manifest);
  }

  const diskManifest = manifest.filter((item) => !isVirtualFormulaManifestFile(item.file));
  const virtualManifest = manifest.filter((item) => isVirtualFormulaManifestFile(item.file));
  const manifestByFile = new Map();

  for (let i = 0; i < diskManifest.length; i += 1) {
    const item = diskManifest[i];
    manifestByFile.set(String(item.file || ''), item);
  }

  const discoveredFiles = fs
    .readdirSync(formulasDir)
    .filter((fileName) => /\.js$/i.test(fileName))
    .filter((fileName) => !shouldIgnoreFormulaFile(fileName))
    .sort();

  const fileHashes = [];

  for (let i = 0; i < discoveredFiles.length; i += 1) {
    const fileName = discoveredFiles[i];
    const manifestEntry = manifestByFile.get(fileName);

    if (!manifestEntry) {
      throw new Error(
        `Formula file ${fileName} exists on disk but was not registered by auto-discovery`
      );
    }

    fileHashes.push({
      file: fileName,
      name: manifestEntry.name,
      hash: hashFile(path.join(formulasDir, fileName)),
    });
  }

  if (diskManifest.length !== discoveredFiles.length) {
    const manifestFiles = diskManifest.map((m) => m.file);
    const missing = manifestFiles.filter((f) => !discoveredFiles.includes(f));
    const extra = discoveredFiles.filter((f) => !manifestFiles.includes(f));

    throw new Error(
      `Formula auto-discovery manifest does not match files on disk (manifest: ${diskManifest.length}, disk: ${discoveredFiles.length}, missing from disk: [${missing.join(', ')}], extra on disk: [${extra.join(', ')}])`
    );
  }

  return fileHashes.concat(buildBundledManifestHashes(virtualManifest));
}
