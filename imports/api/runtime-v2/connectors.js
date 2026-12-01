import crypto from 'node:crypto';

import { defineModel, runModelTransaction } from '../../../lib/orm.js';
import {
  readRuntimeV2EnterprisePolicy,
  recordRuntimeV2AuditEvent,
} from './enterprise.js';
import { registerRuntimeV2ResetHook } from './core.js';

export const RuntimeV2ConnectorApps = defineModel('runtime_v2_connector_apps', {
  store: 'runtime',
});
export const RuntimeV2ConnectorInstallations = defineModel(
  'runtime_v2_connector_installations',
  { store: 'runtime' },
);
export const RuntimeV2ConnectorCursors = defineModel(
  'runtime_v2_connector_cursors',
  { store: 'runtime' },
);

let runtimeV2ConnectorSecretResolver = async () => {
  const error = new Error('Connector secret resolver is not configured');
  error.code = 'runtime_v2_connector_secret_resolver_unconfigured';
  error.retryable = false;
  throw error;
};

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashValue(value) {
  return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function normalizeOwner(input) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId);
  const workspaceId = normalizeText(source.workspaceId);
  if (!tenantId || !workspaceId) {
    throw new Error('tenantId and workspaceId are required');
  }
  return {
    tenantId,
    workspaceId,
    workbookId: normalizeText(source.workbookId) || '*',
    sheetId: normalizeText(source.sheetId) || '*',
    cellId: normalizeText(source.cellId).toUpperCase() || 'A1',
  };
}

function normalizeScopes(value) {
  return Array.isArray(value)
    ? [...new Set(value.map(normalizeText).filter(Boolean))].sort()
    : [];
}

function buildInstallationId(owner, connectorId) {
  return `connector-installation:${hashValue({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    connectorId,
  })}`;
}

export function setRuntimeV2ConnectorSecretResolverForTest(resolver) {
  runtimeV2ConnectorSecretResolver =
    typeof resolver === 'function'
      ? resolver
      : async () => {
          const error = new Error('Connector secret resolver is not configured');
          error.code = 'runtime_v2_connector_secret_resolver_unconfigured';
          error.retryable = false;
          throw error;
        };
}

export async function publishRuntimeV2ConnectorApp(input) {
  const source = input && typeof input === 'object' ? input : {};
  const connectorId = normalizeText(source.connectorId).toLowerCase();
  const version = normalizeText(source.version);
  if (!connectorId || !version) {
    throw new Error('connectorId and version are required');
  }
  const appId = `connector-app:${connectorId}:${version}`;
  const manifest = {
    schemaVersion: 1,
    connectorId,
    version,
    displayName: normalizeText(source.displayName) || connectorId,
    scopes: normalizeScopes(source.scopes),
    actions:
      source.actions && typeof source.actions === 'object'
        ? structuredClone(source.actions)
        : {},
    webhooks:
      source.webhooks && typeof source.webhooks === 'object'
        ? structuredClone(source.webhooks)
        : {},
    rateLimit: {
      requests: Math.max(
        1,
        Math.floor(Number(source.rateLimit && source.rateLimit.requests) || 60),
      ),
      windowSeconds: Math.max(
        1,
        Math.floor(
          Number(source.rateLimit && source.rateLimit.windowSeconds) || 60,
        ),
      ),
    },
  };
  const immutableHash = hashValue(manifest);
  const existing = await RuntimeV2ConnectorApps.findByIdAsync(appId);
  if (existing) {
    if (existing.immutableHash !== immutableHash) {
      const error = new Error('Connector app versions are immutable');
      error.code = 'runtime_v2_connector_version_immutable';
      throw error;
    }
    return { connectorApp: existing, reused: true };
  }
  const document = {
    _id: appId,
    connectorId,
    version,
    manifest,
    immutableHash,
    status: 'published',
    publishedBy: normalizeText(source.actorId) || 'system',
    publishedAt: new Date(),
  };
  await RuntimeV2ConnectorApps.insertAsync(document);
  return { connectorApp: document, reused: false };
}

export async function installRuntimeV2ConnectorApp(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const connectorId = normalizeText(source.connectorId).toLowerCase();
  const version = normalizeText(source.version);
  const credentialRef = normalizeText(source.credentialRef);
  const webhookSecretRef = normalizeText(source.webhookSecretRef);
  if (!connectorId || !version || !credentialRef) {
    throw new Error('connectorId, version, and credentialRef are required');
  }
  const app = await RuntimeV2ConnectorApps.findByIdAsync(
    `connector-app:${connectorId}:${version}`,
  );
  if (!app || app.status !== 'published') {
    throw new Error('Published connector app version was not found');
  }
  const requestedScopes = normalizeScopes(source.scopes);
  const allowedScopes = new Set(app.manifest.scopes || []);
  if (requestedScopes.some((scope) => !allowedScopes.has(scope))) {
    const error = new Error('Connector installation requested unknown scopes');
    error.code = 'runtime_v2_connector_scope_forbidden';
    error.statusCode = 403;
    throw error;
  }
  const policy = await readRuntimeV2EnterprisePolicy(owner);
  if (
    policy &&
    policy.connectorAllowlist &&
    policy.connectorAllowlist.length &&
    !policy.connectorAllowlist.includes(connectorId)
  ) {
    const error = new Error('Connector is blocked by enterprise policy');
    error.code = 'runtime_v2_connector_policy_forbidden';
    error.statusCode = 403;
    throw error;
  }
  const installationId = buildInstallationId(owner, connectorId);
  const previous =
    await RuntimeV2ConnectorInstallations.findByIdAsync(installationId);
  const now = new Date();
  const installation = {
    _id: installationId,
    owner,
    connectorId,
    appVersionId: app._id,
    scopes: requestedScopes,
    credentialRef,
    webhookSecretRef,
    secretVersion: Math.max(1, Number(previous && previous.secretVersion) || 1),
    state: 'active',
    installationOwnerId:
      normalizeText(source.installationOwnerId) ||
      normalizeText(source.actorId) ||
      'system',
    installedAt: previous && previous.installedAt
      ? previous.installedAt
      : now,
    updatedAt: now,
  };
  await RuntimeV2ConnectorInstallations.upsertAsync(
    { _id: installationId },
    { $set: installation },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: source.actorId,
    action: previous ? 'connector.updated' : 'connector.installed',
    target: { kind: 'connector-installation', id: installationId },
    beforeManifest: previous
      ? {
          appVersionId: previous.appVersionId,
          scopes: previous.scopes,
          secretVersion: previous.secretVersion,
        }
      : null,
    afterManifest: {
      appVersionId: app._id,
      scopes: requestedScopes,
      secretVersion: installation.secretVersion,
    },
  });
  return RuntimeV2ConnectorInstallations.findByIdAsync(installationId);
}

export async function rotateRuntimeV2ConnectorSecrets(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const connectorId = normalizeText(source.connectorId).toLowerCase();
  const installationId = buildInstallationId(owner, connectorId);
  const installation =
    await RuntimeV2ConnectorInstallations.findByIdAsync(installationId);
  if (!installation || installation.state !== 'active') return null;
  const credentialRef =
    normalizeText(source.credentialRef) || installation.credentialRef;
  const webhookSecretRef =
    normalizeText(source.webhookSecretRef) ||
    installation.webhookSecretRef;
  if (
    credentialRef === installation.credentialRef &&
    webhookSecretRef === installation.webhookSecretRef
  ) {
    throw new Error('At least one new secret reference is required');
  }
  const rotatedAt = new Date();
  await RuntimeV2ConnectorInstallations.updateAsync(
    { _id: installationId, state: 'active' },
    {
      $set: {
        credentialRef,
        webhookSecretRef,
        rotatedBy: normalizeText(source.actorId) || 'system',
        rotatedAt,
        updatedAt: rotatedAt,
      },
      $inc: { secretVersion: 1 },
    },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: source.actorId,
    action: 'connector.secrets_rotated',
    target: { kind: 'connector-installation', id: installationId },
    beforeManifest: { secretVersion: installation.secretVersion },
    afterManifest: { secretVersion: installation.secretVersion + 1 },
  });
  return RuntimeV2ConnectorInstallations.findByIdAsync(installationId);
}

export async function verifyRuntimeV2ConnectorWebhook(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const connectorId = normalizeText(source.connectorId).toLowerCase();
  const installation =
    await RuntimeV2ConnectorInstallations.findByIdAsync(
      buildInstallationId(owner, connectorId),
    );
  if (
    !installation ||
    installation.state !== 'active' ||
    !installation.webhookSecretRef
  ) {
    return { verified: false, reason: 'installation_unavailable' };
  }
  const secret = await runtimeV2ConnectorSecretResolver({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    secretRef: installation.webhookSecretRef,
    purpose: 'webhook-verification',
  });
  const body = Buffer.isBuffer(source.body)
    ? source.body
    : Buffer.from(String(source.body || ''), 'utf8');
  const algorithm =
    normalizeText(source.algorithm).toLowerCase() === 'sha512'
      ? 'sha512'
      : 'sha256';
  const expected = crypto
    .createHmac(algorithm, String(secret || ''))
    .update(body)
    .digest('hex');
  const supplied = normalizeText(source.signature)
    .replace(/^sha(?:256|512)=/i, '')
    .toLowerCase();
  const verified =
    expected.length === supplied.length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
  return { verified, reason: verified ? 'verified' : 'signature_mismatch' };
}

export async function updateRuntimeV2ConnectorCursor(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const connectorId = normalizeText(source.connectorId).toLowerCase();
  const cursorName = normalizeText(source.cursorName) || 'default';
  const installationId = buildInstallationId(owner, connectorId);
  const installation =
    await RuntimeV2ConnectorInstallations.findByIdAsync(installationId);
  if (!installation || installation.state !== 'active') {
    throw new Error('Active connector installation was not found');
  }
  const cursorId = `connector-cursor:${hashValue({
    installationId,
    cursorName,
  })}`;
  await RuntimeV2ConnectorCursors.upsertAsync(
    { _id: cursorId },
    {
      $set: {
        _id: cursorId,
        installationId,
        owner,
        connectorId,
        cursorName,
        cursor: normalizeText(source.cursor),
        updatedAt: new Date(),
      },
    },
  );
  return RuntimeV2ConnectorCursors.findByIdAsync(cursorId);
}

export async function uninstallRuntimeV2ConnectorApp(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const connectorId = normalizeText(source.connectorId).toLowerCase();
  const installationId = buildInstallationId(owner, connectorId);
  const installation =
    await RuntimeV2ConnectorInstallations.findByIdAsync(installationId);
  if (!installation) return null;
  let removedCursors = 0;
  await runModelTransaction(
    async () => {
      removedCursors = await RuntimeV2ConnectorCursors.removeAsync({
        installationId,
      });
      await RuntimeV2ConnectorInstallations.updateAsync(
        { _id: installationId },
        {
          $set: {
            state: 'uninstalled',
            credentialRef: '',
            webhookSecretRef: '',
            uninstalledBy: normalizeText(source.actorId) || 'system',
            uninstalledAt: new Date(),
            updatedAt: new Date(),
          },
        },
      );
    },
    { store: 'runtime' },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: source.actorId,
    action: 'connector.uninstalled',
    target: { kind: 'connector-installation', id: installationId },
    beforeManifest: {
      appVersionId: installation.appVersionId,
      scopes: installation.scopes,
      secretVersion: installation.secretVersion,
    },
    afterManifest: {
      state: 'uninstalled',
      removedCursors,
      artifactsDeleted: 0,
    },
  });
  return {
    installation:
      await RuntimeV2ConnectorInstallations.findByIdAsync(installationId),
    removedCursors,
  };
}

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2ConnectorApps.removeAsync({}),
    RuntimeV2ConnectorInstallations.removeAsync({}),
    RuntimeV2ConnectorCursors.removeAsync({}),
    Promise.resolve(setRuntimeV2ConnectorSecretResolverForTest(null)),
  ]),
);

export const __testing = {
  buildInstallationId,
};
