const VALID_AUTHORITY_MODES = {
  workbookGraph: true,
  calcGraphShadow: true,
  calcGraphAuthoritative: true,
};

const VALID_TARGET_POLICIES = {
  'changed-closure': true,
  'explicit-targets': true,
  'active-sheet': true,
  repair: true,
  full: true,
};

function normalizeAuthorityMode(value) {
  const normalized = String(value || '').trim();
  return VALID_AUTHORITY_MODES[normalized] ? normalized : 'workbookGraph';
}

function inferTargetPolicy(reason, localMutation, hasExplicitTargets) {
  const normalizedReason = String(reason || '').trim().toLowerCase();
  if (normalizedReason === 'startup') return 'active-sheet';
  if (normalizedReason === 'monitor') return 'active-sheet';
  if (normalizedReason === 'manual-update' || normalizedReason === 'manual-ai') {
    return hasExplicitTargets ? 'explicit-targets' : 'active-sheet';
  }
  if (normalizedReason === 'repair') return 'repair';
  if (localMutation) return 'changed-closure';
  if (hasExplicitTargets) return 'explicit-targets';
  return 'changed-closure';
}

export function normalizeComputePolicy(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const reason = String(source.reason || 'unknown').trim().toLowerCase() || 'unknown';
  const localMutation = source.localMutation === true;
  const hasExplicitTargets = source.hasExplicitTargets === true;
  const inferredTargetPolicy = inferTargetPolicy(
    reason,
    localMutation,
    hasExplicitTargets,
  );
  const requestedTargetPolicy = String(source.targetPolicy || '').trim();
  const targetPolicy = VALID_TARGET_POLICIES[requestedTargetPolicy]
    ? requestedTargetPolicy
    : inferredTargetPolicy;
  const manualTriggerAI = source.manualTriggerAI === true;
  const forceRefreshAI = source.forceRefreshAI === true || manualTriggerAI;

  return {
    reason,
    mutationKind: String(source.mutationKind || (localMutation ? 'source-edit' : '')).trim(),
    allowAsyncStart: source.allowAsyncStart === false ? false : true,
    forceRefreshAI,
    manualTriggerAI,
    waitForAsync: source.waitForAsync === true,
    expectedRevisionPolicy: String(source.expectedRevisionPolicy || '').trim() || 'latest',
    targetPolicy,
    authorityMode: normalizeAuthorityMode(source.authorityMode || source.computeAuthorityMode),
  };
}
