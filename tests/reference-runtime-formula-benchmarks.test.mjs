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
  const buildFunctionMatch = /async function buildRuntimeFormulaEndpointRunResult\([\s\S]*?\n}\n\n\/\/ --- RPC endpoint ---/.exec(
    serverSource,
  );
  assert.ok(buildFunctionMatch, 'expected buildRuntimeFormulaEndpointRunResult source block');
  const source = buildFunctionMatch[0];

  assert.match(
    serverSource,
    /app\.post\('\/api\/runtime-formulas\/run', requireAppAuth,/,
  );
  assert.match(serverSource, /buildRuntimeFormulaEndpointRunResult/);
  assert.match(source, /virtualFormulas\.createRun/);
  assert.match(source, /virtualFormulas\.startRun/);
  assert.match(source, /mobileDefinitionHasPortableWorkbookSnapshot/);
  assert.match(source, /runtime-formula-portable-snapshot-required/);
  assert.match(source, /seedInvocationResourceBindings\(\s*''/);
  assert.match(source, /sheetDocumentId: ''/);
  assert.doesNotMatch(source, /createMobileInvocationHost/);
  assert.match(serverSource, /import \{ listOperationTimeline \}/);
  assert.match(serverSource, /async function loadMobileRunOperationTimeline/);
  assert.match(serverSource, /async function projectMobileRunTerminalStatusFromSteps/);
  assert.match(serverSource, /ownerType: 'mobile-run'/);
  assert.match(serverSource, /operationTimeline/);
  const statusFunctionMatch = /async function buildMobileRunStatusResult\(runId, rpcContext = SYSTEM_METHOD_CONTEXT\) \{[\s\S]*?\n}\n\nfunction getMobileRunStatusCacheKey/.exec(
    serverSource,
  );
  assert.ok(statusFunctionMatch, 'expected buildMobileRunStatusResult source block');
  assert.match(statusFunctionMatch[0], /projectMobileRunTerminalStatusFromSteps/);
  assert.doesNotMatch(statusFunctionMatch[0], /repairTerminalRunState/);
  assert.doesNotMatch(statusFunctionMatch[0], /reconcileRun|startRunExecution|startRun/);
  assert.doesNotMatch(statusFunctionMatch[0], /VirtualFormulaRuns\.updateAsync/);
  assert.doesNotMatch(statusFunctionMatch[0], /cleanupMobileRunSheetById/);
  assert.doesNotMatch(statusFunctionMatch[0], /Sheets\.removeAsync/);
});

test('mobile virtual formula runs require portable snapshots without creating invocation sheets', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');
  const runFunctionMatch = /async function runVirtualFormulaForMobile\([\s\S]*?\n}\n\nasync function buildMobileRunStatusResult/.exec(
    serverSource,
  );
  assert.ok(runFunctionMatch, 'expected runVirtualFormulaForMobile source block');

  assert.match(runFunctionMatch[0], /mobileDefinitionHasPortableWorkbookSnapshot/);
  assert.match(runFunctionMatch[0], /Mobile virtual formula run is missing an invocation host/);
  assert.doesNotMatch(runFunctionMatch[0], /createMobileInvocationSheet\(/);
  assert.doesNotMatch(serverSource, /async function createMobileInvocationHost/);
  assert.doesNotMatch(serverSource, /async function createMobileInvocationSheet/);
  assert.doesNotMatch(serverSource, /getMobileInvocationHostSheetDocumentId/);
});

test('marketplace mobile runs do not allocate invocation hosts', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');
  const buildFunctionMatch = /async function buildMobileAutomationResult\([\s\S]*?\n}\n\nasync function buildInstalledAutomationRunResult/.exec(
    serverSource,
  );
  assert.ok(buildFunctionMatch, 'expected buildMobileAutomationResult source block');

  const source = buildFunctionMatch[0];
  assert.match(source, /mobileDefinitionHasPortableWorkbookSnapshot/);
  assert.match(source, /invocationSheetDocumentId: ''/);
  assert.doesNotMatch(source, /ensureInvocationHost/);
  assert.doesNotMatch(source, /createMobileInvocationHost/);
});

test('installed mobile automation runs do not allocate invocation hosts', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');
  const buildFunctionMatch = /async function buildInstalledAutomationRunResult\([\s\S]*?\n}\n\nasync function resolveRuntimeFormulaRunDefinition/.exec(
    serverSource,
  );
  assert.ok(buildFunctionMatch, 'expected buildInstalledAutomationRunResult source block');

  const source = buildFunctionMatch[0];
  assert.match(source, /seedInvocationResourceBindings\(\s*''/);
  assert.match(source, /mobileDefinitionHasPortableWorkbookSnapshot/);
  assert.match(source, /invocationSheetDocumentId: ''/);
  assert.match(source, /runPortableExecutionForMobile/);
  assert.doesNotMatch(source, /ensureInvocationHost/);
  assert.doesNotMatch(source, /createMobileInvocationHost/);
});

test('mobile resource bindings are carried into durable run snapshots', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');
  const virtualFormulaSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/virtual-formulas/index.js'),
    'utf8',
  );

  assert.match(serverSource, /snapshotResources\.push\(\{/);
  assert.match(serverSource, /resources: Array\.isArray\(bindingContext\.snapshotResources\)/);
  assert.match(serverSource, /virtual-formula-run:\$\{normalizeMobileText\(run && run\._id\)\}/);
  assert.match(serverSource, /type: \{ \$in: \['ai\.generate_image', 'ai\.request_chat'\] \}/);
  assert.match(virtualFormulaSource, /function normalizeRunSnapshotResource/);
  assert.match(virtualFormulaSource, /function buildRunSnapshotResourceLookup/);
  assert.match(virtualFormulaSource, /const runScopedWorkbookId = latestRun\._id/);
  assert.match(virtualFormulaSource, /workbookId !== runScopedWorkbookId/);
  assert.match(virtualFormulaSource, /const producerWorkbookId =/);
  assert.match(virtualFormulaSource, /normalizeProducerJobResultContent/);
  assert.match(virtualFormulaSource, /sourceKind = bundled[\s\S]*\? 'snapshot'/);
  assert.match(
    virtualFormulaSource,
    /resolveResourceEntries\(definitionRecord, installationRecord, step, run\)/,
  );
});

test('portable workbook eval-cell runs can execute without invocation sheets', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');
  const sheetsSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/sheets/index.js'),
    'utf8',
  );
  const virtualFormulaSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/virtual-formulas/index.js'),
    'utf8',
  );

  assert.match(serverSource, /const usesPortableWorkbookSnapshot = mobileDefinitionHasPortableWorkbookSnapshot/);
  assert.match(serverSource, /if \(!sheetDocumentId && !usesPortableWorkbookSnapshot\)/);
  assert.match(sheetsSource, /if \(!sheetDocumentId && !usesPortableWorkbookSnapshot\) return null/);
  assert.match(sheetsSource, /sheetDocumentId \|\| `virtual-formula-run:\$\{String\(source\.runId/);
  assert.match(sheetsSource, /function asPlainObject\(value\)/);
  assert.match(sheetsSource, /snapshotResources: asPlainObject\(source\.snapshot\)\.resources/);
  assert.match(sheetsSource, /runtime-file-binding-snapshot/);
  assert.match(sheetsSource, /const preparedPrompt = formulaEngine\.prepareAIPrompt\(/);
  assert.match(sheetsSource, /startsWith\('virtual-formula-run:'\)/);
  assert.match(sheetsSource, /ASYNC_CONTINUATION_KIND\.VIRTUAL_FORMULA_EXTERNAL/);
  assert.doesNotMatch(
    sheetsSource,
    /enqueueAIChatRequestAccepted\(\s*\[\{ role: 'user', content: dependencySource \}\]/,
  );
  assert.match(virtualFormulaSource, /snapshot: asPlainObject\(run\.snapshot\)/);
});

test('virtual formula outputs are projected outside resultPatch', async () => {
  const serverSource = await fs.readFile(SERVER_PATH, 'utf8');
  const virtualFormulaSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/virtual-formulas/index.js'),
    'utf8',
  );
  const computeSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/sheets/server/compute.js'),
    'utf8',
  );
  const schedulesSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/schedules/index.js'),
    'utf8',
  );
  const compactDbHistorySource = await fs.readFile(
    path.resolve(__dirname, '../scripts/compact-db-history.mjs'),
    'utf8',
  );

  assert.match(virtualFormulaSource, /VirtualFormulaRunOutputProjections/);
  assert.match(virtualFormulaSource, /function normalizeRunOutputProjectionPayload/);
  assert.match(virtualFormulaSource, /export async function upsertVirtualFormulaRunOutputProjection/);
  assert.match(virtualFormulaSource, /export async function getVirtualFormulaRunOutputProjection/);
  assert.match(virtualFormulaSource, /export async function getVirtualFormulaRunProjectedResultPatch/);
  assert.match(virtualFormulaSource, /hydrateVirtualFormulaRunOutputProjectionRecord/);
  assert.match(virtualFormulaSource, /ownerType: 'virtual-formula-run-output-projection'/);
  assert.match(
    virtualFormulaSource,
    /await hydrateVirtualFormulaPayloadRefsDeep\(source\.resultPatch\)/,
  );
  assert.match(
    virtualFormulaSource,
    /!Object\.keys\(asPlainObject\(next\.resultPatch\)\)\.length/,
  );
  assert.match(virtualFormulaSource, /await upsertVirtualFormulaRunOutputProjection/);
  assert.match(virtualFormulaSource, /await getVirtualFormulaRunProjectedResultPatch\(latestRun\)/);
  assert.match(virtualFormulaSource, /await getVirtualFormulaRunProjectedResultPatch\(run\)/);
  assert.match(serverSource, /getVirtualFormulaRunProjectedResultPatch/);
  assert.match(serverSource, /summarizeResultPatch\(\s*projectedResultPatch,/);
  assert.match(computeSource, /getVirtualFormulaRunProjectedResultPatch/);
  assert.match(
    computeSource,
    /await getVirtualFormulaRunProjectedResultPatch\(run\)/,
  );
  assert.doesNotMatch(computeSource, /extractVirtualFormulaPatchedCellValue\(\s*run\.resultPatch,/);
  assert.match(schedulesSource, /getVirtualFormulaRunProjectedResultPatch/);
  assert.match(
    schedulesSource,
    /await getVirtualFormulaRunProjectedResultPatch\(run\)/,
  );
  assert.doesNotMatch(schedulesSource, /extractVirtualFormulaPatchedCellValue\(\s*run && run\.resultPatch,/);
  assert.match(compactDbHistorySource, /upsertVirtualFormulaRunOutputProjection/);
  assert.match(
    compactDbHistorySource,
    /await getVirtualFormulaRunProjectedResultPatch\(hydratedRun\)/,
  );
  assert.doesNotMatch(compactDbHistorySource, /fieldKey: 'resultPatch'/);
});

test('workbook runtime patches include implicit computed outputs', async () => {
  const sheetsSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/sheets/index.js'),
    'utf8',
  );

  assert.match(sheetsSource, /function collectComputedRuntimePatchCellIdsForSheet/);
  assert.match(sheetsSource, /source\.values/);
  assert.match(sheetsSource, /source\.valuesBySheet/);
  assert.match(
    sheetsSource,
    /const runtimePatchCellIds = mergeCellIdLists\(\s*changedCellIds,\s*computedRuntimePatchCellIds,\s*bulkTargetCellIds,/,
  );
  assert.match(sheetsSource, /computedRuntimePatchCellCount/);
});

test('virtual formula repair only advances safe graph steps', async () => {
  const virtualFormulaSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/virtual-formulas/index.js'),
    'utf8',
  );

  assert.match(virtualFormulaSource, /const SAFE_REPAIR_STEP_KINDS = new Set/);
  assert.match(virtualFormulaSource, /VIRTUAL_FORMULA_STEP_KINDS\.CAPTURE_INPUTS/);
  assert.match(virtualFormulaSource, /VIRTUAL_FORMULA_STEP_KINDS\.AWAIT_EXTERNAL/);
  assert.match(virtualFormulaSource, /VIRTUAL_FORMULA_STEP_KINDS\.MATERIALIZE_OUTPUT/);
  assert.match(virtualFormulaSource, /VIRTUAL_FORMULA_STEP_KINDS\.FINALIZE/);
  assert.match(virtualFormulaSource, /async function repairRunGraphWithSafeActions/);
  assert.match(virtualFormulaSource, /if \(!isSafeRepairStep\(nextStep\)\) \{/);
  assert.doesNotMatch(
    virtualFormulaSource,
    /const SAFE_REPAIR_STEP_KINDS = new Set\(\[[\s\S]*?VIRTUAL_FORMULA_STEP_KINDS\.EVAL_CELL[\s\S]*?\]\);/,
  );
  assert.match(virtualFormulaSource, /allowSafeGraphRepair !== false/);
});

test('virtual formula steps project durable operation rows', async () => {
  const virtualFormulaSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/virtual-formulas/index.js'),
    'utf8',
  );
  const operationRuntimeSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/operation-runtime/index.js'),
    'utf8',
  );
  const accountDeletionSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/auth/account-deletion.js'),
    'utf8',
  );

  assert.match(virtualFormulaSource, /VirtualFormulaRunOperations/);
  assert.match(virtualFormulaSource, /function buildVirtualFormulaStepOperationId/);
  assert.match(virtualFormulaSource, /function buildVirtualFormulaStepOperationPayload/);
  assert.match(virtualFormulaSource, /async function upsertVirtualFormulaRunOperation/);
  assert.match(virtualFormulaSource, /async function syncVirtualFormulaRunOperationFromStep/);
  assert.match(virtualFormulaSource, /async function loadRunOperationTimeline/);
  const listRecentRunsMatch = /async 'virtualFormulas\.listRecentRuns'\(limitInput\) \{[\s\S]*?\n  \},\n\n  async 'virtualFormulas\.getRunStatus'/.exec(
    virtualFormulaSource,
  );
  assert.ok(listRecentRunsMatch, 'expected virtualFormulas.listRecentRuns source block');
  assert.doesNotMatch(listRecentRunsMatch[0], /reconcileVirtualFormulaRunState/);
  assert.doesNotMatch(listRecentRunsMatch[0], /startRunExecution|startRun/);
  const getRunStatusMatch = /async 'virtualFormulas\.getRunStatus'\(runId\) \{[\s\S]*?\n  \},\n\n  async 'virtualFormulas\.reconcileRun'/.exec(
    virtualFormulaSource,
  );
  assert.ok(getRunStatusMatch, 'expected virtualFormulas.getRunStatus source block');
  assert.doesNotMatch(getRunStatusMatch[0], /reconcileVirtualFormulaRunState/);
  assert.doesNotMatch(getRunStatusMatch[0], /startRunExecution|startRun/);
  assert.match(virtualFormulaSource, /await upsertVirtualFormulaRunOperation\(run, stepRecord\)/);
  assert.match(virtualFormulaSource, /await syncVirtualFormulaRunOperationFromStep\(nextRun \|\| run, nextStep \|\| step/);
  assert.match(virtualFormulaSource, /virtualFormulas\.listRunOperations/);
  assert.match(virtualFormulaSource, /listOperationTimeline/);
  assert.match(virtualFormulaSource, /ownerType: 'virtual-formula-run'/);
  assert.match(virtualFormulaSource, /operationTimeline/);
  assert.match(virtualFormulaSource, /virtualFormulas\.getRunStatus:\$\{cacheUserId\}:\$\{normalizedRunId\}/);
  assert.match(virtualFormulaSource, /idempotencyStrategy: 'run-step-config'/);
  assert.match(accountDeletionSource, /VirtualFormulaRunOperations/);
  assert.match(accountDeletionSource, /VirtualFormulaRunOutputProjections/);
  assert.match(accountDeletionSource, /virtualFormulaRunOperations/);
  assert.match(accountDeletionSource, /virtualFormulaRunOutputProjections/);
  assert.match(operationRuntimeSource, /VirtualFormulaRunOperations/);
  assert.match(operationRuntimeSource, /WorkbookCellOperationProjections/);
  assert.match(operationRuntimeSource, /operationRuntime\.listTimeline/);
  assert.match(operationRuntimeSource, /assertWorkbookCellTimelineAccess/);
  assert.match(operationRuntimeSource, /assertVirtualFormulaTimelineAccess/);
  assert.match(operationRuntimeSource, /isAppAuthEnabled/);
  assert.match(operationRuntimeSource, /resolveOperationTimelineOwnerType/);
  assert.match(operationRuntimeSource, /export const __testing/);
  assert.match(operationRuntimeSource, /ownerType === 'virtual-formula-run'/);
  assert.match(operationRuntimeSource, /ownerType === 'workbook-cell'/);
  assert.doesNotMatch(operationRuntimeSource, /reconcileRun|startRunExecution|startRun/);
});

test('effectful workbook formulas expose deterministic operation descriptors', async () => {
  const recalcSource = await fs.readFile(
    path.resolve(__dirname, '../imports/engine/formula-engine/recalc-methods.js'),
    'utf8',
  );
  const formulasSource = await fs.readFile(
    path.resolve(__dirname, '../imports/engine/formulas/index.js'),
    'utf8',
  );
  const computeSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/sheets/server/compute.js'),
    'utf8',
  );
  const workbookOperationSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/sheets/workbook-cell-operations.js'),
    'utf8',
  );
  const accountDeletionSource = await fs.readFile(
    path.resolve(__dirname, '../imports/api/auth/account-deletion.js'),
    'utf8',
  );

  assert.match(recalcSource, /function buildEffectfulFormulaOperationDescriptor/);
  assert.match(recalcSource, /recordEffectfulFormulaOperation\(operation\)/);
  assert.match(recalcSource, /consumeEffectfulFormulaOperations\(\)/);
  assert.match(recalcSource, /operationId: 'cellop:' \+ hashFormulaEffectKey/);
  assert.match(recalcSource, /idempotencyStrategy: 'source-version-payload'/);
  assert.match(recalcSource, /lastEffectfulFormulaOperation: operationDescriptor/);
  assert.match(recalcSource, /this\.effectfulFormulaOperations\.push\(descriptor\)/);
  assert.match(recalcSource, /operationId: operationDescriptor\.operationId/);
  assert.match(recalcSource, /status: 'cached'/);
  assert.match(recalcSource, /status: 'released'/);
  assert.match(formulasSource, /effectPolicy\.operation/);
  assert.match(formulasSource, /claimEffectfulFormulaOperation/);
  assert.match(computeSource, /function consumeEffectfulFormulaOperationsIntoRuntimeMeta/);
  assert.match(computeSource, /consumeEffectfulFormulaOperationsIntoRuntimeMeta\(\s*formulaEngine,\s*options && options\.runtimeMeta/);
  assert.match(computeSource, /details\.effectfulFormulaOperations = meta\.effectfulFormulaOperations/);
  assert.match(computeSource, /projectWorkbookCellEffectfulOperations/);
  assert.match(workbookOperationSource, /WorkbookCellOperationProjections/);
  assert.match(workbookOperationSource, /workbook_cell_operation_projections/);
  assert.match(workbookOperationSource, /ownerType: 'workbook-cell'/);
  assert.match(workbookOperationSource, /operationKind: 'workbook-formula-effect'/);
  assert.match(workbookOperationSource, /sourceOperationId/);
  assert.match(workbookOperationSource, /debugLog\(/);
  assert.match(accountDeletionSource, /WorkbookCellOperationProjections/);
  assert.match(accountDeletionSource, /workbookCellOperationProjections/);
});
