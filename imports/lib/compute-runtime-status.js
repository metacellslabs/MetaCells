import { getAIResultMode } from './ai-formula.js';
import { normalizeCellState } from './cell-state.js';

export function isFormulaLikeSource(rawValue, metaValue = null) {
  const raw = String(rawValue == null ? '' : rawValue).trim();
  return !!(raw && (raw.charAt(0) === '=' || getAIResultMode(raw, metaValue)));
}

export function deriveCellComputeRuntimeStatus(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const rawValue = String(source.rawValue == null ? '' : source.rawValue);
  const persistedState = normalizeCellState(source.persistedState, '');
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

  if (error || persistedState === 'error') {
    return {
      status: 'error',
      stale: false,
      pending: false,
      reason: error ? 'error-text' : 'persisted-error',
    };
  }

  if (source.activeRun === true || persistedState === 'pending') {
    return {
      status: 'pending',
      stale: false,
      pending: true,
      reason: source.activeRun === true ? 'active-run' : 'persisted-pending',
    };
  }

  if (!formulaLike) {
    return {
      status: rawValue ? 'resolved' : '',
      stale: false,
      pending: false,
      reason: rawValue ? 'raw-source' : 'empty-source',
    };
  }

  if (sourceVersion && computedVersion && computedVersion < sourceVersion) {
    return {
      status: 'stale',
      stale: true,
      pending: false,
      reason: 'source-version-newer-than-computed',
    };
  }

  if (sourceVersion && dependencyVersion && dependencyVersion < sourceVersion) {
    return {
      status: 'stale',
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
      status: 'stale',
      stale: true,
      pending: false,
      reason: 'dependency-signature-mismatch',
    };
  }

  return {
    status: 'resolved',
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
