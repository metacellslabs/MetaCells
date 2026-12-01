import crypto from 'node:crypto';

import { defineModel, runModelTransaction } from '../../../lib/orm.js';
import { createTextArtifact } from '../artifacts/index.js';
import {
  readRuntimeV2EnterprisePolicy,
  recordRuntimeV2AuditEvent,
} from './enterprise.js';
import { registerRuntimeV2ResetHook } from './core.js';
import { createRuntimeV2Run } from './runs.js';

export const RuntimeV2Packages = defineModel('runtime_v2_packages', {
  store: 'runtime',
});
export const RuntimeV2PackageRevisions = defineModel(
  'runtime_v2_package_revisions',
  { store: 'runtime' },
);
export const RuntimeV2PackageInstallations = defineModel(
  'runtime_v2_package_installations',
  { store: 'runtime' },
);
export const RuntimeV2PackageReviews = defineModel(
  'runtime_v2_package_reviews',
  { store: 'runtime' },
);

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

function normalizeList(value) {
  return Array.isArray(value)
    ? [...new Set(value.map(normalizeText).filter(Boolean))].sort()
    : [];
}

function normalizeManifest(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    schemaVersion: 1,
    capabilities: {
      providers: normalizeList(
        source.capabilities && source.capabilities.providers,
      ),
      connectors: normalizeList(
        source.capabilities && source.capabilities.connectors,
      ),
      artifacts: normalizeList(
        source.capabilities && source.capabilities.artifacts,
      ),
      scopes: normalizeList(
        source.capabilities && source.capabilities.scopes,
      ),
      publicShare:
        Boolean(source.capabilities && source.capabilities.publicShare),
    },
    resources: normalizeList(source.resources),
    outputs: normalizeList(source.outputs),
  };
}

function listDiff(previous, next) {
  const before = new Set(previous || []);
  const after = new Set(next || []);
  return {
    added: [...after].filter((value) => !before.has(value)).sort(),
    removed: [...before].filter((value) => !after.has(value)).sort(),
  };
}

export function diffRuntimeV2PackageManifests(previousInput, nextInput) {
  const previous = normalizeManifest(previousInput);
  const next = normalizeManifest(nextInput);
  const capabilities = {};
  let escalated = false;
  for (const key of ['providers', 'connectors', 'artifacts', 'scopes']) {
    capabilities[key] = listDiff(
      previous.capabilities[key],
      next.capabilities[key],
    );
    if (capabilities[key].added.length) escalated = true;
  }
  const publicShare = {
    before: previous.capabilities.publicShare,
    after: next.capabilities.publicShare,
  };
  if (!publicShare.before && publicShare.after) escalated = true;
  return {
    escalated,
    capabilities: { ...capabilities, publicShare },
    resources: listDiff(previous.resources, next.resources),
    outputs: listDiff(previous.outputs, next.outputs),
  };
}

export async function publishRuntimeV2PackageRevision(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const packageId = normalizeText(source.packageId);
  const revision = normalizeText(source.revision);
  if (!packageId || !revision) {
    throw new Error('packageId and revision are required');
  }
  const manifest = normalizeManifest(source.manifest);
  const portableSnapshot =
    typeof source.portableSnapshot === 'string'
      ? source.portableSnapshot
      : JSON.stringify(source.portableSnapshot || {}, null, 2);
  const snapshotArtifact = await createTextArtifact({
    text: portableSnapshot,
    mimeType: 'application/json; charset=utf-8',
    fileName: `${packageId}-${revision}.runtime-v2-package.json`,
    dedupeScope: owner.tenantId,
    owner: {
      ownerType: 'runtime-v2-package-revision',
      ownerId: `${packageId}:${revision}`,
      scope: owner.tenantId,
    },
  });
  const revisionId = `package-revision:${hashValue({ packageId, revision })}`;
  const packageExisting = await RuntimeV2Packages.findByIdAsync(packageId);
  if (
    packageExisting &&
    normalizeText(packageExisting.owner && packageExisting.owner.tenantId) !==
      owner.tenantId
  ) {
    const error = new Error('Package id is owned by another tenant');
    error.code = 'runtime_v2_package_id_conflict';
    error.statusCode = 409;
    throw error;
  }
  const immutableHash = hashValue({
    packageId,
    revision,
    manifest,
    snapshotHash: snapshotArtifact.hash,
    releaseNotes: normalizeText(source.releaseNotes),
  });
  const existing = await RuntimeV2PackageRevisions.findByIdAsync(revisionId);
  if (existing) {
    if (existing.immutableHash !== immutableHash) {
      const error = new Error('Package revisions are immutable');
      error.code = 'runtime_v2_package_revision_immutable';
      error.retryable = false;
      throw error;
    }
    return { packageRevision: existing, reused: true };
  }
  const now = new Date();
  const packageDocument = {
    _id: packageId,
    owner,
    name: normalizeText(source.name) || packageId,
    visibility:
      normalizeText(source.visibility).toLowerCase() === 'public'
        ? 'public'
        : 'private',
    latestRevisionId: revisionId,
    updatedAt: now,
    createdAt: now,
  };
  const revisionDocument = {
    _id: revisionId,
    packageId,
    publisher: owner,
    revision,
    manifest,
    snapshotArtifactId: snapshotArtifact._id,
    snapshotHash: snapshotArtifact.hash,
    releaseNotes: normalizeText(source.releaseNotes),
    immutableHash,
    status: 'published',
    publishedBy: normalizeText(source.actorId) || 'system',
    publishedAt: now,
  };
  await runModelTransaction(
    async () => {
      await RuntimeV2PackageRevisions.insertAsync(revisionDocument);
      await RuntimeV2Packages.upsertAsync(
        { _id: packageId },
        {
          $set: packageDocument,
          $setOnInsert: { createdAt: now },
        },
      );
    },
    { store: 'runtime' },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: source.actorId,
    action: 'package.revision_published',
    target: { kind: 'package-revision', id: revisionId },
    afterManifest: manifest,
    packageRevision: revision,
  });
  return { packageRevision: revisionDocument, reused: false };
}

function buildInstallationId(owner, packageId) {
  return `package-installation:${hashValue({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    packageId,
  })}`;
}

export async function previewRuntimeV2PackageInstall(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const packageId = normalizeText(source.packageId);
  const targetRevisionId = normalizeText(source.revisionId);
  const packageDocument = await RuntimeV2Packages.findByIdAsync(packageId);
  const revision = await RuntimeV2PackageRevisions.findByIdAsync(
    targetRevisionId || (packageDocument && packageDocument.latestRevisionId),
  );
  if (!packageDocument || !revision || revision.status === 'deprecated') {
    const error = new Error('Published package revision was not found');
    error.code = 'runtime_v2_package_revision_not_found';
    throw error;
  }
  if (
    packageDocument.visibility !== 'public' &&
    normalizeText(packageDocument.owner && packageDocument.owner.tenantId) !==
      owner.tenantId
  ) {
    const error = new Error('Private package cannot be installed by this tenant');
    error.code = 'runtime_v2_package_private';
    error.statusCode = 403;
    throw error;
  }
  const policy = await readRuntimeV2EnterprisePolicy(owner);
  if (
    policy &&
    policy.packageAllowlist &&
    policy.packageAllowlist.length &&
    !policy.packageAllowlist.includes(packageId)
  ) {
    const error = new Error('Package is blocked by enterprise policy');
    error.code = 'runtime_v2_package_policy_forbidden';
    error.statusCode = 403;
    throw error;
  }
  const installationId = buildInstallationId(owner, packageId);
  const installation =
    await RuntimeV2PackageInstallations.findByIdAsync(installationId);
  const currentRevision = installation && installation.pinnedRevisionId
    ? await RuntimeV2PackageRevisions.findByIdAsync(
        installation.pinnedRevisionId,
      )
    : null;
  const diff = diffRuntimeV2PackageManifests(
    currentRevision && currentRevision.manifest,
    revision.manifest,
  );
  const requiresApproval = Boolean(
    policy &&
      policy.reviews &&
      (policy.reviews.packageInstalls ||
        (diff.escalated && policy.reviews.capabilityEscalation)),
  );
  return {
    owner,
    packageId,
    installationId,
    currentRevisionId: currentRevision ? currentRevision._id : '',
    targetRevisionId: revision._id,
    releaseNotes: revision.releaseNotes,
    manifest: revision.manifest,
    diff,
    requiresApproval,
  };
}

export async function installRuntimeV2Package(input) {
  const source = input && typeof input === 'object' ? input : {};
  const preview = await previewRuntimeV2PackageInstall(source);
  const now = new Date();
  if (preview.requiresApproval && source.approved !== true) {
    const reviewId = `package-review:${hashValue({
      installationId: preview.installationId,
      targetRevisionId: preview.targetRevisionId,
      diff: preview.diff,
    })}`;
    await RuntimeV2PackageReviews.upsertAsync(
      { _id: reviewId },
      {
        $set: {
          _id: reviewId,
          owner: preview.owner,
          installationId: preview.installationId,
          packageId: preview.packageId,
          targetRevisionId: preview.targetRevisionId,
          diff: preview.diff,
          state: 'pending',
          requestedBy: normalizeText(source.actorId) || 'system',
          requestedAt: now,
        },
      },
    );
    return {
      state: 'pending_approval',
      reviewId,
      preview,
    };
  }
  const previous =
    await RuntimeV2PackageInstallations.findByIdAsync(
      preview.installationId,
    );
  const installation = {
    _id: preview.installationId,
    owner: preview.owner,
    packageId: preview.packageId,
    pinnedRevisionId: preview.targetRevisionId,
    previousRevisionId: preview.currentRevisionId,
    state: 'active',
    approvedBy: normalizeText(source.approvedBy),
    installedBy: normalizeText(source.actorId) || 'system',
    installedAt: previous && previous.installedAt
      ? previous.installedAt
      : now,
    updatedAt: now,
  };
  await RuntimeV2PackageInstallations.upsertAsync(
    { _id: installation._id },
    { $set: installation },
  );
  await recordRuntimeV2AuditEvent({
    owner: preview.owner,
    actorId: source.actorId,
    action: previous ? 'package.updated' : 'package.installed',
    target: { kind: 'package-installation', id: installation._id },
    beforeManifest: previous || null,
    afterManifest: { installation, diff: preview.diff },
    packageRevision: preview.targetRevisionId,
  });
  return {
    state: 'active',
    installation:
      await RuntimeV2PackageInstallations.findByIdAsync(installation._id),
    preview,
  };
}

export async function reviewRuntimeV2PackageInstall(input) {
  const source = input && typeof input === 'object' ? input : {};
  const reviewId = normalizeText(source.reviewId);
  const decision = normalizeText(source.decision).toLowerCase();
  if (!['approve', 'reject'].includes(decision)) {
    throw new Error('decision must be approve or reject');
  }
  const review = await RuntimeV2PackageReviews.findByIdAsync(reviewId);
  if (!review || review.state !== 'pending') return review;
  if (
    normalizeText(source.tenantId) &&
    normalizeText(review.owner && review.owner.tenantId) !==
      normalizeText(source.tenantId)
  ) {
    const error = new Error('Package review belongs to another tenant');
    error.code = 'runtime_v2_package_review_forbidden';
    error.statusCode = 403;
    throw error;
  }
  const decidedAt = new Date();
  await RuntimeV2PackageReviews.updateAsync(
    { _id: reviewId, state: 'pending' },
    {
      $set: {
        state: decision === 'approve' ? 'approved' : 'rejected',
        decidedBy: normalizeText(source.actorId) || 'system',
        decidedAt,
      },
    },
  );
  if (decision === 'reject') {
    await recordRuntimeV2AuditEvent({
      owner: review.owner,
      actorId: source.actorId,
      action: 'package.install_rejected',
      target: { kind: 'package-review', id: reviewId },
      afterManifest: review.diff,
    });
    return RuntimeV2PackageReviews.findByIdAsync(reviewId);
  }
  const result = await installRuntimeV2Package({
    ...review.owner,
    packageId: review.packageId,
    revisionId: review.targetRevisionId,
    actorId: review.requestedBy,
    approved: true,
    approvedBy: normalizeText(source.actorId) || 'system',
  });
  return {
    review: await RuntimeV2PackageReviews.findByIdAsync(reviewId),
    installation: result.installation,
  };
}

export async function rollbackRuntimeV2PackageInstall(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const installationId = buildInstallationId(
    owner,
    normalizeText(source.packageId),
  );
  const installation =
    await RuntimeV2PackageInstallations.findByIdAsync(installationId);
  const targetRevisionId =
    normalizeText(source.revisionId) ||
    normalizeText(installation && installation.previousRevisionId);
  if (!installation || !targetRevisionId) {
    throw new Error('Package rollback target was not found');
  }
  return installRuntimeV2Package({
    ...owner,
    packageId: installation.packageId,
    revisionId: targetRevisionId,
    actorId: source.actorId,
    approved: true,
    approvedBy: source.actorId,
  });
}

export async function deprecateRuntimeV2PackageRevision(input) {
  const source = input && typeof input === 'object' ? input : {};
  const revisionId = normalizeText(source.revisionId);
  const revision = await RuntimeV2PackageRevisions.findByIdAsync(revisionId);
  if (!revision) return null;
  if (
    normalizeText(source.tenantId) &&
    normalizeText(revision.publisher && revision.publisher.tenantId) !==
      normalizeText(source.tenantId)
  ) {
    const error = new Error('Package revision belongs to another tenant');
    error.code = 'runtime_v2_package_revision_forbidden';
    error.statusCode = 403;
    throw error;
  }
  await RuntimeV2PackageRevisions.updateAsync(
    { _id: revisionId },
    {
      $set: {
        status: 'deprecated',
        deprecationReason: normalizeText(source.reason),
        replacementRevisionId: normalizeText(source.replacementRevisionId),
        deprecatedBy: normalizeText(source.actorId) || 'system',
        deprecatedAt: new Date(),
      },
    },
  );
  return RuntimeV2PackageRevisions.findByIdAsync(revisionId);
}

export async function createRuntimeV2InstalledPackageRun(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const installation = await RuntimeV2PackageInstallations.findByIdAsync(
    buildInstallationId(owner, normalizeText(source.packageId)),
  );
  if (!installation || installation.state !== 'active') {
    throw new Error('Active package installation was not found');
  }
  const revision = await RuntimeV2PackageRevisions.findByIdAsync(
    installation.pinnedRevisionId,
  );
  return createRuntimeV2Run({
    ...owner,
    runKind: normalizeText(source.runKind) || 'virtual',
    revisionId: revision._id,
    portableSnapshotArtifactId: revision.snapshotArtifactId,
    portableSnapshotHash: revision.snapshotHash,
    resourceBindings: source.resourceBindings || {},
    inputBindings: source.inputBindings || {},
    steps: source.steps || [],
    actorId: source.actorId,
  });
}

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2Packages.removeAsync({}),
    RuntimeV2PackageRevisions.removeAsync({}),
    RuntimeV2PackageInstallations.removeAsync({}),
    RuntimeV2PackageReviews.removeAsync({}),
  ]),
);

export const __testing = {
  buildInstallationId,
  normalizeManifest,
};
