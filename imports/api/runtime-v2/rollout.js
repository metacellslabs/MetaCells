import { defineModel } from '../../../lib/orm.js';

export const RuntimeV2Rollouts = defineModel('runtime_v2_rollouts', {
  store: 'runtime',
});

export const RUNTIME_V2_ROLLOUT_MODES = Object.freeze([
  'off',
  'shadow',
  'read',
  'execution',
  'v2-only',
]);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => normalizeText(item))
    .filter(Boolean);
}

function isProduction() {
  return normalizeText(process.env.NODE_ENV).toLowerCase() === 'production';
}

function isDevelopment() {
  return normalizeText(process.env.NODE_ENV).toLowerCase() === 'development';
}

export function isRuntimeV2ExecutionMode(value) {
  const mode = normalizeText(value).toLowerCase();
  return mode === 'execution' || mode === 'v2-only';
}

function normalizeMode(value, fallback = 'shadow') {
  const mode = normalizeText(value).toLowerCase();
  return RUNTIME_V2_ROLLOUT_MODES.includes(mode) ? mode : fallback;
}

function normalizeRolloutScope(input, scope = {}) {
  const source =
    input && typeof input === 'object'
      ? input
      : { ...scope, workbookId: input };
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  return {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId:
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
  };
}

function buildRolloutId(owner) {
  return [
    'runtime-v2-rollout',
    owner.tenantId,
    owner.workspaceId,
    owner.workbookId,
  ]
    .map((part) => encodeURIComponent(part))
    .join(':');
}

function getEnvironmentKillSwitches() {
  const global =
    ['1', 'true', 'yes', 'on'].includes(
      normalizeText(process.env.METACELLS_RUNTIME_V2_KILL_SWITCH).toLowerCase(),
    );
  const queueFamilies = parseList(
    process.env.METACELLS_RUNTIME_V2_DISABLED_QUEUE_FAMILIES,
  );
  return { global, queueFamilies };
}

export async function readRuntimeV2Rollout(input, scope = {}) {
  const owner = normalizeRolloutScope(input, scope);
  const stored = await RuntimeV2Rollouts.findByIdAsync(buildRolloutId(owner));
  const environment = getEnvironmentKillSwitches();
  const defaultMode = isProduction()
    ? 'shadow'
    : isDevelopment()
      ? 'v2-only'
      : 'execution';
  return {
    rolloutId: buildRolloutId(owner),
    ...owner,
    mode: normalizeMode(stored && stored.mode, defaultMode),
    queueFamilies:
      stored && stored.queueFamilies && typeof stored.queueFamilies === 'object'
        ? stored.queueFamilies
        : {},
    killSwitch:
      environment.global || Boolean(stored && stored.killSwitch),
    disabledQueueFamilies: [
      ...new Set([
        ...environment.queueFamilies,
        ...(Array.isArray(stored && stored.disabledQueueFamilies)
          ? stored.disabledQueueFamilies
          : []),
      ]),
    ],
    reason: normalizeText(stored && stored.reason),
    updatedBy: normalizeText(stored && stored.updatedBy),
    updatedAt: (stored && stored.updatedAt) || null,
    source: stored ? 'stored' : 'default',
  };
}

export async function isRuntimeV2OnlyWorkbook(workbookId) {
  const normalizedWorkbookId = normalizeText(workbookId);
  if (!normalizedWorkbookId) return false;
  const stored = await RuntimeV2Rollouts.find(
    { workbookId: normalizedWorkbookId },
    { sort: { updatedAt: -1 } },
  ).fetchAsync();
  if (stored.length) {
    return stored.some((rollout) => rollout.mode === 'v2-only');
  }
  return isDevelopment();
}

export async function updateRuntimeV2Rollout(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeRolloutScope(source);
  const mode = normalizeMode(source.mode, '');
  if (!mode) {
    throw new Error(
      `mode must be one of: ${RUNTIME_V2_ROLLOUT_MODES.join(', ')}`,
    );
  }
  const queueFamilies =
    source.queueFamilies && typeof source.queueFamilies === 'object'
      ? Object.fromEntries(
          Object.entries(source.queueFamilies)
            .map(([family, familyMode]) => [
              normalizeText(family),
              normalizeMode(familyMode, ''),
            ])
            .filter(([family, familyMode]) => family && familyMode),
        )
      : {};
  const disabledQueueFamilies = Array.isArray(source.disabledQueueFamilies)
    ? [...new Set(source.disabledQueueFamilies.map(normalizeText).filter(Boolean))]
    : [];
  const now = new Date();
  const rolloutId = buildRolloutId(owner);
  await RuntimeV2Rollouts.upsertAsync(
    { _id: rolloutId },
    {
      $set: {
        _id: rolloutId,
        ...owner,
        mode,
        queueFamilies,
        killSwitch: source.killSwitch === true,
        disabledQueueFamilies,
        reason: normalizeText(source.reason),
        updatedBy: normalizeText(source.actorId) || 'system',
        updatedAt: now,
      },
    },
  );
  return readRuntimeV2Rollout(owner);
}

export async function assertRuntimeV2QueueExecutionAllowed({
  tenantId,
  workspaceId,
  workbookId,
  queueFamily,
}) {
  const policy = await readRuntimeV2Rollout({
    tenantId,
    workspaceId,
    workbookId,
  });
  const family = normalizeText(queueFamily);
  const familyMode = normalizeMode(
    policy.queueFamilies[family],
    policy.mode,
  );
  const disabled =
    policy.killSwitch ||
    policy.disabledQueueFamilies.includes(family) ||
    !isRuntimeV2ExecutionMode(familyMode);
  if (disabled) {
    const error = new Error(
      policy.killSwitch
        ? 'Runtime V2 execution is disabled by kill switch'
        : `Runtime V2 ${family || 'command'} execution is not enabled for this workbook`,
    );
    error.code = policy.killSwitch
      ? 'runtime_v2_kill_switch_active'
      : 'runtime_v2_execution_not_enabled';
    error.statusCode = 503;
    error.retryable = false;
    error.details = {
      workbookId: policy.workbookId,
      queueFamily: family,
      mode: familyMode,
      reason: policy.reason,
    };
    throw error;
  }
  return policy;
}

export const __testing = {
  buildRolloutId,
  getEnvironmentKillSwitches,
  normalizeMode,
  parseList,
};
