import { buildRuntimeV2Error } from './contracts.js';
import {
  listRuntimeV2Costs,
  readRuntimeV2Usage,
  updateRuntimeV2QuotaPolicy,
} from './quota.js';
import {
  RUNTIME_V2_SERVICE_IAM_MATRIX,
  executeRuntimeV2Retention,
  exportRuntimeV2Audit,
  previewRuntimeV2Retention,
  runRuntimeV2RestoreDrill,
  updateRuntimeV2EnterprisePolicy,
} from './enterprise.js';
import {
  deprecateRuntimeV2Schema,
  publishRuntimeV2Schema,
  readRuntimeV2Schema,
} from './schema-registry.js';
import {
  deprecateRuntimeV2PackageRevision,
  installRuntimeV2Package,
  previewRuntimeV2PackageInstall,
  publishRuntimeV2PackageRevision,
  reviewRuntimeV2PackageInstall,
  rollbackRuntimeV2PackageInstall,
} from './packages.js';
import {
  installRuntimeV2ConnectorApp,
  publishRuntimeV2ConnectorApp,
  rotateRuntimeV2ConnectorSecrets,
  uninstallRuntimeV2ConnectorApp,
  verifyRuntimeV2ConnectorWebhook,
} from './connectors.js';
import { runRuntimeV2SandboxFixture } from './sandbox.js';
import { reviewRuntimeV2ChannelAction } from './channels.js';
import { reviewRuntimeV2Schedule } from './schedules.js';

function sendJson(res, status, payload) {
  res.status(status);
  res.set('Cache-Control', 'no-store');
  res.json(payload);
}

function route(handler, fallbackCode) {
  return async (req, res) => {
    try {
      const response = await handler(req);
      sendJson(
        res,
        Number(response && response.status) || 200,
        response && response.body ? response.body : { ok: true },
      );
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code: (error && error.code) || fallbackCode,
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 enterprise request failed.',
          status,
          details:
            error && error.details && typeof error.details === 'object'
              ? error.details
              : {},
        }),
      );
    }
  };
}

function resolveEnterpriseWorkspace(context, workbookId = '', tenantWide = false) {
  if (
    context.workspaceId &&
    context.workspaceId !== 'runtime-v2:operator'
  ) {
    return context.workspaceId;
  }
  if (workbookId && workbookId !== '*') {
    return `workbook:${workbookId}`;
  }
  return tenantWide ? '*' : context.workspaceId;
}

export function registerRuntimeV2EnterpriseRoutes(
  router,
  { getRequestRuntimeContext },
) {
  router.get(
    '/schemas/:schemaName',
    route(async (req) => {
      const schema = await readRuntimeV2Schema({
        name: req.params.schemaName,
        version: req.query && req.query.version,
      });
      if (!schema) {
        return {
          status: 404,
          body: buildRuntimeV2Error({
            code: 'runtime_v2_schema_not_found',
            message: 'Runtime V2 schema was not found.',
            status: 404,
          }),
        };
      }
      return { body: { ok: true, schema } };
    }, 'runtime_v2_schema_read_failed'),
  );

  router.get(
    '/runtime/workbooks/:workbookId/usage',
    route(async (req) => {
      const usage = await readRuntimeV2Usage({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
      });
      return { body: { ok: true, usage } };
    }, 'runtime_v2_usage_read_failed'),
  );

  router.put(
    '/runtime/enterprise/quota',
    route(async (req) => {
      const context = getRequestRuntimeContext(req);
      const workbookId = (req.body && req.body.workbookId) || '*';
      const policy = await updateRuntimeV2QuotaPolicy({
        ...context,
        workspaceId: resolveEnterpriseWorkspace(context, workbookId, true),
        workbookId,
        scopeKind: req.body && req.body.scopeKind,
        limits: req.body && req.body.limits,
        mode: req.body && req.body.mode,
      });
      return { body: { ok: true, policy } };
    }, 'runtime_v2_quota_update_failed'),
  );

  router.get(
    '/runtime/enterprise/costs',
    route(async (req) => {
      const context = getRequestRuntimeContext(req);
      const costs = await listRuntimeV2Costs({
        tenantId: context.tenantId,
        workbookId: req.query && req.query.workbookId,
        limit: req.query && req.query.limit,
      });
      return { body: { ok: true, costs } };
    }, 'runtime_v2_costs_read_failed'),
  );

  router.put(
    '/runtime/enterprise/policy',
    route(async (req) => {
      const context = getRequestRuntimeContext(req);
      const workbookId = (req.body && req.body.workbookId) || '*';
      const policy = await updateRuntimeV2EnterprisePolicy({
        ...context,
        workspaceId: resolveEnterpriseWorkspace(context, workbookId, true),
        workbookId,
        providerAllowlist: req.body && req.body.providerAllowlist,
        connectorAllowlist: req.body && req.body.connectorAllowlist,
        packageAllowlist: req.body && req.body.packageAllowlist,
        publicShareAllowed: req.body && req.body.publicShareAllowed,
        reviews: req.body && req.body.reviews,
        retentionDays: req.body && req.body.retentionDays,
      });
      return { body: { ok: true, policy } };
    }, 'runtime_v2_enterprise_policy_update_failed'),
  );

  router.get('/runtime/enterprise/iam-matrix', (_req, res) => {
    sendJson(res, 200, {
      ok: true,
      serviceIamMatrix: RUNTIME_V2_SERVICE_IAM_MATRIX,
    });
  });

  router.post(
    '/runtime/enterprise/audit/export',
    route(async (req) => {
      const exported = await exportRuntimeV2Audit({
        ...getRequestRuntimeContext(req),
        workspaceId: resolveEnterpriseWorkspace(
          getRequestRuntimeContext(req),
          req.body && req.body.workbookId,
          true,
        ),
        workbookId: (req.body && req.body.workbookId) || '*',
        from: req.body && req.body.from,
        to: req.body && req.body.to,
        limit: req.body && req.body.limit,
      });
      return { status: 201, body: { ok: true, export: exported } };
    }, 'runtime_v2_audit_export_failed'),
  );

  router.post(
    '/runtime/enterprise/retention/preview',
    route(async (req) => {
      const preview = await previewRuntimeV2Retention({
        ...getRequestRuntimeContext(req),
        workspaceId: resolveEnterpriseWorkspace(
          getRequestRuntimeContext(req),
          req.body && req.body.workbookId,
          true,
        ),
        workbookId: (req.body && req.body.workbookId) || '*',
        cutoff: req.body && req.body.cutoff,
      });
      return { status: 201, body: { ok: true, preview } };
    }, 'runtime_v2_retention_preview_failed'),
  );

  router.post(
    '/runtime/enterprise/retention/execute',
    route(async (req) => {
      const context = getRequestRuntimeContext(req);
      const result = await executeRuntimeV2Retention({
        actorId: context.actorId,
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        approvalId: req.body && req.body.approvalId,
      });
      return { body: { ok: true, result } };
    }, 'runtime_v2_retention_execute_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/restore-drill',
    route(async (req) => {
      const report = await runRuntimeV2RestoreDrill({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        sheetId: req.body && req.body.sheetId,
        rpoTargetMinutes: req.body && req.body.rpoTargetMinutes,
        rtoTargetMinutes: req.body && req.body.rtoTargetMinutes,
      });
      return { status: 201, body: { ok: true, report } };
    }, 'runtime_v2_restore_drill_failed'),
  );

  router.post(
    '/runtime/enterprise/schemas',
    route(async (req) => {
      const result = await publishRuntimeV2Schema({
        ...(req.body || {}),
        actorId: getRequestRuntimeContext(req).actorId,
      });
      return {
        status: result.reused ? 200 : 201,
        body: { ok: true, ...result },
      };
    }, 'runtime_v2_schema_publish_failed'),
  );

  router.post(
    '/runtime/enterprise/schemas/:schemaName/:version/deprecate',
    route(async (req) => {
      const schema = await deprecateRuntimeV2Schema({
        name: req.params.schemaName,
        version: req.params.version,
        reason: req.body && req.body.reason,
        replacementVersion: req.body && req.body.replacementVersion,
        sunsetAt: req.body && req.body.sunsetAt,
        actorId: getRequestRuntimeContext(req).actorId,
      });
      return { status: schema ? 200 : 404, body: { ok: Boolean(schema), schema } };
    }, 'runtime_v2_schema_deprecate_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/packages/:packageId/revisions',
    route(async (req) => {
      const result = await publishRuntimeV2PackageRevision({
        ...(req.body || {}),
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        packageId: req.params.packageId,
      });
      return {
        status: result.reused ? 200 : 201,
        body: { ok: true, ...result },
      };
    }, 'runtime_v2_package_publish_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/packages/:packageId/install-preview',
    route(async (req) => {
      const preview = await previewRuntimeV2PackageInstall({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        packageId: req.params.packageId,
        revisionId: req.body && req.body.revisionId,
      });
      return { body: { ok: true, preview } };
    }, 'runtime_v2_package_preview_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/packages/:packageId/install',
    route(async (req) => {
      const result = await installRuntimeV2Package({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        packageId: req.params.packageId,
        revisionId: req.body && req.body.revisionId,
      });
      return {
        status: result.state === 'pending_approval' ? 202 : 200,
        body: { ok: true, ...result },
      };
    }, 'runtime_v2_package_install_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/packages/:packageId/rollback',
    route(async (req) => {
      const result = await rollbackRuntimeV2PackageInstall({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        packageId: req.params.packageId,
        revisionId: req.body && req.body.revisionId,
      });
      return { body: { ok: true, ...result } };
    }, 'runtime_v2_package_rollback_failed'),
  );

  router.post(
    '/runtime/enterprise/package-reviews/:reviewId',
    route(async (req) => {
      const result = await reviewRuntimeV2PackageInstall({
        ...getRequestRuntimeContext(req),
        reviewId: req.params.reviewId,
        decision: req.body && req.body.decision,
      });
      return {
        status: result ? 200 : 404,
        body: { ok: Boolean(result), result },
      };
    }, 'runtime_v2_package_review_failed'),
  );

  router.post(
    '/runtime/enterprise/channel-reviews/:operationId',
    route(async (req) => {
      const result = await reviewRuntimeV2ChannelAction({
        ...getRequestRuntimeContext(req),
        operationId: req.params.operationId,
        decision: req.body && req.body.decision,
      });
      return {
        status: result ? 200 : 404,
        body: { ok: Boolean(result), result },
      };
    }, 'runtime_v2_channel_review_failed'),
  );

  router.post(
    '/runtime/enterprise/schedule-reviews/:scheduleId',
    route(async (req) => {
      const result = await reviewRuntimeV2Schedule({
        ...getRequestRuntimeContext(req),
        scheduleId: req.params.scheduleId,
        decision: req.body && req.body.decision,
      });
      return {
        status: result ? 200 : 404,
        body: { ok: Boolean(result), result },
      };
    }, 'runtime_v2_schedule_review_failed'),
  );

  router.post(
    '/runtime/enterprise/package-revisions/:revisionId/deprecate',
    route(async (req) => {
      const packageRevision = await deprecateRuntimeV2PackageRevision({
        ...getRequestRuntimeContext(req),
        revisionId: req.params.revisionId,
        reason: req.body && req.body.reason,
        replacementRevisionId: req.body && req.body.replacementRevisionId,
        actorId: getRequestRuntimeContext(req).actorId,
      });
      return {
        status: packageRevision ? 200 : 404,
        body: { ok: Boolean(packageRevision), packageRevision },
      };
    }, 'runtime_v2_package_deprecate_failed'),
  );

  router.post(
    '/runtime/enterprise/connectors',
    route(async (req) => {
      const result = await publishRuntimeV2ConnectorApp({
        ...(req.body || {}),
        actorId: getRequestRuntimeContext(req).actorId,
      });
      return {
        status: result.reused ? 200 : 201,
        body: { ok: true, ...result },
      };
    }, 'runtime_v2_connector_publish_failed'),
  );

  router.put(
    '/runtime/workbooks/:workbookId/connectors/:connectorId',
    route(async (req) => {
      const context = getRequestRuntimeContext(req);
      const installation = await installRuntimeV2ConnectorApp({
        ...context,
        workbookId: req.params.workbookId,
        connectorId: req.params.connectorId,
        version: req.body && req.body.version,
        scopes: req.body && req.body.scopes,
        credentialRef: req.body && req.body.credentialRef,
        webhookSecretRef: req.body && req.body.webhookSecretRef,
        installationOwnerId: context.actorId,
      });
      return { body: { ok: true, installation } };
    }, 'runtime_v2_connector_install_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/connectors/:connectorId/rotate',
    route(async (req) => {
      const installation = await rotateRuntimeV2ConnectorSecrets({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        connectorId: req.params.connectorId,
        credentialRef: req.body && req.body.credentialRef,
        webhookSecretRef: req.body && req.body.webhookSecretRef,
      });
      return {
        status: installation ? 200 : 404,
        body: { ok: Boolean(installation), installation },
      };
    }, 'runtime_v2_connector_rotate_failed'),
  );

  router.post(
    '/runtime/workbooks/:workbookId/connectors/:connectorId/webhook/verify',
    route(async (req) => {
      const verification = await verifyRuntimeV2ConnectorWebhook({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        connectorId: req.params.connectorId,
        body: req.body && req.body.payload,
        signature: req.body && req.body.signature,
        algorithm: req.body && req.body.algorithm,
      });
      return {
        status: verification.verified ? 200 : 401,
        body: { ok: verification.verified, verification },
      };
    }, 'runtime_v2_webhook_verify_failed'),
  );

  router.delete(
    '/runtime/workbooks/:workbookId/connectors/:connectorId',
    route(async (req) => {
      const result = await uninstallRuntimeV2ConnectorApp({
        ...getRequestRuntimeContext(req),
        workbookId: req.params.workbookId,
        connectorId: req.params.connectorId,
      });
      return {
        status: result ? 200 : 404,
        body: { ok: Boolean(result), result },
      };
    }, 'runtime_v2_connector_uninstall_failed'),
  );

  router.post(
    '/runtime/sandbox/fixtures/:kind/run',
    route(async (req) => {
      const result = await runRuntimeV2SandboxFixture({
        kind: req.params.kind,
        fixture: req.body && req.body.fixture,
        schemaName: req.body && req.body.schemaName,
        schemaVersion: req.body && req.body.schemaVersion,
      });
      return {
        status: result.reused ? 200 : 201,
        body: { ok: true, ...result },
      };
    }, 'runtime_v2_sandbox_run_failed'),
  );
}
