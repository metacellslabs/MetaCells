import { defineModel } from '../../../lib/orm.js';
import { isAppAuthEnabled } from '../auth/index.js';
import { buildRuntimeV2Error } from './contracts.js';
import { readRuntimeV2Command } from './core.js';
import { assertRuntimeV2ServicePermission } from './enterprise.js';

const Sheets = defineModel('sheets');

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => normalizeText(item))
    .filter(Boolean);
}

function getRequestUser(req) {
  return (
    (req && req.auth && req.auth.user) ||
    (req && req.user) ||
    null
  );
}

function getUserId(user) {
  return normalizeText(user && (user.id || user._id));
}

function getTrustedAuthClaim(req, claim) {
  const auth = req && req.auth && typeof req.auth === 'object' ? req.auth : {};
  const claims =
    auth.claims && typeof auth.claims === 'object' ? auth.claims : {};
  const user =
    auth.user && typeof auth.user === 'object' ? auth.user : {};
  return normalizeText(auth[claim] || claims[claim] || user[claim]);
}

function isProduction() {
  return normalizeText(process.env.NODE_ENV).toLowerCase() === 'production';
}

export function isRuntimeV2WorkbookAllowlisted(workbookId) {
  const allowlist = parseList(
    process.env.METACELLS_RUNTIME_V2_WORKBOOK_ALLOWLIST ||
      process.env.METACELLS_RUNTIME_V2_WORKBOOK_IDS,
  );
  if (!allowlist.length) return !isProduction();
  return allowlist.includes(normalizeText(workbookId));
}

export function isRuntimeV2OperatorRequest(req) {
  if (req && req.auth && req.auth.system === true) return true;
  const user = getRequestUser(req);
  const userId = getUserId(user);
  const email = normalizeText(user && user.email).toLowerCase();
  const role = normalizeText(user && user.role).toLowerCase();
  if (['admin', 'developer', 'operator'].includes(role)) return true;
  const allowedUserIds = parseList(process.env.METACELLS_RUNTIME_V2_OPERATOR_USER_IDS);
  if (userId && allowedUserIds.includes(userId)) return true;
  const allowedEmails = parseList(process.env.METACELLS_RUNTIME_V2_OPERATOR_EMAILS)
    .map((item) => item.toLowerCase());
  return Boolean(email && allowedEmails.includes(email));
}

function getRuntimeV2WorkerAction(req) {
  const method = normalizeText(req && req.method).toUpperCase();
  const path = normalizeText(req && req.path);
  if (
    method === 'POST' &&
    (
      path === '/runtime/commands/claim-next' ||
      path === '/runtime/commands/process-next' ||
      path === '/runtime/outbox/dispatch-next' ||
      /\/runtime\/commands\/[^/]+\/(?:process|heartbeat)$/.test(path)
    )
  ) {
    return path.includes('/process') ? 'operation.execute' : 'operation.claim';
  }
  if (
    method === 'GET' &&
    (
      path === '/runtime/events/pull' ||
      path === '/runtime/events/coalesced-workbook-patches'
    )
  ) {
    return 'event.read';
  }
  if (method === 'POST' && path === '/runtime/events/ack') {
    return 'event.read';
  }
  if (
    method === 'POST' &&
    /^\/runtime\/workbooks\/[^/]+\/channels\/events$/.test(path)
  ) {
    return 'event.append';
  }
  return '';
}

export function isRuntimeV2WorkerRequest(req, action) {
  if (req && req.auth && req.auth.system === true) return true;
  const role = normalizeText(getRequestUser(req) && getRequestUser(req).role)
    .toLowerCase();
  if (role === 'worker' && !isProduction()) return true;
  const serviceIdentity = getTrustedAuthClaim(req, 'serviceIdentity');
  if (!serviceIdentity) return false;
  try {
    assertRuntimeV2ServicePermission({ serviceIdentity, action });
    return true;
  } catch (_error) {
    return false;
  }
}

export function buildRuntimeV2RequestScope(req, workbookId) {
  const actorId = getUserId(getRequestUser(req)) || 'system';
  const normalizedWorkbookId = normalizeText(workbookId);
  const trustedTenantId = getTrustedAuthClaim(req, 'tenantId');
  const trustedWorkspaceId = getTrustedAuthClaim(req, 'workspaceId');
  return {
    actorId,
    tenantId:
      trustedTenantId ||
      (actorId === 'system' ? 'system' : `user:${actorId}`),
    workspaceId:
      trustedWorkspaceId ||
      (normalizedWorkbookId
        ? `workbook:${normalizedWorkbookId}`
        : 'runtime-v2:operator'),
  };
}

function sendAccessError(res, status, code, message) {
  res.status(status);
  res.set('Cache-Control', 'no-store');
  res.json(buildRuntimeV2Error({ code, message, status }));
}

async function assertWorkbookAccess(req, workbookId) {
  const normalizedWorkbookId = normalizeText(workbookId);
  if (!normalizedWorkbookId) {
    const error = new Error('Runtime V2 workbook id is required');
    error.statusCode = 400;
    error.code = 'runtime_v2_workbook_required';
    throw error;
  }
  // Owners must be able to discover legacy/shadow authority before V2 is enabled.
  // Only this metadata read bypasses the execution allowlist; ownership still applies.
  const isRolloutRead =
    normalizeText(req && req.method).toUpperCase() === 'GET' &&
    /^\/runtime\/workbooks\/[^/]+\/rollout\/?$/.test(normalizeText(req && req.path));
  if (!isRolloutRead && !isRuntimeV2WorkbookAllowlisted(normalizedWorkbookId)) {
    const error = new Error('Runtime V2 is not enabled for this workbook');
    error.statusCode = 403;
    error.code = 'runtime_v2_workbook_not_allowlisted';
    throw error;
  }
  if (!isAppAuthEnabled()) return;
  if (req && req.auth && req.auth.system === true) return;
  const userId = getUserId(getRequestUser(req));
  if (!userId) {
    const error = new Error('Runtime V2 requires an authenticated user');
    error.statusCode = 401;
    error.code = 'runtime_v2_unauthorized';
    throw error;
  }
  const sheet = await Sheets.findOneAsync(
    { _id: normalizedWorkbookId },
    { fields: { ownerUserId: 1 } },
  );
  if (!sheet) {
    const error = new Error('Workbook not found');
    error.statusCode = 404;
    error.code = 'runtime_v2_workbook_not_found';
    throw error;
  }
  if (normalizeText(sheet.ownerUserId) !== userId) {
    const error = new Error('Workbook is not accessible');
    error.statusCode = 403;
    error.code = 'runtime_v2_workbook_forbidden';
    throw error;
  }
}

function isPrivilegedCommandPath(req) {
  const method = normalizeText(req && req.method).toUpperCase();
  const path = normalizeText(req && req.path);
  if (
    path.startsWith('/runtime/enterprise/') ||
    path.startsWith('/runtime/sandbox/')
  ) {
    return true;
  }
  if (
    method === 'POST' &&
    /^\/runtime\/workbooks\/[^/]+\/restore-drill$/.test(path)
  ) {
    return true;
  }
  if (
    method === 'PUT' &&
    /^\/runtime\/workbooks\/[^/]+\/rollout$/.test(path)
  ) {
    return true;
  }
  if (
    method === 'POST' &&
    /^\/runtime\/workbooks\/[^/]+\/channels\/events$/.test(path)
  ) {
    return true;
  }
  if (
    path === '/runtime/queue/status' ||
    path === '/runtime/dead-letters' ||
    path === '/runtime/governor/status' ||
    path === '/runtime/events/pull' ||
    path === '/runtime/events/coalesced-workbook-patches'
  ) {
    return method === 'GET';
  }
  if (
    method === 'PUT' &&
    /^\/runtime\/governor\/policies\/[^/]+$/.test(path)
  ) {
    return true;
  }
  if (
    ['GET', 'PUT'].includes(method) &&
    /^\/runtime\/workers\/[^/]+\/control$/.test(path)
  ) {
    return true;
  }
  if (
    path === '/runtime/outbox/dispatch-next' ||
    path === '/runtime/maintenance/recover' ||
    path === '/runtime/events/ack'
  ) {
    return method === 'POST';
  }
  if (method !== 'POST') return false;
  return (
    path === '/runtime/commands/claim-next' ||
    path === '/runtime/commands/process-next' ||
    /\/runtime\/commands\/[^/]+\/(?:process|heartbeat|retry|cancel|dead-letter)$/.test(path)
  );
}

function isProtectedRuntimeV2Path(req) {
  const path = normalizeText(req && req.path);
  return (
    path.startsWith('/authoring/workbooks/') ||
    path.startsWith('/runtime/workbooks/') ||
    path.startsWith('/projections/workbooks/') ||
    path.startsWith('/realtime/workbooks/') ||
    path.startsWith('/runtime/commands/') ||
    path.startsWith('/runtime/outbox/') ||
    path.startsWith('/runtime/maintenance/') ||
    path === '/runtime/queue/status' ||
    path === '/runtime/dead-letters' ||
    path.startsWith('/runtime/governor/') ||
    path.startsWith('/runtime/workers/') ||
    path.startsWith('/runtime/events/')
  );
}

async function resolveRequestWorkbookId(req) {
  const fromParams = normalizeText(req && req.params && req.params.workbookId);
  if (fromParams) return fromParams;
  const path = normalizeText(req && req.path);
  const workbookMatch = /\/workbooks\/([^/]+)/.exec(path);
  if (workbookMatch && workbookMatch[1]) {
    return decodeURIComponent(workbookMatch[1]);
  }
  const commandMatch = /\/runtime\/commands\/([^/]+)/.exec(path);
  const commandId =
    normalizeText(req && req.params && req.params.commandId) ||
    normalizeText(commandMatch && commandMatch[1]);
  if (!commandId) return '';
  const command = await readRuntimeV2Command(commandId);
  return normalizeText(command && command.payload && command.payload.workbookId);
}

async function assertPrivilegedTenantScope(req, context) {
  if (
    !isAppAuthEnabled() ||
    (req && req.auth && req.auth.system === true) ||
    normalizeText(context && context.tenantId) === 'system'
  ) {
    return;
  }
  const path = normalizeText(req && req.path);
  const commandMatch = /\/runtime\/commands\/([^/]+)/.exec(path);
  const commandId =
    normalizeText(req && req.params && req.params.commandId) ||
    normalizeText(commandMatch && commandMatch[1]);
  if (!commandId) return;
  const command = await readRuntimeV2Command(commandId);
  if (!command) return;
  const commandTenantId =
    normalizeText(command.payload && command.payload.tenantId) || 'local';
  if (commandTenantId !== normalizeText(context && context.tenantId)) {
    const error = new Error('Runtime V2 command belongs to another tenant');
    error.statusCode = 403;
    error.code = 'runtime_v2_command_forbidden';
    throw error;
  }
}

export function createRuntimeV2AccessMiddleware() {
  return async function runtimeV2AccessMiddleware(req, res, next) {
    try {
      if (!isProtectedRuntimeV2Path(req)) {
        next();
        return;
      }
      if (isPrivilegedCommandPath(req)) {
        const workerAction = getRuntimeV2WorkerAction(req);
        const allowed =
          isRuntimeV2OperatorRequest(req) ||
          (workerAction && isRuntimeV2WorkerRequest(req, workerAction));
        if (isAppAuthEnabled() && !allowed) {
          sendAccessError(
            res,
            403,
            workerAction
              ? 'runtime_v2_worker_forbidden'
              : 'runtime_v2_operator_forbidden',
            workerAction
              ? 'Runtime V2 worker service permission is required'
              : 'Runtime V2 operator access is required',
          );
          return;
        }
        req.runtimeV2Context = buildRuntimeV2RequestScope(
          req,
          await resolveRequestWorkbookId(req),
        );
        await assertPrivilegedTenantScope(req, req.runtimeV2Context);
        next();
        return;
      }

      const workbookId = await resolveRequestWorkbookId(req);
      await assertWorkbookAccess(req, workbookId);
      req.runtimeV2Context = buildRuntimeV2RequestScope(req, workbookId);
      await assertPrivilegedTenantScope(req, req.runtimeV2Context);
      next();
    } catch (error) {
      const status = Number(error && error.statusCode) || 403;
      sendAccessError(
        res,
        status,
        normalizeText(error && error.code) || 'runtime_v2_access_denied',
        normalizeText(error && error.message) || 'Runtime V2 access denied',
      );
    }
  };
}

export const __testing = {
  parseList,
  getUserId,
  getRuntimeV2WorkerAction,
  isPrivilegedCommandPath,
  isProtectedRuntimeV2Path,
};
