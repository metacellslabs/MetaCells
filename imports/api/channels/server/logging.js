import { debugLog } from '../../../lib/debug-log.js';

function parseBooleanEnv(value, defaultValue) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  if (!raw) return defaultValue;
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') {
    return true;
  }
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') {
    return false;
  }
  return defaultValue;
}

export function isChannelServerLoggingEnabled() {
  return parseBooleanEnv(
    typeof process !== 'undefined'
      ? process.env.METACELLS_ENABLE_CHANNEL_SERVER_LOGS
      : '',
    false,
  );
}

function isChannelServerConsoleMirrorEnabled() {
  return parseBooleanEnv(
    typeof process !== 'undefined'
      ? process.env.METACELLS_ENABLE_CHANNEL_SERVER_CONSOLE_MIRROR
      : '',
    false,
  );
}

export function logChannelServerMessage(scope, event, payload) {
  if (!isChannelServerLoggingEnabled()) return;
  debugLog('channelServer', `[${String(scope || 'channels')}] ${event}`, payload);
  if (!isChannelServerConsoleMirrorEnabled()) return;
  const normalizedScope = String(scope || '').trim();
  const normalizedEvent = String(event || '').trim();
  const shouldMirrorToConsole =
    normalizedScope === 'channels.instagram' &&
    (normalizedEvent === 'formula.post.begin' ||
      normalizedEvent === 'formula.failed');
  if (!shouldMirrorToConsole) return;
  try {
    console.log(
      JSON.stringify({
        scope: normalizedScope || 'channels',
        event: normalizedEvent,
        ...(payload && typeof payload === 'object' && !Array.isArray(payload)
          ? payload
          : { payload }),
      }),
    );
  } catch (_error) {
    console.log(`[${String(scope || 'channels')}] ${String(event || '')}`);
  }
}
