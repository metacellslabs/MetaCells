import {
  registerMobilePushDevice,
  unregisterMobilePushDevice,
  isMobilePushConfigured,
} from './index.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function userIdFromRequest(req) {
  const user = req && req.user && typeof req.user === 'object' ? req.user : null;
  return normalizeText(user && (user.id || user._id));
}

export function registerMobilePushRoutes(app, requireAppAuth) {
  app.post('/api/mobile/push/register', requireAppAuth, async (req, res) => {
    const body = asPlainObject(req.body);
    const userId = userIdFromRequest(req);
    try {
      const device = await registerMobilePushDevice({
        userId,
        actorIds: body.actorIds,
        platform: body.platform,
        provider: body.provider,
        token: body.token,
        apnsEnvironment: body.apnsEnvironment,
        appVersion: body.appVersion,
        deviceLabel: body.deviceLabel,
      });
      res.json({
        ok: true,
        configured: isMobilePushConfigured(),
        deviceId: normalizeText(device && device._id),
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: normalizeText(error && error.message) || 'Push registration failed',
      });
    }
  });

  app.post('/api/mobile/push/unregister', requireAppAuth, async (req, res) => {
    const body = asPlainObject(req.body);
    const userId = userIdFromRequest(req);
    try {
      await unregisterMobilePushDevice({
        userId,
        token: body.token,
      });
      res.json({
        ok: true,
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: normalizeText(error && error.message) || 'Push unregister failed',
      });
    }
  });
}
