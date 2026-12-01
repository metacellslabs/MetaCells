import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets, applyRuntimeWorkbookMutation } from '../imports/api/sheets/index.js';
import { Jobs, JOB_STATUS } from '../imports/api/jobs/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import {
  hasUncomputedCells,
  isComputeConflictRpcError,
  mergeComputeResultRenderCellIds,
  startUncomputedMonitor,
} from '../imports/ui/metacell/runtime/compute-runtime.js';
import {
  buildRenderSignature,
  repairSkippedEditingProgressInput,
} from '../imports/ui/metacell/runtime/compute-render-runtime.js';
import {
  buildCellRenderModel,
  getVisibleAIFormulaPrompt,
} from '../imports/ui/metacell/runtime/cell-render-model.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import { installLocalComputeMethods } from '../imports/ui/metacell/runtime/app-methods-local-compute.js';
import {
  GridManager,
  shouldReplaceEditingProgressInput,
} from '../imports/ui/metacell/runtime/grid-manager.js';
import {
  applyAcceptedAIQueueRunToken,
  computeSheetSnapshot,
} from '../imports/api/sheets/server/compute.js';
import {
  attachCalcGraphRuntimeSnapshot,
  buildCalcGraphRuntimeSnapshot,
  readCalcGraphRuntimeSnapshot,
} from '../imports/api/sheets/calc-graph/in-memory-calc-graph.js';
import { AIService } from '../imports/ui/metacell/runtime/ai-service.js';
import {
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../imports/lib/cell-state.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

test('accepted AI queue token is persisted before a durable result can apply', () => {
  const writes = [];
  const storageService = {
    getCellVersionInfo(sheetId, cellId) {
      assert.equal(sheetId, 'sheet-1');
      assert.equal(cellId, 'D7');
      return {
        sourceVersion: 1,
        dependencyVersion: 3,
        dependencySignature: 'dependency-v3',
      };
    },
    setCellRuntimeState(sheetId, cellId, patch) {
      writes.push({ sheetId, cellId, patch });
    },
  };

  assert.equal(
    applyAcceptedAIQueueRunToken(storageService, {
      activeSheetId: 'sheet-1',
      sourceCellId: 'D7',
      sourceVersion: 1,
      dependencyVersion: 4,
      dependencySignature: 'dependency-v4',
    }),
    true,
  );
  assert.deepEqual(writes, [
    {
      sheetId: 'sheet-1',
      cellId: 'D7',
      patch: {
        dependencyVersion: 4,
        dependencySignature: 'dependency-v4',
      },
    },
  ]);
});

test('accepted AI queue token cannot overwrite a newer or different source run', () => {
  const storageService = {
    getCellVersionInfo() {
      return {
        sourceVersion: 2,
        dependencyVersion: 5,
        dependencySignature: 'dependency-v5',
      };
    },
    setCellRuntimeState() {
      throw new Error('stale accepted token must not be written');
    },
  };

  assert.equal(
    applyAcceptedAIQueueRunToken(storageService, {
      activeSheetId: 'sheet-1',
      sourceCellId: 'D7',
      sourceVersion: 1,
      dependencyVersion: 4,
      dependencySignature: 'dependency-v4',
    }),
    false,
  );
});

function createClassList(initialNames = []) {
  const set = new Set(initialNames);
  return {
    add(name) {
      set.add(String(name || ''));
    },
    remove(name) {
      set.delete(String(name || ''));
    },
    contains(name) {
      return set.has(String(name || ''));
    },
    toggle(name, force) {
      const normalized = String(name || '');
      if (!normalized) return false;
      const nextValue =
        typeof force === 'boolean' ? force : !set.has(normalized);
      if (nextValue) set.add(normalized);
      else set.delete(normalized);
      return nextValue;
    },
  };
}

function createStyle() {
  return {
    setProperty(name, value) {
      this[name] = value;
    },
  };
}

function createMockNode(className) {
  const attributes = {};
  return {
    className,
    classList: createClassList(String(className || '').split(/\s+/).filter(Boolean)),
    style: createStyle(),
    innerHTML: '',
    attributes,
    setAttribute(name, value) {
      attributes[String(name || '')] = String(value || '');
    },
    removeAttribute(name) {
      delete attributes[String(name || '')];
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null;
    },
  };
}

test('computeGrid returns runtime patch for explicit target cells even when unchanged', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch computeGrid',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: 'hello',
          sourceType: 'raw',
          value: 'hello',
          displayValue: 'hello',
          displayShort: 'hello',
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'] },
    );

    assert.deepStrictEqual(result.changedCellIds, []);
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.displayValue, 'hello');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.state, 'resolved');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.sourceVersion, 1);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('compute conflict RPC errors are classified as recoverable refresh races', () => {
  assert.equal(
    isComputeConflictRpcError({
      error: 'conflict',
      statusCode: 400,
      reason: 'Workbook changed on the server',
    }),
    true,
  );
  assert.equal(
    isComputeConflictRpcError({
      statusCode: 400,
      message:
        'RPC sheets.computeGrid failed [400] conflict: Workbook changed on the server',
    }),
    true,
  );
  assert.equal(
    isComputeConflictRpcError({
      statusCode: 500,
      error: 'server-error',
      reason: 'Something else failed',
    }),
    false,
  );
});

test('sheets.repairStuckCells marks non-final AI cells stale and cancels active jobs', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Repair stuck cells workbook',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '@@ say hello',
          value: '',
          displayValue: '',
          state: 'stale',
          sourceVersion: 1,
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const runtimeWorkbook = createEmptyWorkbook();
    runtimeWorkbook.tabs = workbook.tabs;
    runtimeWorkbook.activeTabId = workbook.activeTabId;
    runtimeWorkbook.sheets = {
      'sheet-1': {
        name: 'Sheet 1',
        cells: {
          A1: {
            source: '@@ say hello',
            value: '#AI_ERROR: Superseded by newer AI job for the same source cell',
            displayValue: '#AI_ERROR: Superseded by newer AI job for the same source cell',
            state: 'error',
            sourceVersion: 1,
            computedVersion: 1,
            dependencyVersion: 1,
          },
        },
      },
    };
    await applyRuntimeWorkbookMutation({
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      nextWorkbook: runtimeWorkbook,
      suppressEvents: true,
    });
    const jobId = await Jobs.insertAsync({
      type: 'ai.request_chat',
      status: JOB_STATUS.RUNNING,
      payload: {
        queueMeta: {
          sheetDocumentId,
          activeSheetId: 'sheet-1',
          sourceCellId: 'A1',
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const videoJobId = await Jobs.insertAsync({
      type: 'ai.generate_video',
      status: JOB_STATUS.RUNNING,
      payload: {
        queueMeta: {
          sheetDocumentId,
          activeSheetId: 'sheet-1',
          sourceCellId: 'A1',
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await invokeMethod(
      'sheets.repairStuckCells',
      sheetDocumentId,
      'sheet-1',
      {
        targetCellIds: ['A1'],
        cancelActiveJobs: true,
      },
    );

    assert.deepStrictEqual(result.targetCellIds, ['A1']);
    assert.deepStrictEqual(result.markedStaleCellIds, ['A1']);
    assert.equal(result.cancelledJobCount, 2);
    const repaired = await invokeMethod('sheets.one', sheetDocumentId);
    assert.equal(repaired.workbook.sheets['sheet-1'].cells.A1.state, 'stale');
    assert.equal(repaired.workbook.sheets['sheet-1'].cells.A1.displayValue, '');
    const job = await Jobs.findOneAsync(jobId);
    assert.equal(job.status, JOB_STATUS.CANCELLED);
    const videoJob = await Jobs.findOneAsync(videoJobId);
    assert.equal(videoJob.status, JOB_STATUS.CANCELLED);
  } finally {
    await Jobs.removeAsync({
      'payload.queueMeta.sheetDocumentId': sheetDocumentId,
    });
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('sheets.one recovers timed-out media attachment from final failed job error', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Recover timed out media attachment error',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        C4: {
          source: '=VIDEO("animate image",@B4)',
          value: '',
          displayValue: '',
          state: 'stale',
          sourceVersion: 1,
        },
      },
    },
  };
  const timeoutAttachment =
    '__ATTACHMENT__:{"name":"animate-image.mp4","type":"video/mp4","content":"","generated":true,"pending":false,"error":"Timed out waiting for job job-video-1","contentArtifactId":""}';
  const providerError =
    'Video provider returned no downloadable video URI (raiMediaFilteredReasons=["Reference image blocked"])';

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const runtimeWorkbook = createEmptyWorkbook();
    runtimeWorkbook.tabs = workbook.tabs;
    runtimeWorkbook.activeTabId = workbook.activeTabId;
    runtimeWorkbook.sheets = {
      'sheet-1': {
        name: 'Sheet 1',
        cells: {
          C4: {
            source: '=VIDEO("animate image",@B4)',
            value: timeoutAttachment,
            displayValue: 'animate-image.mp4',
            state: 'error',
            sourceVersion: 1,
            computedVersion: 1,
            dependencyVersion: 1,
          },
        },
      },
    };
    await applyRuntimeWorkbookMutation({
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      nextWorkbook: runtimeWorkbook,
      suppressEvents: true,
    });
    await Jobs.insertAsync({
      _id: 'job-video-1',
      type: 'ai.generate_video',
      status: JOB_STATUS.FAILED,
      lastError: providerError,
      payload: {
        queueMeta: {
          sheetDocumentId,
          activeSheetId: 'sheet-1',
          sourceCellId: 'C4',
          formulaKind: 'video',
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      completedAt: new Date(),
    });

    const sheet = await invokeMethod('sheets.one', sheetDocumentId);
    const cell = sheet.workbook.sheets['sheet-1'].cells.C4;
    const attachment = parseAttachmentSourceValue(cell.value || cell.source || '');
    assert.ok(attachment);
    assert.equal(attachment.error, providerError);
    assert.equal(cell.state, 'error');
  } finally {
    await Jobs.removeAsync({
      'payload.queueMeta.sheetDocumentId': sheetDocumentId,
    });
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('computeGrid runtime patch externalizes long text payloads for explicit target cells', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch payload refs',
  );
  const longDisplay = 'Large file content '.repeat(24);
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: longDisplay,
          sourceType: 'raw',
          value: longDisplay,
          displayValue: longDisplay,
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'] },
    );

    const patch = result.runtimePatchBySheet?.['sheet-1']?.B2;
    assert.ok(patch);
    assert.equal(patch.displayTruncated, true);
    assert.ok(patch.valuePayloadRef);
    assert.ok(patch.displayValuePayloadRef);
    assert.equal(patch.displayValue, patch.displayShort);
    assert.notEqual(patch.value, longDisplay);
    assert.notEqual(patch.displayValue, longDisplay);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('computeGrid can omit values while keeping runtime patch response hints', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch compact response',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: 'hello',
          sourceType: 'raw',
          value: 'hello',
          displayValue: 'hello',
          displayShort: 'hello',
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'], includeValues: false },
    );

    assert.equal(Object.prototype.hasOwnProperty.call(result, 'values'), false);
    assert.deepStrictEqual(result.changedCellIds, []);
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.displayValue, 'hello');
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('computeGrid raw edit uses server downstream closure instead of narrow client targets', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Server closure raw edit computeGrid',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '1',
          sourceType: 'raw',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
        B1: {
          source: '=A1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature:
            '{"cells":[{"sheetId":"sheet-1","cellId":"A1","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
        },
        C1: {
          source: '=B1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature:
            '{"cells":[{"sheetId":"sheet-1","cellId":"B1","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
        },
      },
    },
  };
  workbook.dependencyGraph = {
    byCell: {
      'sheet-1:B1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
      'sheet-1:C1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
    },
    dependentsByCell: {
      'sheet-1:A1': ['sheet-1:B1'],
      'sheet-1:B1': ['sheet-1:C1'],
    },
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: {
      authoritative: true,
      version: 1,
      reason: 'test',
    },
  };
  const clientWorkbook = structuredClone(workbook);
  clientWorkbook.sheets['sheet-1'].cells.A1.source = '2';
  clientWorkbook.sheets['sheet-1'].cells.A1.value = '2';
  clientWorkbook.sheets['sheet-1'].cells.A1.displayValue = '2';

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      {
        includeValues: false,
        computeReason: 'raw-edit',
        computeLocalMutation: true,
        targetCellIds: ['A1'],
        workbookSnapshot: clientWorkbook,
      },
    );

    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B1?.value, '2');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.C1?.value, '2');
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('computeGrid forwards calcGraphAuthoritative mode to server compute', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'CalcGraph authoritative computeGrid',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '1',
          sourceType: 'raw',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
        B1: {
          source: '=A1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature:
            '{"cells":[{"sheetId":"sheet-1","cellId":"A1","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
        },
        C1: {
          source: '=B1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature:
            '{"cells":[{"sheetId":"sheet-1","cellId":"B1","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
        },
      },
    },
  };
  workbook.dependencyGraph = {
    byCell: {
      'sheet-1:B1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
      'sheet-1:C1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
    },
    dependentsByCell: {
      'sheet-1:A1': ['sheet-1:B1'],
      'sheet-1:B1': ['sheet-1:C1'],
    },
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: {
      authoritative: true,
      version: 1,
      reason: 'test',
    },
  };
  const clientWorkbook = structuredClone(workbook);
  clientWorkbook.sheets['sheet-1'].cells.A1.source = '3';
  clientWorkbook.sheets['sheet-1'].cells.A1.value = '3';
  clientWorkbook.sheets['sheet-1'].cells.A1.displayValue = '3';

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      {
        includeValues: false,
        computeReason: 'manual-update',
        computePolicy: {
          reason: 'manual-update',
          authorityMode: 'calcGraphAuthoritative',
          targetPolicy: 'changed-closure',
        },
        targetCellIds: ['A1'],
        workbookSnapshot: clientWorkbook,
      },
    );

    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B1?.value, '3');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.C1?.value, '3');
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('computeGrid calcGraphAuthoritative reuses persisted runtime CalcGraph snapshot', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'CalcGraph persisted runtime snapshot reuse',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '1',
          sourceType: 'raw',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
        B1: {
          source: '=A1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature:
            '{"cells":[{"sheetId":"sheet-1","cellId":"A1","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
        },
        C1: {
          source: '=B1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature:
            '{"cells":[{"sheetId":"sheet-1","cellId":"B1","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
        },
      },
    },
  };
  workbook.dependencyGraph = {
    byCell: {
      'sheet-1:B1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
      'sheet-1:C1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
    },
    dependentsByCell: {
      'sheet-1:A1': ['sheet-1:B1'],
      'sheet-1:B1': ['sheet-1:C1'],
    },
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: {
      authoritative: true,
      version: 1,
      reason: 'test',
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const firstClientWorkbook = structuredClone(workbook);
    firstClientWorkbook.sheets['sheet-1'].cells.A1.source = '2';
    firstClientWorkbook.sheets['sheet-1'].cells.A1.value = '2';
    firstClientWorkbook.sheets['sheet-1'].cells.A1.displayValue = '2';

    await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      {
        includeValues: false,
        computeReason: 'manual-update',
        computePolicy: {
          reason: 'manual-update',
          authorityMode: 'calcGraphAuthoritative',
          targetPolicy: 'changed-closure',
        },
        targetCellIds: ['A1'],
        workbookSnapshot: firstClientWorkbook,
      },
    );
    const secondClientWorkbook = structuredClone(firstClientWorkbook);
    secondClientWorkbook.sheets['sheet-1'].cells.A1.source = '3';
    secondClientWorkbook.sheets['sheet-1'].cells.A1.value = '3';
    secondClientWorkbook.sheets['sheet-1'].cells.A1.displayValue = '3';

    const secondResult = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      {
        includeValues: false,
        includeComputeMetrics: true,
        computeReason: 'manual-update',
        computePolicy: {
          reason: 'manual-update',
          authorityMode: 'calcGraphAuthoritative',
          targetPolicy: 'changed-closure',
        },
        targetCellIds: ['A1'],
        workbookSnapshot: secondClientWorkbook,
      },
    );

    assert.equal(secondResult.runtimePatchBySheet?.['sheet-1']?.A1?.value, '3');
    assert.equal(
      secondResult.computeMetrics.details.calcGraphIndexResolutions.length,
      2,
    );
    assert.equal(
      secondResult.computeMetrics.details.calcGraphIndexResolutions.some(
        (item) => item.source === 'runtimeSnapshot',
      ),
      true,
    );
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('compute refresh render targets include patch keys and hinted targets', () => {
  assert.deepStrictEqual(
    mergeComputeResultRenderCellIds(['C3'], { F22: { value: '132' } }, ['F22']),
    ['C3', 'F22'],
  );
  assert.deepStrictEqual(
    mergeComputeResultRenderCellIds([], null, ['F22']),
    ['F22'],
  );
});

test('uncomputed monitor reschedules while a local edit is active', () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: true,
    bulkRecomputeActive: false,
    serverPushEventsEnabled: false,
    isReportActive() {
      return false;
    },
    hasActiveEditSession() {
      return true;
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(timers.length, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('uncomputed monitor keeps polling until background compute is enabled', () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: false,
    bulkRecomputeActive: false,
    isReportActive() {
      return false;
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(timers.length, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('uncomputed monitor backs off after unauthorized refresh failures', async () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback, delay) {
      timers.push({
        callback,
        delay: Number(delay) || 0,
      });
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorUnauthorizedBackoffMs: 5000,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: true,
    bulkRecomputeActive: false,
    serverPushEventsEnabled: false,
    activeSheetId: 'sheet-1',
    inputs: [{ id: 'E8' }],
    storage: {
      getCellState() {
        return 'stale';
      },
    },
    aiService: {
      hasInFlightWork() {
        return false;
      },
    },
    isReportActive() {
      return false;
    },
    hasActiveEditSession() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '=IMAGE("poster")';
    },
    getCellMeta() {
      return null;
    },
    isExplicitAsyncFormulaRaw() {
      return true;
    },
    refreshVisibleSheetFromServer() {
      return Promise.reject({
        statusCode: 401,
        error: 'unauthorized',
        message: 'Unauthorized',
      });
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 250);

    timers.shift().callback();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(timers.length, 1);
    assert.ok(timers[0].delay >= 4900 && timers[0].delay <= 5000);
    assert.ok(Number(app.uncomputedMonitorBlockedUntil || 0) > Date.now());
  } finally {
    globalThis.window = previousWindow;
  }
});

test('resolved formulas with empty display are not treated as uncomputed', () => {
  const app = {
    serverPushEventsEnabled: true,
    activeSheetId: 'sheet-1',
    inputs: [{ id: 'E8' }],
    storage: {
      getCellState() {
        return 'resolved';
      },
      getCellDisplayValue() {
        return '';
      },
    },
    isReportActive() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '=INSTAGRAM_POST()';
    },
    getCellMeta() {
      return null;
    },
    isExplicitAsyncFormulaRaw() {
      return true;
    },
  };

  assert.equal(hasUncomputedCells(app), false);
});

test('unmounted stale formulas are still treated as uncomputed', () => {
  const app = {
    serverPushEventsEnabled: false,
    activeSheetId: 'sheet-1',
    inputs: [],
    storage: {
      listAllCellIds() {
        return [{ sheetId: 'sheet-1', cellId: 'Z500' }];
      },
      getCellValue() {
        return '=A1';
      },
      getCellState() {
        return 'stale';
      },
      getCellDisplayValue() {
        return '';
      },
    },
    isReportActive() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    isFormulaLikeRawValue(raw) {
      return String(raw || '').startsWith('=');
    },
    getCellMeta() {
      return null;
    },
    isExplicitAsyncFormulaRaw() {
      return false;
    },
  };

  assert.equal(hasUncomputedCells(app), true);
});

test('websocket-connected AI value cells wait for push instead of monitor recompute', () => {
  const app = {
    serverPushEventsEnabled: true,
    activeSheetId: 'sheet-1',
    inputs: [{ id: 'B5' }],
    storage: {
      getCellState() {
        return 'stale';
      },
      getCellDisplayValue() {
        return '...';
      },
    },
    isReportActive() {
      return false;
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return 'in russian: @F20';
    },
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    isExplicitAsyncFormulaRaw() {
      return false;
    },
  };

  assert.equal(hasUncomputedCells(app), false);
});

test('editing render may replace stale progress placeholder with resolved value', () => {
  assert.equal(shouldReplaceEditingProgressInput('...asking', '782'), true);
  assert.equal(shouldReplaceEditingProgressInput('...asking ai', 'done'), true);
  assert.equal(shouldReplaceEditingProgressInput('user typing', '782'), false);
  assert.equal(shouldReplaceEditingProgressInput('...asking', '...waiting'), false);
});

test('render signature skip still repairs editing progress input', () => {
  const input = { value: '...asking' };
  assert.equal(
    repairSkippedEditingProgressInput(input, {
      isEditing: true,
      displayValue: '782',
    }),
    true,
  );
  assert.equal(input.value, '782');
  assert.equal(
    repairSkippedEditingProgressInput(
      { value: 'user typing' },
      { isEditing: true, displayValue: '782' },
    ),
    false,
  );
});

test('AI render model prefers stored result over stale asking placeholder', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    storage: {
      getCellValue() {
        return '777+5';
      },
      getCellDisplayValue() {
        return '782';
      },
      getCellComputedValue() {
        return '782';
      },
      getCellState() {
        return 'stale';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'C2', {});
  assert.equal(model.displayValue, '782');
  assert.equal(model.showAISkeleton, false);
});

test('AI render model does not show previous result after source edit', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    storage: {
      getCellValue() {
        return '888+5';
      },
      getCellDisplayValue() {
        return '782';
      },
      getCellComputedValue() {
        return '782';
      },
      getCellState() {
        return 'stale';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
      getCellVersionInfo() {
        return {
          sourceVersion: 2,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature: '',
        };
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'D5', {});
  assert.equal(model.displayValue, 'AI running');
  assert.equal(model.runStatus.reason, 'ai_running');
  assert.equal(model.showAISkeleton, false);
});

test('AI render model hides previous call recording while source edit is pending', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return {
        ai: { resultMode: 'value' },
        voice: {
          callRecordingUrl:
            'https://app.metacells.dev/channels/voice/recording/token',
        },
      };
    },
    storage: {
      getCellValue() {
        return '@voice.call /client';
      },
      getCellDisplayValue() {
        return 'Previous transcript';
      },
      getCellComputedValue() {
        return 'Previous transcript';
      },
      getCellState() {
        return 'stale';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
      getCellVersionInfo() {
        return {
          sourceVersion: 2,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature: '',
        };
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'D5', {});
  assert.equal(model.displayValue, 'AI running');
  assert.equal(model.runStatus.reason, 'ai_running');
  assert.equal(model.callRecordingUrl, '');
});

test('AI render signature changes when prompt source changes with same answer', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return { ai: { resultMode: 'list' } };
    },
    storage: {
      getCellValue(_sheetId, cellId) {
        return cellId === 'A8'
          ? '@@A6 shot list for @A5 for further generation with AI'
          : '@@A4 shot list for @A5 for further generation with AI';
      },
      getCellDisplayValue() {
        return 'Dynamic wide shot of dancers';
      },
      getCellComputedValue() {
        return 'Dynamic wide shot of dancers';
      },
      getCellState() {
        return 'resolved';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const oldModel = buildCellRenderModel(app, 'sheet-1', 'B8', {
    raw: '@@A4 shot list for @A5 for further generation with AI',
  });
  const nextModel = buildCellRenderModel(app, 'sheet-1', 'A8', {
    raw: '@@A6 shot list for @A5 for further generation with AI',
  });

  assert.equal(oldModel.displayValue, nextModel.displayValue);
  assert.notEqual(
    buildRenderSignature(app, oldModel),
    buildRenderSignature(app, nextModel),
  );
});

test('render signature tracks attachment lifecycle instead of legacy pending flags', () => {
  const app = { displayMode: 'values' };
  const baseModel = {
    raw: '=VIDEO("clip")',
    displayValue: 'VIDEO',
    attachmentLifecycle: 'intent',
    attachment: {
      name: 'clip.mp4',
      type: 'video/mp4',
      generated: true,
      pending: true,
      artifactStatus: 'manual_wait',
    },
  };
  const nextModel = {
    ...baseModel,
    attachment: {
      ...baseModel.attachment,
      pending: false,
    },
  };

  assert.equal(
    buildRenderSignature(app, baseModel),
    buildRenderSignature(app, nextModel),
  );
});

test('visible AI prompt hides hidden context mentions', () => {
  assert.equal(
    getVisibleAIFormulaPrompt(
      null,
      '@@A6 shot list for @A5 for further generation with AI',
      { ai: { resultMode: 'list' } },
    ),
    'shot list for @A5 for further generation with AI',
  );
});

test('visible AI prompt resolves normal cell mentions from display values', () => {
  const app = {
    activeSheetId: 'sheet-1',
    storage: {
      getCellDisplayValue(sheetId, cellId) {
        if (sheetId === 'sheet-1' && cellId === 'A5') {
          return 'resolved A5 display';
        }
        return '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellValue() {
        return '';
      },
    },
  };

  assert.equal(
    getVisibleAIFormulaPrompt(
      app,
      '@@A6 shot list for @A5 for further generation with AI',
      { ai: { resultMode: 'list' } },
    ),
    'shot list for resolved A5 display for further generation with AI',
  );
});

test('client recompute pending marker uses transient overlay instead of storage mutation', () => {
  function TestApp() {}
  installLocalComputeMethods(TestApp);
  const runtimeWrites = [];
  const app = new TestApp();
  app.activeSheetId = 'sheet-1';
  app.transientComputeOverlayByCell = {};
  app.parseDependencySourceKey = (key) => {
    const parts = String(key || '').split(':');
    return parts.length === 2
      ? { sheetId: parts[0], cellId: parts[1].toUpperCase() }
      : null;
  };
  app.isFormulaLikeRawValue = (raw) => String(raw || '').charAt(0) === '=';
  app.isExplicitAsyncFormulaRaw = () => true;
  app.aiService = {
    getMode() {
      return 'auto';
    },
  };
  app.storage = {
    getCellValue() {
      return '=askAI("x")';
    },
    setCellRuntimeState(sheetId, cellId, patch) {
      runtimeWrites.push({ sheetId, cellId, patch });
    },
  };

  assert.equal(app.markClientRecomputeTargetsPending(['sheet-1:A1']), true);
  assert.equal(runtimeWrites.length, 0);
  assert.equal(
    app.getTransientComputeOverlayForCell('sheet-1', 'A1')?.state,
    'pending',
  );
});

test('local sync recompute waits when dependency state is numeric pending code', () => {
  function TestApp() {}
  installLocalComputeMethods(TestApp);
  const runtimeWrites = [];
  const app = new TestApp();
  app.activeSheetId = 'sheet-1';
  app.parseDependencySourceKey = (key) => {
    const parts = String(key || '').split(':');
    return parts.length === 2
      ? { sheetId: parts[0], cellId: parts[1].toUpperCase() }
      : null;
  };
  app.isFormulaLikeRawValue = (raw) => String(raw || '').charAt(0) === '=';
  app.runWithAISuppressed = () => {
    throw new Error('dependency should block local evaluation');
  };
  app.formulaEngine = {
    evaluateCell() {
      throw new Error('dependency should block local evaluation');
    },
  };
  app.storage = {
    getCellValue(_sheetId, cellId) {
      if (cellId === 'B1') return '=@A1';
      if (cellId === 'A1') return '=ASK("x")';
      return '';
    },
    getCellState(_sheetId, cellId) {
      return cellId === 'A1' ? CELL_STATUSES.PENDING : CELL_STATUSES.EMPTY;
    },
    setCellRuntimeState(sheetId, cellId, patch) {
      runtimeWrites.push({ sheetId, cellId, patch });
    },
  };

  assert.equal(app.recomputeLocalSyncTargets(['sheet-1:B1']), true);
  assert.equal(runtimeWrites.length, 1);
  assert.deepEqual(runtimeWrites[0], {
    sheetId: 'sheet-1',
    cellId: 'B1',
    patch: {
      value: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING),
      displayValue: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING),
      state: 'pending',
      error: '',
    },
  });
});

test('render model prefers transient compute overlay for presentation only', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return null;
    },
    getTransientComputeOverlayForCell() {
      return {
        value: '...',
        displayValue: '...',
        state: 'pending',
        error: '',
      };
    },
    storage: {
      getCellValue() {
        return '=A1';
      },
      getCellDisplayValue() {
        return 'old';
      },
      getCellComputedValue() {
        return 'old';
      },
      getCellState() {
        return 'resolved';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'B1', {});
  assert.equal(model.cellState, 'pending');
  assert.equal(model.displayValue, '...');
});

test('render model shows VIDEO formulas as pending when runtime value is empty', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return null;
    },
    storage: {
      getCellValue() {
        return '=VIDEO("show product launch")';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellState() {
        return 'stale';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
      getCellVersionInfo() {
        return {
          sourceVersion: 1,
          computedVersion: 0,
          dependencyVersion: 0,
          dependencySignature: '',
        };
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };

  const model = buildCellRenderModel(app, 'sheet-1', 'D10', {});
  assert.equal(model.displayValue, 'AI running');
  assert.equal(model.runStatus.reason, 'ai_running');
  assert.equal(model.showAISkeleton, false);
});

test('render model keeps Run visible for manual video waits without treating file as real', () => {
  const pendingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":true,"artifactStatus":"manual_wait"}';
  const app = {
    displayMode: 'values',
    activeSheetId: 'sheet-1',
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    isFormulaLikeRawValue(raw) {
      return String(raw || '').trim().charAt(0) === '=';
    },
    getCellMeta() {
      return null;
    },
    formulaEngine: {
      collectCellDependencies() {
        return [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }];
      },
    },
    storage: {
      getCellValue(_sheetId, cellId) {
        return cellId === 'P5' ? '=VIDEO(@A1)' : 'Prompt';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellComputedValue(_sheetId, cellId) {
        return cellId === 'P5' ? pendingVideo : '';
      },
      getCellState(_sheetId, cellId) {
        return cellId === 'P5' ? 'pending' : 'resolved';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
      getCellMeta() {
        return null;
      },
      getCellVersionInfo() {
        return {
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
          dependencySignature: '',
        };
      },
    },
    aiService: {
      getMode() {
        return 'manual';
      },
    },
  };

  const model = buildCellRenderModel(app, 'sheet-1', 'P5', {});

  assert.equal(model.attachment.name, 'clip.mp4');
  assert.equal(model.attachment.artifactStatus, 'manual_wait');
  assert.equal(model.manualRunControl.visible, true);
  assert.equal(model.manualRunControl.label, 'Run');
});

test('server async settle recomputes downstream closure outside explicit targets', async () => {
  const originalRequestChat = AIService.prototype.requestChat;
  const promptSuffix = String(Date.now());
  AIService.prototype.requestChat = async () => `ai-${promptSuffix}`;
  try {
    const workbook = createEmptyWorkbook();
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    workbook.activeTabId = 'sheet-1';
    workbook.aiMode = 'auto';
    workbook.sheets = {
      'sheet-1': {
        name: 'Sheet 1',
        cells: {
          A1: {
            source: `=askAI("targeted chain ${promptSuffix}")`,
            sourceType: 'formula',
            value: '',
            displayValue: '',
            state: 'stale',
            error: '',
            sourceVersion: 1,
            computedVersion: 0,
            dependencyVersion: 0,
          },
          B1: {
            source: '=A1',
            sourceType: 'formula',
            value: '',
            displayValue: '',
            state: 'stale',
            error: '',
            sourceVersion: 1,
            computedVersion: 0,
            dependencyVersion: 0,
          },
          C1: {
            source: '=B1',
            sourceType: 'formula',
            value: '',
            displayValue: '',
            state: 'stale',
            error: '',
            sourceVersion: 1,
            computedVersion: 0,
            dependencyVersion: 0,
          },
        },
      },
    };
    workbook.dependencyGraph = {
      byCell: {
        'sheet-1:B1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
        'sheet-1:C1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      dependentsByCell: {
        'sheet-1:A1': ['sheet-1:B1'],
        'sheet-1:B1': ['sheet-1:C1'],
      },
      dependentsByNamedRef: {},
      dependentsByChannel: {},
      dependentsByAttachment: {},
      meta: {
        authoritative: true,
        version: 1,
        reason: 'test',
      },
    };

    const result = await computeSheetSnapshot({
      sheetDocumentId: 'sheet-doc-targeted-ai-chain',
      workbookData: workbook,
      activeSheetId: 'sheet-1',
      changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
      explicitTargetCellMap: { 'sheet-1': { A1: true } },
      computeReasonAI: 'edit-commit',
      waitForPendingAI: true,
    });

    const cells = result.workbook.sheets['sheet-1'].cells;
    assert.equal(cells.A1.state, 'resolved');
    assert.equal(cells.B1.state, 'resolved');
    assert.equal(cells.C1.state, 'resolved');
    assert.equal(cells.B1.value, `ai-${promptSuffix}`);
    assert.equal(cells.C1.value, `ai-${promptSuffix}`);
    assert.equal(result.valuesBySheet['sheet-1'].B1, `ai-${promptSuffix}`);
    assert.equal(result.valuesBySheet['sheet-1'].C1, `ai-${promptSuffix}`);
  } finally {
    AIService.prototype.requestChat = originalRequestChat;
  }
});

test('computeSheetSnapshot can use calcGraphAuthoritative closure over explicit targets', async () => {
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '2',
          sourceType: 'raw',
          value: '2',
          displayValue: '2',
          state: 'resolved',
          sourceVersion: 2,
          computedVersion: 2,
          dependencyVersion: 2,
        },
        B1: {
          source: '=A1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'stale',
          sourceVersion: 1,
          computedVersion: 0,
          dependencyVersion: 0,
        },
        C1: {
          source: '=B1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'stale',
          sourceVersion: 1,
          computedVersion: 0,
          dependencyVersion: 0,
        },
      },
    },
  };
  workbook.dependencyGraph = {
    byCell: {
      'sheet-1:B1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
      'sheet-1:C1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
    },
    dependentsByCell: {
      'sheet-1:A1': ['sheet-1:B1'],
      'sheet-1:B1': ['sheet-1:C1'],
    },
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: { authoritative: true, version: 1, reason: 'test' },
  };
  const workbookWithStaleCalcGraph = attachCalcGraphRuntimeSnapshot(
    workbook,
    buildCalcGraphRuntimeSnapshot(workbook, {
      documentId: 'sheet-doc-calc-graph-authoritative',
      documentRevision: 'rev-1',
      graphRevision: '9',
    }),
  );
  const computeMetrics = {};

  const result = await computeSheetSnapshot({
    sheetDocumentId: 'sheet-doc-calc-graph-authoritative',
    workbookData: workbookWithStaleCalcGraph,
    activeSheetId: 'sheet-1',
    documentRevision: 'rev-2',
    changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    explicitTargetCellMap: { 'sheet-1': { A1: true } },
    computeAuthorityMode: 'calcGraphAuthoritative',
    computeMetrics,
    waitForPendingAI: false,
  });

  const cells = result.workbook.sheets['sheet-1'].cells;
  assert.equal(cells.B1.value, '2');
  assert.equal(cells.C1.value, '2');
  assert.equal(result.valuesBySheet['sheet-1'].B1, 2);
  assert.equal(result.valuesBySheet['sheet-1'].C1, 2);
  assert.equal(
    computeMetrics.counts.calcGraphRuntimeSnapshotFallbackCount >= 1,
    true,
  );
  assert.equal(
    computeMetrics.details.calcGraphIndexResolutions.some(
      (item) => item.fallbackReason === 'documentRevisionMismatch',
    ),
    true,
  );
});

test('computeSheetSnapshot changed-closure policy ignores narrow explicit targets', async () => {
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '4',
          sourceType: 'raw',
          value: '4',
          displayValue: '4',
          state: 'resolved',
          sourceVersion: 2,
          computedVersion: 2,
          dependencyVersion: 2,
        },
        B1: {
          source: '=A1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'stale',
          sourceVersion: 1,
          computedVersion: 0,
          dependencyVersion: 0,
        },
        C1: {
          source: '=B1',
          sourceType: 'formula',
          value: '1',
          displayValue: '1',
          state: 'stale',
          sourceVersion: 1,
          computedVersion: 0,
          dependencyVersion: 0,
        },
      },
    },
  };
  workbook.dependencyGraph = {
    byCell: {
      'sheet-1:B1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
      'sheet-1:C1': {
        cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      },
    },
    dependentsByCell: {
      'sheet-1:A1': ['sheet-1:B1'],
      'sheet-1:B1': ['sheet-1:C1'],
    },
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: { authoritative: true, version: 1, reason: 'test' },
  };

  const result = await computeSheetSnapshot({
    sheetDocumentId: 'sheet-doc-policy-changed-closure',
    workbookData: workbook,
    activeSheetId: 'sheet-1',
    changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
    explicitTargetCellMap: { 'sheet-1': { A1: true } },
    computePolicy: {
      reason: 'manual-update',
      targetPolicy: 'changed-closure',
    },
    waitForPendingAI: false,
  });

  const cells = result.workbook.sheets['sheet-1'].cells;
  assert.equal(cells.B1.value, '4');
  assert.equal(cells.C1.value, '4');
  assert.equal(result.valuesBySheet['sheet-1'].B1, 4);
  assert.equal(result.valuesBySheet['sheet-1'].C1, 4);
  const calcGraph = readCalcGraphRuntimeSnapshot(result.workbook, {
    documentId: 'sheet-doc-policy-changed-closure',
  });
  assert.equal(calcGraph.documentId, 'sheet-doc-policy-changed-closure');
  assert.equal(
    calcGraph.indexes.dependentsByCell['sheet-1:A1'][0],
    'sheet-1:B1',
  );
});

test('computeSheetSnapshot force refresh stays scoped to explicit media targets', async () => {
  await connectTestDb();

  const originalRequestImageAttachment = AIService.prototype.requestImageAttachment;
  const originalRequestVideoAttachment = AIService.prototype.requestVideoAttachment;
  const requests = [];
  AIService.prototype.requestImageAttachment = function requestImageAttachmentStub(
    _prompt,
    _cacheKey,
    fileName,
    _forceRefresh,
    queueMeta,
  ) {
    requests.push({
      kind: 'image',
      fileName,
      cellId: queueMeta && queueMeta.sourceCellId,
    });
    return Promise.resolve('');
  };
  AIService.prototype.requestVideoAttachment = function requestVideoAttachmentStub(
    _prompt,
    _cacheKey,
    fileName,
    _forceRefresh,
    queueMeta,
  ) {
    requests.push({
      kind: 'video',
      fileName,
      cellId: queueMeta && queueMeta.sourceCellId,
    });
    return Promise.resolve('');
  };

  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        P5: {
          source: '=video("jumping cat")',
          sourceType: 'formula',
          value: '__ATTACHMENT__:{"name":"old-video.mp4","type":"video/mp4","content":"","generated":true}',
          displayValue: 'old-video.mp4',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
        P9: {
          source: '=image("for hello man")',
          sourceType: 'formula',
          value: '__ATTACHMENT__:{"name":"for-hello-man.png","type":"image/png","content":"","generated":true}',
          displayValue: 'for-hello-man.png',
          state: 'resolved',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
      },
    },
  };

  try {
    const result = await computeSheetSnapshot({
      sheetDocumentId: 'sheet-doc-force-refresh-explicit-media',
      workbookData: workbook,
      activeSheetId: 'sheet-1',
      explicitTargetCellMap: { 'sheet-1': { P5: true } },
      forceRefreshAI: true,
      manualTriggerAI: true,
      computeReasonAI: 'manual-ai',
      waitForPendingAI: false,
    });

    assert.deepEqual(requests, [
      { kind: 'video', fileName: 'jumping-cat.mp4', cellId: 'P5' },
    ]);
    assert.equal(
      result.workbook.sheets['sheet-1'].cells.P9.displayValue,
      'for-hello-man.png',
    );
    assert.equal(result.valuesBySheet['sheet-1'].P9, undefined);
  } finally {
    AIService.prototype.requestImageAttachment = originalRequestImageAttachment;
    AIService.prototype.requestVideoAttachment = originalRequestVideoAttachment;
  }
});

test('computeSheetSnapshot applies video attachment results without restarting generation', async () => {
  await connectTestDb();

  const originalRequestVideoAttachment = AIService.prototype.requestVideoAttachment;
  AIService.prototype.requestVideoAttachment = function requestVideoAttachmentStub() {
    throw new Error('video result apply should not restart generation');
  };

  const finalAttachment =
    '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","content":"","contentArtifactId":"artifact-1","binaryArtifactId":"binary-1","generated":true}';
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        P5: {
          source: '=video("jumping cat")',
          sourceType: 'formula',
          value: '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","content":"","generated":true,"pending":true,"artifactStatus":"generating"}',
          displayValue: 'VIDEO',
          state: 'pending',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
      },
    },
  };

  try {
    const result = await computeSheetSnapshot({
      sheetDocumentId: 'sheet-doc-video-result-apply',
      workbookData: workbook,
      activeSheetId: 'sheet-1',
      explicitTargetCellMap: { 'sheet-1': { P5: true } },
      computeReasonAI: 'ai-result-apply',
      appliedAIResultsByCell: {
        'sheet-1:P5': finalAttachment,
      },
      waitForPendingAI: false,
    });

    const cell = result.workbook.sheets['sheet-1'].cells.P5;
    assert.equal(cell.value, finalAttachment);
    assert.equal(cell.state, 'resolved');
    assert.equal(result.valuesBySheet['sheet-1'].P5, finalAttachment);
  } finally {
    AIService.prototype.requestVideoAttachment = originalRequestVideoAttachment;
  }
});

test('computeSheetSnapshot AI invalidation reuses completed media cache without force refresh', async () => {
  await connectTestDb();

  const originalRequestImageAttachment = AIService.prototype.requestImageAttachment;
  const requests = [];
  const resolvedAttachment =
    '__ATTACHMENT__:{"name":"for-weather-is-good.png","type":"image/png","content":"","generated":true,"generatedAs":"IMAGE","pending":false,"binaryArtifactId":"bin-image","downloadUrl":"/artifacts/bin-image","previewUrl":"/artifacts/bin-image"}';

  AIService.prototype.requestImageAttachment = function requestImageAttachmentStub(
    _prompt,
    cacheKey,
    fileName,
    _forceRefresh,
    queueMeta,
  ) {
    requests.push({
      fileName,
      cellId: queueMeta && queueMeta.sourceCellId,
    });
    this.storageService.setCacheValue(cacheKey, resolvedAttachment);
    return this.onInvalidate(queueMeta || null);
  };

  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        P9: {
          source: '=image("for weather is good")',
          sourceType: 'formula',
          value: '__ATTACHMENT__:{"name":"for-weather-is-good.png","type":"image/png","content":"","generated":true,"generatedAs":"IMAGE","pending":true,"artifactStatus":"generating"}',
          displayValue: 'IMAGE',
          state: 'pending',
          sourceVersion: 1,
          computedVersion: 1,
          dependencyVersion: 1,
        },
      },
    },
  };

  try {
    await computeSheetSnapshot({
      sheetDocumentId: 'sheet-doc-ai-invalidate-cache-reuse',
      workbookData: workbook,
      activeSheetId: 'sheet-1',
      explicitTargetCellMap: { 'sheet-1': { P9: true } },
      forceRefreshAI: true,
      manualTriggerAI: true,
      computeReasonAI: 'manual-ai',
      waitForPendingAI: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(requests, [
      { fileName: 'for-weather-is-good.png', cellId: 'P9' },
    ]);
  } finally {
    AIService.prototype.requestImageAttachment = originalRequestImageAttachment;
  }
});

test('empty named cell render model shows its name as muted placeholder', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return null;
    },
    storage: {
      getCellValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellState() {
        return '';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
      getCellNameFor(sheetId, cellId) {
        return sheetId === 'sheet-1' && cellId === 'B4' ? 'campaignBrief' : '';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'B4', {});
  assert.equal(model.displayValue, 'campaignBrief');
  assert.equal(model.isEmptyNamedCellPlaceholder, true);
  assert.equal(model.formatMeta.fontSize, 12);
});

test('IMAGE formula render model shows raw formula in formula view after attachment result', () => {
  const app = {
    displayMode: 'formulas',
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    getCellMeta() {
      return null;
    },
    storage: {
      getCellValue() {
        return '=IMAGE(@D4)';
      },
      getCellDisplayValue() {
        return 'f8.png';
      },
      getCellComputedValue() {
        return '__ATTACHMENT__:{"name":"f8.png","type":"image/png","content":"","generated":true}';
      },
      getCellState() {
        return 'resolved';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'F8', {
    showFormulas: true,
  });
  assert.equal(model.displayValue, '=IMAGE(@D4)');
  assert.equal(model.attachment, null);
});

test('grid error render exposes full error message on output and status hover', () => {
  const output = createMockNode('cell-output');
  const lockNode = createMockNode('cell-lock-indicator');
  const statusNode = createMockNode('cell-status');
  const scheduleNode = createMockNode('cell-schedule-indicator');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output, lockNode, statusNode, scheduleNode];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };
  const errorMessage = 'Formula syntax error: Unexpected token ;';

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    '#ERROR',
    false,
    true,
    {
      error: true,
      errorTitle: errorMessage,
      state: 'error',
    },
  );

  assert.equal(output.getAttribute('title'), errorMessage);
  assert.equal(statusNode.getAttribute('title'), errorMessage);
  assert.equal(cell.getAttribute('title'), errorMessage);
});

test('grid billing error render shows top-up link', () => {
  const output = createMockNode('cell-output');
  const lockNode = createMockNode('cell-lock-indicator');
  const statusNode = createMockNode('cell-status');
  const scheduleNode = createMockNode('cell-schedule-indicator');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output, lockNode, statusNode, scheduleNode];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };
  const errorMessage = 'Balance low. Top up: /billing/top-up';

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    errorMessage,
    false,
    true,
    {
      error: true,
      errorTitle: errorMessage,
      state: 'error',
    },
  );

  assert.match(output.innerHTML, /cell-billing-top-up-link/);
  assert.match(output.innerHTML, /href='\/billing\/top-up'/);
  assert.match(output.innerHTML, /Balance low/);
  assert.match(output.innerHTML, />Top up</);
});

test('desktop grid AI provider key error render shows setup link', () => {
  const previousWindow = globalThis.window;
  globalThis.window = {
    __TAURI__: {
      core: {
        invoke() {},
      },
    },
  };
  try {
    const output = createMockNode('cell-output');
    const lockNode = createMockNode('cell-lock-indicator');
    const statusNode = createMockNode('cell-status');
    const scheduleNode = createMockNode('cell-schedule-indicator');
    const cell = createMockNode('');
    cell.dataset = {};
    cell.children = [output, lockNode, statusNode, scheduleNode];
    const input = {
      value: '',
      style: createStyle(),
      parentElement: cell,
    };
    const errorMessage = "OpenAI error: You didn't provide an API key.";

    GridManager.prototype.renderCellValue.call(
      {
        escapeHtml(value) {
          return String(value || '');
        },
        escapeForDoubleQuotedString(value) {
          return String(value || '');
        },
        renderMarkdown(value) {
          return String(value || '');
        },
      },
      input,
      '#ERROR',
      false,
      true,
      {
        error: true,
        errorTitle: errorMessage,
        state: 'error',
      },
    );

    assert.match(output.innerHTML, /AI provider setup needed/);
    assert.match(output.innerHTML, /href='\/settings\?tab=ai'/);
    assert.match(output.innerHTML, />Setup AI provider</);
  } finally {
    if (typeof previousWindow === 'undefined') delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('grid call recording control renders when formula mention highlighting is active', () => {
  const output = createMockNode('cell-output');
  const lockNode = createMockNode('cell-lock-indicator');
  const statusNode = createMockNode('cell-status');
  const scheduleNode = createMockNode('cell-schedule-indicator');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output, lockNode, statusNode, scheduleNode];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };
  const recordingUrl = 'https://app.metacells.dev/channels/voice/recording/token';

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value) {
        return String(value || '');
      },
      renderCallRecordingControl:
        GridManager.prototype.renderCallRecordingControl,
    },
    input,
    'Алло. Sekoubo. Сей хело.\n\n[Audio recording](https:...',
    false,
    true,
    {
      highlightMentions: true,
      callRecordingUrl: recordingUrl,
      state: 'resolved',
    },
  );

  assert.match(output.innerHTML, /cell-call-recording-toggle/);
  assert.match(output.innerHTML, new RegExp(recordingUrl));
  assert.doesNotMatch(output.innerHTML, /\[Audio recording\]\(https:/);
  assert.equal(output.classList.contains('has-call-recording-control'), true);
});

test('grid call recording control falls back to completed CALL display link', () => {
  const output = createMockNode('cell-output');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };
  const recordingUrl = 'https://app.metacells.dev/channels/voice/recording/token';

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value, options) {
        return GridManager.prototype.renderMarkdown.call(this, value, options);
      },
      renderCallRecordingControl:
        GridManager.prototype.renderCallRecordingControl,
      renderInlineMarkdown:
        GridManager.prototype.renderInlineMarkdown,
      isMarkdownTableHeader:
        GridManager.prototype.isMarkdownTableHeader,
    },
    input,
    `Алло. Sekoubo. Сей хело.\n\n[Audio recording](${recordingUrl})`,
    false,
    true,
    {
      highlightMentions: true,
      state: 'resolved',
    },
  );

  assert.match(output.innerHTML, /cell-call-recording-toggle/);
  assert.match(output.innerHTML, new RegExp(recordingUrl));
  assert.doesNotMatch(output.innerHTML, /\[Audio recording\]\(https:/);
  assert.equal(output.classList.contains('has-call-recording-control'), true);
});

test('grid value render hides hidden-context mentions outside formula view', () => {
  const output = createMockNode('cell-output');
  const cell = createMockNode('');
  cell.dataset = {};
  cell.children = [output];
  const input = {
    value: '',
    style: createStyle(),
    parentElement: cell,
  };

  GridManager.prototype.renderCellValue.call(
    {
      escapeHtml(value) {
        return String(value || '');
      },
      escapeForDoubleQuotedString(value) {
        return String(value || '');
      },
      renderMarkdown(value) {
        return String(value || '');
      },
    },
    input,
    '@@A6 shot list for @A5',
    false,
    true,
    {
      highlightMentions: true,
      hideHiddenContextMentions: true,
    },
  );

  assert.doesNotMatch(output.innerHTML, /@@A6/);
  assert.match(output.innerHTML, /@A5/);
});
