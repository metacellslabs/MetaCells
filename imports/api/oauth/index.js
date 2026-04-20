import crypto from 'node:crypto';
import { defineModel } from '../../../lib/orm.js';

export const OauthAccounts = defineModel('oauth_accounts');
export const OauthGrants = defineModel('oauth_grants');

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeScopeList(value) {
  return Array.from(
    new Set(
      (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/))
        .map((item) => normalizeText(item))
        .filter(Boolean),
    ),
  ).sort();
}

function buildScopeFingerprint(scopes) {
  const normalized = normalizeScopeList(scopes);
  return normalized.join(' ');
}

export function doesOauthGrantCoverScopes(grant, requiredScopes) {
  const granted = new Set(normalizeScopeList(grant && grant.grantedScopes));
  return normalizeScopeList(requiredScopes).every((scope) => granted.has(scope));
}

export async function getOauthAccountById(accountId) {
  const normalizedAccountId = normalizeText(accountId);
  if (!normalizedAccountId) return null;
  return OauthAccounts.findOneAsync(normalizedAccountId);
}

export async function getOauthGrantById(grantId) {
  const normalizedGrantId = normalizeText(grantId);
  if (!normalizedGrantId) return null;
  return OauthGrants.findOneAsync(normalizedGrantId);
}

export async function upsertOauthAccount(input = {}) {
  const source = asPlainObject(input);
  const provider = normalizeText(source.provider).toLowerCase();
  const providerAccountId = normalizeText(source.providerAccountId);
  const email = normalizeText(source.email).toLowerCase();
  const displayName = normalizeText(source.displayName);
  const ownerUserId = normalizeText(source.ownerUserId);
  const metadata = asPlainObject(source.metadata);
  if (!provider) {
    throw new Error('OAuth account provider is required');
  }
  if (!providerAccountId && !email) {
    throw new Error('OAuth account requires providerAccountId or email');
  }

  let existing = null;
  if (providerAccountId) {
    existing = await OauthAccounts.findOneAsync({
      provider,
      providerAccountId,
    });
  }
  if (!existing && email) {
    existing = await OauthAccounts.findOneAsync({
      provider,
      email,
    });
  }

  const nextDoc = {
    provider,
    providerAccountId,
    email,
    displayName,
    ownerUserId,
    metadata,
    status: normalizeText(source.status) || 'active',
    lastSeenAt: source.lastSeenAt || new Date(),
  };

  if (existing) {
    await OauthAccounts.updateAsync(
      { _id: existing._id },
      {
        $set: {
          ...nextDoc,
          metadata: {
            ...asPlainObject(existing.metadata),
            ...metadata,
          },
        },
      },
    );
    return OauthAccounts.findOneAsync(existing._id);
  }

  const accountId = normalizeText(source.id) || crypto.randomUUID();
  await OauthAccounts.insertAsync({
    _id: accountId,
    ...nextDoc,
  });
  return OauthAccounts.findOneAsync(accountId);
}

export async function upsertOauthGrant(input = {}) {
  const source = asPlainObject(input);
  const provider = normalizeText(source.provider).toLowerCase();
  const accountId = normalizeText(source.accountId);
  const clientKey = normalizeText(source.clientKey);
  const resourceType = normalizeText(source.resourceType);
  const resourceId = normalizeText(source.resourceId);
  const grantedScopes = normalizeScopeList(source.grantedScopes);
  const requiredScopes = normalizeScopeList(source.requiredScopes);
  const scopeFingerprint =
    normalizeText(source.scopeFingerprint) || buildScopeFingerprint(grantedScopes);
  const metadata = asPlainObject(source.metadata);
  if (!provider) {
    throw new Error('OAuth grant provider is required');
  }
  if (!accountId) {
    throw new Error('OAuth grant accountId is required');
  }

  let existing = null;
  const explicitId = normalizeText(source.id);
  if (explicitId) {
    existing = await OauthGrants.findOneAsync(explicitId);
  }
  if (!existing) {
    const matches = await OauthGrants.find({
      provider,
      accountId,
      clientKey,
      resourceType,
      resourceId,
      revokedAt: null,
    }).fetchAsync();
    existing =
      matches.find((item) => normalizeText(item.scopeFingerprint) === scopeFingerprint) || null;
  }

  const refreshToken = normalizeText(source.refreshToken);
  const accessToken = normalizeText(source.accessToken);
  const expiresAt = normalizeText(source.expiresAt);
  const nextDoc = {
    provider,
    accountId,
    clientKey,
    resourceType,
    resourceId,
    grantedScopes,
    requiredScopes,
    scopeFingerprint,
    refreshToken,
    accessToken,
    expiresAt,
    tokenType: normalizeText(source.tokenType),
    metadata,
    status: normalizeText(source.status) || 'active',
    lastUsedAt: source.lastUsedAt || null,
    lastRefreshAt: source.lastRefreshAt || (accessToken ? new Date() : null),
    lastError: normalizeText(source.lastError),
    revokedAt: source.revokedAt || null,
  };

  if (existing) {
    await OauthGrants.updateAsync(
      { _id: existing._id },
      {
        $set: {
          ...nextDoc,
          refreshToken: refreshToken || normalizeText(existing.refreshToken),
          accessToken: accessToken || normalizeText(existing.accessToken),
          expiresAt: expiresAt || normalizeText(existing.expiresAt),
          metadata: {
            ...asPlainObject(existing.metadata),
            ...metadata,
          },
        },
      },
    );
    return OauthGrants.findOneAsync(existing._id);
  }

  const grantId = explicitId || crypto.randomUUID();
  await OauthGrants.insertAsync({
    _id: grantId,
    ...nextDoc,
  });
  return OauthGrants.findOneAsync(grantId);
}

export async function updateOauthGrant(grantId, patch = {}) {
  const normalizedGrantId = normalizeText(grantId);
  if (!normalizedGrantId) {
    throw new Error('OAuth grant id is required');
  }
  const source = asPlainObject(patch);
  const setPatch = {};
  if (Object.prototype.hasOwnProperty.call(source, 'accessToken')) {
    setPatch.accessToken = normalizeText(source.accessToken);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'refreshToken')) {
    setPatch.refreshToken = normalizeText(source.refreshToken);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'expiresAt')) {
    setPatch.expiresAt = normalizeText(source.expiresAt);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'grantedScopes')) {
    setPatch.grantedScopes = normalizeScopeList(source.grantedScopes);
    setPatch.scopeFingerprint = buildScopeFingerprint(setPatch.grantedScopes);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'requiredScopes')) {
    setPatch.requiredScopes = normalizeScopeList(source.requiredScopes);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'lastError')) {
    setPatch.lastError = normalizeText(source.lastError);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'status')) {
    setPatch.status = normalizeText(source.status);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'lastUsedAt')) {
    setPatch.lastUsedAt = source.lastUsedAt || null;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'lastRefreshAt')) {
    setPatch.lastRefreshAt = source.lastRefreshAt || null;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'revokedAt')) {
    setPatch.revokedAt = source.revokedAt || null;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'metadata')) {
    const current = await getOauthGrantById(normalizedGrantId);
    setPatch.metadata = {
      ...asPlainObject(current && current.metadata),
      ...asPlainObject(source.metadata),
    };
  }
  await OauthGrants.updateAsync(
    { _id: normalizedGrantId },
    {
      $set: setPatch,
    },
  );
  return OauthGrants.findOneAsync(normalizedGrantId);
}
