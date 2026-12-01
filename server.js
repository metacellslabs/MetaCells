import express from 'express';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { createRequire } from 'node:module';
import fs from 'fs';
import os from 'os';
import http from 'http';
import crypto from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import util from 'node:util';
import './lib/load-env.js';
import './lib/admin-local-overrides.js';
import { connectToDatabase } from './lib/db.js';
import { getPublicAppBaseUrl } from './lib/service-defaults.js';
import {
  getMethodHandler,
  invokeMethod,
  invokeMethodWithContext,
  SYSTEM_METHOD_CONTEXT,
} from './lib/rpc.js';
import { runStartupHooks } from './lib/startup-hooks.js';
import { setupWorkbookWebSocketServer } from './server/ws.js';
import {
  buildInstallRequirements,
  getVirtualFormulaRunProjectedResultPatch,
  VirtualFormulaDefinitions,
  VirtualFormulaInstallations,
  VirtualFormulaRuns,
  VirtualFormulaRunCheckpoints,
  VirtualFormulaRunSteps,
} from './imports/api/virtual-formulas/index.js';
import { listOperationTimeline } from './imports/api/operation-runtime/index.js';
import {
  hydrateVirtualFormulaRunCheckpointRecord,
  hydrateVirtualFormulaRunRecord,
  hydrateVirtualFormulaRunStepRecord,
} from './imports/api/virtual-formulas/payload-store.js';
import {
  Sheets,
  canReadPublicWebsiteCellAsset,
  readPublicWebsiteCellHtml,
  readPublicWebsiteLinkHtml,
} from './imports/api/sheets/index.js';
import {
  acceptLocalImageGeneratorWebhook,
  acceptLocalMetacellsMediaServerWebhook,
  enqueueAIChatRequest,
} from './imports/api/ai/index.js';
import {
  AIUsageEvents,
  BillingAccounts,
  acceptStripeBillingWebhook,
  creditBillingAccountForUser,
} from './imports/api/billing/index.js';
import {
  buildAttachmentSourceValue,
} from './imports/engine/attachment-source.js';
import {
  ARTIFACT_LIFECYCLES,
  CELL_STATUSES,
  REQUIRED_CHANNEL_STATUSES,
  VIRTUAL_FORMULA_RUN_STATUSES,
  getAttachmentLifecycle,
  getCellStatusName,
  isActiveVirtualFormulaRunStatus,
  isVirtualFormulaRunStatus,
  normalizeVirtualFormulaRunStatus,
} from './imports/lib/cell-state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const runtimeRequire = createRequire(import.meta.url);
const execFile = util.promisify(execFileCallback);
const PANDOC_CLI = process.env.PANDOC_PATH || 'pandoc';
const repoRoot = path.resolve(__dirname, '../..');
const codexReviewQueuePath = path.join(repoRoot, 'codex', 'user-review-queue.json');
const MOBILE_RUN_STATUS_ACTIVE_CACHE_TTL_MS = 1_500;
const MOBILE_RUN_STATUS_TERMINAL_CACHE_TTL_MS = 5_000;
const mobileRunStatusCache = new Map();
const mobileRunStatusInflight = new Map();

function hasOptionalRuntimeModule(specifier) {
  try {
    runtimeRequire.resolve(specifier);
    return true;
  } catch (_error) {
    return false;
  }
}

// --- Import all API modules (triggers registerMethods calls) ---
import './imports/api/settings/index.js';
import './imports/api/sheets/index.js';
import './imports/api/ai/index.js';
import './imports/api/automations/index.js';
import './imports/api/billing/index.js';
import './imports/api/email/index.js';
import './imports/api/jobs/index.js';
import './imports/api/operation-runtime/index.js';
import './imports/api/files/index.js';
import './imports/api/hub/index.js';
import './imports/api/artifacts/index.js';
import './imports/api/assistant/index.js';
import './imports/api/schedules/index.js';
import './imports/api/testing/index.js';
import './imports/api/provider-packages/index.js';
import './imports/api/tickets/index.js';

// --- Import channel system ---
import { startChannelPollingWorker } from './imports/api/channels/server/index.js';

// --- Import startup validation ---
import { validateDiscoveredFormulasOnServer } from './imports/startup/server/validate-formulas.js';
import { validateDiscoveredAIProvidersOnServer } from './imports/startup/server/validate-ai-providers.js';
import { validateDiscoveredChannelConnectorsOnServer } from './imports/startup/server/validate-channel-connectors.js';

// --- Import route handlers ---
import { createArtifactMiddleware } from './imports/api/artifacts/server.js';
import { createChannelEventAttachmentMiddleware } from './imports/api/channels/events-server.js';
import { shouldPreferAttachmentArtifactContent } from './imports/lib/attachment-text-placeholder.js';
import { createChannelExtensionMiddleware } from './imports/api/channels/server/web-middleware.js';
import { setupCallerLiveWebSocketServer } from './imports/api/channels/server/handlers/voice.js';
import {
  authenticateAppRequest,
  createAppAuthMiddleware,
  registerAppAuthRoutes,
} from './imports/api/auth/server.js';
import { AppUsers } from './imports/api/auth/index.js';
import { registerMobilePushRoutes } from './imports/api/push/server.js';
import { createRuntimeV2Router } from './imports/api/runtime-v2/server.js';
import { startRuntimeV2CommandWorker } from './imports/api/runtime-v2/worker.js';

// --- Import init functions ---
import { initSettings, getJobSettingsSync } from './imports/api/settings/index.js';
import {
  initSheets,
  startSheetsStartupSelfHealBackground,
} from './imports/api/sheets/index.js';
import {
  JOB_STATUS,
  getJobsBackendKind,
  registerJobsRuntimeHooks,
  startJobsWorker,
} from './imports/api/jobs/index.js';
import {
  Jobs,
  hydrateJobRecordPayload,
} from './imports/api/jobs/store.js';

// --- Import runtime role ---
import {
  getRuntimeRole,
  isWebRuntime,
  isWorkerRuntime,
} from './imports/startup/server/runtime-role.js';
import {
  buildArtifactPath,
  createBinaryArtifact,
  getArtifactById,
  getArtifactBinary,
  getArtifactText,
  parseAttachmentSourceValue,
} from './imports/api/artifacts/index.js';
import { compactWorkbookCellRecordPayload } from './imports/api/sheets/cell-payload-store.js';
import { buildSimplePdfBase64 } from './imports/engine/pdf-utils.js';
import { debugLog } from './imports/lib/debug-log.js';
import { normalizeAttachmentThumbnails } from './imports/lib/attachment-thumbnails.js';
import {
  logOperationalError,
  logOperationalEvent,
} from './lib/operational-log.js';

// --- Build Express app ---
const app = express();
const server = http.createServer(app);
const requireAppAuth = createAppAuthMiddleware();
let workbookWss = null;
let callerLiveWss = null;
let shuttingDown = false;
let runtimeV2CommandWorker = null;
const activeSockets = new Set();
const SERVER_STARTUP_TIMEOUT_MS = 30_000;
const REQUEST_BODY_LIMIT = '500mb';
const ENABLE_ACCESS_LOGS = !/^(0|false|no|off)$/i.test(
  String(process.env.METACELLS_ACCESS_LOGS || 'true'),
);
const SKIP_HEALTH_ACCESS_LOGS = !/^(0|false|no|off)$/i.test(
  String(process.env.METACELLS_ACCESS_LOG_SKIP_HEALTH || 'true'),
);
const ACCESS_LOG_NOISY_RPC_METHODS = new Set([
  'ai.setSourceEditLock',
  'actions.listPending',
  'settings.get',
  'sheets.getSyncState',
  'sheets.one',
]);

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

async function withTimeout(promise, label, timeoutMs = SERVER_STARTUP_TIMEOUT_MS) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${String(label || 'server startup step')} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        unrefTimer(timer);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function captureRawBody(req, _res, buffer) {
  if (!buffer || !buffer.length) return;
  req.rawBody = Buffer.from(buffer);
}

function getRequestIp(req) {
  const forwarded = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  if (forwarded) return forwarded;
  return String(req.socket?.remoteAddress || req.ip || '').trim();
}

function shouldSkipAccessLog(req, res) {
  const path = String(req.originalUrl || req.url || '');
  if (!path.startsWith('/api')) return true;
  if (
    SKIP_HEALTH_ACCESS_LOGS &&
    path === '/api/auth/config' &&
    Number(res.statusCode || 0) < 400
  ) {
    return true;
  }
  const rpcLog =
    req && req._metacellsRpcLog && typeof req._metacellsRpcLog === 'object'
      ? req._metacellsRpcLog
      : null;
  const rpcMethod = String((rpcLog && rpcLog.rpcMethod) || '').trim();
  const rpcDurationMs = Number(rpcLog && rpcLog.rpcDurationMs) || 0;
  const rpcSlow = rpcLog && rpcLog.rpcSlow === true;
  if (
    Number(res.statusCode || 0) < 400 &&
    !rpcSlow &&
    ACCESS_LOG_NOISY_RPC_METHODS.has(rpcMethod) &&
    rpcDurationMs < 50
  ) {
    return true;
  }
  return false;
}

function createAccessLogMiddleware() {
  return function accessLogMiddleware(req, res, next) {
    if (!ENABLE_ACCESS_LOGS) {
      next();
      return;
    }
    const startedAt = Date.now();
    res.on('finish', () => {
      if (shouldSkipAccessLog(req, res)) return;
      const durationMs = Date.now() - startedAt;
      const userId = String(
        req?.auth?.user?.id || req?.user?.id || req?.auth?.user?._id || req?.user?._id || '',
      ).trim();
      const rpcLog =
        req && req._metacellsRpcLog && typeof req._metacellsRpcLog === 'object'
          ? req._metacellsRpcLog
          : null;
      const safeRpcLog = rpcLog
        ? {
            ...(Object.prototype.hasOwnProperty.call(rpcLog, 'rpcMethod')
              ? { method: String(rpcLog.rpcMethod || '') }
              : {}),
            ...(Object.prototype.hasOwnProperty.call(rpcLog, 'rpcDurationMs')
              ? { durationMs: Number(rpcLog.rpcDurationMs || 0) || 0 }
              : {}),
            ...(Object.prototype.hasOwnProperty.call(rpcLog, 'rpcSlow')
              ? { slow: rpcLog.rpcSlow === true }
              : {}),
            ...(rpcLog.rpcSlowDetail &&
            typeof rpcLog.rpcSlowDetail === 'object' &&
            !Array.isArray(rpcLog.rpcSlowDetail)
              ? {
                  detail: rpcLog.rpcSlowDetail,
                }
              : {}),
          }
        : null;
      logOperationalEvent(
        Number(res.statusCode || 0) >= 500
          ? 'error'
          : Number(res.statusCode || 0) >= 400
            ? 'warn'
            : 'info',
        'web',
        'http.request',
        {
          method: String(req.method || ''),
          path: String(req.originalUrl || req.url || ''),
          statusCode: Number(res.statusCode || 0),
          durationMs,
          ip: getRequestIp(req),
          userId,
          requestContentLength: Number(req.headers['content-length'] || 0) || 0,
          responseContentLength: Number(res.getHeader('content-length') || 0) || 0,
          ...(safeRpcLog && Object.keys(safeRpcLog).length
            ? { rpc: safeRpcLog }
            : {}),
        },
      );
    });
    next();
  };
}

function normalizeOrigin(value) {
  const raw = normalizeText(value).replace(/\/+$/g, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch (_error) {
    return '';
  }
}

function listAllowedCorsOrigins() {
  return String(
    process.env.METACELLS_CORS_ALLOWED_ORIGINS ||
      process.env.METACELLS_WEB_ALLOWED_ORIGINS ||
      '',
  )
    .split(',')
    .map((item) => normalizeOrigin(item))
    .filter(Boolean);
}

function isCorsProtectedPath(pathname) {
  const normalizedPath = normalizeText(pathname).split('?')[0] || '';
  return (
    normalizedPath === '/api' ||
    normalizedPath.startsWith('/api/') ||
    normalizedPath === '/artifacts' ||
    normalizedPath.startsWith('/artifacts/') ||
    normalizedPath === '/channel-events' ||
    normalizedPath.startsWith('/channel-events/')
  );
}

function createCorsMiddleware() {
  return function corsMiddleware(req, res, next) {
    const requestPath = normalizeText(req.originalUrl || req.url || '');
    if (!isCorsProtectedPath(requestPath)) {
      next();
      return;
    }

    const requestOrigin = normalizeOrigin(req.headers.origin);
    if (!requestOrigin) {
      next();
      return;
    }

    const allowedOrigins = listAllowedCorsOrigins();
    if (!allowedOrigins.includes(requestOrigin)) {
      if (String(req.method || '').toUpperCase() === 'OPTIONS') {
        res.status(403).end();
        return;
      }
      next();
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Accept, Range, X-Requested-With',
    );
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Accept-Ranges, Content-Disposition, Content-Length, Content-Range, Content-Type',
    );
    res.setHeader('Access-Control-Max-Age', '600');

    if (String(req.method || '').toUpperCase() === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

server.on('connection', (socket) => {
  activeSockets.add(socket);
  socket.on('close', () => {
    activeSockets.delete(socket);
  });
});

app.use(createCorsMiddleware());
app.use(express.json({ limit: REQUEST_BODY_LIMIT, verify: captureRawBody }));
app.use(express.urlencoded({ extended: true, limit: REQUEST_BODY_LIMIT, verify: captureRawBody }));
app.use(createAccessLogMiddleware());
registerAppAuthRoutes(app);
registerMobilePushRoutes(app, requireAppAuth);
app.use('/api/v2', createRuntimeV2Router({ requireAuth: requireAppAuth }));

function buildInlineContentDisposition(fileName) {
  const raw =
    String(fileName || 'artifact')
      .replace(/[\r\n"]/g, '_')
      .trim() || 'artifact';
  const asciiFallback =
    raw.replace(/[^\x20-\x7E]/g, '_').replace(/\\/g, '_').trim() || 'artifact';
  const encoded = encodeURIComponent(raw)
    .replace(/['()]/g, (match) =>
      `%${match.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    .replace(/\*/g, '%2A');
  if (asciiFallback === raw) {
    return `inline; filename="${asciiFallback}"`;
  }
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function isHtmlContentType(contentType) {
  return /^text\/html(?:\s*;|$)/i.test(String(contentType || '').trim());
}

function buildPublicWebsiteWrapperCsp() {
  return [
    "default-src 'none'",
    "script-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'self' data:",
    "img-src data: https: http:",
    "media-src data: https: http:",
    "style-src 'unsafe-inline'",
    "font-src data: https: http:",
  ].join('; ');
}

function buildPublicWebsiteArtifactCsp() {
  return [
    'sandbox allow-scripts allow-forms allow-popups',
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob: https: http:",
    "base-uri 'none'",
    "form-action https: http:",
    "frame-src 'self' data: https: http:",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' data: blob: https: http:",
    "style-src 'unsafe-inline' https: http:",
    "font-src 'self' data: https: http:",
  ].join('; ');
}

app.get('/public/website-asset/:sheetId/:activeSheetId/:cellId/:artifactId', async (req, res) => {
  try {
    const sheetId = String(req.params && req.params.sheetId ? req.params.sheetId : '').trim();
    const activeSheetId = String(
      req.params && req.params.activeSheetId ? req.params.activeSheetId : '',
    ).trim();
    const cellId = String(req.params && req.params.cellId ? req.params.cellId : '')
      .trim()
      .toUpperCase();
    const artifactId = String(
      req.params && req.params.artifactId ? req.params.artifactId : '',
    ).trim();
    const allowed = await canReadPublicWebsiteCellAsset(
      sheetId,
      activeSheetId,
      cellId,
      artifactId,
    );
    if (!allowed) {
      return res.status(404).type('text/plain; charset=utf-8').send('Asset not found');
    }
    const artifact = await getArtifactById(artifactId);
    if (!artifact) {
      return res.status(404).type('text/plain; charset=utf-8').send('Asset not found');
    }
    const contentType = String(artifact.mimeType || 'application/octet-stream').trim();
    const fileName = String(artifact.fileName || artifact.name || 'asset').trim();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', buildInlineContentDisposition(fileName));
    if (isHtmlContentType(contentType)) {
      res.setHeader('Content-Security-Policy', buildPublicWebsiteArtifactCsp());
    }
    if (String(artifact.kind || '').trim().toLowerCase() === 'text') {
      const text = await getArtifactText(artifactId);
      return res.type(contentType || 'text/plain; charset=utf-8').send(String(text || ''));
    }
    const binary = await getArtifactBinary(artifactId);
    if (!binary || !binary.buffer) {
      return res.status(404).type('text/plain; charset=utf-8').send('Asset not found');
    }
    return res
      .type(String(binary.mimeType || contentType || 'application/octet-stream'))
      .send(Buffer.isBuffer(binary.buffer) ? binary.buffer : Buffer.from(binary.buffer));
  } catch (error) {
    return res.status(500).type('text/plain; charset=utf-8').send('Failed to load asset');
  }
});

app.get([
  '/public/website/:sheetId/:activeSheetId/:cellId',
  '/public/website/:sheetId/:activeSheetId/:cellId/:fileName',
], async (req, res) => {
  try {
    const sheetId = String(req.params && req.params.sheetId ? req.params.sheetId : '').trim();
    const activeSheetId = String(
      req.params && req.params.activeSheetId ? req.params.activeSheetId : '',
    ).trim();
    const cellId = String(req.params && req.params.cellId ? req.params.cellId : '')
      .trim()
      .toUpperCase();
    const html = await readPublicWebsiteCellHtml(sheetId, activeSheetId, cellId);
    if (!html) {
      return res.status(404).type('text/plain; charset=utf-8').send('Website not found');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', buildPublicWebsiteWrapperCsp());
    return res.send(html);
  } catch (error) {
    return res.status(500).type('text/plain; charset=utf-8').send('Failed to load website');
  }
});

app.get('/w/:code', async (req, res) => {
  try {
    const code = String(req.params && req.params.code ? req.params.code : '').trim();
    const html = await readPublicWebsiteLinkHtml(code);
    if (!html) {
      return res.status(404).type('text/plain; charset=utf-8').send('Website not found');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', buildPublicWebsiteWrapperCsp());
    return res.send(html);
  } catch (error) {
    return res.status(500).type('text/plain; charset=utf-8').send('Failed to load website');
  }
});
app.post(
  '/api/providers/image-generator/webhook/:token',
  express.raw({ type: () => true, limit: REQUEST_BODY_LIMIT, verify: captureRawBody }),
  async (req, res) => {
    try {
      const result = await acceptLocalImageGeneratorWebhook(req.params.token, {
        contentType: req.headers['content-type'],
        rawBody: Buffer.isBuffer(req.body) ? req.body : req.rawBody,
      });
      res.status(Number(result?.statusCode) || 200).json(
        result && typeof result.body === 'object' ? result.body : { ok: true },
      );
    } catch (error) {
      res.status(500).json({
        error: error && error.message ? error.message : 'Image generator webhook failed',
      });
    }
  },
);
app.post('/api/providers/metacells-media-server/webhook/:token', async (req, res) => {
  try {
    const result = await acceptLocalMetacellsMediaServerWebhook(req.params.token, {
      body: req.body,
      rawBody: req.rawBody,
    });
    res.status(Number(result?.statusCode) || 200).json(
      result && typeof result.body === 'object' ? result.body : { ok: true },
    );
  } catch (error) {
    res.status(500).json({
      error: error && error.message ? error.message : 'Video generator webhook failed',
    });
  }
});
app.post('/api/billing/stripe/webhook', async (req, res) => {
  try {
    const result = await acceptStripeBillingWebhook({
      rawBody: req.rawBody,
      signatureHeader: req.headers['stripe-signature'],
    });
    res.status(200).json(result);
  } catch (error) {
    res.status(400).json({
      error: error && error.message ? error.message : 'Stripe billing webhook failed',
    });
  }
});

app.get('/api/marketplace/workbooks/:solutionId', async (req, res) => {
  try {
    const solutionId = normalizeText(req.params && req.params.solutionId);
    if (!solutionId) {
      res.status(400).json({
        error: 'Workbook id is required.',
        errorType: 'marketplace-workbook-id-required',
      });
      return;
    }
    const workbooks = await invokeMethodWithContext(
      SYSTEM_METHOD_CONTEXT,
      'hub.listMarketplaceWorkbooks',
      '',
    );
    const workbook = (Array.isArray(workbooks) ? workbooks : []).find(
      (item) =>
        item &&
        (normalizeText(item.id) === solutionId || normalizeText(item.slug) === solutionId),
    );
    if (!workbook) {
      res.status(404).json({
        error: 'Marketplace workbook not found.',
        errorType: 'marketplace-workbook-not-found',
      });
      return;
    }
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ workbook });
  } catch (error) {
    res.status(500).json({
      error: error && error.message ? error.message : 'Failed to load marketplace workbook.',
      errorType: 'marketplace-workbook-load-failed',
    });
  }
});

app.get('/api/admin/data', async (req, res) => {
  try {
    if (!requireAdminDataToken(req, res)) return;
    const limit = Number.parseInt(String(req.query?.limit || '250'), 10);
    const payload = await buildAdminDataPayload({
      limit: Number.isFinite(limit) ? limit : 250,
    });
    res.set('Cache-Control', 'no-store');
    res.json(payload);
  } catch (error) {
    res.status(500).json({
      error: error && error.message ? error.message : 'Failed to build admin data.',
      errorType: 'admin-data-failed',
    });
  }
});

app.post('/api/admin/users/:userId/billing/credit', async (req, res) => {
  try {
    if (!requireAdminDataToken(req, res)) return;
    const userId = normalizeText(req.params.userId);
    const amountCents = adminCents(req.body && req.body.amountCents);
    const reason = normalizeText(req.body && req.body.reason).slice(0, 240);
    if (!userId) {
      res.status(400).json({
        error: 'userId is required.',
        errorType: 'admin-credit-user-required',
      });
      return;
    }
    if (amountCents <= 0) {
      res.status(400).json({
        error: 'amountCents must be a positive integer.',
        errorType: 'admin-credit-amount-invalid',
      });
      return;
    }
    const user = await AppUsers.findOneAsync({ _id: userId });
    if (!user) {
      res.status(404).json({
        error: 'User not found.',
        errorType: 'admin-credit-user-not-found',
      });
      return;
    }
    const ledger = await creditBillingAccountForUser(userId, amountCents, {
      source: 'admin_credit',
      idempotencyKey: `admin-credit:${userId}:${crypto.randomUUID()}`,
      metadata: {
        reason,
        actor: 'admin-data-api',
      },
    });
    const account = await BillingAccounts.findOneAsync({ userId });
    res.status(201).json({
      user: {
        id: userId,
        email: normalizeText(user.email),
        name: normalizeText(user.name),
      },
      ledger: {
        id: normalizeText(ledger && ledger._id),
        amountCents: adminCents(ledger && ledger.amountCents),
        currency: normalizeText(ledger && ledger.currency).toLowerCase() || 'eur',
        createdAt: adminIsoDate(ledger && ledger.createdAt),
      },
      account: {
        id: normalizeText(account && account._id),
        balanceCents: adminCents(account && account.availableCents),
        reservedCents: adminCents(account && account.reservedCents),
        currency: normalizeText(account && account.currency).toLowerCase() || 'eur',
      },
    });
  } catch (error) {
    res.status(400).json({
      error: error && error.message ? error.message : 'Failed to credit user balance.',
      errorType: 'admin-credit-failed',
    });
  }
});

app.post('/api/admin/review-queue', async (req, res) => {
  try {
    if (!requireAdminDataToken(req, res)) return;
    const item = buildCodexReviewQueueItem(req.body || {});
    const queue = await readCodexReviewQueue();
    const existingIds = new Set((queue.items || []).map((candidate) => String(candidate.id || '')));
    let candidate = item;
    let suffix = 2;
    while (existingIds.has(candidate.id)) {
      candidate = { ...item, id: `${item.id}-${suffix}` };
      suffix += 1;
    }
    const nextQueue = {
      ...queue,
      items: [...(queue.items || []), candidate],
    };
    await fs.promises.writeFile(codexReviewQueuePath, `${JSON.stringify(nextQueue, null, 2)}\n`, 'utf8');
    res.status(201).json({ item: candidate });
  } catch (error) {
    res.status(400).json({
      error: error && error.message ? error.message : 'Failed to add review queue item.',
      errorType: 'review-queue-add-failed',
    });
  }
});

function normalizeMobileText(value) {
  return String(value || '').trim();
}

function normalizeText(value) {
  return normalizeMobileText(value);
}

function getAdminDataToken() {
  return normalizeText(process.env.METACELLS_ADMIN_DATA_TOKEN);
}

function getBearerToken(req) {
  const header = normalizeText(req && req.headers ? req.headers.authorization : '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? normalizeText(match[1]) : '';
}

function safeAdminTokenEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  if (!leftBuffer.length || leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function requireAdminDataToken(req, res) {
  const expected = getAdminDataToken();
  if (!expected) {
    res.status(503).json({
      error: 'Admin data endpoint is not configured.',
      errorType: 'admin-data-token-not-configured',
    });
    return false;
  }
  const provided = getBearerToken(req);
  if (!safeAdminTokenEqual(provided, expected)) {
    res.status(401).set('WWW-Authenticate', 'Bearer').json({
      error: 'Unauthorized',
      errorType: 'admin-data-unauthorized',
    });
    return false;
  }
  return true;
}

function normalizeAdminReviewDate(value) {
  const source = normalizeText(value);
  if (!source) return new Date().toISOString().slice(0, 10);
  const parsed = new Date(source);
  if (!Number.isFinite(parsed.getTime())) return source.slice(0, 32);
  return parsed.toISOString().slice(0, 10);
}

function slugifyAdminReviewTitle(value) {
  const slug = normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'review-item';
}

function normalizeAdminReviewScope(value) {
  const scope = normalizeText(value) || 'apps/app';
  if (scope === 'repo' || scope === 'quality') return scope;
  if (/^apps\/[a-z0-9_-]+$/i.test(scope)) return scope;
  throw new Error('sessionScope must be repo, quality, or apps/<app-or-service-id>.');
}

function adminReviewAppIdFromScope(value) {
  const scope = normalizeAdminReviewScope(value);
  const parts = scope.split('/').filter(Boolean);
  if (parts[0] === 'apps' && parts[1]) return parts[1];
  return scope === 'repo' || scope === 'quality' ? 'global' : scope;
}

function normalizeAdminReviewAppId(value, sessionScope) {
  const appId = normalizeText(value) || adminReviewAppIdFromScope(sessionScope);
  if (/^[a-z0-9_-]+$/i.test(appId)) return appId;
  throw new Error('appId must contain only letters, numbers, hyphens, or underscores.');
}

function normalizeAdminReviewStatus(value) {
  const status = normalizeText(value) || 'open';
  if (['open', 'approved', 'needs-changes', 'dismissed'].includes(status)) return status;
  throw new Error('status must be open, approved, needs-changes, or dismissed.');
}

function normalizeAdminReviewPriority(value) {
  const priority = normalizeText(value) || 'normal';
  if (['low', 'normal', 'high', 'blocking'].includes(priority)) return priority;
  throw new Error('priority must be low, normal, high, or blocking.');
}

async function readCodexReviewQueue() {
  try {
    const body = await fs.promises.readFile(codexReviewQueuePath, 'utf8');
    const parsed = JSON.parse(body);
    return {
      schemaVersion: Number(parsed.schemaVersion) || 1,
      purpose: normalizeText(parsed.purpose) || 'Queue of completed Codex work that needs user verification, admin-dashboard review, or user comments.',
      items: Array.isArray(parsed.items) ? parsed.items : [],
    };
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        schemaVersion: 1,
        purpose: 'Queue of completed Codex work that needs user verification, admin-dashboard review, or user comments.',
        items: [],
      };
    }
    throw error;
  }
}

function buildCodexReviewQueueItem(body) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const title = normalizeText(source.title);
  const check = normalizeText(source.check);
  if (!title) throw new Error('title is required.');
  if (!check) throw new Error('check is required.');
  const createdAt = normalizeAdminReviewDate(source.createdAt);
  const sessionScope = normalizeAdminReviewScope(source.sessionScope);
  const id = normalizeText(source.id) || `review-${createdAt}-${slugifyAdminReviewTitle(title)}`;
  if (!/^review-[a-z0-9][a-z0-9_-]*(?:-[a-z0-9][a-z0-9_-]*)*$/i.test(id)) {
    throw new Error('id must start with review- and contain only letters, numbers, hyphens, or underscores.');
  }
  return {
    id,
    createdAt,
    status: normalizeAdminReviewStatus(source.status),
    priority: normalizeAdminReviewPriority(source.priority),
    source: normalizeText(source.source) || 'codex',
    sessionScope,
    appId: normalizeAdminReviewAppId(source.appId, sessionScope),
    title,
    summary: normalizeText(source.summary),
    files: Array.isArray(source.files)
      ? source.files.map((file) => normalizeText(file)).filter(Boolean).slice(0, 50)
      : [],
    check,
    comments: Array.isArray(source.comments) ? source.comments.slice(0, 20) : [],
  };
}

function adminCents(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : 0;
}

function adminCount(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : 0;
}

function adminIsoDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) return String(value);
  return date.toISOString();
}

async function buildAdminUsersPayload({ limit = 250, now = new Date() } = {}) {
  const normalizedLimit = Math.max(1, Math.min(1000, Number(limit) || 250));
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const users = await AppUsers.find(
    {},
    { sort: { lastLoginAt: -1, updatedAt: -1, createdAt: -1 }, limit: normalizedLimit },
  ).fetchAsync();
  const accounts = await BillingAccounts.find({}).fetchAsync();
  const accountsByUserId = new Map();
  accounts.forEach((account) => {
    const userId = normalizeText(account && (account.userId || account.ownerId));
    if (userId) accountsByUserId.set(userId, account);
  });
  const usageEvents = await AIUsageEvents.find({
    createdAt: { $gte: monthStart },
  }).fetchAsync();
  const usageByUserId = new Map();
  usageEvents.forEach((event) => {
    const userId = normalizeText(event && event.userId);
    if (!userId) return;
    const bucket = usageByUserId.get(userId) || { dailyTokens: 0, monthlyTokens: 0 };
    const createdAt = event && event.createdAt instanceof Date
      ? event.createdAt
      : new Date(String(event && event.createdAt ? event.createdAt : ''));
    const totalTokens =
      adminCount(event && event.totalTokens) ||
      adminCount(event && event.inputTokens) + adminCount(event && event.outputTokens);
    if (Number.isFinite(createdAt.getTime()) && createdAt >= dayStart) {
      bucket.dailyTokens += totalTokens;
    }
    bucket.monthlyTokens += totalTokens;
    usageByUserId.set(userId, bucket);
  });
  return {
    generatedAt: now.toISOString(),
    environmentId: normalizeText(process.env.METACELLS_ENVIRONMENT_ID) || '',
    period: {
      dailySince: dayStart.toISOString(),
      monthlySince: monthStart.toISOString(),
    },
    users: users.map((user) => {
      const userId = normalizeText(user && (user._id || user.id));
      const account = accountsByUserId.get(userId) || {};
      const usage = usageByUserId.get(userId) || {};
      return {
        id: userId,
        name: normalizeText(user && user.name),
        email: normalizeText(user && user.email),
        registeredAt: adminIsoDate(user && user.createdAt),
        lastAccessAt: adminIsoDate(user && (user.lastAccessAt || user.lastLoginAt || user.updatedAt)),
        balanceCents: adminCents(account.availableCents),
        reservedCents: adminCents(account.reservedCents),
        currency: normalizeText(account.currency || 'eur').toLowerCase() || 'eur',
        dailyTokens: adminCount(usage.dailyTokens),
        monthlyTokens: adminCount(usage.monthlyTokens),
      };
    }),
  };
}

function adminProviderKey(event) {
  const providerId = normalizeText(event && event.providerId);
  const providerType = normalizeText(event && event.providerType);
  return providerId || providerType || 'unknown';
}

async function buildAdminFinancePayload({ now = new Date() } = {}) {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const events = await AIUsageEvents.find({}).fetchAsync();
  const buckets = new Map();
  events.forEach((event) => {
    const providerKey = adminProviderKey(event);
    const currency = normalizeText(event && event.currency).toLowerCase() || 'eur';
    const bucketKey = `${providerKey}\n${currency}`;
    const bucket = buckets.get(bucketKey) || {
      providerKey,
      providerId: normalizeText(event && event.providerId),
      providerType: normalizeText(event && event.providerType),
      currency,
      calls: 0,
      managedCalls: 0,
      totalTokens: 0,
      providerCostCents: 0,
      userChargeCents: 0,
      dailyProviderCostCents: 0,
      dailyUserChargeCents: 0,
      monthlyProviderCostCents: 0,
      monthlyUserChargeCents: 0,
    };
    const createdAt = event && event.createdAt instanceof Date
      ? event.createdAt
      : new Date(String(event && event.createdAt ? event.createdAt : ''));
    const providerCostCents = adminCents(event && event.providerCostCents);
    const userChargeCents = adminCents(event && event.costCents);
    const totalTokens =
      adminCount(event && event.totalTokens) ||
      adminCount(event && event.inputTokens) + adminCount(event && event.outputTokens);
    bucket.calls += 1;
    bucket.managedCalls += event && event.managed ? 1 : 0;
    bucket.totalTokens += totalTokens;
    bucket.providerCostCents += providerCostCents;
    bucket.userChargeCents += userChargeCents;
    if (Number.isFinite(createdAt.getTime()) && createdAt >= dayStart) {
      bucket.dailyProviderCostCents += providerCostCents;
      bucket.dailyUserChargeCents += userChargeCents;
    }
    if (Number.isFinite(createdAt.getTime()) && createdAt >= monthStart) {
      bucket.monthlyProviderCostCents += providerCostCents;
      bucket.monthlyUserChargeCents += userChargeCents;
    }
    buckets.set(bucketKey, bucket);
  });
  const providers = Array.from(buckets.values()).map((row) => {
    const providerCostCents = adminCents(row.providerCostCents);
    const userChargeCents = adminCents(row.userChargeCents);
    const dailyProviderCostCents = adminCents(row.dailyProviderCostCents);
    const dailyUserChargeCents = adminCents(row.dailyUserChargeCents);
    const monthlyProviderCostCents = adminCents(row.monthlyProviderCostCents);
    const monthlyUserChargeCents = adminCents(row.monthlyUserChargeCents);
    return {
      providerKey: adminProviderKey(row),
      providerId: normalizeText(row.providerId),
      providerType: normalizeText(row.providerType),
      currency: normalizeText(row.currency).toLowerCase() || 'eur',
      calls: adminCount(row.calls),
      managedCalls: adminCount(row.managedCalls),
      totalTokens: adminCount(row.totalTokens),
      providerCostCents,
      userChargeCents,
      profitCents: userChargeCents - providerCostCents,
      dailyProviderCostCents,
      dailyUserChargeCents,
      dailyProfitCents: dailyUserChargeCents - dailyProviderCostCents,
      monthlyProviderCostCents,
      monthlyUserChargeCents,
      monthlyProfitCents: monthlyUserChargeCents - monthlyProviderCostCents,
    };
  });
  providers.sort((left, right) => {
    const revenueDiff = right.userChargeCents - left.userChargeCents;
    if (revenueDiff) return revenueDiff;
    const costDiff = right.providerCostCents - left.providerCostCents;
    if (costDiff) return costDiff;
    return left.providerKey.localeCompare(right.providerKey);
  });
  const totals = providers.reduce(
    (acc, provider) => {
      acc.providerCostCents += provider.providerCostCents;
      acc.userChargeCents += provider.userChargeCents;
      acc.profitCents += provider.profitCents;
      acc.dailyProviderCostCents += provider.dailyProviderCostCents;
      acc.dailyUserChargeCents += provider.dailyUserChargeCents;
      acc.dailyProfitCents += provider.dailyProfitCents;
      acc.monthlyProviderCostCents += provider.monthlyProviderCostCents;
      acc.monthlyUserChargeCents += provider.monthlyUserChargeCents;
      acc.monthlyProfitCents += provider.monthlyProfitCents;
      acc.calls += provider.calls;
      acc.totalTokens += provider.totalTokens;
      return acc;
    },
    {
      currency: 'eur',
      providerCostCents: 0,
      userChargeCents: 0,
      profitCents: 0,
      dailyProviderCostCents: 0,
      dailyUserChargeCents: 0,
      dailyProfitCents: 0,
      monthlyProviderCostCents: 0,
      monthlyUserChargeCents: 0,
      monthlyProfitCents: 0,
      calls: 0,
      totalTokens: 0,
    },
  );
  return {
    generatedAt: now.toISOString(),
    environmentId: normalizeText(process.env.METACELLS_ENVIRONMENT_ID) || '',
    period: {
      dailySince: dayStart.toISOString(),
      monthlySince: monthStart.toISOString(),
    },
    totals,
    providers,
  };
}

async function buildAdminDataPayload(options = {}) {
  const limit = Math.max(1, Math.min(1000, Number(options.limit) || 250));
  const now = new Date();
  const [users, finance] = await Promise.all([
    buildAdminUsersPayload({ limit, now }),
    buildAdminFinancePayload({ now }),
  ]);
  return {
    generatedAt: now.toISOString(),
    appId: 'app',
    environmentId: normalizeText(process.env.METACELLS_ENVIRONMENT_ID) || '',
    users,
    finance,
  };
}

const MOBILE_RESOURCE_BINDING_CELL_IDS = [
  'Z1',
  'Z2',
  'Z3',
  'Z4',
  'Z5',
  'Z6',
  'Z7',
  'Z8',
];
const MOBILE_SUMMARY_GENERIC_STATUSES = Object.freeze([
  VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
  'complete',
  'done',
  'finalize',
  'finalized',
]);
const MOBILE_BACKEND_BASE_URL = normalizeMobileText(getPublicAppBaseUrl());

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function buildAppAbsoluteUrl(routePath) {
  const normalizedPath = String(routePath || '').trim();
  if (!normalizedPath) return MOBILE_BACKEND_BASE_URL;
  return `${MOBILE_BACKEND_BASE_URL}${normalizedPath.startsWith('/') ? '' : '/'}${normalizedPath}`;
}

function buildRpcContextFromRequest(req) {
  const auth =
    req && req.auth && typeof req.auth === 'object' ? req.auth : null;
  const user =
    auth && auth.user && typeof auth.user === 'object'
      ? auth.user
      : req && req.user && typeof req.user === 'object'
        ? req.user
        : null;
  return {
    auth,
    user,
    userId: String((user && (user.id || user._id)) || '').trim(),
    system: !!(auth && auth.system === true),
    request: req || null,
  };
}

function isReportTab(tab) {
  return !!tab && (tab.type === 'report' || normalizeMobileText(tab.id) === 'report');
}

function buildWorkbookLinks(sheetDocumentId, workbook) {
  const workbookId = normalizeMobileText(sheetDocumentId);
  const normalizedWorkbook = asPlainObject(workbook);
  const tabs = Array.isArray(normalizedWorkbook.tabs) ? normalizedWorkbook.tabs : [];
  const activeTabId = normalizeMobileText(normalizedWorkbook.activeTabId);
  const activeReportTab =
    tabs.find((tab) => isReportTab(tab) && normalizeMobileText(tab.id) === activeTabId) || null;
  const fallbackReportTab = tabs.find((tab) => isReportTab(tab)) || null;
  const reportTabId = normalizeMobileText(
    (activeReportTab && activeReportTab.id) || (fallbackReportTab && fallbackReportTab.id),
  );
  return {
    workbookUrl: workbookId
      ? buildAppAbsoluteUrl(`/metacell/${encodeURIComponent(workbookId)}`)
      : '',
    reportUrl:
      workbookId && reportTabId
        ? buildAppAbsoluteUrl(
            `/report/${encodeURIComponent(workbookId)}/${encodeURIComponent(reportTabId)}`,
          )
        : '',
  };
}

function buildAssistantWorkbookName(prompt) {
  const text = normalizeMobileText(prompt).replace(/\s+/g, ' ');
  if (!text) return 'AI Workbook';
  return text.length > 80 ? `${text.slice(0, 77).trimEnd()}...` : text;
}

function sortCellEntries(entries) {
  return entries.sort((left, right) => {
    const leftKey = String(left[0] || '');
    const rightKey = String(right[0] || '');
    const leftParts = leftKey.split(':');
    const rightParts = rightKey.split(':');
    if (leftParts[0] !== rightParts[0]) return leftParts[0].localeCompare(rightParts[0]);
    const leftCell = leftParts[1] || '';
    const rightCell = rightParts[1] || '';
    const leftMatch = /^([A-Z]+)([0-9]+)$/i.exec(leftCell);
    const rightMatch = /^([A-Z]+)([0-9]+)$/i.exec(rightCell);
    if (!leftMatch || !rightMatch) return leftCell.localeCompare(rightCell);
    const leftRow = parseInt(leftMatch[2], 10) || 0;
    const rightRow = parseInt(rightMatch[2], 10) || 0;
    if (leftRow !== rightRow) return leftRow - rightRow;
    return leftMatch[1].localeCompare(rightMatch[1]);
  });
}

function summarizeResultPatch(resultPatch, rootCellRef) {
  const patch = asPlainObject(resultPatch);
  const cells = asPlainObject(patch.cells);
  const entries = sortCellEntries(Object.entries(cells));
  if (!entries.length) {
    return {
      resultText: '',
      output: {},
    };
  }

  const normalizedRootCellRef = String(rootCellRef || '').trim();
  const directMatch = normalizedRootCellRef ? cells[normalizedRootCellRef] : undefined;
  if (directMatch != null && !Array.isArray(directMatch) && typeof directMatch !== 'object') {
    return {
      resultText: mobileValueContainsAttachment(directMatch)
        ? collectMobileTextFromValue(directMatch)
        : String(directMatch),
      output: {
        cells,
      },
    };
  }

  return {
    resultText: buildMobileTextFromOutputCells({ cells }),
    output: {
      cells,
    },
  };
}

function buildMobileTextFromOutputCells(output) {
  const cells = asPlainObject(asPlainObject(output).cells);
  const entries = sortCellEntries(Object.entries(cells));
  if (!entries.length) return '';
  const seenText = new Set();
  return entries
    .map(([, value]) => {
      const text = mobileValueContainsAttachment(value)
        ? collectMobileTextFromValue(value)
        : String(value == null ? '' : value);
      const normalized = normalizeMobileText(text);
      if (!normalized || isManualPlaceholderValue(normalized) || seenText.has(normalized)) {
        return '';
      }
      seenText.add(normalized);
      return normalized;
    })
    .filter(Boolean)
    .join('\n\n');
}

function resolveMobileSummaryResultText(summary, fallbackStatusText = '') {
  const source = asPlainObject(summary);
  const direct = normalizeMobileText(source.resultText);
  if (
    direct &&
    !isManualPlaceholderValue(direct) &&
    !mobileValueContainsAttachment(direct)
  ) {
    return direct;
  }
  const cellsText = buildMobileTextFromOutputCells(source.output);
  if (cellsText) return cellsText;
  const statusText = normalizeMobileText(fallbackStatusText);
  const generic = MOBILE_SUMMARY_GENERIC_STATUSES.includes(
    statusText.toLowerCase(),
  );
  return generic ? '' : statusText;
}

function buildMobileTextFromRunResultPatch(run) {
  const patch = asPlainObject(run && run.resultPatch);
  const cells = asPlainObject(patch.cells);
  return buildMobileTextFromOutputCells({ cells });
}

function isMobileAttachmentObject(value) {
  const source = asPlainObject(value);
  if (!Object.keys(source).length) return false;
  const hasFileIdentity =
    !!normalizeMobileText(source.name) ||
    !!normalizeMobileText(source.type) ||
    !!normalizeMobileText(source.mimeType);
  return !!(
    hasFileIdentity &&
    (
      source.generated === true ||
      getAttachmentLifecycle(source) === ARTIFACT_LIFECYCLES.PENDING ||
      normalizeMobileText(source.generatedAs) ||
      normalizeMobileText(source.binaryArtifactId) ||
      normalizeMobileText(source.contentArtifactId) ||
      normalizeMobileText(source.downloadUrl) ||
      normalizeMobileText(source.previewUrl) ||
      String(source.content || '').trim()
    )
  );
}

function collectMobileAttachmentsFromValue(value, options = {}) {
  const attachments = [];
  const seenObjects = new WeakSet();
  const maxDepth = Math.max(1, Math.min(16, Number(options.maxDepth) || 10));
  const maxAttachments = Math.max(1, Math.min(100, Number(options.maxAttachments) || 50));

  function visit(candidate, depth) {
    if (attachments.length >= maxAttachments || depth > maxDepth) return;
    if (candidate == null) return;
    if (typeof candidate === 'string') {
      const parsed = parseAttachmentSourceValue(candidate);
      if (parsed) attachments.push(parsed);
      return;
    }
    if (typeof candidate !== 'object') return;
    if (seenObjects.has(candidate)) return;
    seenObjects.add(candidate);
    if (isMobileAttachmentObject(candidate)) {
      attachments.push(candidate);
      return;
    }
    if (Array.isArray(candidate)) {
      candidate.forEach((item) => visit(item, depth + 1));
      return;
    }
    const source = asPlainObject(candidate);
    [
      source.cells,
      source.values,
      source.rows,
      source.columns,
      source.files,
      source.attachments,
      source.attachment,
      source.runtimeOutput,
      source.computedValue,
      source.displayValue,
      source.value,
      source.source,
      source.output,
      source.result,
    ].forEach((item) => visit(item, depth + 1));
    Object.values(source).forEach((item) => visit(item, depth + 1));
  }

  visit(value, 0);
  return attachments;
}

function mobileValueContainsAttachment(value) {
  return collectMobileAttachmentsFromValue(value, {
    maxDepth: 8,
    maxAttachments: 1,
  }).length > 0;
}

function collectMobileTextFromValue(value, options = {}) {
  const lines = [];
  const seenObjects = new WeakSet();
  const seenLines = new Set();
  const maxDepth = Math.max(1, Math.min(16, Number(options.maxDepth) || 8));
  const maxLines = Math.max(1, Math.min(200, Number(options.maxLines) || 100));

  function addLine(valueToAdd) {
    const text = normalizeMobileText(valueToAdd);
    if (!text || parseAttachmentSourceValue(text) || seenLines.has(text)) return;
    seenLines.add(text);
    lines.push(text);
  }

  function visit(candidate, depth) {
    if (lines.length >= maxLines || depth > maxDepth || candidate == null) return;
    if (typeof candidate === 'string' || typeof candidate === 'number' || typeof candidate === 'boolean') {
      addLine(candidate);
      return;
    }
    if (typeof candidate !== 'object') return;
    if (seenObjects.has(candidate)) return;
    seenObjects.add(candidate);
    if (isMobileAttachmentObject(candidate)) return;
    if (Array.isArray(candidate)) {
      candidate.forEach((item) => visit(item, depth + 1));
      return;
    }
    const source = asPlainObject(candidate);
    [
      source.text,
      source.displayValue,
      source.value,
      source.result,
      source.output,
      source.cells,
      source.values,
      source.rows,
      source.columns,
    ].forEach((item) => visit(item, depth + 1));
    Object.values(source).forEach((item) => visit(item, depth + 1));
  }

  visit(value, 0);
  return lines.join('\n\n').trim();
}

function stripAttachmentCellsFromMobileOutput(output) {
  const source = asPlainObject(output);
  const cells = asPlainObject(source.cells);
  const filteredCells = {};
  Object.entries(cells).forEach(([cellRef, value]) => {
    if (mobileValueContainsAttachment(value)) return;
    filteredCells[cellRef] = value;
  });
  return {
    ...source,
    cells: filteredCells,
  };
}

async function buildMobileAttachmentResultFromOutput(output = {}) {
  const normalizedOutput = asPlainObject(output);
  const cells = asPlainObject(normalizedOutput.cells);
  if (!Object.keys(cells).length) return null;
  return buildMobileAttachmentResult('', normalizedOutput);
}

function looksLikeGeneratedMediaFileName(value) {
  return /\.(png|jpe?g|webp|gif|mp4|mov|m4v)$/i.test(normalizeMobileText(value));
}

async function enrichMobileOutputCellsWithCompletedMediaJobs(
  output = {},
  definitionRecord = null,
  run = null,
) {
  const normalizedOutput = asPlainObject(output);
  const cells = asPlainObject(normalizedOutput.cells);
  const mediaCellRefs = Object.entries(cells)
    .map(([cellRef, value]) => {
      const [sheetId, cellId] = String(cellRef || '').split(':');
      const attachment = parseAttachmentSourceValue(value);
      const fileName = normalizeMobileText(
        attachment && attachment.name ? attachment.name : value,
      );
      const isPendingGeneratedAttachment =
        attachment &&
        (attachment.pending === true ||
          normalizeMobileText(attachment.artifactStatus).toLowerCase() === 'generating');
      return sheetId && cellId && (isPendingGeneratedAttachment || looksLikeGeneratedMediaFileName(fileName))
        ? {
            cellRef,
            sheetId,
            cellId: cellId.toUpperCase(),
            fileName,
          }
        : null;
    })
    .filter(Boolean);
  if (!mediaCellRefs.length) return normalizedOutput;

  const metadata = asPlainObject(definitionRecord && definitionRecord.metadata);
  const sourceWorkbookId = normalizeMobileText(metadata.sourceWorkbookId);
  const runScopedWorkbookId = normalizeMobileText(run && run._id)
    ? `virtual-formula-run:${normalizeMobileText(run && run._id)}`
    : '';
  const acceptedWorkbookIds = new Set(
    [sourceWorkbookId, runScopedWorkbookId].filter(Boolean),
  );
  if (!acceptedWorkbookIds.size) return normalizedOutput;

  const jobs = await Jobs.find(
    {
      type: { $in: ['ai.generate_image', 'ai.request_chat'] },
      status: JOB_STATUS.COMPLETED,
    },
    { sort: { updatedAt: -1, createdAt: -1 }, limit: 100 },
  ).fetchAsync();
  const nextCells = { ...cells };
  for (let index = 0; index < mediaCellRefs.length; index += 1) {
    const ref = mediaCellRefs[index];
    const match = jobs.find((job) => {
      const payload = asPlainObject(job && job.payload);
      const queueMeta = asPlainObject(payload.queueMeta);
      if (!acceptedWorkbookIds.has(normalizeMobileText(queueMeta.sheetDocumentId))) return false;
      if (normalizeMobileText(queueMeta.activeSheetId) !== ref.sheetId) return false;
      if (normalizeMobileText(queueMeta.sourceCellId).toUpperCase() !== ref.cellId) return false;
      return true;
    });
    if (!match) continue;
    const hydratedJob = await hydrateJobRecordPayload(match);
    const result = normalizeMobileText(hydratedJob && hydratedJob.result);
    const attachment = parseAttachmentSourceValue(result);
    if (!attachment) continue;
    nextCells[ref.cellRef] = result;
  }

  return {
    ...normalizedOutput,
    cells: nextCells,
  };
}

function escapeHtmlForPdf(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXmlText(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeAttachmentFileName(name, fallback = 'attachment') {
  const raw = String(name || fallback).trim();
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

function decodeBase64Utf8(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return Buffer.from(text, 'base64').toString('utf8');
}

async function buildServerUnicodePdfBase64(content) {
  const normalizedContent = String(content == null ? '' : content);
  if (!hasOptionalRuntimeModule('puppeteer')) {
    return buildSimplePdfBase64(normalizedContent);
  }
  try {
    const puppeteerModule = await import(
      pathToFileURL(runtimeRequire.resolve('puppeteer')).href,
    );
    const puppeteer = puppeteerModule.default || puppeteerModule;
    const browser = await puppeteer.launch({
      headless: true,
      defaultViewport: {
        width: 1240,
        height: 1754,
        deviceScaleFactor: 1,
      },
    });
    try {
      const page = await browser.newPage();
      const html =
        '<!doctype html>' +
        '<html><head><meta charset="utf-8" />' +
        '<style>' +
        '@page { size: A4; margin: 20mm 16mm; }' +
        'html, body { margin: 0; padding: 0; background: #ffffff; color: #111111; }' +
        'body { font-family: "Arial Unicode MS", Arial, "Noto Sans", sans-serif; font-size: 13px; line-height: 1.45; }' +
        'main { white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }' +
        '</style></head><body><main>' +
        escapeHtmlForPdf(normalizedContent) +
        '</main></body></html>';
      await page.setContent(html, {
        waitUntil: 'domcontentloaded',
      });
      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
      });
      return Buffer.from(pdfBuffer).toString('base64');
    } finally {
      await browser.close();
    }
  } catch (_error) {
    return buildSimplePdfBase64(normalizedContent);
  }
}

function parseGeneratedPdfDocumentContent(content) {
  try {
    const parsed = JSON.parse(String(content || '{}'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      String(parsed.kind || '') !== 'metacells-pdf-document' ||
      !Array.isArray(parsed.blocks)
    ) {
      return null;
    }
    return parsed;
  } catch (_error) {
    return null;
  }
}

async function resolveGeneratedPdfImageSource(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const mimeType = normalizeMobileText(source.type) || 'image/png';
  const binaryArtifactId = normalizeMobileText(source.binaryArtifactId);
  if (binaryArtifactId) {
    const binary = await getArtifactBinary(binaryArtifactId);
    if (binary && binary.buffer && binary.buffer.length) {
      return `data:${normalizeMobileText(binary.mimeType) || mimeType};base64,${Buffer.from(binary.buffer).toString('base64')}`;
    }
  }

  const content = String(source.content || '');
  const encoding = normalizeMobileText(source.encoding).toLowerCase();
  if (/^data:image\//i.test(content)) return content;
  if (content && encoding === 'base64') {
    return `data:${mimeType};base64,${content}`;
  }

  return normalizeMobileText(
    source.previewUrl || source.downloadUrl || source.url,
  );
}

async function buildServerRichPdfHtml(content) {
  const documentContent = parseGeneratedPdfDocumentContent(content);
  if (!documentContent) return '';
  const htmlBlocks = [];
  for (const block of documentContent.blocks) {
    const source = block && typeof block === 'object' ? block : {};
    if (source.type === 'image') {
      const imageSrc = await resolveGeneratedPdfImageSource(source.attachment);
      if (imageSrc) {
        const alt = normalizeMobileText(
          source.attachment && source.attachment.name,
        ) || 'image';
        htmlBlocks.push(
          `<figure class="pdf-image"><img src="${escapeHtmlForPdf(imageSrc)}" alt="${escapeHtmlForPdf(alt)}" /></figure>`,
        );
      }
      continue;
    }
    const text = String(source.text == null ? '' : source.text);
    if (text) {
      htmlBlocks.push(`<section class="pdf-text">${escapeHtmlForPdf(text)}</section>`);
    }
  }
  return htmlBlocks.join('\n');
}

async function buildServerRichPdfBase64(content) {
  const bodyHtml = await buildServerRichPdfHtml(content);
  if (!bodyHtml) return buildServerUnicodePdfBase64(content);
  if (!hasOptionalRuntimeModule('puppeteer')) {
    return buildSimplePdfBase64('[Image content is embedded when server PDF rendering is available]');
  }
  try {
    const puppeteerModule = await import(
      pathToFileURL(runtimeRequire.resolve('puppeteer')).href,
    );
    const puppeteer = puppeteerModule.default || puppeteerModule;
    const browser = await puppeteer.launch({
      headless: true,
      defaultViewport: {
        width: 1240,
        height: 1754,
        deviceScaleFactor: 1,
      },
    });
    try {
      const page = await browser.newPage();
      const html =
        '<!doctype html>' +
        '<html><head><meta charset="utf-8" />' +
        '<style>' +
        '@page { size: A4; margin: 20mm 16mm; }' +
        'html, body { margin: 0; padding: 0; background: #ffffff; color: #111111; }' +
        'body { font-family: "Arial Unicode MS", Arial, "Noto Sans", sans-serif; font-size: 13px; line-height: 1.45; }' +
        '.pdf-text { white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; margin: 0 0 12px; }' +
        '.pdf-image { margin: 0 0 16px; break-inside: avoid; }' +
        '.pdf-image img { display: block; max-width: 100%; max-height: 240mm; object-fit: contain; }' +
        '</style></head><body><main>' +
        bodyHtml +
        '</main></body></html>';
      await page.setContent(html, {
        waitUntil: 'networkidle0',
      });
      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
      });
      return Buffer.from(pdfBuffer).toString('base64');
    } finally {
      await browser.close();
    }
  } catch (_error) {
    return buildSimplePdfBase64('[Image content is embedded when server PDF rendering is available]');
  }
}

async function buildServerDocxBase64FromMarkdown(content) {
  const normalizedContent = String(content == null ? '' : content);
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'metacells-docx-'));
  const inputPath = path.join(tempDir, 'input.md');
  const outputPath = path.join(tempDir, 'output.docx');
  try {
    await fs.promises.writeFile(inputPath, normalizedContent, 'utf8');
    await execFile(
      PANDOC_CLI,
      ['-f', 'gfm', '-t', 'docx', inputPath, '-o', outputPath],
      {
        timeout: 60_000,
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    const binary = await fs.promises.readFile(outputPath);
    return Buffer.from(binary).toString('base64');
  } catch (error) {
    if (error && (error.code === 'ENOENT' || /spawn pandoc ENOENT/i.test(String(error.message || '')))) {
      return buildFallbackDocxBase64(normalizedContent);
    }
    throw error;
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

async function buildFallbackDocxBase64(content) {
  const JSZipModule = await import(pathToFileURL(runtimeRequire.resolve('jszip')).href);
  const JSZip = JSZipModule.default || JSZipModule;
  const zip = new JSZip();
  const paragraphs = String(content == null ? '' : content)
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const paragraphXml = (paragraphs.length ? paragraphs : [''])
    .map((paragraph) => {
      const lines = paragraph.split(/\n/);
      const runs = lines
        .map((line, index) =>
          `${index ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXmlText(line)}</w:t>`,
        )
        .join('');
      return `<w:p><w:r>${runs}</w:r></w:p>`;
    })
    .join('');
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
  );
  zip.folder('_rels').file(
    '.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  zip.folder('word').file(
    'document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${paragraphXml}<w:sectPr/></w:body>` +
      '</w:document>',
  );
  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
  });
  return Buffer.from(buffer).toString('base64');
}

function parseGeneratedXlsxPayload(content) {
  const text = String(content == null ? '' : content);
  if (!text.trim()) return { blocks: [] };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.blocks)) {
      return parsed;
    }
  } catch (_error) {
    // Fall back to CSV-like rows for older/simple attachment payloads.
  }
  return {
    blocks: [
      {
        rows: text.split(/\r?\n/).map((line) =>
          String(line)
            .split(',')
            .map((value) => ({ value })),
        ),
      },
    ],
  };
}

function normalizeXlsxColor(value) {
  const raw = normalizeMobileText(value).replace(/^#/, '').trim();
  if (/^[0-9A-Fa-f]{6}$/.test(raw)) return `FF${raw.toUpperCase()}`;
  if (/^[0-9A-Fa-f]{8}$/.test(raw)) return raw.toUpperCase();
  return '';
}

function getExcelNumberFormat(presentation) {
  const format = normalizeMobileText(presentation && presentation.format);
  const decimalPlaces = Number.isInteger(presentation && presentation.decimalPlaces)
    ? Math.max(0, Math.min(6, presentation.decimalPlaces))
    : null;
  const decimals =
    decimalPlaces == null
      ? format === 'number_2' || format === 'percent_2'
        ? 2
        : 0
      : decimalPlaces;
  const decimalPattern = decimals > 0 ? `.${'0'.repeat(decimals)}` : '';
  if (format === 'date') return 'yyyy-mm-dd';
  if (format === 'percent' || format === 'percent_2') return `0${decimalPattern}%`;
  if (format === 'currency_usd') return `$#,##0${decimalPattern}`;
  if (format === 'currency_eur') return `€#,##0${decimalPattern}`;
  if (format === 'currency_gbp') return `£#,##0${decimalPattern}`;
  if (format === 'number' || format === 'number_0' || format === 'number_2') {
    return `#,##0${decimalPattern}`;
  }
  return '';
}

function applyGeneratedXlsxCellStyle(cell, presentation) {
  const source = presentation && typeof presentation === 'object' ? presentation : {};
  const numFmt = getExcelNumberFormat(source);
  if (numFmt) cell.numFmt = numFmt;
  const font = {};
  if (source.bold === true) font.bold = true;
  if (source.italic === true) font.italic = true;
  if (Number.isFinite(source.fontSize)) {
    font.size = Math.max(8, Math.min(72, Number(source.fontSize)));
  }
  const fontColor = normalizeXlsxColor(source.fontColor || source.color);
  if (fontColor) font.color = { argb: fontColor };
  if (Object.keys(font).length) cell.font = font;
  const fillColor = normalizeXlsxColor(source.backgroundColor);
  if (fillColor) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: fillColor },
    };
  }
  const horizontal = normalizeMobileText(source.align);
  if (horizontal || source.wrapText === true) {
    cell.alignment = {
      ...(horizontal ? { horizontal } : {}),
      ...(source.wrapText === true ? { wrapText: true } : {}),
    };
  }
}

async function buildServerXlsxBase64(content) {
  const ExcelJSModule = await import(pathToFileURL(runtimeRequire.resolve('exceljs')).href);
  const ExcelJS = ExcelJSModule.default || ExcelJSModule;
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Sheet 1');
  const payload = parseGeneratedXlsxPayload(content);
  const blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
  let outputRow = 1;
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    if (blockIndex > 0) outputRow += 1;
    const block = blocks[blockIndex] && typeof blocks[blockIndex] === 'object'
      ? blocks[blockIndex]
      : {};
    const rows = Array.isArray(block.rows) ? block.rows : [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const sourceRow = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [rows[rowIndex]];
      const worksheetRow = worksheet.getRow(outputRow);
      for (let colIndex = 0; colIndex < sourceRow.length; colIndex += 1) {
        const sourceCell =
          sourceRow[colIndex] && typeof sourceRow[colIndex] === 'object'
            ? sourceRow[colIndex]
            : { value: sourceRow[colIndex] };
        const targetCell = worksheetRow.getCell(colIndex + 1);
        targetCell.value =
          sourceCell.value == null || typeof sourceCell.value === 'undefined'
            ? ''
            : sourceCell.value;
        applyGeneratedXlsxCellStyle(targetCell, sourceCell.presentation);
      }
      outputRow += 1;
    }
  }
  worksheet.columns.forEach((column) => {
    let maxLength = 10;
    column.eachCell({ includeEmpty: false }, (cell) => {
      maxLength = Math.max(maxLength, String(cell.value == null ? '' : cell.value).length);
    });
    column.width = Math.min(60, maxLength + 2);
  });
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer).toString('base64');
}

async function buildGeneratedAttachmentDownloadResponse(attachmentPayload) {
  const attachment =
    attachmentPayload && typeof attachmentPayload === 'object'
      ? attachmentPayload
      : {};
  const resolvedContent = await resolveServerAttachmentTextContent(attachment);
  const generatedAs = normalizeMobileText(attachment.generatedAs).toUpperCase();
  const mimeType = normalizeMobileText(attachment.type) || 'application/octet-stream';
  const content = resolvedContent;
  const rawName = normalizeMobileText(attachment.name) || 'attachment';

  if (generatedAs === 'DOCX_MD') {
    const normalizedDocxName = /\.docx$/i.test(rawName) ? rawName : `${rawName}.docx`;
    const docxBase64 = await buildServerDocxBase64FromMarkdown(content);
    return {
      fileName: sanitizeAttachmentFileName(normalizedDocxName, 'generated.docx'),
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from(docxBase64, 'base64'),
    };
  }

  if (generatedAs === 'PDF') {
    const normalizedPdfName = /\.pdf$/i.test(rawName) ? rawName : `${rawName}.pdf`;
    const pdfBase64 =
      normalizeMobileText(attachment.contentFormat) === 'metacells-pdf-document-v1'
        ? await buildServerRichPdfBase64(content)
        : await buildServerUnicodePdfBase64(content);
    return {
      fileName: sanitizeAttachmentFileName(normalizedPdfName, 'generated.pdf'),
      mimeType: 'application/pdf',
      buffer: Buffer.from(pdfBase64, 'base64'),
    };
  }

  if (generatedAs === 'XLSX') {
    const normalizedXlsxName = /\.xlsx$/i.test(rawName) ? rawName : `${rawName}.xlsx`;
    const xlsxBase64 = await buildServerXlsxBase64(content);
    return {
      fileName: sanitizeAttachmentFileName(normalizedXlsxName, 'generated.xlsx'),
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(xlsxBase64, 'base64'),
    };
  }

  if (normalizeMobileText(attachment.encoding).toLowerCase() === 'base64') {
    return {
      fileName: sanitizeAttachmentFileName(rawName, 'attachment'),
      mimeType,
      buffer: Buffer.from(content, 'base64'),
    };
  }

  return {
    fileName: sanitizeAttachmentFileName(rawName, 'attachment'),
    mimeType,
    buffer: Buffer.from(content, 'utf8'),
  };
}

async function resolveServerAttachmentTextContent(attachmentPayload) {
  const attachment =
    attachmentPayload && typeof attachmentPayload === 'object'
      ? attachmentPayload
      : {};
  const inlineContent = String(attachment.content || '');
  const contentArtifactId = normalizeMobileText(attachment.contentArtifactId);
  const shouldPreferArtifactContent =
    !!contentArtifactId && shouldPreferAttachmentArtifactContent(inlineContent);
  if (inlineContent && !shouldPreferArtifactContent) return inlineContent;
  if (!contentArtifactId) return inlineContent;
  return String((await getArtifactText(contentArtifactId)) || inlineContent);
}

async function buildMobileAttachmentResult(rawValue, output = {}) {
  const normalizedOutput = asPlainObject(output);
  const cells = asPlainObject(normalizedOutput.cells);
  const attachments = [
    ...collectMobileAttachmentsFromValue(rawValue),
    ...collectMobileAttachmentsFromValue(cells),
    ...collectMobileAttachmentsFromValue(normalizedOutput.runtimeOutput),
    ...collectMobileAttachmentsFromValue(normalizedOutput.attachments),
    ...collectMobileAttachmentsFromValue(normalizedOutput.attachment),
  ].filter(Boolean);
  if (!attachments.length) return null;
  const dedupedAttachments = [];
  const seenAttachmentKeys = new Set();
  for (let index = 0; index < attachments.length; index += 1) {
    const attachment =
      attachments[index] && typeof attachments[index] === 'object'
        ? {
            ...attachments[index],
            content: await resolveServerAttachmentTextContent(attachments[index]),
          }
        : {};
    const dedupeKey = [
      normalizeMobileText(attachment.binaryArtifactId),
      normalizeMobileText(attachment.contentArtifactId),
      normalizeMobileText(attachment.downloadUrl),
      normalizeMobileText(attachment.name),
      normalizeMobileText(attachment.type),
      String(attachment.content || '').trim(),
    ].join('::');
    if (seenAttachmentKeys.has(dedupeKey)) continue;
    seenAttachmentKeys.add(dedupeKey);
    dedupedAttachments.push(attachment);
  }

  const files = [];
  for (let index = 0; index < dedupedAttachments.length; index += 1) {
    const attachment = dedupedAttachments[index];
    let binaryArtifactId = normalizeMobileText(attachment.binaryArtifactId);
    const fallbackUrl = normalizeMobileText(attachment.downloadUrl);
    const mimeType = normalizeMobileText(attachment.type) || 'application/octet-stream';
    const generatedAs = normalizeMobileText(attachment.generatedAs).toUpperCase();
    const attachmentName =
      normalizeMobileText(attachment.name) || `Generated file ${index + 1}`;
    const attachmentContent = String(attachment.content || '');

    if (!binaryArtifactId && generatedAs === 'PDF') {
      const pdfBase64 = await buildServerUnicodePdfBase64(attachmentContent);
      const artifact = await createBinaryArtifact({
        base64Data: pdfBase64,
        mimeType: 'application/pdf',
        fileName: attachmentName,
        owner: {
          ownerType: 'mobile_automation_result',
          ownerId: attachmentName,
          scope: 'generated_pdf',
        },
      });
      binaryArtifactId = normalizeMobileText(artifact && artifact._id);
    }
    if (!binaryArtifactId && generatedAs === 'DOCX_MD') {
      const docxBase64 = await buildServerDocxBase64FromMarkdown(
        attachmentContent,
      );
      const normalizedDocxName = /\.docx$/i.test(attachmentName)
        ? attachmentName
        : `${attachmentName}.docx`;
      const artifact = await createBinaryArtifact({
        base64Data: docxBase64,
        mimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        fileName: sanitizeAttachmentFileName(normalizedDocxName, 'generated.docx'),
        owner: {
          ownerType: 'mobile_automation_result',
          ownerId: normalizedDocxName,
          scope: 'generated_docx',
        },
      });
      binaryArtifactId = normalizeMobileText(artifact && artifact._id);
    }
    if (!binaryArtifactId && generatedAs === 'XLSX') {
      const xlsxBase64 = await buildServerXlsxBase64(attachmentContent);
      const normalizedXlsxName = /\.xlsx$/i.test(attachmentName)
        ? attachmentName
        : `${attachmentName}.xlsx`;
      const artifact = await createBinaryArtifact({
        base64Data: xlsxBase64,
        mimeType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: sanitizeAttachmentFileName(normalizedXlsxName, 'generated.xlsx'),
        owner: {
          ownerType: 'mobile_automation_result',
          ownerId: normalizedXlsxName,
          scope: 'generated_xlsx',
        },
      });
      binaryArtifactId = normalizeMobileText(artifact && artifact._id);
    }
    if (
      !binaryArtifactId &&
      attachmentContent.trim() &&
      normalizeMobileText(attachment.encoding).toLowerCase() === 'base64'
    ) {
      const artifact = await createBinaryArtifact({
        base64Data: attachmentContent,
        mimeType,
        fileName: sanitizeAttachmentFileName(attachmentName, 'attachment'),
        owner: {
          ownerType: 'mobile_automation_result',
          ownerId: attachmentName,
          scope: 'inline_base64_attachment',
        },
      });
      binaryArtifactId = normalizeMobileText(artifact && artifact._id);
    }
    if (
      !binaryArtifactId &&
      attachmentContent.trim() &&
      (
        /^text\/html\b/i.test(mimeType) ||
        /\.html?$/i.test(attachmentName)
      )
    ) {
      const artifact = await createBinaryArtifact({
        base64Data: Buffer.from(attachmentContent, 'utf8').toString('base64'),
        mimeType,
        fileName: sanitizeAttachmentFileName(attachmentName, 'website.html'),
        owner: {
          ownerType: 'mobile_automation_result',
          ownerId: attachmentName,
          scope: 'inline_html_attachment',
        },
      });
      binaryArtifactId = normalizeMobileText(artifact && artifact._id);
    }

    const absoluteUrl = binaryArtifactId
      ? `${MOBILE_BACKEND_BASE_URL}${buildArtifactPath(binaryArtifactId)}`
      : fallbackUrl
        ? `${MOBILE_BACKEND_BASE_URL}${fallbackUrl.startsWith('/') ? '' : '/'}${fallbackUrl}`
        : '';
    const hasInlineContent =
      !!normalizeMobileText(attachment.contentArtifactId) ||
      !!attachmentContent.trim();
    files.push({
      name: attachmentName,
      url: absoluteUrl,
      mimeType,
      hasInlineContent,
      attachment: {
        ...attachment,
        binaryArtifactId,
      },
    });
  }

  const pendingFile = files.find(
    (item) =>
      getAttachmentLifecycle(item.attachment) === ARTIFACT_LIFECYCLES.PENDING &&
      !item.url,
  );
  if (pendingFile) {
    return {
      pending: true,
      statusText:
        normalizeMobileText(pendingFile.attachment.statusText) ||
        normalizeMobileText(normalizedOutput.statusText) ||
        'Generating attachment...',
      resultText: '',
      resultFileUrl: '',
      resultFileName: pendingFile.name,
      resultFiles: [],
      output: {
        attachment: pendingFile.attachment,
      },
    };
  }

  const failedFile = files.find(
    (item) =>
      normalizeMobileText(item.attachment.error) &&
      !(item.url || item.hasInlineContent),
  );
  if (failedFile) {
    return {
      failed: true,
      error: normalizeMobileText(failedFile.attachment.error),
      statusText: normalizeMobileText(failedFile.attachment.error),
      resultText: '',
      resultFileUrl: '',
      resultFileName: failedFile.name,
      resultFiles: [],
      output: {
        attachment: failedFile.attachment,
      },
    };
  }

  const resultFiles = files
    .filter((item) => item.url)
    .map((item) => ({
      name: item.name,
      url: item.url,
      mimeType: item.mimeType,
    }));
  const primaryFile = resultFiles[0] || null;

  return {
    resultText: '',
    resultFileUrl: primaryFile ? primaryFile.url : '',
    resultFileName: primaryFile ? primaryFile.name : '',
    resultFiles,
    output: {
      attachments: files.map((item) => item.attachment),
      attachment: files[0] ? files[0].attachment : null,
    },
  };
}

function looksLikeStepLabel(value) {
  const normalized = normalizeMobileText(value).toLowerCase();
  if (!normalized) return true;
  return [
    'finalize',
    'done',
    'materialize-output',
    'materialize output',
    'await-external',
    'await external',
    'capture-inputs',
    'capture inputs',
    'resolve output cell',
    'finalize run',
  ].includes(normalized);
}

function isManualPlaceholderValue(value) {
  const normalized = normalizeMobileText(value).toLowerCase();
  return normalized === '...' || normalized === '(manual: click update)';
}

function summarizeCompletedRunDiagnostic(statusText, evalOutput) {
  const normalizedStatusText = normalizeMobileText(statusText);
  if (!normalizedStatusText) return null;
  if (/^#select_file\b/i.test(normalizedStatusText)) {
    const dependencySnapshot = asPlainObject(evalOutput && evalOutput.dependencySnapshot);
    const attachmentDeps = Array.isArray(dependencySnapshot.attachments)
      ? dependencySnapshot.attachments
      : [];
    return {
      code: '#SELECT_FILE',
      ok: false,
      text: attachmentDeps.length
        ? 'A required file attachment is not available yet.'
        : 'A required file attachment is missing.',
    };
  }
  return null;
}

async function loadLatestCompletedEvalArtifacts(runId) {
  const normalizedRunId = normalizeMobileText(runId);
  if (!normalizedRunId) {
    return {
      evalOutput: {},
      evalStatusText: '',
    };
  }

  const steps = await VirtualFormulaRunSteps.find(
    {
      runId: normalizedRunId,
      status: VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    },
    { sort: { sequence: -1, createdAt: -1 } },
  ).fetchAsync();
  const hydratedSteps = [];
  for (let index = 0; index < steps.length; index += 1) {
    const stepId = normalizeMobileText(steps[index] && steps[index].stepId);
    if (stepId === 'eval-output-source' || /^eval-output-source-\d+$/.test(stepId)) {
      hydratedSteps.push(await hydrateVirtualFormulaRunStepRecord(steps[index]));
    }
  }
  const evalSteps = hydratedSteps
    .sort((left, right) => {
      const leftSequence = Number(left && left.sequence) || 0;
      const rightSequence = Number(right && right.sequence) || 0;
      if (leftSequence !== rightSequence) return rightSequence - leftSequence;
      return (
        Date.parse(String(right && right.createdAt && right.createdAt.__metacellsDate || right && right.createdAt || '')) -
        Date.parse(String(left && left.createdAt && left.createdAt.__metacellsDate || left && left.createdAt || ''))
      );
    });
  const evalStep = evalSteps[0] || null;
  const evalOutputsByStep = evalSteps.map((step) => ({
    step,
    output: asPlainObject(step && step.output),
  }));

  const checkpoints = await VirtualFormulaRunCheckpoints.find(
    {
      runId: normalizedRunId,
    },
    { sort: { sequence: -1, createdAt: -1 } },
  ).fetchAsync();
  const hydratedCheckpoints = [];
  for (let index = 0; index < checkpoints.length; index += 1) {
    const stepId = normalizeMobileText(checkpoints[index] && checkpoints[index].stepId);
    if (stepId !== 'eval-output-source' && !/^eval-output-source-\d+$/.test(stepId)) {
      continue;
    }
    hydratedCheckpoints.push(
      await hydrateVirtualFormulaRunCheckpointRecord(checkpoints[index]),
    );
  }
  const evalCheckpoint = hydratedCheckpoints
    .sort((left, right) => {
      const leftSequence = Number(left && left.sequence) || 0;
      const rightSequence = Number(right && right.sequence) || 0;
      if (leftSequence !== rightSequence) return rightSequence - leftSequence;
      return (
        Date.parse(String(right && right.createdAt && right.createdAt.__metacellsDate || right && right.createdAt || '')) -
        Date.parse(String(left && left.createdAt && left.createdAt.__metacellsDate || left && left.createdAt || ''))
      );
    })[0] || null;

  const aggregateEvalOutput = { ...asPlainObject(evalStep && evalStep.output) };
  const aggregateCells = asPlainObject(aggregateEvalOutput.cells);
  const aggregateRuntimeOutputs = [];
  evalOutputsByStep.forEach(({ output }) => {
    const runtimeOutput = asPlainObject(output.runtimeOutput);
    const runtimeOutputs = Array.isArray(output.runtimeOutputs)
      ? output.runtimeOutputs
      : [];
    runtimeOutputs.forEach((entry) => {
      if (entry && typeof entry === 'object') aggregateRuntimeOutputs.push(entry);
    });
    const sheetId = normalizeMobileText(runtimeOutput.sheetId);
    const cellId = normalizeMobileText(runtimeOutput.cellId).toUpperCase();
    if (sheetId && cellId && Object.prototype.hasOwnProperty.call(output, 'computedValue')) {
      aggregateCells[`${sheetId}:${cellId}`] = output.computedValue;
    }
  });
  if (Object.keys(aggregateCells).length) aggregateEvalOutput.cells = aggregateCells;
  if (aggregateRuntimeOutputs.length) {
    aggregateEvalOutput.runtimeOutputs = aggregateRuntimeOutputs;
  }

  return {
    evalOutput: aggregateEvalOutput,
    evalStatusText: normalizeMobileText(
      (evalStep && evalStep.statusText) ||
        (evalCheckpoint && evalCheckpoint.statusText),
    ),
  };
}

async function summarizeCompletedRunForMobile(run, rootCellRef) {
  const hydratedRun = await hydrateVirtualFormulaRunRecord(run);
  const projectedResultPatch = await getVirtualFormulaRunProjectedResultPatch(hydratedRun);
  const patchSummary = summarizeResultPatch(
    projectedResultPatch,
    rootCellRef,
  );
  const runId = normalizeMobileText(hydratedRun && hydratedRun._id);
  if (!runId) return patchSummary;

  const { evalOutput, evalStatusText } = await loadLatestCompletedEvalArtifacts(runId);
  const computedValue = Object.prototype.hasOwnProperty.call(evalOutput, 'computedValue')
    ? evalOutput.computedValue
    : null;
  const displayValue = Object.prototype.hasOwnProperty.call(evalOutput, 'displayValue')
    ? evalOutput.displayValue
    : null;
  const runtimeOutput = asPlainObject(evalOutput.runtimeOutput);
  const outputWithRuntime = Object.keys(runtimeOutput).length
    ? {
        ...patchSummary.output,
        runtimeOutput,
      }
    : patchSummary.output;

  if (mobileValueContainsAttachment(computedValue)) {
    return {
      resultText: collectMobileTextFromValue(computedValue),
      output: outputWithRuntime,
    };
  }

  if (
    isManualPlaceholderValue(patchSummary.resultText) &&
    !isManualPlaceholderValue(displayValue) &&
    normalizeMobileText(displayValue)
  ) {
    return {
      resultText: String(displayValue),
      output: outputWithRuntime,
    };
  }

  if (!normalizeMobileText(patchSummary.resultText)) {
    const diagnostic = summarizeCompletedRunDiagnostic(evalStatusText, evalOutput);
    if (diagnostic && diagnostic.text) {
      return {
        resultText: diagnostic.text,
        ok: diagnostic.ok,
        statusText: diagnostic.text,
        output: {
          ...outputWithRuntime,
          runtimeOutput,
          diagnostic: {
            code: diagnostic.code,
            sourceStatusText: evalStatusText,
          },
        },
      };
    }
  }

  return {
    ...patchSummary,
    output: outputWithRuntime,
  };
}

async function loadMobileRunOperationTimeline(runId, rpcContext = SYSTEM_METHOD_CONTEXT) {
  const normalizedRunId = normalizeMobileText(runId);
  if (!normalizedRunId) return [];
  try {
    return await listOperationTimeline(
      {
        ownerType: 'mobile-run',
        runId: normalizedRunId,
      },
      { limit: 50 },
      rpcContext,
    );
  } catch (_error) {
    return [];
  }
}

function formatPortableRef(ref) {
  const source = asPlainObject(ref);
  const kind = normalizeMobileText(source.kind);
  const token = normalizeMobileText(source.token);
  if (kind === 'named-cell') {
    return `${token || '@' + normalizeMobileText(source.name)} -> named cell ${normalizeMobileText(source.name)} (${normalizeMobileText(source.sheetName)}:${normalizeMobileText(source.cellId)})`;
  }
  if (kind === 'named-region') {
    return `${token || '@' + normalizeMobileText(source.name)} -> named region ${normalizeMobileText(source.name)} (${normalizeMobileText(source.sheetName)}:${normalizeMobileText(source.startCellId)}:${normalizeMobileText(source.endCellId)})`;
  }
  if (kind === 'sheet-cell') {
    return `${token || `${normalizeMobileText(source.sheetName)}!${normalizeMobileText(source.cellId)}`} -> sheet cell`;
  }
  if (kind === 'sheet-region') {
    return `${token || `${normalizeMobileText(source.sheetName)}!${normalizeMobileText(source.startCellId)}:${normalizeMobileText(source.endCellId)}`} -> sheet region`;
  }
  if (kind === 'local-cell') {
    return `${token || '@' + normalizeMobileText(source.cellId)} -> local cell`;
  }
  if (kind === 'local-region') {
    return `${token || `@${normalizeMobileText(source.startCellId)}:${normalizeMobileText(source.endCellId)}`} -> local region`;
  }
  if (kind === 'report') {
    return `${token || '@report'} -> report output`;
  }
  return token || JSON.stringify(source);
}

function isMobileRunSheetName(name) {
  return normalizeMobileText(name).startsWith('Mobile Run:');
}

async function cleanupMobileRunSheetById(sheetDocumentId) {
  const sheetId = normalizeMobileText(sheetDocumentId);
  if (!sheetId) return false;
  const sheet = await Sheets.findOneAsync({ _id: sheetId }, { fields: { _id: 1, name: 1 } });
  if (!sheet || !isMobileRunSheetName(sheet.name)) return false;
  await Sheets.removeAsync({ _id: sheetId });
  return true;
}

async function cleanupStaleMobileRunSheetsOnStartup() {
  const activeRuns = await VirtualFormulaRuns.find(
    {
      status: {
        $in: [
          VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
          VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
          VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
        ],
      },
    },
    { fields: { sheetDocumentId: 1 } },
  ).fetchAsync();
  const activeSheetIds = new Set(
    (Array.isArray(activeRuns) ? activeRuns : [])
      .map((run) => normalizeMobileText(run && run.sheetDocumentId))
      .filter(Boolean),
  );
  const mobileSheets = await Sheets.find(
    {},
    { fields: { _id: 1, name: 1 } },
  ).fetchAsync();
  let removed = 0;
  for (const sheet of Array.isArray(mobileSheets) ? mobileSheets : []) {
    const sheetId = normalizeMobileText(sheet && sheet._id);
    if (!sheetId || !isMobileRunSheetName(sheet && sheet.name)) continue;
    if (activeSheetIds.has(sheetId)) continue;
    await Sheets.removeAsync({ _id: sheetId });
    removed += 1;
  }
  if (removed) {
    debugLog('mobileStartup', '[mobile] startup.cleaned_mobile_run_sheets', { removed });
  }
}

async function extractMobileFilePayload(fileInput) {
  const source = asPlainObject(fileInput);
  const fileName = normalizeMobileText(source.name) || 'attachment';
  const mimeType =
    normalizeMobileText(source.mimeType || source.type) || 'application/octet-stream';
  const dataUrl = String(source.dataUrl || source.data_url || '').trim();
  const base64Data = dataUrl.startsWith('data:')
    ? dataUrl.slice(dataUrl.indexOf(',') + 1).trim()
    : dataUrl;
  if (!base64Data) return null;

  const extracted = await invokeMethod('files.extractContent', fileName, mimeType, base64Data);
  if (!extracted || typeof extracted !== 'object') return null;

  return {
    name: fileName,
    mimeType,
    size: Number(source.size) || 0,
    dataUrl,
    content: normalizeMobileText(extracted.content),
    binaryArtifactId: normalizeMobileText(extracted.binaryArtifactId),
    contentArtifactId: normalizeMobileText(extracted.contentArtifactId),
    downloadUrl: normalizeMobileText(extracted.downloadUrl),
    previewUrl: normalizeMobileText(extracted.previewUrl),
    thumbnails: normalizeAttachmentThumbnails(extracted.thumbnails),
  };
}

async function extractMobileFiles(payload) {
  const request = asPlainObject(payload);
  const files =
    request.files && typeof request.files === 'object' && !Array.isArray(request.files)
      ? request.files
      : {};
  const extractedFiles = {};
  const extractedFileLists = {};
  for (const [inputId, fileValue] of Object.entries(files)) {
    const fileValues = Array.isArray(fileValue) ? fileValue : [fileValue];
    const extractedList = [];
    for (const candidate of fileValues.slice(0, 12)) {
      const extracted = await extractMobileFilePayload(candidate);
      if (extracted) extractedList.push(extracted);
    }
    if (extractedList.length) {
      extractedFileLists[inputId] = extractedList;
      extractedFiles[inputId] = extractedList[0];
    }
  }
  return {
    files,
    extractedFiles,
    extractedFileLists,
  };
}

function isMobileRegionInput(input) {
  const source = asPlainObject(input);
  const mobile = asPlainObject(source.mobile);
  const sourceRef = asPlainObject(source.sourceRef);
  const type = normalizeMobileText(source.type).toLowerCase();
  const kind = normalizeMobileText(mobile.kind || source.kind).toLowerCase();
  const refKind = normalizeMobileText(sourceRef.kind).toLowerCase();
  return kind === 'region' || type === 'region' || refKind.includes('region');
}

function isMobileFileLikeInput(input) {
  const source = asPlainObject(input);
  const mobile = asPlainObject(source.mobile);
  const inputType = normalizeMobileText(source.type || source.inputType).toLowerCase();
  const kind = normalizeMobileText(mobile.kind || source.kind).toLowerCase();
  return (
    kind === 'file' ||
    inputType.includes('file') ||
    inputType.includes('image') ||
    inputType.includes('attachment') ||
    inputType.includes('document') ||
    inputType.includes('pdf')
  );
}

function normalizeMobileUploadedFileList(files, inputId) {
  const value =
    files && typeof files === 'object' && !Array.isArray(files)
      ? files[inputId]
      : null;
  return (Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [])
    .filter((item) => item && typeof item === 'object')
    .slice(0, 12);
}

function formatMobileUploadedFileMarker(inputId, file, index = 0) {
  const source = asPlainObject(file);
  const name = normalizeMobileText(source.name) || `file-${index + 1}`;
  const mimeType =
    normalizeMobileText(source.mimeType || source.type) || 'application/octet-stream';
  return `[file:${inputId}${index ? `#${index + 1}` : ''}] ${name} (${mimeType})`;
}

function formatMobileExtractedFileForInput(inputId, file, index = 0) {
  const source = asPlainObject(file);
  const lines = [
    `File ${index + 1}: ${normalizeMobileText(source.name) || `file-${index + 1}`} (${normalizeMobileText(source.mimeType) || 'application/octet-stream'}, ${Number(source.size) || 0} bytes)`,
    normalizeMobileText(source.binaryArtifactId)
      ? `binaryArtifactId=${normalizeMobileText(source.binaryArtifactId)}`
      : '',
    normalizeMobileText(source.contentArtifactId)
      ? `contentArtifactId=${normalizeMobileText(source.contentArtifactId)}`
      : '',
    normalizeMobileText(source.content),
  ].filter(Boolean);
  return lines.length
    ? lines.join('\n')
    : formatMobileUploadedFileMarker(inputId, source, index);
}

function buildMobileRegionInputValue(inputId, scalarValue, extractedFiles, uploadedFiles) {
  // V1 mobile region inputs are one logical material block. Direct runtime
  // workbook execution maps that block to the first expanded runtime input
  // cell; true cell-by-cell region materialization is a separate V2 contract.
  const text = normalizeMobileText(scalarValue);
  const extractedList = Array.isArray(extractedFiles) ? extractedFiles : [];
  const uploadedList = Array.isArray(uploadedFiles) ? uploadedFiles : [];
  const fileBlocks = extractedList.length
    ? extractedList.map((file, index) => formatMobileExtractedFileForInput(inputId, file, index))
    : uploadedList.map((file, index) => formatMobileUploadedFileMarker(inputId, file, index));
  return [
    text ? `Text:\n${text}` : '',
    fileBlocks.length ? `Attached files:\n${fileBlocks.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function formatMobileExtractedFileListsForPrompt(extractedFiles, extractedFileLists) {
  const lists =
    extractedFileLists && typeof extractedFileLists === 'object' && !Array.isArray(extractedFileLists)
      ? extractedFileLists
      : {};
  const legacy =
    extractedFiles && typeof extractedFiles === 'object' && !Array.isArray(extractedFiles)
      ? extractedFiles
      : {};
  const keys = new Set(Object.keys(legacy).concat(Object.keys(lists)));
  return Array.from(keys)
    .map((key) => {
      const files = Array.isArray(lists[key])
        ? lists[key]
        : legacy[key] && typeof legacy[key] === 'object'
          ? [legacy[key]]
          : [];
      if (!files.length) return '';
      return `${key}:\n${files
        .map((file, index) => formatMobileExtractedFileForInput(key, file, index))
        .join('\n\n')}`;
    })
    .filter(Boolean)
    .join('\n\n');
}

function normalizeMobileOutputCellKey(sheetId, cellId) {
  const normalizedSheetId = normalizeMobileText(sheetId);
  const normalizedCellId = normalizeMobileText(cellId).toUpperCase();
  return normalizedSheetId && normalizedCellId ? `${normalizedSheetId}:${normalizedCellId}` : '';
}

function getMobileOutputTargetForIndex(definition, index) {
  const defaults = asPlainObject(definition && definition.defaults);
  const portableOutputRefs = Array.isArray(defaults.portableOutputRefs)
    ? defaults.portableOutputRefs
    : defaults.portableOutputRef && typeof defaults.portableOutputRef === 'object'
      ? [defaults.portableOutputRef]
      : [];
  const runtimeOutputs = Array.isArray(defaults.runtimeOutputs)
    ? defaults.runtimeOutputs
    : defaults.runtimeOutput && typeof defaults.runtimeOutput === 'object'
      ? [defaults.runtimeOutput]
      : [];
  return asPlainObject(portableOutputRefs[index] || runtimeOutputs[index]);
}

function inferMobileOutputKindFromTarget(target, fallback = '') {
  const source = asPlainObject(target);
  const cellId = normalizeMobileText(source.cellId).toUpperCase();
  const explicit = normalizeMobileText(source.kind).toLowerCase();
  if (cellId === 'H3') return 'image';
  if (cellId === 'H4') return 'website';
  if (explicit && !['local-cell', 'cell'].includes(explicit)) return explicit;
  return normalizeMobileText(fallback).toLowerCase() || 'text';
}

function buildNormalizedMobileOutputDefinitions(definitionRecord) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const declaredOutputs = Array.isArray(definition.outputs)
    ? definition.outputs.map((entry) => asPlainObject(entry))
    : [];
  const defaults = asPlainObject(definition.defaults);
  const portableOutputRefs = Array.isArray(defaults.portableOutputRefs)
    ? defaults.portableOutputRefs
    : defaults.portableOutputRef && typeof defaults.portableOutputRef === 'object'
      ? [defaults.portableOutputRef]
      : [];
  const runtimeOutputs = Array.isArray(defaults.runtimeOutputs)
    ? defaults.runtimeOutputs
    : defaults.runtimeOutput && typeof defaults.runtimeOutput === 'object'
      ? [defaults.runtimeOutput]
      : [];
  const targets = portableOutputRefs.length >= runtimeOutputs.length
    ? portableOutputRefs
    : runtimeOutputs;
  if (targets.length <= declaredOutputs.length) {
    return declaredOutputs.map((entry, index) => ({
      ...entry,
      target: getMobileOutputTargetForIndex(definition, index),
    }));
  }
  return targets.map((targetEntry, index) => {
    const declared = asPlainObject(declaredOutputs[index] || declaredOutputs[0]);
    const target = asPlainObject(targetEntry);
    const mobile = asPlainObject(declared.mobile);
    const cellId = normalizeMobileText(target.cellId).toUpperCase();
    const fallbackName =
      cellId === 'H3'
        ? 'Image'
        : cellId === 'H4'
          ? 'Website'
          : index === 0
            ? normalizeMobileText(declared.name || declared.label) || 'Scenario'
            : `Output ${index + 1}`;
    const kind = inferMobileOutputKindFromTarget(
      target,
      mobile.kind || declared.type || declared.kind,
    );
    return {
      ...declared,
      id: normalizeMobileText(declared.id) && index === 0 ? declared.id : `output-${index + 1}`,
      name: normalizeMobileText(declared.name || declared.label) && index === 0
        ? normalizeMobileText(declared.name || declared.label)
        : fallbackName,
      kind,
      mobile: {
        ...mobile,
        kind,
      },
      target,
    };
  });
}

function selectMobileOutputCellsForTarget(cells, target) {
  const source = asPlainObject(cells);
  const normalizedTarget = asPlainObject(target);
  const kind = normalizeMobileText(normalizedTarget.kind).toLowerCase();
  const sheetId = normalizeMobileText(normalizedTarget.sheetId) || 'sheet-1';
  let cellIds = [];
  if (kind === 'local-region' || kind === 'sheet-region' || normalizeMobileText(normalizedTarget.startCellId)) {
    cellIds = listWorkbookRegionCellIds(
      normalizedTarget.startCellId,
      normalizedTarget.endCellId,
    );
  } else {
    const cellId = normalizeMobileText(normalizedTarget.cellId).toUpperCase();
    if (cellId) cellIds = [cellId];
  }
  const selected = {};
  cellIds.forEach((cellId) => {
    const key = normalizeMobileOutputCellKey(sheetId, cellId);
    if (!key || !Object.prototype.hasOwnProperty.call(source, key)) return;
    selected[key] = source[key];
  });
  return selected;
}

function filterMobileFilesForOutputCells(resultFiles, cells) {
  const files = Array.isArray(resultFiles) ? resultFiles : [];
  if (!files.length) return [];
  const attachments = collectMobileAttachmentsFromValue(cells);
  if (!attachments.length) return [];
  const names = new Set(
    attachments
      .map((attachment) => normalizeMobileText(attachment && attachment.name))
      .filter(Boolean),
  );
  const mimeTypes = new Set(
    attachments
      .map((attachment) => normalizeMobileText(attachment && (attachment.type || attachment.mimeType)))
      .filter(Boolean),
  );
  return files.filter((file) => {
    const name = normalizeMobileText(file && file.name);
    const mimeType = normalizeMobileText(file && (file.mimeType || file.type));
    return (name && names.has(name)) || (mimeType && mimeTypes.has(mimeType));
  });
}

function buildMobileResultOutputs(definitionRecord, resultText, resultFiles = [], output = {}) {
  const outputs = buildNormalizedMobileOutputDefinitions(definitionRecord);
  if (!outputs.length) return [];
  const files = Array.isArray(resultFiles) ? resultFiles : [];
  const outputCells = asPlainObject(asPlainObject(output).cells);
  return outputs.map((entry, index) => {
    const output = asPlainObject(entry);
    const mobile = asPlainObject(output.mobile);
    const target = asPlainObject(output.target);
    const selectedCells = selectMobileOutputCellsForTarget(outputCells, target);
    const selectedText = buildMobileTextFromOutputCells({ cells: selectedCells });
    const fallbackText = normalizeMobileText(resultText);
    const selectedFiles = filterMobileFilesForOutputCells(files, selectedCells);
    const kind =
      normalizeMobileText(mobile.kind || output.type || output.kind).toLowerCase() ||
      'text';
    return {
      id: normalizeMobileText(output.id) || `output-${index + 1}`,
      label: normalizeMobileText(output.name || output.label) || `Output ${index + 1}`,
      kind,
      text: selectedText || (index === 0 && !isManualPlaceholderValue(fallbackText) ? fallbackText : ''),
      files: selectedFiles.length ? selectedFiles : index === 0 && !Object.keys(outputCells).length ? files : [],
    };
  });
}

function buildExpectedMobileResultOutputs(definitionRecord) {
  const outputs = buildNormalizedMobileOutputDefinitions(definitionRecord);
  return outputs.map((entry, index) => {
    const output = asPlainObject(entry);
    const mobile = asPlainObject(output.mobile);
    const kind =
      normalizeMobileText(mobile.kind || output.type || output.kind).toLowerCase() ||
      'text';
    return {
      id: normalizeMobileText(output.id) || `output-${index + 1}`,
      label: normalizeMobileText(output.name || output.label) || `Output ${index + 1}`,
      kind,
      text: '',
      files: [],
    };
  });
}

async function buildMobileInputCandidates(payload, definitionRecord) {
  const request = asPlainObject(payload);
  const inputs = asPlainObject(request.inputs);
  const { files, extractedFiles, extractedFileLists } = await extractMobileFiles(payload);
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const declaredInputs = Array.isArray(definition.inputs) ? definition.inputs : [];
  const invocationArgs = declaredInputs.map((entry, index) => {
    const input = asPlainObject(entry);
    const inputId = normalizeMobileText(input.id || input.name) || `input-${index + 1}`;
    const scalarValue = normalizeMobileText(inputs[inputId]);
    const uploadedFiles = normalizeMobileUploadedFileList(files, inputId);
    const extractedList = Array.isArray(extractedFileLists[inputId])
      ? extractedFileLists[inputId]
      : [];
    if (isMobileRegionInput(input)) {
      return buildMobileRegionInputValue(inputId, scalarValue, extractedList, uploadedFiles);
    }
    if (isMobileFileLikeInput(input)) {
      const extractedFile =
        extractedFiles[inputId] && typeof extractedFiles[inputId] === 'object'
          ? extractedFiles[inputId]
          : null;
      if (extractedFile && normalizeMobileText(extractedFile.content)) {
        return normalizeMobileText(extractedFile.content);
      }
      if (uploadedFiles[0]) {
        return formatMobileUploadedFileMarker(inputId, uploadedFiles[0], 0);
      }
      return scalarValue;
    }
    return scalarValue;
  });

  if (!declaredInputs.length) {
    Object.values(inputs)
      .filter((value) => value != null && typeof value !== 'object')
      .map((value) => String(value).trim())
      .filter(Boolean)
      .forEach((value) => invocationArgs.push(value));
  }

  return {
    inputs,
    files,
    extractedFiles,
    extractedFileLists,
    invocationArgs,
  };
}

function buildPortableValueMap(definitionRecord, invocationArgs) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const defaults = asPlainObject(definition.defaults);
  const portableInputRefs = Array.isArray(defaults.portableInputRefs) ? defaults.portableInputRefs : [];
  const runtimeInputCells = Array.isArray(defaults.runtimeInputCells) ? defaults.runtimeInputCells : [];
  const result = new Map();

  invocationArgs.forEach((rawValue, index) => {
    const ref =
      portableInputRefs[index] && typeof portableInputRefs[index] === 'object'
        ? asPlainObject(portableInputRefs[index])
        : buildPortableRefFromRuntimeCell(defaults, index, runtimeInputCells[index]);
    const value = String(invocationArgs[index] == null ? '' : invocationArgs[index]);
    const tokens = [
      normalizeMobileText(ref.token),
      ref.kind === 'named-cell' || ref.kind === 'named-region'
        ? `@${normalizeMobileText(ref.name)}`
        : '',
      ref.kind === 'named-cell' || ref.kind === 'named-region'
        ? `@@${normalizeMobileText(ref.name)}`
        : '',
      ref.kind === 'local-cell' ? `@${normalizeMobileText(ref.cellId)}` : '',
      ref.kind === 'local-cell' ? `@@${normalizeMobileText(ref.cellId)}` : '',
      ref.kind === 'sheet-cell'
        ? `@'${normalizeMobileText(ref.sheetName)}'!${normalizeMobileText(ref.cellId)}`
        : '',
      ref.kind === 'sheet-cell'
        ? `@@'${normalizeMobileText(ref.sheetName)}'!${normalizeMobileText(ref.cellId)}`
        : '',
    ].filter(Boolean);

    tokens.forEach((token) => {
      result.set(token, value);
    });
  });

  return result;
}

function renderPortablePromptTemplate(template, valueMap) {
  let output = String(template || '');
  Array.from(valueMap.entries())
    .sort((left, right) => right[0].length - left[0].length)
    .forEach(([token, value]) => {
      output = output.split(token).join(String(value == null ? '' : value));
    });
  return output.replace(/\s{2,}/g, ' ').trim();
}

function classifyPortableExecutionPromptFromRaw(rawValue) {
  const raw = normalizeMobileText(rawValue);
  if (!raw) return null;
  if (raw.startsWith("'")) {
    return {
      mode: 'ask',
      promptTemplate: raw.slice(1).trim(),
      rawSource: raw,
    };
  }
  if (raw.startsWith('>')) {
    return {
      mode: 'list',
      promptTemplate: raw.slice(1).trim(),
      rawSource: raw,
    };
  }
  if (raw.startsWith('#')) {
    const payload = raw.slice(1).trim();
    const parts = payload.split(';');
    if (parts.length >= 3) {
      const maybeRows = parseInt(parts[parts.length - 1].trim(), 10);
      const maybeCols = parseInt(parts[parts.length - 2].trim(), 10);
      if (Number.isFinite(maybeRows) && Number.isFinite(maybeCols)) {
        return {
          mode: 'table',
          promptTemplate: parts.slice(0, -2).join(';').trim(),
          colsLimit: maybeCols,
          rowsLimit: maybeRows,
          rawSource: raw,
        };
      }
    }
    return {
      mode: 'table',
      promptTemplate: payload,
      rawSource: raw,
    };
  }
  return null;
}

function buildPortableRefFromRuntimeCell(defaults, index, cell) {
  const portableInputRefs = Array.isArray(defaults.portableInputRefs) ? defaults.portableInputRefs : [];
  const runtimeInputCells = Array.isArray(defaults.runtimeInputCells) ? defaults.runtimeInputCells : [];
  const portable = portableInputRefs[index];
  if (portable && typeof portable === 'object') return portable;
  return {
    kind: 'local-cell',
    sheetId: normalizeMobileText(cell && cell.sheetId),
    sheetName: '',
    cellId: normalizeMobileText(cell && cell.cellId).toUpperCase(),
    token: `@${normalizeMobileText(cell && cell.cellId).toUpperCase()}`,
  };
}

async function derivePortableExecutionFromSourceWorkbook(
  definitionRecord,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const metadata = asPlainObject(definitionRecord && definitionRecord.metadata);
  const defaults = asPlainObject(definition.defaults);
  if (mobileDefinitionHasPortableWorkbookSnapshot(definitionRecord)) {
    return {
      sourceWorkbookId: normalizeMobileText(metadata.sourceWorkbookId),
      sourceWorkbookPresent: true,
      hasRunnableOutputTarget: true,
      reason: '',
      usesPortableWorkbookSnapshot: true,
    };
  }
  const sourceWorkbookId = normalizeMobileText(metadata.sourceWorkbookId);
  if (!sourceWorkbookId) return null;
  const sourceWorkbookDoc = await invokeMethodWithContext(
    rpcContext,
    'sheets.one',
    sourceWorkbookId,
  );
  const workbook = asPlainObject(sourceWorkbookDoc && sourceWorkbookDoc.workbook);
  const runtimeInputCells = Array.isArray(defaults.runtimeInputCells) ? defaults.runtimeInputCells : [];

  for (let index = 0; index < runtimeInputCells.length; index += 1) {
    const cell = asPlainObject(runtimeInputCells[index]);
    const workbookCell = getWorkbookCellRecord(workbook, cell.sheetId, cell.cellId);
    const parsed = classifyPortableExecutionPromptFromRaw(
      normalizeMobileText(workbookCell && workbookCell.source),
    );
    if (!parsed) continue;
    return {
      ...parsed,
      sourceRef: buildPortableRefFromRuntimeCell(defaults, index, cell),
    };
  }

  return null;
}

function buildAttachmentSourceValueForMobileFile(file) {
  const source = asPlainObject(file);
  return buildAttachmentSourceValue({
    name: normalizeMobileText(source.name) || 'attachment',
    type: normalizeMobileText(source.mimeType) || 'application/octet-stream',
    content: String(source.content || ''),
    contentArtifactId: normalizeMobileText(source.contentArtifactId),
    binaryArtifactId: normalizeMobileText(source.binaryArtifactId),
    downloadUrl: normalizeMobileText(source.downloadUrl),
    previewUrl: normalizeMobileText(source.previewUrl),
    ...(normalizeAttachmentThumbnails(source.thumbnails)
      ? { thumbnails: normalizeAttachmentThumbnails(source.thumbnails) }
      : {}),
    pending: false,
    converting: false,
  });
}

function buildInvocationAttachmentCellRecord(file) {
  const source = asPlainObject(file);
  const attachmentMeta = {
    name: normalizeMobileText(source.name) || 'attachment',
    type: normalizeMobileText(source.mimeType) || 'application/octet-stream',
    pending: false,
    converting: false,
    binaryArtifactId: normalizeMobileText(source.binaryArtifactId),
    contentArtifactId: normalizeMobileText(source.contentArtifactId),
    downloadUrl: normalizeMobileText(source.downloadUrl),
    previewUrl: normalizeMobileText(source.previewUrl),
    ...(normalizeAttachmentThumbnails(source.thumbnails)
      ? { thumbnails: normalizeAttachmentThumbnails(source.thumbnails) }
      : {}),
  };

  return {
    source: buildAttachmentSourceValueForMobileFile(source),
    value: '',
    displayValue: attachmentMeta.name,
    computedValue: '',
    shownOutput: attachmentMeta.name,
    shownHtml: attachmentMeta.name,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: '',
    attachmentMeta,
    sourceVersion: 1,
    computedVersion: 1,
    dependencyVersion: 1,
    dependencySignature: '',
  };
}

function normalizeMobileRuntimeDefinitionRecord(definitionRecord) {
  const source = asPlainObject(definitionRecord);
  const definition = asPlainObject(source.definition);
  const defaults = asPlainObject(definition.defaults);
  const resourceRoles = Array.isArray(definition.resourceRoles) ? definition.resourceRoles : [];
  const runtimeResourceCells = Array.isArray(defaults.runtimeResourceCells)
    ? defaults.runtimeResourceCells
    : [];
  const runtimeInputCells = Array.isArray(defaults.runtimeInputCells)
    ? defaults.runtimeInputCells
    : [];
  const portableInputRefs = Array.isArray(defaults.portableInputRefs)
    ? defaults.portableInputRefs
    : [];
  const inputs = Array.isArray(definition.inputs) ? definition.inputs : [];
  const resourceCellKeys = new Set(
    runtimeResourceCells
      .map((entry) => {
        const sheetId = normalizeMobileText(entry && entry.sheetId);
        const cellId = normalizeMobileText(entry && entry.cellId).toUpperCase();
        return sheetId && cellId ? `${sheetId}:${cellId}` : '';
      })
      .filter(Boolean),
  );
  const keptIndexes = [];
  const filteredInputs = inputs.filter((entry, index) => {
    const cell = asPlainObject(runtimeInputCells[index]);
    const sheetId = normalizeMobileText(cell.sheetId);
    const cellId = normalizeMobileText(cell.cellId).toUpperCase();
    if (sheetId && cellId && resourceCellKeys.has(`${sheetId}:${cellId}`)) {
      return false;
    }
    keptIndexes.push(index);
    return true;
  });

  return {
    ...source,
    definition: {
      ...definition,
      inputs: filteredInputs,
      resourceRoles: resourceRoles.map((entry) => {
        const role = asPlainObject(entry);
        if (normalizeMobileText(role.bindingMode).toLowerCase() !== 'cell-attachment') {
          return role;
        }
        return {
          ...role,
          acceptedMimeTypes: [],
        };
      }),
      defaults: {
        ...defaults,
        runtimeInputCells: keptIndexes.map((index) => runtimeInputCells[index]),
        portableInputRefs: keptIndexes.map((index) => portableInputRefs[index]),
        runtimeResourceCells,
      },
    },
  };
}

async function seedInvocationResourceBindings(
  sheetDocumentId,
  extractedFiles,
  definitionRecord,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const resourceRoles = Array.isArray(definition.resourceRoles) ? definition.resourceRoles : [];
  const requiredRoles = resourceRoles.filter((role) => role && role.required !== false);
  const extractedMap = asPlainObject(extractedFiles);
  const extractedEntries = Object.entries(extractedMap);
  if (!requiredRoles.length || !extractedEntries.length) {
    return {
      bindingEntries: [],
      snapshotResources: [],
    };
  }
  const targetSheetDocumentId = normalizeMobileText(sheetDocumentId);

  const activeSheetId = 'sheet-1';
  const cells = {};
  const bindingEntries = [];
  const snapshotResources = [];

  for (const [index, role] of requiredRoles.entries()) {
    const roleId = normalizeMobileText(role && role.id);
    const directFile =
      extractedMap[roleId] && typeof extractedMap[roleId] === 'object'
        ? extractedMap[roleId]
        : null;
    const fileEntry = extractedEntries[index];
    const file = directFile || (fileEntry ? fileEntry[1] : null);
    if (!file) continue;
    const cellId = MOBILE_RESOURCE_BINDING_CELL_IDS[index] || `Z${index + 1}`;
    cells[cellId] = await compactWorkbookCellRecordPayload(
      buildInvocationAttachmentCellRecord(file),
      {
        sheetDocumentId: targetSheetDocumentId,
        sheetId: activeSheetId,
        cellId,
        scope: 'mobile-resource-binding',
      },
    );
    bindingEntries.push({
      roleId,
      bindingType: 'cell-attachment',
      localSheetId: activeSheetId,
      localCellId: cellId,
      config: {
        mimeType: normalizeMobileText(file && file.mimeType),
      },
    });
    snapshotResources.push({
      roleId,
      bindingType: 'cell-attachment',
      localSheetId: activeSheetId,
      localCellId: cellId,
      cell: cells[cellId],
      file: {
        name: normalizeMobileText(file && file.name) || 'attachment',
        mimeType: normalizeMobileText(file && file.mimeType) || 'application/octet-stream',
        size: Number(file && file.size) || 0,
        binaryArtifactId: normalizeMobileText(file && file.binaryArtifactId),
        contentArtifactId: normalizeMobileText(file && file.contentArtifactId),
        downloadUrl: normalizeMobileText(file && file.downloadUrl),
        previewUrl: normalizeMobileText(file && file.previewUrl),
      },
    });
  }

  if (targetSheetDocumentId && Object.keys(cells).length) {
    await invokeMethodWithContext(rpcContext, 'sheets.saveWorkbook', targetSheetDocumentId, {
      sheets: {
        [activeSheetId]: {
          cells,
        },
      },
    });
  }

  return {
    bindingEntries,
    snapshotResources,
  };
}

function mobileDefinitionHasPortableWorkbookSnapshot(definitionRecord) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const defaults = asPlainObject(definition.defaults);
  return !!(
    defaults.portableWorkbookSnapshot &&
    typeof defaults.portableWorkbookSnapshot === 'object'
  );
}

async function ensureMobileVirtualFormulaInstallation(payload, options = {}) {
  const request = asPlainObject(payload);
  const automation = asPlainObject(request.automation);
  const solutionId = normalizeMobileText(automation.id);
  const automationSlug = normalizeMobileText(automation.slug);
  const automationTitle = normalizeMobileText(automation.title);
  if (!solutionId) {
    throw new Error('Mobile automation payload is missing automation.id');
  }

  const rpcContext =
    options && options.rpcContext && typeof options.rpcContext === 'object'
      ? options.rpcContext
      : SYSTEM_METHOD_CONTEXT;
  const localDefinitionCandidateIds = [
    automationSlug,
    automationTitle ? automationTitle.toLowerCase().replace(/\s+/g, '_') : '',
  ].filter(Boolean);
  let existingDefinition = null;
  for (let index = 0; index < localDefinitionCandidateIds.length; index += 1) {
    const candidateId = normalizeMobileText(localDefinitionCandidateIds[index]);
    if (!candidateId) continue;
    existingDefinition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.id': candidateId,
    });
    if (existingDefinition) break;
  }
  if (!existingDefinition && automationTitle) {
    existingDefinition = await VirtualFormulaDefinitions.findOneAsync({
      'definition.name': automationTitle.toUpperCase(),
    });
  }

  let existingInstallation = null;
  if (existingDefinition) {
    const existingDefinitionId = normalizeMobileText(
      existingDefinition &&
        existingDefinition.definition &&
        existingDefinition.definition.id,
    );
    if (existingDefinitionId) {
      existingInstallation = await VirtualFormulaInstallations.findOneAsync({
        definitionId: existingDefinitionId,
        ownerId: 'local-runtime',
        active: true,
      });
      if (!existingInstallation) {
        existingInstallation = await VirtualFormulaInstallations.findOneAsync({
          definitionId: existingDefinitionId,
          active: true,
        });
      }
    }
  }

  let imported = null;
  const definition = existingDefinition
    ? normalizeMobileRuntimeDefinitionRecord(existingDefinition)
    : await (async () => {
        imported = await invokeMethodWithContext(
          rpcContext,
          'hub.importMarketplaceVirtualFormula',
          {
            solution: {
              id: solutionId,
              slug: automationSlug,
              title: automationTitle,
            },
            publishState: 'published',
          },
        );
        return imported && imported.definition
          ? normalizeMobileRuntimeDefinitionRecord(imported.definition)
          : null;
      })();
  const invocationSheetDocumentId = normalizeMobileText(options.sheetDocumentId);
  const bindingContext = await seedInvocationResourceBindings(
    invocationSheetDocumentId,
    asPlainObject(options.extractedFiles),
    definition,
    rpcContext,
  );
  if (
    imported &&
    imported.requirements &&
    Array.isArray(imported.requirements.requiredResourceRoles) &&
    imported.requirements.requiredResourceRoles.length &&
    !bindingContext.bindingEntries.length
  ) {
    throw new Error(
      `Missing mobile file input for required resource role ${normalizeMobileText(imported.requirements.requiredResourceRoles[0].roleId)}`,
    );
  }

  const installation = await invokeMethodWithContext(
    rpcContext,
    'virtualFormulas.saveInstallation',
    {
      definitionId:
        definition && definition.definition && definition.definition.id
          ? normalizeMobileText(definition.definition.id)
          : normalizeMobileText(definition && definition._id),
      ownerId: 'local-runtime',
      bindingEntries: bindingContext.bindingEntries,
      configurableCellOverrides:
        Array.isArray(existingInstallation && existingInstallation.configurableCellOverrides)
          ? existingInstallation.configurableCellOverrides
          : [],
    },
  );

  return {
    definition,
    installation,
    bindingContext,
    requirements: imported && imported.requirements
      ? imported.requirements
      : buildInstallRequirements(definition),
  };
}

function definitionNeedsRuntimeWorkbook(definitionRecord) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const nodes =
    definition.executionGraph && Array.isArray(definition.executionGraph.nodes)
      ? definition.executionGraph.nodes
      : [];
  return nodes.some((node) => normalizeMobileText(node && node.kind) === 'eval-cell');
}

function getWorkbookCellRecord(workbook, sheetId, cellId) {
  const normalizedSheetId = normalizeMobileText(sheetId);
  const normalizedCellId = normalizeMobileText(cellId).toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return null;
  const source = asPlainObject(workbook);
  const sheets = asPlainObject(source.sheets);
  const sheet = asPlainObject(sheets[normalizedSheetId]);
  const cells = asPlainObject(sheet.cells);
  const cell = cells[normalizedCellId];
  return cell && typeof cell === 'object' ? cell : null;
}

function parseWorkbookCellId(cellId) {
  const match = /^([A-Z]+)([0-9]+)$/.exec(normalizeMobileText(cellId).toUpperCase());
  if (!match) return null;
  let col = 0;
  for (let index = 0; index < match[1].length; index += 1) {
    col = col * 26 + (match[1].charCodeAt(index) - 64);
  }
  const row = Number.parseInt(match[2], 10);
  if (!col || !Number.isFinite(row) || row <= 0) return null;
  return { col, row };
}

function workbookColumnIndexToLabel(index) {
  let result = '';
  let value = Number(index) || 0;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function listWorkbookRegionCellIds(startCellId, endCellId) {
  const start = parseWorkbookCellId(startCellId);
  const end = parseWorkbookCellId(endCellId);
  if (!start || !end) return [];
  const rowStart = Math.min(start.row, end.row);
  const rowEnd = Math.max(start.row, end.row);
  const colStart = Math.min(start.col, end.col);
  const colEnd = Math.max(start.col, end.col);
  const cellIds = [];
  for (let row = rowStart; row <= rowEnd; row += 1) {
    for (let col = colStart; col <= colEnd; col += 1) {
      cellIds.push(`${workbookColumnIndexToLabel(col)}${row}`);
    }
  }
  return cellIds;
}

function isWorkbookCellRunnable(cell) {
  const source = asPlainObject(cell);
  return !!(
    normalizeMobileText(source.source) ||
    normalizeMobileText(source.displayValue) ||
    normalizeMobileText(source.value)
  );
}

async function resolveRuntimeWorkbookAvailability(
  definitionRecord,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const metadata = asPlainObject(definitionRecord && definitionRecord.metadata);
  const defaults = asPlainObject(definition.defaults);
  const sourceWorkbookId = normalizeMobileText(metadata.sourceWorkbookId);
  if (!sourceWorkbookId) {
    return {
      sourceWorkbookId: '',
      sourceWorkbookPresent: false,
      hasRunnableOutputTarget: false,
      reason: 'runtime package is missing metadata.sourceWorkbookId',
    };
  }

  const sourceWorkbook = await invokeMethodWithContext(
    SYSTEM_METHOD_CONTEXT,
    'sheets.one',
    sourceWorkbookId,
  );
  if (!sourceWorkbook || !sourceWorkbook.workbook) {
    return {
      sourceWorkbookId,
      sourceWorkbookPresent: false,
      hasRunnableOutputTarget: false,
      reason: `runtime package source workbook ${sourceWorkbookId} is not available on this backend`,
    };
  }

  const workbook = asPlainObject(sourceWorkbook.workbook);
  const runtimeOutput = asPlainObject(defaults.runtimeOutput);
  const runtimeDefinitionCell = asPlainObject(defaults.runtimeDefinitionCell);
  const outputSheetId =
    normalizeMobileText(runtimeOutput.sheetId) ||
    normalizeMobileText(runtimeDefinitionCell.sheetId) ||
    'sheet-1';
  const outputCellId = normalizeMobileText(runtimeOutput.cellId).toUpperCase();
  const outputSourceCellId = normalizeMobileText(runtimeOutput.sourceCellId).toUpperCase();
  const runtimeOutputSourceCellId = normalizeMobileText(
    defaults.runtimeOutputSourceCellId,
  ).toUpperCase();
  const evalTargetCellId = outputSourceCellId || runtimeOutputSourceCellId || outputCellId;
  const evalTargetCell = evalTargetCellId
    ? getWorkbookCellRecord(workbook, outputSheetId, evalTargetCellId)
    : null;
  const regionCellIds =
    normalizeMobileText(runtimeOutput.kind).toLowerCase() === 'region'
      ? listWorkbookRegionCellIds(runtimeOutput.startCellId, runtimeOutput.endCellId)
      : [];
  const runnableRegionCellId = regionCellIds.find((cellId) =>
    isWorkbookCellRunnable(getWorkbookCellRecord(workbook, outputSheetId, cellId)),
  );
  const hasRunnableOutputTarget =
    isWorkbookCellRunnable(evalTargetCell) || !!runnableRegionCellId;

  return {
    sourceWorkbookId,
    sourceWorkbookPresent: true,
    hasRunnableOutputTarget,
    reason: hasRunnableOutputTarget
      ? ''
      : evalTargetCellId
        ? `runtime execution target ${outputSheetId}:${evalTargetCellId} is missing from source workbook ${sourceWorkbookId}`
        : regionCellIds.length
          ? `runtime execution region ${outputSheetId}:${normalizeMobileText(runtimeOutput.startCellId).toUpperCase()}:${normalizeMobileText(runtimeOutput.endCellId).toUpperCase()} has no runnable cells in source workbook ${sourceWorkbookId}`
          : 'runtime package is missing defaults.runtimeOutput.sourceCellId, defaults.runtimeOutput.cellId, and region bounds',
  };
}

function isVirtualFormulaRunWaitingOnAI(run) {
  const source = run && typeof run === 'object' ? run : {};
  const waitingOn = Array.isArray(source.waitingOn) ? source.waitingOn : [];
  return waitingOn
    .map((entry) => normalizeMobileText(entry).toLowerCase())
    .includes('ai.request_chat');
}

async function hasAIJobForVirtualFormulaRun(run) {
  const runId = normalizeMobileText(run && run._id);
  if (!runId) return false;
  const activeStatuses = [
    JOB_STATUS.QUEUED,
    JOB_STATUS.LEASED,
    JOB_STATUS.RUNNING,
    JOB_STATUS.RETRYING,
    JOB_STATUS.COMPLETED,
    JOB_STATUS.CANCELLED,
  ];
  const exactJob = await Jobs.findOneAsync(
    {
      type: 'ai.request_chat',
      'payload.queueMeta.virtualFormula.runId': runId,
      status: { $in: activeStatuses },
    },
    {
      fields: {
        _id: 1,
      },
    },
  );
  if (exactJob && exactJob._id) return true;
  const sheetDocumentId =
    normalizeMobileText(run && run.sheetDocumentId) || `virtual-formula-run:${runId}`;
  if (!sheetDocumentId) return false;
  const candidateJobs = await Jobs.find(
    {
      type: 'ai.request_chat',
      'payload.queueMeta.sheetDocumentId': sheetDocumentId,
      status: { $in: activeStatuses },
    },
    {
      fields: {
        _id: 1,
        'payload.queueMeta.queueIdentity': 1,
      },
    },
  ).fetchAsync();
  const runNeedle = `:vf:${runId}`;
  return candidateJobs.some((candidate) => {
    const queueIdentity = normalizeMobileText(
      candidate && candidate.payload && candidate.payload.queueMeta
        ? candidate.payload.queueMeta.queueIdentity
        : '',
    );
    return queueIdentity.includes(runNeedle);
  });
}

async function runVirtualFormulaForMobile(payload, installResult) {
  const definitionRecord = installResult && installResult.definition ? installResult.definition : null;
  const installationRecord = installResult && installResult.installation ? installResult.installation : null;
  if (!definitionRecord || !definitionRecord.definition) {
    throw new Error('Virtual formula definition was not installed');
  }

  const definition = definitionRecord.definition;
  const metadata = asPlainObject(definitionRecord.metadata);
  const defaults = asPlainObject(definition.defaults);
  const request = asPlainObject(payload);
  const automation = asPlainObject(request.automation);
  const activeSheetId =
    normalizeMobileText(
      (defaults.runtimeDefinitionCell && defaults.runtimeDefinitionCell.sheetId) ||
        metadata.sourceSheetId,
    ) || 'sheet-1';
  const rootCellId = 'A1';
  const sheetDocumentId = normalizeMobileText(
    installResult && installResult.invocationSheetDocumentId,
  );
  const usesPortableWorkbookSnapshot = mobileDefinitionHasPortableWorkbookSnapshot(definitionRecord);
  if (!sheetDocumentId && !usesPortableWorkbookSnapshot) {
    throw new Error('Mobile virtual formula run is missing an invocation host');
  }
  const rootCellRef = `${activeSheetId}:${rootCellId}`;
  let shouldCleanupSheet = false;

  try {
    const inputPayload = await buildMobileInputCandidates(payload, definitionRecord);
    const bindingContext = asPlainObject(installResult && installResult.bindingContext);
    const run = await invokeMethod('virtualFormulas.createRun', {
      definitionId: normalizeMobileText(definition.id),
      installationId: normalizeMobileText(installationRecord && installationRecord._id),
      sheetDocumentId,
      activeSheetId,
      rootCellId,
      invocationFormula: `=${normalizeMobileText(definition.name || automation.slug || 'automation')}()`,
      snapshot: {
        resources: Array.isArray(bindingContext.snapshotResources)
          ? bindingContext.snapshotResources
          : [],
      },
    });

    await VirtualFormulaRuns.updateAsync(run._id, {
      $set: {
        invocationArgs: inputPayload.invocationArgs,
        mobileClientJobId: normalizeMobileText(request.clientJobId),
        mobileClientUserId: normalizeMobileText(request.mobileUserId),
        mobileAutomationTitle:
          normalizeMobileText(automation.title || automation.slug || definition.name) ||
          'Formula completed',
      },
    });

    const startedRun = await invokeMethod('virtualFormulas.startRun', run._id);
    const latestRun = await VirtualFormulaRuns.findByIdAsync(startedRun._id);
    if (!latestRun) {
      throw new Error('Virtual formula run did not start correctly');
    }
    if (isVirtualFormulaRunStatus(latestRun, VIRTUAL_FORMULA_RUN_STATUSES.FAILED)) {
      shouldCleanupSheet = true;
      throw new Error(
        normalizeMobileText(latestRun.error) ||
          normalizeMobileText(latestRun.statusText) ||
          'Virtual formula run failed',
      );
    }
    if (isActiveVirtualFormulaRunStatus(latestRun)) {
      if (
        isVirtualFormulaRunWaitingOnAI(latestRun) &&
        !(await hasAIJobForVirtualFormulaRun(latestRun))
      ) {
        shouldCleanupSheet = true;
        await VirtualFormulaRuns.updateAsync(latestRun._id, {
          $set: {
            status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
            statusText: 'Mobile runtime AI job was not queued; using mobile AI fallback',
            error: 'Mobile runtime AI job was not queued',
            waitingOn: [],
            failedAt: new Date(),
          },
        });
        return runMobileAutomationViaPrompt(
          payload,
          installResult,
          'runtime AI dependency did not enqueue a job for the mobile run',
        );
      }
      const runStatus = normalizeVirtualFormulaRunStatus(
        latestRun,
        VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
      );
      return {
        ok: true,
        runId: String(latestRun._id || ''),
        status: runStatus,
        statusText: normalizeMobileText(latestRun.statusText) || 'Running automation',
        usedRunner: 'virtual-formulas',
        resultText: '',
        resultOutputs: buildExpectedMobileResultOutputs(definitionRecord),
        output: {},
      };
    }

    const summary = await summarizeCompletedRunForMobile(latestRun, rootCellRef);
    summary.output = await enrichMobileOutputCellsWithCompletedMediaJobs(
      summary.output,
      definitionRecord,
      latestRun,
    );
    const attachmentResult =
      (await buildMobileAttachmentResult(summary.resultText, summary.output)) ||
      (await buildMobileAttachmentResultFromOutput(summary.output));
    if (attachmentResult && attachmentResult.pending) {
      return {
        ok: true,
        runId: String(latestRun._id || ''),
        status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
        statusText: normalizeMobileText(attachmentResult.statusText) || 'Generating attachment',
        usedRunner: 'virtual-formulas',
        resultText: '',
        output: attachmentResult.output,
      };
    }
    if (attachmentResult && attachmentResult.failed) {
      shouldCleanupSheet = true;
      return {
        ok: false,
        runId: String(latestRun._id || ''),
        status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
        statusText: normalizeMobileText(attachmentResult.statusText) || 'Attachment generation failed',
        usedRunner: 'virtual-formulas',
        resultText: '',
        error:
          normalizeMobileText(attachmentResult.error) ||
          normalizeMobileText(attachmentResult.statusText) ||
          'Attachment generation failed',
        output: attachmentResult.output,
      };
    }
    const summaryText =
      resolveMobileSummaryResultText(summary, latestRun && latestRun.statusText) ||
      buildMobileTextFromOutputCells(
        asPlainObject(await getVirtualFormulaRunProjectedResultPatch(latestRun)),
      );
    const statusText = normalizeMobileText(latestRun && latestRun.statusText);
    if (!summaryText && looksLikeStepLabel(statusText)) {
      shouldCleanupSheet = true;
      throw new Error('Virtual formula run completed without a materialized user result');
    }
    shouldCleanupSheet = true;

    return {
      ok:
        Object.prototype.hasOwnProperty.call(summary, 'ok')
          ? summary.ok !== false
          : isVirtualFormulaRunStatus(latestRun, VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED),
      runId: String(latestRun._id || ''),
      status: normalizeVirtualFormulaRunStatus(
        latestRun,
        VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
      ),
      statusText: normalizeMobileText(summary.statusText) || statusText,
      resultPatch: await getVirtualFormulaRunProjectedResultPatch(latestRun),
      run: latestRun,
      usedRunner: 'virtual-formulas',
      resultText: attachmentResult
        ? normalizeMobileText(attachmentResult.resultText) || summaryText || 'Automation completed.'
        : summaryText || 'Automation completed.',
      resultFileUrl: attachmentResult ? attachmentResult.resultFileUrl : '',
      resultFileName: attachmentResult ? attachmentResult.resultFileName : '',
      resultFiles:
        attachmentResult && Array.isArray(attachmentResult.resultFiles)
          ? attachmentResult.resultFiles
          : [],
      resultOutputs: buildMobileResultOutputs(
        definitionRecord,
        attachmentResult
          ? normalizeMobileText(attachmentResult.resultText)
          : summaryText || 'Automation completed.',
        attachmentResult && Array.isArray(attachmentResult.resultFiles)
          ? attachmentResult.resultFiles
          : [],
        summary.output,
      ),
      output: attachmentResult
        ? {
            ...stripAttachmentCellsFromMobileOutput(summary.output),
            ...attachmentResult.output,
          }
        : summary.output,
    };
  } finally {
    if (shouldCleanupSheet) {
      await Sheets.removeAsync({ _id: sheetDocumentId });
    }
  }
}

async function projectMobileRunTerminalStatusFromSteps(run) {
  const sourceRun = asPlainObject(run);
  const runId = normalizeMobileText(sourceRun._id);
  if (!runId || !isActiveVirtualFormulaRunStatus(sourceRun)) return run;

  const steps = await VirtualFormulaRunSteps.find(
    { runId },
    { sort: { sequence: 1, createdAt: 1 } },
  ).fetchAsync();
  if (!steps.length) return run;

  const failedStep = steps.find(
    (step) =>
      normalizeMobileText(step && step.status).toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
  );
  if (failedStep) {
    const message =
      normalizeMobileText(failedStep.error) ||
      normalizeMobileText(failedStep.statusText) ||
      'Step failed';
    return {
      ...sourceRun,
      status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
      statusText: message,
      error: message,
      currentStepId: normalizeMobileText(failedStep.stepId),
      waitingOn: [],
      failedAt: sourceRun.failedAt || new Date(),
    };
  }

  const allStepsCompleted = steps.every(
    (step) =>
      normalizeMobileText(step && step.status).toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
  );
  const finalizeStep =
    steps.find((step) => normalizeMobileText(step && step.kind) === 'finalize') ||
    steps.find((step) => normalizeMobileText(step && step.stepId) === 'finalize') ||
    null;
  const finalizeCompleted =
    finalizeStep &&
    normalizeMobileText(finalizeStep.status).toLowerCase() ===
      VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED;
  const resultPatch = await getVirtualFormulaRunProjectedResultPatch(sourceRun);
  if (!allStepsCompleted && !(finalizeCompleted && Object.keys(asPlainObject(resultPatch)).length)) {
    return run;
  }

  return {
    ...sourceRun,
    status: VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    statusText: normalizeMobileText(sourceRun.statusText) || 'Completed',
    currentStepId: '',
    waitingOn: [],
    completedAt: sourceRun.completedAt || new Date(),
  };
}

async function buildMobileRunStatusResult(runId, rpcContext = SYSTEM_METHOD_CONTEXT) {
  const normalizedRunId = String(runId || '').trim();
  const authenticatedUserId = normalizeMobileText(rpcContext && rpcContext.userId);
  const existingRun = await VirtualFormulaRuns.findByIdAsync(normalizedRunId);
  let run = await projectMobileRunTerminalStatusFromSteps(existingRun);
  if (!run) {
    throw new Error('Mobile automation run was not found');
  }
  const runUserId = normalizeMobileText(run && run.mobileClientUserId);
  if (runUserId && authenticatedUserId && runUserId !== authenticatedUserId) {
    const error = new Error('Mobile automation run was not found');
    error.statusCode = 404;
    throw error;
  }

  if (
    isVirtualFormulaRunWaitingOnAI(run) &&
    !(await hasAIJobForVirtualFormulaRun(run))
  ) {
    run = {
      ...asPlainObject(run),
      status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
      statusText: 'Mobile runtime AI job was not queued',
      error: 'Mobile runtime AI job was not queued',
      waitingOn: [],
      failedAt: run.failedAt || new Date(),
    };
  }

  const status = normalizeVirtualFormulaRunStatus(run);
  if (isVirtualFormulaRunStatus(run, VIRTUAL_FORMULA_RUN_STATUSES.FAILED)) {
    const operationTimeline = await loadMobileRunOperationTimeline(run._id, rpcContext);
    return {
      ok: false,
      runId: String(run._id || ''),
      status,
      statusText: normalizeMobileText(run.statusText),
      error: normalizeMobileText(run.error) || normalizeMobileText(run.statusText) || 'Automation failed',
      resultText: '',
      operationTimeline,
      output: {},
    };
  }

  if (!isVirtualFormulaRunStatus(run, VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED)) {
    const definitionRecord = normalizeMobileText(run.definitionId)
      ? await VirtualFormulaDefinitions.findOneAsync({
          'definition.id': normalizeMobileText(run.definitionId),
        })
      : null;
    const operationTimeline = await loadMobileRunOperationTimeline(run._id, rpcContext);
    return {
      ok: true,
      runId: String(run._id || ''),
      status: status || VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
      statusText: normalizeMobileText(run.statusText) || 'Running automation',
      resultText: '',
      resultOutputs: buildExpectedMobileResultOutputs(definitionRecord),
      operationTimeline,
      output: {},
    };
  }

  const summary = await summarizeCompletedRunForMobile(run, '');
  const definitionRecord = normalizeMobileText(run.definitionId)
    ? await VirtualFormulaDefinitions.findOneAsync({
        'definition.id': normalizeMobileText(run.definitionId),
      })
    : null;
  summary.output = await enrichMobileOutputCellsWithCompletedMediaJobs(
    summary.output,
    definitionRecord,
    run,
  );
  const projectedResultPatch = await getVirtualFormulaRunProjectedResultPatch(run);
  const summaryText =
    resolveMobileSummaryResultText(summary, run && run.statusText) ||
    buildMobileTextFromOutputCells(asPlainObject(projectedResultPatch));
  const attachmentResult =
    (await buildMobileAttachmentResult(summary.resultText, summary.output)) ||
    (await buildMobileAttachmentResultFromOutput(summary.output));
  if (attachmentResult && attachmentResult.pending) {
    const operationTimeline = await loadMobileRunOperationTimeline(run._id, rpcContext);
    return {
      ok: true,
      runId: String(run._id || ''),
      status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
      statusText: normalizeMobileText(attachmentResult.statusText) || 'Generating attachment',
      resultText: '',
      operationTimeline,
      output: attachmentResult.output,
    };
  }
  if (attachmentResult && attachmentResult.failed) {
    const operationTimeline = await loadMobileRunOperationTimeline(run._id, rpcContext);
    return {
      ok: false,
      runId: String(run._id || ''),
      status: VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
      statusText: normalizeMobileText(attachmentResult.statusText) || 'Attachment generation failed',
      error:
        normalizeMobileText(attachmentResult.error) ||
        normalizeMobileText(attachmentResult.statusText) ||
        'Attachment generation failed',
      resultText: '',
      operationTimeline,
      output: attachmentResult.output,
    };
  }
  const operationTimeline = await loadMobileRunOperationTimeline(run._id, rpcContext);
  return {
    ok: Object.prototype.hasOwnProperty.call(summary, 'ok') ? summary.ok !== false : true,
    runId: String(run._id || ''),
    status: VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
    statusText: normalizeMobileText(summary.statusText) || normalizeMobileText(run.statusText) || 'Completed',
    resultText: attachmentResult
      ? normalizeMobileText(attachmentResult.resultText) || summaryText
      : summaryText,
    resultPatch: projectedResultPatch,
    operationTimeline,
    resultFileUrl: attachmentResult ? attachmentResult.resultFileUrl : '',
    resultFileName: attachmentResult ? attachmentResult.resultFileName : '',
    resultFiles:
      attachmentResult && Array.isArray(attachmentResult.resultFiles)
        ? attachmentResult.resultFiles
        : [],
    resultOutputs: buildMobileResultOutputs(
      definitionRecord,
      attachmentResult
        ? normalizeMobileText(attachmentResult.resultText)
        : summaryText,
      attachmentResult && Array.isArray(attachmentResult.resultFiles)
        ? attachmentResult.resultFiles
        : [],
      summary.output,
    ),
    output: attachmentResult
      ? {
          ...stripAttachmentCellsFromMobileOutput(summary.output),
          ...attachmentResult.output,
        }
      : summary.output,
  };
}

function getMobileRunStatusCacheKey(runId, rpcContext = SYSTEM_METHOD_CONTEXT) {
  return [
    normalizeMobileText(rpcContext && rpcContext.userId),
    String(runId || '').trim(),
  ].join(':');
}

function cloneMobileRunStatusResult(result) {
  if (!result || typeof result !== 'object') return result;
  return JSON.parse(JSON.stringify(result));
}

function pruneMobileRunStatusCache(now = Date.now()) {
  if (mobileRunStatusCache.size <= 1_000) return;
  for (const [key, entry] of mobileRunStatusCache.entries()) {
    if (!entry || entry.expiresAt <= now || mobileRunStatusCache.size > 1_000) {
      mobileRunStatusCache.delete(key);
    }
    if (mobileRunStatusCache.size <= 1_000) break;
  }
}

async function buildCachedMobileRunStatusResult(runId, rpcContext = SYSTEM_METHOD_CONTEXT) {
  const cacheKey = getMobileRunStatusCacheKey(runId, rpcContext);
  const now = Date.now();
  const cached = mobileRunStatusCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cloneMobileRunStatusResult(cached.value);
  }
  const inflight = mobileRunStatusInflight.get(cacheKey);
  if (inflight) {
    return cloneMobileRunStatusResult(await inflight);
  }

  const promise = buildMobileRunStatusResult(runId, rpcContext)
    .then((result) => {
      const status = String(result && result.status ? result.status : '').trim().toLowerCase();
      const terminal =
        status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED ||
        status === VIRTUAL_FORMULA_RUN_STATUSES.FAILED;
      mobileRunStatusCache.set(cacheKey, {
        expiresAt:
          Date.now() +
          (terminal
            ? MOBILE_RUN_STATUS_TERMINAL_CACHE_TTL_MS
            : MOBILE_RUN_STATUS_ACTIVE_CACHE_TTL_MS),
        value: cloneMobileRunStatusResult(result),
      });
      pruneMobileRunStatusCache();
      return result;
    })
    .finally(() => {
      mobileRunStatusInflight.delete(cacheKey);
    });
  mobileRunStatusInflight.set(cacheKey, promise);
  return cloneMobileRunStatusResult(await promise);
}

async function runPortableExecutionForMobile(
  payload,
  installResult,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const definitionRecord = installResult && installResult.definition ? installResult.definition : null;
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const defaults = asPlainObject(definition.defaults);
  const portableExecution =
    defaults.portableExecution && typeof defaults.portableExecution === 'object'
      ? defaults.portableExecution
      : await derivePortableExecutionFromSourceWorkbook(definitionRecord, rpcContext);
  if (!portableExecution || !normalizeMobileText(portableExecution.promptTemplate)) {
    return null;
  }

  const request = asPlainObject(payload);
  const automation = asPlainObject(request.automation);
  const { inputs, files, extractedFiles, extractedFileLists, invocationArgs } = await buildMobileInputCandidates(
    payload,
    definitionRecord,
  );
  const valueMap = buildPortableValueMap(definitionRecord, invocationArgs);
  const renderedPrompt = renderPortablePromptTemplate(
    normalizeMobileText(portableExecution.promptTemplate),
    valueMap,
  );

  if (!renderedPrompt) {
    return null;
  }

  const portableInputRefs = Array.isArray(defaults.portableInputRefs) ? defaults.portableInputRefs : [];
  const portableOutputRefs = Array.isArray(defaults.portableOutputRefs)
    ? defaults.portableOutputRefs
    : defaults.portableOutputRef && typeof defaults.portableOutputRef === 'object'
      ? [defaults.portableOutputRef]
      : [];

  const promptLines = [
    `Automation: ${normalizeMobileText(definition.name || automation.title || automation.slug) || 'Automation'}`,
    normalizeMobileText(definition.description) ? `Description: ${normalizeMobileText(definition.description)}` : '',
    portableExecution.mode ? `Execution mode: ${normalizeMobileText(portableExecution.mode)}` : '',
    portableExecution.sourceRef ? `Execution source: ${formatPortableRef(portableExecution.sourceRef)}` : '',
    portableInputRefs.length
      ? `Portable input refs:\n${portableInputRefs.map((entry) => `- ${formatPortableRef(entry)}`).join('\n')}`
      : '',
    portableOutputRefs.length
      ? `Portable output refs:\n${portableOutputRefs.map((entry) => `- ${formatPortableRef(entry)}`).join('\n')}`
      : '',
    `Resolved prompt:\n${renderedPrompt}`,
    Object.keys(inputs).length
      ? `Raw mobile inputs:\n${Object.entries(inputs)
          .map(([key, value]) => `${key}: ${String(value == null ? '' : value)}`)
          .join('\n')}`
      : '',
    Object.keys(extractedFiles).length || Object.keys(extractedFileLists).length
      ? `Attached files:\n${formatMobileExtractedFileListsForPrompt(extractedFiles, extractedFileLists)}`
      : '',
    'Execute this portable MetaCells formula and return only the final user-facing result.',
  ].filter(Boolean);

  const resultText = await enqueueAIChatRequest(
    [
      {
        role: 'system',
        content:
          'You are executing a portable MetaCells formula for the mobile app. Use the resolved prompt and refs as the source of truth. Return only the final result for the user.',
      },
      {
        role: 'user',
        content: promptLines.join('\n\n'),
      },
    ],
    null,
    { timeoutMs: 180_000 },
  );

  return {
    ok: true,
    usedRunner: 'portable-execution',
    resultText: String(resultText || '').trim(),
    resultOutputs: buildMobileResultOutputs(
      definitionRecord,
      String(resultText || '').trim(),
      [],
    ),
    output: {
      text: String(resultText || '').trim(),
      prompt: renderedPrompt,
      mode: normalizeMobileText(portableExecution.mode),
    },
  };
}

async function runMobileAutomationViaPrompt(payload, installResult, reason) {
  const request = asPlainObject(payload);
  const automation = asPlainObject(request.automation);
  const definitionRecord = installResult && installResult.definition ? installResult.definition : null;
  const definition =
    definitionRecord && definitionRecord.definition && typeof definitionRecord.definition === 'object'
      ? definitionRecord.definition
      : {};
  const defaults = asPlainObject(definition.defaults);
  const { inputs, files, extractedFiles, extractedFileLists, invocationArgs } = await buildMobileInputCandidates(
    payload,
    definitionRecord,
  );
  const title = normalizeMobileText(definition.name || automation.title || automation.slug) || 'Automation';
  const description = normalizeMobileText(definition.description || automation.description);
  const tags = Array.isArray(automation.tags) ? automation.tags.map((tag) => String(tag || '').trim()).filter(Boolean) : [];
  const portableInputRefs = Array.isArray(defaults.portableInputRefs) ? defaults.portableInputRefs : [];
  const portableOutputRefs = Array.isArray(defaults.portableOutputRefs)
    ? defaults.portableOutputRefs
    : defaults.portableOutputRef && typeof defaults.portableOutputRef === 'object'
      ? [defaults.portableOutputRef]
      : [];

  const promptLines = [
    `Automation: ${title}`,
    description ? `Description: ${description}` : '',
    tags.length ? `Tags: ${tags.join(', ')}` : '',
    portableInputRefs.length
      ? `Portable input refs:\n${portableInputRefs.map((entry) => `- ${formatPortableRef(entry)}`).join('\n')}`
      : '',
    portableOutputRefs.length
      ? `Portable output refs:\n${portableOutputRefs.map((entry) => `- ${formatPortableRef(entry)}`).join('\n')}`
      : '',
    invocationArgs.length ? `Invocation args:\n${invocationArgs.map((value, index) => `${index + 1}. ${value}`).join('\n')}` : '',
    Object.keys(inputs).length
      ? `Raw mobile inputs:\n${Object.entries(inputs)
          .map(([key, value]) => `${key}: ${String(value == null ? '' : value)}`)
          .join('\n')}`
      : '',
    Object.keys(extractedFiles).length || Object.keys(extractedFileLists).length
      ? `Attached files:\n${formatMobileExtractedFileListsForPrompt(extractedFiles, extractedFileLists)}`
      : '',
    'Run this automation from the provided description and inputs. Return only the final user-facing result text.',
  ].filter(Boolean);

  const resultText = await enqueueAIChatRequest(
    [
      {
        role: 'system',
        content:
          'You are executing a MetaCells mobile automation. Follow the provided automation description and input values exactly. Return only the final result text for the user.',
      },
      {
        role: 'user',
        content: promptLines.join('\n\n'),
      },
    ],
    null,
    { timeoutMs: 180_000 },
  );

  return {
    ok: true,
    usedRunner: 'ai-fallback',
    fallbackReason: normalizeMobileText(reason),
    resultText: String(resultText || '').trim(),
    resultOutputs: buildMobileResultOutputs(
      definitionRecord,
      String(resultText || '').trim(),
      [],
    ),
    output: {
      text: String(resultText || '').trim(),
    },
  };
}

function buildRequiredChannelSetupError(requiredChannels) {
  const blockingChannels = (Array.isArray(requiredChannels) ? requiredChannels : []).filter(
    (entry) =>
      normalizeMobileText(entry && entry.status).toLowerCase() !==
      REQUIRED_CHANNEL_STATUSES.READY,
  );
  const primaryLabel = normalizeMobileText(
    blockingChannels[0] &&
      (blockingChannels[0].label || blockingChannels[0].connectorId),
  );
  const message =
    blockingChannels.length <= 1
      ? `${primaryLabel || 'A required channel'} must be connected before this automation can run.`
      : 'Required channels must be connected before this automation can run.';
  const error = new Error(message);
  error.statusCode = 409;
  error.error = 'mobile-automation-channel-setup-required';
  error.reason = message;
  error.details = {
    dependenciesReady: false,
    requiredChannels,
    blockingRequiredChannels: blockingChannels,
  };
  return error;
}

async function ensureAutomationChannelDependenciesReady(
  requirements,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const source = requirements && typeof requirements === 'object' ? requirements : {};
  const requiredChannelPackages = Array.isArray(source.requiredChannelPackages)
    ? source.requiredChannelPackages
    : [];
  if (!requiredChannelPackages.length) {
    return {
      dependenciesReady: true,
      requiredChannels: [],
    };
  }
  const resolved = await invokeMethodWithContext(
    rpcContext,
    'hub.resolveInstallRequiredChannels',
    {
      requiredChannelPackages,
    },
  );
  const requiredChannels =
    resolved && Array.isArray(resolved.requiredChannels) ? resolved.requiredChannels : [];
  const dependenciesReady =
    resolved && typeof resolved.dependenciesReady === 'boolean'
      ? resolved.dependenciesReady
      : requiredChannels.every(
          (entry) =>
            normalizeMobileText(entry && entry.status).toLowerCase() ===
            REQUIRED_CHANNEL_STATUSES.READY,
        );
  if (!dependenciesReady) {
    throw buildRequiredChannelSetupError(requiredChannels);
  }
  return {
    ...asPlainObject(resolved),
    requiredChannels,
    dependenciesReady,
  };
}

async function buildMobileAutomationResult(
  payload,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const request = asPlainObject(payload);
  const { extractedFiles } = await extractMobileFiles(request);
  const installResult = await ensureMobileVirtualFormulaInstallation(request, {
    extractedFiles,
    rpcContext,
  });
  await ensureAutomationChannelDependenciesReady(installResult.requirements, rpcContext);
  const definitionRecord = installResult.definition;
  const needsRuntimeWorkbook = definitionNeedsRuntimeWorkbook(definitionRecord);
  const runtimeAvailability = needsRuntimeWorkbook
    ? await resolveRuntimeWorkbookAvailability(definitionRecord, rpcContext)
    : {
        sourceWorkbookPresent: true,
        hasRunnableOutputTarget: true,
        reason: '',
      };

  if (
    runtimeAvailability.sourceWorkbookPresent &&
    runtimeAvailability.hasRunnableOutputTarget &&
    mobileDefinitionHasPortableWorkbookSnapshot(definitionRecord)
  ) {
    return runVirtualFormulaForMobile(
      {
        ...request,
        mobileUserId: normalizeMobileText(rpcContext && rpcContext.userId),
      },
      {
        ...installResult,
        invocationSheetDocumentId: '',
        invocationHost: null,
      },
    );
  }

  const portableResult = await runPortableExecutionForMobile(
    request,
    installResult,
    rpcContext,
  );
  if (portableResult) {
    return portableResult;
  }

  const fallbackReason =
    runtimeAvailability.reason ||
    'Virtual formula runtime workbook is not directly runnable on this backend';
  return runMobileAutomationViaPrompt(request, installResult, fallbackReason);
}

async function buildInstalledAutomationRunResult(
  payload,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const request = asPlainObject(payload);
  const installationId = normalizeMobileText(request.installationId);
  if (!installationId) {
    throw new Error('Installed automation payload is missing installationId');
  }

  const existingInstallation = await VirtualFormulaInstallations.findByIdAsync(installationId);
  if (!existingInstallation || existingInstallation.active === false) {
    throw new Error('Installed automation was not found');
  }

  const definitionId = normalizeMobileText(existingInstallation.definitionId);
  const definitionRecord = await VirtualFormulaDefinitions.findOneAsync({
    'definition.id': definitionId,
  });
  if (!definitionRecord) {
    throw new Error('Installed automation definition was not found');
  }

  const normalizedDefinition = normalizeMobileRuntimeDefinitionRecord(definitionRecord);
  const requirements = buildInstallRequirements(normalizedDefinition);
  await ensureAutomationChannelDependenciesReady(requirements, rpcContext);
  const { extractedFiles } = await extractMobileFiles(request);
  const bindingContext = await seedInvocationResourceBindings(
    '',
    asPlainObject(extractedFiles),
    normalizedDefinition,
    rpcContext,
  );
  if (
    Array.isArray(requirements.requiredResourceRoles) &&
    requirements.requiredResourceRoles.length &&
    !bindingContext.bindingEntries.length
  ) {
    throw new Error(
      `Missing file input for required resource role ${normalizeMobileText(requirements.requiredResourceRoles[0].roleId)}`,
    );
  }

  const installation = await invokeMethod('virtualFormulas.saveInstallation', {
    definitionId,
    ownerId: normalizeMobileText(existingInstallation.ownerId) || 'local-runtime',
    bindingEntries: bindingContext.bindingEntries,
    configurableCellOverrides: Array.isArray(existingInstallation.configurableCellOverrides)
      ? existingInstallation.configurableCellOverrides
      : [],
  });

  const runPayload = {
    ...request,
    mobileUserId: normalizeMobileText(rpcContext && rpcContext.userId),
    automation: {
      id: definitionId,
      slug: normalizeMobileText(
        normalizedDefinition &&
          normalizedDefinition.manifest &&
          normalizedDefinition.manifest.id,
      ),
      title: normalizeMobileText(request.automationTitle) ||
        normalizeMobileText(
          normalizedDefinition &&
            normalizedDefinition.definition &&
            normalizedDefinition.definition.name,
        ),
    },
  };
  const installResult = {
    definition: normalizedDefinition,
    installation,
    bindingContext,
    requirements,
  };
  const needsRuntimeWorkbook = definitionNeedsRuntimeWorkbook(normalizedDefinition);
  const runtimeAvailability = needsRuntimeWorkbook
    ? await resolveRuntimeWorkbookAvailability(normalizedDefinition, rpcContext)
    : {
        sourceWorkbookPresent: true,
        hasRunnableOutputTarget: true,
        reason: '',
      };

  if (
    runtimeAvailability.sourceWorkbookPresent &&
    runtimeAvailability.hasRunnableOutputTarget &&
    mobileDefinitionHasPortableWorkbookSnapshot(normalizedDefinition)
  ) {
    return runVirtualFormulaForMobile(
      runPayload,
      {
        ...installResult,
        invocationSheetDocumentId: '',
        invocationHost: null,
      },
    );
  }

  const portableResult = await runPortableExecutionForMobile(
    runPayload,
    installResult,
    rpcContext,
  );
  if (portableResult) {
    return portableResult;
  }

  const error = new Error(
    runtimeAvailability.reason ||
      'Installed automation runtime workbook is unavailable',
  );
  error.statusCode = 409;
  error.error = 'mobile-automation-runtime-unavailable';
  error.reason = error.message;
  throw error;
}

async function resolveRuntimeFormulaRunDefinition(payload, rpcContext) {
  const request = asPlainObject(payload);
  if (request.package && typeof request.package === 'object') {
    return invokeMethodWithContext(
      rpcContext,
      'virtualFormulas.importDefinition',
      {
        package: request.package,
        publishState: normalizeMobileText(request.publishState) || 'draft',
      },
    );
  }
  const definitionId = normalizeMobileText(
    request.definitionId ||
      request.formulaId ||
      request.automationId ||
      asPlainObject(request.automation).id,
  );
  if (!definitionId) {
    throw new Error('Runtime formula run payload is missing definitionId or package');
  }
  return invokeMethodWithContext(
    rpcContext,
    'virtualFormulas.getDefinition',
    definitionId,
  );
}

function buildRuntimeFormulaEndpointInputMap(payload, definitionRecord) {
  const request = asPlainObject(payload);
  const explicitInputs = asPlainObject(request.inputs);
  if (Object.keys(explicitInputs).length) return explicitInputs;
  const values = Array.isArray(request.args)
    ? request.args
    : Array.isArray(request.inputValues)
      ? request.inputValues
      : [];
  if (!values.length) return {};
  const definition = asPlainObject(
    definitionRecord && definitionRecord.definition,
  );
  const declaredInputs = Array.isArray(definition.inputs) ? definition.inputs : [];
  const result = {};
  values.forEach((value, index) => {
    const input = asPlainObject(declaredInputs[index]);
    const inputId =
      normalizeMobileText(input.id || input.name) || `input-${index + 1}`;
    result[inputId] = value == null ? '' : value;
  });
  return result;
}

async function buildRuntimeFormulaEndpointRunResult(
  payload,
  rpcContext = SYSTEM_METHOD_CONTEXT,
) {
  const request = asPlainObject(payload);
  const definitionRecord = await resolveRuntimeFormulaRunDefinition(request, rpcContext);
  const normalizedDefinition = normalizeMobileRuntimeDefinitionRecord(definitionRecord);
  const definition = asPlainObject(normalizedDefinition.definition);
  const definitionId = normalizeMobileText(definition.id);
  if (!definitionId) {
    throw new Error('Runtime formula definition is missing definition.id');
  }
  const activeSheetId =
    normalizeMobileText(
      asPlainObject(definition.defaults).runtimeDefinitionCell &&
        asPlainObject(definition.defaults).runtimeDefinitionCell.sheetId,
    ) ||
    normalizeMobileText(asPlainObject(normalizedDefinition.metadata).sourceSheetId) ||
    'sheet-1';
  if (!mobileDefinitionHasPortableWorkbookSnapshot(normalizedDefinition)) {
    const error = new Error(
      'Runtime formula endpoint requires a self-contained portable workbook snapshot',
    );
    error.statusCode = 409;
    error.error = 'runtime-formula-portable-snapshot-required';
    error.reason = error.message;
    throw error;
  }
  const { extractedFiles } = await extractMobileFiles(request);
  const bindingContext = await seedInvocationResourceBindings(
    '',
    extractedFiles,
    normalizedDefinition,
    rpcContext,
  );
  const ownerId =
    normalizeMobileText(request.ownerId) ||
    normalizeMobileText(rpcContext && rpcContext.userId) ||
    'local-runtime';
  const installation = await invokeMethodWithContext(
    rpcContext,
    'virtualFormulas.saveInstallation',
    {
      definitionId,
      ownerId,
      bindingEntries: bindingContext.bindingEntries,
      configurableCellOverrides: Array.isArray(request.configurableCellOverrides)
        ? request.configurableCellOverrides
        : [],
      allowPendingBindings: request.allowPendingBindings === true,
    },
  );
  const endpointPayload = {
    ...request,
    inputs: buildRuntimeFormulaEndpointInputMap(request, normalizedDefinition),
  };
  const inputPayload = await buildMobileInputCandidates(
    endpointPayload,
    normalizedDefinition,
  );
  const rootCellId = normalizeMobileText(request.rootCellId).toUpperCase() || 'A1';
  const invocationFormula =
    normalizeMobileText(request.invocationFormula) ||
    `=${normalizeMobileText(definition.name || definitionId)}()`;
  const run = await invokeMethodWithContext(
    rpcContext,
    'virtualFormulas.createRun',
    {
      definitionId,
      installationId: normalizeMobileText(installation && installation._id),
      sheetDocumentId: '',
      activeSheetId,
      rootCellId,
      invocationFormula,
      triggerKind: 'api',
      snapshot: {
        resources: Array.isArray(bindingContext.snapshotResources)
          ? bindingContext.snapshotResources
          : [],
      },
    },
  );
  await VirtualFormulaRuns.updateAsync(run._id, {
    $set: {
      invocationArgs: inputPayload.invocationArgs,
      apiFormulaRun: true,
      apiFormulaClientRunId: normalizeMobileText(request.clientRunId),
    },
  });
  const shouldStart = request.start !== false;
  const latestRun = shouldStart
    ? await invokeMethodWithContext(
        rpcContext,
        'virtualFormulas.startRun',
        run._id,
        asPlainObject(request.startOptions),
      )
    : await VirtualFormulaRuns.findByIdAsync(run._id);
  const normalizedRun = latestRun || run;
  return {
    ok: true,
    definitionId,
    installationId: normalizeMobileText(installation && installation._id),
    sheetDocumentId: '',
    runId: normalizeMobileText(normalizedRun && normalizedRun._id),
    status: normalizeVirtualFormulaRunStatus(normalizedRun),
    statusText: normalizeMobileText(normalizedRun && normalizedRun.statusText),
    waitingOn: Array.isArray(normalizedRun && normalizedRun.waitingOn)
      ? normalizedRun.waitingOn
      : [],
    packageRevisionId: normalizeMobileText(
      normalizedRun && normalizedRun.packageRevisionId,
    ),
    formulaVersion: normalizeMobileText(normalizedRun && normalizedRun.formulaVersion),
  };
}

// --- RPC endpoint ---
app.post('/api/rpc', requireAppAuth, async (req, res) => {
  const { method, params } = req.body;

  if (!method || typeof method !== 'string') {
    return res.status(400).json({ error: 'Missing "method" field' });
  }

  const handler = getMethodHandler(method);

  if (!handler) {
    return res.status(404).json({ error: `Unknown method: ${method}` });
  }

  try {
    const startedAt = Date.now();
    if (!req._metacellsRpcLog || typeof req._metacellsRpcLog !== 'object') {
      req._metacellsRpcLog = {};
    }
    req._metacellsRpcLog.rpcMethod = String(method || '');
    const result = await handler.apply(
      buildRpcContextFromRequest(req),
      Array.isArray(params) ? params : [],
    );
    const durationMs = Date.now() - startedAt;
    req._metacellsRpcLog.rpcDurationMs = durationMs;
    req._metacellsRpcLog.rpcSlow = durationMs >= 50;
    res.json({ result: result !== undefined ? result : null });
  } catch (err) {
    const statusCode = err.statusCode || (err.error ? 400 : 500);
    res.status(statusCode).json({
      error: err.reason || err.message || 'Internal server error',
      errorType: err.error || undefined,
      details:
        err && err.details && typeof err.details === 'object'
          ? err.details
          : undefined,
      statusCode,
    });
  }
});

app.post('/api/mobile/automations/run', requireAppAuth, async (req, res) => {
  try {
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await buildMobileAutomationResult(
      payload,
      buildRpcContextFromRequest(req),
    );
    res.json(result);
  } catch (err) {
    console.error('[mobile] automation.run.failed', {
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : '',
      automationId:
        req &&
        req.body &&
        req.body.automation &&
        typeof req.body.automation === 'object'
          ? normalizeMobileText(req.body.automation.id)
          : '',
      automationSlug:
        req &&
        req.body &&
        req.body.automation &&
        typeof req.body.automation === 'object'
          ? normalizeMobileText(req.body.automation.slug)
          : '',
    });
    const statusCode =
      (err && Number(err.statusCode)) || (err && err.error ? 400 : 500);
    res.status(statusCode).json({
      error: err && (err.reason || err.message) ? err.reason || err.message : 'Failed to run mobile automation',
      errorType:
        (err && (err.error || err.errorType)) || 'mobile-automation-run-failed',
      details:
        err && err.details && typeof err.details === 'object'
          ? err.details
          : undefined,
      statusCode,
    });
  }
});

app.post('/api/automations/installed/run', requireAppAuth, async (req, res) => {
  try {
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await buildInstalledAutomationRunResult(
      payload,
      buildRpcContextFromRequest(req),
    );
    res.json(result);
  } catch (err) {
    console.error('[web] automation.run.failed', {
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : '',
      installationId:
        req && req.body ? normalizeMobileText(req.body.installationId) : '',
    });
    const statusCode =
      (err && Number(err.statusCode)) || (err && err.error ? 400 : 500);
    res.status(statusCode).json({
      error:
        err && (err.reason || err.message)
          ? err.reason || err.message
          : 'Failed to run installed automation',
      errorType:
        (err && (err.error || err.errorType)) || 'web-automation-run-failed',
      details:
        err && err.details && typeof err.details === 'object'
          ? err.details
          : undefined,
      statusCode,
    });
  }
});

app.post('/api/runtime-formulas/run', requireAppAuth, async (req, res) => {
  try {
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await buildRuntimeFormulaEndpointRunResult(
      payload,
      buildRpcContextFromRequest(req),
    );
    res.json(result);
  } catch (err) {
    console.error('[runtime-formulas] run.failed', {
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : '',
      definitionId: req && req.body ? normalizeMobileText(req.body.definitionId) : '',
    });
    const statusCode =
      (err && Number(err.statusCode)) || (err && err.error ? 400 : 500);
    res.status(statusCode).json({
      error:
        err && (err.reason || err.message)
          ? err.reason || err.message
          : 'Failed to run runtime formula',
      errorType:
        (err && (err.error || err.errorType)) || 'runtime-formula-run-failed',
      details:
        err && err.details && typeof err.details === 'object'
          ? err.details
          : undefined,
      statusCode,
    });
  }
});

app.post('/api/assistant/create-workbook', requireAppAuth, async (req, res) => {
  try {
    const rpcContext = buildRpcContextFromRequest(req);
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const prompt = normalizeMobileText(
      payload.prompt || payload.text || payload.message,
    );
    if (!prompt) {
      return res.status(400).json({
        error: 'Prompt is required',
        statusCode: 400,
      });
    }

    const workbookName =
      normalizeMobileText(payload.name) || buildAssistantWorkbookName(prompt);
    const sheetDocumentId = await invokeMethodWithContext(
      rpcContext,
      'sheets.create',
      workbookName,
    );
    const assistantResult = await invokeMethod('assistant.chat', {
      sheetDocumentId: String(sheetDocumentId || ''),
      message: prompt,
    });
    const sheetDocument = await invokeMethodWithContext(
      rpcContext,
      'sheets.one',
      String(sheetDocumentId || ''),
    );
    const workbook =
      sheetDocument &&
      sheetDocument.workbook &&
      typeof sheetDocument.workbook === 'object'
        ? sheetDocument.workbook
        : assistantResult &&
            assistantResult.workbook &&
            typeof assistantResult.workbook === 'object'
          ? assistantResult.workbook
          : {};
    const links = buildWorkbookLinks(sheetDocumentId, workbook);

    res.json({
      ok: true,
      sheetDocumentId: String(sheetDocumentId || ''),
      workbookUrl: links.workbookUrl,
      reportUrl: links.reportUrl,
      hasReport: !!String(links.reportUrl || ''),
      assistantMessage:
        assistantResult && assistantResult.message != null
          ? String(assistantResult.message)
          : '',
    });
  } catch (err) {
    const statusCode = err.statusCode || (err.error ? 400 : 500);
    res.status(statusCode).json({
      error:
        err && (err.reason || err.message)
          ? err.reason || err.message
          : 'Failed to create assistant workbook',
      errorType: err && err.error ? err.error : undefined,
      details:
        err && err.details && typeof err.details === 'object'
          ? err.details
          : undefined,
      statusCode,
    });
  }
});

app.get('/api/mobile/automations/runs/:runId', requireAppAuth, async (req, res) => {
  try {
    const result = await buildCachedMobileRunStatusResult(
      req.params.runId,
      buildRpcContextFromRequest(req),
    );
    res.json(result);
  } catch (err) {
    console.error('[mobile] automation.run_status.failed', {
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : '',
      runId: req && req.params ? normalizeMobileText(req.params.runId) : '',
    });
    const statusCode = Number(err && err.statusCode) || 500;
    res.status(statusCode).json({
      error: err && err.message ? err.message : 'Internal server error',
      statusCode,
    });
  }
});

app.get('/api/generated-attachments/download', async (req, res) => {
  try {
    try {
      await authenticateAppRequest(req, { allowQueryToken: true });
    } catch (_error) {
      res.status(401).set('WWW-Authenticate', 'Bearer').json({
        error: 'Unauthorized',
        errorType: 'unauthorized',
        statusCode: 401,
      });
      return;
    }

    const encodedPayload =
      req && req.query ? String(req.query.payload || '').trim() : '';
    if (!encodedPayload) {
      res.status(400).json({ error: 'Attachment payload is required' });
      return;
    }
    const decodedPayload = decodeBase64Utf8(encodedPayload);
    const parsedPayload = JSON.parse(decodedPayload || '{}');
    const generated = await buildGeneratedAttachmentDownloadResponse(parsedPayload);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${String(generated.fileName || 'attachment').replace(/"/g, '')}"`,
    );
    res.type(String(generated.mimeType || 'application/octet-stream'));
    res.send(generated.buffer);
  } catch (err) {
    res.status(500).json({
      error:
        err && (err.reason || err.message)
          ? err.reason || err.message
          : 'Failed to generate attachment',
    });
  }
});

// --- Static asset routes ---
app.use(createArtifactMiddleware());
app.use(createChannelEventAttachmentMiddleware());
app.use(createChannelExtensionMiddleware());

// --- Serve frontend (Vite dev middleware or production static files) ---
function resolveFrontendClientDir() {
  const candidates = [
    path.join(__dirname, 'dist', 'client'),
    path.join(process.cwd(), 'dist', 'client'),
    path.join(path.dirname(__dirname), 'dist', 'client'),
  ];
  const checkedPaths = [];
  const seen = new Set();

  for (const candidate of candidates) {
    const normalizedPath = path.resolve(candidate);
    if (seen.has(normalizedPath)) continue;
    seen.add(normalizedPath);
    checkedPaths.push(normalizedPath);
    if (fs.existsSync(path.join(normalizedPath, 'index.html'))) {
      return normalizedPath;
    }
  }

  throw new Error(`Frontend dist/client not found. Checked: ${checkedPaths.join(', ')}`);
}

async function setupFrontend() {
  const clientDir = resolveFrontendClientDir();
  const indexPath = path.join(clientDir, 'index.html');
  debugLog('serverStartup', '[frontend] serving static client', {
    clientDir,
    indexPath,
  });
  app.use(express.static(clientDir));
  app.use('/assets/{*assetPath}', (req, res) => {
    res
      .status(404)
      .type('text/plain; charset=utf-8')
      .send('Frontend asset not found. Refresh the page to load the latest build.');
  });
  app.get('/{*path}', (req, res) => {
    res.sendFile(indexPath, (error) => {
      if (!error) return;
      console.error('[frontend] send_index_failed', {
        requestPath: req.originalUrl || req.url || '',
        indexPath,
        code: error.code || '',
        statusCode: error.statusCode || error.status || 500,
        message: error.message || String(error),
      });
      if (res.headersSent) return;
      res
        .status(error.statusCode || error.status || 500)
        .type('text/plain; charset=utf-8')
        .send('Frontend unavailable');
    });
  });
}

// --- Start server ---
const DEFAULT_PORT = '3400';
const PORT = parseInt(process.env.PORT || DEFAULT_PORT, 10);
const BIND_IP = String(process.env.BIND_IP || '').trim() || '0.0.0.0';
const SERVER_STARTUP_MARKER = `${process.pid}:${Date.now()}`;

function getDatabasePaths() {
  return {
    backend: 'postgres',
    databaseUrl: String(process.env.DATABASE_URL || '').trim(),
  };
}

async function main() {
  logOperationalEvent('info', 'web', 'startup.begin', {
    pid: process.pid,
    marker: SERVER_STARTUP_MARKER,
    role: getRuntimeRole(),
    port: PORT,
    bindIp: BIND_IP,
    jobsBackend: getJobsBackendKind(),
  });
  debugLog('serverStartup', '[server] startup.begin', {
    pid: process.pid,
    marker: SERVER_STARTUP_MARKER,
    role: getRuntimeRole(),
    port: PORT,
    bindIp: BIND_IP,
    searchApiUrl: String(process.env.METACELLS_SEARCH_API_URL || ''),
  });
  const databasePaths = getDatabasePaths();
  await withTimeout(connectToDatabase(databasePaths), 'connectToDatabase');

  // 2. Run startup validation
  validateDiscoveredFormulasOnServer();
  validateDiscoveredAIProvidersOnServer();
  validateDiscoveredChannelConnectorsOnServer();

  // 3. Initialize data
  await withTimeout(initSettings(), 'initSettings');
  await withTimeout(initSheets(), 'initSheets');
  await withTimeout(
    cleanupStaleMobileRunSheetsOnStartup(),
    'cleanupStaleMobileRunSheetsOnStartup',
  );

  // 4. Run startup hooks registered by server modules
  await withTimeout(runStartupHooks(), 'runStartupHooks');

  // 5. Set up job system
  debugLog('runtimeRole', '[runtime] role', { role: getRuntimeRole() });
  debugLog('startupJobsSettings', '[runtime] jobs.settings', {
    workerEnabled: getJobSettingsSync().workerEnabled,
    backend: getJobsBackendKind(),
  });
  const shouldRunLocalJobsWorker =
    getJobSettingsSync().workerEnabled &&
    isWorkerRuntime();
  registerJobsRuntimeHooks({
    isWorkerEnabled: () => shouldRunLocalJobsWorker,
  });

  if (isWorkerRuntime()) {
    if (shouldRunLocalJobsWorker) {
      startJobsWorker();
      runtimeV2CommandWorker = startRuntimeV2CommandWorker({
        isEnabled: () => getJobSettingsSync().workerEnabled,
        onError: (error) => logOperationalError('worker', 'runtime_v2.command_worker_failed', error),
      });
    }
    startChannelPollingWorker();
    debugLog('serverStartup', '[server] worker runtime ready', {
      role: getRuntimeRole(),
      marker: SERVER_STARTUP_MARKER,
    });
    return;
  }

  if (shouldRunLocalJobsWorker) {
    startJobsWorker();
  }

  // 6. Set up frontend serving (Vite dev or production static)
  await withTimeout(setupFrontend(), 'setupFrontend');

  // 7. Start listening
  server.once('error', (error) => {
    if (error && error.code === 'EADDRINUSE') {
      logOperationalError('web', 'listen.error', error, {
        port: PORT,
        bindIp: BIND_IP,
      });
      console.error(
        `[server] port ${PORT} is already in use; stop the existing process before starting a new server`,
      );
      process.exit(1);
      return;
    }
    logOperationalError('web', 'listen.error', error, {
      port: PORT,
      bindIp: BIND_IP,
    });
    console.error('[server] listen error', error);
    process.exit(1);
  });
  server.listen(PORT, BIND_IP, () => {
    workbookWss = setupWorkbookWebSocketServer(server);
    callerLiveWss = setupCallerLiveWebSocketServer(server);
    logOperationalEvent('info', 'web', 'startup.ready', {
      pid: process.pid,
      marker: SERVER_STARTUP_MARKER,
      port: PORT,
      bindIp: BIND_IP,
      publicBaseUrl: getPublicAppBaseUrl(),
    });
    debugLog('serverStartup', `[server] listening on http://${BIND_IP}:${PORT}`);
    startSheetsStartupSelfHealBackground(15000);
  });
}

function shutdownServer(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (runtimeV2CommandWorker) void runtimeV2CommandWorker.stop();
  const normalizedSignal = String(signal || 'unknown');
  logOperationalEvent('warn', 'web', 'shutdown.begin', {
    signal: normalizedSignal,
    pid: process.pid,
    ppid: process.ppid,
    activeSockets: activeSockets.size,
  });
  console.error('[server] shutdown.begin', {
    signal: normalizedSignal,
    pid: process.pid,
    ppid: process.ppid,
    activeSockets: activeSockets.size,
  });

  const forceTimer = setTimeout(() => {
    console.error('[server] shutdown.force', {
      signal: normalizedSignal,
      activeSockets: activeSockets.size,
    });
    activeSockets.forEach((socket) => {
      try {
        socket.destroy();
      } catch (_error) {}
    });
    process.exit(1);
  }, 5000);
  if (typeof forceTimer.unref === 'function') forceTimer.unref();

  var pending = 1;
  function finishOne() {
    pending -= 1;
    if (pending > 0) return;
    clearTimeout(forceTimer);
    logOperationalEvent('info', 'web', 'shutdown.complete', {
      signal: normalizedSignal,
    });
    console.error('[server] shutdown.complete', {
      signal: normalizedSignal,
    });
    process.exit(0);
  }

  if (workbookWss && typeof workbookWss.close === 'function') {
    pending += 1;
    try {
      workbookWss.clients.forEach((client) => {
        try {
          client.close();
        } catch (_error) {}
      });
      workbookWss.close(() => {
        finishOne();
      });
    } catch (_error) {
      finishOne();
    }
  }

  if (callerLiveWss && typeof callerLiveWss.close === 'function') {
    pending += 1;
    try {
      callerLiveWss.clients.forEach((client) => {
        try {
          client.close();
        } catch (_error) {}
      });
      callerLiveWss.close(() => {
        finishOne();
      });
    } catch (_error) {
      finishOne();
    }
  }

  try {
    server.close(() => {
      finishOne();
    });
    activeSockets.forEach((socket) => {
      try {
        socket.end();
      } catch (_error) {}
    });
  } catch (_error) {
    finishOne();
  }
}

process.on('SIGTERM', () => {
  shutdownServer('SIGTERM');
});
process.on('SIGINT', () => {
  shutdownServer('SIGINT');
});
process.on('SIGHUP', () => {
  shutdownServer('SIGHUP');
});
process.on('uncaughtException', (error) => {
  logOperationalError('web', 'process.uncaught_exception', error, {
    pid: process.pid,
  });
});
process.on('unhandledRejection', (reason) => {
  logOperationalError('web', 'process.unhandled_rejection', reason, {
    pid: process.pid,
  });
});

main().catch((err) => {
  logOperationalError('web', 'startup.failed', err, {
    pid: process.pid,
    marker: SERVER_STARTUP_MARKER,
  });
  console.error('[server] fatal startup error', err);
  process.exit(1);
});
