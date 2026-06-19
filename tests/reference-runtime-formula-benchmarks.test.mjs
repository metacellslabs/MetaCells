import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { invokeMethod } from '../lib/rpc.js';
import {
  buildReferenceRuntimeFormulaPackage,
  REFERENCE_RUNTIME_FORMULA_ID,
  REFERENCE_RUNTIME_FORMULA_NAME,
} from '../scripts/reference-runtime-formulas.mjs';
import '../imports/api/virtual-formulas/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURE_PATH = path.resolve(
  __dirname,
  'fixtures/reference-runtime-formulas/reference-text-file-media-chain.package.json',
);
const SERVER_PATH = path.resolve(__dirname, '../server.js');

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

function snapshotSources(pkg) {
  return pkg.definition.defaults.portableWorkbookSnapshot.cells.map((cell) =>
    String(cell.source || ''),
  );
}

test('reference runtime formula package fixture is deterministic', async () => {
  const fixture = await readJson(FIXTURE_PATH);
  const generated = buildReferenceRuntimeFormulaPackage();

  assert.equal(generated.definition.id, REFERENCE_RUNTIME_FORMULA_ID);
  assert.equal(generated.definition.name, REFERENCE_RUNTIME_FORMULA_NAME);
  assert.equal(
    generated.definition.packageRevisionId,
    fixture.definition.packageRevisionId,
  );
  assert.deepEqual(generated, fixture);
});

test('reference runtime formula package validates and covers text, file, AI, list, PDF, image, video, and website', async () => {
  const pkg = await readJson(FIXTURE_PATH);
  const validated = await invokeMethod('virtualFormulas.validatePackage', pkg);
  const sources = snapshotSources(validated);
  const sourceBlob = sources.join('\n');

  assert.equal(validated.definition.selfContained, true);
  assert.equal(validated.definition.inputs.length, 1);
  assert.equal(validated.definition.resourceRoles.length, 1);
  assert.equal(validated.definition.resourceRoles[0].bindingMode, 'cell-attachment');
  assert.equal(
    validated.definition.defaults.runtimeResourceCells[0].mode,
    'install',
  );
  assert.match(sourceBlob, /=AI\(/);
  assert.match(sourceBlob, /=LISTAI\(/);
  assert.match(sourceBlob, /=PDF\(/);
  assert.match(sourceBlob, /=IMAGE\(/);
  assert.match(sourceBlob, /=VIDEO\(/);
  assert.match(sourceBlob, /=WEBSITE\(/);
  assert.match(sourceBlob, /=NEWFORMULA\(/);
  assert.match(sourceBlob, /__ATTACHMENT__:/);
  assert.ok(sourceBlob.includes('@@F2'), 'file input must be referenced');
  assert.ok(sourceBlob.includes('@@A2'), 'text input must be referenced');
});

test('reference runtime formula package runs through the durable runtime graph contract', async () => {
  const pkg = await readJson(FIXTURE_PATH);
  const nodes = pkg.definition.executionGraph.nodes;
  const nodeIds = nodes.map((node) => node.id);

  assert.deepEqual(nodeIds, [
    'capture-inputs',
    'eval-output-source',
    'await-external',
    'materialize-output',
    'finalize',
  ]);
  assert.equal(nodes[1].kind, 'eval-cell');
  assert.equal(nodes[1].config.sheetId, 'sheet-1');
  assert.equal(nodes[1].config.cellId, 'H2');
  assert.equal(nodes[2].kind, 'await-external');
  assert.equal(nodes[3].config.outputKind, 'cell');
});

test('runtime formula run endpoint is registered as an authenticated API route', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');

  assert.match(
    serverSource,
    /app\.post\('\/api\/runtime-formulas\/run', requireAppAuth,/,
  );
  assert.match(serverSource, /buildRuntimeFormulaEndpointRunResult/);
  assert.match(serverSource, /virtualFormulas\.createRun/);
  assert.match(serverSource, /virtualFormulas\.startRun/);
});
