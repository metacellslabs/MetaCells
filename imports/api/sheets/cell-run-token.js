import crypto from 'node:crypto';

import {
  getCellSourceText,
  getWorkbookCellRecord,
} from './cell-record-helpers.js';

function normalizeCellId(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeSheetId(value) {
  return String(value || '').trim();
}

function hashSourceText(value) {
  return crypto
    .createHash('sha256')
    .update(String(value == null ? '' : value))
    .digest('hex');
}

function getWorkbookCellSourceVersion(workbook, sheetId, cellId) {
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  if (!cell) return 0;
  return Number(cell.sourceVersion) || Number(cell.version) || 0;
}

function getWorkbookCellSourceHash(workbook, sheetId, cellId) {
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  if (!cell) return '';
  return hashSourceText(getCellSourceText(cell));
}

function getWorkbookCellDependencyVersion(workbook, sheetId, cellId) {
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  if (!cell) return 0;
  return Number(cell.dependencyVersion) || 0;
}

function getWorkbookCellDependencySignature(workbook, sheetId, cellId) {
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  if (!cell) return '';
  return String(cell.dependencySignature || '');
}

export function buildCellRunToken(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const workbook =
    source.workbook && typeof source.workbook === 'object'
      ? source.workbook
      : null;
  const activeSheetId = normalizeSheetId(
    source.activeSheetId || source.sheetId || source.sourceSheetId,
  );
  const sourceCellId = normalizeCellId(
    source.sourceCellId || source.cellId || source.targetCellId,
  );
  const sourceVersion =
    Number(source.sourceVersion) ||
    (workbook && activeSheetId && sourceCellId
      ? getWorkbookCellSourceVersion(workbook, activeSheetId, sourceCellId)
      : 0);
  const sourceHash =
    String(source.sourceHash || '').trim() ||
    (Object.prototype.hasOwnProperty.call(source, 'sourceText')
      ? hashSourceText(source.sourceText)
      : '') ||
    (workbook && activeSheetId && sourceCellId
      ? getWorkbookCellSourceHash(workbook, activeSheetId, sourceCellId)
      : '');
  const dependencyVersion =
    Number(source.dependencyVersion) ||
    (workbook && activeSheetId && sourceCellId
      ? getWorkbookCellDependencyVersion(workbook, activeSheetId, sourceCellId)
      : 0);
  const dependencySignature =
    String(source.dependencySignature || '').trim() ||
    (workbook && activeSheetId && sourceCellId
      ? getWorkbookCellDependencySignature(workbook, activeSheetId, sourceCellId)
      : '');

  return {
    sheetDocumentId: String(source.sheetDocumentId || '').trim(),
    activeSheetId,
    sourceCellId,
    sourceVersion,
    sourceHash,
    dependencyVersion,
    dependencySignature,
    runId: String(source.runId || source.requestId || '').trim(),
  };
}

export function checkCellRunTokenForWorkbook(workbook, token, options = {}) {
  const expected = buildCellRunToken({
    ...(token && typeof token === 'object' ? token : {}),
    activeSheetId:
      (options && (options.sourceSheetId || options.activeSheetId)) ||
      (token && token.activeSheetId) ||
      '',
    sourceCellId:
      (options && (options.sourceCellId || options.cellId)) ||
      (token && token.sourceCellId) ||
      '',
  });
  if (!expected.activeSheetId || !expected.sourceCellId) {
    return { current: true, reason: 'missing-cell-target' };
  }
  if (!expected.sourceVersion && !expected.sourceHash) {
    return { current: true, reason: 'missing-source-token' };
  }

  const currentSourceVersion = getWorkbookCellSourceVersion(
    workbook,
    expected.activeSheetId,
    expected.sourceCellId,
  );
  const currentSourceHash = getWorkbookCellSourceHash(
    workbook,
    expected.activeSheetId,
    expected.sourceCellId,
  );
  const currentDependencyVersion = getWorkbookCellDependencyVersion(
    workbook,
    expected.activeSheetId,
    expected.sourceCellId,
  );
  const currentDependencySignature = getWorkbookCellDependencySignature(
    workbook,
    expected.activeSheetId,
    expected.sourceCellId,
  );

  if (
    expected.sourceVersion &&
    currentSourceVersion !== expected.sourceVersion
  ) {
    if (
      expected.sourceHash &&
      currentSourceHash &&
      currentSourceHash === expected.sourceHash
    ) {
      return {
        current: true,
        reason: 'source-hash-match-after-version-mismatch',
        expectedSourceVersion: expected.sourceVersion,
        currentSourceVersion,
        expectedSourceHash: expected.sourceHash,
        currentSourceHash,
        sourceSheetId: expected.activeSheetId,
        sourceCellId: expected.sourceCellId,
      };
    }
    return {
      current: false,
      reason: 'source-version-mismatch',
      expectedSourceVersion: expected.sourceVersion,
      currentSourceVersion,
      expectedSourceHash: expected.sourceHash,
      currentSourceHash,
      sourceSheetId: expected.activeSheetId,
      sourceCellId: expected.sourceCellId,
    };
  }

  if (
    expected.sourceHash &&
    currentSourceHash !== expected.sourceHash
  ) {
    return {
      current: false,
      reason: 'source-hash-mismatch',
      expectedSourceVersion: expected.sourceVersion,
      currentSourceVersion,
      expectedSourceHash: expected.sourceHash,
      currentSourceHash,
      sourceSheetId: expected.activeSheetId,
      sourceCellId: expected.sourceCellId,
    };
  }

  if (
    expected.dependencySignature &&
    currentDependencySignature !== expected.dependencySignature
  ) {
    if (
      expected.dependencyVersion &&
      currentDependencyVersion &&
      currentDependencyVersion === expected.dependencyVersion
    ) {
      return {
        current: true,
        reason: 'dependency-version-match-after-signature-mismatch',
        expectedSourceVersion: expected.sourceVersion,
        currentSourceVersion,
        expectedSourceHash: expected.sourceHash,
        currentSourceHash,
        expectedDependencyVersion: expected.dependencyVersion,
        currentDependencyVersion,
        expectedDependencySignature: expected.dependencySignature,
        currentDependencySignature,
        sourceSheetId: expected.activeSheetId,
        sourceCellId: expected.sourceCellId,
      };
    }
    return {
      current: false,
      reason: 'dependency-signature-mismatch',
      expectedSourceVersion: expected.sourceVersion,
      currentSourceVersion,
      expectedSourceHash: expected.sourceHash,
      currentSourceHash,
      expectedDependencyVersion: expected.dependencyVersion,
      currentDependencyVersion,
      expectedDependencySignature: expected.dependencySignature,
      currentDependencySignature,
      sourceSheetId: expected.activeSheetId,
      sourceCellId: expected.sourceCellId,
    };
  }

  if (
    expected.dependencyVersion &&
    currentDependencyVersion &&
    !expected.dependencySignature &&
    currentDependencyVersion !== expected.dependencyVersion
  ) {
    return {
      current: false,
      reason: 'dependency-version-mismatch',
      expectedSourceVersion: expected.sourceVersion,
      currentSourceVersion,
      expectedSourceHash: expected.sourceHash,
      currentSourceHash,
      expectedDependencyVersion: expected.dependencyVersion,
      currentDependencyVersion,
      expectedDependencySignature: expected.dependencySignature,
      currentDependencySignature,
      sourceSheetId: expected.activeSheetId,
      sourceCellId: expected.sourceCellId,
    };
  }

  return {
    current: true,
    reason: 'source-token-match',
    expectedSourceVersion: expected.sourceVersion,
    currentSourceVersion,
    expectedSourceHash: expected.sourceHash,
    currentSourceHash,
    expectedDependencyVersion: expected.dependencyVersion,
    currentDependencyVersion,
    expectedDependencySignature: expected.dependencySignature,
    currentDependencySignature,
    sourceSheetId: expected.activeSheetId,
    sourceCellId: expected.sourceCellId,
  };
}

export function assertCurrentCellRun(workbook, token, options = {}) {
  const result = checkCellRunTokenForWorkbook(workbook, token, options);
  if (result.current) return result;
  const error = new Error(
    `Cell run is stale: ${String(result.reason || 'stale-cell-run')}`,
  );
  error.code = 'stale-cell-run';
  error.details = result;
  throw error;
}
