import express from 'express';

import { createRuntimeV2AccessMiddleware } from './access.js';
import {
  buildRuntimeV2Capabilities,
  buildRuntimeV2Contracts,
  buildRuntimeV2Error,
} from './contracts.js';
import {
  cancelRuntimeV2Command,
  claimNextRuntimeV2Command,
  deadLetterRuntimeV2Command,
  dispatchNextRuntimeV2OutboxMessage,
  enqueueRuntimeV2ComputeCommand,
  enqueueRuntimeV2ProjectionRebuildCommand,
  heartbeatRuntimeV2Command,
  listRuntimeV2DeadLetterCommands,
  listRuntimeV2OwnerTimeline,
  listRuntimeV2RealtimeEvents,
  processNextRuntimeV2Command,
  processRuntimeV2Command,
  readRuntimeV2Command,
  readRuntimeV2QueueStatus,
  recoverExpiredRuntimeV2Commands,
  retryRuntimeV2Command,
  readRuntimeV2CellProjections,
  readRuntimeV2CellProjection,
  writeRuntimeV2CellSources,
  writeRuntimeV2CellSource,
} from './core.js';
import {
  buildRuntimeV2WorkbookPatch,
  purgeLegacyRuntimeAfterV2Migration,
  shadowCompareRuntimeV2Workbook,
  shadowWriteRuntimeV2Workbook,
} from './compatibility.js';
import {
  readRuntimeV2ArtifactOperation,
  requestRuntimeV2Artifact,
} from './artifacts.js';
import {
  createRuntimeV2ApprovalRequest,
  listRuntimeV2ActionRequests,
  readRuntimeV2Conversation,
  respondRuntimeV2Conversation,
} from './conversations.js';
import {
  readRuntimeV2Rollout,
  updateRuntimeV2Rollout,
} from './rollout.js';
import {
  createRuntimeV2Run,
  enqueueRuntimeV2RunAdvance,
  readRuntimeV2RunProjection,
} from './runs.js';
import {
  createRuntimeV2Schedule,
  enqueueRuntimeV2ScheduleMaterialization,
  listRuntimeV2ScheduleOccurrences,
  readRuntimeV2ScheduleProjection,
} from './schedules.js';
import {
  ingestRuntimeV2ChannelEvent,
  readRuntimeV2ChannelOperation,
  requestRuntimeV2ChannelAction,
} from './channels.js';
import {
  readRuntimeV2GovernorStatus,
  readRuntimeV2WorkerControl,
  updateRuntimeV2GovernorPolicy,
  updateRuntimeV2WorkerControl,
} from './governor.js';
import {
  acknowledgeRuntimeV2ServiceCursor,
  coalesceRuntimeV2WorkbookPatchEvents,
  pullRuntimeV2ServiceEvents,
} from './event-stream.js';
import { registerRuntimeV2EnterpriseRoutes } from './enterprise-server.js';

function sendJson(res, status, payload) {
  res.status(status);
  res.set('Cache-Control', 'no-store');
  res.json(payload);
}

function getRequestRuntimeContext(req) {
  return req && req.runtimeV2Context && typeof req.runtimeV2Context === 'object'
    ? req.runtimeV2Context
    : {};
}

function parseCellIds(value) {
  return typeof value === 'string'
    ? value.split(',').map((cellId) => cellId.trim()).filter(Boolean)
    : value;
}

export function createRuntimeV2Router(options = {}) {
  const router = express.Router();

  router.get('/runtime/health', (_req, res) => {
    const capabilities = buildRuntimeV2Capabilities();
    sendJson(res, 200, {
      ok: true,
      runtime: 'v2',
      status: 'ready',
      mode: capabilities.rolloutMode,
    });
  });

  router.get('/runtime/capabilities', (_req, res) => {
    sendJson(res, 200, buildRuntimeV2Capabilities());
  });

  router.get('/runtime/contracts', (_req, res) => {
    sendJson(res, 200, buildRuntimeV2Contracts());
  });

  if (typeof options.requireAuth === 'function') {
    router.use(options.requireAuth);
  }
  router.use(createRuntimeV2AccessMiddleware());

  router.put('/authoring/workbooks/:workbookId/sheets/:sheetId/cells/:cellId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await writeRuntimeV2CellSource({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        cellId: req.params.cellId,
        ...context,
        source: req.body && Object.prototype.hasOwnProperty.call(req.body, 'source')
          ? req.body.source
          : '',
        sourceType: req.body && req.body.sourceType,
        ai: req.body && (req.body.ai || req.body.metadata),
      });
      sendJson(res, 200, {
        ok: true,
        owner: result.owner,
        node: result.node,
        projection: result.projection,
        stale: result.stale || [],
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_authoring_write_failed',
          message: error && error.message ? error.message : 'Runtime V2 authoring write failed.',
          status: 400,
        }),
      );
    }
  });

  router.put('/authoring/workbooks/:workbookId/sheets/:sheetId/cells', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await writeRuntimeV2CellSources({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        ...context,
        cells: req.body && Array.isArray(req.body.cells) ? req.body.cells : [],
      });
      sendJson(res, 200, {
        ok: true,
        workbookId: result.workbookId,
        sheetId: result.sheetId,
        cells: result.cells.map((cell) => ({
          owner: cell.owner,
          node: cell.node,
          projection: cell.projection,
          stale: cell.stale || [],
        })),
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_authoring_batch_write_failed',
          message: error && error.message ? error.message : 'Runtime V2 authoring batch write failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/shadow-write', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await shadowWriteRuntimeV2Workbook({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.body && req.body.sheetId,
        cellIds: req.body && req.body.cellIds,
        range: req.body && req.body.range,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_shadow_write_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 shadow write failed.',
          status,
        }),
      );
    }
  });

  router.get('/runtime/workbooks/:workbookId/shadow-compare', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await shadowCompareRuntimeV2Workbook({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.query && req.query.sheetId,
        cellIds: parseCellIds(req.query && req.query.cellIds),
        range: req.query && req.query.range,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_shadow_compare_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 shadow compare failed.',
          status,
        }),
      );
    }
  });

  router.get('/runtime/workbooks/:workbookId/rollout', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const rollout = await readRuntimeV2Rollout({
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        workbookId: req.params.workbookId,
      });
      sendJson(res, 200, { ok: true, rollout });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_rollout_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 rollout read failed.',
          status: 400,
        }),
      );
    }
  });

  router.put('/runtime/workbooks/:workbookId/rollout', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const requestedMode = String(
        (req.body && req.body.mode) || '',
      ).trim().toLowerCase();
      const rollout = await updateRuntimeV2Rollout({
        tenantId: context.tenantId,
        workspaceId: context.workspaceId,
        workbookId: req.params.workbookId,
        actorId: context.actorId,
        mode: req.body && req.body.mode,
        queueFamilies: req.body && req.body.queueFamilies,
        killSwitch: req.body && req.body.killSwitch,
        disabledQueueFamilies:
          req.body && req.body.disabledQueueFamilies,
        reason: req.body && req.body.reason,
      });
      const migration =
        requestedMode === 'v2-only'
          ? await shadowWriteRuntimeV2Workbook({
              tenantId: context.tenantId,
              workspaceId: context.workspaceId,
              workbookId: req.params.workbookId,
              actorId: context.actorId,
            })
          : null;
      const cleanup =
        requestedMode === 'v2-only'
          ? await purgeLegacyRuntimeAfterV2Migration({
              tenantId: context.tenantId,
              workspaceId: context.workspaceId,
              workbookId: req.params.workbookId,
            })
          : null;
      sendJson(res, 200, { ok: true, rollout, migration, cleanup });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_rollout_update_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 rollout update failed.',
          status,
          details:
            error && error.details && typeof error.details === 'object'
              ? error.details
              : {},
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/compute', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const command = await enqueueRuntimeV2ComputeCommand({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        cellIds: [req.params.cellId],
        ...context,
      });
      const processed = await processRuntimeV2Command(command._id);
      if (!processed.result || !processed.result.cells) {
        if (['queued', 'running'].includes(processed.command && processed.command.state)) {
          sendJson(res, 202, { ok: true, command: processed.command });
          return;
        }
        sendJson(
          res,
          409,
          buildRuntimeV2Error({
            code: 'runtime_v2_compute_command_failed',
            message: processed.command && processed.command.lastError
              ? processed.command.lastError.message
              : 'Runtime V2 compute command failed.',
            status: 409,
            details: { command: processed.command },
          }),
        );
        return;
      }
      const result = processed.result.cells[processed.result.cells.length - 1];
      sendJson(res, 200, {
        ok: true,
        command: processed.command,
        owner: result.owner,
        node: result.node,
        operation: result.operation,
        projection: result.projection,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_compute_command_failed',
          message: error && error.message ? error.message : 'Runtime V2 compute command failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/sheets/:sheetId/compute', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const command = await enqueueRuntimeV2ComputeCommand({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        cellIds: req.body && req.body.cellIds,
        cells: req.body && req.body.cells,
        range: req.body && req.body.range,
        ...context,
      });
      const processed = await processRuntimeV2Command(command._id);
      if (!processed.result) {
        if (['queued', 'running'].includes(processed.command && processed.command.state)) {
          sendJson(res, 202, { ok: true, command: processed.command });
          return;
        }
        sendJson(
          res,
          409,
          buildRuntimeV2Error({
            code: 'runtime_v2_compute_batch_command_failed',
            message: processed.command && processed.command.lastError
              ? processed.command.lastError.message
              : 'Runtime V2 compute batch command failed.',
            status: 409,
            details: { command: processed.command },
          }),
        );
        return;
      }
      const result = processed.result;
      sendJson(res, 200, {
        ok: true,
        command: processed.command,
        workbookId: result.workbookId,
        sheetId: result.sheetId,
        requestedCellIds: result.requestedCellIds,
        executionOrder: result.executionOrder,
        cells: result.cells.map((cell) => ({
          owner: cell.owner,
          node: cell.node,
          operation: cell.operation,
          projection: cell.projection,
        })),
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_compute_batch_command_failed',
          message: error && error.message ? error.message : 'Runtime V2 compute batch command failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/commands/:commandId', async (req, res) => {
    try {
      const command = await readRuntimeV2Command(req.params.commandId);
      if (!command) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_command_not_found',
            message: 'Runtime V2 command not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, {
        ok: true,
        command,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_read_failed',
          message: error && error.message ? error.message : 'Runtime V2 command read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/claim-next', async (req, res) => {
    try {
      const command = await claimNextRuntimeV2Command({
        workerId: req.body && req.body.workerId,
        leaseMs: req.body && req.body.leaseMs,
        queueFamilies: req.body && req.body.queueFamilies,
      });
      sendJson(res, 200, {
        ok: true,
        command,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_claim_failed',
          message: error && error.message ? error.message : 'Runtime V2 command claim failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/process-next', async (req, res) => {
    try {
      const processed = await processNextRuntimeV2Command({
        workerId: req.body && req.body.workerId,
        leaseMs: req.body && req.body.leaseMs,
        queueFamilies: req.body && req.body.queueFamilies,
      });
      sendJson(res, 200, {
        ok: true,
        command: processed.command,
        result: processed.result,
        reused: processed.reused,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_process_next_failed',
          message: error && error.message ? error.message : 'Runtime V2 command process-next failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/:commandId/process', async (req, res) => {
    try {
      const processed = await processRuntimeV2Command(req.params.commandId, {
        workerId: req.body && req.body.workerId,
        leaseMs: req.body && req.body.leaseMs,
      });
      const status = processed.command && processed.command.state === 'failed' ? 409 : 200;
      sendJson(res, status, {
        ok: status < 400,
        command: processed.command,
        result: processed.result,
        reused: processed.reused,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_process_failed',
          message: error && error.message ? error.message : 'Runtime V2 command process failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/:commandId/heartbeat', async (req, res) => {
    try {
      const command = await heartbeatRuntimeV2Command(
        req.params.commandId,
        {
          workerId: req.body && req.body.workerId,
          leaseMs: req.body && req.body.leaseMs,
        },
      );
      if (!command) {
        sendJson(
          res,
          409,
          buildRuntimeV2Error({
            code: 'runtime_v2_command_heartbeat_rejected',
            message: 'Runtime V2 command heartbeat was rejected because the lease is not current.',
            status: 409,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, command });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_heartbeat_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 command heartbeat failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/:commandId/retry', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await retryRuntimeV2Command(req.params.commandId, {
        actorId: context.actorId,
        delayMs: req.body && req.body.delayMs,
        reason: req.body && req.body.reason,
      });
      sendJson(res, 200, {
        ok: true,
        command: result.command,
        retried: result.retried,
        reason: result.reason,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_retry_failed',
          message: error && error.message ? error.message : 'Runtime V2 command retry failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/:commandId/cancel', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await cancelRuntimeV2Command(req.params.commandId, {
        actorId: context.actorId,
        reason: req.body && req.body.reason,
      });
      sendJson(res, 200, {
        ok: true,
        command: result.command,
        canceled: result.canceled,
        reason: result.reason,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_cancel_failed',
          message: error && error.message ? error.message : 'Runtime V2 command cancel failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/commands/:commandId/dead-letter', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await deadLetterRuntimeV2Command(req.params.commandId, {
        actorId: context.actorId,
        reason: req.body && req.body.reason,
      });
      sendJson(res, 200, {
        ok: true,
        command: result.command,
        deadLettered: result.deadLettered,
        reason: result.reason,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_command_dead_letter_failed',
          message: error && error.message ? error.message : 'Runtime V2 command dead-letter failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/outbox/dispatch-next', async (req, res) => {
    try {
      const result = await dispatchNextRuntimeV2OutboxMessage({
        workerId: req.body && req.body.workerId,
        leaseMs: req.body && req.body.leaseMs,
        retryDelayMs: req.body && req.body.retryDelayMs,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_outbox_dispatch_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 outbox dispatch failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/maintenance/recover', async (req, res) => {
    try {
      const result = await recoverExpiredRuntimeV2Commands();
      sendJson(res, 200, {
        ok: true,
        recoveredCount: result.recovered.length,
        deadLetteredCount: result.deadLettered.length,
        recovered: result.recovered,
        deadLettered: result.deadLettered,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_recovery_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 recovery failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/queue/status', async (req, res) => {
    try {
      const status = await readRuntimeV2QueueStatus({
        workbookId: req.query && req.query.workbookId,
      });
      sendJson(res, 200, { ok: true, status });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_queue_status_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 queue status failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/dead-letters', async (req, res) => {
    try {
      const deadLetters = await listRuntimeV2DeadLetterCommands({
        workbookId: req.query && req.query.workbookId,
        queueFamily: req.query && req.query.queueFamily,
        limit: req.query && req.query.limit,
      });
      sendJson(res, 200, { ok: true, deadLetters });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_dead_letters_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 dead letters read failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/governor/status', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const status = await readRuntimeV2GovernorStatus({
        tenantId: context.tenantId,
      });
      sendJson(res, 200, { ok: true, status });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_governor_status_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 governor status failed.',
          status: 400,
        }),
      );
    }
  });

  router.put('/runtime/governor/policies/:tenantId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      if (
        context.tenantId &&
        context.tenantId !== 'system' &&
        context.tenantId !== req.params.tenantId
      ) {
        const error = new Error(
          'Runtime V2 governor policy belongs to another tenant',
        );
        error.code = 'runtime_v2_governor_policy_forbidden';
        error.statusCode = 403;
        throw error;
      }
      const policy = await updateRuntimeV2GovernorPolicy({
        tenantId: req.params.tenantId,
        actorId: context.actorId,
        tenantActiveLimit: req.body && req.body.tenantActiveLimit,
        workbookActiveLimit: req.body && req.body.workbookActiveLimit,
        runActiveLimit: req.body && req.body.runActiveLimit,
        providerActiveLimit: req.body && req.body.providerActiveLimit,
        credentialActiveLimit:
          req.body && req.body.credentialActiveLimit,
        queueFamilyLimits: req.body && req.body.queueFamilyLimits,
        retryBudgetPerMinute:
          req.body && req.body.retryBudgetPerMinute,
        circuitFailureThreshold:
          req.body && req.body.circuitFailureThreshold,
        circuitOpenMs: req.body && req.body.circuitOpenMs,
      });
      sendJson(res, 200, { ok: true, policy });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_governor_policy_update_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 governor policy update failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/workers/:workerId/control', async (req, res) => {
    try {
      const control = await readRuntimeV2WorkerControl(
        req.params.workerId,
      );
      sendJson(res, 200, { ok: true, control });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_worker_control_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 worker control read failed.',
          status: 400,
        }),
      );
    }
  });

  router.put('/runtime/workers/:workerId/control', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const control = await updateRuntimeV2WorkerControl({
        workerId: req.params.workerId,
        actorId: context.actorId,
        draining: req.body && req.body.draining,
        queueFamilies: req.body && req.body.queueFamilies,
        reason: req.body && req.body.reason,
      });
      sendJson(res, 200, { ok: true, control });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_worker_control_update_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 worker control update failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/events/pull', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const batch = await pullRuntimeV2ServiceEvents({
        service: req.query && req.query.service,
        partition: req.query && req.query.partition,
        tenantId: context.tenantId,
        workbookId: req.query && req.query.workbookId,
        after: req.query && req.query.after,
        limit: req.query && req.query.limit,
      });
      sendJson(res, 200, { ok: true, batch });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_event_pull_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 event pull failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/events/ack', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const cursor = await acknowledgeRuntimeV2ServiceCursor({
        tenantId: context.tenantId,
        service: req.body && req.body.service,
        partition: req.body && req.body.partition,
        cursor: req.body && req.body.cursor,
      });
      sendJson(res, 200, { ok: true, cursor });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_event_ack_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 event acknowledgement failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/events/coalesced-workbook-patches', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const batch = await coalesceRuntimeV2WorkbookPatchEvents({
        service: req.query && req.query.service,
        partition: req.query && req.query.partition,
        tenantId: context.tenantId,
        workbookId: req.query && req.query.workbookId,
        after: req.query && req.query.after,
        limit: req.query && req.query.limit,
      });
      sendJson(res, 200, { ok: true, batch });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_event_coalescing_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 event coalescing failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/projections/rebuild', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const command = await enqueueRuntimeV2ProjectionRebuildCommand({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.body && req.body.sheetId,
      });
      sendJson(res, 202, { ok: true, command });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_projection_rebuild_enqueue_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 projection rebuild enqueue failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/artifacts', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await requestRuntimeV2Artifact({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.body && req.body.sheetId,
        cellId: req.body && req.body.cellId,
        artifactKind: req.body && req.body.artifactKind,
        content: req.body && req.body.content,
        mimeType: req.body && req.body.mimeType,
        fileName: req.body && req.body.fileName,
      });
      sendJson(res, result.reused ? 200 : 202, { ok: true, ...result });
    } catch (error) {
      const status =
        error && error.code === 'runtime_v2_artifact_kind_unsupported'
          ? 422
          : 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_artifact_request_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 artifact request failed.',
          status,
        }),
      );
    }
  });

  router.get('/runtime/workbooks/:workbookId/artifacts/:operationId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const operation = await readRuntimeV2ArtifactOperation({
        ...context,
        workbookId: req.params.workbookId,
        operationId: req.params.operationId,
      });
      if (!operation) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_artifact_operation_not_found',
            message: 'Runtime V2 artifact operation not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, operation });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_artifact_operation_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 artifact operation read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/conversations', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await createRuntimeV2ApprovalRequest({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.body && req.body.sheetId,
        cellId: req.body && req.body.cellId,
        prompt: req.body && req.body.prompt,
        mediaRefs: req.body && req.body.mediaRefs,
        deferredCommand: req.body && req.body.deferredCommand,
        idempotencyKey: req.body && req.body.idempotencyKey,
      });
      sendJson(res, result.reused ? 200 : 201, { ok: true, ...result });
    } catch (error) {
      const status =
        error &&
        [
          'runtime_v2_deferred_command_unsupported',
          'runtime_v2_deferred_command_scope_mismatch',
        ].includes(error.code)
          ? 422
          : 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_conversation_create_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 conversation creation failed.',
          status,
        }),
      );
    }
  });

  router.get('/runtime/workbooks/:workbookId/conversations/:conversationId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const conversation = await readRuntimeV2Conversation({
        ...context,
        workbookId: req.params.workbookId,
        conversationId: req.params.conversationId,
      });
      if (!conversation) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_conversation_not_found',
            message: 'Runtime V2 conversation not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, conversation });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_conversation_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 conversation read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/conversations/:conversationId/respond', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await respondRuntimeV2Conversation({
        workbookId: req.params.workbookId,
        conversationId: req.params.conversationId,
        ...context,
        decision: req.body && req.body.decision,
        message: req.body && req.body.message,
        responseId: req.body && req.body.responseId,
      });
      if (!result) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_conversation_not_found',
            message: 'Runtime V2 conversation not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, result.reused ? 200 : 202, { ok: true, ...result });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_conversation_response_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 conversation response failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/action-requests', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const requests = await listRuntimeV2ActionRequests({
        ...context,
        workbookId: req.params.workbookId,
        states:
          typeof req.query.states === 'string'
            ? req.query.states.split(',').map((state) => state.trim())
            : [],
      });
      sendJson(res, 200, { ok: true, requests });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_action_requests_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 action requests read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/runs', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await createRuntimeV2Run({
        workbookId: req.params.workbookId,
        ...context,
        runKind: req.body && req.body.runKind,
        revisionId: req.body && req.body.revisionId,
        portableSnapshot: req.body && req.body.portableSnapshot,
        portableSnapshotArtifactId:
          req.body && req.body.portableSnapshotArtifactId,
        portableSnapshotHash: req.body && req.body.portableSnapshotHash,
        inputBindings: req.body && req.body.inputBindings,
        resourceBindings: req.body && req.body.resourceBindings,
        steps: req.body && req.body.steps,
        deviceId: req.body && req.body.deviceId,
        idempotencyKey: req.body && req.body.idempotencyKey,
      });
      sendJson(res, result.reused ? 200 : 202, { ok: true, ...result });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code: (error && error.code) || 'runtime_v2_run_create_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 run creation failed.',
          status,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/runs/:runId/advance', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const command = await enqueueRuntimeV2RunAdvance({
        ...context,
        workbookId: req.params.workbookId,
        runId: req.params.runId,
      });
      if (!command) {
        const projection = await readRuntimeV2RunProjection({
          ...context,
          workbookId: req.params.workbookId,
          runId: req.params.runId,
        });
        if (!projection) {
          sendJson(
            res,
            404,
            buildRuntimeV2Error({
              code: 'runtime_v2_run_not_found',
              message: 'Runtime V2 run not found.',
              status: 404,
            }),
          );
          return;
        }
        sendJson(res, 200, { ok: true, command: null, projection });
        return;
      }
      sendJson(res, 202, { ok: true, command });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_run_advance_enqueue_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 run advance enqueue failed.',
          status,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/runs/:runId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const projection = await readRuntimeV2RunProjection({
        ...context,
        workbookId: req.params.workbookId,
        runId: req.params.runId,
      });
      if (!projection) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_run_projection_not_found',
            message: 'Runtime V2 run projection not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, projection });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_run_projection_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 run projection read failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/mobile/runs/:runId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const projection = await readRuntimeV2RunProjection({
        ...context,
        workbookId: req.params.workbookId,
        runId: req.params.runId,
      });
      if (!projection || projection.runKind !== 'mobile') {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_mobile_run_projection_not_found',
            message: 'Runtime V2 mobile run projection not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, projection });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_mobile_run_projection_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 mobile run projection read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/schedules', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await createRuntimeV2Schedule({
        workbookId: req.params.workbookId,
        ...context,
        targetDescriptor: req.body && req.body.targetDescriptor,
        runAt: req.body && req.body.runAt,
        recurrenceSpec: req.body && req.body.recurrenceSpec,
        timezone: req.body && req.body.timezone,
        confirmationPolicy: req.body && req.body.confirmationPolicy,
        sourceVersion: req.body && req.body.sourceVersion,
        idempotencyKey: req.body && req.body.idempotencyKey,
      });
      sendJson(res, result.reused ? 200 : 201, { ok: true, ...result });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_schedule_create_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 schedule creation failed.',
          status,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/schedules/materialize-due', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const command = await enqueueRuntimeV2ScheduleMaterialization({
        workbookId: req.params.workbookId,
        ...context,
        dueThrough: req.body && req.body.dueThrough,
        idempotencyKey: req.body && req.body.idempotencyKey,
      });
      sendJson(res, 202, { ok: true, command });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_schedule_materialization_enqueue_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 schedule materialization enqueue failed.',
          status,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/schedules/:scheduleId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const projection = await readRuntimeV2ScheduleProjection({
        ...context,
        workbookId: req.params.workbookId,
        scheduleId: req.params.scheduleId,
      });
      if (!projection) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_schedule_projection_not_found',
            message: 'Runtime V2 schedule projection not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, projection });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_schedule_projection_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 schedule projection read failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/schedules/:scheduleId/occurrences', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const occurrences = await listRuntimeV2ScheduleOccurrences({
        ...context,
        workbookId: req.params.workbookId,
        scheduleId: req.params.scheduleId,
      });
      if (!occurrences) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_schedule_not_found',
            message: 'Runtime V2 schedule not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, occurrences });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_schedule_occurrences_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 schedule occurrences read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/channels/actions', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await requestRuntimeV2ChannelAction({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.body && req.body.sheetId,
        cellId: req.body && req.body.cellId,
        connectorId: req.body && req.body.connectorId,
        credentialRef: req.body && req.body.credentialRef,
        action: req.body && req.body.action,
        input: req.body && req.body.input,
      });
      sendJson(res, result.reused ? 200 : 202, { ok: true, ...result });
    } catch (error) {
      const status =
        error &&
        [
          'runtime_v2_connector_not_allowlisted',
          'runtime_v2_channel_credential_material_forbidden',
        ].includes(error.code)
          ? 403
          : Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_channel_action_request_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 channel action request failed.',
          status,
        }),
      );
    }
  });

  router.get('/runtime/workbooks/:workbookId/channels/operations/:operationId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const operation = await readRuntimeV2ChannelOperation({
        ...context,
        workbookId: req.params.workbookId,
        operationId: req.params.operationId,
      });
      if (!operation) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_channel_operation_not_found',
            message: 'Runtime V2 channel operation not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, { ok: true, operation });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_channel_operation_read_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 channel operation read failed.',
          status: 400,
        }),
      );
    }
  });

  router.post('/runtime/workbooks/:workbookId/channels/events', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await ingestRuntimeV2ChannelEvent({
        workbookId: req.params.workbookId,
        ...context,
        sheetId: req.body && req.body.sheetId,
        cellId: req.body && req.body.cellId,
        connectorId: req.body && req.body.connectorId,
        channelId: req.body && req.body.channelId,
        providerEventId: req.body && req.body.providerEventId,
        cursor: req.body && req.body.cursor,
        payload: req.body && req.body.payload,
      });
      sendJson(res, result.reused ? 200 : 201, { ok: true, ...result });
    } catch (error) {
      const status =
        error &&
        [
          'runtime_v2_connector_not_allowlisted',
          'runtime_v2_channel_credential_material_forbidden',
        ].includes(error.code)
          ? 403
          : 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_channel_event_ingest_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 channel event ingest failed.',
          status,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/sheets/:sheetId/patch', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const result = await buildRuntimeV2WorkbookPatch({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        ...context,
        cellIds: parseCellIds(req.query && req.query.cellIds),
        range: req.query && req.query.range,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const status = Number(error && error.statusCode) || 400;
      sendJson(
        res,
        status,
        buildRuntimeV2Error({
          code:
            (error && error.code) ||
            'runtime_v2_projection_patch_failed',
          message:
            error && error.message
              ? error.message
              : 'Runtime V2 projection patch failed.',
          status,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/sheets/:sheetId/cells/:cellId', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const projection = await readRuntimeV2CellProjection({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        cellId: req.params.cellId,
        ...context,
      });
      if (!projection) {
        sendJson(
          res,
          404,
          buildRuntimeV2Error({
            code: 'runtime_v2_projection_not_found',
            message: 'Runtime V2 projection not found.',
            status: 404,
          }),
        );
        return;
      }
      sendJson(res, 200, {
        ok: true,
        projection,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_projection_read_failed',
          message: error && error.message ? error.message : 'Runtime V2 projection read failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/projections/workbooks/:workbookId/sheets/:sheetId/cells', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const cellIds = parseCellIds(req.query.cellIds);
      const result = await readRuntimeV2CellProjections({
        workbookId: req.params.workbookId,
        sheetId: req.params.sheetId,
        ...context,
        cellIds,
        range: req.query && req.query.range,
      });
      sendJson(res, 200, {
        ok: true,
        workbookId: result.workbookId,
        sheetId: result.sheetId,
        cellIds: result.cellIds,
        projections: result.projections,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_projection_batch_read_failed',
          message: error && error.message ? error.message : 'Runtime V2 projection batch read failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/runtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/timeline', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const timeline = await listRuntimeV2OwnerTimeline(
        {
          workbookId: req.params.workbookId,
          sheetId: req.params.sheetId,
          cellId: req.params.cellId,
          ...context,
        },
        { limit: req.query && req.query.limit },
      );
      sendJson(res, 200, {
        ok: true,
        timeline,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_timeline_read_failed',
          message: error && error.message ? error.message : 'Runtime V2 timeline read failed.',
          status: 400,
        }),
      );
    }
  });

  router.get('/realtime/workbooks/:workbookId/sheets/:sheetId/cells/:cellId/events', async (req, res) => {
    try {
      const context = getRequestRuntimeContext(req);
      const feed = await listRuntimeV2RealtimeEvents(
        {
          workbookId: req.params.workbookId,
          sheetId: req.params.sheetId,
          cellId: req.params.cellId,
          ...context,
        },
        {
          after: req.query && req.query.after,
          cursor: req.query && req.query.cursor,
          limit: req.query && req.query.limit,
        },
      );
      sendJson(res, 200, {
        ok: true,
        feed,
      });
    } catch (error) {
      sendJson(
        res,
        400,
        buildRuntimeV2Error({
          code: 'runtime_v2_realtime_event_feed_failed',
          message: error && error.message ? error.message : 'Runtime V2 realtime event feed failed.',
          status: 400,
        }),
      );
    }
  });

  registerRuntimeV2EnterpriseRoutes(router, {
    getRequestRuntimeContext,
  });

  router.use((req, res) => {
    sendJson(
      res,
      404,
      buildRuntimeV2Error({
        code: 'runtime_v2_route_not_found',
        message: `Runtime V2 route not found: ${String(req.method || 'GET').toUpperCase()} ${String(req.originalUrl || req.url || '')}`,
        status: 404,
      }),
    );
  });

  return router;
}
