import crypto from 'node:crypto';

import { defineModel, runModelTransaction } from '../../../lib/orm.js';

export const RuntimeV2QuotaPolicies = defineModel('runtime_v2_quota_policies', {
  store: 'runtime',
});
export const RuntimeV2QuotaUsage = defineModel('runtime_v2_quota_usage', {
  store: 'runtime',
});
export const RuntimeV2QuotaReservations = defineModel(
  'runtime_v2_quota_reservations',
  { store: 'runtime' },
);
export const RuntimeV2CostEvents = defineModel('runtime_v2_cost_events', {
  store: 'runtime',
});

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeNonNegativeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function normalizeOwner(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  return {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId:
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
  };
}

function buildScopeId(owner, scopeKind = 'workbook') {
  if (scopeKind === 'tenant') {
    return `tenant:${encodeURIComponent(owner.tenantId)}`;
  }
  return [
    'workbook',
    owner.tenantId,
    owner.workspaceId,
    owner.workbookId,
  ]
    .map((part) => encodeURIComponent(part))
    .join(':');
}

function buildPeriodKey(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  return value.toISOString().slice(0, 7);
}

function normalizeLimit(value) {
  if (value == null || value === '') return null;
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function buildPolicyDocument(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const scopeKind =
    normalizeText(source.scopeKind).toLowerCase() === 'tenant'
      ? 'tenant'
      : 'workbook';
  const scopeId = buildScopeId(owner, scopeKind);
  return {
    _id: `quota-policy:${scopeId}`,
    scopeId,
    scopeKind,
    owner,
    limits: {
      operationsPerMonth: normalizeLimit(
        source.limits && source.limits.operationsPerMonth,
      ),
      costMicrosPerMonth: normalizeLimit(
        source.limits && source.limits.costMicrosPerMonth,
      ),
    },
    mode:
      normalizeText(source.mode).toLowerCase() === 'monitor'
        ? 'monitor'
        : 'enforce',
    updatedBy: normalizeText(source.actorId) || 'system',
    updatedAt: new Date(),
  };
}

export async function updateRuntimeV2QuotaPolicy(input) {
  const policy = buildPolicyDocument(input);
  await RuntimeV2QuotaPolicies.upsertAsync(
    { _id: policy._id },
    { $set: policy },
  );
  return RuntimeV2QuotaPolicies.findByIdAsync(policy._id);
}

async function resolvePolicy(owner) {
  const workbookPolicy = await RuntimeV2QuotaPolicies.findByIdAsync(
    `quota-policy:${buildScopeId(owner, 'workbook')}`,
  );
  if (workbookPolicy) return workbookPolicy;
  return RuntimeV2QuotaPolicies.findByIdAsync(
    `quota-policy:${buildScopeId(owner, 'tenant')}`,
  );
}

function quotaError(details) {
  const error = new Error('Runtime V2 quota or budget is exhausted');
  error.code = 'runtime_v2_quota_exhausted';
  error.statusCode = 429;
  error.retryable = false;
  error.details = details;
  return error;
}

export async function reserveRuntimeV2Quota(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const reservationId = normalizeText(source.reservationId);
  if (!reservationId) throw new Error('reservationId is required');
  const existing = await RuntimeV2QuotaReservations.findByIdAsync(reservationId);
  if (existing) return { allowed: true, reservation: existing, reused: true };

  const policy = await resolvePolicy(owner);
  const operations = Math.max(
    1,
    Math.floor(normalizeNonNegativeNumber(source.operations, 1)),
  );
  const estimatedCostMicros = Math.floor(
    normalizeNonNegativeNumber(source.estimatedCostMicros, 0),
  );
  const periodKey = buildPeriodKey(source.now);
  const scopeId = policy
    ? policy.scopeId
    : buildScopeId(owner, 'workbook');
  const usageId = `quota-usage:${scopeId}:${periodKey}`;
  const now = source.now instanceof Date ? source.now : new Date();

  return runModelTransaction(
    async () => {
      const repeated =
        await RuntimeV2QuotaReservations.findByIdAsync(reservationId);
      if (repeated) {
        return { allowed: true, reservation: repeated, reused: true };
      }
      const usage = (await RuntimeV2QuotaUsage.findByIdAsync(usageId)) || {
        usedOperations: 0,
        reservedOperations: 0,
        usedCostMicros: 0,
        reservedCostMicros: 0,
      };
      const limits = (policy && policy.limits) || {};
      const nextOperations =
        Number(usage.usedOperations || 0) +
        Number(usage.reservedOperations || 0) +
        operations;
      const nextCostMicros =
        Number(usage.usedCostMicros || 0) +
        Number(usage.reservedCostMicros || 0) +
        estimatedCostMicros;
      const operationDenied =
        limits.operationsPerMonth != null &&
        nextOperations > Number(limits.operationsPerMonth);
      const costDenied =
        limits.costMicrosPerMonth != null &&
        nextCostMicros > Number(limits.costMicrosPerMonth);
      if (
        (operationDenied || costDenied) &&
        (!policy || policy.mode !== 'monitor')
      ) {
        throw quotaError({
          scopeId,
          periodKey,
          operationDenied,
          costDenied,
          limits,
          current: usage,
          requested: { operations, estimatedCostMicros },
        });
      }
      await RuntimeV2QuotaUsage.upsertAsync(
        { _id: usageId },
        {
          $set: {
            _id: usageId,
            scopeId,
            owner,
            periodKey,
            updatedAt: now,
          },
          $inc: {
            reservedOperations: operations,
            reservedCostMicros: estimatedCostMicros,
          },
        },
      );
      const reservation = {
        _id: reservationId,
        usageId,
        scopeId,
        owner,
        category: normalizeText(source.category) || 'runtime.command',
        operations,
        estimatedCostMicros,
        state: 'reserved',
        monitorExceeded: Boolean(operationDenied || costDenied),
        createdAt: now,
        updatedAt: now,
      };
      await RuntimeV2QuotaReservations.insertAsync(reservation);
      return { allowed: true, reservation, reused: false };
    },
    { store: 'runtime' },
  );
}

export async function commitRuntimeV2Quota(input) {
  const source = input && typeof input === 'object' ? input : {};
  const reservationId = normalizeText(source.reservationId);
  if (!reservationId) throw new Error('reservationId is required');
  return runModelTransaction(
    async () => {
      const reservation =
        await RuntimeV2QuotaReservations.findByIdAsync(reservationId);
      if (!reservation || reservation.state !== 'reserved') {
        return reservation;
      }
      const actualCostMicros = Math.floor(
        normalizeNonNegativeNumber(
          source.actualCostMicros,
          reservation.estimatedCostMicros,
        ),
      );
      await RuntimeV2QuotaUsage.updateAsync(
        { _id: reservation.usageId },
        {
          $inc: {
            reservedOperations: -Number(reservation.operations || 0),
            reservedCostMicros: -Number(
              reservation.estimatedCostMicros || 0,
            ),
            usedOperations: Number(reservation.operations || 0),
            usedCostMicros: actualCostMicros,
          },
          $set: { updatedAt: new Date() },
        },
      );
      const committedAt = new Date();
      await RuntimeV2QuotaReservations.updateAsync(
        { _id: reservationId, state: 'reserved' },
        {
          $set: {
            state: 'committed',
            actualCostMicros,
            committedAt,
            updatedAt: committedAt,
          },
        },
      );
      const costEventId = `cost:${crypto
        .createHash('sha256')
        .update(`${reservationId}:${actualCostMicros}`)
        .digest('hex')}`;
      await RuntimeV2CostEvents.upsertAsync(
        { _id: costEventId },
        {
          $set: {
            _id: costEventId,
            owner: reservation.owner,
            reservationId,
            category: reservation.category,
            operations: reservation.operations,
            costMicros: actualCostMicros,
            recordedAt: committedAt,
          },
        },
      );
      return RuntimeV2QuotaReservations.findByIdAsync(reservationId);
    },
    { store: 'runtime' },
  );
}

export async function releaseRuntimeV2Quota(input) {
  const reservationId = normalizeText(
    typeof input === 'string' ? input : input && input.reservationId,
  );
  if (!reservationId) throw new Error('reservationId is required');
  return runModelTransaction(
    async () => {
      const reservation =
        await RuntimeV2QuotaReservations.findByIdAsync(reservationId);
      if (!reservation || reservation.state !== 'reserved') {
        return reservation;
      }
      await RuntimeV2QuotaUsage.updateAsync(
        { _id: reservation.usageId },
        {
          $inc: {
            reservedOperations: -Number(reservation.operations || 0),
            reservedCostMicros: -Number(
              reservation.estimatedCostMicros || 0,
            ),
          },
          $set: { updatedAt: new Date() },
        },
      );
      const releasedAt = new Date();
      await RuntimeV2QuotaReservations.updateAsync(
        { _id: reservationId, state: 'reserved' },
        {
          $set: {
            state: 'released',
            releasedAt,
            updatedAt: releasedAt,
          },
        },
      );
      return RuntimeV2QuotaReservations.findByIdAsync(reservationId);
    },
    { store: 'runtime' },
  );
}

export async function readRuntimeV2Usage(input) {
  const owner = normalizeOwner(input);
  const policy = await resolvePolicy(owner);
  const periodKey = buildPeriodKey(input && input.now);
  const scopeId = policy
    ? policy.scopeId
    : buildScopeId(owner, 'workbook');
  const usage = await RuntimeV2QuotaUsage.findByIdAsync(
    `quota-usage:${scopeId}:${periodKey}`,
  );
  return {
    owner,
    scopeId,
    periodKey,
    policy,
    usage: usage || {
      usedOperations: 0,
      reservedOperations: 0,
      usedCostMicros: 0,
      reservedCostMicros: 0,
    },
  };
}

export async function listRuntimeV2Costs(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId);
  const workbookId = normalizeText(source.workbookId);
  const limit = Math.max(1, Math.min(1000, Number(source.limit) || 100));
  return RuntimeV2CostEvents.find(
    {
      ...(tenantId ? { 'owner.tenantId': tenantId } : {}),
      ...(workbookId ? { 'owner.workbookId': workbookId } : {}),
    },
    { sort: { recordedAt: -1 }, limit },
  ).fetchAsync();
}

export const __testing = {
  buildPeriodKey,
  buildScopeId,
};
