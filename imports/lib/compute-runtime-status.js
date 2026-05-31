import { getAIResultMode } from './ai-formula.js';
import {
  CELL_STATUSES,
  getCellStatusName,
  normalizeCellStatusCode,
} from './cell-state.js';

export function isFormulaLikeSource(rawValue, metaValue = null) {
  const raw = String(rawValue == null ? '' : rawValue).trim();
  return !!(raw && (raw.charAt(0) === '=' || getAIResultMode(raw, metaValue)));
}

export function deriveCellComputeRuntimeStatus(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const rawValue = String(source.rawValue == null ? '' : source.rawValue);
  const persistedStatus = normalizeCellStatusCode(
    source.persistedState,
    CELL_STATUSES.EMPTY,
  );
  const error = String(source.error || '').trim();
  const sourceVersion = Number(source.sourceVersion || 0);
  const computedVersion = Number(source.computedVersion || 0);
  const dependencyVersion = Number(source.dependencyVersion || 0);
  const dependencySignature = String(source.dependencySignature || '');
  const expectedDependencySignature =
    source.expectedDependencySignature == null
      ? null
      : String(source.expectedDependencySignature || '');
  const formulaLike = isFormulaLikeSource(rawValue, source.metaValue || null);

  if (error || persistedStatus === CELL_STATUSES.FAILED) {
    return {
      status: getCellStatusName(CELL_STATUSES.FAILED),
      statusCode: CELL_STATUSES.FAILED,
      stale: false,
      pending: false,
      reason: error ? 'error-text' : 'persisted-error',
    };
  }

  if (source.activeRun === true || persistedStatus === CELL_STATUSES.PENDING) {
    return {
      status: getCellStatusName(CELL_STATUSES.PENDING),
      statusCode: CELL_STATUSES.PENDING,
      stale: false,
      pending: true,
      reason: source.activeRun === true ? 'active-run' : 'persisted-pending',
    };
  }

  if (!formulaLike) {
    const statusCode = rawValue ? CELL_STATUSES.RESOLVED : CELL_STATUSES.EMPTY;
    return {
      status: getCellStatusName(statusCode),
      statusCode,
      stale: false,
      pending: false,
      reason: rawValue ? 'raw-source' : 'empty-source',
    };
  }

  if (sourceVersion && computedVersion && computedVersion < sourceVersion) {
    return {
      status: getCellStatusName(CELL_STATUSES.STALE),
      statusCode: CELL_STATUSES.STALE,
      stale: true,
      pending: false,
      reason: 'source-version-newer-than-computed',
    };
  }

  if (sourceVersion && dependencyVersion && dependencyVersion < sourceVersion) {
    return {
      status: getCellStatusName(CELL_STATUSES.STALE),
      statusCode: CELL_STATUSES.STALE,
      stale: true,
      pending: false,
      reason: 'source-version-newer-than-dependencies',
    };
  }

  if (
    expectedDependencySignature !== null &&
    dependencySignature !== expectedDependencySignature
  ) {
    return {
      status: getCellStatusName(CELL_STATUSES.STALE),
      statusCode: CELL_STATUSES.STALE,
      stale: true,
      pending: false,
      reason: 'dependency-signature-mismatch',
    };
  }

  return {
    status: getCellStatusName(CELL_STATUSES.RESOLVED),
    statusCode: CELL_STATUSES.RESOLVED,
    stale: false,
    pending: false,
    reason: 'versions-current',
  };
}

export function isOutdatedComputedRuntimeVersion(versionInfo = {}) {
  const sourceVersion =
    Number(versionInfo.sourceVersion || versionInfo.version) || 0;
  const computedVersion = Number(versionInfo.computedVersion) || 0;
  return sourceVersion > 0 && computedVersion > 0 && computedVersion < sourceVersion;
}
